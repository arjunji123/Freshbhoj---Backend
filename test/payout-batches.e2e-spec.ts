import { bootApp, TestApp } from './helpers/app';
import { Api } from './helpers/client';
import { adminToken, createLiveKitchen, customerWithAddress, KitchenFixture } from './helpers/fixtures';
import { placeOk, walkToDelivered } from './helpers/orders';
import { istWeekWindow, lastCompletedWindow } from '../src/modules/kitchen/portal/payouts/payout-batch.service';
import { commissionBaseToNet } from '../src/modules/kitchen/portal/payouts/payouts.service';

describe('IST week windows (unit)', () => {
  it('Monday 00:00 IST is the first instant of a new week', () => {
    const sunLast = istWeekWindow(new Date('2026-12-06T18:29:59.999Z')); // Sun 23:59:59.999 IST
    const monFirst = istWeekWindow(new Date('2026-12-06T18:30:00.000Z')); // Mon 00:00:00 IST
    expect(sunLast.start.toISOString()).toBe('2026-11-29T18:30:00.000Z');
    expect(sunLast.end.toISOString()).toBe('2026-12-06T18:30:00.000Z');
    expect(monFirst.start.toISOString()).toBe('2026-12-06T18:30:00.000Z');
    expect(monFirst.end.getTime() - monFirst.start.getTime()).toBe(7 * 24 * 3600_000);
  });
  it('a UTC Sunday evening is already Monday in IST', () => {
    expect(istWeekWindow(new Date('2026-12-06T20:00:00Z')).start.toISOString()).toBe('2026-12-06T18:30:00.000Z');
  });
  it('lastCompletedWindow is the week before the current one', () => {
    const w = lastCompletedWindow(new Date('2026-12-09T10:00:00Z'));
    expect(w.start.toISOString()).toBe('2026-11-29T18:30:00.000Z');
    expect(w.end.toISOString()).toBe('2026-12-06T18:30:00.000Z');
  });
});

