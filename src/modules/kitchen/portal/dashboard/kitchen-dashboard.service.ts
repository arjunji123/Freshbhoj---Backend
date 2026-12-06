import { sqlUtc } from '../../../../common/utils/sql-time';
import { BadRequestException, Injectable } from '@nestjs/common';
import { ratingOrNull } from '../../../../common/utils/rating';
import { OrderStatus } from '@prisma/client';
import { PrismaService } from '../../../../prisma/prisma.service';
import { ACTIVE_STATUSES } from '../../../customer/orders/orders.constants';

@Injectable()
export class KitchenDashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async getSummary(accountId: string) {
    const account = await this.prisma.kitchenAccount.findUniqueOrThrow({
      where: { id: accountId },
      select: { status: true },
    });

    const kitchen = await this.prisma.kitchen.findUnique({ where: { accountId } });
    if (!kitchen) throw new BadRequestException('Complete onboarding to create your kitchen first');

    const { start: startOfDay } = this.getIstDayBounds(0);

    const weeklyRevenueDays = Array.from({ length: 7 }, (_, i) => 6 - i).map((daysAgo) =>
      this.getIstDayBounds(daysAgo),
    );

    const weekStart = weeklyRevenueDays[0].start;
    const weekEnd = weeklyRevenueDays[weeklyRevenueDays.length - 1].end;

    const [todayAgg, activeOrderCount, allTimeAgg, activeMealCount, pendingDocument, weeklyRows] = await Promise.all([
      // Unpaid / cancelled orders never became business: keep them out of today's numbers.
      this.prisma.order.aggregate({
        where: { kitchenId: kitchen.id, createdAt: { gte: startOfDay }, status: { notIn: [OrderStatus.PENDING_PAYMENT, OrderStatus.CANCELLED] } },
        _count: { _all: true },
        _sum: { totalAmount: true },
      }),
      this.prisma.order.count({
        where: { kitchenId: kitchen.id, status: { in: ACTIVE_STATUSES } },
      }),
      this.prisma.order.aggregate({
        where: { kitchenId: kitchen.id, status: OrderStatus.DELIVERED },
        _count: { _all: true },
        _sum: { totalAmount: true },
      }),
      this.prisma.meal.count({ where: { kitchenId: kitchen.id, isAvailable: true } }),
      this.prisma.kitchenDocument.findFirst({
        where: { accountId, status: 'REJECTED' },
        select: { type: true, remarks: true },
      }),
      // One grouped query for the 7-day chart instead of seven aggregates.
      this.prisma.$queryRaw<{ d: string; revenue: number }[]>`
        SELECT to_char((("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d,
               COALESCE(SUM("totalAmount"), 0)::int AS revenue
        FROM "orders"
        WHERE "kitchenId" = ${kitchen.id} AND "status" = 'DELIVERED'::"OrderStatus"
          AND "createdAt" >= ${sqlUtc(weekStart)} AND "createdAt" < ${sqlUtc(weekEnd)}
        GROUP BY 1`,
    ]);
    const weeklyByDay = new Map(weeklyRows.map((r) => [r.d, Number(r.revenue)]));

    const actionNeeded = pendingDocument
      ? `Your ${pendingDocument.type} document was rejected${pendingDocument.remarks ? `: ${pendingDocument.remarks}` : ''}. Please re-upload it.`
      : null;

    return {
      accountStatus: account.status,
      isAcceptingOrders: kitchen.isAcceptingOrders,
      today: {
        orderCount: todayAgg._count._all,
        activeOrderCount,
        revenue: todayAgg._sum.totalAmount ?? 0,
      },
      allTime: {
        orderCount: allTimeAgg._count._all,
        revenue: allTimeAgg._sum.totalAmount ?? 0,
        rating: ratingOrNull(kitchen.rating),
        ratingCount: kitchen.ratingCount,
        followerCount: kitchen.followerCount,
        activeMealCount,
      },
      weeklyRevenue: weeklyRevenueDays.map(({ start }) => {
        const date = this.toIstDateString(start);
        return { date, revenue: weeklyByDay.get(date) ?? 0 };
      }),
      actionNeeded,
    };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // INTERNAL
  // ──────────────────────────────────────────────────────────────────────────

  /**
   * The IST calendar day `daysAgo` days back, as a UTC instant range —
   * correct regardless of the server process's own timezone (Vercel runs
   * UTC, so a naive `setHours(0,0,0,0)` would start "today" at 5:30am IST).
   * Same correction as `isKitchenOpenNow` in `common/utils/kitchen.ts`.
   */
  private getIstDayBounds(daysAgo: number): { start: Date; end: Date } {
    const now = new Date();
    const istNow = new Date(now.getTime() + (330 + now.getTimezoneOffset()) * 60_000);
    const startOfDayIst = new Date(istNow);
    startOfDayIst.setHours(0, 0, 0, 0);
    startOfDayIst.setDate(startOfDayIst.getDate() - daysAgo);
    const start = new Date(startOfDayIst.getTime() - (330 + now.getTimezoneOffset()) * 60_000);
    const end = new Date(start.getTime() + 24 * 60 * 60_000);
    return { start, end };
  }

  private toIstDateString(startOfDayUtc: Date): string {
    const istInstant = new Date(startOfDayUtc.getTime() + 330 * 60_000);
    return istInstant.toISOString().slice(0, 10);
  }
}
