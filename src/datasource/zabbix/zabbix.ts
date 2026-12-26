import { DataSourceInstanceSettings } from '@grafana/data';
import { getDataSourceInstance } from '@grafana/plugin-compat/datasources';
import _ from 'lodash';
// eslint-disable-next-line
import moment from 'moment';
import semver from 'semver';
import * as c from '../constants';
import {
  expandItemMacros,
  expandUserMacros,
  hasUserMacro,
  joinTriggersWithEvents,
  joinTriggersWithProblems,
} from '../problemsHandler';
import responseHandler, { handleMultiSLIResponse, handleServiceResponse, handleSLIResponse } from '../responseHandler';
import { ProblemDTO, ZBXApp, ZBXHost, ZBXItem, ZBXItemTag, ZBXTrigger } from '../types';
import { ZabbixDSOptions } from '../types/config';
import { ApmMetricQuery, HostTagFilter, ZabbixMetricsQuery, ZabbixTagEvalType } from '../types/query';
import * as utils from '../utils';
import { MODE_METRICS } from '../constants';
import { getUIDFromID } from '../migrations';
import { CLICKHOUSE_DS_ID, ClickHouseConnector } from './connectors/clickhouse/clickhouseConnector';
import { InfluxDBConnector } from './connectors/influxdb/influxdbConnector';
import { SQLConnector } from './connectors/sql/sqlConnector';
import { InfluxDBConnectorOptions } from './connectors/types';
import { ResourceClient, ZabbixAPIConnector } from './connectors/zabbix_api/zabbixAPIConnector';
import { GetItemsOptions } from './connectors/zabbix_api/types';
import { CachingProxy } from './proxy/cachingProxy';
import { ApmMetricAttributes, ApmMetricCatalog, ApmMetricInfo, Host, ZabbixConnector } from './types';

// Bounds for the optional "historical item value at problem creation time" lookup
// (issue #2427). These keep the single batched history.get from scanning an
// unbounded time range / returning an unbounded number of rows.
const HISTORY_LOOKBACK_SECONDS = 3600; // per-problem lookback (covers typical polling intervals)
const MAX_HISTORY_WINDOW_SECONDS = 4 * 3600; // cap the total span regardless of oldest open problem
const HISTORY_FETCH_LIMIT = 50000; // hard cap on rows returned by history.get

interface AppsResponse extends Array<any> {
  appFilterEmpty?: boolean;
  hostids?: any[];
}

const REQUESTS_TO_PROXYFY = [
  'getHistory',
  'getTrend',
  'getGroups',
  'getHosts',
  'getApps',
  'getItems',
  'getMacros',
  'getUMacros',
  'getItemsByIDs',
  'getEvents',
  'getAlerts',
  'getHostAlerts',
  'getUserMacros',
  'getHostICAlerts',
  'getHostPCAlerts',
  'getAcknowledges',
  'getITService',
  'getSLA',
  'getVersion',
  'getProxies',
  'getEventAlerts',
  'getExtendedEventData',
  'getProblems',
  'getEventsHistory',
  'getTriggersByIds',
  'getScripts',
  'getValueMappings',
  'getSLAList',
  'getUsers',
  'getHostInterfaces',
];

const REQUESTS_TO_CACHE = [
  'getGroups',
  'getHosts',
  'getApps',
  'getItems',
  'getMacros',
  'getUMacros',
  'getItemsByIDs',
  'getITService',
  'getProxies',
  'getValueMappings',
  'getSLAList',
  'getUsers',
  'getHostInterfaces',
];

const REQUESTS_TO_BIND = [
  'getHistory',
  'getTrend',
  'getMacros',
  'getItemsByIDs',
  'getEvents',
  'getAlerts',
  'getHostAlerts',
  'getUserMacros',
  'getHostICAlerts',
  'getHostPCAlerts',
  'getAcknowledges',
  'getITService',
  'acknowledgeEvent',
  'getProxies',
  'getEventAlerts',
  'getExtendedEventData',
  'getScripts',
  'executeScript',
  'getValueMappings',
  'getSLAList',
  'getUsers',
  'getHostInterfaces',
];

type ZabbixOptions = Pick<DataSourceInstanceSettings<ZabbixDSOptions>, 'basicAuth' | 'withCredentials'> & {
  resourceClient: ResourceClient;
} & Pick<
    ZabbixDSOptions,
    | 'cacheTTL'
    | 'dbConnectionEnable'
    | 'dbConnectionDatasourceUID'
    | 'dbConnectionDatasourceId'
    | 'dbConnectionDatasourceName'
    | 'dbConnectionRetentionPolicy'
  >;

/** "a|b" (a multi-value variable) -> ['a', 'b'] */
function splitApmNames(value?: string): string[] {
  return (value ?? '')
    .split('|')
    .map((name) => name.trim())
    .filter((name) => name !== '');
}

/** Services and metrics found in APM data points or in distinct rows of the telemetry tables */
function buildApmMetricCatalog(points: any[]): ApmMetricCatalog {
  const services = new Set<string>();
  const metrics = new Map<string, ApmMetricInfo>();
  for (const point of points) {
    if (point.service_name) {
      services.add(point.service_name);
    }
    if (point.metric_name && !metrics.has(point.metric_name)) {
      metrics.set(point.metric_name, {
        name: point.metric_name,
        type: Number(point.type),
        unit: point.metric_unit || '',
      });
    }
  }
  return {
    services: Array.from(services).sort(),
    metrics: Array.from(metrics.values()).sort((a, b) => a.name.localeCompare(b.name)),
  };
}

function buildApmMetricAttributes(points: any[]): ApmMetricAttributes {
  const result: ApmMetricAttributes = { metric: {}, resource: {} };
  const collect = (target: Record<string, string[]>, attributes: any) => {
    // The API serializes an empty attribute set as [] instead of {}
    if (!attributes || Array.isArray(attributes)) {
      return;
    }
    for (const [key, value] of Object.entries(attributes)) {
      const values = (target[key] = target[key] || []);
      const text = String(value);
      if (!values.includes(text)) {
        values.push(text);
      }
    }
  };
  for (const point of points) {
    collect(result.metric, point.attributes);
    collect(result.resource, point.resource_attributes);
  }
  return result;
}

