import { TestApp } from './app';
import { Api } from './client';

/** Per-run unique id so repeated runs against the same DB never collide on phones/usernames. */
export const RUN_ID = String(Date.now()).slice(-7) + Math.floor(Math.random() * 90 + 10);
let seq = 0;

/** Valid Indian mobile, unique per call and per run. Prefix 7 keeps clear of demo/seed numbers. */
export function uniquePhone(): string {
  seq++;
  const tail = (RUN_ID + String(seq).padStart(3, '0')).slice(-9);
  return `+917${tail}`.slice(0, 13);
}
export const uniq = (p = 'x') => `${p}${RUN_ID}${++seq}`.toLowerCase();

export const OTP = '123456';

export interface Session {
  phone: string;
  token: string;
  refreshToken: string;
  userId: string;
  raw: any;
}

export async function loginCustomer(api: Api, phone = uniquePhone()): Promise<Session> {
  const s = await api.post('/auth/otp/send', { body: { phone } });
  if (s.status !== 200) throw new Error(`otp/send failed ${s.status} ${s.text}`);
  const v = await api.post('/auth/otp/verify', { body: { phone, otp: OTP } });
  if (v.status !== 200) throw new Error(`otp/verify failed ${v.status} ${v.text}`);
  return { phone, token: v.data.tokens.accessToken, refreshToken: v.data.tokens.refreshToken, userId: v.data.user.id, raw: v.data };
}

export async function loginPartner(api: Api, phone = uniquePhone()): Promise<Session> {
  await api.post('/partner/auth/otp/send', { body: { phone } });
  const v = await api.post('/partner/auth/otp/verify', { body: { phone, otp: OTP } });
  if (v.status !== 200) throw new Error(`partner otp/verify failed ${v.status} ${v.text}`);
  return { phone, token: v.data.tokens.accessToken, refreshToken: v.data.tokens.refreshToken, userId: v.data.account.id, raw: v.data };
}

export async function adminToken(api: Api): Promise<string> {
  const r = await api.post('/admin/auth/login', { body: { code: process.env.ADMIN_ACCESS_CODE } });
  if (r.status !== 200) throw new Error(`admin login failed ${r.status} ${r.text}`);
  return r.data.token;
}

export async function completeProfile(api: Api, s: Session, fullName = 'Test Customer') {
  return api.post('/customer/profile/complete', { token: s.token, form: { fullName } });
}

export async function addAddress(api: Api, token: string, over: Record<string, any> = {}) {
  const r = await api.post('/customer/addresses', {
    token,
    body: { label: 'HOME', line1: 'Flat 402, Test Apartments', locality: 'Malviya Nagar', pincode: '302017', ...over },
  });
  if (r.status !== 201) throw new Error(`addAddress failed ${r.status} ${r.text}`);
  return r.data;
}

export async function customerWithAddress(api: Api) {
  const s = await loginCustomer(api);
  await completeProfile(api, s);
  const address = await addAddress(api, s.token);
  return { ...s, addressId: address.id as string, address };
}

export interface KitchenFixture extends Session {
  kitchenId: string;
  accountId: string;
  mealId: string;
  mealPrice: number;
  username: string;
}

export const MEAL_PRICE = 250;

/** Walks a brand-new partner through the whole onboarding funnel up to UNDER_REVIEW (menu item included). */
export async function createSubmittedKitchen(api: Api): Promise<KitchenFixture> {
  const s = await loginPartner(api);
  const t = s.token;
  const username = uniq('tk');
  const must = (r: any, label: string, code = 200) => {
    if (r.status !== code) throw new Error(`${label} failed: ${r.status} ${r.text}`);
    return r;
  };
  must(await api.post('/partner/onboarding/owner-details', { token: t, body: { ownerName: 'Test Owner', email: `${username}@example.com` } }), 'owner');
  const kd = must(await api.post('/partner/onboarding/kitchen-details', {
    token: t,
    body: { name: `Test Kitchen ${username}`, username, kitchenType: 'HOME_KITCHEN', tagline: 'automated', prepTimeMins: 20, opensAt: '00:00', closesAt: '23:59' },
  }), 'kitchen-details');
  must(await api.post('/partner/onboarding/location', {
    token: t,
    body: { addressLine: '99, Test Lane', locality: 'Malviya Nagar', pincode: '302017', latitude: 26.8505, longitude: 75.8065, serviceRadiusKm: 8 },
  }), 'location');
  for (const [type, extra] of [['FSSAI', { number: '22823099999999' }], ['KITCHEN_PHOTO_FRONT', {}], ['KITCHEN_PHOTO_MAIN', {}]] as const) {
    must(await api.post('/partner/onboarding/documents', { token: t, body: { type, fileUrl: `https://cdn.example.test/${type}-${username}.jpg`, ...extra } }), `doc ${type}`);
  }
  must(await api.post('/partner/onboarding/bank-details', {
    token: t, body: { accountHolderName: 'Test Owner', accountNumber: '000111222333444', ifsc: 'HDFC0001234', bankName: 'HDFC Bank' },
  }), 'bank');
  const meal = must(await api.post('/partner/menu', {
    token: t,
    body: {
      name: `Test Bowl ${username}`, images: ['https://cdn.example.test/meal.jpg'], price: MEAL_PRICE, foodType: 'VEG',
      calories: 480, proteinG: 32, carbsG: 40, fatG: 14, servingSize: '350 g', ingredients: ['Paneer'], allergens: [], isAvailable: true,
    },
  }), 'menu', 201);
  must(await api.post('/partner/onboarding/submit', { token: t }), 'submit');
  return { ...s, kitchenId: kd.data.kitchenId, accountId: s.userId, mealId: meal.data.id, mealPrice: MEAL_PRICE, username };
}

/** Submitted + approved through the ADMIN API (so the approval path is exercised, not the dev simulate shortcut). */
export async function createLiveKitchen(api: Api, admin: string): Promise<KitchenFixture> {
  const k = await createSubmittedKitchen(api);
  const r = await api.post(`/admin/kitchens/${k.kitchenId}/approve`, { token: admin });
  if (r.status !== 200 && r.status !== 201) throw new Error(`admin approve failed ${r.status} ${r.text}`);
  // today's hours -> always open so order tests aren't time-of-day dependent
  return k;
}

export async function cleanupKitchenFixtures(t: TestApp, ids: string[]) {
  // best effort, test DB is throwaway anyway
  void t; void ids;
}
