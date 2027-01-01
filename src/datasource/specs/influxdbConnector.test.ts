import { DataQueryResponse, DataSourceApi, FieldType, PluginType, toDataFrame } from '@grafana/data';
import { of } from 'rxjs';
import { dataResponseToTimeSeries } from '../responseHandler';
import { compactQuery } from '../utils';
import { InfluxDBConnector } from '../zabbix/connectors/influxdb/influxdbConnector';

describe('InfluxDBConnector', () => {
  let ctx: any = {};
  const datasourceMock: DataSourceApi = {
    type: 'influxdb',
    id: 42,
    uid: 'influxdb',
    name: 'InfluxDB DS',
    query: jest.fn().mockResolvedValue({ data: [] }),
    testDatasource: jest.fn().mockResolvedValue({ data: [] }),
    meta: {
      id: '42',
      name: 'InfluxDB DS',
      type: PluginType.datasource,
      info: {
        author: {
          name: 'InfluxDB DS',
        },
        description: 'InfluxDB DS',
        links: [],
        logos: {
          small: 'InfluxDB DS',
          large: 'InfluxDB DS',
        },
        screenshots: [],
        updated: '2026-02-25',
        version: '1.0.0',
      },
      module: 'influxdb',
      baseUrl: 'http://influxdb.org',
    },
    getRef: jest.fn().mockResolvedValue({ data: [] }),
  };

  beforeEach(() => {
    ctx.options = { retentionPolicy: 'longterm' };
    ctx.influxDBConnector = new InfluxDBConnector(datasourceMock, ctx.options);
    ctx.influxDBConnector.invokeInfluxDBQuery = jest.fn().mockResolvedValue([]);
    ctx.defaultQueryParams = {
      itemids: ['123', '234'],
      range: { timeFrom: 15000, timeTill: 15100 },
      intervalSec: 5,
      table: 'history',
      aggFunction: 'MAX',
    };
  });

  describe('When building InfluxDB query', () => {
    it('should build proper query', () => {
      const { itemids, range, intervalSec, table, aggFunction } = ctx.defaultQueryParams;
      const query = ctx.influxDBConnector.buildHistoryQuery(itemids, table, range, intervalSec, aggFunction);
      const expected = compactQuery(`SELECT MAX("value")
                                     FROM "history"
                                     WHERE ("itemid" = '123' OR "itemid" = '234')
                                       AND "time" >= 15000s
                                       AND "time" <= 15100s
                                     GROUP BY time(5s), "itemid" fill(none)
      `);
      expect(query).toBe(expected);
    });

    it('should use MEAN instead of AVG', () => {
      const { itemids, range, intervalSec, table } = ctx.defaultQueryParams;
      const aggFunction = 'avg';
      const query = ctx.influxDBConnector.buildHistoryQuery(itemids, table, range, intervalSec, aggFunction);
      const expected = compactQuery(`SELECT MEAN("value")
                                     FROM "history"
                                     WHERE ("itemid" = '123' OR "itemid" = '234')
                                       AND "time" >= 15000s
                                       AND "time" <= 15100s
                                     GROUP BY time(5s), "itemid" fill(none)
      `);
      expect(query).toBe(expected);
    });
  });

  describe('When invoking InfluxDB query', () => {
    it('should query proper table depending on item type', () => {
      const { timeFrom, timeTill } = ctx.defaultQueryParams.range;
      const options = { intervalMs: 5000 };
      const items = [{ itemid: '123', value_type: 3 }];
      const expectedQuery = compactQuery(`SELECT MEAN("value")
                                          FROM "history_uint"
                                          WHERE ("itemid" = '123')
                                            AND "time" >= 15000s
                                            AND "time" <= 15100s
                                          GROUP BY time(5s), "itemid" fill(none)
      `);
      ctx.influxDBConnector.getHistory(items, timeFrom, timeTill, options);
      expect(ctx.influxDBConnector.invokeInfluxDBQuery).toHaveBeenCalledWith(expectedQuery);
    });

    it('should split query if different item types are used', () => {
      const { timeFrom, timeTill } = ctx.defaultQueryParams.range;
      const options = { intervalMs: 5000 };
      const items = [
        { itemid: '123', value_type: 0 },
        { itemid: '234', value_type: 3 },
      ];
      const sharedQueryPart = `AND "time" >= 15000s AND "time" <= 15100s GROUP BY time(5s), "itemid" fill(none)`;
      const expectedQueryFirst = compactQuery(`SELECT MEAN("value")
                                               FROM "history"
                                               WHERE ("itemid" = '123') ${sharedQueryPart}
      `);
      const expectedQuerySecond = compactQuery(`SELECT MEAN("value")
                                                FROM "history_uint"
                                                WHERE ("itemid" = '234') ${sharedQueryPart}
      `);
      ctx.influxDBConnector.getHistory(items, timeFrom, timeTill, options);
      expect(ctx.influxDBConnector.invokeInfluxDBQuery).toHaveBeenCalledTimes(2);
      expect(ctx.influxDBConnector.invokeInfluxDBQuery).toHaveBeenNthCalledWith(1, expectedQueryFirst);
      expect(ctx.influxDBConnector.invokeInfluxDBQuery).toHaveBeenNthCalledWith(2, expectedQuerySecond);
    });

    it('should use the same table for trends query if no retention policy set', () => {
      ctx.influxDBConnector.retentionPolicy = '';
      const { timeFrom, timeTill } = ctx.defaultQueryParams.range;
      const options = { intervalMs: 5000 };
      const items = [{ itemid: '123', value_type: 3 }];
      const expectedQuery = compactQuery(`SELECT MEAN("value")
                                          FROM "history_uint"
                                          WHERE ("itemid" = '123')
                                            AND "time" >= 15000s
                                            AND "time" <= 15100s
                                          GROUP BY time(5s), "itemid" fill(none)
      `);
      ctx.influxDBConnector.getTrends(items, timeFrom, timeTill, options);
      expect(ctx.influxDBConnector.invokeInfluxDBQuery).toHaveBeenCalledWith(expectedQuery);
    });

    it('should use retention policy name for trends query if it was set', () => {
      const { timeFrom, timeTill } = ctx.defaultQueryParams.range;
      const options = { intervalMs: 5000 };
      const items = [{ itemid: '123', value_type: 3 }];
      const expectedQuery = compactQuery(`SELECT MEAN("value_avg")
                                          FROM "longterm"."history_uint"
                                          WHERE ("itemid" = '123')
                                            AND "time" >= 15000s
                                            AND "time" <= 15100s
                                          GROUP BY time(5s), "itemid" fill(none)
      `);
      ctx.influxDBConnector.getTrends(items, timeFrom, timeTill, options);
      expect(ctx.influxDBConnector.invokeInfluxDBQuery).toHaveBeenCalledWith(expectedQuery);
    });

    it('should use proper value column if retention policy set (trends used)', () => {
      const { timeFrom, timeTill } = ctx.defaultQueryParams.range;
      const options = { intervalMs: 5000, consolidateBy: 'max' };
      const items = [{ itemid: '123', value_type: 3 }];
      const expectedQuery = compactQuery(`SELECT MAX("value_max")
                                          FROM "longterm"."history_uint"
                                          WHERE ("itemid" = '123')
                                            AND "time" >= 15000s
                                            AND "time" <= 15100s
                                          GROUP BY time(5s), "itemid" fill(none)
      `);
      ctx.influxDBConnector.getTrends(items, timeFrom, timeTill, options);
      expect(ctx.influxDBConnector.invokeInfluxDBQuery).toHaveBeenCalledWith(expectedQuery);
    });
  });

  describe('When aggregating trends stored under a retention policy', () => {
    const getTrendsQuery = (consolidateBy: string) => {
      ctx.influxDBConnector.getTrends([{ itemid: '123', value_type: 3 }], 15000, 15100, {
        intervalMs: 5000,
        consolidateBy,
      });
      return ctx.influxDBConnector.invokeInfluxDBQuery.mock.calls[0][0];
    };
    const filter = `WHERE ("itemid" = '123') AND "time" >= 15000s AND "time" <= 15100s GROUP BY time(5s), "itemid" fill(none)`;

    it('should add up the number of values for count', () => {
      expect(getTrendsQuery('count')).toBe(`SELECT SUM("num") FROM "longterm"."history_uint" ${filter}`);
    });

    it('should add up the hourly sums for sum', () => {
      expect(getTrendsQuery('sum')).toBe(
        `SELECT SUM("value_sum") FROM (SELECT "num" * "value_avg" AS "value_sum" FROM "longterm"."history_uint" WHERE ("itemid" = '123')) ${filter}`
      );
    });
  });

  describe('When running InfluxDB query', () => {
    const items = [
      { itemid: '123', value_type: 3, name: 'Item 1' },
      { itemid: '234', value_type: 3, name: 'Item 2' },
    ];
    const itemFrame = (itemid: string, values: Array<number | null>) =>
      toDataFrame({
        name: 'history_uint.max',
        fields: [
          { name: 'Time', type: FieldType.time, values: [15000000, 15005000] },
          { name: 'Value', type: FieldType.number, labels: { itemid }, values },
        ],
      });
    const getHistory = (response: DataQueryResponse) => {
      const query = jest.fn().mockReturnValue(of(response));
      const connector = new InfluxDBConnector({ ...datasourceMock, query } as any, { retentionPolicy: '' });
      return { query, history: connector.getHistory(items, 15000, 15100, { intervalMs: 5000, consolidateBy: 'max' }) };
    };

    it('should send the query as a raw query', async () => {
      const { query, history } = getHistory({ data: [] });

      expect(await history).toEqual([]);
      // Grafana cancels a running request when another one has the same requestId
      expect(query).toHaveBeenCalledWith({
        targets: [{ refId: 'A', query: expect.stringContaining('SELECT MAX("value")'), rawQuery: true }],
      });
    });

    it('should return the values of each item', async () => {
      const { history } = getHistory({ data: [itemFrame('234', [3, 4]), itemFrame('123', [1, null])] });

      const series = dataResponseToTimeSeries(await history, items, { intervalMs: 5000 });
      expect(series.map((s) => [s.meta.item.itemid, s.ts])).toEqual([
        [
          '234',
          [
            { time: 15000, value: 3 },
            { time: 15005, value: 4 },
          ],
        ],
        ['123', [{ time: 15000, value: 1 }]],
      ]);
    });

    it('should fail when the data source returns an error', async () => {
      const { history } = getHistory({ data: [], errors: [{ refId: 'A', message: 'database not found: zabbix' }] });

      await expect(history).rejects.toThrow('InfluxDB error: database not found: zabbix');
    });
  });
});
