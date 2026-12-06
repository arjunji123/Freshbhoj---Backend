import { Body, Controller, Delete, Get, Injectable, Param, Post, Query, Res } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean, IsDateString, IsEnum, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength,
} from 'class-validator';
import {
  EscalationStatus, FssaiAssistanceStatus, NotificationCategory, PaymentStatus, Prisma,
} from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { UploadService } from '../../../upload/upload.service';
import { FssaiAssistanceService } from '../../kitchen/portal/fssai-assistance/fssai-assistance.service';
import { NotificationsService } from '../../kitchen/portal/notifications/notifications.service';
import { AdminOnly, AuditAction } from '../core/admin.decorators';
import {
  AdminBadRequest, AdminListQueryDto, ApiAdminList, CSV_MAX_ROWS, buildOrderBy, csvResponse, dateRangeFilter, paginate,
} from '../common';
import { BoolQuery, ConfirmQuery, requireConfirm } from './content.shared';

// ═════════════════════════════ FSSAI ═════════════════════════════
export class ListFssaiQuery extends AdminListQueryDto {
  @IsOptional() @IsEnum(FssaiAssistanceStatus) status?: FssaiAssistanceStatus;
  /** true = only the in-progress review queue (documents submitted / filed / govt review) */
  @IsOptional() @BoolQuery() @IsIn([true, false]) queue?: boolean;
  @IsOptional() @IsEnum(PaymentStatus) paymentStatus?: PaymentStatus;
}
const FSSAI_SORT = ['createdAt', 'submittedAt', 'updatedAt', 'status'];
const FSSAI_QUEUE: FssaiAssistanceStatus[] = ['DOCUMENTS_SUBMITTED', 'APPLICATION_FILED', 'GOVT_REVIEW_IN_PROGRESS'];
const FSSAI_TARGETS = ['APPLICATION_FILED', 'GOVT_REVIEW_IN_PROGRESS', 'APPROVED', 'REJECTED'] as const;
const FSSAI_FROM: Record<string, FssaiAssistanceStatus[]> = {
  APPLICATION_FILED: ['DOCUMENTS_SUBMITTED'],
  GOVT_REVIEW_IN_PROGRESS: ['APPLICATION_FILED'],
  APPROVED: ['DOCUMENTS_SUBMITTED', 'APPLICATION_FILED', 'GOVT_REVIEW_IN_PROGRESS'],
  REJECTED: ['PENDING_PAYMENT', 'DOCUMENTS_SUBMITTED', 'APPLICATION_FILED', 'GOVT_REVIEW_IN_PROGRESS'],
};

export class FssaiStatusDto {
  @IsIn(FSSAI_TARGETS as unknown as string[], { message: `status must be one of ${FSSAI_TARGETS.join(', ')}` })
  status: (typeof FSSAI_TARGETS)[number];
  /** Required for REJECTED (shown to the partner); optional note otherwise (audited, sent to partner on GOVT_REVIEW). */
  @IsOptional() @IsString() @MaxLength(500) note?: string;
  @IsOptional() @IsString() @MaxLength(40) licenseNumber?: string;
  @IsOptional() @IsDateString() validFrom?: string;
  @IsOptional() @IsDateString() validTill?: string;
  @IsOptional() @IsString() @MaxLength(500) certificateUrl?: string;
}