export class Zabbix implements ZabbixConnector {
  enableDirectDBConnection: boolean;
  cachingProxy: CachingProxy;
  zabbixAPI: ZabbixAPIConnector;
  getHistoryDB: any;
  dbConnector: InfluxDBConnector | SQLConnector | ClickHouseConnector;
  // True once the Direct DB Connection is known to be a ClickHouse database holding the
  // Zabbix telemetry tables: APM metrics are then read from it instead of the API
  apmMetricsDirectDB = false;
  /** Settles when the DB connector set up by the constructor is ready, or failed */
  dbConnectorReady: Promise<void> = Promise.resolve();
  getTrendsDB: any;
  version: string;

  getHistory: (items, timeFrom, timeTill) => Promise<any>;
  getTrend: (items, timeFrom, timeTill) => Promise<any>;
  getItemsByIDs: (itemids) => Promise<any>;
  getEvents: (objectids, timeFrom, timeTo, showEvents, limit?) => Promise<any>;
  getAlerts: (itemids, timeFrom?, timeTo?) => Promise<any>;
  getHostAlerts: (hostids, applicationids, options?) => Promise<ZBXTrigger[]>;
  getHostICAlerts: (hostids, applicationids, itemids, options?) => Promise<any>;
  getHostPCAlerts: (hostids, applicationids, triggerids, options?) => Promise<any>;
  getAcknowledges: (eventids) => Promise<any>;
  getITService: (serviceids?) => Promise<any>;
  acknowledgeEvent: (
    eventid: string,
    message: string,
    action?: number,
    severity?: number,
    suppress_until?: number,
    cause_eventid?: string
  ) => Promise<any>;
  getProxies: () => Promise<any>;
  getEventAlerts: (eventids) => Promise<any>;
  getExtendedEventData: (eventids) => Promise<any>;
  getMacros: (hostids: any[]) => Promise<any>;
  getUserMacros: (hostmacroids) => Promise<any>;
  getValueMappings: () => Promise<any>;
  getSLAList: () => Promise<any>;
  getUsers: () => Promise<any>;
  getHostInterfaces: (hostids: string[]) => Promise<any>;

  constructor(options: ZabbixOptions) {
    const {
      basicAuth,
      withCredentials,
      cacheTTL,
      dbConnectionEnable,
      dbConnectionDatasourceUID,
      dbConnectionDatasourceId,
      dbConnectionDatasourceName,
      dbConnectionRetentionPolicy,
      resourceClient,
    } = options;

    this.enableDirectDBConnection = dbConnectionEnable;

    // Initialize caching proxy for requests
    const cacheOptions = {
      enabled: true,
      ttl: utils.parseInterval(cacheTTL),
    };
    this.cachingProxy = new CachingProxy(cacheOptions);

    this.zabbixAPI = new ZabbixAPIConnector(basicAuth, withCredentials, resourceClient);

    this.proxifyRequests();
    this.cacheRequests();
    this.bindRequests();

    if (dbConnectionEnable && (dbConnectionDatasourceUID || dbConnectionDatasourceId || dbConnectionDatasourceName)) {
      const connectorOptions: any = { dbConnectionRetentionPolicy, dbConnectionDatasourceId };
      this.dbConnectorReady = this.initDBConnector(
        dbConnectionDatasourceUID,
        dbConnectionDatasourceName,
        connectorOptions
      )
        .then(() => {
          this.getHistoryDB = this.cachingProxy.proxifyWithCache(
            this.dbConnector.getHistory,
            'getHistory',
            this.dbConnector
          );
          this.getTrendsDB = this.cachingProxy.proxifyWithCache(
            this.dbConnector.getTrends,
            'getTrends',
            this.dbConnector
          );
        })
        .then(() => this.detectApmMetricsDirectDB())
        .catch((err) => {
          console.warn('Zabbix: Direct DB connection init failed.', err);
        });
    }
  }

  async initDBConnector(
    datasourceUID: string | undefined,
    datasourceName: string | undefined,
    options: ZabbixDSOptions
  ) {
    let uid = datasourceUID && datasourceUID.trim();
    // Legacy config references the DB data source by its numeric ID.
    // If that ID no longer exists, fall back to the data source name when there is one.
    if (!uid && options.dbConnectionDatasourceId > 0) {
      uid = await getUIDFromID(options.dbConnectionDatasourceId);
      if (!uid && !datasourceName) {
        throw new Error(
          `Error retrieving direct db connection data source. Data source with id ${options.dbConnectionDatasourceId} not found`
        );
      }
    }
    const ref = uid || datasourceName;
    if (!ref) {
      throw new Error('Data Source UID or name must be specified for direct DB connection');
    }
    const ds = await getDataSourceInstance(ref);

    if (ds.type === 'influxdb') {
      const influxDBConnectorOptions: InfluxDBConnectorOptions = {
        retentionPolicy: options.dbConnectionRetentionPolicy,
      };
      this.dbConnector = new InfluxDBConnector(ds, influxDBConnectorOptions);
    } else if (ds.type === CLICKHOUSE_DS_ID) {
      this.dbConnector = new ClickHouseConnector(ds, {});
    } else {
      this.dbConnector = new SQLConnector(ds, {});
    }
  }

  proxifyRequests() {
    for (const request of REQUESTS_TO_PROXYFY) {
      this.zabbixAPI[request] = this.cachingProxy.proxify(this.zabbixAPI[request], request, this.zabbixAPI);
    }
  }

  cacheRequests() {
    for (const request of REQUESTS_TO_CACHE) {
      this.zabbixAPI[request] = this.cachingProxy.cacheRequest(this.zabbixAPI[request], request, this.zabbixAPI);
    }
  }

  bindRequests() {
    for (const request of REQUESTS_TO_BIND) {
      this[request] = this.zabbixAPI[request].bind(this.zabbixAPI);
    }
  }

  /**
   * Perform test query for Zabbix API and external history DB.
   */
  async testDataSource() {
    // The DB connector is set up asynchronously, so a test right after the data source
    // is created would otherwise skip it
    await this.dbConnectorReady;
    if (this.enableDirectDBConnection && this.dbConnector) {
      const testResult = await this.dbConnector.testDataSource();
      return testResult;
    } else {
      return Promise.resolve();
    }
  }

