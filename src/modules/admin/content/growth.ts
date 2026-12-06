import { Body, Controller, Delete, Get, Injectable, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsDateString, IsEnum, IsIn, IsInt, IsOptional,
  IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength,
} from 'class-validator';
import { CouponType, HomeBannerCtaType, HomeBannerPlacement, Prisma, ReelCampaignStatus } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { KitchenAdsService } from '../../kitchen/portal/ads/kitchen-ads.service';
import { AdminOnly, AuditAction } from '../core/admin.decorators';
import {
  AdminBadRequest, AdminListQueryDto, ApiAdminList, CSV_MAX_ROWS, buildOrderBy, calendarDateRangeFilter, csvResponse,
  dateRangeFilter, paginate,
} from '../common';
import { BoolQuery, ConfirmQuery, requireConfirm } from './content.shared';
import { revenueOf, revenueSql } from '../../../common/utils/revenue';

const n = (v: unknown) => (v == null ? 0 : Number(v));
const upper = () => Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value));
const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

// ═════════════════════════════ COUPONS ═════════════════════════════
export class ListCouponsQuery extends AdminListQueryDto {
  /** active = isActive and within window; inactive = switched off; expired; scheduled = starts later */
  @IsOptional() @IsIn(['active', 'inactive', 'expired', 'scheduled']) status?: string;
  @IsOptional() @IsEnum(CouponType) type?: CouponType;
  /** Only coupons created by this kitchen partner */
  @IsOptional() @IsUUID() kitchenId?: string;
  /** PLATFORM = created by FreshBhoj, KITCHEN = created by a kitchen partner */
  @IsOptional() @IsIn(['PLATFORM', 'KITCHEN']) createdBy?: string;
}
const COUPON_KITCHEN_INCLUDE = { kitchen: { select: { id: true, name: true } } } satisfies Prisma.CouponInclude;
const COUPON_SORT = ['createdAt', 'validFrom', 'validTill', 'usedCount', 'value', 'code'];

export class CreateCouponDto {
  @upper() @IsString() @Matches(/^[A-Z0-9_-]{3,20}$/, { message: 'code must be 3-20 chars: A-Z, 0-9, _ or -' })
  code: string;

  @trim() @IsString() @MinLength(3) @MaxLength(80) title: string;
  @IsOptional() @trim() @IsString() @MaxLength(300) description?: string;
  @IsEnum(CouponType) type: CouponType;
  @Type(() => Number) @IsInt() @Min(1) @Max(100000) value: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100000) minOrderValue?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000) maxDiscount?: number;
  @IsOptional() @IsDateString() validFrom?: string;
  @IsDateString() validTill: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10_000_000) usageLimit?: number;
  /** 0 = unlimited per user */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1000) perUserLimit?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

/** `code` is immutable. `null` for maxDiscount/usageLimit clears the cap. */
export class UpdateCouponDto {
  @IsOptional() @trim() @IsString() @MinLength(3) @MaxLength(80) title?: string;
  @IsOptional() @trim() @IsString() @MaxLength(300) description?: string;
  @IsOptional() @IsEnum(CouponType) type?: CouponType;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000) value?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100000) minOrderValue?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000) maxDiscount?: number | null;
  @IsOptional() @IsDateString() validFrom?: string;
  @IsOptional() @IsDateString() validTill?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10_000_000) usageLimit?: number | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1000) perUserLimit?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

@Injectable()
export class AdminCouponsService {
  constructor(private readonly prisma: PrismaService) {}

  private status(c: { isActive: boolean; validFrom: Date; validTill: Date; usageLimit: number | null; usedCount: number }) {
    const now = Date.now();
    if (!c.isActive) return 'INACTIVE';
    if (c.validTill.getTime() <= now) return 'EXPIRED';
    if (c.validFrom.getTime() > now) return 'SCHEDULED';
    if (c.usageLimit != null && c.usedCount >= c.usageLimit) return 'EXHAUSTED';
    return 'ACTIVE';
  }

  /** Redemptions & coupon-only discount (Order.discount minus coin share) per code, in one query. */
  private async usage(codes: string[]) {
    if (!codes.length) return new Map<string, { redemptions: number; discountGivenRs: number; uniqueUsers: number; revenueRs: number }>();
    const rows = await this.prisma.$queryRaw<any[]>`
      SELECT "couponCode" AS code, count(*)::bigint AS redemptions,
             COALESCE(sum(GREATEST("discount" - "coinsRedeemed", 0)),0)::bigint AS discount,
             count(DISTINCT "userId")::bigint AS users, COALESCE(sum(${revenueSql()}),0)::bigint AS revenue
      FROM "orders" WHERE "couponCode" IN (${Prisma.join(codes)}) AND "status" NOT IN ('CANCELLED','PENDING_PAYMENT')
      GROUP BY 1`;
    return new Map(rows.map((r) => [r.code, { redemptions: n(r.redemptions), discountGivenRs: n(r.discount), uniqueUsers: n(r.users), revenueRs: n(r.revenue) }]));
  }

  private shape(c: any, u?: { redemptions: number; discountGivenRs: number; uniqueUsers: number; revenueRs: number }) {
    return { ...c, createdBy: c.kitchenId ? 'KITCHEN' : 'PLATFORM', status: this.status(c), usage: u ?? { redemptions: 0, discountGivenRs: 0, uniqueUsers: 0, revenueRs: 0 } };
  }

