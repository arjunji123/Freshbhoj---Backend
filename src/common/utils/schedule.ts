import { getCheckoutLimit } from './checkout-config';
import { isKitchenOpenNow, KitchenScheduleInput } from './kitchen';

const MIN_MS = 60_000;
const DAY_MS = 24 * 60 * MIN_MS;
const IST_OFFSET_MS = 330 * MIN_MS;
/** Spacing of the slot picker. Server-side validation accepts any minute inside the window; the grid only drives the UI. */
export const SLOT_STEP_MINS = 30;

/** Earliest a customer may schedule: kitchen prep time + the configurable buffer. */
export function minScheduleLeadMins(prepTimeMins: number): number {
  return Math.max(prepTimeMins, 0) + getCheckoutLimit('scheduleBufferMins');
}

export type SlotCheck = { ok: true } | { ok: false; code: 'TOO_SOON' | 'TOO_FAR' | 'CLOSED' | 'INVALID'; message: string };

/**
 * Single rule for "can this kitchen take a scheduled order for `when`": lead time (prep + buffer), max days ahead,
 * and the kitchen's operating hours / holiday closure for that IST date (same function as the live open check,
 * so overnight sessions and per-day overrides behave identically).
 * `holidayOverride` must be the override row for the IST calendar day of `when` (or null).
 */
export function checkScheduledSlot(args: {
  when: Date;
  now?: Date;
  prepTimeMins: number;
  schedule: KitchenScheduleInput;
}): SlotCheck {
  const now = args.now ?? new Date();
  const t = args.when.getTime();
  if (!Number.isFinite(t)) return { ok: false, code: 'INVALID', message: 'Pick a valid delivery time' };
  const leadMins = (t - now.getTime()) / MIN_MS;
  const minLead = minScheduleLeadMins(args.prepTimeMins);
  if (leadMins < minLead) {
    return { ok: false, code: 'TOO_SOON', message: `Scheduled orders need at least ${minLead} minutes of lead time — please pick a later slot` };
  }
  const maxDays = getCheckoutLimit('scheduleMaxDays');
  if (t - now.getTime() > maxDays * DAY_MS) {
    return { ok: false, code: 'TOO_FAR', message: `Scheduled orders can be placed up to ${maxDays} days ahead` };
  }
  if (!isKitchenOpenNow(args.schedule, args.when)) {
    return { ok: false, code: 'CLOSED', message: 'The kitchen is closed at that time — please pick a slot within its opening hours' };
  }
  return { ok: true };
}

/** "YYYY-MM-DD" of the IST calendar day containing `d`. */
export function istDayKey(d: Date): string {
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** "1:30 PM" in IST, independent of the host time zone. */
export function istTimeLabel(d: Date): string {
  const x = new Date(d.getTime() + IST_OFFSET_MS);
  const h = x.getUTCHours();
  const m = x.getUTCMinutes();
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
}

/** "Mon 7 Dec" in IST. */
export function istDayLabel(d: Date): string {
  const x = new Date(d.getTime() + IST_OFFSET_MS);
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][x.getUTCDay()];
  const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][x.getUTCMonth()];
  return `${dow} ${x.getUTCDate()} ${mon}`;
}

export interface SlotDay { date: string; label: string; slots: { at: string; label: string }[] }

/**
 * The slot grid the picker renders: every SLOT_STEP_MINS inside the allowed window that passes `checkScheduledSlot`,
 * grouped by IST day. `overrideFor(dayDbDate)` returns the kitchen's holiday override for that day.
 */
export function buildSlotDays(args: {
  now?: Date;
  prepTimeMins: number;
  schedule: Omit<KitchenScheduleInput, 'holidayOverride'>;
  /** Holiday override row for an IST calendar day ("YYYY-MM-DD"), if any. */
  overrideFor: (dayKey: string) => KitchenScheduleInput['holidayOverride'];
}): SlotDay[] {
  const now = args.now ?? new Date();
  const stepMs = SLOT_STEP_MINS * MIN_MS;
  const minLead = minScheduleLeadMins(args.prepTimeMins);
  const end = now.getTime() + getCheckoutLimit('scheduleMaxDays') * DAY_MS;
  let t = Math.ceil((now.getTime() + minLead * MIN_MS) / stepMs) * stepMs;
  const days = new Map<string, SlotDay>();
  for (; t <= end; t += stepMs) {
    const when = new Date(t);
    const check = checkScheduledSlot({
      when, now, prepTimeMins: args.prepTimeMins,
      schedule: { ...args.schedule, holidayOverride: args.overrideFor(istDayKey(when)) },
    });
    if (!check.ok) continue;
    const key = istDayKey(when);
    if (!days.has(key)) days.set(key, { date: key, label: istDayLabel(when), slots: [] });
    days.get(key)!.slots.push({ at: when.toISOString(), label: istTimeLabel(when) });
  }
  return [...days.values()];
}

