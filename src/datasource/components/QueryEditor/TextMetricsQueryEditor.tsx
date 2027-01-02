import React, { FormEvent } from 'react';

import { InlineField, InlineSwitch, Input } from '@grafana/ui';
import { QueryEditorRow } from './QueryEditorRow';
import { PickerFields } from './PickerFields';
import { ZabbixDatasource } from '../../datasource';
import { ZabbixMetricsQuery } from '../../types/query';
import { PickerField, useItemPickerOptions } from '../../hooks/useItemPickerOptions';

const pickerFields: PickerField[] = ['group', 'hostTag', 'host', 'application', 'item'];

export interface Props {
  query: ZabbixMetricsQuery;
  datasource: ZabbixDatasource;
  onChange: (query: ZabbixMetricsQuery) => void;
}

export const TextMetricsQueryEditor = ({ query, datasource, onChange }: Props) => {
  const suggestions = useItemPickerOptions(datasource, query, { fields: pickerFields, itemType: 'text' });
  const pickerProps = { query, datasource, suggestions, onChange };

  const onTextFilterChange = (v: FormEvent<HTMLInputElement>) => {
    const newValue = v?.currentTarget?.value;
    if (newValue !== null) {
      onChange({ ...query, textFilter: newValue });
    }
  };

  return (
    <>
      <QueryEditorRow>
        <PickerFields {...pickerProps} fields={['group', 'hostTag', 'host']} />
      </QueryEditorRow>
      <QueryEditorRow>
        <PickerFields {...pickerProps} fields={['application', 'item']} />
      </QueryEditorRow>
      <QueryEditorRow>
        <InlineField label="Text filter" labelWidth={12}>
          <Input
            width={24}
            defaultValue={query.textFilter}
            onBlur={onTextFilterChange}
            placeholder="Metric text filter"
          />
        </InlineField>
        <InlineField label="Use capture groups" labelWidth={18}>
          <InlineSwitch
            value={query.useCaptureGroups}
            onChange={() => onChange({ ...query, useCaptureGroups: !query.useCaptureGroups })}
          />
        </InlineField>
      </QueryEditorRow>
    </>
  );
};
