import { DataQuery } from '@grafana/schema';
import * as c from './../constants';
import { HostTagOperatorValue, TagOperatorValue } from 'datasource/components/QueryEditor/types';

export type QueryType =
  | typeof c.MODE_METRICS
  | typeof c.MODE_ITSERVICE
  | typeof c.MODE_TEXT
  | typeof c.MODE_ITEMID
  | typeof c.MODE_TRIGGERS
  | typeof c.MODE_PROBLEMS
  | typeof c.MODE_MACROS
  | typeof c.MODE_MULTIMETRIC_TABLE
  | typeof c.MODE_LOGS
  | typeof c.MODE_INVENTORY;

type BaseQuery = { queryType: QueryType; datasourceUid?: string } & DataQuery;

export type LogsSource = typeof c.LOGS_SOURCE_ITEM | typeof c.LOGS_SOURCE_APM;

// OTEL attribute scopes of the Zabbix 8.0 APM log object (apmlog.get)
export type ApmAttributeScope = 'resource' | 'scope' | 'log';

export interface ApmAttributeFilter {
  scope: ApmAttributeScope;
  key: string;
  value: string;
  // apmlog.get attribute operators: 0 Contains, 1 Equals, 2 Does not contain,
  // 3 Does not equal, 4 Exists, 5 Does not exist
  operator: number;
}

export interface ApmLogsFilter {
  service?: string;
  traceId?: string;
  // OTEL SeverityNumber lower bound (1-24), 0 = any
  minSeverity?: number;
  attributes?: ApmAttributeFilter[];
}

export type ZabbixMetricsQuery = {
  schema: number;
  group: { filter: string; name?: string };
  host: { filter: string; name?: string };
  application: { filter: string; name?: string };
  itemTag: { filter: string; name?: string };
  item: { filter: string; name?: string };
  macro: { filter: string; macro?: string };
  inventoryFields?: string[];
  textFilter: string;
  mode: number;
  itemids: string;
  useCaptureGroups: boolean;
  hostTags?: HostTagFilter[];
  proxy?: { filter: string };
  trigger?: { filter: string };
  itServiceFilter?: string;
  slaFilter?: string;
  slaProperty?: any;
  slaInterval?: string;
  tags?: { filter: string };
  // Structured problem tag filters with per-tag operator (replaces the free-text
  // `tags.filter` for problems queries since query schema 13).
  problemTags?: ProblemTagFilter[];
  triggers?: { minSeverity: number; acknowledged: number; count: boolean };
  countTriggersBy?: 'problems' | 'items' | '';
  evaltype?: ZabbixTagEvalType;
  // Item tag builder rows (replace the free-text `itemTag.filter` since query schema 14) and how
  // they combine. Kept apart from `evaltype`, which belongs to the host tag builder.
  itemTags?: ItemTagFilter[];
  itemTagsEvalType?: ZabbixTagEvalType;
  functions?: MetricFunc[];
  options?: ZabbixQueryOptions;
  // Metrics / Item ID queries: annotate the panel with problems of the queried items' triggers
  problemAnnotations?: ProblemAnnotationsOptions;
  // Mutli-metric table
  tableConfig?: MultiMetricTableConfig;
  // Logs: data source ('item' when absent, for queries saved before APM support)
  logsSource?: LogsSource;
  apmFilter?: ApmLogsFilter;
  // Problems
  showProblems?: ShowProblemTypes;
  // Deprecated
  hostFilter?: string;
  itemFilter?: string;
  macroFilter?: string;
} & BaseQuery;

/**
 * Panel annotations built from the problems of the triggers that reference the
 * items a Metrics or Item ID query returns. Every field is optional so queries
 * saved before this existed keep their behavior.
 */
export interface ProblemAnnotationsOptions {
  /** Unset follows the data source default (`problemAnnotationsByDefault`). */
  enabled?: boolean;
  minSeverity?: number;
  hideAcknowledged?: boolean;
  /**
   * Restricts which of the queried items' triggers are used, matched on the trigger
   * name like the other metric filters: an exact name, a `/regex/` (several triggers,
   * or exclusions with a negative lookahead) or a template variable. Empty or unset
   * means every trigger of the queried items.
   */
  triggerFilter?: string;
}