@Injectable()
export class AdminFssaiService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly fssai: FssaiAssistanceService,
    private readonly upload: UploadService,
    private readonly notifications: NotificationsService,
  ) {}

  private static readonly SELECT = {
    id: true, status: true, paymentStatus: true, totalFee: true, licenseNumber: true, validFrom: true, validTill: true,
    rejectionReason: true, submittedAt: true, filedAt: true, approvedAt: true, createdAt: true, updatedAt: true,
    account: { select: { id: true, phone: true, ownerName: true, kitchen: { select: { id: true, name: true, city: true } } } },
  } satisfies Prisma.FssaiAssistanceRequestSelect;

  async list(q: ListFssaiQuery, res: any) {
    const range = dateRangeFilter(q.from, q.to);
    const where: Prisma.FssaiAssistanceRequestWhereInput = {
      ...(q.status && { status: q.status }),
      ...(q.queue && !q.status && { status: { in: FSSAI_QUEUE } }),
      ...(q.paymentStatus && { paymentStatus: q.paymentStatus }),
      ...(range && { createdAt: range }),
      ...(q.q && {
        OR: [
          { licenseNumber: { contains: q.q, mode: 'insensitive' } },
          { account: { phone: { contains: q.q } } },
          { account: { ownerName: { contains: q.q, mode: 'insensitive' } } },
          { account: { kitchen: { name: { contains: q.q, mode: 'insensitive' } } } },
        ],
      }),
    };
    const orderBy = buildOrderBy(q, FSSAI_SORT);
    if (q.format === 'csv') {
      const rows = await this.prisma.fssaiAssistanceRequest.findMany({ where, orderBy, take: CSV_MAX_ROWS, select: AdminFssaiService.SELECT });
      return csvResponse(res, 'fssai-requests', [
        { header: 'ID', value: (r: any) => r.id }, { header: 'Kitchen', value: (r: any) => r.account.kitchen?.name },
        { header: 'Owner', value: (r: any) => r.account.ownerName }, { header: 'Phone', value: (r: any) => r.account.phone },
        { header: 'Status', value: (r: any) => r.status }, { header: 'Payment', value: (r: any) => r.paymentStatus },
        { header: 'Fee', value: (r: any) => r.totalFee }, { header: 'Licence', value: (r: any) => r.licenseNumber },
        { header: 'Submitted', value: (r: any) => r.submittedAt }, { header: 'Created', value: (r: any) => r.createdAt },
      ], rows);
    }
    return paginate(this.prisma.fssaiAssistanceRequest, { where, orderBy, select: AdminFssaiService.SELECT }, q);
  }

  async detail(id: string) {
    const r = await this.prisma.fssaiAssistanceRequest.findUnique({
      where: { id },
      include: { documents: { orderBy: { type: 'asc' } }, account: { select: { id: true, phone: true, ownerName: true, email: true, kitchen: { select: { id: true, name: true, city: true, fssaiLicense: true } } } } },
    });
    if (!r) throw AdminBadRequest.notFound('FSSAI request', id);
    const documents = await Promise.all(
      r.documents.map(async (d) => ({
        id: d.id, type: d.type, status: d.status, remarks: d.remarks, createdAt: d.createdAt,
        fileUrl: (await this.upload.getSignedReadUrl(d.fileUrl)) ?? null,
      })),
    );
    return { ...r, documents };
  }

  async setStatus(id: string, dto: FssaiStatusDto) {
    const cur = await this.prisma.fssaiAssistanceRequest.findUnique({ where: { id }, select: { id: true, status: true, accountId: true } });
    if (!cur) throw AdminBadRequest.notFound('FSSAI request', id);
    if (!FSSAI_FROM[dto.status].includes(cur.status)) {
      throw AdminBadRequest.conflict(`Cannot move a ${cur.status} request to ${dto.status}`);
    }
    if (dto.status === 'REJECTED') {
      if (!dto.note || dto.note.trim().length < 3) throw AdminBadRequest.invalidField('note', 'a rejection reason is required');
      await this.fssai.adminReject(id, dto.note.trim());
    } else if (dto.status === 'APPROVED') {
      if (!dto.licenseNumber || !dto.validFrom || !dto.validTill) {
        throw AdminBadRequest.invalidField('licenseNumber/validFrom/validTill', 'required to approve');
      }
      if (new Date(dto.validTill) <= new Date(dto.validFrom)) throw AdminBadRequest.invalidField('validTill', 'must be after validFrom');
      await this.fssai.adminApprove(id, { licenseNumber: dto.licenseNumber, validFrom: dto.validFrom, validTill: dto.validTill, certificateUrl: dto.certificateUrl });
    } else if (dto.status === 'APPLICATION_FILED') {
      await this.fssai.adminFile(id);
    } else {
      await this.prisma.fssaiAssistanceRequest.update({ where: { id }, data: { status: 'GOVT_REVIEW_IN_PROGRESS' } });
      await this.notifications
        .create(cur.accountId, NotificationCategory.GENERAL, 'FSSAI application under government review',
          dto.note?.trim() || 'Your FSSAI application is now with the government for review.')
        .catch(() => undefined);
    }
    return this.detail(id);
  }
}

