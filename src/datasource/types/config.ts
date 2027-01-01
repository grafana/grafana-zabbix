import { DataSourceJsonData } from '@grafana/data';

export enum ZabbixAuthType {
  UserLogin = 'userLogin',
  Token = 'token',
}

export type ZabbixDSOptions = {
  authType?: ZabbixAuthType;
  username: string;
  password?: string;
  trends: boolean;
  trendsFrom: string;
  trendsRange: string;
  cacheTTL: string;
  timeout?: number | string;
  queryTimeout?: number;
  dbConnectionEnable: boolean;
  dbConnectionDatasourceUID?: string;
  dbConnectionDatasourceName?: string;
  dbConnectionRetentionPolicy?: string;
  disableReadOnlyUsersAck: boolean;
  disableDataAlignment: boolean;
  enableSecureSocksProxy?: boolean;
  /** Allowed cookies from the generic HTTP settings. The plugin backend does not forward cookies to Zabbix. */
  keepCookies?: string[];
  /** Standard Grafana datasource HTTP options (TLS and custom headers) */
  tlsAuth?: boolean;
  tlsAuthWithCACert?: boolean;
  tlsSkipVerify?: boolean;
  serverName?: string;
  httpHeaderName1?: string;
  /** @deprecated
   * Use `dbConnectionEnable` `dbConnectionDatasourceUID` `dbConnectionDatasourceName` `dbConnectionRetentionPolicy` instead.
   * Currently only used to support migration for older schemas.
   * */
  dbConnection?: OldDBConnection;
  /** @deprecated
   * Use `dbConnectionDatasourceUID` instead.
   * Currently only used to support migration for older schemas.
   * */
  dbConnectionDatasourceId?: number;
  schema?: number;
  perUserAuth?: boolean;
  perUserAuthField?: 'username' | 'email';
  perUserAuthExcludeUsers?: string[];
  /**
   * Lowest Grafana org role allowed to run Zabbix scripts from Problems panels.
   * Unset means Admin. With per-user auth, it only applies to users excluded from it.
   */
  scriptExecutionMinRole?: ScriptExecutionMinRole;
  /**
   * Global overrides for the problem severity names and colors used by Problems panels
   * that query this data source. Entries only need to set the fields they override;
   * unset fields keep the plugin defaults. Panels that already have their own custom
   * name or color for a severity keep it.
   */
  severityOverrides?: SeverityOverride[];
  /**
   * Annotate Metrics and Item ID queries with the problems of their items' triggers
   * unless a query sets `problemAnnotations.enabled` itself. Off by default.
   */
  problemAnnotationsByDefault?: boolean;
} & DataSourceJsonData;

export interface SeverityOverride {
  /** Zabbix severity priority: 0 (Not classified) .. 5 (Disaster) */
  priority: number;
  /** Severity name to display. Empty or unset keeps the default. */
  name?: string;
  /** Severity color. Empty or unset keeps the default. */
  color?: string;
}

/** @deprecated
 * Use `dbConnectionEnable` `dbConnectionDatasourceUID` `dbConnectionDatasourceName` `dbConnectionRetentionPolicy` instead.
 * Currently only used to support migration for older schemas.
 * */
interface OldDBConnection {
  enable: boolean;
  datasourceId: number;
}

type ZabbixSecureJSONDataKeys = 'password' | 'apiToken';

export type ZabbixSecureJSONData = Partial<Record<ZabbixSecureJSONDataKeys, string>>;

/** Grafana org roles that can be set as the minimum role for running Zabbix scripts. */
export type ScriptExecutionMinRole = 'Admin' | 'Editor' | 'Viewer';
