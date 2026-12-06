import { Prisma } from '@prisma/client';
import { getRuntimeOverride } from './runtime-config';

/** Built-in platform commission (% of an order's item subtotal after discounts) used until the owner edits it. */
export const DEFAULT_COMMISSION_PERCENT = 10;
export const COMMISSION_CONFIG_KEY = 'pricing.partnerCommissionPercent';
export const COMMISSION_MIN = 0;
export const COMMISSION_MAX = 50;

/** Live platform-wide commission: owner-edited AppConfig value (cached in memory by AppConfigService) or the default. */
export function getPlatformCommissionPercent(): number {
  const v = getRuntimeOverride<number>(COMMISSION_CONFIG_KEY);
  return typeof v === 'number' && Number.isFinite(v) && v >= COMMISSION_MIN && v <= COMMISSION_MAX ? v : DEFAULT_COMMISSION_PERCENT;
}

/** Commission % applied to a NEW order: kitchen override first, else the platform value. */
export function resolveCommissionPercent(kitchenOverride?: Prisma.Decimal | number | string | null): number {
  if (kitchenOverride !== null && kitchenOverride !== undefined) {
    const n = Number(kitchenOverride);
    if (Number.isFinite(n)) return n;
  }
  return getPlatformCommissionPercent();
}

/** Kitchen net for a commission base (whole rupees, floored), at the given or current commission %. */
export function commissionBaseToNet(totalBaseRs: number, percent: number = getPlatformCommissionPercent()): number {
  return Math.floor(Math.round(totalBaseRs * (100 - percent) * 100) / 10000 + 1e-9);
}

/**
 * SQL for one order's commission % (`orderRef` = quoted table/alias, e.g. '"orders"' or 'o'):
 * the snapshot taken at placement, else (legacy rows) the kitchen override, else the current platform value.
 */
export function orderPercentSql(orderRef: string): Prisma.Sql {
  const o = Prisma.raw(orderRef);
  return Prisma.sql`COALESCE(${o}."commissionPercent", (SELECT k."commissionPercentOverride" FROM "kitchens" k WHERE k."id" = ${o}."kitchenId"), ${getPlatformCommissionPercent()}::numeric)`;
}

/** SQL: SUM of kitchen net per order (each floored to whole rupees) at each order's own commission %. */
export function sumNetSql(orderRef: string): Prisma.Sql {
  const o = Prisma.raw(orderRef);
  return Prisma.sql`COALESCE(SUM(FLOOR(GREATEST(${o}."itemsTotal" - ${o}."discount", 0) * (100 - ${orderPercentSql(orderRef)}) / 100)), 0)`;
}
