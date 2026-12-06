# Backend performance

Goal: nothing is slow. App and website must feel instant, media always loads. The backend's part is fast, small,
cacheable API responses and well-formed media URLs. This page is the single reference: budgets, how to measure,
what was changed, caching rules, indexes, serverless tips.

## 1. Measure (repeatable)

Scratch database at realistic scale (local only; both scripts refuse a non-localhost DB):

```bash
createdb freshbhoj_perf
export DATABASE_URL="postgresql://apple@localhost:5432/freshbhoj_perf?schema=public"
npx prisma migrate deploy && npm run db:seed && npm run seed:demo
npm run perf:seed        # ~300 kitchens, 6k meals, 3k reels, 2k stories, 20k users, 100k orders (+200k items,
                         # 300k status events), 50k reviews, 200k customer + 50k kitchen notifications, 200k ledger rows
```

Run a backend against it (own port, never 4000/4021/4050) and the load script:

```bash
PORT=4060 SHOW_DEMO_DATA=true OTP_DEV_MODE=true CLOUDINARY_URL= SENTRY_DSN= BROADCAST_MAX_PER_DAY=1000 \
  PERF_TRACE=true ADMIN_ACCESS_CODE=test-admin-access-code-0123456789abcdef DATABASE_URL="$DATABASE_URL" npm run start:dev

npm run perf:api                              # 71 endpoints, 200 req each, concurrency 20, fails when a budget is exceeded
npm run perf:api -- --c=1 --n=60              # serial: closest to one Vercel instance serving one request
npm run perf:api -- --only=reels,notifications --json=out.json --no-fail
node scripts/check-media-urls.mjs             # HEAD-checks stored + derived (thumb/poster/stream) media URLs
```

`PERF_TRACE=true` (never in production) adds `X-Query-Count` (Prisma operations in the request) and
`Server-Timing: total;dur=..,db;dur=..` to every response. Without it, `Server-Timing: total` is still sent whenever
`NODE_ENV != production`. `PRISMA_LOG_QUERIES=true` (NODE_ENV=development) logs every SQL statement with its duration.
`PERF_BASELINE=true` switches the HTTP layer (ETag, Cache-Control, media enrichment) off for A/B runs.

Concurrency 20 against ONE Node process measures throughput under load (queueing included); `--c=1` is the per-request
latency a user feels. Numbers vary +-30% when other dev servers run on the machine; compare runs from the same session.

## 2. Budgets (local, big dataset)

| Group | p95 | Payload (decoded) | Prisma ops |
|---|---|---|---|
| Public GET (lists, detail, catalog, config) | < 250 ms | < 60 KB | <= 8 |
| Home feed | < 250 ms | < 60 KB | <= 10 |
| Signed-in customer GET | < 250 ms | < 60 KB | <= 10 |
| Kitchen partner GET | < 300 ms | < 80 KB | <= 12 (dashboard <= 10) |
| Admin list / detail | < 500 ms | < 120 KB | <= 20 |
| Admin aggregate (stats, dashboard, payments summary) | < 800 ms | < 120 KB | <= 25 |
| Exceptions | stories 150 KB (about 17 KB gzipped), notifications <= 24 ops (derived inbox: 6 sources + counts) | | |

`scripts/perf-api.mjs` encodes these and exits 1 when any endpoint is over budget, returns a non-2xx, or errors.
`test/perf.e2e-spec.ts` keeps a looser CI-safe smoke (`PERF_P95_MS`, `PERF_SAMPLES`, `PERF_QUERY_BUDGET`).

## 3. Before / after (dataset above; p95 ms at concurrency 20 / serial)

| Endpoint | Before (c20 / c1) | After (c20 / c1) | Payload KB | Prisma ops |
|---|---|---|---|---|
| admin payments summary | 2961 / 209 | 22 / 2 (about 150 uncached) | 4 -> 4 | 17 -> 1 |
| admin payments cod | 1122 / 275 | 33 / 2 | 17 -> 17 | 3 -> 1 |
| admin orders list | 676 / 59 | 100 / 11 | 15 -> 15 | 3 -> 3 |
| admin orders stats | 485 / 28 | 18 / 2 | 0.4 | 5 -> 1 |
| admin kitchen transactions | 420 / 42 | 125 / 11 | 6 -> 6 | 4 -> 4 |
| admin dashboard recent | 401 / 32 | 30 / 4 | 8 -> 8 | 4 -> 4 |
| admin users stats | 321 / 29 | 19 / 2 | 0.3 | 8 -> 1 |
| notifications inbox | 160 / 66 | 144 / 9 | 5 -> 5 | 25 -> 22 |
| notifications unread-count | 53 / 18 | 33 / 7 | 0.1 | 16 -> 10 |
| stories rail | 126 / 28 | 80 / 19 | 345 -> 137 | 1 -> 2 |
| catalog cuisines | 48 / 7 | 7 / 1 | 3 -> 4 | 1 -> 0 (cached) |
| home feed (anonymous) | 34 / 5 | 25 / 5 | 10 -> 12 | 5 -> 3 |
| meals list, page 50 | 62 / 17 | 27 / 10 | 21 -> 24 | 3 -> 3 |
| meals search | 80 / 18 | 63 / 17 | 22 -> 25 | 3 -> 3 |
| partner dashboard | 47 / 5 | 26 / 5 | 0.6 | 15 -> 9 |
| config (all-in-one) | 21 / 8 | 10 / 1 | 10 -> 11 | 4 -> 0 (cached) |

