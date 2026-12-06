import { bootApp, TestApp } from './helpers/app';
import { Api } from './helpers/client';
import { adminToken, createLiveKitchen, customerWithAddress } from './helpers/fixtures';

describe('harness sanity', () => {
  let t: TestApp; let api: Api;
  beforeAll(async () => { t = await bootApp(); api = new Api(t); });
  afterAll(() => t.close());
  it('boots + health', async () => {
    const r = await api.get('/health');
    expect(r.status).toBe(200);
  });
  it('creates live kitchen + customer', async () => {
    const admin = await adminToken(api);
    const k = await createLiveKitchen(api, admin);
    const c = await customerWithAddress(api);
    const add = await api.post('/customer/cart/items', { token: c.token, body: { mealId: k.mealId, quantity: 1 } });
    console.log(add.status, JSON.stringify(add.body).slice(0, 300));
    const o = await api.post('/customer/orders', { token: c.token, body: { addressId: c.addressId, paymentMethod: 'COD' } });
    console.log(o.status, JSON.stringify(o.body).slice(0, 600));
    expect(o.status).toBe(201);
  });
});
