import React, { FormEvent, useState } from 'react';
import { Button, Combobox, ComboboxOption, Input, Stack, Tooltip } from '@grafana/ui';
import { ApmAttributeFilter, ApmAttributeScope } from 'datasource/types/query';
import { getVariableOptions } from './utils';

// Attribute keys seen in the data, with the values seen for each, per scope
export type ApmAttributeSuggestions = Partial<Record<ApmAttributeScope, Record<string, string[]>>>;

interface Props {
  value?: ApmAttributeFilter[];
  onChange: (filters: ApmAttributeFilter[]) => void;
  // Scopes a filter can use; a new filter starts with the first one
  scopes?: Array<ComboboxOption<ApmAttributeScope>>;
  // When given, the key and value fields suggest these and still accept any typed text
  suggestions?: ApmAttributeSuggestions;
}

export const logAttributeScopes: Array<ComboboxOption<ApmAttributeScope>> = [
  { value: 'resource', label: 'Resource' },
  { value: 'scope', label: 'Scope' },
  { value: 'log', label: 'Log' },
];

// APM attribute filter operators
const operatorOptions: Array<ComboboxOption<number>> = [
  { value: 0, label: 'Contains' },
  { value: 1, label: 'Equals' },
  { value: 2, label: 'Does not contain' },
  { value: 3, label: 'Does not equal' },
  { value: 4, label: 'Exists' },
  { value: 5, label: 'Does not exist' },
];

const OP_EXISTS = 4;
const OP_NOT_EXISTS = 5;

const toOptions = (values: string[]): Array<ComboboxOption<string>> =>
  [...values].sort().map((v) => ({ value: v, label: v }));

export const ApmAttributeFiltersEditor = ({ value, onChange, scopes = logAttributeScopes, suggestions }: Props) => {
  const filters = value ?? [];
  // Text being typed; one is enough because only one input has focus. Saved to the query on blur.
  const [draft, setDraft] = useState<{ index: number; field: 'key' | 'value'; text: string }>();

  const onAdd = () => {
    onChange([...filters, { scope: scopes[0].value, key: '', value: '', operator: 0 }]);
  };

  const onRemove = (index: number) => {
    onChange(filters.filter((_, i) => i !== index));
  };

  const onFieldChange = (index: number, field: keyof ApmAttributeFilter, fieldValue: any) => {
    onChange(filters.map((f, i) => (i === index ? { ...f, [field]: fieldValue } : f)));
  };

  const getTextInputProps = (index: number, field: 'key' | 'value') => ({
    value: draft?.index === index && draft.field === field ? draft.text : filters[index][field],
    onChange: (evt: FormEvent<HTMLInputElement>) => setDraft({ index, field, text: evt.currentTarget.value }),
    onBlur: (evt: FormEvent<HTMLInputElement>) => {
      onFieldChange(index, field, evt.currentTarget.value);
      setDraft(undefined);
    },
  });

  const renderTextField = (index: number, field: 'key' | 'value', placeholder: string) => {
    if (!suggestions) {
      return <Input {...getTextInputProps(index, field)} width={19} placeholder={placeholder} />;
    }
    const filter = filters[index];
    const known = suggestions[filter.scope] ?? {};
    const options =
      field === 'key'
        ? toOptions(Object.keys(known))
        : [...getVariableOptions(), ...toOptions(known[filter.key] ?? [])];
    return (
      <Combobox<string>
        aria-label={placeholder}
        value={filter[field] || null}
        options={options}
        onChange={(option) => onFieldChange(index, field, option?.value ?? '')}
        createCustomValue={true}
        placeholder={placeholder}
        width={19}
      />
    );
  };

  return (
    <div>
      <Stack direction="row">
        <Tooltip content="Add attribute filter">
          <Button icon="plus" variant="secondary" aria-label="Add new attribute filter" onClick={onAdd} />
        </Tooltip>
      </Stack>
      <Stack direction="column">
        {filters.map((filter, index) => (
          <Stack key={`apm-attribute-filter-${index}`} direction="row">
            <Combobox
              value={filter.scope}
              onChange={(option: ComboboxOption<ApmAttributeScope>) => onFieldChange(index, 'scope', option.value)}
              options={scopes}
              width={13}
            />
            {renderTextField(index, 'key', 'Attribute key')}
            <Combobox
              value={filter.operator}
              onChange={(option: ComboboxOption<number>) => onFieldChange(index, 'operator', option.value)}
              options={operatorOptions}
              width={17}
            />
            {filter.operator !== OP_EXISTS &&
              filter.operator !== OP_NOT_EXISTS &&
              renderTextField(index, 'value', 'Attribute value')}
            <Tooltip content="Remove attribute filter">
              <Button
                icon="minus"
                variant="secondary"
                aria-label="Remove attribute filter"
                onClick={() => onRemove(index)}
              />
            </Tooltip>
          </Stack>
        ))}
      </Stack>
    </div>
  );
};
