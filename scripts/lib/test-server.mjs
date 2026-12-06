/** Shared helpers for scripts that boot a private backend against the throwaway *_test database. */
import { spawn } from 'node:child_process';

export const TEST_DB =
  process.env.TEST_DATABASE_URL ?? 'postgresql://apple@localhost:5432/freshbhoj_test?schema=public';

export function assertSafeDb(db = TEST_DB) {
  const u = new URL(db);
  if (!['localhost', '127.0.0.1'].includes(u.hostname) || !/_test$/.test(u.pathname.slice(1)) || /neon|vercel/i.test(db)) {
    console.error('Refusing: TEST_DATABASE_URL must be a local *_test database');
    process.exit(2);
  }
}

/** Env for a private server. Credentials are blanked ('' not deleted): ConfigModule would otherwise load them from .env. */
export function serverEnv({ port, showDemo, extra = {} }) {
  const blank = Object.fromEntries(
    ['CLOUDINARY_URL', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_VERIFY_SERVICE_SID',
      'GEMINI_API_KEY', 'FIREBASE_PRIVATE_KEY', 'FIREBASE_PROJECT_ID', 'FIREBASE_CLIENT_EMAIL', 'FIREBASE_STORAGE_BUCKET', 'REDIS_PASSWORD'].map((k) => [k, '']),
  );
  return {
    ...process.env, ...blank,
    PORT: String(port), DATABASE_URL: TEST_DB, NODE_ENV: 'development', SHOW_DEMO_DATA: String(showDemo), OTP_DEV_MODE: 'true',
    REDIS_ENABLED: 'false', JWT_ACCESS_SECRET: 'test-access-secret-not-real', JWT_REFRESH_SECRET: 'test-refresh-secret-not-real',
    ADMIN_SECRET: 'test-legacy-admin-secret-0123456789', PAYMENTS_ENABLED: 'true',
    ADMIN_ACCESS_CODE: process.env.TEST_ADMIN_ACCESS_CODE ?? 'test-admin-access-code-0123456789abcdef',
    ...extra,
  };
}

export function startServer(env) {
  const srv = spawn('npx', ['ts-node', '--transpile-only', '-r', 'tsconfig-paths/register', 'src/main.ts'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  srv.log = '';
  srv.stdout.on('data', (d) => (srv.log += d));
  srv.stderr.on('data', (d) => (srv.log += d));
  return srv;
}

export async function waitHealthy(port, child, ms = 90_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (child.exitCode !== null) throw new Error(`server on :${port} exited early (${child.exitCode})`);
    try {
      if ((await fetch(`http://127.0.0.1:${port}/api/v1/health`)).ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`server on :${port} did not become healthy`);
}
