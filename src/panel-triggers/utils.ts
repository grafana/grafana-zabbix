import _ from 'lodash';
import { dateTimeFormat, SelectableValue } from '@grafana/data';
import { DataQuery, TimeZone } from '@grafana/schema';
import * as utils from '../datasource/utils';
import { ProblemDTO } from 'datasource/types';

export function isNewProblem(problem: ProblemDTO, highlightNewerThan: string): boolean {
  try {
    const highlightIntervalMs = utils.parseInterval(highlightNewerThan);
    const durationSec = Date.now() - problem.timestamp * 1000;
    return durationSec < highlightIntervalMs;
  } catch (e) {
    return false;
  }
}

const DEFAULT_TIME_FORMAT = 'DD MMM YYYY HH:mm:ss';
export const ACK_TIME_FORMAT = 'YYYY-MM-DD HH:mm:ss';

export function formatLastChange(lastchangeUnix: number, customFormat?: string, timeZone?: TimeZone) {
  return formatUnixTime(lastchangeUnix, customFormat || DEFAULT_TIME_FORMAT, timeZone);
}

// timeZone comes from the dashboard; undefined falls back to Grafana's default (user/org preference).
export function formatUnixTime(unix: number | string, format: string, timeZone?: TimeZone) {
  return dateTimeFormat(Number(unix) * 1000, { format, timeZone });
}

export const getNextRefIdChar = (queries: DataQuery[]): string => {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const nextLetter = _.find(letters, (refId) => {
    return _.every(queries, (other) => {
      return other.refId !== refId;
    });
  });
  return nextLetter || 'A';
};

/**
 * Whether a user suppressed the problem manually. `suppressed` alone can't tell:
 * it is also '1' when a maintenance suppresses the problem, which unsuppress can't end.
 */
export function isManuallySuppressed(problem: ProblemDTO): boolean {
  return (problem.suppression_data || []).some((s) => !!s.userid && s.userid !== '0');
}

/** A problem is a symptom when it points to a cause event (Zabbix 6.4+). '0' means the problem is a cause. */
export function isSymptomEvent(problem: ProblemDTO): boolean {
  return !!problem.cause_eventid && problem.cause_eventid !== '0';
}

/**
 * Problems from the panel which can be selected as the cause event when ranking
 * a problem as symptom: any other problem from the same data source which is
 * itself a cause. Event IDs only exist on their own Zabbix server, so a problem
 * from another data source in the panel must not be offered.
 */
export function getCauseEventOptions(
  panelProblems: ProblemDTO[] | undefined,
  problem: ProblemDTO
): Array<SelectableValue<string>> {
  return (panelProblems || [])
    .filter(
      (p) =>
        p.eventid &&
        _.isEqual(p.datasource, problem.datasource) &&
        p.eventid !== problem.eventid &&
        !isSymptomEvent(p)
    )
    .map((p) => {
      const name = p.host ? `${p.host}: ${p.name || p.description}` : p.name || p.description;
      return { value: p.eventid, label: `${name} (event ${p.eventid})` };
    });
}

/** Compute AckModal action visibility from the problem state and the server's action capabilities. */
export function getAckModalActionProps(problem: ProblemDTO, panelProblems?: ProblemDTO[]) {
  const capabilities = problem.actionCapabilities || {};
  const isAcknowledged = problem.acknowledged === '1';
  const manuallySuppressed = isManuallySuppressed(problem);
  const isSymptom = isSymptomEvent(problem);

  return {
    canAck: !isAcknowledged,
    canClose: problem.manual_close === '1',
    canUnack: !!capabilities.unacknowledge && isAcknowledged,
    canSuppress: !!capabilities.suppress && !manuallySuppressed,
    canUnsuppress: !!capabilities.suppress && manuallySuppressed,
    canRankAsCause: !!capabilities.rank && isSymptom,
    canRankAsSymptom: !!capabilities.rank && !isSymptom,
    causeEvents: getCauseEventOptions(panelProblems, problem),
  };
}
