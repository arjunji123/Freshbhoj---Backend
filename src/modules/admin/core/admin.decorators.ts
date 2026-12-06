import { applyDecorators, SetMetadata, UseGuards, UseInterceptors } from '@nestjs/common';
import { ApiBearerAuth, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { Public } from '../../../common/decorators/public.decorator';
import {
  ADMIN_BEARER,
  ADMIN_PERM_KEY,
  ADMIN_PUBLIC_ROUTE_KEY,
  ADMIN_RESOURCE_KEY,
  ADMIN_TAG_PREFIX,
  AUDIT_ACTION_KEY,
} from '../admin.constants';
import { AdminGuard } from './admin.guard';
import { AdminPermission, AdminResource } from './admin-permissions';
import { AdminAuditInterceptor } from '../audit/admin-audit.interceptor';

/**
 * Put on every admin controller (or route): bypasses the customer JWT guard,
 * applies AdminGuard + the audit interceptor, and documents the `admin-token`
 * bearer scheme and the `Admin · <area>` tag.
 *
 *   @AdminOnly('Kitchens', 'kitchens') @Controller('admin/kitchens') export class ...
 *
 * `resource` is the RBAC resource of every route in the controller (action = GET read / POST,PUT,PATCH write /
 * DELETE delete). Override a route with `@AdminPerm('users:money')`. A route with neither makes the app refuse to boot.
 */
export const AdminOnly = (area?: string, resource?: AdminResource) =>
  applyDecorators(
    ...(resource ? [SetMetadata(ADMIN_RESOURCE_KEY, resource)] : []),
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

/** Explicit permission for one route, overriding the controller resource + method default. 'self' = any signed-in admin. */
export const AdminPerm = (perm: AdminPermission) => SetMetadata(ADMIN_PERM_KEY, perm);
