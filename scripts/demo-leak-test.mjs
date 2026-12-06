/**
 * Demo-data visibility test. Run against a LOCAL backend that has been seeded with `npm run seed:demo`.
 *
 *   # backend started with SHOW_DEMO_DATA unset/false:
 *   API_URL=http://localhost:4030/api/v1 MODE=off node scripts/demo-leak-test.mjs
 *   # backend started with SHOW_DEMO_DATA=true:
 *   API_URL=http://localhost:4030/api/v1 MODE=on  node scripts/demo-leak-test.mjs
 *
 * MODE=off: every public/customer endpoint must contain NO trace of demo data (any demo id, demo
 *           kitchen name/slug/username) and direct access by id must 404/400/empty.
 * MODE=on : demo kitchens/meals/reels/stories/reviews/plans must be reachable and behave like normal ones.
 */
const API = process.env.API_URL ?? 'http://localhost:4030/api/v1';
const MODE = process.env.MODE ?? 'off';
if (/neon\.tech/.test(API) || /:4000\b/.test(API)) throw new Error('Refusing to run against live/4000');

import { createHash } from 'node:crypto';
function demoUuid(name) {
  const h = createHash('sha1').update(`freshbhoj-demo:${name}`).digest();
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString('hex');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}
const KEYS = ['thali', 'mithai', 'drinks', 'fit', 'southstreet'];
const NAMES = ['Maa Annapurna Rasoi', "Kapoor's Mithai & Bakes", 'Pink City Pressery', 'Leanleaf Kitchen', 'Chatpata Street & South Kitchen'];
const SLUGS = ['maa-annapurna-rasoi', 'kapoors-mithai-and-bakes', 'pink-city-pressery', 'leanleaf-kitchen', 'chatpata-street-and-south-kitchen'];
const KID = (k) => demoUuid(`k:${k}`);
const KIDS = KEYS.map(KID);
const MEAL = demoUuid('m:fit:grilled_chicken_salad');
const REEL = demoUuid('reel:thali:r1');
const STORY = demoUuid('story:thali:s1');
const PLAN = demoUuid('plan:thali:weekly-lunch');

let token = null;
let failures = 0;
let checks = 0;
const ok = (m) => { checks++; console.log(`  \x1b[32mPASS\x1b[0m ${m}`); };
const bad = (m) => { checks++; failures++; console.log(`  \x1b[31mFAIL\x1b[0m ${m}`); };
const expect = (c, m) => (c ? ok(m) : bad(m));

async function call(method, path, body, auth = true) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth && token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${API}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, text, json };
}

const hasDemo = (text) =>
  KIDS.some((id) => text.includes(id)) || text.includes(MEAL) || text.includes(REEL) || text.includes(STORY) || text.includes(PLAN) ||
  NAMES.some((n) => text.includes(n)) || SLUGS.some((s) => text.includes(s));

async function login() {
  const phone = `+9198765${String(Date.now()).slice(-5)}`;
  await call('POST', '/auth/otp/send', { phone }, false);
  const v = await call('POST', '/auth/otp/verify', { phone, otp: '123456' }, false);
  token = v.json?.data?.tokens?.accessToken;
  if (!token) throw new Error('login failed (is OTP_DEV_MODE=true on the test backend?)');
  const form = new FormData();
  form.append('fullName', 'Leak Tester');
  form.append('email', `leak${Date.now()}@example.com`);
  await fetch(`${API}/customer/profile/complete`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form });
}

// Public + authenticated list endpoints that must never contain demo data when MODE=off.
const SCAN = [
  '/home/feed', '/home/search-suggestions', '/home/banners',
  '/kitchens?limit=50', '/kitchens?limit=50&verifiedOnly=true', '/kitchens?limit=50&openOnly=true', '/kitchens?limit=50&q=a',
  '/kitchens?limit=50&sortBy=rating', '/kitchens/following',
  '/meals?limit=50', '/meals?limit=50&q=thali', '/meals?limit=50&q=juice', '/meals?limit=50&q=cake', '/meals?limit=50&q=dosa',
  '/meals?limit=50&goalTags=HIGH_PROTEIN', '/meals?limit=50&category=lunch', '/meals?limit=50&cuisine=beverages', '/meals?limit=50&cuisine=desserts',
  '/meals/fit?limit=12', '/meals/trending-nearby?lat=26.9&lng=75.8&limit=12&radiusKm=30', '/meals/favorites',
  '/catalog/cuisines', '/catalog/categories', '/catalog/areas',
  '/reels?limit=12', '/reels?limit=12&feed=trending', '/reels?limit=12&q=jalebi', '/reels/saved',
  '/stories?city=Jaipur', '/customer/wishlist/meals', '/customer/wishlist/counts', '/customer/cart',
  '/customer/orders', '/customer/subscriptions', '/customer/notifications', '/customer/reviews/pending',
  '/coupons', '/config', '/config/categories', '/support/profile-stats',
];

