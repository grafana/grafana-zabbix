export type zabbixMethodName =
  | 'alert.get'
  | 'apiinfo.version'
  | 'apmlog.get'
  | 'apmmetric.get'
  | 'application.get'
  | 'event.acknowledge'
  | 'event.get'
  | 'history.get'
  | 'host.get'
  | 'hostgroup.get'
  | 'item.get'
  | 'problem.get'
  | 'proxy.get'
  | 'script.execute'
  | 'script.get'
  | 'service.get'
  | 'service.getsla'
  | 'sla.get'
  | 'sla.getsli'
  | 'trend.get'
  | 'trigger.get'
  | 'user.get'
  | 'usermacro.get'
  | 'valuemap.get';

// A metric seen in APM (OpenTelemetry) data, Zabbix 8.0+
export interface ApmMetricInfo {
  name: string;
  // 0 Gauge, 1 Sum, 2 Histogram, 3 Exponential histogram
  type: number;
  unit: string;
}

export interface ApmMetricCatalog {
  services: string[];
  metrics: ApmMetricInfo[];
}

// Attribute keys and the values seen for each, per attribute scope
export interface ApmMetricAttributes {
  metric: Record<string, string[]>;
  resource: Record<string, string[]>;
}

export interface ZabbixConnector {
  getHistory: (items, timeFrom, timeTill) => Promise<any>;
  getTrend: (items, timeFrom, timeTill) => Promise<any>;
  getItemsByIDs: (itemids) => Promise<any>;
  getEvents: (objectids, timeFrom, timeTo, showEvents, limit?) => Promise<any>;
  getAlerts: (itemids, timeFrom?, timeTo?) => Promise<any>;
  getHostAlerts: (hostids, applicationids, options?) => Promise<any>;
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
  getUserMacros: (hostmacroids) => Promise<any>;
  getMacros: (hostids: any[]) => Promise<any>;
  getHostInterfaces: (hostids: string[]) => Promise<any>;
  getVersion: () => Promise<string>;

  getGroups: (groupFilter?) => any;
  getHosts: (groupFilter?, hostFilter?) => any;
  getApps: (groupFilter?, hostFilter?, appFilter?) => any;
  getUMacros: (groupFilter?, hostFilter?, macroFilter?) => any;
  getItems: (groupFilter?, hostFilter?, appFilter?, itemTagFilter?, itemFilter?, options?) => any;
  getSLA: (itservices, timeRange, target, slaInterval: string, options?) => any;

  supportsApplications: () => boolean;
}

export interface Host {
  host: string;
  name: string;
  hostid?: string;
  tags?: Tag[];
}

export interface Tag {
  tag: string;
  value: string;
}
