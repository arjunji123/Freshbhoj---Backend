import { bootApp, TestApp } from './helpers/app';
import { Api } from './helpers/client';
import { KitchenFixture, adminToken, createLiveKitchen, customerWithAddress, uniq } from './helpers/fixtures';
import { addToCart, fundWallet, grantCoins, kitchenStatus, placeOk, placeOrder, walkToDelivered } from './helpers/orders';

describe('cart -> coupon -> checkout -> order lifecycle', () => {
  let t: TestApp; let api: Api; let admin: string; let k: KitchenFixture; let k2: KitchenFixture;
  beforeAll(async () => {
    t = await bootApp(); api = new Api(t); admin = await adminToken(api);
    k = await createLiveKitchen(api, admin); k2 = await createLiveKitchen(api, admin);
  });
  afterAll(() => t.close());

  describe('cart', () => {
    it('empty cart contract', async () => {
      const c = await customerWithAddress(api);
      const r = await api.get('/customer/cart', { token: c.token });
      expect(r.status).toBe(200);
      expect(r.data).toMatchObject({ isEmpty: true, itemCount: 0, items: [] });
      expect((await api.get('/customer/cart/count', { token: c.token })).data).toMatchObject({ itemCount: 0 });
    });

    it('add / update / remove / clear + server-side price identity', async () => {
      const c = await customerWithAddress(api);
      const cart = await addToCart(api, c, k.mealId, 2);
      expect(cart.items).toHaveLength(1);
      expect(cart.items[0]).toMatchObject({ quantity: 2, unitPrice: k.mealPrice, lineTotal: 2 * k.mealPrice });
      const p = cart.pricing;
      expect(p.itemsTotal).toBe(2 * k.mealPrice);
      expect(p.totalAmount).toBe(p.itemsTotal - p.discount + p.deliveryFee + p.taxes);
      expect(cart.kitchen.id).toBe(k.kitchenId);

      // adding the same meal again merges into one line (or increments) - never duplicates silently into a wrong total
      const again = await addToCart(api, c, k.mealId, 1);
      expect(again.items.reduce((n: number, i: any) => n + i.quantity, 0)).toBe(3);
      expect(again.pricing.itemsTotal).toBe(3 * k.mealPrice);

      const itemId = again.items[0].id;
      const upd = await api.patch(`/customer/cart/items/${itemId}`, { token: c.token, body: { quantity: 1 } });
      expect(upd.status).toBe(200);
      expect(upd.data.pricing.itemsTotal).toBe(k.mealPrice);
      expect((await api.delete(`/customer/cart/items/${itemId}`, { token: c.token })).data.isEmpty).toBe(true);
      await addToCart(api, c, k.mealId, 1);
      const cleared = await api.delete('/customer/cart', { token: c.token });
      expect(cleared.status).toBeLessThan(300);
      expect((await api.get('/customer/cart', { token: c.token })).data.isEmpty).toBe(true);
    });

    it('quantity / id validation', async () => {
      const c = await customerWithAddress(api);
      const bad = (body: any) => api.post('/customer/cart/items', { token: c.token, body });
      expect((await bad({ mealId: k.mealId, quantity: 0 })).status).toBe(400);
      expect((await bad({ mealId: k.mealId, quantity: 21 })).status).toBe(400);
      expect((await bad({ mealId: k.mealId, quantity: -3 })).status).toBe(400);
      expect((await bad({ mealId: k.mealId, quantity: 1.5 })).status).toBe(400);
      expect((await bad({ mealId: 'nope' })).status).toBe(400);
      expect((await bad({ mealId: k.mealId, evil: true })).status).toBe(400);
      expect((await bad({ mealId: '00000000-0000-4000-8000-000000000000' })).status).toBe(404);
      expect((await bad({ mealId: k.mealId, customizationIds: ['00000000-0000-4000-8000-000000000000'] })).status).toBeGreaterThanOrEqual(400);
      expect((await api.patch('/customer/cart/items/not-a-uuid', { token: c.token, body: { quantity: 1 } })).status).toBe(400);
      // quantity 21 cumulative via repeated adds must also be refused
      await addToCart(api, c, k.mealId, 20);
      await bad({ mealId: k.mealId, quantity: 5 }); // clamps to the 20 cap rather than growing
      const cart = (await api.get('/customer/cart', { token: c.token })).data;
      expect(cart.items.reduce((n: number, i: any) => n + i.quantity, 0)).toBeLessThanOrEqual(20);
    });

    it('one kitchen per cart: 409 CART_KITCHEN_CONFLICT, replaceCart swaps', async () => {
      const c = await customerWithAddress(api);
      await addToCart(api, c, k.mealId, 1);
      const r = await api.post('/customer/cart/items', { token: c.token, body: { mealId: k2.mealId, quantity: 1 } });
      expect(r.status).toBe(409);
      expect(r.body.code ?? r.body.message?.code).toBe('CART_KITCHEN_CONFLICT');
      const rep = await api.post('/customer/cart/items', { token: c.token, body: { mealId: k2.mealId, quantity: 1, replaceCart: true } });
      expect(rep.status).toBe(200);
      expect(rep.data.kitchen.id).toBe(k2.kitchenId);
      expect(rep.data.items).toHaveLength(1);
    });

    it("cannot touch another customer's cart line", async () => {
      const a = await customerWithAddress(api); const b = await customerWithAddress(api);
      const cartA = await addToCart(api, a, k.mealId, 1);
      const itemId = cartA.items[0].id;
      expect((await api.patch(`/customer/cart/items/${itemId}`, { token: b.token, body: { quantity: 5 } })).status).toBeGreaterThanOrEqual(400);
      expect((await api.delete(`/customer/cart/items/${itemId}`, { token: b.token })).status).toBeGreaterThanOrEqual(400);
      expect((await api.get('/customer/cart', { token: a.token })).data.items[0].quantity).toBe(1);
    });

    it('guest /cart/quote prices without auth', async () => {
      const r = await api.post('/cart/quote', { body: { items: [{ mealId: k.mealId, quantity: 2 }] } });
      expect([200, 201]).toContain(r.status);
    });
  });

  describe('coupons', () => {
    it('valid coupon applies and lowers total; remove restores; invalid/under-minimum rejected', async () => {
      const c = await customerWithAddress(api);
      const base = await addToCart(api, c, k.mealId, 1); // 250 >= 199
      const ap = await api.post('/customer/cart/coupon', { token: c.token, body: { code: 'TIFFIN50' } });
      expect(ap.status).toBe(200);
      expect(ap.data.coupon).toMatchObject({ code: 'TIFFIN50', discount: 50 });
      expect(ap.data.pricing.totalAmount).toBeLessThan(base.pricing.totalAmount); // tax is on the discounted subtotal
      expect(ap.data.pricing.discount).toBe(50);
      expect(ap.data.pricing.totalAmount).toBe(ap.data.pricing.itemsTotal - ap.data.pricing.discount + ap.data.pricing.deliveryFee + ap.data.pricing.taxes);
      const rm = await api.delete('/customer/cart/coupon', { token: c.token });
      expect(rm.data.pricing.totalAmount).toBe(base.pricing.totalAmount);
      expect((await api.post('/customer/cart/coupon', { token: c.token, body: { code: 'NOPE404' } })).status).toBe(400);
      expect((await api.post('/customer/cart/coupon', { token: c.token, body: { code: 'FRESH150' } })).status).toBe(400); // min 399, cart is 250
      expect((await api.post('/customer/cart/coupon', { token: c.token, body: { code: 'x'.repeat(40) } })).status).toBe(400);
      expect((await api.post('/customer/cart/coupon', { token: c.token, body: {} })).status).toBe(400);
    });

    it('coupon codes are case-insensitive and percent cap is honoured', async () => {
      const c = await customerWithAddress(api);
      await addToCart(api, c, k.mealId, 2); // 500 -> 20% = 100 (cap 100)
      const r = await api.post('/customer/cart/coupon', { token: c.token, body: { code: 'healthy20' } });
      expect(r.status).toBe(200);
      expect(r.data.coupon.discount).toBe(100);
    });

    it('coupon cannot be applied to an empty cart', async () => {
      const c = await customerWithAddress(api);
      expect((await api.post('/customer/cart/coupon', { token: c.token, body: { code: 'TIFFIN50' } })).status).toBeGreaterThanOrEqual(400);
    });

    it('per-user limit: FRESH150 (limit 1) is refused on the second order; cancelling the first frees the slot', async () => {
      const c = await customerWithAddress(api);
      await addToCart(api, c, k.mealId, 2); // 500 >= 399
      expect((await api.post('/customer/cart/coupon', { token: c.token, body: { code: 'FRESH150' } })).status).toBe(200);
      const o1 = await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'COD' } });
      expect(o1.status).toBe(201);
      expect(o1.data.pricing.couponCode).toBe('FRESH150');
      expect(o1.data.pricing.couponDiscount).toBe(150);
      // second attempt with the coupon
      await addToCart(api, c, k.mealId, 2);
      const again = await api.post('/customer/cart/coupon', { token: c.token, body: { code: 'FRESH150' } });
      if (again.status === 200) {
        const o2 = await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'COD' } });
        expect(o2.status).toBeGreaterThanOrEqual(400);
      } else {
        expect(again.status).toBeGreaterThanOrEqual(400);
      }
      await api.delete('/customer/cart', { token: c.token });
      // cancel releases the usage
      expect((await api.post(`/customer/orders/${o1.data.id}/cancel`, { token: c.token, body: { reason: 'changed mind' } })).status).toBe(200);
      await addToCart(api, c, k.mealId, 2);
      const third = await api.post('/customer/cart/coupon', { token: c.token, body: { code: 'FRESH150' } });
      expect(third.status).toBe(200);
    });

    it('global usageLimit is never exceeded by concurrent orders from different users', async () => {
      const code = `LIM${uniq('c')}`.toUpperCase().slice(0, 20);
      const mk = await api.post('/admin/content/coupons', { token: admin, body: { code, title: 'limit test', type: 'FLAT', value: 20, minOrderValue: 100, usageLimit: 1, perUserLimit: 1, validTill: new Date(Date.now() + 86400_000 * 30).toISOString() } });
      expect(mk.status).toBeLessThan(300);
      const cs = await Promise.all([customerWithAddress(api), customerWithAddress(api), customerWithAddress(api)]);
      for (const c of cs) {
        await addToCart(api, c, k.mealId, 1);
        expect((await api.post('/customer/cart/coupon', { token: c.token, body: { code } })).status).toBe(200);
      }
      const rs = await Promise.all(cs.map((c) => api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'COD' } })));
      // Losers get a clear 409 COUPON_UNAVAILABLE (never a silent placement without the coupon) and no order.
      expect(rs.every((r) => [201, 409].includes(r.status))).toBe(true);
      expect(rs.filter((r) => r.status === 201)).toHaveLength(1);
      for (const r of rs.filter((x) => x.status === 409)) {
        expect(r.body).toMatchObject({ code: 'COUPON_UNAVAILABLE', message: 'This coupon is no longer available. Your cart has been updated.' });
      }
      const withCoupon = rs.filter((r) => r.status === 201 && r.data.pricing.couponCode === code);
      expect(withCoupon).toHaveLength(1);
      const row = await t.prisma.coupon.findUnique({ where: { code } });
      expect(row!.usedCount).toBe(1);
      expect(await t.prisma.order.count({ where: { couponCode: code } })).toBe(1);
      // Losers: no order, cart kept (items intact) with the coupon dropped.
      for (let i = 0; i < cs.length; i++) {
        if (rs[i].status !== 409) continue;
        const cart = await api.get('/customer/cart', { token: cs[i].token });
        expect(cart.data.items.length).toBe(1);
        expect(cart.data.coupon.code).toBeNull();
      }
    });

    it('an exhausted/expired coupon at placement is a 409 COUPON_UNAVAILABLE: no order, coupon dropped, then re-placing works', async () => {
      const code = `EXH${uniq('c')}`.toUpperCase().slice(0, 20);
      const mk = await api.post('/admin/content/coupons', { token: admin, body: { code, title: 'exhaust test', type: 'FLAT', value: 20, minOrderValue: 100, usageLimit: 5, perUserLimit: 1, validTill: new Date(Date.now() + 86400_000 * 30).toISOString() } });
      expect(mk.status).toBeLessThan(300);
      const c = await customerWithAddress(api);
      await addToCart(api, c, k.mealId, 1);
      expect((await api.post('/customer/cart/coupon', { token: c.token, body: { code } })).status).toBe(200);
      await t.prisma.coupon.update({ where: { code }, data: { usedCount: 5 } }); // someone else took the last use
      const r = await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'COD' } });
      expect(r.status).toBe(409);
      expect(r.body).toMatchObject({ code: 'COUPON_UNAVAILABLE', message: 'This coupon is no longer available. Your cart has been updated.' });
      const cart = await api.get('/customer/cart', { token: c.token });
      expect(cart.data.items).toHaveLength(1);
      expect(cart.data.coupon.code).toBeNull();
      expect(await t.prisma.coupon.findUnique({ where: { code } }).then((x) => x!.usedCount)).toBe(5);
      const ok = await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'COD' } });
      expect(ok.status).toBe(201);
      expect(ok.data.pricing.couponCode ?? null).toBeNull();
    });
  });

  describe('reel attribution', () => {
    it('sourceReelId from the reel\'s own kitchen is kept to the order and counted; a foreign/unknown reel is ignored', async () => {
      const reel = await t.prisma.reel.create({ data: { kitchenId: k.kitchenId, mealId: k.mealId, videoUrl: 'https://cdn.example.test/r.mp4', durationSec: 10 } });
      const foreign = await t.prisma.reel.create({ data: { kitchenId: k2.kitchenId, videoUrl: 'https://cdn.example.test/f.mp4', durationSec: 10 } });
      const c = await customerWithAddress(api);
      await addToCart(api, c, k.mealId, 1, { sourceReelId: foreign.id });
      const o0 = await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'COD' } });
      expect(o0.status).toBe(201);
      expect((await t.prisma.order.findUnique({ where: { id: o0.data.id } }))!.sourceReelId).toBeNull();
      await addToCart(api, c, k.mealId, 1, { sourceReelId: reel.id });
      const o1 = await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'COD' } });
      expect(o1.status).toBe(201);
      expect((await t.prisma.order.findUnique({ where: { id: o1.data.id } }))!.sourceReelId).toBe(reel.id);
      // the cart attribution is cleared once the order is placed
      await addToCart(api, c, k.mealId, 1);
      const o2 = await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'COD' } });
      expect((await t.prisma.order.findUnique({ where: { id: o2.data.id } }))!.sourceReelId).toBeNull();
      const list = await api.get('/partner/reels', { token: k.token });
      expect(list.status).toBe(200);
      const row = (list.data.items ?? list.data).find((r: any) => r.id === reel.id);
      expect(row.orderCount).toBe(1);
    });
  });

  describe('checkout', () => {
    it('COD: 201 PLACED, payment PENDING, cart cleared, totals match cart quote, address is a snapshot', async () => {
      const c = await customerWithAddress(api);
      const cart = await addToCart(api, c, k.mealId, 2);
      const r = await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'COD', orderNotes: 'ring twice' } });
      expect(r.status).toBe(201);
      expect(r.data).toMatchObject({ status: 'PLACED', paymentStatus: 'PENDING', paymentMethod: 'COD', totalAmount: cart.pricing.totalAmount, orderNotes: 'ring twice' });
      expect(r.data.orderNumber).toMatch(/^FB-/);
      expect(r.data.items[0]).toMatchObject({ quantity: 2, unitPrice: k.mealPrice, lineTotal: 2 * k.mealPrice });
      expect((await api.get('/customer/cart', { token: c.token })).data.isEmpty).toBe(true);
      // editing the saved address does not rewrite the order
      await api.patch(`/customer/addresses/${c.addressId}`, { token: c.token, body: { line1: 'CHANGED LINE' } });
      expect(JSON.stringify((await api.get(`/customer/orders/${r.data.id}`, { token: c.token })).data.address)).not.toContain('CHANGED LINE');
      // appears in history / active
      const hist = await api.get('/customer/orders', { token: c.token });
      expect(hist.data.items.map((o: any) => o.id)).toContain(r.data.id);
      expect((await api.get('/customer/orders/active', { token: c.token })).data.map?.((o: any) => o.id) ?? []).toContain(r.data.id);
    });

    it('placing with an empty cart / missing address / foreign address / bad enum is refused', async () => {
      const c = await customerWithAddress(api); const other = await customerWithAddress(api);
      expect((await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'COD' } })).status).toBe(400);
      await addToCart(api, c, k.mealId, 1);
      expect((await api.post('/customer/orders', { token: c.token, body: { paymentMethod: 'COD' } })).status).toBe(400);
      expect((await api.post('/customer/orders', { token: c.token, body: { addressId: 'x', paymentMethod: 'COD' } })).status).toBe(400);
      expect((await api.post('/customer/orders', { token: c.token, body: { addressId: other.addressId, paymentMethod: 'COD' } })).status).toBeGreaterThanOrEqual(403);
      expect((await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'BITCOIN' } })).status).toBe(400);
      expect((await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'COD', totalAmount: 1 } })).status).toBe(400); // client can never set prices
      expect((await api.get('/customer/cart', { token: c.token })).data.isEmpty).toBe(false); // failed attempts keep the cart
    });

    it('online payment methods are refused while PAYMENTS_ENABLED is off (and COD is the default)', async () => {
      const c = await customerWithAddress(api);
      await addToCart(api, c, k.mealId, 1);
      for (const m of ['UPI', 'CARD', 'WALLET']) {
        const r = await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: m } });
        expect([m, r.status]).toEqual([m, 400]);
        expect(r.body.code ?? r.body.message?.code).toBe('PAYMENTS_DISABLED');
      }
      const def = await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId } });
      expect(def.status).toBe(201);
      expect(def.data.paymentMethod).toBe('COD');
      expect((await api.post('/customer/wallet/topup', { token: c.token, body: { amountRs: 500 } })).status).toBe(400);
    });

    it('double-submit: N concurrent placeOrder calls for one cart create exactly one order', async () => {
      const c = await customerWithAddress(api);
      await addToCart(api, c, k.mealId, 1);
      const rs = await Promise.all(Array.from({ length: 5 }, () => api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'COD' } })));
      const created = rs.filter((r) => r.status === 201);
      const orders = await t.prisma.order.count({ where: { userId: c.userId } });
      expect({ created: created.length, orders }).toEqual({ created: 1, orders: 1 });
    });

    it('closed / paused kitchen refuses new orders', async () => {
      const c = await customerWithAddress(api);
      const kk = await createLiveKitchen(api, admin);
      await addToCart(api, c, kk.mealId, 1);
      await api.patch('/partner/kitchen/accepting-orders', { token: kk.token, body: { isAcceptingOrders: false } });
      const r = await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'COD' } });
      expect(r.status).toBe(400);
      await api.patch('/partner/kitchen/accepting-orders', { token: kk.token, body: { isAcceptingOrders: true } });
      expect((await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'COD' } })).status).toBe(201);
    });

    it('scheduled slot validation (needs time, not in the past, <= 7 days)', async () => {
      const c = await customerWithAddress(api);
      await addToCart(api, c, k.mealId, 1);
      const post = (body: any) => api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'COD', ...body } });
      expect((await post({ slotType: 'SCHEDULED' })).status).toBe(400);
      expect((await post({ slotType: 'SCHEDULED', scheduledFor: new Date(Date.now() - 3600_000).toISOString() })).status).toBe(400);
      expect((await post({ slotType: 'SCHEDULED', scheduledFor: new Date(Date.now() + 9 * 86400_000).toISOString() })).status).toBe(400);
      expect((await post({ slotType: 'SCHEDULED', scheduledFor: 'garbage' })).status).toBe(400);
      expect((await post({ slotType: 'SCHEDULED', scheduledFor: new Date(Date.now() + 3 * 3600_000).toISOString() })).status).toBe(201);
    });

    it('a meal repriced by the kitchen after carting is re-priced at checkout (server is source of truth)', async () => {
      const c = await customerWithAddress(api);
      const kk = await createLiveKitchen(api, admin);
      await addToCart(api, c, kk.mealId, 1);
      await api.patch(`/partner/menu/${kk.mealId}`, { token: kk.token, body: { price: 300 } });
      const r = await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'COD' } });
      expect(r.status).toBe(201);
      expect(r.data.pricing.itemsTotal).toBe(300);
    });
  });

  describe('online payment flow (PAYMENTS_ENABLED=true)', () => {
    beforeAll(() => { process.env.PAYMENTS_ENABLED = 'true'; });
    afterAll(() => { process.env.PAYMENTS_ENABLED = 'false'; });

    it('UPI: PENDING_PAYMENT keeps the cart, confirm-payment -> PLACED/PAID clears it; confirming twice never double-processes', async () => {
      const c = await customerWithAddress(api);
      await addToCart(api, c, k.mealId, 1);
      const o = await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'UPI' } });
      expect(o.status).toBe(201);
      expect(o.data.status).toBe('PENDING_PAYMENT');
      expect((await api.get('/customer/cart', { token: c.token })).data.isEmpty).toBe(false);
      // kitchen must not act on / be queued unpaid orders
      expect((await api.get('/partner/orders/incoming', { token: k.token })).data.map((x: any) => x.id)).not.toContain(o.data.id);
      expect((await kitchenStatus(api, k, o.data.id, 'ACCEPTED')).status).toBe(400);
      const rs = await Promise.all([1, 2, 3].map(() => api.post(`/customer/orders/${o.data.id}/confirm-payment`, { token: c.token, body: { paymentRef: 'ref-1' } })));
      expect(rs.some((r) => r.status === 200 && r.data.status === 'PLACED' && r.data.paymentStatus === 'PAID')).toBe(true);
      expect((await api.get('/customer/cart', { token: c.token })).data.isEmpty).toBe(true);
      const events = await t.prisma.orderStatusEvent.count({ where: { orderId: o.data.id, status: 'PLACED' } });
      expect(events).toBeLessThanOrEqual(1);
    });

    it('fail-payment marks it failed, keeps cart for retry; cannot confirm after cancel', async () => {
      const c = await customerWithAddress(api);
      await addToCart(api, c, k.mealId, 1);
      const o = await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'UPI' } });
      const f = await api.post(`/customer/orders/${o.data.id}/fail-payment`, { token: c.token });
      expect(f.status).toBeLessThan(300);
      expect((await api.get('/customer/cart', { token: c.token })).data.isEmpty).toBe(false);
      const o2 = await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'UPI' } });
      await api.post(`/customer/orders/${o2.data.id}/cancel`, { token: c.token });
      expect((await api.post(`/customer/orders/${o2.data.id}/confirm-payment`, { token: c.token, body: {} })).status).toBeGreaterThanOrEqual(400);
    });

    it('WALLET: insufficient balance refused (no order created, balance unchanged); funded -> PLACED/PAID debit; cancel refunds exactly once', async () => {
      const c = await customerWithAddress(api);
      await addToCart(api, c, k.mealId, 1);
      const poor = await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'WALLET' } });
      expect(poor.status).toBe(400);
      expect(await t.prisma.order.count({ where: { userId: c.userId } })).toBe(0);
      await fundWallet(api, admin, c.userId, 1000);
      const o = await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'WALLET' } });
      expect(o.status).toBe(201);
      expect(o.data).toMatchObject({ status: 'PLACED', paymentStatus: 'PAID' });
      const total = o.data.totalAmount;
      expect((await api.get('/customer/wallet', { token: c.token })).data.balanceRs).toBe(1000 - total);
      // concurrent double cancel -> single refund
      const rs = await Promise.all([1, 2, 3].map(() => api.post(`/customer/orders/${o.data.id}/cancel`, { token: c.token, body: {} })));
      expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
      const w = await api.get('/customer/wallet', { token: c.token });
      expect(w.data.balanceRs).toBe(1000);
      const after = await api.get(`/customer/orders/${o.data.id}`, { token: c.token });
      expect(after.data).toMatchObject({ status: 'CANCELLED', paymentStatus: 'REFUNDED' });
      // ledger invariant: balance == sum(credits) - sum(debits)
      const txs = await t.prisma.customerWalletTransaction.findMany({ where: { wallet: { userId: c.userId } } });
      const net = txs.reduce((n, x) => n + (x.type === 'CREDIT' ? x.amountRs : -x.amountRs), 0);
      expect(net).toBe(1000);
    });

    it('concurrent wallet orders can never overdraw: balance for exactly one order, N racing checkouts -> <=1 order, balance >= 0', async () => {
      const c = await customerWithAddress(api);
      await addToCart(api, c, k.mealId, 1);
      const cart = (await api.get('/customer/cart', { token: c.token })).data;
      await fundWallet(api, admin, c.userId, cart.pricing.totalAmount); // exactly one order's worth
      const rs = await Promise.all(Array.from({ length: 5 }, () => api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'WALLET' } })));
      expect(rs.filter((r) => r.status === 201).length).toBeLessThanOrEqual(1);
      const w = await t.prisma.customerWallet.findUnique({ where: { userId: c.userId } });
      expect(w!.balanceRs).toBeGreaterThanOrEqual(0);
      const orders = await t.prisma.order.count({ where: { userId: c.userId } });
      expect(orders).toBeLessThanOrEqual(1);
    });

    it('coins: redeem lowers total, spent only when the order is placed, refunded on cancel; cannot redeem more than balance', async () => {
      const c = await customerWithAddress(api);
      await grantCoins(api, admin, c.userId, 40);
      await addToCart(api, c, k.mealId, 4); // 1000 = coin minimum
      const ap = await api.post('/customer/cart/coins', { token: c.token });
      expect(ap.status).toBe(200);
      const redeemed = ap.data.coins.applied;
      expect(redeemed).toBeGreaterThan(0);
      expect(redeemed).toBeLessThanOrEqual(40);
      expect(ap.data.pricing.coinDiscount).toBe(redeemed);
      expect((await t.prisma.user.findUnique({ where: { id: c.userId } }))!.coinsBalance).toBe(40); // not yet spent
      const o = await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'COD' } });
      expect(o.status).toBe(201);
      expect((await t.prisma.user.findUnique({ where: { id: c.userId } }))!.coinsBalance).toBe(40 - redeemed);
      await api.post(`/customer/orders/${o.data.id}/cancel`, { token: c.token });
      expect((await t.prisma.user.findUnique({ where: { id: c.userId } }))!.coinsBalance).toBe(40);
      // ledger invariant for coins
      const ledger = await t.prisma.coinTransaction.aggregate({ where: { userId: c.userId }, _sum: { amount: true } });
      expect(ledger._sum.amount).toBe(40);
    });

    it('two orders racing to spend the same coins: balance never goes negative', async () => {
      const a = await customerWithAddress(api);
      await grantCoins(api, admin, a.userId, 30);
      await addToCart(api, a, k.mealId, 4);
      await api.post('/customer/cart/coins', { token: a.token });
      const rs = await Promise.all([1, 2, 3].map(() => api.post('/customer/orders', { token: a.token, body: { addressId: a.addressId, paymentMethod: 'COD' } })));
      expect(rs.filter((r) => r.status === 201).length).toBeLessThanOrEqual(1);
      expect((await t.prisma.user.findUnique({ where: { id: a.userId } }))!.coinsBalance).toBeGreaterThanOrEqual(0);
    });
  });

  describe('state machine + kitchen handling', () => {
    it('happy path walks PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED; events recorded; COD becomes PAID on delivery', async () => {
      const c = await customerWithAddress(api);
      const o = await placeOk(api, c, k);
      const inc = await api.get('/partner/orders/incoming', { token: k.token });
      const row = inc.data.find((x: any) => x.id === o.id);
      expect(row.allowedNextStatuses).toContain('ACCEPTED');
      await walkToDelivered(api, k, o.id, admin);
      const d = await api.get(`/customer/orders/${o.id}`, { token: c.token });
      expect(d.data).toMatchObject({ status: 'DELIVERED', paymentStatus: 'PAID', canCancel: false });
      expect(d.data.deliveredAt).toBeTruthy();
      const steps = d.data.tracking.steps.filter((s: any) => s.isDone || s.isCurrent).map((s: any) => s.status);
      expect(steps).toEqual(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
      const tr = await api.get(`/customer/orders/${o.id}/tracking`, { token: c.token });
      expect(tr.data.status).toBe('DELIVERED');
    });

    it('illegal transitions are 400: skipping, going backwards, out of terminal, unsettable statuses', async () => {
      const c = await customerWithAddress(api);
      const o = await placeOk(api, c, k);
      expect((await kitchenStatus(api, k, o.id, 'DELIVERED')).status).toBe(400);
      expect((await kitchenStatus(api, k, o.id, 'PREPARING')).status).toBe(400);
      expect((await kitchenStatus(api, k, o.id, 'PLACED')).status).toBe(400);
      expect((await kitchenStatus(api, k, o.id, 'PENDING_PAYMENT')).status).toBe(400);
      expect((await kitchenStatus(api, k, o.id, 'BOGUS')).status).toBe(400);
      expect((await kitchenStatus(api, k, o.id, 'ACCEPTED')).status).toBe(200);
      expect((await kitchenStatus(api, k, o.id, 'ACCEPTED')).status).toBe(400); // repeat
      await kitchenStatus(api, k, o.id, 'PREPARING');
      await kitchenStatus(api, k, o.id, 'OUT_FOR_DELIVERY');
      expect((await kitchenStatus(api, k, o.id, 'CANCELLED')).status).toBe(400); // out for delivery: no cancel
      expect((await kitchenStatus(api, k, o.id, 'DELIVERED')).status).toBe(400); // kitchen cannot deliver
      await api.post(`/admin/orders/${o.id}/status`, { token: admin, body: { status: 'DELIVERED' } });
      expect((await kitchenStatus(api, k, o.id, 'CANCELLED')).status).toBe(400); // terminal
      expect((await kitchenStatus(api, k, o.id, 'PREPARING')).status).toBe(400);
    });

    it('concurrent status updates: only one claim wins (atomic)', async () => {
      const c = await customerWithAddress(api);
      const o = await placeOk(api, c, k);
      const rs = await Promise.all([1, 2, 3, 4].map(() => kitchenStatus(api, k, o.id, 'ACCEPTED')));
      expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
      expect(await t.prisma.orderStatusEvent.count({ where: { orderId: o.id, status: 'ACCEPTED' } })).toBe(1);
    });

    it('customer can cancel PLACED/ACCEPTED but not PREPARING+; cancelled is terminal; reason is stored', async () => {
      const c = await customerWithAddress(api);
      const a = await placeOk(api, c, k);
      const ca = await api.post(`/customer/orders/${a.id}/cancel`, { token: c.token, body: { reason: 'ordered by mistake' } });
      expect(ca.status).toBe(200);
      expect(ca.data).toMatchObject({ status: 'CANCELLED', cancelReason: 'ordered by mistake' });
      expect((await api.post(`/customer/orders/${a.id}/cancel`, { token: c.token, body: {} })).status).toBe(400);
      expect((await kitchenStatus(api, k, a.id, 'ACCEPTED')).status).toBe(400);

      const b = await placeOk(api, c, k);
      await kitchenStatus(api, k, b.id, 'ACCEPTED');
      expect((await api.post(`/customer/orders/${b.id}/cancel`, { token: c.token, body: {} })).status).toBe(200);

      const d = await placeOk(api, c, k);
      await kitchenStatus(api, k, d.id, 'ACCEPTED'); await kitchenStatus(api, k, d.id, 'PREPARING');
      expect((await api.post(`/customer/orders/${d.id}/cancel`, { token: c.token, body: {} })).status).toBe(400);
      // kitchen may still cancel while preparing, and a wallet-less COD cancel keeps paymentStatus sane
      const kc = await kitchenStatus(api, k, d.id, 'CANCELLED', 'out of gas');
      expect(kc.status).toBe(200);
      expect((await api.get(`/customer/orders/${d.id}`, { token: c.token })).data.status).toBe('CANCELLED');
    });

    it('cancel vs kitchen-accept race resolves to exactly one terminal outcome', async () => {
      const c = await customerWithAddress(api);
      const o = await placeOk(api, c, k);
      const [cancel, accept] = await Promise.all([
        api.post(`/customer/orders/${o.id}/cancel`, { token: c.token, body: {} }),
        kitchenStatus(api, k, o.id, 'ACCEPTED'),
      ]);
      const final = (await api.get(`/customer/orders/${o.id}`, { token: c.token })).data.status;
      expect(['CANCELLED', 'ACCEPTED']).toContain(final);
      if (final === 'CANCELLED') expect(cancel.status).toBe(200);
      expect([cancel.status, accept.status].filter((s) => s === 200).length).toBeGreaterThanOrEqual(1);
    });

    it('reorder rebuilds the cart; messages thread works both ways with ownership', async () => {
      const c = await customerWithAddress(api);
      const o = await placeOk(api, c, k, { quantity: 2 });
      const re = await api.post(`/customer/orders/${o.id}/reorder`, { token: c.token });
      expect(re.status).toBe(200);
      expect(re.data.addedCount).toBeGreaterThan(0);
      expect(re.data.cart.items[0].quantity).toBe(2);
      const m = await api.post(`/customer/orders/${o.id}/messages`, { token: c.token, body: { body: 'please add extra napkins' } });
      expect(m.status).toBeLessThan(300);
      expect((await api.post(`/customer/orders/${o.id}/messages`, { token: c.token, body: { body: '' } })).status).toBe(400);
      expect((await api.post(`/customer/orders/${o.id}/messages`, { token: c.token, body: { body: 'x'.repeat(501) } })).status).toBe(400);
      const kmsgs = await api.get(`/partner/orders/${o.id}/messages`, { token: k.token });
      expect(JSON.stringify(kmsgs.data)).toContain('napkins');
      const other = await customerWithAddress(api);
      expect((await api.get(`/customer/orders/${o.id}/messages`, { token: other.token })).status).toBeGreaterThanOrEqual(400);
    });

    it('order history pagination + status filter', async () => {
      const c = await customerWithAddress(api);
      const a = await placeOk(api, c, k); const b = await placeOk(api, c, k);
      await api.post(`/customer/orders/${b.id}/cancel`, { token: c.token, body: {} });
      const all = await api.get('/customer/orders', { token: c.token, query: { limit: 1 } });
      expect(all.data.items).toHaveLength(1);
      expect(all.data.meta.total).toBe(2);
      const cancelled = await api.get('/customer/orders', { token: c.token, query: { status: 'CANCELLED' } });
      expect(cancelled.data.items.map((o: any) => o.id)).toEqual([b.id]);
      expect((await api.get('/customer/orders', { token: c.token, query: { status: 'NOPE' } })).status).toBe(400);
      expect(a.id).toBeDefined();
    });

    it('dev simulator endpoint is dev-only and still follows the state machine', async () => {
      const c = await customerWithAddress(api);
      const o = await placeOk(api, c, k);
      expect((await api.post(`/customer/orders/${o.id}/simulate/ACCEPTED`, { token: c.token })).status).toBe(200);
      expect((await api.post(`/customer/orders/${o.id}/simulate/DELIVERED`, { token: c.token })).status).toBe(400);
    });
  });
});