  async list(q: ListCouponsQuery, res: any) {
    const now = new Date();
    const range = dateRangeFilter(q.from, q.to);
    const where: Prisma.CouponWhereInput = {
      ...(q.type && { type: q.type }),
      ...(q.kitchenId && { kitchenId: q.kitchenId }),
      ...(q.createdBy === 'KITCHEN' && !q.kitchenId && { kitchenId: { not: null } }),
      ...(q.createdBy === 'PLATFORM' && { kitchenId: null }),
      ...(q.status === 'active' && { isActive: true, validFrom: { lte: now }, validTill: { gt: now } }),
      ...(q.status === 'inactive' && { isActive: false }),
      ...(q.status === 'expired' && { validTill: { lte: now } }),
      ...(q.status === 'scheduled' && { validFrom: { gt: now } }),
      ...(range && { createdAt: range }),
      ...(q.q && { OR: [{ code: { contains: q.q, mode: 'insensitive' } }, { title: { contains: q.q, mode: 'insensitive' } }] }),
    };
    const orderBy = buildOrderBy(q, COUPON_SORT);
    if (q.format === 'csv') {
      const rows = await this.prisma.coupon.findMany({ where, orderBy, take: CSV_MAX_ROWS, include: COUPON_KITCHEN_INCLUDE });
      const usage = await this.usage(rows.map((r) => r.code));
      return csvResponse(res, 'coupons', [
        { header: 'Code', value: (r: any) => r.code }, { header: 'Title', value: (r: any) => r.title },
        { header: 'Created by', value: (r: any) => r.kitchen?.name ?? 'FreshBhoj' },
        { header: 'Type', value: (r: any) => r.type }, { header: 'Value', value: (r: any) => r.value },
        { header: 'Min order', value: (r: any) => r.minOrderValue }, { header: 'Max discount', value: (r: any) => r.maxDiscount },
        { header: 'Valid from', value: (r: any) => r.validFrom }, { header: 'Valid till', value: (r: any) => r.validTill },
        { header: 'Usage limit', value: (r: any) => r.usageLimit }, { header: 'Per user', value: (r: any) => r.perUserLimit },
        { header: 'Used count', value: (r: any) => r.usedCount }, { header: 'Status', value: (r: any) => this.status(r) },
        { header: 'Redemptions', value: (r: any) => usage.get(r.code)?.redemptions ?? 0 },
        { header: 'Discount given (INR)', value: (r: any) => usage.get(r.code)?.discountGivenRs ?? 0 },
      ], rows);
    }
    const page = await paginate(this.prisma.coupon, { where, orderBy, include: COUPON_KITCHEN_INCLUDE }, q);
    const usage = await this.usage(page.items.map((c: any) => c.code));
    return { ...page, items: page.items.map((c: any) => this.shape(c, usage.get(c.code))) };
  }

  async detail(id: string) {
    const c = await this.prisma.coupon.findUnique({ where: { id }, include: COUPON_KITCHEN_INCLUDE });
    if (!c) throw AdminBadRequest.notFound('Coupon', id);
    const [usage, recent] = await Promise.all([
      this.usage([c.code]),
      this.prisma.order.findMany({
        where: { couponCode: c.code, status: { notIn: ['CANCELLED', 'PENDING_PAYMENT'] } },
        orderBy: { createdAt: 'desc' }, take: 10,
        select: { id: true, orderNumber: true, totalAmount: true, tipAmount: true, discount: true, coinsRedeemed: true, createdAt: true, user: { select: { id: true, fullName: true } } },
      }),
    ]);
    return { ...this.shape(c, usage.get(c.code)), recentOrders: recent };
  }

  private validate(v: { type: CouponType; value: number; minOrderValue: number; maxDiscount: number | null; validFrom: Date; validTill: Date; usageLimit: number | null }, creating: boolean) {
    if (v.type === CouponType.PERCENT && (v.value < 1 || v.value > 100)) throw AdminBadRequest.invalidField('value', 'a PERCENT coupon must be 1-100');
    if (v.type === CouponType.FLAT && v.maxDiscount != null) throw AdminBadRequest.invalidField('maxDiscount', 'only valid for PERCENT coupons');
    if (v.type === CouponType.FLAT && v.minOrderValue > 0 && v.value > v.minOrderValue) throw AdminBadRequest.invalidField('value', 'a FLAT discount cannot exceed the minimum order value');
    if (creating && v.validTill.getTime() <= Date.now()) throw AdminBadRequest.invalidField('validTill', 'must be in the future');
    if (v.validTill <= v.validFrom) throw AdminBadRequest.invalidField('validTill', 'must be after validFrom');
  }

  async create(dto: CreateCouponDto) {
    const data = {
      code: dto.code, title: dto.title, description: dto.description ?? null, type: dto.type, value: dto.value,
      minOrderValue: dto.minOrderValue ?? 0, maxDiscount: dto.maxDiscount ?? null,
      validFrom: dto.validFrom ? new Date(dto.validFrom) : new Date(), validTill: new Date(dto.validTill),
      usageLimit: dto.usageLimit ?? null, perUserLimit: dto.perUserLimit ?? 1, isActive: dto.isActive ?? true,
    };
    this.validate(data, true);
    if (await this.prisma.coupon.findUnique({ where: { code: data.code }, select: { id: true } })) {
      throw AdminBadRequest.conflict(`Coupon code ${data.code} already exists`);
    }
    try {
      const c = await this.prisma.coupon.create({ data });
      return this.detail(c.id);
    } catch (e: any) {
      if (e?.code === 'P2002') throw AdminBadRequest.conflict(`Coupon code ${data.code} already exists`);
      throw e;
    }
  }

  async update(id: string, dto: UpdateCouponDto) {
    const cur = await this.prisma.coupon.findUnique({ where: { id } });
    if (!cur) throw AdminBadRequest.notFound('Coupon', id);
    const merged = {
      type: dto.type ?? cur.type,
      value: dto.value ?? cur.value,
      minOrderValue: dto.minOrderValue ?? cur.minOrderValue,
      maxDiscount: dto.maxDiscount === undefined ? cur.maxDiscount : dto.maxDiscount,
      validFrom: dto.validFrom ? new Date(dto.validFrom) : cur.validFrom,
      validTill: dto.validTill ? new Date(dto.validTill) : cur.validTill,
      usageLimit: dto.usageLimit === undefined ? cur.usageLimit : dto.usageLimit,
    };
    // Switching to FLAT drops a stale percent cap rather than failing.
    if (dto.type === CouponType.FLAT && dto.maxDiscount === undefined) merged.maxDiscount = null;
    this.validate(merged, false);
    if (merged.usageLimit != null && merged.usageLimit < cur.usedCount) {
      throw AdminBadRequest.conflict(`usageLimit cannot be below the ${cur.usedCount} redemptions already used`);
    }
    await this.prisma.coupon.update({
      where: { id },
      data: {
        ...(dto.title !== undefined && { title: dto.title }),
        ...(dto.description !== undefined && { description: dto.description }),
        ...(dto.perUserLimit !== undefined && { perUserLimit: dto.perUserLimit }),
        ...(dto.isActive !== undefined && { isActive: dto.isActive }),
        ...merged,
      },
    });
    return this.detail(id);
  }