  async getVersion() {
    if (!this.version) {
      if (this.zabbixAPI.version) {
        this.version = this.zabbixAPI.version;
      } else {
        this.version = await this.zabbixAPI.initVersion();
      }
    }
    return this.version;
  }

  supportsApplications() {
    const version = this.version || this.zabbixAPI.version;
    return version ? semver.lt(version, '5.4.0') : true;
  }

  supportSLA() {
    const version = this.version || this.zabbixAPI.version;
    return version ? semver.gte(version, '6.0.0') : true;
  }

  // Extended tag-filter operators for problem.get/event.get (Does not contain,
  // Does not equal, Exists, Does not exist) were introduced in Zabbix 5.4.
  // Older versions only accept Contains (0, "Like") and Equals (1, "Equal").
  supportsProblemTagOperators() {
    const version = this.version || this.zabbixAPI.version;
    return version ? semver.gte(version, '5.4.0') : false;
  }

  // Cause and symptom problems were introduced in Zabbix 6.4
  supportsCauseSymptomProblems() {
    const version = this.version || this.zabbixAPI.version;
    return version ? semver.gte(version, '6.4.0') : false;
  }

  /**
   * APM metrics can be read through Direct DB Connection when its data source is a
   * ClickHouse database with the Zabbix telemetry tables. Zabbix may keep telemetry in
   * a different database than history; APM metrics then stay on the API.
   */
  async detectApmMetricsDirectDB() {
    this.apmMetricsDirectDB = false;
    if (!(this.dbConnector instanceof ClickHouseConnector)) {
      return;
    }
    try {
      this.apmMetricsDirectDB = await this.dbConnector.hasApmMetricTables();
    } catch (err) {
      console.warn('Zabbix: could not check the ClickHouse database for APM metric tables.', err);
    }
  }

  /**
   * APM metric data points read from ClickHouse (Direct DB Connection), newest first,
   * one JSON object string per point, downsampled to the given interval.
   */
  getApmMetricPointsDB(
    apmQuery: ApmMetricQuery,
    timeRange: number[],
    intervalSec: number,
    limit: number
  ): Promise<string[]> {
    const [timeFrom, timeTill] = timeRange;
    return (this.dbConnector as ClickHouseConnector).getApmMetricPoints({
      services: splitApmNames(apmQuery.service),
      metrics: splitApmNames(apmQuery.metric),
      attributes: apmQuery.attributes,
      timeFrom,
      timeTill,
      intervalSec,
      limit,
    });
  }

  // Zabbix 8.0+ exposes APM (OpenTelemetry) metrics over the API (apmmetric.get)
  supportsApmMetricsSync() {
    const version = this.version || this.zabbixAPI.version;
    // Unknown version: offer the feature, the backend reports a clear error if unsupported
    return version ? semver.gte(version, c.ZABBIX_APM_METRICS_MIN_VERSION) : true;
  }

  /**
   * Services and metrics seen in the newest APM data points of the time range.
   * Zabbix has no method that lists metric names, so they are sampled from the data.
   */
  async getApmMetricCatalog(timeRange: number[], service?: string): Promise<ApmMetricCatalog> {
    const [timeFrom, timeTo] = timeRange;
    const services = splitApmNames(service);

    if (this.apmMetricsDirectDB) {
      // ClickHouse lists the distinct metrics of the whole time range
      const rows = await (this.dbConnector as ClickHouseConnector).getApmMetricCatalogRows(
        timeFrom,
        timeTo,
        services,
        c.APM_METRICS_LOOKUP_LIMIT
      );
      return buildApmMetricCatalog(rows);
    }

    const params: any = {
      output: ['service_name', 'metric_name', 'metric_unit', 'type'],
      time_from: timeFrom,
      time_till: timeTo + 1,
      sortfield: 'time_unix',
      sortorder: 'DESC',
      limit: c.APM_METRICS_LOOKUP_LIMIT,
    };
    if (services.length > 0) {
      params.filter = { service_name: services };
    }
    return buildApmMetricCatalog((await this.zabbixAPI.getAPMMetrics(params)) || []);
  }

  /**
   * Attribute keys, with the values seen for each, in the data points of a metric:
   * the newest ones when read through the API, all of the time range from ClickHouse.
   */
  async getApmMetricAttributes(timeRange: number[], metric: string, service?: string): Promise<ApmMetricAttributes> {
    const metrics = splitApmNames(metric);
    if (metrics.length === 0) {
      return buildApmMetricAttributes([]);
    }

    const [timeFrom, timeTo] = timeRange;
    const services = splitApmNames(service);

    if (this.apmMetricsDirectDB) {
      const rows = await (this.dbConnector as ClickHouseConnector).getApmMetricAttributeRows(
        timeFrom,
        timeTo,
        metrics,
        services,
        c.APM_METRICS_LOOKUP_LIMIT
      );
      return buildApmMetricAttributes(rows);
    }

    const filter: any = { metric_name: metrics };
    if (services.length > 0) {
      filter.service_name = services;
    }
    const points =
      (await this.zabbixAPI.getAPMMetrics({
        output: ['attributes', 'resource_attributes'],
        time_from: timeFrom,
        time_till: timeTo + 1,
        filter,
        sortfield: 'time_unix',
        sortorder: 'DESC',
        limit: c.APM_METRICS_LOOKUP_LIMIT,
      })) || [];
    return buildApmMetricAttributes(points);
  }

  // Zabbix 8.0+ exposes OTEL/APM data over the API (apmlog.get and friends)
  async supportsApmLogs() {
    const version = await this.getVersion();
    return version ? semver.gte(version, c.ZABBIX_APM_MIN_VERSION) : false;
  }

  supportsApmLogsSync() {
    const version = this.version || this.zabbixAPI.version;
    // Unknown version: offer the feature, the query path reports a clear error if unsupported
    return version ? semver.gte(version, c.ZABBIX_APM_MIN_VERSION) : true;
  }

  // Unacknowledge action was introduced in Zabbix 5.0
  supportsUnacknowledge() {
    const version = this.version || this.zabbixAPI.version;
    return version ? semver.gte(version, '5.0.0') : false;
  }

