import { BadRequestException, Injectable } from '@nestjs/common';
import { DayOfWeek, DeliveryScheduleStatus } from '@prisma/client';
import { PrismaService } from '../../../../prisma/prisma.service';
import { getIstTodayDateOnly } from '../../../../common/utils/kitchen';
import { timingProblem } from '../../../../common/utils/timing';
import { groupClosureRows, formatCalendarDay, holidayDbDate, holidayRowCalendarDay, MAX_CLOSURE_DAYS, parseCalendarDay } from '../../../../common/utils/closures';
import { getIstCalendarDate } from '../../../../common/utils/kitchen';
import { CreateClosureDto, UpdateDayHoursDto, UpsertHolidayDto } from './dto/operating-hours.dto';

const ALL_DAYS: DayOfWeek[] = [
  DayOfWeek.MONDAY,
  DayOfWeek.TUESDAY,
  DayOfWeek.WEDNESDAY,
  DayOfWeek.THURSDAY,
  DayOfWeek.FRIDAY,
  DayOfWeek.SATURDAY,
  DayOfWeek.SUNDAY,
];

const HOLIDAY_WINDOW_DAYS = 60;
const IST_OFFSET_MIN = 330;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Deliveries skipped by a closure carry this prefix so removing the closure restores only those. */
export const CLOSURE_SKIP_PREFIX = 'Kitchen closed';

type SessionPairs = { session1Start?: string; session1End?: string; session2Start?: string; session2End?: string };

/**
 * The rich replacement for `Kitchen.opensAt`/`closesAt` — per-day sessions plus
 * one-off holiday overrides. Purely CRUD over `KitchenOperatingHours` /
 * `KitchenHolidayOverride`; `isKitchenOpenNow()` (common/utils/kitchen.ts) is
 * the already-tested consumer of these rows and is not touched here.
 *
 * `Kitchen.opensAt`/`closesAt` stay untouched too — they remain the legacy
 * fallback for a kitchen that hasn't been backfilled yet.
 */
@Injectable()
export class OperatingHoursService {
  constructor(private readonly prisma: PrismaService) {}

  async getWeekly(accountId: string) {
    const kitchen = await this.requireKitchen(accountId);
    await this.backfillIfEmpty(kitchen.id, kitchen.opensAt, kitchen.closesAt);

    const today = getIstTodayDateOnly();
    const windowEnd = new Date(today.getTime() + HOLIDAY_WINDOW_DAYS * DAY_MS);

    const [weekly, holidays] = await Promise.all([
      this.prisma.kitchenOperatingHours.findMany({
        where: { kitchenId: kitchen.id },
        orderBy: { dayOfWeek: 'asc' }, // Postgres native enum order matches declaration order: MON..SUN
      }),
      this.prisma.kitchenHolidayOverride.findMany({
        where: { kitchenId: kitchen.id, date: { gte: today, lte: windowEnd } },
        orderBy: { date: 'asc' },
      }),
    ]);

    const serialized = holidays.map((h) => this.serializeHoliday(h));
    return { weekly, holidays: serialized, closures: this.groupClosures(serialized) };
  }

  async updateDay(accountId: string, dayOfWeek: DayOfWeek, dto: UpdateDayHoursDto) {
    const kitchen = await this.requireKitchen(accountId);
    this.assertSessionPairs(dto);
    this.assertTimings(dto, dto.isOvernight ?? false);

    return this.prisma.kitchenOperatingHours.upsert({
      where: { kitchenId_dayOfWeek: { kitchenId: kitchen.id, dayOfWeek } },
      update: {
        isClosed: dto.isClosed,
        isOvernight: dto.isOvernight ?? false,
        session1Start: dto.session1Start ?? null,
        session1End: dto.session1End ?? null,
        session2Start: dto.session2Start ?? null,
        session2End: dto.session2End ?? null,
      },
      create: {
        kitchenId: kitchen.id,
        dayOfWeek,
        isOvernight: dto.isOvernight ?? false,
        isClosed: dto.isClosed,
        session1Start: dto.session1Start ?? null,
        session1End: dto.session1End ?? null,
        session2Start: dto.session2Start ?? null,
        session2End: dto.session2End ?? null,
      },
    });
  }

