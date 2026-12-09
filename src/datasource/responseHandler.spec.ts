import { DataFrameType, FieldType, MutableDataFrame, TIME_SERIES_TIME_FIELD_NAME } from '@grafana/data';
import responseHandler, { convertToWide, isConvertibleToWide, TIME_SERIES_MULTI_META } from './responseHandler';

describe('convertToWide', () => {
  it('merge multiple SLI frames correctly', () => {
    let frames = convertToWide([
      new MutableDataFrame({
        name: 'SLI',
        refId: 'A',
        fields: [
          { name: TIME_SERIES_TIME_FIELD_NAME, values: [1], type: FieldType.time },
          { name: TIME_SERIES_TIME_FIELD_NAME, values: [1.1], type: FieldType.number },
        ],
      }),
      new MutableDataFrame({
        name: 'SLI',
        refId: 'B',
        fields: [
          { name: TIME_SERIES_TIME_FIELD_NAME, values: [1], type: FieldType.time },
          { name: TIME_SERIES_TIME_FIELD_NAME, values: [1.2], type: FieldType.number },
        ],
      }),
    ]);
    expect(frames.length).toStrictEqual(1);
    expect(frames[0].fields.length).toStrictEqual(3);
    expect(frames[0].fields[0].values.at(0)).toStrictEqual(1);
    expect(frames[0].fields[1].values.at(0)).toStrictEqual(1.1);
    expect(frames[0].fields[2].values.at(0)).toStrictEqual(1.2);
    expect(frames[0].refId).toStrictEqual('A');
  });
});

describe('isConvertibleToWide', () => {
  const buildFrames = (meta?: MutableDataFrame['meta']) =>
    ['A', 'B'].map(
      (refId) =>
        new MutableDataFrame({
          refId,
          meta,
          fields: [
            { name: TIME_SERIES_TIME_FIELD_NAME, type: FieldType.time, values: [1000, 2000] },
            { name: 'Value', type: FieldType.number, values: [1, 2] },
          ],
        })
    );

  it('converts legacy frames that share timestamps', () => {
    expect(isConvertibleToWide(buildFrames())).toBe(true);
  });

  it('leaves data plane frames as they are', () => {
    expect(isConvertibleToWide(buildFrames({ ...TIME_SERIES_MULTI_META }))).toBe(false);
  });
});

describe('handleTriggersResponse count frame', () => {
  const target = { refId: 'A' };

  it('declares timeseries-multi and names the value field with the metrics-dataplane flag on', () => {
    const frame = responseHandler.handleTriggersResponse('3' as any, [], [0, 60], target, true);

    expect(frame.meta?.type).toBe(DataFrameType.TimeSeriesMulti);
    expect(frame.meta?.typeVersion).toEqual([0, 1]);
    expect(frame.fields[1].name).toBe('Count A');
    expect(frame.fields[1].config.displayNameFromDS).toBe('Count A');
    expect(frame.fields[1].values.at(0)).toBe(3);
  });

  it('keeps the legacy shape with the flag off', () => {
    const frame = responseHandler.handleTriggersResponse('3' as any, [], [0, 60], target, false);

    expect(frame.meta).toBeUndefined();
    expect(frame.name).toBe('Count A');
    expect(frame.fields[1].name).toBe('Value');
    expect(frame.fields[1].values.at(0)).toBe(3);
  });
});
