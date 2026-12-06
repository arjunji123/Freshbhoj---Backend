import { BadRequestException, Injectable } from '@nestjs/common';
import { OrderStatus } from '@prisma/client';
import { PrismaService } from '../../../../prisma/prisma.service';
import { toCsv } from '../../../admin/common/csv';
import { commissionBaseToNet, resolveCommissionPercent } from '../../../../common/utils/commission';
import { formatCalendarDay, parseCalendarDay } from '../../../../common/utils/closures';
import { istMidnightUtcOf } from '../../../../common/utils/kitchen';

const DAY_MS = 86_400_000;
const MAX_RANGE_DAYS = 366;
const MAX_ROWS = 10_000;

export interface Row {
  date: string;
  type: 'ORDER' | 'PAYOUT';
  reference: string;
  itemsTotal: number | null;
  discount: number | null;
  commissionBase: number | null;
  commissionPercent: number | null;
  commission: number | null;
  /** Customer tip on this order: passes 100% to the kitchen (no commission) and is included in `amount`. */
  tip: number | null;
  amount: number;
  paymentMethod: string | null;
  status: string;
}

/** Earnings + payouts for a date range (IST), as rows, totals and ready-to-save CSV text. */
@Injectable()
export class EarningsExportService {
  constructor(private readonly prisma: PrismaService) {}

  async export(accountId: string, from: string, to: string) {
    const kitchen = await this.prisma.kitchen.findUnique({
      where: { accountId },
      select: { id: true, name: true, commissionPercentOverride: true },
    });
    if (!kitchen) throw new BadRequestException('Complete onboarding to create your kitchen first');

    const fromDay = parseCalendarDay(from);
    const toDay = parseCalendarDay(to);
    if (Number.isNaN(fromDay.getTime()) || Number.isNaN(toDay.getTime()) || formatCalendarDay(fromDay) !== from || formatCalendarDay(toDay) !== to) {
      throw new BadRequestException('Enter real calendar dates (YYYY-MM-DD)');
    }
    if (toDay < fromDay) throw new BadRequestException('The end date must be on or after the start date');
    if ((toDay.getTime() - fromDay.getTime()) / DAY_MS >= MAX_RANGE_DAYS) throw new BadRequestException('Pick a range of at most one year');

    // IST day boundaries expressed as real instants.
    const start = istMidnightUtcOf(fromDay);
    const end = new Date(istMidnightUtcOf(toDay).getTime() + DAY_MS);
    const istDay = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);

    const [orders, payouts] = await Promise.all([
      this.prisma.order.findMany({
        where: { kitchenId: kitchen.id, status: OrderStatus.DELIVERED, OR: [{ deliveredAt: { gte: start, lt: end } }, { deliveredAt: null, createdAt: { gte: start, lt: end } }] },
        orderBy: { createdAt: 'asc' },
        take: MAX_ROWS,
        select: { orderNumber: true, itemsTotal: true, discount: true, tipAmount: true, paymentStatus: true, commissionPercent: true, paymentMethod: true, createdAt: true, deliveredAt: true },
      }),
      this.prisma.payout.findMany({
        where: { accountId, status: 'PAID', paidAt: { gte: start, lt: end } },
        orderBy: { paidAt: 'asc' },
        take: MAX_ROWS,
        select: { id: true, amount: true, paidAt: true, transferRef: true, status: true },
      }),
    ]);

    const rows: Row[] = [
      ...orders.map((o): Row => {
        const pct = o.commissionPercent != null ? Number(o.commissionPercent) : resolveCommissionPercent(kitchen.commissionPercentOverride);
        const base = Math.max(0, o.itemsTotal - o.discount);
        const net = commissionBaseToNet(base, pct);
        const tip = o.paymentStatus === 'REFUNDED' ? 0 : o.tipAmount;
        return {
          date: istDay(o.deliveredAt ?? o.createdAt), type: 'ORDER', reference: `#${o.orderNumber}`, itemsTotal: o.itemsTotal, discount: o.discount,
          commissionBase: base, commissionPercent: pct, commission: base - net, tip, amount: net + tip, paymentMethod: o.paymentMethod, status: 'DELIVERED',
        };
      }),
      ...payouts.map((p): Row => ({
        date: istDay(p.paidAt!), type: 'PAYOUT', reference: p.transferRef ?? p.id.slice(0, 8), itemsTotal: null, discount: null, commissionBase: null,
        commissionPercent: null, commission: null, tip: null, amount: -p.amount, paymentMethod: null, status: p.status,
      })),
    ].sort((a, b) => a.date.localeCompare(b.date));

    const orderRows = rows.filter((r) => r.type === 'ORDER');
    const totals = {
      orders: orderRows.length,
      itemsTotal: orderRows.reduce((s, r) => s + (r.itemsTotal ?? 0), 0),
      commission: orderRows.reduce((s, r) => s + (r.commission ?? 0), 0),
      tips: orderRows.reduce((s, r) => s + (r.tip ?? 0), 0),
      netEarnings: orderRows.reduce((s, r) => s + r.amount, 0),
      paidOut: payouts.reduce((s, p) => s + p.amount, 0),
    };

    const csv = toCsv(rows, [
      { header: 'Date (IST)', value: (r) => r.date },
      { header: 'Type', value: (r) => r.type },
      { header: 'Reference', value: (r) => r.reference },
      { header: 'Items total (Rs)', value: (r) => r.itemsTotal },
      { header: 'Discount (Rs)', value: (r) => r.discount },
      { header: 'Commission base (Rs)', value: (r) => r.commissionBase },
      { header: 'Commission %', value: (r) => r.commissionPercent },
      { header: 'Commission (Rs)', value: (r) => r.commission },
      { header: 'Tip (Rs)', value: (r) => r.tip },
      { header: 'Net amount (Rs)', value: (r) => r.amount },
      { header: 'Payment method', value: (r) => r.paymentMethod },
      { header: 'Status', value: (r) => r.status },
    ]);
    const safeName = kitchen.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'kitchen';
    return { from, to, filename: `freshbhoj-earnings-${safeName}-${from}-to-${to}.csv`, totals, rows, csv };
  }
}