  async setActive(id: string, isActive: boolean) {
    const c = await this.prisma.coupon.findUnique({ where: { id }, select: { isActive: true } });
    if (!c) throw AdminBadRequest.notFound('Coupon', id);
    if (c.isActive === isActive) throw AdminBadRequest.conflict(`Coupon is already ${isActive ? 'active' : 'deactivated'}`);
    await this.prisma.coupon.update({ where: { id }, data: { isActive } });
    return this.detail(id);
  }

  async remove(id: string) {
    const c = await this.prisma.coupon.findUnique({ where: { id }, select: { code: true, usedCount: true } });
    if (!c) throw AdminBadRequest.notFound('Coupon', id);
    const orders = await this.prisma.order.count({ where: { couponCode: c.code } });
    if (c.usedCount > 0 || orders > 0) {
      throw AdminBadRequest.conflict(`Coupon ${c.code} was redeemed (${Math.max(c.usedCount, orders)} orders reference it): deactivate it instead of deleting`);
    }
    await this.prisma.coupon.delete({ where: { id } });
    return { ok: true };
  }
}

@AdminOnly('Content · Coupons', 'content')
@Controller('admin/content/coupons')
export class AdminCouponsController {
  constructor(private readonly svc: AdminCouponsService) {}

  @Get() @ApiAdminList({ sort: COUPON_SORT, csv: true })
  list(@Query() q: ListCouponsQuery, @Res({ passthrough: true }) res: any) { return this.svc.list(q, res); }

  @Get(':id') @ApiOperation({ summary: 'Coupon + usage stats (redemptions, discount given) + recent orders' })
  detail(@Param('id') id: string) { return this.svc.detail(id); }

  @Post() @AuditAction('coupon.create', 'Coupon') create(@Body() dto: CreateCouponDto) { return this.svc.create(dto); }

  @Patch(':id') @AuditAction('coupon.update', 'Coupon')
  update(@Param('id') id: string, @Body() dto: UpdateCouponDto) { return this.svc.update(id, dto); }

  @Post(':id/activate') @AuditAction('coupon.activate', 'Coupon') activate(@Param('id') id: string) { return this.svc.setActive(id, true); }
  @Post(':id/deactivate') @AuditAction('coupon.deactivate', 'Coupon') deactivate(@Param('id') id: string) { return this.svc.setActive(id, false); }

  @Delete(':id') @AuditAction('coupon.delete', 'Coupon')
  @ApiOperation({ summary: 'Delete a never-redeemed coupon (?confirm=true); redeemed coupons 409 -> deactivate' })
  del(@Param('id') id: string, @Query() c: ConfirmQuery) { requireConfirm(c, 'this coupon'); return this.svc.remove(id); }
}

// ═════════════════════════════ HOME BANNERS ═════════════════════════════
const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const HEX_MSG = 'must be a hex colour like #1F8A4C';

export class ListBannersQuery extends AdminListQueryDto {
  @IsOptional() @IsEnum(HomeBannerPlacement) placement?: HomeBannerPlacement;
  @IsOptional() @IsString() city?: string;
  @IsOptional() @BoolQuery() @IsIn([true, false]) active?: boolean;
  @IsOptional() @IsIn(['live', 'scheduled', 'expired', 'inactive']) status?: string;
}
const BANNER_SORT = ['sortOrder', 'createdAt', 'startsAt', 'endsAt', 'title'];

class BannerFields {
  @IsOptional() @trim() @IsString() @MinLength(1) @MaxLength(80) title?: string;
  @IsOptional() @trim() @IsString() @MaxLength(140) subtitle?: string | null;
  @IsOptional() @IsString() @MaxLength(500) @Matches(/^https?:\/\/\S+$/i, { message: 'imageUrl must be an http(s) URL' }) imageUrl?: string | null;
  @IsOptional() @Matches(HEX, { message: `gradientFrom ${HEX_MSG}` }) gradientFrom?: string | null;
  @IsOptional() @Matches(HEX, { message: `gradientTo ${HEX_MSG}` }) gradientTo?: string | null;
  @IsOptional() @trim() @IsString() @MaxLength(30) ctaLabel?: string | null;
  @IsOptional() @IsEnum(HomeBannerCtaType) ctaType?: HomeBannerCtaType | null;
  @IsOptional() @trim() @IsString() @MaxLength(500) ctaTarget?: string | null;
  @IsOptional() @IsEnum(HomeBannerPlacement) placement?: HomeBannerPlacement;
  @IsOptional() @trim() @IsString() @MaxLength(60) city?: string | null;
  @IsOptional() @IsDateString() startsAt?: string | null;
  @IsOptional() @IsDateString() endsAt?: string | null;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100000) sortOrder?: number;
}
export class CreateBannerDto extends BannerFields {
  @trim() @IsString() @MinLength(1) @MaxLength(80) declare title: string;
}
export class UpdateBannerDto extends BannerFields {}
export class ReorderDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ArrayUnique() @IsUUID('all', { each: true })
  ids: string[];
}

@Injectable()
export class AdminBannersService {
  constructor(private readonly prisma: PrismaService) {}

  private status(b: { isActive: boolean; startsAt: Date | null; endsAt: Date | null }) {
    const now = Date.now();
    if (!b.isActive) return 'INACTIVE';
    if (b.endsAt && b.endsAt.getTime() <= now) return 'EXPIRED';
    if (b.startsAt && b.startsAt.getTime() > now) return 'SCHEDULED';
    return 'LIVE';
  }
  private shape(b: any) { return { ...b, status: this.status(b) }; }

