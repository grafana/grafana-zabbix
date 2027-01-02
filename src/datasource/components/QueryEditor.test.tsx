import React from 'react';
import { render } from '@testing-library/react';
import { ScopedVars } from '@grafana/data';
import { QueryEditor } from './QueryEditor';
import * as c from '../constants';

const metricsEditorSpy = jest.fn();
const textMetricsEditorSpy = jest.fn();
const triggersEditorSpy = jest.fn();
const userMacrosEditorSpy = jest.fn();

jest.mock('./QueryEditor/MetricsQueryEditor', () => ({
  MetricsQueryEditor: (props: any) => {
    metricsEditorSpy(props);
    return null;
  },
}));
jest.mock('./QueryEditor/TextMetricsQueryEditor', () => ({
  TextMetricsQueryEditor: (props: any) => {
    textMetricsEditorSpy(props);
    return null;
  },
}));
jest.mock('./QueryEditor/TriggersQueryEditor', () => ({
  TriggersQueryEditor: (props: any) => {
    triggersEditorSpy(props);
    return null;
  },
}));
jest.mock('./QueryEditor/UserMacrosQueryEditor', () => ({
  UserMacrosQueryEditor: (props: any) => {
    userMacrosEditorSpy(props);
    return null;
  },
}));
jest.mock('./QueryEditor/ProblemAnnotationsEditor', () => ({ ProblemAnnotationsEditor: () => null }));
jest.mock('./QueryEditor/QueryFunctionsEditor', () => ({ QueryFunctionsEditor: () => null }));
jest.mock('./QueryEditor/QueryOptionsEditor', () => ({ QueryOptionsEditor: () => null }));
jest.mock('./ItemCountWarning', () => ({ ItemCountWarning: () => null }));
jest.mock('./TimeRangeWarning', () => ({ TimeRangeWarning: () => null }));

jest.mock('@grafana/ui', () => ({
  ...jest.requireActual('@grafana/ui'),
  Combobox: () => null,
  InlineField: ({ children }: any) => <div>{children}</div>,
  Stack: ({ children }: any) => <div>{children}</div>,
}));

const scopedVars: ScopedVars = { env: { text: 'prod', value: 'prod' } };

const renderEditor = (queryType: string) =>
  render(
    <QueryEditor
      query={{ refId: 'A', queryType } as any}
      datasource={{} as any}
      onChange={jest.fn()}
      onRunQuery={jest.fn()}
      data={{ request: { scopedVars } } as any}
    />
  );

describe('QueryEditor', () => {
  it.each([
    [c.MODE_METRICS, metricsEditorSpy],
    [c.MODE_TEXT, textMetricsEditorSpy],
    [c.MODE_TRIGGERS, triggersEditorSpy],
    [c.MODE_MACROS, userMacrosEditorSpy],
  ])('passes the panel request scopedVars to the %s editor', (queryType, spy) => {
    renderEditor(queryType);

    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ scopedVars }));
  });
});
