import { getRuntimeOverride } from './runtime-config';

/**
 * Owner-editable limits for tips, scheduled orders and kitchen-created coupons (AppConfig keys, whole numbers).
 * Same pattern as the commission value: sync getters over the in-memory override map, built-in default otherwise.
 */
export interface CheckoutLimitDef { key: string; label: string; def: number; min: number; max: number }

export const CHECKOUT_LIMITS = {
  tipMaxRs: { key: 'orders.tipMaxRs', label: 'Max tip per order (Rs)', def: 200, min: 0, max: 1000 },
  scheduleMaxDays: { key: 'orders.scheduleMaxDays', label: 'Scheduled orders: max days ahead', def: 7, min: 1, max: 14 },
  scheduleBufferMins: { key: 'orders.scheduleBufferMins', label: 'Scheduled orders: lead buffer on top of prep time (min)', def: 15, min: 0, max: 240 },
  schedulePromoteLeadMins: { key: 'orders.schedulePromoteLeadMins', label: 'Scheduled orders: release to the kitchen this many minutes before the slot', def: 60, min: 15, max: 360 },
  kitchenCouponMaxPercent: { key: 'coupons.kitchenMaxPercent', label: 'Kitchen coupons: max percent off', def: 50, min: 1, max: 100 },
  kitchenCouponMaxFlatRs: { key: 'coupons.kitchenMaxFlatRs', label: 'Kitchen coupons: max flat / cap amount (Rs)', def: 200, min: 1, max: 2000 },
} as const satisfies Record<string, CheckoutLimitDef>;

export type CheckoutLimitName = keyof typeof CHECKOUT_LIMITS;

export function getCheckoutLimit(name: CheckoutLimitName): number {
  const d = CHECKOUT_LIMITS[name];
  const v = getRuntimeOverride<number>(d.key);
  return typeof v === 'number' && Number.isFinite(v) && v >= d.min && v <= d.max ? Math.round(v) : d.def;
}

/** Quick tip amounts offered as chips (the max is configurable, chips above it are dropped). */
export const TIP_CHIPS = [10, 20, 50];
