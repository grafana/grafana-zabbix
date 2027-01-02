import React, { useCallback } from 'react';
import { InlineField } from '@grafana/ui';
import { MetricPicker } from '../../../components';
import { ZabbixDatasource } from '../../datasource';
import { ItemPickerOptions, PickerField } from '../../hooks/useItemPickerOptions';
import { HostTagFilter, ZabbixMetricsQuery, ZabbixTagEvalType } from '../../types/query';
import { HostTagQueryEditor } from './HostTagQueryEditor';

export interface Props {
  query: ZabbixMetricsQuery;
  datasource: ZabbixDatasource;
  suggestions: ItemPickerOptions;
  /** Pickers to show. They always appear in the same order. */
  fields: PickerField[];
  onChange: (query: ZabbixMetricsQuery) => void;
}

/** Renders the chosen pickers without a row, so that an editor can place its own fields next to them. */
export const PickerFields = ({ query, datasource, suggestions, fields, onChange }: Props) => {
  const onFilterChange = (prop: string) => {
    return (value: string) => {
      if (value !== null) {
        onChange({ ...query, [prop]: { filter: value } });
      }
    };
  };

  const onHostTagFilterChange = useCallback(
    (hostTags: HostTagFilter[]) => {
      onChange({ ...query, hostTags: hostTags });
    },
    [onChange, query]
  );

  const onHostTagEvalTypeChange = useCallback(
    (evalType: ZabbixTagEvalType) => {
      onChange({ ...query, evaltype: evalType });
    },
    [onChange, query]
  );

  return (
    <>
      {fields.includes('group') && (
        <InlineField label="Group" labelWidth={12}>
          <MetricPicker
            width={24}
            value={query.group?.filter}
            options={suggestions.groups.value}
            isLoading={suggestions.groups.loading}
            onChange={onFilterChange('group')}
            placeholder="Group name"
            createCustomValue={true}
          />
        </InlineField>
      )}
      {fields.includes('hostTag') && (
        <InlineField label="Host tag" labelWidth={12}>
          <HostTagQueryEditor
            hostTagOptions={suggestions.hostTags.value?.tagOptions}
            hostTagValueOptions={suggestions.hostTags.value?.valueOptions}
            value={query.hostTags}
            evalTypeValue={query.evaltype}
            hostTagOptionsLoading={suggestions.hostTags.loading}
            onHostTagFilterChange={onHostTagFilterChange}
            onHostTagEvalTypeChange={onHostTagEvalTypeChange}
            version={datasource.zabbix.version}
          />
        </InlineField>
      )}
      {fields.includes('host') && (
        <InlineField label="Host" labelWidth={12}>
          <MetricPicker
            width={24}
            value={query.host?.filter}
            options={suggestions.hosts.value}
            isLoading={suggestions.hosts.loading}
            onChange={onFilterChange('host')}
            placeholder="Host name"
            createCustomValue={true}
          />
        </InlineField>
      )}
      {fields.includes('application') && (
        <InlineField label="Application" labelWidth={12}>
          <MetricPicker
            width={24}
            value={query.application?.filter}
            options={suggestions.applications.value}
            isLoading={suggestions.applications.loading}
            onChange={onFilterChange('application')}
            createCustomValue={true}
            placeholder="Application name"
          />
        </InlineField>
      )}
      {fields.includes('itemTag') && (
        <InlineField label="Item tag" labelWidth={12}>
          <MetricPicker
            width={24}
            value={query.itemTag?.filter}
            options={suggestions.itemTags.value}
            isLoading={suggestions.itemTags.loading}
            onChange={onFilterChange('itemTag')}
            createCustomValue={true}
            placeholder="Item tag name"
          />
        </InlineField>
      )}
      {fields.includes('item') && (
        <InlineField label="Item" labelWidth={12}>
          <MetricPicker
            width={24}
            value={query.item?.filter}
            options={suggestions.items.options}
            isLoading={suggestions.items.loading}
            onChange={onFilterChange('item')}
            createCustomValue={true}
            placeholder="Item name"
          />
        </InlineField>
      )}
    </>
  );
};
