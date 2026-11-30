import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { DataSourceInstanceSettings } from '@grafana/data';
import { DataSourceWithBackend } from '@grafana/runtime';
import { DeprecatedVersionWarning } from './DeprecatedVersionWarning';

jest.mock('@grafana/runtime', () => jest.requireActual('@grafana/runtime'));

const getDataSourceInstance = jest.fn();
jest.mock('@grafana/plugin-compat/datasources', () => ({
  getDataSourceInstance: (...args: unknown[]) => getDataSourceInstance(...args),
}));

const mockPostResource = (postResource: jest.Mock) => {
  const datasource = new DataSourceWithBackend({ uid: 'zabbix-uid', jsonData: {} } as DataSourceInstanceSettings);
  datasource.postResource = postResource;
  getDataSourceInstance.mockResolvedValue(datasource);
};

const flushRequests = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

describe('DeprecatedVersionWarning', () => {
  it.each(['5.0.47', '5.2.7', '5.4.12'])('shows a warning for Zabbix %s', async (version) => {
    const postResource = jest.fn().mockResolvedValue({ result: version });
    mockPostResource(postResource);

    render(<DeprecatedVersionWarning datasourceUid="zabbix-uid" />);

    expect(await screen.findByText(`Zabbix ${version} is not supported in plugin version 7.0`)).toBeInTheDocument();
    expect(getDataSourceInstance).toHaveBeenCalledWith('zabbix-uid');
    expect(postResource).toHaveBeenCalledWith(
      'zabbix-api',
      { method: 'apiinfo.version', params: {} },
      { showErrorAlert: false }
    );
  });

  it.each(['6.0.0', '7.0.5', '8.0.0alpha1'])('shows nothing for Zabbix %s', async (version) => {
    mockPostResource(jest.fn().mockResolvedValue({ result: version }));

    render(<DeprecatedVersionWarning datasourceUid="zabbix-uid" />);
    await flushRequests();

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows nothing when the version request fails', async () => {
    mockPostResource(jest.fn().mockRejectedValue(new Error('connection refused')));

    render(<DeprecatedVersionWarning datasourceUid="zabbix-uid" />);
    await flushRequests();

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
