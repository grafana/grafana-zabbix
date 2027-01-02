import React, { useEffect, FormEvent } from 'react';
import { useAsyncFn } from '../../hooks/useAsyncFn';

import { SelectableValue } from '@grafana/data';
import { Combobox, ComboboxOption, InlineField, InlineSwitch, Input } from '@grafana/ui';
import { QueryEditorRow } from './QueryEditorRow';
import { MetricPicker } from '../../../components';
import { getVariableOptions } from './utils';
import { ZabbixDatasource } from '../../datasource';
import { ZabbixMetricsQuery } from '../../types/query';
import { useItemPickerOptions } from '../../hooks/useItemPickerOptions';
import { PickerFields } from './PickerFields';

const countByOptions: Array<ComboboxOption<string>> = [
  { value: '', label: 'All triggers' },
  { value: 'problems', label: 'Problems' },
  { value: 'items', label: 'Items' },
];

const severityOptions: Array<ComboboxOption<number>> = [
  { value: 0, label: 'Not classified' },
  { value: 1, label: 'Information' },
  { value: 2, label: 'Warning' },
  { value: 3, label: 'Average' },
  { value: 4, label: 'High' },
  { value: 5, label: 'Disaster' },
];

export interface Props {
  query: ZabbixMetricsQuery;
  datasource: ZabbixDatasource;
  onChange: (query: ZabbixMetricsQuery) => void;
}

export const TriggersQueryEditor = ({ query, datasource, onChange }: Props) => {
  const countByItems = query.countTriggersBy === 'items';
  const suggestions = useItemPickerOptions(datasource, query, {
    fields: countByItems ? ['group', 'host', 'application', 'itemTag', 'item'] : ['group', 'host', 'application'],
    itemType: 'num',
  });
  const pickerProps = { query, datasource, suggestions, onChange };

  const loadProxyOptions = async () => {
    const proxies = await datasource.zabbix.getProxies();
    const options = proxies?.map((proxy) => ({
      value: (!!proxy.host ? proxy.host : proxy.name) ?? '',
      label: (!!proxy.host ? proxy.host : proxy.name) ?? '',
    }));
    options.unshift(...getVariableOptions());
    return options;
  };

  const [{ loading: proxiesLoading, value: proxiesOptions }, fetchProxies] = useAsyncFn(async () => {
    const options = await loadProxyOptions();
    return options;
  }, []);

  useEffect(() => {
    fetchProxies();
  }, []);

  const onTextFilterChange = (prop: string) => {
    return (v: FormEvent<HTMLInputElement>) => {
      const newValue = v?.currentTarget?.value;
      if (newValue !== null) {
        onChange({ ...query, [prop]: { filter: newValue } });
      }
    };
  };

  const onFilterChange = (prop: string) => {
    return (value: string) => {
      if (value !== null) {
        onChange({ ...query, [prop]: { filter: value } });
      }
    };
  };

  const onMinSeverityChange = (option: SelectableValue) => {
    if (option.value !== null) {
      onChange({ ...query, options: { ...query.options, minSeverity: option.value } });
    }
  };

  const onCountByChange = (option: SelectableValue) => {
    if (option.value !== null) {
      onChange({ ...query, countTriggersBy: option.value! });
    }
  };

  const supportsApplications = datasource.zabbix.supportsApplications();

  return (
    <>
      <QueryEditorRow>
        <InlineField label="Count by" labelWidth={12}>
          <Combobox width={24} value={query.countTriggersBy} options={countByOptions} onChange={onCountByChange} />
        </InlineField>
      </QueryEditorRow>
      <QueryEditorRow>
        <PickerFields {...pickerProps} fields={['group', 'host']} />
        {query.countTriggersBy === 'problems' && (
          <InlineField label="Proxy" labelWidth={12}>
            <MetricPicker
              width={24}
              value={query.proxy?.filter}
              options={proxiesOptions}
              isLoading={proxiesLoading}
              onChange={onFilterChange('proxy')}
              createCustomValue={true}
              placeholder="Proxy name"
            />
          </InlineField>
        )}
      </QueryEditorRow>
      <QueryEditorRow>
        {supportsApplications && <PickerFields {...pickerProps} fields={['application']} />}
        {!supportsApplications && countByItems && <PickerFields {...pickerProps} fields={['itemTag']} />}
        {query.countTriggersBy === 'problems' && (
          <>
            <InlineField label="Problem" labelWidth={12}>
              <Input
                width={24}
                defaultValue={query.trigger?.filter}
                placeholder="Problem name"
                onBlur={onTextFilterChange('trigger')}
              />
            </InlineField>
          </>
        )}
        {countByItems && <PickerFields {...pickerProps} fields={['item']} />}
        {!supportsApplications && (
          <InlineField label="Tags" labelWidth={12}>
            <Input
              width={24}
              defaultValue={query.tags?.filter}
              placeholder="tag1:value1, tag2:value2"
              onBlur={onTextFilterChange('tags')}
            />
          </InlineField>
        )}
      </QueryEditorRow>
      <QueryEditorRow>
        <InlineField label="Min severity" labelWidth={12}>
          <Combobox
            width={24}
            value={query.options?.minSeverity}
            options={severityOptions}
            onChange={onMinSeverityChange}
          />
        </InlineField>
        <InlineField label="Count" labelWidth={12}>
          <InlineSwitch
            value={query.options?.count}
            onChange={() => onChange({ ...query, options: { ...query.options, count: !query.options?.count } })}
          />
        </InlineField>
      </QueryEditorRow>
    </>
  );
};
