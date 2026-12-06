import { bootApp, TestApp } from './helpers/app';
import { Api } from './helpers/client';
import { adminToken, createLiveKitchen, customerWithAddress, KitchenFixture, loginPartner } from './helpers/fixtures';
import { placeOk, walkToDelivered } from './helpers/orders';

describe('invoices / order receipts', () => {
  let t: TestApp; let api: Api; let admin: string; let k: KitchenFixture; let c: Awaited<ReturnType<typeof customerWithAddress>>;
  let delivered: string; let pending: string;

  beforeAll(async () => {
    t = await bootApp(); api = new Api(t);
    admin = await adminToken(api);
    k = await createLiveKitchen(api, admin);
    c = await customerWithAddress(api);
    pending = (await placeOk(api, c, k)).id;
    const o = await placeOk(api, c, k, { quantity: 2 });
    delivered = o.id;
    await walkToDelivered(api, k, delivered, admin);
  });
  afterAll(async () => { await t.close(); });

  const get = (id: string, token: string, base = '/customer/orders') => api.get(`${base}/${id}/invoice`, { token });

  it('is only available for delivered orders', async () => {
    expect((await get(pending, c.token)).status).toBe(400);
    expect((await api.post(`/customer/orders/${pending}/invoice-link`, { token: c.token })).status).toBe(400);
  });

  it('renders a bill of supply (no GSTIN) as printable HTML with a stable invoice number', async () => {
    const r = await get(delivered, c.token);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toContain('text/html');
    expect(r.headers['cache-control']).toContain('no-store');
    expect(r.text).toContain('Order Receipt (Bill of Supply)');
    expect(r.text).toContain('not provided (optional)');
    expect(r.text).toContain(`Test Bowl ${k.username}`);
    const no = /FB\/\d{4}-\d{2}\/\d{6}/.exec(r.text)![0];
    const again = await get(delivered, c.token);
    expect(/FB\/\d{4}-\d{2}\/\d{6}/.exec(again.text)![0]).toBe(no);
    // concurrent first views of another order never produce duplicates
    const o2 = await placeOk(api, c, k); await walkToDelivered(api, k, o2.id, admin);
    const rs = await Promise.all([1, 2, 3].map(() => get(o2.id, c.token)));
    expect(new Set(rs.map((x) => /FB\/\d{4}-\d{2}\/\d{6}/.exec(x.text)![0])).size).toBe(1);
    expect(/FB\/\d{4}-\d{2}\/\d{6}/.exec(rs[0].text)![0]).not.toBe(no);
  });

  it('switches to a TAX INVOICE once the kitchen saves a GSTIN, escapes markup, and validates the GSTIN', async () => {
    const bad = await api.patch('/partner/kitchen', { token: k.token, body: { gstin: '12345' } });
    expect(bad.status).toBe(400);
    const ok = await api.patch('/partner/kitchen', { token: k.token, body: { gstin: '08aabcu9603r1zx', name: 'Spice <script>x</script> Hub' } });
    expect(ok.status).toBe(200);
    const r = await get(delivered, c.token);
    expect(r.text).toContain('Tax Invoice');
    expect(r.text).toContain('08AABCU9603R1ZX');
    expect(r.text).not.toContain('<script>x</script>');
    expect(r.text).toContain('&lt;script&gt;x&lt;/script&gt;');
    // GSTIN can be cleared again
    expect((await api.patch('/partner/kitchen', { token: k.token, body: { gstin: null } })).status).toBe(200);
    expect((await get(delivered, c.token)).text).toContain('Order Receipt');
  });

  it('enforces ownership for customer, kitchen and anonymous callers', async () => {
    const other = await customerWithAddress(api);
    expect((await get(delivered, other.token)).status).toBe(404);
    expect((await api.post(`/customer/orders/${delivered}/invoice-link`, { token: other.token })).status).toBe(404);
    const otherKitchen = await loginPartner(api);
    expect((await get(delivered, otherKitchen.token, '/partner/orders')).status).toBe(404);
    expect((await get(delivered, k.token, '/partner/orders')).status).toBe(200);
    expect((await api.get(`/customer/orders/${delivered}/invoice`)).status).toBe(401);
    expect((await get(delivered, k.token)).status).toBeGreaterThanOrEqual(401); // kitchen token on customer route
    expect((await get('not-a-uuid', c.token)).status).toBe(400);
  });

  it('signed links open without auth, expire, and cannot be tampered with', async () => {
    const l = await api.post(`/customer/orders/${delivered}/invoice-link`, { token: c.token });
    expect(l.status).toBe(200);
    const path: string = l.data.path;
    const open = await api.get(`/api${'/v1'}${path}`);
    expect(open.status).toBe(200);
    expect(open.text).toContain('Order Receipt');
    const [id, exp, sig] = path.replace('/invoices/', '').split('.');
    expect((await api.get(`/invoices/${id}.${Number(exp) + 99999}.${sig}`)).status).toBe(403);
    expect((await api.get(`/invoices/${id}.${exp}.${sig.slice(0, -2)}xx`)).status).toBe(403);
    expect((await api.get(`/invoices/${pending}.${exp}.${sig}`)).status).toBe(403);
    expect((await api.get('/invoices/garbage')).status).toBe(403);
    const pastExp = Math.floor(Date.now() / 1000) - 10;
    const svc = t.app.get((await import('../src/modules/invoices/invoice.service')).InvoiceService) as any;
    expect((await api.get(`/invoices/${id}.${pastExp}.${svc.sign(id, pastExp)}`)).status).toBe(403);
  });

  it('admin and kitchen can mint links too; admin needs an admin token', async () => {
    expect((await api.post(`/admin/orders/${delivered}/invoice-link`, { token: admin })).status).toBe(200);
    expect((await api.post(`/admin/orders/${delivered}/invoice-link`, { token: c.token })).status).toBeGreaterThanOrEqual(401);
    expect((await api.post(`/partner/orders/${delivered}/invoice-link`, { token: k.token })).status).toBe(200);
  });
});
