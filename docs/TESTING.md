# Backend testing guide

Automated regression suite for the FreshBhoj API (NestJS + Prisma + Postgres). 307 Jest tests in 15 files, plus a
two-process demo-flag leak matrix and the legacy black-box smoke scripts.

The suite boots the real `AppModule` (same `configureApp()` as `main.ts`, so the same global pipes, filters and
interceptors) in-process, on a random port, against a throwaway database. It never touches your dev DB, port 4000,
the shared test backend on :4021, Neon, or Vercel.

## 1. Setup (once)

Prerequisites: Postgres running locally, `npm install`, `npx prisma generate`.

```bash
npm run test:db:setup     # creates freshbhoj_test, prisma migrate deploy, db:seed, seed:demo
```

`test:db:reset` drops and recreates it (use this when the DB has accumulated lots of fixture data, see "Known gaps").

Safety guards: `test/helpers/safety.ts` and `scripts/lib/test-server.mjs` refuse to run unless the database host is
`localhost`/`127.0.0.1`, the database name ends in `_test`, and the URL does not contain `neon` or `vercel`.
Default URL: `postgresql://apple@localhost:5432/freshbhoj_test?schema=public`; override with `TEST_DATABASE_URL`.

## 2. Running

| Command | What it runs | Needs |
|---|---|---|
| `npm run test:e2e` (alias `npm test`) | All Jest specs (e2e + unit), in-band, about 90 s | test DB |
| `npm run test:unit` | Only `*.unit-spec.ts` (no DB use, about 3 s) | none |
| `npx jest -c test/jest-e2e.json test/orders` | One file | test DB |
| `npm run test:leak` | Boots private servers on :4031 (demo OFF) and :4032 (demo ON), runs `scripts/demo-leak-test.mjs` against each | test DB |
| `npm run test:smoke` | Boots a private server on :4033 and runs `scripts/smoke.mjs` + `scripts/smoke-partner.mjs` | test DB |
| `npm run perf:api` | Latency / payload / query-count benchmark against a running backend on the scratch perf DB (see `docs/PERFORMANCE.md`) | `freshbhoj_perf` + `npm run perf:seed` |
| `npm run test:types` | Type-checks `test/` (the root `tsc --noEmit` excludes it) | none |
| `npm run test:all` | `test:e2e` then `test:leak` | test DB |

`TEST_VERBOSE=1` turns Nest logging back on. Run a single test with `-t "name fragment"`.

### Environment variables

| Var | Default | Purpose |
|---|---|---|
| `TEST_DATABASE_URL` | local `freshbhoj_test` | Throwaway DB (guarded, see above) |
| `TEST_ADMIN_ACCESS_CODE` | `test-admin-access-code-0123456789abcdef` | Admin login code used by the suite; the real `.env` code is never read or printed |
| `TEST_VERBOSE` | unset | Show Nest logs |
| `PERF_P95_MS` / `PERF_SAMPLES` / `PERF_QUERY_BUDGET` | 400 / 25 / 15 | Perf budgets |

`test/setup-env.ts` forces: `NODE_ENV=test`, `OTP_DEV_MODE=true` (any phone, OTP `123456`), `REDIS_ENABLED=false`,
`PAYMENTS_ENABLED=false`, test JWT secrets, test `ADMIN_SECRET`. It blanks (sets to empty string, not deletes) every
external credential: Cloudinary, AWS, Twilio, Gemini, Firebase. This matters because `ConfigModule` also loads `.env`
and dotenv never overrides an existing variable, so deleting them would let the real keys leak in. (This was a real
problem found while writing the upload tests; `scripts/lib/test-server.mjs` does the same for spawned servers.)

## 3. What each suite covers