@AdminOnly('Content · FSSAI', 'support')
@Controller('admin/content/fssai')
export class AdminFssaiController {
  constructor(private readonly svc: AdminFssaiService) {}

  @Get() @ApiAdminList({ sort: FSSAI_SORT, csv: true })
  list(@Query() q: ListFssaiQuery, @Res({ passthrough: true }) res: any) { return this.svc.list(q, res); }
  @Get(':id') @ApiOperation({ summary: 'Request + partner + documents (signed read URLs)' })
  detail(@Param('id') id: string) { return this.svc.detail(id); }

  @Post(':id/status') @AuditAction('fssai.status', 'FssaiAssistanceRequest')
  @ApiOperation({ summary: 'Move a request: APPLICATION_FILED | GOVT_REVIEW_IN_PROGRESS | APPROVED (licence + validity) | REJECTED (note=reason). Invalid transitions 409' })
  status(@Param('id') id: string, @Body() dto: FssaiStatusDto) { return this.svc.setStatus(id, dto); }
}

// ═════════════════════════════ SUPPORT / ESCALATIONS ═════════════════════════════
export class ListEscalationsQuery extends AdminListQueryDto {
  @IsOptional() @IsEnum(EscalationStatus) status?: EscalationStatus;
  @IsOptional() @BoolQuery() @IsIn([true, false]) assigned?: boolean;
  @IsOptional() @IsString() assignee?: string;
  /** BHOJAI = kitchen asked BhojAI for a human; ORDER_HELP = customer 'Get help with this order' */
  @IsOptional() @IsIn(['BHOJAI', 'ORDER_HELP']) source?: string;
  @IsOptional() @IsIn(['LATE', 'MISSING_ITEM', 'WRONG_ITEM', 'QUALITY', 'PAYMENT_REFUND', 'OTHER']) issueType?: string;
  /** Tickets for one order */
  @IsOptional() @IsUUID() orderId?: string;
}
const ESC_SORT = ['createdAt', 'resolvedAt', 'status'];

export class AssignEscalationDto {
  @IsString() @MinLength(2) @MaxLength(80) assignee: string;
}
export class ReplyEscalationDto {
  @IsString() @MinLength(1) @MaxLength(1000) body: string;
}
export class ResolveEscalationDto {
  @IsString() @MinLength(3) @MaxLength(1000) note: string;
}

@Injectable()
export class AdminSupportService {
  constructor(private readonly prisma: PrismaService) {}

  private static readonly SELECT = {
    id: true, reason: true, status: true, createdAt: true, resolvedAt: true, assignedTo: true, assignedAt: true,
    resolutionNote: true, conversationId: true, source: true, issueType: true, orderId: true,
    user: { select: { id: true, fullName: true, phone: true } },
    order: { select: { id: true, orderNumber: true, status: true, totalAmount: true, paymentStatus: true, paymentMethod: true, kitchen: { select: { id: true, name: true } } } },
    _count: { select: { messages: true } },
    account: { select: { id: true, phone: true, ownerName: true, kitchen: { select: { id: true, name: true } } } },
  } satisfies Prisma.BhojAiEscalationSelect;

