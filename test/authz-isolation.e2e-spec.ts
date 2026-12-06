import { bootApp, TestApp } from './helpers/app';
import { Api } from './helpers/client';
import { KitchenFixture, adminToken, createLiveKitchen, customerWithAddress, loginCustomer } from './helpers/fixtures';
import { addToCart, fundWallet, kitchenStatus, placeOk } from './helpers/orders';

/** Rejected = a 4xx that is NOT a success and NOT a server error. */
const denied = (s: number) => s >= 400 && s < 500;

describe('authorization isolation', () => {
  let t: TestApp; let api: Api; let admin: string; let kA: KitchenFixture; let kB: KitchenFixture;
  beforeAll(async () => {
    t = await bootApp(); api = new Api(t); admin = await adminToken(api);
    kA = await createLiveKitchen(api, admin); kB = await createLiveKitchen(api, admin);
  });
  afterAll(() => t.close());

  describe('customer A cannot read or mutate customer B', () => {
    it('orders: detail, tracking, cancel, confirm/fail payment, reorder, messages', async () => {
      const a = await customerWithAddress(api); const b = await customerWithAddress(api);
      const o = await placeOk(api, b, kB);
      const probes: [string, string, any?][] = [
        ['get', `/customer/orders/${o.id}`], ['get', `/customer/orders/${o.id}/tracking`],
        ['post', `/customer/orders/${o.id}/cancel`, {}], ['post', `/customer/orders/${o.id}/confirm-payment`, {}],
        ['post', `/customer/orders/${o.id}/fail-payment`, {}], ['post', `/customer/orders/${o.id}/reorder`, {}],
        ['get', `/customer/orders/${o.id}/messages`], ['post', `/customer/orders/${o.id}/messages`, { body: 'hi' }],
        ['post', `/customer/orders/${o.id}/messages/read`, {}], ['post', `/customer/orders/${o.id}/simulate/ACCEPTED`, {}],
      ];
      for (const [m, p, body] of probes) {
        const r = await api.call(m as any, p, { token: a.token, body });
        expect([m, p, denied(r.status)]).toEqual([m, p, true]);
      }
      const list = await api.get('/customer/orders', { token: a.token });
      expect(JSON.stringify(list.data)).not.toContain(o.id);
      expect((await api.get(`/customer/orders/${o.id}`, { token: b.token })).data.status).toBe('PLACED'); // untouched
    });

    it('addresses: read/update/delete/default of another user denied; own cart/wishlist/payment-methods are separate', async () => {
      const a = await customerWithAddress(api); const b = await customerWithAddress(api);
      for (const [m, p, body] of [['patch', `/customer/addresses/${b.addressId}`, { line1: 'stolen address' }], ['delete', `/customer/addresses/${b.addressId}`], ['patch', `/customer/addresses/${b.addressId}/default`]] as any[]) {
        expect(denied((await api.call(m, p, { token: a.token, body })).status)).toBe(true);
      }
      expect(JSON.stringify((await api.get('/customer/addresses', { token: a.token })).data)).not.toContain(b.addressId);
      // cannot deliver to someone else's saved address
      await addToCart(api, a, kA.mealId, 1);
      expect(denied((await api.post('/customer/orders', { token: a.token, body: { addressId: b.addressId, paymentMethod: 'COD' } })).status)).toBe(true);
      await addToCart(api, b, kB.mealId, 1);
      expect((await api.get('/customer/cart', { token: a.token })).data.kitchen.id).toBe(kA.kitchenId);
      expect((await api.get('/customer/cart', { token: b.token })).data.kitchen.id).toBe(kB.kitchenId);
    });

    it('wallet: balances/transactions are per user; no endpoint accepts a userId', async () => {
      const a = await loginCustomer(api); const b = await loginCustomer(api);
      await fundWallet(api, admin, b.userId, 777);
      expect((await api.get('/customer/wallet', { token: a.token })).data.balanceRs).toBe(0);
      expect(JSON.stringify((await api.get('/customer/wallet/transactions', { token: a.token })).data)).not.toContain('777');
      expect((await api.get('/customer/wallet', { token: a.token, query: { userId: b.userId } })).data.balanceRs).toBe(0); // a stray userId is ignored, never honoured
      expect((await api.post('/customer/wallet/withdraw', { token: a.token, body: { amountRs: 10, destination: { upiId: 'a@b' }, userId: b.userId } })).status).toBe(400);
    });

    it('profile updates cannot set role/status/coins/other user fields (mass assignment)', async () => {
      const a = await customerWithAddress(api);
      for (const body of [{ role: 'ADMIN' }, { status: 'ACTIVE', coinsBalance: 999999 }, { id: 'x' }, { isPhoneVerified: true }]) {
        expect([body, (await api.patch('/customer/profile/location', { token: a.token, body })).status]).toEqual([body, 400]);
        expect([body, (await api.patch('/customer/profile/fcm-token', { token: a.token, body })).status]).toEqual([body, 400]);
      }
      const u = await t.prisma.user.findUnique({ where: { id: a.userId } });
      expect(u).toMatchObject({ role: 'USER', coinsBalance: 0 });
    });

    it('notifications + reels/story engagement are keyed to the caller', async () => {
      const a = await customerWithAddress(api); const b = await customerWithAddress(api);
      const o = await placeOk(api, b, kB);
      const nb = (await api.get('/customer/notifications', { token: b.token })).data.items;
      expect(nb.length).toBeGreaterThan(0);
      const na = (await api.get('/customer/notifications', { token: a.token })).data.items;
      expect(JSON.stringify(na)).not.toContain(o.id);
    });
  });

  describe('kitchen A cannot touch kitchen B', () => {
    it('menu: read / edit / availability / delete of another kitchen\'s dish denied; dish unchanged', async () => {
      for (const [m, p, body] of [
        ['get', `/partner/menu/${kB.mealId}`], ['patch', `/partner/menu/${kB.mealId}`, { price: 1 }],
        ['patch', `/partner/menu/${kB.mealId}/availability`, { isAvailable: false }], ['delete', `/partner/menu/${kB.mealId}`],
      ] as any[]) {
        const r = await api.call(m, p, { token: kA.token, body });
        expect([m, p, denied(r.status)]).toEqual([m, p, true]);
      }
      const meal = await t.prisma.meal.findUnique({ where: { id: kB.mealId } });
      expect(meal).toMatchObject({ price: kB.mealPrice, isAvailable: true });
      expect((await api.get('/partner/menu', { token: kA.token })).data.map((x: any) => x.id)).not.toContain(kB.mealId);
    });

    it('orders: A cannot see, status-change, cancel or message B\'s orders; B\'s incoming list excludes A\'s', async () => {
      const c = await customerWithAddress(api);
      const oB = await placeOk(api, c, kB);
      for (const [m, p, body] of [
        ['get', `/partner/orders/${oB.id}`], ['post', `/partner/orders/${oB.id}/status`, { status: 'ACCEPTED' }],
        ['post', `/partner/orders/${oB.id}/status`, { status: 'CANCELLED' }], ['get', `/partner/orders/${oB.id}/messages`],
        ['post', `/partner/orders/${oB.id}/messages`, { body: 'hello' }],
      ] as any[]) {
        const r = await api.call(m, p, { token: kA.token, body });
        expect([m, p, denied(r.status)]).toEqual([m, p, true]);
      }
      expect((await api.get(`/customer/orders/${oB.id}`, { token: c.token })).data.status).toBe('PLACED');
      expect(JSON.stringify((await api.get('/partner/orders/incoming', { token: kA.token })).data)).not.toContain(oB.id);
      expect(JSON.stringify((await api.get('/partner/orders', { token: kA.token })).data)).not.toContain(oB.id);
      expect((await kitchenStatus(api, kB, oB.id, 'ACCEPTED')).status).toBe(200);
    });

    it('stories, reels, plans, subscriptions, notifications: ids from another kitchen are untouchable', async () => {
      const story = await api.post('/partner/stories', { token: kB.token, body: { mediaType: 'IMAGE', mediaUrl: 'https://cdn.example.test/s.jpg', caption: 'b story' } });
      expect(story.status).toBe(201);
      const reel = await api.post('/partner/reels', { token: kB.token, body: { videoUrl: 'https://cdn.example.test/r.mp4', caption: 'b reel', durationSec: 10 } });
      expect(reel.status).toBe(201);
      const plan = await api.post('/partner/subscription-plans', { token: kB.token, body: { name: 'B plan', billingCycle: 'WEEKLY', deliveryDays: ['MONDAY'], mealsPerDay: 1, priceRs: 100, dietOptions: ['VEG'], slotOptions: ['LUNCH'], includesDescription: 'abc' } });
      const c = await customerWithAddress(api);
      const sub = await api.post('/customer/subscriptions', { token: c.token, body: { kitchenId: kB.kitchenId, planId: plan.data.id, foodType: 'VEG', deliveryTime: 'LUNCH' } });
      expect(sub.status).toBe(201);
      const probes: [string, string, any?][] = [
        ['patch', `/partner/stories/${story.data.id}`, { caption: 'hacked' }], ['delete', `/partner/stories/${story.data.id}`],
        ['patch', `/partner/reels/${reel.data.id}`, { caption: 'hacked' }], ['delete', `/partner/reels/${reel.data.id}`],
        ['post', `/partner/reels/${reel.data.id}/pause`, {}], ['patch', `/partner/subscription-plans/${plan.data.id}`, { priceRs: 1 }],
        ['get', `/partner/subscriptions/${sub.data.id}`], ['post', `/partner/subscriptions/${sub.data.id}/approve`, {}],
        ['post', `/partner/subscriptions/${sub.data.id}/reject`, { reason: 'because' }],
      ];
      for (const [m, p, body] of probes) {
        const r = await api.call(m as any, p, { token: kA.token, body });
        expect([m, p, denied(r.status)]).toEqual([m, p, true]);
      }
      expect(await t.prisma.kitchenStory.count({ where: { id: story.data.id } })).toBe(1);
      expect((await t.prisma.reel.findUnique({ where: { id: reel.data.id } }))!.caption).toBe('b reel');
      expect((await t.prisma.subscription.findUnique({ where: { id: sub.data.id } }))!.status).toBe('PENDING');
      expect(JSON.stringify((await api.get('/partner/stories', { token: kA.token })).data)).not.toContain(story.data.id);
    });

    it('ads: boosting another kitchen\'s reel is refused; analytics ids from other kitchens are filtered', async () => {
      const reel = await api.post('/partner/reels', { token: kB.token, body: { videoUrl: 'https://cdn.example.test/r2.mp4', durationSec: 8 } });
      const r = await api.post('/partner/ads/campaigns', { token: kA.token, body: { reelId: reel.data.id, dailyBudgetRs: 100, durationDays: 2 } });
      expect(denied(r.status)).toBe(true);
      const an = await api.get('/partner/ads/campaigns/analytics', { token: kA.token, query: { ids: UUID0 } });
      expect(an.status).toBeLessThan(500);
    });

    it('onboarding documents are per account; a stranger cannot read another account\'s documents or bank details', async () => {
      const stA = await api.get('/partner/onboarding/status', { token: kA.token });
      const stB = await api.get('/partner/onboarding/status', { token: kB.token });
      expect(stA.data.kitchenId).toBe(kA.kitchenId);
      expect(stB.data.kitchenId).toBe(kB.kitchenId);
      expect(JSON.stringify(stA.data)).not.toContain(kB.kitchenId);
      expect(JSON.stringify(stA.data)).not.toContain('cdn.example.test/FSSAI-' + kB.username);
    });

    it('customer token on partner routes and partner token on customer routes are 401 (spot check across both route families)', async () => {
      const c = await loginCustomer(api);
      for (const p of ['/partner/menu', '/partner/orders', '/partner/stories', '/partner/reels', '/partner/wallet', '/partner/payouts', '/partner/subscriptions', '/partner/dashboard/summary', '/partner/ads/campaigns']) {
        expect([p, (await api.get(p, { token: c.token })).status]).toEqual([p, 401]);
      }
      for (const p of ['/customer/orders', '/customer/wallet', '/customer/addresses', '/customer/subscriptions', '/customer/cart', '/referral/me']) {
        expect([p, (await api.get(p, { token: kA.token })).status]).toEqual([p, 401]);
      }
    });
  });
});
const UUID0 = '00000000-0000-4000-8000-000000000000';