  async list(q: ListBannersQuery, res: any) {
    const now = new Date();
    const range = dateRangeFilter(q.from, q.to);
    const and: Prisma.HomeBannerWhereInput[] = [];
    if (q.status === 'live') and.push({ isActive: true, OR: [{ startsAt: null }, { startsAt: { lte: now } }] }, { OR: [{ endsAt: null }, { endsAt: { gt: now } }] });
    if (q.status === 'scheduled') and.push({ isActive: true, startsAt: { gt: now } });
    if (q.status === 'expired') and.push({ isActive: true, endsAt: { lte: now } });
    if (q.status === 'inactive') and.push({ isActive: false });
    const where: Prisma.HomeBannerWhereInput = {
      ...(q.placement && { placement: q.placement }),
      ...(q.city && { city: { equals: q.city, mode: 'insensitive' } }),
      ...(q.active !== undefined && { isActive: q.active }),
      ...(range && { createdAt: range }),
      ...(q.q && { OR: [{ title: { contains: q.q, mode: 'insensitive' } }, { subtitle: { contains: q.q, mode: 'insensitive' } }] }),
      ...(and.length && { AND: and }),
    };
    const orderBy = buildOrderBy(q, BANNER_SORT, { field: 'sortOrder', order: 'asc' });
    if (q.format === 'csv') {
      const rows = await this.prisma.homeBanner.findMany({ where, orderBy, take: CSV_MAX_ROWS });
      return csvResponse(res, 'banners', [
        { header: 'ID', value: (r: any) => r.id }, { header: 'Title', value: (r: any) => r.title },
        { header: 'Placement', value: (r: any) => r.placement }, { header: 'City', value: (r: any) => r.city },
        { header: 'CTA', value: (r: any) => (r.ctaType ? `${r.ctaType}:${r.ctaTarget ?? ''}` : '') },
        { header: 'Starts', value: (r: any) => r.startsAt }, { header: 'Ends', value: (r: any) => r.endsAt },
        { header: 'Status', value: (r: any) => this.status(r) }, { header: 'Sort', value: (r: any) => r.sortOrder },
      ], rows);
    }
    return paginate(this.prisma.homeBanner, { where, orderBy }, q, (b) => this.shape(b));
  }

  async detail(id: string) {
    const b = await this.prisma.homeBanner.findUnique({ where: { id } });
    if (!b) throw AdminBadRequest.notFound('Banner', id);
    return this.shape(b);
  }

  /** Validates the final (merged) banner state; returns normalised column values. */
  private async normalise(v: any) {
    if ((v.gradientFrom == null) !== (v.gradientTo == null)) throw AdminBadRequest.invalidField('gradientFrom/gradientTo', 'provide both colours or neither');
    if (v.startsAt && v.endsAt && v.endsAt <= v.startsAt) throw AdminBadRequest.invalidField('endsAt', 'must be after startsAt');
    if (!v.imageUrl && v.gradientFrom == null) throw AdminBadRequest.invalidField('imageUrl', 'a banner needs an imageUrl or a gradient (gradientFrom + gradientTo)');
    const type: HomeBannerCtaType | null = v.ctaType ?? null;
    let target: string | null = v.ctaTarget ?? null;
    if (!type) {
      if (target) throw AdminBadRequest.invalidField('ctaTarget', 'requires a ctaType');
      return { ...v, ctaLabel: v.ctaLabel ?? null, ctaTarget: null };
    }
    if (!v.ctaLabel) throw AdminBadRequest.invalidField('ctaLabel', 'required when ctaType is set');
    switch (type) {
      case 'BHOJ_FIT':
      case 'SUBSCRIPTIONS':
        if (target) throw AdminBadRequest.invalidField('ctaTarget', `must be empty for ${type}`);
        break;
      case 'ROUTE':
        if (!target || !/^[A-Za-z][A-Za-z0-9_/-]{1,59}$/.test(target)) throw AdminBadRequest.invalidField('ctaTarget', 'ROUTE needs an app route name, e.g. "Cart"');
        break;
      case 'URL':
        if (!target || !/^https:\/\/\S+$/i.test(target)) throw AdminBadRequest.invalidField('ctaTarget', 'URL needs an https:// link');
        break;
      case 'MEAL':
      case 'KITCHEN': {
        if (!target || !/^[0-9a-fA-F-]{36}$/.test(target)) throw AdminBadRequest.invalidField('ctaTarget', `${type} needs a ${type.toLowerCase()} id (UUID)`);
        const found = type === 'MEAL'
          ? await this.prisma.meal.findUnique({ where: { id: target }, select: { id: true } })
          : await this.prisma.kitchen.findUnique({ where: { id: target }, select: { id: true } });
        if (!found) throw AdminBadRequest.invalidField('ctaTarget', `${type.toLowerCase()} ${target} does not exist`);
        break;
      }
      case 'CATEGORY': {
        if (!target) throw AdminBadRequest.invalidField('ctaTarget', 'CATEGORY needs a category slug');
        target = target.toLowerCase();
        const found = await this.prisma.mealCategory.findUnique({ where: { slug: target }, select: { id: true } });
        if (!found) throw AdminBadRequest.invalidField('ctaTarget', `category slug "${target}" does not exist`);
        break;
      }
    }
    return { ...v, ctaTarget: target };
  }

  private toData(dto: BannerFields) {
    const out: any = { ...dto };
    if (dto.startsAt !== undefined) out.startsAt = dto.startsAt ? new Date(dto.startsAt) : null;
    if (dto.endsAt !== undefined) out.endsAt = dto.endsAt ? new Date(dto.endsAt) : null;
    return out;
  }

  async create(dto: CreateBannerDto) {
    const merged = await this.normalise({
      subtitle: null, imageUrl: null, gradientFrom: null, gradientTo: null, ctaLabel: null, ctaType: null, ctaTarget: null,
      city: null, startsAt: null, endsAt: null, isActive: true, placement: 'HOME_TOP', ...this.toData(dto),
    });
    if (merged.sortOrder === undefined) {
      const max = await this.prisma.homeBanner.aggregate({ where: { placement: merged.placement }, _max: { sortOrder: true } });
      merged.sortOrder = (max._max.sortOrder ?? -10) + 10;
    }
    const b = await this.prisma.homeBanner.create({ data: merged });
    return this.shape(b);
  }

