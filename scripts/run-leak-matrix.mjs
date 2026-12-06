/**
 * Boots TWO private backend instances against the throwaway test DB (never :4000 / :4021 / neon) and runs the
 * demo-leak test against each flag state:
 *     SHOW_DEMO_DATA=false -> MODE=off   (port 4031)
 *     SHOW_DEMO_DATA=true  -> MODE=on    (port 4032)
 * Needs the test DB to be migrated + seeded (npm run test:db:setup). Kills only the processes it started.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { assertSafeDb, serverEnv, startServer, waitHealthy } from './lib/test-server.mjs';

assertSafeDb();
const CASES = [
  { port: 4031, show: 'false', mode: 'off' },
  { port: 4032, show: 'true', mode: 'on' },
];

let failed = 0;
for (const c of CASES) {
  const srv = startServer(serverEnv({ port: c.port, showDemo: c.show }));
  try {
    await waitHealthy(c.port, srv);
    console.log(`\n=== SHOW_DEMO_DATA=${c.show}  (server :${c.port}, test DB)  MODE=${c.mode} ===`);
    const t = spawn('node', ['scripts/demo-leak-test.mjs'], { env: { ...process.env, API_URL: `http://127.0.0.1:${c.port}/api/v1`, MODE: c.mode }, stdio: 'inherit' });
    const [code] = await once(t, 'exit');
    if (code !== 0) failed++;
  } catch (e) {
    failed++;
    console.error(String(e), '\n--- server log tail ---\n', srv.log.slice(-1500));
  } finally {
    srv.kill('SIGTERM');
    await once(srv, 'exit').catch(() => undefined);
  }
}
console.log(failed ? `\nLEAK MATRIX FAILED (${failed})` : '\nLEAK MATRIX OK');
process.exit(failed ? 1 : 0);
