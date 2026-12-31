import _ from 'lodash';
import semver from 'semver';
import * as utils from '../../../utils';
import { MIN_SLA_INTERVAL, ZBX_ACK_ACTION_ADD_MESSAGE, ZBX_ACK_ACTION_NONE } from '../../../constants';
import { HostTagFilter, ShowProblemTypes, ZabbixTagEvalType } from '../../../types/query';
import { ZBXProblem, ZBXTrigger } from '../../../types';
import { APIExecuteScriptResponse, GetItemsOptions, JSONRPCError, ZBXScript } from './types';
import { BackendSrvRequest } from '@grafana/runtime';
import { rangeUtil } from '@grafana/data';
import { parseItemTag } from '../../../utils';
import { zabbixMethodName } from 'datasource/zabbix/types';

const DEFAULT_ZABBIX_VERSION = '3.0.0';

/**
 * Minimal subset of `DataSourceWithBackend` used by the connector. Resource calls
 * go through the datasource so that Grafana can pick the right resource URL
 * (legacy `/api/datasources/uid/...` or the `/apis/...` app-platform endpoint).
 */
export interface ResourceClient {
  postResource<T = any>(path: string, body?: any, options?: Partial<BackendSrvRequest>): Promise<T>;
}

// Transient upstream errors: the Zabbix web frontend (nginx/apache + php-fpm)
// is momentarily overloaded/unreachable. Worth a couple of quick retries.
// Anything else (4xx guardrail/validation errors, auth errors, etc.) should
// surface immediately.
const RETRYABLE_HTTP_STATUSES = [502, 503, 504];
const MAX_RETRY_ATTEMPTS = 2;
const RETRY_BASE_DELAY_MS = 300;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Zabbix API Wrapper.
 * Creates Zabbix API instance with given parameters (url, credentials and other).
 * Wraps API calls and provides high-level methods.
 */
export class ZabbixAPIConnector {
  requestOptions: { basicAuth: string; withCredentials: boolean };
  getTrend: (items: any, timeFrom: any, timeTill: any) => Promise<any[]>;
  version: string;
  getVersionPromise: Promise<string>;
  resourceClient: ResourceClient;

  constructor(basicAuth: string, withCredentials: boolean, resourceClient: ResourceClient) {
    this.resourceClient = resourceClient;

    this.requestOptions = {
      basicAuth: basicAuth,
      withCredentials: withCredentials,
    };

    this.getTrend = this.getTrend_ZBXNEXT1193;

    this.initVersion();
  }

  //////////////////////////
  // Core method wrappers //
  //////////////////////////

  request(method: zabbixMethodName, params?: any) {
    if (!this.version) {
      return this.initVersion().then(() => this.request(method, params));
    }

    return this.backendAPIRequest(method, params);
  }

  async backendAPIRequest(method: zabbixMethodName, params: any = {}) {
    const requestOptions: Partial<BackendSrvRequest> = {
      headers: {
        'Content-Type': 'application/json',
      },
      hideFromInspector: false,
    };

    // Set request options for basic auth
    if (this.requestOptions.basicAuth || this.requestOptions.withCredentials) {
      requestOptions.withCredentials = true;
    }
    if (this.requestOptions.basicAuth) {
      requestOptions.headers!.Authorization = this.requestOptions.basicAuth;
    }

    // postResource resolves with the response body ({ result }), not the full fetch response
    const body = await this.fetchWithRetry({ method, params }, requestOptions);
    return body?.result;
  }

  /**
   * Retries the resource-endpoint call a couple of times on a transient
   * 502/503/504 from the Zabbix web frontend before giving up. This is the
   * shared entry point for both the query-editor autocomplete calls
   * (groups/hosts/items/apps) and all frontend-mode queries (triggers,
   * problems, text metrics, user macros, IT services), so it's the one
   * place worth softening against a momentarily overloaded Zabbix.
   */
  private async fetchWithRetry(
    payload: { method: zabbixMethodName; params: any },
    requestOptions: Partial<BackendSrvRequest>,
    attempt = 0
  ): Promise<any> {
    const { method } = payload;
    try {
      return await this.resourceClient.postResource<any>('zabbix-api', payload, requestOptions);
    } catch (error: any) {
      const status = error?.status;
      const isTransient = RETRYABLE_HTTP_STATUSES.includes(status);

      if (isTransient && attempt < MAX_RETRY_ATTEMPTS) {
        const backoffMs = RETRY_BASE_DELAY_MS * Math.pow(3, attempt);
        console.warn(
          `Zabbix API request "${method}" failed with ${status}, retrying in ${backoffMs}ms (attempt ${attempt + 1}/${MAX_RETRY_ATTEMPTS})`
        );
        await delay(backoffMs);
        return this.fetchWithRetry(payload, requestOptions, attempt + 1);
      }

      if (isTransient) {
        throw new Error(
          `Zabbix API is temporarily unavailable (HTTP ${status}) after ${MAX_RETRY_ATTEMPTS} retries. ` +
            `The Zabbix server/frontend may be overloaded - check its logs and load.`
        );
      }

      throw error;
    }
  }

  /**
   * Get Zabbix API version
   */
  getVersion() {
    return this.backendAPIRequest('apiinfo.version');
  }

