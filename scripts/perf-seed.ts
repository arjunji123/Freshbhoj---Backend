/**
 * LOCAL-ONLY bulk loader that inflates a scratch database to a realistic scale so slow queries show up.
 *
 *   createdb freshbhoj_perf
 *   DATABASE_URL=postgresql://apple@localhost:5432/freshbhoj_perf?schema=public npx prisma migrate deploy
 *   DATABASE_URL=... npm run db:seed && DATABASE_URL=... npm run seed:demo
 *   DATABASE_URL=... npm run perf:seed            # ~300 kitchens, 6k meals, 3k reels, 2k stories, 50k reviews,
 *                                                 # 20k users, 100k orders (+items), notifications, ledger rows
 *
 * Refuses any non-localhost database and any name containing neon/vercel. Idempotent: skips when already inflated.
 * Rows are cloned from the demo seed (so every column is valid) with fresh ids / unique keys, via generate_series.
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';

const url = process.env.DATABASE_URL ?? '';
let host = '';
try { host = new URL(url).host; } catch { /* handled below */ }
if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) || /neon|vercel/i.test(url)) {
  console.error(`Refusing to run: DATABASE_URL host "${host}" is not localhost. perf-seed is local-only.`);
  process.exit(1);
}
const dbName = new URL(url).pathname.replace('/', '');
if (!/perf|test|scratch/.test(dbName)) {
  console.error(`Refusing to run: database "${dbName}" does not look like a scratch DB (name must contain perf/test/scratch).`);
  process.exit(1);
}

const prisma = new PrismaClient();
const N = {
  kitchens: Number(process.env.PERF_KITCHENS ?? 300),
  meals: Number(process.env.PERF_MEALS ?? 6000),
  reels: Number(process.env.PERF_REELS ?? 3000),
  stories: Number(process.env.PERF_STORIES ?? 2000),
  users: Number(process.env.PERF_USERS ?? 20000),
  orders: Number(process.env.PERF_ORDERS ?? 100000),
  reviews: Number(process.env.PERF_REVIEWS ?? 50000),
  notifs: Number(process.env.PERF_NOTIFS ?? 200000),
  ledger: Number(process.env.PERF_LEDGER ?? 100000),
};

async function cols(table: string): Promise<string[]> {
  const r = await prisma.$queryRawUnsafe<Array<{ column_name: string }>>(
    `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='${table}' ORDER BY ordinal_position`);
  return r.map((c) => c.column_name);
}

/** INSERT n cloned rows. `tpl` = template rows subquery; `over` = column -> SQL expr (may use g.i and tpl."col"). */
async function clone(table: string, n: number, tplWhere: string, over: Record<string, string>, extraJoin = '') {
  const cs = await cols(table);
  const sel = cs.map((c) => (over[c] !== undefined ? over[c] : `tpl."${c}"`)).join(', ');
  const sql = `INSERT INTO "${table}" (${cs.map((c) => `"${c}"`).join(', ')})
    SELECT ${sel} FROM generate_series(1, ${n}) AS g(i)
    JOIN (SELECT t.*, (row_number() OVER (ORDER BY t.id) - 1) AS rn, (count(*) OVER ()) AS cnt FROM "${table}" t ${tplWhere}) tpl
      ON tpl.rn = (g.i % tpl.cnt) ${extraJoin}`;
  const t0 = Date.now();
  await prisma.$executeRawUnsafe(sql);
  console.log(`  ${table}: +${n} (${Date.now() - t0}ms)`);
}

const rnd = (days: number) => `now() - (random() * ${days} * interval '1 day')`;

