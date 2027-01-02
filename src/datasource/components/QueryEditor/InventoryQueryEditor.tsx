import React from 'react';

import { InlineField, MultiSelect } from '@grafana/ui';
import { SelectableValue } from '@grafana/data';
import { QueryEditorRow } from './QueryEditorRow';
import { ZabbixDatasource } from '../../datasource';
import { ZabbixMetricsQuery } from '../../types/query';
import { useItemPickerOptions } from '../../hooks/useItemPickerOptions';
import { PickerFields } from './PickerFields';
import { DEFAULT_INVENTORY_FIELDS, INVENTORY_FIELDS } from '../../constants';

const inventoryFieldOptions: Array<SelectableValue<string>> = INVENTORY_FIELDS.map((f) => ({ value: f, label: f }));

export interface Props {
  query: ZabbixMetricsQuery;
  datasource: ZabbixDatasource;
  onChange: (query: ZabbixMetricsQuery) => void;
}

export const InventoryQueryEditor = ({ query, datasource, onChange }: Props) => {
  const suggestions = useItemPickerOptions(datasource, query, { fields: ['group', 'host'] });

  const onFieldsChange = (options: Array<SelectableValue<string>>) => {
    onChange({ ...query, inventoryFields: options.map((o) => o.value!) });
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
        <InlineField
          label="Fields"
          labelWidth={12}
          tooltip="Host inventory fields. location_lat/location_lon are returned as numeric latitude/longitude for the Geomap panel."
        >
          <MultiSelect
            width={64}
            isClearable={true}
            placeholder={DEFAULT_INVENTORY_FIELDS.join(', ')}
            value={query.inventoryFields}
            options={inventoryFieldOptions}
            onChange={onFieldsChange}
          />
        </InlineField>
      </QueryEditorRow>
    </>
  );
};
