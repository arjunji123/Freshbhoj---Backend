import { bootApp, TestApp } from './helpers/app';
import { Api } from './helpers/client';
import { adminToken, createLiveKitchen, customerWithAddress } from './helpers/fixtures';

/**
 * Local perf smoke. Budgets are deliberately generous (CI-noise tolerant) - they catch order-of-magnitude
 * regressions (a missing index, an N+1) rather than micro-regressions. Override with PERF_P95_MS / PERF_QUERY_BUDGET.
 */
const P95_MS = Number(process.env.PERF_P95_MS ?? 400);
const N = Number(process.env.PERF_SAMPLES ?? 25);

const p95 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil(xs.length * 0.95) - 1)];

describe('perf smoke', () => {
  let t: TestApp; let api: Api; let cust: Awaited<ReturnType<typeof customerWithAddress>>;
  const prev = process.env.SHOW_DEMO_DATA;
  beforeAll(async () => {
    process.env.SHOW_DEMO_DATA = 'true';
    t = await bootApp(); api = new Api(t);
    cust = await customerWithAddress(api);
    await createLiveKitchen(api, await adminToken(api));
  });
  afterAll(async () => { process.env.SHOW_DEMO_DATA = prev; await t.close(); });

  const time = async (path: string, token?: string, query?: any) => {
    await api.get(path, { token, query }); // warm-up
    const ms: number[] = [];
    for (let i = 0; i < N; i++) {
      const s = process.hrtime.bigint();
      const r = await api.get(path, { token, query });
      ms.push(Number(process.hrtime.bigint() - s) / 1e6);
      expect(r.status).toBe(200);
    }
    return p95(ms);
  };

  it.each([
    ['/home/feed', false, undefined],
    ['/kitchens', false, { limit: 20 }],
    ['/meals', false, { limit: 20 }],
    ['/reels', false, { limit: 20 }],
    ['/catalog/cuisines', false, undefined],
    ['/customer/cart', true, undefined],
    ['/customer/orders', true, undefined],
    ['/customer/wallet', true, undefined],
    ['/customer/notifications', true, undefined],
  ] as const)('p95 of GET %s is under budget', async (path, auth, query) => {
    const v = await time(path, auth ? cust.token : undefined, query);
    expect(v).toBeLessThan(P95_MS);
  });

  describe('query counts (no N+1)', () => {
    const count = async (path: string, query: any) => (await t.countQueries(() => api.get(path, { query }))).queries;

    it.each(['/kitchens', '/meals', '/reels'])('%s: DB round-trips do not grow with page size', async (path) => {
      await api.get(path, { query: { limit: 2 } }); // warm
      const small = await count(path, { limit: 2 });
      const large = await count(path, { limit: 20 });
      expect(large).toBeLessThanOrEqual(small + 2);
      expect(large).toBeLessThanOrEqual(Number(process.env.PERF_QUERY_BUDGET ?? 15));
    });

    it('home feed stays within a fixed query budget', async () => {
      const { queries } = await t.countQueries(() => api.get('/home/feed'));
      expect(queries).toBeLessThanOrEqual(Number(process.env.PERF_QUERY_BUDGET ?? 25));
    });

    it('admin list endpoints are bounded by page size, not table size', async () => {
      const admin = await adminToken(api);
      for (const p of ['/admin/kitchens', '/admin/orders', '/admin/users']) {
        const { queries } = await t.countQueries(() => api.get(p, { token: admin, query: { limit: 50 } }));
        expect(queries).toBeLessThanOrEqual(8);
      }
    });
  });

  it('50 concurrent public reads all succeed within a generous wall-clock budget', async () => {
    const s = Date.now();
    const rs = await Promise.all(Array.from({ length: 50 }, () => api.get('/kitchens', { query: { limit: 10 } })));
    expect(rs.every((r) => r.status === 200)).toBe(true);
    expect(Date.now() - s).toBeLessThan(5000);
  });
});
