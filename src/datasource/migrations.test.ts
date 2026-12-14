import _ from 'lodash';
import { getDataSourceInstanceSettings } from '@grafana/plugin-compat/datasources';
import { getUIDFromID, migrate, migrateDSConfig, DS_CONFIG_SCHEMA, DS_QUERY_SCHEMA } from './migrations';
import { itemTagsToQueryParam, problemTagsToQueryParam } from './utils';
import { ZabbixAPIConnector } from './zabbix/connectors/zabbix_api/zabbixAPIConnector';
import { Zabbix } from './zabbix/zabbix';
import * as c from './constants';

jest.mock('@grafana/plugin-compat/datasources', () => ({
  getDataSourceInstanceSettings: jest.fn(),
}));

const mockedGetDataSourceInstanceSettings = getDataSourceInstanceSettings as jest.MockedFunction<
  typeof getDataSourceInstanceSettings
>;

describe('Migrations', () => {
  let ctx: any = {};

  describe('When migrating datasource config', () => {
    beforeEach(() => {
      ctx.jsonData = {
        dbConnection: {
          enable: true,
          datasourceId: 1,
        },
      };
    });

    it('should change direct DB connection setting to flat style', () => {
      migrateDSConfig(ctx.jsonData);
      expect(ctx.jsonData).toEqual({
        dbConnectionEnable: true,
        dbConnectionDatasourceId: 1,
        schema: DS_CONFIG_SCHEMA,
      });
    });

    it('should keep dbConnectionDatasourceId so it can be resolved to a UID later', () => {
      ctx.jsonData = {
        dbConnectionDatasourceId: 1,
        dbConnectionEnable: true,
        schema: 3,
      };
      migrateDSConfig(ctx.jsonData);
      expect(ctx.jsonData).toEqual({
        dbConnectionEnable: true,
        dbConnectionDatasourceId: 1,
        schema: DS_CONFIG_SCHEMA,
      });
    });

    it('should drop dbConnectionDatasourceId when the UID is already set', () => {
      ctx.jsonData = {
        dbConnectionDatasourceId: 1,
        dbConnectionDatasourceUID: 'datasource-1',
        dbConnectionEnable: true,
        schema: 3,
      };
      migrateDSConfig(ctx.jsonData);
      expect(ctx.jsonData).toEqual({
        dbConnectionEnable: true,
        dbConnectionDatasourceUID: 'datasource-1',
        schema: DS_CONFIG_SCHEMA,
      });
    });

    it('should not touch anything if schema is up to date', () => {
      ctx.jsonData = {
        futureOptionOne: 'foo',
        futureOptionTwo: 'bar',
        schema: DS_CONFIG_SCHEMA,
      };
      migrateDSConfig(ctx.jsonData);
      expect(ctx.jsonData).toMatchObject({
        futureOptionOne: 'foo',
        futureOptionTwo: 'bar',
        schema: DS_CONFIG_SCHEMA,
      });
      expect(ctx.jsonData.dbConnectionEnable).toBeUndefined();
      expect(ctx.jsonData.dbConnectionDatasourceUID).toBeUndefined();
    });

    it('should upgrade schema when schema is missing (old config with no db connection)', () => {
      ctx.jsonData = {
        username: 'zabbix',
        trends: true,
        trendsFrom: '7d',
      };
      migrateDSConfig(ctx.jsonData);
      expect(ctx.jsonData.schema).toBe(DS_CONFIG_SCHEMA);
      expect(ctx.jsonData.username).toBe('zabbix');
    });

    it('should migrate timeout string to number when schema < 3 (including "0" and "")', () => {
      ctx.jsonData = { schema: 2, timeout: '30' };
      migrateDSConfig(ctx.jsonData);
      expect(ctx.jsonData.timeout).toBe(30);

      ctx.jsonData = { schema: 2, timeout: '0' };
      migrateDSConfig(ctx.jsonData);
      expect(ctx.jsonData.timeout).toBe(0);

      ctx.jsonData = { schema: 2, timeout: '' };
      migrateDSConfig(ctx.jsonData);
      expect(ctx.jsonData.timeout).toBeNull();
    });
  });

  describe('When handling provisioned datasource config', () => {
    beforeEach(() => {
      ctx.jsonData = {
        username: 'zabbix',
        password: 'zabbix',
        trends: true,
        trendsFrom: '7d',
        trendsRange: '4d',
        cacheTTL: '1h',
        alerting: true,
        addThresholds: false,
        alertingMinSeverity: 3,
        disableReadOnlyUsersAck: true,
        dbConnectionEnable: true,
        dbConnectionDatasourceName: 'MySQL Zabbix',
        dbConnectionRetentionPolicy: 'one_year',
      };
    });

    it('should not touch anything if schema is up to date', () => {
      const originalConf = _.cloneDeep(ctx.jsonData);
      migrateDSConfig(ctx.jsonData);
      expect(ctx.jsonData).toMatchObject(originalConf);
      expect(ctx.jsonData.dbConnectionEnable).toBe(true);
      expect(ctx.jsonData.dbConnectionDatasourceName).toBeDefined();
    });
  });

  describe('When migrating problem tag filters (schema 13)', () => {
    const problemsTarget = (overrides: any = {}) => ({
      schema: 12,
      queryType: c.MODE_PROBLEMS,
      group: { filter: '' },
      host: { filter: '' },
      application: { filter: '' },
      item: { filter: '' },
      macro: { filter: '' },
      options: {},
      tags: { filter: 'environment:production, service' },
      ...overrides,
    });

    it('should convert the free-text tags filter to structured filters with the Equals operator', () => {
      const target = migrate(problemsTarget());

      expect(target.problemTags).toEqual([
        { tag: 'environment', value: 'production', operator: '1' },
        { tag: 'service', value: '', operator: '1' },
      ]);
      expect(target.tags.filter).toBe('');
      expect(target.schema).toBe(DS_QUERY_SCHEMA);
    });

    it('should produce the exact tags param the legacy text filter sent to the API', () => {
      // Regression guard: dashboards saved before schema 13 must keep returning the
      // same problems. The old code parsed the text filter and sent every tag with
      // operator 1 (Equal) — the migrated structured filters must yield the same param.
      const target = migrate(problemsTarget());

      expect(problemTagsToQueryParam(target.problemTags)).toEqual([
        { tag: 'environment', value: 'production', operator: 1 },
        { tag: 'service', value: '', operator: 1 },
      ]);
    });

    it('should not touch the tags filter of triggers targets', () => {
      const target = migrate(problemsTarget({ queryType: c.MODE_TRIGGERS }));

      expect(target.problemTags).toBeUndefined();
      expect(target.tags.filter).toBe('environment:production, service');
    });

    it('should not overwrite existing structured filters', () => {
      const problemTags = [{ tag: 'app', value: 'db', operator: '4' }];
      const target = migrate(problemsTarget({ problemTags }));

      expect(target.problemTags).toEqual(problemTags);
    });

    it('should not run again when schema is up to date', () => {
      const target = migrate(problemsTarget({ schema: 13 }));

      expect(target.problemTags).toBeUndefined();
      expect(target.tags.filter).toBe('environment:production, service');
    });

    it('should leave targets without a tags filter unchanged', () => {
      const target = migrate(problemsTarget({ tags: { filter: '' } }));

      expect(target.problemTags).toBeUndefined();
    });
  });

  describe('When migrating item tag filters (schema 14)', () => {
    const metricsTarget = (overrides: any = {}) => ({
      schema: 13,
      queryType: c.MODE_METRICS,
      group: { filter: 'Servers' },
      host: { filter: 'web01' },
      application: { filter: '' },
      itemTag: { filter: 'component: cpu, env: prod, legacy' },
      item: { filter: '/.*/' },
      options: {},
      ...overrides,
    });

    it('should convert the free-text filter to Equals rows combined with OR', () => {
      const target = migrate(metricsTarget());

      expect(target.itemTags).toEqual([
        { tag: 'component', value: 'cpu', operator: '1' },
        { tag: 'env', value: 'prod', operator: '1' },
        { tag: 'legacy', value: '', operator: '1' },
      ]);
      expect(target.itemTagsEvalType).toBe('2');
      expect(target.itemTag.filter).toBe('');
      expect(target.schema).toBe(DS_QUERY_SCHEMA);
    });

    it('should keep a regex as a single row', () => {
      const target = migrate(metricsTarget({ itemTag: { filter: '/^component: (cpu|memory)$/' } }));

      expect(target.itemTags).toEqual([{ tag: '/^component: (cpu|memory)$/', value: '', operator: '1' }]);
    });

    it('should keep a variable as a row whose tag holds the variable', () => {
      const target = migrate(metricsTarget({ itemTag: { filter: '$itemtag' } }));

      expect(target.itemTags).toEqual([{ tag: '$itemtag', value: '', operator: '1' }]);
    });

    it('should migrate triggers and text queries too', () => {
      for (const queryType of [c.MODE_TRIGGERS, c.MODE_TEXT]) {
        const target = migrate(metricsTarget({ queryType }));
        expect(target.itemTags).toHaveLength(3);
      }
    });

    it('should not overwrite existing rows or run again when schema is up to date', () => {
      const itemTags = [{ tag: 'app', value: '', operator: '4' }];
      expect(migrate(metricsTarget({ itemTags })).itemTags).toEqual(itemTags);

      const upToDate = migrate(metricsTarget({ schema: 14 }));
      expect(upToDate.itemTags).toBeUndefined();
      expect(upToDate.itemTag.filter).toBe('component: cpu, env: prod, legacy');
    });

    it('should leave queries without an item tag filter unchanged', () => {
      const target = migrate(metricsTarget({ itemTag: { filter: '' } }));

      expect(target.itemTags).toBeUndefined();
      expect(target.itemTagsEvalType).toBeUndefined();
    });

    // A migrated query must return the same items: item.get gets the same tags and evaltype the
    // free-text filter produced before schema 14.
    describe('item.get request', () => {
      const itemGetParams = async (target: any) => {
        const request = jest.fn().mockResolvedValue([]);
        const zabbix: any = Object.create(Zabbix.prototype);
        zabbix.zabbixAPI = Object.assign(Object.create(ZabbixAPIConnector.prototype), {
          version: '7.0.0',
          request,
          isZabbix54OrHigher: () => true,
        });
        zabbix.isZabbix54OrHigher = () => true;
        zabbix.getHosts = jest.fn().mockResolvedValue([{ hostid: '10' }]);
        zabbix.getItemTags = jest.fn().mockResolvedValue([{ name: 'component: cpu' }, { name: 'component: memory' }]);
        zabbix.expandUserMacro = (items: any) => items;
        await zabbix.getItemsFromTarget(target, {});
        return request.mock.calls[0][1];
      };

      // What the free-text filter sent before schema 14: every "tag: value" with operator '1'
      // (a regex first expanded to the matching tags), evaltype 2.
      it.each([
        [
          'a tag list',
          'component: cpu, env: prod, legacy',
          [
            { tag: 'component', value: 'cpu', operator: '1' },
            { tag: 'env', value: 'prod', operator: '1' },
            { tag: 'legacy', value: '', operator: '1' },
          ],
        ],
        ['a single tag', 'component: cpu', [{ tag: 'component', value: 'cpu', operator: '1' }]],
        [
          'a regex',
          '/^component/',
          [
            { tag: 'component', value: 'cpu', operator: '1' },
            { tag: 'component', value: 'memory', operator: '1' },
          ],
        ],
      ])('should send the same item.get tags as before for %s', async (_name, filter, legacyTags) => {
        const params = await itemGetParams(migrate(metricsTarget({ itemTag: { filter } })));

        expect(params.tags).toEqual(legacyTags);
        expect(params.evaltype).toBe(2);
      });

      it('should send the legacy filter as Equals rows', () => {
        const target = migrate(metricsTarget());
        expect(itemTagsToQueryParam(target.itemTags)).toEqual([
          { tag: 'component', value: 'cpu', operator: '1' },
          { tag: 'env', value: 'prod', operator: '1' },
          { tag: 'legacy', value: '', operator: '1' },
        ]);
      });
    });
  });

  describe('getUIDFromID', () => {
    it('should return the matching datasource uid', async () => {
      mockedGetDataSourceInstanceSettings.mockResolvedValue({ id: 2, uid: 'datasource-2' } as any);

      const uid = await getUIDFromID(2);

      expect(uid).toBe('datasource-2');
      expect(mockedGetDataSourceInstanceSettings).toHaveBeenCalledWith('2');
    });

    it('should return undefined when datasource is not found', async () => {
      mockedGetDataSourceInstanceSettings.mockResolvedValue(undefined);

      const uid = await getUIDFromID(999);

      expect(uid).toBeUndefined();
    });

    it('should return undefined when the lookup matches another datasource by uid or name', async () => {
      mockedGetDataSourceInstanceSettings.mockResolvedValue({ id: 7, uid: '2' } as any);

      const uid = await getUIDFromID(2);

      expect(uid).toBeUndefined();
    });
  });
});
