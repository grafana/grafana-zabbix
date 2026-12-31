import { DataFrame, dateTime, Field, FieldType } from '@grafana/data';
import _ from 'lodash';
import { ProblemActionCapabilities, ProblemDTO, ZBXEvent, ZBXProblem, ZBXTrigger } from './types';
import { ZabbixMetricsQuery } from './types/query';
import * as utils from './utils';

export function joinTriggersWithProblems(problems: ZBXProblem[], triggers: ZBXTrigger[]): ProblemDTO[] {
  const problemDTOList: ProblemDTO[] = [];

  for (let i = 0; i < problems.length; i++) {
    const p = problems[i];
    const triggerId = Number(p.objectid);
    const t = triggers[triggerId];

    if (t) {
      const problemDTO: ProblemDTO = {
        timestamp: Number(p.clock),
        ns: p.ns,
        triggerid: p.objectid,
        eventid: p.eventid,
        name: p.name,
        severity: p.severity,
        acknowledged: p.acknowledged,
        acknowledges: p.acknowledges,
        tags: p.tags,
        suppressed: p.suppressed,
        suppression_data: p.suppression_data,
        cause_eventid: p.cause_eventid,
        description: p.name || t.description,
        comments: t.comments,
        value: t.value,
        opdata: p.opdata,
        groups: t.groups,
        hosts: t.hosts,
        items: t.items,
        alerts: t.alerts,
        url: t.url,
        expression: t.expression,
        correlation_mode: t.correlation_mode,
        correlation_tag: t.correlation_tag,
        manual_close: t.manual_close,
        state: t.state,
        error: t.error,
      };

      problemDTOList.push(problemDTO);
    }
  }

  return problemDTOList;
}

interface JoinOptions {
  valueFromEvent?: boolean;
}

export function joinTriggersWithEvents(
  events: ZBXEvent[],
  triggers: ZBXTrigger[],
  options?: JoinOptions
): ProblemDTO[] {
  const { valueFromEvent } = options;
  const problemDTOList: ProblemDTO[] = [];

  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    const triggerId = Number(e.objectid);
    const t = triggers[triggerId];

    if (t) {
      const problemDTO: ProblemDTO = {
        value: valueFromEvent ? e.value : t.value,
        timestamp: Number(e.clock),
        ns: e.ns,
        triggerid: e.objectid,
        eventid: e.eventid,
        name: e.name,
        severity: e.severity,
        acknowledged: e.acknowledged,
        acknowledges: e.acknowledges,
        tags: e.tags,
        suppressed: e.suppressed,
        suppression_data: e.suppression_data,
        cause_eventid: e.cause_eventid,
        description: t.description,
        comments: t.comments,
        groups: t.groups,
        hosts: t.hosts,
        items: t.items,
        alerts: t.alerts,
        url: t.url,
        expression: t.expression,
        correlation_mode: t.correlation_mode,
        correlation_tag: t.correlation_tag,
        manual_close: t.manual_close,
        state: t.state,
        error: t.error,
      };

      problemDTOList.push(problemDTO);
    }
  }

  return problemDTOList;
}

export function setMaintenanceStatus(triggers) {
  _.each(triggers, (trigger) => {
    trigger.hostInMaintenance = _.some(trigger.hosts, (host) => host.maintenance_status === '1');
    trigger.maintenance = false;
    if (trigger.suppressed === '1') {
      trigger.maintenance = true;
    }
  });
  return triggers;
}

export function setAckButtonStatus(triggers, showAckButton) {
  _.each(triggers, (trigger) => {
    trigger.showAckButton = showAckButton;
  });
  return triggers;
}

export function setActionCapabilities(triggers, actionCapabilities: ProblemActionCapabilities) {
  _.each(triggers, (trigger) => {
    trigger.actionCapabilities = actionCapabilities;
  });
  return triggers;
}

export function addTriggerDataSource(triggers, target) {
  _.each(triggers, (trigger) => {
    trigger.datasource = target.datasource;
  });
  return triggers;
}

export function addTriggerHostProxy(triggers, proxies) {
  triggers.forEach((trigger) => {
    if (trigger.hosts && trigger.hosts.length) {
      const host = trigger.hosts[0];
      // Before version 7.0.0 proxy_hostid was used, after - proxyid
      const proxyId = host.proxyid || host.proxy_hostid;
      if (proxyId !== '0') {
        const hostProxy = proxies[proxyId];
        host.proxy = hostProxy ? hostProxy.host || hostProxy.name || '' : '';
      }
    }
  });
  return triggers;
}

