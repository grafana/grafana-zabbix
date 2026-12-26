import {
  createDataFrame,
  DataFrame,
  dataFrameFromJSON,
  DataFrameJSON,
  DataFrameType,
  DataQueryResponse,
  Field,
  FieldType,
  getTimeField,
  MutableDataFrame,
  MutableField,
  TIME_SERIES_TIME_FIELD_NAME,
  TIME_SERIES_VALUE_FIELD_NAME,
} from '@grafana/data';
import _ from 'lodash';
import * as c from './constants';
import { ZBXGroup, ZBXTrigger } from './types';
import { ZabbixMetricsQuery } from './types/query';
import * as utils from './utils';

/**
 * Convert Zabbix API history.get response to Grafana format
 *
 * @return {Array}            Array of timeseries in Grafana format
 *                            {
 *                               target: "Metric name",
 *                               datapoints: [[<value>, <unixtime>], ...]
 *                            }
 */
function convertHistory(history, items, addHostName, convertPointCallback) {
  /**
   * Response should be in the format:
   * data: [
   *          {
   *             target: "Metric name",
   *             datapoints: [[<value>, <unixtime>], ...]
   *          }, ...
   *       ]
   */

  // Group history by itemid
  const grouped_history = _.groupBy(history, 'itemid');
  const hosts = _.uniqBy(_.flatten(_.map(items, 'hosts')), 'hostid'); //uniqBy is needed to deduplicate

  return _.map(grouped_history, (hist, itemid) => {
    const item = _.find(items, { itemid: itemid }) as any;
    let alias = item.name;

    // Add scopedVars for using in alias functions
    const scopedVars: any = {
      __zbx_item: { value: item.name },
      __zbx_item_name: { value: item.name },
      __zbx_item_key: { value: item.key_ },
      __zbx_item_interval: { value: item.delay },
    };

    utils.addItemTagScopedVars(scopedVars, item.tags);

    if (_.keys(hosts).length > 0) {
      const host = _.find(hosts, { hostid: item.hostid });
      scopedVars['__zbx_host'] = { value: host.host };
      scopedVars['__zbx_host_name'] = { value: host.name };
      scopedVars['__zbx_host_id'] = { value: host.id };

      // Only add host when multiple hosts selected
      if (_.keys(hosts).length > 1 && addHostName) {
        alias = host.name + ': ' + alias;
      }
    }

    return {
      target: alias,
      datapoints: _.map(hist, convertPointCallback),
      scopedVars,
      item,
    };
  });
}

function handleMacro(macros, target): MutableDataFrame {
  const frame = new MutableDataFrame({
    refId: target.refId,
    name: 'macros',
    fields: [
      { name: 'Host', type: FieldType.string },
      { name: 'Macros', type: FieldType.string },
      { name: TIME_SERIES_VALUE_FIELD_NAME, type: FieldType.string },
    ],
  });

  for (let i = 0; i < macros.length; i++) {
    const m = macros[i];
    const dataRow: any = {
      Host: m.hosts[0]!.name,
      Macros: m.macro,
      [TIME_SERIES_VALUE_FIELD_NAME]: m.value,
    };
    frame.add(dataRow);
  }
  return frame;
}

export function seriesToDataFrame(
  timeseries,
  target: ZabbixMetricsQuery,
  valueMappings?: any[],
  fieldType?: FieldType
): MutableDataFrame {
  const { datapoints, scopedVars, target: seriesName, item } = timeseries;

  const timeFiled: Field = {
    name: TIME_SERIES_TIME_FIELD_NAME,
    type: FieldType.time,
    config: {
      custom: {},
    },
    values: datapoints.map((p) => p[c.DATAPOINT_TS]),
  };

  let values: number[] | string[];
  if (fieldType === FieldType.string) {
    values = datapoints.map((p) => p[c.DATAPOINT_VALUE]);
  } else {
    values = datapoints.map((p) => p[c.DATAPOINT_VALUE]);
  }

  const valueFiled: Field = {
    name: TIME_SERIES_VALUE_FIELD_NAME,
    type: fieldType ?? FieldType.number,
    labels: {},
    config: {
      displayNameFromDS: seriesName,
      custom: {},
    },
    values,
  };

  if (scopedVars) {
    timeFiled.config.custom = {
      itemInterval: scopedVars['__zbx_item_interval']?.value,
    };

    valueFiled.labels = {
      host: scopedVars['__zbx_host_name']?.value,
      item: scopedVars['__zbx_item']?.value,
      item_key: scopedVars['__zbx_item_key']?.value,
    };

    valueFiled.config.custom = {
      itemInterval: scopedVars['__zbx_item_interval']?.value,
      scopedVars,
    };
  }

  if (item) {
    // Try to use unit configured in Zabbix
    const unit = utils.convertZabbixUnit(item.units);
    if (unit) {
      console.log(`Datasource: unit detected: ${unit} (${item.units})`);
      valueFiled.config.unit = unit;

      if (unit === 'percent') {
        valueFiled.config.min = 0;
        valueFiled.config.max = 100;
      }
    }

    // Try to use value mapping from Zabbix
    const mappings = utils.getValueMapping(item, valueMappings);
    if (mappings && target.options?.useZabbixValueMapping) {
      console.log(`Datasource: using Zabbix value mapping`);
      valueFiled.config.mappings = mappings;
    }
  }

  const fields: Field[] = [timeFiled, valueFiled];

  const frame: DataFrame = {
    name: seriesName,
    refId: target.refId,
    fields,
    length: datapoints.length,
  };

  const mutableFrame = new MutableDataFrame(frame);
  return mutableFrame;
}

