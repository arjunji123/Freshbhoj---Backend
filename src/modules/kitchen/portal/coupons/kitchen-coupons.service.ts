import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Coupon, CouponType, OrderStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../../../prisma/prisma.service';
import { getCheckoutLimit } from '../../../../common/utils/checkout-config';
import { CreateKitchenCouponDto, UpdateKitchenCouponDto } from './kitchen-coupons.dto';

const DAY_MS = 86_400_000;
/** A kitchen may keep at most this many coupons switched on at once. */
export const MAX_ACTIVE_KITCHEN_COUPONS = 20;
const MAX_VALIDITY_DAYS = 90;
const MAX_START_AHEAD_DAYS = 60;
const MAX_MIN_ORDER = 5000;

/**
 * Coupons created by a kitchen partner for its own meals. Rules:
 *  - ownership: every read/write is scoped to the caller's kitchen (`Coupon.kitchenId`); the coupon only ever applies
 *    to carts of that kitchen (see CouponsService.evaluate);
 *  - bounds: PERCENT <= `coupons.kitchenMaxPercent` (default 50) with a cap <= `coupons.kitchenMaxFlatRs` (default 200,
 *    required: defaults to that max); FLAT <= `coupons.kitchenMaxFlatRs` and at most 50% of the minimum order;
 *  - commission: the KITCHEN BEARS THE DISCOUNT. Commission is charged on `itemsTotal - discount` (like every
 *    coupon), so the kitchen's net shrinks by the discount x (1 - commission %), FreshBhoj funds nothing.
 */
@Injectable()
export class KitchenCouponsService {
  constructor(private readonly prisma: PrismaService) {}

  private async requireKitchen(accountId: string) {
    const kitchen = await this.prisma.kitchen.findUnique({ where: { accountId }, select: { id: true } });
    if (!kitchen) throw new BadRequestException('Complete onboarding to create your kitchen first');
    return kitchen;
  }

  private status(c: Pick<Coupon, 'isActive' | 'validFrom' | 'validTill' | 'usageLimit' | 'usedCount'>) {
    const now = Date.now();
    if (!c.isActive) return 'INACTIVE';
    if (c.validTill.getTime() <= now) return 'EXPIRED';
    if (c.validFrom.getTime() > now) return 'SCHEDULED';
    if (c.usageLimit != null && c.usedCount >= c.usageLimit) return 'EXHAUSTED';
    return 'ACTIVE';
  }

  private shape(c: Coupon) {
    return {
      id: c.id, code: c.code, title: c.title, description: c.description, type: c.type, value: c.value,
      minOrderValue: c.minOrderValue, maxDiscount: c.maxDiscount, validFrom: c.validFrom, validTill: c.validTill,
      usageLimit: c.usageLimit, perUserLimit: c.perUserLimit, usedCount: c.usedCount, isActive: c.isActive,
      status: this.status(c), createdAt: c.createdAt,
    };
  }

  /** Limits the UI shows next to the form (same numbers the server enforces). */
  limits() {
    return {
      maxPercent: getCheckoutLimit('kitchenCouponMaxPercent'),
      maxFlatRs: getCheckoutLimit('kitchenCouponMaxFlatRs'),
      maxMinOrderRs: MAX_MIN_ORDER,
      maxValidityDays: MAX_VALIDITY_DAYS,
      maxActive: MAX_ACTIVE_KITCHEN_COUPONS,
    };
  }

  async list(accountId: string) {
    const kitchen = await this.requireKitchen(accountId);
    const rows = await this.prisma.coupon.findMany({ where: { kitchenId: kitchen.id }, orderBy: { createdAt: 'desc' }, take: 100 });
    const redemptions = rows.length
      ? await this.prisma.order.groupBy({
          by: ['couponCode'],
          where: { kitchenId: kitchen.id, couponCode: { in: rows.map((r) => r.code) }, status: { notIn: [OrderStatus.CANCELLED, OrderStatus.PENDING_PAYMENT] } },
          _count: { _all: true },
          _sum: { discount: true },
        })
      : [];
    const byCode = new Map(redemptions.map((r) => [r.couponCode, r]));
    return {
      limits: this.limits(),
      items: rows.map((c) => ({
        ...this.shape(c),
        redemptions: byCode.get(c.code)?._count._all ?? 0,
        // order.discount also contains coin discount, so this is an upper bound; label it as such in the UI.
        discountGivenRs: byCode.get(c.code)?._sum.discount ?? 0,
      })),
    };
  }

