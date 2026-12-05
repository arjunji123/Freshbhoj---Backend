import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { CoinTransactionReason } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { PRICING } from '../../../common/utils/pricing';
import { buildPageMeta } from '../../../common/dto/pagination.dto';

/** Coins credited to the person whose code was used. */
export const REFERRER_BONUS_COINS = 100;
/** Coins credited to the new user who redeemed a code. */
export const REFEREE_BONUS_COINS = 50;

export interface CoinRedemptionEvaluation {
  /** The user's current coin balance, untouched by this call. */
  balance: number;
  /** Whether the subtotal even qualifies for coin redemption. */
  eligible: boolean;
  /** Most coins this cart could redeem right now. */
  maxRedeemable: number;
  /** What actually gets redeemed — `requestedCoins` clamped to `maxRedeemable`. */
  redeemed: number;
  /** 1 coin = ₹1, so this always equals `redeemed`. */
  discount: number;
  /** Set when `requestedCoins` couldn't be fully honoured, for the app to show inline. */
  invalidReason: string | null;
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I — easy to read aloud
const CODE_LENGTH = 6;

@Injectable()
export class ReferralService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Every user gets a code — created the moment it's first needed (at signup,
   * or lazily here for accounts that existed before this feature shipped).
   * A user's code never changes once set, so sharing it always works.
   */
  async getOrCreateCode(userId: string): Promise<string> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { referralCode: true },
    });
    if (user.referralCode) return user.referralCode;

    // Collisions are practically impossible at this alphabet/length, but a
    // short retry loop keeps the unique constraint from ever surfacing as a
    // 500 to the user.
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = this.generateCode();
      try {
        await this.prisma.user.update({ where: { id: userId }, data: { referralCode: code } });
        return code;
      } catch {
        // Unique constraint hit — try again with a fresh code.
      }
    }
    throw new BadRequestException('Could not generate a referral code, please try again');
  }

  async getSummary(userId: string) {
    const code = await this.getOrCreateCode(userId);
    const [user, invitesCount] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: { coinsBalance: true, referredById: true },
      }),
      this.prisma.user.count({ where: { referredById: userId } }),
    ]);

    return {
      code,
      coinsBalance: user.coinsBalance,
      invitesCount,
      hasRedeemed: Boolean(user.referredById),
      referrerBonusCoins: REFERRER_BONUS_COINS,
      refereeBonusCoins: REFEREE_BONUS_COINS,
    };
  }

  /**
   * Friends who redeemed this user's code, newest first, with the coins the
   * referrer earned for each. Coin rows carry no link to the friend, but both
   * rows of a redemption are written in one transaction, so each friend's
   * REFERRAL_REFEREE_BONUS row and the referrer's matching
   * REFERRAL_REFERRER_BONUS row are within moments of each other - we pair them
   * on that. A friend with no matching reward row is reported JOINED / 0 coins.
   */
  async getHistory(userId: string, page = 1, limit = 20) {
    const where = { referredById: userId };
    const [friends, totalFriends, rewardRows] = await Promise.all([
      this.prisma.user.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          fullName: true,
          createdAt: true,
          coinTransactions: {
            where: { reason: CoinTransactionReason.REFERRAL_REFEREE_BONUS },
            orderBy: { createdAt: 'asc' },
            take: 1,
            select: { createdAt: true },
          },
        },
      }),
      this.prisma.user.count({ where }),
      this.prisma.coinTransaction.findMany({
        where: { userId, reason: CoinTransactionReason.REFERRAL_REFERRER_BONUS },
        orderBy: { createdAt: 'asc' },
        select: { id: true, amount: true, createdAt: true },
      }),
    ]);

    const totalCoinsEarned = rewardRows.reduce((sum, r) => sum + r.amount, 0);
    const used = new Set<string>();
    const MATCH_WINDOW_MS = 60_000;

    const items = friends.map((f) => {
      const redeemedAt = f.coinTransactions[0]?.createdAt;
      let reward: (typeof rewardRows)[number] | undefined;
      if (redeemedAt) {
        let best = Infinity;
        for (const r of rewardRows) {
          if (used.has(r.id)) continue;
          const diff = Math.abs(r.createdAt.getTime() - redeemedAt.getTime());
          if (diff <= MATCH_WINDOW_MS && diff < best) {
            best = diff;
            reward = r;
          }
        }
        if (reward) used.add(reward.id);
      }
      return {
        id: f.id,
        name: this.maskName(f.fullName),
        joinedAt: f.createdAt,
        status: reward ? ('REWARDED' as const) : ('JOINED' as const),
        coinsEarned: reward?.amount ?? 0,
        rewardedAt: reward?.createdAt ?? null,
      };
    });

    return {
      items,
      meta: buildPageMeta(page, limit, totalFriends),
      totals: { friendsJoined: totalFriends, totalCoinsEarned },
    };
  }

  /** "Priya Sharma" -> "Priya S."; single names and unnamed users stay non-identifying. */
  private maskName(fullName: string | null): string {
    const parts = (fullName ?? '').trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return 'A friend';
    if (parts.length === 1) return parts[0];
    return `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
  }

  /** Redeems someone else's code — one-time per account, credits both sides. */
  async redeem(userId: string, rawCode: string) {
    const code = rawCode.trim().toUpperCase();

    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { referredById: true, referralCode: true },
    });
    if (user.referredById) {
      throw new BadRequestException('You have already used a referral code');
    }

    const referrer = await this.prisma.user.findUnique({ where: { referralCode: code } });
    if (!referrer) {
      throw new NotFoundException('That referral code does not exist');
    }
    if (referrer.id === userId) {
      throw new BadRequestException('You cannot use your own referral code');
    }

    await this.prisma.$transaction(async (tx) => {
      // Claim the one-time redemption atomically — concurrent requests with
      // different codes must not both succeed.
      const claimed = await tx.user.updateMany({
        where: { id: userId, referredById: null },
        data: { referredById: referrer.id, coinsBalance: { increment: REFEREE_BONUS_COINS } },
      });
      if (claimed.count === 0) {
        throw new BadRequestException('You have already used a referral code');
      }
      await tx.user.update({
        where: { id: referrer.id },
        data: { coinsBalance: { increment: REFERRER_BONUS_COINS } },
      });
      await tx.coinTransaction.createMany({
        data: [
          { userId, amount: REFEREE_BONUS_COINS, reason: CoinTransactionReason.REFERRAL_REFEREE_BONUS },
          { userId: referrer.id, amount: REFERRER_BONUS_COINS, reason: CoinTransactionReason.REFERRAL_REFERRER_BONUS },
        ],
      });
    });

    const summary = await this.getSummary(userId);
    return { ...summary, coinsEarned: REFEREE_BONUS_COINS };
  }

  /**
   * Non-throwing evaluation — re-run on every cart read and at order placement
   * so a redemption that stops qualifying (cart dropped below ₹1000, balance
   * changed) is caught without erroring out, mirroring `CouponsService.evaluate`.
   */
  async evaluateRedemption(
    userId: string,
    itemsTotal: number,
    requestedCoins: number,
  ): Promise<CoinRedemptionEvaluation> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { coinsBalance: true },
    });

    const eligible = itemsTotal >= PRICING.COINS_MIN_ORDER_VALUE;
    const maxRedeemable = eligible
      ? Math.min(user.coinsBalance, PRICING.MAX_REDEEMABLE_COINS)
      : 0;
    const redeemed = Math.max(0, Math.min(requestedCoins, maxRedeemable));

    let invalidReason: string | null = null;
    if (requestedCoins > 0 && redeemed < requestedCoins) {
      invalidReason = !eligible
        ? `Add items worth ₹${PRICING.COINS_MIN_ORDER_VALUE - itemsTotal} more to use your coins`
        : 'Your FreshBhoj Coins balance has changed';
    }

    return {
      balance: user.coinsBalance,
      eligible,
      maxRedeemable,
      redeemed,
      discount: redeemed,
      invalidReason,
    };
  }

  private generateCode(): string {
    let code = '';
    for (let i = 0; i < CODE_LENGTH; i++) {
      code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    }
    return code;
  }
}
