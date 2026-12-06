/**
 * Serverless connection hygiene for the runtime DATABASE_URL.
 *
 * Every warm Vercel instance opens its own Prisma pool, and the default pool size is `num_cpus * 2 + 1`, so a burst of
 * N instances can exhaust Postgres' connection limit. On Vercel (or with DB_POOL_TUNING=true) this adds, ONLY when the
 * URL does not already set them:
 *   - `connection_limit=3`  (one request per instance at a time needs 1-3 connections; override with DB_CONNECTION_LIMIT)
 *   - `pool_timeout=15`     (fail fast instead of hanging until the function times out)
 *   - `pgbouncer=true`      when the host is a Neon/Supabase pooler (`-pooler` in the host or port 6543), which turns off
 *                           prepared statements that pgbouncer in transaction mode cannot handle.
 * Use the POOLED url for DATABASE_URL at runtime and the DIRECT url only for `prisma migrate deploy`.
 */
export function tuneDatabaseUrl(raw: string | undefined, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!raw) return raw;
  if (!(env.VERCEL || env.DB_POOL_TUNING === 'true')) return raw;
  try {
    const u = new URL(raw);
    const p = u.searchParams;
    if (!p.has('connection_limit')) p.set('connection_limit', env.DB_CONNECTION_LIMIT || '3');
    if (!p.has('pool_timeout')) p.set('pool_timeout', '15');
    if (!p.has('pgbouncer') && (/-pooler\./.test(u.hostname) || u.port === '6543')) p.set('pgbouncer', 'true');
    return u.toString();
  } catch {
    return raw;
  }
}
