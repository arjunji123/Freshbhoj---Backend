import { Body, ConflictException, Controller, Delete, Get, Injectable, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsInt, IsLatitude, IsLongitude, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { AdminOnly, AuditAction } from '../core/admin.decorators';
import { AdminBadRequest, AdminListQueryDto, ApiAdminList, CSV_MAX_ROWS, buildOrderBy, csvResponse, paginate } from '../common';
import { QueryBool, TrimString, insensitive, rethrowUnique } from '../common/query-helpers';

// ═════════════════════════ SERVICEABLE AREAS (cities / localities) ═════════════════════════
const AREA_SORT = ['sortOrder', 'city', 'locality', 'pincode', 'createdAt'];

export class ListAreasQuery extends AdminListQueryDto {
  @IsOptional() @TrimString() @IsString() @MaxLength(80) city?: string;
  @IsOptional() @QueryBool() @IsBoolean() isActive?: boolean;
}
export class CreateAreaDto {
  @TrimString() @IsString() @MinLength(2) @MaxLength(80) city: string;
  @IsOptional() @TrimString() @IsString() @MinLength(2) @MaxLength(80) state?: string;
  @TrimString() @IsString() @MinLength(2) @MaxLength(120) locality: string;
  @IsString() @Matches(/^[1-9]\d{5}$/, { message: 'pincode must be a 6-digit Indian PIN code' }) pincode: string;
  @IsOptional() @Type(() => Number) @IsLatitude() latitude?: number;
  @IsOptional() @Type(() => Number) @IsLongitude() longitude?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100000) sortOrder?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
export class UpdateAreaDto {
  @IsOptional() @TrimString() @IsString() @MinLength(2) @MaxLength(80) city?: string;
  @IsOptional() @TrimString() @IsString() @MinLength(2) @MaxLength(80) state?: string;
  @IsOptional() @TrimString() @IsString() @MinLength(2) @MaxLength(120) locality?: string;
  @IsOptional() @IsString() @Matches(/^[1-9]\d{5}$/, { message: 'pincode must be a 6-digit Indian PIN code' }) pincode?: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @Type(() => Number) @IsLatitude() latitude?: number | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @Type(() => Number) @IsLongitude() longitude?: number | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100000) sortOrder?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

@Injectable()
export class AdminAreasService {
  constructor(private readonly prisma: PrismaService) {}

  private where(q: ListAreasQuery): Prisma.ServiceableAreaWhereInput {
    return {
      ...(q.city && { city: { equals: q.city, mode: 'insensitive' } }),
      ...(q.isActive !== undefined && { isActive: q.isActive }),
      ...(q.q && { OR: [{ locality: insensitive(q.q) }, { city: insensitive(q.q) }, { pincode: { contains: q.q } }] }),
    };
  }

  async list(q: ListAreasQuery, res: any) {
    const where = this.where(q);
    const orderBy = buildOrderBy(q, AREA_SORT, { field: 'sortOrder', order: 'asc' });
    if (q.format === 'csv') {
      const rows = await this.prisma.serviceableArea.findMany({ where, orderBy, take: CSV_MAX_ROWS });
      return csvResponse(res, 'service-areas', [
        { header: 'City', value: (r) => r.city }, { header: 'State', value: (r) => r.state }, { header: 'Locality', value: (r) => r.locality },
        { header: 'Pincode', value: (r) => r.pincode }, { header: 'Active', value: (r) => (r.isActive ? 'yes' : 'no') },
        { header: 'Sort order', value: (r) => r.sortOrder },
      ], rows);
    }
    const [page, cities] = await Promise.all([
      paginate(this.prisma.serviceableArea, { where, orderBy }, q),
      this.prisma.serviceableArea.groupBy({ by: ['city'], _count: { _all: true }, orderBy: { city: 'asc' } }),
    ]);
    return { ...page, cities: cities.map((c) => ({ city: c.city, count: c._count._all })) };
  }

  async create(dto: CreateAreaDto) {
    try {
      return await this.prisma.serviceableArea.create({ data: { ...dto } });
    } catch (e) { rethrowUnique(e, `"${dto.locality}" already exists in ${dto.city}.`); }
  }

  async update(id: string, dto: UpdateAreaDto) {
    if (!Object.keys(dto).length) throw AdminBadRequest.invalidField('body', 'nothing to update');
    if (!(await this.prisma.serviceableArea.findUnique({ where: { id }, select: { id: true } }))) throw new NotFoundException('Area not found');
    try {
      return await this.prisma.serviceableArea.update({ where: { id }, data: { ...dto } });
    } catch (e) { rethrowUnique(e, 'That locality already exists in this city.'); }
  }

  async remove(id: string) {
    const r = await this.prisma.serviceableArea.deleteMany({ where: { id } });
    if (!r.count) throw new NotFoundException('Area not found');
    return { ok: true, deleted: id };
  }
}

@AdminOnly('Operations · Service areas', 'ops')
@Controller('admin/ops/areas')
export class AdminAreasController {
  constructor(private readonly svc: AdminAreasService) {}

  @Get() @ApiOperation({ summary: 'Serviceable areas (city, isActive, q) plus a per-city count' }) @ApiAdminList({ sort: AREA_SORT, csv: true })
  list(@Query() q: ListAreasQuery, @Res({ passthrough: true }) res: any) { return this.svc.list(q, res); }

  @Post() @AuditAction('area.create', 'ServiceableArea') create(@Body() dto: CreateAreaDto) { return this.svc.create(dto); }

  @Patch(':id') @AuditAction('area.update', 'ServiceableArea')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAreaDto) { return this.svc.update(id, dto); }

  @Delete(':id') @AuditAction('area.delete', 'ServiceableArea')
  remove(@Param('id', ParseUUIDPipe) id: string) { return this.svc.remove(id); }
}

