#!/usr/bin/env node
/**
 * Repeatable API latency / payload / query-count benchmark (plain fetch, no autocannon).
 *
 *   PORT=4060 PERF_TRACE=true ... npm run start:dev          # backend against the scratch perf DB (see docs/PERFORMANCE.md)
 *   npm run perf:api                                          # all endpoints, 200 requests each, concurrency 20
 *   npm run perf:api -- --only=reels,home --n=100 --c=10
 *   npm run perf:api -- --json=perf-out.json --no-fail
 *
 * Flags / env: --base (PERF_BASE, default http://localhost:4060/api/v1), --n (requests/endpoint, 200),
 * --c (concurrency, 20), --warmup (10), --only=a,b (substring filter), --json=file, --no-fail.
 * Logs in via dev OTP (server needs OTP_DEV_MODE=true) and the admin access code (PERF_ADMIN_CODE, default is the
 * test-suite code, so start the server with ADMIN_ACCESS_CODE set to the same value). Refuses non-local bases.
 * Exits 1 when any endpoint exceeds its p95 / payload / query-count budget, returns non-2xx, or returns an unexpected status.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith(`--${k}=`)); return a ? a.split('=').slice(1).join('=') : d; };
const flag = (k) => process.argv.includes(`--${k}`);
const BASE = (arg('base', process.env.PERF_BASE || 'http://localhost:4060/api/v1')).replace(/\/$/, '');
if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(BASE + '/')) { console.error('Refusing non-local base URL', BASE); process.exit(2); }
const N = Number(arg('n', 200)); const C = Number(arg('c', 20)); const WARM = Number(arg('warmup', 10));
const ONLY = (arg('only', '') || '').split(',').filter(Boolean);
const ADMIN_CODE = process.env.PERF_ADMIN_CODE || 'test-admin-access-code-0123456789abcdef';
const CUSTOMER_PHONE = process.env.PERF_CUSTOMER_PHONE || '+919000017118'; // perf-seeded user with orders
const KITCHEN_PHONE = process.env.PERF_KITCHEN_PHONE || '+918000000001'; // perf-acc-1 (kitchen perf-k-1)

// Budgets (ms p95 / KB / queries) are defined per group, see docs/PERFORMANCE.md.
const B = {
  pub: { p95: 250, kb: 60, q: 8 },
  home: { p95: 250, kb: 60, q: 10 },
  user: { p95: 250, kb: 60, q: 10 },
  kitchen: { p95: 300, kb: 80, q: 12 },
  admin: { p95: 500, kb: 120, q: 20 },
  adminAgg: { p95: 800, kb: 120, q: 25 },
};

async function req(method, path, { token, body, headers } = {}) {
  const h = { 'accept-encoding': 'gzip', ...(headers || {}) };
  if (token) h.authorization = `Bearer ${token}`;
  if (body) h['content-type'] = 'application/json';
  const t0 = performance.now();
  const res = await fetch(BASE + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const buf = await res.arrayBuffer();
  const ms = performance.now() - t0;
  return { res, ms, bytes: buf.byteLength, text: () => Buffer.from(buf).toString('utf8') };
}
const json = async (method, path, opts) => { const r = await req(method, path, opts); try { return { ...r, body: JSON.parse(r.text()) }; } catch { return { ...r, body: null }; } };

async function login(prefix, phone) {
  await json('POST', `${prefix}/otp/send`, { body: { phone } });
  const r = await json('POST', `${prefix}/otp/verify`, { body: { phone, otp: '123456' } });
  const t = r.body?.data?.tokens?.accessToken;
  if (!t) throw new Error(`login failed for ${prefix}: ${r.res.status} ${r.text().slice(0, 200)}`);
  return t;
}

async function main() {
  const health = await req('GET', '/health').catch(() => null);
  if (!health || health.res.status !== 200) { console.error(`Backend not reachable at ${BASE}`); process.exit(2); }
  const user = await login('/auth', CUSTOMER_PHONE);
  const kit = await login('/partner/auth', KITCHEN_PHONE);
  // Admin login is rate-limited (20/h), so the token is cached in the OS temp dir between runs.
  const cacheFile = path.join(os.tmpdir(), `fb-perf-admin-${BASE.replace(/\W/g, '_')}.json`);
  let admin = null;
  try { const c = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); if (Date.now() < c.exp) admin = c.token; } catch { /* no cache */ }
  if (admin && (await req('GET', '/admin/dashboard/ping', { token: admin })).res.status >= 400) admin = null;
  if (!admin) {
    const adminLogin = await json('POST', '/admin/auth/login', { body: { code: ADMIN_CODE } });
    admin = adminLogin.body?.data?.token || null;
    if (admin) fs.writeFileSync(cacheFile, JSON.stringify({ token: admin, exp: Date.now() + 6 * 3600e3 }), { mode: 0o600 });
    else console.warn('! admin login failed, admin endpoints will be skipped:', adminLogin.res.status, adminLogin.text().slice(0, 120));
  }

  // Discover real ids.
  const kitchens = (await json('GET', '/kitchens?limit=5')).body?.data?.items ?? [];
  const meals = (await json('GET', '/meals?limit=5')).body?.data?.items ?? [];
  const reels = (await json('GET', '/reels?limit=5')).body?.data?.items ?? [];
  const orders = (await json('GET', '/customer/orders?limit=5', { token: user })).body?.data?.items ?? [];
  const kid = kitchens[0]?.id; const kslug = kitchens[0]?.slug; const mid = meals[0]?.id; const rid = reels[0]?.id; const oid = orders[0]?.id;
  const today = new Date().toISOString().slice(0, 10); const from = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10);

  const E = (name, path, b, extra = {}) => ({ name, method: 'GET', path, budget: b, ...extra });
  const eps = [
    E('home feed', '/home/feed', B.home),
    E('home feed (authed)', '/home/feed', B.home, { token: user }),
    E('home banners', '/home/banners', B.pub),
    E('search suggestions', '/home/search-suggestions', B.pub),
    E('kitchens list', '/kitchens?limit=20', B.pub),
    E('kitchens list p5', '/kitchens?page=5&limit=20', B.pub),
    kid && E('kitchen detail (slug)', `/kitchens/${kslug}`, B.pub),
    kid && E('kitchen menu', `/kitchens/${kid}/menu?limit=30`, B.pub),
    kid && E('kitchen reviews', `/kitchens/${kid}/reviews?limit=20`, B.pub),
    kid && E('kitchen review summary', `/kitchens/${kid}/reviews/summary`, B.pub),
    E('meals list', '/meals?limit=20', B.pub),
    E('meals list p50', '/meals?page=50&limit=20', B.pub),
    E('meals search', '/meals?q=paneer&limit=20', B.pub),
    E('meals trending-nearby', '/meals/trending-nearby?lat=26.9124&lng=75.7873', B.pub),
    E('meals bhoj-fit', '/meals/fit', B.pub),
    mid && E('meal detail', `/meals/${mid}`, B.pub),
    mid && E('meal reviews', `/meals/${mid}/reviews?limit=20`, B.pub),
    E('reels feed', '/reels?limit=10', B.pub),
    E('reels feed p30', '/reels?page=30&limit=10', B.pub),
    E('reels trending', '/reels?feed=trending&limit=10', B.pub),
    E('reels following', '/reels?feed=following&limit=10', B.user, { token: user }),
    E('reels saved', '/reels/saved', B.user, { token: user }),
    rid && E('reel detail', `/reels/${rid}`, B.pub),
    E('stories', '/stories', { ...B.pub, kb: 150 }) /* ~17 KB gzipped on the wire */,
    E('catalog categories', '/catalog/categories', B.pub),
    E('catalog cuisines', '/catalog/cuisines', B.pub),
    E('catalog goal-tags', '/catalog/goal-tags', B.pub),
    E('config', '/config', B.pub),
    E('config filters', '/config/filters', B.pub),
    E('config faqs', '/config/faqs', B.pub),
    E('app status', '/config/app-status', B.pub, { optional: true }),
    E('cart', '/customer/cart', B.user, { token: user }),
    E('cart count', '/customer/cart/count', B.user, { token: user }),
    E('orders list', '/customer/orders?limit=20', B.user, { token: user }),
    E('orders active', '/customer/orders/active', B.user, { token: user }),
    oid && E('order detail', `/customer/orders/${oid}`, B.user, { token: user }),
    E('notifications', '/customer/notifications?limit=20', { ...B.user, q: 24 }, { token: user }) /* derived inbox: 6 sources + counts */,
    E('notifications unread', '/customer/notifications/unread-count', { ...B.user, q: 12 }, { token: user }),
    E('wallet', '/customer/wallet', B.user, { token: user }),
    E('wallet transactions', '/customer/wallet/transactions?limit=20', B.user, { token: user }),
    E('subscriptions', '/customer/subscriptions', B.user, { token: user }),
    E('favorites', '/meals/favorites', B.user, { token: user }),
    E('profile', '/customer/profile', B.user, { token: user }),
    // kitchen partner
    E('partner dashboard', '/partner/dashboard/summary', { ...B.kitchen, q: 10 }, { token: kit }),
    E('partner orders', '/partner/orders?limit=20', B.kitchen, { token: kit }),
    E('partner orders incoming', '/partner/orders/incoming', B.kitchen, { token: kit }),
    E('partner wallet', '/partner/wallet', B.kitchen, { token: kit }),
    E('partner wallet txns', '/partner/wallet/transactions?limit=20', B.kitchen, { token: kit }),
    E('partner payouts summary', '/partner/payouts/summary', B.kitchen, { token: kit }),
    E('partner menu', '/partner/menu', B.kitchen, { token: kit }),
    E('partner reviews', '/partner/reviews?limit=20', B.kitchen, { token: kit }),
    E('partner notifications', '/partner/notifications', B.kitchen, { token: kit }),
    E('partner earnings export', `/partner/earnings-export?from=${from}&to=${today}`, B.kitchen, { token: kit }),
    E('partner ad campaigns', '/partner/ads/campaigns', B.kitchen, { token: kit }),
  ].filter(Boolean);
  if (admin) {
    const A = (name, path, b = B.admin) => E('admin ' + name, '/admin' + path, b, { token: admin });
    eps.push(
      A('dashboard overview', '/dashboard/overview?range=30d', B.adminAgg), A('dashboard timeseries', '/dashboard/timeseries?metric=gmv&range=30d', B.adminAgg),
      A('dashboard top', '/dashboard/top?by=kitchens&range=30d', B.adminAgg), A('dashboard recent', '/dashboard/recent'), A('dashboard breakdowns', '/dashboard/breakdowns?range=30d', B.adminAgg),
      A('orders', '/orders?limit=20'), A('orders stats', '/orders/stats', B.adminAgg), A('users', '/users?limit=20'), A('users stats', '/users/stats', B.adminAgg),
      A('kitchens', '/kitchens?limit=20'), A('kitchens stats', '/kitchens/stats', B.adminAgg),
      A('payments summary', '/payments/summary', B.adminAgg), A('payments customer-txns', '/payments/customer-transactions?limit=20'),
      A('payments kitchen-txns', '/payments/kitchen-transactions?limit=20'), A('payments payouts', '/payments/payouts?limit=20'),
      A('payments cod', '/payments/cod', B.adminAgg), A('payments withdrawals', '/payments/withdrawals?limit=20'),
    );
  }

  const results = [];
  for (const ep of eps.filter((e) => !ONLY.length || ONLY.some((o) => e.name.includes(o) || e.path.includes(o)))) {
    const one = () => req('GET', ep.path, { token: ep.token });
    for (let i = 0; i < WARM; i++) await one().catch(() => null);
    const first = await one();
    const lat = []; let bad = 0; let bytes = first.bytes; const statuses = {};
    let next = 0;
    const worker = async () => {
      while (next < N) { next++; try { const r = await one(); lat.push(r.ms); statuses[r.res.status] = (statuses[r.res.status] || 0) + 1; if (r.res.status >= 400) bad++; } catch { bad++; } }
    };
    await Promise.all(Array.from({ length: C }, worker));
    lat.sort((a, b) => a - b);
    const pct = (p) => lat[Math.min(lat.length - 1, Math.floor((p / 100) * lat.length))] ?? NaN;
    const row = {
      name: ep.name, status: first.res.status, p50: pct(50), p95: pct(95), p99: pct(99), kb: first.bytes / 1024,
      gzKb: Number(first.res.headers.get('content-length') ?? NaN) / 1024, q: Number(first.res.headers.get('x-query-count') ?? NaN),
      budget: ep.budget, bad, cache: first.res.headers.get('cache-control') || '-', etag: !!first.res.headers.get('etag'),
    };
    row.fail = [];
    if (!ep.optional && first.res.status >= 400) row.fail.push(`HTTP ${first.res.status}`);
    if (bad > 0 && !ep.optional) row.fail.push(`${bad} errors`);
    if (row.p95 > ep.budget.p95) row.fail.push(`p95>${ep.budget.p95}`);
    if (row.kb > ep.budget.kb) row.fail.push(`kb>${ep.budget.kb}`);
    if (!Number.isNaN(row.q) && row.q > ep.budget.q) row.fail.push(`q>${ep.budget.q}`);
    results.push(row);
    process.stdout.write(`${row.fail.length ? 'x' : '.'}`);
  }
  console.log('\n');
  const f = (n, d = 1) => (Number.isNaN(n) ? '-' : n.toFixed(d));
  console.log(['endpoint'.padEnd(28), 'st', ' p50', ' p95', ' p99', '   KB', 'gzKB', ' q', 'cache', 'flags'].join(' '));
  for (const r of results) {
    console.log([r.name.padEnd(28), String(r.status).padStart(3), f(r.p50).padStart(5), f(r.p95).padStart(6), f(r.p99).padStart(6), f(r.kb).padStart(6), f(r.gzKb).padStart(5), f(r.q, 0).padStart(3), r.cache.slice(0, 22).padEnd(22), r.fail.join(',')].join(' '));
  }
  const outFile = arg('json', '');
  if (outFile) fs.writeFileSync(outFile, JSON.stringify({ at: new Date().toISOString(), n: N, c: C, results }, null, 2));
  const failed = results.filter((r) => r.fail.length);
  console.log(`\n${results.length} endpoints, ${failed.length} over budget / failing${failed.length ? ': ' + failed.map((r) => r.name).join(', ') : ''}`);
  if (failed.length && !flag('no-fail')) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(2); });
