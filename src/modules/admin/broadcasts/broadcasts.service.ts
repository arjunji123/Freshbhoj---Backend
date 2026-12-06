import { ConflictException, HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Broadcast, NotificationCategory, Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { normalizePhone } from '../../../common/utils/phone';
import { demoKitchenWhere } from '../../../common/utils/demo';
import { PushService, PushStats } from '../../platform/push/push.service';
import { AdminBadRequest, buildOrderBy, dateRangeFilter, paginate } from '../common';
import { AdminAuditService } from '../audit/admin-audit.service';
import { BroadcastAudienceService, BroadcastSegment, CONFIRM_THRESHOLD } from './broadcast-audience.service';
import { AudienceFields, BROADCAST_SORT, CreateBroadcastDto, ListBroadcastsQuery, TestBroadcastDto } from './broadcasts.dto';

const CHUNK = 500;
/** A broadcast stuck in SENDING longer than this (crashed worker) may be picked up again; deliveries are de-duplicated. */
const STALE_SENDING_MS = 10 * 60_000;
const MAX_SCHEDULE_AHEAD_MS = 90 * 86_400_000;

/** Internal paths a deep link may open. Customers and kitchens have disjoint sets. */
const CUSTOMER_LINK = /^\/(k\/[a-z0-9-]{1,80}|meal\/[A-Za-z0-9-]{1,80}|category\/[a-z0-9-]{1,80}|orders(\/[A-Za-z0-9-]{1,80})?|subscriptions(\/[A-Za-z0-9-]{1,80})?|wallet|cart|explore|feed|referral|notifications|profile)$/;
const KITCHEN_LINK = /^\/partner\/(dashboard|orders|notifications|menu|reviews|payouts|subscriptions)$/;

export function maxBroadcastsPerDay(config: ConfigService): number {
  const n = Number(config.get<string>('BROADCAST_MAX_PER_DAY') ?? process.env.BROADCAST_MAX_PER_DAY);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 10;
}

type SendResult = { claimed: boolean; broadcast: Broadcast | null };

@Injectable()
export class BroadcastsService {
  private readonly logger = new Logger(BroadcastsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audiences: BroadcastAudienceService,
    private readonly push: PushService,
    private readonly audit: AdminAuditService,
    private readonly config: ConfigService,
  ) {}

  // ── Preview ──────────────────────────────────────────────────────────────
  async preview(f: AudienceFields) {
    const segment = this.audiences.normalize(f);
    return { audience: f.audience, segment, ...(await this.audiences.preview(segment)), pushEnabled: this.push.enabled };
  }

  // ── Create (+ send immediately unless scheduled) ─────────────────────────
  async create(dto: CreateBroadcastDto) {
    const segment = this.audiences.normalize(dto);
    const deepLink = await this.validateDeepLink(dto.deepLink, dto.audience);
    const now = new Date();
    let scheduledAt = now;
    if (dto.sendAt) {
      scheduledAt = new Date(dto.sendAt);
      if (scheduledAt.getTime() > now.getTime() + MAX_SCHEDULE_AHEAD_MS) throw AdminBadRequest.invalidField('sendAt', 'cannot be more than 90 days ahead');
      // A few minutes in the past is "now" (clock skew / slow form); further back is a mistake.
      if (scheduledAt.getTime() < now.getTime() - 5 * 60_000) throw AdminBadRequest.invalidField('sendAt', 'is in the past');
      if (scheduledAt.getTime() < now.getTime()) scheduledAt = now;
    }

    const preview = await this.audiences.preview(segment);
    if (preview.total === 0) throw AdminBadRequest.conflict('No one matches this audience');
    if (preview.total > CONFIRM_THRESHOLD && dto.confirmAudience !== preview.total) {
      throw new HttpException(
        {
          statusCode: HttpStatus.CONFLICT,
          code: 'CONFIRM_REQUIRED',
          message: `This will reach ${preview.total} people. Confirm by sending again with confirmAudience=${preview.total}.`,
          audienceSize: preview.total,
        },
        HttpStatus.CONFLICT,
      );
    }

    const limit = maxBroadcastsPerDay(this.config);
    const since = new Date(now.getTime() - 24 * 3_600_000);
    // Atomic enough: creation + count in one transaction so two simultaneous creates cannot both slip past the cap.
    const created = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(724001)`;
      const used = await tx.broadcast.count({ where: { createdAt: { gte: since }, status: { not: 'CANCELLED' } } });
      if (used >= limit) {
        throw new HttpException(
          { statusCode: 429, code: 'BROADCAST_RATE_LIMIT', message: `Daily broadcast limit reached (${limit} per 24 hours). Try again later or cancel a scheduled one.` },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      return tx.broadcast.create({
        data: {
          title: dto.title.trim(), body: dto.body.trim(), deepLink, audience: dto.audience,
          segment: segment as unknown as Prisma.InputJsonValue, kind: dto.kind ?? 'PROMOTION', scheduledAt, targetedCount: preview.total,
        },
      });
    });

    await this.audit.log({
      action: 'broadcast.create', entityType: 'Broadcast', entityId: created.id,
      summary: `Broadcast "${created.title}" to ${created.audience} (${preview.total}) ${dto.sendAt && scheduledAt > now ? `scheduled for ${scheduledAt.toISOString()}` : 'sent now'}`,
      metadata: { audience: created.audience, segment, audienceSize: preview.total, kind: created.kind },
    });

    if (scheduledAt.getTime() <= now.getTime()) {
      const res = await this.send(created.id);
      return this.toDto(res.broadcast ?? created);
    }
    return this.toDto(created);
  }

  // ── Send / cancel ────────────────────────────────────────────────────────
  async sendNow(id: string) {
    const b = await this.require(id);
    if (b.status !== 'SCHEDULED') throw AdminBadRequest.conflict(`Cannot send a broadcast that is ${b.status}`);
    // Pull the schedule forward so the atomic claim below accepts it.
    await this.prisma.broadcast.updateMany({ where: { id, status: 'SCHEDULED' }, data: { scheduledAt: new Date() } });
    const res = await this.send(id);
    if (!res.claimed) throw new ConflictException('This broadcast was already picked up');
    await this.audit.log({ action: 'broadcast.send-now', entityType: 'Broadcast', entityId: id, summary: `Sent broadcast "${b.title}" now` });
    return this.toDto(res.broadcast!);
  }

  async cancel(id: string) {
    const b = await this.require(id);
    const res = await this.prisma.broadcast.updateMany({ where: { id, status: 'SCHEDULED' }, data: { status: 'CANCELLED' } });
    if (res.count === 0) throw AdminBadRequest.conflict(`Only a scheduled broadcast can be cancelled (this one is ${b.status})`);
    return this.toDto(await this.require(id));
  }

  /** Cron entry: sends every broadcast that is due. Idempotent: each is claimed atomically, so overlapping runs never double-send. */
  async runDue(limit = 10) {
    const now = new Date();
    const due = await this.prisma.broadcast.findMany({
      where: { OR: [{ status: 'SCHEDULED', scheduledAt: { lte: now } }, { status: 'SENDING', startedAt: { lt: new Date(now.getTime() - STALE_SENDING_MS) } }] },
      orderBy: { scheduledAt: 'asc' },
      take: limit,
      select: { id: true },
    });
    let sent = 0;
    for (const { id } of due) {
      const res = await this.send(id);
      if (res.claimed) sent += 1;
    }
    return { due: due.length, sent };
  }

  /** Claims and delivers one broadcast. */
  async send(id: string): Promise<SendResult> {
    const now = new Date();
    const claim = await this.prisma.broadcast.updateMany({
      where: {
        id,
        OR: [{ status: 'SCHEDULED', scheduledAt: { lte: now } }, { status: 'SENDING', startedAt: { lt: new Date(now.getTime() - STALE_SENDING_MS) } }],
      },
      data: { status: 'SENDING', startedAt: now },
    });
    if (claim.count === 0) return { claimed: false, broadcast: await this.prisma.broadcast.findUnique({ where: { id } }) };

    const b = await this.require(id);
    const segment = b.segment as unknown as BroadcastSegment;
    const totals = { pushSent: 0, pushFailed: 0, pushSkipped: 0 };
    const add = (s: PushStats) => { totals.pushSent += s.sent; totals.pushFailed += s.failed; totals.pushSkipped += s.skipped; };
    const payloadData = { type: 'BROADCAST', broadcastId: b.id };
    try {
      if (segment.customers) {
        const ids = await this.audiences.customerIds(segment.customers);
        for (let i = 0; i < ids.length; i += CHUNK) {
          const chunk = ids.slice(i, i + CHUNK);
          // Only people who do not have it yet: a retried/stale run must not notify twice.
          const have = new Set((await this.prisma.customerNotification.findMany({ where: { broadcastId: id, userId: { in: chunk } }, select: { userId: true } })).map((r) => r.userId));
          const fresh = chunk.filter((u) => !have.has(u));
          if (!fresh.length) continue;
          await this.prisma.customerNotification.createMany({
            data: fresh.map((userId) => ({ userId, broadcastId: id, title: b.title, body: b.body, deepLink: b.deepLink })),
            skipDuplicates: true,
          });
          add(await this.push.sendToUsers(fresh, b.kind === 'SERVICE' ? 'SERVICE' : 'PROMOTION', { title: b.title, body: b.body, deepLink: b.deepLink ?? undefined, data: payloadData }));
        }
      }
      if (segment.kitchens) {
        const ids = await this.audiences.kitchenAccountIds(segment.kitchens);
        for (let i = 0; i < ids.length; i += CHUNK) {
          const chunk = ids.slice(i, i + CHUNK);
          const have = new Set(
            (await this.prisma.notification.findMany({ where: { accountId: { in: chunk }, data: { path: ['broadcastId'], equals: id } }, select: { accountId: true } })).map((r) => r.accountId),
          );
          const fresh = chunk.filter((a) => !have.has(a));
          if (!fresh.length) continue;
          await this.prisma.notification.createMany({
            data: fresh.map((accountId) => ({
              accountId, category: NotificationCategory.GENERAL, title: b.title, body: b.body,
              data: { broadcast: true, broadcastId: id, ...(b.deepLink && { deepLink: b.deepLink }) } as Prisma.InputJsonValue,
            })),
          });
          add(await this.push.sendToAccounts(fresh, { title: b.title, body: b.body, deepLink: b.deepLink ?? undefined, data: payloadData }));
        }
      }
      const [customerRows, kitchenRows] = await Promise.all([
        this.prisma.customerNotification.count({ where: { broadcastId: id } }),
        this.prisma.notification.count({ where: { data: { path: ['broadcastId'], equals: id } } }),
      ]);
      const done = await this.prisma.broadcast.update({
        where: { id },
        data: {
          status: 'SENT', sentAt: new Date(), inAppCount: customerRows + kitchenRows, error: null,
          pushSent: { increment: totals.pushSent }, pushFailed: { increment: totals.pushFailed }, pushSkipped: { increment: totals.pushSkipped },
        },
      });
      return { claimed: true, broadcast: done };
    } catch (err) {
      this.logger.error(`Broadcast ${id} failed: ${err instanceof Error ? err.message : err}`);
      const failed = await this.prisma.broadcast.update({
        where: { id },
        data: {
          status: 'FAILED', error: String(err instanceof Error ? err.message : err).slice(0, 300),
          pushSent: { increment: totals.pushSent }, pushFailed: { increment: totals.pushFailed }, pushSkipped: { increment: totals.pushSkipped },
        },
      });
      return { claimed: true, broadcast: failed };
    }
  }

  // ── Test send ────────────────────────────────────────────────────────────
  /** Sends a clearly-marked test to one real account (matched by phone) without creating a Broadcast row or counting toward the daily cap. */
  async testSend(dto: TestBroadcastDto) {
    const phone = normalizePhone(dto.phone);
    const variants = [phone];
    const [user, account] = await Promise.all([
      this.prisma.user.findFirst({ where: { phone: { in: variants }, status: { notIn: ['BANNED', 'DELETED'] } }, select: { id: true } }),
      this.prisma.kitchenAccount.findFirst({ where: { phone: { in: variants }, status: { not: 'DELETED' } }, select: { id: true } }),
    ]);
    if (!user && !account) throw AdminBadRequest.notFound('No customer or kitchen partner with that phone');
    const deepLink = await this.validateDeepLink(dto.deepLink, user && !account ? 'CUSTOMERS' : account && !user ? 'KITCHENS' : 'BOTH');
    const title = `[Test] ${dto.title.trim()}`.slice(0, 80);
    const body = dto.body.trim();
    const out = { customer: null as null | { inApp: boolean; push: PushStats }, kitchen: null as null | { inApp: boolean; push: PushStats } };
    if (user) {
      await this.prisma.customerNotification.create({ data: { userId: user.id, title, body, deepLink } });
      out.customer = { inApp: true, push: await this.push.sendToUsers([user.id], 'SERVICE', { title, body, deepLink: deepLink ?? undefined, data: { type: 'BROADCAST_TEST' } }) };
    }
    if (account) {
      await this.prisma.notification.create({ data: { accountId: account.id, category: NotificationCategory.GENERAL, title, body, data: { broadcast: true, test: true, ...(deepLink && { deepLink }) } } });
      out.kitchen = { inApp: true, push: await this.push.sendToAccounts([account.id], { title, body, deepLink: deepLink ?? undefined, data: { type: 'BROADCAST_TEST' } }) };
    }
    return { ...out, pushEnabled: this.push.enabled };
  }

  // ── Reads ────────────────────────────────────────────────────────────────
  async list(q: ListBroadcastsQuery) {
    const range = dateRangeFilter(q.from, q.to);
    const where: Prisma.BroadcastWhereInput = {
      ...(q.status && { status: q.status }),
      ...(q.audience && { audience: q.audience }),
      ...(range && { createdAt: range }),
      ...(q.q && { OR: [{ title: { contains: q.q, mode: 'insensitive' } }, { body: { contains: q.q, mode: 'insensitive' } }] }),
    };
    const res = await paginate(this.prisma.broadcast, { where, orderBy: buildOrderBy(q, BROADCAST_SORT) }, q, (b) => this.toDto(b));
    const [used, scheduled] = await Promise.all([
      this.prisma.broadcast.count({ where: { createdAt: { gte: new Date(Date.now() - 24 * 3_600_000) }, status: { not: 'CANCELLED' } } }),
      this.prisma.broadcast.count({ where: { status: 'SCHEDULED' } }),
    ]);
    return { ...res, summary: { usedLast24h: used, dailyLimit: maxBroadcastsPerDay(this.config), scheduled, pushEnabled: this.push.enabled } };
  }

  async get(id: string) {
    return this.toDto(await this.require(id));
  }

  // ── Helpers ──────────────────────────────────────────────────────────────
  private async require(id: string) {
    if (!/^[0-9a-fA-F-]{36}$/.test(id)) throw AdminBadRequest.notFound('Broadcast', id);
    const b = await this.prisma.broadcast.findUnique({ where: { id } });
    if (!b) throw AdminBadRequest.notFound('Broadcast', id);
    return b;
  }

  /** Whitelisted in-app paths only; a kitchen link must resolve to a kitchen customers can actually open. */
  async validateDeepLink(link: string | undefined, audience: string): Promise<string | null> {
    const v = link?.trim();
    if (!v) return null;
    if (audience === 'BOTH') throw AdminBadRequest.invalidField('deepLink', 'deep links need a single audience (customers or kitchens)');
    const re = audience === 'KITCHENS' ? KITCHEN_LINK : CUSTOMER_LINK;
    if (!re.test(v)) {
      throw AdminBadRequest.invalidField(
        'deepLink',
        audience === 'KITCHENS'
          ? 'must be one of /partner/dashboard, /partner/orders, /partner/notifications, /partner/menu, /partner/reviews, /partner/payouts, /partner/subscriptions'
          : 'must be an in-app path such as /k/<kitchen-slug>, /orders, /subscriptions, /wallet, /explore, /referral (no external URLs)',
      );
    }
    const kitchen = /^\/k\/([a-z0-9-]+)$/.exec(v);
    if (kitchen) {
      const ok = await this.prisma.kitchen.count({ where: { slug: kitchen[1], status: 'ACTIVE', ...demoKitchenWhere() } });
      if (!ok) throw AdminBadRequest.invalidField('deepLink', 'that kitchen does not exist or is not live');
    }
    return v;
  }

  toDto(b: Broadcast) {
    return {
      id: b.id, title: b.title, body: b.body, deepLink: b.deepLink, audience: b.audience, segment: b.segment, kind: b.kind,
      status: b.status, scheduledAt: b.scheduledAt, startedAt: b.startedAt, sentAt: b.sentAt, createdAt: b.createdAt,
      error: b.error, createdBy: b.createdBy,
      stats: { targeted: b.targetedCount, inApp: b.inAppCount, pushSent: b.pushSent, pushFailed: b.pushFailed, pushSkipped: b.pushSkipped },
    };
  }
}
