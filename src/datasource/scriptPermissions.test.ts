import { canExecuteScripts, normalizeScriptExecutionMinRole, perUserAuthApplies } from './scriptPermissions';

const viewer = { login: 'noc-operator', email: 'noc@example.com', orgRole: 'Viewer' };
const editor = { login: 'editor', orgRole: 'Editor' };
const admin = { login: 'admin', orgRole: 'Admin' };
const noRole = { login: 'nobody', orgRole: 'None' };

describe('normalizeScriptExecutionMinRole', () => {
  it.each([
    [undefined, 'Admin'],
    ['', 'Admin'],
    ['Admin', 'Admin'],
    ['Editor', 'Editor'],
    ['Viewer', 'Viewer'],
    ['viewer', 'Admin'],
    ['None', 'Admin'],
  ])('%p -> %p', (input, expected) => {
    expect(normalizeScriptExecutionMinRole(input)).toBe(expected);
  });
});

describe('canExecuteScripts with stored credentials', () => {
  it('allows only admins by default', () => {
    expect(canExecuteScripts({}, admin)).toBe(true);
    expect(canExecuteScripts({}, editor)).toBe(false);
    expect(canExecuteScripts({}, viewer)).toBe(false);
    expect(canExecuteScripts({}, noRole)).toBe(false);
  });

  it('allows editors and admins when the minimum role is Editor', () => {
    const settings = { scriptExecutionMinRole: 'Editor' as const };
    expect(canExecuteScripts(settings, admin)).toBe(true);
    expect(canExecuteScripts(settings, editor)).toBe(true);
    expect(canExecuteScripts(settings, viewer)).toBe(false);
  });

  it('allows every org role but None when the minimum role is Viewer', () => {
    const settings = { scriptExecutionMinRole: 'Viewer' as const };
    expect(canExecuteScripts(settings, viewer)).toBe(true);
    expect(canExecuteScripts(settings, noRole)).toBe(false);
    expect(canExecuteScripts(settings, {})).toBe(false);
  });
});

describe('canExecuteScripts with per-user auth', () => {
  it('leaves the decision to Zabbix for users who are not excluded', () => {
    const settings = { perUserAuth: true, perUserAuthExcludeUsers: [] };
    expect(canExecuteScripts(settings, viewer)).toBe(true);
    expect(canExecuteScripts(settings, noRole)).toBe(true);
  });

  it('applies the minimum role to excluded users, case-insensitively', () => {
    const settings = { perUserAuth: true, perUserAuthExcludeUsers: ['NOC-Operator'] };
    expect(canExecuteScripts(settings, viewer)).toBe(false);
    expect(canExecuteScripts({ ...settings, scriptExecutionMinRole: 'Viewer' as const }, viewer)).toBe(true);
  });

  it('excludes "admin" when no exclusion list is saved', () => {
    expect(perUserAuthApplies({ perUserAuth: true }, admin)).toBe(false);
    expect(perUserAuthApplies({ perUserAuth: true }, viewer)).toBe(true);
  });

  it('matches on email when the identity field is email', () => {
    const settings = {
      perUserAuth: true,
      perUserAuthField: 'email' as const,
      perUserAuthExcludeUsers: ['noc@example.com'],
    };
    expect(perUserAuthApplies(settings, viewer)).toBe(false);
    expect(perUserAuthApplies(settings, { ...viewer, email: '' })).toBe(false);
  });

  it('does not apply when per-user auth is off', () => {
    expect(perUserAuthApplies({ perUserAuth: false }, viewer)).toBe(false);
  });
});
