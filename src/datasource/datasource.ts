import _ from 'lodash';
import * as utils from './utils';
import * as migrations from './migrations';
import * as metricFunctions from './metricFunctions';
import * as c from './constants';
import responseHandler from './responseHandler';
import problemsHandler from './problemsHandler';
import { Zabbix } from './zabbix/zabbix';
import { ZabbixAPIError } from './zabbix/connectors/zabbix_api/zabbixAPIConnector';
import { LegacyVariableQuery, ProblemDTO, VariableQuery, VariableQueryTypes } from './types';
import {
  HostTagFilter,
  ItemTagFilter,
  ProblemTagFilter,
  ZabbixMetricsQuery,
  ZabbixTagEvalType,
  ShowProblemTypes,
} from './types/query';
import { HostTagOperatorValue, TagOperatorValue } from './components/QueryEditor/types';
import { SeverityOverride, ZabbixDSOptions } from './types/config';
import {
  buildProblemAnnotationsFrame,
  canDrawAnnotations,
  collectItemIdsByRefId,
  isProblemAnnotationsTarget,
  PROBLEM_ANNOTATIONS_LIMIT,
  PROBLEM_ANNOTATIONS_WAIT_MS,
  ProblemAnnotationEvent,
  ProblemAnnotationTrigger,
  recoveryClocksFrom,
  selectProblemEvents,
  selectTriggers,
  triggersOfItems,
} from './problemAnnotations';
import {
  BackendSrvRequest,
  config,
  getTemplateSrv,
  HealthCheckError,
  DataSourceWithBackend,
  TemplateSrv,
} from '@grafana/runtime';
import {
  DataFrame,
  dataFrameFromJSON,
  DataQueryRequest,
  DataQueryResponse,
  DataSourceInstanceSettings,
  dateMath,
  FieldType,
  isDataFrame,
  OrgRole,
  ScopedVars,
  toDataFrame,
  LoadingState,
} from '@grafana/data';
import { AnnotationQueryEditor } from './components/AnnotationQueryEditor';
import { trackRequest } from './tracking';
import { from, map, merge, Observable, of, share, switchMap, takeUntil, timer } from 'rxjs';
import { getDataSourceInstanceSettings } from '@grafana/plugin-compat/datasources';

export class ZabbixDatasource extends DataSourceWithBackend<ZabbixMetricsQuery, ZabbixDSOptions> {
  trends: boolean;
  trendsFrom: string;
  trendsRange: string;
  disableReadOnlyUsersAck: boolean;
  disableDataAlignment: boolean;
  enableDirectDBConnection: boolean;
  enableDebugLog: boolean;
  problemAnnotationsByDefault: boolean;
  severityOverrides?: SeverityOverride[];
  instanceSettings: DataSourceInstanceSettings<ZabbixDSOptions>;
  zabbix: Zabbix;

  constructor(
    instanceSettings: DataSourceInstanceSettings<ZabbixDSOptions>,
    private readonly templateSrv: TemplateSrv = getTemplateSrv()
  ) {
    super(instanceSettings);

    this.instanceSettings = instanceSettings;
    this.enableDebugLog = config.buildInfo.env === 'development';

    this.annotations = {
      QueryEditor: AnnotationQueryEditor,
      prepareAnnotation: migrations.prepareAnnotation,
    };

    const jsonData = migrations.migrateDSConfig(instanceSettings.jsonData);

    // Use trends instead history since specified time
    this.trends = jsonData.trends;
    this.trendsFrom = jsonData.trendsFrom || '7d';
    this.trendsRange = jsonData.trendsRange || '4d';

    // Set cache update interval
    const ttl = jsonData.cacheTTL || '1h';

    // Other options
    this.disableReadOnlyUsersAck = jsonData.disableReadOnlyUsersAck;
    this.disableDataAlignment = jsonData.disableDataAlignment;
    this.problemAnnotationsByDefault = jsonData.problemAnnotationsByDefault ?? false;
    this.severityOverrides = jsonData.severityOverrides;

    // Direct DB Connection options
    this.enableDirectDBConnection = jsonData.dbConnectionEnable || false;

    this.zabbix = new Zabbix({
      basicAuth: instanceSettings.basicAuth,
      withCredentials: instanceSettings.withCredentials,
      cacheTTL: ttl,
      dbConnectionEnable: this.enableDirectDBConnection,
      dbConnectionDatasourceUID: jsonData.dbConnectionDatasourceUID,
      dbConnectionDatasourceId: jsonData.dbConnectionDatasourceId,
      dbConnectionDatasourceName: jsonData.dbConnectionDatasourceName,
      dbConnectionRetentionPolicy: jsonData.dbConnectionRetentionPolicy,
      resourceClient: this,
    });
  }

  ////////////////////////
  // Datasource methods //
  ////////////////////////
  /**
   * Query panel data. Calls for each panel in dashboard.
   * @param  {Object} request   Contains time range, targets and other info.
   * @return {Object} Grafana metrics object with timeseries data for each target.
   */
  query(request: DataQueryRequest<ZabbixMetricsQuery>): Observable<DataQueryResponse> {
    trackRequest(request);

    // Migrate old targets
    const requestTargets = request.targets
      .map((t) => {
        // Prevent changes of original object
        const target = _.cloneDeep(t);
        return migrations.migrate(target);
      })
      .map(async (target) => {
        let ds = await getDataSourceInstanceSettings(target?.datasource);
        if (ds?.rawRef?.uid) {
          return { ...target, datasource: { ...target?.datasource, uid: ds.rawRef?.uid } };
        }
        return target;
      });

    return from(Promise.all(requestTargets)).pipe(switchMap((targets) => this.queryTargets(request, targets)));
  }

  queryTargets(
    request: DataQueryRequest<ZabbixMetricsQuery>,
    requestTargets: ZabbixMetricsQuery[]
  ): Observable<DataQueryResponse> {
    // Range variables ($__range, $__range_series, etc.) must be in scope before
    // interpolation, otherwise function params reach the backend unexpanded
    const scopedVars = Object.assign({}, request.scopedVars, utils.getRangeScopedVars(request.range));
    const interpolatedTargets = this.interpolateVariablesInQueries(requestTargets, scopedVars);
    const backendResponse = super.query({ ...request, targets: interpolatedTargets.filter(this.isBackendTarget) });
    const dbConnectionResponsePromise = this.dbConnectionQuery({ ...request, targets: interpolatedTargets });
    const frontendResponsePromise = this.frontendQuery({ ...request, targets: interpolatedTargets });
    const annotationResponsePromise = this.annotationRequest({ ...request, targets: interpolatedTargets });
    const applyFEFuncs = (queryResponse: DataQueryResponse) =>
      this.applyFrontendFunctions(queryResponse, {
        ...request,
        targets: interpolatedTargets.filter(this.isBackendTarget),
      });
    // Item ids of the series each query returned, for problem annotations. Read before
    // the wide conversion, which merges several queries' series into one frame.
    let backendItemIds = new Map<string, Set<string>>();

    return backendResponse.pipe(
      map(applyFEFuncs),
      map(responseHandler.convertZabbixUnits),
      map((queryResponse) => {
        backendItemIds = collectItemIdsByRefId(queryResponse.data);
        return queryResponse;
      }),
      map(this.convertToWide),
      switchMap((queryResponse) =>
        from(Promise.all([dbConnectionResponsePromise, frontendResponsePromise, annotationResponsePromise])).pipe(
          switchMap(([dbConnectionRes, frontendRes, annotationRes]) =>
            this.addProblemAnnotations(
              { ...request, targets: interpolatedTargets },
              this.mergeQueries(queryResponse, dbConnectionRes, frontendRes, annotationRes),
              new Map([...backendItemIds, ...collectItemIdsByRefId(dbConnectionRes?.data)])
            )
          )
        )
      )
    );
  }

