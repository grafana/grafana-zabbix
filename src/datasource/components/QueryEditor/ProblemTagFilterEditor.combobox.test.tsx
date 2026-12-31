import React, { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ProblemTagFilterEditor } from './ProblemTagFilterEditor';
import { ProblemTagFilter, ZabbixTagEvalType } from '../../types/query';
import { TagOperatorValue } from './types';

// Uses the real @grafana/ui Combobox (ProblemTagFilterEditor.test.tsx mocks it): the
// Combobox highlights by the selected option's position in the unfiltered list, so
// typing over a selected value can select nothing.
const buildTagValueOptions = () => ({
  service: ['$env', 'db', 'web'].map((value) => ({ value, label: value })),
});

const setup = (value: string) => {
  const onChange = jest.fn();
  const Wrapper = ({ tagValueOptions }: { tagValueOptions: ReturnType<typeof buildTagValueOptions> }) => {
    const [tagFilters, setTagFilters] = useState<ProblemTagFilter[]>([
      { tag: 'service', value, operator: TagOperatorValue.Contains },
    ]);
    return (
      <ProblemTagFilterEditor
        tagFilters={tagFilters}
        tagValueOptions={tagValueOptions}
        version="7.0.0"
        supportsExtendedOperators={true}
        evalType={ZabbixTagEvalType.AndOr}
        onChange={(filters) => {
          onChange(filters);
          setTagFilters(filters);
        }}
        onEvalTypeChange={jest.fn()}
      />
    );
  };
  const { rerender } = render(<Wrapper tagValueOptions={buildTagValueOptions()} />);
  return {
    onChange,
    user: userEvent.setup(),
    // A query result rebuilds the options, even when the values are the same
    receiveQueryResult: () => rerender(<Wrapper tagValueOptions={buildTagValueOptions()} />),
  };
};

describe('ProblemTagFilterEditor with the real Combobox', () => {
  beforeAll(() => {
    // jsdom has no canvas; the Combobox measures option widths with it
    jest
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({ measureText: () => ({ width: 0 }) } as unknown as RenderingContext);
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  it.each([
    ['custom', '{Enter}'],
    ['custom', '{Tab}'],
    ['db', '{Enter}'],
    ['db', '{Tab}'],
  ])('replaces the selected value when typing "%s" and pressing %s', async (typed, key) => {
    const { onChange, user } = setup('web');
    const valueInput = screen.getByDisplayValue('web');

    await user.click(valueInput);
    await user.keyboard(`${typed}${key}`);

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0][0].value).toBe(typed);
    expect(valueInput).toHaveValue(typed);
  });

  it.each([
    ['web', '{Enter}'],
    ['web', '{Tab}'],
    ['not-a-suggestion', '{Enter}'],
    ['not-a-suggestion', '{Tab}'],
  ])('keeps the saved value "%s" when clicking the field and pressing %s', async (saved, key) => {
    const { onChange, user } = setup(saved);
    const valueInput = screen.getByDisplayValue(saved);

    await user.click(valueInput);
    await user.keyboard(key);

    expect(onChange).not.toHaveBeenCalled();
    expect(valueInput).toHaveValue(saved);
  });

  it('keeps the typed text when a query result arrives while typing in an empty field', async () => {
    const { onChange, user, receiveQueryResult } = setup('');
    const valueInput = screen.getByPlaceholderText('Tag value');

    await user.click(valueInput);
    await user.keyboard('cust');
    receiveQueryResult();
    await user.keyboard('om{Enter}');

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0][0].value).toBe('custom');
  });
});
