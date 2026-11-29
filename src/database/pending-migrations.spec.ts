import { warnOfPendingMigrations } from './pending-migrations.js';

describe('warnOfPendingMigrations', () => {
  const warnings = async (pending: boolean) => {
    const warn = vi.fn();
    await warnOfPendingMigrations(
      { showMigrations: () => Promise.resolve(pending) },
      { warn },
    );
    return warn.mock.calls.length;
  };

  it('warns when the database lacks a migration', async () => {
    expect(await warnings(true)).toBe(1);
  });

  it('says nothing when the database is up to date', async () => {
    expect(await warnings(false)).toBe(0);
  });
});