  initVersion(): Promise<string> {
    if (this.version) {
      return Promise.resolve(this.version);
    }

    if (!this.getVersionPromise) {
      this.getVersionPromise = Promise.resolve(
        this.getVersion().then((version) => {
          if (version) {
            console.log(`Zabbix version detected: ${version}`);
          } else {
            console.log(`Failed to detect Zabbix version, use default ${DEFAULT_ZABBIX_VERSION}`);
          }

          this.version = version || DEFAULT_ZABBIX_VERSION;
          this.getVersionPromise = null;
          return version;
        })
      );
    }
    return this.getVersionPromise;
  }

  isZabbix54OrHigher() {
    return semver.gte(this.version, '5.4.0');
  }

  // Cause and symptom problems were introduced in Zabbix 6.4
  supportsCauseSymptomProblems() {
    return this.version ? semver.gte(this.version, '6.4.0') : false;
  }

  // Unacknowledge action was introduced in Zabbix 5.0
  supportsUnacknowledge() {
    return this.version ? semver.gte(this.version, '5.0.0') : false;
  }

  // Manual problem suppression was introduced in Zabbix 6.2
  supportsProblemSuppression() {
    return this.version ? semver.gte(this.version, '6.2.0') : false;
  }

  ////////////////////////////////
  // Zabbix API method wrappers //
  ////////////////////////////////

  acknowledgeEvent(
    eventid: string,
    message: string,
    action?: number,
    severity?: number,
    suppress_until?: number,
    cause_eventid?: string
  ) {
    if (!action) {
      action = semver.gte(this.version, '4.0.0') ? ZBX_ACK_ACTION_ADD_MESSAGE : ZBX_ACK_ACTION_NONE;
    }

    const params: any = {
      eventids: eventid,
      message: message,
      action: action,
    };

    if (severity !== undefined) {
      params.severity = severity;
    }

    // Required when action contains the "suppress event" flag; 0 means suppress indefinitely
    if (suppress_until !== undefined) {
      params.suppress_until = suppress_until;
    }

    // Required when action contains the "change event rank to symptom" flag
    if (cause_eventid !== undefined) {
      params.cause_eventid = cause_eventid;
    }

    return this.request('event.acknowledge', params);
  }

  getGroups() {
    const params = {
      output: ['name', 'groupid'],
      sortfield: 'name',
      [getParamsKeyByVersion('with_hosts', this.version, 'hostgroup.get')]: true,
    };

    return this.request('hostgroup.get', params);
  }

  async getHosts(
    groupids: string[],
    getHostTags?: boolean,
    hostTagFilters?: HostTagFilter[],
    evalType?: ZabbixTagEvalType
  ): Promise<any[]> {
    const params: any = {
      output: ['hostid', 'name', 'host'],
      sortfield: 'name',
    };
    if (groupids) {
      params.groupids = groupids;
    }

    // ensure only non empty tag keys are being sent
    const activeFilters = hostTagFilters?.filter((tagFilter) => tagFilter.tag !== '') ?? [];
    const wantsTags = getHostTags || activeFilters.length > 0;

    if (wantsTags) {
      // Await the version rather than reading this.version, which initVersion() sets asynchronously:
      // losing that race would build the wrong params and CachingProxy would then cache the result.
      await this.initVersion();
    }
    // host.get gained selectInheritedTags and the inheritedTags filter flag in Zabbix 5.0.
    const supportsInheritedTags = wantsTags && semver.gte(this.version, '5.0.0');

    if (getHostTags) {
      params.selectTags = 'extend';
      if (supportsInheritedTags) {
        // Also return tags inherited from linked templates; merged into `tags` below.
        params.selectInheritedTags = 'extend';
      }
    }

    if (activeFilters.length > 0) {
      params.evaltype = evalType === ZabbixTagEvalType.Or || evalType === ZabbixTagEvalType.AndOr ? +evalType : 0;
      // convert operator to number since that is the expected type in Zabbix.
      params.tags = activeFilters.map((tagFilter) => ({ ...tagFilter, operator: +tagFilter.operator }));
      if (supportsInheritedTags) {
        // Apply the `tags` filter to template-inherited tags as well as direct host tags. Matching
        // (operators, And/Or grouping, negation, case folding) stays on the server this way.
        params.inheritedTags = true;
      }
    }

    const hosts: any[] = await this.request('host.get', params);
    if (!params.selectInheritedTags || !Array.isArray(hosts)) {
      return hosts;
    }
    // Merge inheritedTags into tags so downstream code (autocomplete, processHostTags) sees a single
    // combined list. De-dupe on tag+value.
    return hosts.map((h) => {
      const direct = Array.isArray(h?.tags) ? h.tags : [];
      const inherited = Array.isArray(h?.inheritedTags) ? h.inheritedTags : [];
      const combined: any[] = [];
      const seen = new Set<string>();
      for (const t of [...direct, ...inherited]) {
        const key = (t?.tag ?? '') + '\t' + (t?.value ?? '');
        if (!seen.has(key)) {
          seen.add(key);
          combined.push(t);
        }
      }
      const { inheritedTags: _omit, ...rest } = h;
      return { ...rest, tags: combined };
    });
  }

