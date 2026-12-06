import { assertSafeTestDb, TEST_DB_URL } from './helpers/safety';
import { PrismaClient } from '@prisma/client';

/** Fail fast (before booting Nest 15 times) if the test DB is missing, unmigrated or unseeded. */
export default async function globalSetup() {
  assertSafeTestDb(TEST_DB_URL);
  const prisma = new PrismaClient({ datasources: { db: { url: TEST_DB_URL } } });
  try {
    const kitchens = await prisma.kitchen.count({ where: { isDemo: true } });
    const areas = await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*)::bigint n FROM "rate_limit_buckets"`;
    void areas;
    if (kitchens < 5) throw new Error('Test DB has no demo seed. Run: npm run test:db:setup');
  } catch (e) {
    throw new Error(`Test DB not ready (${(e as Error).message}). Run: npm run test:db:setup`);
  } finally {
    await prisma.$disconnect();
  }
}