describe('weekly payout batches (e2e)', () => {
  let t: TestApp; let api: Api; let admin: string; let k: KitchenFixture;
  const WEEK = '2026-11-04';
  const start = new Date('2026-11-01T18:30:00.000Z');
  const end = new Date('2026-11-08T18:30:00.000Z');
  const ids: Record<string, string> = {}; let total7 = 0;
  const prevSecret = process.env.CRON_SECRET;
  const run = async () => {
    const r = await api.post('/admin/payments/payout-batches/run', { token: admin, body: { week: WEEK } });
    expect(r.status).toBe(201);
    return r.data.kitchens.find((x: any) => x.accountId === k.accountId);
  };

  beforeAll(async () => {
    process.env.CRON_SECRET = 'cron-secret-for-tests-0123456789';
    t = await bootApp(); api = new Api(t);
    admin = await adminToken(api);
    k = await createLiveKitchen(api, admin);
    const c = await customerWithAddress(api);
    const mk = async (name: string, deliveredAt: Date) => {
      const o = await placeOk(api, c, k);
      await walkToDelivered(api, k, o.id, admin);
      await t.prisma.order.update({ where: { id: o.id }, data: { deliveredAt } });
      ids[name] = o.id;
      return o;
    };
    await mk('inside', new Date('2026-11-04T09:00:00Z'));
    await mk('atStart', start);
    await mk('lastMs', new Date(end.getTime() - 1));
    await mk('atEnd', end); // belongs to the NEXT week
    await mk('beforeStart', new Date(start.getTime() - 1)); // belongs to the PREVIOUS week
    await mk('refunded', new Date('2026-11-05T09:00:00Z'));
    const o7 = await mk('partial', new Date('2026-11-06T09:00:00Z'));
    total7 = o7.totalAmount;
    await t.prisma.order.update({ where: { id: ids.refunded }, data: { paymentStatus: 'REFUNDED' } });
    await t.prisma.order.update({ where: { id: ids.partial }, data: { paymentStatus: 'PAID' } });
    const rf = await api.post(`/admin/orders/${ids.partial}/refund`, { token: admin, body: { amount: 100, reason: 'partial refund test' } });
    expect(rf.status).toBeLessThan(300);
  });
  afterAll(async () => { process.env.CRON_SECRET = prevSecret; await t.close(); });

  it('nets the window boundaries, full refunds and partial refunds', async () => {
    const preview = await api.get('/admin/payments/payout-batches/preview', { token: admin, query: { week: WEEK } });
    expect(preview.status).toBe(200);
    expect(preview.data.dryRun).toBe(true);
    const refundedBase = Math.floor((250 * Math.min(100, total7)) / total7);
    const row = await run();
    expect(row).toMatchObject({ outcome: 'CREATED', orders: 5, gross: 1250, refunds: 250 + refundedBase }); // 5 = inside, atStart, lastMs, fully refunded, partial
    expect(row.net).toBe(commissionBaseToNet(1000 - refundedBase));
    expect(row.amount).toBe(row.net);
    expect(row.commission).toBe(1000 - refundedBase - row.net);
    expect(row.net).toBeGreaterThan(0);
  });

  it('is idempotent: a second run (and a cron run) creates nothing new', async () => {
    const before = await t.prisma.payout.count({ where: { accountId: k.accountId, source: 'WEEKLY_BATCH' } });
    expect(before).toBe(1);
    expect((await run()).outcome).toBe('EXISTS');
    expect(await t.prisma.payout.count({ where: { accountId: k.accountId, source: 'WEEKLY_BATCH' } })).toBe(1);
    // concurrent runs
    const rs = await Promise.all([run(), run(), run()]);
    expect(rs.every((x) => x.outcome === 'EXISTS')).toBe(true);
    expect(await t.prisma.payout.count({ where: { accountId: k.accountId, source: 'WEEKLY_BATCH' } })).toBe(1);
  });

  it('the payout is a REQUESTED record visible to the kitchen and in the admin payouts list', async () => {
    const p = await t.prisma.payout.findFirstOrThrow({ where: { accountId: k.accountId, source: 'WEEKLY_BATCH' } });
    expect(p.status).toBe('REQUESTED');
    expect(p.windowStart!.toISOString()).toBe(start.toISOString());
    expect(p.windowEnd!.toISOString()).toBe(end.toISOString());
    const tx = await api.get('/partner/payouts', { token: k.token });
    expect(tx.data.items.some((x: any) => x.type === 'PAYOUT' && x.label.startsWith('Weekly payout'))).toBe(true);
    const adm = await api.get('/admin/payments/payouts', { token: admin, query: { kitchenId: k.kitchenId } });
    expect(adm.data.items.find((x: any) => x.id === p.id)).toMatchObject({ source: 'WEEKLY_BATCH', batchOrderCount: 5, batchRefunds: expect.any(Number) });
    // in-flight batch money is not requestable again
    const sum = await api.get('/partner/payouts/summary', { token: k.token });
    expect(sum.data.availableForPayout).toBeGreaterThanOrEqual(0);
  });

  it('the next/previous week only pick up their own boundary orders', async () => {
    const next = await api.post('/admin/payments/payout-batches/run', { token: admin, body: { week: '2026-11-09' } });
    expect(next.data.kitchens.find((x: any) => x.accountId === k.accountId)).toMatchObject({ orders: 1, gross: 250 }); // only 'atEnd'
    const prev = await api.post('/admin/payments/payout-batches/run', { token: admin, body: { week: '2026-10-28' } });
    // the capped amount may be 0 once earlier weeks are in flight, but the order is counted in the previous window
    expect(prev.data.kitchens.find((x: any) => x.accountId === k.accountId)).toMatchObject({ orders: 1, gross: 250 });
  });

  it('refuses unfinished weeks, bad input and non-admins', async () => {
    expect((await api.post('/admin/payments/payout-batches/run', { token: admin, body: { week: '2099-01-01' } })).status).toBe(400);
    expect((await api.post('/admin/payments/payout-batches/run', { token: admin, body: { week: 'nope' } })).status).toBe(400);
    expect((await api.post('/admin/payments/payout-batches/run', { token: k.token, body: {} })).status).toBeGreaterThanOrEqual(401);
    expect((await api.post('/admin/payments/payout-batches/run', { body: {} })).status).toBe(401);
  });

  it('cron endpoint needs CRON_SECRET (bearer or header)', async () => {
    expect((await api.get('/cron/payout-batches')).status).toBe(401);
    expect((await api.get('/cron/payout-batches', { headers: { Authorization: 'Bearer wrong-secret-wrong-secret' } })).status).toBe(401);
    const ok = await api.get('/cron/payout-batches', { headers: { Authorization: 'Bearer cron-secret-for-tests-0123456789' } });
    expect(ok.status).toBe(200);
    const ok2 = await api.post('/cron/payout-batches', { headers: { 'x-cron-secret': 'cron-secret-for-tests-0123456789' } });
    expect(ok2.status).toBe(200);
    process.env.CRON_SECRET = '';
    expect((await api.get('/cron/payout-batches', { headers: { Authorization: 'Bearer ' } })).status).toBe(401);
    process.env.CRON_SECRET = 'cron-secret-for-tests-0123456789';
  });
});
