import React from 'react';
import { render, waitFor } from '@testing-library/react';
import { LogsQueryEditor } from './LogsQueryEditor';
import { HostTagQueryEditor } from './HostTagQueryEditor';

jest.mock('@grafana/runtime', () => ({
  ...jest.requireActual('@grafana/runtime'),
  getTemplateSrv: () => ({ getVariables: () => [] }),
}));
jest.mock('@grafana/ui', () => ({
  ...jest.requireActual('@grafana/ui'),
  Combobox: () => null,
}));
jest.mock('../../../components', () => ({ MetricPicker: () => null }));
jest.mock('../../hooks/useInterpolatedQuery', () => ({ useInterpolatedQuery: (_ds: any, query: any) => query }));
jest.mock('./HostTagQueryEditor', () => ({ HostTagQueryEditor: jest.fn(() => null) }));

describe('LogsQueryEditor', () => {
  it('passes the saved host tag filters and the tag value suggestions to the host tag editor', async () => {
    const hostTags = [{ tag: 'env', value: 'prod', operator: '1' }];
    const datasource: any = {
      zabbix: {
        version: '8.0.0',
        getAllGroups: jest.fn().mockResolvedValue([]),
        getAllHosts: jest.fn().mockResolvedValue([{ name: 'web-1', tags: [{ tag: 'env', value: 'prod' }] }]),
        getAllApps: jest.fn().mockResolvedValue([]),
        getAllItems: jest.fn().mockResolvedValue([]),
        isZabbix54OrHigher: jest.fn().mockResolvedValue(true),
        supportsApplications: () => false,
        supportsApmLogsSync: () => true,
      },
    };
    const query: any = {
      group: { filter: 'Servers' },
      host: { filter: '' },
      application: { filter: '' },
      itemTag: { filter: '' },
      item: { filter: '' },
      hostTags,
      options: {},
    };

    render(<LogsQueryEditor query={query} datasource={datasource} onChange={jest.fn()} />);

    await waitFor(() =>
      expect(jest.mocked(HostTagQueryEditor).mock.lastCall?.[0]).toMatchObject({
        value: hostTags,
        hostTagOptions: [{ value: 'env', label: 'env' }],
        hostTagValueOptions: { env: [{ value: 'prod', label: 'prod' }] },
      })
    );
  });
});
