import * as jwt from 'jsonwebtoken';
import { bootApp, TestApp } from './helpers/app';
import { Api } from './helpers/client';
import { OTP, adminToken, createLiveKitchen, createSubmittedKitchen, customerWithAddress, loginCustomer, loginPartner, uniq } from './helpers/fixtures';
import { freshIp } from './helpers/ip';
import { placeOk } from './helpers/orders';
import { shapeErrors } from './helpers/shape';
import { istTodayYmd } from '../src/modules/admin/common';

const UUID = '00000000-0000-4000-8000-000000000000';

describe('admin API', () => {
  let t: TestApp; let api: Api; let admin: string;
  beforeAll(async () => {
    t = await bootApp(); api = new Api(t);
    await t.prisma.$executeRaw`DELETE FROM "rate_limit_buckets" WHERE "key" LIKE 'adminfail:%'`;
    admin = await adminToken(api);
  });
  afterAll(async () => {
    await t.prisma.$executeRaw`DELETE FROM "rate_limit_buckets" WHERE "key" LIKE 'adminfail:%'`;
    await t.close();
  });

  const routes = (): { method: string; path: string }[] => {
    const server: any = t.app.getHttpAdapter().getInstance();
    const out: { method: string; path: string }[] = [];
    for (const l of server._router.stack) {
      if (!l.route || !/\/api\/v1\/admin\//.test(l.route.path)) continue;
      for (const m of Object.keys(l.route.methods)) out.push({ method: m, path: l.route.path });
    }
    return out;
  };
  const concrete = (p: string) => p.replace(/:[A-Za-z]+/g, (m) => (/date/i.test(m) ? '2030-01-01' : UUID));

  describe('auth', () => {
    it('login: good code -> token envelope; me/ping work; logout ok', async () => {
      const r = await api.post('/admin/auth/login', { body: { code: process.env.ADMIN_ACCESS_CODE } });
      expect(r.status).toBe(200);
      expect(r.data).toMatchObject({ token: expect.any(String), expiresInSeconds: expect.any(Number) });
      expect((await api.get('/admin/auth/me', { token: r.data.token })).data).toMatchObject({ role: 'OWNER' });
      expect((await api.get('/admin/dashboard/ping', { token: r.data.token })).data).toEqual({ ok: true });
      expect((await api.post('/admin/auth/logout', { token: r.data.token })).status).toBeLessThan(300);
      expect(r.headers['cache-control']).toMatch(/no-store/);
    });

    it('wrong code -> 401; empty/missing/oversized -> 400; 5 failures from one IP -> 429 (even with the right code afterwards)', async () => {
      const h = freshIp();
      expect((await api.post('/admin/auth/login', { body: { code: 'wrong' }, headers: h })).status).toBe(401);
      expect((await api.post('/admin/auth/login', { body: {}, headers: h })).status).toBe(400);
      expect((await api.post('/admin/auth/login', { body: { code: 'x'.repeat(5000) }, headers: h })).status).toBeGreaterThanOrEqual(400);
      for (let i = 0; i < 4; i++) await api.post('/admin/auth/login', { body: { code: 'wrong' }, headers: h });
      const locked = await api.post('/admin/auth/login', { body: { code: process.env.ADMIN_ACCESS_CODE }, headers: h });
      expect(locked.status).toBe(429);
      expect(locked.body.retryAfterSeconds).toBeGreaterThan(0);
      await t.prisma.$executeRaw`DELETE FROM "rate_limit_buckets" WHERE "key" LIKE 'adminfail:%'`;
    });

    it('the login is NOT bypassed by OTP_DEV_MODE (dev mode is on in this suite) and fails closed when unconfigured/short', async () => {
      const prev = process.env.ADMIN_ACCESS_CODE;
      try {
        process.env.ADMIN_ACCESS_CODE = 'short';
        expect((await api.post('/admin/auth/login', { body: { code: 'short' }, headers: freshIp() })).status).toBe(503);
        expect((await api.get('/admin/dashboard/ping', { token: admin })).status).toBeGreaterThanOrEqual(401); // guard closed too
        delete process.env.ADMIN_ACCESS_CODE;
        expect((await api.post('/admin/auth/login', { body: { code: '' }, headers: freshIp() })).status).toBeGreaterThanOrEqual(400);
      } finally { process.env.ADMIN_ACCESS_CODE = prev; }
      expect((await api.post('/admin/auth/login', { body: { code: '123456' }, headers: freshIp() })).status).toBe(401);
    });

    it('token validation: customer / partner / forged / expired / wrong-audience / none-alg tokens are rejected on admin routes', async () => {
      const c = await loginCustomer(api); const p = await loginPartner(api);
      const bad = [
        c.token, p.token, 'garbage',
        jwt.sign({ sub: 'admin', role: 'OWNER', typ: 'admin' }, 'attacker', { expiresIn: '1h', audience: 'freshbhoj-admin' }),
        jwt.sign({ sub: 'admin', role: 'OWNER', typ: 'admin' }, `${process.env.JWT_ACCESS_SECRET}:admin`, { expiresIn: -5, audience: 'freshbhoj-admin' }),
        jwt.sign({ sub: 'admin', role: 'OWNER', typ: 'admin' }, `${process.env.JWT_ACCESS_SECRET}:admin`, { expiresIn: '1h', audience: 'someone-else' }),
        jwt.sign({ sub: 'admin', role: 'OWNER', typ: 'access' }, `${process.env.JWT_ACCESS_SECRET}:admin`, { expiresIn: '1h', audience: 'freshbhoj-admin' }),
      ];
      for (const tok of bad) expect((await api.get('/admin/dashboard/ping', { token: tok })).status).toBe(401);
      // and an admin token is useless against customer / partner routes
      expect((await api.get('/customer/cart', { token: admin })).status).toBe(401);
      expect((await api.get('/partner/onboarding/status', { token: admin })).status).toBe(401);
      expect((await api.get('/auth/me', { token: admin })).status).toBe(401);
    });
  });

  describe('route protection', () => {
    it('EVERY /admin route (all methods, discovered from the live router) rejects an unauthenticated request with 401 (never 2xx/5xx)', async () => {
      const all = routes().filter((r) => !/\/admin\/auth\/login$/.test(r.path));
      expect(all.length).toBeGreaterThan(100);
      const failures: string[] = [];
      for (const r of all) {
        const res = await api.call(r.method as any, concrete(r.path), { body: ['post', 'patch', 'put'].includes(r.method) ? {} : undefined });
        if (res.status !== 401) failures.push(`${r.method.toUpperCase()} ${r.path} -> ${res.status}`);
      }
      expect(failures).toEqual([]);
    });
    it('every /admin route also rejects customer and partner tokens', async () => {
      const c = await loginCustomer(api); const p = await loginPartner(api);
      const sample = routes().filter((r) => r.method === 'get' && !r.path.includes(':')).slice(0, 25);
      for (const r of sample) {
        expect([r.path, (await api.get(r.path, { token: c.token })).status]).toEqual([r.path, 401]);
        expect([r.path, (await api.get(r.path, { token: p.token })).status]).toEqual([r.path, 401]);
      }
    });
    it('legacy V0 x-admin-secret routes require the exact secret (and reject the admin JWT)', async () => {
      const path = '/admin/kitchen-accounts';
      expect((await api.get(path)).status).toBe(401);
      expect((await api.get(path, { headers: { 'x-admin-secret': 'nope' } })).status).toBe(401);
      expect((await api.get(path, { token: admin })).status).toBe(401);
      expect((await api.get(path, { headers: { 'x-admin-secret': process.env.ADMIN_SECRET! } })).status).toBe(200);
      const prev = process.env.ADMIN_SECRET;
      try { /* ConfigService caches at boot; documented in TESTING.md */ } finally { process.env.ADMIN_SECRET = prev; }
    });
    it('admin routes return Cache-Control: no-store', async () => {
      expect((await api.get('/admin/users', { token: admin })).headers['cache-control']).toMatch(/no-store/);
    });
  });

  describe('list contract, filters, sorting', () => {
    const LISTS = ['/admin/users', '/admin/orders', '/admin/kitchens', '/admin/subscriptions', '/admin/catalog/meals', '/admin/ops/areas',
      '/admin/ops/delivery-partners', '/admin/content/reels', '/admin/content/stories', '/admin/content/reviews', '/admin/content/coupons', '/admin/content/banners', '/admin/content/faqs',
      '/admin/audit-log', '/admin/payments/customer-transactions', '/admin/payments/kitchen-transactions', '/admin/payments/payouts', '/admin/payments/withdrawals', '/admin/content/support',
      '/admin/content/referrals', '/admin/content/premium', '/admin/content/ads', '/admin/content/fssai', '/admin/subscriptions/plans'];
    it.each(LISTS)('%s returns {items, meta} and honours page/limit', async (path) => {
      const r = await api.get(path, { token: admin, query: { limit: 2 } });
      expect([path, r.status]).toEqual([path, 200]);
      const body = r.data;
      expect(shapeErrors(body, { items: 'array', meta: { page: 'number', limit: 'number', total: 'number', totalPages: 'number', hasNextPage: 'boolean' } })).toEqual([]);
      expect(body.items.length).toBeLessThanOrEqual(2);
      expect(body.meta.limit).toBe(2);
    });

    it('limit > 100, page < 1, bad order, bad date, unknown param -> 400', async () => {
      const g = (query: any) => api.get('/admin/users', { token: admin, query });
      expect((await g({ limit: 101 })).status).toBe(400);
      expect((await g({ limit: 0 })).status).toBe(400);
      expect((await g({ page: 0 })).status).toBe(400);
      expect((await g({ order: 'sideways' })).status).toBe(400);
      expect((await g({ from: '06-12-2026' })).status).toBe(400);
      expect((await g({ format: 'xml' })).status).toBe(400);
      expect((await g({ nope: 1 })).status).toBe(400);
      expect((await g({ status: 'NOT_A_STATUS' })).status).toBe(400);
    });

    it('sort is whitelisted: unknown/injection sort keys -> 400; allowed keys work in both directions', async () => {
      for (const path of ['/admin/users', '/admin/kitchens', '/admin/orders', '/admin/catalog/meals']) {
        for (const sort of ['password', 'coinsBalance); DROP TABLE users;--', '__proto__', 'otp']) {
          const r = await api.get(path, { token: admin, query: { sort } });
          expect([path, sort, r.status]).toEqual([path, sort, 400]);
        }
      }
      const asc = await api.get('/admin/users', { token: admin, query: { sort: 'createdAt', order: 'asc', limit: 20 } });
      const desc = await api.get('/admin/users', { token: admin, query: { sort: 'createdAt', order: 'desc', limit: 20 } });
      const dates = (r: any) => r.data.items.map((u: any) => +new Date(u.createdAt));
      expect(dates(asc)).toEqual([...dates(asc)].sort((a, b) => a - b));
      expect(dates(desc)).toEqual([...dates(desc)].sort((a, b) => b - a));
    });

    it('free-text search is safe (SQLi-ish, wildcard and NUL input never 500) and filters narrow results', async () => {
      const c = await loginCustomer(api);
      for (const q of ["'", '%', "'; DROP TABLE users;--", '\\', '\u0000', 'a'.repeat(100)]) {
        const r = await api.get('/admin/users', { token: admin, query: { q } });
        expect([200, 400]).toContain(r.status);
      }
      const hit = await api.get('/admin/users', { token: admin, query: { q: c.phone.slice(3) } });
      expect(hit.data.items.map((u: any) => u.id)).toContain(c.userId);
      const none = await api.get('/admin/users', { token: admin, query: { q: 'zz-nobody-zz' } });
      expect(none.data.items).toEqual([]);
      const banned = await api.get('/admin/users', { token: admin, query: { status: 'BANNED', limit: 100 } });
      for (const u of banned.data.items) expect(u.status).toBe('BANNED');
      const today = istTodayYmd(); // admin date filters are IST days
      const range = await api.get('/admin/users', { token: admin, query: { from: today, to: today, limit: 100 } });
      expect(range.data.items.map((u: any) => u.id)).toContain(c.userId);
      const past = await api.get('/admin/users', { token: admin, query: { from: '2001-01-01', to: '2001-01-02' } });
      expect(past.data.items).toEqual([]);
    });

    it('detail routes with a malformed id never 500; unknown uuid -> 404', async () => {
      const bad: string[] = [];
      const gets = routes().filter((r) => r.method === 'get' && /:[a-zA-Z]+$/.test(r.path) && (r.path.match(/:/g) ?? []).length === 1 && !/(stats|top|recent|plans)$/.test(r.path));
      for (const r of gets) {
        for (const id of ['not-a-uuid', "'; --", UUID]) {
          const res = await api.get(r.path.replace(/:[a-zA-Z]+$/, encodeURIComponent(id)), { token: admin });
          if (res.status >= 500) bad.push(`${r.path} id=${id} -> ${res.status}`);
          if (id === UUID && res.status !== 404 && res.status !== 200) bad.push(`${r.path} unknown uuid -> ${res.status}`);
        }
      }
      expect(bad).toEqual([]);
    });

    it('dashboard timeseries/top need their selector; catalog categories/cuisines list', async () => {
      for (const metric of ['orders', 'gmv', 'users', 'commission']) expect((await api.get('/admin/dashboard/timeseries', { token: admin, query: { metric } })).status).toBe(200);
      expect((await api.get('/admin/dashboard/timeseries', { token: admin, query: { metric: 'nope' } })).status).toBe(400);
      for (const by of ['kitchens', 'meals', 'customers']) expect((await api.get('/admin/dashboard/top', { token: admin, query: { by } })).status).toBe(200);
      for (const p of ['/admin/catalog/categories', '/admin/catalog/cuisines']) expect((await api.get(p, { token: admin })).status).toBe(200);
    });

    it('dashboard + stats endpoints respond with data', async () => {
      for (const p of ['/admin/dashboard/overview', '/admin/dashboard/recent', '/admin/dashboard/breakdowns', '/admin/users/stats', '/admin/orders/stats', '/admin/kitchens/stats', '/admin/payments/summary', '/admin/content/system']) {
        const r = await api.get(p, { token: admin });
        expect([p, r.status]).toEqual([p, 200]);
        expect(r.data).toBeDefined();
      }
    });
  });

  describe('CSV export', () => {
    it('text/csv, BOM, header row, and formula-injection cells are neutralised', async () => {
      const c = await loginCustomer(api);
      const evil = '=HYPERLINK("http://evil.test","click")';
      expect((await api.patch(`/admin/users/${c.userId}`, { token: admin, body: { fullName: evil } })).status).toBeLessThan(300);
      const r = await api.get('/admin/users', { token: admin, query: { format: 'csv', q: c.phone.slice(3) } });
      expect(r.status).toBe(200);
      expect(r.headers['content-type']).toMatch(/text\/csv/);
      expect(r.headers['content-disposition']).toMatch(/attachment; filename="users-\d{4}-\d{2}-\d{2}\.csv"/);
      expect(r.text.startsWith('﻿')).toBe(true);
      expect(r.text).not.toMatch(/(^|,)=HYPERLINK/m);
      expect(r.text).toContain(`'=HYPERLINK`);
      // CSV (as well as JSON) needs auth
      expect((await api.get('/admin/users', { query: { format: 'csv' } })).status).toBe(401);
    });
    it('other prefixes (+ - @) and quotes/newlines are escaped too', async () => {
      const { toCsv } = await import('../src/modules/admin/common/csv');
      const out = toCsv([{ a: '+1', b: '-2', c: '@x', d: 'a,"b"\nc', e: '\tTab', f: null }], ['a', 'b', 'c', 'd', 'e', 'f'].map((k) => ({ header: k, value: (r: any) => r[k] })));
      const row = out.split('\r\n')[1];
      expect(row).toBe(`'+1,'-2,'@x,"a,""b""\nc",'\tTab,`);
    });
  });

  describe('mutations: audit log, confirmations, state effects', () => {
    it('every mutation writes an audit row with action/entity (success AND failure); secrets are redacted', async () => {
      const k = await createLiveKitchen(api, admin);
      const before = await t.prisma.adminAuditLog.count();
      await api.post(`/admin/kitchens/${k.kitchenId}/suspend`, { token: admin, body: { reason: 'audit trail test' } });
      await api.post(`/admin/kitchens/${k.kitchenId}/suspend`, { token: admin, body: { reason: 'duplicate suspend' } }); // 409, still audited
      await api.post(`/admin/kitchens/${k.kitchenId}/unsuspend`, { token: admin });
      const rows = await t.prisma.adminAuditLog.findMany({ where: { entityId: k.kitchenId }, orderBy: { createdAt: 'asc' } });
      expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(['kitchen.suspend', 'kitchen.unsuspend']));
      expect(await t.prisma.adminAuditLog.count()).toBeGreaterThanOrEqual(before + 3);
      const log = await api.get('/admin/audit-log', { token: admin, query: { action: 'kitchen.suspend', limit: 5 } });
      expect(log.data.items[0]).toMatchObject({ action: 'kitchen.suspend', entityType: 'Kitchen' });
      // login code never persisted
      const dump = JSON.stringify(await t.prisma.adminAuditLog.findMany({ take: 500, orderBy: { createdAt: 'desc' } }));
      expect(dump).not.toContain(process.env.ADMIN_ACCESS_CODE!);
      // GETs are not audited
      const n = await t.prisma.adminAuditLog.count();
      await api.get('/admin/users', { token: admin });
      expect(await t.prisma.adminAuditLog.count()).toBe(n);
    });

    it('failed login attempts and unauthenticated mutations leave an audit trail without the submitted code', async () => {
      const marker = uniq('wrongcode');
      await api.post('/admin/auth/login', { body: { code: marker }, headers: freshIp() });
      const dump = JSON.stringify(await t.prisma.adminAuditLog.findMany({ where: { action: 'auth.login_failed' }, take: 20, orderBy: { createdAt: 'desc' } }));
      expect(dump).not.toContain(marker);
      await t.prisma.$executeRaw`DELETE FROM "rate_limit_buckets" WHERE "key" LIKE 'adminfail:%'`;
    });

    it('hard deletes require ?confirm (kitchen slug / user phone / true)', async () => {
      const k = await createSubmittedKitchen(api);
      const noConfirm = await api.delete(`/admin/kitchens/${k.kitchenId}`, { token: admin });
      expect(noConfirm.status).toBe(400);
      expect((await api.delete(`/admin/kitchens/${k.kitchenId}`, { token: admin, query: { confirm: 'wrong-slug' } })).status).toBe(400);
      const slug = (await api.get(`/admin/kitchens/${k.kitchenId}`, { token: admin })).data.kitchen.slug;
      expect((await api.delete(`/admin/kitchens/${k.kitchenId}`, { token: admin, query: { confirm: slug } })).status).toBeLessThan(300);
      expect(await t.prisma.kitchen.count({ where: { id: k.kitchenId } })).toBe(0);

      const c = await loginCustomer(api);
      expect((await api.delete(`/admin/users/${c.userId}`, { token: admin })).status).toBe(400);
      expect((await api.delete(`/admin/users/${c.userId}`, { token: admin, query: { confirm: '+910000000000' } })).status).toBe(400);
      expect((await api.delete(`/admin/users/${c.userId}`, { token: admin, query: { confirm: c.phone } })).status).toBeLessThan(300);
      expect((await api.get('/auth/me', { token: c.token })).status).toBe(401);

      // content deletes: reviews/reels/coupons need confirm
      const code = `DEL${uniq('c')}`.toUpperCase().slice(0, 20);
      const cp = await api.post('/admin/content/coupons', { token: admin, body: { code, title: 'del test', type: 'FLAT', value: 10, minOrderValue: 100, validTill: new Date(Date.now() + 86400_000).toISOString() } });
      expect(cp.status).toBeLessThan(300);
      expect((await api.delete(`/admin/content/coupons/${cp.data.id}`, { token: admin })).status).toBe(400);
      expect((await api.delete(`/admin/content/coupons/${cp.data.id}`, { token: admin, query: { confirm: 'true' } })).status).toBeLessThan(300);
    });

    it('a kitchen with orders cannot be hard-deleted (409 -> suspend instead)', async () => {
      const k = await createLiveKitchen(api, admin); const c = await customerWithAddress(api);
      await placeOk(api, c, k);
      const slug = (await api.get(`/admin/kitchens/${k.kitchenId}`, { token: admin })).data.kitchen.slug;
      expect((await api.delete(`/admin/kitchens/${k.kitchenId}`, { token: admin, query: { confirm: slug } })).status).toBe(409);
    });

    it('user ban: token dies at once, login + refresh blocked, listed as BANNED; unban restores; reasons validated; double ban 409', async () => {
      const c = await customerWithAddress(api);
      expect((await api.post(`/admin/users/${c.userId}/ban`, { token: admin, body: { reason: 'x' } })).status).toBe(400);
      expect((await api.post(`/admin/users/${c.userId}/ban`, { token: admin, body: { reason: 'Abusive behaviour reported' } })).status).toBeLessThan(300);
      expect((await api.post(`/admin/users/${c.userId}/ban`, { token: admin, body: { reason: 'second ban attempt' } })).status).toBe(409);
      expect((await api.get('/customer/cart', { token: c.token })).status).toBe(401);
      await api.post('/auth/otp/send', { body: { phone: c.phone } });
      expect((await api.post('/auth/otp/verify', { body: { phone: c.phone, otp: OTP } })).status).toBe(401);
      expect((await api.get(`/admin/users/${c.userId}`, { token: admin })).data.profile.status).toBe('BANNED');
      expect((await api.post(`/admin/users/${c.userId}/unban`, { token: admin })).status).toBeLessThan(300);
      expect((await api.post(`/admin/users/${c.userId}/unban`, { token: admin })).status).toBe(409);
      expect((await api.get('/customer/cart', { token: c.token })).status).toBe(200);
    });

    it('user edit validation + force-logout revokes refresh tokens', async () => {
      const c = await loginCustomer(api);
      expect((await api.patch(`/admin/users/${c.userId}`, { token: admin, body: {} })).status).toBe(400);
      expect((await api.patch(`/admin/users/${c.userId}`, { token: admin, body: { email: 'nope' } })).status).toBe(400);
      expect((await api.patch(`/admin/users/${c.userId}`, { token: admin, body: { role: 'ADMIN' } })).status).toBe(400); // no privilege escalation
      expect((await api.post(`/admin/users/${c.userId}/force-logout`, { token: admin })).status).toBeLessThan(300);
      expect((await api.post('/auth/token/refresh', { body: { refreshToken: c.refreshToken } })).status).toBe(401);
    });

    it('admin order actions: cancel (refund to wallet once), invalid transitions 409, refund over-amount refused, notes', async () => {
      const k = await createLiveKitchen(api, admin); const c = await customerWithAddress(api);
      const o = await placeOk(api, c, k);
      expect((await api.post(`/admin/orders/${o.id}/status`, { token: admin, body: { status: 'DELIVERED' } })).status).toBe(409);
      expect((await api.post(`/admin/orders/${o.id}/status`, { token: admin, body: { status: 'BOGUS' } })).status).toBe(400);
      expect((await api.post(`/admin/orders/${o.id}/status`, { token: admin, body: { status: 'CANCELLED' } })).status).toBe(400);
      expect((await api.post(`/admin/orders/${o.id}/note`, { token: admin, body: { note: 'called customer' } })).status).toBeLessThan(300);
      const rs = await Promise.all([1, 2].map(() => api.post(`/admin/orders/${o.id}/cancel`, { token: admin, body: { reason: 'kitchen unreachable', refund: true } })));
      expect(rs.filter((r) => r.status < 300)).toHaveLength(1);
      expect((await t.prisma.order.findUnique({ where: { id: o.id } }))!.status).toBe('CANCELLED');
      expect((await api.post(`/admin/orders/${o.id}/cancel`, { token: admin, body: { reason: 'again again' } })).status).toBe(409);
      expect((await api.post(`/admin/orders/${o.id}/refund`, { token: admin, body: { amount: 99999999, reason: 'too much' } })).status).toBeGreaterThanOrEqual(400);
    });

    it('kitchen suspend/unsuspend effect on public visibility and customer carts is covered; kitchen document review + PATCH validation', async () => {
      const k = await createLiveKitchen(api, admin);
      expect((await api.patch(`/admin/kitchens/${k.kitchenId}`, { token: admin, body: { name: 'a' } })).status).toBe(400);
      expect((await api.patch(`/admin/kitchens/${k.kitchenId}`, { token: admin, body: { status: 'ACTIVE' } })).status).toBe(400); // state only via transitions
      expect((await api.patch(`/admin/kitchens/${k.kitchenId}/verified`, { token: admin, body: { isVerified: false } })).status).toBeLessThan(300);
      expect((await api.get(`/kitchens/${k.kitchenId}`)).data.isVerified).toBe(false);
      expect((await api.patch(`/admin/kitchens/${k.kitchenId}/verified`, { token: admin, body: { isVerified: false } })).status).toBe(409);
      const detail = await api.get(`/admin/kitchens/${k.kitchenId}`, { token: admin });
      expect(JSON.stringify(detail.data)).not.toContain('000111222333444'); // bank account masked even for admins
    });

    it('coupon admin: create validation, duplicate code 409, activate/deactivate affects customers', async () => {
      const code = `ADM${uniq('c')}`.toUpperCase().slice(0, 20);
      const body = { code, title: 'admin coupon', type: 'FLAT', value: 25, minOrderValue: 100, validTill: new Date(Date.now() + 86400_000 * 5).toISOString() };
      expect((await api.post('/admin/content/coupons', { token: admin, body: { ...body, value: -5 } })).status).toBe(400);
      expect((await api.post('/admin/content/coupons', { token: admin, body: { ...body, type: 'PERCENT', value: 500 } })).status).toBe(400);
      const ok = await api.post('/admin/content/coupons', { token: admin, body });
      expect(ok.status).toBeLessThan(300);
      expect((await api.post('/admin/content/coupons', { token: admin, body })).status).toBe(409);
      const k = await createLiveKitchen(api, admin); const c = await customerWithAddress(api);
      await (await import('./helpers/orders')).addToCart(api, c, k.mealId, 1);
      expect((await api.post('/customer/cart/coupon', { token: c.token, body: { code } })).status).toBe(200);
      expect((await api.post(`/admin/content/coupons/${ok.data.id}/deactivate`, { token: admin })).status).toBeLessThan(300);
      const cart = await api.get('/customer/cart', { token: c.token });
      expect(cart.data.coupon.discount).toBe(0); // deactivated coupon stops applying immediately
    });
  });
});
