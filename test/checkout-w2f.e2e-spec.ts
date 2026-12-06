import { bootApp, TestApp } from './helpers/app';
import { Api } from './helpers/client';
import { KitchenFixture, adminToken, createLiveKitchen, customerWithAddress, uniq } from './helpers/fixtures';
import { addToCart, fundWallet, kitchenStatus, placeOk, placeOrder, walkToDelivered } from './helpers/orders';
import { buildPriceBreakdown } from '../src/common/utils/pricing';
import { commissionBaseToNet } from '../src/common/utils/commission';

/**
 * Tip, scheduled orders, kitchen-created coupons, post-order help tickets, tracking.
 * Money math is asserted against the same pricing/commission helpers the server uses and against hand-computed numbers.
 */
describe('checkout extras: tip / scheduled / kitchen coupons / order help / tracking', () => {
  let t: TestApp; let api: Api; let admin: string; let k: KitchenFixture; let k2: KitchenFixture;
  const prevSecret = process.env.CRON_SECRET;
  const prevDemo = process.env.SHOW_DEMO_DATA;

  beforeAll(async () => {
    process.env.CRON_SECRET = 'cron-secret-for-tests-0123456789';
    t = await bootApp(); api = new Api(t); admin = await adminToken(api);
    k = await createLiveKitchen(api, admin); k2 = await createLiveKitchen(api, admin);
  });
  afterAll(async () => { process.env.CRON_SECRET = prevSecret; process.env.SHOW_DEMO_DATA = prevDemo; await t.close(); });

  const slotFor = async (c: { token: string }, kitchenId: string, dayIndex = 1) => {
    const r = await api.get('/customer/orders/schedule-slots', { token: c.token, query: { kitchenId } });
    expect(r.status).toBe(200);
    const day = r.data.days[Math.min(dayIndex, r.data.days.length - 1)];
    return { all: r.data, at: day.slots[Math.floor(day.slots.length / 2)].at as string };
  };

  // ───────────────────────────── TIP ─────────────────────────────
  describe('tip', () => {
    it('is stored on its own field, added after tax, and bounded', async () => {
      const c = await customerWithAddress(api);
      const o = await placeOk(api, c, k, { quantity: 3, body: { tipAmount: 30 } });
      const exp = buildPriceBreakdown(3 * k.mealPrice, 0, 0, 30);
      expect(o.pricing).toMatchObject({ itemsTotal: 750, tipAmount: 30, taxes: exp.taxes, totalAmount: exp.totalAmount });
      expect(o.pricing.totalAmount).toBe(750 + 38 + 30); // free delivery above 499, 5% GST on items only (never on the tip)
      const row = await t.prisma.order.findUnique({ where: { id: o.id } });
      expect(row).toMatchObject({ tipAmount: 30, itemsTotal: 750, taxes: 38 });
    });
    it('rejects negative, fractional, non-numeric and above-max tips; zero/omitted is fine', async () => {
      const c = await customerWithAddress(api);
      for (const tip of [-5, 12.5, 'abc', 1001, 201]) {
        const r = await placeOrder(api, c, k.mealId, { quantity: 3, body: { tipAmount: tip } });
        expect(r.status).toBe(400);
        await api.delete('/customer/cart', { token: c.token });
      }
      expect((await placeOrder(api, c, k.mealId, { quantity: 3, body: { tipAmount: 0 } })).status).toBe(201);
      const c2 = await customerWithAddress(api);
      const ok = await placeOk(api, c2, k, { quantity: 3 });
      expect(ok.pricing.tipAmount).toBe(0);
    });
    it('the max is owner-configurable (AppConfig)', async () => {
      const set = await api.patch('/admin/content/config', { token: admin, body: { values: { 'orders.tipMaxRs': 500 } } });
      expect(set.status).toBe(200);
      const c = await customerWithAddress(api);
      expect((await placeOrder(api, c, k.mealId, { quantity: 3, body: { tipAmount: 300 } })).status).toBe(201);
      await api.patch('/admin/content/config', { token: admin, body: { values: { 'orders.tipMaxRs': null } } });
      const c2 = await customerWithAddress(api);
      expect((await placeOrder(api, c2, k.mealId, { quantity: 3, body: { tipAmount: 300 } })).status).toBe(400);
    });
    it('coupon + tip + commission: commission base excludes the tip, kitchen keeps 100% of it', async () => {
      const code = `TIP${uniq('c').slice(-8)}`.toUpperCase();
      await t.prisma.coupon.create({ data: { code, title: 'Tip test', type: 'FLAT', value: 100, minOrderValue: 200, validTill: new Date(Date.now() + 864e5), perUserLimit: 5 } });
      const c = await customerWithAddress(api);
      await addToCart(api, c, k.mealId, 3);
      expect((await api.post('/customer/cart/coupon', { token: c.token, body: { code } })).status).toBeLessThan(300);
      const r = await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'COD', tipAmount: 50 } });
      expect(r.status).toBe(201);
      const o = r.data;
      const exp = buildPriceBreakdown(750, 100, 0, 50);
      expect(o.pricing).toMatchObject({ discount: 100, tipAmount: 50, totalAmount: exp.totalAmount });
      expect(exp.totalAmount).toBe(750 - 100 + 33 + 50); // tax on the post-discount 650 = 32.5 -> 33

      await walkToDelivered(api, k, o.id, admin);
      const row = await t.prisma.order.findUnique({ where: { id: o.id } });
      const pct = Number(row!.commissionPercent);
      const net = commissionBaseToNet(750 - 100, pct);
      const sum = await api.get('/partner/payouts/summary', { token: k.token });
      expect(sum.status).toBe(200);
      // this kitchen has only delivered orders from this suite's tip tests; recompute from the DB to stay exact
      const delivered = await t.prisma.order.findMany({ where: { kitchenId: k.kitchenId, status: 'DELIVERED' } });
      const expected = delivered.reduce((s, d) => s + commissionBaseToNet(Math.max(0, d.itemsTotal - d.discount), Number(d.commissionPercent)) + d.tipAmount, 0);
      expect(sum.data.totalEarnings).toBe(expected);
      expect(net).toBeLessThan(750 - 100); // sanity: commission applied to the discounted subtotal only
      // earnings export: tip column, commission excludes it
      const day = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
      const ex = await api.get('/partner/earnings-export', { token: k.token, query: { from: day, to: day } });
      const line = ex.data.rows.find((x: any) => x.reference === `#${o.orderNumber}`);
      expect(line).toMatchObject({ tip: 50, commissionBase: 650, amount: net + 50 });
      expect(line.commission).toBe(650 - net);
    });
    it('tip is refunded with the order on a full cancel before preparation (wallet-paid order)', async () => {
      // Wallet checkout is gated behind PAYMENTS_ENABLED; flip a COD order to "paid by wallet" to exercise the same settlement path.
      const c = await customerWithAddress(api);
      const o = await placeOk(api, c, k, { quantity: 3, body: { tipAmount: 40 } });
      await t.prisma.order.update({ where: { id: o.id }, data: { paymentMethod: 'WALLET', paymentStatus: 'PAID' } });
      const bal = async () => (await t.prisma.customerWallet.findUnique({ where: { userId: c.userId } }))?.balanceRs ?? 0;
      const before = await bal();
      const cancel = await api.post(`/customer/orders/${o.id}/cancel`, { token: c.token, body: {} });
      expect(cancel.status).toBe(200);
      expect(cancel.data.refund).toMatchObject({ state: 'REFUNDED', amount: o.pricing.totalAmount });
      expect((await bal()) - before).toBe(750 + 38 + 40); // the whole total, tip included
      // double cancel cannot refund twice
      expect((await api.post(`/customer/orders/${o.id}/cancel`, { token: c.token, body: {} })).status).toBe(400);
      expect((await bal()) - before).toBe(828);
    });
    it('kitchen order card carries the tip', async () => {
      const c = await customerWithAddress(api);
      const o = await placeOk(api, c, k, { quantity: 3, body: { tipAmount: 20 } });
      const card = await api.get(`/partner/orders/${o.id}`, { token: k.token });
      expect(card.data).toMatchObject({ tipAmount: 20, slotType: 'NOW', scheduledFor: null });
    });
    it('invoice shows the tip on its own line', async () => {
      const c = await customerWithAddress(api);
      const o = await placeOk(api, c, k, { quantity: 3, body: { tipAmount: 25 } });
      await walkToDelivered(api, k, o.id, admin);
      const inv = await api.get(`/customer/orders/${o.id}/invoice`, { token: c.token });
      expect(inv.status).toBe(200);
      expect(inv.text).toContain('Tip (not taxed)');
    });
  });

  // ───────────────────────────── SCHEDULED ─────────────────────────────
  describe('scheduled orders', () => {
    it('slot grid: IST days, within max days, none sooner than prep + buffer', async () => {
      const c = await customerWithAddress(api);
      const { all } = await slotFor(c, k.kitchenId);
      expect(all.maxDaysAhead).toBe(7);
      expect(all.minLeadMins).toBe(20 + 15);
      expect(all.days.length).toBeGreaterThanOrEqual(7);
      const first = new Date(all.days[0].slots[0].at).getTime();
      expect(first - Date.now()).toBeGreaterThanOrEqual(35 * 60_000);
      expect(new Date(all.days.at(-1).slots.at(-1).at).getTime() - Date.now()).toBeLessThanOrEqual(7 * 864e5);
      expect((await api.get('/customer/orders/schedule-slots', { token: c.token, query: { kitchenId: 'x' } })).status).toBe(400);
      expect((await api.get('/customer/orders/schedule-slots', { token: c.token, query: { kitchenId: '00000000-0000-4000-8000-000000000000' } })).status).toBe(404);
    });

    it('placement validation: too soon / too far / missing time / closed at that time', async () => {
      const c = await customerWithAddress(api);
      const sched = (when?: string) => placeOrder(api, c, k.mealId, { quantity: 3, body: { slotType: 'SCHEDULED', ...(when && { scheduledFor: when }) } });
      let r = await sched();
      expect(r.status).toBe(400);
      r = await sched(new Date(Date.now() + 25 * 60_000).toISOString()); // < prep 20 + buffer 15
      expect(r.status).toBe(400);
      expect(r.body.code ?? r.body.message?.code).toBe('SLOT_TOO_SOON');
      r = await sched(new Date(Date.now() + 8 * 864e5).toISOString());
      expect(r.body.code ?? r.body.message?.code).toBe('SLOT_TOO_FAR');
      expect((await sched('not-a-date')).status).toBe(400);
      // a holiday closure on the target IST date blocks the slot
      const { at } = await slotFor(c, k.kitchenId, 2);
      const day = new Date(new Date(at).getTime() + 330 * 60_000).toISOString().slice(0, 10);
      const close = await api.post('/partner/operating-hours/closures', { token: k.token, body: { from: day, to: day, message: 'Holiday' } });
      expect(close.status).toBeLessThan(300);
      r = await sched(at);
      expect(r.status).toBe(400);
      expect(r.body.code ?? r.body.message?.code).toBe('SLOT_CLOSED');
      const slots = (await api.get('/customer/orders/schedule-slots', { token: c.token, query: { kitchenId: k.kitchenId } })).data;
      expect(slots.days.find((d: any) => d.date === day)).toBeUndefined();
      await api.delete('/partner/operating-hours/closures', { token: k.token, query: { from: day, to: day } });
    });

    it('operating hours decide the slots (kitchen open only 12:00-15:00 IST)', async () => {
      const kk = await createLiveKitchen(api, admin);
      for (const d of ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY']) {
        const r = await api.put(`/partner/operating-hours/${d}`, { token: kk.token, body: { isClosed: false, session1Start: '12:00', session1End: '15:00' } });
        expect(r.status).toBeLessThan(300);
      }
      const c = await customerWithAddress(api);
      const { all } = await slotFor(c, kk.kitchenId);
      const labels = all.days.flatMap((d: any) => d.slots.map((s: any) => s.label));
      expect(labels.length).toBeGreaterThan(0);
      for (const l of labels) {
        const m = /^(\d+):(\d+) (AM|PM)$/.exec(l)!;
        const h = (Number(m[1]) % 12) + (m[3] === 'PM' ? 12 : 0);
        expect(h * 60 + Number(m[2])).toBeGreaterThanOrEqual(12 * 60);
        expect(h * 60 + Number(m[2])).toBeLessThan(15 * 60);
      }
    });

    it('creates SCHEDULED: kitchen queue excludes it, scheduled list shows it, customer can cancel free (wallet refund)', async () => {
      const c = await customerWithAddress(api);
      await fundWallet(api, admin, c.userId, 3000);
      const { at } = await slotFor(c, k.kitchenId, 2);
      const r = await placeOrder(api, c, k.mealId, { quantity: 3, paymentMethod: 'COD', body: { slotType: 'SCHEDULED', scheduledFor: at } });
      expect(r.status).toBe(201);
      const o = r.data;
      expect(o).toMatchObject({ status: 'SCHEDULED', slot: { type: 'SCHEDULED' }, isActive: true, canCancel: true });
      expect(new Date(o.slot.scheduledFor).toISOString()).toBe(at);
      expect(o.tracking.steps[0]).toMatchObject({ status: 'SCHEDULED', isCurrent: true });
      expect(o.eta.text).toMatch(/^Arriving /);
      const incoming = await api.get('/partner/orders/incoming', { token: k.token });
      expect(incoming.data.find((x: any) => x.id === o.id)).toBeUndefined();
      const sched = await api.get('/partner/orders/scheduled', { token: k.token });
      expect(sched.data.map((x: any) => x.id)).toContain(o.id);
      expect(sched.data.find((x: any) => x.id === o.id).scheduledFor).toBeTruthy();
      const adminRow = await api.get('/admin/orders', { token: admin, query: { status: 'SCHEDULED', kitchenId: k.kitchenId } });
      expect(adminRow.data.items.map((x: any) => x.id)).toContain(o.id);
      expect(adminRow.data.items.find((x: any) => x.id === o.id).scheduledFor).toBeTruthy();
      const cancel = await api.post(`/customer/orders/${o.id}/cancel`, { token: c.token, body: {} });
      expect(cancel.status).toBe(200);
      expect(cancel.data.status).toBe('CANCELLED');
      expect((await api.get('/partner/orders/scheduled', { token: k.token })).data.map((x: any) => x.id)).not.toContain(o.id);
    });

    it('promotion: not-yet-due stays scheduled; due -> PLACED in the kitchen queue exactly once (idempotent + concurrent)', async () => {
      const c = await customerWithAddress(api);
      const { at } = await slotFor(c, k.kitchenId, 3);
      const o = (await placeOrder(api, c, k.mealId, { quantity: 3, body: { slotType: 'SCHEDULED', scheduledFor: at } })).data;
      const p0 = await api.post('/admin/orders/scheduled/promote', { token: admin });
      expect(p0.status).toBeLessThan(300);
      expect((await t.prisma.order.findUnique({ where: { id: o.id } }))!.status).toBe('SCHEDULED');

      await t.prisma.order.update({ where: { id: o.id }, data: { scheduledFor: new Date(Date.now() + 30 * 60_000) } });
      const runs = await Promise.all(Array.from({ length: 6 }, () => api.post('/admin/orders/scheduled/promote', { token: admin })));
      const promoted = runs.reduce((n, r) => n + (r.data.promoted ?? 0), 0);
      expect(promoted).toBe(1);
      const row = await t.prisma.order.findUnique({ where: { id: o.id }, include: { events: true } });
      expect(row!.status).toBe('PLACED');
      expect(row!.scheduledPromotedAt).toBeTruthy();
      expect(row!.events.filter((e) => e.status === 'PLACED')).toHaveLength(1);
      expect((await api.post('/admin/orders/scheduled/promote', { token: admin })).data.promoted).toBe(0);
      const incoming = await api.get('/partner/orders/incoming', { token: k.token });
      expect(incoming.data.map((x: any) => x.id)).toContain(o.id);
      // and the kitchen can now work it normally
      expect((await kitchenStatus(api, k, o.id, 'ACCEPTED')).status).toBe(200);
    });

    it('cancel vs promotion race: exactly one outcome, never a refunded order that the kitchen also cooks', async () => {
      const c = await customerWithAddress(api);
      const { at } = await slotFor(c, k.kitchenId, 3);
      const o = (await placeOrder(api, c, k.mealId, { quantity: 3, body: { slotType: 'SCHEDULED', scheduledFor: at } })).data;
      await t.prisma.order.update({ where: { id: o.id }, data: { scheduledFor: new Date(Date.now() + 30 * 60_000) } });
      const [cancel, promote] = await Promise.all([
        api.post(`/customer/orders/${o.id}/cancel`, { token: c.token, body: {} }),
        api.post('/admin/orders/scheduled/promote', { token: admin }),
      ]);
      expect(cancel.status).toBe(200); // cancelling is allowed from SCHEDULED and from PLACED
      const row = await t.prisma.order.findUnique({ where: { id: o.id } });
      expect(row!.status).toBe('CANCELLED');
      expect(promote.status).toBeLessThan(300);
      const second = await api.post(`/customer/orders/${o.id}/cancel`, { token: c.token, body: {} });
      expect(second.status).toBe(400);
    });

    it('promotion re-validates the coupon: deactivated coupon -> cancelled + customer told, coupon slot released', async () => {
      const code = `SCH${uniq('c').slice(-8)}`.toUpperCase();
      await t.prisma.coupon.create({ data: { code, title: 'Sched', type: 'FLAT', value: 50, minOrderValue: 100, validTill: new Date(Date.now() + 8 * 864e5), perUserLimit: 3, usageLimit: 10 } });
      const c = await customerWithAddress(api);
      await addToCart(api, c, k.mealId, 3);
      await api.post('/customer/cart/coupon', { token: c.token, body: { code } });
      const { at } = await slotFor(c, k.kitchenId, 3);
      const r = await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'COD', slotType: 'SCHEDULED', scheduledFor: at } });
      expect(r.status).toBe(201);
      expect((await t.prisma.coupon.findUnique({ where: { code } }))!.usedCount).toBe(1); // reserved at placement
      await t.prisma.coupon.update({ where: { code }, data: { isActive: false } });
      await t.prisma.order.update({ where: { id: r.data.id }, data: { scheduledFor: new Date(Date.now() + 30 * 60_000) } });
      const p = await api.post('/admin/orders/scheduled/promote', { token: admin });
      expect(p.data.cancelled).toBeGreaterThanOrEqual(1);
      const row = await t.prisma.order.findUnique({ where: { id: r.data.id } });
      expect(row!.status).toBe('CANCELLED');
      expect(row!.cancelReason).toContain(`Coupon ${code} is no longer valid`);
      expect((await t.prisma.coupon.findUnique({ where: { code } }))!.usedCount).toBe(0);
      const detail = await api.get(`/customer/orders/${r.data.id}`, { token: c.token });
      expect(detail.data.refund.state).toBe('NONE');
      expect(detail.data.tracking.isCancelled).toBe(true);
    });

    it('promotion cancels (with refund) when the kitchen stopped taking orders', async () => {
      const kk = await createLiveKitchen(api, admin);
      const c = await customerWithAddress(api);
      const { at } = await slotFor(c, kk.kitchenId, 2);
      const o = (await placeOrder(api, c, kk.mealId, { quantity: 3, body: { slotType: 'SCHEDULED', scheduledFor: at } })).data;
      await t.prisma.kitchen.update({ where: { id: kk.kitchenId }, data: { isAcceptingOrders: false } });
      await t.prisma.order.update({ where: { id: o.id }, data: { scheduledFor: new Date(Date.now() + 30 * 60_000) } });
      await api.post('/admin/orders/scheduled/promote', { token: admin });
      const row = await t.prisma.order.findUnique({ where: { id: o.id } });
      expect(row!.status).toBe('CANCELLED');
      expect(row!.cancelReason).toContain('not able to take orders');
    });

    it('cron endpoint: fails closed without/with wrong secret, works with the bearer or header secret', async () => {
      expect((await api.get('/cron/scheduled-orders')).status).toBe(401);
      expect((await api.get('/cron/scheduled-orders', { headers: { Authorization: 'Bearer wrong' } })).status).toBe(401);
      const ok = await api.get('/cron/scheduled-orders', { headers: { Authorization: 'Bearer cron-secret-for-tests-0123456789' } });
      expect(ok.status).toBe(200);
      expect(ok.data).toHaveProperty('promoted');
      expect((await api.post('/cron/scheduled-orders', { headers: { 'x-cron-secret': 'cron-secret-for-tests-0123456789' } })).status).toBe(200);
    });

    it('admin trigger is admin-only', async () => {
      const c = await customerWithAddress(api);
      expect((await api.post('/admin/orders/scheduled/promote')).status).toBe(401);
      expect((await api.post('/admin/orders/scheduled/promote', { token: c.token })).status).toBe(401);
    });
  });

  // ───────────────────────────── KITCHEN COUPONS ─────────────────────────────
  describe('kitchen-created coupons', () => {
    const mk = (kk: KitchenFixture, body: Record<string, any>) => api.post('/partner/coupons', { token: kk.token, body });
    const valid = () => new Date(Date.now() + 10 * 864e5).toISOString();

    it('creates within bounds, lists with limits, and enforces the bounds', async () => {
      const code = `KC${uniq('a').slice(-8)}`.toUpperCase();
      const ok = await mk(k, { code, title: '10% off', type: 'PERCENT', value: 10, minOrderValue: 200, maxDiscount: 50, validTill: valid() });
      expect(ok.status).toBe(201);
      expect(ok.data).toMatchObject({ code, type: 'PERCENT', value: 10, maxDiscount: 50, isActive: true, status: 'ACTIVE' });
      const list = await api.get('/partner/coupons', { token: k.token });
      expect(list.data.limits).toMatchObject({ maxPercent: 50, maxFlatRs: 200 });
      expect(list.data.items.map((x: any) => x.code)).toContain(code);
      expect((await api.get('/partner/coupons', { token: k2.token })).data.items.map((x: any) => x.code)).not.toContain(code);

      const bad = async (b: Record<string, any>) => (await mk(k, { code: `KB${uniq('b').slice(-8)}`.toUpperCase(), title: 'x y z', validTill: valid(), ...b })).status;
      expect(await bad({ type: 'PERCENT', value: 51, maxDiscount: 50 })).toBe(400);
      expect(await bad({ type: 'PERCENT', value: 20, maxDiscount: 201 })).toBe(400);
      expect(await bad({ type: 'FLAT', value: 201, minOrderValue: 1000 })).toBe(400);
      expect(await bad({ type: 'FLAT', value: 100, minOrderValue: 150 })).toBe(400); // > 50% of minimum order
      expect(await bad({ type: 'FLAT', value: 50, minOrderValue: 100, maxDiscount: 10 })).toBe(400);
      expect(await bad({ type: 'FLAT', value: 50, minOrderValue: 100, validTill: new Date(Date.now() - 1000).toISOString() })).toBe(400);
      expect(await bad({ type: 'FLAT', value: 50, minOrderValue: 100, validTill: new Date(Date.now() + 120 * 864e5).toISOString() })).toBe(400);
      expect(await bad({ type: 'FLAT', value: 0, minOrderValue: 100 })).toBe(400);
      expect(await bad({ type: 'FLAT', value: 50, minOrderValue: 100, perUserLimit: 0 })).toBe(400);
      expect(await bad({ type: 'FLAT', value: 50, minOrderValue: 100, evil: 1 })).toBe(400);
      expect((await mk(k, { code: 'x!', title: 'abc', type: 'FLAT', value: 50, minOrderValue: 100, validTill: valid() })).status).toBe(400);
      // duplicate code (even another kitchen's / platform's)
      expect((await mk(k2, { code, title: 'dup', type: 'FLAT', value: 50, minOrderValue: 100, validTill: valid() })).status).toBe(409);
      // percent without a cap gets the configured cap
      const pc = await mk(k, { code: `KP${uniq('p').slice(-8)}`.toUpperCase(), title: 'no cap', type: 'PERCENT', value: 5, validTill: valid() });
      expect(pc.data.maxDiscount).toBe(200);
    });

    it('config-driven bounds', async () => {
      await api.patch('/admin/content/config', { token: admin, body: { values: { 'coupons.kitchenMaxPercent': 20, 'coupons.kitchenMaxFlatRs': 100 } } });
      const r = await mk(k, { code: `KX${uniq('x').slice(-8)}`.toUpperCase(), title: 'over', type: 'PERCENT', value: 30, maxDiscount: 50, validTill: valid() });
      expect(r.status).toBe(400);
      await api.patch('/admin/content/config', { token: admin, body: { values: { 'coupons.kitchenMaxPercent': null, 'coupons.kitchenMaxFlatRs': null } } });
    });

    it('only applies to that kitchen\'s carts; hidden from other kitchens\' offer lists; commission: kitchen bears the discount', async () => {
      const code = `OWN${uniq('o').slice(-8)}`.toUpperCase();
      const made = await mk(k, { code, title: 'Flat 60', type: 'FLAT', value: 60, minOrderValue: 200, validTill: valid(), perUserLimit: 5 });
      expect(made.status).toBe(201);
      const c = await customerWithAddress(api);
      // offered for kitchen k, not for k2 and not in the generic list
      const offer = (kid?: string) => api.get('/coupons', { query: { itemsTotal: 300, ...(kid && { kitchenId: kid }) } }).then((r) => r.data.map((x: any) => x.code));
      expect(await offer(k.kitchenId)).toContain(code);
      expect(await offer(k2.kitchenId)).not.toContain(code);
      expect(await offer()).not.toContain(code);
      // k2 cart cannot use it
      await addToCart(api, c, k2.mealId, 2);
      const wrong = await api.post('/customer/cart/coupon', { token: c.token, body: { code } });
      expect(wrong.status).toBe(400);
      // k cart can
      await api.post('/customer/cart/items', { token: c.token, body: { mealId: k.mealId, quantity: 3, replaceCart: true } });
      const right = await api.post('/customer/cart/coupon', { token: c.token, body: { code } });
      expect(right.status).toBeLessThan(300);
      expect(right.data.coupon).toMatchObject({ code, discount: 60 });
      const o = (await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'COD' } })).data;
      expect(o.pricing).toMatchObject({ discount: 60, couponCode: code });
      await walkToDelivered(api, k, o.id, admin);
      const row = await t.prisma.order.findUnique({ where: { id: o.id } });
      const pct = Number(row!.commissionPercent);
      // kitchen bears it: commission base = items - discount; net = floor(base * (1 - pct))
      const base = 750 - 60;
      const ex = await api.get('/partner/earnings-export', { token: k.token, query: { from: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10), to: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10) } });
      const line = ex.data.rows.find((x: any) => x.reference === `#${o.orderNumber}`);
      expect(line).toMatchObject({ discount: 60, commissionBase: base, amount: commissionBaseToNet(base, pct) });
      // a stale cart coupon that belongs to another kitchen is dropped at checkout with the 409 contract
      const c2 = await customerWithAddress(api);
      await addToCart(api, c2, k.mealId, 3);
      await api.post('/customer/cart/coupon', { token: c2.token, body: { code } });
      await api.post('/customer/cart/items', { token: c2.token, body: { mealId: k2.mealId, quantity: 3, replaceCart: true } });
      const cart = (await api.get('/customer/cart', { token: c2.token })).data;
      expect(cart.coupon.code).toBeNull();
    });

    it('ownership: another kitchen cannot read, edit, toggle or delete it; customers have no access', async () => {
      const code = `OW2${uniq('w').slice(-8)}`.toUpperCase();
      const made = (await mk(k, { code, title: 'Mine', type: 'FLAT', value: 30, minOrderValue: 100, validTill: valid() })).data;
      expect((await api.patch(`/partner/coupons/${made.id}`, { token: k2.token, body: { title: 'stolen' } })).status).toBe(403);
      expect((await api.post(`/partner/coupons/${made.id}/active`, { token: k2.token, body: { isActive: false } })).status).toBe(403);
      expect((await api.delete(`/partner/coupons/${made.id}`, { token: k2.token })).status).toBe(403);
      const platform = await t.prisma.coupon.findFirst({ where: { kitchenId: null } });
      expect((await api.patch(`/partner/coupons/${platform!.id}`, { token: k.token, body: { title: 'hijack' } })).status).toBe(403);
      const c = await customerWithAddress(api);
      expect((await api.get('/partner/coupons', { token: c.token })).status).toBe(401);
      expect((await api.get('/partner/coupons')).status).toBe(401);
      const upd = await api.patch(`/partner/coupons/${made.id}`, { token: k.token, body: { title: 'Renamed', value: 40 } });
      expect(upd.status).toBe(200);
      expect(upd.data).toMatchObject({ title: 'Renamed', value: 40 });
      expect((await api.patch(`/partner/coupons/${made.id}`, { token: k.token, body: { code: 'NEWCODE' } })).status).toBe(400);
      expect((await api.delete(`/partner/coupons/${made.id}`, { token: k.token })).status).toBe(200);
    });

    it('admin sees them (kitchen filter + created-by) and can disable; disabled coupon stops applying', async () => {
      const code = `ADM${uniq('m').slice(-8)}`.toUpperCase();
      const made = (await mk(k, { code, title: 'Admin sees', type: 'FLAT', value: 30, minOrderValue: 100, validTill: valid() })).data;
      const byKitchen = await api.get('/admin/content/coupons', { token: admin, query: { kitchenId: k.kitchenId, limit: 100 } });
      expect(byKitchen.status).toBe(200);
      const row = byKitchen.data.items.find((x: any) => x.code === code);
      expect(row).toMatchObject({ createdBy: 'KITCHEN', kitchenId: k.kitchenId });
      expect(row.kitchen.name).toBeTruthy();
      expect(byKitchen.data.items.every((x: any) => x.kitchenId === k.kitchenId)).toBe(true);
      const platformOnly = await api.get('/admin/content/coupons', { token: admin, query: { createdBy: 'PLATFORM', limit: 100 } });
      expect(platformOnly.data.items.every((x: any) => x.createdBy === 'PLATFORM')).toBe(true);
      const kitchenOnly = await api.get('/admin/content/coupons', { token: admin, query: { createdBy: 'KITCHEN', limit: 100 } });
      expect(kitchenOnly.data.items.map((x: any) => x.code)).toContain(code);
      const off = await api.post(`/admin/content/coupons/${made.id}/deactivate`, { token: admin });
      expect(off.status).toBeLessThan(300);
      const c = await customerWithAddress(api);
      await addToCart(api, c, k.mealId, 3);
      expect((await api.post('/customer/cart/coupon', { token: c.token, body: { code } })).status).toBe(400);
      expect((await api.get('/partner/coupons', { token: k.token })).data.items.find((x: any) => x.code === code).status).toBe('INACTIVE');
    });

    it('usage limit race: N checkouts for the last redemption of a kitchen coupon -> exactly one 201, the rest 409 COUPON_UNAVAILABLE', async () => {
      const code = `RC${uniq('r').slice(-8)}`.toUpperCase();
      await mk(k, { code, title: 'Last one', type: 'FLAT', value: 50, minOrderValue: 100, validTill: valid(), usageLimit: 1 });
      const custs = await Promise.all(Array.from({ length: 4 }, () => customerWithAddress(api)));
      for (const c of custs) {
        await addToCart(api, c, k.mealId, 3);
        expect((await api.post('/customer/cart/coupon', { token: c.token, body: { code } })).status).toBeLessThan(300);
      }
      const res = await Promise.all(custs.map((c) => api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'COD' } })));
      const created = res.filter((r) => r.status === 201);
      const lost = res.filter((r) => r.status === 409);
      expect(created).toHaveLength(1);
      expect(lost).toHaveLength(3);
      for (const r of lost) expect(r.body.code ?? r.body.message?.code).toBe('COUPON_UNAVAILABLE');
      expect((await t.prisma.coupon.findUnique({ where: { code } }))!.usedCount).toBe(1);
    });
  });

  // ───────────────────────────── ORDER HELP ─────────────────────────────
  describe('post-order help (support tickets)', () => {
    it('opens a ticket linked to the order, continues it, kitchen is notified for kitchen-side issues only', async () => {
      const c = await customerWithAddress(api);
      const o = await placeOk(api, c, k, { quantity: 3 });
      const before = await api.get(`/customer/orders/${o.id}/support`, { token: c.token });
      expect(before.data.ticket).toBeNull();
      expect(before.data.issueTypes.map((x: any) => x.value)).toEqual(['LATE', 'MISSING_ITEM', 'WRONG_ITEM', 'QUALITY', 'PAYMENT_REFUND', 'OTHER']);

      const r = await api.post(`/customer/orders/${o.id}/support`, { token: c.token, body: { issueType: 'MISSING_ITEM', message: 'The raita was not in the bag' } });
      expect(r.status).toBe(200);
      expect(r.data.created).toBe(true);
      expect(r.data.ticket).toMatchObject({ status: 'OPEN', issueType: 'MISSING_ITEM' });
      expect(r.data.ticket.messages).toHaveLength(1);
      const kn = await api.get('/partner/notifications', { token: k.token });
      expect(JSON.stringify(kn.data)).toContain(`Customer issue - Order #${o.orderNumber}`);

      // second request on the same order continues the open ticket (no duplicate)
      const again = await api.post(`/customer/orders/${o.id}/support`, { token: c.token, body: { issueType: 'OTHER', message: 'Also the box was open' } });
      expect(again.data.created).toBe(false);
      expect(again.data.ticket.messages).toHaveLength(2);
      expect(await t.prisma.bhojAiEscalation.count({ where: { orderId: o.id } })).toBe(1);

      // payment issue: no kitchen notification
      const o2 = await placeOk(api, c, k, { quantity: 3 });
      await api.post(`/customer/orders/${o2.id}/support`, { token: c.token, body: { issueType: 'PAYMENT_REFUND', message: 'Charged twice please check' } });
      const kn2 = await api.get('/partner/notifications', { token: k.token });
      expect(JSON.stringify(kn2.data)).not.toContain(`Customer issue - Order #${o2.orderNumber}`);
    });

    it('concurrent opens create exactly one ticket', async () => {
      const c = await customerWithAddress(api);
      const o = await placeOk(api, c, k, { quantity: 3 });
      const rs = await Promise.all(Array.from({ length: 4 }, () => api.post(`/customer/orders/${o.id}/support`, { token: c.token, body: { issueType: 'LATE', message: 'Where is my food' } })));
      expect(rs.every((r) => r.status === 200)).toBe(true);
      expect(await t.prisma.bhojAiEscalation.count({ where: { orderId: o.id } })).toBe(1);
    });

    it('admin sees it in Support with order context, replies, customer sees the reply, resolve + customer reopen', async () => {
      const c = await customerWithAddress(api);
      const o = await placeOk(api, c, k, { quantity: 3 });
      await api.post(`/customer/orders/${o.id}/support`, { token: c.token, body: { issueType: 'QUALITY', message: 'Food was cold on arrival' } });
      const list = await api.get('/admin/content/support', { token: admin, query: { source: 'ORDER_HELP', q: o.orderNumber } });
      expect(list.status).toBe(200);
      const row = list.data.items.find((x: any) => x.orderId === o.id);
      expect(row).toMatchObject({ source: 'ORDER_HELP', issueType: 'QUALITY', status: 'OPEN' });
      expect(row.order.orderNumber).toBe(o.orderNumber);
      expect(row.user.phone).toBe(c.phone);
      const det = await api.get(`/admin/content/support/${row.id}`, { token: admin });
      expect(det.data.order).toMatchObject({ id: o.id, totalAmount: o.pricing.totalAmount });
      expect(det.data.thread).toHaveLength(1);
      expect(det.data.adminOrderPath).toContain(o.id);

      const rep = await api.post(`/admin/content/support/${row.id}/reply`, { token: admin, body: { body: 'Sorry about that - we are checking with the kitchen' } });
      expect(rep.status).toBeLessThan(300);
      const mine = await api.get(`/customer/orders/${o.id}/support`, { token: c.token });
      expect(mine.data.ticket.messages.map((m: any) => m.sender)).toEqual(['CUSTOMER', 'SUPPORT']);

      expect((await api.post(`/admin/content/support/${row.id}/resolve`, { token: admin, body: { note: 'Refunded the delivery fee' } })).status).toBeLessThan(300);
      expect((await api.post(`/admin/content/support/${row.id}/reply`, { token: admin, body: { body: 'late' } })).status).toBe(409);
      const mine2 = await api.get(`/customer/orders/${o.id}/support`, { token: c.token });
      expect(mine2.data.ticket).toMatchObject({ status: 'RESOLVED', resolutionNote: 'Refunded the delivery fee' });
      const back = await api.post(`/customer/orders/${o.id}/support/messages`, { token: c.token, body: { message: 'Still not fixed' } });
      expect(back.data.ticket.status).toBe('OPEN');
      const csv = await api.get('/admin/content/support', { token: admin, query: { format: 'csv' } });
      expect(csv.status).toBe(200);
    });

    it('authz + validation + limits', async () => {
      const c = await customerWithAddress(api); const other = await customerWithAddress(api);
      const o = await placeOk(api, c, k, { quantity: 3 });
      const body = { issueType: 'LATE', message: 'late' };
      expect((await api.get(`/customer/orders/${o.id}/support`, { token: other.token })).status).toBe(403);
      expect((await api.post(`/customer/orders/${o.id}/support`, { token: other.token, body })).status).toBe(403);
      expect((await api.post(`/customer/orders/${o.id}/support/messages`, { token: other.token, body: { message: 'x' } })).status).toBe(403);
      expect((await api.get(`/customer/orders/${o.id}/support`)).status).toBe(401);
      expect((await api.post(`/customer/orders/${o.id}/support`, { token: c.token, body: { issueType: 'NOPE', message: 'hello there' } })).status).toBe(400);
      expect((await api.post(`/customer/orders/${o.id}/support`, { token: c.token, body: { issueType: 'LATE', message: 'x'.repeat(1001) } })).status).toBe(400);
      expect((await api.post(`/customer/orders/${o.id}/support`, { token: c.token, body: { issueType: 'LATE', message: ' ' } })).status).toBe(400);
      expect((await api.post(`/customer/orders/${o.id}/support`, { token: c.token, body: { ...body, extra: 1 } })).status).toBe(400);
      expect((await api.post(`/customer/orders/${o.id}/support/messages`, { token: c.token, body: { message: 'x' } })).status).toBe(404); // no ticket yet
      // rate limit: 10 messages / hour
      await api.post(`/customer/orders/${o.id}/support`, { token: c.token, body: { issueType: 'LATE', message: 'where is it' } });
      let last = 200;
      for (let i = 0; i < 12; i++) last = (await api.post(`/customer/orders/${o.id}/support/messages`, { token: c.token, body: { message: `ping ${i}` } })).status;
      expect(last).toBe(429);
      // PENDING_PAYMENT orders cannot open help
      const unpaid = await t.prisma.order.update({ where: { id: o.id }, data: { status: 'PENDING_PAYMENT' } });
      const c3 = await customerWithAddress(api);
      const o3 = await placeOk(api, c3, k, { quantity: 3 });
      await t.prisma.order.update({ where: { id: o3.id }, data: { status: 'PENDING_PAYMENT' } });
      expect((await api.post(`/customer/orders/${o3.id}/support`, { token: c3.token, body })).status).toBe(400);
      void unpaid;
    });
  });

  // ───────────────────────────── TRACKING ─────────────────────────────
  describe('tracking polish', () => {
    it('timeline + ETA text from prep time; delivered and cancelled states are explicit', async () => {
      const c = await customerWithAddress(api);
      const o = await placeOk(api, c, k, { quantity: 3 });
      const tr = (await api.get(`/customer/orders/${o.id}/tracking`, { token: c.token })).data;
      expect(tr.eta.text).toMatch(/^Estimated delivery by \d{1,2}:\d{2} (AM|PM) \(about 20 min to prepare\)$/);
      expect(tr.tracking.steps[0]).toMatchObject({ status: 'PLACED', isCurrent: true });
      expect(tr.tracking.steps[0].at).toBeTruthy();
      expect(tr.tracking.timeline[0]).toMatchObject({ status: 'PLACED', label: 'Order placed' });
      expect(tr.refund).toBeNull();
      await walkToDelivered(api, k, o.id, admin);
      const done = (await api.get(`/customer/orders/${o.id}/tracking`, { token: c.token })).data;
      expect(done.eta.text).toMatch(/^Delivered at /);
      expect(done.tracking.steps.every((s: any) => s.isDone || s.isCurrent)).toBe(true);

      const o2 = await placeOk(api, c, k, { quantity: 3 });
      await kitchenStatus(api, k, o2.id, 'ACCEPTED');
      await api.post(`/customer/orders/${o2.id}/cancel`, { token: c.token, body: { reason: 'Changed my mind' } });
      const cx = (await api.get(`/customer/orders/${o2.id}/tracking`, { token: c.token })).data;
      expect(cx.tracking.isCancelled).toBe(true);
      expect(cx.tracking.cancelledAt).toBeTruthy();
      expect(cx.tracking.steps.find((s: any) => s.status === 'ACCEPTED').isDone).toBe(true); // reached before cancel
      expect(cx.tracking.timeline.at(-1)).toMatchObject({ status: 'CANCELLED', note: 'Changed my mind' });
      expect(cx.refund).toMatchObject({ state: 'NONE' }); // COD: nothing was paid
      expect(cx.eta.text).toBe('Order cancelled');
    });
  });
});