  /**
   * Get host interfaces for the given hosts. Minimal output — used to resolve
   * host IP addresses for the Problems panel.
   */
  getHostInterfaces(hostids: string[]): Promise<any[]> {
    const params = {
      output: ['hostid'],
      hostids,
      selectInterfaces: ['ip', 'useip'],
    };
    return this.request('host.get', params);
  }

  getHostInventory(hostids: string[], fields: string[]): Promise<any[]> {
    const params = {
      output: ['hostid', 'name'],
      hostids,
      selectInventory: fields,
      sortfield: 'name',
    };
    return this.request('host.get', params);
  }

  async getApps(hostids): Promise<any[]> {
    if (this.isZabbix54OrHigher()) {
      return [];
    }

    const params = {
      output: 'extend',
      hostids: hostids,
    };

    return this.request('application.get', params);
  }

  /**
   * Get Zabbix items
   * @param  {[type]} hostids  host ids
   * @param  {[type]} appids   application ids
   * @param  {String} itemtype 'num' or 'text'
   * @param  {Object} options  nameSearch: return only items whose name contains one of these
   *                           substrings (or an unexpanded macro); selectTags: false to skip item tags
   * @return {[type]}          array of items
   */
  getItems(hostids, appids, itemtype, itemTagFilter?: string, options: GetItemsOptions = {}): Promise<any[]> {
    const params: any = {
      output: ['itemid', 'name', 'key_', 'value_type', 'hostid', 'status', 'state', 'units', 'valuemapid', 'delay'],
      sortfield: 'name',
      webitems: true,
      filter: {},
      selectHosts: ['hostid', 'name', 'host'],
    };
    if (hostids) {
      params.hostids = hostids;
    }
    if (appids) {
      params.applicationids = appids;
    }
    if (itemtype === 'num') {
      // Return only numeric metrics
      params.filter.value_type = [0, 3];
    }
    if (itemtype === 'text') {
      // Return only text metrics
      params.filter.value_type = [1, 2, 4];
    }
    if (itemtype === 'log') {
      // Return only log items
      params.filter.value_type = [2];
    }

    if (options.nameSearch?.length) {
      // Macros ($1, {$MACRO}) are expanded client-side and may resolve to the searched text, keep them too
      params.search = { name: [...options.nameSearch, '$'] };
      params.searchByAny = true;
    }

    if (this.isZabbix54OrHigher()) {
      if (options.selectTags !== false) {
        params.selectTags = 'extend';
      }
      if (itemTagFilter) {
        const allTags = itemTagFilter.split(',');
        let tagsParam = [];
        for (let i = 0; i < allTags.length; i++) {
          const tag = parseItemTag(allTags[i]);
          tagsParam.push({ tag: tag.tag, value: tag.value, operator: '1' });
        }
        params.tags = tagsParam;
        // Use OR eval type
        params.evaltype = 2;
      }
    }

    return this.request('item.get', params).then(sortItemsByNameTieBreak).then(utils.expandItems);
  }

  getItemsByIDs(itemids) {
    const params: any = {
      itemids: itemids,
      output: ['itemid', 'name', 'key_', 'value_type', 'hostid', 'status', 'state', 'units', 'valuemapid', 'delay'],
      webitems: true,
      selectHosts: ['hostid', 'name'],
    };

    if (this.isZabbix54OrHigher()) {
      params.selectTags = 'extend';
    }

    return this.request('item.get', params).then((items) => utils.expandItems(items));
  }

  getMacros(hostids) {
    const params = {
      output: 'extend',
      hostids: hostids,
    };

    return this.request('usermacro.get', params);
  }

  /** Hosts or templates with the templates linked to them, to resolve user macros through inheritance. */
  getParentTemplates(
    hostids: string[]
  ): Promise<Array<{ hostid: string; parentTemplates?: Array<{ templateid: string }> }>> {
    return this.request('host.get', {
      output: ['hostid'],
      hostids,
      templated_hosts: true,
      selectParentTemplates: ['templateid'],
    });
  }

  getUserMacros(hostmacroids) {
    const params = {
      output: 'extend',
      hostmacroids: hostmacroids,
      selectHosts: ['hostid', 'name'],
    };
    return this.request('usermacro.get', params);
  }

  getGlobalMacros() {
    const params = {
      output: 'extend',
      globalmacro: true,
    };

    return this.request('usermacro.get', params);
  }

  getLastValue(itemid) {
    const params = {
      output: ['lastvalue'],
      itemids: itemid,
    };
    return this.request('item.get', params).then((items) => (items.length ? items[0].lastvalue : null));
  }

