/** PII / secret scrubbing shared by the Sentry hook and the client-error endpoint. */
const JWT = /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const PHONE = /(?<![\w.])(?:\+?91[\s-]?)?[6-9]\d{9}(?!\w)/g;
const OTP_KV = /("?\b(?:otp|code|pin|password|token|secret|authorization|refreshToken|accessToken|idToken)\b"?\s*[:=]\s*)("?)[^\s",&}]+/gi;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

export function scrubString(s: string): string {
  return s
    .replace(JWT, '[token]')
    .replace(BEARER, 'Bearer [token]')
    .replace(OTP_KV, '$1$2[redacted]')
    .replace(EMAIL, '[email]')
    .replace(PHONE, '[phone]');
}

const SENSITIVE_KEY = /^(authorization|cookie|set-cookie|x-admin-secret|x-cron-secret|otp|password|token|refreshtoken|accesstoken|phone|email|secret|fcmtoken)$/i;

export function scrubDeep<T>(value: T, depth = 0): T {
  if (depth > 6) return '[truncated]' as unknown as T;
  if (typeof value === 'string') return scrubString(value) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, depth + 1)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY.test(k) ? '[redacted]' : scrubDeep(v, depth + 1);
    }
    return out as T;
  }
  return value;
}

/** Sentry `beforeSend`: drops request bodies/cookies/headers/user and scrubs every remaining string. */
export function scrubSentryEvent<E extends Record<string, any>>(event: E): E {
  const e: any = { ...event };
  if (e.request) {
    const { method, url } = e.request;
    e.request = { method, url: typeof url === 'string' ? scrubString(url.split('?')[0]) : url };
  }
  delete e.user;
  if (e.extra) e.extra = scrubDeep(e.extra);
  if (e.contexts) e.contexts = scrubDeep(e.contexts);
  if (e.breadcrumbs) e.breadcrumbs = scrubDeep(e.breadcrumbs);
  if (e.message) e.message = scrubString(String(e.message));
  if (e.exception?.values) {
    e.exception.values = e.exception.values.map((v: any) => ({ ...v, value: v.value ? scrubString(String(v.value)) : v.value }));
  }
  if (e.tags) e.tags = scrubDeep(e.tags);
  return e;
}
