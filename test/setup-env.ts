/**
 * Runs in every jest worker BEFORE any app code is imported.
 *
 * - Forces a throwaway database. NEVER falls back to .env's DATABASE_URL.
 * - Sets deterministic test secrets (never prints/uses real .env secrets).
 * - SHOW_DEMO_DATA is left to the individual spec (flipped at runtime).
 */
import { assertSafeTestDb, TEST_DB_URL } from './helpers/safety';

assertSafeTestDb(TEST_DB_URL);

process.env.DATABASE_URL = TEST_DB_URL;
process.env.NODE_ENV = 'test';
process.env.OTP_DEV_MODE = 'true';
process.env.REDIS_ENABLED = 'false';
// Admin aggregates are cached 15 s in production; tests create fixtures and read stats back immediately.
process.env.ADMIN_AGG_CACHE_MS = process.env.ADMIN_AGG_CACHE_MS ?? '0';
process.env.ADMIN_ACCESS_CODE = process.env.TEST_ADMIN_ACCESS_CODE ?? 'test-admin-access-code-0123456789abcdef';
process.env.JWT_ACCESS_SECRET = 'test-access-secret-not-real';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-not-real';
process.env.ADMIN_SECRET = 'test-legacy-admin-secret-0123456789';
process.env.REVIEWER_TEST_PHONES = '';
process.env.PAYMENTS_ENABLED = process.env.PAYMENTS_ENABLED ?? 'false';
// Nothing leaves the machine. ConfigModule also loads .env (dotenv never overrides an existing var, even an
// empty one), so these must be set to '' rather than deleted or the real .env credentials would be picked up.
for (const k of [
  'CLOUDINARY_URL', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_S3_BUCKET', 'AWS_S3_BUCKET_NAME',
  'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PHONE_NUMBER', 'TWILIO_VERIFY_SERVICE_SID',
  'GEMINI_API_KEY', 'FIREBASE_PRIVATE_KEY', 'FIREBASE_PROJECT_ID', 'FIREBASE_CLIENT_EMAIL',
  'FIREBASE_STORAGE_BUCKET', 'FIREBASE_CDN_URL', 'REDIS_PASSWORD',
]) {
  process.env[k] = '';
}
