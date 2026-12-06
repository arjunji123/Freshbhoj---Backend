import { Prisma } from '@prisma/client';

/**
 * Demo-data visibility. Curated demo kitchens (Kitchen.isDemo = true, created by
 * prisma/seed-demo.ts) are shown to customers ONLY when env SHOW_DEMO_DATA=true
 * (also exposed as config `app.showDemoData`). Everything under a demo kitchen
 * (meals, reels, stories, reviews, plans...) is demo by virtue of its kitchen.
 *
 * Read per call (not cached) so tests / ops can flip it without a code change.
 * Admin and kitchen-partner portals deliberately do NOT use these helpers.
 */
export function isDemoVisible(): boolean {
  return process.env.SHOW_DEMO_DATA === 'true';
}

/** Extra Kitchen filter fragment: `{}` when demo is visible, `{ isDemo: false }` otherwise. */
export function demoKitchenWhere(): Prisma.KitchenWhereInput {
  return isDemoVisible() ? {} : { isDemo: false };
}

/**
 * The canonical "a customer may see/order from this kitchen" filter:
 * ACTIVE and (demo only when the flag is on). Use it wherever a Kitchen is
 * filtered directly (`prisma.kitchen.findMany({ where })`) or via a relation
 * (`{ kitchen: activeKitchenWhere() }`).
 */
export function activeKitchenWhere(): Prisma.KitchenWhereInput {
  return { status: 'ACTIVE', ...demoKitchenWhere() };
}

/** In-memory twin of `activeKitchenWhere()` for rows already loaded (select `status` and `isDemo`). */
export function isKitchenCustomerVisible(k: { status: string; isDemo: boolean }): boolean {
  return k.status === 'ACTIVE' && (isDemoVisible() || !k.isDemo);
}

/** Cuisines created only by the demo seed. Hidden from the public cuisine list while demo data is off. */
export const DEMO_ONLY_CUISINE_SLUGS = ['beverages'];