  /**
   * Emits the response with its problem annotations. When they take longer than
   * PROBLEM_ANNOTATIONS_WAIT_MS, the data is emitted first and Grafana then replaces it
   * with the complete response. The first one is marked as streaming because dashboards
   * don't draw the data of a loading response until the panel has loaded once.
   */
  addProblemAnnotations(
    request: DataQueryRequest<ZabbixMetricsQuery>,
    response: DataQueryResponse,
    itemIdsByRefId: Map<string, Set<string>>
  ): Observable<DataQueryResponse> {
    if (!this.getProblemAnnotationTargets(request).length) {
      return of(response);
    }

    const complete = from(this.queryProblemAnnotations(request, itemIdsByRefId)).pipe(
      map((annotations) => ({ ...response, data: [...response.data, ...annotations.data] })),
      share()
    );
    const dataFirst = timer(PROBLEM_ANNOTATIONS_WAIT_MS).pipe(
      map(() => ({ ...response, state: LoadingState.Streaming })),
      takeUntil(complete)
    );
    return merge(dataFirst, complete);
  }

  getProblemAnnotationTargets(request: DataQueryRequest<ZabbixMetricsQuery>): ZabbixMetricsQuery[] {
    const enabledByDefault = this.problemAnnotationsByDefault && canDrawAnnotations(request.panelPluginId);
    return request.targets.filter((t) => isProblemAnnotationsTarget(t, enabledByDefault));
  }

  async frontendQuery(request: DataQueryRequest<ZabbixMetricsQuery>): Promise<DataQueryResponse> {
    const frontendTargets = request.targets.filter((t) => !(this.isBackendTarget(t) || this.isDBConnectionTarget(t)));
    const oldVersionTargets = frontendTargets
      .filter((target) => (target as any).itservice && !target.itServiceFilter)
      .map((t) => t.refId);
    const promises = _.map(frontendTargets, (target) => {
      // Don't request for hidden targets
      if (target.hide) {
        return [];
      }

      // Add range variables
      request.scopedVars = Object.assign({}, request.scopedVars, utils.getRangeScopedVars(request.range));
      const timeRange = this.buildTimeRange(request, target);

      if (target.queryType === c.MODE_TEXT) {
        // Text query
        // Don't request undefined targets
        if (!target.group || !target.host || !target.item) {
          return [];
        }
        return this.queryTextData(target, timeRange);
      } else if (target.queryType === c.MODE_LOGS) {
        // Logs query
        // Don't request undefined targets
        if (!target.group || !target.host || !target.item) {
          return [];
        }
        return this.queryLogsData(target, timeRange);
      } else if (target.queryType === c.MODE_ITSERVICE) {
        // IT services query
        const isOldVersion = oldVersionTargets.includes(target.refId);
        return this.queryITServiceData(target, timeRange, request, isOldVersion);
      } else if (target.queryType === c.MODE_TRIGGERS) {
        // Triggers query
        return this.queryTriggersData(target, timeRange, request);
      } else if (target.queryType === c.MODE_PROBLEMS) {
        // Problems query
        return this.queryProblems(target, timeRange, request);
      } else if (target.queryType === c.MODE_MACROS) {
        // UserMacro query
        return this.queryUserMacrosData(target);
      } else if (target.queryType === c.MODE_INVENTORY) {
        return this.queryInventoryData(target);
      } else {
        return [];
      }
    });

    // Data for panel (all targets)
    return Promise.all(_.flatten(promises))
      .then(_.flatten)
      .then((data) => {
        if (
          data &&
          data.length > 0 &&
          isDataFrame(data[0]) &&
          !utils.isProblemsDataFrame(data[0]) &&
          !utils.isMacrosDataFrame(data[0]) &&
          !utils.isLogsDataFrame(data[0]) &&
          !utils.nonTimeSeriesDataFrame(data[0])
        ) {
          data = responseHandler.alignFrames(data);
          if (responseHandler.isConvertibleToWide(data)) {
            console.log('Converting response to the wide format');
            data = responseHandler.convertToWide(data);
          }
        }
        return { data };
      });
  }

  async dbConnectionQuery(request: DataQueryRequest<any>): Promise<DataQueryResponse> {
    const targets = request.targets.filter(this.isDBConnectionTarget);

    const queries = _.compact(
      targets.map((target) => {
        // Don't request for hidden targets
        if (target.hide) {
          return [];
        }

        // Add range variables
        request.scopedVars = Object.assign({}, request.scopedVars, utils.getRangeScopedVars(request.range));
        const timeRange = this.buildTimeRange(request, target);
        const useTrends = this.isUseTrends(timeRange, target);

        if (!target.queryType || target.queryType === c.MODE_METRICS) {
          return this.queryNumericData(target, timeRange, useTrends, request);
        } else if (target.queryType === c.MODE_ITEMID) {
          // Item ID query
          if (!target.itemids) {
            return [];
          }
          return this.queryItemIdData(target, timeRange, useTrends, request);
        } else {
          return [];
        }
      })
    );

    const promises: Promise<DataQueryResponse> = Promise.all(queries)
      .then(_.flatten)
      .then((data) => ({ data }));

    return promises;
  }

  buildTimeRange(request, target) {
    let timeFrom = Math.ceil(dateMath.toDateTime(request.range.from, {})?.unix() ?? 0);
    let timeTo = Math.ceil(dateMath.toDateTime(request.range.to, {})?.unix() ?? 0);

    // Apply Time-related functions (timeShift(), etc)
    const timeFunctions = utils.bindFunctionDefs(target.functions, 'Time');
    if (timeFunctions.length) {
      const [time_from, time_to] = utils.sequence(timeFunctions)([timeFrom, timeTo]);
      timeFrom = time_from;
      timeTo = time_to;
    }
    return [timeFrom, timeTo];
  }

  /**
   * Query target data for Metrics
   */
  async queryNumericData(target, timeRange, useTrends, request): Promise<any> {
    const getItemOptions = {
      itemtype: 'num',
      showDisabledItems: target.options.showDisabledItems,
    };

    const items = await this.zabbix.getItemsFromTarget(target, getItemOptions);

    const queryStart = new Date().getTime();
    const result = await this.queryNumericDataForItems(items, target, timeRange, useTrends, request);
    const queryEnd = new Date().getTime();

    if (this.enableDebugLog) {
      console.log(`Datasource::Performance Query Time (${this.name}): ${queryEnd - queryStart}`);
    }

    return this.handleBackendPostProcessingResponse(result, request, target);
  }

  /**
   * Query history for numeric items
   */
  async queryNumericDataForItems(items, target: ZabbixMetricsQuery, timeRange, useTrends, request) {
    let history;
    request.valueType = this.getTrendValueType(target);
    request.consolidateBy = utils.getConsolidateBy(target) || request.valueType;

    if (useTrends) {
      history = await this.zabbix.getTrends(items, timeRange, request);
    } else {
      history = await this.zabbix.getHistoryTS(items, timeRange, request);
    }

    const range = {
      from: timeRange[0],
      to: timeRange[1],
    };
    return await this.invokeDataProcessingQuery(history, target, range);
  }