Admin aggregates are served from a 15 s in-memory cache after the first call (see 5). "Uncached" payments summary is
about 150 ms (16 queries collapsed to a handful, one scan of delivered orders, covering index). Payload growth on meals is the additive
`thumbnailUrl` per card (about 150 bytes each).
Cold start (ts-node transpile-only, `scripts/cold-start.ts`, median of 3): first response about 2.0 s lazy vs about 2.2 s with the SDKs
loaded eagerly; on Vercel (precompiled) the saving is the SDK load time itself: firebase-admin 50 ms, cloudinary 60 ms,
twilio 80 ms, sentry 70 ms (about 260 ms).

## 4. What was done

- **Indexes** (migration `20261217000000_perf_indexes`, additive `CREATE INDEX IF NOT EXISTS`, mirrored in `schema.prisma`):

  | Index | Serves |
  |---|---|
  | `orders(createdAt DESC)` | admin orders list, dashboard "recent orders", counts |
  | `orders(status, deliveredAt)` | GMV / commission / COD / payments summary (index scan instead of seq scan of 100k rows) |
  | `orders(placedAt)`, `orders(cancelledAt)` | "placed today", refunds in range, payments by method |
  | `users(createdAt DESC)`, `users(lastLoginAt)` | admin users list, growth and active-30d stats |
  | `order_items(mealId)` | top meals, and FK lookups (deleting a meal no longer scans every order line) |
  | `reviews(userId, createdAt)` | notifications inbox (review replies), "my reviews" |
  | `coin_transactions(userId, createdAt DESC)` | coin ledger newest first |
  | `wallet_transactions(createdAt DESC)`, `(type, reason, createdAt)` | admin kitchen ledger, payments summary aggregates |
  | `customer_wallet_transactions(createdAt DESC)`, `(type, reason, createdAt)` | admin customer ledger, refunds/top-ups |
  | `payouts(status, paidAt)`, `payouts(requestedAt DESC)` | payouts paid in range, admin payouts list |
  | `meals(isAvailable, isBestseller DESC, orderCount DESC, rating DESC, id)` | default meals feed + its keyset cursor |
  | `reels(status, isPaused, publishedAt DESC, id DESC)` | reels feed + its keyset cursor |
  | `kitchens(status, isDemo)` | the customer-visible kitchen filter (`activeKitchenWhere()`) |

  Already present and still used: `orders(userId|kitchenId, createdAt)`, `customer_notifications(userId, createdAt)`,
  `notifications(accountId, isRead|category, createdAt)`, `meals(isAvailable, kitchenId)`, `kitchen_stories(city, isActive, expiresAt)`.
  `test/performance.e2e-spec.ts` asserts every index exists and that EXPLAIN uses it for five key queries.
- **Query shape**: payments summary: 4 scans of delivered orders became 1 (grouped by IST day, kitchen override joined once
  instead of a per-row subquery); partner dashboard: 7 weekly aggregates became 1 grouped query, today's rows became an aggregate;
  notifications: read-state fetched once (was twice), the unread badge skips the 6 total-count queries; stories: bounded
  to the 30 freshest kitchens (`?limit=` up to 60) and `GET /stories/kitchens/:id` no longer loads the whole city feed;
  reels: impression tracking runs in parallel with the engagement lookup; promoted/organic queries unchanged.
- **Cursor (keyset) pagination, additive**: `GET /meals` and `GET /reels` accept `?cursor=` and return `meta.nextCursor`
  (also on normal page responses, so a client can start with page 1 and continue by cursor). Cursor mode skips `COUNT(*)`
  (`meta.total` / `totalPages` are `null`), uses `limit + 1` for `hasNextPage`, is O(page) at any depth and stable when rows are
  inserted between loads (tested). Meals: sorts recommended (default), newest, price_low, price_high, rating (others, and
  `openOnly`, stay page-based and answer 400 if a cursor is sent). `page` is ignored when `cursor` is present.
- **Serverless**: heavy SDKs (firebase-admin, cloudinary, twilio, @sentry/node) load on first use via `common/utils/lazy.ts`;
  Swagger is required only outside production. `src/prisma/database-url.ts` adds `connection_limit=3&pool_timeout=15`
  (and `pgbouncer=true` for a `-pooler` host) when running on Vercel and the URL does not set them.
