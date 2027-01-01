import { FieldType, MutableDataFrame } from '@grafana/data';
import { convertToWide } from './responseHandler';

describe('convertToWide', () => {
  const frame = (name: string, notices?: any[]) =>
    new MutableDataFrame({
      name,
      meta: notices && { notices },
      fields: [
        { name: 'Time', type: FieldType.time, values: [1, 2] },
        { name: 'Value', type: FieldType.number, values: [1, 2] },
      ],
    });

  it('keeps the notices of the merged frames', () => {
    const notice = { severity: 'warning', text: 'Some items were left out' };
    const [wide] = convertToWide([frame('a', [notice]), frame('b')]);
    expect(wide.meta?.notices).toEqual([notice]);
  });

  it('adds no meta without notices', () => {
    const [wide] = convertToWide([frame('a'), frame('b')]);
    expect(wide.meta).toBeUndefined();
  });
});
