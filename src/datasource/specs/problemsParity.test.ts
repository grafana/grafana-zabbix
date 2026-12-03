import _ from 'lodash';
import { config } from '@grafana/runtime';
import { DataFrame, DataSourceInstanceSettings } from '@grafana/data';
import { ZabbixDatasource } from '../datasource';
import * as migrations from '../migrations';
import { ZabbixDSOptions } from '../types/config';
import fixture from '../../../pkg/datasource/testdata/problems.json';

interface APIRequest {
  method: string;
  params?: Record<string, unknown>;
}

interface APIResponse extends APIRequest {
  result: unknown;
}

interface ParityCase {
  name: string;
  user: { role: string };
  jsonData: Record<string, unknown>;
  timeRange: { from: number; to: number };
  query: Record<string, unknown>;
  responses: APIResponse[];
  expectedRequests: APIRequest[];
  expectedFrame: unknown;
}

// The Go tests in pkg/datasource run the backend copy of the problems query against the same file.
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

describe('problems query parity fixture', () => {
  it.each(cases.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    const requests: APIRequest[] = [];
    mockPostResource.mockImplementation(async (_path: string, payload: APIRequest) => {
      const request: APIRequest = JSON.parse(JSON.stringify(payload));
      requests.push(request);
      const response = c.responses.find((r) => r.method === request.method && isSubset(r.params, request.params));
      return { result: _.cloneDeep(response?.result ?? []) };
    });
    config.bootData.user.orgRole = c.user.role as typeof config.bootData.user.orgRole;

    const ds = new ZabbixDatasource({
      id: 1,
      uid: 'zabbix-ds',
      name: 'Zabbix',
      type: 'alexanderzobnin-zabbix-datasource',
      jsonData: c.jsonData,
    } as unknown as DataSourceInstanceSettings<ZabbixDSOptions>);
    // queryProblems reads the Zabbix version synchronously, so it must be detected first.
    await ds.zabbix.getVersion();
    const target = migrations.migrate(_.cloneDeep(c.query));
    const frame = await ds.queryProblems(target, [c.timeRange.from, c.timeRange.to], {});

    expect(toComparableFrame(frame)).toEqual(c.expectedFrame);
    c.expectedRequests.forEach((expected) => expect(requests).toContainEqual(expected));
  });
});
