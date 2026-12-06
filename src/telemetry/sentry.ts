import type * as SentryNS from '@sentry/node';
import { lazyModule } from '../common/utils/lazy';
import { scrubSentryEvent } from './scrub';

/** Loaded on first use: only when SENTRY_DSN is set (saves ~70 ms of cold start otherwise). */
const Sentry = lazyModule(() => require('@sentry/node') as typeof SentryNS);

let enabled = false;

/** Initialises Sentry only when SENTRY_DSN is set. With no DSN this is a no-op and nothing is ever sent. */
export function initSentry(): boolean {
  const dsn = process.env.SENTRY_DSN;
  if (!dsn || enabled) return enabled;
  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT || process.env.NODE_ENV || 'development',
    release: process.env.SENTRY_RELEASE || undefined,
    tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE || 0),
    beforeSend: (event) => scrubSentryEvent(event as any) as any,
    beforeBreadcrumb: (b) => (b.category === 'console' ? null : b),
  });
  enabled = true;
  return true;
}

export const sentryEnabled = () => enabled;

/** Server errors (5xx) only; 4xx are expected client mistakes. */
export function captureServerError(err: unknown, ctx: { method?: string; route?: string; status?: number }) {
  if (!enabled) return;
  Sentry.withScope((scope) => {
    scope.setTag('http.method', ctx.method ?? '');
    scope.setTag('http.status', String(ctx.status ?? 500));
    scope.setTag('route', (ctx.route ?? '').split('?')[0]);
    Sentry.captureException(err);
  });
}

export function captureClientReport(message: string, tags: Record<string, string>, extra: Record<string, unknown>) {
  if (!enabled) return;
  Sentry.withScope((scope) => {
    Object.entries(tags).forEach(([k, v]) => scope.setTag(k, v));
    scope.setExtras(extra);
    Sentry.captureMessage(message, 'error');
  });
}

export async function flushSentry(timeoutMs = 2000) {
  if (enabled) await Sentry.flush(timeoutMs).catch(() => undefined);
}
