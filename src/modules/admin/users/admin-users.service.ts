import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { adminAgg } from '../../../common/cache/ttl-cache';
import { OrderStatus, Prisma, UserStatus } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { normalizePhone } from '../../../common/utils/phone';
import { AdminBadRequest, buildOrderBy, CSV_MAX_ROWS, dateRangeFilter } from '../common';
import { insensitive, rethrowUnique } from '../common/query-helpers';
import { BanUserDto, CoinsAdjustDto, ListUsersQuery, UpdateUserDto, USER_SORT, WalletAdjustDto } from './admin-users.dto';
import { ListUserLedgerQuery } from '../ledger/admin-ledger.dto';
import { buildPageMeta } from '../../../common/dto/pagination.dto';
import { revenueOf } from '../../../common/utils/revenue';

const LIST_SELECT = {
  id: true, fullName: true, phone: true, email: true, profileImage: true, role: true, status: true, city: true,
  coinsBalance: true, referralCode: true, createdAt: true, lastLoginAt: true,
  wallet: { select: { balanceRs: true } },
  _count: { select: { orders: true } },
} satisfies Prisma.UserSelect;
type Row = Prisma.UserGetPayload<{ select: typeof LIST_SELECT }>;

const ACTIVE_ORDER: OrderStatus[] = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY'];

@Injectable()
export class AdminUsersService {
  constructor(private readonly prisma: PrismaService) {}

  private buildWhere(q: ListUsersQuery): Prisma.UserWhereInput {
    const and: Prisma.UserWhereInput[] = [];
    const range = dateRangeFilter(q.from, q.to);
    if (range) and.push({ createdAt: range });
    if (q.status) and.push({ status: q.status });
    if (q.role) and.push({ role: q.role });
    if (q.city) and.push({ city: insensitive(q.city) });
    if (q.hasOrders !== undefined) and.push({ orders: q.hasOrders ? { some: {} } : { none: {} } });
    if (q.q?.trim()) {
      const t = q.q.trim();
      and.push({ OR: [{ fullName: insensitive(t) }, { phone: insensitive(t) }, { email: insensitive(t) }, { referralCode: insensitive(t) }] });
    }
    return and.length ? { AND: and } : {};
  }

  private async spent(ids: string[]) {
    if (!ids.length) return new Map<string, number>();
    const rows = await this.prisma.order.groupBy({
      by: ['userId'], where: { userId: { in: ids }, status: 'DELIVERED' }, _sum: { totalAmount: true, tipAmount: true },
    });
    return new Map(rows.map((r) => [r.userId, revenueOf(r._sum)]));
  }

  private toRow(u: Row, spent: Map<string, number>) {
    return {
      id: u.id, name: u.fullName, phone: u.phone, email: u.email, profileImage: u.profileImage, role: u.role, status: u.status,
      city: u.city, ordersCount: u._count.orders, totalSpent: spent.get(u.id) ?? 0, walletBalance: u.wallet?.balanceRs ?? 0,
      coins: u.coinsBalance, referralCode: u.referralCode, createdAt: u.createdAt, lastActive: u.lastLoginAt,
    };
  }

  async list(q: ListUsersQuery, all = false) {
    const where = this.buildWhere(q);
    if (q.sort && !USER_SORT.includes(q.sort)) throw AdminBadRequest.invalidSort(q.sort, USER_SORT);
    const page = Math.max(q.page ?? 1, 1);
    const limit = all ? CSV_MAX_ROWS : Math.min(Math.max(q.limit ?? 20, 1), 100);

    if (q.sort === 'totalSpent') {
      const dir = q.order ?? 'desc';
      const ids = (await this.prisma.user.findMany({ where, select: { id: true } })).map((r) => r.id);
      const spent = await this.spent(ids);
      const sorted = [...ids].sort((a, b) => ((spent.get(a) ?? 0) - (spent.get(b) ?? 0)) * (dir === 'asc' ? 1 : -1) || a.localeCompare(b));
      const slice = all ? sorted.slice(0, limit) : sorted.slice((page - 1) * limit, page * limit);
      const rows = await this.prisma.user.findMany({ where: { id: { in: slice } }, select: LIST_SELECT });
      const byId = new Map(rows.map((r) => [r.id, r]));
      return { items: slice.map((id) => this.toRow(byId.get(id)!, spent)), total: ids.length, page, limit };
    }

    let orderBy: any;
    if (q.sort === 'ordersCount') orderBy = [{ orders: { _count: q.order ?? 'desc' } }, { id: 'asc' }];
    else if (q.sort === 'lastActive') orderBy = [{ lastLoginAt: { sort: q.order ?? 'desc', nulls: 'last' } }, { id: 'asc' }];
    else if (q.sort === 'walletBalance') orderBy = [{ wallet: { balanceRs: q.order ?? 'desc' } }, { id: 'asc' }];
    else orderBy = buildOrderBy(q, { createdAt: 'createdAt', name: 'fullName', coins: 'coinsBalance', city: 'city', status: 'status' });
    const [rows, total] = await Promise.all([
      this.prisma.user.findMany({ where, orderBy, select: LIST_SELECT, skip: all ? 0 : (page - 1) * limit, take: limit }),
      this.prisma.user.count({ where }),
    ]);
    const spent = await this.spent(rows.map((r) => r.id));
    return { items: rows.map((r) => this.toRow(r, spent)), total, page, limit };
  }

