/**
 * Creates / resets the throwaway test database. Local *_test databases only. Uses Prisma for CREATE/DROP DATABASE,
 * so no psql/createdb binaries are needed.
 *   node scripts/test-db.mjs setup   create (if missing) + prisma migrate deploy + db:seed + seed:demo
 *   node scripts/test-db.mjs reset   drop + setup
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { TEST_DB, assertSafeDb } from './lib/test-server.mjs';

assertSafeDb();
const { PrismaClient } = createRequire(import.meta.url)('@prisma/client');
const u = new URL(TEST_DB);
const name = u.pathname.slice(1);
if (!/^[a-z0-9_]+_test$/.test(name)) { console.error('Unsafe database name'); process.exit(2); }
const admin = new URL(TEST_DB); admin.pathname = '/postgres';

const run = (cmd, args, env = {}) => spawnSync(cmd, args, { stdio: 'inherit', env: { ...process.env, ...env } }).status === 0;
const mode = process.argv[2] ?? 'setup';

const db = new PrismaClient({ datasourceUrl: admin.toString() });
try {
  const exists = async () => (await db.$queryRaw`SELECT 1 AS x FROM pg_database WHERE datname = ${name}`).length > 0;
  if (mode === 'reset' && (await exists())) await db.$executeRawUnsafe(`DROP DATABASE "${name}" WITH (FORCE)`);
  if (!(await exists())) await db.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
} finally {
  await db.$disconnect();
}

const env = { DATABASE_URL: TEST_DB, NODE_ENV: 'development', CLOUDINARY_URL: '' };
if (!run('npx', ['prisma', 'migrate', 'deploy'], env)) process.exit(1);
if (!run('npm', ['run', '--silent', 'db:seed'], env)) process.exit(1);
if (!run('npm', ['run', '--silent', 'seed:demo'], env)) process.exit(1);
console.log(`\nTest DB "${name}" ready.`);
