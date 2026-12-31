import React, { useEffect, useMemo, useState } from 'react';
import _ from 'lodash';
import { dateMath, LoadingState, PanelProps, OrgRole } from '@grafana/data';
import { DataSourceRef } from '@grafana/schema';
import { config } from '@grafana/runtime';
import { getDataSourceInstance, getDataSourceInstanceSettings } from '@grafana/plugin-compat/datasources';
import { usePanelContext } from '@grafana/ui';
import { ProblemsPanelOptions, RTResized } from './types';
import {
  CollectedSeverityOverrides,
  collectSeverityOverrides,
  ProblemsPanelInstanceState,
  resolveSeverity,
} from './severityOverrides';
import { ZabbixMetricsQuery } from '../datasource/types/query';
import { numericEventId } from '../datasource/problemsHandler';
import { TagOperatorValue } from '../datasource/components/QueryEditor/types';
import { ProblemDTO, ZBXQueryUpdatedEvent, ZBXTag } from '../datasource/types';
import { APIExecuteScriptResponse } from '../datasource/zabbix/connectors/zabbix_api/types';
import { ProblemList } from './components/Problems/Problems';
import { AckProblemData } from './components/AckModal';
import AlertList from './components/AlertList/AlertList';
import { useSoundAlerts } from './hooks/useSoundAlerts';

const PROBLEM_EVENTS_LIMIT = 100;
const NO_SEVERITY_OVERRIDES: CollectedSeverityOverrides = { overrides: [], datasourceNames: [] };

interface ProblemsPanelProps extends PanelProps<ProblemsPanelOptions> {}

