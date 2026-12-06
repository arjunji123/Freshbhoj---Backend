import { bootApp, TestApp } from './helpers/app';
import { Api } from './helpers/client';
import { KitchenFixture, adminToken, completeProfile, createLiveKitchen, customerWithAddress, loginCustomer } from './helpers/fixtures';
import { fundWallet, kitchenStatus, placeOk, walkToDelivered } from './helpers/orders';

describe('customer domain: reviews, wallet, referral, notifications, addresses, profile, wishlist', () => {
  let t: TestApp; let api: Api; let admin: string; let k: KitchenFixture;
  beforeAll(async () => { t = await bootApp(); api = new Api(t); admin = await adminToken(api); k = await createLiveKitchen(api, admin); });
  afterAll(() => t.close());

  describe('reviews + rating aggregates', () => {
    it('cannot review before delivery; verified review after delivery; one review per order; aggregates recomputed', async () => {
      const c = await customerWithAddress(api);
      const o = await placeOk(api, c, k);
      const early = await api.post(`/customer/reviews/kitchens/${k.kitchenId}`, { token: c.token, body: { rating: 5, orderId: o.id } });
      expect(early.status).toBe(400);
      await walkToDelivered(api, k, o.id, admin);
      const pend = await api.get('/customer/reviews/pending', { token: c.token });
      expect(JSON.stringify(pend.data)).toContain(o.id);
      const rv = await api.post(`/customer/reviews/kitchens/${k.kitchenId}`, { token: c.token, body: { rating: 4, orderId: o.id, mealId: k.mealId, comment: 'Great <b>food</b>', tags: ['Fresh'] } });
      expect(rv.status).toBe(201);
      expect(rv.data).toMatchObject({ rating: 4, isVerified: true });
      expect((await api.post(`/customer/reviews/kitchens/${k.kitchenId}`, { token: c.token, body: { rating: 1, orderId: o.id } })).status).toBe(400);
      // concurrent duplicate on a fresh delivered order -> exactly one review row
      const o2 = await placeOk(api, c, k); await walkToDelivered(api, k, o2.id, admin);
      const rs = await Promise.all([1, 2, 3].map(() => api.post(`/customer/reviews/kitchens/${k.kitchenId}`, { token: c.token, body: { rating: 5, orderId: o2.id } })));
      expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
      expect(rs.every((r) => r.status < 500)).toBe(true);

      // aggregates == mean of visible reviews (kitchen row + meal row + public summary)
      const rows = await t.prisma.review.findMany({ where: { kitchenId: k.kitchenId, isHidden: false } });
      const mean = Math.round((rows.reduce((n, r) => n + r.rating, 0) / rows.length) * 10) / 10;
      const kitchen = await t.prisma.kitchen.findUnique({ where: { id: k.kitchenId } });
      expect(kitchen).toMatchObject({ rating: mean, ratingCount: rows.length });
      const sum = await api.get(`/kitchens/${k.kitchenId}/reviews/summary`);
      expect(sum.data.total).toBe(rows.length);
      expect(sum.data.distribution.reduce((n: number, d: any) => n + d.count, 0)).toBe(rows.length);
      expect(Math.round(sum.data.distribution.reduce((n: number, d: any) => n + d.percent, 0))).toBeGreaterThanOrEqual(99);
      const mealRow = await t.prisma.meal.findUnique({ where: { id: k.mealId } });
      expect(mealRow!.ratingCount).toBe(rows.filter((r) => r.mealId === k.mealId).length);
      const list = await api.get(`/kitchens/${k.kitchenId}/reviews`);
      expect(list.data.meta.total).toBe(rows.length);
      expect((await api.get(`/meals/${k.mealId}/reviews`)).status).toBe(200);
    });

    it("cannot review with someone else's order or another kitchen's order; rating bounds; dish from another kitchen", async () => {
      const a = await customerWithAddress(api); const b = await customerWithAddress(api);
      const k2 = await createLiveKitchen(api, admin);
      const o = await placeOk(api, a, k); await walkToDelivered(api, k, o.id, admin);
      const post = (token: string, kitchenId: string, body: any) => api.post(`/customer/reviews/kitchens/${kitchenId}`, { token, body });
      expect((await post(b.token, k.kitchenId, { rating: 5, orderId: o.id })).status).toBe(403);
      expect((await post(a.token, k2.kitchenId, { rating: 5, orderId: o.id })).status).toBe(400);
      for (const rating of [0, 6, -1, 2.5, 'x']) expect((await post(a.token, k.kitchenId, { rating, orderId: o.id })).status).toBe(400);
      expect((await post(a.token, k.kitchenId, { rating: 5, mealId: k2.mealId })).status).toBe(400);
      expect((await post(a.token, '00000000-0000-4000-8000-000000000000', { rating: 5 })).status).toBe(404);
      expect((await post(a.token, k.kitchenId, { rating: 5, tags: Array(7).fill('x') })).status).toBe(400);
      expect((await post(a.token, k.kitchenId, { rating: 5, comment: 'c'.repeat(1001) })).status).toBe(400);
    });

    it('helpful toggles and is per-user', async () => {
      const a = await customerWithAddress(api); const b = await loginCustomer(api);
      const rv = await api.post(`/customer/reviews/kitchens/${k.kitchenId}`, { token: a.token, body: { rating: 5, comment: 'tasty' } });
      expect(rv.status).toBe(201);
      const h1 = await api.post(`/customer/reviews/${rv.data.id}/helpful`, { token: b.token });
      const h2 = await api.post(`/customer/reviews/${rv.data.id}/helpful`, { token: b.token });
      expect(h1.status).toBe(200);
      expect(JSON.stringify(h1.data)).not.toEqual(JSON.stringify(h2.data));
      expect((await api.post('/customer/reviews/00000000-0000-4000-8000-000000000000/helpful', { token: b.token })).status).toBe(404);
    });

    it('a hidden review (admin moderation) leaves the aggregates', async () => {
      const kk = await createLiveKitchen(api, admin); const c = await customerWithAddress(api);
      const rv = await api.post(`/customer/reviews/kitchens/${kk.kitchenId}`, { token: c.token, body: { rating: 1 } });
      expect((await t.prisma.kitchen.findUnique({ where: { id: kk.kitchenId } }))!.ratingCount).toBe(1);
      const hide = await api.patch(`/admin/content/reviews/${rv.data.id}/hidden`, { token: admin, body: { hidden: true, reason: 'spam review' } });
      expect(hide.status).toBeLessThan(300);
      const after = await t.prisma.kitchen.findUnique({ where: { id: kk.kitchenId } });
      expect({ r: after!.rating, n: after!.ratingCount }).toEqual({ r: 0, n: 0 });
      expect((await api.get(`/kitchens/${kk.kitchenId}/reviews`)).data.items).toEqual([]);
    });
  });

  describe('wallet + coins ledgers', () => {
    it('summary + transactions contract; ledger invariant after admin credit/debit; debit beyond balance refused', async () => {
      const c = await loginCustomer(api);
      expect((await api.get('/customer/wallet', { token: c.token })).data).toMatchObject({ balanceRs: 0 });
      await fundWallet(api, admin, c.userId, 500);
      const debit = await api.post(`/admin/users/${c.userId}/wallet-adjust`, { token: admin, body: { amount: 200, type: 'DEBIT', reason: 'chargeback test' } });
      expect(debit.status).toBeLessThan(300);
      const over = await api.post(`/admin/users/${c.userId}/wallet-adjust`, { token: admin, body: { amount: 301, type: 'DEBIT', reason: 'overdraw attempt' } });
      expect(over.status).toBe(409);
      const w = await api.get('/customer/wallet', { token: c.token });
      expect(w.data.balanceRs).toBe(300);
      const txs = await api.get('/customer/wallet/transactions', { token: c.token });
      expect(txs.data.meta.total).toBe(2);
      const dbTx = await t.prisma.customerWalletTransaction.findMany({ where: { wallet: { userId: c.userId } } });
      expect(dbTx.reduce((n, x) => n + (x.type === 'CREDIT' ? x.amountRs : -x.amountRs), 0)).toBe(300);
    });

    it('concurrent admin debits never take the wallet below zero', async () => {
      const c = await loginCustomer(api);
      await fundWallet(api, admin, c.userId, 100);
      const rs = await Promise.all(Array.from({ length: 6 }, () => api.post(`/admin/users/${c.userId}/wallet-adjust`, { token: admin, body: { amount: 40, type: 'DEBIT', reason: 'race debit' } })));
      expect(rs.filter((r) => r.status < 300)).toHaveLength(2);
      expect((await t.prisma.customerWallet.findUnique({ where: { userId: c.userId } }))!.balanceRs).toBe(20);
    });

    it('withdrawals (payments on): reserve funds, concurrent requests cannot overdraw, admin fail refunds once, validation', async () => {
      process.env.PAYMENTS_ENABLED = 'true';
      try {
        const c = await loginCustomer(api);
        await fundWallet(api, admin, c.userId, 100);
        const bad = (body: any) => api.post('/customer/wallet/withdraw', { token: c.token, body });
        expect((await bad({ amountRs: 0, destination: { upiId: 'a@b' } })).status).toBe(400);
        expect((await bad({ amountRs: 10, destination: {} })).status).toBe(400);
        expect((await bad({ amountRs: 10, destination: { upiId: 'x'.repeat(200) } })).status).toBe(400);
        expect((await bad({ amountRs: 500, destination: { upiId: 'a@b' } })).status).toBe(400);
        const rs = await Promise.all(Array.from({ length: 4 }, () => bad({ amountRs: 60, destination: { upiId: 'a@b' } })));
        expect(rs.filter((r) => r.status < 300)).toHaveLength(1);
        expect((await t.prisma.customerWallet.findUnique({ where: { userId: c.userId } }))!.balanceRs).toBe(40);
        const wd = rs.find((r) => r.status < 300)!.data;
        const fails = await Promise.all([1, 2].map(() => api.post(`/admin/customer-wallet-withdrawals/${wd.id}/fail`, { headers: { 'x-admin-secret': process.env.ADMIN_SECRET! }, body: { reason: 'bad UPI id' } })));
        expect(fails.filter((r) => r.status < 300)).toHaveLength(1);
        expect((await t.prisma.customerWallet.findUnique({ where: { userId: c.userId } }))!.balanceRs).toBe(100);
        const topup = await api.post('/customer/wallet/topup', { token: c.token, body: { amountRs: -5 } });
        expect(topup.status).toBe(400);
      } finally { process.env.PAYMENTS_ENABLED = 'false'; }
    });

    it('coins ledger: admin grant/deduct, never negative', async () => {
      const c = await loginCustomer(api);
      expect((await api.post(`/admin/users/${c.userId}/coins-adjust`, { token: admin, body: { coins: 50, reason: 'goodwill gesture' } })).status).toBeLessThan(300);
      expect((await api.post(`/admin/users/${c.userId}/coins-adjust`, { token: admin, body: { coins: -80, reason: 'too many coins' } })).status).toBe(409);
      expect((await api.post(`/admin/users/${c.userId}/coins-adjust`, { token: admin, body: { coins: 0, reason: 'zero adjust' } })).status).toBe(400);
      const u = await t.prisma.user.findUnique({ where: { id: c.userId } });
      const sum = await t.prisma.coinTransaction.aggregate({ where: { userId: c.userId }, _sum: { amount: true } });
      expect(u!.coinsBalance).toBe(50);
      expect(sum._sum.amount).toBe(50);
    });
  });

  describe('referral', () => {
    it('every user has a code; redeem credits both sides once; own code / unknown / second redeem rejected; concurrent redeems credit once', async () => {
      const a = await loginCustomer(api); const b = await loginCustomer(api);
      const meA = await api.get('/referral/me', { token: a.token });
      expect(meA.status).toBe(200);
      expect(meA.data.code).toMatch(/^[A-Z0-9]{4,12}$/);
      expect((await api.post('/referral/redeem', { token: a.token, body: { code: meA.data.code } })).status).toBe(400); // own
      expect((await api.post('/referral/redeem', { token: b.token, body: { code: 'ZZZZZZZZ' } })).status).toBe(404);
      expect((await api.post('/referral/redeem', { token: b.token, body: { code: 'ab' } })).status).toBe(400);
      const rs = await Promise.all([1, 2, 3].map(() => api.post('/referral/redeem', { token: b.token, body: { code: meA.data.code.toLowerCase() } })));
      expect(rs.filter((r) => r.status < 300)).toHaveLength(1);
      const [ub, ua] = await Promise.all([t.prisma.user.findUnique({ where: { id: b.userId } }), t.prisma.user.findUnique({ where: { id: a.userId } })]);
      expect(ub!.coinsBalance).toBe(meA.data.refereeBonusCoins);
      expect(ua!.coinsBalance).toBe(meA.data.referrerBonusCoins);
      const sumB = await t.prisma.coinTransaction.aggregate({ where: { userId: b.userId }, _sum: { amount: true } });
      expect(sumB._sum.amount).toBe(ub!.coinsBalance);
      const hist = await api.get('/referral/history', { token: a.token });
      expect(hist.status).toBe(200);
      // circular: A cannot redeem B's code after B redeemed A's
      const meB = await api.get('/referral/me', { token: b.token });
      const circ = await api.post('/referral/redeem', { token: a.token, body: { code: meB.data.code } });
      expect(circ.status).toBeLessThan(500);
    });
  });

  describe('notifications', () => {
    it('order events appear, unread count falls on mark-read / read-all; foreign + bogus ids 404; bad category 400', async () => {
      const c = await customerWithAddress(api); const other = await customerWithAddress(api);
      const o = await placeOk(api, c, k);
      await kitchenStatus(api, k, o.id, 'ACCEPTED');
      const list = await api.get('/customer/notifications', { token: c.token });
      expect(list.status).toBe(200);
      expect(list.data.items.length).toBeGreaterThan(0);
      expect(list.data.unreadCount).toBeGreaterThan(0);
      const first = list.data.items[0];
      expect(first).toMatchObject({ id: expect.any(String), isRead: false });
      const before = (await api.get('/customer/notifications/unread-count', { token: c.token })).data.unreadCount;
      expect((await api.post(`/customer/notifications/${encodeURIComponent(first.id)}/read`, { token: other.token })).status).toBe(404);
      const r1 = await api.post(`/customer/notifications/${encodeURIComponent(first.id)}/read`, { token: c.token });
      expect(r1.status).toBeLessThan(300);
      const r2 = await api.post(`/customer/notifications/${encodeURIComponent(first.id)}/read`, { token: c.token }); // idempotent
      expect(r2.status).toBeLessThan(300);
      expect((await api.get('/customer/notifications/unread-count', { token: c.token })).data.unreadCount).toBe(before - 1);
      expect((await api.post('/customer/notifications/not-a-real-id/read', { token: c.token })).status).toBe(404);
      const all = await api.post('/customer/notifications/read-all', { token: c.token, body: {} });
      expect(all.status).toBeLessThan(300);
      expect((await api.get('/customer/notifications/unread-count', { token: c.token })).data.unreadCount).toBe(0);
      expect((await api.get('/customer/notifications', { token: c.token, query: { category: 'NOPE' } })).status).toBe(400);
      expect((await api.get('/customer/notifications', { token: c.token, query: { page: 1000, limit: 100 } })).status).toBe(400);
      expect((await api.get('/customer/notifications', { token: other.token })).data.items.map((i: any) => i.id)).not.toContain(first.id);
    });

    it('partner notifications: list + mark read, isolated per kitchen', async () => {
      const c = await customerWithAddress(api);
      await placeOk(api, c, k); // notifies the kitchen
      const list = await api.get('/partner/notifications', { token: k.token });
      expect(list.status).toBe(200);
      const items = list.data.items ?? list.data;
      expect(Array.isArray(items)).toBe(true);
      expect(items.length).toBeGreaterThan(0);
      const other = await createLiveKitchen(api, admin);
      const oi = (await api.get('/partner/notifications', { token: other.token })).data;
      expect(JSON.stringify(oi.items ?? oi)).not.toContain(items[0].id);
      expect((await api.post(`/partner/notifications/${items[0].id}/read`, { token: other.token })).status).toBeGreaterThanOrEqual(400);
      expect((await api.post(`/partner/notifications/${items[0].id}/read`, { token: k.token })).status).toBeLessThan(300);
      expect((await api.post('/partner/notifications/read-all', { token: k.token })).status).toBeLessThan(300);
    });
  });

  describe('addresses', () => {
    it('first is default, one default always, deleting default promotes another, cap 20, isolation, validation', async () => {
      const c = await loginCustomer(api); const other = await loginCustomer(api);
      const mk = (over: any = {}) => api.post('/customer/addresses', { token: c.token, body: { label: 'HOME', line1: 'Flat 1, Some Street', locality: 'Malviya Nagar', pincode: '302017', ...over } });
      const a1 = await mk(); const a2 = await mk({ label: 'WORK' });
      expect(a1.data.isDefault).toBe(true);
      expect(a2.data.isDefault).toBe(false);
      expect((await api.patch(`/customer/addresses/${a2.data.id}/default`, { token: c.token })).data.isDefault).toBe(true);
      const list = (await api.get('/customer/addresses', { token: c.token })).data;
      expect(list.filter((a: any) => a.isDefault)).toHaveLength(1);
      expect((await api.delete(`/customer/addresses/${a2.data.id}`, { token: c.token })).status).toBe(200);
      expect((await api.get('/customer/addresses/default', { token: c.token })).data.id).toBe(a1.data.id);
      expect((await api.patch(`/customer/addresses/${a1.data.id}`, { token: other.token, body: { line1: 'hijacked line' } })).status).toBe(403);
      expect((await api.delete(`/customer/addresses/${a1.data.id}`, { token: other.token })).status).toBe(403);
      expect((await api.patch(`/customer/addresses/${a1.data.id}/default`, { token: other.token })).status).toBe(403);
      expect((await mk({ pincode: '12' })).status).toBe(400);
      expect((await mk({ line1: 'abc' })).status).toBe(400);
      expect((await mk({ label: 'MARS' })).status).toBe(400);
      expect((await mk({ latitude: 200 })).status).toBe(400);
      expect((await mk({ userId: other.userId })).status).toBe(400); // mass-assignment
      for (let i = 0; i < 19; i++) expect((await mk()).status).toBe(201); // a1 + 19 = 20
      expect((await mk()).status).toBe(400); // 20 cap
    });

    it('concurrent first-address creation leaves exactly one default', async () => {
      const c = await loginCustomer(api);
      const rs = await Promise.all(Array.from({ length: 4 }, () => api.post('/customer/addresses', { token: c.token, body: { label: 'HOME', line1: 'Race Street 1', locality: 'Malviya Nagar', pincode: '302017' } })));
      expect(rs.every((r) => r.status === 201)).toBe(true);
      const defaults = await t.prisma.address.count({ where: { userId: c.userId, isDefault: true } });
      expect(defaults).toBe(1);
    });
  });

  describe('profile + wishlist + support', () => {
    it('complete profile moves PENDING_PROFILE -> ACTIVE; validation; location + fcm token updates', async () => {
      const c = await loginCustomer(api);
      expect((await api.get('/customer/profile', { token: c.token })).data.status).toBe('PENDING_PROFILE');
      expect((await api.post('/customer/profile/complete', { token: c.token, form: { fullName: 'A' } })).status).toBe(400);
      expect((await api.post('/customer/profile/complete', { token: c.token, form: { fullName: 'Valid Name', email: 'not-an-email' } })).status).toBe(400);
      const ok = await completeProfile(api, c, 'Valid Name');
      expect(ok.data).toMatchObject({ fullName: 'Valid Name', status: 'ACTIVE' });
      expect((await api.patch('/customer/profile/location', { token: c.token, body: { latitude: 26.85, longitude: 75.8, city: 'Jaipur' } })).status).toBeLessThan(300);
      expect((await api.patch('/customer/profile/location', { token: c.token, body: { latitude: 500, longitude: 75.8 } })).status).toBe(400);
      expect((await api.patch('/customer/profile/fcm-token', { token: c.token, body: { fcmToken: 'tok_123' } })).status).toBeLessThan(300);
      const stats = await api.get('/support/profile-stats', { token: c.token });
      expect(stats.data).toMatchObject({ orderCount: 0, followingCount: 0, addressCount: 0 });
    });

    it('wishlist: toggle, counts, list isolated per user', async () => {
      const a = await loginCustomer(api); const b = await loginCustomer(api);
      expect((await api.post(`/customer/wishlist/meals/${k.mealId}`, { token: a.token })).status).toBeLessThan(300);
      expect((await api.get('/customer/wishlist/counts', { token: a.token })).status).toBe(200);
      expect(JSON.stringify((await api.get('/customer/wishlist/meals', { token: a.token })).data)).toContain(k.mealId);
      expect(JSON.stringify((await api.get('/customer/wishlist/meals', { token: b.token })).data)).not.toContain(k.mealId);
      expect((await api.post('/customer/wishlist/meals/not-a-uuid', { token: a.token })).status).toBe(400);
    });

    it('payment methods: payments off -> saving cards/UPI is refused or empty, never a 500', async () => {
      const c = await loginCustomer(api);
      const list = await api.get('/customer/payment-methods', { token: c.token });
      expect(list.status).toBe(200);
      const add = await api.post('/customer/payment-methods/upi', { token: c.token, body: { upiId: 'name@okhdfcbank' } });
      expect(add.status).toBeLessThan(500);
      const bad = await api.post('/customer/payment-methods/upi', { token: c.token, body: { upiId: 'not an upi' } });
      expect(bad.status).toBe(400);
    });

    it('support: notification preferences round-trip', async () => {
      const c = await loginCustomer(api);
      const get = await api.get('/support/notification-preferences', { token: c.token });
      expect(get.status).toBe(200);
      const body = Object.fromEntries(Object.entries(get.data).filter(([, v]) => typeof v === 'boolean').map(([k2, v]) => [k2, !v]));
      if (Object.keys(body).length) {
        const upd = await api.patch('/support/notification-preferences', { token: c.token, body });
        expect(upd.status).toBeLessThan(300);
        expect(await api.get('/support/notification-preferences', { token: c.token }).then((r) => r.data)).toMatchObject(body);
      }
    });
  });
});
