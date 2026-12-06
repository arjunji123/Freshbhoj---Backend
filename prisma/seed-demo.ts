/**
 * Curated DEMO dataset: 5 kitchens (isDemo = true) with meals, reels, stories, reviews,
 * subscription plans, customisations and a few delivered historical orders.
 *
 *   npm run seed:demo                       # seed / refresh (idempotent, upserts by deterministic ids)
 *   npm run seed:demo -- --init-manifest    # write a PLACEHOLDER prisma/seed-demo-assets.json (if absent)
 *   npm run seed:demo:clear                 # remove ONLY demo data (see seed-demo-clear.ts)
 *
 * Demo kitchens are invisible to customers unless the backend runs with SHOW_DEMO_DATA=true.
 * All media URLs come from prisma/seed-demo-assets.json; a missing URL aborts the run.
 *
 * Safety: a non-local DATABASE_URL requires --yes-remote; a placeholder manifest on a
 * non-local DB additionally requires --allow-placeholder.
 */
import 'dotenv/config';
import * as fs from 'fs';
import * as path from 'path';
import {
  DeliverySlotType, DocumentStatus, KitchenAccountStatus, KitchenDocumentType, KitchenOnboardingStep,
  KitchenStatus, MediaType, OrderStatus, PaymentMethod, PaymentStatus, PrismaClient, ReelStatus,
  UserRole, UserStatus,
} from '@prisma/client';
import { CUSTOMERS, DEMO_CUISINES, DEMO_KITCHENS, EVERY_DAY_LIST, KitchenDef, MealDef, demoAccountId, demoCustomerId, demoOwnerId, demoUuid } from './seed-demo-data';

const prisma = new PrismaClient();
const MANIFEST_PATH = path.join(__dirname, 'seed-demo-assets.json');
const DAY_MS = 24 * 60 * 60 * 1000;
const args = new Set(process.argv.slice(2));

// ─────────────────────────────────────────────────────────────────────────────
// Safety + manifest
// ─────────────────────────────────────────────────────────────────────────────

export function dbHost(): string {
  try {
    return new URL(process.env.DATABASE_URL ?? '').host;
  } catch {
    return '(unparseable DATABASE_URL)';
  }
}
export function isLocalDb(): boolean {
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(dbHost());
}

interface StoryAsset { url: string; thumbnail?: string; type?: 'IMAGE' | 'VIDEO' }
interface KitchenAssets {
  logo: string;
  cover: string;
  meals: Record<string, string[] | { name?: string; urls: string[] }>;
  reels: Array<{ video: string; thumbnail: string }>;
  stories: Array<string | StoryAsset>;
}
interface Manifest { _placeholder?: boolean; kitchens: Record<string, KitchenAssets> }

const SAMPLE_VIDEOS = [
  'https://storage.googleapis.com/gtv-videos-bucket/sample/ForBiggerBlazes.mp4',
  'https://storage.googleapis.com/gtv-videos-bucket/sample/ForBiggerEscapes.mp4',
  'https://storage.googleapis.com/gtv-videos-bucket/sample/ForBiggerFun.mp4',
  'https://storage.googleapis.com/gtv-videos-bucket/sample/ForBiggerJoyrides.mp4',
];

function buildPlaceholderManifest(): Manifest {
  const pic = (seed: string, w: number, h: number) => `https://picsum.photos/seed/${seed}/${w}/${h}`;
  const kitchens: Record<string, KitchenAssets> = {};
  DEMO_KITCHENS.forEach((k, ki) => {
    kitchens[k.key] = {
      logo: pic(`demo-${k.key}-logo`, 400, 400),
      cover: pic(`demo-${k.key}-cover`, 1200, 600),
      meals: Object.fromEntries(k.meals.map((m) => [m.k, [pic(`demo-${k.key}-${m.k}-1`, 800, 600), pic(`demo-${k.key}-${m.k}-2`, 800, 600)]])),
      reels: k.reels.map((r, ri) => ({
        video: SAMPLE_VIDEOS[(ki + ri) % SAMPLE_VIDEOS.length],
        thumbnail: pic(`demo-${k.key}-reel-${r.k}`, 540, 960),
      })),
      stories: k.stories.map((s) => ({ url: pic(`demo-${k.key}-story-${s.k}`, 540, 960), type: 'IMAGE' as const })),
    };
  });
  return { _placeholder: true, kitchens };
}