// Converts DataResponse to the format which backend works with (for data processing)
export function dataResponseToTimeSeries(response: DataFrameJSON[], items, request) {
  const series = [];
  if (response.length === 0) {
    return [];
  }

  for (const frameJSON of response) {
    const frame = dataFrameFromJSON(frameJSON);
    const { timeField, timeIndex } = getTimeField(frame);
    for (let i = 0; i < frame.fields.length; i++) {
      const field = frame.fields[i];
      if (i === timeIndex || !field.values || !field.values.length) {
        continue;
      }

      const s = [];
      for (let j = 0; j < field.values.length; j++) {
        const v = field.values.get(j);
        if (v !== null) {
          s.push({ time: timeField.values.get(j) / 1000, value: v });
        }
      }

      const itemid = field.name;
      const item = _.find(items, { itemid: itemid });

      // Convert interval to nanoseconds in order to unmarshall it on the backend to time.Duration
      let interval = request.intervalMs * 1000000;
      const itemInterval = utils.parseItemInterval(item.delay) * 1000000;
      // Provided interval is using for the data alignment, so it shouldn't be less than item update interval
      interval = Math.max(interval, itemInterval);
      if (interval === 0) {
        interval = null;
      }

      let seriesName = item.name;
      if (item.hosts?.length > 0) {
        seriesName = `${item.hosts[0].name}: ${seriesName}`;
      }

      const timeSeriesData = {
        ts: s,
        meta: {
          name: seriesName,
          item,
          interval,
        },
      };

      series.push(timeSeriesData);
    }
  }

  return series;
}

// Get units from Zabbix
export function convertZabbixUnits(response: DataQueryResponse) {
  for (let i = 0; i < response.data.length; i++) {
    const frame: DataFrame = response.data[i];
    for (const field of frame.fields) {
      const zabbixUnits = field.config.custom?.units;
      if (zabbixUnits) {
        const unit = utils.convertZabbixUnit(zabbixUnits);
        if (unit) {
          field.config.unit = unit;

          if (unit === 'percent') {
            field.config.min = 0;
            field.config.max = 100;
          }
        }
      }
    }
  }
  return response;
}

export function itServiceResponseToTimeSeries(response: any, interval) {
  const series = [];
  if (response.length === 0) {
    return [];
  }

  for (const s of response) {
    const ts = [];

    if (!s.datapoints) {
      continue;
    }

    const dp = s.datapoints;
    for (let i = 0; i < dp.length; i++) {
      ts.push({ time: dp[i][1] / 1000, value: dp[i][0] });
    }

    // Convert interval to nanoseconds in order to unmarshall it on the backend to time.Duration
    let intervalNS = utils.parseItemInterval(interval) * 1000000;
    if (intervalNS === 0) {
      intervalNS = null;
    }

    const timeSeriesData = {
      ts: ts,
      meta: {
        name: s.target,
        interval: null,
        item: {},
      },
    };

    series.push(timeSeriesData);
  }

  return series;
}

export function isConvertibleToWide(data: DataFrame[]): boolean {
  if (!data || data.length < 2) {
    return false;
  }

  const first = data[0].fields.find((f) => f.type === FieldType.time);
  if (!first) {
    return false;
  }

  for (let i = 1; i < data.length; i++) {
    const timeField = data[i].fields.find((f) => f.type === FieldType.time);
    // A frame without a time field, such as a Multi-metric Table, can't join a wide time series.
    if (!timeField) {
      return false;
    }

    for (let j = 0; j < Math.min(data.length, 2); j++) {
      if (timeField.values.get(j) !== first.values.get(j)) {
        return false;
      }
    }
  }

  return true;
}

