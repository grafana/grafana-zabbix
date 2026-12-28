import {
  addTriggerHostIps,
  addTriggerHostProxy,
  expandItemMacros,
  expandUserMacros,
  filterTriggersPre,
  hasUserMacro,
  joinTriggersWithEvents,
  joinTriggersWithProblems,
  setActionCapabilities,
  setMaintenanceStatus,
  sortProblems,
} from './problemsHandler';
import { ProblemDTO, ZBXHost } from './types';

describe('addTriggerHostIps', () => {
  const problem = (hostid?: string): { hosts: ZBXHost[] } => ({
    hosts: hostid ? [{ hostid, name: `Host ${hostid}`, host: `host-${hostid}` }] : [],
  });

  it('sets the IP of a single IP-based interface', () => {
    const problems = [problem('10001')];
    const hostInterfaces = [{ hostid: '10001', interfaces: [{ ip: '192.168.1.10', useip: '1' }] }];

    addTriggerHostIps(problems, hostInterfaces);
    expect(problems[0].hosts[0].hostIp).toBe('192.168.1.10');
  });

  it('joins multiple IP-based interfaces comma-separated', () => {
    const problems = [problem('10001')];
    const hostInterfaces = [
      {
        hostid: '10001',
        interfaces: [
          { ip: '192.168.1.10', useip: '1' },
          { ip: '10.0.0.5', useip: '1' },
        ],
      },
    ];

    addTriggerHostIps(problems, hostInterfaces);
    expect(problems[0].hosts[0].hostIp).toBe('192.168.1.10, 10.0.0.5');
  });

  it('sets an empty string when the host has no interfaces', () => {
    const problems = [problem('10001')];
    const hostInterfaces = [{ hostid: '10001', interfaces: [] }];

    addTriggerHostIps(problems, hostInterfaces);
    expect(problems[0].hosts[0].hostIp).toBe('');
  });

  it('sets an empty string when interfaces connect via DNS instead of IP', () => {
    const problems = [problem('10001')];
    const hostInterfaces = [
      { hostid: '10001', interfaces: [{ ip: '192.168.1.10', dns: 'server.example.com', useip: '0' }] },
    ];

    addTriggerHostIps(problems, hostInterfaces);
    expect(problems[0].hosts[0].hostIp).toBe('');
  });

  it('skips DNS-based and empty-IP interfaces but keeps IP-based ones', () => {
    const problems = [problem('10001')];
    const hostInterfaces = [
      {
        hostid: '10001',
        interfaces: [
          { ip: '', dns: 'server.example.com', useip: '0' },
          { ip: '192.168.1.10', useip: '1' },
          { ip: '', useip: '1' },
        ],
      },
    ];

    addTriggerHostIps(problems, hostInterfaces);
    expect(problems[0].hosts[0].hostIp).toBe('192.168.1.10');
  });

  it('sets an empty string when the host is missing from the interfaces response', () => {
    const problems = [problem('10001')];

    addTriggerHostIps(problems, []);
    expect(problems[0].hosts[0].hostIp).toBe('');
  });

  it('ignores problems without hosts', () => {
    const problems = [problem(undefined)];

    expect(() => addTriggerHostIps(problems, [])).not.toThrow();
    expect(problems[0].hosts).toHaveLength(0);
  });

  it('maps interfaces to the matching host of each problem', () => {
    const problems = [problem('10001'), problem('10002')];
    const hostInterfaces = [
      { hostid: '10001', interfaces: [{ ip: '192.168.1.10', useip: '1' }] },
      { hostid: '10002', interfaces: [{ ip: '10.0.0.5', useip: '1' }] },
    ];

    addTriggerHostIps(problems, hostInterfaces);
    expect(problems[0].hosts[0].hostIp).toBe('192.168.1.10');
    expect(problems[1].hosts[0].hostIp).toBe('10.0.0.5');
  });
});