// ═════════════════════════ DELIVERY PARTNERS ═════════════════════════
const PARTNER_SORT = ['createdAt', 'name'];
const PHONE = /^[6-9]\d{9}$/;

export class ListPartnersQuery extends AdminListQueryDto {
  @IsOptional() @QueryBool() @IsBoolean() isActive?: boolean;
}
export class CreatePartnerDto {
  @TrimString() @IsString() @MinLength(2) @MaxLength(80) name: string;
  @IsString() @Matches(PHONE, { message: 'phone must be a 10-digit Indian mobile number' }) phone: string;
  @IsOptional() @TrimString() @IsString() @MaxLength(500) @Matches(/^https?:\/\/\S+$/i, { message: 'photoUrl must be an http(s) link' }) photoUrl?: string;
  @IsOptional() @TrimString() @IsString() @MaxLength(20) vehicleNumber?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
export class UpdatePartnerDto {
  @IsOptional() @TrimString() @IsString() @MinLength(2) @MaxLength(80) name?: string;
  @IsOptional() @IsString() @Matches(PHONE, { message: 'phone must be a 10-digit Indian mobile number' }) phone?: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(500) @Matches(/^https?:\/\/\S+$/i, { message: 'photoUrl must be an http(s) link' }) photoUrl?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() @MaxLength(20) vehicleNumber?: string | null;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
export class AssignPartnerDto {
  /** null un-assigns. */
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsUUID() partnerId?: string | null;
}

@Injectable()
export class AdminPartnersService {
  constructor(private readonly prisma: PrismaService) {}

  async list(q: ListPartnersQuery, res: any) {
    const where: Prisma.DeliveryPartnerWhereInput = {
      ...(q.isActive !== undefined && { isActive: q.isActive }),
      ...(q.q && { OR: [{ name: insensitive(q.q) }, { phone: { contains: q.q } }, { vehicleNumber: insensitive(q.q) }] }),
    };
    const orderBy = buildOrderBy(q, PARTNER_SORT, { field: 'createdAt', order: 'desc' });
    const include = { _count: { select: { orders: true } } };
    if (q.format === 'csv') {
      const rows = await this.prisma.deliveryPartner.findMany({ where, orderBy, include, take: CSV_MAX_ROWS });
      return csvResponse(res, 'delivery-partners', [
        { header: 'Name', value: (r) => r.name }, { header: 'Phone', value: (r) => r.phone }, { header: 'Vehicle', value: (r) => r.vehicleNumber ?? '' },
        { header: 'Active', value: (r) => (r.isActive ? 'yes' : 'no') }, { header: 'Orders', value: (r) => r._count.orders },
      ], rows);
    }
    return paginate(this.prisma.deliveryPartner, { where, orderBy, include }, q, ({ _count, ...p }) => ({ ...p, ordersCount: _count.orders }));
  }

  create(dto: CreatePartnerDto) { return this.prisma.deliveryPartner.create({ data: { ...dto } }); }

  async update(id: string, dto: UpdatePartnerDto) {
    if (!Object.keys(dto).length) throw AdminBadRequest.invalidField('body', 'nothing to update');
    if (!(await this.prisma.deliveryPartner.findUnique({ where: { id }, select: { id: true } }))) throw new NotFoundException('Delivery partner not found');
    return this.prisma.deliveryPartner.update({ where: { id }, data: { ...dto } });
  }

  async remove(id: string) {
    const p = await this.prisma.deliveryPartner.findUnique({ where: { id }, include: { _count: { select: { orders: true } } } });
    if (!p) throw new NotFoundException('Delivery partner not found');
    if (p._count.orders > 0) throw new ConflictException(`${p.name} is linked to ${p._count.orders} order(s). Deactivate instead of deleting.`);
    await this.prisma.deliveryPartner.delete({ where: { id } });
    return { ok: true, deleted: id };
  }

  async assign(orderId: string, partnerId: string | null | undefined) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, select: { id: true, status: true } });
    if (!order) throw new NotFoundException('Order not found');
    if (partnerId) {
      const p = await this.prisma.deliveryPartner.findUnique({ where: { id: partnerId }, select: { isActive: true } });
      if (!p) throw new NotFoundException('Delivery partner not found');
      if (!p.isActive) throw AdminBadRequest.notAllowed('That delivery partner is inactive');
    }
    await this.prisma.order.update({ where: { id: orderId }, data: { deliveryPartnerId: partnerId ?? null } });
    return { ok: true };
  }
}

@AdminOnly('Operations · Delivery partners', 'ops')
@Controller('admin/ops/delivery-partners')
export class AdminPartnersController {
  constructor(private readonly svc: AdminPartnersService) {}

  @Get() @ApiOperation({ summary: 'Delivery partners with order counts' }) @ApiAdminList({ sort: PARTNER_SORT, csv: true })
  list(@Query() q: ListPartnersQuery, @Res({ passthrough: true }) res: any) { return this.svc.list(q, res); }

  @Post() @AuditAction('delivery-partner.create', 'DeliveryPartner') create(@Body() dto: CreatePartnerDto) { return this.svc.create(dto); }

  @Patch(':id') @AuditAction('delivery-partner.update', 'DeliveryPartner')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePartnerDto) { return this.svc.update(id, dto); }

  @Delete(':id') @AuditAction('delivery-partner.delete', 'DeliveryPartner')
  remove(@Param('id', ParseUUIDPipe) id: string) { return this.svc.remove(id); }

  @Post('assign/:id') @AuditAction('order.assign-partner', 'Order')
  @ApiOperation({ summary: 'Assign (or with partnerId null, clear) the delivery partner on an order' })
  assign(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AssignPartnerDto) { return this.svc.assign(id, dto.partnerId); }
}
