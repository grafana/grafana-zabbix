import React from 'react';
import { ComboboxOption } from '@grafana/ui';
import { ItemTagFilter, ZabbixMetricsQuery, ZabbixTagEvalType } from '../../types/query';
import { isRegex } from '../../utils';
import { ZabbixDatasource } from '../../datasource';
import { ProblemTagFilterEditor } from './ProblemTagFilterEditor';
import { TagOperatorValue } from './types';

interface Props {
  query: ZabbixMetricsQuery;
  datasource: ZabbixDatasource;
  tagOptions?: Array<ComboboxOption<string>>;
  onChange: (query: ZabbixMetricsQuery) => void;
}

/** The item tag builder: the problem tag builder bound to the query's itemTags and itemTagsEvalType. */
export const ItemTagFilterEditor = ({ query, datasource, tagOptions, onChange }: Props) => {
  const itemTags = query.itemTags ?? [];
  // A regex row expands to several tag names, and AND/OR would require all of them
  const hasRegex = itemTags.some((f) => isRegex(f.tag));
  return (
    <ProblemTagFilterEditor
      tagFilters={itemTags}
      tagOptions={tagOptions}
      version={datasource.zabbix.version}
      supportsExtendedOperators={datasource.zabbix.supportsProblemTagOperators()}
      evalType={hasRegex ? ZabbixTagEvalType.Or : (query.itemTagsEvalType ?? ZabbixTagEvalType.Or)}
      evalTypeDisabledReason={
        hasRegex ? 'A regex tag matches any of its tags, so rows are combined with OR' : undefined
      }
      regexRowReason="A regex tag matches the item tags it finds with Equals, so it has no operator or value"
      addLabel="Add item tag filter"
      onChange={(rows: ItemTagFilter[]) =>
        onChange({
          ...query,
          // Keep the stored row in line with how a regex row is matched
          itemTags: rows.map((row) =>
            isRegex(row.tag) ? { ...row, operator: TagOperatorValue.Equals, value: '' } : row
          ),
        })
      }
      onEvalTypeChange={(itemTagsEvalType) => onChange({ ...query, itemTagsEvalType })}
    />
  );
};