describe('expandItemMacros', () => {
  const item = (historicalValue?: string, originalLastvalue?: string) => ({ historicalValue, originalLastvalue });

  describe('{ITEM.VALUE}', () => {
    it('replaces with historicalValue when available', () => {
      expect(expandItemMacros('Value: {ITEM.VALUE}', [item('12', '7')])).toBe('Value: 12');
    });

    it('falls back to originalLastvalue when historicalValue is undefined', () => {
      expect(expandItemMacros('Value: {ITEM.VALUE}', [item(undefined, '7')])).toBe('Value: 7');
    });

    it('replaces all occurrences', () => {
      expect(expandItemMacros('{ITEM.VALUE} / {ITEM.VALUE}', [item('12', '7')])).toBe('12 / 12');
    });
  });

  describe('{ITEM.LASTVALUE}', () => {
    it('always uses originalLastvalue, not historicalValue', () => {
      expect(expandItemMacros('Last: {ITEM.LASTVALUE}', [item('12', '7')])).toBe('Last: 7');
    });

    it('expands to empty string when originalLastvalue is undefined', () => {
      expect(expandItemMacros('Last: {ITEM.LASTVALUE}', [item('12', undefined)])).toBe('Last: ');
    });
  });

  it('expands both macros in the same string with different values', () => {
    const result = expandItemMacros('Value received: {ITEM.VALUE} / Last value received: {ITEM.LASTVALUE}', [
      item('12', '7'),
    ]);
    expect(result).toBe('Value received: 12 / Last value received: 7');
  });

  describe('indexed macros', () => {
    it('expands {ITEM1.VALUE} for first item', () => {
      expect(expandItemMacros('{ITEM1.VALUE}', [item('4', '7'), item('9', '7')])).toBe('4');
    });

    it('expands {ITEM2.VALUE} for second item', () => {
      expect(expandItemMacros('{ITEM2.VALUE}', [item('4', '7'), item('9', '7')])).toBe('9');
    });

    it('expands {ITEM2.LASTVALUE} for second item', () => {
      expect(expandItemMacros('{ITEM2.LASTVALUE}', [item('4', '3'), item('9', '7')])).toBe('7');
    });
  });

  describe('edge cases', () => {
    it('returns empty string unchanged', () => {
      expect(expandItemMacros('', [item('12', '7')])).toBe('');
    });

    it('returns text unchanged when items array is empty', () => {
      expect(expandItemMacros('Value: {ITEM.VALUE}', [])).toBe('Value: {ITEM.VALUE}');
    });

    it('returns text unchanged when no macros present', () => {
      expect(expandItemMacros('no macros here', [item('12', '7')])).toBe('no macros here');
    });

    it('handles undefined text', () => {
      expect(expandItemMacros(undefined as any, [item('12', '7')])).toBeUndefined();
    });
  });
});

describe('hasUserMacro', () => {
  it('returns true when text contains a {$MACRO}', () => {
    expect(hasUserMacro('Contact: {$CONTACT}')).toBe(true);
  });

  it('returns true for macros with digits, underscores, and dots', () => {
    expect(hasUserMacro('{$DB.HOST_1}')).toBe(true);
  });

  it('returns false when no macro is present', () => {
    expect(hasUserMacro('plain text')).toBe(false);
  });

  it('returns false for empty or undefined text', () => {
    expect(hasUserMacro('')).toBe(false);
    expect(hasUserMacro(undefined as any)).toBe(false);
  });

  it('returns false for {ITEM.VALUE}-style macros', () => {
    expect(hasUserMacro('{ITEM.VALUE} / {HOST.NAME}')).toBe(false);
  });
});

