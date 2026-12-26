import React, { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { ApmAttributeFiltersEditor } from './ApmAttributeFiltersEditor';
import { ApmAttributeFilter } from '../../types/query';

const comboboxSpy = jest.fn();

jest.mock('@grafana/ui', () => ({
  ...jest.requireActual('@grafana/ui'),
  Combobox: (props: any) => {
    comboboxSpy(props);
    return null;
  },
}));

jest.mock('@grafana/runtime', () => ({
  getTemplateSrv: () => ({ getVariables: () => [{ name: 'tenant', type: 'query' }] }),
}));

const filters: ApmAttributeFilter[] = [
  { scope: 'resource', key: 'service.name', value: 'checkout', operator: 1 },
  { scope: 'resource', key: 'tenant', value: 'acme', operator: 1 },
  { scope: 'log', key: 'app', value: 'web', operator: 1 },
];

describe('ApmAttributeFiltersEditor', () => {
  let current: ApmAttributeFilter[];

  const Harness = () => {
    const [value, setValue] = useState(filters);
    current = value;
    return <ApmAttributeFiltersEditor value={value} onChange={setValue} />;
  };

  const inputValues = (placeholder: string) =>
    screen.getAllByPlaceholderText<HTMLInputElement>(placeholder).map((input) => input.value);

  it('shows the remaining filters after removing a middle row and keeps them on blur', () => {
    render(<Harness />);
    fireEvent.click(screen.getAllByLabelText('Remove attribute filter')[1]);

    expect(inputValues('Attribute key')).toEqual(['service.name', 'app']);
    expect(inputValues('Attribute value')).toEqual(['checkout', 'web']);

    const keyInput = screen.getAllByPlaceholderText('Attribute key')[1];
    fireEvent.focus(keyInput);
    fireEvent.blur(keyInput);
    expect(current).toEqual([filters[0], filters[2]]);
  });

  it('commits a typed key and value on blur', () => {
    render(<Harness />);
    const keyInput = screen.getAllByPlaceholderText('Attribute key')[1];
    fireEvent.change(keyInput, { target: { value: 'region' } });
    expect(inputValues('Attribute key')[1]).toBe('region');
    expect(current).toEqual(filters);
    fireEvent.blur(keyInput);

    const valueInput = screen.getAllByPlaceholderText('Attribute value')[1];
    fireEvent.change(valueInput, { target: { value: 'eu' } });
    fireEvent.blur(valueInput);

    expect(current).toEqual([filters[0], { ...filters[1], key: 'region', value: 'eu' }, filters[2]]);
  });

  it('starts a new filter with the first of the given scopes', () => {
    const onChange = jest.fn();
    const scopes = [
      { value: 'metric' as const, label: 'Metric' },
      { value: 'resource' as const, label: 'Resource' },
    ];
    render(<ApmAttributeFiltersEditor value={[]} onChange={onChange} scopes={scopes} />);

    fireEvent.click(screen.getByLabelText('Add new attribute filter'));
    expect(onChange).toHaveBeenCalledWith([{ scope: 'metric', key: '', value: '', operator: 0 }]);
  });

  it('suggests the keys and values seen in the data for the scope of each filter', () => {
    comboboxSpy.mockClear();
    const onChange = jest.fn();
    const value: ApmAttributeFilter[] = [{ scope: 'metric', key: 'http.route', value: '/pay', operator: 1 }];
    render(
      <ApmAttributeFiltersEditor
        value={value}
        onChange={onChange}
        suggestions={{ metric: { 'http.route': ['/pay', '/cart'], status: ['200'] }, resource: { 'host.name': [] } }}
      />
    );

    expect(screen.queryByPlaceholderText('Attribute key')).toBeNull();
    const field = (label: string) => comboboxSpy.mock.calls.map(([p]) => p).find((p) => p['aria-label'] === label);
    expect(field('Attribute key').options.map((o: any) => o.value)).toEqual(['http.route', 'status']);
    expect(field('Attribute value').options.map((o: any) => o.value)).toEqual(['$tenant', '/cart', '/pay']);
    expect(field('Attribute value').createCustomValue).toBe(true);

    field('Attribute value').onChange({ value: '/cart' });
    expect(onChange).toHaveBeenCalledWith([{ ...value[0], value: '/cart' }]);
  });
});
