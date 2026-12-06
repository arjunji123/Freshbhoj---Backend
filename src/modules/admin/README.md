# Owner Admin API (`/api/v1/admin/*`)

Foundation for the owner `/admin` web panel. Separate identity from customers and kitchens.

## Auth
- Env `ADMIN_ACCESS_CODE` (min 24 random chars). Unset/short => login returns 503 `ADMIN_NOT_CONFIGURED` and every guarded route is closed.
- Optional `ADMIN_JWT_SECRET` (default: `JWT_ACCESS_SECRET + ':admin'`).
- `POST /admin/auth/login {code}` -> `data: { token, expiresAt, expiresInSeconds }` (HS256, 12h, no refresh,
  claims `sub:'admin', role:'OWNER', typ:'admin', aud:'freshbhoj-admin'`). 5 failures/15 min/IP and 20/h global -> 429 `retryAfterSeconds`.
  Not bypassed by `OTP_DEV_MODE`.
- `GET /admin/auth/me` -> `{ role, expiresAt }`; `POST /admin/auth/logout` -> `{ ok:true }` (client drops token);
  `GET /admin/dashboard/ping` -> `{ ok:true }`.
- Send `Authorization: Bearer <token>`. Customer/kitchen tokens are rejected by `AdminGuard` and vice versa.
- Startup assertion (`core/admin-route-check.service.ts`): the app refuses to boot if any controller under `admin/` has a route without `AdminGuard`.
- All `/admin/*` responses carry `Cache-Control: no-store`.

## Conventions
- Envelope `{ success, statusCode, message, data }`. Mutations return the updated entity or `{ ok: true }`.
- Lists: `?page&limit(<=100)&q&sort&order&from&to&format=csv` + module filters ->
  `data: { items, meta: { page, limit, total, totalPages, hasNextPage } }`.
- Helpers in `common/` (import from `../common`): `AdminListQueryDto`, `paginate`, `buildOrderBy`,
  `dateRangeFilter` (real timestamps, IST day bounds, inclusive) / `calendarDateRangeFilter` (`@db.Date` columns),
  `csvResponse`, `ApiAdminList`, `AdminBadRequest`.
- Swagger: tag `Admin · <Area>`, scheme `admin-token`, docs at `/api/v1/docs/admin` and `/swagger/admin` (admin-only);
  the user docs hide admin routes.

## Add an endpoint (your sub-module already exists, e.g. `kitchens/`)
```ts
export class ListKitchensQuery extends AdminListQueryDto {
  @IsOptional() @IsString() status?: string;
}
const SORT = ['createdAt', 'name'];

@AdminOnly('Kitchens')                       // guard + bearer + tag + audit interceptor
@Controller('admin/kitchens')
export class AdminKitchensController {
  constructor(private readonly prisma: PrismaService) {}

  @Get() @ApiAdminList({ sort: SORT, csv: true })
  list(@Query() q: ListKitchensQuery) {
    const range = dateRangeFilter(q.from, q.to);
    const where = { ...(q.status && { status: q.status as any }), ...(range && { createdAt: range }),
      ...(q.q && { name: { contains: q.q, mode: 'insensitive' as const } }) };
    return paginate(this.prisma.kitchen, { where, orderBy: buildOrderBy(q, SORT) }, q);
  }

  @Post(':id/approve') @AuditAction('kitchen.approve', 'Kitchen')
  async approve(@Param('id') id: string) { /* ... */ return { ok: true }; }
}
```
Put services/DTOs next to the controller, register providers in the sub-module (PrismaService is global).

## Audit
`@AdminOnly()` installs `AdminAuditInterceptor`: every non-GET request (success or error) is stored with method, path,
status, params and a redacted body (keys matching code|password|token|secret|otp dropped). `@AuditAction(action, entityType)`
names it semantically; `entityId` defaults to `:id`. For custom entries inject `AdminAuditService` and call `log({action, entityType, entityId, summary, metadata})`.
Read via `GET /admin/audit-log?action=&entityType=&from=&to=&q=`.

## CSV export
Add `@ApiAdminList({ csv: true })`, inject `@Res({ passthrough: true }) res`, and:
```ts
if (q.format === 'csv') {
  const rows = await this.prisma.kitchen.findMany({ where, orderBy, take: CSV_MAX_ROWS });
  return csvResponse(res, 'kitchens', [{ header: 'Name', value: (k) => k.name }], rows);
}
```
(`TransformInterceptor` passes `StreamableFile` through un-enveloped; cells are formula-injection-safe.)

## Operations (`admin/ops/*`, in `catalog/admin-ops.ts`)
- `GET|POST /admin/ops/areas`, `PATCH|DELETE /admin/ops/areas/:id` - serviceable areas (city/locality/PIN); list adds a per-city count, CSV export.
- `GET|POST /admin/ops/delivery-partners`, `PATCH|DELETE .../:id` (delete refused when linked to orders: deactivate), `POST .../assign/:orderId {partnerId|null}`.