/**
 * Set host IP on problems from host interfaces fetched via host.get + selectInterfaces.
 * Only interfaces configured to connect via IP (useip = '1') are used; interfaces
 * connecting via DNS contribute nothing. Multiple IPs are joined comma-separated,
 * no matching interfaces result in an empty string.
 */
export function addTriggerHostIps(triggers, hostsWithInterfaces) {
  const hostsById = _.keyBy(hostsWithInterfaces, 'hostid');
  triggers.forEach((trigger) => {
    if (trigger.hosts && trigger.hosts.length) {
      const host = trigger.hosts[0];
      const interfaces = hostsById[host.hostid]?.interfaces || [];
      host.hostIp = interfaces
        .filter((iface) => iface.useip === '1' && iface.ip)
        .map((iface) => iface.ip)
        .join(', ');
    }
  });
  return triggers;
}

export function formatAcknowledges(triggers, users) {
  if (!users) {
    return;
  }
  triggers.forEach((trigger) => {
    if (trigger.acknowledges?.length) {
      for (let i = 0; i < trigger.acknowledges.length; i++) {
        const ack = trigger.acknowledges[i];
        let userData = users[ack.userid];

        // User with id 1 is Admin
        if (!userData && ack.userid === '1') {
          userData = {
            username: 'Admin',
          };
        }

        ack['user'] = userData?.username || '';
        ack['name'] = userData?.name || '';
        ack['surname'] = userData?.surname || '';

        const ts = Number(ack.clock) * 1000;
        if (!isNaN(ts)) {
          ack['time'] = dateTime(ts).format('YYYY-MM-DD HH:mm:ss');
        }
      }
    }
  });
  return triggers;
}

export function filterTriggersPre(triggerList, replacedTarget) {
  // Filter triggers by problem name
  const triggerFilter = replacedTarget.trigger.filter;
  if (triggerFilter) {
    triggerList = filterTriggers(triggerList, triggerFilter);
  }

  // Filter by maintenance status
  if (!replacedTarget.options.hostsInMaintenance) {
    triggerList = _.filter(triggerList, (trigger) => !trigger.maintenance);
  }

  return triggerList;
}

function filterTriggers(triggers, triggerFilter) {
  // Match on `name` (the event/problem name) — the same field the server-side
  // `search` narrowing filters on (see buildProblemNameSearchParams) and the field
  // the Problems panel displays. On the event.get path `description` holds the
  // trigger name with macros expanded to CURRENT values, which can diverge from the
  // event name the server filtered on and silently drop rows.
  return _.filter(triggers, (trigger) => utils.matchesProblemName(trigger.name ?? '', triggerFilter));
}

export const numericEventId = (problem: ProblemDTO) => Number(problem.eventid);

export function sortProblems(problems: ProblemDTO[], target) {
  if (target.options?.sortProblems === 'severity') {
    problems = _.orderBy(problems, ['severity', numericEventId], ['desc', 'desc']);
  } else if (target.options?.sortProblems === 'lastchange') {
    problems = _.orderBy(problems, ['timestamp', numericEventId], ['desc', 'desc']);
  }
  return problems;
}

export function toDataFrame(problems: any[], query: ZabbixMetricsQuery): DataFrame {
  const problemsField: Field<any> = {
    name: 'Problems',
    type: FieldType.other,
    values: problems,
    config: {
      custom: {
        type: 'problems',
      },
    },
  };

  const response: DataFrame = {
    name: 'problems',
    refId: query?.refId || 'A',
    fields: [problemsField],
    length: problems.length,
  };

  return response;
}

interface ItemResolution {
  historicalValue?: string;
  originalLastvalue?: string;
}

export function expandItemMacros(text: string, items: ItemResolution[]): string {
  if (!text || !items.length) {
    return text;
  }
  let result = text;
  const first = items[0];
  result = result.replace(/\{ITEM\.VALUE\}/g, first.historicalValue ?? first.originalLastvalue ?? '');
  result = result.replace(/\{ITEM\.LASTVALUE\}/g, first.originalLastvalue ?? '');
  items.forEach(({ historicalValue, originalLastvalue }, index) => {
    const n = index + 1;
    result = result.replace(new RegExp(`\\{ITEM${n}\\.VALUE\\}`, 'g'), historicalValue ?? originalLastvalue ?? '');
    result = result.replace(new RegExp(`\\{ITEM${n}\\.LASTVALUE\\}`, 'g'), originalLastvalue ?? '');
  });
  return result;
}

