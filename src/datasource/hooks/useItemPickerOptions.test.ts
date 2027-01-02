import { renderHook, waitFor } from '@testing-library/react';
import { PickerField, useItemPickerOptions } from './useItemPickerOptions';

jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  getTemplateSrv: () => ({ getVariables: () => [{ name: 'host', type: 'query' }] }),
}));

const variable = { value: '$host', label: '$host' };
const option = (name: string) => ({ value: name, label: name });

const buildDatasource = (): any => ({
  // Returns new objects on every call, as the real datasource does.
  interpolateVariablesInQueries: jest.fn(([query]) => [
    {
      ...query,
      group: { filter: query.group.filter.replace('$group', 'Servers') },
      hostTags: query.hostTags?.map((t: any) => ({ ...t })),
    },
  ]),
  zabbix: {
    getAllGroups: jest.fn().mockResolvedValue([{ name: 'Servers' }]),
    getAllHosts: jest.fn().mockResolvedValue([
      { name: 'web-1', tags: [{ tag: 'env', value: 'prod' }] },
      { name: 'web-1', tags: [{ tag: 'env', value: 'test' }] },
    ]),
    getAllApps: jest.fn().mockResolvedValue([{ name: 'CPU' }]),
    getAllItems: jest
      .fn()
      .mockResolvedValue([
        { name: 'Load', tags: [{ tag: 'component', value: 'cpu' }] },
        { name: 'Load', tags: [{ tag: 'component', value: 'cpu' }] },
        { name: 'Uptime' },
      ]),
    isZabbix54OrHigher: jest.fn().mockResolvedValue(true),
  },
});

const buildQuery = (overrides = {}): any => ({
  group: { filter: '$group' },
  host: { filter: 'web-1' },
  application: { filter: '' },
  itemTag: { filter: 'component: cpu' },
  item: { filter: '' },
  hostTags: [{ tag: 'env', value: 'prod', operator: '1' }],
  evaltype: '0',
  options: { showDisabledItems: false },
  ...overrides,
});

describe('useItemPickerOptions', () => {
  it('builds the suggestions of every picker', async () => {
    const datasource = buildDatasource();
    const { result } = renderHook(() => useItemPickerOptions(datasource, buildQuery(), { itemType: 'num' }));

    await waitFor(() => expect(result.current.items.options).toEqual([variable, option('Load'), option('Uptime')]));
    expect(result.current.groups.value).toEqual([variable, { value: '/.*/' }, option('Servers')]);
    expect(result.current.hosts.value).toEqual([variable, { value: '/.*/' }, option('web-1')]);
    expect(result.current.applications.value).toEqual([variable, option('CPU')]);
    expect(result.current.itemTags.value).toEqual([variable, option('component: cpu')]);
    expect(result.current.hostTags.value).toEqual({
      tagOptions: [option('env')],
      valueOptions: { env: [option('prod'), option('test')] },
    });
  });

  it.each(['num', 'text', 'log'] as const)(
    'loads only %s items and narrows them by the host tags',
    async (itemType) => {
      const datasource = buildDatasource();
      const query = buildQuery();
      const { result } = renderHook(() => useItemPickerOptions(datasource, query, { itemType }));

      await waitFor(() => expect(result.current.items.value).toHaveLength(3));
      await waitFor(() => expect(datasource.zabbix.getAllItems).toHaveBeenCalledTimes(2));
      expect(datasource.zabbix.getAllItems).toHaveBeenCalledWith('Servers', 'web-1', null, null, {
        itemtype: itemType,
      });
      expect(datasource.zabbix.getAllItems).toHaveBeenCalledWith('Servers', 'web-1', '', 'component: cpu', {
        itemtype: itemType,
        showDisabledItems: false,
        hostTags: query.hostTags,
        evaltype: '0',
      });
    }
  );

  it('replaces variables in the group before loading the host tags', async () => {
    const datasource = buildDatasource();
    const { result } = renderHook(() => useItemPickerOptions(datasource, buildQuery(), { itemType: 'num' }));

    await waitFor(() => expect(result.current.hostTags.value).toBeDefined());
    expect(datasource.zabbix.getAllHosts).toHaveBeenCalledWith('Servers', true);
  });

  it('does not suggest item tags before Zabbix 5.4', async () => {
    const datasource = buildDatasource();
    datasource.zabbix.isZabbix54OrHigher.mockResolvedValue(false);
    const { result } = renderHook(() => useItemPickerOptions(datasource, buildQuery(), { itemType: 'num' }));

    await waitFor(() => expect(result.current.itemTags.value).toEqual([]));
  });

  it('reloads hosts and items when a host tag changes, but not when the query is only re-created', async () => {
    const datasource = buildDatasource();
    const { result, rerender } = renderHook(
      ({ query }) => useItemPickerOptions(datasource, query, { itemType: 'num' }),
      {
        initialProps: { query: buildQuery() },
      }
    );
    await waitFor(() => expect(result.current.items.value).toBeDefined());
    await waitFor(() => expect(result.current.itemTags.value).toBeDefined());
    datasource.zabbix.getAllHosts.mockClear();
    datasource.zabbix.getAllItems.mockClear();

    rerender({ query: buildQuery() });
    expect(datasource.zabbix.getAllHosts).not.toHaveBeenCalled();
    expect(datasource.zabbix.getAllItems).not.toHaveBeenCalled();

    const hostTags = [{ tag: 'env', value: 'test', operator: '1' }];
    rerender({ query: buildQuery({ hostTags }) });
    await waitFor(() => expect(result.current.items.loading).toBe(false));
    expect(datasource.zabbix.getAllHosts.mock.calls).toEqual([['Servers', false, hostTags, '0']]);
    expect(datasource.zabbix.getAllItems).toHaveBeenCalledTimes(1);
  });

  it('loads only the suggestions of the chosen pickers and ignores host tags without their picker', async () => {
    const datasource = buildDatasource();
    const { result } = renderHook(() => useItemPickerOptions(datasource, buildQuery(), { fields: ['group', 'host'] }));

    await waitFor(() => expect(result.current.hosts.value).toBeDefined());
    await waitFor(() => expect(result.current.groups.value).toBeDefined());
    expect(datasource.zabbix.getAllHosts.mock.calls).toEqual([['Servers', false, undefined, undefined]]);
    expect(datasource.zabbix.getAllApps).not.toHaveBeenCalled();
    expect(datasource.zabbix.isZabbix54OrHigher).not.toHaveBeenCalled();
    expect(datasource.zabbix.getAllItems).not.toHaveBeenCalled();
  });

  it('loads the suggestions of a picker that is added later', async () => {
    const datasource = buildDatasource();
    const { result, rerender } = renderHook(
      ({ fields }) => useItemPickerOptions(datasource, buildQuery(), { fields, itemType: 'num' }),
      { initialProps: { fields: ['group'] as PickerField[] } }
    );
    await waitFor(() => expect(result.current.groups.value).toBeDefined());
    expect(datasource.zabbix.getAllItems).not.toHaveBeenCalled();

    rerender({ fields: ['group', 'item'] });
    await waitFor(() => expect(result.current.items.options).toEqual([variable, option('Load'), option('Uptime')]));
  });
});
