import React, { useState } from 'react';
import _ from 'lodash';
import { DataSourceRef } from '@grafana/schema';
import { Button } from '@grafana/ui';
import { ProblemDTO } from '../../../datasource/types';
import { AckModal, AckProblemData } from '../AckModal';

const getDataSourceKey = ({ datasource }: ProblemDTO) => (datasource as DataSourceRef)?.uid ?? String(datasource);

// Event IDs are only unique within their own Zabbix server
const getProblemKey = (problem: ProblemDTO) => `${getDataSourceKey(problem)}:${problem.eventid}`;

/** Same rule as the acknowledge button of a single problem */
export const isSelectable = (problem: ProblemDTO) => !!problem.eventid && !!problem.showAckButton;

export interface ProblemSelection {
  selected: ProblemDTO[];
  isSelected: (problem: ProblemDTO) => boolean;
  toggle: (problems: ProblemDTO[], checked: boolean) => void;
}

/** Selection keyed by event, so it follows the problems when a refresh adds, removes or reorders rows. */
export function useProblemSelection(problems: ProblemDTO[]): ProblemSelection {
  const [keys, setKeys] = useState<string[]>([]);
  const isSelected = (problem: ProblemDTO) => keys.includes(getProblemKey(problem));

  return {
    selected: _.uniqBy(problems.filter(isSelected), getProblemKey),
    isSelected,
    toggle: (toggled, checked) => {
      const toggledKeys = toggled.filter(isSelectable).map(getProblemKey);
      setKeys((prev) => (checked ? _.union(prev, toggledKeys) : _.difference(prev, toggledKeys)));
    },
  };
}

interface Props {
  selected: ProblemDTO[];
  /** Update problems which all belong to the same data source */
  onAcknowledge: (problems: ProblemDTO[], data: AckProblemData) => Promise<unknown>;
  /** Called with the problems of each data source that accepted the update */
  onAcknowledged: (problems: ProblemDTO[]) => void;
}

export const BulkAcknowledge = ({ selected, onAcknowledge, onAcknowledged }: Props) => {
  // Problems the open dialog applies to. A refresh must not change them under the user.
  const [targets, setTargets] = useState<ProblemDTO[]>();

  const onSubmit = async (data: AckProblemData) => {
    const groups = Object.values(_.groupBy(targets, getDataSourceKey));
    const results = await Promise.allSettled(groups.map((problems) => onAcknowledge(problems, data)));

    groups.filter((_group, i) => results[i].status === 'fulfilled').forEach((problems) => onAcknowledged(problems));

    const failure = results.find((result) => result.status === 'rejected');
    if (failure) {
      // Leave only the failed problems, so submitting again doesn't repeat the message on the others.
      // The dialog may have been cancelled meanwhile: don't reopen it.
      const failed = groups.filter((_group, i) => results[i].status === 'rejected').flat();
      setTargets((current) => current && failed);
      throw failure.reason;
    }
  };

  return (
    <>
      <Button icon="check" disabled={!selected.length} onClick={() => setTargets(selected)}>
        {`Acknowledge selected (${selected.length})`}
      </Button>
      {targets && (
        <AckModal
          title={`Update ${targets.length} ${targets.length === 1 ? 'problem' : 'problems'}`}
          onSubmit={onSubmit}
          onDismiss={() => setTargets(undefined)}
        />
      )}
    </>
  );
};
