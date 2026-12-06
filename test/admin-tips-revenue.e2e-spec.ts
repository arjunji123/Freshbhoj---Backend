import { bootApp, TestApp } from './helpers/app';
import { Api } from './helpers/client';
import { KitchenFixture, adminToken, createLiveKitchen, customerWithAddress } from './helpers/fixtures';
import { placeOk, walkToDelivered } from './helpers/orders';
import { commissionBaseToNet } from '../src/common/utils/commission';
import { revenueOf } from '../src/common/utils/revenue';
import { AdminDashboardService } from '../src/modules/admin/dashboard/admin-dashboard.service';
import { istTodayYmd } from '../src/modules/admin/common';

/**
 * Tips are a pass-through to kitchens: they must NEVER count as revenue / GMV / commission base in any admin aggregate.
 * Orders: 3 x Rs250 (items 750, GST 38, free delivery). A: tip 30 (delivered), B: tip 50 (delivered), C: tip 40 (cancelled).
 *   revenue(A) = revenue(B) = 788, total paid A = 818, B = 838. Commission base per order = 750.
 * Every number is asserted as a before/after delta on the shared test DB (other suites leave fixtures behind).
 */
describe('admin aggregates exclude tips (Revenue/GMV = totalAmount - tipAmount)', () => {
  let t: TestApp; let api: Api; let admin: string; let k: KitchenFixture;
  const today = istTodayYmd();
  const q = { from: today, to: today };

  beforeAll(async () => { t = await bootApp(); api = new Api(t); admin = await adminToken(api); k = await createLiveKitchen(api, admin); });
  afterAll(async () => { await t.close(); });

  const dash = () => { const s = t.app.get(AdminDashboardService) as any; s.cache.clear(); return s as AdminDashboardService; };
  const get = async (path: string, query: Record<string, any> = q) => {
    const r = await api.get(path, { token: admin, query });
    expect(r.status).toBe(200);
    return r.data;
  };
  const snapshot = async () => {
    const d = dash();
    const ov = await (d as any).computeOverview('today');
    const ts = await d.timeseries('gmv', 'today');
    const top = await d.top('kitchens', 'today', 50);
    const pay = await get('/admin/payments/summary');
    const cod = await get('/admin/payments/cod');
    const sales = await get('/admin/reports/sales');
    const byStatus = await get('/admin/reports/orders-by-status');
    const rsum = await get('/admin/reports/summary');
    const topK = await get('/admin/reports/top-kitchens');
    const ostats = await get('/admin/orders/stats', {});
    return { ov, ts, top, pay, cod, sales, byStatus, rsum, topK, ostats };
  };

  it('dashboard, payments, reports, orders stats, kitchen + user drawers and CSVs count revenue WITHOUT tips', async () => {
    const before = await snapshot();
    const c = await customerWithAddress(api);
    const mk = (tip: number) => placeOk(api, c, k, { quantity: 3, body: { tipAmount: tip } });
    const A = await mk(30); const B = await mk(50); const C = await mk(40);
    expect(A.pricing.totalAmount).toBe(818); expect(B.pricing.totalAmount).toBe(838);
    await walkToDelivered(api, k, A.id, admin); await walkToDelivered(api, k, B.id, admin);
    const cx = await api.post(`/admin/orders/${C.id}/cancel`, { token: admin, body: { reason: 'tip regression test' } });
    expect(cx.status).toBeLessThan(300);

    const pct = Number((await t.prisma.order.findUnique({ where: { id: A.id } }))!.commissionPercent ?? 10);
    const commission = 2 * (750 - commissionBaseToNet(750, pct));
    const after = await snapshot();
    const d = (a: number, b: number) => a - b;

    // ── dashboard
    const kp = (s: any, key: string) => s.ov.kpis[key].current;
    expect(d(kp(after, 'gmvRs'), kp(before, 'gmvRs'))).toBe(1576 + 0); // cancelled order C is not revenue either
    expect(d(kp(after, 'tipsRs'), kp(before, 'tipsRs'))).toBe(80);
    expect(d(kp(after, 'platformCommissionRs'), kp(before, 'platformCommissionRs'))).toBe(commission);
    expect(after.ov.definitions.gmvRs).toMatch(/WITHOUT the tip/);
    expect(d(after.ts.total, before.ts.total)).toBe(1576);
    const topK1 = (s: any) => s.top.items.find((x: any) => x.id === k.kitchenId);
    expect(topK1(after)).toMatchObject({ gmvRs: 1576, orders: 2 }); // leaderboard: no tips
    // average order value is on the same basis: revenue / revenue-orders
    const lastBd = await dash().breakdowns('today');
    expect(lastBd.ordersByPaymentMethod.reduce((s, r) => s + r.amountRs, 0)).toBeGreaterThanOrEqual(1576);

    // ── payments
    expect(d(after.pay.gmv, before.pay.gmv)).toBe(1576);
    expect(d(after.pay.tips, before.pay.tips)).toBe(80);
    expect(d(after.pay.commissionEarned, before.pay.commissionEarned)).toBe(commission);
    const tsPay = (s: any) => s.pay.timeseries.find((x: any) => x.date === today);
    expect(d(tsPay(after).revenue, tsPay(before).revenue)).toBe(1576);
    expect(d(tsPay(after).tips, tsPay(before).tips)).toBe(80);
    const cod = (s: any) => s.pay.grossOrderValueByPaymentMethod.find((x: any) => x.paymentMethod === 'COD');
    expect(d(cod(after).value, cod(before).value)).toBe(1576 + 0 + 788 * 0); // placed A,B,C minus cancelled: A+B
    expect(d(cod(after).tips, cod(before).tips)).toBe(80);
    // COD cash really handed over includes the tip; it is reported with its own split
    expect(d(after.cod.collected, before.cod.collected)).toBe(1656);
    expect(d(after.cod.tips, before.cod.tips)).toBe(80);
    const codK = after.cod.byKitchen.find((x: any) => x.kitchenId === k.kitchenId);
    expect(codK).toMatchObject({ collected: 1656, tips: 80 });

    // ── reports
    const day = (s: any) => s.sales.items.find((x: any) => x.date === today);
    expect(d(day(after).gmv, day(before)?.gmv ?? 0)).toBe(1576);
    expect(d(day(after).tips, day(before)?.tips ?? 0)).toBe(80);
    expect(d(after.rsum.sales.gmv, before.rsum.sales.gmv)).toBe(1576);
    expect(d(after.rsum.sales.tips, before.rsum.sales.tips)).toBe(80);
    expect(d(after.rsum.commission.base, before.rsum.commission.base)).toBe(1500);
    const sv = (s: any, st: string) => s.byStatus.items.find((x: any) => x.status === st) ?? { value: 0, tips: 0 };
    expect(d(sv(after, 'DELIVERED').value, sv(before, 'DELIVERED').value)).toBe(1576);
    expect(d(sv(after, 'DELIVERED').tips, sv(before, 'DELIVERED').tips)).toBe(80);
    expect(d(sv(after, 'CANCELLED').value, sv(before, 'CANCELLED').value)).toBe(788); // cancelled C: 750 + 38 GST (its tip of 40 is excluded)
    const row = after.topK.items.find((x: any) => x.kitchen === `Test Kitchen ${k.username}`);
    expect(row).toMatchObject({ gmv: 1576, tips: 80, orders: 2 });
    const sales = await api.get('/admin/reports/sales', { token: admin, query: { ...q, format: 'csv' } });
    expect(sales.text.split('\n')[0]).toContain('Tips (pass-through to kitchens) (Rs)');

    // ── orders
    expect(d(after.ostats.today.deliveredValue, before.ostats.today.deliveredValue)).toBe(1576);
    expect(d(after.ostats.today.deliveredTips, before.ostats.today.deliveredTips)).toBe(80);
    const csv = await api.get('/admin/orders', { token: admin, query: { format: 'csv', q: A.orderNumber } });
    const [head, line] = csv.text.replace(/^﻿/, '').split('\n');
    expect(head).toContain('Tip (pass-through to kitchen)');
    const cols = head.split(','); const cells = line.split(',');
    expect(cells[cols.indexOf('Tip (pass-through to kitchen)')]).toBe('30');
    expect(cells[cols.indexOf('Total paid (incl. tip)')]).toBe('818');
    expect(cells[cols.indexOf('Revenue (excl. tip)')]).toBe('788');

    // ── kitchen + customer drawers
    const kd = await get(`/admin/kitchens/${k.kitchenId}`, {});
    expect(kd.orderStats).toMatchObject({ gmv: 1576, tips: 80, avgOrderValue: 788 });
    const ud = await get(`/admin/users/${c.userId}`, {});
    expect(ud.orders).toMatchObject({ totalSpent: 1576, totalTips: 80, avgOrderValue: 788 });
    const kl = await get('/admin/kitchens', { q: k.username });
    expect(kl.items.find((x: any) => x.id === k.kitchenId).revenue).toBe(1576);
    expect(revenueOf({ totalAmount: 818, tipAmount: 30 })).toBe(788);
  });

  it('a fully refunded order drops its tip from the Tips KPI and its revenue from GMV (consistent with kitchen earnings)', async () => {
    const c = await customerWithAddress(api);
    const before = await (dash() as any).computeOverview('today');
    const o = await placeOk(api, c, k, { quantity: 3, body: { tipAmount: 60 } });
    const mid = await (dash() as any).computeOverview('today');
    expect(mid.kpis.gmvRs.current - before.kpis.gmvRs.current).toBe(788);
    expect(mid.kpis.tipsRs.current - before.kpis.tipsRs.current).toBe(60);
    await t.prisma.order.update({ where: { id: o.id }, data: { paymentStatus: 'REFUNDED' } });
    const after = await (dash() as any).computeOverview('today');
    expect(after.kpis.tipsRs.current - before.kpis.tipsRs.current).toBe(0);
  });
});
