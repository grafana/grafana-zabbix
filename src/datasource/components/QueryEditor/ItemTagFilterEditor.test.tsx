import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { ItemTagFilterEditor } from './ItemTagFilterEditor';
import { ZabbixTagEvalType } from '../../types/query';
import { TagOperatorValue } from './types';

const radioButtonGroupSpy = jest.fn();
const tooltipSpy = jest.fn();
const comboboxSpy = jest.fn();

jest.mock('@grafana/ui', () => ({
  Combobox: (props: any) => {
    comboboxSpy(props);
    return <div />;
  },
  Input: (props: any) => <input aria-label="Tag value" disabled={props.disabled} />,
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

  it('disables the operator and value of a regex row, with a tooltip, and shows Equals', () => {
    const query: any = { itemTags: [{ tag: '/^env/', value: 'prod', operator: TagOperatorValue.DoesNotExist }] };
    render(<ItemTagFilterEditor query={query} datasource={datasource} onChange={jest.fn()} />);

    const operator = comboboxSpy.mock.calls.map(([p]) => p).find((p) => p.placeholder !== 'Tag');
    expect(operator.disabled).toBe(true);
    expect(operator.value).toBe(TagOperatorValue.Equals);
    expect(screen.getByLabelText('Tag value')).toBeDisabled();
    expect(tooltipSpy).toHaveBeenCalledWith(expect.stringContaining('no operator or value'));
  });

  it('keeps the operator and value of a plain row enabled', () => {
    render(
      <ItemTagFilterEditor query={{ itemTags: [row('env')] } as any} datasource={datasource} onChange={jest.fn()} />
    );

    const operator = comboboxSpy.mock.calls.map(([p]) => p).find((p) => p.placeholder !== 'Tag');
    expect(operator.disabled).toBeFalsy();
    expect(screen.getByLabelText('Tag value')).not.toBeDisabled();
  });

  it('stores a regex row as Equals with no value', () => {
    const onChange = jest.fn();
    const regexRow = { tag: '/^env/', value: 'prod', operator: TagOperatorValue.DoesNotExist };
    render(
      <ItemTagFilterEditor
        query={{ itemTags: [regexRow, row('team')] } as any}
        datasource={datasource}
        onChange={onChange}
      />
    );

    fireEvent.click(screen.getAllByLabelText('Remove tag filter')[1]);
    expect(onChange).toHaveBeenCalledWith({
      itemTags: [{ tag: '/^env/', value: '', operator: TagOperatorValue.Equals }],
    });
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