export interface ZabbixQueryOptions {
  showDisabledItems?: boolean;
  skipEmptyValues?: boolean;
  disableDataAlignment?: boolean;
  useZabbixValueMapping?: boolean;
  useTrends?: 'default' | 'true' | 'false';
  // Problems options
  minSeverity?: number;
  sortProblems?: string;
  acknowledged?: number;
  hostsInMaintenance?: boolean;
  hostProxy?: boolean;
  // When enabled, fetch host interfaces (host.get + selectInterfaces) to show
  // the host IP. Off by default to avoid the extra API call.
  hostIp?: boolean;
  limit?: number;
  useTimeRange?: boolean;
  severities?: number[];
  count?: boolean;
  symptom?: boolean | null; // null = all, true = only symptoms, false = only causes
  // When enabled, fetch each problem's item value at its creation time via
  // history.get. Off by default — it is costly in large environments (issue #2427).
  fetchHistoricalItemValue?: boolean;

  // Annotations
  showOkEvents?: boolean;
  hideAcknowledged?: boolean;
  showHostname?: boolean;
}

export interface MetricFunc {
  text: string;
  params: Array<string | number>;
  def: FuncDef;
  added?: boolean;
}

export interface FuncDef {
  name: string;
  params: ParamDef[];
  defaultParams: Array<string | number>;
  category?: string;
  shortName?: any;
  fake?: boolean;
  version?: string;
  description?: string;
  /**
   * True if the function was not found on the list of available function descriptions.
   */
  unknown?: boolean;
}

export type ParamDef = {
  name: string;
  type: string;
  options?: Array<string | number>;
  multiple?: boolean;
  optional?: boolean;
  version?: string;
};

export enum ShowProblemTypes {
  Problems = 'problems',
  Recent = 'recent',
  History = 'history',
}

export enum ZabbixTagEvalType {
  AndOr = '0',
  Or = '2',
}

export interface HostTagFilter {
  tag: string;
  value: string;
  operator: HostTagOperatorValue;
}

export interface EntityPatternConfig {
  searchType: 'itemName' | 'itemKey';
  pattern: string;
  extractPattern?: string;
  extractedColumns?: Array<{
    name: string;
    groupIndex: number;
  }>;
  // Metadata columns built from item tags. Like extracted columns they identify the row (host plus
  // every metadata value), so the tag should exist on all items matched by the pattern.
  tagColumns?: Array<{
    name: string;
    tag: string;
  }>;
}

export interface MultiMetricTableConfig {
  entityPattern: EntityPatternConfig;
  metrics: MetricColumnConfig[];
  // What a table row represents: 'entityPattern' (default) discovers rows from items matching the
  // entity pattern (LLD-style entities); 'host' produces one row per host, for non-LLD, host-level
  // items (e.g. CPU/Memory utilization per VM) where the host is the only shared identifier.
  rowSource?: 'entityPattern' | 'host';
  showGroupColumn?: boolean;
  showHostColumn?: boolean;
}

export interface MetricColumnConfig {
  columnName: string;
  searchType: 'itemName' | 'itemKey';
  pattern: string;
  // Item value type this column matches: numeric (unsigned/float, default) or text (character/log/text).
  // Text columns always use the "last" aggregation and cannot render sparklines.
  valueType?: 'num' | 'text';
  aggregation: 'last' | 'avg' | 'min' | 'max' | 'sum' | 'median' | 'p95';
  // When true, the backend fetches the full history for this column's items over the
  // panel time range and returns it as an additional time-series frame, so the column
  // can be rendered as a sparkline via Grafana's "Time series to table" transformation.
  showSparkline?: boolean;
}

export interface ProblemTagFilter {
  tag: string;
  value: string;
  operator: TagOperatorValue;
}

// A tag wrapped in slashes is a regex matched against the hosts' "tag: value" item tags.
export type ItemTagFilter = ProblemTagFilter;