  async upsertHoliday(accountId: string, dto: UpsertHolidayDto) {
    const kitchen = await this.requireKitchen(accountId);
    this.assertSessionPairs(dto);
    if (!dto.isClosed) this.assertTimings(dto, dto.isOvernight ?? false);
    const date = this.parseIstDateOnly(dto.date);

    const row = await this.prisma.kitchenHolidayOverride.upsert({
      where: { kitchenId_date: { kitchenId: kitchen.id, date } },
      update: {
        isClosed: dto.isClosed,
        session1Start: dto.session1Start ?? null,
        session1End: dto.session1End ?? null,
        session2Start: dto.session2Start ?? null,
        session2End: dto.session2End ?? null,
        note: dto.note ?? null,
      },
      create: {
        kitchenId: kitchen.id,
        date,
        isClosed: dto.isClosed,
        session1Start: dto.session1Start ?? null,
        session1End: dto.session1End ?? null,
        session2Start: dto.session2Start ?? null,
        session2End: dto.session2End ?? null,
        note: dto.note ?? null,
      },
    });
    return this.serializeHoliday(row);
  }

  /** A kitchen can always fall back to its regular weekly schedule for that day. */
  async removeHoliday(accountId: string, dateStr: string) {
    const kitchen = await this.requireKitchen(accountId);
    const date = this.parseIstDateOnly(dateStr);
    await this.prisma.kitchenHolidayOverride.deleteMany({ where: { kitchenId: kitchen.id, date } });
    return { date: dateStr };
  }

  /**
   * "Closed from 12 Nov to 14 Nov" — stored as one closed `KitchenHolidayOverride` per day, which every
   * existing open/closed check (cart, checkout, kitchen cards) already honours. Scheduled subscription
   * deliveries in the range are marked SKIPPED, the same status a kitchen-initiated skip uses.
   */
  async createClosure(accountId: string, dto: CreateClosureDto) {
    const kitchen = await this.requireKitchen(accountId);
    const { from, to } = this.parseClosureRange(dto.from, dto.to);
    const note = dto.message?.trim() || null;
    const days: Date[] = [];
    for (let d = from; d.getTime() <= to.getTime(); d = new Date(d.getTime() + DAY_MS)) days.push(d);

    await this.prisma.$transaction([
      ...days.map((day) => {
        const date = holidayDbDate(day);
        return this.prisma.kitchenHolidayOverride.upsert({
          where: { kitchenId_date: { kitchenId: kitchen.id, date } },
          update: { isClosed: true, session1Start: null, session1End: null, session2Start: null, session2End: null, note },
          create: { kitchenId: kitchen.id, date, isClosed: true, note },
        });
      }),
      this.prisma.subscriptionDelivery.updateMany({
        where: { subscription: { kitchenId: kitchen.id }, status: DeliveryScheduleStatus.SCHEDULED, date: { gte: from, lte: to } },
        data: { status: DeliveryScheduleStatus.SKIPPED, skipReason: this.closureSkipReason(note) },
      }),
    ]);
    return { from: formatCalendarDay(from), to: formatCalendarDay(to), message: note, days: days.length };
  }