describe('expandUserMacros', () => {
  const hostMacro = (macro: string, value: string, hostid: string) => ({ macro, value, hostid });
  const globalMacro = (macro: string, value: string) => ({ macro, value });

  it('replaces a host macro with its value', () => {
    const result = expandUserMacros('Contact: {$CONTACT}', [hostMacro('{$CONTACT}', 'Pepe', '10')], [], ['10']);
    expect(result).toBe('Contact: Pepe');
  });

  it('replaces multiple distinct macros in the same string', () => {
    const result = expandUserMacros(
      'CONTACT: {$CONTACT} VERSION: {$VERSION}',
      [hostMacro('{$CONTACT}', 'Pepe', '10'), hostMacro('{$VERSION}', '6.4.1', '10')],
      [],
      ['10']
    );
    expect(result).toBe('CONTACT: Pepe VERSION: 6.4.1');
  });

  it('replaces every occurrence of the same macro', () => {
    const result = expandUserMacros('{$CONTACT}/{$CONTACT}', [hostMacro('{$CONTACT}', 'Pepe', '10')], [], ['10']);
    expect(result).toBe('Pepe/Pepe');
  });

  it('falls back to global macros when no host macro matches', () => {
    const result = expandUserMacros('Region: {$REGION}', [], [globalMacro('{$REGION}', 'eu-west')], ['10']);
    expect(result).toBe('Region: eu-west');
  });

  it('prefers host macro over global macro of the same name', () => {
    const result = expandUserMacros(
      '{$ENV}',
      [hostMacro('{$ENV}', 'prod', '10')],
      [globalMacro('{$ENV}', 'global')],
      ['10']
    );
    expect(result).toBe('prod');
  });

  it('ignores host macros whose hostid is not in the problem hosts', () => {
    const result = expandUserMacros('{$CONTACT}', [hostMacro('{$CONTACT}', 'Pepe', '99')], [], ['10']);
    expect(result).toBe('{$CONTACT}');
  });

  it('leaves the raw macro unchanged when no definition is found', () => {
    expect(expandUserMacros('{$UNKNOWN}', [], [], ['10'])).toBe('{$UNKNOWN}');
  });

  it('leaves the raw macro unchanged when the macro value is null (secret)', () => {
    const result = expandUserMacros(
      '{$SECRET}',
      [{ macro: '{$SECRET}', value: null as any, hostid: '10' }],
      [],
      ['10']
    );
    expect(result).toBe('{$SECRET}');
  });

  it('does not fall back to a global macro when a secret or vault host macro wins', () => {
    const globals = [globalMacro('{$SECRET}', 'global'), globalMacro('{$VAULT}', 'global')];
    const hosts = [
      { macro: '{$SECRET}', hostid: '10', type: '1' },
      { macro: '{$VAULT}', value: 'secret/zabbix:password', hostid: '10', type: '2' },
    ];
    expect(expandUserMacros('{$SECRET} {$VAULT}', hosts, globals, ['10'])).toBe('{$SECRET} {$VAULT}');
  });

  it('returns the text unchanged when it contains no macros', () => {
    expect(expandUserMacros('no macros here', [], [], [])).toBe('no macros here');
  });

  it('returns empty/undefined text unchanged', () => {
    expect(expandUserMacros('', [], [], [])).toBe('');
    expect(expandUserMacros(undefined as any, [], [], [])).toBeUndefined();
  });
});

describe('filterTriggersPre', () => {
  const target = (filter: string) => ({ trigger: { filter }, options: { hostsInMaintenance: true } });

  it('matches on the problem name with an exact filter', () => {
    const problems: any[] = [
      { name: 'High CPU load', description: 'High CPU load' },
      { name: 'Low disk space', description: 'Low disk space' },
    ];

    const result = filterTriggersPre(problems, target('High CPU load'));

    expect(result.map((p) => p.name)).toEqual(['High CPU load']);
  });

  it('matches on the problem name with a regex filter', () => {
    const problems: any[] = [
      { name: 'Unavailable by ICMP', description: 'Unavailable by ICMP' },
      { name: 'High CPU load', description: 'High CPU load' },
    ];

    const result = filterTriggersPre(problems, target('/ICMP/'));

    expect(result.map((p) => p.name)).toEqual(['Unavailable by ICMP']);
  });

  it('matches on name, not description, when the two diverge (event.get path)', () => {
    // On the events/history path, `name` is the event name (macro values frozen at
    // event time) while `description` is the trigger name expanded with CURRENT
    // values. The server-side search narrows on `name`, so the client filter must
    // match the same field or rows get silently dropped.
    const problems: any[] = [
      { name: 'Load on server1 is 95%', description: 'Load on server1 is 97%' },
      { name: 'Disk full on server2', description: 'Disk full on server2' },
    ];

    const result = filterTriggersPre(problems, target('/Load on server1 is 95%/'));

    expect(result.map((p) => p.name)).toEqual(['Load on server1 is 95%']);
  });

  it('keeps problems with a missing name only when the filter is empty', () => {
    const problems: any[] = [{ description: 'orphan' }, { name: 'High CPU load' }];

    expect(filterTriggersPre(problems, target('High CPU load')).length).toBe(1);
    expect(filterTriggersPre(problems, target('')).length).toBe(2);
  });
});

