import { bootApp, TestApp } from './helpers/app';
import { Api } from './helpers/client';
import { OTP, adminToken, createLiveKitchen, createSubmittedKitchen, loginCustomer, loginPartner, uniq, uniquePhone } from './helpers/fixtures';
import { freshIp } from './helpers/ip';

describe('kitchen partner auth + onboarding -> approval -> suspension', () => {
  let t: TestApp; let api: Api; let admin: string;
  beforeAll(async () => { t = await bootApp(); api = new Api(t); admin = await adminToken(api); });
  afterAll(() => t.close());

  describe('partner auth', () => {
    it('OTP send/verify creates account in PHONE_VERIFIED; account-type now says KITCHEN', async () => {
      const p = await loginPartner(api);
      expect(p.raw.isNewAccount).toBe(true);
      expect(p.raw.account.onboardingStep).toBe('PHONE_VERIFIED');
      expect((await api.post('/auth/account-type', { body: { phone: p.phone } })).data).toEqual({ accountType: 'KITCHEN' });
      const id = await api.post('/auth/identify', { body: { phone: p.phone }, headers: freshIp() });
      expect(id.data).toMatchObject({ isKitchen: true, isUser: false });
    });
    it('wrong OTP 401, bad format 400, lockout 429, single-use', async () => {
      const phone = uniquePhone(); const h = freshIp();
      await api.post('/partner/auth/otp/send', { body: { phone }, headers: h });
      expect((await api.post('/partner/auth/otp/verify', { body: { phone, otp: '111111' }, headers: h })).status).toBe(401);
      expect((await api.post('/partner/auth/otp/verify', { body: { phone, otp: 'abc' }, headers: h })).status).toBe(400);
      for (let i = 0; i < 4; i++) await api.post('/partner/auth/otp/verify', { body: { phone, otp: '111111' }, headers: h });
      expect((await api.post('/partner/auth/otp/verify', { body: { phone, otp: OTP }, headers: h })).status).toBe(429);
      const p2 = uniquePhone();
      await api.post('/partner/auth/otp/send', { body: { phone: p2 } });
      expect((await api.post('/partner/auth/otp/verify', { body: { phone: p2, otp: OTP } })).status).toBe(200);
      expect((await api.post('/partner/auth/otp/verify', { body: { phone: p2, otp: OTP } })).status).toBe(400);
    });
    it('refresh rotates and the replayed token is rejected even while another session is live (bcrypt-72-byte regression)', async () => {
      const p = await loginPartner(api);
      const p2 = await loginPartner(api, p.phone); // second live session for the same account
      const r = await api.post('/partner/auth/token/refresh', { body: { refreshToken: p.refreshToken } });
      expect(r.status).toBe(200);
      expect(r.data.refreshToken).not.toBe(p.refreshToken);
      expect((await api.post('/partner/auth/token/refresh', { body: { refreshToken: p.refreshToken } })).status).toBe(401);
      expect((await api.post('/partner/auth/token/refresh', { body: { refreshToken: p2.refreshToken } })).status).toBe(200);
    });
    it('a customer refresh token is not accepted at the partner refresh endpoint (and vice versa)', async () => {
      const c = await loginCustomer(api); const p = await loginPartner(api);
      expect((await api.post('/partner/auth/token/refresh', { body: { refreshToken: c.refreshToken } })).status).toBe(401);
      expect((await api.post('/auth/token/refresh', { body: { refreshToken: p.refreshToken } })).status).toBe(401);
    });
    it('logout revokes refresh tokens; protected routes need a token', async () => {
      const p = await loginPartner(api);
      expect((await api.post('/partner/auth/logout', { token: p.token })).status).toBe(200);
      expect((await api.post('/partner/auth/token/refresh', { body: { refreshToken: p.refreshToken } })).status).toBe(401);
      expect((await api.get('/partner/onboarding/status')).status).toBe(401);
    });
  });

  describe('onboarding validation', () => {
    it('status starts with pending items and canSubmit=false; submit refused', async () => {
      const p = await loginPartner(api);
      const st = await api.get('/partner/onboarding/status', { token: p.token });
      expect(st.status).toBe(200);
      expect(st.data.canSubmit).toBe(false);
      expect(st.data.pending.length).toBeGreaterThan(0);
      expect((await api.post('/partner/onboarding/submit', { token: p.token })).status).toBeGreaterThanOrEqual(400);
    });
    it('DTO validation: short owner name, bad email, bad pincode, radius out of range, hh:mm, unknown field', async () => {
      const p = await loginPartner(api);
      const bad = async (path: string, body: any) => expect((await api.post(path, { token: p.token, body })).status).toBe(400);
      await bad('/partner/onboarding/owner-details', { ownerName: 'A' });
      await bad('/partner/onboarding/owner-details', { ownerName: 'Valid Name', email: 'nope' });
      await bad('/partner/onboarding/owner-details', { ownerName: 'Valid Name', isAdmin: true });
      await bad('/partner/onboarding/kitchen-details', { name: 'ab', kitchenType: 'HOME_KITCHEN' });
      await bad('/partner/onboarding/kitchen-details', { name: 'Fine Name', kitchenType: 'SPACESHIP' });
      await bad('/partner/onboarding/kitchen-details', { name: 'Fine Name', kitchenType: 'HOME_KITCHEN', opensAt: '25:99' });
      await bad('/partner/onboarding/location', { addressLine: '12 Street', locality: 'X', pincode: '12', latitude: 26, longitude: 75, serviceRadiusKm: 5 });
      await bad('/partner/onboarding/location', { addressLine: '12 Street', locality: 'X', pincode: '302017', latitude: 126, longitude: 75, serviceRadiusKm: 5 });
      await bad('/partner/onboarding/location', { addressLine: '12 Street', locality: 'X', pincode: '302017', latitude: 26, longitude: 75, serviceRadiusKm: 99 });
    });
    it('username rules: uniqueness, reserved/format, availability endpoint', async () => {
      const a = await createSubmittedKitchen(api);
      const b = await loginPartner(api);
      await api.post('/partner/onboarding/owner-details', { token: b.token, body: { ownerName: 'Other Owner' } });
      const dup = await api.post('/partner/onboarding/kitchen-details', { token: b.token, body: { name: 'Dup Kitchen', username: a.username, kitchenType: 'HOME_KITCHEN' } });
      expect([400, 409]).toContain(dup.status);
      const badU = await api.post('/partner/onboarding/kitchen-details', { token: b.token, body: { name: 'Bad Kitchen', username: 'a..b', kitchenType: 'HOME_KITCHEN' } });
      expect(badU.status).toBe(400);
      const avail = await api.get('/partner/onboarding/username-available', { token: b.token, query: { username: a.username } });
      expect(avail.status).toBe(200);
      expect(avail.data.available).toBe(false);
      const free = await api.get('/partner/onboarding/username-available', { token: b.token, query: { username: uniq('free') } });
      expect(free.data.available).toBe(true);
    });
    it('a PENDING kitchen is invisible to customers (404 by id and slug, not in lists)', async () => {
      const p = await loginPartner(api);
      await api.post('/partner/onboarding/owner-details', { token: p.token, body: { ownerName: 'Hidden Owner' } });
      const username = uniq('hid');
      const kd = await api.post('/partner/onboarding/kitchen-details', { token: p.token, body: { name: `Hidden ${username}`, username, kitchenType: 'HOME_KITCHEN' } });
      expect(kd.status).toBe(200);
      expect((await api.get(`/kitchens/${kd.data.kitchenId}`)).status).toBe(404);
      expect((await api.get(`/kitchens/${username}`)).status).toBe(404);
      const list = await api.get('/kitchens', { query: { q: username, limit: 50 } });
      expect(JSON.stringify(list.body)).not.toContain(kd.data.kitchenId);
    });
    it('submit is refused until a menu item exists; bank account never returned unmasked', async () => {
      const p = await loginPartner(api);
      const u = uniq('nom');
      await api.post('/partner/onboarding/owner-details', { token: p.token, body: { ownerName: 'No Menu Owner' } });
      await api.post('/partner/onboarding/kitchen-details', { token: p.token, body: { name: `NoMenu ${u}`, username: u, kitchenType: 'HOME_KITCHEN' } });
      await api.post('/partner/onboarding/location', { token: p.token, body: { addressLine: '1 Test Lane', locality: 'Malviya Nagar', pincode: '302017', latitude: 26.85, longitude: 75.8, serviceRadiusKm: 5 } });
      for (const type of ['FSSAI', 'KITCHEN_PHOTO_FRONT', 'KITCHEN_PHOTO_MAIN']) await api.post('/partner/onboarding/documents', { token: p.token, body: { type, number: '22823099999999', fileUrl: 'https://cdn.example.test/x.jpg' } });
      const bank = await api.post('/partner/onboarding/bank-details', { token: p.token, body: { accountHolderName: 'No Menu', accountNumber: '000111222333444', ifsc: 'HDFC0001234', bankName: 'HDFC' } });
      expect(bank.status).toBe(200);
      expect(JSON.stringify(bank.body)).not.toContain('000111222333444');
      expect(bank.data.bankAccount.accountNumberMasked).toMatch(/3444$/);
      expect((await api.post('/partner/onboarding/submit', { token: p.token })).status).toBe(400);
    });
    it('invalid IFSC / account number rejected', async () => {
      const p = await loginPartner(api);
      expect((await api.post('/partner/onboarding/bank-details', { token: p.token, body: { accountHolderName: 'X Y', accountNumber: '12', ifsc: 'BAD', bankName: 'H' } })).status).toBe(400);
    });
  });

  describe('state machine: submit -> approve/reject -> live -> pause -> suspend -> unsuspend', () => {
    it('full happy path with admin approval; visibility flips at each step', async () => {
      const k = await createSubmittedKitchen(api);
      const st = await api.get('/partner/onboarding/status', { token: k.token });
      expect(st.data.pending).toEqual([]); // nothing left to fill in; it is waiting on review
      // under review: not public
      expect((await api.get(`/kitchens/${k.kitchenId}`)).status).toBe(404);
      // a second submit is rejected (already under review)
      expect((await api.post('/partner/onboarding/submit', { token: k.token })).status).toBeGreaterThanOrEqual(400);

      const ap = await api.post(`/admin/kitchens/${k.kitchenId}/approve`, { token: admin });
      expect([200, 201]).toContain(ap.status);
      const pub = await api.get(`/kitchens/${k.kitchenId}`);
      expect(pub.status).toBe(200);
      expect(pub.data.isVerified).toBe(true);
      // approving twice -> 409
      expect((await api.post(`/admin/kitchens/${k.kitchenId}/approve`, { token: admin })).status).toBe(409);

      // deactivate hides it, activate restores it
      expect((await api.post(`/admin/kitchens/${k.kitchenId}/deactivate`, { token: admin, body: {} })).status).toBeLessThan(300);
      expect((await api.get(`/kitchens/${k.kitchenId}`)).status).toBe(404);
      expect((await api.post(`/admin/kitchens/${k.kitchenId}/activate`, { token: admin })).status).toBeLessThan(300);
      expect((await api.get(`/kitchens/${k.kitchenId}`)).status).toBe(200);
      // activate an ACTIVE kitchen -> 409
      expect((await api.post(`/admin/kitchens/${k.kitchenId}/activate`, { token: admin })).status).toBe(409);
    });

    it('suspend: partner token dies, partner login blocked, kitchen hidden + unorderable, refresh revoked; unsuspend restores', async () => {
      const k = await createLiveKitchen(api, admin);
      expect((await api.get('/partner/kitchen', { token: k.token })).status).toBe(200);
      expect((await api.post(`/admin/kitchens/${k.kitchenId}/suspend`, { token: admin, body: { reason: 'x' } })).status).toBe(400); // reason min 5
      const sus = await api.post(`/admin/kitchens/${k.kitchenId}/suspend`, { token: admin, body: { reason: 'Hygiene complaint under review' } });
      expect(sus.status).toBeLessThan(300);

      expect((await api.get('/partner/kitchen', { token: k.token })).status).toBe(401);
      expect((await api.post('/partner/auth/token/refresh', { body: { refreshToken: k.refreshToken } })).status).toBe(401);
      await api.post('/partner/auth/otp/send', { body: { phone: k.phone } });
      const login = await api.post('/partner/auth/otp/verify', { body: { phone: k.phone, otp: OTP } });
      expect([401, 403]).toContain(login.status);
      expect((await api.post('/auth/identify', { body: { phone: k.phone }, headers: freshIp() })).data.isBlocked).toBe(true);

      // public: hidden everywhere
      expect((await api.get(`/kitchens/${k.kitchenId}`)).status).toBe(404);
      expect((await api.get(`/meals/${k.mealId}`)).status).toBe(404);
      const meals = await api.get('/meals', { query: { q: k.username, limit: 20 } });
      expect(JSON.stringify(meals.body)).not.toContain(k.mealId);
      // cannot be ordered from
      const c = await loginCustomer(api);
      const add = await api.post('/customer/cart/items', { token: c.token, body: { mealId: k.mealId, quantity: 1 } });
      expect(add.status).toBeGreaterThanOrEqual(400);

      // double suspend -> 409
      expect((await api.post(`/admin/kitchens/${k.kitchenId}/suspend`, { token: admin, body: { reason: 'again again' } })).status).toBe(409);

      const un = await api.post(`/admin/kitchens/${k.kitchenId}/unsuspend`, { token: admin });
      expect(un.status).toBeLessThan(300);
      expect((await api.post('/auth/identify', { body: { phone: k.phone }, headers: freshIp() })).data.isBlocked).toBe(false);
      await api.post('/partner/auth/otp/send', { body: { phone: k.phone } });
      expect((await api.post('/partner/auth/otp/verify', { body: { phone: k.phone, otp: OTP } })).status).toBe(200);
      expect((await api.get(`/kitchens/${k.kitchenId}`)).status).toBe(200);
      // unsuspend a non-suspended kitchen -> 409
      expect((await api.post(`/admin/kitchens/${k.kitchenId}/unsuspend`, { token: admin })).status).toBe(409);
    });

    it('unsuspend restores the exact pre-suspension state (a PAUSED kitchen stays PAUSED)', async () => {
      const k = await createLiveKitchen(api, admin);
      // PAUSED -> suspend -> unsuspend -> still PAUSED (hidden), not silently re-activated
      expect((await api.post(`/admin/kitchens/${k.kitchenId}/deactivate`, { token: admin, body: {} })).status).toBeLessThan(300);
      expect((await api.post(`/admin/kitchens/${k.kitchenId}/suspend`, { token: admin, body: { reason: 'Paused then suspended' } })).status).toBeLessThan(300);
      const un = await api.post(`/admin/kitchens/${k.kitchenId}/unsuspend`, { token: admin });
      expect(un.status).toBeLessThan(300);
      expect(un.data.status).toBe('PAUSED');
      expect((await api.get(`/kitchens/${k.kitchenId}`)).status).toBe(404);
      // admin can then activate it normally
      expect((await api.post(`/admin/kitchens/${k.kitchenId}/activate`, { token: admin })).status).toBeLessThan(300);
      expect((await api.get(`/kitchens/${k.kitchenId}`)).status).toBe(200);

      // ACTIVE and not accepting orders -> suspend -> unsuspend -> ACTIVE and still not accepting
      const k2 = await createLiveKitchen(api, admin);
      expect((await api.patch('/partner/kitchen/accepting-orders', { token: k2.token, body: { isAcceptingOrders: false } })).status).toBeLessThan(300);
      expect((await api.post(`/admin/kitchens/${k2.kitchenId}/suspend`, { token: admin, body: { reason: 'Accepting was off' } })).status).toBeLessThan(300);
      const un2 = await api.post(`/admin/kitchens/${k2.kitchenId}/unsuspend`, { token: admin });
      expect(un2.status).toBeLessThan(300);
      const d2 = un2;
      expect(d2.data.status).toBe('ACTIVE');
      expect(d2.data.isAcceptingOrders).toBe(false);

      // a normal ACTIVE + accepting kitchen comes back accepting
      const k3 = await createLiveKitchen(api, admin);
      await api.post(`/admin/kitchens/${k3.kitchenId}/suspend`, { token: admin, body: { reason: 'Normal suspension' } });
      const d3 = await api.post(`/admin/kitchens/${k3.kitchenId}/unsuspend`, { token: admin });
      expect(d3.data.status).toBe('ACTIVE');
      expect(d3.data.isAcceptingOrders).toBe(true);
    });

    it('reject sends the partner back to onboarding; they can fix and resubmit; reject needs a reason', async () => {
      const k = await createSubmittedKitchen(api);
      expect((await api.post(`/admin/kitchens/${k.kitchenId}/reject`, { token: admin, body: {} })).status).toBe(400);
      expect((await api.post(`/admin/kitchens/${k.kitchenId}/reject`, { token: admin, body: { reason: 'FSSAI number unreadable' } })).status).toBeLessThan(300);
      expect((await api.get(`/kitchens/${k.kitchenId}`)).status).toBe(404);
      const st = await api.get('/partner/onboarding/status', { token: k.token });
      expect(st.status).toBe(200);
      expect(JSON.stringify(st.data)).toMatch(/FSSAI number unreadable|REJECTED|ONBOARDING/);
      // rejecting something that is not under review -> 409
      expect((await api.post(`/admin/kitchens/${k.kitchenId}/reject`, { token: admin, body: { reason: 'second reject' } })).status).toBe(409);
      const re = await api.post('/partner/onboarding/submit', { token: k.token });
      expect(re.status).toBeLessThan(300);
      expect((await api.post(`/admin/kitchens/${k.kitchenId}/approve`, { token: admin })).status).toBeLessThan(300);
    });

    it('admin force-logout revokes partner sessions', async () => {
      const k = await createLiveKitchen(api, admin);
      const r = await api.post(`/admin/kitchens/${k.kitchenId}/force-logout`, { token: admin });
      expect(r.status).toBeLessThan(300);
      expect((await api.post('/partner/auth/token/refresh', { body: { refreshToken: k.refreshToken } })).status).toBe(401);
    });

    it('partner account deletion (OTP-proven) removes access', async () => {
      const p = await loginPartner(api); const h = freshIp();
      expect((await api.post('/partner/auth/account-deletion/request', { body: { phone: p.phone }, headers: h })).status).toBe(200);
      expect((await api.post('/partner/auth/account-deletion/confirm', { body: { phone: p.phone, otp: OTP }, headers: h })).status).toBe(200);
      expect((await api.get('/partner/onboarding/status', { token: p.token })).status).toBe(401);
    });
  });

  describe('partner portal basics on a live kitchen', () => {
    it('kitchen profile, accepting-orders toggle reflected publicly, dashboard summary shape', async () => {
      const k = await createLiveKitchen(api, admin);
      const prof = await api.get('/partner/kitchen', { token: k.token });
      expect(prof.status).toBe(200);
      expect(prof.data.id).toBe(k.kitchenId);
      const off = await api.patch('/partner/kitchen/accepting-orders', { token: k.token, body: { isAcceptingOrders: false } });
      expect(off.data.isAcceptingOrders).toBe(false);
      expect((await api.get(`/kitchens/${k.kitchenId}`)).data.isOpenNow).toBe(false);
      await api.patch('/partner/kitchen/accepting-orders', { token: k.token, body: { isAcceptingOrders: true } });
      const dash = await api.get('/partner/dashboard/summary', { token: k.token });
      expect(dash.status).toBe(200);
      expect(dash.data).toHaveProperty('today');
      expect(dash.data.weeklyRevenue).toHaveLength(7);
    });
    it('menu CRUD: validation, availability toggle, delete; nutrition fields intact publicly', async () => {
      const k = await createLiveKitchen(api, admin);
      const bad = await api.post('/partner/menu', { token: k.token, body: { name: 'x', price: -5 } });
      expect(bad.status).toBe(400);
      const mk = await api.post('/partner/menu', { token: k.token, body: { name: 'Menu Item Two', images: ['https://cdn.example.test/a.jpg'], price: 120, foodType: 'VEG', calories: 300, proteinG: 12, isAvailable: true } });
      expect(mk.status).toBe(201);
      const pub = await api.get(`/meals/${mk.data.id}`);
      expect(pub.data.nutrition).toMatchObject({ calories: 300, proteinG: 12 });
      const av = await api.patch(`/partner/menu/${mk.data.id}/availability`, { token: k.token, body: { isAvailable: false } });
      expect(av.status).toBe(200);
      const upd = await api.patch(`/partner/menu/${mk.data.id}`, { token: k.token, body: { price: 130 } });
      expect(upd.status).toBe(200);
      expect((await api.delete(`/partner/menu/${mk.data.id}`, { token: k.token })).status).toBeLessThan(300);
      expect((await api.get(`/partner/menu/${mk.data.id}`, { token: k.token })).status).toBe(404);
    });
  });
});
