import { ZabbixAPIConnector } from './zabbixAPIConnector';
import { HostTagOperatorValue, TagOperatorValue } from '../../../components/QueryEditor/types';
import { parseLegacyItemTags } from '../../../utils';
import { ZabbixTagEvalType } from 'datasource/types/query';

describe('Zabbix API connector', () => {
  const postResource = jest.fn();
  const resourceClient = { postResource };

  describe('item order', () => {
    beforeAll(() => {
      jest.spyOn(ZabbixAPIConnector.prototype, 'initVersion').mockResolvedValue('');
    });

    const hostsAndIDs = (items: any[]) => items.map((item) => `${item.hosts[0].name}:${item.itemid}`);

    // Zabbix 8.0 returns items sharing a name in arbitrary order, so the tie has to be broken in the plugin.
    it('should order items sharing a name by host name and then by itemid in getItems', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '8.0.0';
      zabbixAPIConnector.request = jest.fn().mockResolvedValue([
        { itemid: '9000271', name: 'CPU utilization', key_: 'system.cpu.util', hosts: [{ name: 'router-b' }] },
        { itemid: '9000281', name: 'CPU utilization', key_: 'system.cpu.util', hosts: [{ name: 'vm-c' }] },
        { itemid: '9000291', name: 'CPU utilization', key_: 'system.cpu.util', hosts: [{ name: 'router-a' }] },
        { itemid: '1000', name: 'Memory', key_: 'vm.memory.size[used]', hosts: [{ name: 'router-a' }] },
        { itemid: '999', name: 'Memory', key_: 'vm.memory.size[free]', hosts: [{ name: 'router-a' }] },
        { itemid: '998', name: 'Memory', key_: 'vm.memory.size[available]', hosts: [{ name: 'router-a' }] },
        { itemid: '5', name: 'memory', key_: 'vm.memory.size', hosts: [{ name: 'router-a' }] },
        { itemid: '4', name: 'Uptime', key_: 'system.uptime', hosts: [{ name: 'vm-c' }] },
      ]);

      const items = await zabbixAPIConnector.getItems(['1', '2', '3'], undefined, 'num');

      // The order of different names is kept as returned by the API ("memory" stays before "Uptime").
      expect(hostsAndIDs(items)).toEqual([
        'router-a:9000291',
        'router-b:9000271',
        'vm-c:9000281',
        'router-a:998',
        'router-a:999',
        'router-a:1000',
        'router-a:5',
        'vm-c:4',
      ]);
    });
  });
  describe('getHistory function', () => {
    const items = [{ itemid: '1', value_type: '2' }];
    const getParams = async (valueSearch?: string[]) => {
      const connector = new ZabbixAPIConnector('admin', true, resourceClient);
      connector.request = jest.fn().mockResolvedValue([]);
      await connector.getHistory(items, 100, 200, 10, 'DESC', valueSearch);
      return (connector.request as jest.Mock).mock.calls[0][1];
    };

    it('searches the value for a single text', async () => {
      const params = await getParams(['Failed']);
      expect(params.search).toEqual({ value: ['Failed'] });
      expect(params.searchByAny).toBeUndefined();
    });

    it('matches any of several texts', async () => {
      const params = await getParams(['Failed', 'Started']);
      expect(params.search).toEqual({ value: ['Failed', 'Started'] });
      expect(params.searchByAny).toBe(true);
    });

    it('does not search without texts', async () => {
      expect(await getParams()).not.toHaveProperty('search');
    });
  });

  describe('getProxies function', () => {
    beforeAll(() => {
      jest.spyOn(ZabbixAPIConnector.prototype, 'initVersion').mockResolvedValue('');
    });

    it('should send the name parameter to the request when version is 7 or greater for the getProxies', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '7.0.0';
      zabbixAPIConnector.request = jest.fn();

      await zabbixAPIConnector.getProxies();
      expect(zabbixAPIConnector.request).toHaveBeenCalledWith('proxy.get', { output: ['proxyid', 'name'] });
    });

    it('should send the host parameter when version is less than 7.0.0', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '6.0.0';
      zabbixAPIConnector.request = jest.fn();

      await zabbixAPIConnector.getProxies();
      expect(zabbixAPIConnector.request).toHaveBeenCalledWith('proxy.get', { output: ['proxyid', 'host'] });
    });

    it('should wait for the version before it builds the params', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.request = jest.fn();
      jest.spyOn(zabbixAPIConnector, 'initVersion').mockImplementation(async () => {
        zabbixAPIConnector.version = '7.0.0';
        return '7.0.0';
      });

      await zabbixAPIConnector.getProxies();
      expect(zabbixAPIConnector.request).toHaveBeenCalledWith('proxy.get', { output: ['proxyid', 'name'] });
    });

    it('should send the with_hosts parameter when version is 7.0+', () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '7.0.0';
      zabbixAPIConnector.request = jest.fn();

      zabbixAPIConnector.getGroups();
      expect(zabbixAPIConnector.request).toHaveBeenCalledWith('hostgroup.get', {
        output: ['name', 'groupid'],
        sortfield: 'name',
        with_hosts: true,
      });
    });

    it('should send the real_hosts parameter when version is <=6.0', () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '6.0.0';
      zabbixAPIConnector.request = jest.fn();

      zabbixAPIConnector.getGroups();
      expect(zabbixAPIConnector.request).toHaveBeenCalledWith('hostgroup.get', {
        output: ['name', 'groupid'],
        sortfield: 'name',
        real_hosts: true,
      });
    });

    it('should send the with_hosts parameter when version is >=6.2', () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '6.2.0';
      zabbixAPIConnector.request = jest.fn();

      zabbixAPIConnector.getGroups();
      expect(zabbixAPIConnector.request).toHaveBeenCalledWith('hostgroup.get', {
        output: ['name', 'groupid'],
        sortfield: 'name',
        with_hosts: true,
      });
    });
  });

  describe('getItems function', () => {
    const createConnector = () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '7.0.0';
      zabbixAPIConnector.request = jest.fn().mockResolvedValue([]);
      return zabbixAPIConnector;
    };

    it('should select tags and send no name search by default', async () => {
      const zabbixAPIConnector = createConnector();

      await zabbixAPIConnector.getItems(['1'], undefined, 'num');
      const params = (zabbixAPIConnector.request as jest.Mock).mock.calls[0][1];
      expect(params.selectTags).toBe('extend');
      expect(params.search).toBeUndefined();
      expect(params.searchByAny).toBeUndefined();
    });

    it('should search item names, keeping items with unexpanded macros', async () => {
      const zabbixAPIConnector = createConnector();

      await zabbixAPIConnector.getItems(['1'], undefined, undefined, undefined, { nameSearch: ['CPU', 'Memory'] });
      const params = (zabbixAPIConnector.request as jest.Mock).mock.calls[0][1];
      expect(params.search).toEqual({ name: ['CPU', 'Memory', '$'] });
      expect(params.searchByAny).toBe(true);
    });

    it('should skip tags when selectTags is false but still filter by tag', async () => {
      const zabbixAPIConnector = createConnector();

      await zabbixAPIConnector.getItems(['1'], undefined, undefined, parseLegacyItemTags('component: cpu'), {
        selectTags: false,
      });
      const params = (zabbixAPIConnector.request as jest.Mock).mock.calls[0][1];
      expect(params.selectTags).toBeUndefined();
      expect(params.tags).toEqual([{ tag: 'component', value: 'cpu', operator: '1' }]);
    });

    it.each([
      [undefined, 2],
      [ZabbixTagEvalType.Or, 2],
      [ZabbixTagEvalType.AndOr, 0],
    ])('should send evaltype for item tags with itemTagsEvalType=%s', async (itemTagsEvalType, expected) => {
      const zabbixAPIConnector = createConnector();

      await zabbixAPIConnector.getItems(['1'], undefined, undefined, parseLegacyItemTags('component: cpu, env: prod'), {
        itemTagsEvalType,
      });
      const params = (zabbixAPIConnector.request as jest.Mock).mock.calls[0][1];
      expect(params.evaltype).toBe(expected);
    });

    it('should send item tag operators and drop the value of Exists / Does not exist', async () => {
      const zabbixAPIConnector = createConnector();

      await zabbixAPIConnector.getItems(['1'], undefined, undefined, [
        { tag: 'env', value: 'pro', operator: TagOperatorValue.Contains },
        { tag: 'team', value: 'stale', operator: TagOperatorValue.Exists },
        { tag: 'legacy', value: '', operator: TagOperatorValue.DoesNotExist },
        { tag: '', value: 'x', operator: TagOperatorValue.Equals },
      ]);
      const params = (zabbixAPIConnector.request as jest.Mock).mock.calls[0][1];
      expect(params.tags).toEqual([
        { tag: 'env', value: 'pro', operator: '0' },
        { tag: 'team', operator: '4' },
        { tag: 'legacy', operator: '5' },
      ]);
    });

    it('should not filter by tag when no row has a tag name', async () => {
      const zabbixAPIConnector = createConnector();

      await zabbixAPIConnector.getItems(['1'], undefined, undefined, [
        { tag: '', value: '', operator: TagOperatorValue.Equals },
      ]);
      const params = (zabbixAPIConnector.request as jest.Mock).mock.calls[0][1];
      expect(params.tags).toBeUndefined();
      expect(params.evaltype).toBeUndefined();
    });
  });

  describe('getHostAlerts function', () => {
    it('should return number when count is enabled and acknowledged is 1 and version is 7 or greater', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '7.0.0';
      zabbixAPIConnector.request = jest.fn(() => Promise.resolve(triggers));

      const result = await zabbixAPIConnector.getHostAlerts(undefined, undefined, { count: true, acknowledged: 1 });
      expect(result).toBe(0);
    });
  });

  describe('getHostICAlerts function', () => {
    it('should return number when count is enabled and acknowledged is 1 and version is 7 or greater', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '7.0.0';
      zabbixAPIConnector.request = jest.fn(() => Promise.resolve(triggers));

      const result = await zabbixAPIConnector.getHostICAlerts(undefined, undefined, undefined, {
        count: true,
        acknowledged: 1,
      });
      expect(result).toBe(0);
    });
  });

  describe('getHostPCAlerts function', () => {
    it('should return number when count is enabled and acknowledged is 1 and version is 7 or greater', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '7.0.0';
      zabbixAPIConnector.request = jest.fn(() => Promise.resolve(triggers));

      const result = await zabbixAPIConnector.getHostPCAlerts(undefined, undefined, undefined, {
        count: true,
        acknowledged: 1,
      });
      expect(result).toBe(0);
    });
  });

  describe('getHostInterfaces', () => {
    it('requests interfaces via host.get with minimal output for the given hosts', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '7.0.0';
      zabbixAPIConnector.request = jest.fn();

      await zabbixAPIConnector.getHostInterfaces(['10001', '10002']);
      expect(zabbixAPIConnector.request).toHaveBeenCalledWith('host.get', {
        output: ['hostid'],
        hostids: ['10001', '10002'],
        selectInterfaces: ['ip', 'useip'],
      });
    });
  });

  describe('getProblems', () => {
    it('sends full filter payload with application ids when supported', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '7.0.0';
      zabbixAPIConnector.request = jest.fn(() => Promise.resolve([{ eventid: '1' }]));

      await zabbixAPIConnector.getProblems(['21'], ['31'], ['41'], true, {
        timeFrom: 100,
        timeTo: 200,
        recent: 'true',
        severities: [3, 4],
        limit: 50,
        acknowledged: 0,
        tags: [{ tag: 'service', value: 'foo' }],
        evaltype: 1,
      });

      expect(zabbixAPIConnector.request).toHaveBeenCalledWith('problem.get', {
        output: 'extend',
        selectAcknowledges: 'extend',
        selectSuppressionData: 'extend',
        selectTags: 'extend',
        source: '0',
        object: '0',
        sortfield: ['eventid'],
        sortorder: 'DESC',
        evaltype: 1,
        groupids: ['21'],
        hostids: ['31'],
        applicationids: ['41'],
        recent: 'true',
        severities: [3, 4],
        acknowledged: 0,
        tags: [{ tag: 'service', value: 'foo' }],
        limit: 50,
        time_from: 100,
        time_till: 200,
      });
    });

    it('omits applicationids when applications are unsupported', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '7.0.0';
      zabbixAPIConnector.request = jest.fn(() => Promise.resolve([{ eventid: '1' }]));

      await zabbixAPIConnector.getProblems(['21'], ['31'], ['41'], false, {});

      const [, params] = (zabbixAPIConnector.request as jest.Mock).mock.calls.at(-1)!;
      expect(params.applicationids).toBeUndefined();
    });

    it.each([true, false])('sends symptom=%s when version is 6.4 or greater', async (symptom) => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '6.4.0';
      zabbixAPIConnector.request = jest.fn(() => Promise.resolve([]));

      await zabbixAPIConnector.getProblems(['21'], ['31'], ['41'], false, { symptom });

      const [, params] = (zabbixAPIConnector.request as jest.Mock).mock.calls.at(-1)!;
      expect(params.symptom).toBe(symptom);
    });

    it.each([undefined, null])('omits symptom when it is %s', async (symptom) => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '7.0.0';
      zabbixAPIConnector.request = jest.fn(() => Promise.resolve([]));

      await zabbixAPIConnector.getProblems(['21'], ['31'], ['41'], false, { symptom });

      const [, params] = (zabbixAPIConnector.request as jest.Mock).mock.calls.at(-1)!;
      expect(params.symptom).toBeUndefined();
    });

    it('omits symptom when version is less than 6.4', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '6.2.0';
      zabbixAPIConnector.request = jest.fn(() => Promise.resolve([]));

      await zabbixAPIConnector.getProblems(['21'], ['31'], ['41'], false, { symptom: true });

      const [, params] = (zabbixAPIConnector.request as jest.Mock).mock.calls.at(-1)!;
      expect(params.symptom).toBeUndefined();
    });

    it('pushes a plain problem name to the API search parameter', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '7.0.0';
      zabbixAPIConnector.request = jest.fn(() => Promise.resolve([]));

      await zabbixAPIConnector.getProblems(['21'], ['31'], ['41'], false, { problemName: 'High CPU load' });

      const [, params] = (zabbixAPIConnector.request as jest.Mock).mock.calls.at(-1)!;
      expect(params.search).toEqual({ name: 'High CPU load' });
      expect(params.searchWildcardsEnabled).toBeUndefined();
    });

    it('enables wildcards when the problem name contains *', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '7.0.0';
      zabbixAPIConnector.request = jest.fn(() => Promise.resolve([]));

      await zabbixAPIConnector.getProblems(['21'], ['31'], ['41'], false, { problemName: 'CPU*' });

      const [, params] = (zabbixAPIConnector.request as jest.Mock).mock.calls.at(-1)!;
      expect(params.search).toEqual({ name: 'CPU*' });
      expect(params.searchWildcardsEnabled).toBe(true);
    });

    it('narrows a regex problem name by its literal substring', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '7.0.0';
      zabbixAPIConnector.request = jest.fn(() => Promise.resolve([]));

      await zabbixAPIConnector.getProblems(['21'], ['31'], ['41'], false, { problemName: '/CPU load.*/' });

      const [, params] = (zabbixAPIConnector.request as jest.Mock).mock.calls.at(-1)!;
      expect(params.search).toEqual({ name: 'CPU load' });
      expect(params.searchWildcardsEnabled).toBeUndefined();
    });

    it('does not narrow by a literal inside an optional group', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '7.0.0';
      zabbixAPIConnector.request = jest.fn(() => Promise.resolve([]));

      await zabbixAPIConnector.getProblems(['21'], ['31'], ['41'], false, {
        problemName: '/(Critical failure)?CPU load/',
      });

      const [, params] = (zabbixAPIConnector.request as jest.Mock).mock.calls.at(-1)!;
      // "Critical failure" is optional — narrowing on it would drop plain "CPU load"
      // problems the regex matches. Only the guaranteed literal may be pushed.
      expect(params.search).toEqual({ name: 'CPU load' });
    });

    it('omits search when no problem name is given', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '7.0.0';
      zabbixAPIConnector.request = jest.fn(() => Promise.resolve([]));

      await zabbixAPIConnector.getProblems(['21'], ['31'], ['41'], false, {});

      const [, params] = (zabbixAPIConnector.request as jest.Mock).mock.calls.at(-1)!;
      expect(params.search).toBeUndefined();
    });

    it('pushes an alternation regex as an OR of branch literals (searchByAny)', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '7.0.0';
      zabbixAPIConnector.request = jest.fn(() => Promise.resolve([]));

      await zabbixAPIConnector.getProblems(['21'], ['31'], ['41'], false, {
        problemName: '/(Datastore free space|Unavailable by ICMP|Zabbix agent is not available)/',
      });

      const [, params] = (zabbixAPIConnector.request as jest.Mock).mock.calls.at(-1)!;
      expect(params.search).toEqual({
        name: ['Datastore free space', 'Unavailable by ICMP', 'Zabbix agent is not available'],
      });
      expect(params.searchByAny).toBe(true);
    });

    it('omits search for a negative look-ahead (exclusion) regex', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '7.0.0';
      zabbixAPIConnector.request = jest.fn(() => Promise.resolve([]));

      await zabbixAPIConnector.getProblems(['21'], ['31'], ['41'], false, { problemName: '/^(?!.*Zabbix agent).*/' });

      const [, params] = (zabbixAPIConnector.request as jest.Mock).mock.calls.at(-1)!;
      expect(params.search).toBeUndefined();
      expect(params.searchByAny).toBeUndefined();
    });
  });

  describe('getEventsHistory', () => {
    it('selects the suppressing userid when version is 6.2 or greater', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '6.2.0';
      zabbixAPIConnector.request = jest.fn(() => Promise.resolve([]));

      await zabbixAPIConnector.getEventsHistory(['21'], ['31'], ['41'], {});

      const [, params] = (zabbixAPIConnector.request as jest.Mock).mock.calls.at(-1)!;
      expect(params.selectSuppressionData).toEqual(['maintenanceid', 'userid', 'suppress_until']);
    });

    it('does not select userid before 6.2, where suppression data has no such field', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '6.0.0';
      zabbixAPIConnector.request = jest.fn(() => Promise.resolve([]));

      await zabbixAPIConnector.getEventsHistory(['21'], ['31'], ['41'], {});

      const [, params] = (zabbixAPIConnector.request as jest.Mock).mock.calls.at(-1)!;
      expect(params.selectSuppressionData).toEqual(['maintenanceid', 'suppress_until']);
    });

    it('sends symptom when version is 6.4 or greater', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '6.4.0';
      zabbixAPIConnector.request = jest.fn(() => Promise.resolve([]));

      await zabbixAPIConnector.getEventsHistory(['21'], ['31'], ['41'], { symptom: false });

      const [, params] = (zabbixAPIConnector.request as jest.Mock).mock.calls.at(-1)!;
      expect(params.symptom).toBe(false);
    });

    it('omits symptom when version is less than 6.4', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '6.2.0';
      zabbixAPIConnector.request = jest.fn(() => Promise.resolve([]));

      await zabbixAPIConnector.getEventsHistory(['21'], ['31'], ['41'], { symptom: true });

      const [, params] = (zabbixAPIConnector.request as jest.Mock).mock.calls.at(-1)!;
      expect(params.symptom).toBeUndefined();
    });

    it('omits symptom when it is not set', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '7.0.0';
      zabbixAPIConnector.request = jest.fn(() => Promise.resolve([]));

      await zabbixAPIConnector.getEventsHistory(['21'], ['31'], ['41'], {});

      const [, params] = (zabbixAPIConnector.request as jest.Mock).mock.calls.at(-1)!;
      expect(params.symptom).toBeUndefined();
    });
  });

  describe('getHosts', () => {
    it('passes base params and group ids', () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.request = jest.fn().mockResolvedValue([]);

      zabbixAPIConnector.getHosts(['1', '2']);

      expect(zabbixAPIConnector.request).toHaveBeenCalledWith('host.get', {
        output: ['hostid', 'name', 'host'],
        sortfield: 'name',
        groupids: ['1', '2'],
      });
    });

    it('requests direct and inherited tags when getHostTags is true', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.request = jest.fn().mockResolvedValue([]);
      zabbixAPIConnector.version = '7.4.0';

      await zabbixAPIConnector.getHosts(undefined, true);

      expect(zabbixAPIConnector.request).toHaveBeenCalledWith('host.get', {
        output: ['hostid', 'name', 'host'],
        sortfield: 'name',
        selectTags: 'extend',
        selectInheritedTags: 'extend',
      });
    });

    it('resolves the version before building params so selectInheritedTags is not dropped', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.request = jest.fn().mockResolvedValue([]);
      // Version not resolved yet — getHosts must await initVersion() rather than reading a version
      // that is still undefined.
      zabbixAPIConnector.version = undefined;
      jest.spyOn(zabbixAPIConnector, 'initVersion').mockImplementation(async () => {
        zabbixAPIConnector.version = '7.4.0';
        return '7.4.0';
      });

      await zabbixAPIConnector.getHosts(undefined, true);

      expect(zabbixAPIConnector.request).toHaveBeenCalledWith('host.get', {
        output: ['hostid', 'name', 'host'],
        sortfield: 'name',
        selectTags: 'extend',
        selectInheritedTags: 'extend',
      });
    });

    it('merges inherited tags into tags, de-duplicated on tag and value', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.request = jest.fn().mockResolvedValue([
        {
          hostid: '1',
          name: 'db-1',
          tags: [{ tag: 'role', value: 'api' }],
          inheritedTags: [
            { tag: 'role', value: 'api' },
            { tag: 'class', value: 'database' },
          ],
        },
        { hostid: '2', name: 'web-1', tags: [], inheritedTags: [{ tag: 'class', value: 'os' }] },
      ]);
      zabbixAPIConnector.version = '7.4.0';

      const result = await zabbixAPIConnector.getHosts(undefined, true);

      expect(result).toEqual([
        {
          hostid: '1',
          name: 'db-1',
          tags: [
            { tag: 'role', value: 'api' },
            { tag: 'class', value: 'database' },
          ],
        },
        { hostid: '2', name: 'web-1', tags: [{ tag: 'class', value: 'os' }] },
      ]);
    });

    it('sends tag filters to the server with inheritedTags so template tags match too', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.request = jest.fn().mockResolvedValue([]);
      zabbixAPIConnector.version = '7.4.0';

      await zabbixAPIConnector.getHosts(
        undefined,
        false,
        [
          { tag: 'role', value: 'api', operator: HostTagOperatorValue.Contains },
          { tag: '', value: 'ignore me', operator: HostTagOperatorValue.Equals },
        ],
        ZabbixTagEvalType.Or
      );

      expect(zabbixAPIConnector.request).toHaveBeenCalledWith('host.get', {
        output: ['hostid', 'name', 'host'],
        sortfield: 'name',
        evaltype: 2,
        tags: [{ tag: 'role', value: 'api', operator: 0 }],
        inheritedTags: true,
      });
    });

    it('defaults evaltype to And/Or when using an unsupported evalType', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.request = jest.fn().mockResolvedValue([]);
      zabbixAPIConnector.version = '7.4.0';

      await zabbixAPIConnector.getHosts(
        undefined,
        false,
        [{ tag: 'role', value: 'api', operator: HostTagOperatorValue.Equals }],
        '3' as ZabbixTagEvalType
      );

      expect(zabbixAPIConnector.request).toHaveBeenCalledWith('host.get', {
        output: ['hostid', 'name', 'host'],
        sortfield: 'name',
        evaltype: 0,
        tags: [{ tag: 'role', value: 'api', operator: 1 }],
        inheritedTags: true,
      });
    });

    it('omits the inherited tag params and leaves the response untouched before Zabbix 5.0', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      const hosts = [{ hostid: '1', name: 'host-a', tags: [{ tag: 'role', value: 'api' }] }];
      zabbixAPIConnector.request = jest.fn().mockResolvedValue(hosts);
      zabbixAPIConnector.version = '4.4.0';

      const result = await zabbixAPIConnector.getHosts(
        undefined,
        true,
        [{ tag: 'role', value: 'api', operator: HostTagOperatorValue.Equals }],
        ZabbixTagEvalType.AndOr
      );

      expect(zabbixAPIConnector.request).toHaveBeenCalledWith('host.get', {
        output: ['hostid', 'name', 'host'],
        sortfield: 'name',
        selectTags: 'extend',
        evaltype: 0,
        tags: [{ tag: 'role', value: 'api', operator: 1 }],
      });
      expect(result).toBe(hosts);
    });

    it('does not request or merge tags when only filtering', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      const hosts = [{ hostid: '1', name: 'host-a' }];
      zabbixAPIConnector.request = jest.fn().mockResolvedValue(hosts);
      zabbixAPIConnector.version = '7.4.0';

      const result = await zabbixAPIConnector.getHosts(undefined, false, [
        { tag: 'role', value: 'api', operator: HostTagOperatorValue.Equals },
      ]);

      const params = (zabbixAPIConnector.request as jest.Mock).mock.calls[0][1];
      expect(params.selectTags).toBeUndefined();
      expect(params.selectInheritedTags).toBeUndefined();
      expect(result).toBe(hosts);
    });
  });

  describe('getTrend', () => {
    const items = [
      { itemid: '1', value_type: '0' },
      { itemid: '2', value_type: '3' },
    ];

    it('sends only the parameters trend.get accepts (Zabbix 8.0 rejects trend, sortfield and sortorder)', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '8.0.0';
      const trends = [{ itemid: '1', clock: '100', value_avg: '1' }];
      zabbixAPIConnector.request = jest.fn().mockResolvedValue(trends);

      const result = await zabbixAPIConnector.getTrend(items, 100, 200);

      expect(zabbixAPIConnector.request).toHaveBeenCalledTimes(1);
      expect(zabbixAPIConnector.request).toHaveBeenCalledWith('trend.get', {
        output: 'extend',
        itemids: ['1', '2'],
        time_from: 100,
        time_till: 200,
      });
      expect(result).toEqual(trends);
    });

    it('omits time_till for relative queries', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.request = jest.fn().mockResolvedValue([]);

      await zabbixAPIConnector.getTrend(items, 100, undefined);

      expect(zabbixAPIConnector.request).toHaveBeenCalledWith('trend.get', {
        output: 'extend',
        itemids: ['1', '2'],
        time_from: 100,
      });
    });

    it('does not call the API when there are no items', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.request = jest.fn();

      await expect(zabbixAPIConnector.getTrend([], 100, 200)).resolves.toEqual([]);
      expect(zabbixAPIConnector.request).not.toHaveBeenCalled();
    });
  });

  describe('getSLA', () => {
    it('defaults empty slaInterval to auto and builds SLA intervals', () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.request = jest.fn();

      zabbixAPIConnector.getSLA(['1'], [0, 7200], { intervalMs: 1000 }, undefined);

      expect(zabbixAPIConnector.request).toHaveBeenCalledWith('service.getsla', {
        serviceids: ['1'],
        intervals: [
          { from: 0, to: 3600 },
          { from: 3600, to: 7200 },
        ],
      });
    });

    it('uses provided slaInterval when not empty', () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.request = jest.fn();

      zabbixAPIConnector.getSLA(['1'], [0, 7200], { intervalMs: 1000 }, '2h');

      expect(zabbixAPIConnector.request).toHaveBeenCalledWith('service.getsla', {
        serviceids: ['1'],
        intervals: [{ from: 0, to: 7200 }],
      });
    });

    it('builds intervals when slaInterval is auto', () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.request = jest.fn();

      zabbixAPIConnector.getSLA(['1'], [0, 7200], { intervalMs: 1000 }, 'auto');

      expect(zabbixAPIConnector.request).toHaveBeenCalledWith('service.getsla', {
        serviceids: ['1'],
        intervals: [
          { from: 0, to: 3600 },
          { from: 3600, to: 7200 },
        ],
      });
    });
  });

  describe('getSLA60', () => {
    it('defaults empty slaInterval to auto and builds periods', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.request = jest.fn((method: string) => {
        if (method === 'sla.get') {
          return Promise.resolve([{ slaid: '1' }]);
        }
        return Promise.resolve({ length: 1, serviceids: [], periods: [], sli: [] });
      });

      await zabbixAPIConnector.getSLA60(['1'], [0, 7200], { intervalMs: 1000 }, undefined as any);

      const [, params] = (zabbixAPIConnector.request as jest.Mock).mock.calls.at(-1)!;
      expect(params).toEqual({
        slaid: '1',
        serviceids: ['1'],
        period_from: 0,
        period_to: 7200,
        periods: 2,
      });
    });

    it('uses provided slaInterval when not empty', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.request = jest.fn((method: string) => {
        if (method === 'sla.get') {
          return Promise.resolve([{ slaid: '1' }]);
        }
        return Promise.resolve({ length: 1, serviceids: [], periods: [], sli: [] });
      });

      await zabbixAPIConnector.getSLA60(['1'], [0, 7200], { intervalMs: 1000 }, '2h');

      const [, params] = (zabbixAPIConnector.request as jest.Mock).mock.calls.at(-1)!;
      expect(params).toEqual({
        slaid: '1',
        serviceids: ['1'],
        period_from: 0,
        period_to: 7200,
        periods: 1,
      });
    });

    it('builds periods when slaInterval is auto', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.request = jest.fn((method: string) => {
        if (method === 'sla.get') {
          return Promise.resolve([{ slaid: '1' }]);
        }
        return Promise.resolve({ length: 1, serviceids: [], periods: [], sli: [] });
      });

      await zabbixAPIConnector.getSLA60(['1'], [0, 7200], { intervalMs: 1000 }, 'auto');

      const [, params] = (zabbixAPIConnector.request as jest.Mock).mock.calls.at(-1)!;
      expect(params).toEqual({
        slaid: '1',
        serviceids: ['1'],
        period_from: 0,
        period_to: 7200,
        periods: 2,
      });
    });
  });

  describe('backendAPIRequest via postResource', () => {
    beforeEach(() => {
      jest.spyOn(ZabbixAPIConnector.prototype, 'initVersion').mockResolvedValue('');
    });

    afterEach(() => {
      jest.useRealTimers();
      postResource.mockReset();
    });

    it('posts to the zabbix-api resource and unwraps the response body result', async () => {
      postResource.mockResolvedValue({ result: [{ hostid: '1' }] });
      const connector = new ZabbixAPIConnector('', false, resourceClient);

      const result = await connector.backendAPIRequest('host.get', { output: 'extend' });

      expect(result).toEqual([{ hostid: '1' }]);
      expect(postResource).toHaveBeenCalledTimes(1);
      expect(postResource).toHaveBeenCalledWith(
        'zabbix-api',
        { method: 'host.get', params: { output: 'extend' } },
        { headers: { 'Content-Type': 'application/json' }, hideFromInspector: false }
      );
    });

    it('passes credentials and the Authorization header when basic auth is set', async () => {
      postResource.mockResolvedValue({ result: 'ok' });
      const connector = new ZabbixAPIConnector('Basic abc', true, resourceClient);

      await connector.backendAPIRequest('host.get', {});

      expect(postResource.mock.calls[0][2]).toEqual({
        headers: { 'Content-Type': 'application/json', Authorization: 'Basic abc' },
        hideFromInspector: false,
        withCredentials: true,
      });
    });

    it('retries a transient 503 and succeeds once the backend recovers', async () => {
      jest.useFakeTimers();
      postResource.mockRejectedValueOnce({ status: 503 }).mockResolvedValueOnce({ result: 'ok' });

      const connector = new ZabbixAPIConnector('admin', true, resourceClient);
      const resultPromise = connector.backendAPIRequest('host.get', {});

      await jest.advanceTimersByTimeAsync(1000);
      const result = await resultPromise;

      expect(result).toBe('ok');
      expect(postResource).toHaveBeenCalledTimes(2);
    });

    it.each([502, 504])('retries a transient %s', async (status) => {
      jest.useFakeTimers();
      postResource.mockRejectedValueOnce({ status }).mockResolvedValueOnce({ result: 'ok' });

      const connector = new ZabbixAPIConnector('admin', true, resourceClient);
      const resultPromise = connector.backendAPIRequest('host.get', {});

      await jest.advanceTimersByTimeAsync(1000);
      expect(await resultPromise).toBe('ok');
      expect(postResource).toHaveBeenCalledTimes(2);
    });

    it('gives up after exhausting retries on a persistent 503', async () => {
      jest.useFakeTimers();
      postResource.mockRejectedValue({ status: 503 });

      const connector = new ZabbixAPIConnector('admin', true, resourceClient);
      const resultPromise = connector.backendAPIRequest('host.get', {});
      const assertion = expect(resultPromise).rejects.toThrow(/temporarily unavailable/i);

      await jest.advanceTimersByTimeAsync(5000);
      await assertion;

      expect(postResource).toHaveBeenCalledTimes(3); // initial attempt + 2 retries
    });

    it('does not retry a non-transient error, e.g. a 400 validation/guardrail error', async () => {
      postResource.mockRejectedValue({ status: 400, data: { message: 'bad request' } });

      const connector = new ZabbixAPIConnector('admin', true, resourceClient);

      await expect(connector.backendAPIRequest('host.get', {})).rejects.toEqual({
        status: 400,
        data: { message: 'bad request' },
      });
      expect(postResource).toHaveBeenCalledTimes(1);
    });
  });

  describe('getSLI', () => {
    it('builds periods when slaInterval is auto', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.request = jest.fn(() => Promise.resolve({}));

      await zabbixAPIConnector.getSLI('10', ['1'], [0, 7200], { intervalMs: 1000 }, 'auto');

      expect(zabbixAPIConnector.request).toHaveBeenCalledWith('sla.getsli', {
        slaid: '10',
        serviceids: ['1'],
        period_from: 0,
        period_to: 7200,
        periods: 2,
      });
    });

    it('uses provided slaInterval when not empty', async () => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.request = jest.fn(() => Promise.resolve({}));

      await zabbixAPIConnector.getSLI('10', ['1'], [0, 7200], { intervalMs: 1000 }, '2h');

      expect(zabbixAPIConnector.request).toHaveBeenCalledWith('sla.getsli', {
        slaid: '10',
        serviceids: ['1'],
        period_from: 0,
        period_to: 7200,
        periods: 1,
      });
    });
  });

  describe('acknowledgeEvent', () => {
    const createConnector = (version = '7.0.0') => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = version;
      zabbixAPIConnector.request = jest.fn(() => Promise.resolve({ eventids: ['10'] }));
      return zabbixAPIConnector;
    };

    it('defaults to add message action when no action is passed and version is 4.0+', async () => {
      const connector = createConnector('6.0.0');
      await connector.acknowledgeEvent('10', 'a message');
      expect(connector.request).toHaveBeenCalledWith('event.acknowledge', {
        eventids: '10',
        message: 'a message',
        action: 4,
      });
    });

    it('defaults to no action when version is below 4.0', async () => {
      const connector = createConnector('3.4.0');
      await connector.acknowledgeEvent('10', 'a message');
      expect(connector.request).toHaveBeenCalledWith('event.acknowledge', {
        eventids: '10',
        message: 'a message',
        action: 0,
      });
    });

    it('passes the action bitmask and severity', async () => {
      const connector = createConnector();
      await connector.acknowledgeEvent('10', 'a message', 14, 5);
      expect(connector.request).toHaveBeenCalledWith('event.acknowledge', {
        eventids: '10',
        message: 'a message',
        action: 14,
        severity: 5,
      });
    });

    it('passes unacknowledge action without extra params', async () => {
      const connector = createConnector();
      await connector.acknowledgeEvent('10', '', 16);
      expect(connector.request).toHaveBeenCalledWith('event.acknowledge', {
        eventids: '10',
        message: '',
        action: 16,
      });
    });

    it('passes suppress_until for the suppress action, including 0 for indefinite suppression', async () => {
      const connector = createConnector();
      await connector.acknowledgeEvent('10', '', 32, undefined, 0);
      expect(connector.request).toHaveBeenCalledWith('event.acknowledge', {
        eventids: '10',
        message: '',
        action: 32,
        suppress_until: 0,
      });
    });

    it('passes a non-zero suppress_until timestamp', async () => {
      const connector = createConnector();
      await connector.acknowledgeEvent('10', '', 32, undefined, 1700003600);
      expect(connector.request).toHaveBeenCalledWith('event.acknowledge', {
        eventids: '10',
        message: '',
        action: 32,
        suppress_until: 1700003600,
      });
    });

    it('passes cause_eventid for the rank as symptom action', async () => {
      const connector = createConnector();
      await connector.acknowledgeEvent('10', '', 256, undefined, undefined, '100500');
      expect(connector.request).toHaveBeenCalledWith('event.acknowledge', {
        eventids: '10',
        message: '',
        action: 256,
        cause_eventid: '100500',
      });
    });
  });

  describe('version capabilities', () => {
    const createConnector = (version: string) => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = version;
      return zabbixAPIConnector;
    };

    it.each([
      ['4.4.0', false],
      ['5.0.0', true],
      ['7.0.0', true],
    ])('supportsUnacknowledge for version %s is %s', (version, expected) => {
      expect(createConnector(version).supportsUnacknowledge()).toBe(expected);
    });

    it.each([
      ['6.0.0', false],
      ['6.2.0', true],
      ['7.0.0', true],
    ])('supportsProblemSuppression for version %s is %s', (version, expected) => {
      expect(createConnector(version).supportsProblemSuppression()).toBe(expected);
    });

    it.each([
      ['6.2.0', false],
      ['6.4.0', true],
      ['7.0.0', true],
    ])('supportsCauseSymptomProblems for version %s is %s', (version, expected) => {
      expect(createConnector(version).supportsCauseSymptomProblems()).toBe(expected);
    });
  });

  describe('getTriggersByIds', () => {
    beforeAll(() => {
      jest.spyOn(ZabbixAPIConnector.prototype, 'initVersion').mockResolvedValue('');
    });

    const callParams = async (expandComment?: boolean) => {
      const zabbixAPIConnector = new ZabbixAPIConnector('admin', true, resourceClient);
      zabbixAPIConnector.version = '7.0.0';
      zabbixAPIConnector.request = jest.fn(() => Promise.resolve({}));

      await (expandComment === undefined
        ? zabbixAPIConnector.getTriggersByIds(['501'])
        : zabbixAPIConnector.getTriggersByIds(['501'], expandComment));

      const request = zabbixAPIConnector.request as jest.Mock;
      expect(request.mock.calls[0][0]).toBe('trigger.get');
      return request.mock.calls[0][1];
    };

    it('asks Zabbix to expand the trigger comment by default', async () => {
      expect(await callParams()).toMatchObject({ expandComment: true });
    });

    it('omits expandComment rather than sending false', async () => {
      // Zabbix treats the key as present-means-true, so sending false would still
      // expand the comment and leave the per-problem expansion nothing to replace.
      expect(await callParams(false)).not.toHaveProperty('expandComment');
    });

    it('keeps the neighbouring expand flags in both modes', async () => {
      expect(await callParams(true)).toMatchObject({ expandDescription: true, expandData: true });
      expect(await callParams(false)).toMatchObject({ expandDescription: true, expandData: true });
    });
  });
});

