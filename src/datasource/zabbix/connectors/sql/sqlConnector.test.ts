import { getBackendSrv } from '@grafana/runtime';
import { SQLConnector } from './sqlConnector';

jest.mock('@grafana/runtime', () => ({ getBackendSrv: jest.fn() }));

describe('SQLConnector.testDataSource', () => {
  const datasourceRequest = jest.fn();
  const testDatasource = jest.fn();
  const datasource = { type: 'grafana-postgresql-datasource', name: 'Zabbix DB', uid: 'pg', testDatasource };
  const createConnector = () => new SQLConnector(datasource as any, {} as any);

  beforeEach(() => {
    jest.resetAllMocks();
    (getBackendSrv as jest.Mock).mockReturnValue({ datasourceRequest });
    testDatasource.mockResolvedValue({ status: 'success', message: 'Database Connection OK' });
  });

  it('succeeds when the Zabbix tables are readable', async () => {
    datasourceRequest.mockResolvedValue({ data: { results: { A: { frames: [] } } } });

    await expect(createConnector().testDataSource()).resolves.toMatchObject({
      status: 'success',
      dsType: 'grafana-postgresql-datasource',
      dsName: 'Zabbix DB',
    });
    const { rawSql } = datasourceRequest.mock.calls[0][0].data.queries[0];
    expect(rawSql).toContain('FROM history, history_uint, trends, trends_uint');
  });

  it('shows the database error when a Zabbix table is not readable', async () => {
    const error = 'db query error: permission denied for table trends_uint';
    datasourceRequest.mockRejectedValue({ status: 400, data: { results: { A: { error } } } });

    await expect(createConnector().testDataSource()).rejects.toEqual({
      data: { message: `SQL connection error: ${error}` },
    });
  });

  it('keeps the original error when the query fails without a database error', async () => {
    const error = { status: 502, data: { message: 'Bad gateway' } };
    datasourceRequest.mockRejectedValue(error);

    await expect(createConnector().testDataSource()).rejects.toBe(error);
  });
});
