import React, { useEffect, useMemo, useState } from 'react';
import { config } from '@grafana/runtime';
import { getDataSourceInstanceList, getDataSourceInstanceSettings } from '@grafana/plugin-compat/datasources';
import {
  DataSourceInstanceSettings,
  DataSourcePluginOptionsEditorProps,
  DataSourceSettings,
  GrafanaTheme2,
  SelectableValue,
} from '@grafana/data';
import {
  Alert,
  ColorPicker,
  Combobox,
  ComboboxOption,
  Field,
  Icon,
  IconButton,
  Input,
  Label,
  MultiSelect,
  SecretInput,
  SecureSocksProxySettings,
  Stack,
  Switch,
  Tooltip,
  useStyles2,
} from '@grafana/ui';
import { SeverityOverride, ZabbixAuthType, ZabbixDSOptions, ZabbixSecureJSONData } from '../types/config';
import { DEFAULT_SEVERITY } from '../../panel-triggers/types';
import { gte } from 'semver';
import { getUIDFromID } from '../migrations';
import {
  Auth,
  ConfigSection,
  ConfigSubSection,
  EditorStack,
  convertLegacyAuthProps,
  ConnectionSettings,
  DataSourceDescription,
  AdvancedHttpSettings,
} from '@grafana/plugin-ui';
import { Divider } from './Divider';
import { DeprecatedVersionWarning } from './DeprecatedVersionWarning';
import { css } from '@emotion/css';
import { CLICKHOUSE_DS_ID } from '../zabbix/connectors/clickhouse/clickhouseConnector';

// the postgres-plugin changed it's id, so we list both the old name and the new name
const SUPPORTED_SQL_DS = ['mysql', 'grafana-postgresql-datasource', 'postgres', 'influxdb', CLICKHOUSE_DS_ID];

type DirectDBDatasource = Pick<DataSourceInstanceSettings, 'uid' | 'name' | 'type'>;

const authOptions: Array<ComboboxOption<ZabbixAuthType>> = [
  { label: 'User and password', value: ZabbixAuthType.UserLogin },
  { label: 'API token', value: ZabbixAuthType.Token },
];