  // Manual problem suppression was introduced in Zabbix 6.2
  supportsProblemSuppression() {
    const version = this.version || this.zabbixAPI.version;
    return version ? semver.gte(version, '6.2.0') : false;
  }

  async isZabbix54OrHigher() {
    const version = await this.zabbixAPI.initVersion();
    return version ? semver.gte(version, '5.4.0') : false;
  }

  isZabbix54OrHigherSync() {
    return this.version ? semver.gte(this.version, '5.4.0') : false;
  }

  getItemsFromTarget(target, options: any = {}) {
    const parts = ['group', 'host', 'application', 'itemTag', 'item'];
    const filters = _.map(parts, (p) => target[p]?.filter);
    const isMetrics = isMetricsQuery(target);
    return this.getItems(...filters, {
      ...options,
      hostTags: options.hostTags ?? (isMetrics ? target.hostTags : undefined),
      evaltype: options.evaltype ?? (isMetrics ? target.evaltype : undefined),
    });
  }

  getMacrosFromTarget(target) {
    const parts = ['group', 'host', 'macro'];
    const filters = _.map(parts, (p) => target[p].filter);
    return this.getUMacros(...filters);
  }

  async getHostsApsFromTarget(target): Promise<[ZBXHost[], ZBXApp[]]> {
    const parts = ['group', 'host', 'application'];
    const filters = parts.map((p) => target[p]?.filter);
    const isMetrics = isMetricsQuery(target);
    const hostTags = isMetrics ? target.hostTags : undefined;
    const evaltype = isMetrics ? target.evaltype : undefined;
    const results = await Promise.all([
      this.getHosts(filters[0], filters[1], hostTags, evaltype),
      this.getApps(...filters, hostTags, evaltype),
    ]);
    const hosts = results[0];
    let apps: AppsResponse = results[1];
    if (apps.appFilterEmpty) {
      apps = [];
    }
    return [hosts, apps];
  }

  async getHostsFromICTarget(target, options: any = {}): Promise<[ZBXHost[], ZBXApp[], ZBXItem[]]> {
    const parts = ['group', 'host', 'application', 'itemTag', 'item'];
    const filters = parts.map((p) => target[p]?.filter);
    const [hosts, apps] = await this.getHostsApsFromTarget(target);
    const isMetrics = isMetricsQuery(target);
    const items = await this.getItems(...filters, {
      ...options,
      hostTags: options.hostTags ?? (isMetrics ? target.hostTags : undefined),
      evaltype: options.evaltype ?? (isMetrics ? target.evaltype : undefined),
    });
    return [hosts, apps, items];
  }

  async getHostsFromPCTarget(target, options): Promise<[ZBXHost[], ZBXApp[], ProblemDTO[]]> {
    const parts = ['group', 'host', 'application', 'proxy', 'trigger'];
    const filters = parts.map((p) => target[p].filter);
    const [hosts, apps] = await this.getHostsApsFromTarget(target);
    const problems = await this.getCProblems(...filters, options);
    return [hosts, apps, problems];
  }

  getAllGroups() {
    return this.zabbixAPI.getGroups();
  }

  getGroups(groupFilter): Promise<any[]> {
    return this.getAllGroups().then((groups) => findByFilter(groups, groupFilter));
  }

  /**
   * Get list of host belonging to given groups.
   */
  getAllHosts(
    groupFilter: string,
    getHostTags?: boolean,
    hostTagFilters?: HostTagFilter[],
    evalType?: ZabbixTagEvalType
  ): Promise<Host[]> {
    return this.getGroups(groupFilter).then((groups) => {
      const groupids = _.map(groups, 'groupid');
      return this.zabbixAPI.getHosts(groupids, getHostTags, hostTagFilters, evalType);
    });
  }

  getHosts(
    groupFilter?: string,
    hostFilter?: string,
    hostTagFilters?: HostTagFilter[],
    evalType?: ZabbixTagEvalType
  ): Promise<any[]> {
    return this.getAllHosts(groupFilter, false, hostTagFilters, evalType).then((hosts) =>
      findByFilter(hosts, hostFilter)
    );
  }

  /**
   * Get list of applications belonging to given groups and hosts.
   */
  async getAllApps(
    groupFilter,
    hostFilter,
    hostTagFilters?: HostTagFilter[],
    evalType?: ZabbixTagEvalType
  ): Promise<any[]> {
    await this.getVersion();
    if (!this.supportsApplications()) {
      return [];
    }

    return this.getHosts(groupFilter, hostFilter, hostTagFilters, evalType).then((hosts) => {
      const hostids = _.map(hosts, 'hostid');
      return this.zabbixAPI.getApps(hostids);
    });
  }

  async getApps(
    groupFilter?,
    hostFilter?,
    appFilter?,
    hostTagFilters?: HostTagFilter[],
    evalType?: ZabbixTagEvalType
  ): Promise<AppsResponse> {
    await this.getVersion();
    const skipAppFilter = !this.supportsApplications();

    return this.getHosts(groupFilter, hostFilter, hostTagFilters, evalType).then((hosts) => {
      const hostids = _.map(hosts, 'hostid');
      if (appFilter && !skipAppFilter) {
        return this.zabbixAPI.getApps(hostids).then((apps) => filterByQuery(apps, appFilter));
      } else {
        const appsResponse: AppsResponse = hostids;
        appsResponse.hostids = hostids;
        appsResponse.appFilterEmpty = true;
        return Promise.resolve(appsResponse);
      }
    });
  }

  async getAllMacros(groupFilter, hostFilter) {
    const hosts = await this.getHosts(groupFilter, hostFilter);
    const hostids = hosts?.map((h) => h.hostid);
    return this.zabbixAPI.getMacros(hostids);
  }

  async getUMacros(groupFilter?, hostFilter?, macroFilter?) {
    const allMacros = await this.getAllMacros(groupFilter, hostFilter);
    return filterByMQuery(allMacros, macroFilter);
  }