  async invokeDataProcessingQuery(timeSeriesData, query, timeRange) {
    // Request backend for data processing
    const body = {
      series: timeSeriesData,
      query,
      timeRange,
    };
    const requestOptions: Partial<BackendSrvRequest> = {
      headers: {
        'Content-Type': 'application/json',
      },
      hideFromInspector: false,
    };

    // postResource resolves with the response body, same as the former `response.data`
    return await this.postResource('db-connection-post', body, requestOptions);
  }

  handleBackendPostProcessingResponse(response, request, target) {
    const frames = [];
    for (const frameJSON of response) {
      const frame = dataFrameFromJSON(frameJSON);
      frame.refId = target.refId;
      frames.push(frame);
    }

    const resp = { data: frames };
    this.sortByRefId(resp);
    this.applyFrontendFunctions(resp, request);
    if (responseHandler.isConvertibleToWide(resp.data)) {
      console.log('Converting response to the wide format');
      resp.data = responseHandler.convertToWide(resp.data);
    }

    return resp.data;
  }

  getTrendValueType(target) {
    // Find trendValue() function and get specified trend value
    const trendFunctions = _.map(metricFunctions.getCategories()['Trends'], 'name');
    const trendValueFunc = _.find(target.functions, (func) => {
      return _.includes(trendFunctions, func.def.name);
    });
    return trendValueFunc ? trendValueFunc.params[0] : 'avg';
  }

  sortByRefId(response: DataQueryResponse) {
    response.data.sort((a, b) => {
      if (a.refId < b.refId) {
        return -1;
      } else if (a.refId > b.refId) {
        return 1;
      }
      return 0;
    });
  }

  applyFrontendFunctions(response: DataQueryResponse, request: DataQueryRequest<any>) {
    for (let i = 0; i < response.data.length; i++) {
      const frame: DataFrame = response.data[i];
      const target = utils.getRequestTarget(request, frame.refId);

      // A frame may carry a refId that doesn't map to any request target, e.g. the per-metric
      // sparkline frames emitted by the Multi-Metric table use the column name as their refId so
      // that "Time series to table" produces a Trend column per metric. Such frames have no alias
      // functions to apply; skip them instead of dereferencing a null target.
      if (!target) {
        continue;
      }

      // Apply alias functions
      const aliasFunctions = utils.bindFunctionDefs(target.functions, 'Alias');
      utils.sequence(aliasFunctions)(frame);
    }
    return response;
  }

  /**
   * Query target data for Text
   */
  queryTextData(target, timeRange) {
    const options = {
      itemtype: 'text',
      hostTags: target.hostTags,
      evaltype: target.evaltype,
    };
    // valuemap.get doesn't depend on items, so start it first; a failure must not fail the query
    const valueMappingsPromise: Promise<any[]> = target.options?.useZabbixValueMapping
      ? Promise.resolve(this.zabbix.getValueMappings()).catch(() => [])
      : Promise.resolve([]);
    return this.zabbix.getItemsFromTarget(target, options).then(async (items) => {
      const valueMappings = await valueMappingsPromise;
      const result = await this.zabbix.getHistoryText(items, timeRange, target, valueMappings);
      if (target.resultFormat === 'table') {
        return [result];
      }
      return (result as any[]).map((s) =>
        responseHandler.seriesToDataFrame(s, target, valueMappings, FieldType.string)
      );
    });
  }

  /**
   * Query target data for Logs (items with the Log value type)
   */
  queryLogsData(target, timeRange) {
    if (target.logsSource === c.LOGS_SOURCE_APM) {
      return this.queryApmLogsData(target, timeRange);
    }
    const options = {
      itemtype: 'log',
      showDisabledItems: target.options?.showDisabledItems,
      hostTags: target.hostTags,
      evaltype: target.evaltype,
      itemTagsEvalType: target.itemTagsEvalType,
    };
    return this.zabbix.getItemsFromTarget(target, options).then((items) => {
      return this.zabbix.getHistoryLogs(items, timeRange, target);
    });
  }

  /**
   * Query APM/OTEL logs via apmlog.get (Zabbix 8.0+)
   */
  async queryApmLogsData(target, timeRange) {
    const supported = await this.zabbix.supportsApmLogs();
    if (!supported) {
      throw new Error('APM logs require Zabbix 8.0 or higher');
    }
    return this.zabbix.getApmLogs(target, timeRange);
  }

  /**
   * Query target data for Item ID
   */
  queryItemIdData(target, timeRange, useTrends, options) {
    let itemids = target.itemids;
    const templateSrv = getTemplateSrv();
    itemids = templateSrv.replace(itemids, options.scopedVars, utils.zabbixItemIdsTemplateFormat);
    itemids = _.map(itemids.split(','), (itemid) => itemid.trim());

    if (!itemids) {
      return [];
    }

    return this.zabbix.getItemsByIDs(itemids).then((items) => {
      return this.queryNumericDataForItems(items, target, timeRange, useTrends, options);
    });
  }

  /**
   * Query target data for IT Services
   */
  async queryITServiceData(
    target: ZabbixMetricsQuery,
    timeRange: number[],
    request: DataQueryRequest<ZabbixMetricsQuery>,
    isOldVersion: boolean
  ) {
    // Don't show undefined and hidden targets
    if (target.hide || (!(target as any).itservice && !target.itServiceFilter) || !target.slaProperty) {
      return [];
    }

    let itservices = await this.zabbix.getITServices(target.itServiceFilter);
    if (isOldVersion) {
      itservices = _.filter(itservices, { serviceid: (target as any).itservice?.serviceid });
    }
    if (target.slaFilter !== undefined) {
      const slas = await this.zabbix.getSLAs(target.slaFilter);
      const result = await this.zabbix.getSLI(itservices, slas, timeRange, target, request, target.slaInterval);
      // Apply alias functions
      const aliasFunctions = utils.bindFunctionDefs(target.functions, 'Alias');
      utils.sequence(aliasFunctions)(result);
      return result;
    }
    const itservicesdp = await this.zabbix.getSLA(itservices, timeRange, target, target.slaInterval, request);
    const backendRequest = responseHandler.itServiceResponseToTimeSeries(itservicesdp, target.slaInterval);
    const processedResponse = await this.invokeDataProcessingQuery(backendRequest, target, {});
    return this.handleBackendPostProcessingResponse(processedResponse, request, target);
  }

  async queryUserMacrosData(target) {
    const groupFilter = target.group.filter;
    const hostFilter = target.host.filter;
    const macroFilter = target.macro.filter;
    const macros = await this.zabbix.getUMacros(groupFilter, hostFilter, macroFilter);
    const hostmacroids = _.map(macros, 'hostmacroid');
    const userMacros = await this.zabbix.getUserMacros(hostmacroids);
    return responseHandler.handleMacro(userMacros, target);
  }

  async queryInventoryData(target: ZabbixMetricsQuery) {
    const hosts = await this.zabbix.getHosts(target.group.filter, target.host.filter);
    if (!hosts.length) {
      return [];
    }
    const fields = target.inventoryFields?.length ? target.inventoryFields : c.DEFAULT_INVENTORY_FIELDS;
    const inventory = await this.zabbix.getHostInventory(_.map(hosts, 'hostid'), fields);
    return responseHandler.handleInventory(inventory, fields, target);
  }