export type Props = DataSourcePluginOptionsEditorProps<ZabbixDSOptions, ZabbixSecureJSONData>;
export const ConfigEditor = (props: Props) => {
  const styles = useStyles2(getStyles);
  const { options, onOptionsChange } = props;

  const [directDBDatasources, setDirectDBDatasources] = useState<DirectDBDatasource[]>([]);
  // UID of the DB data source for legacy config that references it by its numeric id
  const [legacyDBDatasourceUID, setLegacyDBDatasourceUID] = useState<string>();

  useEffect(() => {
    getDirectDBDatasources().then(setDirectDBDatasources);

    const id = options.jsonData.dbConnectionDatasourceId;
    if (id !== undefined && id !== null) {
      getUIDFromID(id).then(setLegacyDBDatasourceUID);
    }
  }, []);

  // Derive selectedDBDatasource and currentDSType from options (prefer UID; fallback to id for legacy config)
  const { selectedDBDatasource, currentDSType } = useMemo(() => {
    if (!options.jsonData.dbConnectionEnable) {
      return { selectedDBDatasource: null, currentDSType: '' };
    }
    const id = options.jsonData.dbConnectionDatasourceId;
    const uid =
      options.jsonData.dbConnectionDatasourceUID ||
      (id !== undefined && id !== null ? legacyDBDatasourceUID : undefined);
    const selectedDs = uid ? directDBDatasources.find((d) => d.uid === uid) : undefined;
    return {
      selectedDBDatasource: selectedDs ? { label: selectedDs.name, value: selectedDs.uid } : null,
      currentDSType: selectedDs?.type || '',
    };
  }, [
    options.jsonData.dbConnectionEnable,
    options.jsonData.dbConnectionDatasourceUID,
    options.jsonData.dbConnectionDatasourceId,
    legacyDBDatasourceUID,
    directDBDatasources,
  ]);

  const [grafanaUsers, setGrafanaUsers] = useState<Array<SelectableValue<string>>>([
    { label: 'admin', value: 'admin' },
  ]);
  const [canEditExcludedUsers, setCanEditExcludedUsers] = useState(true);
  const [userFetchWarning, setUserFetchWarning] = useState<string | null>(null);

  // Fetch Grafana users on mount
  useEffect(() => {
    const fetchGrafanaUsers = async () => {
      try {
        const res = await fetch('/api/users');
        if (res.status === 403) {
          setUserFetchWarning(
            'You need Grafana Admin permissions to list users. Please contact your Grafana administrator to configure per-user authentication.'
          );
          setCanEditExcludedUsers(false);
          return;
        }
        if (!res.ok) {
          throw new Error('Failed to fetch Grafana users');
        }
        const users = await res.json();
        setGrafanaUsers(
          users.map((u: any) => ({
            label: u.login,
            value: u.login,
          }))
        );
        setUserFetchWarning(null);
        setCanEditExcludedUsers(true);
      } catch {
        setUserFetchWarning('Failed to fetch Grafana users. Using default user "admin".');
        setCanEditExcludedUsers(false);
      }
    };
    fetchGrafanaUsers();
  }, []);

  // Apply some defaults on initial render
  useEffect(() => {
    const { jsonData, secureJsonFields } = options;

    // Set secureJsonFields.password to password and then remove it from config
    const { password, ...restJsonData } = jsonData;

    // Create new secureJsonData object
    const newSecureJsonData = { ...options.secureJsonData };
    if (!secureJsonFields?.password) {
      newSecureJsonData.password = password;
    }

    onOptionsChange({
      ...options,
      jsonData: {
        authType: ZabbixAuthType.UserLogin,
        trends: true,
        trendsFrom: '',
        trendsRange: '',
        cacheTTL: '',
        timeout: undefined,
        queryTimeout: undefined,
        disableDataAlignment: false,
        ...restJsonData,
      },
      secureJsonData: { ...newSecureJsonData },
    });

    // Handle async lookup when neither uid nor id is set but name is available (legacy)
    if (
      options.jsonData.dbConnectionEnable &&
      !options.jsonData.dbConnectionDatasourceUID &&
      options.jsonData.dbConnectionDatasourceId == null
    ) {
      const dsName = options.jsonData.dbConnectionDatasourceName;
      if (dsName) {
        getDataSourceInstanceSettings(dsName).then((ds) => {
          if (ds?.uid) {
            onOptionsChange({
              ...options,
              jsonData: {
                ...options.jsonData,
                dbConnectionDatasourceUID: ds.uid,
                dbConnectionDatasourceName: ds.name,
              },
            });
          }
        });
      }
    }
  }, []);

  return (
    <>
      <DeprecatedVersionWarning datasourceUid={options.uid} />

      <DataSourceDescription
        dataSourceName="Zabbix"
        docsLink="https://grafana.com/docs/plugins/alexanderzobnin-zabbix-app/latest/configuration/"
        hasRequiredFields={true}
      />

      <Divider />

      <ConnectionSettings
        config={options}
        onChange={onOptionsChange}
        urlPlaceholder="http://localhost/zabbix/api_jsonrpc.php"
      />

      <Divider />

      <Auth
        {...convertLegacyAuthProps({
          config: options,
          onChange: onOptionsChange,
        })}
      />

      <Divider />

      <ConfigSection title="Zabbix Connection">
        <Field label="Auth type">
          <Combobox
            width={40}
            options={authOptions}
            value={options.jsonData.authType}
            onChange={jsonDataSelectHandler('authType', options, onOptionsChange)}
          />
        </Field>

        {options.jsonData?.authType === ZabbixAuthType.UserLogin && (
          <>
            <Field label="Username">
              <Input
                width={40}
                placeholder="Username"
                value={options.jsonData.username || ''}
                onChange={jsonDataChangeHandler('username', options, onOptionsChange)}
              />
            </Field>
            <Field label="Password">
              <SecretInput
                width={40}
                placeholder="Password"
                isConfigured={options.secureJsonFields && options.secureJsonFields.password}
                onReset={resetSecureJsonField('password', options, onOptionsChange)}
                onBlur={secureJsonDataChangeHandler('password', options, onOptionsChange)}
              />
            </Field>
          </>
        )}

        {options.jsonData?.authType === ZabbixAuthType.Token && (
          <>
            <Field label="API Token">
              <SecretInput
                width={40}
                placeholder="API token"
                isConfigured={options.secureJsonFields && options.secureJsonFields.apiToken}
                onReset={resetSecureJsonField('apiToken', options, onOptionsChange)}
                onBlur={secureJsonDataChangeHandler('apiToken', options, onOptionsChange)}
              />
            </Field>
          </>
        )}
      </ConfigSection>

      <Divider />

      <ConfigSection title="Additional settings" isCollapsible>
        <AdvancedHttpSettings config={options} onChange={onOptionsChange} />

        <div className={styles.space} />

        <ConfigSubSection title="Zabbix API">
          <Field
            label={
              <Label>
                <EditorStack gap={0.5}>
                  <span>Cache TTL</span>
                  <Tooltip
                    content={
                      <span>
                        Zabbix data source caches metric names in memory. Specify how often data will be updated.
                      </span>
                    }
                  >
                    <Icon name="info-circle" size="sm" />
                  </Tooltip>
                </EditorStack>
              </Label>
            }
          >
            <Input
              width={40}
              value={options.jsonData.cacheTTL || ''}
              placeholder="1h"
              onChange={jsonDataChangeHandler('cacheTTL', options, onOptionsChange)}
            />
          </Field>

          <Field
            label={
              <Label>
                <EditorStack gap={0.5}>
                  <span>Timeout</span>
                  <Tooltip content={<span>Zabbix API connection timeout in seconds. Default is 30.</span>}>
                    <Icon name="info-circle" size="sm" />
                  </Tooltip>
                </EditorStack>
              </Label>
            }
          >
            <Input
              width={40}
              type="number"
              value={options.jsonData.timeout}
              placeholder="30"
              onChange={(event) => {
                onOptionsChange({
                  ...options,
                  jsonData: { ...options.jsonData, timeout: parseInt(event.currentTarget.value, 10) },
                });
              }}
            />
          </Field>
        </ConfigSubSection>

        <ConfigSubSection title="Query Options">
          <Field
            label={
              <Label>
                <EditorStack gap={0.5}>
                  <span>Query Timeout</span>
                  <Tooltip
                    content={
                      <span>
                        Maximum execution time in seconds for database queries initiated by the plugin. Queries
                        exceeding this limit will be automatically terminated. Default is 60 seconds.
                      </span>
                    }
                  >
                    <Icon name="info-circle" size="sm" />
                  </Tooltip>
                </EditorStack>
              </Label>
            }
          >
            <Input
              width={40}
              type="number"
              value={options.jsonData.queryTimeout}
              placeholder="60"
              onChange={(event) => {
                onOptionsChange({
                  ...options,
                  jsonData: {
                    ...options.jsonData,
                    queryTimeout: parseInt(event.currentTarget.value, 10) || undefined,
                  },
                });
              }}
            />
          </Field>
          <Field
            label={
              <Label>
                <EditorStack gap={0.5}>
                  <span>Max Concurrent API Requests</span>
                  <Tooltip
                    content={
                      <span>
                        Maximum number of simultaneous requests sent from this data source instance to the Zabbix API.
                        Additional requests wait in a queue instead of overwhelming PHP-FPM. Default is 20.
                      </span>
                    }
                  >
                    <Icon name="info-circle" size="sm" />
                  </Tooltip>
                </EditorStack>
              </Label>
            }
          >
            <Input
              width={40}
              type="number"
              value={options.jsonData.maxConcurrentRequests}
              placeholder="20"
              onChange={(event) => {
                onOptionsChange({
                  ...options,
                  jsonData: {
                    ...options.jsonData,
                    maxConcurrentRequests: parseInt(event.currentTarget.value, 10) || undefined,
                  },
                });
              }}
            />
          </Field>
        </ConfigSubSection>

        <ConfigSubSection title="Trends">
          <Field label="Enable Trends">
            <Switch
              value={options.jsonData.trends}
              onChange={jsonDataSwitchHandler('trends', options, onOptionsChange)}
            />
          </Field>

          {options.jsonData.trends && (
            <>
              <Field
                label={
                  <Label>
                    <EditorStack gap={0.5}>
                      <span>After</span>
                      <Tooltip
                        content={
                          <span>
                            Time after which trends will be used. Best practice is to set this value to your history
                            storage period (7d, 30d, etc).
                          </span>
                        }
                      >
                        <Icon name="info-circle" size="sm" />
                      </Tooltip>
                    </EditorStack>
                  </Label>
                }
              >
                <Input
                  width={40}
                  placeholder="7d"
                  value={options.jsonData.trendsFrom || ''}
                  onChange={jsonDataChangeHandler('trendsFrom', options, onOptionsChange)}
                />
              </Field>
              <Field
                label={
                  <Label>
                    <EditorStack gap={0.5}>
                      <span>Range</span>
                      <Tooltip
                        content={
                          <span>
                            Time range width after which trends will be used instead of history. It&aposs better to set
                            this value in range of 4 to 7 days to prevent loading large amount of history data.
                          </span>
                        }
                      >
                        <Icon name="info-circle" size="sm" />
                      </Tooltip>
                    </EditorStack>
                  </Label>
                }
              >
                <Input
                  width={40}
                  placeholder="4d"
                  value={options.jsonData.trendsRange || ''}
                  onChange={jsonDataChangeHandler('trendsRange', options, onOptionsChange)}
                />
              </Field>
            </>
          )}
        </ConfigSubSection>

        <ConfigSubSection title="Direct DB Connection">
          <Field label="Enable Direct DB Connection">
            <Switch
              label="Enable Direct DB Connection"
              value={options.jsonData.dbConnectionEnable}
              onChange={jsonDataSwitchHandler('dbConnectionEnable', options, onOptionsChange)}
            />
          </Field>

          {options.jsonData.dbConnectionEnable && (
            <>
              <Field label="Data Source">
                <Combobox
                  width={40}
                  value={selectedDBDatasource}
                  options={getDirectDBDSOptions(directDBDatasources)}
                  onChange={directDBDatasourceChangeHandler(options, onOptionsChange, directDBDatasources)}
                  placeholder="Select a DB datasource (MySQL, PostgreSQL, InfluxDB, ClickHouse)"
                />
              </Field>

              {currentDSType === CLICKHOUSE_DS_ID && (
                <Alert severity="info" title="ClickHouse history storage">
                  Zabbix stores only history data in ClickHouse (trends are not supported), so all queries are served
                  from history tables. Make sure the default database of the selected ClickHouse data source is set to
                  the Zabbix history database.
                </Alert>
              )}

              {currentDSType === 'influxdb' && (
                <Field label="Retention Policy">
                  <Input
                    width={40}
                    value={options.jsonData.dbConnectionRetentionPolicy || ''}
                    placeholder="Retention policy name"
                    onChange={jsonDataChangeHandler('dbConnectionRetentionPolicy', options, onOptionsChange)}
                    // tooltip="Specify retention policy name for fetching long-term stored data (optional).
                    // Leave it blank if only default retention policy used."
                  />
                </Field>
              )}
            </>
          )}
        </ConfigSubSection>

        <ConfigSubSection
          title="Problem severity"
          description="Override the severity names and colors used by Problems panels that query this data source. Empty fields keep the plugin defaults. Panels that already have their own custom name or color for a severity keep it."
        >
          {DEFAULT_SEVERITY.map((defaults) => {
            const override = options.jsonData.severityOverrides?.find((o) => o.priority === defaults.priority);
            const hasColorOverride = !!override?.color;
            return (
              <Field
                key={defaults.priority}
                label={defaults.severity}
                data-testid={`severity-override-${defaults.priority}`}
              >
                <Stack direction="row" gap={1} alignItems="center">
                  <Input
                    width={30}
                    placeholder={defaults.severity}
                    aria-label={`${defaults.severity} name override`}
                    value={override?.name ?? ''}
                    onChange={(event) =>
                      severityOverrideChangeHandler(options, onOptionsChange)(defaults.priority, {
                        name: event.currentTarget.value,
                      })
                    }
                  />
                  <ColorPicker
                    color={override?.color || defaults.color}
                    onChange={(color) =>
                      severityOverrideChangeHandler(options, onOptionsChange)(defaults.priority, { color })
                    }
                  />
                  {hasColorOverride && (
                    <IconButton
                      name="times"
                      size="sm"
                      tooltip={`Reset ${defaults.severity} color to default`}
                      aria-label={`Reset ${defaults.severity} color to default`}
                      onClick={() =>
                        severityOverrideChangeHandler(options, onOptionsChange)(defaults.priority, { color: undefined })
                      }
                    />
                  )}
                </Stack>
              </Field>
            );
          })}
        </ConfigSubSection>

        <ConfigSubSection title="Other">
          <Field label="Disable acknowledges for read-only users">
            <Switch
              label="Disable acknowledges for read-only users"
              value={options.jsonData.disableReadOnlyUsersAck}
              onChange={jsonDataSwitchHandler('disableReadOnlyUsersAck', options, onOptionsChange)}
            />
          </Field>

          <Field
            label={
              <Label>
                <EditorStack gap={0.5}>
                  <span>Disable data alignment</span>
                  <Tooltip
                    content={
                      <span>
                        Data alignment feature aligns points based on item update interval. For instance, if value
                        collected once per minute, then timestamp of the each point will be set to the start of
                        corresponding minute. This alignment required for proper work of the stacked graphs. If you
                        don&apos;t need stacked graphs and want to get exactly the same timestamps as in Zabbix, then
                        you can disable this feature.
                      </span>
                    }
                  >
                    <Icon name="info-circle" size="sm" />
                  </Tooltip>
                </EditorStack>
              </Label>
            }
          >
            <Switch
              value={!!options.jsonData.disableDataAlignment}
              onChange={jsonDataSwitchHandler('disableDataAlignment', options, onOptionsChange)}
            />
          </Field>

          <Field
            label={
              <Label>
                <EditorStack gap={0.5}>
                  <span>Enable per-user authentication</span>
                  <Tooltip
                    content={
                      <span>
                        Enable this option if you want to use per-user authentication. This will map Grafana users to
                        Zabbix users respecting the RBAC already setup in Zabbix.
                      </span>
                    }
                  >
                    <Icon name="info-circle" size="sm" />
                  </Tooltip>
                </EditorStack>
              </Label>
            }
          >
            <Switch
              value={!!options.jsonData.perUserAuth}
              onChange={jsonDataSwitchHandler('perUserAuth', options, onOptionsChange)}
            />
          </Field>

          {options.jsonData.perUserAuth && (
            <>
              <Field
                label={
                  <Label>
                    <EditorStack gap={0.5}>
                      <span>User identity field</span>
                    </EditorStack>
                  </Label>
                }
              >
                <Combobox
                  width={40}
                  options={
                    [
                      { label: 'Username', value: 'username' },
                      { label: 'Email', value: 'email' },
                    ] as Array<ComboboxOption<string>>
                  }
                  value={{
                    label: options.jsonData.perUserAuthField === 'email' ? 'Email' : 'Username',
                    value: options.jsonData.perUserAuthField || 'username',
                  }}
                  onChange={jsonDataSelectHandler('perUserAuthField', options, onOptionsChange)}
                />
              </Field>

              {userFetchWarning && (
                <Alert title="Cannot list Grafana users" severity="warning">
                  {userFetchWarning}
                </Alert>
              )}

              <Field
                label={
                  <Label>
                    <EditorStack gap={0.5}>
                      <span>Exclude users from per-user authentication</span>
                      <Tooltip content={<span>These users will always use the global Zabbix credentials</span>}>
                        <Icon name="info-circle" size="sm" />
                      </Tooltip>
                    </EditorStack>
                  </Label>
                }
              >
                <MultiSelect
                  width={40}
                  options={grafanaUsers}
                  allowCustomValue
                  value={(options.jsonData.perUserAuthExcludeUsers ?? ['admin']).map(
                    (u) => ({ label: u, value: u }) as SelectableValue<string>
                  )}
                  onChange={
                    canEditExcludedUsers
                      ? (selected) => {
                          onOptionsChange({
                            ...options,
                            jsonData: {
                              ...options.jsonData,
                              perUserAuthExcludeUsers: selected.map((s) => s.value),
                            },
                          });
                        }
                      : undefined
                  }
                  disabled={!canEditExcludedUsers}
                />
              </Field>
            </>
          )}
        </ConfigSubSection>

        {config.secureSocksDSProxyEnabled && gte(config.buildInfo.version, '10.0.0-0') && (
          <SecureSocksProxySettings options={options} onOptionsChange={onOptionsChange} />
        )}
      </ConfigSection>
    </>
  );
};