| File | Tests | Covers |
|---|---|---|
| `auth.e2e-spec.ts` | 26 | Customer OTP send/verify/resend, `/auth/identify`, refresh rotation and reuse, logout revocation, long-prefix refresh-token collision, blocked user, expired/garbage/wrong-audience tokens, OTP attempt limits, per-IP rate limits and the dev bypass, kitchen (`/partner/auth/*`) login and suspended-account refusal |
| `partner-onboarding.e2e-spec.ts` | 18 | Full onboarding (owner, kitchen, username rules, location, documents, bank, menu) to UNDER_REVIEW; admin approve/reject; suspend/unsuspend effects on login and public visibility; step gating |
| `browse.e2e-spec.ts` | 21 | Home feed, banners, search suggestions, kitchens/meals/reels/stories/reviews, bhoj-fit; DTO shape assertions; sort/filters; pagination stability (every row exactly once across pages); `/legal/refund` served |
| `orders.e2e-spec.ts` | 34 | Cart, coupons (FRESH150/HEALTHY20/TIFFIN50 rules, usage limits), pricing math, COD and wallet checkout, coins (min cart), order state machine, cancellation and refund edges, atomic claims, kitchen order handling, double-submit and concurrent redemption; **exhausted/expired coupon at placement = 409 `COUPON_UNAVAILABLE`, no order, coupon dropped from the cart, retry works; N racing checkouts for the last redemption = exactly one 201, the rest 409**; reel attribution (`sourceReelId` kept to the order only for the dish's own kitchen's reel, counted in `/partner/reels`) |
| `subscriptions.e2e-spec.ts` | 15 | Quote/create/pause/resume/cancel, IST calendar dates, refunds, kitchen approval, cancel-vs-approve race |
| `customer-domain.e2e-spec.ts` | 17 | Addresses (default, cap, concurrency), reviews and rating aggregates, wallet and coins ledger invariants (never negative, sums reconcile), referral, notifications read/mark-read, wishlist, profile |
| `admin.e2e-spec.ts` | 49 | Admin login (and lockout buckets), every admin route is 401 without a token, list contract `{items, meta}`, filter/sort whitelist 400, delete needs confirm, audit log written on mutations, CSV formula-injection safety, kitchen suspend/unsuspend and user ban effects, legacy `x-admin-secret` routes |
| `authz-isolation.e2e-spec.ts` | 11 | Customer A vs B (orders, addresses, wallet, subscriptions), kitchen A vs B (meals, orders, documents), cross-audience token use |
| `validation.e2e-spec.ts` | 11 | `forbidNonWhitelisted`, oversized bodies, malformed UUIDs, SQLi-looking strings, NUL bytes, array-for-object bodies, dynamic sweep of every route to prove none returns 5xx |
| `demo-flag.e2e-spec.ts` | 8 | `SHOW_DEMO_DATA` flipped at runtime: list totals equal DB counts, demo kitchen/meal/reel/cuisine hidden or shown, ordering from demo kitchens blocked, new kitchens are `isDemo=false`, admin still sees everything |
| `upload.unit-spec.ts` | 38 | `file-sniff` magic bytes and fake-extension rejection; `UploadService` with Cloudinary mocked: key/URL parsing, private-URL signing and TTL, ownership check (`acc1` vs `acc10`), dev placeholder vs production refusal, delete safety (demo media and foreign URLs never deleted) |
| `upload.e2e-spec.ts` | 6 | Multipart `POST /partner/upload`: real PNG accepted, private purpose flagged, fake extension or wrong bytes 400, missing file/purpose, over 20 MB never 5xx |
| `direct-upload.e2e-spec.ts` | 14 | Direct-to-Cloudinary uploads with Cloudinary fully mocked (`cloudinary.api.resource`, `uploader.destroy`, `fetchHead`): `POST /partner/upload/sign` + `/confirm`, `POST /uploads/sign` + `/confirm` + `PATCH /customer/profile/image-url`. Signature matches `api_sign_request` and breaks if any param is tampered; same folder layout as the multipart path; purpose/mime/size limits; other account's asset or re-purposed asset 403; claim-once (409); oversize / fake-extension (HTML named .png) / wrong delivery type rejected AND the asset deleted; private PDF flagged and given a signed preview; rate limit 429; `{mode:'server'}` fallback when storage is not Cloudinary |
| `payout-batches.e2e-spec.ts` | 9 | Weekly payout batches: IST Monday 00:00 window boundaries (unit), orders at exactly `windowStart` / `windowEnd - 1ms` counted, at `windowEnd` / `windowStart - 1ms` not, full + partial refund netting, idempotent re-runs and concurrent runs (unique `accountId+windowStart`), REQUESTED payout visible to kitchen + admin list, unfinished week refused, admin-only, `CRON_SECRET` gate (bearer or `x-cron-secret`, fails closed) |
| `invoices.e2e-spec.ts` | 6 | Invoice / order receipt: delivered-only, bill of supply without GSTIN vs Tax Invoice with GSTIN, stable invoice number (also under concurrent first views), HTML escaping, GSTIN validation, customer/kitchen ownership, signed short-lived link (tamper, expiry, wrong order), admin link |
| `account-deletion.e2e-spec.ts` | 5 | Public OTP account deletion for customers and kitchens: wrong code keeps the account, success scrubs data and revokes tokens, number reusable, single-use code, unknown numbers look identical, deleting one number cannot delete another |
| `telemetry.e2e-spec.ts` | 4 | PII scrubbing (phones, emails, JWTs, OTP values, request bodies) and `POST /telemetry/client-error`: no-op without `SENTRY_DSN`, relays scrubbed reports with it, validation, per-IP rate limit |
| `push-broadcasts.e2e-spec.ts` | 31 | Device tokens (auth, validation, idempotent, rotation by `deviceId`, token moves between accounts, own-token-only unregister, cap of 10, kitchen endpoints); `PushService` with a fake transport (batches of 500, dead tokens deleted, promotion / order-update opt-outs vs service notices, banned users skipped, FCM outage never throws, no-credentials no-op); transactional pushes (new order and customer cancel -> kitchen, status change -> customer with `/orders/<id>`, preference opt-out keeps the inbox entry); admin Broadcasts (admin-only, DTO + deep-link whitelist incl. demo-kitchen links, live audience preview, send now with stats, inbox `BROADCAST` entries + mark-read + isolation, SERVICE kind, kitchen in-app + link, 2-step confirm over 100, scheduling + `CRON_SECRET` cron + concurrent runs send once, send-now/cancel rules, history filters, daily rate limit, test-send); segments with demo-flag hiding (ordered / never ordered / subscribers / kitchen status). |
| `checkout-w2f.e2e-spec.ts` | 28 | Tip (stored separately, bounds from config, excluded from commission, kitchen earnings/payout batch/export include it, full refund on a wallet-paid cancel, invoice line); scheduled orders (slot grid, validation incl. holiday / operating hours / lead / 7-day max, SCHEDULED stays out of the kitchen queue, free customer cancel, idempotent + concurrent promotion, cancel-vs-promote race, coupon re-validated at promotion else cancel + full refund, kitchen not accepting, `CRON_SECRET` cron fails closed, admin promote); kitchen coupons (percent/flat bounds from AppConfig, scoping to that kitchen, kitchen bears the discount, ownership 403, admin filter + disable, last-redemption race -> 409 `COUPON_UNAVAILABLE`); order help (open/continue/notify kitchen only for kitchen-side issues, concurrent opens -> one ticket, admin reply/resolve/reopen, authz, size + rate limits); tracking (timeline, ETA text, cancelled + refund states). |
| `utils.unit-spec.ts` | 38 | IST helpers across the 00:00-05:30 window and three host time zones, `isKitchenOpenNow`, pricing, phone/username rules, `hasNullByte`, refresh-token digest, `toCsv`, demo helpers |
| `perf.e2e-spec.ts` | 15 | p95 of key GETs, DB round-trips do not grow with page size (no N+1), fixed budget for home feed, admin lists bounded, 50 concurrent reads |
| `smoke.e2e-spec.ts` | 2 | Harness sanity (boot, health, envelope) |

