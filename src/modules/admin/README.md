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

## Platform controls (`admin/platform/*`, `admin/legal/*`, `admin/reports/*`)
- `GET|PUT /admin/platform/app-availability`: maintenance + min/latest versions (stored in `app_configs` key `platform.appStatus`, 15s cache). Public `GET /config/app-status`. While maintenance is active a global guard answers every customer/partner write with 503 `{ code: 'MAINTENANCE' }` (GET, `*/token/refresh`, `*/logout`, `/admin/*`, `/health` stay open).
- Commission: `pricing.partnerCommissionPercent` in `PATCH /admin/content/config` (0-50, default 10); `PATCH /admin/kitchens/:id/commission {percent|null}` per-kitchen override. `orders.commissionPercent` is frozen at creation; all payout/earnings/commission SQL uses `sumNetSql()` (`common/utils/commission.ts`) per order, legacy NULL rows fall back to kitchen override then the current platform value.
- Refund `to: 'MANUAL'` records an `order.refund.owed` audit entry (no wallet credit) and counts against the refundable amount.
- Legal: `GET /admin/legal`, `GET|PUT|DELETE /admin/legal/:key` (terms, privacy, content, refund), revisions + restore (last 20), 409 on stale `expectedVersion`. Public `/legal/:key` returns `sections` (derived from `##` headings), `markdown`, `edited`, `version`.
- Reports: `GET /admin/reports/summary|cities|:type` (sales, orders-by-status, commission, refunds, payouts, signups, top-kitchens, top-dishes), `from/to/city`, `format=csv`.

## Broadcasts + push (`admin/broadcasts/*`, `cron/broadcasts`, `modules/platform/push/*`)
- `GET /admin/broadcasts` (list: `status`, `audience`, `q`, `from/to`, sort `createdAt|scheduledAt|sentAt|status|targetedCount`; adds `summary {usedLast24h, dailyLimit, scheduled, pushEnabled}`), `GET /admin/broadcasts/:id`.
- `GET /admin/broadcasts/audience` live size + push-capable device counts. Flat params: `audience=CUSTOMERS|KITCHENS|BOTH`, `customerSegment=ALL|CITY|ORDERED_RECENT|NEVER_ORDERED|SUBSCRIBERS` (+ `customerCity`, `customerDays`), `kitchenSegment=ALL|STATUS` (+ `kitchenStatus`, `kitchenCity`). Demo kitchens (and their orders/plans) are ignored unless `SHOW_DEMO_DATA=true`.
- `POST /admin/broadcasts` `{...audience, title(<=65), body(<=240), deepLink?, kind: PROMOTION|SERVICE, sendAt?, confirmAudience?}`: sends now, or schedules with `sendAt`. Audiences over 100 answer `409 CONFIRM_REQUIRED {audienceSize}` until `confirmAudience` equals the size. Max `BROADCAST_MAX_PER_DAY` (default 10) per 24 h -> `429 BROADCAST_RATE_LIMIT`. `deepLink` must be a whitelisted in-app path (`/k/<slug>` of a live kitchen, `/orders`, `/subscriptions`, `/wallet`, `/explore`, `/referral`, `/meal/<id>`... or `/partner/...` for kitchens) and needs a single audience.
- `POST /admin/broadcasts/:id/send-now`, `POST /admin/broadcasts/:id/cancel` (SCHEDULED only), `POST /admin/broadcasts/test {phone,title,body,deepLink?}` ([Test] to one account, not counted, no Broadcast row).
- `GET|POST /cron/broadcasts` sends every due broadcast; same `CRON_SECRET` contract as `cron/payout-batches`. Not in `vercel.json` (a 5-minute schedule needs the Vercel Pro plan): schedule it externally, or add `{ "path": "/api/v1/cron/broadcasts", "schedule": "*/5 * * * *" }`. Each broadcast is claimed atomically (SCHEDULED -> SENDING); a stale SENDING (>10 min) is retried and never notifies twice (unique `(userId, broadcastId)`, kitchen rows de-duped by `data.broadcastId`).
- Customers get a stored `customer_notifications` row shown as category `BROADCAST` in `GET /customer/notifications` (`data.deepLink`); kitchens get a normal `notifications` row (`data.broadcast`, `data.deepLink`).
- Device tokens: `POST /customer/devices`, `POST /customer/devices/unregister`, `POST /partner/devices`, `POST /partner/devices/unregister`. `PushService` (FCM, no-op without `FIREBASE_*`): batches of 500, dead tokens deleted, customer prefs respected (`orderUpdates` for ORDER/SUBSCRIPTION, `promotions` for PROMOTION, SERVICE always). Transactional pushes are fire-and-forget (order status, new order / cancelled, review reply, subscription approve/reject/pause, kitchen notifications); on serverless hosting a push started after the response may be frozen, bulk broadcasts are awaited.

