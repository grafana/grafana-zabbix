import _ from 'lodash';
import { DataFrame, DataQueryRequest, DataSourceInstanceSettings, dateTime, FieldConfig } from '@grafana/data';
import { ZabbixDatasource } from '../datasource';
import * as migrations from '../migrations';
import { ZabbixDSOptions } from '../types/config';
import { ZabbixMetricsQuery } from '../types/query';
import fixture from '../../../pkg/datasource/testdata/itservices.json';

interface APIRequest {
  method: string;
  params?: Record<string, unknown>;
}

interface APIResponse extends APIRequest {
  result: unknown;
}

interface ParityCase {
  name: string;
  now: number;
  intervalMs: number;
  timeRange: { from: number; to: number };
  query: Record<string, unknown>;
  responses: APIResponse[];
  expectedRequests: APIRequest[];
  expectedFrames: unknown[];
}

// The Go tests in pkg/datasource run the backend copy of the IT services query against the same file.
const cases: ParityCase[] = fixture;

const mockPostResource = jest.fn();

jest.mock('@grafana/runtime', () => ({
  DataSourceWithBackend: class {
    instanceSettings: unknown;
    constructor(instanceSettings: unknown) {
      this.instanceSettings = instanceSettings;
    }
    postResource(...args: unknown[]) {
      return mockPostResource(...args);
    }
  },
  config: {
    buildInfo: { env: 'production' },
    bootData: { user: { isGrafanaAdmin: false, orgRole: 'Viewer' } },
  },
  getTemplateSrv: () => ({ replace: (value: unknown) => value }),
  getBackendSrv: jest.fn(),
  HealthCheckError: class {},
}));

jest.mock('@grafana/plugin-compat/datasources', () => ({
  getDataSourceInstance: jest.fn(),
  getDataSourceInstanceSettings: jest.fn(),
}));

jest.mock('../tracking', () => ({ trackRequest: jest.fn() }));

const isSubset = (subset: Record<string, unknown> = {}, params: Record<string, unknown> = {}) =>
  Object.entries(subset).every(([key, value]) => _.isEqual(params[key], value));

// An empty custom config and a missing config mean the same to panels, and the backend cannot send the first.
const comparableConfig = (fieldConfig: FieldConfig = {}) => _.omitBy(fieldConfig, (v) => _.isEqual(v, {}));

const toComparableFrame = (frame: DataFrame) => ({
  name: frame.name,
  refId: frame.refId,
  fields: frame.fields.map((field) => ({
    name: field.name,
    type: field.type,
    config: comparableConfig(field.config),
    values: JSON.parse(JSON.stringify(field.values)),
  })),
});

describe('IT services query parity fixture', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each(cases.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    const requests: APIRequest[] = [];
    mockPostResource.mockImplementation(async (_path: string, payload: APIRequest) => {
      const request: APIRequest = JSON.parse(JSON.stringify(payload));
      requests.push(request);
      const response = c.responses.find((r) => r.method === request.method && isSubset(r.params, request.params));
      return { result: _.cloneDeep(response?.result ?? []) };
    });
    jest.spyOn(Date, 'now').mockReturnValue(c.now);

    const ds = new ZabbixDatasource({
      id: 1,
      uid: 'zabbix-ds',
      name: 'Zabbix',
      type: 'alexanderzobnin-zabbix-datasource',
      jsonData: {},
    } as unknown as DataSourceInstanceSettings<ZabbixDSOptions>);
    await ds.zabbix.getVersion();
    const target: ZabbixMetricsQuery = migrations.migrate(_.cloneDeep(c.query));
    const request = {
      range: { from: dateTime(c.timeRange.from * 1000), to: dateTime(c.timeRange.to * 1000) },
      intervalMs: c.intervalMs,
      targets: [target],
      scopedVars: {},
    } as unknown as DataQueryRequest<ZabbixMetricsQuery>;
    const isOldVersion = Boolean((target as { itservice?: unknown }).itservice) && !target.itServiceFilter;

    const result = await ds.queryITServiceData(target, ds.buildTimeRange(request, target), request, isOldVersion);
    const frames: DataFrame[] = Array.isArray(result) ? result : [result];

    expect(frames.map(toComparableFrame)).toEqual(c.expectedFrames);
    c.expectedRequests.forEach((expected) => expect(requests).toContainEqual(expected));
  });
});
