import { bootApp, TestApp } from './helpers/app';
import { Api } from './helpers/client';
import { customerWithAddress, loginCustomer, loginPartner, OTP, uniquePhone } from './helpers/fixtures';

/** Play Store: account deletion must work from the public web page AND in-app, for customers and kitchens. */
describe('account deletion (public OTP flow used by the web page and both apps)', () => {
  let t: TestApp; let api: Api;
  beforeAll(async () => { t = await bootApp(); api = new Api(t); });
  afterAll(async () => { await t.close(); });

  it('customer: request -> wrong code -> confirm scrubs personal data and kills the session', async () => {
    const c = await customerWithAddress(api);
    const req = await api.post('/auth/account-deletion/request', { body: { phone: c.phone } });
    expect(req.status).toBe(200);
    expect((await api.post('/auth/account-deletion/confirm', { body: { phone: c.phone, otp: '000000' } })).status).toBe(401);
    // still alive after a wrong code
    expect((await api.get('/customer/profile', { token: c.token })).status).toBe(200);
    const done = await api.post('/auth/account-deletion/confirm', { body: { phone: c.phone, otp: OTP } });
    expect(done.status).toBe(200);
    const u = await t.prisma.user.findUniqueOrThrow({ where: { id: c.userId } });
    expect(u).toMatchObject({ status: 'DELETED', fullName: null, email: null, profileImage: null });
    expect(u.phone).toBe(`deleted:${c.userId}`);
    expect(await t.prisma.address.count({ where: { userId: c.userId } })).toBe(0);
    expect(await t.prisma.refreshToken.count({ where: { userId: c.userId } })).toBe(0);
    // old access + refresh tokens no longer work
    expect((await api.get('/customer/profile', { token: c.token })).status).toBe(401);
    expect((await api.post('/auth/refresh', { body: { refreshToken: c.refreshToken } })).status).toBeGreaterThanOrEqual(400);
    // the number is free again: a fresh account can be created with it
    const again = await loginCustomer(api, c.phone);
    expect(again.userId).not.toBe(c.userId);
  });

  it('customer: code is single use; unknown numbers get the same success (no enumeration)', async () => {
    const c = await loginCustomer(api);
    await api.post('/auth/account-deletion/request', { body: { phone: c.phone } });
    expect((await api.post('/auth/account-deletion/confirm', { body: { phone: c.phone, otp: OTP } })).status).toBe(200);
    expect((await api.post('/auth/account-deletion/confirm', { body: { phone: c.phone, otp: OTP } })).status).toBe(400);
    const ghost = uniquePhone();
    expect((await api.post('/auth/account-deletion/request', { body: { phone: ghost } })).status).toBe(200);
    expect((await api.post('/auth/account-deletion/confirm', { body: { phone: ghost, otp: OTP } })).status).toBe(200);
  });

  it('customer: confirm without a request, and invalid phones, are rejected', async () => {
    const c = await loginCustomer(api);
    expect((await api.post('/auth/account-deletion/confirm', { body: { phone: c.phone, otp: OTP } })).status).toBe(400);
    expect((await api.post('/auth/account-deletion/request', { body: { phone: '12345' } })).status).toBe(400);
    expect((await api.get('/customer/profile', { token: c.token })).status).toBe(200);
  });

  it('kitchen: same flow scrubs the partner account and revokes sessions', async () => {
    const p = await loginPartner(api);
    await api.patch('/partner/profile', { token: p.token, body: { ownerName: 'Delete Me' } });
    expect((await api.post('/partner/auth/account-deletion/request', { body: { phone: p.phone } })).status).toBe(200);
    expect((await api.post('/partner/auth/account-deletion/confirm', { body: { phone: p.phone, otp: '999999' } })).status).toBe(401);
    expect((await api.post('/partner/auth/account-deletion/confirm', { body: { phone: p.phone, otp: OTP } })).status).toBe(200);
    const a = await t.prisma.kitchenAccount.findUniqueOrThrow({ where: { id: p.userId } });
    expect(a.ownerName).toBeNull();
    expect(a.email).toBeNull();
    expect(a.phone).not.toBe(p.phone);
    expect(await t.prisma.kitchenRefreshToken.count({ where: { accountId: p.userId, isRevoked: false } })).toBe(0);
    expect((await api.get('/partner/kitchen', { token: p.token })).status).toBe(401);
  });

  it('a customer token cannot be used to delete (public endpoint is phone-OTP only, no body spoofing of other numbers)', async () => {
    const victim = await loginCustomer(api);
    const attacker = await loginCustomer(api);
    await api.post('/auth/account-deletion/request', { token: attacker.token, body: { phone: attacker.phone } });
    // attacker's code does not delete the victim
    expect((await api.post('/auth/account-deletion/confirm', { body: { phone: victim.phone, otp: OTP } })).status).toBe(400);
    expect((await api.get('/customer/profile', { token: victim.token })).status).toBe(200);
  });
});
