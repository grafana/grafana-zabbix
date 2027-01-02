import React, { FormEvent, useCallback } from 'react';

import { Combobox, InlineField, ComboboxOption, Input, RadioButtonGroup } from '@grafana/ui';
import { QueryEditorRow } from './QueryEditorRow';
import { ZabbixDatasource } from '../../datasource';
import * as c from '../../constants';
import { ApmAttributeFilter, LogsSource, ZabbixMetricsQuery } from '../../types/query';
import { ApmAttributeFiltersEditor } from './ApmAttributeFiltersEditor';
import { useItemPickerOptions } from '../../hooks/useItemPickerOptions';
import { ItemPickers } from './ItemPickers';

export interface Props {
  query: ZabbixMetricsQuery;
  datasource: ZabbixDatasource;
  onChange: (query: ZabbixMetricsQuery) => void;
}

export const LogsQueryEditor = ({ query, datasource, onChange }: Props) => {
  const suggestions = useItemPickerOptions(datasource, query, { itemType: 'log' });

  const onTextFilterChange = (v: FormEvent<HTMLInputElement>) => {
    const newValue = v?.currentTarget?.value;
    if (newValue !== null) {
      onChange({ ...query, textFilter: newValue });
    }
  };

  const onApmFilterChange = (prop: string) => {
    return (v: FormEvent<HTMLInputElement>) => {
      const newValue = v?.currentTarget?.value;
      if (newValue !== null) {
        onChange({ ...query, apmFilter: { ...query.apmFilter, [prop]: newValue } });
      }
    };
  };

  const onApmMinSeverityChange = (option: ComboboxOption<number>) => {
    if (option.value !== null) {
      onChange({ ...query, apmFilter: { ...query.apmFilter, minSeverity: option.value } });
    }
  };

  const onApmAttributesChange = useCallback(
    (attributes: ApmAttributeFilter[]) => {
      onChange({ ...query, apmFilter: { ...query.apmFilter, attributes } });
    },
    [onChange, query]
  );

  const logsSource: LogsSource = query.logsSource || c.LOGS_SOURCE_ITEM;
  const apmSupported = datasource.zabbix.supportsApmLogsSync();

  const logsSourceOptions = [
    {
      label: 'Item logs',
      value: c.LOGS_SOURCE_ITEM as LogsSource,
      description: 'History of items with the Log value type',
    },
    {
      label: 'APM logs',
      value: c.LOGS_SOURCE_APM as LogsSource,
      description: apmSupported
        ? 'OpenTelemetry logs collected via APM (Zabbix 8.0+)'
        : 'Requires Zabbix 8.0 or higher',
    },
  ];

  // OTEL SeverityNumber lower bounds
  const minSeverityOptions: Array<ComboboxOption<number>> = [
    { value: 0, label: 'Any' },
    { value: 1, label: 'Trace' },
    { value: 5, label: 'Debug' },
    { value: 9, label: 'Info' },
    { value: 13, label: 'Warn' },
    { value: 17, label: 'Error' },
    { value: 21, label: 'Fatal' },
  ];

  const renderApmLogsEditor = () => {
    return (
      <>
        <QueryEditorRow>
          <InlineField
            label="Service"
            labelWidth={12}
            tooltip="Exact service name (OTEL service.name resource attribute). Supports template variables."
          >
            <Input
              width={24}
              defaultValue={query.apmFilter?.service}
              onBlur={onApmFilterChange('service')}
              placeholder="Service name"
            />
          </InlineField>
          <InlineField label="Min severity" labelWidth={12}>
            <Combobox
              width={16}
              value={query.apmFilter?.minSeverity ?? 0}
              options={minSeverityOptions}
              onChange={onApmMinSeverityChange}
            />
          </InlineField>
        </QueryEditorRow>
        <QueryEditorRow>
          <InlineField
            label="Body"
            labelWidth={12}
            tooltip="Case-insensitive substring match on the log body (server side). Supports template variables."
          >
            <Input
              width={24}
              defaultValue={query.textFilter}
              onBlur={onTextFilterChange}
              placeholder="Text to search in log body"
            />
          </InlineField>
          <InlineField label="Trace ID" labelWidth={12}>
            <Input
              width={24}
              defaultValue={query.apmFilter?.traceId}
              onBlur={onApmFilterChange('traceId')}
              placeholder="Trace ID"
            />
          </InlineField>
        </QueryEditorRow>
        <QueryEditorRow>
          <InlineField
            label="Attributes"
            labelWidth={12}
            tooltip="Filter by OTEL resource, scope, or log record attributes."
          >
            <ApmAttributeFiltersEditor value={query.apmFilter?.attributes} onChange={onApmAttributesChange} />
          </InlineField>
        </QueryEditorRow>
      </>
    );
  };

  return (
    <>
      <QueryEditorRow>
        <InlineField label="Source" labelWidth={12}>
          <RadioButtonGroup
            options={logsSourceOptions}
            value={logsSource}
            onChange={(v: LogsSource) => onChange({ ...query, logsSource: v })}
          />
        </InlineField>
      </QueryEditorRow>
      {logsSource === c.LOGS_SOURCE_APM && renderApmLogsEditor()}
      {logsSource === c.LOGS_SOURCE_ITEM && (
        <>
          <ItemPickers query={query} datasource={datasource} suggestions={suggestions} onChange={onChange} />
          <QueryEditorRow>
            <InlineField
              label="Line filter"
              labelWidth={12}
              tooltip="Regular expression that keeps only matching lines. Zabbix first narrows the lines by the fixed text in the expression. Without fixed text (3 or more characters), only the newest lines are searched, up to the Line limit option."
            >
              <Input
                width={24}
                defaultValue={query.textFilter}
                onBlur={onTextFilterChange}
                placeholder="Regex to filter log lines"
              />
            </InlineField>
          </QueryEditorRow>
        </>
      )}
    </>
  );
};