  /**
   * Perform history query from Zabbix API
   *
   * @param  {Array}  items       Array of Zabbix item objects
   * @param  {Number} timeFrom   Time in seconds
   * @param  {Number} timeTill   Time in seconds
   * @return {Array}  Array of Zabbix history objects
   */
  getHistory(items, timeFrom, timeTill, limit?, sortOrder?: 'ASC' | 'DESC', valueSearch?: string[]) {
    // Group items by value type and perform request for each value type
    const grouped_items = _.groupBy(items, 'value_type');
    const promises = _.map(grouped_items, (items, value_type) => {
      const itemids = _.map(items, 'itemid');
      const params: any = {
        output: 'extend',
        history: value_type,
        itemids: itemids,
        sortfield: 'clock',
        // DESC is used with a limit to get the most recent entries (log queries)
        sortorder: sortOrder || 'ASC',
        time_from: timeFrom,
      };

      // Relative queries (e.g. last hour) don't include an end time
      if (timeTill) {
        params.time_till = timeTill;
      }

      // Optional hard cap on rows returned, to protect the Zabbix frontend/DB
      // from unbounded result sets (issue #2427).
      if (limit) {
        params.limit = limit;
      }

      // Case-insensitive substring match on the value, any of the given texts
      if (valueSearch?.length) {
        params.search = { value: valueSearch };
        if (valueSearch.length > 1) {
          params.searchByAny = true;
        }
      }

      return this.request('history.get', params);
    });

    return Promise.all(promises).then(_.flatten);
  }

  /**
   * Query OTEL/APM log records from Zabbix 8.0+ (apmlog.get).
   * Timestamps in returned records are unix nanoseconds; time_from/time_till are unix seconds.
   */
  getAPMLogs(params: any): Promise<any[]> {
    return this.request('apmlog.get', params);
  }

  /**
   * Perform trends query from Zabbix API
   * Use trends api extension from ZBXNEXT-1193 patch.
   *
   * @param  {Array}  items       Array of Zabbix item objects
   * @param  {Number} time_from   Time in seconds
   * @param  {Number} time_till   Time in seconds
   * @return {Array}  Array of Zabbix trend objects
   */
  getTrend_ZBXNEXT1193(items, timeFrom, timeTill) {
    if (!items?.length) {
      return Promise.resolve([]);
    }

    // trend.get takes no `trend`, `sortfield` or `sortorder` parameters and Zabbix 8.0 rejects them.
    // The API resolves the trend table from each item's value type, and the caller sorts the points.
    const params: any = {
      output: 'extend',
      itemids: _.map(items, 'itemid'),
      time_from: timeFrom,
    };

    // Relative queries (e.g. last hour) don't include an end time
    if (timeTill) {
      params.time_till = timeTill;
    }

    return this.request('trend.get', params);
  }

  getITService(serviceids?: any[]) {
    const params = {
      output: 'extend',
      serviceids: serviceids,
    };
    return this.request('service.get', params);
  }

  // Returns services. Non-cached method (for getting actual service status).
  getServices(serviceids?: any[]) {
    const params = {
      output: 'extend',
      serviceids: serviceids,
    };
    return this.request('service.get', params);
  }

  getSLAList() {
    const params = {
      output: 'extend',
    };
    return this.request('sla.get', params);
  }

  getSLA(serviceids, timeRange, options, slaInterval: string) {
    if (!slaInterval) {
      // use default as auto
      slaInterval = 'auto';
    }
    const [timeFrom, timeTo] = timeRange;
    let intervals = [{ from: timeFrom, to: timeTo }];
    if (slaInterval === 'auto') {
      const interval = getSLAInterval(options.intervalMs);
      intervals = buildSLAIntervals(timeRange, interval);
    } else if (slaInterval !== 'none') {
      const interval = utils.parseInterval(slaInterval) / 1000;
      intervals = buildSLAIntervals(timeRange, interval);
    }

    const params: any = {
      serviceids,
      intervals,
    };

    return this.request('service.getsla', params);
  }

  async getSLA60(serviceids, timeRange, options, slaInterval: string) {
    if (!slaInterval) {
      slaInterval = 'auto';
    }
    const [timeFrom, timeTo] = timeRange;
    let intervals = [{ from: timeFrom, to: timeTo }];
    if (slaInterval === 'auto') {
      const interval = getSLAInterval(options.intervalMs);
      intervals = buildSLAIntervals(timeRange, interval);
    } else if (slaInterval !== 'none') {
      const interval = utils.parseInterval(slaInterval) / 1000;
      intervals = buildSLAIntervals(timeRange, interval);
    }

    const params: any = {
      output: 'extend',
      serviceids,
    };

    const slaObjects = await this.request('sla.get', params);
    if (slaObjects.length === 0) {
      return {};
    }
    const sla = slaObjects[0];

    // const periods = intervals.map(interval => ({
    //   period_from: interval.from,
    //   period_to: interval.to,
    // }));
    const sliParams: any = {
      slaid: sla.slaid,
      serviceids,
      period_from: timeFrom,
      period_to: timeTo,
      periods: Math.min(intervals.length, 100),
    };

    const sliResponse = await this.request('sla.getsli', sliParams);
    if (sliResponse.length === 0) {
      return {};
    }

    const slaLikeResponse: any = {};
    sliResponse.serviceids.forEach((serviceid) => {
      slaLikeResponse[serviceid] = {
        sla: [],
      };
    });
    sliResponse.sli.forEach((sliItem, i) => {
      sliItem.forEach((sli, j) => {
        slaLikeResponse[sliResponse.serviceids[j]].sla.push({
          downtimeTime: sli.downtime,
          okTime: sli.uptime,
          sla: sli.sli,
          from: sliResponse.periods[i].period_from,
          to: sliResponse.periods[i].period_to,
        });
      });
    });
    return slaLikeResponse;
  }

