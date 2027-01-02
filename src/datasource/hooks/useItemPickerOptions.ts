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
export type PickerField = 'group' | 'hostTag' | 'host' | 'application' | 'itemTag' | 'item';

const ALL_FIELDS: PickerField[] = ['group', 'hostTag', 'host', 'application', 'itemTag', 'item'];

interface Options {
  /** Pickers the editor shows. Suggestions are only loaded for these. */
  fields?: PickerField[];
  /** Only items of this type are suggested. */
  itemType?: PickerItemType;
}

const toOptions = (names: string[] = []): Array<ComboboxOption<string>> =>
  uniqBy(
    names.map((name) => ({ value: name ?? '', label: name ?? '' })),
    (o) => o.value
  );

const withMatchAll = (options: Array<ComboboxOption<string>>): Array<ComboboxOption<string>> =>
  options.length > 0 ? [{ value: '/.*/' }, ...options] : options;

const useLoader = <T>(enabled: boolean, load: () => Promise<T>, deps: DependencyList) => {
  const [state, fetch] = useAsyncFn(load, deps);
  useEffect(() => {
    if (enabled) {
      fetch();
    }
  }, [enabled, fetch]);
  return state;
};

/** Loads the suggestions for the group, host tag, host, application, item tag and item pickers. */
export const useItemPickerOptions = (
  datasource: ZabbixDatasource,
  query: ZabbixMetricsQuery,
  { fields = ALL_FIELDS, itemType }: Options
) => {
  const { zabbix } = datasource;
  const interpolatedQuery = useInterpolatedQuery(datasource, query);
  const { group, host, application, itemTag, item } = interpolatedQuery;
  const groupFilter = group?.filter;
  const hostFilter = host?.filter;
  const appFilter = application?.filter;
  const itemTagFilter = itemTag?.filter;
  // Without the host tag picker, tags saved by another query type would narrow the suggestions invisibly.
  const usesHostTags = fields.includes('hostTag');
  const hostTags = usesHostTags ? interpolatedQuery.hostTags : undefined;
  const evaltype = usesHostTags ? interpolatedQuery.evaltype : undefined;
  // Interpolation returns a new array on every render, so compare the host tags by content.
  const hostTagsKey = JSON.stringify(hostTags ?? []);

  const groups = useLoader(
    fields.includes('group'),
    async () => {
      const allGroups = await zabbix.getAllGroups();
      return [...getVariableOptions(), ...withMatchAll(toOptions(allGroups?.map((g) => g.name)))];
    },
    []
  );

  const hostTagSuggestions = useLoader(usesHostTags, async () => {
    const hostsWithTags = await zabbix.getAllHosts(groupFilter, true);
    return buildHostTagOptions(hostsWithTags ?? []);
  }, [groupFilter]);

  const hosts = useLoader(
    fields.includes('host'),
    async () => {
      const allHosts = await zabbix.getAllHosts(groupFilter, false, hostTags, evaltype);
      return [...getVariableOptions(), ...withMatchAll(toOptions(allHosts?.map((h) => h.name)))];
    },
    [groupFilter, hostTagsKey, evaltype]
  );

  const applications = useLoader(
    fields.includes('application'),
    async () => {
      const apps = await zabbix.getAllApps(groupFilter, hostFilter);
      return [...getVariableOptions(), ...toOptions(apps?.map((app) => app.name))];
    },
    [groupFilter, hostFilter]
  );

  const itemTags = useLoader(
    fields.includes('itemTag'),
    async () => {
      if (!(await zabbix.isZabbix54OrHigher())) {
        return [];
      }
      const taggedItems: ZBXItem[] = await zabbix.getAllItems(groupFilter, hostFilter, null, null, {
        itemtype: itemType,
      });
      const tags: ZBXItemTag[] = taggedItems.flatMap((i) => i.tags || []);
      return [...getVariableOptions(), ...toOptions(tags.map((t) => itemTagToString(t)))];
    },
    [groupFilter, hostFilter, itemType]
  );

  const items = useLoader(
    fields.includes('item'),
    async (): Promise<ZBXItem[]> => {
      return zabbix.getAllItems(groupFilter, hostFilter, appFilter, itemTagFilter, {
        itemtype: itemType,
        showDisabledItems: query.options.showDisabledItems,
        hostTags,
        evaltype,
      });
    },
    [groupFilter, hostFilter, appFilter, itemTagFilter, hostTagsKey, evaltype, itemType]
  );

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
