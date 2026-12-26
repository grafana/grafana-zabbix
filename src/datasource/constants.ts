// Plugin IDs
export const ZABBIX_PROBLEMS_PANEL_ID = 'alexanderzobnin-zabbix-triggers-panel';
export const ZABBIX_DS_ID = 'alexanderzobnin-zabbix-datasource';

// Data point
export const DATAPOINT_VALUE = 0;
export const DATAPOINT_TS = 1;

// Editor modes
export const MODE_METRICS = '0';
export const MODE_ITSERVICE = '1';
export const MODE_TEXT = '2';
export const MODE_ITEMID = '3';
export const MODE_TRIGGERS = '4';
export const MODE_PROBLEMS = '5';
export const MODE_MACROS = '6';
export const MODE_MULTIMETRIC_TABLE = '7';
// '8' is skipped: a legacy macros mode remapped by migrations for queries without schema (< 11)
export const MODE_LOGS = '9';

// Logs query data sources
export const LOGS_SOURCE_ITEM = 'item';
export const LOGS_SOURCE_APM = 'apm';
export const ZABBIX_APM_MIN_VERSION = '8.0.0';

// Traces query (Zabbix 8.0+ APM)
export const MODE_TRACES = '10';
export const TRACES_MODE_SEARCH = 'search';
export const TRACES_MODE_TRACE_ID = 'traceId';
// apmtrace.get itself looks this far (seconds) outside the time range for spans of a matching trace
export const APM_TRACE_MAX_DURATION = 3600;

// Triggers severity
export const SEV_NOT_CLASSIFIED = 0;
export const SEV_INFORMATION = 1;
export const SEV_WARNING = 2;
export const SEV_AVERAGE = 3;
export const SEV_HIGH = 4;
export const SEV_DISASTER = 5;

export const SHOW_ALL_TRIGGERS = [0, 1];
export const SHOW_ALL_EVENTS = [0, 1];
export const SHOW_OK_EVENTS = 1;

// Acknowledge
export const ZBX_ACK_ACTION_NONE = 0;
export const ZBX_ACK_ACTION_CLOSE = 1;
export const ZBX_ACK_ACTION_ACK = 2;
export const ZBX_ACK_ACTION_ADD_MESSAGE = 4;
export const ZBX_ACK_ACTION_CHANGE_SEVERITY = 8;
// Unacknowledge requires Zabbix 5.0+
export const ZBX_ACK_ACTION_UNACK = 16;
// Suppress/unsuppress require Zabbix 6.2+
export const ZBX_ACK_ACTION_SUPPRESS = 32;
export const ZBX_ACK_ACTION_UNSUPPRESS = 64;
// Rank as cause/symptom require Zabbix 6.4+
export const ZBX_ACK_ACTION_RANK_CAUSE = 128;
export const ZBX_ACK_ACTION_RANK_SYMPTOM = 256;

export const TRIGGER_SEVERITY = [
  { val: 0, text: 'Not classified' },
  { val: 1, text: 'Information' },
  { val: 2, text: 'Warning' },
  { val: 3, text: 'Average' },
  { val: 4, text: 'High' },
  { val: 5, text: 'Disaster' },
];

/** Minimum interval for SLA over time (1 hour) */
export const MIN_SLA_INTERVAL = 3600;

export const RANGE_VARIABLE_VALUE = 'range_series';

export const DEFAULT_ZABBIX_PROBLEMS_LIMIT = 1001;
export const DEFAULT_ZABBIX_LOGS_LIMIT = 1000;
export const DEFAULT_ZABBIX_TRACES_LIMIT = 1000;

export const ITEM_COUNT_WARNING_THRESHOLD = 500;

export const TIME_RANGE_WARNING_THRESHOLD_DAYS = 365;
