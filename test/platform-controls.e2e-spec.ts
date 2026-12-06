import { bootApp, TestApp } from './helpers/app';
import { Api } from './helpers/client';
import { adminToken, createLiveKitchen, customerWithAddress, KitchenFixture } from './helpers/fixtures';
import { placeOk, walkToDelivered } from './helpers/orders';
import { compareVersions } from '../src/modules/platform/app-status/app-status.service';
import { commissionBaseToNet } from '../src/common/utils/commission';
import { markdownToSections } from '../src/modules/platform/legal/legal.service';
import { toCsv } from '../src/modules/admin/common/csv';

const AVAIL = {
  maintenance: { enabled: false, message: 'Back soon', endsAt: null },
  android: { minVersion: null, latestVersion: null, updateMode: 'SOFT', storeUrl: null },
  ios: { minVersion: null, latestVersion: null, updateMode: 'SOFT', storeUrl: null },
};

describe('platform controls', () => {
  let t: TestApp; let api: Api; let admin: string; let k: KitchenFixture;
  const putAvail = (body: any) => api.put('/admin/platform/app-availability', { token: admin, body });
  const setCommission = (v: number | null) => api.patch('/admin/content/config', { token: admin, body: { values: { 'pricing.partnerCommissionPercent': v } } });

  beforeAll(async () => {
    t = await bootApp(); api = new Api(t); admin = await adminToken(api);
    k = await createLiveKitchen(api, admin);
  });
  afterAll(async () => {
    await putAvail(AVAIL);
    await setCommission(null);
    await t.close();
  });

  describe('app availability + maintenance', () => {
    it('public /config/app-status is open, cacheable and leaks nothing admin-only', async () => {
      await putAvail(AVAIL);
      const r = await api.get('/config/app-status');
      expect(r.status).toBe(200);
      expect(r.headers['cache-control']).toMatch(/max-age=\d+/);
      expect(Object.keys(r.data).sort()).toEqual(['maintenance', 'platforms', 'serverTime']);
      expect(r.data.maintenance.active).toBe(false);
      expect(JSON.stringify(r.data)).not.toMatch(/updatedAt|admin|audit/i);
    });

    it('validates input: min above latest, non-https store, past end, unknown keys', async () => {
      const bad = (over: any) => putAvail({ ...AVAIL, ...over });
      expect((await bad({ android: { ...AVAIL.android, minVersion: '2.0.0', latestVersion: '1.0.0', storeUrl: 'https://play.google.com/x' } })).status).toBe(400);
      expect((await bad({ ios: { ...AVAIL.ios, minVersion: '1.0.0', storeUrl: 'http://insecure.example' } })).status).toBe(400);
      expect((await bad({ ios: { ...AVAIL.ios, minVersion: '1.0.0', storeUrl: null } })).status).toBe(400); // version without a store link
      expect((await bad({ android: { ...AVAIL.android, minVersion: 'abc' } })).status).toBe(400);
      expect((await bad({ maintenance: { enabled: true, message: 'x', endsAt: '2020-01-01T00:00:00Z' } })).status).toBe(400);
      expect((await bad({ maintenance: { enabled: true, message: '   ', endsAt: null } })).status).toBe(400);
      expect((await bad({ surprise: 1 })).status).toBe(400);
      expect((await api.put('/admin/platform/app-availability', { body: AVAIL })).status).toBe(401);
    });

    it('stores per-platform versions and serves them publicly', async () => {
      const ok = await putAvail({
        ...AVAIL,
        android: { minVersion: '1.2.0', latestVersion: '1.4.0', updateMode: 'FORCE', storeUrl: 'https://play.google.com/store/apps/details?id=x' },
      });
      expect(ok.status).toBe(200);
      const r = await api.get('/config/app-status');
      expect(r.data.platforms.android).toMatchObject({ minVersion: '1.2.0', latestVersion: '1.4.0', updateMode: 'FORCE' });
      expect(r.data.platforms.ios.minVersion).toBeNull();
      await putAvail(AVAIL);
    });

    it('maintenance: writes get 503 MAINTENANCE; reads, token refresh, admin and health stay up; off again restores writes', async () => {
      const c = await customerWithAddress(api);
      const on = await putAvail({ ...AVAIL, maintenance: { enabled: true, message: 'Planned upgrade', endsAt: null } });
      expect(on.status).toBe(200);
      try {
        const pub = await api.get('/config/app-status');
        expect(pub.data.maintenance).toMatchObject({ active: true, message: 'Planned upgrade' });

        const write = await api.post('/customer/cart/items', { token: c.token, body: { mealId: k.mealId, quantity: 1 } });
        expect(write.status).toBe(503);
        expect(write.body).toMatchObject({ code: 'MAINTENANCE', message: 'Planned upgrade' });
        expect((await api.post('/partner/menu', { token: k.token, body: {} })).status).toBe(503);
        expect((await api.post('/auth/otp/send', { body: { phone: '+919999900001' } })).status).toBe(503);

        expect((await api.get('/customer/cart', { token: c.token })).status).toBe(200);
        expect((await api.get('/health')).status).toBe(200);
        expect((await api.get('/admin/dashboard/ping', { token: admin })).status).toBe(200);
        const refresh = await api.post('/auth/token/refresh', { body: { refreshToken: c.refreshToken } });
        expect(refresh.status).not.toBe(503);
        expect((await putAvail(AVAIL)).status).toBe(200); // admin writes still work in maintenance
      } finally {
        await putAvail(AVAIL);
      }
      const after = await api.post('/customer/cart/items', { token: c.token, body: { mealId: k.mealId, quantity: 1 } });
      expect(after.status).toBeLessThan(300);
    });

    it('a scheduled end in the past switches maintenance off by itself', async () => {
      await t.prisma.appConfig.upsert({
        where: { key: 'platform.appStatus' },
        create: { key: 'platform.appStatus', value: { ...AVAIL, maintenance: { enabled: true, message: 'old', endsAt: '2020-01-01T00:00:00.000Z' } } },
        update: { value: { ...AVAIL, maintenance: { enabled: true, message: 'old', endsAt: '2020-01-01T00:00:00.000Z' } } },
      });
      // service cache is 15s: save through the API afterwards to reset, here read via a fresh boot-independent path
      const svc: any = t.app.get(require('../src/modules/platform/app-status/app-status.service').AppStatusService);
      svc.invalidate();
      expect((await api.get('/config/app-status')).data.maintenance.active).toBe(false);
      await putAvail(AVAIL);
    });

    it('compareVersions orders dotted versions numerically', () => {
      expect(compareVersions('1.10.0', '1.9.9')).toBe(1);
      expect(compareVersions('1.2', '1.2.0')).toBe(0);
      expect(compareVersions('0.9.9', '1.0.0')).toBe(-1);
    });
  });

  describe('platform commission', () => {
    it('math with changed values (floored, bounded)', () => {
      expect(commissionBaseToNet(1000, 10)).toBe(900);
      expect(commissionBaseToNet(1000, 12.5)).toBe(875);
      expect(commissionBaseToNet(333, 10)).toBe(299); // floor(299.7)
      expect(commissionBaseToNet(1000, 0)).toBe(1000);
      expect(commissionBaseToNet(1000, 50)).toBe(500);
    });

    it('config edit is validated (0-50), audited and shown in /config/pricing', async () => {
      expect((await setCommission(51)).status).toBe(400);
      expect((await setCommission(-1)).status).toBe(400);
      expect((await setCommission(12.345)).status).toBe(400);
      const ok = await setCommission(12);
      expect(ok.status).toBe(200);
      expect((await api.get('/config/pricing')).data.partnerCommissionPercent).toBe(12);
      const log = await api.get('/admin/audit-log', { token: admin, query: { action: 'config.update', limit: 5 } });
      expect(log.status).toBe(200);
      expect(log.data.items.length).toBeGreaterThan(0);
      await setCommission(null);
      expect((await api.get('/config/pricing')).data.partnerCommissionPercent).toBe(10);
    });

    it('orders freeze the commission at creation; later changes do not touch old orders or payouts', async () => {
      const c = await customerWithAddress(api);
      await setCommission(10);
      const o1 = await placeOk(api, c, k, { quantity: 2 }); // 500
      await setCommission(20);
      const o2 = await placeOk(api, c, k, { quantity: 2 }); // 500
      const rows = await t.prisma.order.findMany({ where: { id: { in: [o1.id, o2.id] } }, select: { id: true, commissionPercent: true } });
      const pct = Object.fromEntries(rows.map((r) => [r.id, Number(r.commissionPercent)]));
      expect(pct[o1.id]).toBe(10);
      expect(pct[o2.id]).toBe(20);

      const before = await api.get('/partner/payouts/summary', { token: k.token }).catch(() => null);
      await walkToDelivered(api, k, o1.id, admin);
      await walkToDelivered(api, k, o2.id, admin);
      const sumA = await api.get('/admin/payments/summary', { token: admin });
      expect(sumA.status).toBe(200);
      // o1 at 10% -> 450, o2 at 20% -> 400 : kitchen net for these two = 850 at least (other fixtures may add more)
      const net = await t.prisma.$queryRaw<{ net: number }[]>`
        SELECT SUM(FLOOR(GREATEST("itemsTotal" - "discount",0) * (100 - "commissionPercent") / 100))::int AS net
        FROM "orders" WHERE "id" IN (${o1.id}, ${o2.id})`;
      expect(net[0].net).toBe(850);
      // changing again must not move the snapshots
      await setCommission(5);
      const again = await t.prisma.order.findMany({ where: { id: { in: [o1.id, o2.id] } }, select: { commissionPercent: true } });
      expect(again.map((r) => Number(r.commissionPercent)).sort()).toEqual([10, 20]);
      void before;
      await setCommission(null);
    });

    it('per-kitchen override beats the platform value for new orders only; null clears it; bounded', async () => {
      const c = await customerWithAddress(api);
      expect((await api.patch(`/admin/kitchens/${k.kitchenId}/commission`, { token: admin, body: { percent: 60 } })).status).toBe(400);
      expect((await api.patch(`/admin/kitchens/${k.kitchenId}/commission`, { token: admin, body: { percent: 'abc' } })).status).toBe(400);
      expect((await api.patch(`/admin/kitchens/${k.kitchenId}/commission`, { body: { percent: 5 } })).status).toBe(401);
      const set = await api.patch(`/admin/kitchens/${k.kitchenId}/commission`, { token: admin, body: { percent: 7.5 } });
      expect(set.status).toBe(200);
      expect(set.data).toMatchObject({ commissionPercentOverride: 7.5, effectivePercent: 7.5 });
      const o = await placeOk(api, c, k);
      expect(Number((await t.prisma.order.findUnique({ where: { id: o.id } }))!.commissionPercent)).toBe(7.5);
      const detail = await api.get(`/admin/kitchens/${k.kitchenId}`, { token: admin });
      expect(detail.data.kitchen.commissionPercentOverride).toBe(7.5);
      const clear = await api.patch(`/admin/kitchens/${k.kitchenId}/commission`, { token: admin, body: { percent: null } });
      expect(clear.data).toMatchObject({ commissionPercentOverride: null, effectivePercent: 10 });
      const o2 = await placeOk(api, c, k);
      expect(Number((await t.prisma.order.findUnique({ where: { id: o2.id } }))!.commissionPercent)).toBe(10);
      expect(Number((await t.prisma.order.findUnique({ where: { id: o.id } }))!.commissionPercent)).toBe(7.5);
    });
  });

  describe('admin order actions', () => {
    it('cancel requires a reason, is atomic (409 on second call) and notifies the kitchen; refund MANUAL records an owed entry', async () => {
      const c = await customerWithAddress(api);
      const o = await placeOk(api, c, k, { paymentMethod: 'COD' });
      expect((await api.post(`/admin/orders/${o.id}/cancel`, { token: admin, body: {} })).status).toBe(400);
      const [a, b] = await Promise.all([
        api.post(`/admin/orders/${o.id}/cancel`, { token: admin, body: { reason: 'Kitchen closed' } }),
        api.post(`/admin/orders/${o.id}/cancel`, { token: admin, body: { reason: 'Kitchen closed' } }),
      ]);
      expect([a.status, b.status].filter((s) => s < 300)).toHaveLength(1);
      expect([a.status, b.status]).toContain(409);
      const n = await t.prisma.notification.count({ where: { accountId: k.accountId, title: 'Order cancelled by FreshBhoj' } });
      expect(n).toBe(1);

      // refund-owed on a paid (UPI-style) order: make one PAID and refund manually, twice over the limit
      const o2 = await placeOk(api, c, k, { paymentMethod: 'COD' });
      await t.prisma.order.update({ where: { id: o2.id }, data: { paymentStatus: 'PAID', paymentMethod: 'UPI' } });
      const bad = await api.post(`/admin/orders/${o2.id}/refund`, { token: admin, body: { amount: 100, reason: '' , to: 'MANUAL' } });
      expect(bad.status).toBe(400);
      const r1 = await api.post(`/admin/orders/${o2.id}/refund`, { token: admin, body: { amount: 100, reason: 'Wrong item', to: 'MANUAL', idempotencyKey: 'k1' } });
      expect(r1.status).toBeLessThan(300);
      expect(r1.data).toMatchObject({ to: 'MANUAL', amount: 100 });
      const replay = await api.post(`/admin/orders/${o2.id}/refund`, { token: admin, body: { amount: 100, reason: 'Wrong item', to: 'MANUAL', idempotencyKey: 'k1' } });
      expect(replay.data.replay).toBe(true);
      const over = await api.post(`/admin/orders/${o2.id}/refund`, { token: admin, body: { amount: o2.totalAmount, reason: 'too much', to: 'MANUAL' } });
      expect(over.status).toBe(409);
      const d = await api.get(`/admin/orders/${o2.id}`, { token: admin });
      expect(d.data.payment.refundOwedAmount).toBe(100);
      expect(d.data.payment.refundableAmount).toBe(o2.totalAmount - 100);
      expect(d.data.refunds).toHaveLength(1);
    });
  });

  describe('legal editor', () => {
    const key = 'refund';
    afterAll(async () => { await api.delete(`/admin/legal/${key}`, { token: admin, query: { confirm: 'true' } }); });

    it('public endpoint serves static text (including refund) until edited, then the admin text, safely', async () => {
      await api.delete(`/admin/legal/${key}`, { token: admin, query: { confirm: 'true' } });
      const stat = await api.get(`/legal/${key}`);
      expect(stat.status).toBe(200);
      expect(stat.data).toMatchObject({ key, edited: false });
      expect(stat.data.sections.length).toBeGreaterThan(2);
      expect((await api.get('/legal/nope')).status).toBe(404);
      const list = await api.get('/legal');
      expect(list.data.map((d: any) => d.key).sort()).toEqual(['content', 'privacy', 'refund', 'terms']);

      const body = '## Our promise\n\nWe refund **fast**. <script>alert(1)</script>\n\n## Details\n\n- one\n- two';
      expect((await api.put(`/admin/legal/${key}`, { body: { title: 'Refunds', body } })).status).toBe(401);
      expect((await api.put(`/admin/legal/${key}`, { token: admin, body: { title: '', body } })).status).toBe(400);
      expect((await api.put('/admin/legal/unknown', { token: admin, body: { title: 'x', body } })).status).toBe(404);
      const saved = await api.put(`/admin/legal/${key}`, { token: admin, body: { title: 'Refunds v1', body, expectedVersion: 0 } });
      expect(saved.status).toBe(200);
      expect(saved.data).toMatchObject({ version: 1, edited: true, title: 'Refunds v1' });

      const pub = await api.get(`/legal/${key}`);
      expect(pub.data).toMatchObject({ edited: true, title: 'Refunds v1', markdown: body });
      expect(pub.data.sections.map((s: any) => s.heading)).toEqual(['Our promise', 'Details']);
      expect(pub.data.sections[0].body).toContain('We refund fast.'); // inline markdown stripped for plain-text clients
    });

    it('keeps history, supports restore, rejects stale saves with 409, caps history at 20, and reset needs confirm', async () => {
      const stale = await api.put(`/admin/legal/${key}`, { token: admin, body: { title: 'Stale', body: 'x', expectedVersion: 0 } });
      expect(stale.status).toBe(409);
      const v2 = await api.put(`/admin/legal/${key}`, { token: admin, body: { title: 'Refunds v2', body: '## Two\n\nsecond', expectedVersion: 1 } });
      expect(v2.data.version).toBe(2);
      expect(v2.data.revisions.map((r: any) => r.version)).toEqual([2, 1]);
      const rev1 = v2.data.revisions.find((r: any) => r.version === 1);
      const full = await api.get(`/admin/legal/${key}/revisions/${rev1.id}`, { token: admin });
      expect(full.data.title).toBe('Refunds v1');
      const restored = await api.post(`/admin/legal/${key}/revisions/${rev1.id}/restore`, { token: admin });
      expect(restored.data).toMatchObject({ version: 3, title: 'Refunds v1' });
      for (let i = 0; i < 22; i++) await api.put(`/admin/legal/${key}`, { token: admin, body: { title: `T${i}`, body: `## H\n\nbody ${i}` } });
      const cur = await api.get(`/admin/legal/${key}`, { token: admin });
      expect(cur.data.revisions).toHaveLength(20);
      expect((await api.delete(`/admin/legal/${key}`, { token: admin })).status).toBe(400);
      expect((await api.delete(`/admin/legal/${key}`, { token: admin, query: { confirm: 'true' } })).status).toBe(200);
      expect((await api.get(`/legal/${key}`)).data.edited).toBe(false);
      const log = await api.get('/admin/audit-log', { token: admin, query: { action: 'legal.update', limit: 3 } });
      expect(log.data.items.length).toBeGreaterThan(0);
    });

    it('markdownToSections splits on ## and keeps a lead-in', () => {
      const s = markdownToSections('Intro text\n\n## A\n\nbody a\n\n### B\n\nbody b', 'Doc');
      expect(s.map((x) => x.heading)).toEqual(['Doc', 'A', 'B']);
    });
  });

  describe('reports', () => {
    it('summary + every report type return data; city filter narrows; CSV is capped, escaped and injection-safe', async () => {
      const c = await customerWithAddress(api);
      const o = await placeOk(api, c, k);
      await walkToDelivered(api, k, o.id, admin);
      const q = { from: '2020-01-01', to: '2030-01-01' };
      const bad = await api.get('/admin/reports/summary', { token: admin, query: { from: '2020-01-01', to: '2030-01-01' } });
      expect(bad.status).toBe(400); // > 366 days
      const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10); // IST day
      const sum = await api.get('/admin/reports/summary', { token: admin, query: { from: today, to: today } });
      expect(sum.status).toBe(200);
      expect(sum.data.sales.orders).toBeGreaterThan(0);
      expect(sum.data.commission.deliveredOrders).toBeGreaterThan(0);
      for (const type of ['sales', 'orders-by-status', 'commission', 'refunds', 'payouts', 'signups', 'top-kitchens', 'top-dishes']) {
        const r = await api.get(`/admin/reports/${type}`, { token: admin, query: { from: today, to: today } });
        expect(r.status).toBe(200);
        expect(r.data).toMatchObject({ type, items: expect.any(Array), meta: expect.objectContaining({ page: 1 }) });
        const csv = await api.get(`/admin/reports/${type}`, { token: admin, query: { from: today, to: today, format: 'csv' } });
        expect(csv.status).toBe(200);
        expect(csv.headers['content-type']).toMatch(/text\/csv/);
      }
      const nowhere = await api.get('/admin/reports/top-kitchens', { token: admin, query: { from: today, to: today, city: 'Atlantis' } });
      expect(nowhere.data.items).toHaveLength(0);
      expect((await api.get('/admin/reports/bogus', { token: admin })).status).toBe(404);
      expect((await api.get('/admin/reports/sales', { query: q })).status).toBe(401);
      expect((await api.get('/admin/reports/sales', { token: admin, query: { from: today, to: '2020-01-01' } })).status).toBe(400);
      expect((await api.get('/admin/reports/cities', { token: admin })).data.items).toContain('Jaipur');
    });

    it('csv cells starting with = + - @ are neutralised', () => {
      const out = toCsv([{ a: '=HYPERLINK("x")', b: '@SUM(1)' }], [{ header: 'A', value: (r) => r.a }, { header: 'B', value: (r) => r.b }]);
      expect(out).toContain(`"'=HYPERLINK(""x"")"`);
      expect(out).toContain(`'@SUM(1)`);
    });
  });
});