Leak matrix (`npm run test:leak`): 132 checks with the flag off and 21 with it on. Off mode asserts no demo
kitchen, meal, reel, story, review, plan or cuisine is reachable by list, search (by full demo names and slugs), detail,
suggestions or filters, that `meta.total` equals the visible item count, and that reviewing a demo kitchen is refused.
On mode asserts the demo data is present.

## 4. Flag on/off matrix

| Flag | Value | Effect | Tested by |
|---|---|---|---|
| `SHOW_DEMO_DATA` | `false` (prod) | Demo kitchens and everything under them are invisible and not orderable | `demo-flag`, `test:leak` MODE=off |
| `SHOW_DEMO_DATA` | `true` (dev/test) | Demo content shown to customers; admin and partner portals always see their own data regardless | `demo-flag`, `test:leak` MODE=on |
| `PAYMENTS_ENABLED` | `false` (suite default) | UPI/CARD checkout unavailable; COD and WALLET work | `orders` |
| `PAYMENTS_ENABLED` | `true` (`test:smoke` server) | UPI/CARD go to PENDING_PAYMENT then `confirm-payment` | `smoke-partner` |
| `OTP_DEV_MODE` | `true` | OTP `123456` for any phone, `devOtp` echoed, rate-limit bypass | `auth` |
| `OTP_DEV_MODE` | `false` | Not covered: ConfigService caches it at boot, so it needs a separate process (gap) | none |
| `NODE_ENV` | `test` / `development` | Storage unconfigured: `test` returns 500 "not configured", `development` returns a placeholder URL; dev-only `simulate` endpoints exist | `upload.*` |
| `CLOUDINARY_URL` | unset | Dev placeholder; set (mocked) to test signing and ownership | `upload.unit` |
| `ADMIN_ACCESS_CODE` | test value | Admin login | `admin` |