export function alignFrames(data: MutableDataFrame[]): MutableDataFrame[] {
  if (!data || data.length === 0) {
    return data;
  }

  // Get oldest time stamp for all frames
  let minTimestamp = data[0].fields.find((f) => f.name === TIME_SERIES_TIME_FIELD_NAME).values.get(0);
  for (let i = 0; i < data.length; i++) {
    const timeField = data[i].fields.find((f) => f.name === TIME_SERIES_TIME_FIELD_NAME);
    const firstTs = timeField.values.get(0);
    if (firstTs < minTimestamp) {
      minTimestamp = firstTs;
    }
  }

  return data.map((frame) => {
    const timeField = frame.fields.find((f) => f.name === TIME_SERIES_TIME_FIELD_NAME);
    const firstTs = timeField.values.get(0);
    if (firstTs <= minTimestamp) {
      return frame;
    }

    const missingTimestamps = [];
    const frameInterval: number = timeField.config.custom?.itemInterval;
    for (let j = minTimestamp; j < firstTs; j += frameInterval) {
      missingTimestamps.push(j);
    }
    if (!missingTimestamps.length) {
      return frame;
    }

    console.log('Data frames: adding missing points');
    const missingValues = missingTimestamps.map(() => null);

    // All fields of a frame must stay the same length, so pad every one of them and not
    // just the first value field (a frame may hold more than one series, e.g. SLI). The
    // frame is rebuilt because MutableDataFrame caches the first field's values, so
    // assigning to field.values leaves frame.length stale.
    return new MutableDataFrame({
      name: frame.name,
      refId: frame.refId,
      meta: frame.meta,
      fields: frame.fields.map((field) => ({
        ...field,
        values: (field === timeField ? missingTimestamps : missingValues).concat(field.values.toArray()),
      })),
    });
  });
}

export function convertToWide(data: MutableDataFrame[]): DataFrame[] {
  const maxLengthIndex = getLongestFrame(data);
  const timeField = data[maxLengthIndex].fields.find((f) => f.type === FieldType.time);
  if (!timeField) {
    return [];
  }

  const fields: MutableField[] = [timeField];

  for (let i = 0; i < data.length; i++) {
    let valueField = data[i].fields.find((f) => f.name === TIME_SERIES_VALUE_FIELD_NAME);
    if (data[i].name === 'SLI') {
      valueField = data[i].fields.find((f) => f.type === FieldType.number);
    }
    if (!valueField) {
      continue;
    }

    valueField.name = data[i].name;

    // Add null value to the end if series is shifted by 1 time frame
    if (timeField.values.length - valueField.values.length === 1) {
      valueField.values.add(null);
    }
    fields.push(valueField);
  }

  const frame: DataFrame = {
    refId: data[maxLengthIndex].refId,
    name: 'wide',
    fields,
    length: timeField.values.length,
  };

  return [frame];
}

function getLongestFrame(data: MutableDataFrame[]): number {
  let maxLengthIndex = 0;
  let maxLength = 0;
  for (let i = 0; i < data.length; i++) {
    const timeField = data[i].fields.find((f) => f.type === FieldType.time);
    if (timeField.values.length > maxLength) {
      maxLength = timeField.values.length;
      maxLengthIndex = i;
    }
  }

  return maxLengthIndex;
}

function sortTimeseries(timeseries) {
  // Sort trend data, issue #202
  _.forEach(timeseries, (series) => {
    series.datapoints = _.sortBy(series.datapoints, (point) => point[c.DATAPOINT_TS]);
  });
  return timeseries;
}

function handleHistory(history, items, addHostName = true) {
  return convertHistory(history, items, addHostName, convertHistoryPoint);
}

function handleTrends(history, items, valueType, addHostName = true) {
  const convertPointCallback = _.partial(convertTrendPoint, valueType);
  return convertHistory(history, items, addHostName, convertPointCallback);
}

function handleText(history, items, target, addHostName = true) {
  const convertTextCallback = _.partial(convertText, target);
  return convertHistory(history, items, addHostName, convertTextCallback);
}

// OTEL SeverityText to Grafana log level (apmlog.get severity_text, case-insensitive)
const OTEL_SEVERITY_TEXT_TO_LEVEL: { [key: string]: string } = {
  trace: 'trace',
  debug: 'debug',
  info: 'info',
  information: 'info',
  warn: 'warning',
  warning: 'warning',
  error: 'error',
  err: 'error',
  fatal: 'critical',
  critical: 'critical',
};