  stats() {
    return adminAgg('users:stats', () => this.computeStats());
  }

  private async computeStats() {
    const d7 = new Date(Date.now() - 7 * 86_400_000);
    const d30 = new Date(Date.now() - 30 * 86_400_000);
    const [byStatus, byRole, withOrders, new7, new30, active30, total] = await Promise.all([
      this.prisma.user.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.user.groupBy({ by: ['role'], _count: { _all: true } }),
      this.prisma.user.count({ where: { orders: { some: {} } } }),
      this.prisma.user.count({ where: { createdAt: { gte: d7 } } }),
      this.prisma.user.count({ where: { createdAt: { gte: d30 } } }),
      this.prisma.user.count({ where: { lastLoginAt: { gte: d30 } } }),
      this.prisma.user.count(),
    ]);
    const s = (x: UserStatus) => byStatus.find((r) => r.status === x)?._count._all ?? 0;
    return {
      all: total, active: s('ACTIVE'), banned: s('BANNED'), deleted: s('DELETED'), pendingProfile: s('PENDING_PROFILE'), inactive: s('INACTIVE'),
      byRole: Object.fromEntries(byRole.map((r) => [r.role, r._count._all])),
      withOrders, newLast7d: new7, newLast30d: new30, activeLast30d: active30,
    };
  }