  async update(id: string, dto: UpdateBannerDto) {
    const cur = await this.prisma.homeBanner.findUnique({ where: { id } });
    if (!cur) throw AdminBadRequest.notFound('Banner', id);
    const patch = this.toData(dto);
    // Changing the CTA type without a new target must not silently keep the old, now-invalid target.
    if (dto.ctaType !== undefined && dto.ctaType !== cur.ctaType && dto.ctaTarget === undefined) patch.ctaTarget = null;
    const { id: _i, createdAt: _c, updatedAt: _u, ...base } = cur;
    const merged = await this.normalise({ ...base, ...patch });
    const b = await this.prisma.homeBanner.update({ where: { id }, data: merged });
    return this.shape(b);
  }

  async reorder(ids: string[]) {
    const found = await this.prisma.homeBanner.findMany({ where: { id: { in: ids } }, select: { id: true } });
    const missing = ids.filter((i) => !found.some((f) => f.id === i));
    if (missing.length) throw AdminBadRequest.notFound('Banner', missing.join(', '));
    await this.prisma.$transaction(ids.map((id, i) => this.prisma.homeBanner.update({ where: { id }, data: { sortOrder: i * 10 } })));
    const rows = await this.prisma.homeBanner.findMany({ where: { id: { in: ids } }, orderBy: { sortOrder: 'asc' } });
    return { ok: true, items: rows.map((b) => this.shape(b)) };
  }

  async remove(id: string) {
    const b = await this.prisma.homeBanner.findUnique({ where: { id }, select: { id: true } });
    if (!b) throw AdminBadRequest.notFound('Banner', id);
    await this.prisma.homeBanner.delete({ where: { id } });
    return { ok: true };
  }
}

@AdminOnly('Content · Banners', 'content')
@Controller('admin/content/banners')
export class AdminBannersController {
  constructor(private readonly svc: AdminBannersService) {}

  @Get() @ApiAdminList({ sort: BANNER_SORT, csv: true })
  list(@Query() q: ListBannersQuery, @Res({ passthrough: true }) res: any) { return this.svc.list(q, res); }

  /** Declared before `:id` so "reorder" is never read as an id (POST vs GET differ anyway). */
  @Post('reorder') @AuditAction('banner.reorder', 'HomeBanner')
  @ApiOperation({ summary: 'Set display order: sortOrder = index*10 following the given id order' })
  reorder(@Body() dto: ReorderDto) { return this.svc.reorder(dto.ids); }

  @Get(':id') detail(@Param('id') id: string) { return this.svc.detail(id); }
  @Post() @AuditAction('banner.create', 'HomeBanner') create(@Body() dto: CreateBannerDto) { return this.svc.create(dto); }
  @Patch(':id') @AuditAction('banner.update', 'HomeBanner') update(@Param('id') id: string, @Body() dto: UpdateBannerDto) { return this.svc.update(id, dto); }

  @Delete(':id') @AuditAction('banner.delete', 'HomeBanner')
  del(@Param('id') id: string, @Query() c: ConfirmQuery) { requireConfirm(c, 'this banner'); return this.svc.remove(id); }
}

// ═════════════════════════════ ADS (reel campaigns) ═════════════════════════════
export class ListAdsQuery extends AdminListQueryDto {
  @IsOptional() @IsEnum(ReelCampaignStatus) status?: ReelCampaignStatus;
  @IsOptional() @IsUUID() kitchenId?: string;
  @IsOptional() @IsUUID() reelId?: string;
}
const AD_SORT = ['createdAt', 'dailyBudgetRs', 'endDate', 'status'];

@Injectable()
export class AdminAdsService {
  constructor(private readonly prisma: PrismaService, private readonly ads: KitchenAdsService) {}

  private static readonly SELECT = {
    id: true, kitchenId: true, reelId: true, dailyBudgetRs: true, durationDays: true, endDate: true, status: true,
    accruedSpendRs: true, accrualAnchor: true, pausedAt: true, endedAt: true, createdAt: true,
    kitchen: { select: { id: true, name: true, city: true } },
    reel: { select: { id: true, caption: true, thumbnailUrl: true } },
  } satisfies Prisma.ReelCampaignSelect;

  private async statsFor(ids: string[]) {
    if (!ids.length) return new Map<string, { impressions: number; clicks: number }>();
    const rows = await this.prisma.reelCampaignDailyStat.groupBy({ by: ['campaignId'], where: { campaignId: { in: ids } }, _sum: { impressions: true, clicks: true } });
    return new Map(rows.map((r) => [r.campaignId, { impressions: r._sum.impressions ?? 0, clicks: r._sum.clicks ?? 0 }]));
  }

