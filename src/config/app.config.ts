import { registerAs } from '@nestjs/config';

export default registerAs('app', () => ({
  nodeEnv: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT, 10) || 3000,
  apiPrefix: process.env.API_PREFIX || 'api/v1',
  appName: process.env.APP_NAME || 'FreshBhoj',
  frontendUrl: process.env.FRONTEND_URL || 'http://localhost:3001',
  allowedOrigins: (process.env.ALLOWED_ORIGINS || '').split(',').filter(Boolean),
  /** V0 ops-tool auth for kitchen-approval endpoints — see AdminSecretGuard. */
  adminSecret: process.env.ADMIN_SECRET,
  /** Online payments / wallet money-in. Off until a real gateway verifies payments server-side. */
  paymentsEnabled: process.env.PAYMENTS_ENABLED === 'true',
  /** Show curated demo kitchens (Kitchen.isDemo) to customers. Off by default. See common/utils/demo.ts. */
  showDemoData: process.env.SHOW_DEMO_DATA === 'true',
  otp: {
    expiryMinutes: parseInt(process.env.OTP_EXPIRY_MINUTES, 10) || 10,
    maxAttempts: parseInt(process.env.OTP_MAX_ATTEMPTS, 10) || 5,
    length: parseInt(process.env.OTP_LENGTH, 10) || 6,
    /** Fixed 123456 OTP. Off unless explicitly true, and never honoured when NODE_ENV=production. */
    devMode: process.env.OTP_DEV_MODE === 'true' && process.env.NODE_ENV !== 'production',
    /** Fixed-OTP numbers for app-store reviewers — see common/utils/reviewer-phones.ts. */
    reviewerPhones: process.env.REVIEWER_TEST_PHONES,
  },
}));