  async queryTriggersData(target: ZabbixMetricsQuery, timeRange, request) {
    if (target.countTriggersBy === 'items') {
      return this.queryTriggersICData(target, timeRange);
    } else if (target.countTriggersBy === 'problems') {
      return this.queryTriggersPCData(target, timeRange, request);
    }

    const [hosts, apps] = await this.zabbix.getHostsApsFromTarget(target);
    if (!hosts.length) {
      return Promise.resolve([]);
    }

    const groupFilter = target.group.filter;
    const groups = await this.zabbix.getGroups(groupFilter);

    const hostids = hosts?.map((h) => h.hostid);
    const appids = apps?.map((a) => a.applicationid);
    const options = utils.getTriggersOptions(target, timeRange);

    // variable interpolation builds regex-like string, so we should trim it.
    const tagsFilterStr = target.tags.filter.replace('/^', '').replace('$/', '');
    const tags = utils.parseTags(tagsFilterStr);
    tags.forEach((tag) => {
      // Zabbix uses {"tag": "<tag>", "value": "<value>", "operator": "<operator>"} format, where 1 means Equal
      tag.operator = 1;
    });
    if (tags && tags.length) {
      options.tags = tags;
    }

    const alerts = await this.zabbix.getHostAlerts(hostids, appids, options);
    return responseHandler.handleTriggersResponse(alerts, groups, timeRange, target);
  }

  async queryTriggersICData(target, timeRange) {
    const getItemOptions = {
      itemtype: 'num',
      showDisabledItems: target.options.showDisabledItems,
    };
    const [hosts, apps, items] = await this.zabbix.getHostsFromICTarget(target, getItemOptions);
    if (!hosts.length) {
      return Promise.resolve([]);
    }

    const groupFilter = target.group.filter;
    const groups = await this.zabbix.getGroups(groupFilter);

    const hostids = hosts?.map((h) => h.hostid);
    const appids = apps?.map((a) => a.applicationid);
    const itemids = items?.map((i) => i.itemid);
    if (!itemids.length) {
      return Promise.resolve([]);
    }

    const options = utils.getTriggersOptions(target, timeRange);
    const alerts = await this.zabbix.getHostICAlerts(hostids, appids, itemids, options);
    return responseHandler.handleTriggersResponse(alerts, groups, timeRange, target);
  }

  async queryTriggersPCData(target: ZabbixMetricsQuery, timeRange, request) {
    const [timeFrom, timeTo] = timeRange;
    // variable interpolation builds regex-like string, so we should trim it.
    const tagsFilterStr = target.tags.filter.replace('/^', '').replace('$/', '');
    const tags = utils.parseTags(tagsFilterStr);
    tags.forEach((tag) => {
      // Zabbix uses {"tag": "<tag>", "value": "<value>", "operator": "<operator>"} format, where 1 means Equal
      tag.operator = 1;
    });

    const problemsOptions: any = {
      minSeverity: target.options?.minSeverity,
      limit: target.options?.limit,
    };

    if (tags && tags.length) {
      problemsOptions.tags = tags;
    }

    if (target.options?.acknowledged === 0 || target.options?.acknowledged === 1) {
      problemsOptions.acknowledged = target.options?.acknowledged ? true : false;
    }

    if (target.options?.minSeverity) {
      let severities = [0, 1, 2, 3, 4, 5].filter((v) => v >= target.options?.minSeverity);
      if (target.options?.severities) {
        severities = severities.filter((v) => target.options?.severities.includes(v));
      }
      problemsOptions.severities = severities;
    }

    if (target.options.useTimeRange) {
      problemsOptions.timeFrom = timeFrom;
      problemsOptions.timeTo = timeTo;
    }

    const [hosts, apps, triggers] = await this.zabbix.getHostsFromPCTarget(target, problemsOptions);
    if (!hosts.length) {
      return Promise.resolve([]);
    }

    const groupFilter = target.group.filter;
    const groups = await this.zabbix.getGroups(groupFilter);

    const hostids = hosts?.map((h) => h.hostid);
    const appids = apps?.map((a) => a.applicationid);
    const triggerids = triggers.map((t) => t.triggerid);
    const options: any = {
      minSeverity: target.options?.minSeverity,
      acknowledged: target.options?.acknowledged,
      count: target.options.count,
    };
    if (target.options.useTimeRange) {
      options.timeFrom = timeFrom;
      options.timeTo = timeTo;
    }

    const alerts = await this.zabbix.getHostPCAlerts(hostids, appids, triggerids, options);
    return responseHandler.handleTriggersResponse(alerts, groups, timeRange, target);
  }

  async queryProblems(target: ZabbixMetricsQuery, timeRange, options) {
    const [timeFrom, timeTo] = timeRange;
    const userIsEditor =
      config.bootData.user.isGrafanaAdmin ||
      config.bootData.user.orgRole === OrgRole.Editor ||
      config.bootData.user.orgRole === OrgRole.Admin;

    let showAckButton = true;

    const showProblems = target.showProblems || ShowProblemTypes.Problems;
    const showProxy = target.options.hostProxy;
    const showHostIp = target.options.hostIp;

    const getProxiesPromise = showProxy ? this.zabbix.getProxies() : () => [];
    showAckButton = !this.disableReadOnlyUsersAck || userIsEditor;

    let tags: any[];
    if (target.problemTags?.length) {
      tags = utils.problemTagsToQueryParam(target.problemTags);
    } else {
      // Legacy free-text tags filter from queries saved before schema 13.
      // replaceTemplateVars() builds regex-like string, so we should trim it.
      const tagsFilterStr = (target.tags?.filter ?? '').replace('/^', '').replace('$/', '');
      tags = utils.parseTags(tagsFilterStr);
      tags.forEach((tag) => {
        // Zabbix uses {"tag": "<tag>", "value": "<value>", "operator": "<operator>"} format, where 1 means Equal
        tag.operator = 1;
      });
    }

    const problemsOptions: any = {
      recent: showProblems === ShowProblemTypes.Recent,
      minSeverity: target.options?.minSeverity,
      limit: target.options?.limit,
      // Filter problem names at the source (Zabbix API) instead of fetching all
      // problems and filtering client-side. The precise client-side filter still
      // runs afterwards (see problemsHandler.filterTriggersPre).
      problemName: target.trigger?.filter,
    };

    if (tags && tags.length) {
      problemsOptions.tags = tags;
    }

    if (target?.evaltype) {
      problemsOptions.evaltype = target?.evaltype;
    }

    if (target.options?.acknowledged === 0 || target.options?.acknowledged === 1) {
      problemsOptions.acknowledged = !!target.options?.acknowledged;
    }

    if (target.options?.severities?.length) {
      let severities = [0, 1, 2, 3, 4, 5].filter((v) => target.options?.severities.includes(v));
      problemsOptions.severities = severities;
    }

    problemsOptions.fetchHistoricalItemValue = !!target.options?.fetchHistoricalItemValue;

    if (target.options?.symptom !== undefined && target.options?.symptom !== null) {
      problemsOptions.symptom = target.options.symptom;
    }

    problemsOptions.fetchHistoricalItemValue = !!target.options?.fetchHistoricalItemValue;

    let getProblemsPromise: Promise<ProblemDTO[]>;
    if (showProblems === ShowProblemTypes.History || target.options?.useTimeRange) {
      problemsOptions.timeFrom = timeFrom;
      problemsOptions.timeTo = timeTo;
      getProblemsPromise = this.zabbix.getProblemsHistory(
        target.group.filter,
        target.host.filter,
        target.application.filter,
        target.proxy.filter,
        problemsOptions
      );
    } else {
      getProblemsPromise = this.zabbix.getProblems(
        target.group.filter,
        target.host.filter,
        target.application.filter,
        target.proxy.filter,
        problemsOptions
      );
    }
    const getUsersPromise = this.zabbix.getUsers();

    // Which problem update actions the Zabbix server supports depends on its version
    await this.zabbix.getVersion();
    const actionCapabilities = {
      unacknowledge: this.zabbix.supportsUnacknowledge(),
      suppress: this.zabbix.supportsProblemSuppression(),
      rank: this.zabbix.supportsCauseSymptomProblems(),
    };

    let proxies;
    let zabbixUsers;
    const problemsPromises = Promise.all([getProblemsPromise, getProxiesPromise, getUsersPromise])
      .then(([problems, sourceProxies, users]) => {
        zabbixUsers = _.keyBy(users, 'userid');
        proxies = _.keyBy(sourceProxies, 'proxyid');
        return problems;
      })
      .then((problems) => problemsHandler.setMaintenanceStatus(problems))
      .then((problems) => problemsHandler.setAckButtonStatus(problems, showAckButton))
      .then((problems) => problemsHandler.setActionCapabilities(problems, actionCapabilities))
      .then((problems) => problemsHandler.filterTriggersPre(problems, target))
      .then((problems) => problemsHandler.sortProblems(problems, target))
      .then((problems) => problemsHandler.addTriggerDataSource(problems, target))
      .then((problems) => problemsHandler.formatAcknowledges(problems, zabbixUsers))
      .then((problems) => problemsHandler.addTriggerHostProxy(problems, proxies))
      .then((problems) => (showHostIp ? this.addProblemsHostIp(problems) : problems));

    return problemsPromises.then((problems) => {
      const problemsDataFrame = problemsHandler.toDataFrame(problems, target);
      return problemsDataFrame;
    });
  }

