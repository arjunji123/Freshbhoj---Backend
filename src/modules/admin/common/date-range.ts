import { AdminBadRequest } from './admin-errors';

const IST_OFFSET_MS = 330 * 60_000;
const DAY_MS = 86_400_000;

/** Genuine instant of 00:00 IST on the given YYYY-MM-DD. */
export function istDayStart(ymd: string): Date {
  return new Date(Date.parse(`${ymd}T00:00:00.000Z`) - IST_OFFSET_MS);
}

/**
 * For REAL timestamp columns (createdAt, paidAt...). `from`/`to` are IST
 * calendar days, both inclusive: [00:00 IST from, 00:00 IST (to+1)).
 * Returns undefined when neither is given -> spread-safe:
 *   where: { ...(r && { createdAt: r }) }
 */
export function dateRangeFilter(from?: string, to?: string): { gte?: Date; lt?: Date } | undefined {
  if (!from && !to) return undefined;
  if (from && to && from > to) throw AdminBadRequest.invalidDateRange();
  const out: { gte?: Date; lt?: Date } = {};
  if (from) out.gte = istDayStart(from);
  if (to) out.lt = new Date(istDayStart(to).getTime() + DAY_MS);
  return out;
}

/**
 * For `@db.Date` columns (see memory note on IST/Postgres truncation): those are
 * stored as literal UTC-midnight of the calendar date, so compare against
 * UTC-midnight values, inclusive on both ends.
 */
export function calendarDateRangeFilter(from?: string, to?: string): { gte?: Date; lte?: Date } | undefined {
  if (!from && !to) return undefined;
  if (from && to && from > to) throw AdminBadRequest.invalidDateRange();
  const out: { gte?: Date; lte?: Date } = {};
  if (from) out.gte = new Date(`${from}T00:00:00.000Z`);
  if (to) out.lte = new Date(`${to}T00:00:00.000Z`);
  return out;
}
