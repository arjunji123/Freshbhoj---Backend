import { PrismaService } from '../../prisma/prisma.service';
import { getIstCalendarDate, getIstTodayDateOnly } from './kitchen';

const DAY_MS = 24 * 60 * 60 * 1000;
const IST_OFFSET_MS = 330 * 60 * 1000;

/** How far ahead a kitchen can schedule a closure (and how far we look to find the reopening day). */
export const MAX_CLOSURE_DAYS = 60;

export interface KitchenClosure {
  /** Last closed calendar day (IST), inclusive, "YYYY-MM-DD". The kitchen reopens the next day. */
  until: string;
  message: string | null;
}

/** "YYYY-MM-DD" -> UTC-midnight Date of that calendar day. */
export function parseCalendarDay(day: string): Date {
  const [y, m, d] = day.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1));
}

export function formatCalendarDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** The value a `KitchenHolidayOverride.date` is written/compared with for a calendar day (see operating-hours service). */
export function holidayDbDate(calendarDay: Date): Date {
  return new Date(calendarDay.getTime() - IST_OFFSET_MS);
}

/** Calendar day (UTC midnight) a stored holiday row represents. `@db.Date` reads back one day early. */
export function holidayRowCalendarDay(rowDate: Date): Date {
  return new Date(rowDate.getTime() + DAY_MS);
}

/**
 * For each of the given kitchens that is closed *today* by a holiday override, the last consecutive closed
 * day and the partner's message. Kitchens that are not closed today are absent from the map.
 */
export async function loadClosures(prisma: PrismaService, kitchenIds: string[], now: Date = new Date()): Promise<Map<string, KitchenClosure>> {
  const out = new Map<string, KitchenClosure>();
  const ids = [...new Set(kitchenIds)];
  if (!ids.length) return out;
  const todayDb = getIstTodayDateOnly(now);
  const rows = await prisma.kitchenHolidayOverride.findMany({
    where: { kitchenId: { in: ids }, isClosed: true, date: { gte: todayDb, lte: new Date(todayDb.getTime() + (MAX_CLOSURE_DAYS + 2) * DAY_MS) } },
    orderBy: { date: 'asc' },
    select: { kitchenId: true, date: true, note: true },
  });
  const byKitchen = new Map<string, Map<string, string | null>>();
  for (const r of rows) {
    const key = formatCalendarDay(holidayRowCalendarDay(r.date));
    if (!byKitchen.has(r.kitchenId)) byKitchen.set(r.kitchenId, new Map());
    byKitchen.get(r.kitchenId)!.set(key, r.note);
  }
  const today = getIstCalendarDate(now);
  for (const [kitchenId, days] of byKitchen) {
    const first = formatCalendarDay(today);
    if (!days.has(first)) continue;
    let cursor = today;
    while (days.has(formatCalendarDay(new Date(cursor.getTime() + DAY_MS)))) cursor = new Date(cursor.getTime() + DAY_MS);
    out.set(kitchenId, { until: formatCalendarDay(cursor), message: days.get(first) ?? null });
  }
  return out;
}

/** Consecutive closed days with the same message collapse into one range ("12-14 Nov"). Rows: `date` = "YYYY-MM-DD". */
export function groupClosureRows(rows: Array<{ date: string; isClosed: boolean; note: string | null }>) {
  const closed = rows.filter((r) => r.isClosed).sort((a, b) => a.date.localeCompare(b.date));
  const out: Array<{ from: string; to: string; message: string | null; days: number }> = [];
  for (const r of closed) {
    const last = out[out.length - 1];
    const nextDay = last ? formatCalendarDay(new Date(parseCalendarDay(last.to).getTime() + DAY_MS)) : null;
    if (last && nextDay === r.date && (last.message ?? null) === (r.note ?? null)) {
      last.to = r.date;
      last.days += 1;
    } else {
      out.push({ from: r.date, to: r.date, message: r.note ?? null, days: 1 });
    }
  }
  return out;
}

/** Upcoming (today onwards) closure ranges for one kitchen. */
export async function upcomingClosures(prisma: PrismaService, kitchenId: string, now: Date = new Date()) {
  const todayDb = getIstTodayDateOnly(now);
  const rows = await prisma.kitchenHolidayOverride.findMany({
    where: { kitchenId, isClosed: true, date: { gte: todayDb, lte: new Date(todayDb.getTime() + (MAX_CLOSURE_DAYS + 2) * DAY_MS) } },
    orderBy: { date: 'asc' },
    select: { date: true, note: true, isClosed: true },
  });
  return groupClosureRows(rows.map((r) => ({ date: formatCalendarDay(holidayRowCalendarDay(r.date)), isClosed: r.isClosed, note: r.note })));
}
