import { ScriptExecutionMinRole, ZabbixDSOptions } from './types/config';

export const DEFAULT_SCRIPT_EXECUTION_MIN_ROLE: ScriptExecutionMinRole = 'Admin';

type ScriptPermissionSettings = Pick<
  ZabbixDSOptions,
  'scriptExecutionMinRole' | 'perUserAuth' | 'perUserAuthField' | 'perUserAuthExcludeUsers'
>;

/** The parts of Grafana's current user (config.bootData.user) that decide script access. */
export interface ScriptPermissionUser {
  login?: string;
  email?: string;
  orgRole?: string;
}

const ROLE_RANK: Record<string, number> = { Viewer: 1, Editor: 2, Admin: 3 };

/** Returns a valid minimum role. Unknown or empty values fail closed to Admin, like the backend. */
export function normalizeScriptExecutionMinRole(role?: string): ScriptExecutionMinRole {
  return role === 'Editor' || role === 'Viewer' ? role : DEFAULT_SCRIPT_EXECUTION_MIN_ROLE;
}

/**
 * Whether the user's requests reach Zabbix with their own per-user token, so Zabbix itself
 * decides who may run which script. Mirrors perUserAuthApplies() in pkg/datasource/auth.go.
 */
export function perUserAuthApplies(settings: ScriptPermissionSettings, user: ScriptPermissionUser): boolean {
  if (!settings.perUserAuth) {
    return false;
  }
  const identity = settings.perUserAuthField === 'email' ? user.email : user.login;
  if (!identity) {
    return false;
  }
  const excluded = (settings.perUserAuthExcludeUsers ?? ['admin']).some(
    (excludedUser) => excludedUser.toLowerCase() === identity.toLowerCase()
  );
  return !excluded;
}

/**
 * Whether the Execute script action should be offered to the user. Mirrors the backend
 * gate on script.execute (authorizeAPIMethod in pkg/datasource/guardrails.go), so the
 * button is hidden for users whose call would be rejected with 403.
 *
 * It uses the org role only, as the backend does: a Grafana server admin whose org role
 * is lower is treated by that org role.
 */
export function canExecuteScripts(settings: ScriptPermissionSettings, user: ScriptPermissionUser): boolean {
  if (perUserAuthApplies(settings, user)) {
    return true;
  }
  const rank = ROLE_RANK[user.orgRole ?? ''] ?? 0;
  const minRank = ROLE_RANK[normalizeScriptExecutionMinRole(settings.scriptExecutionMinRole)];
  return rank > 0 && rank >= minRank;
}
