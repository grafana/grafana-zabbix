import React from 'react';
import { render, waitFor } from '@testing-library/react';
import { ScopedVars } from '@grafana/data';
import { MetricsQueryEditor } from './MetricsQueryEditor';
import { ZabbixTagEvalType } from '../../types/query';

jest.mock('../../../components', () => ({
  MetricPicker: () => null,
}));

jest.mock('./HostTagQueryEditor', () => ({
  HostTagQueryEditor: () => null,
}));

jest.mock('@grafana/runtime', () => ({
  getTemplateSrv: jest.fn(() => ({
    getVariables: jest.fn(() => []),
  })),
}));

const baseQuery: any = {
  group: { filter: 'LOKI-${env}' },
  host: { filter: '' },
  application: { filter: '' },
  itemTag: { filter: '' },
  item: { filter: '' },
  hostTags: [],
  evaltype: ZabbixTagEvalType.AndOr,
  options: { showDisabledItems: false },
};

// Resolves ${env} only from the scopedVars it is given, the way Grafana resolves a tab-level
// variable only through the panel's __sceneObject.
const interpolate = (queries: any[], scopedVars: ScopedVars) =>
  queries.map((q) => ({
    ...q,
    group: { filter: q.group.filter.replace('${env}', scopedVars.env?.value ?? '${env}') },
  }));

const buildDatasource = () => ({
  zabbix: {
    getAllGroups: jest.fn().mockResolvedValue([]),
    getAllHosts: jest.fn().mockResolvedValue([]),
    getAllApps: jest.fn().mockResolvedValue([]),
    getAllItems: jest.fn().mockResolvedValue([]),
    isZabbix54OrHigher: jest.fn().mockResolvedValue(true),
    supportsApplications: jest.fn(() => false),
    version: '7.0.0',
  },
  interpolateVariablesInQueries: jest.fn(interpolate),
});

describe('MetricsQueryEditor', () => {
  it('resolves the group filter with the panel scopedVars when loading host and host tag options', async () => {
    const datasource = buildDatasource();
    const scopedVars: ScopedVars = { env: { text: 'prod', value: 'prod' } };

    render(
      <MetricsQueryEditor
        query={baseQuery}
        datasource={datasource as any}
        onChange={jest.fn()}
        scopedVars={scopedVars}
      />
    );

    await waitFor(() => {
      expect(datasource.zabbix.getAllHosts).toHaveBeenCalledWith('LOKI-prod', false, [], ZabbixTagEvalType.AndOr);
      expect(datasource.zabbix.getAllHosts).toHaveBeenCalledWith('LOKI-prod', true);
    });
    const groupArgs = datasource.zabbix.getAllHosts.mock.calls.map((call: any[]) => call[0]);
    expect(groupArgs.every((group: string) => group === 'LOKI-prod')).toBe(true);
  });
});
