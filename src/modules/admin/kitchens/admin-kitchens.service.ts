import { upcomingClosures } from '../../../common/utils/closures';
import { adminAgg } from '../../../common/cache/ttl-cache';
import { resolveCommissionPercent } from '../../../common/utils/commission';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  DocumentStatus, KitchenAccountStatus, KitchenOnboardingStep, KitchenStatus, OrderStatus, Prisma,
} from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { UploadService } from '../../../upload/upload.service';
import { OnboardingService } from '../../kitchen/onboarding/onboarding.service';
import { AdminBadRequest, buildOrderBy, calendarDateRangeFilter, CSV_MAX_ROWS, dateRangeFilter, paginate } from '../common';
import { insensitive, rethrowUnique } from '../common/query-helpers';
import {
  DeactivateKitchenDto, ListKitchensQuery, RejectKitchenDto, ReviewDocumentDto, SuspendKitchenDto,
  UpdateKitchenDto, UpdateOwnerDto, KITCHEN_SORT,
} from './admin-kitchens.dto';
import { revenueOf } from '../../../common/utils/revenue';

const LIST_SELECT = {
  id: true, name: true, slug: true, username: true, logoUrl: true, city: true, locality: true,
  status: true, isVerified: true, isAcceptingOrders: true, rating: true, ratingCount: true,
  followerCount: true, kitchenType: true, isDemo: true, createdAt: true,
  account: {
    select: { id: true, ownerName: true, phone: true, status: true, onboardingStep: true, rejectionReason: true, submittedAt: true, lastLoginAt: true },
  },
  owner: { select: { fullName: true, phone: true } },
  _count: { select: { meals: true, orders: true } },
} satisfies Prisma.KitchenSelect;

type ListRow = Prisma.KitchenGetPayload<{ select: typeof LIST_SELECT }>;

const num = (n: number | null | undefined) => n ?? 0;