- **HTTP**: compression (already on), weak ETag on every GET, 304 handling, `Cache-Control`, `Server-Timing`,
  CORS `exposedHeaders: ETag, Cache-Control, Server-Timing, X-Query-Count` and a 24 h preflight cache.

## 5. Caching rules

| Layer | What | TTL | Invalidation |
|---|---|---|---|
| HTTP, CDN + app | catalog, config, legal, FAQs (`CACHE_STATIC`) | `max-age=60, s-maxage=300, swr=600` | TTL |
| HTTP, CDN + app | kitchens, meals, stories, reviews, banners, search suggestions (`CACHE_LISTING`) | `max-age=0, s-maxage=30, swr=120` (browser always revalidates) | TTL |
| HTTP | anything with an `Authorization` header | `private, no-cache` + ETag (304s) | n/a |
| HTTP | reels feed, home feed | ETag only (no `s-maxage`): impressions must be counted | n/a |
| HTTP | admin | `no-store` (existing) | n/a |
| In-memory (`common/cache/ttl-cache.ts`) | categories, cuisines (key includes `SHOW_DEMO_DATA`), areas, FAQs, legal, banners, search suggestions, `/config` parts | 30-60 s | any Prisma write to MealCategory, Cuisine, ServiceableArea, FaqItem, HomeBanner, LegalContent, AppConfig clears it (middleware in `PrismaService`); legal save also clears after commit |
| In-memory | admin aggregates (dashboard KPIs, stats, payments summary/cod) | 15 s (`ADMIN_AGG_CACHE_MS`, 0 disables; tests use 0) | TTL |

Public caching only applies to requests WITHOUT `Authorization` (signed-in responses carry `isFollowing`, `isFavorite`, `isLiked`
...), responses add `Vary: Authorization` (+ `Origin` from CORS). `SHOW_DEMO_DATA` is a deployment-wide flag, so a CDN never mixes
demo and live data. `hideLikeCount` masking is viewer-independent, so it is safe in cached bodies. Errors are never cached.
The ETag ignores the envelope `timestamp` so unchanged data really is a 304. Per-instance caches are not shared between
Vercel instances: keep TTLs short.

## 6. Media delivery

`src/common/utils/media-url.ts` (pure, unit-tested): `thumb(url, w, h)`, `videoPoster(url)`, `videoStream(url)`, `toHttps`,
`enrichMedia`. They REPLACE the stored transformation segment (`f_auto,q_auto` / `q_auto`), so they are idempotent, and pass
non-Cloudinary URLs through (Unsplash gets a `w=` hint). `MediaUrlInterceptor` adds, on customer-facing GETs only
(not `/admin`, `/partner`), these fields next to the existing ones (nothing is removed):

| Where | Added |
|---|---|
| reels (`videoUrl`) and video stories (`mediaUrl`) | `posterUrl` (`so_0,f_jpg,w_720,q_auto`), `streamUrl` (`q_auto:good,w_720,vc_auto`), and `thumbnailUrl` when it was null |
| image stories | `thumbnailUrl` when it was null (`w_480`) |
| kitchens (`logoUrl`, `coverImage`) | `logoThumbUrl` (w_160), `coverThumbUrl` (w_640) |
| meals (`images`) | `thumbnailUrl` (w_400, first image) |
| banners, cuisines, order items (`imageUrl`) | `imageThumbUrl` (w_480) |

`node scripts/check-media-urls.mjs` HEAD-checks a sample of every type (36 URLs against the demo data: all 200, correct
content types).

## 7. Serverless (Vercel + Neon) tips

- Runtime `DATABASE_URL` = the POOLED Neon URL (`...-pooler...`); run `prisma migrate deploy` with the DIRECT URL (a pooler in
  transaction mode cannot run migrations or advisory locks reliably). Do both from CI/your laptop, not at request time.
- Keep the pool tiny per instance (`connection_limit=3`, set automatically on Vercel). Total connections = instances x limit.
- Keep Vercel function and Neon in the same region; set Neon autosuspend high enough that the first request is not a compute wake-up.
- Interactive `$transaction(async tx => ...)` holds a connection for its whole body: keep them short, no network calls inside.
- Do not enable `PERF_TRACE` or `PRISMA_LOG_QUERIES` in production.

## 8. Not done / limits

- Per-instance caches are not shared; a Redis-backed cache needs the (currently stubbed) Redis service.
- Text search (`?q=`) still uses `ILIKE '%term%'`; a `pg_trgm` GIN index would need `CREATE EXTENSION` and a non-Prisma-expressible
  index (schema drift). Fine at 6k meals (about 17 ms serial); revisit past about 50k.
- Notifications inbox is a derived merge of 6 sources (22 operations). A stored inbox table would be one query but is a redesign.
- `X-Query-Count` counts Prisma operations; a single `include` can issue several SQL statements.