// OTEL SeverityNumber (1-24) to Grafana log level: 1-4 TRACE, 5-8 DEBUG,
// 9-12 INFO, 13-16 WARN, 17-20 ERROR, 21-24 FATAL. 0/unknown = let Grafana infer.
function otelSeverityNumberToLevel(severityNumber: number): string {
  if (severityNumber >= 1 && severityNumber <= 4) {
    return 'trace';
  } else if (severityNumber <= 8) {
    return 'debug';
  } else if (severityNumber <= 12) {
    return 'info';
  } else if (severityNumber <= 16) {
    return 'warning';
  } else if (severityNumber <= 20) {
    return 'error';
  } else if (severityNumber <= 24) {
    return 'critical';
  }
  return '';
}

// The Zabbix PHP API serializes empty attribute maps as [] instead of {}
function normalizeApmAttributes(attributes: any): Record<string, string> {
  if (!attributes || Array.isArray(attributes)) {
    return {};
  }
  return attributes;
}

/**
 * Convert Zabbix 8.0 APM log records (apmlog.get) to a Grafana logs data frame,
 * with the same shape and meta as handleLogs(). Record timestamps are unix
 * nanoseconds (JSON numbers above Number.MAX_SAFE_INTEGER, so only safe to use
 * at millisecond precision).
 */
export function handleAPMLogs(records: any[], target: ZabbixMetricsQuery): DataFrame {
  const entries = _.sortBy(records || [], (r) => Number(r.timestamp));

  const timestamps: number[] = [];
  const bodies: string[] = [];
  const severities: string[] = [];
  const ids: string[] = [];
  const labels: object[] = [];

  for (let i = 0; i < entries.length; i++) {
    const r = entries[i];
    timestamps.push(Math.floor(Number(r.timestamp) / 1000000));
    bodies.push(r.body ?? '');
    severities.push(
      OTEL_SEVERITY_TEXT_TO_LEVEL[(r.severity_text || '').toLowerCase()] ||
        otelSeverityNumberToLevel(Number(r.severity_number))
    );
    // Nanosecond timestamps lose precision in JSON numbers, so add the row index for uniqueness
    ids.push(`${r.timestamp}_${i}`);

    const rowLabels: Record<string, string> = {
      ...normalizeApmAttributes(r.resource_attributes),
      ...normalizeApmAttributes(r.scope_attributes),
      ...normalizeApmAttributes(r.log_attributes),
    };
    if (r.service_name) {
      rowLabels.service = r.service_name;
    }
    if (r.traceid) {
      rowLabels.traceid = r.traceid;
    }
    if (r.spanid) {
      rowLabels.spanid = r.spanid;
    }
    if (r.event_name) {
      rowLabels.event_name = r.event_name;
    }
    if (r.scope_name) {
      rowLabels.scope = r.scope_name;
    }
    labels.push(rowLabels);
  }

  const frame = createDataFrame({
    refId: target.refId,
    fields: [
      { name: 'timestamp', type: FieldType.time, values: timestamps },
      { name: 'body', type: FieldType.string, values: bodies },
      { name: 'severity', type: FieldType.string, values: severities },
      { name: 'id', type: FieldType.string, values: ids },
      { name: 'labels', type: FieldType.other, values: labels },
    ],
  });

  frame.meta = {
    type: DataFrameType.LogLines,
    preferredVisualisationType: 'logs',
    custom: {
      searchWords: target.textFilter ? [target.textFilter] : [],
      limit: target.options?.limit,
    },
  };

  return frame;
}

// Zabbix log item severity (Windows event log levels) to Grafana log level.
// Unmapped values produce an empty severity so Grafana infers the level from the line content.
const ZBX_LOG_SEVERITY_TO_LEVEL: { [key: number]: string } = {
  1: 'info', // Information
  2: 'warning', // Warning
  4: 'error', // Error
  7: 'error', // Failure Audit
  8: 'info', // Success Audit
  9: 'critical', // Critical
  10: 'debug', // Verbose
};

/**
 * Convert Zabbix log history (value_type = 2) to a Grafana logs data frame
 * (https://grafana.com/developers/dataplane/logs): one frame per query with
 * timestamp/body/severity/id/labels fields and the log-lines frame type set,
 * so the result renders in the Logs panel and the Explore logs view.
 */
