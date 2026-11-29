export const ROLES = ['collector', 'supervisor', 'officer', 'auditor'] as const;
export type Role = (typeof ROLES)[number];

/**
 * What each role may do. The server checks these on every request (`perm` in server/app.ts); the web app only
 * reads the same table to decide what to show. A collector and a supervisor are also limited to the markets they
 * are assigned to: see `server/domain/scope.ts`.
 */
export const PERMISSIONS = {
  'round.view': ['collector', 'supervisor', 'officer'],
  'charge.create': ['collector'],
  'round.acknowledge': ['collector'],
  'stall.flag': ['collector'],
  'stall.status': ['supervisor', 'officer'],
  'dashboard.view': ['supervisor', 'officer', 'auditor'],
  'banking.view': ['collector', 'supervisor', 'officer', 'auditor'],
  'banking.record': ['supervisor', 'officer'],
  'day.close': ['supervisor', 'officer'],
  'exception.view': ['supervisor', 'officer', 'auditor'],
  'exception.resolve': ['officer'],
  'dispute.create': ['supervisor', 'officer'],
  'waiver.create': ['officer'],
  'exemption.create': ['officer'],
  'setup.view': ['supervisor', 'officer', 'auditor'],
  'setup.manage': ['officer'],
  'trader.erase': ['officer'],
  'audit.view': ['officer', 'auditor'],
  'report.view': ['collector', 'supervisor', 'officer', 'auditor'],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export const can = (role: Role, permission: Permission): boolean =>
  (PERMISSIONS[permission] as readonly Role[]).includes(role);

export const ROLE_LABEL: Record<Role, string> = {
  collector: 'Collector',
  supervisor: 'Market supervisor',
  officer: 'Revenue officer',
  auditor: 'Finance auditor',
};
