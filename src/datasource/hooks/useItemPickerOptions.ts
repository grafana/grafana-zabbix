import { DependencyList, useEffect, useMemo } from 'react';
import { uniqBy } from 'lodash';
import { ComboboxOption } from '@grafana/ui';
import { buildHostTagOptions, getVariableOptions } from '../components/QueryEditor/utils';
import { ZabbixDatasource } from '../datasource';
import { ZBXItem, ZBXItemTag } from '../types';
import { ZabbixMetricsQuery } from '../types/query';
import { itemTagToString } from '../utils';
import { useAsyncFn } from './useAsyncFn';
import { useInterpolatedQuery } from './useInterpolatedQuery';

export type PickerItemType = 'num' | 'text' | 'log';

const toOptions = (names: string[] = []): Array<ComboboxOption<string>> =>
  uniqBy(
    names.map((name) => ({ value: name, label: name })),
    (o) => o.value
  );

const withMatchAll = (options: Array<ComboboxOption<string>>): Array<ComboboxOption<string>> =>
  options.length > 0 ? [{ value: '/.*/' }, ...options] : options;

const useLoader = <T>(load: () => Promise<T>, deps: DependencyList) => {
  const [state, fetch] = useAsyncFn(load, deps);
  useEffect(() => {
    fetch();
  }, [fetch]);
  return state;
};

/**
 * Loads the suggestions for the group, host tag, host, application, item tag and item pickers.
 * Only items of the given type are suggested.
 */
export const useItemPickerOptions = (
  datasource: ZabbixDatasource,
  query: ZabbixMetricsQuery,
  itemType: PickerItemType
) => {
  const { zabbix } = datasource;
  const { group, host, application, itemTag, item, hostTags, evaltype } = useInterpolatedQuery(datasource, query);
  const groupFilter = group?.filter;
  const hostFilter = host?.filter;
  const appFilter = application?.filter;
  const itemTagFilter = itemTag?.filter;
  // Interpolation returns a new array on every render, so compare the host tags by content.
  const hostTagsKey = JSON.stringify(hostTags ?? []);

  const groups = useLoader(async () => {
    const allGroups = await zabbix.getAllGroups();
    return [...getVariableOptions(), ...withMatchAll(toOptions(allGroups?.map((g) => g.name)))];
  }, []);

  const hostTagSuggestions = useLoader(async () => {
    const hostsWithTags = await zabbix.getAllHosts(groupFilter, true);
    return buildHostTagOptions(hostsWithTags ?? []);
  }, [groupFilter]);

  const hosts = useLoader(async () => {
    const allHosts = await zabbix.getAllHosts(groupFilter, false, hostTags, evaltype);
    return [...getVariableOptions(), ...withMatchAll(toOptions(allHosts?.map((h) => h.name)))];
  }, [groupFilter, hostTagsKey, evaltype]);

  const applications = useLoader(async () => {
    const apps = await zabbix.getAllApps(groupFilter, hostFilter);
    return [...getVariableOptions(), ...toOptions(apps?.map((app) => app.name))];
  }, [groupFilter, hostFilter]);

  const itemTags = useLoader(async () => {
    if (!(await zabbix.isZabbix54OrHigher())) {
      return [];
    }
    const taggedItems: ZBXItem[] = await zabbix.getAllItems(groupFilter, hostFilter, null, null, {
      itemtype: itemType,
    });
    const tags: ZBXItemTag[] = taggedItems.flatMap((i) => i.tags || []);
    return [...getVariableOptions(), ...toOptions(tags.map((t) => itemTagToString(t)))];
  }, [groupFilter, hostFilter, itemType]);

  const items = useLoader(async (): Promise<ZBXItem[]> => {
    return zabbix.getAllItems(groupFilter, hostFilter, appFilter, itemTagFilter, {
      itemtype: itemType,
      showDisabledItems: query.options.showDisabledItems,
      hostTags,
      evaltype,
    });
  }, [groupFilter, hostFilter, appFilter, itemTagFilter, hostTagsKey, evaltype, itemType]);

  const itemOptions = useMemo(
    () => items.value && [...getVariableOptions(), ...toOptions(items.value.map((i) => i.name))],
    [items.value]
  );

  return {
    groups,
    hostTags: hostTagSuggestions,
    hosts,
    applications,
    itemTags,
    items: { ...items, options: itemOptions },
    /** Item filter with the template variables replaced. */
    itemFilter: item?.filter,
  };
};

export type ItemPickerOptions = ReturnType<typeof useItemPickerOptions>;
