import { joinTriggersWithEvents } from '../problemsHandler';
import responseHandler, { handleMultiSLIResponse, handleServiceResponse, handleSLIResponse } from '../responseHandler';
import { ClickHouseConnector } from './connectors/clickhouse/clickhouseConnector';
import { InfluxDBConnector } from './connectors/influxdb/influxdbConnector';
import { SQLConnector } from './connectors/sql/sqlConnector';
import { Zabbix } from './zabbix';
import { HostTagOperatorValue } from '../components/QueryEditor/types';
import { HostTagFilter, ZabbixTagEvalType } from '../types/query';

jest.mock('../problemsHandler', () => ({
  ...jest.requireActual('../problemsHandler'),
  joinTriggersWithEvents: jest.fn(),
  joinTriggersWithProblems: jest.fn(),
}));

jest.mock('../responseHandler', () => ({
  __esModule: true,
  default: {
    handleSLAResponse: jest.fn(),
    handleAPMLogs: jest.fn().mockReturnValue({ fields: [] }),
  },
  handleServiceResponse: jest.fn(),
  handleMultiSLIResponse: jest.fn(),
  handleSLIResponse: jest.fn(),
}));

const getMock = jest.fn().mockResolvedValue({
  id: 42,
  name: 'InfluxDB DS',
  type: 'influxdb',
  meta: {},
});

jest.mock(
  '@grafana/runtime',
  () => {
    return {
      getBackendSrv: () => ({
        datasourceRequest: jest.fn().mockResolvedValue({ data: { result: '' } }),
        fetch: () => ({
          toPromise: () => jest.fn().mockResolvedValue({ data: { result: '' } }),
        }),
      }),
    };
  },
  { virtual: true }
);

const getSettingsMock = jest.fn();
jest.mock('@grafana/plugin-compat/datasources', () => ({
  getDataSourceInstance: (...args: unknown[]) => getMock(...args),
  getDataSourceInstanceSettings: (...args: unknown[]) => getSettingsMock(...args),
}));