export interface UserMacro {
  macro: string;
  value?: string;
  hostid?: string;
  /** 0 text, 1 secret (no value returned), 2 vault (value is the vault path). */
  type?: string;
}

const USER_MACRO_PATTERN = /\{\$[A-Z0-9_.]+\}/g;

export function hasUserMacro(text: string): boolean {
  if (!text) {
    return false;
  }
  return /\{\$[A-Z0-9_.]+\}/.test(text);
}

/** The definition Zabbix would use: hostids are in priority order (hosts, then templates nearest first), then global. */
function findUserMacro(
  macroName: string,
  hostMacros: UserMacro[],
  globalMacros: UserMacro[],
  hostids: string[]
): UserMacro | undefined {
  return (
    hostids.map((hostid) => hostMacros.find((m) => m.macro === macroName && m.hostid === hostid)).find(Boolean) ??
    globalMacros.find((m) => m.macro === macroName)
  );
}

/** Secret and vault macros must never be shown, nor replaced by a lower-priority definition. */
function isProtectedMacro(macro: UserMacro): boolean {
  return macro.type === '1' || macro.type === '2' || macro.value == null;
}

export function expandUserMacros(
  text: string,
  hostMacros: UserMacro[],
  globalMacros: UserMacro[],
  hostids: string[]
): string {
  if (!text) {
    return text;
  }
  return text.replace(USER_MACRO_PATTERN, (macroName) => {
    const macro = findUserMacro(macroName, hostMacros, globalMacros, hostids);
    return macro && !isProtectedMacro(macro) ? macro.value! : macroName;
  });
}

const TRIGGER_URL_MACRO_PATTERN = /\{(?:TRIGGER\.ID|EVENT\.ID|HOST\.ID|HOST\.HOST|HOST\.NAME|\$[A-Z0-9_.]+)\}/g;

// Zabbix's default validate_uri_schemes.
const ALLOWED_URL_SCHEMES = ['http:', 'https:', 'ftp:', 'file:', 'mailto:', 'tel:', 'ssh:'];

function isUsableUrl(url: string): boolean {
  try {
    return ALLOWED_URL_SCHEMES.includes(new URL(url).protocol);
  } catch {
    // Not absolute (e.g. an unresolved {$WIKI}): rendered as a link it would point back to Grafana.
    return false;
  }
}

/**
 * Expands the macros of a trigger URL that the problem data and user macros can resolve.
 * macroHostids lists the trigger hosts by ID, then their templates nearest first.
 * Returns '' (no link) when a secret or vault macro wins or the result is not an absolute URL with an allowed scheme.
 */
export function expandTriggerUrl(
  problem: ProblemDTO,
  hostMacros: UserMacro[],
  globalMacros: UserMacro[],
  macroHostids: string[]
): string {
  if (!problem.url) {
    return '';
  }
  // shortcut: {HOST.*} stay unexpanded on multi-host triggers, as does {HOST.HOST2}: Zabbix takes the host
  // from the trigger expression. Parse the expression to support them.
  const host = problem.hosts?.length === 1 ? problem.hosts[0] : undefined;
  const builtins: Record<string, string | undefined> = {
    '{TRIGGER.ID}': problem.triggerid,
    '{EVENT.ID}': problem.eventid,
    '{HOST.ID}': host?.hostid,
    '{HOST.HOST}': host?.host,
    '{HOST.NAME}': host?.name,
  };
  let hasProtectedMacro = false;
  // One pass, so a resolved value is never expanded again.
  const url = problem.url.replace(TRIGGER_URL_MACRO_PATTERN, (macro) => {
    if (!macro.startsWith('{$')) {
      return builtins[macro] ?? macro;
    }
    const definition = findUserMacro(macro, hostMacros, globalMacros, macroHostids);
    if (definition && isProtectedMacro(definition)) {
      hasProtectedMacro = true;
      return macro;
    }
    return definition?.value ?? macro;
  });
  return !hasProtectedMacro && isUsableUrl(url) ? url : '';
}

const problemsHandler = {
  addTriggerDataSource,
  addTriggerHostProxy,
  addTriggerHostIps,
  formatAcknowledges,
  setMaintenanceStatus,
  setAckButtonStatus,
  setActionCapabilities,
  filterTriggersPre,
  sortProblems,
  toDataFrame,
  joinTriggersWithProblems,
  joinTriggersWithEvents,
};

export default problemsHandler;
