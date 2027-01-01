import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConfigEditor, Props } from './ConfigEditor';
import { ZabbixAuthType } from '../types/config';

jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  config: {},
}));

const mockGetDataSourceInstanceList = jest.fn();
const mockGetDataSourceInstanceSettings = jest.fn();
jest.mock('@grafana/plugin-compat/datasources', () => ({
  getDataSourceInstanceList: (...args: unknown[]) => mockGetDataSourceInstanceList(...args),
  getDataSourceInstanceSettings: (...args: unknown[]) => mockGetDataSourceInstanceSettings(...args),
}));

const dbDatasources = [
  { id: 1, uid: 'mysql-uid', name: 'MySQL Zabbix', type: 'mysql' },
  { id: 2, uid: 'influx-uid', name: 'InfluxDB', type: 'influxdb' },
];

jest.mock('@grafana/ui', () => ({
  ...jest.requireActual('@grafana/ui'),
  config: {},
  Combobox: function MockCombobox({ options = [], onChange, placeholder }: any) {
    return (
      <div data-testid="db-datasource-combobox" data-placeholder={placeholder}>
        {(options as Array<{ label: string; value: string }>).map((opt, i) => (
          <button key={i} type="button" onClick={() => onChange(opt)}>
            {opt.label}
          </button>
        ))}
      </div>
    );
  },
}));

beforeEach(() => {
  mockGetDataSourceInstanceList.mockResolvedValue([]);
  mockGetDataSourceInstanceSettings.mockResolvedValue(undefined);
});