  async getSLI(slaid, serviceids, timeRange, options, slaInterval: string) {
    const [timeFrom, timeTo] = timeRange;
    let intervals = [{ from: timeFrom, to: timeTo }];
    if (slaInterval === 'auto') {
      const interval = getSLAInterval(options.intervalMs);
      intervals = buildSLAIntervals(timeRange, interval);
    } else if (slaInterval !== 'none') {
      const interval = utils.parseInterval(slaInterval) / 1000;
      intervals = buildSLAIntervals(timeRange, interval);
    }

    const sliParams: any = {
      slaid,
      serviceids,
      period_from: timeFrom,
      period_to: timeTo,
      periods: Math.min(intervals.length, 100),
    };

    const sliResponse = await this.request('sla.getsli', sliParams);
    return sliResponse;
  }

  getProblems(groupids, hostids, applicationids, supportsApplications, options): Promise<ZBXProblem[]> {
    const { timeFrom, timeTo, recent, severities, limit, acknowledged, tags, evaltype, problemName, symptom } = options;

    const params: any = {
      output: 'extend',
      selectAcknowledges: 'extend',
      selectSuppressionData: 'extend',
      selectTags: 'extend',
      source: '0',
      object: '0',
      sortfield: ['eventid'],
      sortorder: 'DESC',
      evaltype: '0',
      // preservekeys: '1',
      groupids,
      hostids,
      recent,
    };

    if (severities) {
      params.severities = severities;
    }

    if (acknowledged !== undefined) {
      params.acknowledged = acknowledged;
    }

    if (tags) {
      params.tags = tags;
    }

    if (evaltype) {
      params.evaltype = evaltype;
    }

    if (limit) {
      params.limit = limit;
    }

    if (timeFrom || timeTo) {
      params.time_from = timeFrom;
      params.time_till = timeTo;
    }

    if (supportsApplications) {
      params.applicationids = applicationids;
    }

    // Push the problem-name filter to the Zabbix API so it filters at the source
    // instead of the plugin fetching every problem and filtering client-side.
    const nameSearch = utils.buildProblemNameSearchParams(problemName);
    if (nameSearch.search) {
      params.search = nameSearch.search;
      if (nameSearch.searchWildcardsEnabled) {
        params.searchWildcardsEnabled = true;
      }
      if (nameSearch.searchByAny) {
        params.searchByAny = true;
      }
    }

    if (this.supportsCauseSymptomProblems() && symptom !== undefined && symptom !== null) {
      params.symptom = symptom;
    }

    return this.request('problem.get', params).then(utils.mustArray);
  }

  /**
   * `expandComment` asks Zabbix to expand macros in the trigger comment, which the
   * Problems panel renders as "Description". Pass false only when the caller expands
   * those macros itself per problem, because that needs the raw template.
   *
   * The parameter must be omitted rather than sent as false. Zabbix treats the key
   * as present-means-true and expands the comment even when the value is false.
   */
  async getTriggersByIds(triggerids: string[], expandComment = true) {
    const params = {
      output: 'extend',
      triggerids: triggerids,
      expandDescription: true,
      expandData: true,
      ...(expandComment ? { expandComment: true } : {}),
      expandExpression: true,
      monitored: true,
      skipDependent: true,
      [getParamsKeyByVersion('selectHostGroups', this.version, 'trigger.get')]: ['name', 'groupid'],
      selectHosts: ['hostid', 'name', 'host', 'maintenance_status', 'description'],
      selectItems: ['itemid', 'name', 'key_', 'lastvalue', 'value_type'],
      // selectLastEvent: 'extend',
      // selectTags: 'extend',
      preservekeys: '1',
    };

    // Before version 7.0.0 proxy_hostid was used, after - proxyid
    if (semver.lt(this.version, '7.0.0')) {
      params.selectHosts.push('proxy_hostid');
    } else {
      params.selectHosts.push('proxyid');
    }

    const triggers = await this.request('trigger.get', params);
    // When version is 7.0.0 or higher, groups are returned as hostgroups
    if (semver.gte(this.version, '7.0.0')) {
      Object.keys(triggers).forEach((trigger) => {
        triggers[trigger].groups = triggers[trigger].hostgroups;
      });
    }
    return triggers;
  }

  async getTriggers(groupids, hostids, applicationids, options) {
    const { showTriggers, maintenance, timeFrom, timeTo } = options;

    const params: any = {
      output: 'extend',
      groupids: groupids,
      hostids: hostids,
      applicationids: applicationids,
      expandDescription: true,
      expandData: true,
      expandComment: true,
      monitored: true,
      skipDependent: true,
      //only_true: true,
      filter: {
        value: 1,
      },
      [getParamsKeyByVersion('selectHostGroups', this.version, 'trigger.get')]: ['groupid', 'name'],
      selectHosts: ['hostid', 'name', 'host', 'maintenance_status'],
      selectItems: ['itemid', 'name', 'key_', 'lastvalue', 'value_type'],
      selectLastEvent: 'extend',
      selectTags: 'extend',
    };

    // Before version 7.0.0 proxy_hostid was used, after - proxyid
    if (semver.lt(this.version, '7.0.0')) {
      params.selectHosts.push('proxy_hostid');
    } else {
      params.selectHosts.push('proxyid');
    }

    if (showTriggers === ShowProblemTypes.Problems) {
      params.filter.value = 1;
    } else if (showTriggers === ShowProblemTypes.Recent || showTriggers === ShowProblemTypes.History) {
      params.filter.value = [0, 1];
    }

    if (maintenance) {
      params.maintenance = true;
    }

    if (timeFrom || timeTo) {
      params.lastChangeSince = timeFrom;
      params.lastChangeTill = timeTo;
    }

    const triggers = await this.request('trigger.get', params);
    // When version is 7.0.0 or higher, groups are returned as hostgroups
    if (semver.gte(this.version, '7.0.0')) {
      triggers.forEach((trigger) => {
        trigger.groups = trigger.hostgroups;
      });
    }
    return triggers;
  }