export function handleLogs(history: any[], items: any[], target: ZabbixMetricsQuery): DataFrame {
  const itemsById = _.keyBy(items, 'itemid');
  const hosts = _.uniqBy(_.flatten(_.map(items, 'hosts')), 'hostid');

  let entries = _.sortBy(history, (p) => Number(p.clock) * 1000 + Math.round(Number(p.ns) / 1000000));

  // Line filter: keep only lines matching the regex
  if (target.textFilter) {
    const lineFilter = new RegExp(target.textFilter);
    entries = entries.filter((p) => lineFilter.test(p.value));
  }

  const timestamps: number[] = [];
  const bodies: string[] = [];
  const severities: string[] = [];
  const ids: string[] = [];
  const labels: object[] = [];

  for (const [i, p] of entries.entries()) {
    const item = itemsById[p.itemid];
    if (!item) {
      continue;
    }
    const host = _.find(hosts, { hostid: item.hostid }) as any;

    timestamps.push(Number(p.clock) * 1000 + Math.round(Number(p.ns) / 1000000));
    bodies.push(p.value);
    severities.push(ZBX_LOG_SEVERITY_TO_LEVEL[Number(p.severity)] || '');
    // Zabbix 7.0+ returns no id for log history. Lines can share item, clock and ns, so add the row index
    ids.push(p.id != null ? String(p.id) : `${p.itemid}_${p.clock}_${p.ns}_${i}`);

    const rowLabels: Record<string, string> = {
      host: host?.name,
      item: item.name,
      item_key: item.key_,
    };
    // Log-specific metadata (eventlog items): source and event id
    if (p.source) {
      rowLabels.source = p.source;
    }
    if (p.logeventid && p.logeventid !== '0') {
      rowLabels.logeventid = p.logeventid;
    }
    labels.push(rowLabels);
  }

  const frame = createDataFrame({
    refId: target.refId,
    fields: [
      { name: 'timestamp', type: FieldType.time, values: timestamps },
      { name: 'body', type: FieldType.string, values: bodies },
      { name: 'severity', type: FieldType.string, values: severities },
      { name: 'id', type: FieldType.string, values: ids },
      { name: 'labels', type: FieldType.other, values: labels },
    ],
  });

  frame.meta = {
    type: DataFrameType.LogLines,
    preferredVisualisationType: 'logs',
    custom: {
      searchWords: target.textFilter ? [target.textFilter] : [],
      limit: target.options?.limit,
    },
  };

  return frame;
}

function apmTraceLink(linkDatasource: { uid: string; name: string }) {
  return {
    title: 'View trace',
    url: '',
    internal: {
      datasourceUid: linkDatasource.uid,
      datasourceName: linkDatasource.name,
      query: {
        queryType: c.MODE_TRACES,
        tracesQueryMode: c.TRACES_MODE_TRACE_ID,
        traceFilter: { traceId: '${__value.raw}' },
      },
    },
  };
}

function apmAttributesToKeyValues(attributes: any): Array<{ key: string; value: any }> {
  return Object.entries(normalizeApmAttributes(attributes)).map(([key, value]) => ({ key, value }));
}

// OTEL status code as stored by Zabbix ("Unset" / "Ok" / "Error") to the OTLP enum Grafana expects
function apmStatusCode(status: string): number {
  switch ((status || '').replace(/^STATUS_CODE_/i, '').toLowerCase()) {
    case 'ok':
      return 1;
    case 'error':
      return 2;
    default:
      return 0;
  }
}

/**
 * Convert Zabbix 8.0 APM traces (apmtrace.get) to a table frame, one row per
 * trace. The trace ID links to a Trace ID query on the same data source, so the
 * trace opens in the Explore trace view.
 */
export function handleAPMTraceSearch(
  traces: any[],
  target: ZabbixMetricsQuery,
  linkDatasource?: { uid: string; name: string }
): DataFrame {
  const rows = traces || [];

  const traceIdField: any = {
    name: 'Trace ID',
    type: FieldType.string,
    values: rows.map((t) => t.traceid),
    // Wide enough for a full 32-character trace ID
    config: { custom: { width: 300 } },
  };
  if (linkDatasource?.uid) {
    traceIdField.config.links = [apmTraceLink(linkDatasource)];
  }

  const frame = createDataFrame({
    refId: target.refId,
    name: 'Traces',
    fields: [
      traceIdField,
      // Nanosecond timestamps are only safe at millisecond precision in JS numbers
      {
        name: 'Start time',
        type: FieldType.time,
        values: rows.map((t) => Math.floor(Number(t.timestamp) / 1000000)),
        config: { custom: { width: 220 } },
      },
      { name: 'Service', type: FieldType.string, values: rows.map((t) => t.service_name ?? '') },
      {
        name: 'Name',
        type: FieldType.string,
        // Without a root span Zabbix reports the earliest span of the trace instead
        values: rows.map((t) =>
          Number(t.has_root_span) === 0 ? `<root span not yet received> ${t.span_name ?? ''}` : (t.span_name ?? '')
        ),
      },
      { name: 'Duration', type: FieldType.number, values: rows.map((t) => Number(t.duration)), config: { unit: 'ns' } },
      { name: 'Spans', type: FieldType.number, values: rows.map((t) => Number(t.span_count)) },
      { name: 'Errors', type: FieldType.number, values: rows.map((t) => Number(t.error_count)) },
    ],
  });

  frame.meta = {
    preferredVisualisationType: 'table',
    custom: { zabbixTraces: true, limit: target.options?.limit },
  };

  return frame;
}