const getStyles = (theme: GrafanaTheme2) => {
  return {
    space: css({
      width: '100%',
      height: theme.spacing(2),
    }),
  };
};

const jsonDataChangeHandler =
  (
    key: keyof ZabbixDSOptions,
    value: DataSourceSettings<ZabbixDSOptions, ZabbixSecureJSONData>,
    onChange: Props['onOptionsChange']
  ) =>
  (event: React.SyntheticEvent<HTMLInputElement | HTMLSelectElement>) => {
    onChange({
      ...value,
      jsonData: {
        ...value.jsonData,
        [key]: event.currentTarget.value,
      },
    });
  };

const jsonDataSelectHandler =
  (
    key: keyof ZabbixDSOptions,
    value: DataSourceSettings<ZabbixDSOptions, ZabbixSecureJSONData>,
    onChange: Props['onOptionsChange']
  ) =>
  (option: ComboboxOption) => {
    onChange({
      ...value,
      jsonData: {
        ...value.jsonData,
        [key]: option.value,
      },
    });
  };

const jsonDataSwitchHandler =
  (
    key: keyof ZabbixDSOptions,
    value: DataSourceSettings<ZabbixDSOptions, ZabbixSecureJSONData>,
    onChange: Props['onOptionsChange']
  ) =>
  (event: React.SyntheticEvent<HTMLInputElement>) => {
    onChange({
      ...value,
      jsonData: {
        ...value.jsonData,
        [key]: (event.target as HTMLInputElement).checked,
      },
    });
  };

