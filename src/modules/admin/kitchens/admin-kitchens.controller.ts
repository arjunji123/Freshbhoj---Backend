import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { AdminOnly, AdminPerm, AuditAction } from '../core/admin.decorators';
import { ApiAdminList, csvResponse } from '../common';
import { AdminKitchensService } from './admin-kitchens.service';
import {
  DeactivateKitchenDto, DeleteKitchenQuery, KITCHEN_SORT, ListKitchensQuery, RejectKitchenDto, ReviewDocumentDto,
  SetAcceptingDto, SetCommissionDto, SetVerifiedDto, SuspendKitchenDto, UpdateKitchenDto, UpdateOwnerDto,
} from './admin-kitchens.dto';

@AdminOnly('Kitchens', 'kitchens')
@Controller('admin/kitchens')
export class AdminKitchensController {
  constructor(private readonly service: AdminKitchensService) {}

  @Get()
  @ApiOperation({ summary: 'List kitchens (filters: status, accountStatus, verified, accepting, city, type, hasMenu, q)' })
  @ApiAdminList({ sort: Object.keys(KITCHEN_SORT), csv: true })
  async list(@Query() q: ListKitchensQuery, @Res({ passthrough: true }) res: any) {
    if (q.format === 'csv') {
      const { items } = await this.service.list(q, true);
      return csvResponse(res, 'kitchens', [
        { header: 'ID', value: (r) => r.id }, { header: 'Name', value: (r) => r.name }, { header: 'Slug', value: (r) => r.slug },
        { header: 'Username', value: (r) => r.username }, { header: 'Owner', value: (r) => r.ownerName }, { header: 'Phone', value: (r) => r.ownerPhone },
        { header: 'City', value: (r) => r.city }, { header: 'Locality', value: (r) => r.locality }, { header: 'Type', value: (r) => r.kitchenType },
        { header: 'Status', value: (r) => r.status }, { header: 'Account status', value: (r) => r.accountStatus },
        { header: 'Onboarding step', value: (r) => r.onboardingStep }, { header: 'Verified', value: (r) => r.isVerified },
        { header: 'Accepting orders', value: (r) => r.isAcceptingOrders }, { header: 'Rating', value: (r) => r.rating },
        { header: 'Rating count', value: (r) => r.ratingCount }, { header: 'Followers', value: (r) => r.followerCount },
        { header: 'Meals', value: (r) => r.mealsCount }, { header: 'Orders', value: (r) => r.ordersCount },
        { header: 'Revenue (Rs, delivered)', value: (r) => r.revenue }, { header: 'Created', value: (r) => r.createdAt },
        { header: 'Last login', value: (r) => r.lastLoginAt },
      ], items);
    }
    const { items, total, page, limit } = await this.service.list(q);
    const totalPages = Math.max(Math.ceil(total / limit), 1);
    return { items, meta: { page, limit, total, totalPages, hasNextPage: page < totalPages } };
  }

  @Get('stats')
  @ApiOperation({ summary: 'Counts for filter tabs: all / pendingReview / active / paused / suspended / rejected / onboarding' })
  stats() {
    return this.service.stats();
  }

  @Get(':id')
  @ApiOperation({ summary: 'Full kitchen detail (account, docs, masked bank, hours, FSSAI, premium, wallet, order stats, recents)' })
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.detail(id);
  }

  @Post(':id/approve') @AuditAction('kitchen.approve', 'Kitchen')
  @ApiOperation({ summary: 'Approve an UNDER_REVIEW application: account ACTIVE/COMPLETED, kitchen ACTIVE + verified (409 otherwise)' })
  approve(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.approve(id);
  }

  @Post(':id/reject') @AuditAction('kitchen.reject', 'Kitchen')
  @ApiOperation({ summary: 'Reject an UNDER_REVIEW application with a reason (min 5 chars); partner returns to onboarding' })
  reject(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectKitchenDto) {
    return this.service.reject(id, dto);
  }

  @Post(':id/activate') @AuditAction('kitchen.activate', 'Kitchen')
  @ApiOperation({ summary: 'PAUSED -> ACTIVE (visible again, accepting orders)' })
  activate(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.activate(id);
  }

  @Post(':id/deactivate') @AuditAction('kitchen.deactivate', 'Kitchen')
  @ApiOperation({ summary: 'ACTIVE -> PAUSED: hidden from customers and not accepting orders' })
  deactivate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DeactivateKitchenDto) {
    return this.service.deactivate(id, dto);
  }

  @Post(':id/suspend') @AuditAction('kitchen.suspend', 'Kitchen')
  @ApiOperation({ summary: 'Suspend kitchen + partner account, revoke their sessions (reason required)' })
  suspend(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SuspendKitchenDto) {
    return this.service.suspend(id, dto);
  }

  @Post(':id/unsuspend') @AuditAction('kitchen.unsuspend', 'Kitchen')
  @ApiOperation({ summary: 'Lift a suspension (restores ACTIVE if it was ever approved, else back to review/onboarding)' })
  unsuspend(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.unsuspend(id);
  }

  @Post(':id/force-logout') @AuditAction('kitchen.force-logout', 'Kitchen')
  @ApiOperation({ summary: 'Revoke all partner refresh tokens' })
  forceLogout(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.forceLogout(id);
  }

  @Patch(':id/verified') @AuditAction('kitchen.verified', 'Kitchen')
  setVerified(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SetVerifiedDto) {
    return this.service.setVerified(id, dto.isVerified);
  }

  @Patch(':id/commission') @AdminPerm('config:write') @AuditAction('kitchen.commission', 'Kitchen')
  setCommission(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SetCommissionDto) {
    return this.service.setCommission(id, dto.percent);
  }

  @Patch(':id/accepting') @AuditAction('kitchen.accepting', 'Kitchen')
  setAccepting(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SetAcceptingDto) {
    return this.service.setAccepting(id, dto.isAcceptingOrders);
  }

  @Patch(':id/owner') @AuditAction('kitchen.update-owner', 'Kitchen')
  updateOwner(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateOwnerDto) {
    return this.service.updateOwner(id, dto);
  }

  @Patch(':id') @AuditAction('kitchen.update', 'Kitchen')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateKitchenDto) {
    return this.service.update(id, dto);
  }

  @Post(':id/documents/:docId/review') @AuditAction('kitchen.document-review', 'Kitchen')
  reviewDocument(@Param('id', ParseUUIDPipe) id: string, @Param('docId', ParseUUIDPipe) docId: string, @Body() dto: ReviewDocumentDto) {
    return this.service.reviewDocument(id, docId, dto);
  }

  @Delete(':id') @AuditAction('kitchen.delete', 'Kitchen')
  @ApiOperation({ summary: 'Hard delete ONLY a kitchen with zero orders/subscriptions; needs ?confirm=<slug> (optional &deleteAccount=true). Otherwise 409 -> suspend.' })
  remove(@Param('id', ParseUUIDPipe) id: string, @Query() q: DeleteKitchenQuery) {
    return this.service.remove(id, q.confirm, q.deleteAccount ?? false);
  }
}
