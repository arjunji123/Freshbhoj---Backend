import { Prisma } from '@prisma/client';

/**
 * Revenue / GMV definition (single source of truth for every admin aggregate, report and CSV):
 *
 *   revenue (GMV) = items + delivery + taxes - discounts  =  totalAmount - tipAmount
 *
 * A tip is a pass-through to the kitchen (never commissioned, never taxed), so it is NEVER revenue.
 * Tips are reported on their own (`tipsSql`): tips of orders that were fully REFUNDED are excluded
 * (the money went back to the customer), same rule as kitchen earnings.
 *
 * `orderRef` is the quoted table/alias, e.g. '"orders"' or 'o'.
 */
export function revenueSql(orderRef = '"orders"'): Prisma.Sql {
  const o = Prisma.raw(orderRef);
  return Prisma.sql`(${o}."totalAmount" - ${o}."tipAmount")`;
}

/** SQL: tip of one order that still counts as a kitchen pass-through (0 when the order was fully refunded). */
export function tipSql(orderRef = '"orders"'): Prisma.Sql {
  const o = Prisma.raw(orderRef);
  return Prisma.sql`(CASE WHEN ${o}."paymentStatus" = 'REFUNDED' THEN 0 ELSE ${o}."tipAmount" END)`;
}

/** Revenue of a loaded order row (or a Prisma `_sum` result holding totalAmount + tipAmount). */
export function revenueOf(o: { totalAmount?: number | null; tipAmount?: number | null }): number {
  return (o.totalAmount ?? 0) - (o.tipAmount ?? 0);
}