describe('ConfigEditor', () => {
  beforeAll(() => {
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      value: () => ({
        measureText: () => ({ width: 0 }),
        font: '',
        textAlign: '',
      }),
    });
  });

  describe('on initial render', () => {
    it('should not mutate the options object', () => {
      const options = Object.freeze({ ...getDefaultOptions() }); // freezing the options to prevent mutations
      Object.freeze(options.jsonData);
      Object.freeze(options.secureJsonData);
      Object.freeze(options.secureJsonFields);
      const onOptionsChangeSpy = jest.fn();

      expect(() => render(<ConfigEditor options={options} onOptionsChange={onOptionsChangeSpy} />)).not.toThrow();
    });

    it('should call onOptionsChange with the correct values', () => {
      const options = Object.freeze({ ...getDefaultOptions() }); // freezing the options to prevent mutations
      Object.freeze(options.jsonData);
      Object.freeze(options.secureJsonData);
      Object.freeze(options.secureJsonFields);
      const onOptionsChangeSpy = jest.fn();

      expect(() => render(<ConfigEditor options={options} onOptionsChange={onOptionsChangeSpy} />)).not.toThrow();
      expect(onOptionsChangeSpy).toHaveBeenCalledTimes(1);
      expect(onOptionsChangeSpy).toHaveBeenCalledWith({
        ...getDefaultOptions(),
        jsonData: {
          ...getDefaultOptions().jsonData,
          authType: 'userLogin',
          timeout: undefined,
          password: undefined, // password should be missing from jsonData
        },
        secureJsonData: {
          ...getDefaultOptions().secureJsonData,
          password: 'a password', // password should be present in secureJsonData
        },
      });
    });

    it('should not update password in secureJsonData if the field already exists in secureJsonFields', () => {
      const options = Object.freeze({ ...getDefaultOptions(), secureJsonFields: { password: true } }); // freezing the options to prevent mutations
      Object.freeze(options.jsonData);
      Object.freeze(options.secureJsonData);
      Object.freeze(options.secureJsonFields);
      const onOptionsChangeSpy = jest.fn();

      expect(() => render(<ConfigEditor options={options} onOptionsChange={onOptionsChangeSpy} />)).not.toThrow();
      expect(onOptionsChangeSpy).toHaveBeenCalledTimes(1);
      expect(onOptionsChangeSpy).toHaveBeenCalledWith({
        ...getDefaultOptions(),
        jsonData: {
          ...getDefaultOptions().jsonData,
          authType: 'userLogin',
          timeout: undefined,
          password: undefined, // password should be missing from jsonData
        },
        secureJsonData: {}, // password should be missing from secureJsonData
        secureJsonFields: { ...getDefaultOptions().secureJsonFields, password: true },
      });
    });
  });

  describe('per-user authentication', () => {
    const originalFetch = window.fetch;
    afterEach(() => {
      window.fetch = originalFetch;
    });

    it('hides the per-user auth fields when the feature is disabled', () => {
      window.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => [] } as Response);
      render(<ConfigEditor options={getDefaultOptions()} onOptionsChange={jest.fn()} />);

      expect(screen.queryByText('User identity field')).not.toBeInTheDocument();
      expect(screen.queryByText('Exclude users from per-user authentication')).not.toBeInTheDocument();
    });

    it('shows the identity field and exclude-users list when enabled', async () => {
      window.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => [{ login: 'admin' }, { login: 'alice' }],
      } as Response);
      const options = getDefaultOptions();
      options.jsonData = { ...options.jsonData, perUserAuth: true };

      render(<ConfigEditor options={options} onOptionsChange={jest.fn()} />);

      expect(await screen.findByText('User identity field')).toBeInTheDocument();
      expect(screen.getByText('Exclude users from per-user authentication')).toBeInTheDocument();
    });

    it('shows a warning when the user lacks permission to list Grafana users', async () => {
      window.fetch = jest.fn().mockResolvedValue({ ok: false, status: 403, json: async () => ({}) } as Response);
      const options = getDefaultOptions();
      options.jsonData = { ...options.jsonData, perUserAuth: true };

      render(<ConfigEditor options={options} onOptionsChange={jest.fn()} />);

      expect(await screen.findByText('Cannot list Grafana users')).toBeInTheDocument();
      expect(screen.getByText(/Grafana Admin permissions/)).toBeInTheDocument();
    });
  });

  describe('minimum role to execute scripts', () => {
    const originalFetch = window.fetch;
    beforeEach(() => {
      window.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => [] } as Response);
    });
    afterEach(() => {
      window.fetch = originalFetch;
    });

    it('renders the setting without warnings by default', () => {
      render(<ConfigEditor options={getDefaultOptions()} onOptionsChange={jest.fn()} />);

      expect(screen.getByText('Minimum role to execute scripts')).toBeInTheDocument();
      expect(screen.queryByText('Viewers can run scripts')).not.toBeInTheDocument();
      expect(screen.queryByText('Per-user authentication is enabled')).not.toBeInTheDocument();
    });

    it('stores the selected role', async () => {
      const onOptionsChange = jest.fn();
      render(<ConfigEditor options={getDefaultOptions()} onOptionsChange={onOptionsChange} />);
      onOptionsChange.mockClear();

      await userEvent.click(screen.getByRole('button', { name: 'Editor' }));

      expect(onOptionsChange).toHaveBeenCalledWith(
        expect.objectContaining({ jsonData: expect.objectContaining({ scriptExecutionMinRole: 'Editor' }) })
      );
    });

    it('warns when viewers are allowed to run scripts', () => {
      const options = getDefaultOptions();
      options.jsonData = { ...options.jsonData, scriptExecutionMinRole: 'Viewer' };

      render(<ConfigEditor options={options} onOptionsChange={jest.fn()} />);

      expect(screen.getByText('Viewers can run scripts')).toBeInTheDocument();
    });

    it('explains that Zabbix enforces script permissions with per-user auth', () => {
      const options = getDefaultOptions();
      options.jsonData = { ...options.jsonData, perUserAuth: true };

      render(<ConfigEditor options={options} onOptionsChange={jest.fn()} />);

      expect(screen.getByText('Per-user authentication is enabled')).toBeInTheDocument();
    });
  });

  describe('Direct DB datasource selection', () => {
    beforeEach(() => {
      // List items don't include the numeric id
      mockGetDataSourceInstanceList.mockResolvedValue(dbDatasources.map(({ id, ...item }) => item));
      mockGetDataSourceInstanceSettings.mockImplementation(async (ref: string) =>
        dbDatasources.find((ds) => ds.uid === ref || ds.name === ref || String(ds.id) === ref)
      );
    });

    it('lists the supported SQL, InfluxDB and ClickHouse data sources', async () => {
      render(<ConfigEditor options={getDBConnectionOptions()} onOptionsChange={jest.fn()} />);

      expect(await screen.findByRole('button', { name: 'MySQL Zabbix' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'InfluxDB' })).toBeInTheDocument();
      expect(mockGetDataSourceInstanceList).toHaveBeenCalledWith({
        type: ['mysql', 'grafana-postgresql-datasource', 'postgres', 'influxdb', 'grafana-clickhouse-datasource'],
      });
    });

    it('calls onOptionsChange with dbConnectionDatasourceUID when user selects a DB datasource', async () => {
      const onOptionsChangeSpy = jest.fn();

      render(<ConfigEditor options={getDBConnectionOptions()} onOptionsChange={onOptionsChangeSpy} />);

      const mysqlButton = await screen.findByRole('button', { name: 'MySQL Zabbix' });
      await userEvent.click(mysqlButton);

      expect(onOptionsChangeSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          jsonData: expect.objectContaining({
            dbConnectionDatasourceUID: 'mysql-uid',
            dbConnectionDatasourceName: 'MySQL Zabbix',
          }),
        })
      );
    });

    it('selects the DB datasource referenced by its numeric id (legacy)', async () => {
      render(
        <ConfigEditor options={getDBConnectionOptions({ dbConnectionDatasourceId: 2 })} onOptionsChange={jest.fn()} />
      );

      expect(await screen.findByText('Retention Policy')).toBeInTheDocument();
      expect(mockGetDataSourceInstanceSettings).toHaveBeenCalledWith('2');
    });

    it('looks up the UID of the DB datasource referenced by its name (legacy)', async () => {
      const onOptionsChangeSpy = jest.fn();

      render(
        <ConfigEditor
          options={getDBConnectionOptions({ dbConnectionDatasourceName: 'MySQL Zabbix' })}
          onOptionsChange={onOptionsChangeSpy}
        />
      );

      await waitFor(() =>
        expect(onOptionsChangeSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            jsonData: expect.objectContaining({
              dbConnectionDatasourceUID: 'mysql-uid',
              dbConnectionDatasourceName: 'MySQL Zabbix',
            }),
          })
        )
      );
      expect(mockGetDataSourceInstanceSettings).toHaveBeenCalledWith('MySQL Zabbix');
    });
  });
});