  async list(q: ListAdsQuery, res: any) {
    const range = dateRangeFilter(q.from, q.to);
    const where: Prisma.ReelCampaignWhereInput = {
      ...(q.status && { status: q.status }),
      ...(q.kitchenId && { kitchenId: q.kitchenId }),
      ...(q.reelId && { reelId: q.reelId }),
      ...(range && { createdAt: range }),
      ...(q.q && { OR: [{ kitchen: { name: { contains: q.q, mode: 'insensitive' } } }, { reel: { caption: { contains: q.q, mode: 'insensitive' } } }] }),
    };
    const orderBy = buildOrderBy(q, AD_SORT);
    const shape = (c: any, s?: { impressions: number; clicks: number }) => ({
      ...c,
      impressions: s?.impressions ?? 0, clicks: s?.clicks ?? 0,
      ctrPct: s && s.impressions ? Math.round((s.clicks / s.impressions) * 10000) / 100 : 0,
      totalBudgetRs: c.durationDays ? c.durationDays * c.dailyBudgetRs : null,
    });
    if (q.format === 'csv') {
      const rows = await this.prisma.reelCampaign.findMany({ where, orderBy, take: CSV_MAX_ROWS, select: AdminAdsService.SELECT });
      const stats = await this.statsFor(rows.map((r) => r.id));
      return csvResponse(res, 'ad-campaigns', [
        { header: 'ID', value: (r: any) => r.id }, { header: 'Kitchen', value: (r: any) => r.kitchen.name },
        { header: 'Reel', value: (r: any) => r.reelId }, { header: 'Status', value: (r: any) => r.status },
        { header: 'Daily budget', value: (r: any) => r.dailyBudgetRs }, { header: 'Days', value: (r: any) => r.durationDays },
        { header: 'End date', value: (r: any) => r.endDate },
        { header: 'Impressions', value: (r: any) => stats.get(r.id)?.impressions ?? 0 },
        { header: 'Clicks', value: (r: any) => stats.get(r.id)?.clicks ?? 0 },
        { header: 'Created', value: (r: any) => r.createdAt },
      ], rows);
    }
    const page = await paginate(this.prisma.reelCampaign, { where, orderBy, select: AdminAdsService.SELECT }, q);
    const stats = await this.statsFor(page.items.map((c: any) => c.id));
    return { ...page, items: page.items.map((c: any) => shape(c, stats.get(c.id))) };
  }

  async detail(id: string) {
    const c = await this.prisma.reelCampaign.findUnique({
      where: { id },
      select: { ...AdminAdsService.SELECT, durationDays: true, updatedAt: true, kitchen: { select: { id: true, name: true, city: true, accountId: true } } },
    });
    if (!c) throw AdminBadRequest.notFound('Campaign', id);
    const [daily, orders, refunds] = await Promise.all([
      this.prisma.reelCampaignDailyStat.findMany({ where: { campaignId: id }, orderBy: { date: 'asc' }, select: { date: true, impressions: true, clicks: true } }),
      this.prisma.order.aggregate({
        where: {
          sourceReelId: c.reelId, status: { notIn: ['PENDING_PAYMENT', 'CANCELLED'] },
          createdAt: { gte: c.createdAt, ...(c.endedAt ? { lt: c.endedAt } : {}) },
        },
        _count: { _all: true }, _sum: { totalAmount: true, tipAmount: true },
      }),
      this.prisma.walletTransaction.findMany({ where: { referenceId: id }, orderBy: { createdAt: 'asc' }, select: { type: true, reason: true, amountRs: true, description: true, createdAt: true } }),
    ]);
    const impressions = daily.reduce((s, d) => s + d.impressions, 0);
    const clicks = daily.reduce((s, d) => s + d.clicks, 0);
    const { accountId: _a, ...kitchen } = c.kitchen as any;
    return {
      ...c, kitchen, impressions, clicks, ctrPct: impressions ? Math.round((clicks / impressions) * 10000) / 100 : 0,
      totalBudgetRs: c.durationDays ? c.durationDays * c.dailyBudgetRs : null,
      attributedOrders: orders._count._all, attributedRevenueRs: revenueOf(orders._sum),
      dailyStats: daily, walletTransactions: refunds,
    };
  }

  private async act(id: string, fn: 'stop' | 'pause' | 'resume') {
    const c = await this.prisma.reelCampaign.findUnique({ where: { id }, select: { id: true, status: true, kitchen: { select: { accountId: true } } } });
    if (!c) throw AdminBadRequest.notFound('Campaign', id);
    const accountId = c.kitchen.accountId;
    if (!accountId) throw AdminBadRequest.conflict('Kitchen has no partner account; cannot act on its campaign');
    if (fn === 'stop' && c.status === 'ENDED') throw AdminBadRequest.conflict('Campaign has already ended');
    if (fn === 'pause' && c.status !== 'ACTIVE') throw AdminBadRequest.conflict(`Cannot pause a campaign that is ${c.status}`);
    if (fn === 'resume' && c.status !== 'PAUSED') throw AdminBadRequest.conflict(`Cannot resume a campaign that is ${c.status}`);
    // Reuses the partner-facing logic (settlement, refund of unspent budget, compare-and-set).
    await this.ads[fn](accountId, id);
    return this.detail(id);
  }
  stop(id: string) { return this.act(id, 'stop'); }
  pause(id: string) { return this.act(id, 'pause'); }
  resume(id: string) { return this.act(id, 'resume'); }
}

@AdminOnly('Content · Ads', 'content')
@Controller('admin/content/ads')
export class AdminAdsController {
  constructor(private readonly svc: AdminAdsService) {}

  @Get() @ApiAdminList({ sort: AD_SORT, csv: true })
  list(@Query() q: ListAdsQuery, @Res({ passthrough: true }) res: any) { return this.svc.list(q, res); }
  @Get(':id') @ApiOperation({ summary: 'Campaign with daily stats, attributed orders and wallet ledger entries' })
  detail(@Param('id') id: string) { return this.svc.detail(id); }

  @Post(':id/stop') @AuditAction('ad.stop', 'ReelCampaign')
  @ApiOperation({ summary: 'End the campaign; unspent prepaid budget is refunded to the kitchen wallet (once)' })
  stop(@Param('id') id: string) { return this.svc.stop(id); }
  @Post(':id/pause') @AuditAction('ad.pause', 'ReelCampaign') pause(@Param('id') id: string) { return this.svc.pause(id); }
  @Post(':id/resume') @AuditAction('ad.resume', 'ReelCampaign') resume(@Param('id') id: string) { return this.svc.resume(id); }
}

// ═════════════════════════════ REFERRALS ═════════════════════════════
export class ListReferralsQuery extends AdminListQueryDto {
  @IsOptional() @IsUUID() referrerId?: string;
  @IsOptional() @IsIn(['REWARDED', 'JOINED']) status?: 'REWARDED' | 'JOINED';
}
const REFERRAL_SORT = ['joinedAt', 'coinsPaid'];
const MATCH_WINDOW_S = 60;