  async getItemTags(
    groupFilter?,
    hostFilter?,
    itemTagFilter?,
    hostTagFilters?: HostTagFilter[],
    evalType?: ZabbixTagEvalType
  ) {
    const items = await this.getAllItems(groupFilter, hostFilter, null, null, {
      hostTags: hostTagFilters,
      evaltype: evalType,
    });
    let tags: ZBXItemTag[] = _.flatten(
      items.map((item: ZBXItem) => {
        if (item.tags) {
          return item.tags;
        } else {
          return [];
        }
      })
    );
    tags = _.uniqBy(tags, (t) => t.tag + t.value || '');
    const tagsStr = tags.map((t) => ({ name: utils.itemTagToString(t) }));
    return findByFilter(tagsStr, itemTagFilter);
  }

  async getAllItems(
    groupFilter: string,
    hostFilter: string,
    appFilter: string,
    itemTagFilter: string,
    options: any = {}
  ): Promise<any[]> {
    if (!this.isZabbix54OrHigher()) {
      return this.getAllItemsBefore54(groupFilter, hostFilter, appFilter, itemTagFilter, options);
    }

    const hosts = await this.getHosts(groupFilter, hostFilter, options.hostTags, options.evaltype);
    if (!hosts || hosts.length === 0) {
      return [];
    }
    const hostids = _.map(hosts, 'hostid');

    // Support regexp in tags
    if (utils.isRegex(itemTagFilter)) {
      const tags = await this.getItemTags(groupFilter, hostFilter, itemTagFilter, options.hostTags, options.evaltype);
      if (tags.length === 0) {
        return [];
      }
      itemTagFilter = tags.map((t) => t.name).join(',');
    }

    let items = await this.zabbixAPI.getItems(
      hostids,
      undefined,
      options.itemtype,
      itemTagFilter,
      getItemsAPIOptions(options)
    );

    if (!options.showDisabledItems) {
      items = _.filter(items, { status: '0' });
    }

    return await this.expandUserMacro(items, false);
  }

  async getAllItemsBefore54(groupFilter, hostFilter, appFilter, itemTagFilter, options: any = {}) {
    const apps = await this.getApps(groupFilter, hostFilter, appFilter, options.hostTags, options.evaltype);
    let items: any[];

    if (apps.appFilterEmpty) {
      if (!apps.hostids || apps.hostids.length === 0) {
        return [];
      }
      items = await this.zabbixAPI.getItems(
        apps.hostids,
        undefined,
        options.itemtype,
        undefined,
        getItemsAPIOptions(options)
      );
    } else {
      const appids = _.map(apps, 'applicationid');
      if (appids.length === 0) {
        return [];
      }
      items = await this.zabbixAPI.getItems(
        undefined,
        appids,
        options.itemtype,
        undefined,
        getItemsAPIOptions(options)
      );
    }

    if (!options.showDisabledItems) {
      items = _.filter(items, { status: '0' });
    }

    return await this.expandUserMacro(items, false);
  }

  expandUserMacro(items, isTriggerItem) {
    const hostids = getHostIds(items);
    return this.getMacros(hostids).then((macros) => {
      _.forEach(items, (item) => {
        if (utils.containsMacro(isTriggerItem ? item.url : item.name)) {
          if (isTriggerItem) {
            item.url = utils.replaceMacro(item, macros, isTriggerItem);
          } else {
            item.name = utils.replaceMacro(item, macros);
          }
        }
      });
      return items;
    });
  }

  /**
   * Options besides those of getAllItems():
   *   pushDownItemFilter: also send substrings derived from itemFilter to Zabbix, so hosts
   *   with many items don't return all of them just to be filtered here.
   */
  getItems(groupFilter?, hostFilter?, appFilter?, itemTagFilter?, itemFilter?, options: any = {}) {
    const { pushDownItemFilter, ...allItemsOptions } = options;
    if (pushDownItemFilter) {
      allItemsOptions.nameSearch = utils.getItemNameSearchValues(itemFilter);
    }
    return this.getAllItems(groupFilter, hostFilter, appFilter, itemTagFilter, allItemsOptions).then((items) =>
      filterByQuery(items, itemFilter)
    );
  }

  getItemValues(groupFilter?, hostFilter?, appFilter?, itemFilter?, options: any = {}) {
    return this.getItems(groupFilter, hostFilter, appFilter, null, itemFilter, options).then((items) => {
      let timeRange = [moment().subtract(2, 'h').unix(), moment().unix()];
      if (options.range) {
        timeRange = [options.range.from.unix(), options.range.to.unix()];
      }
      const [timeFrom, timeTo] = timeRange;

      return this.zabbixAPI.getHistory(items, timeFrom, timeTo).then((history) => {
        if (history) {
          const values = _.uniq(history.map((v) => v.value));
          return values.map((value) => ({ name: value }));
        } else {
          return [];
        }
      });
    });
  }

  async getITServices(itServiceFilter: string) {
    const itServices = await this.zabbixAPI.getITService();
    return findByFilter(itServices, itServiceFilter);
  }

  async getSLAs(slaFilter: string) {
    const slas = await this.zabbixAPI.getSLAList();
    return findByFilter(slas, slaFilter);
  }

