import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import * as c from '../../constants';
import { QueryOptionsEditor } from './QueryOptionsEditor';

// Combobox measures its text on a canvas, which jsdom does not have
jest.mock('@grafana/ui', () => ({
  ...jest.requireActual('@grafana/ui'),
  Combobox: () => <div />,
}));

describe('QueryOptionsEditor', () => {
  const setup = (queryType: string, directDB = false) => {
    const onChange = jest.fn();
    render(<QueryOptionsEditor queryType={queryType} queryOptions={{}} directDB={directDB} onChange={onChange} />);
    fireEvent.click(screen.getByText('Options'));
    return onChange;
  };

  it.each([c.MODE_METRICS, c.MODE_ITEMID])('turns on carryLastValue for query type %s', (queryType) => {
    const onChange = setup(queryType);
    fireEvent.click(screen.getByTestId('zabbix-carry-last-value'));
    expect(onChange).toHaveBeenCalledWith({ carryLastValue: true });
  });

  it('hides carryLastValue where it has no effect', () => {
    setup(c.MODE_ITSERVICE);
    expect(screen.queryByTestId('zabbix-carry-last-value')).not.toBeInTheDocument();
  });

  it('hides carryLastValue with Direct DB Connection', () => {
    setup(c.MODE_METRICS, true);
    expect(screen.queryByTestId('zabbix-carry-last-value')).not.toBeInTheDocument();
  });
});