  async removeClosure(accountId: string, fromStr: string, toStr: string) {
    const kitchen = await this.requireKitchen(accountId);
    const from = parseCalendarDay(fromStr);
    const to = parseCalendarDay(toStr);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to < from) throw new BadRequestException('Invalid date range');
    if ((to.getTime() - from.getTime()) / DAY_MS > MAX_CLOSURE_DAYS) throw new BadRequestException(`A closure can span at most ${MAX_CLOSURE_DAYS} days`);
    const removed = await this.prisma.$transaction([
      this.prisma.kitchenHolidayOverride.deleteMany({
        where: { kitchenId: kitchen.id, isClosed: true, date: { gte: holidayDbDate(from), lte: holidayDbDate(to) } },
      }),
      // Deliveries this closure skipped come back (only ones it skipped itself, never a manual skip).
      this.prisma.subscriptionDelivery.updateMany({
        where: {
          subscription: { kitchenId: kitchen.id },
          status: DeliveryScheduleStatus.SKIPPED,
          skipReason: { startsWith: CLOSURE_SKIP_PREFIX },
          date: { gte: from, lte: to },
        },
        data: { status: DeliveryScheduleStatus.SCHEDULED, skipReason: null },
      }),
    ]);
    return { from: fromStr, to: toStr, daysRemoved: removed[0].count };
  }

  private closureSkipReason(note: string | null) {
    return `${CLOSURE_SKIP_PREFIX}${note ? ` - ${note}` : ''}`.slice(0, 250);
  }

  private groupClosures(rows: Array<{ date: string; isClosed: boolean; note: string | null }>) {
    return groupClosureRows(rows);
  }

  private parseClosureRange(fromStr: string, toStr: string) {
    const from = parseCalendarDay(fromStr);
    const to = parseCalendarDay(toStr);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || formatCalendarDay(from) !== fromStr || formatCalendarDay(to) !== toStr) {
      throw new BadRequestException('Enter real calendar dates');
    }
    const today = getIstCalendarDate();
    if (from < today) throw new BadRequestException('A closure cannot start in the past');
    if (to < from) throw new BadRequestException('The last closed day must be on or after the first');
    if ((to.getTime() - today.getTime()) / DAY_MS > MAX_CLOSURE_DAYS) {
      throw new BadRequestException(`You can schedule a closure up to ${MAX_CLOSURE_DAYS} days ahead`);
    }
    return { from, to };
  }

  private assertTimings(dto: SessionPairs & { isClosed?: boolean }, overnight: boolean) {
    if (dto.isClosed) return;
    for (const [s, e] of [[dto.session1Start, dto.session1End], [dto.session2Start, dto.session2End]] as const) {
      if (!s || !e) continue;
      const problem = timingProblem(s, e, overnight);
      if (problem) throw new BadRequestException(problem);
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // INTERNAL
  // ──────────────────────────────────────────────────────────────────────────

  private async backfillIfEmpty(kitchenId: string, opensAt: string, closesAt: string) {
    const existingCount = await this.prisma.kitchenOperatingHours.count({ where: { kitchenId } });
    if (existingCount > 0) return;

    await this.prisma.kitchenOperatingHours.createMany({
      data: ALL_DAYS.map((dayOfWeek) => ({
        kitchenId,
        dayOfWeek,
        isClosed: false,
        session1Start: opensAt,
        session1End: closesAt,
        session2Start: null,
        session2End: null,
      })),
      skipDuplicates: true,
    });
  }

  private assertSessionPairs(dto: SessionPairs) {
    const pairs: Array<[keyof SessionPairs, keyof SessionPairs]> = [
      ['session1Start', 'session1End'],
      ['session2Start', 'session2End'],
    ];
    for (const [startKey, endKey] of pairs) {
      if ((dto[startKey] !== undefined) !== (dto[endKey] !== undefined)) {
        throw new BadRequestException(`${startKey} and ${endKey} must be set together, or not at all`);
      }
    }
  }

  private async requireKitchen(accountId: string) {
    const kitchen = await this.prisma.kitchen.findUnique({
      where: { accountId },
      select: { id: true, opensAt: true, closesAt: true },
    });
    if (!kitchen) throw new BadRequestException('Complete onboarding to create your kitchen first');
    return kitchen;
  }

  /**
   * Converts a partner-supplied "YYYY-MM-DD" (an IST calendar date) into the
   * same UTC-instant convention `getIstTodayDateOnly()` uses, so equality and
   * range comparisons against it (and against rows written by it) stay
   * consistent regardless of the server's own timezone.
   */
  private parseIstDateOnly(dateStr: string): Date {
    const [y, m, d] = dateStr.slice(0, 10).split('-').map(Number);
    return new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1, 0, 0, 0) - IST_OFFSET_MIN * 60_000);
  }

  /**
   * Inverse of `parseIstDateOnly`. `@db.Date` columns carry no timezone, so
   * once the IST-shifted instant above round-trips through Postgres it reads
   * back as UTC-midnight of the *previous* UTC calendar day (the 5.5h
   * subtraction always crosses midnight). Adding a day back recovers the
   * calendar date the partner actually typed, and this is the only place
   * that matters — every WHERE clause above compares instants directly
   * (verified self-consistent), this just fixes what the API returns.
   */
  private serializeHoliday<T extends { date: Date }>(row: T): Omit<T, 'date'> & { date: string } {
    const { date, ...rest } = row;
    return { ...rest, date: new Date(date.getTime() + DAY_MS).toISOString().slice(0, 10) };
  }
}