  async detail(id: string) {
    const u = await this.prisma.user.findUnique({
      where: { id },
      include: {
        addresses: { orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }] },
        wallet: { select: { id: true, balanceRs: true } },
        notificationPreference: true,
        referredBy: { select: { id: true, fullName: true, phone: true, referralCode: true } },
        ownedKitchens: { select: { id: true, name: true, slug: true, status: true } },
        _count: { select: { reviews: true, referrals: true, favorites: true, kitchenFollows: true, reelLikes: true, reelSaves: true, orders: true, subscriptions: true, savedCards: true, upiIds: true, deviceTokens: true } },
      },
    });
    if (!u) throw new NotFoundException(`User ${id} not found`);

    const [byStatus, recentOrders, walletTx, pendingWithdrawals, coinTx, subs, sessions, referred] = await Promise.all([
      this.prisma.order.groupBy({ by: ['status'], where: { userId: id }, _count: { _all: true }, _sum: { totalAmount: true, tipAmount: true } }),
      this.prisma.order.findMany({
        where: { userId: id }, orderBy: { createdAt: 'desc' }, take: 10,
        select: { id: true, orderNumber: true, status: true, paymentStatus: true, paymentMethod: true, totalAmount: true, tipAmount: true, createdAt: true, kitchen: { select: { id: true, name: true } } },
      }),
      u.wallet
        ? this.prisma.customerWalletTransaction.findMany({ where: { walletId: u.wallet.id }, orderBy: { createdAt: 'desc' }, take: 10 })
        : [],
      u.wallet ? this.prisma.customerWalletWithdrawal.count({ where: { walletId: u.wallet.id, status: { in: ['REQUESTED', 'PROCESSING'] } } }) : 0,
      this.prisma.coinTransaction.findMany({ where: { userId: id }, orderBy: { createdAt: 'desc' }, take: 10 }),
      this.prisma.subscription.findMany({
        where: { userId: id }, orderBy: { createdAt: 'desc' }, take: 20,
        select: { id: true, planName: true, status: true, billingCycle: true, pricePerCycle: true, startDate: true, kitchen: { select: { id: true, name: true } } },
      }),
      this.prisma.refreshToken.findMany({
        where: { userId: id, isRevoked: false, expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'desc' }, take: 5,
        select: { id: true, deviceInfo: true, ipAddress: true, createdAt: true },
      }),
      this.prisma.user.findMany({
        where: { referredById: id }, orderBy: { createdAt: 'desc' }, take: 10, select: { id: true, fullName: true, phone: true, createdAt: true },
      }),
    ]);
    const st = (s: OrderStatus) => byStatus.find((r) => r.status === s);
    const delivered = st('DELIVERED');
    const totalSpent = revenueOf(delivered?._sum ?? {});
    const totalTips = delivered?._sum.tipAmount ?? 0;

    return {
      profile: {
        id: u.id, phone: u.phone, fullName: u.fullName, email: u.email, profileImage: u.profileImage, role: u.role, status: u.status,
        isPhoneVerified: u.isPhoneVerified, city: u.city, state: u.state, pincode: u.pincode, address: u.address,
        latitude: u.latitude, longitude: u.longitude, createdAt: u.createdAt, updatedAt: u.updatedAt, lastLoginAt: u.lastLoginAt,
      },
      addresses: u.addresses,
      wallet: { balanceRs: u.wallet?.balanceRs ?? 0, pendingWithdrawals, recentTransactions: walletTx },
      coins: { balance: u.coinsBalance, recentTransactions: coinTx },
      orders: {
        total: u._count.orders, delivered: delivered?._count._all ?? 0, cancelled: st('CANCELLED')?._count._all ?? 0,
        inProgress: byStatus.filter((r) => ACTIVE_ORDER.includes(r.status)).reduce((s, r) => s + r._count._all, 0),
        totalSpent, totalTips, avgOrderValue: delivered?._count._all ? Math.round(totalSpent / delivered._count._all) : 0,
        byStatus: Object.fromEntries(byStatus.map((r) => [r.status, r._count._all])),
        recent: recentOrders,
      },
      subscriptions: subs,
      reviewsCount: u._count.reviews,
      referral: { code: u.referralCode, referredBy: u.referredBy, referredCount: u._count.referrals, recentReferred: referred },
      preferences: u.notificationPreference,
      device: { hasPushToken: !!u.fcmToken || u._count.deviceTokens > 0, devices: u._count.deviceTokens, activeSessions: sessions },
      favourites: { meals: u._count.favorites, kitchensFollowed: u._count.kitchenFollows, reelsLiked: u._count.reelLikes, reelsSaved: u._count.reelSaves },
      savedPaymentMethods: { cards: u._count.savedCards, upiIds: u._count.upiIds },
      ownedKitchens: u.ownedKitchens,
    };
  }

  /** Paged wallet ledger for the user drawer (replaces the "latest 10" in `detail`). */
  async walletTransactions(id: string, q: ListUserLedgerQuery) {
    await this.load(id);
    const range = dateRangeFilter(q.from, q.to);
    const where: Prisma.CustomerWalletTransactionWhereInput = {
      wallet: { userId: id },
      ...(q.type && { type: q.type }),
      ...(q.reason && { reason: q.reason as any }),
      ...(range && { createdAt: range }),
      ...(q.q?.trim() && { OR: [{ description: insensitive(q.q.trim()) }, { note: insensitive(q.q.trim()) }] }),
    };
    return this.pageLedger(this.prisma.customerWalletTransaction, where, q);
  }

  async coinTransactions(id: string, q: ListUserLedgerQuery) {
    await this.load(id);
    const range = dateRangeFilter(q.from, q.to);
    const where: Prisma.CoinTransactionWhereInput = {
      userId: id,
      ...(q.type && { amount: q.type === 'CREDIT' ? { gte: 0 } : { lt: 0 } }),
      ...(q.reason && { reason: q.reason as any }),
      ...(range && { createdAt: range }),
      ...(q.q?.trim() && { note: insensitive(q.q.trim()) }),
    };
    return this.pageLedger(this.prisma.coinTransaction, where, q);
  }

  private async pageLedger(delegate: any, where: any, q: ListUserLedgerQuery) {
    const page = q.page ?? 1;
    const limit = q.limit ?? 20;
    const [items, total] = await Promise.all([
      delegate.findMany({ where, orderBy: [{ createdAt: q.order ?? 'desc' }, { id: 'asc' }], skip: (page - 1) * limit, take: limit }),
      delegate.count({ where }),
    ]);
    return { items, meta: buildPageMeta(page, limit, total) };
  }

  private async load(id: string) {
    const u = await this.prisma.user.findUnique({ where: { id }, select: { id: true, phone: true, fullName: true, status: true, role: true } });
    if (!u) throw new NotFoundException(`User ${id} not found`);
    return u;
  }

  async update(id: string, dto: UpdateUserDto) {
    const u = await this.load(id);
    if (u.status === 'DELETED') throw new ConflictException('This account was deleted and anonymised; it cannot be edited.');
    const data: Prisma.UserUpdateInput = {};
    for (const k of ['fullName', 'city', 'state', 'pincode'] as const) if (dto[k] !== undefined) data[k] = dto[k];
    if (dto.email !== undefined) data.email = dto.email.toLowerCase();
    if (!Object.keys(data).length) throw new BadRequestException('Nothing to update: send at least one editable field.');
    try {
      await this.prisma.user.update({ where: { id }, data });
    } catch (e) {
      rethrowUnique(e, 'That email is already used by another account.');
    }
    return this.brief(id);
  }

  async ban(id: string, _dto: BanUserDto) {
    const u = await this.load(id);
    if (u.status === 'BANNED') throw new ConflictException('User is already banned.');
    if (u.status === 'DELETED') throw new ConflictException('User account is deleted.');
    if (u.role === 'ADMIN') throw new ConflictException('Admin-role users cannot be banned here.');
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id }, data: { status: 'BANNED' } }),
      this.prisma.refreshToken.updateMany({ where: { userId: id, isRevoked: false }, data: { isRevoked: true } }),
    ]);
    return this.brief(id);
  }

  async unban(id: string) {
    const u = await this.load(id);
    if (u.status !== 'BANNED') throw new ConflictException(`User is not banned (status ${u.status}).`);
    // Pre-ban status is not stored: a user with a name had completed their profile.
    await this.prisma.user.update({ where: { id }, data: { status: u.fullName ? 'ACTIVE' : 'PENDING_PROFILE' } });
    return this.brief(id);
  }

  async forceLogout(id: string) {
    await this.load(id);
    const r = await this.prisma.refreshToken.updateMany({ where: { userId: id, isRevoked: false }, data: { isRevoked: true } });
    return { ok: true, revokedSessions: r.count };
  }

  /** Stored under reason ADMIN_ADJUSTMENT; the admin's reason text goes in the internal `note` (never shown to the customer). */
  async walletAdjust(id: string, dto: WalletAdjustDto) {
    const u = await this.load(id);
    if (u.status === 'DELETED') throw new ConflictException('User account is deleted.');
    const note = dto.reason.trim();
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.customerWallet.upsert({ where: { userId: id }, create: { userId: id }, update: {} });
      if (dto.type === 'DEBIT') {
        const g = await tx.customerWallet.updateMany({ where: { userId: id, balanceRs: { gte: dto.amount } }, data: { balanceRs: { decrement: dto.amount } } });
        if (g.count === 0) throw new ConflictException('Insufficient wallet balance for this debit.');
      } else {
        await tx.customerWallet.update({ where: { userId: id }, data: { balanceRs: { increment: dto.amount } } });
      }
      const wallet = await tx.customerWallet.findUniqueOrThrow({ where: { userId: id } });
      const transaction = await tx.customerWalletTransaction.create({
        data: { walletId: wallet.id, type: dto.type, reason: 'ADMIN_ADJUSTMENT', amountRs: dto.amount, description: 'Admin adjustment', note, referenceId: 'admin-adjustment' },
      });
      return { wallet, transaction };
    });
    return { balanceRs: result.wallet.balanceRs, transaction: result.transaction };
  }

  /** Stored under reason ADMIN_ADJUSTMENT with the admin's reason text in `note` (also in the audit log). */
  async coinsAdjust(id: string, dto: CoinsAdjustDto) {
    const u = await this.load(id);
    if (u.status === 'DELETED') throw new ConflictException('User account is deleted.');
    if (dto.coins === 0) throw new BadRequestException('coins must be a non-zero integer.');
    const result = await this.prisma.$transaction(async (tx) => {
      if (dto.coins < 0) {
        const g = await tx.user.updateMany({ where: { id, coinsBalance: { gte: -dto.coins } }, data: { coinsBalance: { increment: dto.coins } } });
        if (g.count === 0) throw new ConflictException('User does not have enough coins for this deduction.');
      } else {
        await tx.user.update({ where: { id }, data: { coinsBalance: { increment: dto.coins } } });
      }
      const transaction = await tx.coinTransaction.create({
        data: { userId: id, amount: dto.coins, reason: 'ADMIN_ADJUSTMENT', note: dto.reason.trim() },
      });
      const user = await tx.user.findUniqueOrThrow({ where: { id }, select: { coinsBalance: true } });
      return { coinsBalance: user.coinsBalance, transaction };
    });
    return result;
  }

  /**
   * Soft delete + anonymise — mirrors AuthService.confirmAccountDeletion (self-serve), minus the OTP.
   * Orders/reviews/coins are kept under the anonymised account for accounting.
   */
  async remove(id: string, confirm: string | undefined) {
    const u = await this.load(id);
    if (u.status === 'DELETED') throw new ConflictException('User is already deleted.');
    if (!confirm || normalizePhone(confirm) !== normalizePhone(u.phone)) {
      throw new BadRequestException(`Confirmation required: repeat the user's phone as ?confirm=${encodeURIComponent(u.phone)}`);
    }
    if (u.role === 'ADMIN') throw new ConflictException('Admin-role users cannot be deleted here.');
    const [kitchens, activeOrders, activeSubs, wallet] = await Promise.all([
      this.prisma.kitchen.count({ where: { ownerId: id } }),
      this.prisma.order.count({ where: { userId: id, status: { in: ACTIVE_ORDER } } }),
      this.prisma.subscription.count({ where: { userId: id, status: { in: ['PENDING', 'ACTIVE', 'PAUSED'] } } }),
      this.prisma.customerWallet.findUnique({ where: { userId: id }, select: { balanceRs: true } }),
    ]);
    if (kitchens > 0) throw new ConflictException('This user owns a kitchen listing; reassign or close it first.');
    if (activeOrders > 0) throw new ConflictException(`User has ${activeOrders} order(s) in progress; wait for them to finish.`);
    if (activeSubs > 0) throw new ConflictException(`User has ${activeSubs} live subscription(s); cancel them first.`);
    if ((wallet?.balanceRs ?? 0) > 0) throw new ConflictException(`User wallet holds Rs ${wallet!.balanceRs}; zero it (wallet-adjust DEBIT / payout) before deleting.`);

    await this.prisma.$transaction([
      this.prisma.address.deleteMany({ where: { userId: id } }),
      this.prisma.savedCard.deleteMany({ where: { userId: id } }),
      this.prisma.upiId.deleteMany({ where: { userId: id } }),
      this.prisma.favorite.deleteMany({ where: { userId: id } }),
      this.prisma.kitchenFollow.deleteMany({ where: { userId: id } }),
      this.prisma.reelLike.deleteMany({ where: { userId: id } }),
      this.prisma.reelSave.deleteMany({ where: { userId: id } }),
      this.prisma.kitchenStoryLike.deleteMany({ where: { userId: id } }),
      this.prisma.kitchenStoryView.deleteMany({ where: { userId: id } }),
      this.prisma.notificationPreference.deleteMany({ where: { userId: id } }),
      this.prisma.refreshToken.deleteMany({ where: { userId: id } }),
      this.prisma.deviceToken.deleteMany({ where: { userId: id } }),
      this.prisma.customerNotification.deleteMany({ where: { userId: id } }),
      this.prisma.cart.deleteMany({ where: { userId: id } }),
      this.prisma.otpLog.deleteMany({ where: { phone: u.phone } }),
      this.prisma.user.update({
        where: { id },
        data: {
          phone: `deleted:${id}`, fullName: null, email: null, profileImage: null, address: null, city: null, state: null,
          pincode: null, latitude: null, longitude: null, fcmToken: null, isPhoneVerified: false, status: 'DELETED',
        },
      }),
    ]);
    return { ok: true, deleted: id };
  }

  private brief(id: string) {
    return this.prisma.user.findUniqueOrThrow({
      where: { id },
      select: { id: true, phone: true, fullName: true, email: true, city: true, state: true, pincode: true, role: true, status: true, coinsBalance: true, updatedAt: true },
    });
  }
}