@Injectable()
export class AdminReferralsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Pairs each referred user with the referrer's REFERRAL_REFERRER_BONUS row written in the same
   * transaction as the referee's REFERRAL_REFEREE_BONUS row (same pairing idea as ReferralService.getHistory,
   * done in SQL so the whole list is one query). Closest-in-time wins.
   */
  private baseSql(filters: Prisma.Sql) {
    return Prisma.sql`
      WITH ref AS (
        SELECT u."id" AS referred_id, u."fullName" AS referred_name, u."phone" AS referred_phone, u."createdAt" AS joined_at,
               u."referredById" AS referrer_id, r."fullName" AS referrer_name, r."phone" AS referrer_phone,
               e."createdAt" AS redeemed_at, e."amount" AS referee_coins
        FROM "users" u
        JOIN "users" r ON r."id" = u."referredById"
        LEFT JOIN LATERAL (
          SELECT "createdAt", "amount" FROM "coin_transactions"
          WHERE "userId" = u."id" AND "reason" = 'REFERRAL_REFEREE_BONUS' ORDER BY "createdAt" ASC LIMIT 1
        ) e ON TRUE
        WHERE u."referredById" IS NOT NULL ${filters}
      ), paired AS (
        SELECT ref.*, p."amount" AS referrer_coins, p."createdAt" AS rewarded_at
        FROM ref LEFT JOIN LATERAL (
          SELECT "amount", "createdAt" FROM "coin_transactions"
          WHERE "userId" = ref.referrer_id AND "reason" = 'REFERRAL_REFERRER_BONUS' AND ref.redeemed_at IS NOT NULL
            AND abs(extract(epoch FROM ("createdAt" - ref.redeemed_at))) <= ${MATCH_WINDOW_S}
          ORDER BY abs(extract(epoch FROM ("createdAt" - ref.redeemed_at))) ASC LIMIT 1
        ) p ON TRUE
      )`;
  }

  private filters(q: ListReferralsQuery) {
    const range = dateRangeFilter(q.from, q.to);
    const parts: Prisma.Sql[] = [];
    if (q.referrerId) parts.push(Prisma.sql`AND u."referredById" = ${q.referrerId}`);
    if (range?.gte) parts.push(Prisma.sql`AND u."createdAt" >= ${range.gte.toISOString()}::timestamp`);
    if (range?.lt) parts.push(Prisma.sql`AND u."createdAt" < ${range.lt.toISOString()}::timestamp`);
    if (q.q) {
      const like = `%${q.q}%`;
      parts.push(Prisma.sql`AND (u."fullName" ILIKE ${like} OR u."phone" ILIKE ${like} OR r."fullName" ILIKE ${like} OR r."phone" ILIKE ${like})`);
    }
    return parts.length ? Prisma.join(parts, ' ') : Prisma.empty;
  }

  async list(q: ListReferralsQuery, res: any) {
    const page = Math.max(q.page ?? 1, 1);
    const limit = Math.min(Math.max(q.limit ?? 20, 1), 100);
    const dir = q.order === 'asc' ? Prisma.raw('ASC') : Prisma.raw('DESC');
    if (q.sort && !REFERRAL_SORT.includes(q.sort)) throw AdminBadRequest.invalidSort(q.sort, REFERRAL_SORT);
    const orderCol = q.sort === 'coinsPaid' ? Prisma.raw('COALESCE(referrer_coins,0)') : Prisma.raw('joined_at');
    const statusCond = q.status === 'REWARDED' ? Prisma.sql`WHERE referrer_coins IS NOT NULL` : q.status === 'JOINED' ? Prisma.sql`WHERE referrer_coins IS NULL` : Prisma.empty;
    const base = this.baseSql(this.filters(q));
    const mapRow = (r: any) => ({
      referrer: { id: r.referrer_id, name: r.referrer_name, phone: r.referrer_phone },
      referred: { id: r.referred_id, name: r.referred_name, phone: r.referred_phone },
      joinedAt: r.joined_at,
      status: r.referrer_coins != null ? 'REWARDED' : 'JOINED',
      coinsToReferrer: n(r.referrer_coins),
      coinsToReferred: n(r.referee_coins),
      coinsPaid: n(r.referrer_coins) + n(r.referee_coins),
      rewardedAt: r.rewarded_at ?? null,
    });
    if (q.format === 'csv') {
      const rows = await this.prisma.$queryRaw<any[]>`${base} SELECT * FROM paired ${statusCond} ORDER BY ${orderCol} ${dir} LIMIT ${CSV_MAX_ROWS}`;
      return csvResponse(res, 'referrals', [
        { header: 'Referrer', value: (r: any) => r.referrer.name }, { header: 'Referrer phone', value: (r: any) => r.referrer.phone },
        { header: 'Referred', value: (r: any) => r.referred.name }, { header: 'Referred phone', value: (r: any) => r.referred.phone },
        { header: 'Joined', value: (r: any) => r.joinedAt }, { header: 'Status', value: (r: any) => r.status },
        { header: 'Coins to referrer', value: (r: any) => r.coinsToReferrer }, { header: 'Coins to referred', value: (r: any) => r.coinsToReferred },
      ], rows.map(mapRow));
    }
    const [rows, cnt] = await Promise.all([
      this.prisma.$queryRaw<any[]>`${base} SELECT * FROM paired ${statusCond} ORDER BY ${orderCol} ${dir}, referred_id ASC LIMIT ${limit} OFFSET ${(page - 1) * limit}`,
      this.prisma.$queryRaw<any[]>`${base} SELECT count(*)::bigint AS c FROM paired ${statusCond}`,
    ]);
    const total = n(cnt[0]?.c);
    const totals = await this.prisma.coinTransaction.groupBy({
      by: ['reason'], where: { reason: { in: ['REFERRAL_REFERRER_BONUS', 'REFERRAL_REFEREE_BONUS'] } }, _sum: { amount: true }, _count: { _all: true },
    });
    const sum = (r: string) => totals.find((t) => t.reason === r)?._sum.amount ?? 0;
    return {
      items: rows.map(mapRow),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit), hasNextPage: page * limit < total },
      totals: {
        referrals: await this.prisma.user.count({ where: { referredById: { not: null } } }),
        coinsToReferrers: sum('REFERRAL_REFERRER_BONUS'), coinsToReferred: sum('REFERRAL_REFEREE_BONUS'),
        totalCoinsPaid: sum('REFERRAL_REFERRER_BONUS') + sum('REFERRAL_REFEREE_BONUS'),
      },
    };
  }

  async top(limit: number) {
    const rows = await this.prisma.$queryRaw<any[]>`
      SELECT r."id", r."fullName", r."phone", r."referralCode", count(*)::bigint AS referrals,
             COALESCE((SELECT sum("amount") FROM "coin_transactions" ct WHERE ct."userId" = r."id" AND ct."reason" = 'REFERRAL_REFERRER_BONUS'),0)::bigint AS coins
      FROM "users" u JOIN "users" r ON r."id" = u."referredById"
      GROUP BY r."id" ORDER BY referrals DESC, coins DESC LIMIT ${limit}`;
    return { items: rows.map((r) => ({ id: r.id, name: r.fullName, phone: r.phone, referralCode: r.referralCode, referrals: n(r.referrals), coinsEarned: n(r.coins) })) };
  }
}