  // Fetch interfaces only for the hosts present in the result set (one host.get
  // call), keeping the overhead low when the Host IP option is enabled.
  async addProblemsHostIp(problems: ProblemDTO[]): Promise<ProblemDTO[]> {
    const hostids = _.uniq(problems.map((p) => p.hosts?.[0]?.hostid).filter(Boolean));
    if (hostids.length === 0) {
      return problems;
    }
    const hostInterfaces = await this.zabbix.getHostInterfaces(hostids);
    return problemsHandler.addTriggerHostIps(problems, hostInterfaces);
  }

  /**
   * Test connection to Zabbix API and external history DB.
   */
  async testDatasource() {
    try {
      const testResult = await super.testDatasource();
      const dbConnectorStatus = await this.zabbix.testDataSource();
      let message = testResult.message;
      if (dbConnectorStatus) {
        message += `, DB connector type: ${dbConnectorStatus.dsType}, DB connector name: ${dbConnectorStatus.dsName}`;
      }
      return {
        status: testResult.status,
        message: message,
        title: testResult.status,
      };
    } catch (error: any) {
      if (error instanceof ZabbixAPIError) {
        return Promise.reject({
          status: 'error',
          message: error.message,
          error: new HealthCheckError(error.message, {}),
        });
      } else if (error.data && error.data.message) {
        return Promise.reject({
          status: 'error',
          message: error.data.message,
          error: new HealthCheckError(error.data.message, {}),
        });
      } else if (typeof error === 'string') {
        return Promise.reject({
          status: 'error',
          message: error,
          error: new HealthCheckError(error, {}),
        });
      } else {
        return Promise.reject({
          status: 'error',
          message: 'Could not connect to given url',
          error: new HealthCheckError('Could not connect to given url', {}),
        });
      }
    }
  }

  ////////////////
  // Templating //
  ////////////////

  /**
   * Find metrics from templated request.
   *
   * @param  {LegacyVariableQuery} query Query from Templating
   * @param options
   * @return {string}       Metric name - group, host, app or item or list
   *                        of metrics in "{metric1, metric2,..., metricN}" format.
   */
  metricFindQuery(query: LegacyVariableQuery, options) {
    let resultPromise;
    let queryModel = _.cloneDeep(query);

    if (!query) {
      return Promise.resolve([]);
    }

    if (typeof query === 'string') {
      // Backward compatibility
      queryModel = utils.parseLegacyVariableQuery(query);
    }

    for (const prop of ['group', 'host', 'application', 'itemTag', 'item']) {
      queryModel[prop] = utils.replaceTemplateVars(this.templateSrv, queryModel[prop], options?.scopedVars ?? {});
    }

    queryModel = queryModel as VariableQuery;
    const { group, application, item } = queryModel;

    const evaltype = queryModel.evaltype;
    const scopedVars = options?.scopedVars ?? {};
    // The editor hides host tags for Group queries, but a variable switched from Host to Group keeps
    // them, so ignore them there rather than let an empty upstream variable empty the group list.
    const configuredHostTags = queryModel.queryType === VariableQueryTypes.Group ? undefined : queryModel.hostTags;
    const hostTags = this.interpolateHostTagFilters(configuredHostTags, evaltype, scopedVars);
    if (hostTags === null) {
      // A tag filter expanded to no values at all, so no host can match.
      return Promise.resolve([]);
    }
    // Once host tags are narrowing the host list, an empty Host filter should mean "every matching
    // host"; findByFilter('') would otherwise return nothing. This keys off the configured filters
    // rather than the interpolated ones, so a negated filter that expanded to a no-op still counts.
    const hasHostTagFilters = (configuredHostTags ?? []).some((f) => !!this.templateSrv.replace(f.tag, scopedVars));
    const host = !queryModel.host && hasHostTagFilters ? '/.*/' : queryModel.host;

    switch (queryModel.queryType) {
      case VariableQueryTypes.Group:
        resultPromise = this.zabbix.getGroups(group);
        break;
      case VariableQueryTypes.Host:
        resultPromise = this.zabbix.getHosts(group, host, hostTags, evaltype);
        break;
      case VariableQueryTypes.Application:
        resultPromise = this.zabbix.getApps(group, host, application, hostTags, evaltype);
        break;
      case VariableQueryTypes.ItemTag:
        resultPromise = this.zabbix.getItemTags(group, host, queryModel.itemTag, hostTags, evaltype);
        break;
      case VariableQueryTypes.Item:
        resultPromise = this.zabbix.getItems(group, host, application, queryModel.itemTag, item, {
          showDisabledItems: queryModel.showDisabledItems,
          hostTags,
          evaltype,
          // Variables only use item names: no tags needed, and let Zabbix pre-filter by name
          pushDownItemFilter: true,
          selectTags: false,
        });
        break;
      case VariableQueryTypes.ItemValues:
        const range = options?.range;
        resultPromise = this.zabbix.getItemValues(group, host, application, item, {
          range,
          hostTags,
          evaltype,
          pushDownItemFilter: true,
          selectTags: false,
        });
        break;
      default:
        resultPromise = Promise.resolve([]);
        break;
    }

    return resultPromise.then((metrics) => {
      return _.map(metrics, utils.formatMetric);
    });
  }

