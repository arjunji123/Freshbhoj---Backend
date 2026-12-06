import { applyDecorators, SetMetadata, UseGuards, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { Public } from '../../../common/decorators/public.decorator';
import {
  ADMIN_BEARER,
  ADMIN_PUBLIC_ROUTE_KEY,
  ADMIN_TAG_PREFIX,
  AUDIT_ACTION_KEY,
} from '../admin.constants';
import { AdminGuard } from './admin.guard';
import { AdminAuditInterceptor } from '../audit/admin-audit.interceptor';

/**
 * Put on every admin controller (or route): bypasses the customer JWT guard,
 * applies AdminGuard + the audit interceptor, and documents the `admin-token`
 * bearer scheme and the `Admin · <area>` tag.
 *
 *   @AdminOnly('Kitchens') @Controller('admin/kitchens') export class ...
 */
export const AdminOnly = (area?: string) =>
  applyDecorators(
    Public(), // step aside from the global customer JwtAuthGuard
    UseGuards(AdminGuard),
    UseInterceptors(AdminAuditInterceptor),
    ApiBearerAuth(ADMIN_BEARER),
    ApiUnauthorizedResponse({ description: 'Missing/invalid/expired admin token' }),
    ...(area ? [ApiTags(`${ADMIN_TAG_PREFIX}${area}`)] : []),
  );

/** The only unguarded admin route (login). Anything else must use AdminOnly. */
export const AdminPublicRoute = () =>
  applyDecorators(Public(), SetMetadata(ADMIN_PUBLIC_ROUTE_KEY, true));

/** Names the audit entry for a mutating route: @AuditAction('kitchen.approve', 'Kitchen'). */
export const AuditAction = (action: string, entityType?: string) =>
  SetMetadata(AUDIT_ACTION_KEY, { action, entityType });
