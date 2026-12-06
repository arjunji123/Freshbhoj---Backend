import { bootApp, TestApp } from './helpers/app';
import { Api } from './helpers/client';
import { OTP, adminToken, createLiveKitchen, customerWithAddress, loginCustomer } from './helpers/fixtures';
import { placeOk, placeOrder, walkToDelivered } from './helpers/orders';

/** Today / +n as IST calendar days "YYYY-MM-DD". */
const istDay = (plus = 0) => new Date(Date.now() + 330 * 60_000 + plus * 86_400_000).toISOString().slice(0, 10);

describe('kitchen partner: review replies, moderation reasons, closures, bulk menu, timings, earnings export', () => {
  let t: TestApp; let api: Api; let admin: string;
  beforeAll(async () => { t = await bootApp(); api = new Api(t); admin = await adminToken(api); });
  afterAll(() => t.close());

  describe('review replies', () => {
    it('one reply per review, edit/delete, validation, ownership, public visibility, notification, admin hide', async () => {
      const k = await createLiveKitchen(api, admin);
      const other = await createLiveKitchen(api, admin);
      const c = await customerWithAddress(api);
      const o = await placeOk(api, c, k);
      await walkToDelivered(api, k, o.id, admin);
      const rv = await api.post(`/customer/reviews/kitchens/${k.kitchenId}`, { token: c.token, body: { rating: 4, orderId: o.id, mealId: k.mealId, comment: 'Tasty thali' } });
      expect(rv.status).toBe(201);
      const reviewId = rv.data.id;
      expect(rv.data.reply).toBeNull();

      const list = await api.get('/partner/reviews', { token: k.token });
      expect(list.status).toBe(200);
      expect(list.data.unrepliedCount).toBe(1);
      expect(list.data.items[0]).toMatchObject({ id: reviewId, replyText: null });

      // validation + authz
      expect((await api.put(`/partner/reviews/${reviewId}/reply`, { token: k.token, body: { text: 'x' } })).status).toBe(400);
      expect((await api.put(`/partner/reviews/${reviewId}/reply`, { token: k.token, body: { text: 'a'.repeat(501) } })).status).toBe(400);
      expect((await api.put(`/partner/reviews/${reviewId}/reply`, { token: k.token, body: { text: 'what the fuck man' } })).status).toBe(400);
      expect((await api.put(`/partner/reviews/${reviewId}/reply`, { token: k.token, body: { text: 'ok', extra: 1 } })).status).toBe(400);
      expect((await api.put(`/partner/reviews/${reviewId}/reply`, { token: other.token, body: { text: 'Not my review' } })).status).toBe(403);
      expect((await api.put(`/partner/reviews/${reviewId}/reply`, { token: c.token, body: { text: 'customer token' } })).status).toBe(401);
      expect((await api.put('/partner/reviews/00000000-0000-4000-8000-000000000000/reply', { token: k.token, body: { text: 'Nothing here' } })).status).toBe(404);

      const put = await api.put(`/partner/reviews/${reviewId}/reply`, { token: k.token, body: { text: '  Thank you for the kind words!  ' } });
      expect(put.status).toBe(200);
      expect(put.data.replyText).toBe('Thank you for the kind words!');
      const edit = await api.put(`/partner/reviews/${reviewId}/reply`, { token: k.token, body: { text: 'Thanks again, see you soon' } });
      expect(edit.data.replyText).toBe('Thanks again, see you soon');
      expect(edit.data.replyAt).toBe(put.data.replyAt); // still ONE reply, original time kept
      expect(await t.prisma.review.count({ where: { id: reviewId } })).toBe(1);

      // public
      const pub = await api.get(`/kitchens/${k.kitchenId}/reviews`);
      expect(pub.data.items.find((r: any) => r.id === reviewId).reply).toMatchObject({ text: 'Thanks again, see you soon' });
      const pubMeal = await api.get(`/meals/${k.mealId}/reviews`);
      expect(pubMeal.data.items.find((r: any) => r.id === reviewId).reply.text).toBe('Thanks again, see you soon');

      // reviewer is notified
      const n = await api.get('/customer/notifications', { token: c.token });
      const entry = n.data.items.find((i: any) => i.id === `review-reply:${reviewId}`);
      expect(entry).toBeTruthy();
      expect(entry.isRead).toBe(false);
      expect((await api.get('/customer/notifications/unread-count', { token: c.token })).data.unreadCount).toBeGreaterThan(0);
      expect((await api.post(`/customer/notifications/${encodeURIComponent(entry.id)}/read`, { token: c.token })).status).toBe(200);

      // admin sees the reply
      const adm = await api.get(`/admin/content/reviews/${reviewId}`, { token: admin });
      expect(adm.data.replyText).toBe('Thanks again, see you soon');

      // admin hides the review -> reply disappears everywhere, kitchen cannot reply to it
      expect((await api.patch(`/admin/content/reviews/${reviewId}/hidden`, { token: admin, body: { hidden: true, reason: 'Abusive review text' } })).status).toBeLessThan(300);
      const pub2 = await api.get(`/kitchens/${k.kitchenId}/reviews`);
      expect(pub2.data.items.find((r: any) => r.id === reviewId)).toBeUndefined();
      const n2 = await api.get('/customer/notifications', { token: c.token });
      expect(n2.data.items.find((i: any) => i.id === `review-reply:${reviewId}`)).toBeUndefined();
      expect((await api.put(`/partner/reviews/${reviewId}/reply`, { token: k.token, body: { text: 'Too late now' } })).status).toBe(400);
      expect((await api.get('/partner/reviews', { token: k.token })).data.items.find((r: any) => r.id === reviewId)).toBeUndefined();

      // unhide, delete reply
      await api.patch(`/admin/content/reviews/${reviewId}/hidden`, { token: admin, body: { hidden: false } });
      expect((await api.delete(`/partner/reviews/${reviewId}/reply`, { token: other.token })).status).toBe(403);
      expect((await api.delete(`/partner/reviews/${reviewId}/reply`, { token: k.token })).status).toBe(200);
      const after = await api.get(`/kitchens/${k.kitchenId}/reviews`);
      expect(after.data.items.find((r: any) => r.id === reviewId).reply).toBeNull();
    });
  });

  describe('moderation reasons reach the partner', () => {
    it('suspend: login + refresh return 401 ACCOUNT_SUSPENDED with reason + support; unsuspend clears', async () => {
      const k = await createLiveKitchen(api, admin);
      const reason = 'Hygiene complaint under review';
      expect((await api.post(`/admin/kitchens/${k.kitchenId}/suspend`, { token: admin, body: { reason } })).status).toBeLessThan(300);

      await api.post('/partner/auth/otp/send', { body: { phone: k.phone } });
      const login = await api.post('/partner/auth/otp/verify', { body: { phone: k.phone, otp: OTP } });
      expect(login.status).toBe(401);
      expect(login.body).toMatchObject({ code: 'ACCOUNT_SUSPENDED', reason, support: { email: expect.any(String) } });
      expect(login.body.message).toMatch(/suspended/i);

      const refresh = await api.post('/partner/auth/token/refresh', { body: { refreshToken: k.refreshToken } });
      expect(refresh.status).toBe(401);
      expect(refresh.body).toMatchObject({ code: 'ACCOUNT_SUSPENDED', reason });
      // a garbage / customer token learns nothing
      const bad = await api.post('/partner/auth/token/refresh', { body: { refreshToken: 'nope' } });
      expect(bad.body.code).toBeUndefined();
      const cust = await loginCustomer(api);
      const wrongAud = await api.post('/partner/auth/token/refresh', { body: { refreshToken: cust.refreshToken } });
      expect(wrongAud.body.reason).toBeUndefined();

      expect((await api.post(`/admin/kitchens/${k.kitchenId}/unsuspend`, { token: admin })).status).toBeLessThan(300);
      const row = await t.prisma.kitchen.findUnique({ where: { id: k.kitchenId } });
      expect(row?.moderationReason).toBeNull();
      await api.post('/partner/auth/otp/send', { body: { phone: k.phone } });
      expect((await api.post('/partner/auth/otp/verify', { body: { phone: k.phone, otp: OTP } })).status).toBe(200);
    });

    it('deactivate: partner can still log in and sees the admin reason on GET /partner/kitchen; activate clears it', async () => {
      const k = await createLiveKitchen(api, admin);
      await api.post(`/admin/kitchens/${k.kitchenId}/deactivate`, { token: admin, body: { reason: 'Photos do not match the menu' } });
      const p = await api.get('/partner/kitchen', { token: k.token });
      expect(p.status).toBe(200);
      expect(p.data.status).toBe('PAUSED');
      expect(p.data.moderation).toMatchObject({ status: 'PAUSED', reason: 'Photos do not match the menu' });
      const detail = await api.get(`/admin/kitchens/${k.kitchenId}`, { token: admin });
      expect(detail.data.kitchen.moderationReason).toBe('Photos do not match the menu');
      await api.post(`/admin/kitchens/${k.kitchenId}/activate`, { token: admin });
      expect((await api.get('/partner/kitchen', { token: k.token })).data.moderation).toBeNull();
    });
  });

  describe('closures (holiday mode)', () => {
    it('schedules, shows "closed until" publicly, blocks ordering, skips deliveries, validates, removes', async () => {
      const k = await createLiveKitchen(api, admin);
      const c = await customerWithAddress(api);
      const from = istDay(0); const to = istDay(2);
      // validation
      expect((await api.post('/partner/operating-hours/closures', { token: k.token, body: { from: istDay(-1), to } })).status).toBe(400);
      expect((await api.post('/partner/operating-hours/closures', { token: k.token, body: { from: to, to: from } })).status).toBe(400);
      expect((await api.post('/partner/operating-hours/closures', { token: k.token, body: { from, to: istDay(90) } })).status).toBe(400);
      expect((await api.post('/partner/operating-hours/closures', { token: k.token, body: { from: '2026-02-31', to: '2026-03-01' } })).status).toBe(400);
      expect((await api.post('/partner/operating-hours/closures', { token: k.token, body: { from, to, message: 'm'.repeat(201) } })).status).toBe(400);
      expect((await api.post('/partner/operating-hours/closures', { body: { from, to } })).status).toBe(401);

      // a scheduled subscription delivery inside the range is skipped
      const sub = await t.prisma.subscription.create({
        data: {
          userId: c.userId, kitchenId: k.kitchenId, planName: 'Daily lunch', foodType: 'VEG', mealsPerDay: 1, deliveryTime: 'LUNCH',
          deliveryDays: ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'], pricePerCycle: 700, status: 'ACTIVE', startDate: new Date(),
        },
      });
      const subId = sub.id;
      const todayCal = new Date(`${from}T00:00:00.000Z`);
      await t.prisma.subscriptionDelivery.create({ data: { subscriptionId: subId, date: todayCal } });

      const ok = await api.post('/partner/operating-hours/closures', { token: k.token, body: { from, to, message: 'Closed for Diwali' } });
      expect(ok.status).toBe(200);
      expect(ok.data).toMatchObject({ from, to, days: 3, message: 'Closed for Diwali' });

      const sched = await api.get('/partner/operating-hours', { token: k.token });
      expect(sched.data.closures).toEqual([{ from, to, message: 'Closed for Diwali', days: 3 }]);

      const pub = await api.get(`/kitchens/${k.kitchenId}`);
      expect(pub.data.isOpenNow).toBe(false);
      expect(pub.data.closure).toEqual({ until: to, message: 'Closed for Diwali' });
      const meal = await api.get(`/meals/${k.mealId}`);
      expect(meal.data.isOrderable).toBe(false);
      expect(meal.data.kitchen.closure.until).toBe(to);
      const menu = await api.get(`/kitchens/${k.kitchenId}/menu`);
      expect(menu.data.items[0].isOrderable).toBe(false);
      const blocked = await placeOrder(api, c, k.mealId);
      expect(blocked.status).toBeGreaterThanOrEqual(400);

      const d = await t.prisma.subscriptionDelivery.findFirst({ where: { subscriptionId: subId, date: todayCal } });
      expect(d?.status).toBe('SKIPPED');
      expect(d?.skipReason).toContain('Kitchen closed');

      // admin drawer
      const adm = await api.get(`/admin/kitchens/${k.kitchenId}`, { token: admin });
      expect(adm.data.closures).toEqual([{ from, to, message: 'Closed for Diwali', days: 3 }]);

      // remove -> open again, delivery restored
      const rm = await api.delete('/partner/operating-hours/closures', { token: k.token, query: { from, to } });
      expect(rm.status).toBe(200);
      expect(rm.data.daysRemoved).toBe(3);
      const pub2 = await api.get(`/kitchens/${k.kitchenId}`);
      expect(pub2.data.closure).toBeNull();
      expect(pub2.data.isOpenNow).toBe(true);
      expect((await t.prisma.subscriptionDelivery.findFirst({ where: { subscriptionId: subId, date: todayCal } }))?.status).toBe('SCHEDULED');
    });

    it('a future-only closure leaves the kitchen open today', async () => {
      const k = await createLiveKitchen(api, admin);
      expect((await api.post('/partner/operating-hours/closures', { token: k.token, body: { from: istDay(5), to: istDay(6) } })).status).toBe(200);
      const pub = await api.get(`/kitchens/${k.kitchenId}`);
      expect(pub.data.isOpenNow).toBe(true);
      expect(pub.data.closure).toBeNull();
    });
  });

  describe('timings validation', () => {
    it('end must be after start unless overnight is explicitly set; equal never valid', async () => {
      const k = await createLiveKitchen(api, admin);
      const put = (body: any) => api.put('/partner/operating-hours/MONDAY', { token: k.token, body });
      expect((await put({ isClosed: false, session1Start: '00:01', session1End: '00:00' })).status).toBe(400);
      expect((await put({ isClosed: false, session1Start: '10:00', session1End: '10:00' })).status).toBe(400);
      expect((await put({ isClosed: false, session1Start: '18:00', session1End: '02:00' })).status).toBe(400);
      expect((await put({ isClosed: false, session1Start: '09:00', session1End: '15:00', session2Start: '22:00', session2End: '18:00' })).status).toBe(400);
      expect((await put({ isClosed: false, isOvernight: true, session1Start: '09:00', session1End: '15:00' })).status).toBe(400); // not overnight
      const ok = await put({ isClosed: false, session1Start: '09:00', session1End: '15:00', session2Start: '18:00', session2End: '22:30' });
      expect(ok.status).toBe(200);
      const night = await put({ isClosed: false, isOvernight: true, session1Start: '18:00', session1End: '02:00' });
      expect(night.status).toBe(200);
      expect(night.data.isOvernight).toBe(true);
      expect((await put({ isClosed: true })).status).toBe(200);
      // legacy window via profile
      expect((await api.patch('/partner/kitchen', { token: k.token, body: { opensAt: '10:00', closesAt: '09:00' } })).status).toBe(400);
      expect((await api.patch('/partner/kitchen', { token: k.token, body: { opensAt: '09:00', closesAt: '21:00' } })).status).toBe(200);
      // holiday override with sessions
      expect((await api.post('/partner/operating-hours/holidays', { token: k.token, body: { date: istDay(9), isClosed: false, session1Start: '12:00', session1End: '11:00' } })).status).toBe(400);
    });
  });

  describe('menu bulk edit', () => {
    it('atomic, ownership-checked, capped, preview, price bounds, availability, delete', async () => {
      const k = await createLiveKitchen(api, admin);
      const other = await createLiveKitchen(api, admin);
      const mk = async (name: string, price: number, extra: any = {}) => (await api.post('/partner/menu', {
        token: k.token,
        body: { name, images: ['https://cdn.example.test/m.jpg'], price, foodType: 'VEG', calories: 400, proteinG: 20, carbsG: 40, fatG: 10, servingSize: '300 g', ingredients: ['x'], allergens: [], isAvailable: true, ...extra },
      })).data.id as string;
      const a = await mk('Bulk A', 100, { mrp: 120 });
      const b = await mk('Bulk B', 200);
      const ids = [a, b];
      const bulk = (body: any, token = k.token) => api.post('/partner/menu/bulk', { token, body });

      expect((await bulk({ ids: [], action: 'DELETE' })).status).toBe(400);
      expect((await bulk({ ids: Array.from({ length: 101 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`), action: 'SET_AVAILABILITY', isAvailable: false })).status).toBe(400);
      expect((await bulk({ ids: [a, a], action: 'SET_AVAILABILITY', isAvailable: false })).status).toBe(400); // duplicates
      expect((await bulk({ ids: [a, other.mealId], action: 'SET_AVAILABILITY', isAvailable: false })).status).toBe(403);
      expect((await t.prisma.meal.findUnique({ where: { id: a } }))?.isAvailable).toBe(true); // nothing changed
      expect((await bulk({ ids: [a, '00000000-0000-4000-8000-000000000000'], action: 'SET_AVAILABILITY', isAvailable: false })).status).toBe(404);
      expect((await bulk({ ids, action: 'SET_AVAILABILITY' })).status).toBe(400);
      expect((await bulk({ ids, action: 'NOPE' })).status).toBe(400);
      expect((await bulk({ ids }, other.token)).status).toBe(400);

      // availability off + on
      const off = await bulk({ ids, action: 'SET_AVAILABILITY', isAvailable: false });
      expect(off.status).toBe(200);
      expect(off.data).toMatchObject({ affected: 2, preview: false });
      expect((await t.prisma.meal.findUnique({ where: { id: b } }))?.isAvailable).toBe(false);
      expect((await bulk({ ids, action: 'SET_AVAILABILITY', isAvailable: true })).data.affected).toBe(2);

      // price: preview does not write, bounds, rounding, mrp handling
      const prev = await bulk({ ids, action: 'CHANGE_PRICE', priceMode: 'PERCENT', priceValue: 10, preview: true });
      expect(prev.data.preview).toBe(true);
      expect(prev.data.items.map((i: any) => [i.from, i.to])).toEqual([[100, 110], [200, 220]]);
      expect((await t.prisma.meal.findUnique({ where: { id: a } }))?.price).toBe(100);
      expect((await bulk({ ids, action: 'CHANGE_PRICE', priceMode: 'PERCENT', priceValue: -60 })).status).toBe(400);
      expect((await bulk({ ids, action: 'CHANGE_PRICE', priceMode: 'PERCENT', priceValue: 101 })).status).toBe(400);
      expect((await bulk({ ids, action: 'CHANGE_PRICE', priceMode: 'AMOUNT', priceValue: 1001 })).status).toBe(400);
      expect((await bulk({ ids, action: 'CHANGE_PRICE', priceMode: 'AMOUNT', priceValue: -150 })).status).toBe(400); // A would go below Rs 1 -> whole request refused
      expect((await t.prisma.meal.findUnique({ where: { id: b } }))?.price).toBe(200);
      expect((await bulk({ ids, action: 'CHANGE_PRICE', priceMode: 'AMOUNT', priceValue: 0 })).status).toBe(400);
      const up = await bulk({ ids, action: 'CHANGE_PRICE', priceMode: 'PERCENT', priceValue: 25 });
      expect(up.data.affected).toBe(2);
      const ra = await t.prisma.meal.findUnique({ where: { id: a } });
      expect(ra?.price).toBe(125);
      expect(ra?.mrp).toBeNull(); // MRP (120) would be below the new price -> struck-through price removed
      expect((await t.prisma.meal.findUnique({ where: { id: b } }))?.price).toBe(250);
      const dn = await bulk({ ids, action: 'CHANGE_PRICE', priceMode: 'AMOUNT', priceValue: -25 });
      expect(dn.data.items.map((i: any) => i.to)).toEqual([100, 225]);

      // delete needs confirm
      expect((await bulk({ ids, action: 'DELETE' })).status).toBe(400);
      expect((await bulk({ ids, action: 'DELETE', preview: true })).status).toBe(200);
      expect(await t.prisma.meal.count({ where: { id: { in: ids } } })).toBe(2);
      const del = await bulk({ ids, action: 'DELETE', confirm: true });
      expect(del.data.affected).toBe(2);
      expect(await t.prisma.meal.count({ where: { id: { in: ids } } })).toBe(0);
    });
  });

  describe('earnings export', () => {
    it('rows, totals and CSV for a range; validation; isolation', async () => {
      const k = await createLiveKitchen(api, admin);
      const c = await customerWithAddress(api);
      const o = await placeOk(api, c, k);
      await walkToDelivered(api, k, o.id, admin);
      const from = istDay(-1); const to = istDay(0);
      const r = await api.get('/partner/earnings-export', { token: k.token, query: { from, to } });
      expect(r.status).toBe(200);
      expect(r.data.totals.orders).toBe(1);
      expect(r.data.rows[0]).toMatchObject({ type: 'ORDER', reference: `#${o.orderNumber}`, itemsTotal: k.mealPrice });
      expect(r.data.totals.netEarnings).toBe(r.data.rows[0].amount);
      expect(r.data.totals.netEarnings + r.data.rows[0].commission).toBe(k.mealPrice);
      expect(r.data.csv).toContain('Date (IST),Type,Reference');
      expect(r.data.csv).toContain(`#${o.orderNumber}`);
      expect(r.data.filename).toMatch(/\.csv$/);
      // another kitchen sees nothing of it
      const other = await createLiveKitchen(api, admin);
      expect((await api.get('/partner/earnings-export', { token: other.token, query: { from, to } })).data.totals.orders).toBe(0);
      // a range in the past excludes it
      expect((await api.get('/partner/earnings-export', { token: k.token, query: { from: istDay(-10), to: istDay(-5) } })).data.totals.orders).toBe(0);
      // validation
      expect((await api.get('/partner/earnings-export', { token: k.token, query: { from: to, to: from } })).status).toBe(400);
      expect((await api.get('/partner/earnings-export', { token: k.token, query: { from: '2020-01-01', to: '2026-01-01' } })).status).toBe(400);
      expect((await api.get('/partner/earnings-export', { token: k.token, query: { from: 'bad', to } })).status).toBe(400);
      expect((await api.get('/partner/earnings-export', { query: { from, to } })).status).toBe(401);
    });
  });
});
