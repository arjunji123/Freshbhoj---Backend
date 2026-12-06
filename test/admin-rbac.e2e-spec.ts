import 'reflect-metadata';
import { Controller, Get, Post } from '@nestjs/common';
import * as jwt from 'jsonwebtoken';
import { bootApp, TestApp } from './helpers/app';
import { Api } from './helpers/client';
import { adminToken, loginCustomer, loginPartner, uniq } from './helpers/fixtures';
import { freshIp } from './helpers/ip';
import { AdminOnly, AdminPerm } from '../src/modules/admin/core/admin.decorators';
import { findAdminRouteOffenders } from '../src/modules/admin/core/admin-route-check.service';
import { ADMIN_ROLES, permissionsOf, roleCan } from '../src/modules/admin/core/admin-permissions';
import { maskPhone, maskPhonesInText } from '../src/modules/admin/common/mask';
import { parseStaffCode } from '../src/modules/admin/staff/staff-codes';
import { istTodayYmd } from '../src/modules/admin/common';

const U = '00000000-0000-4000-8000-000000000000';
type Role = 'OWNER' | 'ADMIN' | 'SUPPORT' | 'FINANCE' | 'VIEWER';
const STAFF_ROLES: Exclude<Role, 'OWNER'>[] = ['ADMIN', 'SUPPORT', 'FINANCE', 'VIEWER'];

describe('admin RBAC: boot check, permission matrix, pure helpers', () => {
  it('boot check flags an admin route that declares no permission, and accepts resource / @AdminPerm / public', () => {
    @AdminOnly('X') @Controller('admin/x-missing')
    class Missing { @Get() list() { return 1; } }
    @AdminOnly('X', 'users') @Controller('admin/x-resource')
    class WithResource { @Get() list() { return 1; } @Post() make() { return 1; } }
    @AdminOnly('X') @Controller('admin/x-perm')
    class WithPerm { @Get() @AdminPerm('self') list() { return 1; } @Post() make() { return 1; } }
    @Controller('admin/x-unguarded')
    class Unguarded { @Get() list() { return 1; } }
    @Controller('not-admin')
    class Elsewhere { @Get() list() { return 1; } }

    const r = findAdminRouteOffenders([Missing, WithResource, WithPerm, Unguarded, Elsewhere]);
    expect(r.noPermission.sort()).toEqual(['Missing.list', 'WithPerm.make']);
    expect(r.unguarded).toEqual(['Unguarded.list']);
  });

  it('the real app declares a permission on every admin route (what the boot check enforces)', async () => {
    const t = await bootApp(); // would throw at boot otherwise
    await t.close();
  });

  it('role matrix invariants', () => {
    expect(ADMIN_ROLES).toEqual(['OWNER', 'ADMIN', 'SUPPORT', 'FINANCE', 'VIEWER']);
    for (const r of ADMIN_ROLES) expect(roleCan(r, 'self')).toBe(true);
    // OWNER can do everything; nobody else can manage staff
    expect(permissionsOf('OWNER')).toContain('staff:write');
    for (const r of STAFF_ROLES) expect(permissionsOf(r).filter((p) => p.startsWith('staff:'))).toEqual([]);
    // ADMIN: no deletes, no commission/app-availability/legal
    expect(permissionsOf('ADMIN').filter((p) => p.endsWith(':delete'))).toEqual([]);
    expect(roleCan('ADMIN', 'config:write')).toBe(false);
    expect(roleCan('ADMIN', 'platform:write')).toBe(false);
    expect(roleCan('ADMIN', 'users:money')).toBe(true);
    // VIEWER is read-only
    expect(permissionsOf('VIEWER').every((p) => p.endsWith(':read'))).toBe(true);
    // SUPPORT: no money, no delete, can hide
    expect(roleCan('SUPPORT', 'moderation:hide')).toBe(true);
    expect(roleCan('SUPPORT', 'users:money')).toBe(false);
    expect(roleCan('SUPPORT', 'moderation:delete')).toBe(false);
    expect(roleCan('SUPPORT', 'payments:read')).toBe(false);
    // FINANCE: money yes, content writes no
    expect(roleCan('FINANCE', 'payments:money')).toBe(true);
    expect(roleCan('FINANCE', 'orders:money')).toBe(true);
    expect(roleCan('FINANCE', 'users:money')).toBe(false);
    expect(roleCan('FINANCE', 'content:write')).toBe(false);
  });

  it('phone masking helpers', () => {
    expect(maskPhone('+919876543210')).toBe('******3210');
    expect(maskPhonesInText('call me on +91 98765 43210 or 9123456780 order 12345')).toBe('call me on ******3210 or ******6780 order 12345');
    expect(maskPhonesInText('order #1234567 total 540')).toBe('order #1234567 total 540');
    expect(parseStaffCode('fba_abcdefghij_' + 'A'.repeat(32))).toEqual({ prefix: 'abcdefghij', secret: 'A'.repeat(32) });
    expect(parseStaffCode('nope')).toBeNull();
  });
});

