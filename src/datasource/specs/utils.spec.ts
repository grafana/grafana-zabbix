import _ from 'lodash';
import * as utils from '../utils';
import { replaceTemplateVars, replaceTextFilterVars, zabbixTemplateFormat, mapValueWithZabbixMapping } from '../utils';

describe('Utils', () => {
  describe('expandItemName()', () => {
    it('should properly expand unquoted params', (done) => {
      let test_cases = [
        {
          name: `CPU $2 time`,
          key: `system.cpu.util[,user,avg1]`,
          expected: 'CPU user time',
        },
        {
          name: `CPU $2 time - $3`,
          key: `system.cpu.util[,system,avg1]`,
          expected: 'CPU system time - avg1',
        },
        {
          name: `CPU - $1 - $2 - $3`,
          key: `system.cpu.util[,system,avg1]`,
          expected: 'CPU -  - system - avg1',
        },
      ];

      _.each(test_cases, (test_case) => {
        let expandedName = utils.expandItemName(test_case.name, test_case.key);
        expect(expandedName).toBe(test_case.expected);
      });
      done();
    });

    it('should properly expand quoted params with commas', (done) => {
      let test_cases = [
        {
          name: `CPU $2 time`,
          key: `system.cpu.util["type=user,value=avg",user]`,
          expected: 'CPU user time',
        },
        {
          name: `CPU $1 time`,
          key: `system.cpu.util["type=user,value=avg","user"]`,
          expected: 'CPU type=user,value=avg time',
        },
        {
          name: `CPU $1 time $3`,
          key: `system.cpu.util["type=user,value=avg",,"user"]`,
          expected: 'CPU type=user,value=avg time user',
        },
        {
          name: `CPU $1 $2 $3`,
          key: `system.cpu.util["type=user,value=avg",time,"user"]`,
          expected: 'CPU type=user,value=avg time user',
        },
      ];

      _.each(test_cases, (test_case) => {
        let expandedName = utils.expandItemName(test_case.name, test_case.key);
        expect(expandedName).toBe(test_case.expected);
      });
      done();
    });

    it('should properly expand array params', (done) => {
      let test_cases = [
        {
          name: `CPU $2 - $3 time`,
          key: `system.cpu.util[,[user,system],avg1]`,
          expected: 'CPU user,system - avg1 time',
        },
        {
          name: `CPU $2 - $3 time`,
          key: `system.cpu.util[,["user,system",iowait],avg1]`,
          expected: `CPU "user,system",iowait - avg1 time`,
        },
        {
          name: `CPU - $2 - $3 - $4`,
          key: `system.cpu.util[,[],["user,system",iowait],avg1]`,
          expected: `CPU -  - "user,system",iowait - avg1`,
        },
      ];

      _.each(test_cases, (test_case) => {
        let expandedName = utils.expandItemName(test_case.name, test_case.key);
        expect(expandedName).toBe(test_case.expected);
      });
      done();
    });
  });

  describe('splitTemplateQuery()', () => {
    // Backward compatibility
    it('should properly split query in old format', (done) => {
      let test_cases = [
        {
          query: `/alu/./tw-(nyc|que|brx|dwt|brk)-sta_(\\w|\\d)*-alu-[0-9{2}/`,
          expected: ['/alu/', '/tw-(nyc|que|brx|dwt|brk)-sta_(\\w|\\d)*-alu-[0-9{2}/'],
        },
        {
          query: `a.b.c.d`,
          expected: ['a', 'b', 'c', 'd'],
        },
      ];

      _.each(test_cases, (test_case) => {
        let splitQuery = utils.splitTemplateQuery(test_case.query);
        expect(splitQuery).toEqual(test_case.expected);
      });
      done();
    });

    it('should properly split query', (done) => {
      let test_cases = [
        {
          query: `{alu}{/tw-(nyc|que|brx|dwt|brk)-sta_(\\w|\\d)*-alu-[0-9]*/}`,
          expected: ['alu', '/tw-(nyc|que|brx|dwt|brk)-sta_(\\w|\\d)*-alu-[0-9]*/'],
        },
        {
          query: `{alu}{/tw-(nyc|que|brx|dwt|brk)-sta_(\\w|\\d)*-alu-[0-9]{2}/}`,
          expected: ['alu', '/tw-(nyc|que|brx|dwt|brk)-sta_(\\w|\\d)*-alu-[0-9]{2}/'],
        },
        {
          query: `{a}{b}{c}{d}`,
          expected: ['a', 'b', 'c', 'd'],
        },
        {
          query: `{a}{b.c.d}`,
          expected: ['a', 'b.c.d'],
        },
      ];

      _.each(test_cases, (test_case) => {
        let splitQuery = utils.splitTemplateQuery(test_case.query);
        expect(splitQuery).toEqual(test_case.expected);
      });
      done();
    });
  });

  describe('getArrayDepth()', () => {
    it('should calculate proper array depth', () => {
      const test_cases = [
        {
          array: [],
          depth: 1,
        },
        {
          array: [1, 2, 3],
          depth: 1,
        },
        {
          array: [
            [1, 2],
            [3, 4],
          ],
          depth: 2,
        },
        {
          array: [
            [
              [1, 2],
              [3, 4],
            ],
            [
              [1, 2],
              [3, 4],
            ],
          ],
          depth: 3,
        },
      ];

      for (const test_case of test_cases) {
        expect(utils.getArrayDepth(test_case.array)).toBe(test_case.depth);
      }
    });
  });

  describe('replaceTemplateVars()', () => {
    function testReplacingVariable(target, varValue, expectedResult, done) {
      const templateSrv = {
        replace: jest.fn((target) => zabbixTemplateFormat(varValue)),
        getVariables: jest.fn(),
        containsTemplate: jest.fn(),
        updateTimeRange: jest.fn(),
      };

      let result = replaceTemplateVars(templateSrv, target, {});
      expect(result).toBe(expectedResult);
      done();
    }

    /*
     * Alphanumerics, spaces, dots, dashes and underscores
     * are allowed in Zabbix host name.
     * 'AaBbCc0123 .-_'
     */
    it('should return properly escaped regex', (done) => {
      let target = '$host';
      let template_var_value = 'AaBbCc0123 .-_';
      let expected_result = '/^AaBbCc0123 \\.-_$/';

      testReplacingVariable(target, template_var_value, expected_result, done);
    });

    /*
     * Single-value variable
     * $host = backend01
     * $host => /^backend01|backend01$/
     */
    it('should return proper regex for single value', (done) => {
      let target = '$host';
      let template_var_value = 'backend01';
      let expected_result = '/^backend01$/';

      testReplacingVariable(target, template_var_value, expected_result, done);
    });

    /*
     * Multi-value variable
     * $host = [backend01, backend02]
     * $host => /^(backend01|backend01)$/
     */
    it('should return proper regex for multi-value', (done) => {
      let target = '$host';
      let template_var_value = ['backend01', 'backend02'];
      let expected_result = '/^(backend01|backend02)$/';

      testReplacingVariable(target, template_var_value, expected_result, done);
    });
  });

  describe('replaceTemplateVarsInPattern()', () => {
    const templateSrvWith = (varValue: string | string[]): any => ({
      replace: jest.fn((target: string, _scopedVars: unknown, format: (value: string | string[]) => string) =>
        target.replace(/\$iface/g, () => format(varValue))
      ),
    });

    it('escapes the literal text of a plain key so it still matches the key exactly', () => {
      const result = utils.replaceTemplateVarsInPattern(templateSrvWith('eth0'), 'net.if.in[$iface]', {});

      expect(result).toBe('/^net\\.if\\.in\\[eth0\\]$/');
      const re = new RegExp(result.slice(1, -1));
      expect(re.test('net.if.in[eth0]')).toBe(true);
      expect(re.test('net.if.ine')).toBe(false);
    });

    it('turns a multi-value variable into an alternation of escaped values', () => {
      const result = utils.replaceTemplateVarsInPattern(templateSrvWith(['eth0', 'eth0.100']), 'net.if.in[$iface]', {});

      expect(result).toBe('/^net\\.if\\.in\\[(eth0|eth0\\.100)\\]$/');
    });

    it('keeps a pattern without variables as an exact match', () => {
      expect(utils.replaceTemplateVarsInPattern(templateSrvWith('eth0'), 'net.if.in[eth0]', {})).toBe(
        'net.if.in[eth0]'
      );
    });

    it('leaves the text of a regex pattern as written', () => {
      const result = utils.replaceTemplateVarsInPattern(templateSrvWith('eth0'), '/^Interface $iface: .*/', {});

      expect(result).toBe('/^Interface eth0: .*/');
    });

    it('keeps a custom All value as a regex, since Grafana inserts it without formatting', () => {
      const templateSrv: any = {
        replace: jest.fn((target: string) => target.replace(/\$iface/g, '.*')),
      };

      const result = utils.replaceTemplateVarsInPattern(templateSrv, 'net.if.in[$iface]', {});

      expect(result).toBe('/^net\\.if\\.in\\[.*\\]$/');
      expect(new RegExp(result.slice(1, -1)).test('net.if.in[eth9]')).toBe(true);
    });

    it('supports the ${var} syntax', () => {
      const templateSrv: any = {
        replace: jest.fn((target: string, _scopedVars: unknown, format: (value: string) => string) =>
          target.replace('${iface}', () => format('eth0'))
        ),
      };

      expect(utils.replaceTemplateVarsInPattern(templateSrv, 'net.if.in[${iface}]', {})).toBe(
        '/^net\\.if\\.in\\[eth0\\]$/'
      );
    });

    it('keeps a reference to an unknown variable as literal text', () => {
      expect(utils.replaceTemplateVarsInPattern(templateSrvWith('eth0'), 'net.if.in[$other]', {})).toBe(
        'net.if.in[$other]'
      );
      expect(utils.replaceTemplateVarsInPattern(templateSrvWith('eth0'), 'net.if.$other[$iface]', {})).toBe(
        '/^net\\.if\\.\\$other\\[eth0\\]$/'
      );
    });

    it('keeps a pattern that is only a variable with a regex value as that regex', () => {
      // A custom All value of /.*/ (the match-all value in the docs) and a ${var:raw} regex value are
      // inserted without formatting; wrapping them again would only match names in slashes.
      const customAll: any = { replace: jest.fn((target: string) => target.replace('$iface', '/.*/')) };
      const rawRegex: any = {
        replace: jest.fn((target: string) => target.replace('${iface:raw}', '/^net\\.if\\.in\\[eth[01]\\]$/')),
      };

      expect(utils.replaceTemplateVarsInPattern(customAll, '$iface', {})).toBe('/.*/');
      expect(utils.replaceTemplateVarsInPattern(rawRegex, '${iface:raw}', {})).toBe('/^net\\.if\\.in\\[eth[01]\\]$/');
    });
  });

  describe('getValueMapping()', () => {
    it('should key the options by the raw value', () => {
      const valueMappings = [
        {
          valuemapid: '7',
          mappings: [
            { type: '0', value: '1', newvalue: 'Up' },
            { type: '0', value: '0', newvalue: 'Down' },
          ],
        },
      ];
      expect(utils.getValueMapping({ valuemapid: '7' }, valueMappings)).toEqual([
        { type: 'value', options: { '1': { text: 'Up' } } },
        { type: 'value', options: { '0': { text: 'Down' } } },
      ]);
    });

    it('should return null when the item has no mapping', () => {
      expect(utils.getValueMapping({ valuemapid: '9' }, [])).toBeNull();
    });
  });

  describe('mapValueWithZabbixMapping()', () => {
    const mappings = [
      {
        valuemapid: '7',
        mappings: [
          { type: '0', value: '10.0.0.1', newvalue: 'gateway' },
          { type: '4', value: '^10\\.', newvalue: 'lan' },
        ],
      },
    ];

    it('should return the mapped text for an exact match', () => {
      expect(mapValueWithZabbixMapping({ valuemapid: '7' }, mappings, '10.0.0.1')).toBe('gateway');
    });

    it('should return the value unchanged when there is no matching entry', () => {
      expect(mapValueWithZabbixMapping({ valuemapid: '7' }, mappings, '10.0.0.2')).toBe('10.0.0.2');
    });

    it('should return the value unchanged when the item has no mapping', () => {
      expect(mapValueWithZabbixMapping({ valuemapid: '0' }, mappings, '10.0.0.1')).toBe('10.0.0.1');
      expect(mapValueWithZabbixMapping({ valuemapid: '7' }, undefined, '10.0.0.1')).toBe('10.0.0.1');
    });

    it('should keep a null value as null', () => {
      expect(mapValueWithZabbixMapping({ valuemapid: '7' }, mappings, null)).toBeNull();
    });
  });

  describe('replaceTextFilterVars()', () => {
    // Minimal stand-in for Grafana's templateSrv.replace(): substitutes $client through the given format.
    function buildTemplateSrv(value: string | string[]) {
      return {
        replace: jest.fn((target: string, _scoped: any, format?: (v: any) => string) =>
          target.replace(/\$client/g, () => (format ? format(value) : String(value)))
        ),
      } as any;
    }

    it('should not wrap the interpolated filter in /^...$/', () => {
      const result = replaceTextFilterVars(buildTemplateSrv('E5:D9:EA:D7:D5:EA'), '.*$client.*', {});
      expect(result).toBe('.*E5:D9:EA:D7:D5:EA.*');
    });

    it('should produce a pattern that matches the item value', () => {
      const line = 'UP E5:D9:EA:D7:D5:EA ssid=ThisNetworkHasNoWires ch=116 rssi=0 if=phy1-ap0';
      const bare = replaceTextFilterVars(buildTemplateSrv('E5:D9:EA:D7:D5:EA'), '$client', {});
      const captured = replaceTextFilterVars(buildTemplateSrv('E5:D9:EA:D7:D5:EA'), '(.*$client.*)', {});
      expect(new RegExp(bare).exec(line)?.[0]).toBe('E5:D9:EA:D7:D5:EA');
      expect(new RegExp(captured).exec(line)?.[1]).toBe(line);
    });

    it('should escape regex characters in the variable value', () => {
      const result = replaceTextFilterVars(buildTemplateSrv('a.b'), 'x $client', {});
      expect(result).toBe('x a\\.b');
    });

    it('should join multiple values into an alternation group', () => {
      const result = replaceTextFilterVars(buildTemplateSrv(['a', 'b']), 'x $client', {});
      expect(result).toBe('x (?:a|b)');
    });

    it('should keep the filter capture group numbering for a multi-value variable', () => {
      const pattern = replaceTextFilterVars(buildTemplateSrv(['up', 'down']), '$client (\\d+)', {});
      expect(new RegExp(pattern).exec('down 42')?.[1]).toBe('42');
    });

    it('should leave a filter without variables unchanged', () => {
      const result = replaceTextFilterVars(buildTemplateSrv('a'), 'Linux (.*)', {});
      expect(result).toBe('Linux (.*)');
    });
  });

  describe('expandMultiValueTemplateVar()', () => {
    const makeTemplateSrv = (values: Record<string, string | string[]>) =>
      ({
        replace: jest.fn((target: string, scopedVars: any, format?: Function) =>
          target.replace(/\$(\w+)/g, (match, name) => {
            const value = scopedVars?.[name]?.value ?? values[name];
            if (value === undefined) {
              return match;
            }
            if (format) {
              return format(value, { name });
            }
            // Mirrors Grafana's default glob formatter.
            return Array.isArray(value) ? (value.length > 1 ? `{${value.join(',')}}` : value.join(',')) : value;
          })
        ),
      }) as any;

    it('returns the plain replacement for a single-value variable', () => {
      const templateSrv = makeTemplateSrv({ env: 'production' });
      expect(utils.expandMultiValueTemplateVar(templateSrv, '$env')).toEqual(['production']);
    });

    it('returns the target untouched when it has no variables', () => {
      const templateSrv = makeTemplateSrv({});
      expect(utils.expandMultiValueTemplateVar(templateSrv, 'database')).toEqual(['database']);
    });

    it('expands a multi-value variable into one string per selected value', () => {
      const templateSrv = makeTemplateSrv({ cls: ['Database', 'web'] });
      expect(utils.expandMultiValueTemplateVar(templateSrv, '$cls')).toEqual(['Database', 'web']);
    });

    it('keeps surrounding text on each expanded value', () => {
      const templateSrv = makeTemplateSrv({ cls: ['Database', 'web'], env: 'prod' });
      expect(utils.expandMultiValueTemplateVar(templateSrv, '$env-$cls')).toEqual(['prod-Database', 'prod-web']);
    });

    it('expands several multi-value variables to their cartesian product', () => {
      const templateSrv = makeTemplateSrv({ env: ['prod', 'dev'], cls: ['Database', 'web'] });
      expect(utils.expandMultiValueTemplateVar(templateSrv, '$env-$cls')).toEqual([
        'prod-Database',
        'prod-web',
        'dev-Database',
        'dev-web',
      ]);
    });

    it('returns no values when a multi-value variable has nothing selected', () => {
      const templateSrv = makeTemplateSrv({ cls: [] });
      expect(utils.expandMultiValueTemplateVar(templateSrv, '$cls')).toEqual([]);
      expect(utils.expandMultiValueTemplateVar(templateSrv, 'prefix-$cls')).toEqual([]);
    });

    it('binds repeated references to the same variable to one value per combination', () => {
      const templateSrv = makeTemplateSrv({ cls: ['Database', 'web'] });
      expect(utils.expandMultiValueTemplateVar(templateSrv, '$cls/$cls')).toEqual(['Database/Database', 'web/web']);
    });

    it('treats a single selected value of a multi-value variable as one value', () => {
      const templateSrv = makeTemplateSrv({ cls: ['Database'] });
      expect(utils.expandMultiValueTemplateVar(templateSrv, '$cls')).toEqual(['Database']);
    });

    it('honours scoped variables', () => {
      const templateSrv = makeTemplateSrv({ cls: ['Database', 'web'] });
      const scopedVars = { cls: { value: 'cache' } };
      expect(utils.expandMultiValueTemplateVar(templateSrv, '$cls', scopedVars)).toEqual(['cache']);
      expect(templateSrv.replace).toHaveBeenCalledWith('$cls', scopedVars, expect.any(Function));
    });
  });

  describe('referencesAllValue()', () => {
    const makeTemplateSrv = (variables: Array<{ name: string; value: string | string[] }>) =>
      ({
        getVariables: jest.fn(() => variables.map((v) => ({ name: v.name, current: { value: v.value } }))),
      }) as any;

    it('detects a single-value variable with All selected', () => {
      const templateSrv = makeTemplateSrv([{ name: 'cls', value: '$__all' }]);
      expect(utils.referencesAllValue(templateSrv, '$cls')).toBe(true);
      expect(utils.referencesAllValue(templateSrv, 'prefix-${cls}')).toBe(true);
      expect(utils.referencesAllValue(templateSrv, '[[cls]]')).toBe(true);
    });

    it('detects a multi-value variable with All selected', () => {
      const templateSrv = makeTemplateSrv([{ name: 'cls', value: ['$__all'] }]);
      expect(utils.referencesAllValue(templateSrv, '$cls')).toBe(true);
    });

    it('is false for a normal selection', () => {
      const templateSrv = makeTemplateSrv([
        { name: 'cls', value: ['Database', 'web'] },
        { name: 'env', value: 'prod' },
      ]);
      expect(utils.referencesAllValue(templateSrv, '$cls')).toBe(false);
      expect(utils.referencesAllValue(templateSrv, '$env-$cls')).toBe(false);
    });

    it('is false when the target has no variables or references an unknown one', () => {
      const templateSrv = makeTemplateSrv([{ name: 'cls', value: '$__all' }]);
      expect(utils.referencesAllValue(templateSrv, 'database')).toBe(false);
      expect(utils.referencesAllValue(templateSrv, '')).toBe(false);
      expect(utils.referencesAllValue(templateSrv, '$other')).toBe(false);
    });

    it('is false when a scoped variable overrides the All selection', () => {
      const templateSrv = makeTemplateSrv([{ name: 'cls', value: '$__all' }]);
      expect(utils.referencesAllValue(templateSrv, '$cls', { cls: { value: 'cache' } })).toBe(false);
    });

    it('tolerates a templateSrv without getVariables', () => {
      expect(utils.referencesAllValue({ replace: jest.fn() } as any, '$cls')).toBe(false);
    });
  });

  describe('replaceVariablesInFuncParams()', () => {
    it('should interpolate numeric and string params with templateSrv', () => {
      const replaceMock = jest
        .fn()
        .mockImplementation((value) => (value === '42' ? '100' : value.replace('$var', 'result')));
      const templateSrv = { replace: replaceMock };
      const scopedVars = { some: 'var' } as any;
      const functions = [
        {
          def: { name: 'test' },
          params: [42, '$var'],
        },
      ];

      const [fn] = utils.replaceVariablesInFuncParams(templateSrv as any, functions as any, scopedVars);

      expect(replaceMock).toHaveBeenCalledWith('42', scopedVars);
      expect(replaceMock).toHaveBeenCalledWith('$var', scopedVars);
      expect(fn.params).toEqual([100, 'result']);
    });

    it('should keep params undefined when function has none', () => {
      const templateSrv = { replace: jest.fn() };
      const functions = [{ def: { name: 'noop' } }];

      const [fn] = utils.replaceVariablesInFuncParams(templateSrv as any, functions as any, {} as any);

      expect(fn.params).toBeUndefined();
      expect(templateSrv.replace).not.toHaveBeenCalled();
    });
  });

  describe('sanitizeTagName()', () => {
    it('should replace non-alphanumeric characters with underscores', () => {
      expect(utils.sanitizeTagName('service')).toBe('service');
      expect(utils.sanitizeTagName('App Name')).toBe('App_Name');
      expect(utils.sanitizeTagName('App.Name-test')).toBe('App_Name_test');
      expect(utils.sanitizeTagName('!!!')).toBe('___');
      expect(utils.sanitizeTagName('')).toBe('');
    });
  });

  describe('addItemTagScopedVars()', () => {
    it('should add sanitized tag scoped vars and join duplicate values', () => {
      const scopedVars: Record<string, { value: string }> = {};

      utils.addItemTagScopedVars(scopedVars, [
        { tag: 'service', value: 'payment' },
        { tag: 'App Name', value: 'api' },
        { tag: 'service', value: 'checkout' },
      ]);

      expect(scopedVars['__zbx_item_tag_service']).toEqual({ value: 'checkout, payment' });
      expect(scopedVars['__zbx_item_tag_App_Name']).toEqual({ value: 'api' });
    });

    it('should no-op when tags are missing', () => {
      const scopedVars: Record<string, { value: string }> = {};

      utils.addItemTagScopedVars(scopedVars, undefined);
      utils.addItemTagScopedVars(scopedVars, []);

      expect(scopedVars).toEqual({});
    });

    it('should add empty string for tags without a value', () => {
      const scopedVars: Record<string, { value: string }> = {};

      utils.addItemTagScopedVars(scopedVars, [{ tag: 'monitoring' }, { tag: 'service', value: 'checkout' }]);

      expect(scopedVars['__zbx_item_tag_monitoring']).toEqual({ value: '' });
      expect(scopedVars['__zbx_item_tag_service']).toEqual({ value: 'checkout' });
    });
  });

  describe('APM metrics helpers', () => {
    it('isApmMetricsTarget() matches only Metrics queries with the APM source', () => {
      expect(utils.isApmMetricsTarget({ queryType: '0', metricsSource: 'apm' })).toBe(true);
      expect(utils.isApmMetricsTarget({ queryType: '0', metricsSource: 'item' })).toBe(false);
      expect(utils.isApmMetricsTarget({ queryType: '0' })).toBe(false);
      expect(utils.isApmMetricsTarget({ queryType: '3', metricsSource: 'apm' })).toBe(false);
    });

    it('replaceApmTemplateVars() replaces values as plain text and joins multi-value variables with |', () => {
      const templateSrv: any = {
        replace: jest.fn((value: string, _scopedVars: any, format: (v: string | string[]) => string) =>
          value.replace('$service', format(['checkout', 'payments'])).replace('$metric', format('http.requests'))
        ),
      };

      expect(utils.replaceApmTemplateVars(templateSrv, '$service')).toBe('checkout|payments');
      expect(utils.replaceApmTemplateVars(templateSrv, '$metric')).toBe('http.requests');
      expect(utils.replaceApmTemplateVars(templateSrv, '')).toBe('');
      expect(utils.replaceApmTemplateVars(templateSrv, undefined)).toBeUndefined();
    });
  });
});
