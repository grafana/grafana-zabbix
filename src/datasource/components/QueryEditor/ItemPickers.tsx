import React from 'react';
import { ZabbixDatasource } from '../../datasource';
import { ItemPickerOptions } from '../../hooks/useItemPickerOptions';
import { ZabbixMetricsQuery } from '../../types/query';
import { PickerFields } from './PickerFields';
import { QueryEditorRow } from './QueryEditorRow';

export interface Props {
  query: ZabbixMetricsQuery;
  datasource: ZabbixDatasource;
  suggestions: ItemPickerOptions;
  onChange: (query: ZabbixMetricsQuery) => void;
}

/** Group, host tag, host, application or item tag, and item pickers shared by the query editors. */
export const ItemPickers = (props: Props) => {
  const supportsApplications = props.datasource.zabbix.supportsApplications();

  return (
    <>
      <QueryEditorRow>
        <PickerFields {...props} fields={['group', 'hostTag', 'host']} />
      </QueryEditorRow>
      <QueryEditorRow>
        <PickerFields {...props} fields={[supportsApplications ? 'application' : 'itemTag', 'item']} />
      </QueryEditorRow>
    </>
  );
};
