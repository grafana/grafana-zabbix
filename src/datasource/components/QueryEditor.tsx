import React, { useEffect, useState } from 'react';
import { QueryEditorProps } from '@grafana/data';
import { Combobox, ComboboxOption, InlineField, Stack } from '@grafana/ui';
import * as c from '../constants';
import { migrate, DS_QUERY_SCHEMA } from '../migrations';
import { ZabbixDatasource } from '../datasource';
import {
  MetricsSource,
  ShowProblemTypes,
  ZabbixMetricsQuery,
  ZabbixQueryOptions,
  ZabbixTagEvalType,
  QueryType,
} from '../types/query';
import { ZabbixDSOptions } from '../types/config';
import { ApmMetricsQueryEditor } from './QueryEditor/ApmMetricsQueryEditor';
import { MetricsQueryEditor } from './QueryEditor/MetricsQueryEditor';
import { QueryFunctionsEditor } from './QueryEditor/QueryFunctionsEditor';
import { QueryOptionsEditor } from './QueryEditor/QueryOptionsEditor';
import { TextMetricsQueryEditor } from './QueryEditor/TextMetricsQueryEditor';
import { LogsQueryEditor } from './QueryEditor/LogsQueryEditor';
import { ProblemsQueryEditor } from './QueryEditor/ProblemsQueryEditor';
import { ItemIdQueryEditor } from './QueryEditor/ItemIdQueryEditor';
import { ServicesQueryEditor } from './QueryEditor/ServicesQueryEditor';
import { TriggersQueryEditor } from './QueryEditor/TriggersQueryEditor';
import { UserMacrosQueryEditor } from './QueryEditor/UserMacrosQueryEditor';
import { QueryEditorRow } from './QueryEditor/QueryEditorRow';
import { ItemCountWarning } from './ItemCountWarning';
import { TimeRangeWarning } from './TimeRangeWarning';
import { MultiMetricTableQueryEditor } from './QueryEditor/MultiMetricTableQueryEditor';

const zabbixQueryTypeOptions: Array<ComboboxOption<QueryType>> = [
  {
    value: c.MODE_METRICS,
    label: 'Metrics',
    description: 'Query numeric metrics',
  },
  {
    value: c.MODE_TEXT,
    label: 'Text',
    description: 'Query text data',
  },
  {
    value: c.MODE_LOGS,
    label: 'Logs',
    description: 'Query log items',
  },
  {
    value: c.MODE_ITSERVICE,
    label: 'Services',
    description: 'Query services SLA',
  },
  {
    value: c.MODE_ITEMID,
    label: 'Item Id',
    description: 'Query metrics by item ids',
  },
  {
    value: c.MODE_TRIGGERS,
    label: 'Triggers',
    description: 'Count triggers',
  },
  {
    value: c.MODE_PROBLEMS,
    label: 'Problems',
    description: 'Query problems',
  },
  {
    value: c.MODE_MACROS,
    label: 'User macros',
    description: 'User Macros',
  },
  {
    value: c.MODE_MULTIMETRIC_TABLE,
    label: 'Multi-metric Table',
    description: 'Query multiple metrics as table columns',
  },
];

const metricsSourceOptions: Array<ComboboxOption<MetricsSource>> = [
  {
    value: c.METRICS_SOURCE_ITEM,
    label: 'Items',
    description: 'Numeric Zabbix items',
  },
  {
    value: c.METRICS_SOURCE_APM,
    label: 'APM metrics',
    description: 'OpenTelemetry metrics (Zabbix 8.0+)',
  },
];

