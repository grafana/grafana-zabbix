import React, { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { ApmAttributeFiltersEditor } from './ApmAttributeFiltersEditor';
import { ApmAttributeFilter } from '../../types/query';

jest.mock('@grafana/ui', () => ({
  ...jest.requireActual('@grafana/ui'),
  Combobox: () => null,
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
});
