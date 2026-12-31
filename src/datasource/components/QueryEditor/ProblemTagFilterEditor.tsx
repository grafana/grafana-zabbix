import React, { FormEvent, useCallback, useState } from 'react';
import { Button, Combobox, ComboboxOption, Input, RadioButtonGroup, Stack, Tooltip } from '@grafana/ui';
import { ProblemTagFilter, ZabbixTagEvalType } from 'datasource/types/query';
import { TagOperatorLabel, TagOperatorValue } from './types';
import { getHostTagOptionLabel } from './utils';
import { isRegex } from '../../utils';

interface Props {
  tagFilters: ProblemTagFilter[];
  // Tag name suggestions (template variables and tags of the problems the panel fetched)
  tagOptions?: Array<ComboboxOption<string>>;
  version: string;
  // Zabbix >= 5.4 (problem.get/event.get accept operators other than Contains/Equals)
  supportsExtendedOperators: boolean;
  evalType?: ZabbixTagEvalType;
  // When set, the AND/OR switch is disabled and this text explains why
  evalTypeDisabledReason?: string;
  // When set, a row whose tag is a regex (/.../) is matched as Equals on the tags it finds: its operator
  // and value are disabled and this text explains why
  regexRowReason?: string;
  addLabel?: string;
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
  version,
  supportsExtendedOperators,
  evalType,
  evalTypeDisabledReason,
  regexRowReason,
  addLabel = 'Add new tag filter',
  onChange,
  onEvalTypeChange,
}: Props) => {
  const [valueDrafts, setValueDrafts] = useState<Record<number, string>>({});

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
      setValueDrafts((prevDrafts) => {
        const nextDrafts: Record<number, string> = {};
        Object.entries(prevDrafts).forEach(([key, draft]) => {
          const i = Number(key);
          if (i < index) {
            nextDrafts[i] = draft;
          } else if (i > index) {
            nextDrafts[i - 1] = draft;
          }
        });
        return nextDrafts;
      });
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
          <Button icon="plus" variant="secondary" aria-label={addLabel} onClick={onAddTagFilter} />
        </Tooltip>
        {tagFilters.length > 0 && !evalTypeDisabledReason && (
          <RadioButtonGroup
            options={evalTypeOptions}
            onChange={onEvalTypeChange}
            value={evalType ?? ZabbixTagEvalType.AndOr}
          />
        )}
        {tagFilters.length > 0 && evalTypeDisabledReason && (
          <Tooltip content={evalTypeDisabledReason}>
            <div>
              <RadioButtonGroup options={evalTypeOptions} value={evalType} disabled />
            </div>
          </Tooltip>
        )}
      </Stack>
      <Stack direction="column">
        {tagFilters.map((filter, index) => {
          const regexRow = !!regexRowReason && isRegex(filter.tag);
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
              {regexRow && (
                <Tooltip content={regexRowReason!}>
                  <Stack direction="row">
                    <Combobox
                      value={TagOperatorValue.Equals}
                      onChange={() => {}}
                      options={operatorOptions}
                      width={19}
                      disabled
                    />
                    <Input value="" width={19} placeholder="Tag value" disabled />
                  </Stack>
                </Tooltip>
              )}
              {!regexRow && (
                <Combobox
                  value={filter.operator}
                  onChange={(option: ComboboxOption<TagOperatorValue>) =>
                    setTagFilterProp(index, { operator: option.value })
                  }
                  options={operatorOptions}
                  width={19}
                />
              )}
              {!regexRow &&
                filter.operator !== TagOperatorValue.Exists &&
                filter.operator !== TagOperatorValue.DoesNotExist && (
                  <Input
                    value={valueDrafts[index] ?? filter.value}
                    onChange={(evt: FormEvent<HTMLInputElement>) => {
                      const value = evt?.currentTarget?.value ?? '';
                      setValueDrafts((prevDrafts) => ({ ...prevDrafts, [index]: value }));
                    }}
                    onBlur={(evt: FormEvent<HTMLInputElement>) =>
                      setTagFilterProp(index, { value: evt?.currentTarget?.value ?? '' })
                    }
                    width={19}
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