  async list(q: ListEscalationsQuery, res: any) {
    const range = dateRangeFilter(q.from, q.to);
    const where: Prisma.BhojAiEscalationWhereInput = {
      ...(q.status && { status: q.status }),
      ...(q.assigned !== undefined && { assignedTo: q.assigned ? { not: null } : null }),
      ...(q.assignee && { assignedTo: { equals: q.assignee, mode: 'insensitive' } }),
      ...(q.source && { source: q.source }),
      ...(q.issueType && { issueType: q.issueType }),
      ...(q.orderId && { orderId: q.orderId }),
      ...(range && { createdAt: range }),
      ...(q.q && {
        OR: [
          { reason: { contains: q.q, mode: 'insensitive' } },
          { account: { phone: { contains: q.q } } },
          { account: { ownerName: { contains: q.q, mode: 'insensitive' } } },
          { account: { kitchen: { name: { contains: q.q, mode: 'insensitive' } } } },
          { user: { phone: { contains: q.q } } },
          { user: { fullName: { contains: q.q, mode: 'insensitive' } } },
          { order: { orderNumber: { contains: q.q, mode: 'insensitive' } } },
        ],
      }),
    };
    const orderBy = buildOrderBy(q, ESC_SORT);
    if (q.format === 'csv') {
      const rows = await this.prisma.bhojAiEscalation.findMany({ where, orderBy, take: CSV_MAX_ROWS, select: AdminSupportService.SELECT });
      return csvResponse(res, 'support-escalations', [
        { header: 'ID', value: (r: any) => r.id }, { header: 'Status', value: (r: any) => r.status },
        { header: 'Source', value: (r: any) => r.source }, { header: 'Issue', value: (r: any) => r.issueType }, { header: 'Order', value: (r: any) => r.order?.orderNumber },
        { header: 'Kitchen', value: (r: any) => r.account?.kitchen?.name ?? r.order?.kitchen?.name }, { header: 'Phone', value: (r: any) => r.account?.phone ?? r.user?.phone },
        { header: 'Reason', value: (r: any) => r.reason }, { header: 'Assigned to', value: (r: any) => r.assignedTo },
        { header: 'Created', value: (r: any) => r.createdAt }, { header: 'Resolved', value: (r: any) => r.resolvedAt },
        { header: 'Resolution note', value: (r: any) => r.resolutionNote },
      ], rows);
    }
    return paginate(this.prisma.bhojAiEscalation, { where, orderBy, select: AdminSupportService.SELECT }, q);
  }

  async detail(id: string) {
    const e = await this.prisma.bhojAiEscalation.findUnique({ where: { id }, select: AdminSupportService.SELECT });
    if (!e) throw AdminBadRequest.notFound('Escalation', id);
    // Conversation: prose turns only (FUNCTION rows are internal tool bookkeeping), capped to the latest 200.
    const messages = e.conversationId
      ? (await this.prisma.bhojAiMessage.findMany({
          where: { conversationId: e.conversationId, role: { in: ['USER', 'MODEL'] }, text: { not: null } },
          orderBy: { createdAt: 'desc' }, take: 200,
          select: { id: true, role: true, text: true, createdAt: true },
        })).reverse()
      : [];
    const thread = e.source === 'ORDER_HELP'
      ? await this.prisma.supportMessage.findMany({ where: { ticketId: id }, orderBy: { createdAt: 'asc' }, take: 200, select: { id: true, sender: true, body: true, createdAt: true } })
      : [];
    // Order context for the agent: what was ordered, what was paid, where it stands, and what is still refundable.
    const order = e.orderId
      ? await this.prisma.order.findUnique({
          where: { id: e.orderId },
          select: {
            id: true, orderNumber: true, status: true, paymentMethod: true, paymentStatus: true, itemsTotal: true, discount: true, tipAmount: true,
            taxes: true, deliveryFee: true, totalAmount: true, slotType: true, scheduledFor: true, createdAt: true, deliveredAt: true, cancelReason: true,
            items: { select: { name: true, quantity: true, lineTotal: true } },
            kitchen: { select: { id: true, name: true, contactPhone: true } },
          },
        })
      : null;
    return { ...e, conversation: { id: e.conversationId, messages }, thread, order, adminOrderPath: e.orderId ? `/admin/orders?open=${e.orderId}` : null };
  }

  async assign(id: string, assignee: string) {
    const e = await this.prisma.bhojAiEscalation.findUnique({ where: { id }, select: { status: true } });
    if (!e) throw AdminBadRequest.notFound('Escalation', id);
    if (e.status === 'RESOLVED') throw AdminBadRequest.conflict('Escalation is already resolved');
    await this.prisma.bhojAiEscalation.update({ where: { id }, data: { assignedTo: assignee.trim(), assignedAt: new Date() } });
    return this.detail(id);
  }

