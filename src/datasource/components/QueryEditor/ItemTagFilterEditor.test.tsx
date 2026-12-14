import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { ItemTagFilterEditor } from './ItemTagFilterEditor';
import { ZabbixTagEvalType } from '../../types/query';
import { TagOperatorValue } from './types';

const radioButtonGroupSpy = jest.fn();
const tooltipSpy = jest.fn();

jest.mock('@grafana/ui', () => ({
  Combobox: () => <div />,
  Input: () => <input />,
  Button: (props: any) => <button aria-label={props['aria-label']} onClick={props.onClick} />,
  Tooltip: ({ children, content }: any) => {
    tooltipSpy(content);
    return <>{children}</>;
  },
  Stack: ({ children }: any) => <div>{children}</div>,
  RadioButtonGroup: (props: any) => {
    radioButtonGroupSpy(props);
    return <div />;
  },
}));

const datasource: any = { zabbix: { version: '7.0.0', supportsProblemTagOperators: () => true } };
const row = (tag: string) => ({ tag, value: '', operator: TagOperatorValue.Equals });
const lastRadioProps = () => radioButtonGroupSpy.mock.calls[radioButtonGroupSpy.mock.calls.length - 1][0];

describe('ItemTagFilterEditor', () => {
  beforeEach(() => jest.clearAllMocks());

  it('edits itemTagsEvalType, not the host tag evaltype', () => {
    const onChange = jest.fn();
    const query: any = { itemTags: [row('env')], itemTagsEvalType: ZabbixTagEvalType.AndOr, evaltype: '2' };
    render(<ItemTagFilterEditor query={query} datasource={datasource} onChange={onChange} />);

    expect(lastRadioProps().value).toBe(ZabbixTagEvalType.AndOr);
    expect(lastRadioProps().disabled).toBeFalsy();
    lastRadioProps().onChange(ZabbixTagEvalType.Or);
    expect(onChange).toHaveBeenCalledWith({ ...query, itemTagsEvalType: ZabbixTagEvalType.Or });
  });

  it('defaults to OR, the behaviour of the free-text filter', () => {
    render(
      <ItemTagFilterEditor query={{ itemTags: [row('env')] } as any} datasource={datasource} onChange={jest.fn()} />
    );
    expect(lastRadioProps().value).toBe(ZabbixTagEvalType.Or);
  });

  it('forces OR and disables the switch, with a tooltip, while a regex row is present', () => {
    const query: any = { itemTags: [row('/^env/'), row('team')], itemTagsEvalType: ZabbixTagEvalType.AndOr };
    render(<ItemTagFilterEditor query={query} datasource={datasource} onChange={jest.fn()} />);

    expect(lastRadioProps().value).toBe(ZabbixTagEvalType.Or);
    expect(lastRadioProps().disabled).toBe(true);
    expect(tooltipSpy).toHaveBeenCalledWith(expect.stringContaining('regex'));
  });

  it('adds rows to itemTags', () => {
    const onChange = jest.fn();
    render(<ItemTagFilterEditor query={{ itemTags: [] } as any} datasource={datasource} onChange={onChange} />);

    fireEvent.click(screen.getByLabelText('Add item tag filter'));
    expect(onChange).toHaveBeenCalledWith({
      itemTags: [{ tag: '', value: '', operator: TagOperatorValue.Contains }],
    });
  });
});