  private async enrichProblemsWithItemHistory(problems: ProblemDTO[]): Promise<ProblemDTO[]> {
    if (!problems.length) {
      return problems;
    }

    const allItems = _.uniqBy(
      problems.flatMap((p) => p.items || []),
      'itemid'
    );
    const itemsWithType = allItems.filter((item) => item.value_type !== undefined);

    const needsUserMacros = problems.some(
      (p) => hasUserMacro(p.description) || hasUserMacro(p.comments) || hasUserMacro(p.opdata)
    );

    if (!itemsWithType.length && !needsUserMacros) {
      return problems;
    }

    const timestamps = problems.map((p) => p.timestamp);
    const minTimestamp = Math.min(...timestamps);
    const maxTimestamp = Math.max(...timestamps);
    // Use a 1-hour lookback to cover typical Zabbix polling intervals (up to 5 min).
    // Cap the overall span so that a single long-open problem cannot widen the
    // history.get window (and the resulting row count) without bound — which would
    // overload the Zabbix frontend/DB in large environments (see issue #2427).
    // Problems older than the cap fall back to their current lastvalue.
    const timeFrom = Math.max(minTimestamp - HISTORY_LOOKBACK_SECONDS, maxTimestamp - MAX_HISTORY_WINDOW_SECONDS);
    const timeTill = maxTimestamp + 60;

    const macroHostids = needsUserMacros
      ? _.uniq(problems.flatMap((p) => (p.hosts || []).map((h: ZBXHost) => h.hostid)).filter(Boolean))
      : [];

    const [history, hostMacros, globalMacros] = await Promise.all([
      itemsWithType.length
        ? this.zabbixAPI.getHistory(itemsWithType, timeFrom, timeTill, HISTORY_FETCH_LIMIT)
        : Promise.resolve([]),
      macroHostids.length ? this.zabbixAPI.getMacros(macroHostids) : Promise.resolve([]),
      needsUserMacros ? this.zabbixAPI.getGlobalMacros() : Promise.resolve([]),
    ]);

    // Match on (clock, ns). A "Multiple PROBLEM events" trigger can open several problems
    // in one second, and values Zabbix receives in one request can be 1 ns apart, so ns
    // must be compared at full precision. clock and ns stay separate numbers because
    // combined nanoseconds exceed Number.MAX_SAFE_INTEGER. history.get only orders by
    // clock, so sort by both. Strings from the API are converted once here.
    const historyByItem = _.mapValues(_.groupBy(history, 'itemid'), (itemHistory) =>
      _.sortBy(
        itemHistory.map((h) => ({ value: h.value, clock: Number(h.clock), ns: Number(h.ns ?? 0) })),
        ['clock', 'ns']
      )
    );

    return problems.map((problem) => {
      const problemClock = Number(problem.timestamp);
      const problemNs = Number(problem.ns ?? 0);
      const itemResolutions = (problem.items || []).map((item) => {
        const itemHistory = historyByItem[item.itemid] || [];
        // A problem event has the same clock/ns as the value that triggered it, hence <=.
        const atTime = _.findLast(
          itemHistory,
          (h) => h.clock < problemClock || (h.clock === problemClock && h.ns <= problemNs)
        );
        return {
          originalLastvalue: item.lastvalue,
          historicalValue: atTime?.value,
          updatedItem: atTime ? { ...item, lastvalue: atTime.value } : item,
        };
      });

      const problemHostids = (problem.hosts || []).map((h: ZBXHost) => h.hostid).filter(Boolean);

      const expandMacros = (text: string): string => {
        if (!text) {
          return text;
        }
        let result = text;
        const host = problem.hosts?.[0];
        if (host) {
          result = result.replace(/\{HOST\.NAME\}/g, host.name || '');
          result = result.replace(/\{HOST\.HOST\}/g, host.host || '');
        }
        result = expandItemMacros(result, itemResolutions);
        result = expandUserMacros(result, hostMacros, globalMacros, problemHostids);
        return result;
      };

      return {
        ...problem,
        description: expandMacros(problem.description),
        comments: expandMacros(problem.comments),
        opdata: expandMacros(problem.opdata),
        items: itemResolutions.map((r) => r.updatedItem),
      };
    });
  }

  getProblems(groupFilter, hostFilter, appFilter, proxyFilter?, options?): Promise<ProblemDTO[]> {
    const promises = [
      this.getGroups(groupFilter),
      this.getHosts(groupFilter, hostFilter),
      this.getApps(groupFilter, hostFilter, appFilter),
    ];

    return Promise.all(promises)
      .then((results) => {
        const [filteredGroups, filteredHosts, filteredApps] = results;
        const query: any = {};

        if (appFilter) {
          query.applicationids = _.flatten(_.map(filteredApps, 'applicationid'));
        }
        if (hostFilter && hostFilter !== '/.*/') {
          query.hostids = _.map(filteredHosts, 'hostid');
        }
        if (groupFilter) {
          query.groupids = _.map(filteredGroups, 'groupid');
        }

        return query;
      })
      .then((query) =>
        this.zabbixAPI.getProblems(
          query.groupids,
          query.hostids,
          query.applicationids,
          this.supportsApplications(),
          options
        )
      )
      .then((problems) => {
        const triggerids = problems?.map((problem) => problem.objectid);
        return Promise.all([
          Promise.resolve(problems),
          // Let Zabbix expand the comment macros unless the client-side
          // enrichment below will do it per problem, which needs the raw template.
          this.zabbixAPI.getTriggersByIds(triggerids, !options?.fetchHistoricalItemValue),
        ]);
      })
      .then(([problems, triggers]) => joinTriggersWithProblems(problems, triggers))
      .then((problems) => (options?.fetchHistoricalItemValue ? this.enrichProblemsWithItemHistory(problems) : problems))
      .then((triggers) => this.filterTriggersByProxy(triggers, proxyFilter));
    // .then(triggers => this.expandUserMacro.bind(this)(triggers, true));
  }

  getProblemsHistory(groupFilter, hostFilter, appFilter, proxyFilter?, options?): Promise<ProblemDTO[]> {
    const { valueFromEvent } = options;

    const promises = [
      this.getGroups(groupFilter),
      this.getHosts(groupFilter, hostFilter),
      this.getApps(groupFilter, hostFilter, appFilter),
    ];

    return Promise.all(promises)
      .then((results) => {
        const [filteredGroups, filteredHosts, filteredApps] = results;
        const query: any = {};

        if (appFilter && this.supportsApplications()) {
          query.applicationids = _.flatten(_.map(filteredApps, 'applicationid'));
        }
        if (hostFilter) {
          query.hostids = _.map(filteredHosts, 'hostid');
        }
        if (groupFilter) {
          query.groupids = _.map(filteredGroups, 'groupid');
        }

        return query;
      })
      .then((query) => this.zabbixAPI.getEventsHistory(query.groupids, query.hostids, query.applicationids, options))
      .then((problems) => {
        const triggerids = problems?.map((problem) => problem.objectid);
        return Promise.all([
          Promise.resolve(problems),
          // Let Zabbix expand the comment macros unless the client-side
          // enrichment below will do it per problem, which needs the raw template.
          this.zabbixAPI.getTriggersByIds(triggerids, !options?.fetchHistoricalItemValue),
        ]);
      })
      .then(([problems, triggers]) => joinTriggersWithEvents(problems, triggers, { valueFromEvent }))
      .then((problems) => (options?.fetchHistoricalItemValue ? this.enrichProblemsWithItemHistory(problems) : problems))
      .then((triggers) => this.filterTriggersByProxy(triggers, proxyFilter));
    // .then(triggers => this.expandUserMacro.bind(this)(triggers, true));
  }

