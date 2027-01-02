import _ from 'lodash';
import React, { useEffect } from 'react';
import { useAsyncFn } from '../../hooks/useAsyncFn';

import { InlineField, ComboboxOption } from '@grafana/ui';
import { QueryEditorRow } from './QueryEditorRow';
import { MetricPicker } from '../../../components';
import { getVariableOptions } from './utils';
import { ZabbixDatasource } from '../../datasource';
import { ZabbixMetricsQuery } from '../../types/query';
import { useInterpolatedQuery } from '../../hooks/useInterpolatedQuery';
import { useItemPickerOptions } from '../../hooks/useItemPickerOptions';
import { PickerFields } from './PickerFields';

export interface Props {
  query: ZabbixMetricsQuery;
  datasource: ZabbixDatasource;
  onChange: (query: ZabbixMetricsQuery) => void;
}

export const UserMacrosQueryEditor = ({ query, datasource, onChange }: Props) => {
  const interpolatedQuery = useInterpolatedQuery(datasource, query);
  const suggestions = useItemPickerOptions(datasource, query, { fields: ['group', 'host'] });

  const loadMacrosOptions = async (group: string, host: string) => {
    const macros = await datasource.zabbix.getAllMacros(group, host);
    let options: Array<ComboboxOption<string>> = macros?.map((m) => ({
      value: m.macro,
      label: m.macro,
    }));
    options = _.uniqBy(options, (o) => o.value);
    options.unshift({ value: '/.*/' });
    options.unshift(...getVariableOptions());
    return options;
  };

  const [{ loading: macrosLoading, value: macrosOptions }, fetchmacros] = useAsyncFn(async () => {
    const options = await loadMacrosOptions(interpolatedQuery.group.filter, interpolatedQuery.host.filter);
    return options;
  }, [interpolatedQuery.group.filter, interpolatedQuery.host.filter]);

  // Update suggestions on every metric change
  const groupFilter = interpolatedQuery.group?.filter;
  const hostFilter = interpolatedQuery.host?.filter;

  useEffect(() => {
    fetchmacros();
  }, [groupFilter, hostFilter]);

  const onFilterChange = (prop: string) => {
    return (value: string) => {
      if (value !== null) {
        onChange({ ...query, [prop]: { filter: value } });
      }
    };
  };

  return (
    <>
      <QueryEditorRow>
        <PickerFields
          query={query}
          datasource={datasource}
          suggestions={suggestions}
          fields={['group', 'host']}
          onChange={onChange}
        />
      </QueryEditorRow>
      <QueryEditorRow>
        <InlineField label="Macros" labelWidth={12}>
          <MetricPicker
            width={24}
            value={query.macro.filter}
            options={macrosOptions}
            isLoading={macrosLoading}
            onChange={onFilterChange('macro')}
            createCustomValue={true}
            placeholder="Macro name"
          />
        </InlineField>
      </QueryEditorRow>
    </>
  );
};
