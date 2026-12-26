import { lastValueFrom, of } from 'rxjs';
import { createDataFrame, DataFrameType, dateTime, FieldType } from '@grafana/data';
import { ZabbixDatasource } from '../datasource';
import * as c from '../constants';
import { DataSourceWithBackend } from '@grafana/runtime';

const buildRequest = () =>
  ({
    targets: [{ refId: 'A', queryType: c.MODE_METRICS }],
    range: { from: dateTime('2026-01-01T00:00:00Z'), to: dateTime('2026-01-01T01:00:00Z') },
    scopedVars: {},
  }) as any;

const createDeferred = <T>() => {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

jest.mock('../tracking', () => ({
  trackRequest: jest.fn(),
}));

jest.mock('../responseHandler', () => ({
  __esModule: true,
  TIME_SERIES_WIDE_META: jest.requireActual('../responseHandler').TIME_SERIES_WIDE_META,
  default: {
    convertZabbixUnits: (resp: any) => resp,
    convertToWide: (data: any) => data,
    isConvertibleToWide: () => false,
  },
}));

const mockGetDataSourceInstanceSettings = jest.fn();
jest.mock('@grafana/plugin-compat/datasources', () => ({
  getDataSourceInstanceSettings: (...args: unknown[]) => mockGetDataSourceInstanceSettings(...args),
}));

jest.mock('../zabbix/zabbix', () => ({
  Zabbix: jest.fn().mockImplementation(() => ({})),
}));

jest.mock('@grafana/runtime', () => {
  class MockDataSourceWithBackend {
    instanceSettings: any;
    constructor(settings: any) {
      this.instanceSettings = settings;
    }

    query() {
      return of({ data: [] });
    }
  }

  return {
    DataSourceWithBackend: MockDataSourceWithBackend,
    config: {
      buildInfo: { env: 'development' },
      bootData: { user: { isGrafanaAdmin: false, orgRole: 'Editor' } },
    },
    getTemplateSrv: jest.fn(() => ({
      replace: (value: any) => value,
      variableExists: () => false,
    })),
    getBackendSrv: jest.fn(),
    HealthCheckError: class {},
    TemplateSrv: class {},
  };
});

describe('ZabbixDatasource', () => {
  const instanceSettings: any = { id: 1, name: 'test-ds', uid: 'test-ds-uid', jsonData: {} };
  const ds = new ZabbixDatasource(instanceSettings);
  it('waits for all non-backend responses before emitting merged data', async () => {
    jest.spyOn(ZabbixDatasource.prototype, 'interpolateVariablesInQueries').mockReturnValue(buildRequest().targets);
    jest.spyOn(ds, 'applyFrontendFunctions').mockImplementation((response) => response);

    jest.spyOn(DataSourceWithBackend.prototype, 'query').mockReturnValue(of({ data: [{ refId: 'A' }] as any[] }));

    const dbDeferred = createDeferred<any>();
    const frontendDeferred = createDeferred<any>();
    const annotationDeferred = createDeferred<any>();

    jest.spyOn(ds, 'dbConnectionQuery').mockReturnValue(dbDeferred.promise);
    jest.spyOn(ds, 'frontendQuery').mockReturnValue(frontendDeferred.promise);
    jest.spyOn(ds, 'annotationRequest').mockReturnValue(annotationDeferred.promise);

    const request = buildRequest();
    let settled = false;
    const resultPromise = lastValueFrom(ds.query(request)).then((res) => {
      settled = true;
      return res;
    });

    await Promise.resolve();
    expect(settled).toBe(false);

    dbDeferred.resolve({ data: [{ refId: 'B' }] });
    frontendDeferred.resolve({ data: [{ refId: 'C' }] });
    annotationDeferred.resolve({ data: [{ refId: 'D' }] });

    const result = await resultPromise;
    expect(result.data).toEqual([{ refId: 'A' }, { refId: 'B' }, { refId: 'C' }, { refId: 'D' }]);
  });

  describe('queryProblems host IP option', () => {
    const buildProblemsTarget = (options: any = {}) =>
      ({
        showProblems: 'problems',
        options,
        tags: { filter: '' },
        trigger: { filter: '' },
        group: { filter: '' },
        host: { filter: '' },
        application: { filter: '' },
        proxy: { filter: '' },
        datasource: 'test-ds',
      }) as any;

    const buildZabbixMock = (problems: any[]) => ({
      getProblems: jest.fn().mockResolvedValue(problems),
      getUsers: jest.fn().mockResolvedValue([]),
      getProxies: jest.fn().mockResolvedValue([]),
      getVersion: jest.fn().mockResolvedValue('7.0.0'),
      supportsUnacknowledge: jest.fn().mockReturnValue(true),
      supportsProblemSuppression: jest.fn().mockReturnValue(true),
      supportsCauseSymptomProblems: jest.fn().mockReturnValue(true),
      getHostInterfaces: jest.fn().mockResolvedValue([
        {
          hostid: '10001',
          interfaces: [
            { ip: '192.168.1.10', useip: '1' },
            { ip: '10.0.0.5', useip: '1' },
          ],
        },
      ]),
    });

    const problemWithHost = () => ({
      name: 'Test problem',
      suppressed: '0',
      hosts: [{ hostid: '10001', name: 'Test host', host: 'test-host' }],
    });

    it('fetches host interfaces and sets host IP when the hostIp option is enabled', async () => {
      const ds = new ZabbixDatasource(instanceSettings);
      const zabbixMock = buildZabbixMock([problemWithHost()]);
      ds.zabbix = zabbixMock as any;

      const frame = await ds.queryProblems(buildProblemsTarget({ hostIp: true }), [0, 100], {});

      expect(zabbixMock.getHostInterfaces).toHaveBeenCalledWith(['10001']);
      expect(frame.fields[0].values[0].hosts[0].hostIp).toBe('192.168.1.10, 10.0.0.5');
    });

    it('does not fetch host interfaces when the hostIp option is disabled', async () => {
      const ds = new ZabbixDatasource(instanceSettings);
      const zabbixMock = buildZabbixMock([problemWithHost()]);
      ds.zabbix = zabbixMock as any;

      await ds.queryProblems(buildProblemsTarget(), [0, 100], {});

      expect(zabbixMock.getHostInterfaces).not.toHaveBeenCalled();
    });

    it('does not fetch host interfaces when no problem has hosts', async () => {
      const ds = new ZabbixDatasource(instanceSettings);
      const zabbixMock = buildZabbixMock([{ name: 'Hostless problem', suppressed: '0', hosts: [] }]);
      ds.zabbix = zabbixMock as any;

      await ds.queryProblems(buildProblemsTarget({ hostIp: true }), [0, 100], {});

      expect(zabbixMock.getHostInterfaces).not.toHaveBeenCalled();
    });
  });

  it('interpolates queries with range scoped vars ($__range_series, etc.)', async () => {
    const interpolateSpy = jest
      .spyOn(ZabbixDatasource.prototype, 'interpolateVariablesInQueries')
      .mockReturnValue(buildRequest().targets);
    jest.spyOn(ds, 'applyFrontendFunctions').mockImplementation((response) => response);
    jest.spyOn(DataSourceWithBackend.prototype, 'query').mockReturnValue(of({ data: [] }));
    jest.spyOn(ds, 'dbConnectionQuery').mockResolvedValue({ data: [] });
    jest.spyOn(ds, 'frontendQuery').mockResolvedValue({ data: [] });
    jest.spyOn(ds, 'annotationRequest').mockResolvedValue({ data: [] });

    await lastValueFrom(ds.query(buildRequest()));

    const scopedVars = interpolateSpy.mock.calls[0][1];
    expect(scopedVars.__range_series).toEqual({ text: c.RANGE_VARIABLE_VALUE, value: c.RANGE_VARIABLE_VALUE });
    expect(scopedVars.__range).toEqual({ text: '1h', value: '1h' });
    expect(scopedVars.__range_s).toEqual({ text: 3600, value: 3600 });
    expect(scopedVars.__range_ms).toEqual({ text: 3600000, value: 3600000 });
  });

  it('replaces a data source variable in the targets with the UID it resolves to', async () => {
    const zabbixRef = { type: 'alexanderzobnin-zabbix-datasource', uid: 'zabbix-uid' };
    const variableRef = { type: 'alexanderzobnin-zabbix-datasource', uid: '${ds}' };
    mockGetDataSourceInstanceSettings.mockResolvedValueOnce({ uid: '${ds}', rawRef: zabbixRef });
    const interpolateSpy = jest
      .spyOn(ZabbixDatasource.prototype, 'interpolateVariablesInQueries')
      .mockImplementation((targets) => targets);
    interpolateSpy.mockClear();
    jest.spyOn(ds, 'applyFrontendFunctions').mockImplementation((response) => response);
    jest.spyOn(DataSourceWithBackend.prototype, 'query').mockReturnValue(of({ data: [] }));
    jest.spyOn(ds, 'dbConnectionQuery').mockResolvedValue({ data: [] });
    jest.spyOn(ds, 'frontendQuery').mockResolvedValue({ data: [] });
    jest.spyOn(ds, 'annotationRequest').mockResolvedValue({ data: [] });

    const request = buildRequest();
    request.targets[0].datasource = variableRef;
    await lastValueFrom(ds.query(request));

    expect(mockGetDataSourceInstanceSettings).toHaveBeenCalledWith(variableRef);
    expect(interpolateSpy.mock.calls[0][0][0].datasource).toEqual(zabbixRef);
    expect(request.targets[0].datasource).toEqual(variableRef);
  });

  it('interpolates template variables in the Multi-metric Table patterns', () => {
    // Earlier tests replace this method on the prototype; this one needs the real implementation.
    jest.spyOn(ZabbixDatasource.prototype, 'interpolateVariablesInQueries').mockRestore();
    const ds = new ZabbixDatasource(instanceSettings);
    (ds as any).templateSrv = {
      replace: (value: string, _scopedVars: unknown, format?: (v: string) => string) =>
        value?.replace('$iface', format ? format('eth0') : 'eth0'),
      variableExists: () => false,
    };
    const target = {
      refId: 'A',
      queryType: c.MODE_MULTIMETRIC_TABLE,
      tableConfig: {
        entityPattern: {
          searchType: 'itemKey',
          pattern: 'net.if.in[$iface]',
          extractPattern: 'net\\.if\\.in\\[(.*)\\]',
        },
        metrics: [
          { columnName: 'In', searchType: 'itemName', pattern: 'Interface $iface: Bits received', aggregation: 'last' },
          { columnName: 'Out', searchType: 'itemKey', pattern: 'net.if.out[$iface]', aggregation: 'last' },
          { columnName: 'Speed', searchType: 'itemName', pattern: '/^Interface $iface:/', aggregation: 'last' },
        ],
      },
    } as any;

    const [interpolated] = ds.interpolateVariablesInQueries([target], {});

    expect(interpolated.tableConfig!.entityPattern.pattern).toBe('/^net\\.if\\.in\\[eth0\\]$/');
    expect(interpolated.tableConfig!.entityPattern.extractPattern).toBe('net\\.if\\.in\\[(.*)\\]');
    expect(interpolated.tableConfig!.metrics[0].pattern).toBe('/^Interface eth0: Bits received$/');
    expect(interpolated.tableConfig!.metrics[1].pattern).toBe('/^net\\.if\\.out\\[eth0\\]$/');
    expect(interpolated.tableConfig!.metrics[2].pattern).toBe('/^Interface eth0:/');
    expect(target.tableConfig.entityPattern.pattern).toBe('net.if.in[$iface]');
  });

  it('mergeQueries combines data without mutating the original response', () => {
    const baseResponse = { data: [{ refId: 'A' }] } as any;
    const merged = ds.mergeQueries(
      baseResponse,
      { data: [{ refId: 'B' }] } as any,
      { data: [{ refId: 'C' }] } as any,
      { data: [{ refId: 'D' }] } as any
    );

    expect(merged.data).toEqual([{ refId: 'A' }, { refId: 'B' }, { refId: 'C' }, { refId: 'D' }]);
    expect(baseResponse.data).toEqual([{ refId: 'A' }]);
  });

  it('convertToWide delegates when data is convertible', () => {
    const ds = new ZabbixDatasource(instanceSettings);
    const response = { data: ['narrow'] } as any;
    const result = ds.convertToWide(response);
    expect(result.data).toEqual(['narrow']);
  });

  describe('metrics-dataplane flag', () => {
    it('reads the flag from the backend', async () => {
      const ds = new ZabbixDatasource(instanceSettings);
      (ds as any).getResource = jest.fn().mockResolvedValue({ result: { metricsDataplane: true } });

      await expect(ds.isMetricsDataplaneEnabled()).resolves.toBe(true);
      expect((ds as any).getResource).toHaveBeenCalledWith('feature-flags');
    });

    it.each([[{}], [{ result: {} }], [{ result: { metricsDataplane: 'true' } }]])(
      'falls back to false and warns on a malformed flag response %j',
      async (response) => {
        const ds = new ZabbixDatasource(instanceSettings);
        (ds as any).getResource = jest.fn().mockResolvedValue(response);
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

        await expect(ds.isMetricsDataplaneEnabled()).resolves.toBe(false);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('Unexpected feature-flags response'), response);
        warn.mockRestore();
      }
    );

    it('falls back to false and warns when the flag request fails', async () => {
      const ds = new ZabbixDatasource(instanceSettings);
      const error = new Error('Forbidden');
      (ds as any).getResource = jest.fn().mockRejectedValue(error);
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

      await expect(ds.isMetricsDataplaneEnabled()).resolves.toBe(false);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('metrics-dataplane flag'), error);
      warn.mockRestore();
    });

    it('keeps the panel working when the flag request fails', async () => {
      const ds = new ZabbixDatasource(instanceSettings);
      (ds as any).getResource = jest.fn().mockRejectedValue(new Error('Forbidden'));
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const triggersSpy = jest.spyOn(ds, 'queryTriggersData').mockResolvedValue([] as any);

      await expect(
        ds.frontendQuery({ ...buildRequest(), targets: [{ refId: 'A', queryType: c.MODE_TRIGGERS }] })
      ).resolves.toEqual({ data: [] });
      expect(triggersSpy).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), false);
      warn.mockRestore();
    });

    it('does not request the flag when no target depends on it', async () => {
      const ds = new ZabbixDatasource(instanceSettings);
      const flagSpy = jest.spyOn(ds, 'isMetricsDataplaneEnabled');
      jest.spyOn(ds, 'queryUserMacrosData').mockResolvedValue([] as any);

      await ds.frontendQuery({ ...buildRequest(), targets: [{ refId: 'A', queryType: c.MODE_MACROS }] });

      expect(flagSpy).not.toHaveBeenCalled();
    });

    it('passes the flag to trigger queries', async () => {
      const ds = new ZabbixDatasource(instanceSettings);
      jest.spyOn(ds, 'isMetricsDataplaneEnabled').mockResolvedValue(true);
      const triggersSpy = jest.spyOn(ds, 'queryTriggersData').mockResolvedValue([] as any);

      await ds.frontendQuery({ ...buildRequest(), targets: [{ refId: 'A', queryType: c.MODE_TRIGGERS }] });

      expect(triggersSpy).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), true);
    });

    it.each([
      [true, DataFrameType.TimeSeriesWide],
      [false, undefined],
    ])('tags SLA frames by the flag (flag %s)', async (dataplane, expectedType) => {
      const ds = new ZabbixDatasource(instanceSettings);
      ds.zabbix = {
        getITServices: jest.fn().mockResolvedValue([{ serviceid: '1', name: 'Web' }]),
        getSLAs: jest.fn().mockResolvedValue([{ slaid: '1' }]),
        getSLI: jest.fn().mockResolvedValue(
          createDataFrame({
            name: 'SLI',
            fields: [
              { name: 'Time', type: FieldType.time, values: [1000] },
              { name: 'Web', type: FieldType.number, values: [99.9] },
            ],
          })
        ),
      } as any;
      const target = { refId: 'A', itServiceFilter: 'Web', slaFilter: 'SLA', slaProperty: 'sli', functions: [] } as any;

      const frame: any = await ds.queryITServiceData(target, [0, 60], buildRequest(), false, dataplane);

      expect(frame.meta?.type).toBe(expectedType);
    });
  });

  it('detects backend vs DB connection targets based on flag', () => {
    const ds = new ZabbixDatasource(instanceSettings);
    const metricsTarget = { queryType: c.MODE_METRICS } as any;
    const itemIdTarget = { queryType: c.MODE_ITEMID } as any;
    const problemsTarget = { queryType: c.MODE_PROBLEMS } as any;
    const multiMetricTarget = { queryType: c.MODE_MULTIMETRIC_TABLE } as any;
    const logsTarget = { queryType: c.MODE_LOGS } as any;

    expect(ds.isBackendTarget(metricsTarget)).toBe(true);
    expect(ds.isBackendTarget(itemIdTarget)).toBe(true);
    expect(ds.isBackendTarget(problemsTarget)).toBe(false);
    expect(ds.isBackendTarget(multiMetricTarget)).toBe(true);
    expect(ds.isBackendTarget(logsTarget)).toBe(false);
    expect(ds.isDBConnectionTarget(metricsTarget)).toBe(false);
    expect(ds.isDBConnectionTarget(logsTarget)).toBe(false);

    ds.enableDirectDBConnection = true;
    expect(ds.isBackendTarget(metricsTarget)).toBe(false);
    expect(ds.isDBConnectionTarget(metricsTarget)).toBe(true);

    // The Multi-Metric table is always handled by the backend, even with the direct DB connection
    // enabled — otherwise it matches neither path and silently returns no data.
    expect(ds.isBackendTarget(multiMetricTarget)).toBe(true);
    expect(ds.isDBConnectionTarget(multiMetricTarget)).toBe(false);
  });
});