/**
 * Update one severity override. Empty names and colors are dropped, and entries without any
 * override left are removed so the stored list only contains what is actually overridden.
 */
export const severityOverrideChangeHandler =
  (value: DataSourceSettings<ZabbixDSOptions, ZabbixSecureJSONData>, onChange: Props['onOptionsChange']) =>
  (priority: number, patch: Partial<Pick<SeverityOverride, 'name' | 'color'>>) => {
    const current = value.jsonData.severityOverrides ?? [];
    const existing = current.find((o) => o.priority === priority) ?? { priority };
    const updated: SeverityOverride = { ...existing, ...patch };
    if (!updated.name) {
      delete updated.name;
    }
    if (!updated.color) {
      delete updated.color;
    }

    const next = current.filter((o) => o.priority !== priority);
    if (updated.name !== undefined || updated.color !== undefined) {
      next.push(updated);
    }
    next.sort((a, b) => a.priority - b.priority);

    onChange({
      ...value,
      jsonData: {
        ...value.jsonData,
        severityOverrides: next.length > 0 ? next : undefined,
      },
    });
  };

const secureJsonDataChangeHandler =
  (
    key: keyof ZabbixSecureJSONData,
    value: DataSourceSettings<ZabbixDSOptions, ZabbixSecureJSONData>,
    onChange: Props['onOptionsChange']
  ) =>
  (event: React.SyntheticEvent<HTMLInputElement | HTMLSelectElement>) => {
    onChange({
      ...value,
      secureJsonData: {
        ...value.secureJsonData,
        [key]: event.currentTarget.value,
      },
    });
  };