async function main() {
  console.log(`perf-seed on ${host}/${dbName}`);
  const has = async (table: string, prefix: string) =>
    Number((await prisma.$queryRawUnsafe<any[]>(`SELECT count(*)::int AS n FROM "${table}" WHERE id LIKE '${prefix}%'`))[0].n) > 0;
  if (await has('order_items', 'perf-oi-') && await has('wallet_transactions', 'perf-wt-') && !(await has('orders', 'perf-o-'))) { console.log('Already inflated. Drop and recreate the DB to redo.'); return; }

  if (!(await has('kitchens', 'perf-k-'))) {
  // users: mix of customers (clone demo customers)
  await clone('users', N.users, `WHERE t.role = 'USER'`, {
    id: `gen_random_uuid()::text`, phone: `'+919' || lpad((g.i)::text, 9, '0')`,
    email: `'perf' || g.i || '@example.test'`, "referralCode": `'PF' || upper(to_hex(g.i + 1000000))`,
    "referredById": 'NULL', "createdAt": rnd(200), "updatedAt": 'now()', "lastLoginAt": rnd(30), "fcmToken": 'NULL',
  });
  // kitchen accounts + kitchens
  await clone('kitchen_accounts', N.kitchens, `WHERE t.id IN (SELECT "accountId" FROM kitchens WHERE "accountId" IS NOT NULL)`, {
    id: `'perf-acc-' || g.i`, phone: `'+918' || lpad((g.i)::text, 9, '0')`, email: `'perfk' || g.i || '@example.test'`,
    "fcmToken": 'NULL', "createdAt": rnd(300), "updatedAt": 'now()',
  });
  }
  await prisma.$executeRawUnsafe(`CREATE TEMP TABLE pu AS SELECT id, row_number() OVER (ORDER BY id) - 1 AS rn FROM users WHERE email LIKE 'perf%'`);
  if (!(await has('kitchens', 'perf-k-'))) {
  await clone('kitchens', N.kitchens, `WHERE t."isDemo" = true`, {
    id: `'perf-k-' || g.i`, slug: `'perf-kitchen-' || g.i`, username: `'perfk' || g.i`, name: `tpl.name || ' #' || g.i`,
    "isDemo": 'false', status: `CASE WHEN g.i % 25 = 0 THEN 'PAUSED'::"KitchenStatus" ELSE 'ACTIVE'::"KitchenStatus" END`,
    "accountId": `'perf-acc-' || g.i`, "ownerId": `(SELECT id FROM pu WHERE rn = g.i % ${N.users})`,
    rating: `3 + random() * 2`, "ratingCount": `(random()*500)::int`, "followerCount": `(random()*2000)::int`,
    latitude: `tpl.latitude + (random()-0.5)*0.2`, longitude: `tpl.longitude + (random()-0.5)*0.2`,
    "createdAt": rnd(300), "updatedAt": 'now()', "gstin": 'NULL', "fssaiLicense": `lpad((10000000000000 + g.i)::text, 14, '0')`,
  });
  if (!(await has('kitchen_wallets', 'perf-kw-'))) await prisma.$executeRawUnsafe(`INSERT INTO kitchen_wallets (id, "kitchenId", "balanceRs", "createdAt", "updatedAt") SELECT 'perf-kw-' || id, id, 500, now(), now() FROM kitchens WHERE slug LIKE 'perf-%'`);
  }
  await prisma.$executeRawUnsafe(`CREATE TEMP TABLE pk AS SELECT id, row_number() OVER (ORDER BY id) - 1 AS rn FROM kitchens WHERE slug LIKE 'perf-%'`);
  const K = N.kitchens;
  if (!(await has('meals', 'perf-m-'))) {
  await clone('meals', N.meals, `WHERE true`, {
    id: `'perf-m-' || g.i`, "kitchenId": `(SELECT id FROM pk WHERE rn = g.i % ${K})`, name: `tpl.name || ' ' || g.i`,
    slug: `'perf-meal-' || g.i`, price: `(80 + (g.i % 40) * 10)`, "isAvailable": `(g.i % 15 <> 0)`, "isBestseller": `(g.i % 9 = 0)`,
    rating: `3 + random() * 2`, "ratingCount": `(random()*300)::int`, "orderCount": `(random()*1000)::int`,
    "createdAt": rnd(300), "updatedAt": 'now()',
  });
  // Re-pick templates only among original meals is not needed; perf meals cloned from originals + earlier clones is fine.
  }
  await prisma.$executeRawUnsafe(`CREATE TEMP TABLE pm AS SELECT id, "kitchenId", name, price, images, row_number() OVER (ORDER BY id) - 1 AS rn FROM meals WHERE slug LIKE 'perf-meal-%'`);
  for (const t of ['pu', 'pk', 'pm']) await prisma.$executeRawUnsafe(`CREATE INDEX ON ${t}(rn)`);
  await prisma.$executeRawUnsafe(`ANALYZE pu; ANALYZE pk; ANALYZE pm`).catch(() => undefined);
  const M = N.meals;
  if (!(await has('reels', 'perf-r-'))) {
  await clone('reels', N.reels, `WHERE true`, {
    id: `'perf-r-' || g.i`, "kitchenId": `(SELECT id FROM pk WHERE rn = g.i % ${K})`, "mealId": `(SELECT id FROM pm WHERE rn = (g.i % ${K}))`,
    status: `'PUBLISHED'::"ReelStatus"`, "isPaused": 'false', "isSponsored": `(g.i % 50 = 0)`, "viewCount": `(random()*50000)::int`,
    "likeCount": `(random()*3000)::int`, "publishedAt": rnd(120), "createdAt": rnd(120), "updatedAt": 'now()',
  });
  await clone('kitchen_stories', N.stories, `WHERE true`, {
    id: `'perf-s-' || g.i`, "kitchenId": `(SELECT id FROM pk WHERE rn = g.i % ${K})`, "mealId": 'NULL', "isActive": 'true',
    "expiresAt": `now() + (random() * interval '23 hours')`, "createdAt": `now() - (random() * interval '20 hours')`,
    "viewCount": `(random()*900)::int`,
  });
  }
  // orders
  if (!(await has('orders', 'perf-o-'))) {
  await clone('orders', N.orders, `WHERE t.status = 'DELIVERED'`, {
    id: `'perf-o-' || g.i`, "orderNumber": `'PF' || lpad(g.i::text, 9, '0')`, "invoiceNumber": `'PFINV' || lpad(g.i::text, 9, '0')`,
    "userId": `(SELECT id FROM pu WHERE rn = (g.i * 7) % ${N.users})`, "kitchenId": `(SELECT id FROM pk WHERE rn = g.i % ${K})`,
    "addressId": 'NULL', "deliveryPartnerId": 'NULL', "sourceStoryId": 'NULL', "sourceReelId": 'NULL', "couponCode": 'NULL',
    status: `CASE WHEN g.i % 40 = 1 THEN 'PLACED'::"OrderStatus" WHEN g.i % 40 = 2 THEN 'PREPARING'::"OrderStatus" WHEN g.i % 40 = 3 THEN 'CANCELLED'::"OrderStatus" WHEN g.i % 40 = 4 THEN 'ACCEPTED'::"OrderStatus" ELSE 'DELIVERED'::"OrderStatus" END`,
    "createdAt": rnd(150), "placedAt": 'NULL', "acceptedAt": 'NULL', "deliveredAt": 'NULL', "cancelledAt": 'NULL', "updatedAt": 'now()',
    "scheduledFor": 'NULL', "scheduledPromotedAt": 'NULL', "paymentRef": 'NULL',
  });
  await prisma.$executeRawUnsafe(`UPDATE orders SET "placedAt" = "createdAt", "acceptedAt" = "createdAt" + interval '3 min', "deliveredAt" = CASE WHEN status = 'DELIVERED' THEN "createdAt" + interval '45 min' END, "cancelledAt" = CASE WHEN status = 'CANCELLED' THEN "createdAt" + interval '5 min' END WHERE "orderNumber" LIKE 'PF%'`);
  }
  if (!(await has('order_items', 'perf-oi-'))) await clone('order_items', N.orders * 2, `WHERE true`, {
    id: `'perf-oi-' || g.i`, "orderId": `'perf-o-' || ((g.i + 1) / 2)`,
    "mealId": `(SELECT id FROM pm WHERE rn = (((g.i + 1) / 2) % ${K}) + ((g.i % 2) * ${K}))`,
    name: `(SELECT name FROM pm WHERE rn = (((g.i + 1) / 2) % ${K}) + ((g.i % 2) * ${K}))`,
    "imageUrl": `(SELECT images[1] FROM pm WHERE rn = (((g.i + 1) / 2) % ${K}) + ((g.i % 2) * ${K}))`,
    quantity: `1 + g.i % 3`, "unitPrice": '150', "lineTotal": `(150 * (1 + g.i % 3))`, "specialInstructions": 'NULL',
  });
  if (!(await has('reviews', 'perf-rv-'))) await clone('reviews', N.reviews, `WHERE true`, {
    id: `'perf-rv-' || g.i`, "userId": `(SELECT "userId" FROM orders WHERE id = 'perf-o-' || g.i)`,
    "kitchenId": `(SELECT "kitchenId" FROM orders WHERE id = 'perf-o-' || g.i)`,
    "mealId": `(SELECT id FROM pm WHERE rn = g.i % ${K})`, "orderId": `'perf-o-' || g.i`, rating: `1 + (g.i * 7) % 5`,
    "isHidden": 'false', "hiddenAt": 'NULL', "hiddenReason": 'NULL', "replyText": `CASE WHEN g.i % 5 = 0 THEN 'Thank you!' END`,
    "replyAt": 'NULL', "replyUpdatedAt": 'NULL', "likeCount": `(g.i % 7)`, "createdAt": rnd(150), "updatedAt": 'now()', photos: `'{}'::text[]`,
  });
  // notifications (customer + kitchen) and ledgers
  if (!(await has('customer_notifications', 'perf-cn-'))) await prisma.$executeRawUnsafe(`INSERT INTO customer_notifications (id, "userId", title, body, "createdAt")
    SELECT 'perf-cn-' || g.i, (SELECT id FROM pu WHERE rn = g.i % ${N.users}), 'Your order is on the way', 'Order update #' || g.i, ${rnd(120)} FROM generate_series(1, ${N.notifs}) g(i)`);
  console.log(`  customer_notifications: +${N.notifs}`);
  if (!(await has('notifications', 'perf-n-'))) await prisma.$executeRawUnsafe(`INSERT INTO notifications (id, "accountId", category, title, body, "isRead", "createdAt")
    SELECT 'perf-n-' || g.i, 'perf-acc-' || (1 + g.i % ${K}), 'ORDER', 'New order', 'Order #' || g.i, (g.i % 3 = 0), ${rnd(120)} FROM generate_series(1, ${Math.round(N.notifs / 2)}) g(i)`).catch((e) => console.log('  notifications skipped:', String(e.message).split('\n').pop()));
  if (!(await has('coin_transactions', 'perf-ct-'))) await prisma.$executeRawUnsafe(`INSERT INTO coin_transactions (id, "userId", amount, reason, "createdAt")
    SELECT 'perf-ct-' || g.i, (SELECT id FROM pu WHERE rn = g.i % ${N.users}), 10, 'REFERRAL_REFERRER_BONUS', ${rnd(150)} FROM generate_series(1, ${N.ledger}) g(i)`)
    .catch((e) => console.log('  coin_transactions skipped:', String(e.message).split('\n').pop()));
  if (!(await has('wallet_transactions', 'perf-wt-'))) await prisma.$executeRawUnsafe(`INSERT INTO wallet_transactions (id, "walletId", type, reason, "amountRs", description, "createdAt")
    SELECT 'perf-wt-' || g.i, 'perf-kw-perf-k-' || (1 + g.i % ${K}), 'CREDIT', 'TOPUP', 120, 'Order earning', ${rnd(150)} FROM generate_series(1, ${N.ledger}) g(i)`)
    .catch((e) => console.log('  wallet_transactions skipped:', String(e.message).split('\n').pop()));
  // order lifecycle events (3 per order) + kitchen chat messages (1 per 4 orders)
  if (!(await has('order_status_events', 'perf-oe-'))) {
    await prisma.$executeRawUnsafe(`INSERT INTO order_status_events (id, "orderId", status, "createdAt")
      SELECT 'perf-oe-' || o.id || s.n, o.id, (ARRAY['PLACED','ACCEPTED','DELIVERED'])[s.n]::"OrderStatus", o."createdAt" + (s.n * interval '10 min')
      FROM orders o, generate_series(1,3) s(n) WHERE o."orderNumber" LIKE 'PF%'`);
    await prisma.$executeRawUnsafe(`INSERT INTO order_messages (id, "orderId", sender, body, "isRead", "createdAt")
      SELECT 'perf-om-' || o.id, o.id, 'KITCHEN', 'Your order is being prepared', false, o."createdAt" + interval '5 min'
      FROM orders o WHERE o."orderNumber" LIKE 'PF%' AND right(o."orderNumber", 1) IN ('1','5','9')`);
    console.log('  order_status_events / order_messages added');
  }
  // Real UUID ids for everything addressed by URL (ParseUUIDPipe). FK columns without an index make the ON UPDATE
  // CASCADE crawl, so index them temporarily.
  if (await has('kitchens', 'perf-k-') || await has('orders', 'perf-o-')) {
    console.log('  converting ids to UUIDs ...');
    const tmp = [['order_items', 'mealId'], ['reviews', 'mealId'], ['reviews', 'orderId'], ['reels', 'mealId'], ['kitchen_stories', 'mealId'], ['orders', 'sourceReelId']];
    for (const [t, c] of tmp) await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "tmp_${t}_${c}" ON "${t}"("${c}")`);
    for (const [t, p] of [['kitchens', 'perf-k-'], ['meals', 'perf-m-'], ['reels', 'perf-r-'], ['kitchen_stories', 'perf-s-'], ['orders', 'perf-o-']])
      await prisma.$executeRawUnsafe(`UPDATE "${t}" SET id = md5(id)::uuid::text WHERE id LIKE '${p}%'`);
    for (const [t, c] of tmp) await prisma.$executeRawUnsafe(`DROP INDEX IF EXISTS "tmp_${t}_${c}"`);
  }
  await prisma.$executeRawUnsafe(`ANALYZE`);
  console.log('done');
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
