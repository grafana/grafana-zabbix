import React from 'react';
import { render } from '@testing-library/react';
import { dateTime, LoadingState } from '@grafana/data';
import { config } from '@grafana/runtime';
import { getDataSourceInstance } from '@grafana/plugin-compat/datasources';
import { ProblemDTO } from '../datasource/types';
import { ProblemList, ProblemListProps } from './components/Problems/Problems';
import { ProblemsPanel } from './ProblemsPanel';
import { defaultPanelOptions } from './types';

jest.mock('@grafana/runtime', () => ({ config: { bootData: {} } }));
jest.mock('@grafana/plugin-compat/datasources', () => ({
  getDataSourceInstance: jest.fn(),
  getDataSourceInstanceSettings: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('./components/Problems/Problems', () => ({ ProblemList: jest.fn(() => null) }));

describe('ProblemsPanel acknowledge', () => {
  const problems = ['1', '2'].map((eventid) => ({ eventid, datasource: { uid: 'zabbix' } }) as ProblemDTO);
  const data = { message: 'on it', action: 6 };
  const acknowledgeEvent = jest.fn().mockResolvedValue({ eventids: ['1', '2'] });

  const setup = (orgRole: string, disableReadOnlyUsersAck: boolean): ProblemListProps => {
    config.bootData.user = { name: 'jane', orgRole, isGrafanaAdmin: false } as any;
    jest
      .mocked(getDataSourceInstance)
      .mockResolvedValue({ disableReadOnlyUsersAck, zabbix: { acknowledgeEvent } } as any);
    const timeRange = { from: dateTime(0), to: dateTime(1), raw: { from: 'now-1h', to: 'now' } };
    const props: any = {
      data: { series: [], state: LoadingState.Done, timeRange },
      options: { ...defaultPanelOptions, layout: 'table' },
      timeRange,
      timeZone: 'browser',
    };
    render(<ProblemsPanel {...props} />);
    return jest.mocked(ProblemList).mock.lastCall![0];
  };

  beforeEach(() => {
    acknowledgeEvent.mockClear();
  });

  it('sends the selected events in one request', async () => {
    await setup('Editor', true).onProblemsAck!(problems, data);

    expect(acknowledgeEvent).toHaveBeenCalledTimes(1);
    expect(acknowledgeEvent.mock.calls[0].slice(0, 3)).toEqual([['1', '2'], 'jane (Grafana): on it', 6]);
  });

  it('rejects the update when the data source does not allow viewers to acknowledge', async () => {
    const { onProblemAck, onProblemsAck } = setup('Viewer', true);

    await expect(onProblemAck!(problems[0], data)).rejects.toThrow('You have no permissions to acknowledge events.');
    await expect(onProblemsAck!(problems, data)).rejects.toThrow('You have no permissions to acknowledge events.');
    expect(acknowledgeEvent).not.toHaveBeenCalled();
  });

  it('lets viewers acknowledge when the data source allows it', async () => {
    await setup('Viewer', false).onProblemAck!(problems[0], data);

    expect(acknowledgeEvent.mock.calls[0][0]).toBe('1');
  });
});
