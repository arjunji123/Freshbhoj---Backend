/** JWT audience for owner-admin tokens. Customer/kitchen tokens never carry this. */
export const ADMIN_AUDIENCE = 'freshbhoj-admin';
export const ADMIN_TOKEN_TYP = 'admin';
export const ADMIN_TOKEN_TTL_SECONDS = 12 * 60 * 60;
/** Swagger security scheme name (separate from the user API's `JWT-auth`). */
export const ADMIN_BEARER = 'admin-token';
/** Every admin Swagger tag is `Admin · <Area>`. */
export const ADMIN_TAG_PREFIX = 'Admin · ';
/** Metadata: route is intentionally unguarded inside /admin (only `auth/login`). */
export const ADMIN_PUBLIC_ROUTE_KEY = 'admin:publicRoute';
export const AUDIT_ACTION_KEY = 'admin:auditAction';
export const MIN_ACCESS_CODE_LENGTH = 24;
/** Metadata: explicit permission for a route (`@AdminPerm('users:money')`). */
export const ADMIN_PERM_KEY = 'admin:perm';
/** Metadata: default resource for every route of a controller (`@AdminOnly('Users', 'users')`). */
export const ADMIN_RESOURCE_KEY = 'admin:resource';
/** AppConfig key: bumping it signs the owner out everywhere. */
export const OWNER_TOKEN_VERSION_KEY = 'admin.owner.tokenVersion';
/** Staff access codes look like `fba_<10 char lookup id>_<secret>`. */
export const STAFF_CODE_PREFIX = 'fba_';
