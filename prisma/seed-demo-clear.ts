/**
 * Removes ONLY demo data (Kitchen.isDemo = true and everything hanging off it), plus the demo
 * owner/customer users created by seed-demo.ts (deterministic ids, see demoUserIds()). Real data is untouched.
 *
 *   npm run seed:demo:clear                 # dry run: prints what would be deleted
 *   npm run seed:demo:clear -- --yes        # actually delete
 *   (non-local DB additionally needs --yes-remote)
 *
 * Refuses to delete orders/subscriptions placed by non-demo users at demo kitchens (possible only
 * if SHOW_DEMO_DATA was on at some point) unless --force is given.
 *
 * FK order: Order.kitchen is ON DELETE RESTRICT, so demo orders go first (items/events/messages
 * cascade, reviews.orderId is SET NULL). Everything else cascades from the kitchen / user / account.
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { DEMO_CUISINES, demoUserIds as allDemoUserIds } from './seed-demo-data';

const prisma = new PrismaClient();
const args = new Set(process.argv.slice(2));

function dbHost(): string {
  try {
    return new URL(process.env.DATABASE_URL ?? '').host;
  } catch {
    return '(unparseable DATABASE_URL)';
  }
}
const isLocal = () => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(dbHost());

async function main() {
  console.log(`Target DB host: ${dbHost()}  (${isLocal() ? 'local' : 'REMOTE'})`);
  if (!isLocal() && !args.has('--yes-remote')) {
    console.error('DATABASE_URL is not local. Re-run with --yes-remote to clear a remote database.');
    process.exit(1);
  }

  const kitchens = await prisma.kitchen.findMany({ where: { isDemo: true }, select: { id: true, name: true, accountId: true, ownerId: true } });
  const kitchenIds = kitchens.map((k) => k.id);
  const accountIds = kitchens.map((k) => k.accountId).filter((x): x is string => !!x);
  const demoUserIds = (await prisma.user.findMany({ where: { id: { in: allDemoUserIds() } }, select: { id: true } })).map((u) => u.id);

  const realOrders = await prisma.order.count({ where: { kitchenId: { in: kitchenIds }, userId: { notIn: demoUserIds } } });
  const realSubs = await prisma.subscription.count({ where: { kitchenId: { in: kitchenIds }, userId: { notIn: demoUserIds } } });

  const counts = {
    kitchens: kitchens.length,
    meals: await prisma.meal.count({ where: { kitchenId: { in: kitchenIds } } }),
    reels: await prisma.reel.count({ where: { kitchenId: { in: kitchenIds } } }),
    stories: await prisma.kitchenStory.count({ where: { kitchenId: { in: kitchenIds } } }),
    reviews: await prisma.review.count({ where: { kitchenId: { in: kitchenIds } } }),
    plans: await prisma.subscriptionPlan.count({ where: { kitchenId: { in: kitchenIds } } }),
    orders: await prisma.order.count({ where: { kitchenId: { in: kitchenIds } } }),
    partnerAccounts: accountIds.length,
    demoUsers: demoUserIds.length,
  };
  console.log('Would delete:', counts);
  if (realOrders || realSubs) console.log(`NOTE: ${realOrders} order(s) and ${realSubs} subscription(s) at demo kitchens belong to NON-demo users.`);

  if (!args.has('--yes')) {
    console.log('Dry run only. Re-run with --yes to delete.');
    return;
  }
  if ((realOrders || realSubs) && !args.has('--force')) {
    console.error('Refusing: real customers have orders/subscriptions at demo kitchens. Review them, then pass --force to delete anyway.');
    process.exit(1);
  }

  await prisma.$transaction(async (tx) => {
    await tx.order.deleteMany({ where: { kitchenId: { in: kitchenIds } } });
    // Cascades: meals (+customisations, cart items, favourites), reels, stories, reviews, plans,
    // subscriptions, media, operating hours, wallet, follows ...
    await tx.kitchen.deleteMany({ where: { isDemo: true } });
    // Cascades: documents, bank account, refresh tokens, payouts, notifications, FSSAI/BhojAI rows.
    await tx.kitchenAccount.deleteMany({ where: { id: { in: accountIds } } });
    // Cascades: carts, addresses, favourites, follows, remaining reviews/votes, coins, wallet.
    await tx.user.deleteMany({ where: { id: { in: demoUserIds } } });
    // Demo-only cuisines, if nothing real references them any more.
    for (const c of DEMO_CUISINES) {
      const inUse = await tx.meal.count({ where: { cuisine: { slug: c.slug } } });
      if (!inUse) await tx.cuisine.deleteMany({ where: { slug: c.slug } });
    }
  });
  console.log('Demo data removed.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