describe('suppressed problems', () => {
  const target = (hostsInMaintenance: boolean) => ({ trigger: { filter: '' }, options: { hostsInMaintenance } });
  const problems = (): any[] => [
    // Manual suppression (Zabbix 6.2+): suppression_data carries the user, no maintenance.
    { name: 'Manually suppressed', suppressed: '1', suppression_data: [{ maintenanceid: '0', userid: '1' }] },
    { name: 'Maintenance', suppressed: '1', suppression_data: [{ maintenanceid: '3', userid: '0' }] },
    { name: 'Normal', suppressed: '0', suppression_data: [] },
  ];

  it('hides every suppressed problem when the option is off', () => {
    const result = filterTriggersPre(setMaintenanceStatus(problems()), target(false));
    expect(result.map((p) => p.name)).toEqual(['Normal']);
  });

  it('shows suppressed problems when the option is on', () => {
    const result = filterTriggersPre(setMaintenanceStatus(problems()), target(true));
    expect(result.map((p) => p.name)).toEqual(['Manually suppressed', 'Maintenance', 'Normal']);
  });
});

describe('setActionCapabilities', () => {
  it('stamps the action capabilities on every problem', () => {
    const problems: any[] = [{ eventid: '1' }, { eventid: '2' }];
    const capabilities = { unacknowledge: true, suppress: true, rank: false };

    const result = setActionCapabilities(problems, capabilities);

    expect(result).toHaveLength(2);
    result.forEach((problem) => {
      expect(problem.actionCapabilities).toEqual({ unacknowledge: true, suppress: true, rank: false });
    });
  });
});

describe('joinTriggersWithEvents', () => {
  it('carries suppression data so manual suppression can be told apart from maintenance', () => {
    const suppressionData = [{ maintenanceid: '0', userid: '1', suppress_until: '0' }];
    const events: any[] = [
      { eventid: '10', objectid: '1', clock: '1700000000', suppressed: '1', suppression_data: suppressionData },
    ];
    const triggers: any = { 1: { description: 'High CPU load' } };

    const result = joinTriggersWithEvents(events, triggers, {});

    expect(result).toHaveLength(1);
    expect(result[0].suppression_data).toEqual(suppressionData);
  });

  it('carries ns so events in the same second can be matched to their own item value', () => {
    const events: any[] = [{ eventid: '10', objectid: '1', clock: '1700000000', ns: '500000001' }];
    const triggers: any = { 1: { description: 'High CPU load' } };

    const result = joinTriggersWithEvents(events, triggers, {});

    expect(result[0].ns).toBe('500000001');
  });
});

describe('joinTriggersWithProblems', () => {
  it('carries ns so problems in the same second can be matched to their own item value', () => {
    const problems: any[] = [{ eventid: '10', objectid: '1', clock: '1700000000', ns: '500000001' }];
    const triggers: any = { 1: { description: 'High CPU load' } };

    const result = joinTriggersWithProblems(problems, triggers);

    expect(result[0].ns).toBe('500000001');
  });
});

describe('addTriggerHostProxy', () => {
  it.each([
    ['before Zabbix 7.0', { proxy_hostid: '10101' }, { proxyid: '10101', host: 'proxy-eu' }],
    ['from Zabbix 7.0', { proxyid: '10101' }, { proxyid: '10101', name: 'proxy-eu' }],
  ])('sets the proxy name %s', (_name, hostProxy, proxy) => {
    const triggers = [{ hosts: [{ hostid: '1', name: 'web-01', ...hostProxy }] }];

    addTriggerHostProxy(triggers, { '10101': proxy });

    expect(triggers[0].hosts[0]).toMatchObject({ proxy: 'proxy-eu' });
  });
});

describe('sortProblems', () => {
  const problem = (eventid: string, severity: string, timestamp: number): ProblemDTO => ({
    eventid,
    severity,
    timestamp,
  });

  it.each(['severity', 'lastchange'])('orders event IDs of different lengths as numbers when sorting by %s', (sort) => {
    const sorted = sortProblems([problem('998', '3', 100), problem('1002', '3', 100)], {
      options: { sortProblems: sort },
    });

    expect(sorted.map((p) => p.eventid)).toEqual(['1002', '998']);
  });
});

describe('joinTriggersWithProblems', () => {
  it('copies cause_eventid from the problem to the DTO', () => {
    const problems: any[] = [
      {
        eventid: '10',
        objectid: '1',
        clock: '1700000000',
        cause_eventid: '42',
        name: 'High CPU load',
      },
    ];
    const triggers: any = { 1: { description: 'High CPU load' } };

    const result = joinTriggersWithProblems(problems, triggers);

    expect(result).toHaveLength(1);
    expect(result[0].cause_eventid).toBe('42');
  });
});
