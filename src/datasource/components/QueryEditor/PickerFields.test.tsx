import React from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { HostTagQueryEditor } from './HostTagQueryEditor';
import { InventoryQueryEditor } from './InventoryQueryEditor';
import { MultiMetricTableQueryEditor } from './MultiMetricTableQueryEditor';
import { ProblemsQueryEditor } from './ProblemsQueryEditor';
import { UserMacrosQueryEditor } from './UserMacrosQueryEditor';
import { MetricPicker } from '../../../components/MetricPicker/MetricPicker';

jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  getTemplateSrv: () => ({ getVariables: () => [] }),
}));
jest.mock('@grafana/ui', () => ({ ...jest.requireActual('@grafana/ui'), Combobox: () => null }));
jest.mock('../../../components/MetricPicker/MetricPicker', () => ({ MetricPicker: jest.fn(() => null) }));
jest.mock('./HostTagQueryEditor', () => ({ HostTagQueryEditor: jest.fn(() => null) }));

const hostTags = [{ tag: 'env', value: 'prod', operator: '1' }];

const buildDatasource = (): any => ({
  interpolateVariablesInQueries: (queries: any[]) => queries,
  zabbix: {
    version: '7.0.0',
    getAllGroups: jest.fn().mockResolvedValue([{ name: 'Servers' }]),
    getAllHosts: jest.fn().mockResolvedValue([{ name: 'web-1' }]),
    getAllApps: jest.fn().mockResolvedValue([]),
    getAllItems: jest.fn().mockResolvedValue([]),
    getAllMacros: jest.fn().mockResolvedValue([]),
    getProxies: jest.fn().mockResolvedValue([]),
    isZabbix54OrHigher: jest.fn().mockResolvedValue(true),
    supportsApplications: () => false,
    supportsCauseSymptomProblems: () => true,
    supportsProblemTagOperators: () => true,
  },
});

const query: any = {
  group: { filter: 'Servers' },
  host: { filter: 'web-1' },
  macro: { filter: '' },
  hostTags,
  evaltype: '2',
  options: {},
};

const picker = (placeholder: string) =>
  jest
    .mocked(MetricPicker)
    .mock.calls.map(([props]) => props)
    .filter((props) => props.placeholder === placeholder)
    .at(-1);

describe('Group and host pickers', () => {
  beforeEach(() => jest.clearAllMocks());

  it.each([
    ['Problems', ProblemsQueryEditor],
    ['User macros', UserMacrosQueryEditor],
    ['Inventory', InventoryQueryEditor],
  ])('%s suggests groups and hosts, without narrowing by host tags it does not show', async (_name, Editor) => {
    const datasource = buildDatasource();
    const onChange = jest.fn();
    render(<Editor query={query} datasource={datasource} onChange={onChange} />);

    await waitFor(() => expect(picker('Host name')?.options?.map((o) => o.value)).toEqual(['/.*/', 'web-1']));
    await waitFor(() => expect(picker('Group name')?.options?.map((o) => o.value)).toEqual(['/.*/', 'Servers']));
    expect(datasource.zabbix.getAllHosts.mock.calls).toEqual([['Servers', false, undefined, undefined]]);
    expect(datasource.zabbix.getAllItems).not.toHaveBeenCalled();

    act(() => picker('Group name')?.onChange('Routers'));
    expect(onChange).toHaveBeenCalledWith({ ...query, group: { filter: 'Routers' } });
  });

  it('Multi-metric Table shows the saved host tags and clears the host only when the group changes', async () => {
    const datasource = buildDatasource();
    const onChange = jest.fn();
    render(<MultiMetricTableQueryEditor query={query} datasource={datasource} onChange={onChange} />);

    await waitFor(() => expect(picker('Host name')?.options?.map((o) => o.value)).toEqual(['/.*/', 'web-1']));
    expect(datasource.zabbix.getAllHosts).toHaveBeenCalledWith('Servers', false, hostTags, '2');
    expect(jest.mocked(HostTagQueryEditor).mock.lastCall?.[0]).toMatchObject({ value: hostTags, evalTypeValue: '2' });

    act(() => picker('Group name')?.onChange('Routers'));
    expect(onChange.mock.lastCall[0]).toMatchObject({ group: { filter: 'Routers' }, host: { filter: '' }, hostTags });

    act(() => jest.mocked(HostTagQueryEditor).mock.lastCall?.[0].onHostTagFilterChange([]));
    expect(onChange.mock.lastCall[0]).toMatchObject({ host: { filter: 'web-1' }, hostTags: [] });
  });
});