  /** Agent reply on a customer order-help ticket (visible to the customer on their order). */
  async reply(id: string, body: string) {
    const e = await this.prisma.bhojAiEscalation.findUnique({ where: { id }, select: { status: true, source: true } });
    if (!e) throw AdminBadRequest.notFound('Escalation', id);
    if (e.source !== 'ORDER_HELP') throw AdminBadRequest.conflict('Only customer order-help tickets have a reply thread');
    if (e.status !== 'OPEN') throw AdminBadRequest.conflict('Reopen the ticket before replying');
    await this.prisma.supportMessage.create({ data: { ticketId: id, sender: 'SUPPORT', body: body.trim() } });
    return this.detail(id);
  }

  async resolve(id: string, note: string) {
    const e = await this.prisma.bhojAiEscalation.findUnique({ where: { id }, select: { status: true, accountId: true } });
    if (!e) throw AdminBadRequest.notFound('Escalation', id);
    // Compare-and-set so a double click cannot resolve (and notify) twice.
    const claimed = await this.prisma.bhojAiEscalation.updateMany({
      where: { id, status: 'OPEN' },
      data: { status: 'RESOLVED', resolvedAt: new Date(), resolutionNote: note.trim() },
    });
    if (claimed.count === 0) throw AdminBadRequest.conflict('Escalation is already resolved');
    if (e.accountId) {
      await this.prisma.notification
        .create({ data: { accountId: e.accountId, category: 'GENERAL', title: 'Support request resolved', body: note.trim(), data: { escalationId: id } } })
        .catch(() => undefined);
    }
    return this.detail(id);
  }

  async reopen(id: string) {
    const claimed = await this.prisma.bhojAiEscalation.updateMany({
      where: { id, status: 'RESOLVED' }, data: { status: 'OPEN', resolvedAt: null, resolutionNote: null },
    });
    if (claimed.count === 0) {
      if (!(await this.prisma.bhojAiEscalation.findUnique({ where: { id }, select: { id: true } }))) throw AdminBadRequest.notFound('Escalation', id);
      throw AdminBadRequest.conflict('Escalation is not resolved');
    }
    return this.detail(id);
  }
}

@AdminOnly('Content · Support', 'support')
@Controller('admin/content/support')
export class AdminSupportController {
  constructor(private readonly svc: AdminSupportService) {}

  @Get() @ApiAdminList({ sort: ESC_SORT, csv: true })
  @ApiOperation({ summary: 'Support tickets: BhojAI human escalations from kitchens and customer order-help requests (source filter)' })
  list(@Query() q: ListEscalationsQuery, @Res({ passthrough: true }) res: any) { return this.svc.list(q, res); }
  @Get(':id') detail(@Param('id') id: string) { return this.svc.detail(id); }
  @Post(':id/assign') @AuditAction('support.assign', 'BhojAiEscalation') assign(@Param('id') id: string, @Body() dto: AssignEscalationDto) { return this.svc.assign(id, dto.assignee); }
  @Post(':id/reply') @AuditAction('support.reply', 'BhojAiEscalation') reply(@Param('id') id: string, @Body() dto: ReplyEscalationDto) { return this.svc.reply(id, dto.body); }
  @Post(':id/resolve') @AuditAction('support.resolve', 'BhojAiEscalation') resolve(@Param('id') id: string, @Body() dto: ResolveEscalationDto) { return this.svc.resolve(id, dto.note); }
  @Post(':id/reopen') @AuditAction('support.reopen', 'BhojAiEscalation') reopen(@Param('id') id: string) { return this.svc.reopen(id); }
}

