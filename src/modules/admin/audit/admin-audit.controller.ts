import { Controller, Get, Query, Res } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { ADMIN_ROLES } from '../core/admin-permissions';
import { PrismaService } from '../../../prisma/prisma.service';
import { AdminOnly } from '../core/admin.decorators';
import { AdminListQueryDto, ApiAdminList, buildOrderBy, csvResponse, dateRangeFilter, paginate } from '../common';

export class AuditLogQueryDto extends AdminListQueryDto {
  @IsOptional() @IsString() @MaxLength(120) action?: string;
  @IsOptional() @IsString() @MaxLength(60) entityType?: string;
  /** Actor: staff account id, or the literal `owner`. */
  @IsOptional() @IsString() @MaxLength(60) actor?: string;
  @IsOptional() @IsIn([...ADMIN_ROLES]) actorRole?: string;
}

const SORT = ['createdAt', 'action'];
const CSV_MAX_ROWS = 10000;

@AdminOnly('Audit Log', 'audit')
@Controller('admin/audit-log')
export class AdminAuditController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @ApiOperation({ summary: 'List admin audit entries (newest first)' })
  @ApiAdminList({ sort: SORT, csv: true })
  async list(@Query() q: AuditLogQueryDto, @Res({ passthrough: true }) res: any) {
    const range = dateRangeFilter(q.from, q.to);
    const where: any = {
      ...(q.action && { action: { startsWith: q.action } }),
      ...(q.entityType && { entityType: q.entityType }),
      ...(q.actor && (q.actor === 'owner' ? { actorRole: 'OWNER' } : { actorId: q.actor })),
      ...(q.actorRole && { actorRole: q.actorRole }),
      ...(range && { createdAt: range }),
      ...(q.q && {
        OR: [
          { summary: { contains: q.q, mode: 'insensitive' } },
          { action: { contains: q.q, mode: 'insensitive' } },
          { entityId: q.q },
          { actorName: { contains: q.q, mode: 'insensitive' } },
        ],
      }),
    };
    if (q.format === 'csv') {
      const rows = await this.prisma.adminAuditLog.findMany({ where, orderBy: buildOrderBy(q, SORT), take: CSV_MAX_ROWS });
      return csvResponse(res, 'audit-log', [
        { header: 'When (UTC)', value: (r: any) => r.createdAt.toISOString() },
        { header: 'Action', value: (r: any) => r.action },
        { header: 'Entity type', value: (r: any) => r.entityType ?? '' },
        { header: 'Entity id', value: (r: any) => r.entityId ?? '' },
        { header: 'Summary', value: (r: any) => r.summary },
        { header: 'Actor', value: (r: any) => r.actorName ?? '' },
        { header: 'Actor role', value: (r: any) => r.actorRole ?? '' },
        { header: 'IP', value: (r: any) => r.ip ?? '' },
      ], rows);
    }
    return paginate(this.prisma.adminAuditLog, { where, orderBy: buildOrderBy(q, SORT) }, q);
  }
}
