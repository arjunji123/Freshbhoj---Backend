import { registerAs } from '@nestjs/config';

function secret(name: string, devFallback: string): string {
  const v = process.env[name];
  if (v) return v;
  if (process.env.NODE_ENV === 'production') {
    // Fail fast: never sign tokens with a guessable default in production.
    throw new Error(`${name} must be set when NODE_ENV=production`);
  }
  return devFallback;
}

export default registerAs('jwt', () => ({
  accessSecret: secret('JWT_ACCESS_SECRET', 'default_access_secret'),
  accessExpiry: process.env.JWT_ACCESS_EXPIRY || '15m',
  refreshSecret: secret('JWT_REFRESH_SECRET', 'default_refresh_secret'),
  refreshExpiry: process.env.JWT_REFRESH_EXPIRY || '30d',
}));