describe('ConfigEditor severity overrides', () => {
  it('renders one row per severity with the default name as placeholder', () => {
    render(<ConfigEditor options={getDefaultOptions()} onOptionsChange={jest.fn()} />);

    // With no settings configured, the Additional settings section starts collapsed
    fireEvent.click(screen.getByRole('heading', { name: 'Additional settings' }));

    expect(screen.getByText('Problem severity')).toBeInTheDocument();
    for (const name of ['Not classified', 'Information', 'Warning', 'Average', 'High', 'Disaster']) {
      expect(screen.getByPlaceholderText(name)).toHaveValue('');
    }
  });

  it('stores a name override and drops the entry again when the name is cleared', () => {
    const onOptionsChange = jest.fn();
    const options = getDefaultOptions();
    render(<ConfigEditor options={options} onOptionsChange={onOptionsChange} />);
    // With no settings configured, the Additional settings section starts collapsed
    fireEvent.click(screen.getByRole('heading', { name: 'Additional settings' }));
    onOptionsChange.mockClear();

    fireEvent.change(screen.getByLabelText('High name override'), { target: { value: 'Critical' } });
    expect(onOptionsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        jsonData: expect.objectContaining({ severityOverrides: [{ priority: 4, name: 'Critical' }] }),
      })
    );

    const withOverride = {
      ...options,
      jsonData: { ...options.jsonData, severityOverrides: [{ priority: 4, name: 'Critical' }] },
    };
    onOptionsChange.mockClear();
    render(<ConfigEditor options={withOverride} onOptionsChange={onOptionsChange} />);
    onOptionsChange.mockClear();
    const input = screen.getAllByLabelText('High name override')[1];
    expect(input).toHaveValue('Critical');
    fireEvent.change(input, { target: { value: '' } });
    expect(onOptionsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ jsonData: expect.objectContaining({ severityOverrides: undefined }) })
    );
  });

  it('resets a color override and keeps the name of the same severity', () => {
    const onOptionsChange = jest.fn();
    const options = getDefaultOptions();
    options.jsonData = {
      ...options.jsonData,
      severityOverrides: [
        { priority: 2, color: '#ffff00' },
        { priority: 5, name: 'Outage', color: '#000000' },
      ],
    };
    render(<ConfigEditor options={options} onOptionsChange={onOptionsChange} />);
    onOptionsChange.mockClear();

    fireEvent.click(screen.getByLabelText('Reset Disaster color to default'));
    expect(onOptionsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        jsonData: expect.objectContaining({
          severityOverrides: [
            { priority: 2, color: '#ffff00' },
            { priority: 5, name: 'Outage' },
          ],
        }),
      })
    );
    // no reset button for severities without a color override
    expect(screen.queryByLabelText('Reset High color to default')).not.toBeInTheDocument();
  });
});

