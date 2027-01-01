import { SQLConnector } from '../zabbix/connectors/sql/sqlConnector';
import { compactQuery } from '../utils';

describe('SQLConnector', () => {
  const items = [{ itemid: '123', value_type: 3 }];

  const getTrendsQuery = (type: string, consolidateBy?: string) => {
    const connector = new SQLConnector({ type } as any, {});
    connector.invokeSQLQuery = jest.fn().mockResolvedValue([]);
    connector.getTrends(items, 0, 14400, { intervalMs: 7200000, consolidateBy });
    return (connector.invokeSQLQuery as jest.Mock).mock.calls[0][0];
  };

  describe.each(['mysql', 'grafana-postgresql-datasource'])('getTrends() on %s', (type) => {
    it.each([
      [undefined, 'AVG(value_avg)'],
      ['avg', 'AVG(value_avg)'],
      ['min', 'MIN(value_min)'],
      ['max', 'MAX(value_max)'],
      ['sum', 'SUM(num*value_avg)'],
      // num is the number of values collected in the hour
      ['count', 'SUM(num)'],
    ])('should read %s as %s', (consolidateBy, expected) => {
      expect(getTrendsQuery(type, consolidateBy)).toContain(compactQuery(`${expected} AS value FROM trends_uint`));
    });
  });
});