const triggers = [
  {
    comments: 'For passive agents only, host availability is used with `3m` as a time threshold.',
    correlation_mode: '0',
    correlation_tag: '',
    description: 'Linux: Zabbix agent is not available',
    error: '',
    event_name: 'Linux: Zabbix agent is not available (for {$AGENT.TIMEOUT})',
    expression: '{30619}=0',
    flags: '0',
    hostgroups: [
      {
        flags: '0',
        groupid: '4',
        name: 'Zabbix servers',
        uuid: '6f6799aa69e844b4b3918f779f2abf08',
      },
    ],
    hosts: [
      {
        host: 'Zabbix server',
        hostid: '10084',
        name: 'Zabbix server',
      },
    ],
    lastEvent: {
      acknowledged: '0',
      clock: '1741858886',
      eventid: '23',
      name: 'Linux: Zabbix agent is not available (for 3m)',
      ns: '223852878',
      object: '0',
      objectid: '22391',
      severity: '3',
      source: '0',
      value: '1',
    },
    lastchange: '1741858886',
    manual_close: '1',
    opdata: '',
    priority: '3',
    recovery_expression: '',
    recovery_mode: '0',
    state: '0',
    status: '0',
    templateid: '22377',
    triggerid: '22391',
    type: '0',
    url: '',
    url_name: '',
    uuid: '',
    value: '1',
  },
];
