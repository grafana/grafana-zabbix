import React from 'react';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ProblemDTO } from '../../../datasource/types';
import { ZBX_ACK_ACTION_ACK, ZBX_ACK_ACTION_ADD_MESSAGE } from '../../../datasource/constants';
import { BulkAcknowledge, isSelectable, useProblemSelection } from './BulkAcknowledge';

const problem = (eventid: string | undefined, uid = 'zabbix-a') =>
  ({ eventid, name: `Problem ${eventid}`, datasource: { uid }, showAckButton: true }) as ProblemDTO;

describe('useProblemSelection', () => {
  it('keeps the same problems selected when a refresh reorders them', () => {
    const { result, rerender } = renderHook(({ problems }) => useProblemSelection(problems), {
      initialProps: { problems: [problem('1'), problem('2')] },
    });

    act(() => result.current.toggle([problem('1')], true));
    rerender({ problems: [problem('3'), problem('2'), problem('1')] });

    expect(result.current.selected.map((p) => p.eventid)).toEqual(['1']);
  });

  it('drops a selected problem that is no longer in the panel', () => {
    const { result, rerender } = renderHook(({ problems }) => useProblemSelection(problems), {
      initialProps: { problems: [problem('1'), problem('2')] },
    });

    act(() => result.current.toggle([problem('1'), problem('2')], true));
    rerender({ problems: [problem('2')] });

    expect(result.current.selected.map((p) => p.eventid)).toEqual(['2']);
  });

  it('tells apart problems with the same event ID from different data sources', () => {
    const problems = [problem('1', 'zabbix-a'), problem('1', 'zabbix-b')];
    const { result } = renderHook(() => useProblemSelection(problems));

    act(() => result.current.toggle([problems[1]], true));

    expect(result.current.isSelected(problems[0])).toBe(false);
    expect(result.current.isSelected(problems[1])).toBe(true);
  });

  it('counts a problem returned by two queries once', () => {
    const { result } = renderHook(() => useProblemSelection([problem('1'), problem('1')]));

    act(() => result.current.toggle([problem('1')], true));

    expect(result.current.selected).toHaveLength(1);
  });

  it('ignores problems without an event', () => {
    const { result } = renderHook(() => useProblemSelection([problem(undefined)]));

    act(() => result.current.toggle([problem(undefined)], true));

    expect(result.current.selected).toEqual([]);
  });
});

describe('isSelectable', () => {
  it('requires an event and the permission to acknowledge it', () => {
    expect(isSelectable(problem('1'))).toBe(true);
    expect(isSelectable(problem(undefined))).toBe(false);
    expect(isSelectable({ ...problem('1'), showAckButton: false })).toBe(false);
  });
});

describe('BulkAcknowledge', () => {
  const setup = (selected: ProblemDTO[], onAcknowledge = jest.fn().mockResolvedValue({})) => {
    const onAcknowledged = jest.fn();
    render(<BulkAcknowledge selected={selected} onAcknowledge={onAcknowledge} onAcknowledged={onAcknowledged} />);
    return { onAcknowledge, onAcknowledged, user: userEvent.setup() };
  };

  const submit = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole('button', { name: /^Acknowledge selected/ }));
    await user.type(screen.getByPlaceholderText('Message'), 'on it');
    await user.click(screen.getByRole('checkbox', { name: 'Acknowledge' }));
    await user.click(screen.getByRole('button', { name: 'Update' }));
  };

  it('is disabled while nothing is selected', () => {
    setup([]);
    expect(screen.getByRole('button', { name: 'Acknowledge selected (0)' })).toBeDisabled();
  });

  it('sends one request per data source and closes the dialog', async () => {
    const [a1, a2, b1] = [problem('1'), problem('2'), problem('1', 'zabbix-b')];
    const { onAcknowledge, onAcknowledged, user } = setup([a1, b1, a2]);

    await submit(user);

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const data = { message: 'on it', action: ZBX_ACK_ACTION_ADD_MESSAGE + ZBX_ACK_ACTION_ACK };
    expect(onAcknowledge.mock.calls).toEqual([
      [[a1, a2], data],
      [[b1], data],
    ]);
    expect(onAcknowledged.mock.calls).toEqual([[[a1, a2]], [[b1]]]);
  });

  it('keeps the dialog open with the error and retries only the data source that failed', async () => {
    const [a1, b1] = [problem('1'), problem('1', 'zabbix-b')];
    const onAcknowledge = jest
      .fn()
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error('No permissions to referred object'))
      .mockResolvedValue({});
    const { onAcknowledged, user } = setup([a1, b1], onAcknowledge);

    await submit(user);

    expect(await screen.findByText('No permissions to referred object')).toBeInTheDocument();
    expect(screen.getByText('Update 1 problem')).toBeInTheDocument();
    expect(onAcknowledged.mock.calls).toEqual([[[a1]]]);

    await user.click(screen.getByRole('button', { name: 'Update' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(onAcknowledge).toHaveBeenCalledTimes(3);
    expect(onAcknowledge.mock.calls[2][0]).toEqual([b1]);
  });
});
