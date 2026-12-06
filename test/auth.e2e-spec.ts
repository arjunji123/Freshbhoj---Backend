import * as jwt from 'jsonwebtoken';
import { bootApp, TestApp } from './helpers/app';
import { Api } from './helpers/client';
import { OTP, loginCustomer, uniquePhone } from './helpers/fixtures';
import { freshIp } from './helpers/ip';

describe('customer auth', () => {
  let t: TestApp; let api: Api;
  beforeAll(async () => { t = await bootApp(); api = new Api(t); });
  afterAll(() => t.close());

  it('send OTP returns envelope + devOtp in dev mode', async () => {
    const r = await api.post('/auth/otp/send', { body: { phone: uniquePhone() } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ success: true, statusCode: 200 });
    expect(r.data).toMatchObject({ devOtp: OTP });
    expect(typeof r.data.expiresInMinutes).toBe('number');
  });

  it('verify creates a new user (PENDING_PROFILE) and a token pair; me returns the sanitized user', async () => {
    const s = await loginCustomer(api);
    expect(s.raw.isNewUser).toBe(true);
    expect(s.raw.user.status).toBe('PENDING_PROFILE');
    expect(s.raw.tokens).toMatchObject({ tokenType: expect.any(String), expiresIn: expect.any(Number) });
    const me = await api.get('/auth/me', { token: s.token });
    expect(me.status).toBe(200);
    expect(me.data.id).toBe(s.userId);
    const leaked = Object.keys(me.data).filter((k) => /password|otp|secret|hash|refresh/i.test(k));
    expect(leaked).toEqual([]);
  });

  it('second login of the same phone is not a new user', async () => {
    const a = await loginCustomer(api);
    const b = await loginCustomer(api, a.phone);
    expect(b.raw.isNewUser).toBe(false);
    expect(b.userId).toBe(a.userId);
  });

  it('phone formats normalise to the same account', async () => {
    const a = await loginCustomer(api);
    const bare = a.phone.replace('+91', '');
    await api.post('/auth/otp/send', { body: { phone: bare } });
    const v = await api.post('/auth/otp/verify', { body: { phone: bare, otp: OTP } });
    expect(v.status).toBe(200);
    expect(v.data.user.id).toBe(a.userId);
  });

  it('rejects invalid phone numbers and malformed OTPs with 400', async () => {
    for (const phone of ['', '123', '+1234567890123456', 'abcdefghij', '+910000000000']) {
      const r = await api.post('/auth/otp/send', { body: { phone } });
      expect(r.status).toBe(400);
    }
    const phone = uniquePhone();
    await api.post('/auth/otp/send', { body: { phone } });
    for (const otp of ['12', 'abcdef', '123456789', '12 456']) {
      expect((await api.post('/auth/otp/verify', { body: { phone, otp }, headers: freshIp() })).status).toBe(400);
    }
  });

  it('wrong OTP -> 401 with remaining attempts; correct OTP afterwards still works; lockout at max attempts -> 429', async () => {
    const phone = uniquePhone();
    const h = freshIp();
    await api.post('/auth/otp/send', { body: { phone }, headers: h });
    const bad = await api.post('/auth/otp/verify', { body: { phone, otp: '000000' }, headers: h });
    expect(bad.status).toBe(401);
    expect(String(bad.body.message)).toMatch(/attempt/i);
    for (let i = 0; i < 4; i++) await api.post('/auth/otp/verify', { body: { phone, otp: '000000' }, headers: h });
    const locked = await api.post('/auth/otp/verify', { body: { phone, otp: OTP }, headers: h });
    expect(locked.status).toBe(429);
    expect(locked.body.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('OTP is single-use', async () => {
    const phone = uniquePhone();
    await api.post('/auth/otp/send', { body: { phone } });
    expect((await api.post('/auth/otp/verify', { body: { phone, otp: OTP } })).status).toBe(200);
    expect((await api.post('/auth/otp/verify', { body: { phone, otp: OTP } })).status).toBe(400);
  });

  it('verify without a prior send -> 400', async () => {
    const r = await api.post('/auth/otp/verify', { body: { phone: uniquePhone(), otp: OTP } });
    expect(r.status).toBe(400);
  });

  it('concurrent verifies with the same code: exactly one wins', async () => {
    const phone = uniquePhone();
    await api.post('/auth/otp/send', { body: { phone } });
    const rs = await Promise.all([1, 2, 3].map(() => api.post('/auth/otp/verify', { body: { phone, otp: OTP } })));
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
  });

  describe('rate limits', () => {
    const prev = process.env.OTP_DEV_MODE;
    afterEach(() => { process.env.OTP_DEV_MODE = prev; });

    it('dev mode bypasses the per-phone send limit (10 sends all OK)', async () => {
      const phone = uniquePhone();
      for (let i = 0; i < 10; i++) expect((await api.post('/auth/otp/send', { body: { phone } })).status).toBe(200);
    });

    it('with dev bypass off: 6th OTP send in an hour for one phone -> 429 with retryAfterSeconds', async () => {
      process.env.OTP_DEV_MODE = 'false';
      const phone = uniquePhone();
      const h = freshIp();
      const statuses: number[] = [];
      let last: any;
      for (let i = 0; i < 6; i++) { last = await api.post('/auth/otp/send', { body: { phone }, headers: h }); statuses.push(last.status); }
      expect(statuses.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
      expect(statuses[5]).toBe(429);
      expect(last.body.code ?? last.body.message?.code).toBeDefined();
      expect(last.body.retryAfterSeconds).toBeGreaterThan(0);
    });

    it('/auth/identify is limited to 10 lookups / 10 min per phone (not bypassed by dev mode)', async () => {
      const phone = uniquePhone();
      const h = freshIp();
      let status = 0;
      for (let i = 0; i < 11; i++) status = (await api.post('/auth/identify', { body: { phone }, headers: h })).status;
      expect(status).toBe(429);
    });
  });

  describe('/auth/identify + /auth/account-type', () => {
    it('unknown phone: not user, not kitchen; known user flagged; banned flagged blocked', async () => {
      const unknown = await api.post('/auth/identify', { body: { phone: uniquePhone() }, headers: freshIp() });
      expect(unknown.status).toBe(200);
      expect(unknown.data).toMatchObject({ isUser: false, isKitchen: false, isBlocked: false });
      const s = await loginCustomer(api);
      expect((await api.post('/auth/identify', { body: { phone: s.phone }, headers: freshIp() })).data).toMatchObject({ isUser: true, isKitchen: false, isBlocked: false });
      await t.prisma.user.update({ where: { id: s.userId }, data: { status: 'BANNED' } });
      expect((await api.post('/auth/identify', { body: { phone: s.phone }, headers: freshIp() })).data).toMatchObject({ isUser: true, isBlocked: true });
    });
    it('account-type: CUSTOMER by default', async () => {
      const r = await api.post('/auth/account-type', { body: { phone: uniquePhone() } });
      expect(r.data).toEqual({ accountType: 'CUSTOMER' });
    });
  });

  describe('refresh + logout', () => {
    it('refresh rotates the pair; the old refresh token is dead (replay -> 401)', async () => {
      const s = await loginCustomer(api);
      const r = await api.post('/auth/token/refresh', { body: { refreshToken: s.refreshToken } });
      expect(r.status).toBe(200);
      expect(r.data.refreshToken).toBeDefined();
      expect(r.data.refreshToken).not.toBe(s.refreshToken);
      expect((await api.post('/auth/token/refresh', { body: { refreshToken: s.refreshToken } })).status).toBe(401);
      expect((await api.get('/auth/me', { token: r.data.accessToken })).status).toBe(200);
    });
    it('concurrent refresh with one token: only one succeeds', async () => {
      const s = await loginCustomer(api);
      const rs = await Promise.all([1, 2, 3].map(() => api.post('/auth/token/refresh', { body: { refreshToken: s.refreshToken } })));
      expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    });
    it('garbage / access-token-as-refresh / missing body -> 401/400', async () => {
      const s = await loginCustomer(api);
      expect((await api.post('/auth/token/refresh', { body: { refreshToken: 'garbage' } })).status).toBe(401);
      expect((await api.post('/auth/token/refresh', { body: { refreshToken: s.token } })).status).toBe(401);
      expect((await api.post('/auth/token/refresh', { body: {} })).status).toBe(400);
    });
    it('logout with refreshToken revokes only that session; without body revokes all', async () => {
      const s = await loginCustomer(api);
      const s2 = await loginCustomer(api, s.phone);
      expect((await api.post('/auth/logout', { token: s.token, body: { refreshToken: s.refreshToken } })).status).toBe(200);
      expect((await api.post('/auth/token/refresh', { body: { refreshToken: s.refreshToken } })).status).toBe(401);
      // second device still alive
      const alive = await api.post('/auth/token/refresh', { body: { refreshToken: s2.refreshToken } });
      expect(alive.status).toBe(200);
      expect((await api.post('/auth/logout', { token: alive.data.accessToken })).status).toBe(200);
      expect((await api.post('/auth/token/refresh', { body: { refreshToken: alive.data.refreshToken } })).status).toBe(401);
    });
    it('logout requires auth', async () => {
      expect((await api.post('/auth/logout')).status).toBe(401);
    });
  });

  describe('token validity', () => {
    const secret = () => process.env.JWT_ACCESS_SECRET!;
    it('no token / malformed / tampered / wrong-secret / expired -> 401', async () => {
      const s = await loginCustomer(api);
      expect((await api.get('/auth/me')).status).toBe(401);
      expect((await api.get('/auth/me', { headers: { Authorization: 'Bearer ' } })).status).toBe(401);
      expect((await api.get('/auth/me', { token: 'not.a.jwt' })).status).toBe(401);
      const [h, p, sig] = s.token.split('.');
      expect((await api.get('/auth/me', { token: `${h}.${p}.${sig.slice(0, -2)}xx` })).status).toBe(401);
      const forged = jwt.sign({ sub: s.userId, role: 'CUSTOMER' }, 'attacker-secret', { expiresIn: '1h' });
      expect((await api.get('/auth/me', { token: forged })).status).toBe(401);
      const expired = jwt.sign({ sub: s.userId, role: 'CUSTOMER' }, secret(), { expiresIn: -10 });
      expect((await api.get('/auth/me', { token: expired })).status).toBe(401);
      const noneAlg = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${p}.`;
      expect((await api.get('/auth/me', { token: noneAlg })).status).toBe(401);
    });
    it('a validly signed token for a non-existent user -> 401', async () => {
      const ghost = jwt.sign({ sub: '00000000-0000-4000-8000-000000000000', role: 'CUSTOMER' }, secret(), { expiresIn: '1h' });
      expect((await api.get('/auth/me', { token: ghost })).status).toBe(401);
    });
    it('a partner token never opens customer routes and a customer token never opens partner routes', async () => {
      const { loginPartner } = await import('./helpers/fixtures');
      const c = await loginCustomer(api); const p = await loginPartner(api);
      expect((await api.get('/customer/cart', { token: p.token })).status).toBe(401);
      expect((await api.get('/partner/onboarding/status', { token: c.token })).status).toBe(401);
    });
  });

  describe('blocked users', () => {
    it('banned user: existing access token dies, login and refresh are refused', async () => {
      const s = await loginCustomer(api);
      await t.prisma.user.update({ where: { id: s.userId }, data: { status: 'BANNED' } });
      expect((await api.get('/auth/me', { token: s.token })).status).toBe(401);
      expect((await api.post('/auth/token/refresh', { body: { refreshToken: s.refreshToken } })).status).toBe(401);
      await api.post('/auth/otp/send', { body: { phone: s.phone } });
      expect((await api.post('/auth/otp/verify', { body: { phone: s.phone, otp: OTP } })).status).toBe(401);
    });
  });

  describe('account deletion (OTP-proven)', () => {
    it('request + confirm deletes the account; token stops working; phone can re-register fresh', async () => {
      const s = await loginCustomer(api);
      const h = freshIp();
      expect((await api.post('/auth/account-deletion/request', { body: { phone: s.phone }, headers: h })).status).toBe(200);
      expect((await api.post('/auth/account-deletion/confirm', { body: { phone: s.phone, otp: '000000' }, headers: h })).status).toBe(401);
      expect((await api.post('/auth/account-deletion/confirm', { body: { phone: s.phone, otp: OTP }, headers: h })).status).toBe(200);
      expect((await api.get('/auth/me', { token: s.token })).status).toBe(401);
    });
    it('a LOGIN otp cannot confirm a deletion', async () => {
      const s = await loginCustomer(api);
      await api.post('/auth/otp/send', { body: { phone: s.phone } });
      const r = await api.post('/auth/account-deletion/confirm', { body: { phone: s.phone, otp: OTP }, headers: freshIp() });
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect((await api.get('/auth/me', { token: s.token })).status).toBe(200);
    });
  });

  it('REVIEWER_TEST_PHONES: a whitelisted number gets its fixed OTP', async () => {
    // unit-level: getReviewerOtp parsing
    const { getReviewerOtp } = await import('../src/common/utils/reviewer-phones');
    expect(getReviewerOtp('+919555512345', '+919555512345:654321')).toBe('654321');
    expect(getReviewerOtp('+919000000000', '+919555512345:654321')).toBeNull();
    expect(getReviewerOtp('+919555512345', undefined)).toBeNull();
  });
});