@Injectable()
export class AdminKitchensService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly onboarding: OnboardingService,
    private readonly upload: UploadService,
  ) {}

  // ───────────────────────────── LIST ─────────────────────────────

  private buildWhere(q: ListKitchensQuery): Prisma.KitchenWhereInput {
    const and: Prisma.KitchenWhereInput[] = [];
    const range = dateRangeFilter(q.from, q.to);
    if (range) and.push({ createdAt: range });
    if (q.status) and.push({ status: q.status });
    if (q.accountStatus) {
      and.push(
        q.accountStatus === KitchenAccountStatus.REJECTED
          ? { account: { OR: [{ status: 'REJECTED' }, { status: 'ONBOARDING', rejectionReason: { not: null } }] } }
          : q.accountStatus === KitchenAccountStatus.ONBOARDING
            ? { account: { status: 'ONBOARDING', rejectionReason: null } }
            : { account: { status: q.accountStatus } },
      );
    }
    if (q.verified !== undefined) and.push({ isVerified: q.verified });
    if (q.accepting !== undefined) and.push({ isAcceptingOrders: q.accepting });
    if (q.city) and.push({ city: insensitive(q.city) });
    if (q.type) and.push({ kitchenType: q.type });
    if (q.isDemo !== undefined) and.push({ isDemo: q.isDemo });
    if (q.hasMenu !== undefined) and.push({ meals: q.hasMenu ? { some: {} } : { none: {} } });
    if (q.q?.trim()) {
      const t = q.q.trim();
      and.push({
        OR: [
          { name: insensitive(t) }, { slug: insensitive(t) }, { username: insensitive(t.replace(/^@/, '')) },
          { fssaiLicense: insensitive(t) }, { contactPhone: insensitive(t) },
          { account: { OR: [{ ownerName: insensitive(t) }, { phone: insensitive(t) }, { email: insensitive(t) }] } },
          { owner: { OR: [{ fullName: insensitive(t) }, { phone: insensitive(t) }] } },
        ],
      });
    }
    return and.length ? { AND: and } : {};
  }

  private async revenueFor(ids: string[]) {
    if (!ids.length) return new Map<string, number>();
    const rows = await this.prisma.order.groupBy({
      by: ['kitchenId'],
      where: { kitchenId: { in: ids }, status: OrderStatus.DELIVERED },
      _sum: { totalAmount: true, tipAmount: true },
    });
    return new Map(rows.map((r) => [r.kitchenId, revenueOf(r._sum)]));
  }

  private toRow(k: ListRow, revenue: Map<string, number>) {
    return {
      id: k.id, name: k.name, slug: k.slug, username: k.username, logoUrl: k.logoUrl,
      ownerName: k.account?.ownerName ?? k.owner?.fullName ?? null,
      ownerPhone: k.account?.phone ?? k.owner?.phone ?? null,
      city: k.city, locality: k.locality, kitchenType: k.kitchenType,
      status: k.status, accountStatus: k.account?.status ?? null, onboardingStep: k.account?.onboardingStep ?? null,
      rejectionReason: k.account?.rejectionReason ?? null, submittedAt: k.account?.submittedAt ?? null,
      isVerified: k.isVerified, isAcceptingOrders: k.isAcceptingOrders, isDemo: k.isDemo,
      rating: k.rating, ratingCount: k.ratingCount, followerCount: k.followerCount,
      mealsCount: k._count.meals, ordersCount: k._count.orders, revenue: revenue.get(k.id) ?? 0,
      createdAt: k.createdAt, lastLoginAt: k.account?.lastLoginAt ?? null,
    };
  }

  /** Returns mapped rows + total. `all` = CSV mode (no pagination, capped). */
  async list(q: ListKitchensQuery, all = false) {
    const where = this.buildWhere(q);
    if (q.sort && !Object.prototype.hasOwnProperty.call(KITCHEN_SORT, q.sort)) throw AdminBadRequest.invalidSort(q.sort, Object.keys(KITCHEN_SORT));
    const page = Math.max(q.page ?? 1, 1);
    const limit = all ? CSV_MAX_ROWS : Math.min(Math.max(q.limit ?? 20, 1), 100);

    // Revenue is an aggregate over orders: sort it in memory over the matching id set.
    if (q.sort === 'revenue') {
      const dir = q.order ?? 'desc';
      const ids = (await this.prisma.kitchen.findMany({ where, select: { id: true } })).map((r) => r.id);
      const rev = await this.revenueFor(ids);
      const sorted = [...ids].sort((a, b) => ((rev.get(a) ?? 0) - (rev.get(b) ?? 0)) * (dir === 'asc' ? 1 : -1) || a.localeCompare(b));
      const slice = all ? sorted.slice(0, limit) : sorted.slice((page - 1) * limit, page * limit);
      const rows = await this.prisma.kitchen.findMany({ where: { id: { in: slice } }, select: LIST_SELECT });
      const byId = new Map(rows.map((r) => [r.id, r]));
      const items = slice.map((id) => this.toRow(byId.get(id)!, rev)).filter(Boolean);
      return { items, total: ids.length, page, limit };
    }

    let orderBy: any;
    if (q.sort === 'orders' || q.sort === 'meals') {
      orderBy = [{ [q.sort]: { _count: q.order ?? 'desc' } }, { id: 'asc' }];
    } else if (q.sort === 'lastLoginAt') {
      orderBy = [{ account: { lastLoginAt: { sort: q.order ?? 'desc', nulls: 'last' } } }, { id: 'asc' }];
    } else {
      const { orders: _o, meals: _m, revenue: _r, lastLoginAt: _l, ...plain } = KITCHEN_SORT;
      orderBy = buildOrderBy(q, plain);
    }
    const [rows, total] = await Promise.all([
      this.prisma.kitchen.findMany({ where, orderBy, select: LIST_SELECT, skip: all ? 0 : (page - 1) * limit, take: limit }),
      this.prisma.kitchen.count({ where }),
    ]);
    const rev = await this.revenueFor(rows.map((r) => r.id));
    return { items: rows.map((r) => this.toRow(r, rev)), total, page, limit };
  }

  // ───────────────────────────── STATS ─────────────────────────────

  stats() {
    return adminAgg('kitchens:stats', () => this.computeStats());
  }

  private async computeStats() {
    const [byStatus, byAccount, rejected, verified, accepting, total, noMenu] = await Promise.all([
      this.prisma.kitchen.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.kitchenAccount.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.kitchenAccount.count({
        where: { OR: [{ status: 'REJECTED' }, { status: 'ONBOARDING', rejectionReason: { not: null } }] },
      }),
      this.prisma.kitchen.count({ where: { isVerified: true } }),
      this.prisma.kitchen.count({ where: { status: 'ACTIVE', isAcceptingOrders: true } }),
      this.prisma.kitchen.count(),
      this.prisma.kitchen.count({ where: { meals: { none: {} } } }),
    ]);
    const k = (s: KitchenStatus) => byStatus.find((r) => r.status === s)?._count._all ?? 0;
    const a = (s: KitchenAccountStatus) => byAccount.find((r) => r.status === s)?._count._all ?? 0;
    return {
      all: total,
      pendingReview: a('UNDER_REVIEW'),
      onboarding: a('ONBOARDING') - rejected + a('PENDING_VERIFICATION'),
      active: k('ACTIVE'),
      paused: k('PAUSED'),
      suspended: k('SUSPENDED'),
      rejected,
      kitchenPending: k('PENDING'),
      verified,
      acceptingOrders: accepting,
      withoutMenu: noMenu,
      accountsByStatus: Object.fromEntries(byAccount.map((r) => [r.status, r._count._all])),
    };
  }

  // ───────────────────────────── DETAIL ─────────────────────────────

  async detail(id: string) {
    const kitchen = await this.prisma.kitchen.findUnique({
      where: { id },
      include: {
        account: {
          include: {
            documents: { orderBy: { createdAt: 'asc' } },
            bankAccount: true,
          },
        },
        owner: { select: { id: true, fullName: true, phone: true, email: true } },
        operatingHours: { orderBy: { dayOfWeek: 'asc' } },
        wallet: { select: { balanceRs: true } },
        premiumSubscription: true,
        _count: { select: { meals: true, reels: true, stories: true, followers: true, reviews: true, subscriptions: true, subscriptionPlans: true, orders: true } },
      },
    });
    if (!kitchen) throw new NotFoundException(`Kitchen ${id} not found`);

    const since30 = new Date(Date.now() - 30 * 86_400_000);
    const [byStatus, last30, recentOrders, recentReviews, ratingDist, activeSubs, fssaiRequest, lastAction, closures] = await Promise.all([
      this.prisma.order.groupBy({ by: ['status'], where: { kitchenId: id }, _count: { _all: true }, _sum: { totalAmount: true, tipAmount: true } }),
      this.prisma.order.aggregate({
        where: { kitchenId: id, createdAt: { gte: since30 }, status: { not: 'CANCELLED' } },
        _count: { _all: true }, _sum: { totalAmount: true, tipAmount: true },
      }),
      this.prisma.order.findMany({
        where: { kitchenId: id }, orderBy: { createdAt: 'desc' }, take: 10,
        select: { id: true, orderNumber: true, status: true, paymentStatus: true, totalAmount: true, tipAmount: true, createdAt: true, user: { select: { id: true, fullName: true, phone: true } } },
      }),
      this.prisma.review.findMany({
        where: { kitchenId: id }, orderBy: { createdAt: 'desc' }, take: 5,
        select: { id: true, rating: true, comment: true, createdAt: true, isVerified: true, replyText: true, replyAt: true, user: { select: { id: true, fullName: true } }, meal: { select: { id: true, name: true } } },
      }),
      this.prisma.review.groupBy({ by: ['rating'], where: { kitchenId: id }, _count: { _all: true } }),
      this.prisma.subscription.count({ where: { kitchenId: id, status: 'ACTIVE' } }),
      kitchen.accountId
        ? this.prisma.fssaiAssistanceRequest.findFirst({
            where: { accountId: kitchen.accountId }, orderBy: { createdAt: 'desc' },
            select: { id: true, status: true, licenseNumber: true, validFrom: true, validTill: true, rejectionReason: true, createdAt: true },
          })
        : null,
      this.lastModerationAction(id),
      upcomingClosures(this.prisma, id),
    ]);

    const st = (s: OrderStatus) => byStatus.find((r) => r.status === s);
    const delivered = st('DELIVERED');
    const gmv = revenueOf(delivered?._sum ?? {});
    const tips = num(delivered?._sum.tipAmount);
    const deliveredCount = delivered?._count._all ?? 0;
    const documents = await Promise.all(
      (kitchen.account?.documents ?? []).map(async (d) => ({
        id: d.id, type: d.type, number: d.number, status: d.status, remarks: d.remarks,
        fileUrl: (await this.upload.getSignedReadUrl(d.fileUrl)) ?? null,
        createdAt: d.createdAt, updatedAt: d.updatedAt,
      })),
    );
    const bank = kitchen.account?.bankAccount;
    const acc = kitchen.account;

    return {
      kitchen: {
        id: kitchen.id, name: kitchen.name, slug: kitchen.slug, username: kitchen.username, tagline: kitchen.tagline,
        description: kitchen.description, logoUrl: kitchen.logoUrl, coverImage: kitchen.coverImage,
        status: kitchen.status, isVerified: kitchen.isVerified, isAcceptingOrders: kitchen.isAcceptingOrders,
        commissionPercentOverride: kitchen.commissionPercentOverride === null ? null : Number(kitchen.commissionPercentOverride),
        effectiveCommissionPercent: resolveCommissionPercent(kitchen.commissionPercentOverride),
        kitchenType: kitchen.kitchenType, specialities: kitchen.specialities, capacity: kitchen.capacity,
        contactPhone: kitchen.contactPhone, addressLine: kitchen.addressLine, locality: kitchen.locality,
        city: kitchen.city, state: kitchen.state, pincode: kitchen.pincode,
        latitude: kitchen.latitude, longitude: kitchen.longitude, serviceRadiusKm: kitchen.serviceRadiusKm,
        prepTimeMins: kitchen.prepTimeMins, opensAt: kitchen.opensAt, closesAt: kitchen.closesAt,
        moderationReason: kitchen.moderationReason, moderatedAt: kitchen.moderatedAt,
        createdAt: kitchen.createdAt, updatedAt: kitchen.updatedAt,
      },
      closures,
      account: acc && {
        id: acc.id, phone: acc.phone, email: acc.email, ownerName: acc.ownerName, isPhoneVerified: acc.isPhoneVerified,
        status: acc.status, onboardingStep: acc.onboardingStep, submittedAt: acc.submittedAt, approvedAt: acc.approvedAt,
        rejectionReason: acc.rejectionReason, lastLoginAt: acc.lastLoginAt, createdAt: acc.createdAt,
      },
      legacyOwner: kitchen.owner,
      lastModeration: lastAction,
      documents,
      bankAccount: bank && {
        accountHolderName: bank.accountHolderName, accountNumberMasked: `XXXX${bank.accountNumberLast4}`,
        ifsc: bank.ifsc, bankName: bank.bankName, upiId: bank.upiId, isVerified: bank.isVerified,
      },
      operatingHours: kitchen.operatingHours,
      fssai: {
        licenseNumber: kitchen.fssaiLicense, hygieneScore: kitchen.hygieneScore,
        document: documents.find((d) => d.type === 'FSSAI') ?? null,
        assistanceRequest: fssaiRequest,
      },
      premium: kitchen.premiumSubscription && {
        tier: kitchen.premiumSubscription.tier, status: kitchen.premiumSubscription.status,
        priceRs: kitchen.premiumSubscription.priceRs, currentPeriodEnd: kitchen.premiumSubscription.currentPeriodEnd,
        autoRenew: kitchen.premiumSubscription.autoRenew,
      },
      walletBalanceRs: kitchen.wallet?.balanceRs ?? 0,
      orderStats: {
        total: kitchen._count.orders,
        delivered: deliveredCount,
        cancelled: st('CANCELLED')?._count._all ?? 0,
        inProgress: byStatus.filter((r) => ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY'].includes(r.status)).reduce((s, r) => s + r._count._all, 0),
        gmv,
        tips,
        avgOrderValue: deliveredCount ? Math.round(gmv / deliveredCount) : 0,
        last30d: { orders: last30._count._all, gmv: revenueOf(last30._sum), tips: num(last30._sum.tipAmount) },
        byStatus: Object.fromEntries(byStatus.map((r) => [r.status, r._count._all])),
      },
      ratingSummary: {
        rating: kitchen.rating, ratingCount: kitchen.ratingCount,
        distribution: Object.fromEntries([5, 4, 3, 2, 1].map((s) => [s, ratingDist.find((r) => r.rating === s)?._count._all ?? 0])),
      },
      counts: {
        meals: kitchen._count.meals, reels: kitchen._count.reels, stories: kitchen._count.stories,
        followers: kitchen._count.followers, reviews: kitchen._count.reviews,
        subscribers: kitchen._count.subscriptions, activeSubscribers: activeSubs, plans: kitchen._count.subscriptionPlans,
      },
      recentOrders,
      recentReviews,
    };
  }

  /** Latest successful suspend/deactivate from the audit trail (reason lives only there). */
  private async lastModerationAction(kitchenId: string) {
    const rows = await this.prisma.adminAuditLog.findMany({
      where: { entityType: 'Kitchen', entityId: kitchenId, action: { in: ['kitchen.suspend', 'kitchen.deactivate', 'kitchen.unsuspend', 'kitchen.activate', 'kitchen.approve', 'kitchen.reject'] } },
      orderBy: { createdAt: 'desc' }, take: 10,
    });
    const hit = rows.find((r) => ((r.metadata as any)?.status ?? 500) < 400);
    if (!hit) return null;
    return { action: hit.action, reason: (hit.metadata as any)?.body?.reason ?? null, at: hit.createdAt };
  }

  // ───────────────────────────── MODERATION ─────────────────────────────

  private async load(id: string) {
    const k = await this.prisma.kitchen.findUnique({
      where: { id },
      select: {
        id: true, name: true, slug: true, status: true, isVerified: true, isAcceptingOrders: true, accountId: true,
        preSuspendStatus: true, preSuspendAccepting: true,
        account: { select: { id: true, status: true, approvedAt: true, submittedAt: true, onboardingStep: true } },
      },
    });
    if (!k) throw new NotFoundException(`Kitchen ${id} not found`);
    return k;
  }

  private conflict(msg: string): never {
    throw new ConflictException(msg);
  }

  async approve(id: string) {
    const k = await this.load(id);
    if (!k.account) this.conflict('This kitchen has no partner account to approve (legacy listing).');
    if (k.account.status !== 'UNDER_REVIEW') {
      this.conflict(`Cannot approve: the application is ${k.account.status}, only UNDER_REVIEW applications can be approved.`);
    }
    // Guarded claim so two admins clicking at once approve exactly once.
    const claimed = await this.prisma.kitchenAccount.updateMany({ where: { id: k.account.id, status: 'UNDER_REVIEW' }, data: { status: 'UNDER_REVIEW' } });
    if (claimed.count === 0) this.conflict('The application is no longer under review.');
    await this.onboarding.approve(k.account.id);
    return this.summary(id);
  }

  async reject(id: string, dto: RejectKitchenDto) {
    const k = await this.load(id);
    if (!k.account) this.conflict('This kitchen has no partner account to reject.');
    if (k.account.status !== 'UNDER_REVIEW') {
      this.conflict(`Cannot reject: the application is ${k.account.status}, only UNDER_REVIEW applications can be rejected.`);
    }
    await this.onboarding.reject(k.account.id, dto.reason.trim());
    return this.summary(id);
  }

  async activate(id: string) {
    const k = await this.load(id);
    if (k.status === 'ACTIVE') this.conflict('Kitchen is already ACTIVE.');
    if (k.status === 'SUSPENDED') this.conflict('Kitchen is SUSPENDED - use unsuspend instead.');
    if (k.status === 'PENDING') this.conflict('Kitchen is still PENDING review - use approve instead.');
    const r = await this.prisma.kitchen.updateMany({ where: { id, status: 'PAUSED' }, data: { status: 'ACTIVE', isAcceptingOrders: true, moderationReason: null, moderatedAt: null } });
    if (!r.count) this.conflict('Kitchen state changed meanwhile; reload and retry.');
    return this.summary(id);
  }

  async deactivate(id: string, dto: DeactivateKitchenDto) {
    const k = await this.load(id);
    if (k.status !== 'ACTIVE') this.conflict(`Only ACTIVE kitchens can be deactivated (this one is ${k.status}).`);
    const r = await this.prisma.kitchen.updateMany({ where: { id, status: 'ACTIVE' }, data: { status: 'PAUSED', isAcceptingOrders: false, moderationReason: dto.reason?.trim() || null, moderatedAt: new Date() } });
    if (!r.count) this.conflict('Kitchen state changed meanwhile; reload and retry.');
    return this.summary(id);
  }

  async suspend(id: string, dto: SuspendKitchenDto) {
    const k = await this.load(id);
    if (k.status === 'SUSPENDED') this.conflict('Kitchen is already SUSPENDED.');
    if (k.account?.status === 'DELETED') this.conflict('The partner account was deleted by the partner; nothing to suspend.');
    await this.prisma.$transaction([
      this.prisma.kitchen.update({
        where: { id },
        // Remember what the kitchen was (ACTIVE/PAUSED/PENDING + accepting flag) so unsuspend restores it.
        data: {
          status: 'SUSPENDED', isAcceptingOrders: false, preSuspendStatus: k.status, preSuspendAccepting: k.isAcceptingOrders,
          moderationReason: dto.reason.trim(), moderatedAt: new Date(),
        },
      }),
      ...(k.account
        ? [
            this.prisma.kitchenAccount.update({ where: { id: k.account.id }, data: { status: 'SUSPENDED' } }),
            this.prisma.kitchenRefreshToken.updateMany({ where: { accountId: k.account.id, isRevoked: false }, data: { isRevoked: true } }),
          ]
        : []),
    ]);
    return this.summary(id);
  }

  async unsuspend(id: string) {
    const k = await this.load(id);
    if (k.status !== 'SUSPENDED') this.conflict(`Kitchen is not suspended (it is ${k.status}).`);
    if (k.account?.status === 'DELETED') this.conflict('The partner deleted their account; it cannot be restored.');
    // The pre-suspension state is not stored, so it is reconstructed from the approval trail.
    const approved = !!k.account?.approvedAt || !k.account; // legacy listings had no review step
    const accountStatus: KitchenAccountStatus = approved
      ? 'ACTIVE'
      : k.account?.submittedAt && k.account.onboardingStep === KitchenOnboardingStep.SUBMITTED
        ? 'UNDER_REVIEW'
        : 'ONBOARDING';
    await this.prisma.$transaction([
      this.prisma.kitchen.update({
        where: { id },
        data: {
          ...this.restoredState(k, approved),
          preSuspendStatus: null,
          preSuspendAccepting: null,
          moderationReason: null,
          moderatedAt: null,
        },
      }),
      ...(k.account ? [this.prisma.kitchenAccount.update({ where: { id: k.account.id }, data: { status: accountStatus } })] : []),
    ]);
    return this.summary(id);
  }

  /**
   * Kitchen state after unsuspend. Uses the state captured at suspension; kitchens suspended before
   * that was recorded fall back to the approval trail (approved -> ACTIVE, else PENDING).
   */
  private restoredState(
    k: { preSuspendStatus: KitchenStatus | null; preSuspendAccepting: boolean | null },
    approved: boolean,
  ): { status: KitchenStatus; isAcceptingOrders: boolean } {
    if (k.preSuspendStatus && k.preSuspendStatus !== 'SUSPENDED') {
      const status: KitchenStatus = approved || k.preSuspendStatus === 'PENDING' ? k.preSuspendStatus : 'PENDING';
      return { status, isAcceptingOrders: status === 'ACTIVE' ? (k.preSuspendAccepting ?? true) : false };
    }
    return approved ? { status: 'ACTIVE', isAcceptingOrders: true } : { status: 'PENDING', isAcceptingOrders: false };
  }

  async setVerified(id: string, isVerified: boolean) {
    const k = await this.load(id);
    if (k.isVerified === isVerified) this.conflict(`Kitchen is already ${isVerified ? 'verified' : 'unverified'}.`);
    await this.prisma.kitchen.update({ where: { id }, data: { isVerified } });
    return this.summary(id);
  }

  /** Per-kitchen commission override. Only NEW orders pick it up (orders freeze their % at creation). */
  async setCommission(id: string, percent: number | null) {
    await this.load(id);
    await this.prisma.kitchen.update({ where: { id }, data: { commissionPercentOverride: percent } });
    return { ok: true, commissionPercentOverride: percent, effectivePercent: resolveCommissionPercent(percent) };
  }

  async setAccepting(id: string, isAcceptingOrders: boolean) {
    const k = await this.load(id);
    if (isAcceptingOrders && k.status !== 'ACTIVE') {
      this.conflict(`Cannot enable orders on a ${k.status} kitchen - activate/approve it first.`);
    }
    if (k.isAcceptingOrders === isAcceptingOrders) this.conflict(`Kitchen is already ${isAcceptingOrders ? 'accepting' : 'not accepting'} orders.`);
    await this.prisma.kitchen.update({ where: { id }, data: { isAcceptingOrders } });
    return this.summary(id);
  }

  async forceLogout(id: string) {
    const k = await this.load(id);
    if (!k.account) this.conflict('This kitchen has no partner account (nothing to log out).');
    const r = await this.prisma.kitchenRefreshToken.updateMany({ where: { accountId: k.account.id, isRevoked: false }, data: { isRevoked: true } });
    return { ok: true, revokedSessions: r.count };
  }

  // ───────────────────────────── EDIT ─────────────────────────────

  async update(id: string, dto: UpdateKitchenDto) {
    const k = await this.load(id);
    const data: Prisma.KitchenUpdateInput = {};
    for (const key of ['name', 'tagline', 'description', 'contactPhone', 'addressLine', 'locality', 'city', 'state', 'pincode', 'prepTimeMins', 'opensAt', 'closesAt', 'serviceRadiusKm', 'kitchenType', 'fssaiLicense', 'hygieneScore', 'username'] as const) {
      if (dto[key] !== undefined) (data as any)[key] = dto[key];
    }
    if (!Object.keys(data).length) throw new BadRequestException('Nothing to update: send at least one editable field.');
    if (dto.opensAt || dto.closesAt) {
      const cur = await this.prisma.kitchen.findUniqueOrThrow({ where: { id }, select: { opensAt: true, closesAt: true } });
      const o = dto.opensAt ?? cur.opensAt;
      const c = dto.closesAt ?? cur.closesAt;
      if (o === c) throw new BadRequestException('opensAt and closesAt cannot be the same time.');
    }
    try {
      await this.prisma.kitchen.update({ where: { id: k.id }, data });
    } catch (e) {
      rethrowUnique(e, `Username "${dto.username}" is already taken.`);
    }
    return this.summary(id);
  }

  async updateOwner(id: string, dto: UpdateOwnerDto) {
    const k = await this.load(id);
    if (!k.account) this.conflict('This kitchen has no partner account to edit.');
    if (dto.ownerName === undefined && dto.email === undefined) throw new BadRequestException('Nothing to update: send ownerName and/or email.');
    try {
      await this.prisma.kitchenAccount.update({
        where: { id: k.account.id },
        data: { ...(dto.ownerName !== undefined && { ownerName: dto.ownerName }), ...(dto.email !== undefined && { email: dto.email.toLowerCase() }) },
      });
    } catch (e) {
      rethrowUnique(e, 'That email is already used by another partner account.');
    }
    return this.summary(id);
  }

  async reviewDocument(id: string, docId: string, dto: ReviewDocumentDto) {
    const k = await this.load(id);
    if (!k.accountId) this.conflict('This kitchen has no partner account.');
    const doc = await this.prisma.kitchenDocument.findFirst({ where: { id: docId, accountId: k.accountId } });
    if (!doc) throw new NotFoundException(`Document ${docId} not found on this kitchen`);
    if (dto.status === DocumentStatus.REJECTED && !dto.note?.trim()) {
      throw new BadRequestException('note is required when rejecting a document (the partner sees it).');
    }
    if (doc.status === dto.status && (dto.note ?? null) === doc.remarks) this.conflict(`Document is already ${doc.status}.`);
    const updated = await this.prisma.kitchenDocument.update({
      where: { id: docId },
      data: { status: dto.status, remarks: dto.status === DocumentStatus.VERIFIED ? (dto.note ?? null) : (dto.note ?? doc.remarks) },
    });
    return { id: updated.id, type: updated.type, status: updated.status, remarks: updated.remarks };
  }

  // ───────────────────────────── DELETE ─────────────────────────────

  /**
   * The schema has no soft-delete for Kitchen (SUSPENDED is the safe equivalent), so hard delete is
   * only allowed for a kitchen with no commercial history, and requires `?confirm=<slug>`.
   */
  async remove(id: string, confirm: string | undefined, deleteAccount: boolean) {
    const k = await this.prisma.kitchen.findUnique({
      where: { id },
      select: {
        id: true, slug: true, accountId: true,
        wallet: { select: { balanceRs: true } },
        _count: { select: { orders: true, subscriptions: true } },
      },
    });
    if (!k) throw new NotFoundException(`Kitchen ${id} not found`);
    if (confirm !== k.slug) {
      throw new BadRequestException(`Confirmation required: repeat the kitchen slug as ?confirm=${k.slug}`);
    }
    if (k._count.orders > 0 || k._count.subscriptions > 0) {
      this.conflict(`Kitchen has ${k._count.orders} order(s) and ${k._count.subscriptions} subscription(s); deleting would erase financial history. Suspend it instead (POST /admin/kitchens/${id}/suspend).`);
    }
    if ((k.wallet?.balanceRs ?? 0) > 0) this.conflict(`Kitchen wallet still holds Rs ${k.wallet!.balanceRs}; resolve it before deleting.`);
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.kitchen.delete({ where: { id } }); // cascades meals, reels, stories, media, hours, wallet, plans, reviews...
        if (deleteAccount && k.accountId) await tx.kitchenAccount.delete({ where: { id: k.accountId } });
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2003') {
        this.conflict('Cannot delete: other records still reference this kitchen/account. Suspend it instead.');
      }
      throw e;
    }
    return { ok: true, deleted: { kitchen: id, account: deleteAccount ? k.accountId : null } };
  }

  // ───────────────────────────── helpers ─────────────────────────────

  /** Compact state returned by every mutation. */
  private async summary(id: string) {
    const k = await this.prisma.kitchen.findUniqueOrThrow({
      where: { id },
      select: {
        id: true, name: true, slug: true, username: true, tagline: true, description: true, status: true, isVerified: true,
        isAcceptingOrders: true, contactPhone: true, addressLine: true, locality: true, city: true, state: true, pincode: true,
        prepTimeMins: true, opensAt: true, closesAt: true, serviceRadiusKm: true, kitchenType: true, fssaiLicense: true, hygieneScore: true,
        account: { select: { id: true, status: true, onboardingStep: true, rejectionReason: true, approvedAt: true, ownerName: true, email: true } },
      },
    });
    return k;
  }
}