/**
 * Convert the spans of a Zabbix 8.0 APM trace (apmspan.get) to a Grafana trace
 * frame (see TraceSpanRow in @grafana/data). Zabbix reports timestamps and
 * durations in nanoseconds, Grafana expects milliseconds.
 */
export function handleAPMTraceSpans(spans: any[], target: ZabbixMetricsQuery): DataFrame {
  const rows = _.sortBy(spans || [], (s) => Number(s.timestamp));
  const nsToMs = (ns: any) => Number(ns) / 1000000;

  const frame = createDataFrame({
    refId: target.refId,
    name: 'Trace',
    fields: [
      { name: 'traceID', type: FieldType.string, values: rows.map((s) => s.traceid) },
      { name: 'spanID', type: FieldType.string, values: rows.map((s) => s.spanid) },
      { name: 'parentSpanID', type: FieldType.string, values: rows.map((s) => s.parent_spanid || undefined) },
      { name: 'operationName', type: FieldType.string, values: rows.map((s) => s.span_name ?? '') },
      { name: 'serviceName', type: FieldType.string, values: rows.map((s) => s.service_name ?? '') },
      {
        name: 'kind',
        type: FieldType.string,
        values: rows.map((s) => (s.span_kind || '').replace(/^SPAN_KIND_/i, '').toLowerCase()),
      },
      { name: 'statusCode', type: FieldType.number, values: rows.map((s) => apmStatusCode(s.status_code)) },
      { name: 'statusMessage', type: FieldType.string, values: rows.map((s) => s.status_message ?? '') },
      { name: 'instrumentationLibraryName', type: FieldType.string, values: rows.map((s) => s.scope_name ?? '') },
      { name: 'instrumentationLibraryVersion', type: FieldType.string, values: rows.map((s) => s.scope_version ?? '') },
      { name: 'traceState', type: FieldType.string, values: rows.map((s) => s.trace_state ?? '') },
      {
        name: 'serviceTags',
        type: FieldType.other,
        values: rows.map((s) => apmAttributesToKeyValues(s.resource_attributes)),
      },
      { name: 'startTime', type: FieldType.number, values: rows.map((s) => nsToMs(s.timestamp)) },
      { name: 'duration', type: FieldType.number, values: rows.map((s) => nsToMs(s.duration)) },
      {
        name: 'logs',
        type: FieldType.other,
        values: rows.map((s) =>
          (s.events || []).map((e) => ({
            timestamp: nsToMs(e.timestamp),
            name: e.name,
            fields: apmAttributesToKeyValues(e.attributes),
          }))
        ),
      },
      {
        name: 'references',
        type: FieldType.other,
        values: rows.map((s) =>
          (s.links || []).map((l) => ({
            traceID: l.traceid,
            spanID: l.spanid,
            tags: apmAttributesToKeyValues(l.attributes),
          }))
        ),
      },
      { name: 'tags', type: FieldType.other, values: rows.map((s) => apmAttributesToKeyValues(s.span_attributes)) },
    ],
  });

  frame.meta = {
    preferredVisualisationType: 'trace',
    custom: { zabbixTraces: true },
  };

  return frame;
}

function handleHistoryAsTable(history, items, target, valueMappings?: any[]) {
  const hosts: string[] = [];
  const itemNames: string[] = [];
  const keys: string[] = [];
  const lastValues: string[] = [];

  const grouped_history = _.groupBy(history, 'itemid');
  _.each(items, (item) => {
    const itemHistory = grouped_history[item.itemid] || [];
    const lastPoint = _.last(itemHistory);
    let lastValue = lastPoint ? lastPoint.value : null;

    if (target.options.skipEmptyValues && (!lastValue || lastValue === '')) {
      return;
    }

    // Regex-based extractor
    if (target.textFilter) {
      lastValue = extractText(lastValue, target.textFilter, target.useCaptureGroups);
    }

    // Table rows come from different items, so a single field mapping can't be used: map the text here
    if (target.options?.useZabbixValueMapping) {
      lastValue = utils.mapValueWithZabbixMapping(item, valueMappings, lastValue);
    }

    let host: any = _.first(item.hosts);
    host = host ? host.name : '';

    hosts.push(host);
    itemNames.push(item.name);
    keys.push(item.key_);
    lastValues.push(lastValue);
  });

  return createDataFrame({
    refId: target.refId,
    fields: [
      { name: 'Host', type: FieldType.string, values: hosts },
      { name: 'Item', type: FieldType.string, values: itemNames },
      { name: 'Key', type: FieldType.string, values: keys },
      { name: 'Last value', type: FieldType.string, values: lastValues },
    ],
  });
}

