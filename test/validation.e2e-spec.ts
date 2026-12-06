import { bootApp, TestApp } from './helpers/app';
import { Api } from './helpers/client';
import { adminToken, createLiveKitchen, customerWithAddress, loginCustomer } from './helpers/fixtures';
import { placeOk } from './helpers/orders';

type R = { method: string; path: string };

describe('input validation + robustness sweep', () => {
  let t: TestApp; let api: Api; let admin: string; let cust: Awaited<ReturnType<typeof customerWithAddress>>; let kitchen: Awaited<ReturnType<typeof createLiveKitchen>>;
  const routes = (): R[] => {
    const server: any = t.app.getHttpAdapter().getInstance();
    const out: R[] = [];
    for (const l of server._router.stack) {
      if (!l.route || !l.route.path.startsWith('/api/v1/')) continue;
      const path: string = l.route.path;
      if (/\/(swagger|docs)/.test(path)) continue;
      for (const m of Object.keys(l.route.methods)) out.push({ method: m, path });
    }
    return out;
  };
  const tokenFor = (path: string) => (path.includes('/admin/') ? admin : path.includes('/partner/') ? kitchen.token : cust.token);
  const fill = (path: string, id: string) => path.replace(/:[A-Za-z]+/g, (m) => (/date/i.test(m) ? '2030-01-01' : /status/i.test(m) ? 'ACCEPTED' : id));

  beforeAll(async () => {
    t = await bootApp(); api = new Api(t); admin = await adminToken(api);
    kitchen = await createLiveKitchen(api, admin); cust = await customerWithAddress(api);
    await placeOk(api, cust, kitchen);
  });
  afterAll(() => t.close());

  const NASTY_IDS = ['not-a-uuid', "1' OR '1'='1", '%00', '../../etc/passwd', '0'.repeat(200), '00000000-0000-4000-8000-000000000000'];

  it('NO route returns a 5xx for malformed / unknown path ids (customer, partner and admin routes)', async () => {
    const bad: string[] = [];
    for (const r of routes()) {
      if (!r.path.includes(':')) continue;
      // the dev-only simulate routes and the legacy secret-guarded ops tools are covered elsewhere
      for (const id of NASTY_IDS) {
        const res = await api.call(r.method as any, fill(r.path, encodeURIComponent(id)), { token: tokenFor(r.path), body: ['post', 'patch', 'put'].includes(r.method) ? {} : undefined });
        if (res.status >= 500) bad.push(`${r.method.toUpperCase()} ${r.path} id=${id.slice(0, 20)} -> ${res.status}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('NO route returns a 5xx for empty / junk / type-confused JSON bodies', async () => {
    const bodies: any[] = [{}, [], { __proto__: { polluted: true } }, { constructor: { prototype: { x: 1 } } }, { a: { b: { c: { d: [1, 2, 3] } } } }, { name: 12345, price: 'free', mealId: {}, quantity: [] }, { amount: 1e309, phone: null }];
    const bad: string[] = [];
    for (const r of routes()) {
      if (!['post', 'patch', 'put'].includes(r.method)) continue;
      if (/\/auth\/login$/.test(r.path)) continue; // rate-limit bookkeeping covered in admin spec
      if (/\/admin\/auth\/logout-all$/.test(r.path)) continue; // would invalidate the shared admin token (covered in admin-rbac spec)
      for (const b of bodies) {
        const res = await api.call(r.method as any, fill(r.path, '00000000-0000-4000-8000-000000000000'), { token: tokenFor(r.path), body: b });
        if (res.status >= 500) bad.push(`${r.method.toUpperCase()} ${r.path} body=${JSON.stringify(b).slice(0, 40)} -> ${res.status} ${res.text.slice(0, 80)}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('NO GET route returns a 5xx for hostile query strings', async () => {
    const queries: Record<string, any>[] = [{ q: "' OR 1=1 --" }, { page: 'abc' }, { limit: -1 }, { limit: 1e9 }, { sort: '__proto__' }, { 'a[b]': 1 }, { q: '\u0000' }, { lat: 'x', lng: 'y' }];
    const bad: string[] = [];
    for (const r of routes().filter((x) => x.method === 'get')) {
      for (const q of queries) {
        const res = await api.get(fill(r.path, '00000000-0000-4000-8000-000000000000'), { token: tokenFor(r.path), query: q });
        if (res.status >= 500) bad.push(`GET ${r.path} ${JSON.stringify(q)} -> ${res.status}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('forbidNonWhitelisted: unknown properties are rejected on representative customer + partner + admin writes', async () => {
    const cases: [string, string, any, string][] = [
      ['post', '/customer/cart/items', { mealId: kitchen.mealId, price: 1 }, cust.token],
      ['post', '/customer/orders', { addressId: cust.addressId, totalAmount: 1 }, cust.token],
      ['post', '/customer/addresses', { line1: 'Some address', pincode: '302017', isAdmin: true }, cust.token],
      ['post', '/customer/reviews/kitchens/' + kitchen.kitchenId, { rating: 5, isVerified: true }, cust.token],
      ['post', '/partner/menu', { name: 'Item', price: 10, images: [], calories: 1, proteinG: 1, foodType: 'VEG', rating: 5 }, kitchen.token],
      ['patch', '/partner/kitchen', { rating: 5, isVerified: true, status: 'ACTIVE' }, kitchen.token],
      ['post', '/admin/content/faqs', { question: 'q?', answer: 'a', category: 'ORDERS', hax: 1 }, admin],
      ['post', '/auth/otp/send', { phone: '+919876543210', role: 'ADMIN' }, ''],
    ];
    for (const [m, p, body, token] of cases) {
      const r = await api.call(m as any, p, { token: token || undefined, body });
      expect([m, p, r.status]).toEqual([m, p, 400]);
    }
  });

  it('a partner cannot self-verify, self-rate or self-activate through the profile endpoint', async () => {
    const before = await t.prisma.kitchen.findUnique({ where: { id: kitchen.kitchenId } });
    for (const field of ['isVerified', 'rating', 'ratingCount', 'status', 'followerCount', 'accountId', 'isDemo']) {
      const r = await api.patch('/partner/kitchen', { token: kitchen.token, body: { [field]: field === 'status' ? 'ACTIVE' : 99 } });
      expect([field, r.status]).toEqual([field, 400]);
    }
    const after = await t.prisma.kitchen.findUnique({ where: { id: kitchen.kitchenId } });
    expect({ v: after!.isVerified, r: after!.rating, s: after!.status }).toEqual({ v: before!.isVerified, r: before!.rating, s: before!.status });
  });

  it('oversized payloads are refused cleanly (413/400), never 500', async () => {
    const huge = 'x'.repeat(5 * 1024 * 1024);
    const r1 = await api.post('/customer/cart/coupon', { token: cust.token, body: { code: huge } });
    expect([400, 413]).toContain(r1.status);
    const r2 = await api.post('/auth/otp/send', { body: { phone: huge } });
    expect([400, 413]).toContain(r2.status);
    const arr = await api.post('/customer/cart/items', { token: cust.token, body: { mealId: kitchen.mealId, customizationIds: Array(5000).fill('00000000-0000-4000-8000-000000000000') } });
    expect([400, 413]).toContain(arr.status);
    const longComment = await api.post(`/customer/reviews/kitchens/${kitchen.kitchenId}`, { token: cust.token, body: { rating: 5, comment: 'x'.repeat(100_000) } });
    expect(longComment.status).toBe(400);
  });

  it('malformed JSON and wrong content-type are 400/415, not 500', async () => {
    const raw = await (t.http() as any).post('/api/v1/auth/otp/send').set('Content-Type', 'application/json').send('{"phone": ');
    expect(raw.status).toBe(400);
    const wrong = await (t.http() as any).post('/api/v1/auth/otp/send').set('Content-Type', 'text/plain').send('phone=1');
    expect(wrong.status).toBeLessThan(500);
  });

  it('SQLi / XSS-looking strings are stored and returned inertly (as data), and never alter queries', async () => {
    const payloads = ["'; DROP TABLE users; --", '<script>alert(1)</script>', '" OR ""="', '${7*7}', '{{7*7}}'];
    for (const p of payloads) {
      const r = await api.post('/customer/addresses', { token: cust.token, body: { label: 'OTHER', customLabel: p.slice(0, 30), line1: p.padEnd(6, ' x'), locality: 'Malviya Nagar', pincode: '302017' } });
      expect([p, r.status]).toEqual([p, 201]);
      expect(r.data.line1).toBe(p.padEnd(6, ' x'));
    }
    expect((await api.get('/customer/addresses', { token: cust.token })).status).toBe(200);
    expect(await t.prisma.user.count()).toBeGreaterThan(0);
    const fk = await api.get('/kitchens', { query: { q: "x' UNION SELECT * FROM users --" } });
    expect(fk.status).toBe(200);
    expect(fk.data.items).toEqual([]);
  });

  it('unknown routes -> JSON 404 envelope; wrong method -> 404; OPTIONS (CORS preflight) does not 500; no stack traces leak', async () => {
    const r = await api.get('/definitely/not/a/route');
    expect(r.status).toBe(404);
    expect(r.body).toMatchObject({ success: false, statusCode: 404 });
    expect(r.text).not.toMatch(/node_modules|at .*\(.*\.ts/);
    const pre = await (t.http() as any).options('/api/v1/meals').set('Origin', 'https://example.com').set('Access-Control-Request-Method', 'GET');
    expect(pre.status).toBeLessThan(300);
    const err = await api.get('/meals', { query: { limit: 'zzz' } });
    expect(err.text).not.toMatch(/prisma|PrismaClient|node_modules/i);
  });

  it('security headers (helmet) are present and the server does not advertise Express', async () => {
    const r = await api.get('/health');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['x-powered-by']).toBeUndefined();
  });

  it('phone normalisation edge cases never create duplicate users', async () => {
    const base = '9' + String(Date.now()).slice(-9);
    const variants = [`+91${base}`, base, `91${base}`, `0${base}`];
    let id: string | undefined;
    for (const v of variants) {
      const s = await api.post('/auth/otp/send', { body: { phone: v } });
      if (s.status !== 200) continue;
      const ver = await api.post('/auth/otp/verify', { body: { phone: v, otp: '123456' } });
      if (ver.status !== 200) continue;
      id = id ?? ver.data.user.id;
      expect(ver.data.user.id).toBe(id);
    }
    expect(await t.prisma.user.count({ where: { phone: { contains: base } } })).toBe(1);
    void loginCustomer;
  });
});
