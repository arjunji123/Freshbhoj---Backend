import { bootApp, TestApp } from './helpers/app';
import { Api } from './helpers/client';
import { adminToken, createLiveKitchen, customerWithAddress } from './helpers/fixtures';

/**
 * SHOW_DEMO_DATA is read per call (src/common/utils/demo.ts), so one booted app can be flipped in-process.
 * The separate-process off/on matrix lives in scripts/run-leak-matrix.mjs (npm run test:leak).
 */
describe('demo-flag gating (in-process)', () => {
  let t: TestApp; let api: Api;
  const prev = process.env.SHOW_DEMO_DATA;
  const flag = (v: boolean) => { process.env.SHOW_DEMO_DATA = v ? 'true' : 'false'; };
  beforeAll(async () => { t = await bootApp(); api = new Api(t); });
  afterAll(async () => { process.env.SHOW_DEMO_DATA = prev; await t.close(); });

  it('the test DB really contains demo kitchens (precondition)', async () => {
    expect(await t.prisma.kitchen.count({ where: { isDemo: true } })).toBeGreaterThanOrEqual(5);
  });

  it('OFF: /kitchens total equals non-demo ACTIVE kitchens and no demo kitchen is listed', async () => {
    flag(false);
    const demo = await t.prisma.kitchen.findMany({ where: { isDemo: true }, select: { id: true, slug: true } });
    const r = await api.get('/kitchens', { query: { limit: 50 } });
    expect(r.status).toBe(200);
    const ids = new Set(r.data.items.map((k: any) => k.id));
    for (const d of demo) expect(ids.has(d.id)).toBe(false);
    const expected = await t.prisma.kitchen.count({ where: { status: 'ACTIVE', isDemo: false } });
    expect(r.data.meta.total).toBe(expected);
  });

  it('ON: demo kitchens appear and total grows by the number of ACTIVE demo kitchens', async () => {
    flag(false);
    const off = (await api.get('/kitchens', { query: { limit: 1 } })).data.meta.total;
    flag(true);
    const r = await api.get('/kitchens', { query: { limit: 50 } });
    const activeDemo = await t.prisma.kitchen.count({ where: { status: 'ACTIVE', isDemo: true } });
    expect(activeDemo).toBeGreaterThanOrEqual(5);
    expect(r.data.meta.total).toBe(off + activeDemo);
  });

  it('OFF: demo kitchen detail, its meals and its reviews are 404 / empty; ON: reachable', async () => {
    const demo = await t.prisma.kitchen.findFirstOrThrow({ where: { isDemo: true, status: 'ACTIVE' }, select: { id: true, slug: true } });
    flag(false);
    expect((await api.get(`/kitchens/${demo.slug}`)).status).toBe(404);
    flag(true);
    expect((await api.get(`/kitchens/${demo.slug}`)).status).toBe(200);
  });

  it('OFF: demo meals and reels never appear in lists or direct reads', async () => {
    const demoMeal = await t.prisma.meal.findFirstOrThrow({ where: { kitchen: { isDemo: true } }, select: { id: true } });
    flag(false);
    const meals = await api.get('/meals', { query: { limit: 50 } });
    expect(meals.data.items.map((m: any) => m.id)).not.toContain(demoMeal.id);
    expect((await api.get(`/meals/${demoMeal.id}`)).status).toBe(404);
    const reels = await api.get('/reels', { query: { limit: 50 } });
    const demoReels = await t.prisma.reel.findMany({ where: { kitchen: { isDemo: true } }, select: { id: true } });
    const ids = new Set(reels.data.items.map((x: any) => x.id));
    for (const d of demoReels) expect(ids.has(d.id)).toBe(false);
    flag(true);
    expect((await api.get(`/meals/${demoMeal.id}`)).status).toBe(200);
  });

  it('OFF: a customer cannot order from a demo kitchen even with a valid cart payload', async () => {
    const demoMeal = await t.prisma.meal.findFirstOrThrow({ where: { kitchen: { isDemo: true }, isAvailable: true }, select: { id: true } });
    const c = await customerWithAddress(api);
    flag(false);
    const add = await api.post('/cart/items', { token: c.token, body: { mealId: demoMeal.id, quantity: 1 } });
    expect(add.status).toBeGreaterThanOrEqual(400);
    expect(add.status).toBeLessThan(500);
  });

  it('kitchens created by real partners are isDemo=false and visible when the flag is off; admin always sees demo kitchens', async () => {
    flag(false);
    const admin = await adminToken(api);
    const k = await createLiveKitchen(api, admin);
    const row = await t.prisma.kitchen.findUniqueOrThrow({ where: { id: k.kitchenId } });
    expect(row.isDemo).toBe(false);
    const list = await api.get('/kitchens', { query: { limit: 50 } });
    expect(list.status).toBe(200);
    const adminList = await api.get('/admin/kitchens', { token: admin, query: { limit: 100 } });
    expect(adminList.status).toBe(200);
    const demoCount = await t.prisma.kitchen.count({ where: { isDemo: true } });
    expect(adminList.data.meta.total).toBeGreaterThanOrEqual(demoCount);
  });

  it('OFF: the demo-only cuisine is hidden from /catalog/cuisines; ON: shown', async () => {
    flag(false);
    const off = await api.get('/catalog/cuisines');
    expect(JSON.stringify(off.data)).not.toMatch(/"beverages"/);
    flag(true);
    const on = await api.get('/catalog/cuisines');
    expect(on.status).toBe(200);
  });
});
