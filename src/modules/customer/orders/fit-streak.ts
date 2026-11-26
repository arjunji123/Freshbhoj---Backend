import { getIstCalendarDate } from '../../../common/utils/kitchen';

const DAY_MS = 86_400_000;
const WEEK = 7;

export interface FitStreak {
  /** Consecutive IST days, ending today (or yesterday while today is still open), with a Fit order. */
  current: number;
  best: number;
  todayDone: boolean;
  /** Oldest first, ending today. `date` is YYYY-MM-DD in IST. */
  week: Array<{ date: string; done: boolean }>;
}

/** Builds the streak from the placement times of a customer's qualifying orders. */
export function buildFitStreak(orderTimes: Date[], now: Date = new Date()): FitStreak {
  const dayNumber = (at: Date) => Math.round(getIstCalendarDate(at).getTime() / DAY_MS);
  const days = new Set(orderTimes.map(dayNumber));
  const today = dayNumber(now);

  let current = 0;
  for (let day = days.has(today) ? today : today - 1; days.has(day); day -= 1) current += 1;

  let best = 0;
  for (const day of days) {
    if (days.has(day - 1)) continue; // only count from the first day of a run
    let length = 1;
    while (days.has(day + length)) length += 1;
    best = Math.max(best, length);
  }

  const week = Array.from({ length: WEEK }, (_, index) => {
    const day = today - (WEEK - 1 - index);
    return { date: new Date(day * DAY_MS).toISOString().slice(0, 10), done: days.has(day) };
  });

  return { current, best, todayDone: days.has(today), week };
}
