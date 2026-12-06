/**
 * Measures the serverless cold start of api/index.ts: module load + Nest bootstrap + first request, in a fresh process.
 *   DATABASE_URL=<local db> npx ts-node --transpile-only -r tsconfig-paths/register scripts/cold-start.ts [--eager]
 * `--eager` pre-requires the SDKs that used to load at import time (firebase-admin, cloudinary, twilio, sentry, swagger)
 * to reproduce the old cold start for comparison. Local databases only.
 */
import 'reflect-metadata';
const t0 = process.hrtime.bigint();
const ms = () => Number(process.hrtime.bigint() - t0) / 1e6;
if (!/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? '')) { console.error('local DATABASE_URL required'); process.exit(1); }
if (process.argv.includes('--eager')) for (const m of ['firebase-admin', 'cloudinary', 'twilio', '@sentry/node', '@nestjs/swagger']) require(m);

async function main() {
  const handler = require('../api/index').default;
  const loaded = ms();
  const req: any = { method: 'GET', url: '/api/v1/health', headers: { host: 'x' }, socket: {}, connection: {} };
  await new Promise<void>((resolve) => {
    const res: any = { statusCode: 200, headers: {}, setHeader() {}, getHeader() {}, removeHeader() {}, writeHead() { return this; }, write() { return true; }, end() { resolve(); return this; }, on() { return this; }, once() { return this; }, emit() { return false; } };
    Promise.resolve(handler(req, res)).catch(() => resolve());
    setTimeout(resolve, 15000);
  });
  console.log(`${process.argv.includes('--eager') ? 'eager (old)' : 'lazy  (new)'}: modules loaded ${loaded.toFixed(0)} ms, first response at ${ms().toFixed(0)} ms`);
  process.exit(0);
}
main();
