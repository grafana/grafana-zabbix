import React, { useCallback } from 'react';
import { sortBy } from 'lodash';
import { Button, Combobox, ComboboxOption, RadioButtonGroup, Stack, Tooltip } from '@grafana/ui';
import { ProblemTagFilter, ZabbixTagEvalType } from 'datasource/types/query';
import { TagOperatorLabel, TagOperatorValue } from './types';
import { getHostTagOptionLabel } from './utils';

interface Props {
  tagFilters: ProblemTagFilter[];
  // Tag name suggestions (template variables and tags of the problems the panel fetched)
  tagOptions?: Array<ComboboxOption<string>>;
  // Tag value suggestions keyed by tag name (template variables are included per tag)
  tagValueOptions?: Record<string, Array<ComboboxOption<string>>>;
  version: string;
  // Zabbix >= 5.4 (problem.get/event.get accept operators other than Contains/Equals)
  supportsExtendedOperators: boolean;
  evalType?: ZabbixTagEvalType;
  onChange: (tagFilters: ProblemTagFilter[]) => void;
  onEvalTypeChange: (evalType: ZabbixTagEvalType) => void;
}

const evalTypeOptions = [
  { label: 'AND/OR', value: ZabbixTagEvalType.AndOr },
  { label: 'OR', value: ZabbixTagEvalType.Or },
];

export const ProblemTagFilterEditor = ({
  tagFilters,
  tagOptions,
  tagValueOptions,
  version,
  supportsExtendedOperators,
  evalType,
  onChange,
  onEvalTypeChange,
}: Props) => {
  const operatorOptions: Array<ComboboxOption<TagOperatorValue>> = [
    ...(supportsExtendedOperators
      ? [{ value: TagOperatorValue.Exists, label: TagOperatorLabel.Exists as string }]
      : []),
    { value: TagOperatorValue.Equals, label: TagOperatorLabel.Equals },
    { value: TagOperatorValue.Contains, label: TagOperatorLabel.Contains },
    ...(supportsExtendedOperators
      ? [
          {
            value: TagOperatorValue.DoesNotExist,
            label: getHostTagOptionLabel(TagOperatorValue.DoesNotExist, version),
          },
          {
            value: TagOperatorValue.DoesNotEqual,
            label: getHostTagOptionLabel(TagOperatorValue.DoesNotEqual, version),
          },
          {
            value: TagOperatorValue.DoesNotContain,
            label: getHostTagOptionLabel(TagOperatorValue.DoesNotContain, version),
          },
        ]
      : []),
  ];

  const onAddTagFilter = useCallback(() => {
    onChange([...tagFilters, { tag: '', value: '', operator: TagOperatorValue.Contains }]);
  }, [tagFilters, onChange]);

  const onRemoveTagFilter = useCallback(
    (index: number) => {
      onChange(tagFilters.filter((_, i) => i !== index));
    },
    [tagFilters, onChange]
  );

  const setTagFilterProp = useCallback(
    (index: number, prop: Partial<ProblemTagFilter>) => {
      onChange(tagFilters.map((filter, i) => (i === index ? { ...filter, ...prop } : filter)));
    },
    [tagFilters, onChange]
  );

  return (
    <Stack direction="column" gap={tagFilters.length ? 1 : 0}>
      <Stack direction="row">
        <Tooltip content="Add tag filter">
          <Button icon="plus" variant="secondary" aria-label="Add new tag filter" onClick={onAddTagFilter} />
        </Tooltip>
        {tagFilters.length > 0 && (
          <RadioButtonGroup
            options={evalTypeOptions}
            onChange={onEvalTypeChange}
            value={evalType ?? ZabbixTagEvalType.AndOr}
          />
        )}
      </Stack>
      <Stack direction="column">
        {tagFilters.map((filter, index) => {
          return (
            <Stack key={`problem-tag-filter-${index}`} direction="row">
              <Combobox
                value={filter.tag}
                onChange={(option: ComboboxOption) => setTagFilterProp(index, { tag: option.value })}
                options={tagOptions ?? []}
                width={19}
                createCustomValue={true}
                placeholder="Tag"
              />
              <Combobox
                value={filter.operator}
                onChange={(option: ComboboxOption<TagOperatorValue>) =>
                  setTagFilterProp(index, { operator: option.value })
                }
                options={operatorOptions}
                width={19}
              />
              {filter.operator !== TagOperatorValue.Exists && filter.operator !== TagOperatorValue.DoesNotExist && (
                <Combobox
                  // null, not '': with '' the Combobox resets the typed text whenever a query result rebuilds the options.
                  value={filter.value || null}
                  onChange={(option: ComboboxOption | null) => setTagFilterProp(index, { value: option?.value ?? '' })}
                  // Saved value first, even when it is not a suggestion. The Combobox highlights the saved option's
                  // index (or the first option) and Enter/Tab selects whatever is there, also after typing filters
                  // the list, so at any other index the saved value could be cleared or replaced by another one.
                  options={
                    filter.value && !tagValueOptions?.[filter.tag]?.some((option) => option.value === filter.value)
                      ? [{ value: filter.value, label: filter.value }, ...(tagValueOptions?.[filter.tag] ?? [])]
                      : sortBy(tagValueOptions?.[filter.tag] ?? [], (option) => option.value !== filter.value)
                  }
                  width={19}
                  createCustomValue={true}
                  isClearable={true}
                  placeholder="Tag value"
                />
              )}
              <Tooltip content="Remove tag filter">
                <Button
                  key={`remove-problem-tag-${index}`}
                  icon="minus"
                  variant="secondary"
                  aria-label="Remove tag filter"
                  onClick={() => onRemoveTagFilter(index)}
                />
              </Tooltip>
            </Stack>
          );
        })}
      </Stack>
    </Stack>
  );
};