export class TopReferrersQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) limit?: number = 10;
}

@AdminOnly('Content · Referrals', 'content')
@Controller('admin/content/referrals')
export class AdminReferralsController {
  constructor(private readonly svc: AdminReferralsService) {}

  @Get() @ApiAdminList({ sort: REFERRAL_SORT, csv: true })
  @ApiOperation({ summary: 'Referrer -> referred pairs with coins paid; extra `totals` block alongside items/meta' })
  list(@Query() q: ListReferralsQuery, @Res({ passthrough: true }) res: any) { return this.svc.list(q, res); }

  @Get('top') @ApiOperation({ summary: 'Top referrers by number of friends referred' })
  top(@Query() q: TopReferrersQuery) { return this.svc.top(q.limit ?? 10); }
}

// ═════════════════════════════ PREMIUM ═════════════════════════════
export class ListPremiumQuery extends AdminListQueryDto {
  @IsOptional() @IsIn(['BASIC', 'PRO', 'ELITE']) tier?: string;
  @IsOptional() @IsIn(['ACTIVE', 'EXPIRED']) status?: string;
  @IsOptional() @BoolQuery() @IsIn([true, false]) autoRenew?: boolean;
  /** Expires within N days (active plans). */
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(365) expiringInDays?: number;
}
const PREMIUM_SORT = ['createdAt', 'currentPeriodEnd', 'priceRs', 'tier'];

@Injectable()
export class AdminPremiumService {
  constructor(private readonly prisma: PrismaService) {}

  async list(q: ListPremiumQuery, res: any) {
    const range = calendarDateRangeFilter(q.from, q.to);
    const where: Prisma.KitchenPremiumSubscriptionWhereInput = {
      ...(q.tier && { tier: q.tier as any }),
      ...(q.status && { status: q.status as any }),
      ...(q.autoRenew !== undefined && { autoRenew: q.autoRenew }),
      ...(q.expiringInDays && { status: 'ACTIVE', currentPeriodEnd: { lte: new Date(Date.now() + q.expiringInDays * 86_400_000) } }),
      // from/to filter the period END date (a @db.Date column)
      ...(range && !q.expiringInDays && { currentPeriodEnd: range }),
      ...(q.q && { kitchen: { name: { contains: q.q, mode: 'insensitive' } } }),
    };
    const select = {
      id: true, kitchenId: true, tier: true, status: true, priceRs: true, currentPeriodEnd: true, autoRenew: true, createdAt: true,
      kitchen: { select: { id: true, name: true, city: true } },
    } satisfies Prisma.KitchenPremiumSubscriptionSelect;
    const orderBy = buildOrderBy(q, PREMIUM_SORT);
    if (q.format === 'csv') {
      const rows = await this.prisma.kitchenPremiumSubscription.findMany({ where, orderBy, take: CSV_MAX_ROWS, select });
      return csvResponse(res, 'premium', [
        { header: 'Kitchen', value: (r: any) => r.kitchen.name }, { header: 'City', value: (r: any) => r.kitchen.city },
        { header: 'Tier', value: (r: any) => r.tier }, { header: 'Status', value: (r: any) => r.status },
        { header: 'Price (INR)', value: (r: any) => r.priceRs }, { header: 'Period end', value: (r: any) => r.currentPeriodEnd.toISOString().slice(0, 10) },
        { header: 'Auto-renew', value: (r: any) => r.autoRenew },
      ], rows);
    }
    const page = await paginate(this.prisma.kitchenPremiumSubscription, { where, orderBy, select }, q);
    const byTier = await this.prisma.kitchenPremiumSubscription.groupBy({ by: ['tier', 'status'], _count: { _all: true }, _sum: { priceRs: true } });
    return { ...page, totals: byTier.map((t) => ({ tier: t.tier, status: t.status, count: t._count._all, priceSumRs: t._sum.priceRs ?? 0 })) };
  }

  async detail(id: string) {
    const s = await this.prisma.kitchenPremiumSubscription.findUnique({
      where: { id },
      include: { kitchen: { select: { id: true, name: true, city: true, status: true } } },
    });
    if (!s) throw AdminBadRequest.notFound('Premium subscription', id);
    const charges = await this.prisma.walletTransaction.findMany({
      where: { reason: 'PREMIUM_PLAN', wallet: { kitchenId: s.kitchenId } }, orderBy: { createdAt: 'desc' }, take: 20,
      select: { amountRs: true, description: true, createdAt: true },
    });
    return { ...s, recentCharges: charges };
  }
}

@AdminOnly('Content · Premium', 'content')
@Controller('admin/content/premium')
export class AdminPremiumController {
  constructor(private readonly svc: AdminPremiumService) {}

  @Get() @ApiAdminList({ sort: PREMIUM_SORT, csv: true })
  list(@Query() q: ListPremiumQuery, @Res({ passthrough: true }) res: any) { return this.svc.list(q, res); }
  @Get(':id') detail(@Param('id') id: string) { return this.svc.detail(id); }
}
