/**
 * DESTRUCTIVE: truncates EVERY application table (all users, kitchens, orders, ...) and keeps only
 * `_prisma_migrations`, so the schema stays and the app is a blank slate for launch.
 *
 *   npx ts-node -r tsconfig-paths/register scripts/wipe-all-data.ts                      # dry run: prints host + row counts
 *   npx ts-node -r tsconfig-paths/register scripts/wipe-all-data.ts --i-understand       # wipes (local DB only)
 *   ... --i-understand --confirm-host=<exact host:port printed in the dry run>           # required for non-local DBs
 *
 * Afterwards re-create reference data (meal categories, cuisines, serviceable areas, FAQs, app config)
 * with `npm run db:seed`, and optionally the demo kitchens with `npm run seed:demo`.
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const args = process.argv.slice(2);

function host(): string {
  try {
    return new URL(process.env.DATABASE_URL ?? '').host;
  } catch {
    return '(unparseable DATABASE_URL)';
  }
}

async function main() {
  const h = host();
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(h);
  console.log(`Database host: ${h}  (${local ? 'local' : 'REMOTE'})`);

  const tables = (
    await prisma.$queryRaw<Array<{ tablename: string }>>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' ORDER BY tablename`
  ).map((t) => t.tablename);

  let total = 0;
  const rows: Array<[string, number]> = [];
  for (const t of tables) {
    const r = await prisma.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*)::bigint AS n FROM "public"."${t}"`);
    const n = Number(r[0].n);
    total += n;
    rows.push([t, n]);
  }
  for (const [t, n] of rows.filter(([, n]) => n > 0)) console.log(`  ${t.padEnd(40)} ${n}`);
  console.log(`  (${tables.length} tables, ${rows.filter(([, n]) => n > 0).length} non-empty, ${total} rows total; _prisma_migrations is kept)`);

  if (!args.includes('--i-understand')) {
    console.log('\nDry run. Pass --i-understand to TRUNCATE all of the above.');
    return;
  }
  if (!local && !args.includes(`--confirm-host=${h}`)) {
    console.error(`\nRefusing: this is a REMOTE database. Add --confirm-host=${h} to proceed.`);
    process.exit(1);
  }

  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map((t) => `"public"."${t}"`).join(', ')} RESTART IDENTITY CASCADE`);
  console.log(`\nTruncated ${tables.length} tables on ${h}.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