  targetContainsTemplate(target: ZabbixMetricsQuery): boolean {
    const templateSrv = getTemplateSrv() as any;
    return (
      templateSrv.variableExists(target.group?.filter) ||
      templateSrv.variableExists(target.host?.filter) ||
      templateSrv.variableExists(target.application?.filter) ||
      templateSrv.variableExists(target.itemTag?.filter) ||
      (target.itemTags ?? []).some((f) => templateSrv.variableExists(f.tag) || templateSrv.variableExists(f.value)) ||
      templateSrv.variableExists(target.item?.filter) ||
      templateSrv.variableExists(target.macro?.filter) ||
      templateSrv.variableExists(target.proxy?.filter) ||
      templateSrv.variableExists(target.trigger?.filter) ||
      templateSrv.variableExists(target.textFilter) ||
      templateSrv.variableExists(target.itServiceFilter)
    );
  }

  /////////////////
  // Annotations //
  /////////////////

  async annotationRequest(request: DataQueryRequest<any>): Promise<DataQueryResponse> {
    const targets = request.targets.filter((t) => t.fromAnnotations);
    if (!targets.length) {
      return Promise.resolve({ data: [] });
    }

    const events = await this.annotationQueryLegacy({ ...request, targets });
    return { data: [toDataFrame(events)] };
  }

  annotationQueryLegacy(options) {
    const timeRange = options.range || options.rangeRaw;
    const timeFrom = Math.ceil(dateMath.toDateTime(timeRange.from, {})?.unix() ?? 0);
    const timeTo = Math.ceil(dateMath.toDateTime(timeRange.to, {})?.unix() ?? 0);
    const annotation = options.targets[0];

    // Show all triggers
    const problemsOptions: any = {
      value: annotation.options.showOkEvents ? ['0', '1'] : '1',
      valueFromEvent: true,
      timeFrom,
      timeTo,
      // Narrow problem names at the source; the precise filter still runs below.
      problemName: annotation.trigger?.filter,
    };

    if (annotation.options.minSeverity) {
      const severities = [0, 1, 2, 3, 4, 5].filter((v) => v >= Number(annotation.options.minSeverity));
      problemsOptions.severities = severities;
    }

    const groupFilter = annotation.group.filter;
    const hostFilter = annotation.host.filter;
    const appFilter = annotation.application.filter;
    const proxyFilter = undefined;

    return this.zabbix
      .getProblemsHistory(groupFilter, hostFilter, appFilter, proxyFilter, problemsOptions)
      .then((problems) => {
        // Filter by problem name — matched on `name`, the same field the server-side
        // `search` narrowing filters on (see problemsHandler.filterTriggersPre).
        const problemName = annotation.trigger.filter;
        if (problemName) {
          problems = _.filter(problems, (p) => utils.matchesProblemName(p.name ?? '', problemName));
        }

        // Hide acknowledged events if option enabled
        if (annotation.options.hideAcknowledged) {
          // A problem can have ack history (e.g. a comment or unacknowledge) and still be unacknowledged.
          problems = _.filter(problems, (p) => p.acknowledged !== '1');
        }

        return _.map(problems, (p) => {
          const formattedAcknowledges = utils.formatAcknowledges(p.acknowledges);

          let annotationTags: string[] = [];
          if (annotation.options.showHostname) {
            annotationTags = _.map(p.hosts, 'name');
          }

          return {
            title: p.value === '1' ? 'Problem' : 'OK',
            time: p.timestamp * 1000,
            annotation: annotation,
            text: p.name + formattedAcknowledges,
            tags: annotationTags,
          };
        });
      });
  }

  /**
   * Panel annotations for the problems of the triggers that reference the items the
   * request's Metrics / Item ID queries returned. Runs in the frontend for both the
   * API and the Direct DB paths, so alert rule evaluation never sees it.
   *
   * At most two Zabbix calls per panel, whatever the number of queries: one cached
   * trigger.get for all items and one event.get for problems and recoveries. Item ids
   * come from the returned series; a query is resolved again only when its series
   * carry none (no data, or series built by aggregation functions).
   * A failure here must not fail the panel's data, so it only logs.
   */
  async queryProblemAnnotations(
    request: DataQueryRequest<ZabbixMetricsQuery>,
    itemIdsByRefId: Map<string, Set<string>> = new Map()
  ): Promise<DataQueryResponse> {
    const targets = this.getProblemAnnotationTargets(request);
    if (!targets.length) {
      return { data: [] };
    }

    try {
      const timeFrom = Math.ceil(dateMath.toDateTime(request.range.from, {})?.unix() ?? 0);
      const timeTo = Math.ceil(dateMath.toDateTime(request.range.to, {})?.unix() ?? 0);

      const targetItemIds = await Promise.all(
        targets.map(async (target) => {
          const fromSeries = itemIdsByRefId.get(target.refId);
          return fromSeries?.size ? [...fromSeries] : this.getProblemAnnotationItemIds(target);
        })
      );
      const allItemIds = _.uniq(targetItemIds.flat()).sort();
      if (!allItemIds.length) {
        return { data: [] };
      }

      const itemTriggers: ProblemAnnotationTrigger[] = await this.zabbix.getItemTriggers(allItemIds);
      const targetTriggerIds = targets.map(
        (target, i) =>
          new Set(
            selectTriggers(triggersOfItems(itemTriggers, targetItemIds[i]), target.problemAnnotations).map(
              (t) => t.triggerid
            )
          )
      );
      const triggerids = _.uniq(targetTriggerIds.flatMap((ids) => [...ids])).sort();
      if (!triggerids.length) {
        return { data: [] };
      }

      const events: ProblemAnnotationEvent[] = await this.zabbix.getTriggerEvents(
        triggerids,
        timeFrom,
        timeTo,
        PROBLEM_ANNOTATIONS_LIMIT
      );
      const problems = _.uniqBy(
        targets.flatMap((target, i) => selectProblemEvents(events, targetTriggerIds[i], target.problemAnnotations)),
        'eventid'
      );
      if (!problems.length) {
        return { data: [] };
      }

      const frame = buildProblemAnnotationsFrame({
        events: problems,
        triggers: itemTriggers,
        recoveryClocks: recoveryClocksFrom(events),
        rangeEndMs: timeTo * 1000,
        severityOverrides: this.severityOverrides,
      });
      return { data: [frame] };
    } catch (error) {
      console.warn('Zabbix: could not load problem annotations', error);
      return { data: [] };
    }
  }

  async getProblemAnnotationItemIds(target: ZabbixMetricsQuery): Promise<string[]> {
    if (target.queryType === c.MODE_ITEMID) {
      // Already interpolated by interpolateVariablesInQueries
      return _.compact(
        String(target.itemids)
          .split(',')
          .map((id) => id.trim())
      );
    }
    const items = await this.zabbix.getItemsFromTarget(target, {
      itemtype: 'num',
      showDisabledItems: target.options?.showDisabledItems,
    });
    return _.map(items, 'itemid');
  }