const getDefaultQuery: () => Partial<ZabbixMetricsQuery> = () => ({
  schema: DS_QUERY_SCHEMA,
  queryType: c.MODE_METRICS,
  group: { filter: '' },
  host: { filter: '' },
  application: { filter: '' },
  itemTag: { filter: '' },
  item: { filter: '' },
  macro: { filter: '' },
  functions: [],
  trigger: { filter: '' },
  countTriggersBy: '',
  tags: { filter: '' },
  proxy: { filter: '' },
  textFilter: '',
  evaltype: ZabbixTagEvalType.AndOr,
  options: {
    showDisabledItems: false,
    skipEmptyValues: false,
    disableDataAlignment: false,
    useZabbixValueMapping: false,
    useTrends: 'default',
    count: false,
  },
  tableConfig: {
    entityPattern: { searchType: 'itemName', pattern: '', extractNameRegex: '' },
    metrics: [],
  },
  table: {
    skipEmptyValues: false,
  },
});

function getSLAQueryDefaults(): Partial<ZabbixMetricsQuery> {
  return {
    itServiceFilter: '',
    slaFilter: '',
    slaProperty: 'sla',
    slaInterval: 'none',
  };
}

function getLogsQueryDefaults(): Partial<ZabbixMetricsQuery> {
  return {
    logsSource: c.LOGS_SOURCE_ITEM,
    options: {
      limit: c.DEFAULT_ZABBIX_LOGS_LIMIT,
    },
  };
}

function getProblemsQueryDefaults(): Partial<ZabbixMetricsQuery> {
  return {
    showProblems: ShowProblemTypes.Problems,
    options: {
      minSeverity: 0,
      sortProblems: 'default',
      acknowledged: 2,
      hostsInMaintenance: false,
      hostProxy: false,
      limit: c.DEFAULT_ZABBIX_PROBLEMS_LIMIT,
      useTimeRange: false,
      count: false,
    },
  };
}

export interface ZabbixQueryEditorProps extends QueryEditorProps<
  ZabbixDatasource,
  ZabbixMetricsQuery,
  ZabbixDSOptions
> {}