function convertText(target, point) {
  let value = point.value;

  // Regex-based extractor
  if (target.textFilter) {
    value = extractText(point.value, target.textFilter, target.useCaptureGroups);
  }

  return [value, point.clock * 1000 + Math.round(point.ns / 1000000)];
}

function extractText(str, pattern, useCaptureGroups) {
  const extractPattern = new RegExp(pattern);
  const extractedValue = extractPattern.exec(str);
  if (extractedValue) {
    if (useCaptureGroups) {
      return extractedValue[1];
    } else {
      return extractedValue[0];
    }
  }
  return '';
}

export function handleSLIResponse(response: any, itservices: any[], target: ZabbixMetricsQuery) {
  const timestamps = [];
  for (let i = 0; i < response?.periods?.length; i++) {
    const period = response.periods[i];
    timestamps.push(period.period_from * 1000);
  }

  const timeFiled: Field = {
    name: TIME_SERIES_TIME_FIELD_NAME,
    type: FieldType.time,
    config: {
      custom: {},
    },
    values: timestamps,
  };

  const valueFields: Field[] = [];
  const values: number[][] = [];

  let slaProperty = mapLegacySLAProperty(target.slaProperty);
  for (let i = 0; i < response?.sli?.length; i++) {
    const slis = response.sli[i];
    for (let j = 0; j < slis.length; j++) {
      const sli = slis[j];
      const value = sli[slaProperty];
      if (!values[j]) {
        values[j] = [];
      }
      values[j].push(value);
    }
  }

  for (let i = 0; i < response?.serviceids?.length; i++) {
    const serviceId = response?.serviceids[i].toString();
    const service = itservices.find((s) => s.serviceid === serviceId);
    valueFields.push({
      name: service ? service.name : serviceId,
      type: FieldType.number,
      config: {},
      values: values[i],
    });
  }

  return new MutableDataFrame({
    refId: target.refId,
    name: 'SLI',
    fields: [timeFiled, ...valueFields],
  });
}

export function handleMultiSLIResponse(response: any[], itservices: any[], slas: any[], target: ZabbixMetricsQuery) {
  if (!response || response?.length === 0) {
    return new MutableDataFrame({
      refId: target.refId,
      name: 'SLI',
      fields: [],
    });
  }

  const firstResponse = response[0];
  const timestamps = [];
  for (let i = 0; i < firstResponse?.periods?.length; i++) {
    const period = firstResponse.periods[i];
    timestamps.push(period.period_from * 1000);
  }

  const timeFiled: Field = {
    name: TIME_SERIES_TIME_FIELD_NAME,
    type: FieldType.time,
    config: {
      custom: {},
    },
    values: timestamps,
  };

  const valueFields: Field[] = [];
  const slaProperty = mapLegacySLAProperty(target.slaProperty);

  for (let respIdx = 0; respIdx < response.length; respIdx++) {
    const res = response[respIdx];
    const values: number[][] = [];
    for (let i = 0; i < res?.sli?.length; i++) {
      const slis = res.sli[i];
      for (let j = 0; j < slis.length; j++) {
        const sli = slis[j];
        const value = sli[slaProperty];
        if (!values[j]) {
          values[j] = [];
        }
        values[j].push(value);
      }
    }

    for (let i = 0; i < res?.serviceids?.length; i++) {
      const serviceId = res?.serviceids[i].toString();
      const service = itservices.find((s) => s.serviceid === serviceId);
      let name = `${service?.name || serviceId}`;
      if (response.length > 1) {
        const sla = slas[respIdx];
        name = `${name}: ${sla.name}`;
      }

      valueFields.push({
        name,
        type: FieldType.number,
        config: {},
        values: values[i],
      });
    }
  }

  return new MutableDataFrame({
    refId: target.refId,
    name: 'SLI',
    fields: [timeFiled, ...valueFields],
  });
}

function mapLegacySLAProperty(property: string) {
  switch (property) {
    case 'sla':
      return 'sli';
    case 'okTime':
      return 'uptime';
    case 'downtimeTime':
      return 'downtime';
    default:
      return property;
  }
}

export function handleServiceResponse(response: any, itservices: any[], target: ZabbixMetricsQuery) {
  const valueFields: Field[] = [];
  for (let i = 0; i < response?.length; i++) {
    const service = response[i];
    const status = Number(service.status);
    valueFields.push({
      name: service ? service.name : i,
      type: FieldType.number,
      config: {},
      values: [status],
    });
  }

  const timeFiled: Field = {
    name: TIME_SERIES_TIME_FIELD_NAME,
    type: FieldType.time,
    config: {
      custom: {},
    },
    values: [Date.now()],
  };

  return new MutableDataFrame({
    refId: target.refId,
    name: 'Service status',
    fields: [timeFiled, ...valueFields],
  });
}