describe('ConfigEditor sections', () => {
  it('keeps an unsaved password when its section is collapsed and expanded again', async () => {
    const onOptionsChange = jest.fn();
    const options = getDefaultOptions();
    options.jsonData = { ...options.jsonData, authType: ZabbixAuthType.UserLogin };
    render(<ConfigEditor options={options} onOptionsChange={onOptionsChange} />);

    const password = screen.getByPlaceholderText('Enter password');
    await userEvent.type(password, 'secret');
    const heading = screen.getByRole('heading', { name: 'Zabbix connection' });
    await userEvent.click(heading);
    await userEvent.click(heading);

    expect(screen.getByPlaceholderText('Enter password')).toHaveValue('secret');
    onOptionsChange.mockClear();
    fireEvent.blur(screen.getByPlaceholderText('Enter password'));
    expect(onOptionsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ secureJsonData: expect.objectContaining({ password: 'secret' }) })
    );
  });

  it('keeps an unsaved HTTP header value when its section is collapsed and expanded again', async () => {
    const onOptionsChange = jest.fn();
    render(<ConfigEditor options={getDefaultOptions()} onOptionsChange={onOptionsChange} />);

    const heading = screen.getByRole('heading', { name: 'HTTP settings' });
    await userEvent.click(heading);
    await userEvent.click(screen.getByRole('button', { name: 'Expand section HTTP headers' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add header' }));
    await userEvent.type(screen.getByPlaceholderText('X-Custom-Header'), 'X-Proxy-Token');
    await userEvent.type(screen.getByPlaceholderText('Header value'), 'abc');
    await userEvent.click(heading);
    await userEvent.click(heading);

    expect(screen.getByPlaceholderText('Header value')).toHaveValue('abc');
    onOptionsChange.mockClear();
    fireEvent.blur(screen.getByPlaceholderText('Header value'));
    expect(onOptionsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        jsonData: expect.objectContaining({ httpHeaderName1: 'X-Proxy-Token' }),
        secureJsonData: expect.objectContaining({ httpHeaderValue1: 'abc' }),
      })
    );
  });

  it('stores the basic auth password on every change, without waiting for blur', async () => {
    const onOptionsChange = jest.fn();
    const options = { ...getDefaultOptions(), basicAuth: true, basicAuthUser: 'proxy' };
    render(<ConfigEditor options={options} onOptionsChange={onOptionsChange} />);
    onOptionsChange.mockClear();

    fireEvent.change(screen.getByPlaceholderText('Password'), { target: { value: 'proxy-secret' } });

    expect(onOptionsChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ secureJsonData: expect.objectContaining({ basicAuthPassword: 'proxy-secret' }) })
    );
  });

  it('disables the URL and the HTTP settings on a provisioned data source', () => {
    const options = {
      ...getDefaultOptions(),
      readOnly: true,
      basicAuth: true,
      basicAuthUser: 'proxy',
      jsonData: { ...getDefaultOptions().jsonData, httpHeaderName1: 'X-Proxy-Token', keepCookies: ['session'] },
      secureJsonFields: { httpHeaderValue1: true },
    };
    render(<ConfigEditor options={options} onOptionsChange={jest.fn()} />);

    expect(screen.getByRole('textbox', { name: 'Data source connection URL' })).toBeDisabled();
    expect(screen.getByLabelText('Authentication method')).toBeDisabled();
    expect(screen.getByPlaceholderText('User')).toBeDisabled();
    expect(screen.getByPlaceholderText('Password')).toBeDisabled();
    expect(screen.getByPlaceholderText('X-Custom-Header')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Add another header' })).toBeDisabled();
    expect(screen.getByPlaceholderText('Enter cookie name (hit enter to add)')).toBeDisabled();
  });
});

function getDefaultOptions(): Props['options'] {
  return {
    id: 1,
    orgId: 1,
    uid: '',
    name: '',
    typeLogoUrl: '',
    type: '',
    typeName: '',
    access: '',
    url: '',
    user: '',
    database: '',
    basicAuth: false,
    basicAuthUser: '',
    isDefault: false,
    jsonData: {
      cacheTTL: '',
      dbConnectionEnable: false,
      disableDataAlignment: false,
      disableReadOnlyUsersAck: false,
      trends: false,
      trendsFrom: '',
      trendsRange: '',
      username: '',
      password: 'a password',
    },
    readOnly: false,
    secureJsonData: {},
    secureJsonFields: {},
    withCredentials: false,
  };
}

function getDBConnectionOptions(jsonData: Partial<Props['options']['jsonData']> = {}): Props['options'] {
  const options = getDefaultOptions();
  return { ...options, jsonData: { ...options.jsonData, dbConnectionEnable: true, ...jsonData } };
}
