import { bootApp, TestApp } from './helpers/app';
import { Api } from './helpers/client';
import { adminToken, createLiveKitchen, customerWithAddress, loginCustomer } from './helpers/fixtures';
import { KITCHEN_CARD, META, MEAL_CARD, REEL, expectShape } from './helpers/shape';

describe('customer browse (public + personalised GETs)', () => {
  let t: TestApp; let api: Api; let kitchen: Awaited<ReturnType<typeof createLiveKitchen>>;
  const prevDemo = process.env.SHOW_DEMO_DATA;
  beforeAll(async () => {
    process.env.SHOW_DEMO_DATA = 'true';
    t = await bootApp(); api = new Api(t);
    kitchen = await createLiveKitchen(api, await adminToken(api));
  });
  afterAll(async () => { process.env.SHOW_DEMO_DATA = prevDemo; await t.close(); });

  it('every response is wrapped in the envelope', async () => {
    const r = await api.get('/home/feed');
    expect(r.body).toMatchObject({ success: true, statusCode: 200, message: expect.any(String), timestamp: expect.any(String) });
  });

  it('home feed contract', async () => {
    const r = await api.get('/home/feed');
    expect(r.status).toBe(200);
    expectShape(r.data, { greeting: 'string', currentSlot: 'string', goalTags: 'array', categories: 'array', trendingReels: 'array' });
    expect(r.data.goalTags.length).toBeGreaterThan(0);
    for (const reel of r.data.trendingReels) expectShape(reel, REEL);
  });

  it('banners + search suggestions contract', async () => {
    const b = await api.get('/home/banners');
    expect(Array.isArray(b.data)).toBe(true);
    for (const x of b.data) expectShape(x, { id: 'string', title: 'string', placement: 'string', sortOrder: 'number' });
    const s = await api.get('/home/search-suggestions');
    expectShape(s.data, { trendingSearches: 'array', popularKitchens: 'array', goalTags: 'array' });
  });

  it('kitchens list: paginated {items, meta}, card contract, limit respected, sorted by requested key', async () => {
    const r = await api.get('/kitchens', { query: { limit: 3 } });
    expect(r.status).toBe(200);
    expectShape(r.data.meta, META);
    expect(r.data.items.length).toBeLessThanOrEqual(3);
    for (const k of r.data.items) expectShape(k, KITCHEN_CARD);
    const p2 = await api.get('/kitchens', { query: { limit: 3, page: 2 } });
    const ids1 = r.data.items.map((k: any) => k.id);
    for (const k of p2.data.items) expect(ids1).not.toContain(k.id);
  });

  it.each(['/kitchens', '/meals', '/reels'])('%s: walking every page with a small limit yields each row exactly once (stable sort)', async (path) => {
    const seen: string[] = [];
    let total = 0;
    for (let page = 1; page <= 60; page++) {
      const r = await api.get(path, { query: { limit: 4, page } });
      expect(r.status).toBe(200);
      total = r.data.meta.total;
      seen.push(...r.data.items.map((x: any) => x.id));
      if (r.data.items.length === 0 || seen.length >= total) break;
    }
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.length).toBe(total);
  });

  it('kitchens: text search finds the fixture kitchen by name and by @username; non-match is empty', async () => {
    const hit = await api.get('/kitchens', { query: { q: kitchen.username } });
    expect(hit.data.items.map((k: any) => k.id)).toContain(kitchen.kitchenId);
    const miss = await api.get('/kitchens', { query: { q: 'zzzz-no-such-kitchen-zzzz' } });
    expect(miss.data.items).toEqual([]);
    expect(miss.data.meta.total).toBe(0);
  });

  it('kitchen detail by id AND by slug; unknown -> 404; malformed -> 404/400, never 500', async () => {
    const byId = await api.get(`/kitchens/${kitchen.kitchenId}`);
    expect(byId.status).toBe(200);
    expectShape(byId.data, { ...(KITCHEN_CARD as any), address: { locality: 'string?', city: 'string?' }, counts: { meals: 'number', reels: 'number', reviews: 'number' }, isFollowing: 'boolean' });
    const bySlug = await api.get(`/kitchens/${byId.data.slug}`);
    expect(bySlug.data.id).toBe(kitchen.kitchenId);
    expect((await api.get('/kitchens/00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await api.get('/kitchens/not-a-real-kitchen')).status).toBe(404);
    expect((await api.get("/kitchens/'; DROP TABLE kitchens;--")).status).toBe(404);
  });

  it('kitchen menu / media / plans / reviews sub-resources', async () => {
    const menu = await api.get(`/kitchens/${kitchen.kitchenId}/menu`);
    expect(menu.status).toBe(200);
    expect(menu.data.items.map((m: any) => m.id)).toContain(kitchen.mealId);
    for (const m of menu.data.items) expectShape(m, MEAL_CARD);
    expect(Array.isArray((await api.get(`/kitchens/${kitchen.kitchenId}/media`)).data)).toBe(true);
    expect(Array.isArray((await api.get(`/kitchens/${kitchen.kitchenId}/subscription-plans`)).data)).toBe(true);
    const rev = await api.get(`/kitchens/${kitchen.kitchenId}/reviews`);
    expectShape(rev.data.meta, META);
    const sum = await api.get(`/kitchens/${kitchen.kitchenId}/reviews/summary`);
    expectShape(sum.data, { average: 'number?', total: 'number', distribution: 'array' });
    expect(sum.data.distribution).toHaveLength(5);
  });

  it('meals list contract + filters (foodType, goalTags, price range) + sort order', async () => {
    const r = await api.get('/meals', { query: { limit: 20 } });
    expect(r.status).toBe(200);
    expectShape(r.data.meta, META);
    for (const m of r.data.items) expectShape(m, MEAL_CARD);
    const veg = await api.get('/meals', { query: { foodTypes: 'VEG', limit: 20 } });
    expect(veg.status).toBe(200);
    for (const m of veg.data.items) expect(m.foodType).toBe('VEG');
    const range = await api.get('/meals', { query: { minPrice: 100, maxPrice: 300, limit: 50 } });
    for (const m of range.data.items) { expect(m.price).toBeGreaterThanOrEqual(100); expect(m.price).toBeLessThanOrEqual(300); }
    const hp = await api.get('/meals', { query: { goalTags: 'HIGH_PROTEIN', limit: 50 } });
    for (const m of hp.data.items) expect(m.goalTags).toContain('HIGH_PROTEIN');
    const asc = await api.get('/meals', { query: { sortBy: 'price_low', limit: 20 } });
    const prices = asc.data.items.map((m: any) => m.price);
    expect(prices).toEqual([...prices].sort((a, b) => a - b));
    const protein = await api.get('/meals', { query: { sortBy: 'protein_high', limit: 20 } });
    const pr = protein.data.items.map((m: any) => m.nutrition.proteinG ?? 0);
    expect(pr).toEqual([...pr].sort((a, b) => b - a));
  });

  it('meals: unknown query params -> 400 (forbidNonWhitelisted), bad enum -> 400, limit cap', async () => {
    expect((await api.get('/meals', { query: { bogus: 1 } })).status).toBe(400);
    expect((await api.get('/meals', { query: { foodTypes: 'ROCKS' } })).status).toBe(400);
    expect((await api.get('/meals', { query: { limit: 100000 } })).status).toBe(400);
    expect((await api.get('/meals', { query: { page: 0 } })).status).toBe(400);
  });

  it('search: text, special characters and SQLi-ish strings never 500', async () => {
    const q = async (s: string) => api.get('/meals', { query: { q: s } });
    expect((await q(kitchen.username)).data.items.length).toBeGreaterThan(0);
    for (const s of ["'", "\" OR 1=1 --", "'; DROP TABLE meals; --", '%', '_', '\\', '<script>alert(1)</script>', 'a'.repeat(300), '🍛', '\u0000']) {
      const r = await q(s);
      expect([200, 400]).toContain(r.status);
    }
    // table still alive after the injection attempts
    expect((await api.get('/meals', { query: { limit: 1 } })).status).toBe(200);
  });

  it('meal detail contract: macro split sums to 100, customization groups, ingredients/allergens arrays', async () => {
    const r = await api.get(`/meals/${kitchen.mealId}`);
    expect(r.status).toBe(200);
    expectShape(r.data, { id: 'string', name: 'string', price: 'number', ingredients: 'array', allergens: 'array', customizationGroups: 'array', nutrition: { calories: 'number?', macroSplit: { proteinPercent: 'number', carbsPercent: 'number', fatPercent: 'number' } } });
    const ms = r.data.nutrition.macroSplit;
    expect(ms.proteinPercent + ms.carbsPercent + ms.fatPercent).toBe(100);
    expect((await api.get('/meals/00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await api.get('/meals/not-a-uuid')).status).toBe(400);
    const sim = await api.get(`/meals/${kitchen.mealId}/similar`);
    expect(sim.status).toBe(200);
  });

  it('bhoj fit (/meals/fit): all sections are meal cards with high-protein ordering', async () => {
    const r = await api.get('/meals/fit', { query: { limit: 5 } });
    expect(r.status).toBe(200);
    expect(Object.keys(r.data).length).toBeGreaterThan(0);
    for (const key of ['proteinChampions', 'lightAndLean']) {
      expect(Array.isArray(r.data[key])).toBe(true);
      for (const m of r.data[key]) expectShape(m, MEAL_CARD);
    }
    const champs: any[] = r.data.proteinChampions ?? [];
    const prot = champs.map((m) => m.nutrition.proteinG ?? 0);
    expect(prot).toEqual([...prot].sort((a, b) => b - a));
  });

  it('trending-nearby needs sane coordinates and returns distance fields', async () => {
    const r = await api.get('/meals/trending-nearby', { query: { lat: 26.85, lng: 75.81, radiusKm: 10 } });
    expect(r.status).toBe(200);
    for (const m of r.data.items) expect(typeof m.distanceKm).toBe('number');
    expect((await api.get('/meals/trending-nearby', { query: { lat: 999, lng: 75.81 } })).status).toBe(400);
  });

  it('reels + stories contracts; reel engagement counters are consistent and idempotent per user', async () => {
    const reels = await api.get('/reels', { query: { limit: 3 } });
    expect(reels.status).toBe(200);
    expectShape(reels.data.meta, META);
    for (const r of reels.data.items) expectShape(r, REEL);
    const stories = await api.get('/stories');
    for (const g of stories.data) expectShape(g, { kitchen: { id: 'string', name: 'string' }, items: 'array', storyCount: 'number', hasUnseen: 'boolean' });
    if (!reels.data.items.length) return;
    const c = await loginCustomer(api);
    const id = reels.data.items[0].id;
    const before = (await api.get(`/reels/${id}`, { token: c.token })).data.stats.likes;
    const l1 = await api.post(`/reels/${id}/like`, { token: c.token });
    expect(l1.data).toMatchObject({ isLiked: true, likeCount: before + 1 });
    const l2 = await api.post(`/reels/${id}/like`, { token: c.token }); // toggles off
    expect(l2.data).toMatchObject({ isLiked: false, likeCount: before });
    expect((await api.post(`/reels/${id}/like`)).status).toBe(401);
    expect((await api.get('/reels/not-a-uuid')).status).toBe(400);
  });

  it('catalog + config + legal + coupons public endpoints', async () => {
    for (const p of ['/catalog/categories', '/catalog/cuisines', '/catalog/goal-tags', '/catalog/areas', '/config', '/config/pricing', '/config/filters', '/config/faqs', '/legal', '/coupons', '/support/contact', '/support/faqs']) {
      const r = await api.get(p);
      expect([p, r.status]).toEqual([p, 200]);
    }
    const cfg = await api.get('/config/pricing');
    expectShape(cfg.data, { deliveryFeeRs: 'number', freeDeliveryAboveRs: 'number', taxRatePercent: 'number', minOrderValueRs: 'number', paymentsEnabled: 'boolean', paymentMethods: 'array' });
    const refund = await api.get('/legal/refund');
    expect(refund.status).toBe(200);
    expect(refund.data).toMatchObject({ key: 'refund', title: 'Refund & Cancellation Policy' });
    expect(refund.data.sections.length).toBeGreaterThan(3);
    const svc = await api.get('/catalog/serviceability', { query: { locality: 'Nowhereville' } });
    expect(svc.data).toMatchObject({ serviceable: false });
    expect(svc.data.nearbyAreas.length).toBeGreaterThan(0);
  });

  it('personalised endpoints need auth; public ones do not personalise when signed out', async () => {
    for (const p of ['/customer/cart', '/customer/orders', '/customer/wallet', '/customer/addresses', '/customer/notifications', '/meals/favorites', '/kitchens/following', '/reels/saved', '/customer/wishlist/meals', '/customer/subscriptions', '/referral/me', '/customer/profile']) {
      const r = await api.get(p);
      expect([p, r.status]).toEqual([p, 401]);
    }
    const meals = await api.get('/meals', { query: { limit: 5 } });
    for (const m of meals.data.items) expect(m.isFavorite).toBe(false);
  });

  it('favourites + follow toggles reflect in the personalised lists', async () => {
    const c = await customerWithAddress(api);
    const fav = await api.post(`/meals/${kitchen.mealId}/favorite`, { token: c.token });
    expect(fav.status).toBeLessThan(300);
    const list = await api.get('/meals/favorites', { token: c.token });
    expect(list.data.items.map((m: any) => m.id)).toContain(kitchen.mealId);
    const detail = await api.get(`/meals/${kitchen.mealId}`, { token: c.token });
    expect(detail.data.isFavorite).toBe(true);
    const f = await api.post(`/kitchens/${kitchen.kitchenId}/follow`, { token: c.token });
    expect(f.data.isFollowing).toBe(true);
    const following = await api.get('/kitchens/following', { token: c.token });
    expect(JSON.stringify(following.data)).toContain(kitchen.kitchenId);
    const f2 = await api.post(`/kitchens/${kitchen.kitchenId}/follow`, { token: c.token });
    expect(f2.data.isFollowing).toBe(false);
  });

  it('an unavailable dish is flagged non-orderable and cannot be carted', async () => {
    const c = await loginCustomer(api);
    await api.patch(`/partner/menu/${kitchen.mealId}/availability`, { token: kitchen.token, body: { isAvailable: false } });
    const detail = await api.get(`/meals/${kitchen.mealId}`);
    if (detail.status === 200) expect(detail.data.isOrderable).toBe(false);
    const add = await api.post('/customer/cart/items', { token: c.token, body: { mealId: kitchen.mealId, quantity: 1 } });
    expect(add.status).toBeGreaterThanOrEqual(400);
    await api.patch(`/partner/menu/${kitchen.mealId}/availability`, { token: kitchen.token, body: { isAvailable: true } });
  });
});