// ═════════════════════════════ WAITLIST ═════════════════════════════
export class ListWaitlistUsersQuery extends AdminListQueryDto {
  @IsOptional() @IsString() city?: string;
  @IsOptional() @IsString() state?: string;
  @IsOptional() @IsIn(['USER', 'VENDOR']) role?: string;
  @IsOptional() @BoolQuery() @IsIn([true, false]) verified?: boolean;
  @IsOptional() @IsIn(['VEG', 'NON_VEG', 'BOTH']) taste?: string;
}
export class ListWaitlistKitchensQuery extends AdminListQueryDto {
  @IsOptional() @IsString() city?: string;
  @IsOptional() @IsString() state?: string;
  @IsOptional() @IsString() vendorType?: string;
  @IsOptional() @BoolQuery() @IsIn([true, false]) verified?: boolean;
  @IsOptional() @BoolQuery() @IsIn([true, false]) interestedInReels?: boolean;
}
const WL_SORT_U = ['createdAt', 'fullName', 'city'];
const WL_SORT_K = ['createdAt', 'kitchenName', 'city'];

@Injectable()
export class AdminWaitlistService {
  constructor(private readonly prisma: PrismaService) {}

  async users(q: ListWaitlistUsersQuery, res: any) {
    const range = dateRangeFilter(q.from, q.to);
    const where: Prisma.WebUserPreRegistrationWhereInput = {
      ...(q.city && { city: { equals: q.city, mode: 'insensitive' } }),
      ...(q.state && { state: { equals: q.state, mode: 'insensitive' } }),
      ...(q.role && { role: q.role }), ...(q.taste && { taste: q.taste }),
      ...(q.verified !== undefined && { isVerified: q.verified }),
      ...(range && { createdAt: range }),
      ...(q.q && { OR: [{ fullName: { contains: q.q, mode: 'insensitive' } }, { mobileNo: { contains: q.q } }, { email: { contains: q.q, mode: 'insensitive' } }] }),
    };
    const orderBy = buildOrderBy(q, WL_SORT_U);
    if (q.format === 'csv') {
      const rows = await this.prisma.webUserPreRegistration.findMany({ where, orderBy, take: CSV_MAX_ROWS });
      return csvResponse(res, 'waitlist-users', [
        { header: 'Name', value: (r: any) => r.fullName }, { header: 'Mobile', value: (r: any) => r.mobileNo }, { header: 'Email', value: (r: any) => r.email },
        { header: 'City', value: (r: any) => r.city }, { header: 'State', value: (r: any) => r.state }, { header: 'Pincode', value: (r: any) => r.areaPincode },
        { header: 'Role', value: (r: any) => r.role }, { header: 'About', value: (r: any) => r.aboutYourself }, { header: 'Taste', value: (r: any) => r.taste },
        { header: 'Looking for', value: (r: any) => r.lookingFor }, { header: 'Verified', value: (r: any) => r.isVerified }, { header: 'Joined', value: (r: any) => r.createdAt },
      ], rows);
    }
    return paginate(this.prisma.webUserPreRegistration, { where, orderBy }, q);
  }

  async kitchens(q: ListWaitlistKitchensQuery, res: any) {
    const range = dateRangeFilter(q.from, q.to);
    const where: Prisma.WebKitchenPreRegistrationWhereInput = {
      ...(q.city && { city: { equals: q.city, mode: 'insensitive' } }),
      ...(q.state && { state: { equals: q.state, mode: 'insensitive' } }),
      ...(q.vendorType && { vendorType: q.vendorType }),
      ...(q.verified !== undefined && { isVerified: q.verified }),
      ...(q.interestedInReels !== undefined && { interestedInReels: q.interestedInReels }),
      ...(range && { createdAt: range }),
      ...(q.q && { OR: [{ kitchenName: { contains: q.q, mode: 'insensitive' } }, { contactPerson: { contains: q.q, mode: 'insensitive' } }, { mobileNo: { contains: q.q } }, { email: { contains: q.q, mode: 'insensitive' } }] }),
    };
    const orderBy = buildOrderBy(q, WL_SORT_K);
    if (q.format === 'csv') {
      const rows = await this.prisma.webKitchenPreRegistration.findMany({ where, orderBy, take: CSV_MAX_ROWS });
      return csvResponse(res, 'waitlist-kitchens', [
        { header: 'Kitchen', value: (r: any) => r.kitchenName }, { header: 'Contact', value: (r: any) => r.contactPerson }, { header: 'Mobile', value: (r: any) => r.mobileNo },
        { header: 'Email', value: (r: any) => r.email }, { header: 'City', value: (r: any) => r.city }, { header: 'State', value: (r: any) => r.state },
        { header: 'Vendor type', value: (r: any) => r.vendorType }, { header: 'Avg meal price', value: (r: any) => r.avgMealPrice },
        { header: 'FSSAI status', value: (r: any) => r.fssaiStatus }, { header: 'FSSAI no.', value: (r: any) => r.fssaiLicenseNo },
        { header: 'Delivery', value: (r: any) => r.deliveryCapability }, { header: 'Timing', value: (r: any) => r.serviceTiming.join(' ') },
        { header: 'Reels', value: (r: any) => r.interestedInReels }, { header: 'Verified', value: (r: any) => r.isVerified }, { header: 'Joined', value: (r: any) => r.createdAt },
      ], rows);
    }
    return paginate(this.prisma.webKitchenPreRegistration, { where, orderBy }, q);
  }