export const ProblemsPanel = (props: ProblemsPanelProps) => {
  const { data, options, timeRange, timeZone, onOptionsChange } = props;
  const { layout, showTriggers, sortProblems } = options;
  const panelContext = usePanelContext();

  // Apply global severity overrides defined in the Zabbix data source(s) this panel queries.
  // Names and colors customized in the panel itself take precedence over the global ones.
  const targets = data?.request?.targets;
  const [severityOverrides, setSeverityOverrides] = useState<CollectedSeverityOverrides>(NO_SEVERITY_OVERRIDES);
  useEffect(() => {
    let active = true;
    collectSeverityOverrides(targets, getDataSourceInstanceSettings).then((collected) => {
      if (active) {
        // Keep the previous state when nothing changed, so a refresh doesn't re-render the problems
        setSeverityOverrides((previous) => (_.isEqual(previous, collected) ? previous : collected));
      }
    });
    return () => {
      active = false;
    };
  }, [targets]);
  const { severity: triggerSeverity, globalSeverityOverrides } = useMemo(
    () => resolveSeverity(options.triggerSeverity, severityOverrides),
    [options.triggerSeverity, severityOverrides]
  );
  const effectiveOptions = useMemo<ProblemsPanelOptions>(
    () => (triggerSeverity === options.triggerSeverity ? options : { ...options, triggerSeverity }),
    [options, triggerSeverity]
  );

  // Share the applied overrides with the panel options editor so it can flag them.
  const onInstanceStateChange = panelContext?.onInstanceStateChange;
  const instanceStateKey = JSON.stringify(globalSeverityOverrides ?? null);
  useEffect(() => {
    if (!onInstanceStateChange) {
      return;
    }
    const state: ProblemsPanelInstanceState = { globalSeverityOverrides };
    onInstanceStateChange(state);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onInstanceStateChange, instanceStateKey]);

  const prepareProblems = () => {
    const problems: ProblemDTO[] = [];
    if (!data?.series) {
      return [];
    }

    for (const dataFrame of data.series) {
      try {
        const values = dataFrame.fields[0].values;
        problems.push(...values);
      } catch (error) {
        console.log(error);
        return [];
      }
    }

    let triggers = _.cloneDeep(problems);

    triggers = triggers.map((t) => formatTrigger(t));
    triggers = filterProblems(triggers);
    triggers = sortTriggers(triggers);

    return triggers;
  };

  const filterProblems = (problems: ProblemDTO[]) => {
    let problemsList = _.cloneDeep(problems);

    // Filter acknowledged triggers
    if (showTriggers === 'unacknowledged') {
      problemsList = problemsList.filter((trigger) => {
        return !(trigger.acknowledges && trigger.acknowledges.length);
      });
    } else if (showTriggers === 'acknowledged') {
      problemsList = problemsList.filter((trigger) => {
        return trigger.acknowledges && trigger.acknowledges.length;
      });
    }

    // Filter triggers by severity
    problemsList = problemsList.filter((problem) => {
      const severity = problem.severity !== undefined ? Number(problem.severity) : Number(problem.priority);
      return triggerSeverity[severity]?.show;
    });

    return problemsList;
  };

  const sortTriggers = (problems: ProblemDTO[]) => {
    if (sortProblems === 'priority') {
      problems = _.orderBy(problems, ['severity', 'timestamp', numericEventId], ['desc', 'desc', 'desc']);
    } else if (sortProblems === 'lastchange') {
      problems = _.orderBy(problems, ['timestamp', 'severity', numericEventId], ['desc', 'desc', 'desc']);
    }
    return problems;
  };

  const formatTrigger = (zabbixTrigger: ProblemDTO) => {
    const trigger = _.cloneDeep(zabbixTrigger);

    // Set host and proxy that the trigger belongs
    if (trigger.hosts && trigger.hosts.length) {
      const host = trigger.hosts[0];
      trigger.host = host.name;
      trigger.hostTechName = host.host;
      trigger.hostIp = host.hostIp;
      if (host.proxy) {
        trigger.proxy = host.proxy;
      }
    }

    // Set tags if present
    if (trigger.tags && trigger.tags.length === 0) {
      trigger.tags = undefined;
    }

    // Handle multi-line description
    if (trigger.comments && options.allowDangerousHTML) {
      trigger.comments = trigger.comments.replace('\n', '<br>');
    }
    if (trigger && typeof trigger === 'object') {
      trigger.lastchangeUnix = Number(trigger.lastchange);
    }
    return trigger;
  };

  const parseTags = (tagStr: string): ZBXTag[] => {
    if (!tagStr) {
      return [];
    }

    const tagStrings = _.map(tagStr.split(','), (tag) => tag.trim());
    const tags = _.map(tagStrings, (tag) => {
      const tagParts = tag.split(':');
      return { tag: tagParts[0].trim(), value: tagParts[1].trim() };
    });
    return tags;
  };

  const tagsToString = (tags: ZBXTag[]) => {
    return _.map(tags, (tag) => `${tag.tag}:${tag.value}`).join(', ');
  };

  const addTagFilter = (tag: ZBXTag, datasource: DataSourceRef) => {
    const originalTargets = data.request?.targets!;
    const targets = _.cloneDeep(originalTargets);
    let updated = false;
    for (const target of targets) {
      if (target.datasource?.uid === datasource?.uid || target.datasource === datasource) {
        const query = target as ZabbixMetricsQuery;
        if (query.problemTags) {
          // Structured tag filters (query schema 13+)
          const newTag = { tag: tag.tag, value: tag.value, operator: TagOperatorValue.Equals };
          query.problemTags = _.uniqWith([...query.problemTags, newTag], _.isEqual);
        } else {
          // Legacy free-text tags filter (queried with the Equals operator)
          const tagFilter = query.tags?.filter!;
          let targetTags = parseTags(tagFilter);
          const newTag = { tag: tag.tag, value: tag.value };
          targetTags.push(newTag);
          targetTags = _.uniqWith(targetTags, _.isEqual);
          const newFilter = tagsToString(targetTags);
          query.tags!.filter = newFilter;
        }
        updated = true;
      }
    }
    if (updated) {
      // TODO: investigate is it possible to handle this event
      const event = new ZBXQueryUpdatedEvent(targets);
      props.eventBus.publish(event);
    }
  };

  const removeTagFilter = (tag: ZBXTag, datasource: DataSourceRef) => {
    const matchTag = (t: ZBXTag) => t.tag === tag.tag && t.value === tag.value;
    const originalTargets = data.request?.targets!;
    const targets = _.cloneDeep(originalTargets);
    let updated = false;
    for (const target of targets) {
      if (target.datasource?.uid === datasource?.uid || target.datasource === datasource) {
        const query = target as ZabbixMetricsQuery;
        if (query.problemTags) {
          // Structured tag filters (query schema 13+). Match by tag and value, whatever the operator.
          query.problemTags = query.problemTags.filter((t) => !matchTag(t));
        } else {
          const tagFilter = query.tags?.filter!;
          let targetTags = parseTags(tagFilter);
          _.remove(targetTags, matchTag);
          targetTags = _.uniqWith(targetTags, _.isEqual);
          const newFilter = tagsToString(targetTags);
          query.tags!.filter = newFilter;
        }
        updated = true;
      }
    }
    if (updated) {
      // TODO: investigate is it possible to handle this event
      const event = new ZBXQueryUpdatedEvent(targets);
      props.eventBus.publish(event);
    }
  };

  const getProblemEvents = async (problem: ProblemDTO) => {
    const triggerids = [problem.triggerid];
    const timeFrom = Math.ceil(dateMath.toDateTime(timeRange.from, {}).unix());
    const timeTo = Math.ceil(dateMath.toDateTime(timeRange.to, {}).unix());
    const ds: any = await getDataSourceInstance(problem.datasource);
    return ds.zabbix.getEvents(triggerids, timeFrom, timeTo, [0, 1], PROBLEM_EVENTS_LIMIT);
  };

  const getProblemAlerts = async (problem: ProblemDTO) => {
    if (!problem.eventid) {
      return Promise.resolve([]);
    }
    const eventids = [problem.eventid];
    const ds: any = await getDataSourceInstance(problem.datasource);
    return ds.zabbix.getEventAlerts(eventids);
  };

  const getScripts = async (problem: ProblemDTO) => {
    const hostid = problem.hosts?.length ? problem.hosts[0].hostid : null;
    const ds: any = await getDataSourceInstance(problem.datasource);
    return ds.zabbix.getScripts([hostid]);
  };

  const onExecuteScript = async (
    problem: ProblemDTO,
    scriptid: string,
    scope: string
  ): Promise<APIExecuteScriptResponse> => {
    const hostid = problem.hosts?.length ? problem.hosts[0].hostid : null;
    const ds: any = await getDataSourceInstance(problem.datasource);

    switch (scope) {
      case '4': // Event action
        return ds.zabbix.executeScript(scriptid, undefined, problem.eventid);
      case '2': // Host action
        return ds.zabbix.executeScript(scriptid, hostid, undefined);
      default:
        return ds.zabbix.executeScript(scriptid);
    }
  };

  const acknowledge = async (
    datasource: ProblemDTO['datasource'],
    eventid: string | string[],
    data: AckProblemData
  ) => {
    const { message, action, severity, suppress_until, cause_eventid } = data;
    const grafana_user = config.bootData.user.name;
    const ack_message = grafana_user + ' (Grafana): ' + message;
    const ds: any = await getDataSourceInstance(datasource);
    const userIsEditor =
      config.bootData.user.isGrafanaAdmin ||
      config.bootData.user.orgRole === OrgRole.Editor ||
      config.bootData.user.orgRole === OrgRole.Admin;
    if (ds.disableReadOnlyUsersAck && !userIsEditor) {
      throw new Error('You have no permissions to acknowledge events.');
    }
    return ds.zabbix.acknowledgeEvent(eventid, ack_message, action, severity, suppress_until, cause_eventid);
  };

  const onProblemAck = async (problem: ProblemDTO, data: AckProblemData) => {
    if (!problem.eventid) {
      return { message: 'Trigger has no events. Nothing to acknowledge.' };
    }
    return acknowledge(problem.datasource, problem.eventid, data);
  };

  // Problems must belong to the same data source
  const onProblemsAck = (problems: ProblemDTO[], data: AckProblemData) =>
    acknowledge(
      problems[0].datasource,
      problems.map((problem) => problem.eventid),
      data
    );

  const onPageSizeChange = (pageSize: number, pageIndex?: number) => {
    onOptionsChange({ ...options, pageSize });
  };

  const onColumnResize = (newResized: RTResized) => {
    onOptionsChange({ ...options, resizedColumns: newResized });
  };

  const onTagClick = (tag: ZBXTag, datasource: DataSourceRef, ctrlKey?: boolean, shiftKey?: boolean) => {
    if (ctrlKey || shiftKey) {
      removeTagFilter(tag, datasource);
    } else {
      addTagFilter(tag, datasource);
    }
  };

  const renderList = () => {
    const fontSize = parseInt(options.fontSize.slice(0, options.fontSize.length - 1), 10);
    const fontSizeProp = fontSize && fontSize !== 100 ? fontSize : undefined;

    return (
      <AlertList
        problems={problems}
        panelOptions={effectiveOptions}
        pageSize={options.pageSize}
        fontSize={fontSizeProp}
        timeZone={timeZone}
        onProblemAck={onProblemAck}
        onTagClick={onTagClick}
      />
    );
  };

  const renderTable = () => {
    const fontSize = parseInt(options.fontSize.slice(0, options.fontSize.length - 1), 10);
    const fontSizeProp = fontSize && fontSize !== 100 ? fontSize : undefined;

    return (
      <ProblemList
        problems={problems}
        panelOptions={effectiveOptions}
        pageSize={options.pageSize}
        fontSize={fontSizeProp}
        timeRange={timeRange}
        timeZone={timeZone}
        getProblemEvents={getProblemEvents}
        getProblemAlerts={getProblemAlerts}
        getScripts={getScripts}
        onExecuteScript={onExecuteScript}
        onProblemAck={onProblemAck}
        onProblemsAck={onProblemsAck}
        onColumnResize={onColumnResize}
        onPageSizeChange={onPageSizeChange}
        onTagClick={onTagClick}
      />
    );
  };

  // Keyed on the data and the options that shape the list, so the array
  // identity is stable across unrelated re-renders (resize, column changes)
  // and the sound alerts effect fires only when the problems can have changed.
  const problems = useMemo(
    () => prepareProblems(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- prepareProblems reads only these inputs
    [data, showTriggers, sortProblems, triggerSeverity, options.allowDangerousHTML]
  );
  useSoundAlerts(problems, options, data.state === LoadingState.Done);

  return (
    <>
      {layout === 'list' && renderList()}
      {layout === 'table' && renderTable()}
    </>
  );
};