export function handleSLAResponse(itservice, slaProperty, slaObject) {
  const targetSLA = slaObject[itservice.serviceid].sla;
  if (slaProperty === 'status') {
    const targetStatus = parseInt(slaObject[itservice.serviceid].status, 10);
    return {
      target: itservice.name + ' ' + slaProperty,
      datapoints: [[targetStatus, targetSLA[0].to * 1000]],
    };
  } else {
    let i;
    const slaArr = [];
    for (i = 0; i < targetSLA.length; i++) {
      if (i === 0) {
        slaArr.push([targetSLA[i][slaProperty], targetSLA[i].from * 1000]);
      }
      slaArr.push([targetSLA[i][slaProperty], targetSLA[i].to * 1000]);
    }
    return {
      target: itservice.name + ' ' + slaProperty,
      datapoints: slaArr,
    };
  }
}

function handleTriggersResponse(triggers: ZBXTrigger[], groups: ZBXGroup[], timeRange: number[], target) {
  if (!_.isArray(triggers)) {
    // Handling count mode
    let triggersCount = null;
    try {
      triggersCount = Number(triggers);
    } catch (err) {
      console.log('Error when handling triggers count: ', err);
    }

    const frame = new MutableDataFrame({
      name: `Count ${target.refId}`,
      refId: target.refId,
      fields: [
        { name: TIME_SERIES_TIME_FIELD_NAME, type: FieldType.time, values: [timeRange[1] * 1000] },
        { name: TIME_SERIES_VALUE_FIELD_NAME, type: FieldType.number, values: [triggersCount] },
      ],
      length: 1,
    });

    return frame;
  } else {
    const stats = getTriggerStats(triggers);
    const frame = new MutableDataFrame({
      name: `Triggers ${target.refId}`,
      refId: target.refId,
      fields: [{ name: 'Host group', type: FieldType.string, values: [] }],
    });

    for (let i = c.TRIGGER_SEVERITY.length - 1; i >= 0; i--) {
      frame.fields.push({
        name: c.TRIGGER_SEVERITY[i].text,
        type: FieldType.number,
        config: { unit: 'none', decimals: 0 },
        values: [],
      });
    }

    const groupNames = groups?.map((g) => g.name);
    groupNames?.forEach((group) => {
      frame.add({
        'Host group': group,
        Disaster: stats[group] ? stats[group][5] : 0,
        High: stats[group] ? stats[group][4] : 0,
        Average: stats[group] ? stats[group][3] : 0,
        Warning: stats[group] ? stats[group][2] : 0,
        Information: stats[group] ? stats[group][1] : 0,
        'Not classified': stats[group] ? stats[group][0] : 0,
      });
    });

    return frame;
  }
}

function getTriggerStats(triggers) {
  const groups = _.uniq(_.flattenDeep(_.map(triggers, (trigger) => _.map(trigger.groups, 'name'))));
  // let severity = _.map(c.TRIGGER_SEVERITY, 'text');
  const stats = {};
  _.each(groups, (group) => {
    stats[group] = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }; // severity:count
  });
  _.each(triggers, (trigger) => {
    _.each(trigger.groups, (group) => {
      stats[group.name][trigger.priority]++;
    });
  });
  return stats;
}

function convertHistoryPoint(point) {
  // Value must be a number for properly work
  return [Number(point.value), point.clock * 1000 + Math.round(point.ns / 1000000)];
}

function convertTrendPoint(valueType, point) {
  let value;
  switch (valueType) {
    case 'min':
      value = point.value_min;
      break;
    case 'max':
      value = point.value_max;
      break;
    case 'avg':
      value = point.value_avg;
      break;
    case 'sum':
      value = point.value_avg * point.num;
      break;
    case 'count':
      value = point.num;
      break;
    default:
      value = point.value_avg;
  }

  return [Number(value), point.clock * 1000];
}

export default {
  handleHistory,
  convertHistory,
  handleTrends,
  handleText,
  handleLogs,
  handleAPMLogs,
  handleAPMTraceSearch,
  handleAPMTraceSpans,
  handleMacro,
  handleHistoryAsTable,
  handleSLAResponse,
  handleTriggersResponse,
  sortTimeseries,
  seriesToDataFrame,
  dataResponseToTimeSeries,
  itServiceResponseToTimeSeries,
  isConvertibleToWide,
  convertToWide,
  alignFrames,
  convertZabbixUnits,
};