describe('Zabbix', () => {
  let consoleSpy: jest.SpyInstance;
  const ctx = {
    resourceClient: { postResource: jest.fn().mockResolvedValue({ result: '' }) },
    cacheTTL: '1h',
    dbConnectionEnable: true,
    dbConnectionDatasourceUID: 'test-ds-uid',
    dbConnectionDatasourceName: 'test-ds-name',
    dbConnectionRetentionPolicy: 'test-ds-retention-policy',
  };
  let zabbix: Zabbix;

  beforeEach(() => {
    zabbix = new Zabbix(ctx);
    consoleSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleSpy.mockRestore();
    getMock.mockClear();
    getSettingsMock.mockReset();
  });

  describe('supportsProblemTagOperators', () => {
    it.each([
      ['5.0.0', false],
      ['5.2.0', false],
      ['5.4.0', true],
      ['6.0.0', true],
      ['7.0.0', true],
    ])('returns %s support for Zabbix %s', (version: string, expected: boolean) => {
      zabbix.version = version;
      expect(zabbix.supportsProblemTagOperators()).toBe(expected);
    });

    it('returns false when the version is not known yet', () => {
      zabbix.version = undefined;
      expect(zabbix.supportsProblemTagOperators()).toBe(false);
    });
  });

  describe('initDBConnector', () => {
    const connectorOptions: any = { dbConnectionRetentionPolicy: 'policy' };

    it('calls getDataSourceInstance with UID when datasourceUID is provided', async () => {
      await zabbix.initDBConnector('my-db-uid', undefined, connectorOptions);

      expect(getMock).toHaveBeenCalledTimes(2);
      expect(getMock).toHaveBeenCalledWith('my-db-uid');
    });

    it('calls getDataSourceInstance with name when only datasourceName is provided (legacy)', async () => {
      await zabbix.initDBConnector(undefined, 'My MySQL DS', connectorOptions);

      expect(getMock).toHaveBeenCalledTimes(2);
      expect(getMock).toHaveBeenCalledWith('My MySQL DS');
    });

    it('calls getDataSourceInstance with name when datasourceUID is empty string (fallback)', async () => {
      await zabbix.initDBConnector('', 'My MySQL DS', connectorOptions);

      expect(getMock).toHaveBeenCalledWith('My MySQL DS');
    });

    it('resolves the UID when only the numeric dbConnectionDatasourceId is provided (legacy)', async () => {
      getSettingsMock.mockResolvedValue({ id: 42, uid: 'influx-uid' });

      await zabbix.initDBConnector(undefined, 'My MySQL DS', { ...connectorOptions, dbConnectionDatasourceId: 42 });

      expect(getSettingsMock).toHaveBeenCalledWith('42');
      expect(getMock).toHaveBeenLastCalledWith('influx-uid');
    });

    it('falls back to the name when the numeric dbConnectionDatasourceId cannot be resolved (legacy)', async () => {
      getSettingsMock.mockResolvedValue(undefined);

      await zabbix.initDBConnector(undefined, 'My MySQL DS', { ...connectorOptions, dbConnectionDatasourceId: 999 });

      expect(getSettingsMock).toHaveBeenCalledWith('999');
      expect(getMock).toHaveBeenLastCalledWith('My MySQL DS');
    });

    it('throws when the numeric dbConnectionDatasourceId cannot be resolved and there is no name (legacy)', async () => {
      getSettingsMock.mockResolvedValue(undefined);

      await expect(
        zabbix.initDBConnector(undefined, undefined, { ...connectorOptions, dbConnectionDatasourceId: 999 })
      ).rejects.toThrow('Error retrieving direct db connection data source. Data source with id 999 not found');
    });

    it('creates InfluxDBConnector for influxdb datasource type', async () => {
      await zabbix.initDBConnector('my-db-uid', undefined, connectorOptions);

      expect(zabbix.dbConnector).toBeInstanceOf(InfluxDBConnector);
    });

    it('creates ClickHouseConnector for ClickHouse datasource type', async () => {
      getMock.mockResolvedValueOnce({
        id: 43,
        name: 'ClickHouse DS',
        type: 'grafana-clickhouse-datasource',
        meta: {},
      });
      await zabbix.initDBConnector('my-clickhouse-uid', undefined, connectorOptions);

      expect(zabbix.dbConnector).toBeInstanceOf(ClickHouseConnector);
    });

    it('creates SQLConnector for SQL datasource types', async () => {
      getMock.mockResolvedValueOnce({
        id: 44,
        name: 'MySQL DS',
        type: 'mysql',
        meta: {},
      });
      await zabbix.initDBConnector('my-mysql-uid', undefined, connectorOptions);

      expect(zabbix.dbConnector).toBeInstanceOf(SQLConnector);
    });
  });

  describe('testDataSource', () => {
    it('waits for the DB connector the constructor sets up before testing it', async () => {
      let resolveDataSource: (ds: unknown) => void = () => {};
      getMock.mockImplementationOnce(() => new Promise((resolve) => (resolveDataSource = resolve)));
      const zabbixWithPendingDB = new Zabbix(ctx);

      const testResult = zabbixWithPendingDB.testDataSource();
      resolveDataSource({
        type: 'influxdb',
        name: 'InfluxDB DS',
        testDatasource: jest.fn().mockResolvedValue({ status: 'success' }),
      });

      await expect(testResult).resolves.toMatchObject({ dsType: 'influxdb', dsName: 'InfluxDB DS' });
    });
  });

  describe('getApmLogs', () => {
    const target: any = { refId: 'A', apmFilter: { service: 'checkout' }, options: { limit: 500 } };

    it('reads otel_logs through the connector when Direct DB Connection uses ClickHouse', async () => {
      zabbix.enableDirectDBConnection = true;
      zabbix.dbConnectorReady = Promise.resolve();
      const chConnector = Object.create(ClickHouseConnector.prototype);
      chConnector.getAPMLogs = jest.fn().mockResolvedValue([{ body: 'log line' }]);
      zabbix.dbConnector = chConnector;
      zabbix.zabbixAPI.getAPMLogs = jest.fn();

      const result = await zabbix.getApmLogs(target, [15000, 15100]);

      expect(chConnector.getAPMLogs).toHaveBeenCalledWith(target, 15000, 15100);
      expect(zabbix.zabbixAPI.getAPMLogs).not.toHaveBeenCalled();
      expect(responseHandler.handleAPMLogs).toHaveBeenCalledWith([{ body: 'log line' }], target);
      expect(result).toHaveLength(1);
    });

    it('falls back to apmlog.get when the Direct DB Connection data source is not ClickHouse', async () => {
      zabbix.enableDirectDBConnection = true;
      zabbix.dbConnectorReady = Promise.resolve();
      zabbix.dbConnector = { getHistory: jest.fn() } as any;
      zabbix.zabbixAPI.getAPMLogs = jest.fn().mockResolvedValue([]);

      await zabbix.getApmLogs(target, [15000, 15100]);

      expect(zabbix.zabbixAPI.getAPMLogs).toHaveBeenCalled();
    });

    it('uses apmlog.get when Direct DB Connection is disabled', async () => {
      zabbix.enableDirectDBConnection = false;
      zabbix.zabbixAPI.getAPMLogs = jest.fn().mockResolvedValue([]);

      await zabbix.getApmLogs(target, [15000, 15100]);

      expect(zabbix.zabbixAPI.getAPMLogs).toHaveBeenCalled();
    });
  });

  describe('When querying proxies', () => {
    beforeEach(() => {
      zabbix.zabbixAPI.getProxies = jest.fn().mockResolvedValue([
        { host: 'proxy-foo', proxyid: '10101' },
        { host: 'proxy-bar', proxyid: '10102' },
      ]);
    });

    it('should return all proxies if filter set to /.*/', (done) => {
      zabbix.getFilteredProxies('/.*/').then((proxies) => {
        expect(proxies).toMatchObject([{ host: 'proxy-foo' }, { host: 'proxy-bar' }]);
        done();
      });
    });

    it('should return matched proxies if regex filter used', (done) => {
      zabbix.getFilteredProxies('/.*-foo/').then((proxies) => {
        expect(proxies).toMatchObject([{ host: 'proxy-foo' }]);
        done();
      });
    });

    it('should return matched proxies if simple filter used', (done) => {
      zabbix.getFilteredProxies('proxy-bar').then((proxies) => {
        expect(proxies).toMatchObject([{ host: 'proxy-bar' }]);
        done();
      });
    });

    it('should return empty list for empty filter', (done) => {
      zabbix.getFilteredProxies('').then((proxies) => {
        expect(proxies).toEqual([]);
        done();
      });
    });

    it('should match proxies by the name field of Zabbix 7.0', async () => {
      zabbix.zabbixAPI.getProxies = jest.fn().mockResolvedValue([
        { name: 'proxy-foo', proxyid: '10101' },
        { name: 'proxy-bar', proxyid: '10102' },
      ]);

      await expect(zabbix.getFilteredProxies('proxy-bar')).resolves.toMatchObject([{ proxyid: '10102' }]);
    });
  });

  describe('When filtering triggers by proxy', () => {
    const triggers = [
      { triggerid: '1', hosts: [{ name: 'backend01', proxy_hostid: '0' }] },
      { triggerid: '2', hosts: [{ name: 'backend02', proxy_hostid: '0' }] },
      { triggerid: '3', hosts: [{ name: 'frontend01', proxy_hostid: '10101' }] },
      { triggerid: '4', hosts: [{ name: 'frontend02', proxy_hostid: '10101' }] },
      { triggerid: '5', hosts: [{ name: 'db01', proxy_hostid: '10102' }] },
      { triggerid: '6', hosts: [{ name: 'db02', proxy_hostid: '10102' }] },
    ];
    beforeEach(() => {
      zabbix.zabbixAPI.getProxies = jest.fn().mockResolvedValue([
        { host: 'proxy-foo', proxyid: '10101' },
        { host: 'proxy-bar', proxyid: '10102' },
      ]);
    });

    it('should return all triggers for empty filter', (done) => {
      zabbix.filterTriggersByProxy(triggers, '').then((triggers) => {
        const triggerids = triggers.map((t) => t.triggerid);
        expect(triggerids).toEqual(['1', '2', '3', '4', '5', '6']);
        done();
      });
    });

    it('should return triggers belonging proxy matched regex filter', (done) => {
      zabbix.filterTriggersByProxy(triggers, '/.*-foo/').then((triggers) => {
        const triggerids = triggers.map((t) => t.triggerid);
        expect(triggerids).toEqual(['3', '4']);
        done();
      });
    });

    it('should return triggers belonging proxy matched name filter', (done) => {
      zabbix.filterTriggersByProxy(triggers, 'proxy-bar').then((triggers) => {
        const triggerids = triggers.map((t) => t.triggerid);
        expect(triggerids).toEqual(['5', '6']);
        done();
      });
    });
  });

  describe('getItems', () => {
    beforeEach(() => {
      zabbix.isZabbix54OrHigher = jest.fn().mockReturnValue(true);
      zabbix.getHosts = jest.fn().mockResolvedValue([{ hostid: '10' }]);
      zabbix.getMacros = jest.fn().mockResolvedValue([]);
      zabbix.zabbixAPI.getItems = jest.fn().mockResolvedValue([
        { itemid: '1', name: 'System [SYSA]: MVS busy', key_: 'k', status: '0', hosts: [{ hostid: '10' }] },
        { itemid: '2', name: 'System [SYSB]: zIIP busy', key_: 'k', status: '0', hosts: [{ hostid: '10' }] },
      ]);
    });

    it('does not push the item filter down by default', async () => {
      await zabbix.getItems('/.*/', 'host', undefined, undefined, '/MVS busy/');
      expect(zabbix.zabbixAPI.getItems).toHaveBeenCalledWith(['10'], undefined, undefined, undefined, {});
    });

    it('pushes the item filter down and still applies it client-side', async () => {
      const items = await zabbix.getItems('/.*/', 'host', undefined, undefined, '/^System \\[.*\\]: MVS busy/', {
        pushDownItemFilter: true,
        selectTags: false,
      });

      expect(zabbix.zabbixAPI.getItems).toHaveBeenCalledWith(['10'], undefined, undefined, undefined, {
        nameSearch: [': MVS busy'],
        selectTags: false,
      });
      expect(items.map((i) => i.itemid)).toEqual(['1']);
    });

    it('sends no name search when the filter has no safe literal', async () => {
      await zabbix.getItems('/.*/', 'host', undefined, undefined, '/.*/', { pushDownItemFilter: true });
      expect(zabbix.zabbixAPI.getItems).toHaveBeenCalledWith(['10'], undefined, undefined, undefined, {});
    });

    describe('before Zabbix 5.4', () => {
      const pushDownOptions = { pushDownItemFilter: true, selectTags: false };
      const expectedAPIOptions = { nameSearch: [': MVS busy'], selectTags: false };

      beforeEach(() => {
        zabbix.isZabbix54OrHigher = jest.fn().mockReturnValue(false);
      });

      it('pushes the item filter down when no application filter is set', async () => {
        const apps: any = ['10'];
        apps.hostids = ['10'];
        apps.appFilterEmpty = true;
        zabbix.getApps = jest.fn().mockResolvedValue(apps);

        const items = await zabbix.getItems(
          '/.*/',
          'host',
          '',
          undefined,
          '/^System \\[.*\\]: MVS busy/',
          pushDownOptions
        );

        expect(zabbix.zabbixAPI.getItems).toHaveBeenCalledWith(
          ['10'],
          undefined,
          undefined,
          undefined,
          expectedAPIOptions
        );
        expect(items.map((i) => i.itemid)).toEqual(['1']);
      });

      it('pushes the item filter down when filtering by application', async () => {
        zabbix.getApps = jest.fn().mockResolvedValue([{ applicationid: '20', name: 'Mainview' }]);

        const items = await zabbix.getItems(
          '/.*/',
          'host',
          'Mainview',
          undefined,
          '/^System \\[.*\\]: MVS busy/',
          pushDownOptions
        );

        expect(zabbix.zabbixAPI.getItems).toHaveBeenCalledWith(
          undefined,
          ['20'],
          undefined,
          undefined,
          expectedAPIOptions
        );
        expect(items.map((i) => i.itemid)).toEqual(['1']);
      });
    });
  });

  describe('getProblemsHistory', () => {
    const ctx = {
      resourceClient: { postResource: jest.fn().mockResolvedValue({ result: '' }) },
      cacheTTL: '1h',
      dbConnectionEnable: true,
      dbConnectionDatasourceUID: 'test-ds-uid',
      dbConnectionDatasourceName: 'test-ds-name',
      dbConnectionRetentionPolicy: 'test-ds-retention-policy',
    };
    let zabbix: Zabbix;

    beforeEach(() => {
      zabbix = new Zabbix(ctx);
      zabbix.getGroups = jest.fn().mockResolvedValue([{ groupid: '21' }]);
      zabbix.getHosts = jest.fn().mockResolvedValue([{ hostid: '31' }]);
      zabbix.getApps = jest.fn().mockResolvedValue([{ applicationid: '41' }]);
      zabbix.supportsApplications = jest.fn().mockReturnValue(true);
      zabbix.zabbixAPI.getEventsHistory = jest.fn().mockResolvedValue([{ objectid: '501' }]);
      zabbix.zabbixAPI.getTriggersByIds = jest.fn().mockResolvedValue([{ triggerid: '501' }]);
      zabbix.zabbixAPI.getHistory = jest.fn().mockResolvedValue([]);
      (joinTriggersWithEvents as jest.Mock).mockReturnValue([{ triggerid: '501' }]);
      zabbix.filterTriggersByProxy = jest.fn().mockResolvedValue([{ triggerid: '501' }]);
    });

    it('builds the history query and returns filtered triggers', async () => {
      const result = await zabbix.getProblemsHistory('group.*', 'host.*', 'app.*', 'proxy-foo', {
        valueFromEvent: true,
      });

      expect(zabbix.zabbixAPI.getEventsHistory).toHaveBeenCalledWith(['21'], ['31'], ['41'], { valueFromEvent: true });
      expect(joinTriggersWithEvents).toHaveBeenCalledWith([{ objectid: '501' }], [{ triggerid: '501' }], {
        valueFromEvent: true,
      });
      expect(zabbix.filterTriggersByProxy).toHaveBeenCalledWith([{ triggerid: '501' }], 'proxy-foo');
      expect(result).toEqual([{ triggerid: '501' }]);
    });

    it('omits applicationids when applications are unsupported', async () => {
      (zabbix.supportsApplications as jest.Mock).mockReturnValue(false);

      await zabbix.getProblemsHistory('group.*', 'host.*', 'app.*', undefined, {});

      expect(zabbix.zabbixAPI.getEventsHistory).toHaveBeenCalledWith(['21'], ['31'], undefined, {});
    });

    it('does not fetch item history by default (fetchHistoricalItemValue off)', async () => {
      (joinTriggersWithEvents as jest.Mock).mockReturnValue([
        { triggerid: '501', timestamp: 1000, items: [{ itemid: '601', value_type: '0', lastvalue: 'x' }] },
      ]);

      await zabbix.getProblemsHistory('group.*', 'host.*', 'app.*', undefined, {});

      expect(zabbix.zabbixAPI.getHistory).not.toHaveBeenCalled();
    });

    it('fetches item history only when fetchHistoricalItemValue is enabled', async () => {
      (joinTriggersWithEvents as jest.Mock).mockReturnValue([
        { triggerid: '501', timestamp: 1000, items: [{ itemid: '601', value_type: '0', lastvalue: 'x' }] },
      ]);

      await zabbix.getProblemsHistory('group.*', 'host.*', 'app.*', undefined, { fetchHistoricalItemValue: true });

      expect(zabbix.zabbixAPI.getHistory).toHaveBeenCalled();
    });

    it('asks Zabbix to expand trigger comments when the history lookup is off', async () => {
      await zabbix.getProblemsHistory('group.*', 'host.*', 'app.*', undefined, {});

      expect(zabbix.zabbixAPI.getTriggersByIds).toHaveBeenCalledWith(['501'], true);
    });

    it('leaves trigger comments unexpanded when the history lookup will expand them per problem', async () => {
      await zabbix.getProblemsHistory('group.*', 'host.*', 'app.*', undefined, { fetchHistoricalItemValue: true });

      expect(zabbix.zabbixAPI.getTriggersByIds).toHaveBeenCalledWith(['501'], false);
    });
  });

  describe('enrichProblemsWithItemHistory', () => {
    beforeEach(() => {
      zabbix = new Zabbix(ctx);
    });

    const makeItem = (overrides = {}) => ({
      itemid: '601',
      name: 'Test item',
      key_: 'test.metric',
      lastvalue: 'current',
      value_type: '0',
      ...overrides,
    });

    const makeProblem = (timestamp: number, overrides = {}) => ({
      timestamp,
      items: [makeItem()],
      ...overrides,
    });

    it('replaces lastvalue with the historical value at problem timestamp', async () => {
      const problems: any[] = [makeProblem(1000)];
      zabbix.zabbixAPI.getHistory = jest.fn().mockResolvedValue([
        { itemid: '601', clock: '995', value: 'historical value' },
        { itemid: '601', clock: '1010', value: 'later value' },
      ]);

      const result = await (zabbix as any).enrichProblemsWithItemHistory(problems);

      expect(result[0].items[0].lastvalue).toBe('historical value');
    });

    it('picks the last record at or before problem.timestamp, not after', async () => {
      const problems: any[] = [makeProblem(1010)];
      zabbix.zabbixAPI.getHistory = jest.fn().mockResolvedValue([
        { itemid: '601', clock: '990', value: 'old' },
        { itemid: '601', clock: '1005', value: 'correct' },
        { itemid: '601', clock: '1015', value: 'too new' },
      ]);

      const result = await (zabbix as any).enrichProblemsWithItemHistory(problems);

      expect(result[0].items[0].lastvalue).toBe('correct');
    });

    it('gives each problem its own historical value', async () => {
      const problems: any[] = [
        makeProblem(1000, { items: [makeItem({ lastvalue: 'latest' })] }),
        makeProblem(1010, { items: [makeItem({ lastvalue: 'latest' })] }),
      ];
      zabbix.zabbixAPI.getHistory = jest.fn().mockResolvedValue([
        { itemid: '601', clock: '995', value: 'First test' },
        { itemid: '601', clock: '1005', value: 'Second test' },
      ]);

      const result = await (zabbix as any).enrichProblemsWithItemHistory(problems);

      expect(result[0].items[0].lastvalue).toBe('First test');
      expect(result[1].items[0].lastvalue).toBe('Second test');
    });

    // A problem event has the same clock/ns as the value that triggered it. Values Zabbix
    // receives in one request are 1 ns apart (zabbix_sender -T, history.push without ns)
    // or a few microseconds apart (one zabbix_sender -i batch), all within one millisecond.
    it.each([
      ['1 ns apart', ['500000000', '500000001', '500000002']],
      ['5 us apart', ['500000000', '500005000', '500010000']],
    ])('gives each problem its own historical value when values in one request are %s', async (_spacing, ns) => {
      const problems: any[] = ns.map((n) => makeProblem(1000, { ns: n, items: [makeItem({ lastvalue: '6' })] }));
      zabbix.zabbixAPI.getHistory = jest.fn().mockResolvedValue([
        { itemid: '601', clock: '1000', ns: ns[0], value: '9' },
        { itemid: '601', clock: '1000', ns: ns[1], value: '2' },
        { itemid: '601', clock: '1000', ns: ns[2], value: '6' },
      ]);

      const result = await (zabbix as any).enrichProblemsWithItemHistory(problems);

      expect(result.map((r: any) => r.items[0].lastvalue)).toEqual(['9', '2', '6']);
    });

    it('sorts history records by (clock, ns) before matching, even if the API returns them out of ns order', async () => {
      const problems: any[] = [makeProblem(1000, { ns: '250000000', items: [makeItem({ lastvalue: '6' })] })];
      // Both records are at or before the problem, returned out of ns order.
      zabbix.zabbixAPI.getHistory = jest.fn().mockResolvedValue([
        { itemid: '601', clock: '1000', ns: '200000000', value: 'correct' },
        { itemid: '601', clock: '1000', ns: '100000000', value: 'older' },
      ]);

      const result = await (zabbix as any).enrichProblemsWithItemHistory(problems);

      expect(result[0].items[0].lastvalue).toBe('correct');
    });

    it('falls back to lastvalue when no history record exists at or before timestamp', async () => {
      const problems: any[] = [makeProblem(1000, { items: [makeItem({ lastvalue: 'fallback' })] })];
      zabbix.zabbixAPI.getHistory = jest
        .fn()
        .mockResolvedValue([{ itemid: '601', clock: '1010', value: 'only record is after' }]);

      const result = await (zabbix as any).enrichProblemsWithItemHistory(problems);

      expect(result[0].items[0].lastvalue).toBe('fallback');
    });

    it('expands {ITEM.VALUE} in description and comments using historical value, not latest lastvalue', async () => {
      const problems: any[] = [
        makeProblem(1000, {
          description: 'Value: {ITEM.VALUE}, Last: {ITEM.LASTVALUE}',
          comments: 'Value received: {ITEM.VALUE} / Last value received: {ITEM.LASTVALUE}',
          items: [makeItem({ lastvalue: '99' })],
        }),
      ];
      zabbix.zabbixAPI.getHistory = jest.fn().mockResolvedValue([
        { itemid: '601', clock: '995', value: '12' },
        { itemid: '601', clock: '1010', value: '50' },
      ]);

      const result = await (zabbix as any).enrichProblemsWithItemHistory(problems);

      expect(result[0].description).toBe('Value: 12, Last: 99');
      expect(result[0].comments).toBe('Value received: 12 / Last value received: 99');
    });

    it('expands {ITEM.VALUE} per problem in Description, matching the support escalation repro (traps 9, 2, 6 in the same second)', async () => {
      const problems: any[] = [
        makeProblem(1000, {
          ns: '500000000',
          comments: 'Value received: {ITEM.VALUE} / Last value received: {ITEM.LASTVALUE}',
          items: [makeItem({ lastvalue: '6' })],
        }),
        makeProblem(1000, {
          ns: '500000001',
          comments: 'Value received: {ITEM.VALUE} / Last value received: {ITEM.LASTVALUE}',
          items: [makeItem({ lastvalue: '6' })],
        }),
        makeProblem(1000, {
          ns: '500000002',
          comments: 'Value received: {ITEM.VALUE} / Last value received: {ITEM.LASTVALUE}',
          items: [makeItem({ lastvalue: '6' })],
        }),
      ];
      zabbix.zabbixAPI.getHistory = jest.fn().mockResolvedValue([
        { itemid: '601', clock: '1000', ns: '500000000', value: '9' },
        { itemid: '601', clock: '1000', ns: '500000001', value: '2' },
        { itemid: '601', clock: '1000', ns: '500000002', value: '6' },
      ]);

      const result = await (zabbix as any).enrichProblemsWithItemHistory(problems);

      expect(result[0].comments).toBe('Value received: 9 / Last value received: 6');
      expect(result[1].comments).toBe('Value received: 2 / Last value received: 6');
      expect(result[2].comments).toBe('Value received: 6 / Last value received: 6');
    });

    it('expands {ITEM.VALUE} in opdata using historical value', async () => {
      const problems: any[] = [
        makeProblem(1000, {
          opdata: 'Value: {ITEM.VALUE}',
          items: [makeItem({ lastvalue: '99' })],
        }),
      ];
      zabbix.zabbixAPI.getHistory = jest.fn().mockResolvedValue([
        { itemid: '601', clock: '995', value: '12' },
        { itemid: '601', clock: '1010', value: '50' },
      ]);

      const result = await (zabbix as any).enrichProblemsWithItemHistory(problems);

      expect(result[0].opdata).toBe('Value: 12');
    });

    it('skips history fetch when no items have value_type', async () => {
      const problems: any[] = [
        makeProblem(1000, { items: [{ itemid: '601', name: 'i', key_: 'k', lastvalue: 'current' }] }),
      ];
      zabbix.zabbixAPI.getHistory = jest.fn();

      const result = await (zabbix as any).enrichProblemsWithItemHistory(problems);

      expect(result).toEqual(problems);
      expect(zabbix.zabbixAPI.getHistory).not.toHaveBeenCalled();
    });

    it('returns empty array unchanged without calling history API', async () => {
      zabbix.zabbixAPI.getHistory = jest.fn();

      const result = await (zabbix as any).enrichProblemsWithItemHistory([]);

      expect(result).toEqual([]);
      expect(zabbix.zabbixAPI.getHistory).not.toHaveBeenCalled();
    });

    it('bounds the history window span and passes a row limit even for long-open problems', async () => {
      const recent = 1_000_000;
      const sixtyDays = 60 * 86400;
      const problems: any[] = [makeProblem(recent - sixtyDays), makeProblem(recent)];
      const getHistory = jest.fn().mockResolvedValue([]);
      zabbix.zabbixAPI.getHistory = getHistory;

      await (zabbix as any).enrichProblemsWithItemHistory(problems);

      const [, timeFrom, timeTill, limit] = getHistory.mock.calls[0];
      // The 60-day problem span must NOT translate into a 60-day history query.
      expect(timeTill - timeFrom).toBeLessThan(2 * 86400);
      // A hard row cap must be sent to history.get.
      expect(typeof limit).toBe('number');
      expect(limit).toBeGreaterThan(0);
    });

    it('expands user-defined host macros in description and comments', async () => {
      const problems: any[] = [
        makeProblem(1000, {
          description: 'CONTACT: {$CONTACT}',
          comments: 'VERSION: {$VERSION}',
          hosts: [{ hostid: '10', name: 'host01', host: 'host01' }],
          items: [],
        }),
      ];
      zabbix.zabbixAPI.getHistory = jest.fn();
      zabbix.zabbixAPI.getMacros = jest.fn().mockResolvedValue([
        { macro: '{$CONTACT}', value: 'Pepe', hostid: '10' },
        { macro: '{$VERSION}', value: '6.4.1', hostid: '10' },
      ]);
      zabbix.zabbixAPI.getGlobalMacros = jest.fn().mockResolvedValue([]);

      const result = await (zabbix as any).enrichProblemsWithItemHistory(problems);

      expect(result[0].description).toBe('CONTACT: Pepe');
      expect(result[0].comments).toBe('VERSION: 6.4.1');
      expect(zabbix.zabbixAPI.getMacros).toHaveBeenCalledWith(['10']);
      expect(zabbix.zabbixAPI.getGlobalMacros).toHaveBeenCalled();
      expect(zabbix.zabbixAPI.getHistory).not.toHaveBeenCalled();
    });

    it('does not fetch macros when no user macros are present in text', async () => {
      const problems: any[] = [
        makeProblem(1000, {
          description: 'plain description',
          comments: 'plain comments',
          hosts: [{ hostid: '10' }],
        }),
      ];
      zabbix.zabbixAPI.getHistory = jest.fn().mockResolvedValue([]);
      zabbix.zabbixAPI.getMacros = jest.fn();
      zabbix.zabbixAPI.getGlobalMacros = jest.fn();

      await (zabbix as any).enrichProblemsWithItemHistory(problems);

      expect(zabbix.zabbixAPI.getMacros).not.toHaveBeenCalled();
      expect(zabbix.zabbixAPI.getGlobalMacros).not.toHaveBeenCalled();
    });

    it('falls back to global macros when host macro is not defined', async () => {
      const problems: any[] = [
        makeProblem(1000, {
          description: 'Region: {$REGION}',
          comments: '',
          hosts: [{ hostid: '10' }],
          items: [],
        }),
      ];
      zabbix.zabbixAPI.getHistory = jest.fn();
      zabbix.zabbixAPI.getMacros = jest.fn().mockResolvedValue([]);
      zabbix.zabbixAPI.getGlobalMacros = jest.fn().mockResolvedValue([{ macro: '{$REGION}', value: 'eu-west' }]);

      const result = await (zabbix as any).enrichProblemsWithItemHistory(problems);

      expect(result[0].description).toBe('Region: eu-west');
    });
  });

  describe('getSLI', () => {
    it('returns service status when target.slaProperty is status', async () => {
      const itservices = [{ serviceid: '1' }];
      const target = { slaProperty: 'status' } as any;
      const services = [{ serviceid: '1', status: 'ok' }];

      zabbix.zabbixAPI.getServices = jest.fn().mockResolvedValue(services);
      (handleServiceResponse as jest.Mock).mockReturnValue(['status-result']);

      const result = await zabbix.getSLI(itservices, [], [0, 10], target, {}, 'auto');

      expect(zabbix.zabbixAPI.getServices).toHaveBeenCalledWith(['1']);
      expect(handleServiceResponse).toHaveBeenCalledWith(services, itservices, target);
      expect(result).toEqual(['status-result']);
    });

    it('handles multiple SLA ids via handleMultiSLIResponse', async () => {
      const itservices = [{ serviceid: '1' }];
      const slas = [{ slaid: '10' }, { slaid: '20' }];
      const target = { slaProperty: 'sli' } as any;

      zabbix.zabbixAPI.getSLI = jest.fn().mockResolvedValueOnce({ sli: 'a' }).mockResolvedValueOnce({ sli: 'b' });
      (handleMultiSLIResponse as jest.Mock).mockReturnValue(['multi-result']);

      const result = await zabbix.getSLI(itservices, slas, [0, 10], target, {}, 'auto');

      expect(zabbix.zabbixAPI.getSLI).toHaveBeenCalledWith('10', ['1'], [0, 10], {}, 'auto');
      expect(zabbix.zabbixAPI.getSLI).toHaveBeenCalledWith('20', ['1'], [0, 10], {}, 'auto');
      expect(handleMultiSLIResponse).toHaveBeenCalledWith([{ sli: 'a' }, { sli: 'b' }], itservices, slas, target);
      expect(result).toEqual(['multi-result']);
    });

    it('handles single SLA id via handleSLIResponse', async () => {
      const itservices = [{ serviceid: '1' }];
      const slas = [{ slaid: '10' }];
      const target = { slaProperty: 'sli' } as any;

      zabbix.zabbixAPI.getSLI = jest.fn().mockResolvedValue({ sli: 'a' });
      (handleSLIResponse as jest.Mock).mockReturnValue(['single-result']);

      const result = await zabbix.getSLI(itservices, slas, [0, 10], target, {}, 'auto');

      expect(zabbix.zabbixAPI.getSLI).toHaveBeenCalledWith('10', ['1'], [0, 10], {}, 'auto');
      expect(handleSLIResponse).toHaveBeenCalledWith({ sli: 'a' }, itservices, target);
      expect(result).toEqual(['single-result']);
    });
  });

  describe('getSLA', () => {
    it('uses getSLA60 when SLA is supported', async () => {
      const itservices = [{ serviceid: '1' }, { serviceid: '2' }];
      const target = { slaProperty: 'sla' } as any;

      zabbix.supportSLA = jest.fn().mockReturnValue(true);
      zabbix.zabbixAPI.getSLA60 = jest.fn().mockResolvedValue({ sla: [] });
      (responseHandler.handleSLAResponse as jest.Mock).mockImplementation((itservice) => ({
        serviceid: itservice.serviceid,
      }));

      const result = await zabbix.getSLA(itservices, [0, 10], target, 'auto', {});

      expect(zabbix.zabbixAPI.getSLA60).toHaveBeenCalledWith(['1', '2'], [0, 10], {}, 'auto');
      expect(responseHandler.handleSLAResponse).toHaveBeenCalledTimes(2);
      expect(result).toEqual([{ serviceid: '1' }, { serviceid: '2' }]);
    });

    it('uses getSLA when SLA is not supported', async () => {
      const itservices = [{ serviceid: '1' }];
      const target = { slaProperty: 'sla' } as any;

      zabbix.supportSLA = jest.fn().mockReturnValue(false);
      zabbix.zabbixAPI.getSLA = jest.fn().mockResolvedValue({ sla: [] });
      (responseHandler.handleSLAResponse as jest.Mock).mockReturnValue({ serviceid: '1' });

      const result = await zabbix.getSLA(itservices, [0, 10], target, 'auto', {});

      expect(zabbix.zabbixAPI.getSLA).toHaveBeenCalledWith(['1'], [0, 10], {}, 'auto');
      expect(responseHandler.handleSLAResponse).toHaveBeenCalledWith(itservices[0], 'sla', { sla: [] });
      expect(result).toEqual([{ serviceid: '1' }]);
    });
  });

  describe('getItemsFromTarget', () => {
    it('forwards hostTags and evaltype from target into getItems options', async () => {
      zabbix.getItems = jest.fn().mockResolvedValue([{ itemid: '1' }]);
      const hostTags = [{ tag: 'product', value: 'A', operator: '1' as any }];
      const target = {
        group: { filter: 'Servers' },
        host: { filter: '.*' },
        application: { filter: '' },
        itemTag: { filter: '' },
        item: { filter: 'CPU' },
        hostTags,
        evaltype: '2' as any,
      };

      const result = await zabbix.getItemsFromTarget(target, { itemtype: 'num', showDisabledItems: false });
      expect(zabbix.getItems).toHaveBeenCalledWith('Servers', '.*', '', '', 'CPU', {
        itemtype: 'num',
        showDisabledItems: false,
        hostTags,
        evaltype: '2',
      });
      expect(result).toEqual([{ itemid: '1' }]);
    });

    it('does not forward hostTags and evaltype when queryType is non-Metrics (e.g. Text)', async () => {
      zabbix.getItems = jest.fn().mockResolvedValue([{ itemid: '1' }]);
      const hostTags = [{ tag: 'product', value: 'A', operator: '1' as any }];
      const target = {
        queryType: '2',
        group: { filter: 'Servers' },
        host: { filter: '.*' },
        application: { filter: '' },
        itemTag: { filter: '' },
        item: { filter: 'Logs' },
        hostTags,
        evaltype: '2' as any,
      };

      await zabbix.getItemsFromTarget(target, { itemtype: 'text' });
      expect(zabbix.getItems).toHaveBeenCalledWith('Servers', '.*', '', '', 'Logs', {
        itemtype: 'text',
        hostTags: undefined,
        evaltype: undefined,
      });
    });

    it('passes explicit options to getItems for non-Metrics queries', async () => {
      zabbix.getItems = jest.fn().mockResolvedValue([]);
      const target = {
        queryType: '2',
        group: { filter: 'group.*' },
        host: { filter: 'host.*' },
        application: { filter: '' },
        itemTag: { filter: '' },
        item: { filter: '' },
      };
      const options = {
        itemtype: 'text',
        hostTags: [{ tag: 'env', value: 'prod', operator: HostTagOperatorValue.Contains }],
        evaltype: ZabbixTagEvalType.AndOr,
      };

      await zabbix.getItemsFromTarget(target, options);

      expect(zabbix.getItems).toHaveBeenCalledWith('group.*', 'host.*', '', '', '', options);
    });
  });

  describe('getHostsFromICTarget and getHostsApsFromTarget', () => {
    it('forwards hostTags and evaltype to getHosts, getApps, and getItems', async () => {
      zabbix.getHosts = jest.fn().mockResolvedValue([{ hostid: '10', name: 'host01' }]);
      zabbix.getApps = jest.fn().mockResolvedValue([{ applicationid: '100', name: 'App' }]);
      zabbix.getItems = jest.fn().mockResolvedValue([{ itemid: '1', name: 'CPU' }]);

      const hostTags = [{ tag: 'env', value: 'prod', operator: '1' as any }];
      const target = {
        group: { filter: 'Servers' },
        host: { filter: 'host01' },
        application: { filter: 'App' },
        itemTag: { filter: '' },
        item: { filter: 'CPU' },
        hostTags,
        evaltype: '0' as any,
      };

      const [hosts, apps, items] = await zabbix.getHostsFromICTarget(target, { itemtype: 'num' });

      expect(zabbix.getHosts).toHaveBeenCalledWith('Servers', 'host01', hostTags, '0');
      expect(zabbix.getApps).toHaveBeenCalledWith('Servers', 'host01', 'App', hostTags, '0');
      expect(zabbix.getItems).toHaveBeenCalledWith('Servers', 'host01', 'App', '', 'CPU', {
        itemtype: 'num',
        hostTags,
        evaltype: '0',
      });
      expect(hosts).toEqual([{ hostid: '10', name: 'host01' }]);
      expect(apps).toEqual([{ applicationid: '100', name: 'App' }]);
      expect(items).toEqual([{ itemid: '1', name: 'CPU' }]);
    });

    it('does not forward hostTags and evaltype when queryType is non-Metrics (e.g. Triggers)', async () => {
      zabbix.getHosts = jest.fn().mockResolvedValue([{ hostid: '10', name: 'host01' }]);
      zabbix.getApps = jest.fn().mockResolvedValue([{ applicationid: '100', name: 'App' }]);
      zabbix.getItems = jest.fn().mockResolvedValue([{ itemid: '1', name: 'CPU' }]);

      const hostTags = [{ tag: 'env', value: 'prod', operator: '1' as any }];
      const target = {
        queryType: '4',
        group: { filter: 'Servers' },
        host: { filter: 'host01' },
        application: { filter: 'App' },
        itemTag: { filter: '' },
        item: { filter: 'CPU' },
        hostTags,
        evaltype: '0' as any,
      };

      await zabbix.getHostsFromICTarget(target, { itemtype: 'num' });

      expect(zabbix.getHosts).toHaveBeenCalledWith('Servers', 'host01', undefined, undefined);
      expect(zabbix.getApps).toHaveBeenCalledWith('Servers', 'host01', 'App', undefined, undefined);
      expect(zabbix.getItems).toHaveBeenCalledWith('Servers', 'host01', 'App', '', 'CPU', {
        itemtype: 'num',
        hostTags: undefined,
        evaltype: undefined,
      });
    });
  });

  describe('getAllItems host tag handling', () => {
    it('returns empty array when getHosts returns empty array (e.g. tag filter matches 0 hosts)', async () => {
      zabbix.version = '6.4.0';
      zabbix.getHosts = jest.fn().mockResolvedValue([]);
      zabbix.zabbixAPI.getItems = jest.fn();

      const hostTags = [{ tag: 'product', value: 'nonexistent', operator: '1' as any }];
      const items = await zabbix.getAllItems('Servers', '.*', '', '', { hostTags, evaltype: '0' });

      expect(zabbix.getHosts).toHaveBeenCalledWith('Servers', '.*', hostTags, '0');
      expect(zabbix.zabbixAPI.getItems).not.toHaveBeenCalled();
      expect(items).toEqual([]);
    });

    it('returns empty array in getAllItemsBefore54 when getApps returns empty hostids', async () => {
      zabbix.version = '5.0.0';
      const emptyApps: any = [];
      emptyApps.hostids = [];
      emptyApps.appFilterEmpty = true;
      zabbix.getApps = jest.fn().mockResolvedValue(emptyApps);
      zabbix.zabbixAPI.getItems = jest.fn();

      const hostTags = [{ tag: 'product', value: 'nonexistent', operator: '1' as any }];
      const items = await zabbix.getAllItemsBefore54('Servers', '.*', '', '', { hostTags, evaltype: '0' });

      expect(zabbix.zabbixAPI.getItems).not.toHaveBeenCalled();
      expect(items).toEqual([]);
    });

    it('forwards options.hostTags and options.evaltype to getHosts', async () => {
      zabbix.version = '6.4.0';
      zabbix.getHosts = jest.fn().mockResolvedValue([{ hostid: '1', name: 'host1' }]);
      zabbix.zabbixAPI.getItems = jest.fn().mockResolvedValue([]);

      const hostTags: HostTagFilter[] = [{ tag: 'env', value: 'prod', operator: HostTagOperatorValue.Contains }];
      const evaltype = ZabbixTagEvalType.AndOr;

      await zabbix.getAllItems('group.*', 'host.*', '', '', { hostTags, evaltype });

      expect(zabbix.getHosts).toHaveBeenCalledWith('group.*', 'host.*', hostTags, evaltype);
    });

    it('works when options has no hostTags and evaltype', async () => {
      zabbix.version = '6.4.0';
      zabbix.getHosts = jest.fn().mockResolvedValue([{ hostid: '1', name: 'host1' }]);
      zabbix.zabbixAPI.getItems = jest.fn().mockResolvedValue([]);

      await zabbix.getAllItems('group.*', 'host.*', '', '');

      expect(zabbix.getHosts).toHaveBeenCalledWith('group.*', 'host.*', undefined, undefined);
    });
  });

  describe('getHosts', () => {
    beforeEach(() => {
      zabbix.getAllHosts = jest.fn().mockResolvedValue([{ hostid: '1', name: 'host1' }]);
    });

    it('forwards hostTagFilters and evalType to getAllHosts', async () => {
      const hostTagFilters: HostTagFilter[] = [{ tag: 'env', value: 'prod', operator: HostTagOperatorValue.Contains }];
      const evalType = ZabbixTagEvalType.AndOr;

      await zabbix.getHosts('group.*', 'host.*', hostTagFilters, evalType);

      expect(zabbix.getAllHosts).toHaveBeenCalledWith('group.*', false, hostTagFilters, evalType);
    });

    it('works without hostTagFilters and evalType', async () => {
      await zabbix.getHosts('group.*', 'host.*');

      expect(zabbix.getAllHosts).toHaveBeenCalledWith('group.*', false, undefined, undefined);
    });
  });

  describe('expandProblemUrls', () => {
    beforeEach(() => {
      zabbix = new Zabbix(ctx);
      // Host 10 links template 20, which links template 30. Host 11 links template 21.
      const links: Record<string, string[]> = { '10': ['20'], '11': ['21'], '20': ['30'], '21': [], '30': [] };
      zabbix.zabbixAPI.getParentTemplates = jest.fn(async (ids: string[]) =>
        ids.map((id) => ({ hostid: id, parentTemplates: links[id].map((templateid) => ({ templateid })) }))
      );
      zabbix.zabbixAPI.getMacros = jest.fn().mockResolvedValue([
        { macro: '{$WIKI}', value: 'https://wiki.from-template-30', hostid: '30' },
        { macro: '{$WIKI}', value: 'https://wiki.from-template-21', hostid: '21' },
        { macro: '{$PAGE}', value: 'template-page', hostid: '20' },
        { macro: '{$PAGE}', value: 'host-page', hostid: '10' },
      ]);
      zabbix.zabbixAPI.getGlobalMacros = jest.fn().mockResolvedValue([{ macro: '{$GLOBAL}', value: 'g' }]);
      zabbix.zabbixAPI.getHistory = jest.fn();
    });

    const problem = (url: string, hostid = '10', overrides = {}): any => ({
      triggerid: '500',
      eventid: '900',
      url,
      hosts: [{ hostid, host: `host-${hostid}`, name: `Host ${hostid}` }],
      ...overrides,
    });

    it('resolves a URL that is only a user macro defined on a nested template (#1608)', async () => {
      const [result] = await zabbix.expandProblemUrls([problem('{$WIKI}')]);
      expect(result.url).toBe('https://wiki.from-template-30');
    });

    it('resolves each problem with its own templates and prefers the nearest definition', async () => {
      const result = await zabbix.expandProblemUrls([
        problem('{$WIKI}/{$PAGE}?t={TRIGGER.ID}&e={EVENT.ID}&h={HOST.HOST}&n={HOST.NAME}&i={HOST.ID}'),
        problem('{$WIKI}/{$GLOBAL}/{$MISSING}', '11'),
      ]);
      expect(result.map((p) => p.url)).toEqual([
        'https://wiki.from-template-30/host-page?t=500&e=900&h=host-10&n=Host 10&i=10',
        'https://wiki.from-template-21/g/{$MISSING}',
      ]);
      expect(zabbix.zabbixAPI.getMacros).toHaveBeenCalledWith(['10', '11', '20', '21', '30']);
    });

    it('makes no API calls when URLs have no user macros, and never fetches history', async () => {
      const plain = problem('https://example.com/static');
      const result = await zabbix.expandProblemUrls([plain, problem('https://x/{HOST.HOST}'), problem('')]);
      expect(result.map((p) => p.url)).toEqual(['https://example.com/static', 'https://x/host-10', '']);
      expect(result[0]).toBe(plain);
      expect(zabbix.zabbixAPI.getParentTemplates).not.toHaveBeenCalled();
      expect(zabbix.zabbixAPI.getMacros).not.toHaveBeenCalled();
      expect(zabbix.zabbixAPI.getHistory).not.toHaveBeenCalled();
    });

    it('keeps every row when the user macro lookup fails', async () => {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      zabbix.zabbixAPI.getMacros = jest.fn().mockRejectedValue(new Error('Permission denied'));
      const result = await zabbix.expandProblemUrls([problem('{$WIKI}?t={TRIGGER.ID}'), problem('https://plain')]);
      expect(result.map((p) => p.url)).toEqual(['', 'https://plain']);
      warn.mockRestore();
    });

    it('drops links that would not be absolute URLs with an allowed scheme, keeping the rows (#1608)', async () => {
      const result = await zabbix.expandProblemUrls([
        problem('{$UNDEFINED}'),
        problem('zabbix.php?action=problem.view'),
        problem('javascript:alert(1)'),
        problem('https://example.com/{$UNDEFINED}'),
      ]);
      expect(result).toHaveLength(4);
      expect(result.map((p) => p.url)).toEqual(['', '', '', 'https://example.com/{$UNDEFINED}']);
    });

    it('drops the link when a secret or vault macro wins, without falling back to a global macro', async () => {
      zabbix.zabbixAPI.getMacros = jest.fn().mockResolvedValue([
        { macro: '{$WIKI}', hostid: '10', type: '1' },
        { macro: '{$VAULT}', value: 'secret/zabbix:url', hostid: '20', type: '2' },
      ]);
      zabbix.zabbixAPI.getGlobalMacros = jest.fn().mockResolvedValue([
        { macro: '{$WIKI}', value: 'https://global.example.com', type: '0' },
        { macro: '{$VAULT}', value: 'https://global.example.com', type: '0' },
      ]);
      const result = await zabbix.expandProblemUrls([problem('{$WIKI}'), problem('https://x/?v={$VAULT}')]);
      expect(result.map((p) => p.url)).toEqual(['', '']);
    });

    it('takes user macros from the lowest host ID, whatever order the API returns the hosts in', async () => {
      zabbix.zabbixAPI.getParentTemplates = jest.fn(async (ids: string[]) => ids.map((hostid) => ({ hostid })));
      zabbix.zabbixAPI.getMacros = jest.fn().mockResolvedValue([
        { macro: '{$WIKI}', value: 'https://wiki.host-100', hostid: '100' },
        { macro: '{$WIKI}', value: 'https://wiki.host-20', hostid: '20' },
      ]);
      const hosts = [{ hostid: '100' }, { hostid: '20' }];
      const [result] = await zabbix.expandProblemUrls([problem('{$WIKI}', '100', { hosts })]);
      expect(result.url).toBe('https://wiki.host-20');
      expect(result.hosts).toEqual(hosts);
    });

    it('leaves {HOST.*} unexpanded when the trigger has more than one host', async () => {
      const hosts = [
        { hostid: '20', host: 'host-20', name: 'Host 20' },
        { hostid: '10', host: 'host-10', name: 'Host 10' },
      ];
      const [result] = await zabbix.expandProblemUrls([
        problem('https://x/{HOST.ID}/{HOST.HOST}/{HOST.NAME}?t={TRIGGER.ID}', '20', { hosts }),
      ]);
      expect(result.url).toBe('https://x/{HOST.ID}/{HOST.HOST}/{HOST.NAME}?t=500');
    });

    it('stops walking templates after a bounded number of levels', async () => {
      zabbix.zabbixAPI.getParentTemplates = jest.fn(async (ids: string[]) =>
        ids.map((id) => ({ hostid: id, parentTemplates: [{ templateid: String(Number(id) + 1) }] }))
      );
      await zabbix.expandProblemUrls([problem('{$WIKI}')]);
      expect(zabbix.zabbixAPI.getParentTemplates).toHaveBeenCalledTimes(10);
    });
  });
});
