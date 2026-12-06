/**
 * Runs the legacy black-box smoke scripts (scripts/smoke.mjs, scripts/smoke-partner.mjs) against a PRIVATE server
 * on :4033 backed by the throwaway test DB. Never points at :4000 / :4021 / a deployed backend.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { assertSafeDb, serverEnv, startServer, waitHealthy } from './lib/test-server.mjs';

assertSafeDb();
const PORT = 4033;
const env = serverEnv({ port: PORT, showDemo: true });
const srv = startServer(env);
let failed = 0;
try {
  await waitHealthy(PORT, srv);
  for (const s of ['scripts/smoke.mjs', 'scripts/smoke-partner.mjs']) {
    console.log(`\n=== ${s} ===`);
    const p = spawn('node', [s], { env: { ...env, API_URL: `http://127.0.0.1:${PORT}/api/v1` }, stdio: 'inherit' });
    const [code] = await once(p, 'exit');
    if (code !== 0) failed++;
  }
} catch (e) {
  failed++;
  console.error(String(e), '\n--- server log tail ---\n', srv.log.slice(-1500));
} finally {
  srv.kill('SIGTERM');
  await once(srv, 'exit').catch(() => undefined);
}
console.log(failed ? `\nSMOKE FAILED (${failed})` : '\nSMOKE OK');
process.exit(failed ? 1 : 0);
