import { Api } from './client';
import { KitchenFixture, customerWithAddress } from './fixtures';

export type Customer = Awaited<ReturnType<typeof customerWithAddress>>;

export async function addToCart(api: Api, c: { token: string }, mealId: string, quantity = 1, extra: Record<string, any> = {}) {
  const r = await api.post('/customer/cart/items', { token: c.token, body: { mealId, quantity, ...extra } });
  if (r.status !== 200 && r.status !== 201) throw new Error(`addToCart failed ${r.status} ${r.text}`);
  return r.data;
}

export async function placeOrder(api: Api, c: Customer, mealId: string, o: { quantity?: number; paymentMethod?: string; body?: Record<string, any> } = {}) {
  await addToCart(api, c, mealId, o.quantity ?? 1);
  return api.post('/customer/orders', {
    token: c.token,
    body: { addressId: c.addressId, paymentMethod: o.paymentMethod ?? 'COD', ...(o.body ?? {}) },
  });
}

export async function placeOk(api: Api, c: Customer, k: KitchenFixture, o: Parameters<typeof placeOrder>[3] = {}) {
  const r = await placeOrder(api, c, k.mealId, o);
  if (r.status !== 201) throw new Error(`placeOrder failed ${r.status} ${r.text}`);
  return r.data;
}

export const kitchenStatus = (api: Api, k: { token: string }, orderId: string, status: string, note?: string) =>
  api.post(`/partner/orders/${orderId}/status`, { token: k.token, body: { status, ...(note && { note }) } });

/** Kitchen may set ACCEPTED/PREPARING/OUT_FOR_DELIVERY/CANCELLED; DELIVERED is the delivery side's call (admin API here). */
export async function walkToDelivered(api: Api, k: { token: string }, orderId: string, admin: string) {
  for (const s of ['ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY']) {
    const r = await kitchenStatus(api, k, orderId, s);
    if (r.status >= 300) throw new Error(`status ${s} failed ${r.status} ${r.text}`);
  }
  const d = await api.post(`/admin/orders/${orderId}/status`, { token: admin, body: { status: 'DELIVERED' } });
  if (d.status >= 300) throw new Error(`DELIVERED failed ${d.status} ${d.text}`);
}

export async function fundWallet(api: Api, admin: string, userId: string, amount: number) {
  const r = await api.post(`/admin/users/${userId}/wallet-adjust`, { token: admin, body: { amount, type: 'CREDIT', reason: 'test funding' } });
  if (r.status >= 300) throw new Error(`fundWallet failed ${r.status} ${r.text}`);
}
export async function grantCoins(api: Api, admin: string, userId: string, coins: number) {
  const r = await api.post(`/admin/users/${userId}/coins-adjust`, { token: admin, body: { coins, reason: 'test coins' } });
  if (r.status >= 300) throw new Error(`grantCoins failed ${r.status} ${r.text}`);
}