  getCProblems(groupFilter?, hostFilter?, appFilter?, proxyFilter?, triggerFilter?, options?): Promise<ProblemDTO[]> {
    const promises = [
      this.getGroups(groupFilter),
      this.getHosts(groupFilter, hostFilter),
      this.getApps(groupFilter, hostFilter, appFilter),
    ];

    return Promise.all(promises)
      .then((results) => {
        const [filteredGroups, filteredHosts, filteredApps] = results;
        const query: any = {};

        if (appFilter) {
          query.applicationids = _.flatten(_.map(filteredApps, 'applicationid'));
        }
        if (hostFilter && hostFilter !== '/.*/') {
          query.hostids = _.map(filteredHosts, 'hostid');
        }
        if (groupFilter) {
          query.groupids = _.map(filteredGroups, 'groupid');
        }

        return query;
      })
      .then((query) =>
        this.zabbixAPI.getProblems(
          query.groupids,
          query.hostids,
          query.applicationids,
          this.supportsApplications(),
          options
        )
      )
      .then((problems) => findByFilter(problems, triggerFilter))
      .then((problems) => {
        const triggerids = problems?.map((problem) => problem.objectid);
        return Promise.all([Promise.resolve(problems), this.zabbixAPI.getTriggersByIds(triggerids)]);
      })

      .then(([problems, triggers]) => joinTriggersWithProblems(problems, triggers))
      .then((triggers) => this.filterTriggersByProxy(triggers, proxyFilter));
    //.then(triggers => findByFilter(triggers, triggerFilter));
    // .then(triggers => this.expandUserMacro.bind(this)(triggers, true));
  }

  filterTriggersByProxy(triggers, proxyFilter) {
    return this.getFilteredProxies(proxyFilter).then((proxies) => {
      if (proxyFilter && proxyFilter !== '/.*/' && triggers) {
        const proxy_ids = proxies.map((proxy) => proxy.proxyid);
        triggers = triggers.filter((trigger) => {
          for (let i = 0; i < trigger.hosts.length; i++) {
            const host = trigger.hosts[i];
            // Before version 7.0.0 proxy_hostid was used, after - proxyid
            const proxyId = host.proxyid || host.proxy_hostid;
            if (proxy_ids.includes(proxyId)) {
              return true;
            }
          }
          return false;
        });
      }
      return triggers;
    });
  }

  getFilteredProxies(proxyFilter) {
    return this.zabbixAPI.getProxies().then((proxies) => {
      // Zabbix 7.0 renamed the proxy "host" field to "name"
      const named = proxies.map((proxy) => ({ ...proxy, name: proxy.host || proxy.name }));
      return findByFilter(named, proxyFilter);
    });
  }

  getHistoryTS(items, timeRange, request) {
    const [timeFrom, timeTo] = timeRange;
    if (this.enableDirectDBConnection && typeof this.getHistoryDB === 'function') {
      return this.getHistoryDB(items, timeFrom, timeTo, request).then((history) =>
        responseHandler.dataResponseToTimeSeries(history, items, request)
      );
    } else {
      return this.zabbixAPI
        .getHistory(items, timeFrom, timeTo)
        .then((history) => responseHandler.handleHistory(history, items));
    }
  }

  getTrends(items, timeRange, request) {
    const [timeFrom, timeTo] = timeRange;
    if (this.enableDirectDBConnection && typeof this.getTrendsDB === 'function') {
      return this.getTrendsDB(items, timeFrom, timeTo, request).then((history) =>
        responseHandler.dataResponseToTimeSeries(history, items, request)
      );
    } else {
      const valueType = request.consolidateBy || request.valueType;
      return this.zabbixAPI
        .getTrend(items, timeFrom, timeTo)
        .then((history) => responseHandler.handleTrends(history, items, valueType))
        .then(responseHandler.sortTimeseries); // Sort trend data, issue #202
    }
  }

  getHistoryLogs(items, timeRange, target) {
    const [timeFrom, timeTo] = timeRange;
    if (!items.length) {
      return Promise.resolve([]);
    }
    const limit = target.options?.limit || c.DEFAULT_ZABBIX_LOGS_LIMIT;
    // Zabbix can't evaluate a regex, so let it pre-filter by the fixed text of the line filter: the limit
    // then counts only lines that can match. handleLogs() applies the regex itself.
    const valueSearch = utils.extractRegexLiterals(`/${target.textFilter ?? ''}/`) ?? undefined;
    // Fetch the most recent entries (DESC); handleLogs() sorts lines ascending
    return this.zabbixAPI
      .getHistory(items, timeFrom, timeTo, limit, 'DESC', valueSearch)
      .then((history) => [responseHandler.handleLogs(history, items, target)]);
  }