## Roles and permissions (multi-admin)
Source of truth: `core/admin-permissions.ts`. Permissions are `resource:action` (actions: `read`, `write`, `delete`, `money`, `hide`); `self` is allowed for every role (`/admin/auth/me`, `logout`, `logout-all`).

- **Owner** signs in with `ADMIN_ACCESS_CODE`. Always `OWNER`, can never be locked or deleted, token has no `adminId` (old tokens without it are treated as OWNER).
- **Staff** (`AdminAccount`, managed under `admin/staff`, owner only) sign in with their own code: `fba_<10 char lookup id>_<32 char secret>`. It is shown once on create/rotate; only a scrypt hash is stored. Per-account lockout after 5 failures for 15 min, on top of the IP lockout. The guard re-reads the account on every request (`isActive`, `tokenVersion`), so rotate, deactivate, delete and `logout-all` take effect immediately.
- 403 body: `{ code: 'ADMIN_FORBIDDEN', permission, role, message: 'Your role (X) is not allowed to ...' }`.

| Role | Can |
|---|---|
| OWNER | everything |
| ADMIN | everything except `staff:*`, any `:delete`, `config:write`, `platform:write` |
| SUPPORT | read dashboard/users/kitchens/orders/subscriptions/bhojai; `support` read+write; `moderation` read+hide |
| FINANCE | read everywhere except `staff`/`security`; plus `payments` write+money, `orders:money` (refunds) |
| VIEWER | read everywhere except `staff`/`security` |

Resources: dashboard, users, kitchens, orders, subscriptions, catalog, content, moderation, support, ops, payments, reports, ledger, audit, bhojai, security, platform, config, staff.

W2F additions: Settings gains `orders.tipMaxRs`, `orders.scheduleMaxDays`, `orders.scheduleBufferMins`, `orders.schedulePromoteLeadMins`, `coupons.kitchenMaxPercent`, `coupons.kitchenMaxFlatRs`. Coupons list filters `kitchenId` and `createdBy` (PLATFORM|KITCHEN) and returns `createdBy` + `kitchen`. Support lists `source` (BHOJAI|ORDER_HELP), `issueType`, `orderId`; the detail returns the customer `thread` and order context, and `POST /admin/content/support/:id/reply` answers an order-help ticket. `POST /admin/orders/scheduled/promote` runs the scheduled-order promoter on demand (same job as the `/cron/scheduled-orders` cron).

**Declaring permissions on a new controller:** `@AdminOnly('Area', 'resource')` on the class; the action defaults from the HTTP verb (GET read, POST/PATCH/PUT write, DELETE delete). Override per route with `@AdminPerm('payments:money')`. A boot check (`admin-route-check.service.ts`) throws if any `/admin` route has no guard or no resource, so a forgotten declaration cannot ship.

**Audit:** every row carries `actorId/actorName/actorRole` (`entry.actor ?? currentAdminActor()`, set per request by `AdminAuditInterceptor` through an `AsyncLocalStorage`). Filters `actor` (id or `owner`) and `actorRole`; the CSV has Actor columns.