const resetSecureJsonField =
  (
    key: keyof ZabbixSecureJSONData,
    value: DataSourceSettings<ZabbixDSOptions, ZabbixSecureJSONData>,
    onChange: Props['onOptionsChange']
  ) =>
  () => {
    onChange({
      ...value,
      secureJsonFields: {
        ...value.secureJsonFields,
        [key]: false,
      },
    });
  };

const directDBDatasourceChangeHandler =
  (
    options: DataSourceSettings<ZabbixDSOptions, ZabbixSecureJSONData>,
    onChange: Props['onOptionsChange'],
    dsList: DirectDBDatasource[]
  ) =>
  (value: ComboboxOption<string>) => {
    const ds = value.value ? dsList.find((d) => d.uid === value.value) : undefined;
    onChange({
      ...options,
      jsonData: {
        ...options.jsonData,
        dbConnectionDatasourceUID: value.value ?? undefined,
        dbConnectionDatasourceName: ds?.name ?? options.jsonData.dbConnectionDatasourceName,
        dbConnectionDatasourceId: undefined, // prefer uid only
      },
    });
  };

const getDirectDBDatasources = (): Promise<DirectDBDatasource[]> => {
  return getDataSourceInstanceList({ type: SUPPORTED_SQL_DS });
};

const getDirectDBDSOptions = (dsList: DirectDBDatasource[]) => {
  const dsOpts: Array<ComboboxOption<string>> = dsList.map((ds) => ({
    label: ds.name,
    value: ds.uid,
    description: ds.type,
  }));
  return dsOpts;
};
