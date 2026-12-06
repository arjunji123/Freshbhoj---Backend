let n = 0;
/** Unique fake client IP (X-Forwarded-For is honoured by resolveClientIp) so per-IP rate limits never bleed between tests/runs. */
export const freshIp = () => ({ 'X-Forwarded-For': `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${(++n % 250) + 1}` });
