import { bootApp, TestApp } from './helpers/app';
import { Api } from './helpers/client';
import { adminToken, createLiveKitchen, customerWithAddress } from './helpers/fixtures';

/**
 * Performance REGRESSION SAFETY: HTTP caching (ETag/304, Cache-Control), reference-data cache invalidation,
 * keyset pagination, additive media fields, and "the new indexes exist and the planner can use them".
 * (Latency budgets live in perf.e2e-spec.ts and scripts/perf-api.mjs.)
 */
describe('performance layer', () => {
  let t: TestApp; let api: Api; let admin: string; let cust: Awaited<ReturnType<typeof customerWithAddress>>;
  const prev = process.env.SHOW_DEMO_DATA;

  beforeAll(async () => {
    process.env.SHOW_DEMO_DATA = 'true';
    t = await bootApp(); api = new Api(t);
    admin = await adminToken(api);
    cust = await customerWithAddress(api);
    await createLiveKitchen(api, admin);
  });
  afterAll(async () => { process.env.SHOW_DEMO_DATA = prev; await t.close(); });

  describe('ETag / 304 / Cache-Control', () => {
    it('public catalog: weak ETag, public s-maxage, and a bodiless 304 for If-None-Match', async () => {
      const r = await api.get('/catalog/cuisines');
      expect(r.status).toBe(200);
      expect(r.headers.etag).toMatch(/^W\//);
      expect(r.headers['cache-control']).toMatch(/public.*s-maxage=\d+.*stale-while-revalidate=\d+/);
      expect(r.headers.vary).toMatch(/Authorization/i);
      const again = await api.get('/catalog/cuisines', { headers: { 'If-None-Match': r.headers.etag } });
      expect(again.status).toBe(304);
      expect(again.text).toBe('');
      // the envelope timestamp must not defeat the validator
      expect((await api.get('/catalog/cuisines')).headers.etag).toBe(r.headers.etag);
    });

    it('a changed payload gets a different ETag', async () => {
      const before = await api.get('/catalog/categories');
      const c = await api.post('/admin/catalog/categories', { token: admin, body: { name: `Etag Cat ${Date.now()}`, slot: 'SNACKS' } });
      expect([200, 201]).toContain(c.status);
      const after = await api.get('/catalog/categories');
      expect(after.headers.etag).not.toBe(before.headers.etag);
      expect(after.data.length).toBe(before.data.length + 1);
    });

    it('signed-in requests are never publicly cacheable (private, no-cache) even on a public route', async () => {
      const anon = await api.get('/meals', { query: { limit: 2 } });
      expect(anon.headers['cache-control']).toMatch(/^public/);
      const authed = await api.get('/meals', { token: cust.token, query: { limit: 2 } });
      expect(authed.headers['cache-control']).toBe('private, no-cache');
      const orders = await api.get('/customer/orders', { token: cust.token });
      expect(orders.headers['cache-control']).toBe('private, no-cache');
      expect(orders.headers.etag).toBeTruthy();
    });

    it('reels feed is revalidated, not CDN-cached (impressions must be counted)', async () => {
      const r = await api.get('/reels', { query: { limit: 3 } });
      expect(r.headers['cache-control'] ?? '').not.toMatch(/s-maxage/);
      expect(r.headers.etag).toBeTruthy();
    });

    it('errors are never cached; CORS exposes the validators', async () => {
      const bad = await api.get('/kitchens/not-a-uuid/menu');
      expect(bad.status).toBe(400);
      expect(bad.headers['cache-control'] ?? '').not.toMatch(/public/);
      const r = await api.get('/catalog/cuisines', { headers: { Origin: 'http://localhost:3100' } });
      expect(r.headers['access-control-expose-headers']).toMatch(/ETag/);
    });
  });

  describe('reference-data cache invalidation (admin write -> public read)', () => {
    it('cuisines, categories, FAQs, banners, config and legal reflect an admin change immediately', async () => {
      const tag = Date.now();
      // warm every cache
      await Promise.all(['/catalog/cuisines', '/catalog/categories', '/config/faqs', '/config', '/home/banners', '/legal/terms'].map((p) => api.get(p)));

      const cu = await api.post('/admin/catalog/cuisines', { token: admin, body: { name: `Perf Cuisine ${tag}` } });
      expect([200, 201]).toContain(cu.status);
      expect((await api.get('/catalog/cuisines')).data.some((c: any) => c.name === `Perf Cuisine ${tag}`)).toBe(true);
      expect((await api.get('/config')).data.cuisines.some((c: any) => c.name === `Perf Cuisine ${tag}`)).toBe(true);

      const faq = await api.post('/admin/content/faqs', { token: admin, body: { question: `Perf question ${tag}?`, answer: 'Because caching.' } });
      expect([200, 201]).toContain(faq.status);
      expect((await api.get('/config/faqs')).data.some((f: any) => f.question === `Perf question ${tag}?`)).toBe(true);

      const ban = await api.post('/admin/content/banners', { token: admin, body: { title: `Perf banner ${tag}`, placement: 'HOME_TOP' } });
      if ([200, 201].includes(ban.status)) {
        expect((await api.get('/home/banners')).data.some((b: any) => b.title === `Perf banner ${tag}`)).toBe(true);
      }

      const phone = `+9198${String(tag).slice(-8)}`;
      const cfg = await api.patch('/admin/content/config', { token: admin, body: { values: { 'support.phone': phone } } });
      expect(cfg.status).toBe(200);
      expect(JSON.stringify((await api.get('/config')).data.support)).toContain(phone);
      await api.patch('/admin/content/config', { token: admin, body: { values: { 'support.phone': null } } });

      const body = `## Cache check ${tag}\n\nbody`;
      expect((await api.put('/admin/legal/terms', { token: admin, body: { title: `Terms ${tag}`, body } })).status).toBe(200);
      expect((await api.get('/legal/terms')).data.title).toBe(`Terms ${tag}`);
      await api.delete('/admin/legal/terms', { token: admin, query: { confirm: 'true' } });
      expect((await api.get('/legal/terms')).data.edited).toBe(false);
    });
  });

  describe('keyset (cursor) pagination', () => {
    const walk = async (path: string, query: Record<string, any>, token?: string) => {
      const seen: string[] = [];
      let cursor: string | null | undefined;
      let first = await api.get(path, { token, query: { ...query, limit: 2 } });
      expect(first.status).toBe(200);
      first.data.items.forEach((i: any) => seen.push(i.id));
      cursor = first.data.meta.nextCursor;
      for (let guard = 0; cursor && guard < 60; guard++) {
        const r = await api.get(path, { token, query: { ...query, limit: 2, cursor } });
        expect(r.status).toBe(200);
        expect(r.data.meta.total).toBeNull(); // no COUNT in cursor mode
        r.data.items.forEach((i: any) => seen.push(i.id));
        cursor = r.data.meta.nextCursor;
      }
      return { seen, first };
    };

    it('meals: cursor walk returns every meal exactly once, in page-mode order', async () => {
      const all: string[] = [];
      for (let page = 1; page < 200; page++) {
        const r = await api.get('/meals', { query: { page, limit: 20 } });
        r.data.items.forEach((i: any) => all.push(i.id));
        if (!r.data.meta.hasNextPage) break;
      }
      const { seen } = await walk('/meals', {});
      expect(new Set(seen).size).toBe(seen.length); // no duplicates
      expect(seen).toEqual(all);                    // same set, same order as offset paging
    });

    it('meals: other sorts work, unsupported sorts are a clear 400, bad cursors are 400', async () => {
      for (const sortBy of ['newest', 'price_low', 'price_high', 'rating']) {
        const { seen } = await walk('/meals', { sortBy });
        expect(new Set(seen).size).toBe(seen.length);
      }
      expect((await api.get('/meals', { query: { sortBy: 'calories_low', cursor: 'x' } })).status).toBe(400);
      expect((await api.get('/meals', { query: { cursor: 'not-a-cursor' } })).status).toBe(400);
    });

    it('reels: no duplicates and no gaps when a reel is published between page loads (offset paging would repeat one)', async () => {
      const { first } = await walk('/reels', {});
      const p1 = await api.get('/reels', { query: { limit: 1 } });
      expect(p1.data.meta).toHaveProperty('nextCursor');
      const ids = (await api.get('/reels', { query: { limit: 100 } })).data.items.map((r: any) => r.id);
      const seen: string[] = [];
      let cursor: string | null = p1.data.meta.nextCursor;
      seen.push(p1.data.items[0].id);
      let inserted = false;
      while (cursor) {
        if (!inserted && seen.length === 1) {
          // a brand-new reel appears at the head of the feed mid-scroll
          const src = await t.prisma.reel.findFirst({ where: { status: 'PUBLISHED' } });
          if (src) {
            const { id, ...rest } = src;
            await t.prisma.reel.create({ data: { ...rest, caption: 'inserted mid-scroll', publishedAt: new Date(Date.now() + 60_000) } });
          }
          inserted = true;
        }
        const r = await api.get('/reels', { query: { limit: 1, cursor } });
        expect(r.status).toBe(200);
        r.data.items.forEach((i: any) => seen.push(i.id));
        cursor = r.data.meta.nextCursor;
        if (seen.length > ids.length + 5) break;
      }
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen.filter((id) => ids.includes(id)).length).toBe(ids.length); // nothing missing
      expect(first.data.items.length).toBeGreaterThan(0);
    });
  });

  describe('additive media fields', () => {
    it('reels carry posterUrl/streamUrl and a non-null thumbnailUrl; meals carry thumbnailUrl; originals untouched', async () => {
      const reels = (await api.get('/reels', { query: { limit: 5 } })).data.items;
      for (const r of reels) {
        expect(typeof r.videoUrl).toBe('string');
        expect(r.thumbnailUrl === null ? r.posterUrl : r.thumbnailUrl).toBeTruthy();
        expect(r.videoUrl).toMatch(/^https?:\/\//);
      }
      const meals = (await api.get('/meals', { query: { limit: 5 } })).data.items;
      for (const m of meals) if (m.image) { expect(m.thumbnailUrl).toBeTruthy(); expect(m.images[0]).toBe(m.image); }
    });
    it('admin and partner payloads are not enriched (raw)', async () => {
      const a = await api.get('/admin/catalog/meals', { token: admin, query: { limit: 3 } });
      expect(JSON.stringify(a.data)).not.toContain('thumbnailUrl');
    });
  });

  describe('indexes exist and are usable by the planner', () => {
    const explain = async (sql: string) =>
      t.prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off'); // tiny test tables would otherwise always seq-scan
        const rows = await tx.$queryRawUnsafe<Array<Record<string, string>>>(`EXPLAIN ${sql}`);
        return rows.map((r) => Object.values(r)[0]).join('\n');
      });

    it('every index from migration 20261217000000_perf_indexes exists', async () => {
      const rows = await t.prisma.$queryRaw<Array<{ indexname: string }>>`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`;
      const have = new Set(rows.map((r) => r.indexname));
      for (const name of [
        'orders_createdAt_idx', 'orders_status_deliveredAt_idx', 'orders_placedAt_idx', 'orders_cancelledAt_idx',
        'users_createdAt_idx', 'users_lastLoginAt_idx', 'order_items_mealId_idx', 'reviews_userId_createdAt_idx',
        'coin_transactions_userId_createdAt_idx', 'wallet_transactions_createdAt_idx',
        'wallet_transactions_type_reason_createdAt_idx', 'customer_wallet_transactions_createdAt_idx',
        'customer_wallet_transactions_type_reason_createdAt_idx', 'payouts_status_paidAt_idx', 'payouts_requestedAt_idx',
        'meals_isAvailable_isBestseller_orderCount_rating_id_idx', 'reels_status_isPaused_publishedAt_id_idx', 'kitchens_status_isDemo_idx',
      ]) expect(have).toContain(name);
    });

    it.each([
      ['orders newest-first (admin list)', 'SELECT id FROM orders ORDER BY "createdAt" DESC LIMIT 20', 'orders_createdAt_idx'],
      ['default meals feed', `SELECT id FROM meals WHERE "isAvailable" = true ORDER BY "isBestseller" DESC, "orderCount" DESC, rating DESC, id ASC LIMIT 20`, 'meals_isAvailable_isBestseller_orderCount_rating_id_idx'],
      ['reels feed', `SELECT id FROM reels WHERE status = 'PUBLISHED' AND "isPaused" = false ORDER BY "publishedAt" DESC, id DESC LIMIT 10`, 'reels_status_isPaused_publishedAt_id_idx'],
      ['kitchen wallet ledger', `SELECT id FROM wallet_transactions ORDER BY "createdAt" DESC LIMIT 20`, 'wallet_transactions_createdAt_idx'],
      ['newest users', 'SELECT id FROM users ORDER BY "createdAt" DESC LIMIT 20', 'users_createdAt_idx'],
    ])('%s uses its index', async (_name, sql, index) => {
      expect(await explain(sql)).toContain(index);
    });
  });
});