  getEvents(objectids, timeFrom, timeTo, showEvents, limit) {
    const params: any = {
      output: 'extend',
      time_from: timeFrom,
      time_till: timeTo,
      objectids: objectids,
      selectHosts: 'extend',
      [getParamsKeyByVersion('selectAcknowledges', this.version, 'event.get')]: 'extend',
      value: showEvents,
    };

    if (limit) {
      params.limit = limit;
      params.sortfield = 'clock';
      params.sortorder = 'DESC';
    }

    return this.request('event.get', params).then(utils.mustArray);
  }

  getEventsHistory(groupids, hostids, applicationids, options) {
    const { timeFrom, timeTo, severities, limit, value, tags, evaltype, problemName, symptom } = options;

    const params: any = {
      output: 'extend',
      time_from: timeFrom,
      time_till: timeTo,
      value: '1',
      source: '0',
      object: '0',
      evaltype: '0',
      sortfield: ['eventid'],
      sortorder: 'DESC',
      selectTags: 'extend',
      [getParamsKeyByVersion('selectAcknowledges', this.version, 'event.get')]: 'extend',
      // userid (who suppressed the problem manually) exists since Zabbix 6.2
      selectSuppressionData: this.supportsProblemSuppression()
        ? ['maintenanceid', 'userid', 'suppress_until']
        : ['maintenanceid', 'suppress_until'],
      groupids,
      hostids,
      applicationids,
    };

    if (limit) {
      params.limit = limit;
    }

    if (severities) {
      params.severities = severities;
    }

    if (value) {
      params.value = value;
    }

    if (tags) {
      params.tags = tags;
    }

    if (evaltype) {
      params.evaltype = evaltype;
    }

    // Push the problem-name filter to the Zabbix API (see getProblems).
    const nameSearch = utils.buildProblemNameSearchParams(problemName);
    if (nameSearch.search) {
      params.search = nameSearch.search;
      if (nameSearch.searchWildcardsEnabled) {
        params.searchWildcardsEnabled = true;
      }
      if (nameSearch.searchByAny) {
        params.searchByAny = true;
      }
    }

    if (this.supportsCauseSymptomProblems() && symptom !== undefined && symptom !== null) {
      params.symptom = symptom;
    }

    return this.request('event.get', params).then(utils.mustArray);
  }

  getExtendedEventData(eventids) {
    const params = {
      output: 'extend',
      eventids: eventids,
      preservekeys: true,
      selectTags: 'extend',
      [getParamsKeyByVersion('selectAcknowledges', this.version, 'event.get')]: 'extend',
      sortfield: 'clock',
      sortorder: 'DESC',
    };

    return this.request('event.get', params);
  }

  /** Triggers whose expression references any of the given items, with those items. */
  getItemTriggers(itemids: string[]) {
    const params = {
      output: ['triggerid', 'description', 'priority'],
      itemids,
      expandDescription: true,
      selectHosts: ['name'],
      selectItems: ['itemid'],
    };

    return this.request('trigger.get', params).then(utils.mustArray);
  }

  /**
   * Problem and recovery events of the given triggers inside the time range, newest
   * first, in one call: recoveries give the end of each problem's region.
   */
  getTriggerEvents(triggerids: string[], timeFrom: number, timeTo: number, limit?: number) {
    const params: any = {
      output: ['eventid', 'objectid', 'clock', 'value', 'name', 'severity', 'r_eventid', 'acknowledged'],
      source: '0',
      object: '0',
      value: ['0', '1'],
      objectids: triggerids,
      time_from: timeFrom,
      time_till: timeTo,
      selectTags: 'extend',
      sortfield: ['clock', 'eventid'],
      sortorder: 'DESC',
    };
    if (limit) {
      params.limit = limit;
    }

    return this.request('event.get', params).then(utils.mustArray);
  }

  getEventAlerts(eventids) {
    const params = {
      eventids: eventids,
      output: ['alertid', 'eventid', 'message', 'clock', 'error'],
      selectUsers: 'extend',
    };

    return this.request('alert.get', params);
  }

  getAcknowledges(eventids) {
    const params = {
      output: 'extend',
      eventids: eventids,
      preservekeys: true,
      sortfield: 'clock',
      sortorder: 'DESC',
      [getParamsKeyByVersion('selectAcknowledges', this.version, 'event.get')]: 'extend',
    };

    return this.request('event.get', params).then((events) => {
      return _.filter(events, (event) => event.acknowledges.length);
    });
  }

