import { css } from '@emotion/css';
import React, { useState, FormEvent, ReactNode } from 'react';
import { GrafanaTheme2, SelectableValue } from '@grafana/data';
import {
  Combobox,
  ComboboxOption,
  Icon,
  InlineField,
  InlineFieldRow,
  InlineSwitch,
  Input,
  Stack,
  useStyles2,
} from '@grafana/ui';
import * as c from '../../constants';
import { ZabbixQueryOptions } from '../../types/query';

const ackOptions: Array<ComboboxOption<number>> = [
  { label: 'all triggers', value: 2 },
  { label: 'unacknowledged', value: 0 },
  { label: 'acknowledged', value: 1 },
];

const sortOptions: Array<ComboboxOption<string>> = [
  { label: 'Default', value: 'default' },
  { label: 'Last change', value: 'lastchange' },
  { label: 'Severity', value: 'severity' },
];

const trendsOptions: Array<ComboboxOption<string>> = [
  { label: 'Default', value: 'default' },
  { label: 'True', value: 'true' },
  { label: 'False', value: 'false' },
];

interface Props {
  queryType: string;
  queryOptions: ZabbixQueryOptions;
  directDB?: boolean;
  onChange: (options: ZabbixQueryOptions) => void;
}

export const QueryOptionsEditor = ({ queryType, queryOptions, directDB, onChange }: Props) => {
  const [isOpen, setIsOpen] = useState(false);
  const styles = useStyles2(getStyles);

  const onLimitChange = (v: FormEvent<HTMLInputElement>) => {
    const newValue = Number(v?.currentTarget?.value);
    if (newValue !== null) {
      onChange({ ...queryOptions, limit: newValue });
    }
  };

  const onPropChange = (prop: string) => {
    return (option: SelectableValue) => {
      if (option.value !== null) {
        onChange({ ...queryOptions, [prop]: option.value });
      }
    };
  };

  const renderClosed = () => {
    return (
      <>
        <Stack>
          {!isOpen && <Icon name="angle-right" />}
          {isOpen && <Icon name="angle-down" />}
          <span className={styles.label}>Options</span>
          <div className={styles.options}>{renderOptions()}</div>
        </Stack>
      </>
    );
  };

  const renderOptions = () => {
    const elements: ReactNode[] = [];
    for (const key in queryOptions) {
      if (queryOptions.hasOwnProperty(key)) {
        const value = queryOptions[key];
        if (value === true && value !== '' && value !== null && value !== undefined) {
          elements.push(<span className={styles.optionContainer} key={key}>{`${key} = ${value}`}</span>);
        }
      }
    }
    return elements;
  };

  const renderEditor = () => {
    return (
      <div className={styles.editorContainer}>
        {queryType === c.MODE_METRICS && renderMetricOptions()}
        {queryType === c.MODE_ITEMID && renderMetricOptions()}
        {queryType === c.MODE_ITSERVICE && renderMetricOptions()}
        {queryType === c.MODE_TEXT && renderTextMetricsOptions()}
        {queryType === c.MODE_LOGS && renderLogsOptions()}
        {queryType === c.MODE_PROBLEMS && renderProblemsOptions()}
        {queryType === c.MODE_TRIGGERS && renderTriggersOptions()}
      </div>
    );
  };

  const renderMetricOptions = () => {
    return (
      <>
        <InlineField label="Trends" labelWidth={24}>
          <Combobox
            width={16}
            value={queryOptions.useTrends}
            options={trendsOptions}
            onChange={onPropChange('useTrends')}
          />
        </InlineField>
        <InlineField label="Show disabled items" labelWidth={24}>
          <InlineSwitch
            value={queryOptions.showDisabledItems}
            onChange={() => onChange({ ...queryOptions, showDisabledItems: !queryOptions.showDisabledItems })}
          />
        </InlineField>
        <InlineField label="Use Zabbix value mapping" labelWidth={24}>
          <InlineSwitch
            value={queryOptions.useZabbixValueMapping}
            onChange={() => onChange({ ...queryOptions, useZabbixValueMapping: !queryOptions.useZabbixValueMapping })}
          />
        </InlineField>
        <InlineField label="Disable data alignment" labelWidth={24}>
          <InlineSwitch
            value={queryOptions.disableDataAlignment}
            onChange={() => onChange({ ...queryOptions, disableDataAlignment: !queryOptions.disableDataAlignment })}
          />
        </InlineField>
        {queryType !== c.MODE_ITSERVICE && !directDB && (
          <InlineField
            label="Carry last value forward"
            labelWidth={24}
            tooltip="Keep each value until the next one, starting with the last value from up to 7 days before the time range. Use it for items that discard unchanged values. An item that stopped reporting looks the same as an unchanged one."
          >
            <InlineSwitch
              data-testid="zabbix-carry-last-value"
              value={queryOptions.carryLastValue}
              onChange={() => onChange({ ...queryOptions, carryLastValue: !queryOptions.carryLastValue })}
            />
          </InlineField>
        )}
      </>
    );
  };

  const renderTextMetricsOptions = () => {
    return (
      <>
        <InlineField label="Show disabled items" labelWidth={24}>
          <InlineSwitch
            value={queryOptions.showDisabledItems}
            onChange={() => onChange({ ...queryOptions, showDisabledItems: !queryOptions.showDisabledItems })}
          />
        </InlineField>
        <InlineField label="Use Zabbix value mapping" labelWidth={24}>
          <InlineSwitch
            value={queryOptions.useZabbixValueMapping}
            onChange={() => onChange({ ...queryOptions, useZabbixValueMapping: !queryOptions.useZabbixValueMapping })}
          />
        </InlineField>
      </>
    );
  };

  const renderLogsOptions = () => {
    return (
      <>
        <InlineField label="Show disabled items" labelWidth={24}>
          <InlineSwitch
            value={queryOptions.showDisabledItems}
            onChange={() => onChange({ ...queryOptions, showDisabledItems: !queryOptions.showDisabledItems })}
          />
        </InlineField>
        <InlineField
          label="Line limit"
          labelWidth={24}
          tooltip="Maximum number of log lines to return. The most recent lines within the time range are kept."
        >
          <Input width={12} type="number" defaultValue={queryOptions.limit} onBlur={onLimitChange} />
        </InlineField>
      </>
    );
  };

  const renderProblemsOptions = () => {
    return (
      <>
        <InlineField label="Acknowledged" labelWidth={24}>
          <Combobox
            width={24}
            value={queryOptions.acknowledged}
            options={ackOptions}
            onChange={onPropChange('acknowledged')}
          />
        </InlineField>
        <InlineField label="Sort by" labelWidth={24}>
          <Combobox
            width={24}
            value={queryOptions.sortProblems}
            options={sortOptions}
            onChange={onPropChange('sortProblems')}
          />
        </InlineField>
        <InlineField label="Use time range" labelWidth={24}>
          <InlineSwitch
            value={queryOptions.useTimeRange}
            onChange={() => onChange({ ...queryOptions, useTimeRange: !queryOptions.useTimeRange })}
          />
        </InlineField>
        <InlineField
          label="Suppressed problems"
          labelWidth={24}
          tooltip="Include problems suppressed in Zabbix, either by a maintenance period or manually (Zabbix 6.2+). Disabled by default."
        >
          <InlineSwitch
            value={queryOptions.hostsInMaintenance}
            onChange={() => onChange({ ...queryOptions, hostsInMaintenance: !queryOptions.hostsInMaintenance })}
          />
        </InlineField>
        <InlineField label="Host proxy" labelWidth={24}>
          <InlineSwitch
            value={queryOptions.hostProxy}
            onChange={() => onChange({ ...queryOptions, hostProxy: !queryOptions.hostProxy })}
          />
        </InlineField>
        <InlineField
          label="Host IP"
          labelWidth={24}
          tooltip="Fetch host interfaces to show the host IP address. Requires an additional API call. Disabled by default."
        >
          <InlineSwitch
            data-testid="zabbix-problems-host-ip"
            value={queryOptions.hostIp}
            onChange={() => onChange({ ...queryOptions, hostIp: !queryOptions.hostIp })}
          />
        </InlineField>
        <InlineField
          label="Item value at problem time"
          labelWidth={24}
          tooltip="Resolve each problem's item value at its creation time via history.get (for {ITEM.VALUE} / operational data). May impact performance in large environments with many active problems. Disabled by default."
        >
          <InlineSwitch
            data-testid="zabbix-problems-fetch-historical-value"
            value={queryOptions.fetchHistoricalItemValue}
            onChange={() =>
              onChange({ ...queryOptions, fetchHistoricalItemValue: !queryOptions.fetchHistoricalItemValue })
            }
          />
        </InlineField>
        <InlineField label="Limit" labelWidth={24}>
          <Input width={12} type="number" defaultValue={queryOptions.limit} onBlur={onLimitChange} />
        </InlineField>
      </>
    );
  };

  const renderTriggersOptions = () => {
    return (
      <>
        <InlineField label="Acknowledged" labelWidth={24}>
          <Combobox
            width={24}
            value={queryOptions.acknowledged}
            options={ackOptions}
            onChange={onPropChange('acknowledged')}
          />
        </InlineField>
        <InlineField label="Use time range" labelWidth={24}>
          <InlineSwitch
            value={queryOptions.useTimeRange}
            onChange={() => onChange({ ...queryOptions, useTimeRange: !queryOptions.useTimeRange })}
          />
        </InlineField>
      </>
    );
  };

  return (
    <>
      <InlineFieldRow style={{ alignItems: 'center' }}>
        <div className={styles.container} onClick={() => setIsOpen(!isOpen)}>
          {renderClosed()}
        </div>
      </InlineFieldRow>
      <InlineFieldRow>{isOpen && renderEditor()}</InlineFieldRow>
    </>
  );
};

const getStyles = (theme: GrafanaTheme2) => ({
  container: css({
    backgroundColor: theme.colors.background.secondary,
    borderRadius: theme.shape.radius.default,
    marginRight: theme.spacing(0.5),
    marginBottom: theme.spacing(0.5),
    padding: `0 ${theme.spacing(1)}`,
    height: theme.spacing(4),
    width: `100%`,
    display: 'flex',
    alignItems: 'center',
  }),
  label: css({
    color: theme.colors.info.text,
    fontWeight: theme.typography.fontWeightMedium,
    cursor: 'pointer',
  }),
  options: css({
    color: theme.colors.text.disabled,
    fontSize: theme.typography.bodySmall.fontSize,
    display: 'flex',
    alignItems: 'center',
  }),
  optionContainer: css({
    marginRight: theme.spacing(2),
  }),
  editorContainer: css({
    display: 'flex',
    flexDirection: 'column',
    marginLeft: theme.spacing(4),
  }),
});
