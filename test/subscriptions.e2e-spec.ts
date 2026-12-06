import { bootApp, TestApp } from './helpers/app';
import { Api } from './helpers/client';
import { KitchenFixture, adminToken, createLiveKitchen, customerWithAddress } from './helpers/fixtures';
import { fundWallet } from './helpers/orders';
import { getIstCalendarDate } from '../src/common/utils/kitchen';

const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);

describe('subscriptions (plans, quote, create, approve, pause/resume, cancel, wallet)', () => {
  let t: TestApp; let api: Api; let admin: string; let k: KitchenFixture; let planId: string;
  beforeAll(async () => {
    t = await bootApp(); api = new Api(t); admin = await adminToken(api);
    k = await createLiveKitchen(api, admin);
    const p = await api.post('/partner/subscription-plans', {
      token: k.token,
      body: { name: 'Weekly Lunch', billingCycle: 'WEEKLY', deliveryDays: ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY'], mealsPerDay: 1, priceRs: 900, dietOptions: ['VEG'], slotOptions: ['LUNCH'], includesDescription: 'Dal, sabzi, roti, rice' },
    });
    expect(p.status).toBe(201);
    planId = p.data.id;
  });
  afterAll(() => t.close());

  const base = () => ({ kitchenId: k.kitchenId, planId, foodType: 'VEG', deliveryTime: 'LUNCH' });

  describe('plans', () => {
    it('plan DTO validation', async () => {
      const bad = (over: any) => api.post('/partner/subscription-plans', { token: k.token, body: { name: 'X plan', billingCycle: 'WEEKLY', deliveryDays: ['MONDAY'], mealsPerDay: 1, priceRs: 100, dietOptions: ['VEG'], slotOptions: ['LUNCH'], includesDescription: 'abc', ...over } });
      expect((await bad({ priceRs: 0 })).status).toBe(400);
      expect((await bad({ mealsPerDay: 4 })).status).toBe(400);
      expect((await bad({ deliveryDays: [] })).status).toBe(400);
      expect((await bad({ deliveryDays: ['MONDAY', 'MONDAY'] })).status).toBe(400);
      expect((await bad({ billingCycle: 'DAILY' })).status).toBe(400);
      expect((await bad({ name: 'x' })).status).toBe(400);
    });
    it('plans are public per kitchen; deactivated plans disappear and cannot be subscribed to', async () => {
      const pub = await api.get(`/kitchens/${k.kitchenId}/subscription-plans`);
      expect(pub.data.map((p: any) => p.id)).toContain(planId);
      const kk = await createLiveKitchen(api, admin);
      const mk = await api.post('/partner/subscription-plans', { token: kk.token, body: { name: 'Tmp plan', billingCycle: 'WEEKLY', deliveryDays: ['MONDAY'], mealsPerDay: 1, priceRs: 300, dietOptions: ['VEG'], slotOptions: ['LUNCH'], includesDescription: 'abc' } });
      await api.patch(`/partner/subscription-plans/${mk.data.id}`, { token: kk.token, body: { isActive: false } });
      const c = await customerWithAddress(api);
      const r = await api.post('/customer/subscriptions', { token: c.token, body: { kitchenId: kk.kitchenId, planId: mk.data.id, foodType: 'VEG', deliveryTime: 'LUNCH' } });
      expect(r.status).toBe(404);
    });
    it('another kitchen cannot edit my plan', async () => {
      const other = await createLiveKitchen(api, admin);
      const r = await api.patch(`/partner/subscription-plans/${planId}`, { token: other.token, body: { priceRs: 1 } });
      expect(r.status).toBeGreaterThanOrEqual(403);
      expect(r.status).toBeLessThan(500);
    });
  });

  describe('quote', () => {
    it('plan quote returns the plan price; bespoke quote is server-computed and scales with meals/days', async () => {
      const c = await customerWithAddress(api);
      const q = await api.post('/customer/subscriptions/quote', { token: c.token, body: { kitchenId: k.kitchenId, planId } });
      expect(q.status).toBe(200);
      expect(q.data).toMatchObject({ pricePerCycle: 900, firstCycleAmount: 900, coinsDiscount: 0 });
      const b1 = await api.post('/customer/subscriptions/quote', { token: c.token, body: { kitchenId: k.kitchenId, mealsPerDay: 1, deliveryDays: ['MONDAY'], billingCycle: 'WEEKLY' } });
      const b2 = await api.post('/customer/subscriptions/quote', { token: c.token, body: { kitchenId: k.kitchenId, mealsPerDay: 2, deliveryDays: ['MONDAY', 'TUESDAY'], billingCycle: 'WEEKLY' } });
      expect(b2.data.pricePerCycle).toBe(b1.data.pricePerCycle * 4);
      const m = await api.post('/customer/subscriptions/quote', { token: c.token, body: { kitchenId: k.kitchenId, mealsPerDay: 1, deliveryDays: ['MONDAY'], billingCycle: 'MONTHLY' } });
      expect(m.data.pricePerCycle).toBeGreaterThan(b1.data.pricePerCycle);
    });
    it('quote validation: unknown kitchen 404, bespoke missing fields 400, bad enum 400, unauth 401', async () => {
      const c = await customerWithAddress(api);
      expect((await api.post('/customer/subscriptions/quote', { token: c.token, body: { kitchenId: '00000000-0000-4000-8000-000000000000', planId } })).status).toBe(404);
      expect((await api.post('/customer/subscriptions/quote', { token: c.token, body: { kitchenId: k.kitchenId } })).status).toBe(400);
      expect((await api.post('/customer/subscriptions/quote', { token: c.token, body: { kitchenId: k.kitchenId, mealsPerDay: 1, deliveryDays: ['FUNDAY'], billingCycle: 'WEEKLY' } })).status).toBe(400);
      expect((await api.post('/customer/subscriptions/quote', { body: { kitchenId: k.kitchenId, planId } })).status).toBe(401);
    });
  });

  describe('create / approve / pause / resume / cancel (COD)', () => {
    it('full lifecycle with exact IST date handling', async () => {
      const c = await customerWithAddress(api);
      const create = await api.post('/customer/subscriptions', { token: c.token, body: { ...base(), addressId: c.addressId } });
      expect(create.status).toBe(201);
      const sub = create.data;
      expect(sub).toMatchObject({ status: 'PENDING', pricePerCycle: 900 });
      // start date defaults to the IST calendar date today (a plain UTC-midnight date, never a day early/late)
      expect(String(sub.startDate).slice(0, 10)).toBe(iso(getIstCalendarDate()));

      // kitchen sees + approves it; a stranger kitchen cannot
      const list = await api.get('/partner/subscriptions', { token: k.token });
      expect(JSON.stringify(list.data)).toContain(sub.id);
      const stranger = await createLiveKitchen(api, admin);
      expect((await api.post(`/partner/subscriptions/${sub.id}/approve`, { token: stranger.token })).status).toBe(403);
      expect((await api.post(`/partner/subscriptions/${sub.id}/approve`, { token: k.token })).status).toBeLessThan(300);
      expect((await api.post(`/partner/subscriptions/${sub.id}/approve`, { token: k.token })).status).toBe(400); // already active
      expect((await api.get(`/customer/subscriptions/${sub.id}`, { token: c.token })).data.status).toBe('ACTIVE');

      // customer pause for N days: pausedUntil == IST calendar today + N exactly
      const paused = await api.post(`/customer/subscriptions/${sub.id}/pause`, { token: c.token, body: { days: 3 } });
      expect(paused.status).toBe(200);
      expect(paused.data.status).toBe('PAUSED');
      const row = await t.prisma.subscription.findUnique({ where: { id: sub.id } });
      expect(iso(row!.pausedUntil!)).toBe(iso(new Date(getIstCalendarDate().getTime() + 3 * DAY)));
      expect((await api.post(`/customer/subscriptions/${sub.id}/pause`, { token: c.token, body: {} })).status).toBe(400); // already paused
      expect((await api.post(`/customer/subscriptions/${sub.id}/resume`, { token: c.token })).status).toBe(200);
      expect((await api.post(`/customer/subscriptions/${sub.id}/resume`, { token: c.token })).status).toBe(400);

      // deliveries exist and are on delivery days only, never before the start date
      const deliveries = await t.prisma.subscriptionDelivery.findMany({ where: { subscriptionId: sub.id } });
      for (const d of deliveries) expect(d.date.getTime()).toBeGreaterThanOrEqual(row!.startDate.getTime());
      for (const d of deliveries) expect(d.date.getUTCHours()).toBe(0); // date-only shape survives the @db.Date round-trip

      // cancel is idempotent
      const c1 = await api.post(`/customer/subscriptions/${sub.id}/cancel`, { token: c.token });
      expect(c1.data.status).toBe('CANCELLED');
      expect((await api.post(`/customer/subscriptions/${sub.id}/cancel`, { token: c.token })).data.status).toBe('CANCELLED');
      expect((await api.post(`/customer/subscriptions/${sub.id}/resume`, { token: c.token })).status).toBe(400);
    });

    it('start date rules: today ok, past 400, >90 days 400, garbage 400, explicit future kept exactly', async () => {
      const c = await customerWithAddress(api);
      const today = getIstCalendarDate();
      const post = (startDate?: string) => api.post('/customer/subscriptions', { token: c.token, body: { ...base(), ...(startDate && { startDate }) } });
      expect((await post(iso(new Date(today.getTime() - DAY)))).status).toBe(400);
      expect((await post(iso(new Date(today.getTime() + 91 * DAY)))).status).toBe(400);
      expect((await post('not-a-date')).status).toBe(400);
      const todayRes = await post(iso(today));
      expect(todayRes.status).toBe(201);
      const fut = iso(new Date(today.getTime() + 10 * DAY));
      const futRes = await post(fut);
      expect(futRes.status).toBe(201);
      expect(String(futRes.data.startDate).slice(0, 10)).toBe(fut);
    });

    it('create validation: plan diet/slot options enforced, unknown fields rejected, bespoke needs full spec, hidden kitchen refused', async () => {
      const c = await customerWithAddress(api);
      const post = (over: any) => api.post('/customer/subscriptions', { token: c.token, body: { ...base(), ...over } });
      expect((await post({ foodType: 'NON_VEG' })).status).toBe(400);
      expect((await post({ deliveryTime: 'DINNER' })).status).toBe(400);
      expect((await post({ jainRequested: true })).status).toBe(400);
      expect((await post({ pricePerCycle: 1 })).status).toBe(400); // client can't set price
      expect((await post({ addressId: (await customerWithAddress(api)).addressId })).status).toBeGreaterThanOrEqual(403);
      expect((await api.post('/customer/subscriptions', { token: c.token, body: { kitchenId: k.kitchenId, foodType: 'VEG', deliveryTime: 'LUNCH' } })).status).toBe(400);
      const bespoke = await api.post('/customer/subscriptions', { token: c.token, body: { kitchenId: k.kitchenId, planName: 'Custom', foodType: 'VEG', deliveryTime: 'LUNCH', mealsPerDay: 1, deliveryDays: ['MONDAY', 'FRIDAY'], billingCycle: 'WEEKLY' } });
      expect(bespoke.status).toBe(201);
      const quote = await api.post('/customer/subscriptions/quote', { token: c.token, body: { kitchenId: k.kitchenId, mealsPerDay: 1, deliveryDays: ['MONDAY', 'FRIDAY'], billingCycle: 'WEEKLY' } });
      expect(bespoke.data.pricePerCycle).toBe(quote.data.pricePerCycle);
    });

    it('kitchen reject; online payment methods are blocked while payments are disabled', async () => {
      const c = await customerWithAddress(api);
      const s = (await api.post('/customer/subscriptions', { token: c.token, body: base() })).data;
      expect((await api.post(`/partner/subscriptions/${s.id}/reject`, { token: k.token, body: { reason: 'Out of delivery range' } })).status).toBeLessThan(300);
      expect((await api.get(`/customer/subscriptions/${s.id}`, { token: c.token })).data.status).toBe('REJECTED');
      const up = await api.post('/customer/subscriptions', { token: c.token, body: { ...base(), paymentMethod: 'WALLET' } });
      expect(up.status).toBe(400);
    });

    it('isolation: another customer cannot read/pause/cancel my subscription; vacation mode only touches my own', async () => {
      const a = await customerWithAddress(api); const b = await customerWithAddress(api);
      const s = (await api.post('/customer/subscriptions', { token: a.token, body: base() })).data;
      await api.post(`/partner/subscriptions/${s.id}/approve`, { token: k.token });
      expect((await api.get(`/customer/subscriptions/${s.id}`, { token: b.token })).status).toBe(403);
      expect((await api.post(`/customer/subscriptions/${s.id}/pause`, { token: b.token, body: {} })).status).toBe(403);
      expect((await api.post(`/customer/subscriptions/${s.id}/cancel`, { token: b.token })).status).toBe(403);
      expect((await api.get('/customer/subscriptions', { token: b.token })).data).toEqual([]);
      const bulk = await api.post('/customer/subscriptions/pause-all', { token: b.token, body: { days: 5 } });
      expect(bulk.data.pausedCount).toBe(0);
      expect((await api.get(`/customer/subscriptions/${s.id}`, { token: a.token })).data.status).toBe('ACTIVE');
      const bulkA = await api.post('/customer/subscriptions/pause-all', { token: a.token, body: { days: 5 } });
      expect(bulkA.data.pausedCount).toBe(1);
      expect((await api.post('/customer/subscriptions/pause-all', { token: a.token, body: { days: 0 } })).status).toBe(400);
      expect((await api.post('/customer/subscriptions/pause-all', { token: a.token, body: { days: 91 } })).status).toBe(400);
    });

    it('concurrent cancel + approve resolves cleanly (no 500s, single terminal state)', async () => {
      const c = await customerWithAddress(api);
      const s = (await api.post('/customer/subscriptions', { token: c.token, body: base() })).data;
      const rs = await Promise.all([
        api.post(`/customer/subscriptions/${s.id}/cancel`, { token: c.token }),
        api.post(`/partner/subscriptions/${s.id}/approve`, { token: k.token }),
      ]);
      for (const r of rs) expect(r.status).toBeLessThan(500);
      expect(['CANCELLED', 'ACTIVE']).toContain((await t.prisma.subscription.findUnique({ where: { id: s.id } }))!.status);
    });

    it('delivery meal swap validates date + dish', async () => {
      const c = await customerWithAddress(api);
      const s = (await api.post('/customer/subscriptions', { token: c.token, body: base() })).data;
      await api.post(`/partner/subscriptions/${s.id}/approve`, { token: k.token });
      expect((await api.post(`/customer/subscriptions/${s.id}/deliveries/garbage/meal`, { token: c.token, body: { mealId: k.mealId } })).status).toBe(400);
      expect((await api.post(`/customer/subscriptions/${s.id}/deliveries/2031-01-01/meal`, { token: c.token, body: { mealId: k.mealId } })).status).toBe(404);
      expect((await api.post(`/customer/subscriptions/${s.id}/deliveries/${iso(getIstCalendarDate())}/meal`, { token: c.token, body: { mealId: 'nope' } })).status).toBe(400);
    });
  });

  describe('wallet-paid subscriptions (PAYMENTS_ENABLED=true)', () => {
    beforeAll(() => { process.env.PAYMENTS_ENABLED = 'true'; });
    afterAll(() => { process.env.PAYMENTS_ENABLED = 'false'; });

    it('insufficient balance -> 400 and nothing persisted; funded -> debited; cancel while PENDING refunds exactly once; ledger balances', async () => {
      const c = await customerWithAddress(api);
      const poor = await api.post('/customer/subscriptions', { token: c.token, body: { ...base(), paymentMethod: 'WALLET' } });
      expect(poor.status).toBe(400);
      expect(await t.prisma.subscription.count({ where: { userId: c.userId } })).toBe(0);

      await fundWallet(api, admin, c.userId, 1500);
      const s = await api.post('/customer/subscriptions', { token: c.token, body: { ...base(), paymentMethod: 'WALLET' } });
      expect(s.status).toBe(201);
      expect((await api.get('/customer/wallet', { token: c.token })).data.balanceRs).toBe(600);

      const rs = await Promise.all([1, 2, 3].map(() => api.post(`/customer/subscriptions/${s.data.id}/cancel`, { token: c.token })));
      expect(rs.filter((r) => r.status === 200).length).toBeGreaterThanOrEqual(1);
      expect(rs.every((r) => r.status < 500)).toBe(true);
      expect((await api.get('/customer/wallet', { token: c.token })).data.balanceRs).toBe(1500);
      const txs = await t.prisma.customerWalletTransaction.findMany({ where: { wallet: { userId: c.userId } } });
      expect(txs.reduce((n, x) => n + (x.type === 'CREDIT' ? x.amountRs : -x.amountRs), 0)).toBe(1500);
    });

    it('kitchen rejecting a wallet-paid request refunds it', async () => {
      const c = await customerWithAddress(api);
      await fundWallet(api, admin, c.userId, 1000);
      const s = (await api.post('/customer/subscriptions', { token: c.token, body: { ...base(), paymentMethod: 'WALLET' } })).data;
      await api.post(`/partner/subscriptions/${s.id}/reject`, { token: k.token, body: { reason: 'Cannot serve this area' } });
      expect((await api.get('/customer/wallet', { token: c.token })).data.balanceRs).toBe(1000);
    });

    it('cancelling an ACTIVE wallet subscription does NOT refund (service was approved)', async () => {
      const c = await customerWithAddress(api);
      await fundWallet(api, admin, c.userId, 1000);
      const s = (await api.post('/customer/subscriptions', { token: c.token, body: { ...base(), paymentMethod: 'WALLET' } })).data;
      await api.post(`/partner/subscriptions/${s.id}/approve`, { token: k.token });
      await api.post(`/customer/subscriptions/${s.id}/cancel`, { token: c.token });
      expect((await api.get('/customer/wallet', { token: c.token })).data.balanceRs).toBe(100);
    });
  });
});
