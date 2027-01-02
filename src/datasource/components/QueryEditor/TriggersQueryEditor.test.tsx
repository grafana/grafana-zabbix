import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { TriggersQueryEditor } from './TriggersQueryEditor';

jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  getTemplateSrv: () => ({ getVariables: () => [] }),
}));
jest.mock('@grafana/ui', () => ({ ...jest.requireActual('@grafana/ui'), Combobox: () => null }));
jest.mock('../../../components', () => ({
  MetricPicker: ({ placeholder, options }: any) => (
    <div data-testid={placeholder}>{options?.map((o: any) => o.value).join(', ')}</div>
  ),
}));
jest.mock('../../hooks/useInterpolatedQuery', () => ({ useInterpolatedQuery: (_ds: any, query: any) => query }));

const buildDatasource = (supportsApplications = false): any => ({
  zabbix: {
    version: '7.0.0',
    getAllGroups: jest.fn().mockResolvedValue([{ name: 'Servers' }]),
    getAllHosts: jest.fn().mockResolvedValue([{ name: 'web-1' }]),
    getAllApps: jest.fn().mockResolvedValue([{ name: 'CPU' }]),
    getAllItems: jest.fn().mockResolvedValue([{ name: 'Load', tags: [{ tag: 'component', value: 'cpu' }] }]),
    getProxies: jest.fn().mockResolvedValue([{ name: 'proxy-1' }]),
    isZabbix54OrHigher: jest.fn().mockResolvedValue(!supportsApplications),
    supportsApplications: () => supportsApplications,
  },
});

const buildQuery = (countTriggersBy: string): any => ({
  countTriggersBy,
  group: { filter: '' },
  host: { filter: '' },
  application: { filter: '' },
  itemTag: { filter: '' },
  item: { filter: '' },
  options: {},
});

const pickers = () => screen.queryAllByTestId(/name$/).map((e) => e.dataset.testid);

describe('TriggersQueryEditor', () => {
  it.each([
    ['', false, ['Group name', 'Host name']],
    ['problems', false, ['Group name', 'Host name', 'Proxy name']],
    ['items', false, ['Group name', 'Host name', 'Item tag name', 'Item name']],
    ['items', true, ['Group name', 'Host name', 'Application name', 'Item name']],
  ])('shows the pickers for "count by %s" (applications: %s)', async (countBy, supportsApplications, expected) => {
    const datasource = buildDatasource(supportsApplications);
    render(<TriggersQueryEditor query={buildQuery(countBy)} datasource={datasource} onChange={jest.fn()} />);

    await waitFor(() => expect(screen.getByTestId('Host name')).toHaveTextContent('/.*/, web-1'));
    expect(pickers()).toEqual(expected);
  });

  it('loads items only when counting by items', async () => {
    const datasource = buildDatasource();
    const { rerender } = render(
      <TriggersQueryEditor query={buildQuery('problems')} datasource={datasource} onChange={jest.fn()} />
    );
    await waitFor(() => expect(screen.getByTestId('Host name')).toHaveTextContent('web-1'));
    expect(datasource.zabbix.getAllItems).not.toHaveBeenCalled();

    rerender(<TriggersQueryEditor query={buildQuery('items')} datasource={datasource} onChange={jest.fn()} />);
    await waitFor(() => expect(screen.getByTestId('Item name')).toHaveTextContent('Load'));
    await waitFor(() => expect(screen.getByTestId('Item tag name')).toHaveTextContent('component: cpu'));
  });
});
