import { getAckModalActionProps, getCauseEventOptions, isManuallySuppressed, isSymptomEvent } from './utils';
import { ProblemDTO } from '../datasource/types';

const createProblem = (overrides: Partial<ProblemDTO> = {}): ProblemDTO => ({
  eventid: '10',
  name: 'Test problem',
  timestamp: 1700000000,
  acknowledged: '0',
  suppressed: '0',
  cause_eventid: '0',
  manual_close: '1',
  actionCapabilities: { unacknowledge: true, suppress: true, rank: true },
  ...overrides,
});

describe('isSymptomEvent', () => {
  it('is false for a cause problem (cause_eventid is 0)', () => {
    expect(isSymptomEvent(createProblem({ cause_eventid: '0' }))).toBe(false);
  });

  it('is false when cause_eventid is missing (Zabbix < 6.4)', () => {
    expect(isSymptomEvent(createProblem({ cause_eventid: undefined }))).toBe(false);
  });

  it('is true when the problem points to a cause event', () => {
    expect(isSymptomEvent(createProblem({ cause_eventid: '42' }))).toBe(true);
  });
});

describe('getCauseEventOptions', () => {
  it('offers other cause problems but not the problem itself or symptoms', () => {
    const problem = createProblem();
    const panelProblems = [
      problem,
      createProblem({ eventid: '20', name: 'Other cause', host: 'host-b' }),
      createProblem({ eventid: '30', name: 'A symptom', cause_eventid: '20' }),
    ];

    expect(getCauseEventOptions(panelProblems, problem)).toEqual([
      { value: '20', label: 'host-b: Other cause (event 20)' },
    ]);
  });

  it('offers only problems from the same data source', () => {
    const zabbixA = { type: 'alexanderzobnin-zabbix-datasource', uid: 'zabbix-a' };
    const zabbixB = { type: 'alexanderzobnin-zabbix-datasource', uid: 'zabbix-b' };
    const problem = createProblem({ eventid: '10', datasource: zabbixA });
    const panelProblems = [
      problem,
      createProblem({ eventid: '20', name: 'Cause on A', datasource: { ...zabbixA } }),
      createProblem({ eventid: '30', name: 'Cause on B', datasource: zabbixB }),
      // Same event ID as the problem itself, but on the other server
      createProblem({ eventid: '10', name: 'Other server, same ID', datasource: zabbixB }),
    ];

    expect(getCauseEventOptions(panelProblems, problem).map((o) => o.value)).toEqual(['20']);
  });

  it('offers only problems from the same data source when data sources are names', () => {
    const problem = createProblem({ eventid: '10', datasource: 'Zabbix A' });
    const panelProblems = [
      problem,
      createProblem({ eventid: '20', datasource: 'Zabbix A' }),
      createProblem({ eventid: '30', datasource: 'Zabbix B' }),
    ];

    expect(getCauseEventOptions(panelProblems, problem).map((o) => o.value)).toEqual(['20']);
  });

  it('labels events of the same trigger apart by event ID', () => {
    const problem = createProblem({ eventid: '10' });
    const panelProblems = [
      problem,
      createProblem({ eventid: '20', name: 'Disk full', host: 'host-b' }),
      createProblem({ eventid: '21', name: 'Disk full', host: 'host-b' }),
    ];

    expect(getCauseEventOptions(panelProblems, problem).map((o) => o.label)).toEqual([
      'host-b: Disk full (event 20)',
      'host-b: Disk full (event 21)',
    ]);
  });

  it('returns an empty list when panel problems are not provided', () => {
    expect(getCauseEventOptions(undefined, createProblem())).toEqual([]);
  });
});