  isUseTrends(timeRange, target: ZabbixMetricsQuery) {
    if (target.options.useTrends === 'false') {
      return false;
    }
    const [timeFrom, timeTo] = timeRange;
    const useTrendsFrom = Math.ceil(dateMath.toDateTime('now-' + this.trendsFrom, {})?.unix() ?? 0);
    const useTrendsRange = Math.ceil(utils.parseInterval(this.trendsRange) / 1000);
    const useTrendsToggle = target.options.useTrends === 'true';
    const useTrends =
      (useTrendsToggle || this.trends) && (timeFrom < useTrendsFrom || timeTo - timeFrom > useTrendsRange);
    return useTrends;
  }

  isBackendTarget = (target: any): boolean => {
    // The Multi-Metric table is always handled by the Go backend via the Zabbix API. Its "last"
    // aggregation uses item.get `lastvalue` (no history at all), while other aggregations and
    // sparklines fetch history through the API. The direct DB connection only accelerates the normal
    // metric/itemid history path, so it does not apply here; route this to the backend either way.
    // (Without this, an enabled DB connection makes this target match neither the backend nor the DB
    // path, so it falls through to frontendQuery and silently returns no data.)
    if (target.queryType === c.MODE_MULTIMETRIC_TABLE) {
      return true;
    }

    if (this.enableDirectDBConnection) {
      return false;
    }

    return target.queryType === c.MODE_METRICS || target.queryType === c.MODE_ITEMID;
  };

  isDBConnectionTarget = (target: any): boolean => {
    return this.enableDirectDBConnection && (target.queryType === c.MODE_METRICS || target.queryType === c.MODE_ITEMID);
  };

  mergeQueries(
    queryResponse: DataQueryResponse,
    dbConnectionResponse?: DataQueryResponse,
    frontendResponse?: DataQueryResponse,
    annotationResponse?: DataQueryResponse
  ): DataQueryResponse {
    const mergedResponse: DataQueryResponse = {
      ...queryResponse,
      data: queryResponse.data ? [...queryResponse.data] : [],
    };

    if (dbConnectionResponse?.data) {
      mergedResponse.data = mergedResponse.data.concat(dbConnectionResponse.data);
    }
    if (frontendResponse?.data) {
      mergedResponse.data = mergedResponse.data.concat(frontendResponse.data);
    }
    if (annotationResponse?.data) {
      mergedResponse.data = mergedResponse.data.concat(annotationResponse.data);
    }

    return mergedResponse;
  }

  convertToWide(response: DataQueryResponse) {
    if (responseHandler.isConvertibleToWide(response.data)) {
      response.data = responseHandler.convertToWide(response.data);
    }
    return response;
  }

  /**
   * Interpolate host tag filters for host.get. Zabbix matches tag names and values literally, so a
   * plain replace is used here: utils.replaceTemplateVars() would wrap a substituted value in /^...$/
   * for Zabbix's regex filter syntax, which would then never match a tag. A multi-value variable in
   * a value expands into one filter per selected value, which the server's same-tag OR then matches.
   *
   * A filter whose tag name or value references a variable with "All" selected is dropped: as with
   * the match-all regex in the other filter fields, All means no constraint. Grafana would otherwise
   * substitute a custom all value literally, bypassing the multi-value expansion.
   *
   * Returns null when nothing can match: a positive (Equals / Contains) filter expanded to no values
   * and, mirroring Zabbix's And/Or grouping, no other positive filter on the same tag name survived.
   * Negated filters that expand to nothing are a no-op and are dropped.
   */
  interpolateHostTagFilters(
    filters: HostTagFilter[] | undefined,
    evaltype: ZabbixTagEvalType | undefined,
    scopedVars: ScopedVars
  ): HostTagFilter[] | null | undefined {
    if (!filters) {
      return undefined;
    }

    const result: HostTagFilter[] = [];
    const positiveTags = new Set<string>();
    const emptyPositiveTags = new Set<string>();
    for (const filter of filters) {
      if (utils.referencesAllValue(this.templateSrv, filter.tag, scopedVars)) {
        continue;
      }
      const tag = this.templateSrv.replace(filter.tag, scopedVars);
      if (!tag) {
        continue;
      }
      const operator = String(filter.operator) as HostTagOperatorValue;
      if (operator === HostTagOperatorValue.Exists || operator === HostTagOperatorValue.DoesNotExist) {
        // The value is irrelevant for these operators (and may hold a stale entry from before the
        // operator was switched), so do not expand it.
        result.push({ ...filter, tag, value: '' });
        if (operator === HostTagOperatorValue.Exists) {
          positiveTags.add(tag);
        }
        continue;
      }
      if (utils.referencesAllValue(this.templateSrv, filter.value, scopedVars)) {
        continue;
      }
      const positive = operator === HostTagOperatorValue.Equals || operator === HostTagOperatorValue.Contains;
      const values = utils.expandMultiValueTemplateVar(this.templateSrv, filter.value, scopedVars);
      if (values.length === 0) {
        if (positive) {
          emptyPositiveTags.add(tag);
        }
        continue;
      }
      if (positive) {
        positiveTags.add(tag);
      }
      for (const value of values) {
        result.push({ ...filter, tag, value });
      }
    }

    const unsatisfiableTags = [...emptyPositiveTags].filter((tag) => !positiveTags.has(tag));
    if (unsatisfiableTags.length > 0) {
      // Under And/Or every tag group has to match; under Or any surviving filter can still match.
      if (evaltype !== ZabbixTagEvalType.Or || result.length === 0) {
        return null;
      }
    }
    return result;
  }

  /**
   * Interpolates problem tag filters as plain text, because Zabbix compares tag names and values
   * literally: `app[1].v2` must reach Zabbix as is, not as the regexp-escaped `app\[1\]\.v2`.
   *
   * - A multi-value variable in the value of an Equals or Contains filter expands into one filter per
   *   selected value. Zabbix ORs filters that share a tag name (And/Or and Or evaluation).
   * - Does not equal and Does not contain cannot be expanded the same way, because the ORed filters
   *   would read "not a OR not b" and match almost everything, and Zabbix has no AND for one tag name.
   *   A multi-value variable is sent there as one comma-separated text, which in practice excludes
   *   nothing. A variable with nothing selected drops the filter, which also excludes nothing.
   * - Tag names are never expanded: filters with different names are ANDed, which would turn a
   *   multi-value name into "a AND b". A multi-value name is sent as one comma-separated text.
   * - A filter that references "All" is dropped. For Equals and Contains with nothing selected the
   *   value keeps its literal `$var` text, which matches nothing.
   */
  interpolateProblemTagFilters(
    filters: ProblemTagFilter[] | undefined,
    scopedVars: ScopedVars
  ): ProblemTagFilter[] | undefined {
    if (!filters) {
      return undefined;
    }

    const joinValues = (value: string | string[]) => (Array.isArray(value) ? value.join(',') : value);

    const result: ProblemTagFilter[] = [];
    for (const filter of filters) {
      const operator = String(filter.operator);
      const hasValue = operator !== TagOperatorValue.Exists && operator !== TagOperatorValue.DoesNotExist;
      if (
        utils.referencesAllValue(this.templateSrv, filter.tag, scopedVars) ||
        (hasValue && utils.referencesAllValue(this.templateSrv, filter.value, scopedVars))
      ) {
        continue;
      }
      const tag = this.templateSrv.replace(filter.tag ?? '', scopedVars, joinValues);
      if (!hasValue) {
        result.push({ ...filter, tag });
        continue;
      }
      const negative = operator === TagOperatorValue.DoesNotEqual || operator === TagOperatorValue.DoesNotContain;
      if (negative) {
        const value = this.templateSrv.replace(filter.value ?? '', scopedVars, joinValues);
        if (filter.value && !value) {
          // The variable has nothing selected: excluding nothing means no filter.
          continue;
        }
        result.push({ ...filter, tag, value });
        continue;
      }
      const values = filter.value
        ? utils.expandMultiValueTemplateVar(this.templateSrv, filter.value, scopedVars)
        : [''];
      if (values.length === 0) {
        result.push({ ...filter, tag });
        continue;
      }
      for (const value of values) {
        result.push({ ...filter, tag, value });
      }
    }
    return result;
  }

