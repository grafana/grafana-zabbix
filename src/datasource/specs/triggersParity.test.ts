import _ from 'lodash';
import { DataFrame, DataSourceInstanceSettings } from '@grafana/data';
import { ZabbixDatasource } from '../datasource';
import * as migrations from '../migrations';
import { ZabbixDSOptions } from '../types/config';
import fixture from '../../../pkg/datasource/testdata/triggers.json';

interface APIRequest {
  method: string;
  params?: Record<string, unknown>;
}

interface APIResponse extends APIRequest {
  result: unknown;
}

interface ParityCase {
  name: string;
  timeRange: { from: number; to: number };
  query: Record<string, unknown>;
  responses: APIResponse[];
  expectedRequests: APIRequest[];
  expectedFrames: unknown[];
}

// The Go tests in pkg/datasource run the backend copy of the triggers query against the same file.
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

const toComparableFrame = (frame: DataFrame) => ({
  name: frame.name,
  refId: frame.refId,
  fields: frame.fields.map((field) => ({
    name: field.name,
    type: field.type,
    config: field.config,
    values: JSON.parse(JSON.stringify(field.values)),
  })),
});

describe('triggers query parity fixture', () => {
  it.each(cases.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    const requests: APIRequest[] = [];
    mockPostResource.mockImplementation(async (_path: string, payload: APIRequest) => {
      const request: APIRequest = JSON.parse(JSON.stringify(payload));
      requests.push(request);
      const response = c.responses.find((r) => r.method === request.method && isSubset(r.params, request.params));
      return { result: _.cloneDeep(response?.result ?? []) };
    });

    const ds = new ZabbixDatasource({
      id: 1,
      uid: 'zabbix-ds',
      name: 'Zabbix',
      type: 'alexanderzobnin-zabbix-datasource',
      jsonData: {},
    } as unknown as DataSourceInstanceSettings<ZabbixDSOptions>);
    await ds.zabbix.getVersion();
    const target = migrations.migrate(_.cloneDeep(c.query));
    const result: DataFrame | DataFrame[] = await ds.queryTriggersData(target, [c.timeRange.from, c.timeRange.to], {});
    const frames = Array.isArray(result) ? result : [result];

    expect(frames.map(toComparableFrame)).toEqual(c.expectedFrames);
    c.expectedRequests.forEach((expected) => expect(requests).toContainEqual(expected));
  });
});