  private validateBounds(v: { type: CouponType; value: number; minOrderValue: number; maxDiscount: number | null; validFrom: Date; validTill: Date; usageLimit: number | null }, creating: boolean) {
    const maxPercent = getCheckoutLimit('kitchenCouponMaxPercent');
    const maxFlat = getCheckoutLimit('kitchenCouponMaxFlatRs');
    const bad = (field: string, msg: string): never => {
      throw new BadRequestException({ message: msg, code: 'COUPON_BOUNDS', field });
    };
    if (v.minOrderValue < 0 || v.minOrderValue > MAX_MIN_ORDER) bad('minOrderValue', `Minimum order must be between ₹0 and ₹${MAX_MIN_ORDER}`);
    if (v.type === CouponType.PERCENT) {
      if (v.value < 1 || v.value > maxPercent) bad('value', `A percent coupon can be 1% to ${maxPercent}%`);
      if (v.maxDiscount == null || v.maxDiscount < 1 || v.maxDiscount > maxFlat) bad('maxDiscount', `A percent coupon needs a maximum discount of ₹1 to ₹${maxFlat}`);
    } else {
      if (v.value < 1 || v.value > maxFlat) bad('value', `A flat coupon can be ₹1 to ₹${maxFlat}`);
      if (v.maxDiscount != null) bad('maxDiscount', 'Maximum discount only applies to percent coupons');
      if (v.minOrderValue < v.value * 2) bad('minOrderValue', `A flat discount can be at most half of the minimum order (set a minimum order of at least ₹${v.value * 2})`);
    }
    if (v.validTill <= v.validFrom) bad('validTill', 'The end date must be after the start date');
    if (creating && v.validTill.getTime() <= Date.now()) bad('validTill', 'The end date must be in the future');
    if (v.validTill.getTime() - v.validFrom.getTime() > MAX_VALIDITY_DAYS * DAY_MS) bad('validTill', `A coupon can run for at most ${MAX_VALIDITY_DAYS} days`);
    if (v.validFrom.getTime() - Date.now() > MAX_START_AHEAD_DAYS * DAY_MS) bad('validFrom', `A coupon can start at most ${MAX_START_AHEAD_DAYS} days from now`);
  }

  async create(accountId: string, dto: CreateKitchenCouponDto) {
    const kitchen = await this.requireKitchen(accountId);
    const data = {
      code: dto.code, title: dto.title, description: dto.description ?? null, type: dto.type, value: dto.value,
      minOrderValue: dto.minOrderValue ?? 0,
      maxDiscount: dto.type === CouponType.PERCENT ? (dto.maxDiscount ?? getCheckoutLimit('kitchenCouponMaxFlatRs')) : (dto.maxDiscount ?? null),
      validFrom: dto.validFrom ? new Date(dto.validFrom) : new Date(), validTill: new Date(dto.validTill),
      usageLimit: dto.usageLimit ?? null, perUserLimit: dto.perUserLimit ?? 1, isActive: dto.isActive ?? true,
    };
    this.validateBounds(data, true);
    if (data.isActive) await this.assertActiveCapacity(kitchen.id);
    try {
      return this.shape(await this.prisma.coupon.create({ data: { ...data, kitchenId: kitchen.id } }));
    } catch (e: any) {
      if (e?.code === 'P2002') throw new ConflictException(`The code ${data.code} is already taken - choose another`);
      throw e;
    }
  }

  private async assertActiveCapacity(kitchenId: string, exceptId?: string) {
    const active = await this.prisma.coupon.count({ where: { kitchenId, isActive: true, validTill: { gt: new Date() }, ...(exceptId && { id: { not: exceptId } }) } });
    if (active >= MAX_ACTIVE_KITCHEN_COUPONS) {
      throw new BadRequestException({ message: `You can have ${MAX_ACTIVE_KITCHEN_COUPONS} active coupons at a time - switch one off first`, code: 'COUPON_LIMIT' });
    }
  }

  private async owned(accountId: string, id: string) {
    const kitchen = await this.requireKitchen(accountId);
    const c = await this.prisma.coupon.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Coupon not found');
    // A platform coupon (kitchenId null) or another kitchen's coupon is never editable from here.
    if (c.kitchenId !== kitchen.id) throw new ForbiddenException('This coupon does not belong to your kitchen');
    return { kitchen, coupon: c };
  }

  async update(accountId: string, id: string, dto: UpdateKitchenCouponDto) {
    const { kitchen, coupon: cur } = await this.owned(accountId, id);
    const merged = {
      type: cur.type,
      value: dto.value ?? cur.value,
      minOrderValue: dto.minOrderValue ?? cur.minOrderValue,
      maxDiscount: dto.maxDiscount === undefined ? cur.maxDiscount : dto.maxDiscount,
      validFrom: dto.validFrom ? new Date(dto.validFrom) : cur.validFrom,
      validTill: dto.validTill ? new Date(dto.validTill) : cur.validTill,
      usageLimit: dto.usageLimit === undefined ? cur.usageLimit : dto.usageLimit,
    };
    this.validateBounds(merged, false);
    if (merged.usageLimit != null && merged.usageLimit < cur.usedCount) {
      throw new ConflictException(`The usage limit cannot be below the ${cur.usedCount} redemptions already used`);
    }
    if (dto.isActive === true && !cur.isActive) await this.assertActiveCapacity(kitchen.id, id);
    const updated = await this.prisma.coupon.update({
      where: { id },
      data: {
        ...(dto.title !== undefined && { title: dto.title }),
        ...(dto.description !== undefined && { description: dto.description }),
        ...(dto.perUserLimit !== undefined && { perUserLimit: dto.perUserLimit }),
        ...(dto.isActive !== undefined && { isActive: dto.isActive }),
        ...merged,
      },
    });
    return this.shape(updated);
  }

  async setActive(accountId: string, id: string, isActive: boolean) {
    const { kitchen, coupon } = await this.owned(accountId, id);
    if (isActive && !coupon.isActive) await this.assertActiveCapacity(kitchen.id, id);
    return this.shape(await this.prisma.coupon.update({ where: { id }, data: { isActive } }));
  }

  async remove(accountId: string, id: string) {
    const { coupon } = await this.owned(accountId, id);
    const orders = await this.prisma.order.count({ where: { couponCode: coupon.code } });
    if (coupon.usedCount > 0 || orders > 0) {
      throw new ConflictException('This coupon was already redeemed - switch it off instead of deleting it');
    }
    await this.prisma.coupon.deleteMany({ where: { id, usedCount: 0 } });
    return { ok: true };
  }
}

export type KitchenCouponWhere = Prisma.CouponWhereInput;