describe('getAckModalActionProps', () => {
  it('offers acknowledge and not unacknowledge for an unacknowledged problem', () => {
    const props = getAckModalActionProps(createProblem({ acknowledged: '0' }));
    expect(props.canAck).toBe(true);
    expect(props.canUnack).toBe(false);
  });

  it('offers unacknowledge and not acknowledge for an acknowledged problem', () => {
    const props = getAckModalActionProps(createProblem({ acknowledged: '1' }));
    expect(props.canAck).toBe(false);
    expect(props.canUnack).toBe(true);
  });

  it('offers suppress and not unsuppress for a problem which is not suppressed', () => {
    const props = getAckModalActionProps(createProblem({ suppressed: '0' }));
    expect(props.canSuppress).toBe(true);
    expect(props.canUnsuppress).toBe(false);
  });

  it('offers unsuppress and not suppress for a manually suppressed problem', () => {
    const props = getAckModalActionProps(
      createProblem({ suppressed: '1', suppression_data: [{ maintenanceid: '0', userid: '1', suppress_until: '0' }] })
    );
    expect(props.canSuppress).toBe(false);
    expect(props.canUnsuppress).toBe(true);
  });

  it('offers suppress and not unsuppress for a problem suppressed only by maintenance', () => {
    // Unsuppress can't end a maintenance, so it must not be offered
    const props = getAckModalActionProps(
      createProblem({
        suppressed: '1',
        suppression_data: [{ maintenanceid: '5', userid: '0', suppress_until: '1800000000' }],
      })
    );
    expect(props.canSuppress).toBe(true);
    expect(props.canUnsuppress).toBe(false);
  });

  it('offers unsuppress for a problem suppressed both by maintenance and manually', () => {
    const props = getAckModalActionProps(
      createProblem({
        suppressed: '1',
        suppression_data: [
          { maintenanceid: '5', userid: '0', suppress_until: '1800000000' },
          { maintenanceid: '0', userid: '1', suppress_until: '0' },
        ],
      })
    );
    expect(props.canSuppress).toBe(false);
    expect(props.canUnsuppress).toBe(true);
  });

  it('offers rank as symptom and not rank as cause for a cause problem', () => {
    const props = getAckModalActionProps(createProblem({ cause_eventid: '0' }));
    expect(props.canRankAsSymptom).toBe(true);
    expect(props.canRankAsCause).toBe(false);
  });

  it('offers rank as cause and not rank as symptom for a symptom problem', () => {
    const props = getAckModalActionProps(createProblem({ cause_eventid: '42' }));
    expect(props.canRankAsCause).toBe(true);
    expect(props.canRankAsSymptom).toBe(false);
  });

  it('disables version-gated actions when the server does not support them', () => {
    const props = getAckModalActionProps(
      createProblem({
        acknowledged: '1',
        suppressed: '1',
        actionCapabilities: { unacknowledge: false, suppress: false, rank: false },
      })
    );
    expect(props.canUnack).toBe(false);
    expect(props.canSuppress).toBe(false);
    expect(props.canUnsuppress).toBe(false);
    expect(props.canRankAsCause).toBe(false);
    expect(props.canRankAsSymptom).toBe(false);
  });

  it('disables version-gated actions when capabilities are missing entirely', () => {
    const props = getAckModalActionProps(createProblem({ acknowledged: '1', actionCapabilities: undefined }));
    expect(props.canUnack).toBe(false);
    expect(props.canSuppress).toBe(false);
    expect(props.canRankAsSymptom).toBe(false);
  });

  it('maps manual_close to canClose', () => {
    expect(getAckModalActionProps(createProblem({ manual_close: '1' })).canClose).toBe(true);
    expect(getAckModalActionProps(createProblem({ manual_close: '0' })).canClose).toBe(false);
  });
});

describe('isManuallySuppressed', () => {
  it('is true when a suppression entry has a user', () => {
    expect(
      isManuallySuppressed(
        createProblem({ suppression_data: [{ maintenanceid: '0', userid: '1', suppress_until: '0' }] })
      )
    ).toBe(true);
  });

  it('is false for a maintenance suppression (userid 0)', () => {
    expect(
      isManuallySuppressed(
        createProblem({
          suppressed: '1',
          suppression_data: [{ maintenanceid: '5', userid: '0', suppress_until: '1800000000' }],
        })
      )
    ).toBe(false);
  });

  it('is false when suppression data is missing, even if suppressed is set', () => {
    expect(isManuallySuppressed(createProblem({ suppressed: '1', suppression_data: undefined }))).toBe(false);
    expect(isManuallySuppressed(createProblem({ suppressed: '1', suppression_data: [] }))).toBe(false);
  });
});
