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
        host.proxy = hostProxy ? hostProxy.host : '';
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

export function sortProblems(problems: ProblemDTO[], target) {
  if (target.options?.sortProblems === 'severity') {
    problems = _.orderBy(problems, ['severity', 'eventid'], ['desc', 'desc']);
  } else if (target.options?.sortProblems === 'lastchange') {
    problems = _.orderBy(problems, ['timestamp', 'eventid'], ['desc', 'desc']);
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
}

const USER_MACRO_PATTERN = /\{\$[A-Z0-9_.]+\}/g;

export function hasUserMacro(text: string): boolean {
  if (!text) {
    return false;
  }
  return /\{\$[A-Z0-9_.]+\}/.test(text);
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
    // hostids are in priority order (hosts, then their templates nearest first): the first definition wins.
    const hostMacro = hostids
      .map((hostid) => hostMacros.find((m) => m.macro === macroName && m.hostid === hostid))
      .find(Boolean);
    if (hostMacro && hostMacro.value != null) {
      return hostMacro.value;
    }
    const globalMacro = globalMacros.find((m) => m.macro === macroName);
    if (globalMacro && globalMacro.value != null) {
      return globalMacro.value;
    }
    return macroName;
  });
}

const TRIGGER_URL_MACRO_PATTERN = /\{(?:TRIGGER\.ID|EVENT\.ID|HOST\.ID|HOST\.HOST|HOST\.NAME|\$[A-Z0-9_.]+)\}/g;

/**
 * Expands the macros of a trigger URL that the problem data and user macros can resolve.
 * macroHostids lists the trigger hosts, then their templates nearest first.
 */
export function expandTriggerUrl(
  problem: ProblemDTO,
  hostMacros: UserMacro[],
  globalMacros: UserMacro[],
  macroHostids: string[]
): string {
  // shortcut: {HOST.*} use the first trigger host, which is right for single-host triggers;
  // numbered macros ({HOST.HOST2}) and multi-host ordering need the trigger expression.
  const host = problem.hosts?.[0];
  const builtins: Record<string, string | undefined> = {
    '{TRIGGER.ID}': problem.triggerid,
    '{EVENT.ID}': problem.eventid,
    '{HOST.ID}': host?.hostid,
    '{HOST.HOST}': host?.host,
    '{HOST.NAME}': host?.name,
  };
  // One pass, so a resolved value is never expanded again.
  return problem.url!.replace(TRIGGER_URL_MACRO_PATTERN, (macro) =>
    macro.startsWith('{$')
      ? expandUserMacros(macro, hostMacros, globalMacros, macroHostids)
      : (builtins[macro] ?? macro)
  );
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