async function main() {
  console.log(`API=${API} MODE=${MODE}`);
  await login();

  if (MODE === 'off') {
    console.log('\nScan: no trace of demo data in any listing');
    for (const p of SCAN) {
      const r = await call('GET', p);
      if (r.status >= 400) { bad(`${p} -> HTTP ${r.status}`); continue; }
      expect(!hasDemo(r.text), `${p} (HTTP ${r.status}) has no demo data`);
    }
    // Reviews / ratings listings by id.
    console.log('\nDirect access by id');
    for (const k of KEYS) {
      let r = await call('GET', `/kitchens/${KID(k)}`);
      expect(r.status === 404, `GET /kitchens/${KID(k)} -> ${r.status} (404)`);
      r = await call('GET', `/kitchens/${SLUGS[KEYS.indexOf(k)]}`);
      expect(r.status === 404, `GET /kitchens/<slug ${SLUGS[KEYS.indexOf(k)]}> -> ${r.status} (404)`);
      for (const sub of ['media', 'menu', 'subscription-plans']) {
        r = await call('GET', `/kitchens/${KID(k)}/${sub}`);
        expect(r.status === 404, `GET /kitchens/{demo}/${sub} -> ${r.status} (404)`);
      }
      r = await call('GET', `/kitchens/${KID(k)}/reviews`);
      expect(!hasDemo(r.text) && (r.status === 404 || (r.json?.data?.items ?? r.json?.data ?? []).length === 0), `GET /kitchens/{demo}/reviews -> ${r.status}, empty`);
      r = await call('GET', `/kitchens/${KID(k)}/reviews/summary`);
      expect(!hasDemo(r.text) && (r.status === 404 || r.json?.data?.total === 0), `GET /kitchens/{demo}/reviews/summary -> ${r.status}, total=${r.json?.data?.total}`);
      r = await call('GET', `/stories/kitchens/${KID(k)}`);
      expect(r.status === 404, `GET /stories/kitchens/{demo} -> ${r.status} (404)`);
      r = await call('POST', `/kitchens/${KID(k)}/follow`);
      expect(r.status === 404, `POST /kitchens/{demo}/follow -> ${r.status} (404)`);
    }
    let r = await call('GET', `/meals/${MEAL}`);
    expect(r.status === 404, `GET /meals/{demo} -> ${r.status} (404)`);
    r = await call('GET', `/meals/${MEAL}/similar`);
    expect(r.status === 404 || !hasDemo(r.text), `GET /meals/{demo}/similar -> ${r.status}`);
    r = await call('GET', `/meals/${MEAL}/reviews`);
    expect(!hasDemo(r.text) && (r.status === 404 || (r.json?.data?.items ?? []).length === 0), `GET /meals/{demo}/reviews -> ${r.status}, empty`);
    r = await call('POST', `/meals/${MEAL}/favorite`);
    expect(r.status === 404, `POST /meals/{demo}/favorite -> ${r.status} (404)`);
    r = await call('POST', `/customer/wishlist/meals/${MEAL}`);
    expect(r.status === 404, `POST /customer/wishlist/meals/{demo} -> ${r.status} (404)`);
    r = await call('GET', `/reels/${REEL}`);
    expect(r.status === 404, `GET /reels/{demo} -> ${r.status} (404)`);
    for (const a of ['like', 'save', 'view', 'share']) {
      r = await call('POST', `/reels/${REEL}/${a}`);
      expect(r.status === 404, `POST /reels/{demo}/${a} -> ${r.status} (404)`);
    }
    for (const a of ['seen', 'like', 'share']) {
      r = await call('POST', `/stories/${STORY}/${a}`);
      expect(r.status === 404, `POST /stories/{demo}/${a} -> ${r.status} (404)`);
    }
    console.log('\nCounts + writes (added): totals must not count hidden demo rows, demo kitchens cannot be reviewed/followed');
    for (const p of ['/kitchens?limit=100', '/meals?limit=100', '/reels?limit=50']) {
      const rr = await call('GET', p);
      const d = rr.json?.data;
      const n = (d?.items ?? []).length;
      expect(rr.status === 200 && (n >= d?.meta?.limit || d?.meta?.total === n), `${p}: meta.total (${d?.meta?.total}) equals visible items (${n}) - hidden rows are not counted`);
    }
    for (const q of ['Maa Annapurna Rasoi', 'Pink City Pressery', 'Leanleaf Kitchen', "Kapoor's Mithai", 'Chatpata Street', 'maa-annapurna-rasoi']) {
      const rr = await call('GET', `/kitchens?q=${encodeURIComponent(q)}`);
      expect(rr.status === 200 && (rr.json?.data?.items ?? []).length === 0 && rr.json?.data?.meta?.total === 0, `/kitchens?q=${q} finds nothing`);
      const mm = await call('GET', `/meals?q=${encodeURIComponent(q)}&limit=5`);
      expect(!hasDemo(mm.text) && mm.json?.data?.meta?.total === 0, `/meals?q=${q} finds nothing`);
    }
    for (const k of KEYS) {
      const rr = await call('POST', `/customer/reviews/kitchens/${KID(k)}`, { rating: 5, comment: 'leak probe' });
      expect(rr.status === 404 || rr.status === 400, `POST /customer/reviews/kitchens/{demo ${k}} -> ${rr.status} (rejected)`);
      const rm = await call('POST', `/customer/reviews/kitchens/${KID(k)}`, { rating: 5, mealId: MEAL });
      expect(rm.status >= 400 && rm.status < 500, `POST review {demo kitchen + demo meal} -> ${rm.status} (rejected)`);
    }
    {
      const rr = await call('GET', '/home/search-suggestions');
      expect(!hasDemo(rr.text), '/home/search-suggestions has no demo kitchens');
      const cu = await call('GET', '/catalog/cuisines');
      expect(!(cu.json?.data ?? []).some((c) => c.slug === 'beverages'), 'demo-only cuisine "beverages" is hidden');
      const fb = await call('GET', '/config/filters');
      expect(!hasDemo(fb.text), '/config/filters has no demo data');
    }
    console.log('\nOrdering: cart / checkout / subscription');
    r = await call('POST', '/customer/cart/items', { mealId: MEAL, quantity: 1 });
    expect(r.status === 404 || r.status === 400, `POST /customer/cart/items {demo meal} -> ${r.status} (rejected)`);
    r = await call('POST', '/cart/quote', { items: [{ mealId: MEAL, quantity: 1 }] }, false);
    expect(r.status >= 400 && r.status < 500, `POST /cart/quote {demo meal} -> ${r.status} (rejected)`);
    r = await call('GET', '/customer/cart');
    expect(!hasDemo(r.text), 'GET /customer/cart has no demo items');
    r = await call('POST', '/customer/subscriptions', { kitchenId: KID('thali'), planId: PLAN, startDate: new Date(Date.now() + 86400000).toISOString().slice(0, 10), addressId: '00000000-0000-0000-0000-000000000000' });
    expect(r.status >= 400 && r.status < 500, `POST /customer/subscriptions {demo kitchen} -> ${r.status} (rejected)`);
    r = await call('POST', '/customer/subscriptions/quote', { kitchenId: KID('thali'), planId: PLAN });
    expect(r.status === 404 || r.status === 400, `POST /customer/subscriptions/quote {demo} -> ${r.status} (rejected)`);
    r = await call('POST', '/bhoju/chat', { message: 'show me thali and millet bowl and ghewar and dosa', channel: 'app' });
    expect(!hasDemo(r.text), `POST /bhoju/chat has no demo dishes (HTTP ${r.status})`);
  } else {
    console.log('\nVisible when SHOW_DEMO_DATA=true');
    let r = await call('GET', '/kitchens?limit=50');
    const items = r.json?.data?.items ?? [];
    for (let i = 0; i < KEYS.length; i++) expect(items.some((k) => k.id === KID(KEYS[i])), `/kitchens lists ${NAMES[i]}`);
    r = await call('GET', '/kitchens?limit=50&verifiedOnly=true');
    expect((r.json?.data?.items ?? []).filter((k) => KIDS.includes(k.id)).length === 5, '/kitchens?verifiedOnly lists all 5 (website "verified kitchens")');
    r = await call('GET', `/kitchens/${SLUGS[0]}`);
    expect(r.status === 200 && r.json?.data?.name === NAMES[0], `GET /kitchens/<slug> -> ${r.status}`);
    r = await call('GET', `/kitchens/${KID('fit')}/menu?limit=12`);
    expect(r.status === 200 && (r.json?.data?.items ?? []).length === 10, `fit menu has ${(r.json?.data?.items ?? []).length} meals (10)`);
    r = await call('GET', `/kitchens/${KID('thali')}/subscription-plans`);
    expect(r.status === 200 && (r.json?.data ?? []).length === 3, `thali plans: ${(r.json?.data ?? []).length} (3)`);
    r = await call('GET', `/kitchens/${KID('thali')}/reviews/summary`);
    expect(r.status === 200 && r.json?.data?.total === 10, `thali review summary total=${r.json?.data?.total} avg=${r.json?.data?.average}`);
    const kd = await call('GET', `/kitchens/${KID('thali')}`);
    expect(kd.json?.data?.rating === r.json?.data?.average && kd.json?.data?.ratingCount === r.json?.data?.total, `kitchen rating ${kd.json?.data?.rating}/${kd.json?.data?.ratingCount} matches summary`);
    r = await call('GET', '/meals/fit?limit=12');
    const fitMeals = [...(r.json?.data?.proteinChampions ?? []), ...(r.json?.data?.lightAndLean ?? [])];
    const demoFit = fitMeals.filter((m) => KIDS.includes(m.kitchen?.id));
    // The rails only list dishes that can be ordered right now, so they are legitimately empty outside kitchen hours.
    const fitOpen = (await call('GET', `/kitchens/${KID('fit')}`)).json?.data?.isOpenNow === true;
    const fitCount = demoFit.filter((m) => m.kitchen.id === KID('fit')).length;
    expect(fitOpen ? fitCount > 0 : fitCount === 0, `Bhoj Fit rails ${fitOpen ? 'contain the fit-kitchen meals' : 'are empty while the fit kitchen is closed'} (${fitCount})`);
    expect(demoFit.every((m) => m.kitchen.id === KID('fit')), 'Bhoj Fit rails contain NO other demo kitchen meals');
    r = await call('GET', '/meals?limit=50&q=jalebi');
    expect((r.json?.data?.items ?? []).some((m) => m.kitchen?.id === KID('mithai')), '/meals?q=jalebi finds mithai jalebi');
    r = await call('GET', '/meals?limit=50&cuisine=beverages');
    expect((r.json?.data?.items ?? []).length >= 9, `/meals?cuisine=beverages -> ${(r.json?.data?.items ?? []).length}`);
    r = await call('GET', '/catalog/cuisines');
    expect((r.json?.data ?? []).some((c) => c.slug === 'beverages'), 'cuisine "beverages" listed');
    r = await call('GET', '/reels?limit=50');
    expect((r.json?.data?.items ?? []).some((x) => KIDS.includes(x.kitchen?.id)), `/reels includes demo reels (${(r.json?.data?.items ?? []).filter((x) => KIDS.includes(x.kitchen?.id)).length})`);
    r = await call('GET', '/stories?city=Jaipur');
    const groups = r.json?.data ?? [];
    expect(groups.filter((g) => KIDS.includes(g.kitchen?.id)).length === 5, `/stories has 5 demo kitchen groups`);
    r = await call('GET', '/home/feed');
    expect(KIDS.some((k) => r.text.includes(k)), '/home/feed contains demo kitchens');
    r = await call('POST', '/customer/cart/items', { mealId: MEAL, quantity: 1 });
    expect(r.status === 200 || r.status === 201, `POST /customer/cart/items {demo meal} -> ${r.status} (accepted)`);
    await call('DELETE', '/customer/cart');
    r = await call('POST', '/customer/subscriptions/quote', { kitchenId: KID('thali'), planId: PLAN });
    expect(r.status === 200 || r.status === 201, `POST /customer/subscriptions/quote {demo plan} -> ${r.status}`);
  }

  console.log(`\n${checks - failures}/${checks} checks passed`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