  /**
   * Query OTEL/APM logs (Zabbix 8.0+, apmlog.get). Fetches the most recent
   * records (DESC + limit); handleAPMLogs() re-sorts lines ascending.
   */
  async getApmLogs(target: ZabbixMetricsQuery, timeRange: number[]) {
    const [timeFrom, timeTo] = timeRange;

    // With a Direct DB Connection to the ClickHouse telemetry storage, read the
    // OTEL log records from the otel_logs table instead of the apmlog.get API
    if (this.enableDirectDBConnection) {
      await this.dbConnectorReady;
      if (this.dbConnector instanceof ClickHouseConnector) {
        const records = await this.dbConnector.getAPMLogs(target, timeFrom, timeTo);
        return [responseHandler.handleAPMLogs(records, target)];
      }
    }

    const params: any = {
      time_from: timeFrom,
      time_till: timeTo,
      sortfield: 'timestamp',
      sortorder: 'DESC',
      limit: target.options?.limit || c.DEFAULT_ZABBIX_LOGS_LIMIT,
    };

    const apmFilter = target.apmFilter || {};
    const filter: any = {};
    if (apmFilter.service) {
      filter.service_name = apmFilter.service;
    }
    if (apmFilter.traceId) {
      filter.traceid = apmFilter.traceId;
    }
    if (apmFilter.minSeverity) {
      // OTEL SeverityNumber is 1..24; filter accepts a value list, so expand the lower bound
      filter.severity_number = _.range(apmFilter.minSeverity, 25);
    }
    if (Object.keys(filter).length > 0) {
      params.filter = filter;
    }

    if (target.textFilter) {
      // Server-side case-insensitive substring match on the log body
      params.search = { body: target.textFilter };
    }

    const attributes = (apmFilter.attributes || []).filter((a) => a.key);
    const byScope = {
      resource: 'resource_attributes',
      scope: 'scope_attributes',
      log: 'log_attributes',
    };
    for (const [scope, param] of Object.entries(byScope)) {
      const scopeAttrs = attributes
        .filter((a) => a.scope === scope)
        .map((a) => ({ key: a.key, value: a.value || '', operator: a.operator }));
      if (scopeAttrs.length > 0) {
        params[param] = scopeAttrs;
      }
    }

    const records = await this.zabbixAPI.getAPMLogs(params);
    return [responseHandler.handleAPMLogs(records, target)];
  }

  getHistoryText(items, timeRange, target, valueMappings?: any[]) {
    const [timeFrom, timeTo] = timeRange;
    if (items.length) {
      return this.zabbixAPI.getHistory(items, timeFrom, timeTo).then((history) => {
        if (target.resultFormat === 'table') {
          return responseHandler.handleHistoryAsTable(history, items, target, valueMappings);
        } else {
          return responseHandler.handleText(history, items, target);
        }
      });
    } else {
      return Promise.resolve([]);
    }
  }

  async getSLI(itservices: any[], slas: any[], timeRange, target: ZabbixMetricsQuery, options, slaInterval: string) {
    const itServiceIds = itservices.map((s) => s.serviceid);
    if (target.slaProperty === 'status') {
      const res = await this.zabbixAPI.getServices(itServiceIds);
      return handleServiceResponse(res, itservices, target);
    }

    const slaIds = slas.map((s) => s.slaid);
    if (slaIds.length === 0) {
      return [];
    }
    if (slaIds.length > 1) {
      const sliQueries = slaIds?.map((slaId) =>
        this.zabbixAPI.getSLI(slaId, itServiceIds, timeRange, options, slaInterval)
      );
      const results = await Promise.all(sliQueries);
      return handleMultiSLIResponse(results, itservices, slas, target);
    } else {
      const slaId = slaIds?.length > 0 ? slaIds[0] : undefined;
      const result = await this.zabbixAPI.getSLI(slaId, itServiceIds, timeRange, options, slaInterval);
      return handleSLIResponse(result, itservices, target);
    }
  }

  async getSLA(itservices, timeRange, target, slaInterval: string, options) {
    const itServiceIds = _.map(itservices, 'serviceid');
    if (this.supportSLA()) {
      const slaResponse = await this.zabbixAPI.getSLA60(itServiceIds, timeRange, options, slaInterval);
      return _.map(itServiceIds, (serviceid) => {
        const itservice = _.find(itservices, { serviceid: serviceid });
        return responseHandler.handleSLAResponse(itservice, target.slaProperty, slaResponse);
      });
    }
    const slaResponse = await this.zabbixAPI.getSLA(itServiceIds, timeRange, options, slaInterval);
    return _.map(itServiceIds, (serviceid) => {
      const itservice = _.find(itservices, { serviceid: serviceid });
      return responseHandler.handleSLAResponse(itservice, target.slaProperty, slaResponse);
    });
  }
}

///////////////////////////////////////////////////////////////////////////////

/**
 * Find group, host, app or item by given name.
 * @param  list list of groups, apps or other
 * @param  name visible name
 * @return      array with finded element or empty array
 */
function isMetricsQuery(target: any): boolean {
  return !target?.queryType || target.queryType === MODE_METRICS;
}

// Picks the zabbixAPI.getItems() options, leaving out unset ones so the request cache key stays stable
function getItemsAPIOptions(options: any = {}): GetItemsOptions {
  return _.pickBy(
    { nameSearch: options.nameSearch, selectTags: options.selectTags },
    (value) => value !== undefined
  ) as GetItemsOptions;
}

function findByName(list, name) {
  const finded = _.find(list, { name: name });
  if (finded) {
    return [finded];
  } else {
    return [];
  }
}

/**
 * Different hosts can contains applications and items with same name.
 * For this reason use _.filter, which return all elements instead _.find,
 * which return only first finded.
 * @param  {[type]} list list of elements
 * @param  {[type]} name app name
 * @return {[type]}      array with finded element or empty array
 */
function filterByName(list, name) {
  const finded = _.filter(list, { name: name });
  if (finded) {
    return finded;
  } else {
    return [];
  }
}

function filterByMacro(list, name) {
  const finded = _.filter(list, { macro: name });
  if (finded) {
    return finded;
  } else {
    return [];
  }
}

function filterByRegex(list, regex) {
  const filterPattern = utils.buildRegex(regex);
  return _.filter(list, (zbx_obj) => {
    return filterPattern.test(zbx_obj.name);
  });
}

function filterByMRegex(list, regex) {
  const filterPattern = utils.buildRegex(regex);
  return _.filter(list, (zbx_obj) => {
    return filterPattern.test(zbx_obj?.macro);
  });
}

function findByFilter(list, filter) {
  if (utils.isRegex(filter)) {
    return filterByRegex(list, filter);
  } else {
    return findByName(list, filter);
  }
}

function filterByQuery(list, filter) {
  if (utils.isRegex(filter)) {
    return filterByRegex(list, filter);
  } else {
    return filterByName(list, filter);
  }
}

function filterByMQuery(list, filter) {
  if (utils.isRegex(filter)) {
    return filterByMRegex(list, filter);
  } else {
    return filterByMacro(list, filter);
  }
}

function getHostIds(items) {
  const hostIds = _.map(items, (item) => {
    return _.map(item.hosts, 'hostid');
  });
  return _.uniq(_.flatten(hostIds));
}