  async summary() {
    const [u, k, uc, kc] = await Promise.all([
      this.prisma.webUserPreRegistration.count(), this.prisma.webKitchenPreRegistration.count(),
      this.prisma.webUserPreRegistration.groupBy({ by: ['city'], _count: { _all: true }, orderBy: { _count: { city: 'desc' } }, take: 20 }),
      this.prisma.webKitchenPreRegistration.groupBy({ by: ['city'], _count: { _all: true }, orderBy: { _count: { city: 'desc' } }, take: 20 }),
    ]);
    return {
      users: { total: u, byCity: uc.map((c) => ({ city: c.city ?? 'Unknown', count: c._count._all })) },
      kitchens: { total: k, byCity: kc.map((c) => ({ city: c.city ?? 'Unknown', count: c._count._all })) },
    };
  }

  async removeUser(id: string) {
    const r = await this.prisma.webUserPreRegistration.deleteMany({ where: { id } });
    if (!r.count) throw AdminBadRequest.notFound('Waitlist user', id);
    return { ok: true };
  }
  async removeKitchen(id: string) {
    const r = await this.prisma.webKitchenPreRegistration.deleteMany({ where: { id } });
    if (!r.count) throw AdminBadRequest.notFound('Waitlist kitchen', id);
    return { ok: true };
  }
}

@AdminOnly('Content · Waitlist', 'content')
@Controller('admin/content/waitlist')
export class AdminWaitlistController {
  constructor(private readonly svc: AdminWaitlistService) {}

  @Get('summary') summary() { return this.svc.summary(); }
  @Get('users') @ApiAdminList({ sort: WL_SORT_U, csv: true })
  users(@Query() q: ListWaitlistUsersQuery, @Res({ passthrough: true }) res: any) { return this.svc.users(q, res); }
  @Get('kitchens') @ApiAdminList({ sort: WL_SORT_K, csv: true })
  kitchens(@Query() q: ListWaitlistKitchensQuery, @Res({ passthrough: true }) res: any) { return this.svc.kitchens(q, res); }

  @Delete('users/:id') @AuditAction('waitlist.user.delete', 'WebUserPreRegistration')
  delUser(@Param('id') id: string, @Query() c: ConfirmQuery) { requireConfirm(c, 'this waitlist entry'); return this.svc.removeUser(id); }
  @Delete('kitchens/:id') @AuditAction('waitlist.kitchen.delete', 'WebKitchenPreRegistration')
  delKitchen(@Param('id') id: string, @Query() c: ConfirmQuery) { requireConfirm(c, 'this waitlist entry'); return this.svc.removeKitchen(id); }
}