function fail(msg: string): never {
  console.error(`\nSEED-DEMO FAILED: ${msg}\n`);
  process.exit(1);
}

function loadManifest(): Manifest {
  if (!fs.existsSync(MANIFEST_PATH)) fail(`${MANIFEST_PATH} not found. Run: npm run seed:demo -- --init-manifest`);
  try {
    return JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as Manifest;
  } catch (e) {
    return fail(`manifest is not valid JSON: ${(e as Error).message}`);
  }
}

function needUrl(value: unknown, where: string): string {
  if (typeof value !== 'string' || !/^https?:\/\/\S+$/.test(value)) fail(`manifest is missing a valid http(s) URL at ${where} (got ${JSON.stringify(value)})`);
  return value as string;
}

function resolveAssets(manifest: Manifest, k: KitchenDef) {
  const a = manifest.kitchens?.[k.key];
  if (!a) fail(`manifest has no entry for kitchen "${k.key}"`);
  const meals: Record<string, string[]> = {};
  for (const m of k.meals) {
    const entry = a.meals?.[m.k] as unknown;
    const urls = Array.isArray(entry) ? entry : (entry as { urls?: string[] } | undefined)?.urls;
    if (!Array.isArray(urls) || urls.length === 0) fail(`manifest kitchens.${k.key}.meals.${m.k} must be a non-empty array of URLs`);
    meals[m.k] = urls.map((u, i) => needUrl(u, `kitchens.${k.key}.meals.${m.k}[${i}]`));
  }
  if (!Array.isArray(a.reels) || a.reels.length < k.reels.length) fail(`manifest kitchens.${k.key}.reels needs ${k.reels.length} entries`);
  if (!Array.isArray(a.stories) || a.stories.length < k.stories.length) fail(`manifest kitchens.${k.key}.stories needs ${k.stories.length} entries`);
  return {
    logo: needUrl(a.logo, `kitchens.${k.key}.logo`),
    cover: needUrl(a.cover, `kitchens.${k.key}.cover`),
    meals,
    reels: k.reels.map((_, i) => ({
      video: needUrl(a.reels[i]?.video, `kitchens.${k.key}.reels[${i}].video`),
      thumbnail: needUrl(a.reels[i]?.thumbnail, `kitchens.${k.key}.reels[${i}].thumbnail`),
    })),
    stories: k.stories.map((_, i) => {
      const s = a.stories[i];
      const obj: StoryAsset = typeof s === 'string' ? { url: s } : s;
      const url = needUrl(obj?.url, `kitchens.${k.key}.stories[${i}].url`);
      const type = obj.type ?? (/\.(mp4|mov|webm)(\?|$)/i.test(url) || /\/video\/upload\//.test(url) ? 'VIDEO' : 'IMAGE');
      return { url, thumbnail: obj.thumbnail ?? null, type: type as 'IMAGE' | 'VIDEO' };
    }),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

const id = {
  kitchen: (k: string) => demoUuid(`k:${k}`),
  account: demoAccountId,
  owner: demoOwnerId,
  meal: (k: string, m: string) => demoUuid(`m:${k}:${m}`),
  customer: demoCustomerId,
};
const customerPhone = (i: number) => `+9100000${String(10001 + i)}`; // never a valid Indian mobile, so never a real person
const daysAgo = (n: number, hour = 13) => new Date(Date.now() - n * DAY_MS + (hour - 12) * 3600_000);
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const round1 = (n: number) => Math.round(n * 10) / 10;

function partnerPhones(): string[] | null {
  const raw = process.env.DEMO_PARTNER_PHONES;
  if (!raw) return null;
  const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
  if (list.length !== DEMO_KITCHENS.length) fail(`DEMO_PARTNER_PHONES must list exactly ${DEMO_KITCHENS.length} comma-separated numbers`);
  return list;
}

function addressSnapshot(i: number) {
  const c = CUSTOMERS[i];
  return {
    label: 'HOME', receiverName: c.name, receiverPhone: customerPhone(i),
    line1: `${10 + i * 7}, ${c.locality}`, line2: null, landmark: null, locality: c.locality,
    city: 'Jaipur', state: 'Rajasthan', pincode: c.pincode, latitude: null, longitude: null,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Seed
// ─────────────────────────────────────────────────────────────────────────────

/** Reference rows the demo meals point at. Created only if missing (never overwritten), so a freshly wiped DB works. */
const BASE_CATEGORIES = [
  { slug: 'breakfast', name: 'Breakfast', slot: 'BREAKFAST', sortOrder: 1 },
  { slug: 'lunch', name: 'Lunch', slot: 'LUNCH', sortOrder: 2 },
  { slug: 'dinner', name: 'Dinner', slot: 'DINNER', sortOrder: 3 },
  { slug: 'healthy-snacks', name: 'Healthy Snacks', slot: 'SNACKS', sortOrder: 4 },
] as const;
const BASE_CUISINES = [
  { slug: 'thali', name: 'Thali', sortOrder: 1 }, { slug: 'curry', name: 'Curry', sortOrder: 2 },
  { slug: 'continental', name: 'Continental Bowls', sortOrder: 4 }, { slug: 'south-indian', name: 'South Indian', sortOrder: 5 },
  { slug: 'biryani', name: 'Biryani', sortOrder: 6 }, { slug: 'snacks', name: 'Snacks', sortOrder: 7 }, { slug: 'desserts', name: 'Desserts', sortOrder: 8 },
];

async function seedReference(allKitchens: KitchenDef[]) {
  for (const c of BASE_CATEGORIES) await prisma.mealCategory.upsert({ where: { slug: c.slug }, update: {}, create: { ...c, isActive: true } });
  for (const c of BASE_CUISINES) await prisma.cuisine.upsert({ where: { slug: c.slug }, update: {}, create: { ...c, isActive: true } });
  for (const c of DEMO_CUISINES) {
    await prisma.cuisine.upsert({ where: { slug: c.slug }, update: {}, create: { ...c, isActive: true } });
  }
  for (const k of allKitchens) {
    await prisma.serviceableArea.upsert({
      where: { city_locality: { city: 'Jaipur', locality: k.locality } },
      update: {},
      create: { city: 'Jaipur', state: 'Rajasthan', locality: k.locality, pincode: k.pincode, latitude: k.lat, longitude: k.lng, isActive: true },
    });
  }
}

async function seedCustomers() {
  for (let i = 0; i < CUSTOMERS.length; i++) {
    const c = CUSTOMERS[i];
    await prisma.user.upsert({
      where: { id: id.customer(i) },
      update: { fullName: c.name, city: 'Jaipur', status: UserStatus.ACTIVE },
      create: {
        id: id.customer(i), phone: customerPhone(i), fullName: c.name, role: UserRole.USER, status: UserStatus.ACTIVE,
        isPhoneVerified: true, city: 'Jaipur', state: 'Rajasthan', pincode: c.pincode,
        createdAt: daysAgo(120 - i * 3),
      },
    });
  }
}

async function seedKitchen(k: KitchenDef, idx: number, assets: ReturnType<typeof resolveAssets>, phones: string[] | null) {
  const kid = id.kitchen(k.key);
  const partnerPhone = phones?.[idx] ?? k.partnerPhone;
  const stats: Record<string, number> = {};

  // Owner (customer-side User record, role VENDOR) + partner account (the OTP login).
  const owner = await prisma.user.upsert({
    where: { id: id.owner(k.key) },
    update: { fullName: k.owner.name },
    create: {
      id: id.owner(k.key), phone: k.ownerUserPhone, fullName: k.owner.name, email: k.owner.email, role: UserRole.VENDOR,
      status: UserStatus.ACTIVE, isPhoneVerified: true, city: 'Jaipur', state: 'Rajasthan', pincode: k.pincode,
    },
  });

  const clash = await prisma.kitchenAccount.findFirst({ where: { phone: partnerPhone, NOT: { id: id.account(k.key) } }, select: { id: true } });
  if (clash) fail(`partner phone ${partnerPhone} already belongs to a real kitchen account (${clash.id}). Set DEMO_PARTNER_PHONES.`);
  const account = await prisma.kitchenAccount.upsert({
    where: { id: id.account(k.key) },
    update: { ownerName: k.owner.name, status: KitchenAccountStatus.ACTIVE, onboardingStep: KitchenOnboardingStep.COMPLETED, phone: partnerPhone },
    create: {
      id: id.account(k.key), phone: partnerPhone, email: k.owner.email.replace('.demo@', '.partner.demo@'), ownerName: k.owner.name,
      isPhoneVerified: true, status: KitchenAccountStatus.ACTIVE, onboardingStep: KitchenOnboardingStep.COMPLETED,
      submittedAt: daysAgo(150), approvedAt: daysAgo(145),
    },
  });

  const kData = {
    slug: k.slug, username: k.username, name: k.name, tagline: k.tagline, description: k.description,
    logoUrl: assets.logo, coverImage: assets.cover, isVerified: true, status: KitchenStatus.ACTIVE, isDemo: true,
    fssaiLicense: k.fssai, hygieneScore: k.hygiene, followerCount: k.followers,
    addressLine: k.addressLine, locality: k.locality, city: 'Jaipur', state: 'Rajasthan', pincode: k.pincode,
    latitude: k.lat, longitude: k.lng, serviceRadiusKm: k.radiusKm, kitchenType: k.type, specialities: k.specialities,
    capacity: 40, prepTimeMins: k.prep, opensAt: k.opens, closesAt: k.closes, isAcceptingOrders: true, contactPhone: k.contact,
    ownerId: owner.id, accountId: account.id,
  };
  await prisma.kitchen.upsert({ where: { id: kid }, update: kData, create: { id: kid, ...kData, createdAt: daysAgo(140) } });

  // Documents + bank: behave like an approved kitchen.
  const docs: Array<[KitchenDocumentType, string | null]> = [
    [KitchenDocumentType.FSSAI, k.fssai], [KitchenDocumentType.PAN, null], [KitchenDocumentType.AADHAAR, null],
    [KitchenDocumentType.BANK_PROOF, null], [KitchenDocumentType.KITCHEN_PHOTOS, null],
  ];
  for (const [type, number] of docs) {
    await prisma.kitchenDocument.upsert({
      where: { accountId_type: { accountId: account.id, type } },
      update: { number, fileUrl: assets.cover, status: DocumentStatus.VERIFIED },
      create: { accountId: account.id, type, number, fileUrl: assets.cover, status: DocumentStatus.VERIFIED },
    });
  }
  await prisma.kitchenBankAccount.upsert({
    where: { accountId: account.id },
    update: {},
    create: {
      accountId: account.id, accountHolderName: k.bank.holder, accountNumberLast4: k.bank.last4,
      ifsc: k.bank.ifsc, bankName: k.bank.bank, upiId: k.bank.upi, isVerified: true,
    },
  });
  await prisma.kitchenWallet.upsert({ where: { kitchenId: kid }, update: {}, create: { kitchenId: kid, balanceRs: 0 } });

  // Weekly schedule matching the legacy window so "open now" behaves predictably.
  for (const day of EVERY_DAY_LIST) {
    await prisma.kitchenOperatingHours.upsert({
      where: { kitchenId_dayOfWeek: { kitchenId: kid, dayOfWeek: day } },
      update: { isClosed: false, session1Start: k.opens, session1End: k.closes, session2Start: null, session2End: null },
      create: { kitchenId: kid, dayOfWeek: day, isClosed: false, session1Start: k.opens, session1End: k.closes },
    });
  }

  // Gallery from meal photos.
  const gallery = k.meals.slice(0, 4).map((m, i) => ({ id: demoUuid(`media:${k.key}:${i}`), url: assets.meals[m.k][0], caption: m.n, i }));
  for (const g of gallery) {
    await prisma.kitchenMedia.upsert({
      where: { id: g.id },
      update: { url: g.url, caption: g.caption, sortOrder: g.i },
      create: { id: g.id, kitchenId: kid, type: MediaType.IMAGE, url: g.url, caption: g.caption, sortOrder: g.i },
    });
  }

  const categories = new Map((await prisma.mealCategory.findMany({ select: { id: true, slug: true } })).map((c) => [c.slug, c.id]));
  const cuisines = new Map((await prisma.cuisine.findMany({ select: { id: true, slug: true } })).map((c) => [c.slug, c.id]));

  // Meals + customisations.
  for (const m of k.meals) {
    const mid = id.meal(k.key, m.k);
    const cuisineId = cuisines.get(m.cu);
    if (!cuisineId) fail(`cuisine "${m.cu}" missing (run the base seed: npm run db:seed)`);
    if (m.c && !categories.get(m.c)) fail(`meal category "${m.c}" missing (run the base seed: npm run db:seed)`);
    const data = {
      kitchenId: kid, categoryId: m.c ? categories.get(m.c)! : null, cuisineId, name: m.n, slug: slugify(m.n), description: m.d,
      images: assets.meals[m.k], price: m.p, mrp: m.mrp, isAvailable: true, isBestseller: !!m.best, foodType: m.f,
      isJainAvailable: !!m.jain, slots: m.s, goalTags: m.g ?? [],
      calories: m.nut[0], proteinG: m.nut[1], carbsG: m.nut[2], fatG: m.nut[3], fiberG: m.nut[4],
      servingSize: m.sv, ingredients: m.ing, allergens: m.al, prepTimeMins: m.prep ?? k.prep, orderCount: m.oc,
    };
    await prisma.meal.upsert({ where: { id: mid }, update: data, create: { id: mid, ...data, createdAt: daysAgo(130) } });
    for (const [gi, g] of (m.x ?? []).entries()) {
      const gid = demoUuid(`cg:${k.key}:${m.k}:${gi}`);
      const gdata = { mealId: mid, name: g.name, isRequired: !!g.required, minSelect: g.min ?? (g.required ? 1 : 0), maxSelect: g.max ?? g.opts.length, sortOrder: gi };
      await prisma.mealCustomizationGroup.upsert({ where: { id: gid }, update: gdata, create: { id: gid, ...gdata } });
      for (const [oi, o] of g.opts.entries()) {
        const odata = { groupId: gid, name: o[0], priceDelta: o[1], isDefault: !!o[2], isAvailable: true, sortOrder: oi };
        await prisma.mealCustomizationOption.upsert({ where: { id: demoUuid(`opt:${k.key}:${m.k}:${gi}:${oi}`) }, update: odata, create: { id: demoUuid(`opt:${k.key}:${m.k}:${gi}:${oi}`), ...odata } });
      }
    }
  }
  stats.meals = k.meals.length;

  // Reels.
  for (const [i, r] of k.reels.entries()) {
    const rid = demoUuid(`reel:${k.key}:${r.k}`);
    const data = {
      kitchenId: kid, mealId: r.meal ? id.meal(k.key, r.meal) : null, videoUrl: assets.reels[i].video, thumbnailUrl: assets.reels[i].thumbnail,
      caption: r.caption, hashtags: r.tags, durationSec: r.dur, status: ReelStatus.PUBLISHED, isPaused: false,
      viewCount: r.views, likeCount: r.likes, shareCount: r.shares, commentCount: 0, publishedAt: daysAgo(r.daysAgo, 11),
    };
    await prisma.reel.upsert({ where: { id: rid }, update: data, create: { id: rid, ...data } });
  }
  stats.reels = k.reels.length;

  // Stories: expiry pushed 30 days out and refreshed on every re-run, so they stay "active".
  for (const [i, s] of k.stories.entries()) {
    const sid = demoUuid(`story:${k.key}:${s.k}`);
    const a = assets.stories[i];
    const data = {
      kitchenId: kid, mediaType: a.type === 'VIDEO' ? MediaType.VIDEO : MediaType.IMAGE, mediaUrl: a.url, thumbnailUrl: a.thumbnail,
      caption: s.caption, mealId: s.meal ? id.meal(k.key, s.meal) : null, city: 'Jaipur', durationSec: s.dur,
      viewCount: s.views, likeCount: s.likes, isActive: true, expiresAt: new Date(Date.now() + 30 * DAY_MS),
    };
    await prisma.kitchenStory.upsert({ where: { id: sid }, update: data, create: { id: sid, ...data, createdAt: new Date(Date.now() - s.hoursAgo * 3600_000) } });
  }
  stats.stories = k.stories.length;

  // Subscription plans.
  for (const p of k.plans) {
    const pid = demoUuid(`plan:${k.key}:${p.k}`);
    const data = {
      kitchenId: kid, name: p.name, billingCycle: p.cycle, deliveryDays: p.days, mealsPerDay: p.perDay, priceRs: p.price,
      originalPriceRs: p.orig, dietOptions: p.diets, jainAvailable: !!p.jain, slotOptions: p.slots, includesDescription: p.incl,
      isPopular: !!p.popular, isActive: true,
    };
    await prisma.subscriptionPlan.upsert({ where: { id: pid }, update: data, create: { id: pid, ...data } });
  }
  stats.plans = k.plans.length;

  // Delivered historical orders (one per verified review) + reviews.
  const mealByKey = new Map<string, MealDef>(k.meals.map((m) => [m.k, m]));
  let orders = 0;
  for (const [ri, r] of k.reviews.entries()) {
    let orderId: string | null = null;
    if (r.o && r.m) {
      const meal = mealByKey.get(r.m)!;
      orderId = demoUuid(`order:${k.key}:${ri + 1}`);
      const itemsTotal = meal.p * r.o;
      const deliveryFee = itemsTotal >= 499 ? 0 : 45;
      const taxes = Math.round(itemsTotal * 0.05);
      const placed = daysAgo(r.d + 0, 12);
      const delivered = new Date(placed.getTime() + 38 * 60_000);
      const exists = await prisma.order.findUnique({ where: { id: orderId }, select: { id: true } });
      if (!exists) {
        await prisma.order.create({
          data: {
            id: orderId, orderNumber: `FB-D${idx + 1}${String(ri + 1).padStart(2, '0')}`, userId: id.customer(r.c), kitchenId: kid,
            addressSnapshot: addressSnapshot(r.c), status: OrderStatus.DELIVERED, itemsTotal, deliveryFee, taxes, discount: 0,
            totalAmount: itemsTotal + deliveryFee + taxes, paymentMethod: PaymentMethod.COD, paymentStatus: PaymentStatus.PAID,
            slotType: DeliverySlotType.NOW, etaMinutes: 35, placedAt: placed, acceptedAt: new Date(placed.getTime() + 3 * 60_000),
            deliveredAt: delivered, createdAt: placed,
            items: { create: [{ mealId: id.meal(k.key, meal.k), name: meal.n, imageUrl: assets.meals[meal.k][0], unitPrice: meal.p, quantity: r.o, lineTotal: itemsTotal, customizations: [] }] },
            events: {
              create: [
                { status: OrderStatus.PLACED, createdAt: placed },
                { status: OrderStatus.ACCEPTED, createdAt: new Date(placed.getTime() + 3 * 60_000) },
                { status: OrderStatus.PREPARING, createdAt: new Date(placed.getTime() + 5 * 60_000) },
                { status: OrderStatus.OUT_FOR_DELIVERY, createdAt: new Date(placed.getTime() + 22 * 60_000) },
                { status: OrderStatus.DELIVERED, createdAt: delivered },
              ],
            },
          },
        });
      }
      orders++;
    }
    const rid = demoUuid(`review:${k.key}:${ri + 1}`);
    const rdata = {
      userId: id.customer(r.c), kitchenId: kid, mealId: r.m ? id.meal(k.key, r.m) : null, orderId, rating: r.r, comment: r.t,
      tags: r.tags ?? [], isVerified: !!orderId, likeCount: (r.r * 3 + ri) % 9, isHidden: false,
    };
    await prisma.review.upsert({ where: { id: rid }, update: rdata, create: { id: rid, ...rdata, createdAt: daysAgo(r.d, 15) } });
  }
  stats.orders = orders;
  stats.reviews = k.reviews.length;

  // Aggregates, computed the same way ReviewsService.recalculateRatings does.
  const agg = await prisma.review.aggregate({ where: { kitchenId: kid, isHidden: false }, _avg: { rating: true }, _count: { _all: true } });
  await prisma.kitchen.update({ where: { id: kid }, data: { rating: round1(agg._avg.rating ?? 0), ratingCount: agg._count._all } });
  for (const m of k.meals) {
    const a = await prisma.review.aggregate({ where: { mealId: id.meal(k.key, m.k), isHidden: false }, _avg: { rating: true }, _count: { _all: true } });
    await prisma.meal.update({ where: { id: id.meal(k.key, m.k) }, data: { rating: round1(a._avg.rating ?? 0), ratingCount: a._count._all } });
  }
  return stats;
}

async function main() {
  console.log(`Target DB host: ${dbHost()}  (${isLocalDb() ? 'local' : 'REMOTE'})`);

  if (args.has('--init-manifest')) {
    if (fs.existsSync(MANIFEST_PATH) && !args.has('--force')) fail(`${MANIFEST_PATH} already exists (use --force to overwrite)`);
    fs.writeFileSync(MANIFEST_PATH, JSON.stringify(buildPlaceholderManifest(), null, 2) + '\n');
    console.log(`Wrote placeholder manifest: ${MANIFEST_PATH}`);
    return;
  }

  if (!isLocalDb() && !args.has('--yes-remote')) fail('DATABASE_URL is not local. Re-run with --yes-remote to seed a remote database.');
  const manifest = loadManifest();
  if (manifest._placeholder && !isLocalDb() && !args.has('--allow-placeholder')) {
    fail('manifest is a PLACEHOLDER (_placeholder: true). Replace prisma/seed-demo-assets.json with real media, or pass --allow-placeholder.');
  }
  if (manifest._placeholder) console.warn('WARNING: using PLACEHOLDER media from prisma/seed-demo-assets.json');

  const assets = DEMO_KITCHENS.map((k) => resolveAssets(manifest, k)); // validates everything before writing
  const phones = partnerPhones();

  await seedReference(DEMO_KITCHENS);
  await seedCustomers();
  for (const [i, k] of DEMO_KITCHENS.entries()) {
    const s = await seedKitchen(k, i, assets[i], phones);
    console.log(`  ${k.name.padEnd(28)} meals=${s.meals} reels=${s.reels} stories=${s.stories} plans=${s.plans} reviews=${s.reviews} orders=${s.orders}`);
  }
  console.log(`Done. ${DEMO_KITCHENS.length} demo kitchens, ${CUSTOMERS.length} demo customers. Visible to customers only when SHOW_DEMO_DATA=true.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
