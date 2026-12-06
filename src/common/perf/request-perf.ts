import { AsyncLocalStorage } from 'async_hooks';
import type { NextFunction, Request, Response } from 'express';

/**
 * Per-request performance tracing for local/staging debugging.
 *
 *  - `Server-Timing: total;dur=12.3` is added on every response unless NODE_ENV=production.
 *  - With PERF_TRACE=true, Prisma queries are also counted per request and reported as
 *    `Server-Timing: total;dur=12.3, db;dur=8.1;desc="5 queries"` plus `X-Query-Count: 5`
 *    (used by scripts/perf-api.mjs and the perf spec). Never enable PERF_TRACE in production.
 */
interface Trace { queries: number; dbMs: number }
const als = new AsyncLocalStorage<Trace>();

export const perfTraceEnabled = () => process.env.PERF_TRACE === 'true' && process.env.NODE_ENV !== 'production';

/** Called by PrismaService's `$use` middleware around every query. */
export function recordQuery(ms: number) {
  const t = als.getStore();
  if (t) { t.queries += 1; t.dbMs += ms; }
}

export function perfMiddleware(req: Request, res: Response, next: NextFunction) {
  if (process.env.NODE_ENV === 'production') return next();
  const start = process.hrtime.bigint();
  const trace: Trace = { queries: 0, dbMs: 0 };
  const origWriteHead = res.writeHead;
  (res as any).writeHead = function (this: Response, ...args: any[]) {
    if (!res.headersSent) {
      const total = Number(process.hrtime.bigint() - start) / 1e6;
      let h = `total;dur=${total.toFixed(1)}`;
      if (perfTraceEnabled()) {
        h += `, db;dur=${trace.dbMs.toFixed(1)};desc="${trace.queries} queries"`;
        res.setHeader('X-Query-Count', String(trace.queries));
      }
      res.setHeader('Server-Timing', h);
    }
    return origWriteHead.apply(this, args as any);
  };
  als.run(trace, next);
}
