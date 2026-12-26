import { problemsPanelMigrationHandler } from './migrations';

describe('problemsPanelMigrationHandler', () => {
  it('keeps the old 10-row page size for a panel saved without one', () => {
    const options = problemsPanelMigrationHandler({ options: { layout: 'table' } });
    expect(options.pageSize).toBe(10);
  });

  it('keeps an explicit auto page size', () => {
    const options = problemsPanelMigrationHandler({ options: { pageSize: 'auto' } });
    expect(options.pageSize).toBe('auto');
  });

  it('keeps an explicit numeric page size', () => {
    const options = problemsPanelMigrationHandler({ options: { pageSize: 25 } });
    expect(options.pageSize).toBe(25);
  });

  it('maps the page size of a legacy panel that stored it outside options', () => {
    const options = problemsPanelMigrationHandler({ pageSize: 50 });
    expect(options.pageSize).toBe(50);
  });
});