  getAlerts(itemids, timeFrom, timeTo) {
    const params: any = {
      output: 'extend',
      itemids: itemids,
      expandDescription: true,
      expandData: true,
      expandComment: true,
      monitored: true,
      skipDependent: true,
      //only_true: true,
      // filter: {
      //   value: 1
      // },
      selectLastEvent: 'extend',
    };

    if (timeFrom || timeTo) {
      params.lastChangeSince = timeFrom;
      params.lastChangeTill = timeTo;
    }

    return this.request('trigger.get', params);
  }

  async getHostAlerts(hostids, applicationids, options): Promise<ZBXTrigger[]> {
    const { minSeverity, acknowledged, tags, count, timeFrom, timeTo } = options;
    const params: any = {
      output: 'extend',
      hostids: hostids,
      min_severity: minSeverity,
      filter: { value: 1 },
      expandDescription: true,
      expandData: true,
      expandComment: true,
      monitored: true,
      skipDependent: true,
      selectLastEvent: 'extend',
      [getParamsKeyByVersion('selectHostGroups', this.version, 'trigger.get')]: 'extend',
      selectHosts: ['hostid', 'host', 'name'],
    };

    if (count && acknowledged !== 1) {
      params.countOutput = true;
      if (acknowledged === 0) {
        params.withLastEventUnacknowledged = true;
      }
    }

    if (applicationids && applicationids.length) {
      params.applicationids = applicationids;
    }

    if (timeFrom || timeTo) {
      params.lastChangeSince = timeFrom;
      params.lastChangeTill = timeTo;
    }

    if (tags) {
      params.tags = tags;
      params.evaltype = 0;
    }

    let triggers = await this.request('trigger.get', params);
    if (!count || acknowledged === 1) {
      triggers = filterTriggersByAcknowledge(triggers, acknowledged);
      if (count) {
        triggers = triggers.length;
      }
      // When version is 7.0.0 or higher, groups are returned as hostgroups
      if (semver.gte(this.version, '7.0.0') && !count) {
        triggers.forEach((trigger) => {
          trigger.groups = trigger.hostgroups;
        });
      }
    }

    return triggers;
  }

  getHostICAlerts(hostids, applicationids, itemids, options) {
    const { minSeverity, acknowledged, count, timeFrom, timeTo } = options;
    const params: any = {
      output: 'extend',
      hostids: hostids,
      min_severity: minSeverity,
      filter: { value: 1 },
      expandDescription: true,
      expandData: true,
      expandComment: true,
      monitored: true,
      skipDependent: true,
      selectLastEvent: 'extend',
      [getParamsKeyByVersion('selectHostGroups', this.version, 'trigger.get')]: 'extend',
      selectHosts: ['host', 'name'],
      selectItems: ['name', 'key_'],
    };

    if (count && acknowledged !== 1) {
      params.countOutput = true;
      if (acknowledged === 0) {
        params.withLastEventUnacknowledged = true;
      }
    }

    if (applicationids && applicationids.length) {
      params.applicationids = applicationids;
    }

    if (itemids && itemids.length) {
      params.itemids = itemids;
    }

    if (timeFrom || timeTo) {
      params.lastChangeSince = timeFrom;
      params.lastChangeTill = timeTo;
    }

    return this.request('trigger.get', params).then((triggers) => {
      if (!count || acknowledged === 1) {
        triggers = filterTriggersByAcknowledge(triggers, acknowledged);
        if (count) {
          triggers = triggers.length;
        }
        // When version is 7.0.0 or higher, groups are returned as hostgroups
        if (semver.gte(this.version, '7.0.0') && !count) {
          triggers.forEach((trigger) => {
            trigger.groups = trigger.hostgroups;
          });
        }
      }
      return triggers;
    });
  }

  getHostPCAlerts(hostids, applicationids, triggerids, options) {
    const { minSeverity, acknowledged, count, timeFrom, timeTo } = options;
    const params: any = {
      output: 'extend',
      hostids: hostids,
      triggerids: triggerids,
      min_severity: minSeverity,
      filter: { value: 1 },
      expandDescription: true,
      expandData: true,
      expandComment: true,
      monitored: true,
      skipDependent: true,
      selectLastEvent: 'extend',
      [getParamsKeyByVersion('selectHostGroups', this.version, 'trigger.get')]: 'extend',
      selectHosts: ['host', 'name'],
      selectItems: ['name', 'key_'],
    };

    if (count && acknowledged !== 0 && acknowledged !== 1) {
      params.countOutput = true;
    }

    if (applicationids && applicationids.length) {
      params.applicationids = applicationids;
    }

    if (timeFrom || timeTo) {
      params.lastChangeSince = timeFrom;
      params.lastChangeTill = timeTo;
    }

    return this.request('trigger.get', params).then((triggers) => {
      if (!count || acknowledged === 0 || acknowledged === 1) {
        triggers = filterTriggersByAcknowledge(triggers, acknowledged);
        if (count) {
          triggers = triggers.length;
        }
        // When version is 7.0.0 or higher, groups are returned as hostgroups
        if (semver.gte(this.version, '7.0.0') && !count) {
          triggers.forEach((trigger) => {
            trigger.groups = trigger.hostgroups;
          });
        }
      }
      return triggers;
    });
  }