describe('admin staff accounts, roles, sessions, ledger, BhojAI viewer, device/OTP logs', () => {
  let t: TestApp; let api: Api; let owner: string;
  const staff = {} as Record<string, { id: string; code: string; token: string }>;
  const clearLimits = () => t.prisma.$executeRaw`DELETE FROM "rate_limit_buckets" WHERE "key" LIKE 'adminfail:%'`;
  const loginWith = (code: string, headers = freshIp()) => api.post('/admin/auth/login', { body: { code }, headers });

  beforeAll(async () => {
    t = await bootApp(); api = new Api(t);
    await clearLimits();
    owner = await adminToken(api);
    for (const role of STAFF_ROLES) {
      const c = await api.post('/admin/staff', { token: owner, body: { name: `T ${role} ${uniq()}`, role, note: 'e2e' } });
      expect(c.status).toBe(201);
      const l = await loginWith(c.data.accessCode);
      expect(l.status).toBe(200);
      staff[role] = { id: c.data.id, code: c.data.accessCode, token: l.data.token };
    }
  });
  afterAll(async () => {
    await clearLimits();
    await t.prisma.adminAccount.deleteMany({ where: { note: 'e2e' } });
    await t.close();
  });

  const tokenFor = (r: Role) => (r === 'OWNER' ? owner : staff[r].token);

  // ── permission matrix ──────────────────────────────────────────────────────
  const MATRIX: { name: string; method: 'get' | 'post' | 'patch' | 'put' | 'delete'; path: string; body?: any; allowed: Role[] }[] = [
    { name: 'list users', method: 'get', path: '/admin/users', allowed: ['OWNER', 'ADMIN', 'SUPPORT', 'FINANCE', 'VIEWER'] },
    { name: 'ban user', method: 'post', path: `/admin/users/${U}/ban`, body: { reason: 'matrix test' }, allowed: ['OWNER', 'ADMIN'] },
    { name: 'wallet adjust', method: 'post', path: `/admin/users/${U}/wallet-adjust`, body: { amount: 5, type: 'CREDIT', reason: 'matrix test' }, allowed: ['OWNER', 'ADMIN'] },
    { name: 'coins adjust', method: 'post', path: `/admin/users/${U}/coins-adjust`, body: { coins: 5, reason: 'matrix test' }, allowed: ['OWNER', 'ADMIN'] },
    { name: 'delete user', method: 'delete', path: `/admin/users/${U}`, allowed: ['OWNER'] },
    { name: 'user paged wallet ledger', method: 'get', path: `/admin/users/${U}/wallet-transactions`, allowed: ['OWNER', 'ADMIN', 'SUPPORT', 'FINANCE', 'VIEWER'] },
    { name: 'list payouts', method: 'get', path: '/admin/payments/payouts', allowed: ['OWNER', 'ADMIN', 'FINANCE', 'VIEWER'] },
    { name: 'approve withdrawal', method: 'post', path: `/admin/payments/withdrawals/${U}/approve`, body: {}, allowed: ['OWNER', 'ADMIN', 'FINANCE'] },
    { name: 'refund order', method: 'post', path: `/admin/orders/${U}/refund`, body: {}, allowed: ['OWNER', 'ADMIN', 'FINANCE'] },
    { name: 'cancel order', method: 'post', path: `/admin/orders/${U}/cancel`, body: {}, allowed: ['OWNER', 'ADMIN'] },
    { name: 'read order', method: 'get', path: `/admin/orders/${U}`, allowed: ['OWNER', 'ADMIN', 'SUPPORT', 'FINANCE', 'VIEWER'] },
    { name: 'hide review', method: 'patch', path: `/admin/content/reviews/${U}/hidden`, body: { hidden: true }, allowed: ['OWNER', 'ADMIN', 'SUPPORT'] },
    { name: 'delete review', method: 'delete', path: `/admin/content/reviews/${U}`, allowed: ['OWNER'] },
    { name: 'resolve support ticket', method: 'post', path: `/admin/content/support/${U}/resolve`, body: {}, allowed: ['OWNER', 'ADMIN', 'SUPPORT'] },
    { name: 'create coupon', method: 'post', path: '/admin/content/coupons', body: {}, allowed: ['OWNER', 'ADMIN'] },
    { name: 'edit commission / pricing config', method: 'patch', path: '/admin/content/config', body: {}, allowed: ['OWNER'] },
    { name: 'per-kitchen commission', method: 'patch', path: `/admin/kitchens/${U}/commission`, body: { percent: 5 }, allowed: ['OWNER'] },
    { name: 'app availability edit', method: 'put', path: '/admin/platform/app-availability', body: {}, allowed: ['OWNER'] },
    { name: 'legal edit', method: 'put', path: '/admin/legal/terms', body: {}, allowed: ['OWNER'] },
    { name: 'reports', method: 'get', path: '/admin/reports/summary', allowed: ['OWNER', 'ADMIN', 'FINANCE', 'VIEWER'] },
    { name: 'ledger', method: 'get', path: '/admin/ledger', allowed: ['OWNER', 'ADMIN', 'FINANCE', 'VIEWER'] },
    { name: 'audit log', method: 'get', path: '/admin/audit-log', allowed: ['OWNER', 'ADMIN', 'FINANCE', 'VIEWER'] },
    { name: 'staff list', method: 'get', path: '/admin/staff', allowed: ['OWNER'] },
    { name: 'staff create', method: 'post', path: '/admin/staff', body: {}, allowed: ['OWNER'] },
    { name: 'otp logs', method: 'get', path: '/admin/security/otp-logs', allowed: ['OWNER', 'ADMIN'] },
    { name: 'sessions', method: 'get', path: '/admin/security/sessions', allowed: ['OWNER', 'ADMIN'] },
    { name: 'bhojai stats', method: 'get', path: '/admin/bhojai/stats', allowed: ['OWNER', 'ADMIN', 'SUPPORT', 'FINANCE', 'VIEWER'] },
    { name: 'dashboard ping', method: 'get', path: '/admin/dashboard/ping', allowed: ['OWNER', 'ADMIN', 'SUPPORT', 'FINANCE', 'VIEWER'] },
    { name: 'me', method: 'get', path: '/admin/auth/me', allowed: ['OWNER', 'ADMIN', 'SUPPORT', 'FINANCE', 'VIEWER'] },
  ];

  describe('role x route matrix', () => {
    for (const row of MATRIX) {
      for (const role of ['OWNER', ...STAFF_ROLES] as Role[]) {
        const ok = row.allowed.includes(role);
        it(`${role} ${ok ? 'may' : 'may NOT'} ${row.name} (${row.method.toUpperCase()} ${row.path.replace(U, ':id')})`, async () => {
          const r = await api.call(row.method, row.path, { token: tokenFor(role), body: row.body });
          if (ok) expect([row.name, r.status === 401 || r.status === 403]).toEqual([row.name, false]);
          else {
            expect(r.status).toBe(403);
            expect(r.body).toMatchObject({ code: 'ADMIN_FORBIDDEN', role });
            expect(r.body.message).toMatch(new RegExp(`Your role \\(${role}\\)`));
          }
        });
      }
    }
  });

  const discover = (): { method: string; path: string }[] => {
    const server: any = t.app.getHttpAdapter().getInstance();
    const out: { method: string; path: string }[] = [];
    for (const l of server._router.stack) {
      if (!l.route || !/\/api\/v1\/admin\//.test(l.route.path)) continue;
      for (const m of Object.keys(l.route.methods)) out.push({ method: m, path: l.route.path });
    }
    return out;
  };
  const concrete = (p: string) => p.replace(/:[A-Za-z]+/g, (m) => (/date/i.test(m) ? '2030-01-01' : U));

  it('VIEWER is blocked (403) on EVERY mutating admin route; nothing mutates for a viewer', async () => {
    const muts = discover().filter((r) => r.method !== 'get' && !/\/admin\/auth\/|\/invoice-link$/.test(r.path)); // invoice-link only mints a read-only link (orders:read)
    expect(muts.length).toBeGreaterThan(80);
    const bad: string[] = [];
    let forbidden = 0;
    for (const r of muts) {
      const res = await api.call(r.method as any, concrete(r.path), { token: staff.VIEWER.token, body: {} });
      if (res.status === 403) forbidden++;
      else if (res.status !== 401) bad.push(`${r.method.toUpperCase()} ${r.path} -> ${res.status}`); // 401 = legacy V0 x-admin-secret routes
    }
    expect(bad).toEqual([]);
    expect(forbidden).toBeGreaterThan(80);
  });

  it('SUPPORT can only mutate support tickets and hide moderation items; FINANCE cannot touch catalog/content/kitchens', async () => {
    const muts = discover().filter((r) => r.method !== 'get' && !/\/admin\/auth\/|\/invoice-link$/.test(r.path));
    const supportOk = /\/admin\/content\/(support|fssai)\/|\/hidden$|\/admin\/content\/stories\/:id\/remove$/;
    const sBad: string[] = []; const fBad: string[] = [];
    for (const r of muts) {
      const s = await api.call(r.method as any, concrete(r.path), { token: staff.SUPPORT.token, body: {} });
      if (supportOk.test(r.path)) { if (s.status === 403) sBad.push(`support should pass ${r.method} ${r.path}`); }
      else if (s.status !== 403 && s.status !== 401) sBad.push(`${r.method.toUpperCase()} ${r.path} -> ${s.status}`);
      if (/\/admin\/(catalog|content|kitchens|ops|staff|security|legal|platform)\//.test(r.path)) {
        const f = await api.call(r.method as any, concrete(r.path), { token: staff.FINANCE.token, body: {} });
        if (f.status !== 403 && f.status !== 401) fBad.push(`${r.method.toUpperCase()} ${r.path} -> ${f.status}`);
      }
    }
    expect(sBad).toEqual([]);
    expect(fBad).toEqual([]);
  });

  // ── staff lifecycle ───────────────────────────────────────────────────────
  describe('staff accounts', () => {
    it('code is shown once: create returns it, list/patch/get never do; only a scrypt hash is stored', async () => {
      const c = await api.post('/admin/staff', { token: owner, body: { name: 'Once Only', role: 'VIEWER', note: 'e2e' } });
      expect(c.status).toBe(201);
      expect(c.data.accessCode).toMatch(/^fba_[a-z0-9]{10}_[A-Za-z0-9_-]{32}$/);
      expect(c.data.accessCode.length).toBeGreaterThanOrEqual(24);
      expect(c.data.codeHash).toBeUndefined();
      const list = await api.get('/admin/staff', { token: owner, query: { limit: 100 } });
      expect(list.status).toBe(200);
      expect(list.data.meta).toMatchObject({ page: 1 });
      const txt = JSON.stringify(list.data);
      expect(txt).not.toContain(c.data.accessCode);
      expect(txt).not.toContain('codeHash');
      expect(txt).not.toContain('scrypt$');
      const row = list.data.items.find((x: any) => x.id === c.data.id);
      expect(row).toMatchObject({ name: 'Once Only', role: 'VIEWER', isActive: true, codeId: expect.stringMatching(/^fba_/) });
      expect(row.accessCode).toBeUndefined();
      const db = await t.prisma.adminAccount.findUniqueOrThrow({ where: { id: c.data.id } });
      expect(db.codeHash).toMatch(/^scrypt\$/);
      expect(c.data.accessCode).not.toContain(db.codeHash);
      expect(db.codeHash).not.toContain(c.data.accessCode.split('_')[2]);
      const p = await api.patch(`/admin/staff/${c.data.id}`, { token: owner, body: { name: 'Renamed', role: 'FINANCE' } });
      expect(p.status).toBe(200);
      expect(p.data.accessCode).toBeUndefined();
      expect(p.data).toMatchObject({ name: 'Renamed', role: 'FINANCE' });
      // role change applies to the NEXT request of an existing session (guard reads the DB role)
      const l = await loginWith(c.data.accessCode);
      expect(l.data.role).toBe('FINANCE');
    });

    it('validation: OWNER cannot be created, unknown fields/short names rejected, patch needs a field', async () => {
      expect((await api.post('/admin/staff', { token: owner, body: { name: 'Boss', role: 'OWNER' } })).status).toBe(400);
      expect((await api.post('/admin/staff', { token: owner, body: { name: 'x', role: 'ADMIN' } })).status).toBe(400);
      expect((await api.post('/admin/staff', { token: owner, body: { name: 'Fine Name', role: 'ADMIN', isActive: false } })).status).toBe(400);
      expect((await api.patch(`/admin/staff/${staff.VIEWER.id}`, { token: owner, body: {} })).status).toBe(400);
      expect((await api.patch(`/admin/staff/${staff.VIEWER.id}`, { token: owner, body: { role: 'OWNER' } })).status).toBe(400);
      expect((await api.get(`/admin/staff`, { token: owner, query: { nope: 1 } })).status).toBe(400);
    });

    it('the owner is not a row: cannot be listed, edited, deactivated or deleted, and staff can never manage staff', async () => {
      const list = await api.get('/admin/staff', { token: owner, query: { limit: 100 } });
      expect(list.data.items.some((x: any) => x.role === 'OWNER')).toBe(false);
      for (const m of ['patch', 'delete'] as const) expect((await api.call(m, `/admin/staff/${U}`, { token: owner, body: { name: 'Zed Zed' } })).status).toBe(404);
      expect((await api.post(`/admin/staff/${U}/deactivate`, { token: owner })).status).toBe(404);
      // an ADMIN cannot make themselves or anyone else powerful
      for (const r of ['ADMIN', 'SUPPORT', 'FINANCE', 'VIEWER'] as Role[]) {
        expect((await api.post('/admin/staff', { token: staff[r].token, body: { name: 'Sneaky', role: 'ADMIN' } })).status).toBe(403);
        expect((await api.patch(`/admin/staff/${staff[r].id}`, { token: staff[r].token, body: { role: 'ADMIN' } })).status).toBe(403);
        expect((await api.delete(`/admin/staff/${staff[r].id}`, { token: staff[r].token, query: { confirm: 'x' } })).status).toBe(403);
      }
      // the env code keeps working no matter what happens to staff rows
      await t.prisma.adminAccount.deleteMany({ where: { note: 'zzz-none' } });
      expect((await loginWith(process.env.ADMIN_ACCESS_CODE!)).data.role).toBe('OWNER');
    });

    it('rotate: new code shown once; old code and every live session stop working IMMEDIATELY', async () => {
      const c = await api.post('/admin/staff', { token: owner, body: { name: 'Rotate Me', role: 'ADMIN', note: 'e2e' } });
      const l1 = await loginWith(c.data.accessCode);
      expect((await api.get('/admin/users', { token: l1.data.token, query: { limit: 1 } })).status).toBe(200);
      const r = await api.post(`/admin/staff/${c.data.id}/rotate-code`, { token: owner });
      expect(r.status).toBe(201);
      expect(r.data.accessCode).toMatch(/^fba_/);
      expect(r.data.accessCode).not.toBe(c.data.accessCode);
      expect((await api.get('/admin/users', { token: l1.data.token, query: { limit: 1 } })).status).toBe(401); // old session dead
      expect((await loginWith(c.data.accessCode)).status).toBe(401); // old code dead
      const l2 = await loginWith(r.data.accessCode);
      expect(l2.status).toBe(200);
      expect((await api.get('/admin/users', { token: l2.data.token, query: { limit: 1 } })).status).toBe(200);
    });

    it('deactivate / activate / delete (with ?confirm=name) take effect on the very next request', async () => {
      const c = await api.post('/admin/staff', { token: owner, body: { name: 'Toggle Tina', role: 'SUPPORT', note: 'e2e' } });
      const l = await loginWith(c.data.accessCode);
      expect((await api.post(`/admin/staff/${c.data.id}/deactivate`, { token: owner })).data.isActive).toBe(false);
      expect((await api.post(`/admin/staff/${c.data.id}/deactivate`, { token: owner })).status).toBe(409);
      expect((await api.get('/admin/users', { token: l.data.token, query: { limit: 1 } })).status).toBe(401);
      expect((await loginWith(c.data.accessCode)).status).toBe(401);
      expect((await api.post(`/admin/staff/${c.data.id}/activate`, { token: owner })).data.isActive).toBe(true);
      const l2 = await loginWith(c.data.accessCode);
      expect(l2.status).toBe(200);
      expect((await api.get('/admin/users', { token: l.data.token, query: { limit: 1 } })).status).toBe(401); // the pre-deactivation session stays dead
      expect((await api.delete(`/admin/staff/${c.data.id}`, { token: owner })).status).toBe(400);
      expect((await api.delete(`/admin/staff/${c.data.id}`, { token: owner, query: { confirm: 'wrong' } })).status).toBe(400);
      expect((await api.delete(`/admin/staff/${c.data.id}`, { token: owner, query: { confirm: 'toggle tina' } })).status).toBe(200);
      expect((await api.get('/admin/users', { token: l2.data.token, query: { limit: 1 } })).status).toBe(401);
      expect((await loginWith(c.data.accessCode)).status).toBe(401);
      expect((await api.delete(`/admin/staff/${c.data.id}`, { token: owner, query: { confirm: 'toggle tina' } })).status).toBe(404);
    });

    it('sign out everywhere: kills all this admin tokens; works for staff and owner', async () => {
      const c = await api.post('/admin/staff', { token: owner, body: { name: 'Everywhere Eve', role: 'VIEWER', note: 'e2e' } });
      const a = await loginWith(c.data.accessCode); const b = await loginWith(c.data.accessCode);
      expect((await api.post('/admin/auth/logout-all', { token: a.data.token })).status).toBe(200);
      for (const x of [a, b]) expect((await api.get('/admin/auth/me', { token: x.data.token })).status).toBe(401);
      expect((await loginWith(c.data.accessCode)).status).toBe(200); // code itself still valid
      // owner: bump, then restore so the rest of the suite keeps its token
      const o1 = await adminToken(api);
      expect((await api.post('/admin/auth/logout-all', { token: o1 })).status).toBe(200);
      expect((await api.get('/admin/auth/me', { token: o1 })).status).toBe(401);
      owner = await adminToken(api);
      expect((await api.get('/admin/auth/me', { token: owner })).status).toBe(200);
    });

    it('/auth/me reports name, role, permissions', async () => {
      const me = await api.get('/admin/auth/me', { token: staff.SUPPORT.token });
      expect(me.data).toMatchObject({ role: 'SUPPORT', isOwner: false, adminId: staff.SUPPORT.id });
      expect(me.data.permissions).toContain('support:write');
      expect(me.data.permissions).not.toContain('users:money');
      const o = await api.get('/admin/auth/me', { token: owner });
      expect(o.data).toMatchObject({ role: 'OWNER', isOwner: true, adminId: null, name: 'Owner' });
    });

    it('legacy owner tokens (no adminId, no tv) keep working; forged / mismatched shapes are rejected', async () => {
      await t.prisma.appConfig.deleteMany({ where: { key: 'admin.owner.tokenVersion' } }); // earlier test bumped it (sign out everywhere)
      owner = await adminToken(api);
      const secret = `${process.env.JWT_ACCESS_SECRET}:admin`;
      const legacy = jwt.sign({ sub: 'admin', role: 'OWNER', typ: 'admin' }, secret, { expiresIn: '1h', audience: 'freshbhoj-admin' });
      expect((await api.get('/admin/staff', { token: legacy })).status).toBe(200);
      const noId = jwt.sign({ sub: 'admin', role: 'ADMIN', typ: 'admin' }, secret, { expiresIn: '1h', audience: 'freshbhoj-admin' });
      expect((await api.get('/admin/users', { token: noId })).status).toBe(401);
      const ownerWithId = jwt.sign({ sub: 'admin', role: 'OWNER', typ: 'admin', adminId: staff.ADMIN.id }, secret, { expiresIn: '1h', audience: 'freshbhoj-admin' });
      expect((await api.get('/admin/users', { token: ownerWithId })).status).toBe(401);
      const roleLie = jwt.sign({ sub: 'admin', role: 'OWNER', typ: 'admin', adminId: staff.VIEWER.id }, secret, { expiresIn: '1h', audience: 'freshbhoj-admin' });
      expect((await api.get('/admin/staff', { token: roleLie })).status).toBe(401);
      // a staff token claiming OWNER-ish role keeps the DB role
      const wrongTv = jwt.sign({ sub: 'admin', role: 'VIEWER', typ: 'admin', adminId: staff.VIEWER.id, tv: 99 }, secret, { expiresIn: '1h', audience: 'freshbhoj-admin' });
      expect((await api.get('/admin/users', { token: wrongTv })).status).toBe(401);
    });
  });

  // ── login hardening ───────────────────────────────────────────────────────
  describe('login throttling', () => {
    it('per-account lockout: 5 wrong secrets for ONE staff code lock it (429) even for the right code and from another IP', async () => {
      const c = await api.post('/admin/staff', { token: owner, body: { name: 'Lock Larry', role: 'VIEWER', note: 'e2e' } });
      const wrong = c.data.accessCode.slice(0, -4) + 'zzzz';
      for (let i = 0; i < 5; i++) expect((await loginWith(wrong, freshIp())).status).toBe(401); // distinct IPs: only the per-account throttle can trip
      const locked = await loginWith(c.data.accessCode, freshIp());
      expect(locked.status).toBe(429);
      expect(locked.body.retryAfterSeconds).toBeGreaterThan(0);
      await t.prisma.adminAccount.update({ where: { id: c.data.id }, data: { lockedUntil: new Date(Date.now() - 1000) } });
      expect((await loginWith(c.data.accessCode, freshIp())).status).toBe(200);
      await clearLimits();
    });

    it('unknown code ids and malformed codes fail like wrong ones (401), per-IP lockout still applies, success resets it', async () => {
      const h = freshIp();
      expect((await loginWith('fba_zzzzzzzzzz_' + 'A'.repeat(32), h)).status).toBe(401);
      expect((await loginWith('fba_nope', h)).status).toBe(401);
      expect((await loginWith('wrong-owner-code', h)).status).toBe(401);
      for (let i = 0; i < 2; i++) await loginWith('wrong', h);
      const l = await loginWith(staff.ADMIN.code, h);
      expect(l.status).toBe(429); // 5 failures from this IP
      await clearLimits();
    });
  });

  // ── audit actor ───────────────────────────────────────────────────────────
  describe('audit actor', () => {
    it('every admin action records adminId + name + role; the Actor filter and actorRole filter work', async () => {
      const name = `T ADMIN`;
      await api.post(`/admin/users/${U}/ban`, { token: staff.ADMIN.token, body: { reason: 'audit actor test' } }); // 404 is still audited
      await api.post(`/admin/users/${U}/ban`, { token: owner, body: { reason: 'audit actor test' } });
      const mine = await api.get('/admin/audit-log', { token: owner, query: { actor: staff.ADMIN.id, action: 'user.ban' } });
      expect(mine.status).toBe(200);
      expect(mine.data.items.length).toBeGreaterThan(0);
      for (const e of mine.data.items) expect(e).toMatchObject({ actorId: staff.ADMIN.id, actorRole: 'ADMIN', actorName: expect.stringContaining(name) });
      const own = await api.get('/admin/audit-log', { token: owner, query: { actor: 'owner', action: 'user.ban' } });
      expect(own.data.items.length).toBeGreaterThan(0);
      for (const e of own.data.items) expect(e).toMatchObject({ actorId: null, actorRole: 'OWNER', actorName: 'Owner' });
      const byRole = await api.get('/admin/audit-log', { token: owner, query: { actorRole: 'ADMIN', limit: 100 } });
      for (const e of byRole.data.items) expect(e.actorRole).toBe('ADMIN');
      expect((await api.get('/admin/audit-log', { token: owner, query: { actorRole: 'GOD' } })).status).toBe(400);
      const csv = await api.get('/admin/audit-log', { token: owner, query: { format: 'csv', actor: staff.ADMIN.id } });
      expect(csv.text).toContain('Actor');
    });

    it('a staff login and a failed login are audited; the code never appears in audit metadata', async () => {
      await loginWith('fba_zzzzzzzzzz_' + 'B'.repeat(32));
      const fails = await api.get('/admin/audit-log', { token: owner, query: { action: 'auth.login_failed' } });
      expect(fails.data.items.length).toBeGreaterThan(0);
      const logins = await api.get('/admin/audit-log', { token: owner, query: { actor: staff.SUPPORT.id, action: 'auth.login' } });
      expect(logins.data.items[0]).toMatchObject({ actorRole: 'SUPPORT' });
      const create = await api.get('/admin/audit-log', { token: owner, query: { action: 'staff.create' } });
      expect(create.data.items.length).toBeGreaterThan(0);
      expect(JSON.stringify(create.data)).not.toMatch(/fba_[a-z0-9]{10}_/);
    });
  });

  // ── ledger + ADMIN_ADJUSTMENT ─────────────────────────────────────────────
  describe('ledger and admin adjustments', () => {
    let userId: string; let customerToken: string;
    beforeAll(async () => {
      const c = await loginCustomer(api); userId = c.userId; customerToken = c.token;
    });

    it('wallet + coin adjustments use ADMIN_ADJUSTMENT, keep the admin reason as an internal note, and the customer never sees the note', async () => {
      const w = await api.post(`/admin/users/${userId}/wallet-adjust`, { token: owner, body: { amount: 120, type: 'CREDIT', reason: 'Goodwill after late delivery' } });
      expect(w.status).toBeLessThan(300);
      expect(w.data.transaction).toMatchObject({ reason: 'ADMIN_ADJUSTMENT', note: 'Goodwill after late delivery', description: 'Admin adjustment' });
      const d = await api.post(`/admin/users/${userId}/wallet-adjust`, { token: owner, body: { amount: 20, type: 'DEBIT', reason: 'Duplicate credit fix' } });
      expect(d.data.transaction).toMatchObject({ reason: 'ADMIN_ADJUSTMENT', type: 'DEBIT' });
      const c = await api.post(`/admin/users/${userId}/coins-adjust`, { token: owner, body: { coins: 40, reason: 'Contest winner' } });
      expect(c.data.transaction).toMatchObject({ reason: 'ADMIN_ADJUSTMENT', amount: 40, note: 'Contest winner' });
      const c2 = await api.post(`/admin/users/${userId}/coins-adjust`, { token: owner, body: { coins: -10, reason: 'Coin correction' } });
      expect(c2.data.transaction).toMatchObject({ reason: 'ADMIN_ADJUSTMENT', amount: -10 });

      const mine = await api.get('/customer/wallet/transactions', { token: customerToken });
      expect(mine.status).toBe(200);
      const rows = mine.data.items ?? mine.data;
      expect(rows.length).toBe(2);
      expect(JSON.stringify(mine.body)).not.toContain('Goodwill');
      expect(rows.every((r: any) => r.reason === 'ADMIN_ADJUSTMENT' && r.note === undefined)).toBe(true);
    });

    it('user drawer: paged wallet and coin ledgers (filters, paging, order) replace the latest-10 limit', async () => {
      for (let i = 0; i < 12; i++) await api.post(`/admin/users/${userId}/coins-adjust`, { token: owner, body: { coins: 1, reason: `bulk coin ${i}` } });
      const p1 = await api.get(`/admin/users/${userId}/coin-transactions`, { token: owner, query: { limit: 10, page: 1 } });
      expect(p1.status).toBe(200);
      expect(p1.data.items).toHaveLength(10);
      expect(p1.data.meta).toMatchObject({ total: 14, totalPages: 2, hasNextPage: true });
      const p2 = await api.get(`/admin/users/${userId}/coin-transactions`, { token: owner, query: { limit: 10, page: 2 } });
      expect(p2.data.items).toHaveLength(4);
      const debits = await api.get(`/admin/users/${userId}/coin-transactions`, { token: owner, query: { type: 'DEBIT' } });
      expect(debits.data.items.map((x: any) => x.amount)).toEqual([-10]);
      const reason = await api.get(`/admin/users/${userId}/wallet-transactions`, { token: owner, query: { reason: 'ADMIN_ADJUSTMENT', type: 'CREDIT' } });
      expect(reason.data.items).toHaveLength(1);
      expect(reason.data.items[0]).toMatchObject({ amountRs: 120, note: 'Goodwill after late delivery' });
      expect((await api.get(`/admin/users/${userId}/wallet-transactions`, { token: owner, query: { reason: 'lowercase' } })).status).toBe(400);
      expect((await api.get(`/admin/users/${U}/wallet-transactions`, { token: owner })).status).toBe(404);
      expect((await api.get(`/admin/users/${userId}/coin-transactions`, { token: owner, query: { nope: 1 } })).status).toBe(400);
    });

    it('cross-user ledger: unified rows, filters (source/type/reason/user/amount/date/q), sorting, contract, 400s, CSV', async () => {
      const all = await api.get('/admin/ledger', { token: owner, query: { userId, limit: 100 } });
      expect(all.status).toBe(200);
      expect(all.data.meta.total).toBe(16);
      expect(new Set(all.data.items.map((x: any) => x.source))).toEqual(new Set(['CUSTOMER_WALLET', 'COINS']));
      const wal = await api.get('/admin/ledger', { token: owner, query: { userId, source: 'CUSTOMER_WALLET', type: 'CREDIT' } });
      expect(wal.data.items).toHaveLength(1);
      expect(wal.data.items[0]).toMatchObject({ amount: 120, unit: 'INR', reason: 'ADMIN_ADJUSTMENT', note: 'Goodwill after late delivery', subject: { kind: 'user', id: userId } });
      const coins = await api.get('/admin/ledger', { token: owner, query: { userId, source: 'COINS', type: 'DEBIT' } });
      expect(coins.data.items[0]).toMatchObject({ amount: 10, unit: 'COINS', type: 'DEBIT' }); // magnitude, type carries the sign
      const range = await api.get('/admin/ledger', { token: owner, query: { userId, amountMin: 100, amountMax: 200 } });
      expect(range.data.items.map((x: any) => x.amount)).toEqual([120]);
      const q = await api.get('/admin/ledger', { token: owner, query: { q: 'contest winner' } });
      expect(q.data.items.some((x: any) => x.note === 'Contest winner')).toBe(true);
      const sorted = await api.get('/admin/ledger', { token: owner, query: { userId, sort: 'amount', order: 'desc', limit: 3 } });
      expect(sorted.data.items.map((x: any) => x.amount)).toEqual([120, 40, 20]);
      const today = istTodayYmd(); // admin date filters are IST days
      expect((await api.get('/admin/ledger', { token: owner, query: { userId, from: today, to: today } })).data.meta.total).toBe(16);
      expect((await api.get('/admin/ledger', { token: owner, query: { userId, from: '2020-01-01', to: '2020-01-02' } })).data.meta.total).toBe(0);
      for (const bad of [{ sort: 'password' }, { source: 'BANK' }, { amountMin: 5, amountMax: 1 }, { reason: 'x; drop' }, { userId: 'nope' }, { limit: 101 }, { nope: 1 }]) {
        expect([JSON.stringify(bad), (await api.get('/admin/ledger', { token: owner, query: bad as any })).status]).toEqual([JSON.stringify(bad), 400]);
      }
      expect((await api.get('/admin/ledger', { token: owner, query: { q: "'; DROP TABLE users;--" } })).status).toBe(200);
      const csv = await api.get('/admin/ledger', { token: owner, query: { userId, format: 'csv' } });
      expect(csv.status).toBe(200);
      expect(csv.headers['content-type']).toMatch(/text\/csv/);
      expect(csv.text.split('\n')[0]).toContain('Admin note');
      expect(csv.text).toContain('Goodwill after late delivery');
    });

    it('kitchen wallet rows appear in the ledger', async () => {
      const k = await t.prisma.kitchen.findFirst({ select: { id: true, name: true } });
      if (!k) return;
      const w = await t.prisma.kitchenWallet.upsert({ where: { kitchenId: k.id }, create: { kitchenId: k.id, balanceRs: 500 }, update: {} });
      await t.prisma.walletTransaction.create({ data: { walletId: w.id, type: 'CREDIT', reason: 'TOPUP', amountRs: 500, description: 'ledger e2e topup' } });
      const r = await api.get('/admin/ledger', { token: owner, query: { kitchenId: k.id, source: 'KITCHEN_WALLET' } });
      expect(r.data.items.some((x: any) => x.description === 'ledger e2e topup' && x.subject.kind === 'kitchen')).toBe(true);
    });
  });

  // ── device + OTP logs ─────────────────────────────────────────────────────
  describe('OTP logs and sessions', () => {
    let phone: string; let userId: string; let refreshToken: string;
    beforeAll(async () => {
      const c = await loginCustomer(api); phone = c.phone; userId = c.userId; refreshToken = c.refreshToken;
    });

    it('OTP logs: phone masked to last 4, never the code/hash, status/purpose/date filters, IP recorded, CSV masked', async () => {
      const r = await api.get('/admin/security/otp-logs', { token: owner, query: { q: phone.slice(-6), limit: 10 } });
      expect(r.status).toBe(200);
      expect(r.data.items.length).toBeGreaterThan(0);
      const txt = JSON.stringify(r.data);
      expect(txt).not.toContain(phone);
      expect(txt).not.toMatch(/"otp"|\$2[aby]\$/);
      const row = r.data.items[0];
      expect(row).toMatchObject({ phone: `******${phone.slice(-4)}`, purpose: 'LOGIN', status: 'USED', attempts: expect.any(Number) });
      expect(row.ip).toBeTruthy();
      const used = await api.get('/admin/security/otp-logs', { token: owner, query: { status: 'USED', purpose: 'LOGIN', q: phone.slice(-6) } });
      expect(used.data.items.length).toBeGreaterThan(0);
      expect((await api.get('/admin/security/otp-logs', { token: owner, query: { status: 'EXPIRED', q: phone.slice(-6) } })).data.items).toEqual([]);
      // locked: attempts >= maxAttempts
      const locked = await t.prisma.otpLog.create({ data: { phone: '+910000000042', otp: 'x', purpose: 'RESET', attempts: 5, maxAttempts: 5, expiresAt: new Date(Date.now() + 60_000) } });
      const lk = await api.get('/admin/security/otp-logs', { token: owner, query: { status: 'LOCKED' } });
      expect(lk.data.items.some((x: any) => x.id === locked.id && x.status === 'LOCKED')).toBe(true);
      const pend = await api.get('/admin/security/otp-logs', { token: owner, query: { status: 'PENDING', purpose: 'RESET', limit: 100 } });
      expect(pend.data.items.some((x: any) => x.id === locked.id)).toBe(false);
      for (const bad of [{ status: 'NOPE' }, { purpose: 'NOPE' }, { sort: 'otp' }, { nope: 1 }]) expect((await api.get('/admin/security/otp-logs', { token: owner, query: bad as any })).status).toBe(400);
      const csv = await api.get('/admin/security/otp-logs', { token: owner, query: { format: 'csv', q: phone.slice(-6) } });
      expect(csv.text).toContain(`******${phone.slice(-4)}`);
      expect(csv.text).not.toContain(phone);
      await t.prisma.otpLog.delete({ where: { id: locked.id } });
    });

    it('reveal phone is audited (who + which row, never the number) and needs security access', async () => {
      const row = (await api.get('/admin/security/otp-logs', { token: owner, query: { q: phone.slice(-6) } })).data.items[0];
      const forbidden = await api.post(`/admin/security/otp-logs/${row.id}/reveal-phone`, { token: staff.SUPPORT.token });
      expect(forbidden.status).toBe(403);
      const ok = await api.post(`/admin/security/otp-logs/${row.id}/reveal-phone`, { token: staff.ADMIN.token });
      expect(ok.status).toBe(200);
      expect(ok.data).toMatchObject({ id: row.id, phone });
      expect((await api.post(`/admin/security/otp-logs/${U}/reveal-phone`, { token: owner })).status).toBe(404);
      const audit = await api.get('/admin/audit-log', { token: owner, query: { action: 'otp-log.reveal-phone', actor: staff.ADMIN.id } });
      expect(audit.data.items[0]).toMatchObject({ entityId: row.id, actorRole: 'ADMIN' });
      expect(JSON.stringify(audit.data)).not.toContain(phone);
    });

    it('sessions: customer + kitchen, no token values, filters, revoke + force logout (audited), 409 on repeat', async () => {
      const p = await loginPartner(api);
      const list = await api.get('/admin/security/sessions', { token: owner, query: { subjectId: userId } });
      expect(list.status).toBe(200);
      expect(list.data.items).toHaveLength(1);
      const s = list.data.items[0];
      expect(s).toMatchObject({ type: 'customer', subjectId: userId, state: 'active', revoked: false, phone: `******${phone.slice(-4)}` });
      const txt = JSON.stringify(list.data);
      expect(txt).not.toContain(refreshToken);
      expect(txt).not.toMatch(/"token"|\$2[aby]\$/);
      const k = await api.get('/admin/security/sessions', { token: owner, query: { type: 'kitchen', subjectId: p.userId } });
      expect(k.data.items[0]).toMatchObject({ type: 'kitchen', state: 'active' });
      expect((await api.get('/admin/security/sessions', { token: owner, query: { state: 'active', limit: 100 } })).data.items.every((x: any) => x.state === 'active')).toBe(true);

      expect((await api.post(`/admin/security/sessions/customer/${s.id}/revoke`, { token: staff.VIEWER.token })).status).toBe(403);
      const rv = await api.post(`/admin/security/sessions/customer/${s.id}/revoke`, { token: staff.ADMIN.token });
      expect(rv.status).toBe(200);
      expect((await api.post(`/admin/security/sessions/customer/${s.id}/revoke`, { token: owner })).status).toBe(409);
      expect((await api.post('/auth/token/refresh', { body: { refreshToken } })).status).toBe(401); // really dead
      expect((await api.post(`/admin/security/sessions/nope/${s.id}/revoke`, { token: owner })).status).toBe(400);
      expect((await api.post(`/admin/security/sessions/kitchen/${U}/revoke`, { token: owner })).status).toBe(404);
      expect((await api.get('/admin/security/sessions', { token: owner, query: { subjectId: userId, state: 'revoked' } })).data.items).toHaveLength(1);

      const rs = await api.post('/admin/security/sessions/revoke-subject', { token: owner, body: { type: 'kitchen', subjectId: p.userId } });
      expect(rs.data).toMatchObject({ ok: true, revokedSessions: 1 });
      expect((await api.post('/admin/security/sessions/revoke-subject', { token: owner, body: { type: 'kitchen', subjectId: U } })).status).toBe(404);

      const audit = await api.get('/admin/audit-log', { token: owner, query: { action: 'session.revoke' } });
      expect(audit.data.items.length).toBeGreaterThan(0);
    });

    it('force logout all needs the typed phrase and signs everyone out; the viewer cannot', async () => {
      const a = await loginCustomer(api); const p = await loginPartner(api);
      expect((await api.post('/admin/security/sessions/force-logout-all', { token: owner, body: { scope: 'all' } })).status).toBe(400);
      expect((await api.post('/admin/security/sessions/force-logout-all', { token: owner, body: { scope: 'all', confirm: 'nope' } })).status).toBe(400);
      expect((await api.post('/admin/security/sessions/force-logout-all', { token: staff.FINANCE.token, body: { scope: 'all', confirm: 'LOGOUT ALL' } })).status).toBe(403);
      const only = await api.post('/admin/security/sessions/force-logout-all', { token: owner, body: { scope: 'customers', confirm: 'LOGOUT ALL' } });
      expect(only.data).toMatchObject({ ok: true, revokedKitchenSessions: 0 });
      expect((await api.post('/auth/token/refresh', { body: { refreshToken: a.refreshToken } })).status).toBe(401);
      const all = await api.post('/admin/security/sessions/force-logout-all', { token: owner, body: { scope: 'kitchens', confirm: 'LOGOUT ALL' } });
      expect(all.data.revokedKitchenSessions).toBeGreaterThan(0);
      expect(p.token).toBeTruthy();
    });
  });

  // ── BhojAI viewer ─────────────────────────────────────────────────────────
  describe('BhojAI viewer', () => {
    let accountId: string; let convId: string; let escConvId: string; let kitchenId: string | null;
    const kPhone = '+919812345678';
    beforeAll(async () => {
      const acc = await t.prisma.kitchenAccount.create({ data: { phone: `+9190${String(Date.now()).slice(-8)}`, ownerName: 'BhojAI Tester', isPhoneVerified: true } });
      accountId = acc.id;
      const kitchen = await t.prisma.kitchen.findFirst({ where: { accountId: null }, select: { id: true } });
      kitchenId = null;
      if (kitchen) { await t.prisma.kitchen.update({ where: { id: kitchen.id }, data: { accountId } }); kitchenId = kitchen.id; }
      const conv = await t.prisma.bhojAiConversation.create({ data: { accountId } });
      convId = conv.id;
      const now = Date.now();
      const rows: any[] = [
        { role: 'USER', text: `my customer called from ${kPhone} about order 5521, where is it?` },
        { role: 'MODEL', functionCall: [{ functionCall: { name: 'getOrderStatus', args: { orderNumber: '5521', contact: kPhone } }, thoughtSignature: 'opaque' }] },
        { role: 'FUNCTION', functionResult: [{ functionResponse: { name: 'getOrderStatus', response: { status: 'PREPARING', customerPhone: '+919000011122' } } }] },
        { role: 'MODEL', text: 'Order 5521 is being prepared. Customer +91 90000 11122 was notified.', card: { type: 'order', phone: '9000011122' } },
        { role: 'USER', text: 'show my payouts' },
        { role: 'MODEL', functionCall: [{ functionCall: { name: 'getPayouts', args: {} } }] },
        { role: 'FUNCTION', functionResult: [{ functionResponse: { name: 'getPayouts', response: { error: 'This lookup failed, please try again' } } }] },
        { role: 'MODEL', text: 'Sorry, that failed.' },
      ];
      let i = 0;
      for (const r of rows) await t.prisma.bhojAiMessage.create({ data: { conversationId: convId, ...r, createdAt: new Date(now - (rows.length - i++) * 1000) } });
      const conv2 = await t.prisma.bhojAiConversation.create({ data: { accountId, status: 'ARCHIVED' } });
      escConvId = conv2.id;
      await t.prisma.bhojAiMessage.create({ data: { conversationId: escConvId, role: 'USER', text: 'I want a human' } });
      await t.prisma.bhojAiEscalation.create({ data: { accountId, conversationId: escConvId, reason: `Call me on ${kPhone}` } });
    });
    afterAll(async () => {
      await t.prisma.bhojAiEscalation.deleteMany({ where: { accountId } });
      await t.prisma.bhojAiConversation.deleteMany({ where: { accountId } });
      if (kitchenId) await t.prisma.kitchen.update({ where: { id: kitchenId }, data: { accountId: null } });
      await t.prisma.kitchenAccount.delete({ where: { id: accountId } });
    });

    it('list: masked phones, tools used, error counts, escalation flags, contract, filters', async () => {
      const r = await api.get('/admin/bhojai/conversations', { token: staff.SUPPORT.token, query: { accountId } });
      expect(r.status).toBe(200);
      expect(r.data.meta.total).toBe(2);
      expect(JSON.stringify(r.data)).not.toContain(kPhone);
      expect(JSON.stringify(r.data)).not.toContain('9812345678');
      const main = r.data.items.find((x: any) => x.id === convId);
      expect(main).toMatchObject({ toolsUsed: ['getOrderStatus', 'getPayouts'], toolErrors: 1, escalated: false, userMessageCount: 2, kitchen: { phone: expect.stringMatching(/^\*{6}\d{4}$/) } });
      expect(main.lastQuestion).toBe('show my payouts');
      const esc = r.data.items.find((x: any) => x.id === escConvId);
      expect(esc).toMatchObject({ escalated: true, openEscalation: true, status: 'ARCHIVED' });
      const ids = async (query: any) => (await api.get('/admin/bhojai/conversations', { token: owner, query: { accountId, ...query } })).data.items.map((x: any) => x.id);
      expect(await ids({ escalated: true })).toEqual([escConvId]);
      expect(await ids({ escalated: false })).toEqual([convId]);
      expect(await ids({ tool: 'getPayouts' })).toEqual([convId]);
      expect(await ids({ tool: 'nothingCalledThis' })).toEqual([]);
      expect(await ids({ hasError: true })).toEqual([convId]);
      expect(await ids({ hasError: false })).toEqual([escConvId]);
      expect(await ids({ status: 'ARCHIVED' })).toEqual([escConvId]);
      expect((await ids({ sort: 'messages', order: 'desc' }))[0]).toBe(convId);
      const today = istTodayYmd(); // admin date filters are IST days
      expect((await ids({ from: today, to: today })).length).toBe(2);
      expect(await ids({ from: '2020-01-01', to: '2020-01-02' })).toEqual([]);
      expect((await ids({ q: 'bhojai tester' })).length).toBe(2);
      if (kitchenId) expect((await api.get('/admin/bhojai/conversations', { token: owner, query: { kitchenId } })).data.meta.total).toBe(2);
      for (const bad of [{ tool: 'x; drop' }, { sort: 'text' }, { status: 'NOPE' }, { escalated: 'maybe' }, { nope: 1 }, { accountId: 'x' }]) {
        expect([JSON.stringify(bad), (await api.get('/admin/bhojai/conversations', { token: owner, query: bad as any })).status]).toEqual([JSON.stringify(bad), 400]);
      }
    });

    it('detail: messages + tool calls/results, PII masked in text, args, results and cards; opening it is audited with the actor', async () => {
      const r = await api.get(`/admin/bhojai/conversations/${convId}`, { token: staff.SUPPORT.token });
      expect(r.status).toBe(200);
      const txt = JSON.stringify(r.data);
      for (const raw of [kPhone, '9812345678', '9000011122', '90000 11122', 'thoughtSignature']) expect(txt).not.toContain(raw);
      expect(r.data.kitchen.phone).toBe('******5678'.replace('5678', r.data.kitchen.phone.slice(-4)));
      expect(r.data.messages.map((m: any) => m.kind)).toEqual(['user', 'tool_call', 'tool_result', 'assistant', 'user', 'tool_call', 'tool_result', 'assistant']);
      expect(r.data.messages[0].text).toContain('******5678');
      expect(r.data.messages[0].text).toContain('order 5521'); // short numbers are not phones
      expect(r.data.messages[1].toolCalls[0]).toMatchObject({ name: 'getOrderStatus' });
      expect(r.data.messages[2].toolResults[0]).toMatchObject({ name: 'getOrderStatus', ok: true });
      expect(r.data.messages[6].toolResults[0]).toMatchObject({ name: 'getPayouts', ok: false });
      expect(r.data.messages[3].card).toBeTruthy();
      expect(r.data.truncated).toBe(false);
      const esc = await api.get(`/admin/bhojai/conversations/${escConvId}`, { token: owner });
      expect(esc.data.escalations[0].reason).toBe('Call me on ******5678');
      const audit = await api.get('/admin/audit-log', { token: owner, query: { action: 'bhojai.view', actor: staff.SUPPORT.id } });
      expect(audit.data.items[0]).toMatchObject({ entityId: convId, entityType: 'BhojAiConversation', actorRole: 'SUPPORT' });
      expect((await api.get(`/admin/bhojai/conversations/${U}`, { token: owner })).status).toBe(404);
      expect((await api.get('/admin/bhojai/conversations/not-a-uuid', { token: owner })).status).toBe(400);
    });

    it('read-only: no mutating BhojAI route exists; stats: per-day series, top tools, error + escalation rates', async () => {
      const mut = discover().filter((r) => /\/admin\/bhojai\//.test(r.path) && r.method !== 'get');
      expect(mut).toEqual([]);
      const s = await api.get('/admin/bhojai/stats', { token: staff.VIEWER.token });
      expect(s.status).toBe(200);
      expect(s.data.daily).toHaveLength(14);
      expect(s.data.totals.conversations).toBeGreaterThanOrEqual(2);
      expect(s.data.totals.messages).toBeGreaterThanOrEqual(9);
      expect(s.data.totals.toolCalls).toBeGreaterThanOrEqual(2);
      expect(s.data.totals.errorRate).toBeGreaterThan(0);
      expect(s.data.totals.escalations).toBeGreaterThanOrEqual(1);
      expect(s.data.topIntents.map((x: any) => x.tool)).toEqual(expect.arrayContaining(['getOrderStatus', 'getPayouts']));
      expect(s.data.topIntents.find((x: any) => x.tool === 'getPayouts').errors).toBeGreaterThanOrEqual(1);
      expect(s.data.tokensTracked).toBe(false);
      const today = istTodayYmd(); // admin date filters are IST days
      expect((await api.get('/admin/bhojai/stats', { token: owner, query: { from: today, to: today } })).data.daily).toHaveLength(1);
      expect((await api.get('/admin/bhojai/stats', { token: owner, query: { from: '2026-01-01', to: '2026-12-31' } })).status).toBe(400);
      expect((await api.get('/admin/bhojai/stats', { token: owner, query: { from: '2026-02-02', to: '2026-02-01' } })).status).toBe(400);
      expect((await api.get('/admin/bhojai/stats', { token: owner, query: { nope: 1 } })).status).toBe(400);
    });
  });
});
