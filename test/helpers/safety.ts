export const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://apple@localhost:5432/freshbhoj_test?schema=public';

/** The suite creates and mutates data. It must only ever touch a local DB whose name ends in `_test`. */
export function assertSafeTestDb(url: string): void {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error('TEST_DATABASE_URL is not a valid URL');
  }
  const db = u.pathname.replace(/^\//, '');
  const localHost = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(u.hostname);
  if (!localHost || !/_test$/.test(db) || /neon\.tech|vercel/i.test(url)) {
    throw new Error(`Refusing to run: test DB must be local and named *_test (got host=${u.hostname} db=${db})`);
  }
}