  /**
   * Interpolates item tag rows. Values expand like host tag filters (see interpolateHostTagFilters).
   * Two cases keep queries migrated from the free-text filter working:
   * - A regex row (`/.../`) is interpolated in regex form, like the other regex filters.
   * - An Equals row with an empty value whose tag holds a variable, as `$itemtag` migrates to, takes
   *   "tag: value" texts (what Item tag variables return): each selected value becomes a row.
   */
  interpolateItemTagFilters(
    filters: ItemTagFilter[] | undefined,
    evaltype: ZabbixTagEvalType | undefined,
    scopedVars: ScopedVars
  ): ItemTagFilter[] | null | undefined {
    if (!filters) {
      return undefined;
    }
    const rows: ItemTagFilter[] = [];
    let emptyVariable = false;
    for (const filter of filters) {
      if (utils.isRegex(filter.tag)) {
        rows.push({ ...filter, tag: utils.replaceTemplateVars(this.templateSrv, filter.tag, scopedVars) });
        continue;
      }
      const legacyText =
        String(filter.operator) === TagOperatorValue.Equals &&
        !filter.value &&
        !!filter.tag?.match(utils.variableRegex);
      if (!legacyText) {
        rows.push(filter);
        continue;
      }
      if (utils.referencesAllValue(this.templateSrv, filter.tag, scopedVars)) {
        continue;
      }
      const before = rows.length;
      for (const text of utils.expandMultiValueTemplateVar(this.templateSrv, filter.tag, scopedVars)) {
        rows.push(...utils.parseLegacyItemTags(text).map((row) => ({ ...row, operator: filter.operator })));
      }
      emptyVariable ||= rows.length === before;
    }
    // What the query sends: OR when unset, as the builder shows, and forced by a regex row
    const effective = !evaltype || filters.some((f) => utils.isRegex(f.tag)) ? ZabbixTagEvalType.Or : evaltype;
    // Regex rows hold no variables any more and pass through unchanged
    const result = this.interpolateHostTagFilters(rows, effective, scopedVars);
    // A variable with nothing selected matches nothing, as for host tags: under OR other rows can still match
    if (emptyVariable && (effective !== ZabbixTagEvalType.Or || !result?.length)) {
      return null;
    }
    return result;
  }

  interpolateVariablesInQueries(queries: ZabbixMetricsQuery[], scopedVars: ScopedVars): ZabbixMetricsQuery[] {
    if (!queries || queries.length === 0) {
      return [];
    }
    return queries.map((query) => {
      // backwardsCompatibility
      const isOldVersion: boolean = (query as any).itservice && !query.itServiceFilter;
      return {
        ...query,
        // Host tag filters constrain both the editor's host suggestions and actual query execution.
        // When nothing can match, the raw filters are kept: their literal `$var` value matches no real
        // host either.
        hostTags: this.interpolateHostTagFilters(query.hostTags, query.evaltype, scopedVars) ?? query.hostTags,
        itServiceFilter: isOldVersion
          ? '/.*/'
          : utils.replaceTemplateVars(this.templateSrv, query.itServiceFilter, scopedVars),
        slaFilter: utils.replaceTemplateVars(this.templateSrv, query.slaFilter, scopedVars),
        itemids: utils.replaceTemplateVars(
          this.templateSrv,
          query.itemids,
          scopedVars,
          utils.zabbixItemIdsTemplateFormat
        ),
        // APM log filters are exact values or substrings, never regexes, so they are
        // interpolated as plain text (replaceTemplateVars would wrap them in /^...$/)
        textFilter:
          query.queryType === c.MODE_LOGS && query.logsSource === c.LOGS_SOURCE_APM
            ? this.templateSrv.replace(query.textFilter, scopedVars)
            : utils.replaceTextFilterVars(this.templateSrv, query.textFilter, scopedVars),
        apmFilter: query.apmFilter
          ? {
              ...query.apmFilter,
              service: this.templateSrv.replace(query.apmFilter.service, scopedVars),
              traceId: this.templateSrv.replace(query.apmFilter.traceId, scopedVars),
              attributes: query.apmFilter.attributes?.map((a) => ({
                ...a,
                value: this.templateSrv.replace(a.value, scopedVars),
              })),
            }
          : query.apmFilter,
        ...(query.problemAnnotations?.triggerFilter
          ? {
              problemAnnotations: {
                ...query.problemAnnotations,
                triggerFilter: utils.replaceTemplateVars(
                  this.templateSrv,
                  query.problemAnnotations.triggerFilter,
                  scopedVars
                ),
              },
            }
          : {}),
        functions: utils.replaceVariablesInFuncParams(this.templateSrv, query.functions, scopedVars),
        tags: {
          ...query.tags,
          filter: utils.replaceTemplateVars(this.templateSrv, query.tags?.filter, scopedVars),
        },
        problemTags: this.interpolateProblemTagFilters(query.problemTags, scopedVars),
        group: {
          ...query.group,
          filter: utils.replaceTemplateVars(this.templateSrv, query.group?.filter, scopedVars),
        },
        host: {
          ...query.host,
          filter: utils.replaceTemplateVars(this.templateSrv, query.host?.filter, scopedVars),
        },
        application: {
          ...query.application,
          filter: utils.replaceTemplateVars(this.templateSrv, query.application?.filter, scopedVars),
        },
        proxy: {
          ...query.proxy,
          filter: utils.replaceTemplateVars(this.templateSrv, query.proxy?.filter, scopedVars),
        },
        trigger: {
          ...query.trigger,
          filter: utils.replaceTemplateVars(this.templateSrv, query.trigger?.filter, scopedVars),
        },
        itemTag: {
          ...query.itemTag,
          filter: utils.replaceTemplateVars(this.templateSrv, query.itemTag?.filter, scopedVars),
        },
        // When nothing can match, the raw rows are kept: their literal `$var` matches no item either.
        itemTags: this.interpolateItemTagFilters(query.itemTags, query.itemTagsEvalType, scopedVars) ?? query.itemTags,
        item: {
          ...query.item,
          filter: utils.replaceTemplateVars(this.templateSrv, query.item?.filter, scopedVars),
        },
        tableConfig: query.tableConfig && {
          ...query.tableConfig,
          entityPattern: {
            ...query.tableConfig.entityPattern,
            pattern: utils.replaceTemplateVarsInPattern(
              this.templateSrv,
              query.tableConfig.entityPattern?.pattern,
              scopedVars
            ),
          },
          metrics: query.tableConfig.metrics?.map((metric) => ({
            ...metric,
            pattern: utils.replaceTemplateVarsInPattern(this.templateSrv, metric.pattern, scopedVars),
          })),
        },
      };
    });
  }
}
