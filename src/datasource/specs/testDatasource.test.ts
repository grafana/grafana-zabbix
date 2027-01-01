import { DataSourceWithBackend } from '@grafana/runtime';
import { ZabbixDatasource } from '../datasource';
import { SQLConnector } from '../zabbix/connectors/sql/sqlConnector';

jest.mock('@grafana/runtime', () => jest.requireActual('@grafana/runtime'));

describe('ZabbixDatasource.testDatasource', () => {
  const mockHealthCheck = () => jest.spyOn(DataSourceWithBackend.prototype, 'callHealthCheck');
  const createDatasource = (zabbix = {}): ZabbixDatasource =>
    Object.assign(Object.create(ZabbixDatasource.prototype), { zabbix });

  afterEach(() => jest.restoreAllMocks());

  it('shows the reason when the Zabbix health check fails', async () => {
    mockHealthCheck().mockResolvedValue({ status: 'ERROR', message: 'Invalid params. Not authorized.' } as any);

    await expect(createDatasource().testDatasource()).rejects.toMatchObject({
      status: 'error',
      message: 'Invalid params. Not authorized.',
    });
  });

  it('shows the Zabbix result and the reason when the Direct DB data source health check fails', async () => {
    mockHealthCheck().mockResolvedValue({ status: 'OK', message: 'Zabbix API version 7.0.7' } as any);
    const sqlDatasource = {
      type: 'mysql',
      testDatasource: () => Promise.reject({ status: 'error', message: 'Access denied for user' }),
    };
    const connector = new SQLConnector(sqlDatasource as any, {} as any);

    await expect(createDatasource(connector).testDatasource()).rejects.toMatchObject({
      status: 'error',
      message: 'Zabbix API version 7.0.7, but the Direct DB connection failed',
      error: { details: { message: 'Access denied for user' } },
    });
  });

  it.each([undefined, {}])('falls back to the generic message when the error is %p', async (error) => {
    mockHealthCheck().mockRejectedValue(error);

    await expect(createDatasource().testDatasource()).rejects.toMatchObject({
      status: 'error',
      message: 'Could not connect to given url',
    });
  });
});