## 5. How to add a test

1. Pick the domain file (or create `test/<domain>.e2e-spec.ts` for new domains; `*.unit-spec.ts` for pure functions).
2. Boot once per file:
   ```ts
   let t: TestApp; let api: Api;
   beforeAll(async () => { t = await bootApp(); api = new Api(t); });
   afterAll(() => t.close());
   ```
3. Create your own fixtures with unique data; never rely on rows from earlier runs:
   - `loginCustomer(api)` / `customerWithAddress(api)` (unique phone via `uniquePhone()`)
   - `loginPartner(api)`, `createSubmittedKitchen(api)`, `createLiveKitchen(api, await adminToken(api))`
   - `addToCart`, `placeOk`, `kitchenStatus`, `walkToDelivered`, `fundWallet`, `grantCoins` in `helpers/orders.ts`
4. Call the API through `api.get/post/patch/delete(path, { token, body, query, headers, form, file })`. Paths exclude
   `/api/v1`. Results are `{ status, body, data, text, headers }` where `data` is the envelope payload.
5. Assert shapes with `expectShape(value, { field: 'string' | 'number' | ... })` (`helpers/shape.ts`).
6. Use `t.countQueries(fn)` to assert DB round-trips, `t.prisma` to verify DB state directly.
7. Per-request IPs: `Api` sends a fresh random `X-Forwarded-For`, so rate-limit buckets never collide between tests.
   Tests that deliberately hit a limit should pass their own `headers: freshIp()` and reuse it.
8. If you flip an env flag, restore it in `afterAll`.

Conventions: assert invariants rather than exact racy outcomes in concurrency tests; do not assert on `Date.now()`
based values without tolerance; keep a spec under about 20 s.

## 6. Pre-release checklist

1. `npx tsc --noEmit` and `npm run test:types` are clean.
2. `npm run test:db:reset && npm run test:e2e` is green on a fresh DB, then run `npm run test:e2e` again on the same DB (repeatability).
3. `npm run test:leak` prints `LEAK MATRIX OK`.
4. `npm run test:smoke`: expect only the Gemini step to fail (key intentionally blank); anything else is a regression.
5. Production env review: `SHOW_DEMO_DATA=false`, `OTP_DEV_MODE=false`, `PAYMENTS_ENABLED` as intended, `NODE_ENV=production`, strong `ADMIN_ACCESS_CODE`/`ADMIN_SECRET`, Cloudinary configured.
6. New Prisma migrations: review SQL, run against a copy of the data, `prisma migrate deploy` on staging first.
7. Hit `/api/v1/health` on the deployed build and run `scripts/demo-leak-test.mjs` with `MODE=off` against it (read-only GETs plus one refused POST).
8. Manual: one real OTP login, one real order on a staging kitchen, one document upload and signed-URL read with real Cloudinary.

## 7. Known gaps and design observations

Test gaps:
- Real Twilio, Cloudinary, Gemini (BhojAI), FCM and payment gateways are never called; only mocks or the dev paths run.
- `OTP_DEV_MODE=false` behaviour is untested in-process (config cached at boot).
- Redis-backed paths (`REDIS_ENABLED=true`) are untested; the suite uses the DB-backed rate limiter.
- Perf budgets run against a small dataset; they catch N+1 and missing indexes, not scale behaviour.
- No browser/mobile client tests; no load tests beyond 50 concurrent reads.
- `smoke.e2e-spec.ts` is a harness sanity check only.
- The legacy smoke scripts: `smoke-partner.mjs` step 28 (trending-nearby) can fail on a heavily used test DB because
  accumulated fixture kitchens crowd the result page, and the Gemini step always fails without a key. `test:db:reset`
  clears the first. They are intentionally not part of `test:all`.
- The test DB accumulates data (each run adds users/kitchens/orders); `test:db:reset` when runs slow down or lists get crowded.
- Admin login failure buckets (`adminfail:*`, in `rate_limit_buckets`) are reset by the admin spec for repeatability.
  Running that spec in parallel with itself will hit the 5-per-IP lockout.

