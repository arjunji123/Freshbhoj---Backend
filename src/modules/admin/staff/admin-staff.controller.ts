import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { AdminOnly, AuditAction } from '../core/admin.decorators';
import { ApiAdminList } from '../common';
import { AdminStaffService } from './admin-staff.service';
import { CreateStaffDto, DeleteStaffQuery, ListStaffQuery, UpdateStaffDto } from './admin-staff.dto';

/**
 * Staff admin accounts. OWNER only (nobody else holds `staff:*`). The owner is the ADMIN_ACCESS_CODE env,
 * not a row, so it cannot be listed, edited, deactivated or deleted here (or locked out through this API).
 */
@AdminOnly('Staff', 'staff')
@Controller('admin/staff')
export class AdminStaffController {
  constructor(private readonly svc: AdminStaffService) {}

  @Get() @ApiOperation({ summary: 'Staff accounts (never returns codes or hashes)' }) @ApiAdminList({ sort: ['createdAt'] })
  list(@Query() q: ListStaffQuery) { return this.svc.list(q); }

  @Post() @AuditAction('staff.create', 'AdminAccount')
  @ApiOperation({ summary: 'Create a staff admin. The response carries `accessCode` ONCE; it is never retrievable again.' })
  create(@Body() dto: CreateStaffDto) { return this.svc.create(dto); }

  @Patch(':id') @AuditAction('staff.update', 'AdminAccount')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateStaffDto) { return this.svc.update(id, dto); }

  @Post(':id/rotate-code') @AuditAction('staff.rotate-code', 'AdminAccount')
  @ApiOperation({ summary: 'New access code (shown once). The old code and all live sessions stop working immediately.' })
  rotate(@Param('id', ParseUUIDPipe) id: string) { return this.svc.rotate(id); }

  @Post(':id/deactivate') @AuditAction('staff.deactivate', 'AdminAccount')
  deactivate(@Param('id', ParseUUIDPipe) id: string) { return this.svc.setActive(id, false); }

  @Post(':id/activate') @AuditAction('staff.activate', 'AdminAccount')
  activate(@Param('id', ParseUUIDPipe) id: string) { return this.svc.setActive(id, true); }

  @Delete(':id') @AuditAction('staff.delete', 'AdminAccount')
  @ApiOperation({ summary: 'Delete a staff account. Needs ?confirm=<name>. Audit history keeps the name.' })
  remove(@Param('id', ParseUUIDPipe) id: string, @Query() q: DeleteStaffQuery) { return this.svc.remove(id, q.confirm); }
}
