import React from 'react';
import { render, waitFor } from '@testing-library/react';
import { MetricsQueryEditor } from './MetricsQueryEditor';

jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  getTemplateSrv: () => ({ getVariables: () => [] }),
}));
jest.mock('../../../components', () => ({ MetricPicker: () => null }));
jest.mock('../../hooks/useInterpolatedQuery', () => ({ useInterpolatedQuery: (_ds: any, query: any) => query }));
jest.mock('./HostTagQueryEditor', () => ({ HostTagQueryEditor: () => null }));

const datasource: any = {
  zabbix: {
    version: '7.0.0',
    getAllGroups: jest.fn().mockResolvedValue([]),
    getAllHosts: jest.fn().mockResolvedValue([]),
    getAllApps: jest.fn().mockResolvedValue([]),
    getAllItems: jest.fn().mockResolvedValue([{ name: 'CPU load' }, { name: 'CPU idle' }, { name: 'Memory' }]),
    isZabbix54OrHigher: jest.fn().mockResolvedValue(true),
    supportsApplications: () => false,
  },
};

const buildQuery = (itemFilter: string): any => ({
  group: { filter: '' },
  host: { filter: '' },
  application: { filter: '' },
  itemTag: { filter: '' },
  item: { filter: itemFilter },
  options: {},
});

describe('MetricsQueryEditor', () => {
  it.each([
    ['', 3],
    ['CPU', 2],
    ['Memory', 1],
    ['/^CPU (load|idle)$/', 2],
    ['/disk/', 0],
  ])('reports how many items match the item filter "%s"', async (itemFilter, count) => {
    const onItemCountChange = jest.fn();
    render(
      <MetricsQueryEditor
        query={buildQuery(itemFilter)}
        datasource={datasource}
        onChange={jest.fn()}
        onItemCountChange={onItemCountChange}
      />
    );

    await waitFor(() => expect(onItemCountChange).toHaveBeenLastCalledWith(count));
  });

  it('keeps the last item count while the item filter is an invalid regex', async () => {
    const onItemCountChange = jest.fn();
    const renderEditor = (itemFilter: string) => (
      <MetricsQueryEditor
        query={buildQuery(itemFilter)}
        datasource={datasource}
        onChange={jest.fn()}
        onItemCountChange={onItemCountChange}
      />
    );
    const { rerender } = render(renderEditor('CPU'));
    await waitFor(() => expect(onItemCountChange).toHaveBeenLastCalledWith(2));

    rerender(renderEditor('/(/'));
    rerender(renderEditor('/Memory/'));
    await waitFor(() => expect(onItemCountChange).toHaveBeenLastCalledWith(1));
    expect(onItemCountChange).toHaveBeenCalledTimes(2);
  });
});
