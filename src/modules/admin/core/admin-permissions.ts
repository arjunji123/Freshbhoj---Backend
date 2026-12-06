/**
 * Admin RBAC: one table, no per-route role lists.
 *
 * A permission is `<resource>:<action>`. Every admin controller declares a RESOURCE (`@AdminOnly('Users', 'users')`);
 * the action defaults from the HTTP method (GET -> read, POST/PUT/PATCH -> write, DELETE -> delete) and a route
 * overrides it with `@AdminPerm('users:money')` (or a different resource, e.g. `@AdminPerm('config:write')`).
 * The boot check (admin-route-check.service.ts) refuses to start if a route resolves to no permission.
 */
export const ADMIN_RESOURCES = [
  'dashboard', 'users', 'kitchens', 'orders', 'subscriptions', 'catalog', 'content', 'moderation', 'support',
  'ops', 'payments', 'reports', 'ledger', 'audit', 'bhojai', 'security', 'platform', 'config', 'staff',
] as const;
export type AdminResource = (typeof ADMIN_RESOURCES)[number];

/** read: view. write: create/edit/state changes. delete: destructive removal. money: moves money/coins. hide: soft moderation. */
export const ADMIN_ACTIONS = ['read', 'write', 'delete', 'money', 'hide'] as const;
export type AdminAction = (typeof ADMIN_ACTIONS)[number];

/** `self` = anything an authenticated admin may do to their own session (me, logout). */
export type AdminPermission = `${AdminResource}:${AdminAction}` | 'self';

export const ADMIN_ROLES = ['OWNER', 'ADMIN', 'SUPPORT', 'FINANCE', 'VIEWER'] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];
/** Roles a staff account can hold (OWNER is the env access code only). */
export const STAFF_ROLES = ['ADMIN', 'SUPPORT', 'FINANCE', 'VIEWER'] as const;

/** Resources nobody but the owner / ADMIN may see (credentials-adjacent). */
const SENSITIVE_READ: AdminResource[] = ['staff', 'security'];

const ALL: AdminPermission[] = ADMIN_RESOURCES.flatMap((r) => ADMIN_ACTIONS.map((a) => `${r}:${a}` as AdminPermission));
const READ_ALL = ALL.filter((p) => p.endsWith(':read'));
const set = (...p: AdminPermission[]) => new Set<AdminPermission>(p);

const ROLE_PERMS: Record<AdminRole, Set<AdminPermission>> = {
  OWNER: new Set(ALL),
  // Everything except managing staff, commission / app-availability / legal edits and deleting data.
  ADMIN: new Set(ALL.filter((p) => !p.startsWith('staff:') && !p.endsWith(':delete') && p !== 'config:write' && p !== 'platform:write')),
  // Read users/orders/kitchens, work support tickets, hide (not delete) reviews/reels/stories. No money, no delete.
  SUPPORT: set('dashboard:read', 'users:read', 'kitchens:read', 'orders:read', 'subscriptions:read', 'support:read', 'support:write',
    'moderation:read', 'moderation:hide', 'bhojai:read'),
  // Money in/out + reports + refunds; read-only elsewhere (not staff/security).
  FINANCE: new Set<AdminPermission>([
    ...READ_ALL.filter((p) => !SENSITIVE_READ.includes(p.split(':')[0] as AdminResource)),
    'payments:write', 'payments:money', 'orders:money', 'reports:read', 'ledger:read',
  ]),
  VIEWER: new Set(READ_ALL.filter((p) => !SENSITIVE_READ.includes(p.split(':')[0] as AdminResource))),
};

export function roleCan(role: AdminRole, perm: AdminPermission): boolean {
  return perm === 'self' || ROLE_PERMS[role]?.has(perm) === true;
}

/** Flat list for the UI (`can('users:money')`). */
export function permissionsOf(role: AdminRole): AdminPermission[] {
  return ALL.filter((p) => roleCan(role, p));
}

export function defaultAction(method: string): AdminAction {
  const m = method.toUpperCase();
  if (m === 'GET' || m === 'HEAD') return 'read';
  if (m === 'DELETE') return 'delete';
  return 'write';
}

/** Human description for 403 messages. */
export function describePermission(p: AdminPermission): string {
  if (p === 'self') return 'this action';
  const [r, a] = p.split(':');
  return `${a} ${r}`;
}