## BhojAI viewer, security and ledger
- `admin/bhojai`: `conversations` (filters kitchen, status, escalated, error, tool, text, dates), `conversations/:id` (audited as `bhojai.view`, phone numbers masked in text), `stats`. Kitchen BhojAI only: customer Bhoju is stateless and BhojAI stores no token counts, so usage is messages and tool calls.
- `admin/security` (owner and ADMIN only): `otp-logs` (phone masked to last 4; `POST otp-logs/:id/reveal-phone` is audited), `sessions` (customer + kitchen refresh tokens; no token values or hashes), `sessions/:type/:id/revoke`, `sessions/revoke-subject`, `sessions/force-logout-all` (`{scope, confirm:'LOGOUT ALL'}`). Refresh tokens rotate, so "last sign-in" is the row's `createdAt`.
- `admin/ledger`: one UNION read model over customer wallet, coins and kitchen wallet; CSV capped at 10k. `admin/users/:id/wallet-transactions` and `/coin-transactions` back the user drawer.
- Admin wallet/coin adjustments are stored as reason `ADMIN_ADJUSTMENT` with the admin's reason in `note` (never returned to customers). Customer clients must label `ADMIN_ADJUSTMENT` ("Adjustment by FreshBhoj"). Migrations: `20261216000000` adds the enum values (own migration, Postgres needs the commit), `20261216010000` adds notes, staff table, audit actor columns and backfills old customer-wallet adjustments (old coin adjustments cannot be recovered).

## Revenue, GMV and tips (definitions)
`Order.totalAmount` is what the customer pays and INCLUDES the optional tip (`Order.tipAmount`). A tip is a pass-through to the kitchen (never taxed, never commissioned), so it is NOT revenue. One shared helper (`common/utils/revenue.ts`) is used by every admin aggregate, report and CSV: never sum `totalAmount` for money KPIs.

| Term | Definition |
|---|---|
| **Revenue / GMV** | `totalAmount - tipAmount` = items + delivery + GST - discounts (`revenueSql(alias)`, `revenueOf(row/_sum)`) |
| **Tips (pass-through to kitchens)** | `tipAmount` of the same orders, excluding fully `REFUNDED` ones (`tipSql(alias)`); always its own KPI/column, never part of GMV |
| **Commission** | `% x max(itemsTotal - discount, 0)` per order (`sumNetSql`), unchanged: tips, delivery and GST are outside the base; kitchen payout = net + tips (`payouts.service`) |
| **Avg order value** | GMV / revenue-orders (no tip) |
| **Cancellation %** | counts, unaffected |
| **Refund KPIs** | dashboard `refundsRs` = revenue (no tip) of refunded orders; wallet refund credits (`payments.refunds.amount`, reports "Wallet refunds") are the real money returned and DO include the tip, a refund can never exceed `totalAmount`. A fully refunded order contributes 0 to Tips |
| **COD collected** | cash really handed over (`totalAmount`, includes the tip); the tip is shown beside it (`cod.tips`) |
| **Per kitchen / per user / per dish / leaderboards / coupon + ad + reel attribution** | revenue basis (no tip); dishes use `unitPrice x quantity` |

Surfaces: dashboard `overview` (`gmvRs` without tip, new `tipsRs`), `timeseries gmv`, `top` (kitchens, customers), `breakdowns`, `recent` (`totalRs` without tip + `tipRs`); `payments/summary` (`gmv`, `tips`, per-day `revenue` + `tips`, per payment method `value` + `tips`), `payments/cod`; reports `sales`, `orders-by-status`, `top-kitchens` (+ `Tips` column), `summary.sales.tips`; orders `stats` (`placedValue`/`deliveredValue` without tips + `*Tips`) and the orders CSV (`Tip (pass-through to kitchen)`, `Total paid (incl. tip)`, `Revenue (excl. tip)`); kitchen drawer `orderStats.gmv/tips`, kitchens list/CSV `revenue`; user drawer `totalSpent` (no tip) + `totalTips`, users CSV. Regression tests: `test/admin-tips-revenue.e2e-spec.ts` (exact numbers with tipped, delivered, cancelled and refunded orders).

## UI permissions (admin panel)
The website mirrors the vocabulary in `Freshbhoj-website/lib/admin/permissions.ts` (`AdminPerm = "<resource>:<action>"`). A control declares its permission once (`<Button perm="content:write">`, `MenuItem.perm`, `<Can perm>`, `<Switch perm>`), nothing else decides. `e2e/specs/admin-role-ui.spec.ts` fails if a name used in the UI is not in `ADMIN_RESOURCES` / `ADMIN_ACTIONS` here, and checks every page and control per role against `/admin/auth/me`.
