import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MultiMetricTableQueryEditor } from './MultiMetricTableQueryEditor';
import { HostTagOperatorValue } from './types';

jest.mock('../../../components/MetricPicker/MetricPicker', () => ({
  MetricPicker: () => null,
}));

jest.mock('./HostTagQueryEditor', () => ({
  HostTagQueryEditor: ({ value, hostTagValueOptions, onHostTagFilterChange }: any) => (
    <>
      <div data-testid="host-tags">{JSON.stringify(value)}</div>
      <div data-testid="host-tag-values">{JSON.stringify(hostTagValueOptions)}</div>
      <button onClick={() => onHostTagFilterChange([...(value ?? []), { tag: '', value: '', operator: '0' }])}>
        add host tag
      </button>
    </>
  ),
}));

jest.mock('@grafana/runtime', () => ({
  getTemplateSrv: jest.fn(() => ({
    getVariables: jest.fn(() => []),
  })),
}));

const buildDatasource = (): any => ({
  zabbix: {
    getAllGroups: jest.fn().mockResolvedValue([]),
    getAllHosts: jest.fn().mockResolvedValue([]),
    getAllItems: jest.fn().mockResolvedValue([]),
    isZabbix54OrHigher: jest.fn().mockResolvedValue(false),
    version: '7.0.0',
  },
  interpolateVariablesInQueries: jest.fn((queries: any[]) => queries),
});

const queryWithColumns = (names: string[]): any => ({
  refId: 'A',
  queryType: '7',
  group: { filter: '' },
  host: { filter: '' },
  application: { filter: '' },
  itemTag: { filter: '' },
  hostTags: [],
  tableConfig: {
    rowSource: 'host',
    entityPattern: { searchType: 'itemName', pattern: '' },
    metrics: names.map((columnName) => ({ columnName, searchType: 'itemName', pattern: '', aggregation: 'last' })),
  },
});

describe('MultiMetricTableQueryEditor', () => {
  it('shows a column renamed outside the editor and does not write the old name back on blur', async () => {
    const datasource = buildDatasource();
    const onChange = jest.fn();
    const { rerender } = render(
      <MultiMetricTableQueryEditor
        query={queryWithColumns(['CPU', 'Memory'])}
        datasource={datasource}
        onChange={onChange}
      />
    );
    expect(await screen.findByDisplayValue('CPU')).toBeInTheDocument();

    // Same number of columns, only the name changed (for example in the query JSON).
    rerender(
      <MultiMetricTableQueryEditor
        query={queryWithColumns(['CPU load', 'Memory'])}
        datasource={datasource}
        onChange={onChange}
      />
    );

    const input = await screen.findByDisplayValue('CPU load');
    expect(screen.queryByDisplayValue('CPU')).not.toBeInTheDocument();

    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('shows the saved host tags and keeps them when a filter is added', async () => {
    const onChange = jest.fn();
    const saved = { tag: 'class', value: 'database', operator: HostTagOperatorValue.Equals };
    render(
      <MultiMetricTableQueryEditor
        query={{ ...queryWithColumns([]), hostTags: [saved] }}
        datasource={buildDatasource()}
        onChange={onChange}
      />
    );

    expect(await screen.findByTestId('host-tags')).toHaveTextContent(JSON.stringify([saved]));

    fireEvent.click(screen.getByText('add host tag'));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ hostTags: [saved, { tag: '', value: '', operator: HostTagOperatorValue.Contains }] })
    );
  });

  it('suggests the host tag values found on the hosts', async () => {
    const datasource = buildDatasource();
    datasource.zabbix.getAllHosts.mockResolvedValue([
      { name: 'db1', tags: [{ tag: 'class', value: 'database' }] },
      { name: 'web1', tags: [{ tag: 'class', value: 'web' }] },
    ]);
    render(<MultiMetricTableQueryEditor query={queryWithColumns([])} datasource={datasource} onChange={jest.fn()} />);

    await waitFor(() =>
      expect(screen.getByTestId('host-tag-values')).toHaveTextContent(
        JSON.stringify({
          class: [
            { value: 'database', label: 'database' },
            { value: 'web', label: 'web' },
          ],
        })
      )
    );
  });
});