// ═════════════════════════════ NOTIFICATIONS BROADCAST ═════════════════════════════
const AUDIENCES = ['ALL_USERS', 'ALL_KITCHENS', 'CITY'] as const;
export class BroadcastDto {
  @IsIn(AUDIENCES as unknown as string[], { message: `audience must be one of ${AUDIENCES.join(', ')}` })
  audience: (typeof AUDIENCES)[number];
  @IsOptional() @IsString() @MinLength(2) @MaxLength(60) city?: string;
  @IsString() @IsNotEmpty() @MinLength(2) @MaxLength(80) title: string;
  @IsString() @IsNotEmpty() @MinLength(2) @MaxLength(500) body: string;
}
export class BroadcastQuery {
  /** Without confirm=true the call is a dry run: nothing is created. */
  @IsOptional() @IsIn(['true']) confirm?: string;
}
export class AudienceQuery {
  @IsIn(AUDIENCES as unknown as string[]) audience: (typeof AUDIENCES)[number];
  @IsOptional() @IsString() @MaxLength(60) city?: string;
}

@Injectable()
export class AdminNotificationsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Kitchen partner accounts that can receive in-app notifications (live kitchens). */
  private kitchenAccountWhere(city?: string): Prisma.KitchenAccountWhereInput {
    return { status: 'ACTIVE', kitchen: { is: { ...(city && { city: { equals: city, mode: 'insensitive' } }) } } };
  }

  async audience(audience: string, city?: string) {
    if (audience === 'CITY' && !city) throw AdminBadRequest.invalidField('city', 'required for audience CITY');
    if (audience !== 'CITY' && city) throw AdminBadRequest.invalidField('city', 'only valid with audience CITY');
    const customers = audience === 'ALL_KITCHENS' ? 0
      : await this.prisma.user.count({ where: { status: { notIn: ['BANNED', 'DELETED'] }, ...(city && { city: { equals: city, mode: 'insensitive' } }) } });
    const kitchens = audience === 'ALL_USERS' ? 0 : await this.prisma.kitchenAccount.count({ where: this.kitchenAccountWhere(city) });
    return {
      audience, city: city ?? null,
      customers: { count: customers, deliverable: false, reason: 'This legacy kitchen-only tool cannot reach customers; use Admin > Broadcasts (POST /admin/broadcasts)' },
      kitchens: { count: kitchens, deliverable: true, channel: 'In-app notification feed of the partner app (no push)' },
    };
  }

  async broadcast(dto: BroadcastDto, confirm: boolean) {
    const aud = await this.audience(dto.audience, dto.city);
    if (!confirm) return { dryRun: true, delivered: false, delivery: 'DRY_RUN', ...aud, preview: { title: dto.title, body: dto.body } };
    if (aud.kitchens.count === 0 && dto.audience === 'ALL_USERS') {
      throw AdminBadRequest.conflict(
        `Cannot deliver to ${aud.customers.count} customers: ${aud.customers.reason}. Use ALL_KITCHENS/CITY for partner in-app delivery.`,
      );
    }
    if (aud.kitchens.count === 0) throw AdminBadRequest.conflict('No active kitchen partner matches this audience');
    const accounts = await this.prisma.kitchenAccount.findMany({ where: this.kitchenAccountWhere(dto.city), select: { id: true } });
    const created = await this.prisma.notification.createMany({
      data: accounts.map((a) => ({ accountId: a.id, category: NotificationCategory.GENERAL, title: dto.title.trim(), body: dto.body.trim(), data: { broadcast: true } })),
    });
    return {
      dryRun: false, delivered: true, delivery: 'KITCHEN_IN_APP', deliveredToKitchens: created.count,
      customersNotReached: aud.customers.count,
      note: aud.customers.count ? 'Customers were NOT notified: no customer delivery channel exists' : undefined,
    };
  }
}

@AdminOnly('Content · Notifications', 'content')
@Controller('admin/content/notifications')
export class AdminNotificationsController {
  constructor(private readonly svc: AdminNotificationsService) {}

  @Get('audience') @ApiOperation({ summary: 'Audience size + which parts are deliverable' })
  audience(@Query() q: AudienceQuery) { return this.svc.audience(q.audience, q.city); }

  @Post('broadcast') @AuditAction('notification.broadcast', 'Notification')
  @ApiOperation({ summary: 'Broadcast. Add ?confirm=true to actually send (kitchen in-app only); otherwise a dry run. Customers cannot be reached.' })
  broadcast(@Body() dto: BroadcastDto, @Query() q: BroadcastQuery) { return this.svc.broadcast(dto, q.confirm === 'true'); }
}