Behaviours worth a product decision (not changed):
- The global admin-login failure bucket (20 failures per hour) can lock out the legitimate admin during an attack.
- A coupon exhausted by checkout time is silently dropped, so the order is placed at the higher price with no 409.
- A kitchen can GET a PENDING_PAYMENT order by id (it cannot act on it).
- Unsuspending a kitchen always restores ACTIVE even if it had been PAUSED before.
- Refresh tokens issued before the jti change keep the old weak bcrypt compare until they expire (expiry window only).
- `/customer/wallet` endpoints ignore stray query parameters instead of rejecting them.

## Kitchen suspend / unsuspend

`POST /admin/kitchens/:id/suspend` records the kitchen's state (`preSuspendStatus`, `preSuspendAccepting`) and
`unsuspend` restores exactly that (a PAUSED kitchen stays PAUSED; a kitchen that had orders switched off stays
off). Kitchens suspended before migration `20261209000000_add_kitchen_pre_suspend_state` fall back to the old rule
(approved -> ACTIVE, else PENDING). Covered in `test/partner-onboarding.e2e-spec.ts`.

## Platform controls (`test/platform-controls.e2e-spec.ts`)
Maintenance 503 MAINTENANCE guard + public `/config/app-status`, availability validation, commission bounds/audit/override and per-order snapshot (changed values do not move old orders), admin cancel race + kitchen notification, MANUAL refund owed, legal editor (history cap 20, 409, reset, safe sections), reports + CSV.

## Kitchen feature batch (`test/kitchen-w1b.e2e-spec.ts`)
Review replies (own reviews only, one per review, length/profanity, hidden review blocks replies, customer sees reply), suspension/deactivation reasons + structured `ACCOUNT_SUSPENDED` on login and refresh, closure ranges (IST days, "closed until", subscription deliveries skipped), timing validation (overnight flag, 00:01-00:00 rejected), menu bulk (atomic, ownership, preview, cap) and earnings CSV export. Needs a DB whose name ends `_test`.

## Push + broadcasts notes
`push-broadcasts.e2e-spec.ts` sets `BROADCAST_MAX_PER_DAY=100000` for itself (the test DB keeps history across runs) and swaps in a fake FCM transport via `PushService.setTransport`; nothing talks to Firebase. To exercise real FCM manually, set `FIREBASE_PROJECT_ID/CLIENT_EMAIL/PRIVATE_KEY` on a local server and use Admin > Broadcasts > test-send with a phone that has a registered device.

## Admin roles, staff, BhojAI, security, ledger (`test/admin-rbac.e2e-spec.ts`)
174 tests: boot-check unit tests, role matrix (29 routes x 5 roles), mutating-route sweeps for VIEWER/SUPPORT/FINANCE, staff lifecycle (code shown once, hash only, rotate/deactivate/delete take effect at once, owner not removable), per-account and per-IP lockout, audit actor + filters + CSV, `ADMIN_ADJUSTMENT` ledger notes (not leaked to customers), OTP-log masking/reveal, sessions revoke/force logout, BhojAI viewer. Needs `TEST_DATABASE_URL` pointing at a migrated scratch DB.

## Tips are not revenue (`test/admin-tips-revenue.e2e-spec.ts`)
Three orders with tips (delivered 30 and 50, cancelled 40) plus one fully refunded tipped order, asserted as before/after deltas on the shared test DB: dashboard overview (`gmvRs`, `tipsRs`, commission), gmv timeseries, kitchen leaderboard, payments summary/COD (`gmv`, `tips`, `collected` = cash incl. tip), reports (sales, orders-by-status, top-kitchens, summary, CSV header), orders stats + orders CSV (Tip / Total paid / Revenue columns), kitchen and user drawers (`gmv`, `totalSpent`, `avgOrderValue`). Revenue = `totalAmount - tipAmount` (`common/utils/revenue.ts`); the definitions are in the admin README.


## Performance specs

`test/performance.e2e-spec.ts` (ETag/304, Cache-Control rules, reference-data cache invalidation after admin writes, keyset
pagination with inserts between pages, additive media fields, new indexes exist and EXPLAIN uses them) and the unit specs
`test/media-url.unit-spec.ts`, `test/perf-helpers.unit-spec.ts` (TtlCache, weak ETag, cursors, pool-URL tuning). The suite sets
`ADMIN_AGG_CACHE_MS=0` so admin stats are never stale; the reference-data cache stays ON in tests so a missed invalidation fails a spec.
Budgets, scratch DB and the load script: `docs/PERFORMANCE.md`.