  async getProxies() {
    // The params depend on the version, which initVersion() sets asynchronously (see getHosts)
    await this.initVersion();
    const params = {
      output: ['proxyid'],
    };
    // Before version 7.0.0 host was used, after - name
    if (semver.lt(this.version, '7.0.0')) {
      params.output.push('host');
    } else {
      params.output.push('name');
    }

    return this.request('proxy.get', params);
  }

  getScripts(hostids: string[], options?: any): Promise<ZBXScript[]> {
    const params: any = {
      output: 'extend',
      hostids,
    };

    return this.request('script.get', params).then(utils.mustArray);
  }

  executeScript(scriptid: string, hostid?: string, eventid?: string): Promise<APIExecuteScriptResponse> {
    const params: { scriptid: string; hostid?: string; eventid?: string } = { scriptid };
    if (hostid) {
      params.hostid = hostid;
    }
    if (eventid) {
      params.eventid = eventid;
    }

    return this.request('script.execute', params);
  }

  getValueMappings() {
    const params = {
      output: 'extend',
      selectMappings: 'extend',
    };

    return this.request('valuemap.get', params);
  }

  getUsers() {
    const params = {
      output: ['userid', 'username', 'name', 'surname'],
    };

    return this.request('user.get', params);
  }
}

function filterTriggersByAcknowledge(triggers, acknowledged) {
  if (acknowledged === 0) {
    return _.filter(triggers, (trigger) => trigger.lastEvent.acknowledged === '0');
  } else if (acknowledged === 1) {
    return _.filter(triggers, (trigger) => trigger.lastEvent.acknowledged === '1');
  } else {
    return triggers;
  }
}

function getSLAInterval(intervalMs) {
  // Too many intervals may cause significant load on the database, so decrease number of resulting points
  const resolutionRatio = 100;
  const interval = rangeUtil.roundInterval(intervalMs * resolutionRatio) / 1000;
  return Math.max(interval, MIN_SLA_INTERVAL);
}

function buildSLAIntervals(timeRange, interval) {
  let [timeFrom, timeTo] = timeRange;
  const intervals = [];

  // Align time range with calculated interval
  timeFrom = Math.floor(timeFrom / interval) * interval;
  timeTo = Math.ceil(timeTo / interval) * interval;

  for (let i = timeFrom; i <= timeTo - interval; i += interval) {
    intervals.push({
      from: i,
      to: i + interval,
    });
  }

  return intervals;
}

// Define zabbix API exception type
export class ZabbixAPIError {
  code: number;
  name: string;
  data: string;
  message: string;

  constructor(error: JSONRPCError) {
    this.code = error.code || null;
    this.name = error.message || '';
    this.data = error.data || '';
    this.message = 'Zabbix API Error: ' + this.name + ' ' + this.data;
  }

  toString() {
    return this.name + ' ' + this.data;
  }
}

function getParamsKeyByVersion(
  key: 'selectAcknowledges' | 'with_hosts' | 'selectHostGroups',
  version: string,
  event_name?: zabbixMethodName
): string {
  if (!version) {
    console.log(`Version not detected`, 'key', key, 'event_name', event_name);
    version = '0.0.0';
  }
  switch (key) {
    case 'selectHostGroups':
      return semver.gte(version, '7.0.0') ? 'selectHostGroups' : 'selectGroups';
    case 'selectAcknowledges':
      return semver.gte(version, '7.0.0') ? 'selectAcknowledges' : 'select_acknowledges';
    case 'with_hosts':
      return semver.gte(version, '6.2.0') ? 'with_hosts' : 'real_hosts';
    default:
      return '';
  }
}

/**
 * Compares Zabbix object IDs (decimal strings) numerically.
 */
function compareIDs(a: string, b: string): number {
  const idA = String(a ?? '');
  const idB = String(b ?? '');
  if (idA.length !== idB.length) {
    return idA.length - idB.length;
  }
  return idA < idB ? -1 : idA > idB ? 1 : 0;
}

/**
 * Makes the order of items that share a name deterministic.
 * The items are expected to be sorted by name already (item.get with sortfield "name"), and that order is kept
 * as is, so the name collation stays the one of the Zabbix database. Zabbix before 8.0 returned items with equal
 * names in itemid order, but Zabbix 8.0 returns them in arbitrary order, so each run of equal names is ordered
 * by host name, then by itemid.
 */
export function sortItemsByNameTieBreak<T extends { itemid: string; name: string; hosts?: Array<{ name: string }> }>(
  items: T[]
): T[] {
  if (!Array.isArray(items)) {
    return items;
  }
  const compare = (a: T, b: T) => {
    const hostA = a.hosts?.[0]?.name ?? '';
    const hostB = b.hosts?.[0]?.name ?? '';
    if (hostA !== hostB) {
      return hostA < hostB ? -1 : 1;
    }
    return compareIDs(a.itemid, b.itemid);
  };
  return items
    .reduce<T[][]>((runs, item) => {
      const run = runs.at(-1);
      if (run?.[0].name === item.name) {
        run.push(item);
      } else {
        runs.push([item]);
      }
      return runs;
    }, [])
    .flatMap((run) => run.sort(compare));
}