export const QueryEditor = ({
  query: queryProp,
  datasource,
  onChange,
  onRunQuery,
  range,
  data,
}: ZabbixQueryEditorProps) => {
  const [itemCount, setItemCount] = useState(0);
  const queryDefaults = getDefaultQuery();
  let query: ZabbixMetricsQuery = { ...queryDefaults, ...queryProp };
  query.options = { ...queryDefaults.options, ...query.options };
  const { queryType } = query;
  if (queryType === c.MODE_PROBLEMS || queryType === c.MODE_TRIGGERS) {
    const defaults = getProblemsQueryDefaults();
    query = { ...defaults, ...query };
    query.options = { ...defaults.options, ...query.options };
  }
  if (queryType === c.MODE_ITSERVICE) {
    query = { ...getSLAQueryDefaults(), ...query };
  }
  if (queryType === c.MODE_LOGS) {
    const defaults = getLogsQueryDefaults();
    query = { ...defaults, ...query };
    query.options = { ...defaults.options, ...query.options };
    query.options.limit = query.options.limit ?? c.DEFAULT_ZABBIX_LOGS_LIMIT;
  }

  // Migrate query on load
  useEffect(() => {
    const migratedQuery = migrate(query);
    onChange(migratedQuery);
  }, []);

  const onPropChange = (prop: string) => {
    return (option: ComboboxOption) => {
      if (option.value !== null) {
        onChangeInternal({ ...query, [prop]: option.value });
      }
    };
  };

  const onChangeInternal = (query: ZabbixMetricsQuery) => {
    onChange(query);
    onRunQuery();
  };

  const onOptionsChange = (options: ZabbixQueryOptions) => {
    onChangeInternal({ ...query, options });
  };

  const isApmMetrics = queryType === c.MODE_METRICS && query.metricsSource === c.METRICS_SOURCE_APM;
  // The source is offered on Zabbix 8.0+, and for a query that already uses APM metrics
  const showMetricsSource =
    queryType === c.MODE_METRICS && (isApmMetrics || datasource.zabbix.supportsApmMetricsSync());

  const onMetricsSourceChange = (option: ComboboxOption<MetricsSource>) => {
    onChangeInternal({ ...query, metricsSource: option.value });
  };

  const renderApmMetricsEditor = () => {
    return (
      <>
        <ApmMetricsQueryEditor query={query} datasource={datasource} range={range} onChange={onChangeInternal} />
        <QueryFunctionsEditor query={query} onChange={onChangeInternal} />
      </>
    );
  };

  const renderMetricsEditor = () => {
    return (
      <>
        <MetricsQueryEditor
          query={query}
          datasource={datasource}
          onChange={onChangeInternal}
          onItemCountChange={setItemCount}
        />
        <QueryFunctionsEditor query={query} onChange={onChangeInternal} />
      </>
    );
  };

  const renderItemIdsEditor = () => {
    return (
      <>
        <ItemIdQueryEditor query={query} onChange={onChangeInternal} />
        <QueryFunctionsEditor query={query} onChange={onChangeInternal} />
      </>
    );
  };

  const renderTextMetricsEditor = () => {
    return (
      <>
        <TextMetricsQueryEditor query={query} datasource={datasource} onChange={onChangeInternal} />
      </>
    );
  };

  const renderLogsEditor = () => {
    return (
      <>
        <LogsQueryEditor query={query} datasource={datasource} onChange={onChangeInternal} />
      </>
    );
  };

  const renderITServicesEditor = () => {
    return (
      <>
        <ServicesQueryEditor query={query} datasource={datasource} onChange={onChangeInternal} />
        <QueryFunctionsEditor query={query} onChange={onChangeInternal} />
      </>
    );
  };

  const renderProblemsEditor = () => {
    return <ProblemsQueryEditor query={query} datasource={datasource} onChange={onChangeInternal} data={data} />;
  };

  const renderTriggersEditor = () => {
    return <TriggersQueryEditor query={query} datasource={datasource} onChange={onChangeInternal} />;
  };

  const renderUserMacrosEditor = () => {
    return <UserMacrosQueryEditor query={query} datasource={datasource} onChange={onChangeInternal} />;
  };

  const renderMultiMetricTableEditor = () => {
    return <MultiMetricTableQueryEditor query={query} datasource={datasource} onChange={onChangeInternal} />;
  };

  return (
    <Stack direction="column">
      {queryType === c.MODE_METRICS && !isApmMetrics && <ItemCountWarning itemCount={itemCount} />}
      <TimeRangeWarning timeRange={range} />
      <QueryEditorRow>
        <InlineField label="Query type" labelWidth={12}>
          <Combobox<QueryType>
            width={24}
            value={queryType}
            options={zabbixQueryTypeOptions}
            onChange={onPropChange('queryType')}
          />
        </InlineField>
        {showMetricsSource && (
          <InlineField
            label="Source"
            labelWidth={12}
            tooltip="Items: numeric Zabbix items. APM metrics: OpenTelemetry metrics collected by Zabbix 8.0+."
          >
            <Combobox<MetricsSource>
              width={24}
              value={query.metricsSource ?? c.METRICS_SOURCE_ITEM}
              options={metricsSourceOptions}
              onChange={onMetricsSourceChange}
            />
          </InlineField>
        )}
      </QueryEditorRow>
      {queryType === c.MODE_METRICS && !isApmMetrics && renderMetricsEditor()}
      {isApmMetrics && renderApmMetricsEditor()}
      {queryType === c.MODE_ITEMID && renderItemIdsEditor()}
      {queryType === c.MODE_TEXT && renderTextMetricsEditor()}
      {queryType === c.MODE_LOGS && renderLogsEditor()}
      {queryType === c.MODE_ITSERVICE && renderITServicesEditor()}
      {queryType === c.MODE_PROBLEMS && renderProblemsEditor()}
      {queryType === c.MODE_TRIGGERS && renderTriggersEditor()}
      {queryType === c.MODE_MACROS && renderUserMacrosEditor()}
      {queryType === c.MODE_MULTIMETRIC_TABLE && renderMultiMetricTableEditor()}
      {/* Item options (trends, value mapping, disabled items) do not apply to APM metrics */}
      {!isApmMetrics && (
        <QueryOptionsEditor queryType={queryType} queryOptions={query.options} onChange={onOptionsChange} />
      )}
    </Stack>
  );
};
