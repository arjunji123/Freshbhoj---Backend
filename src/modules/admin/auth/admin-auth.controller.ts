import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags, ApiResponse } from '@nestjs/swagger';
import { ClientIp } from '../../../common/decorators/client-ip.decorator';
import { ADMIN_TAG_PREFIX } from '../admin.constants';
import { AdminOnly, AdminPublicRoute, AuditAction } from '../core/admin.decorators';
import { AdminAuthService } from './admin-auth.service';
import { AdminLoginDto } from './admin-auth.dto';

@ApiTags(`${ADMIN_TAG_PREFIX}Auth`)
@Controller('admin/auth')
export class AdminAuthController {
  constructor(private readonly auth: AdminAuthService) {}

  @AdminPublicRoute()
  @Post('login')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Exchange the owner access code for a 12h admin token',
    description:
      'No phone/OTP. Send `{ "code": "<ADMIN_ACCESS_CODE>" }`. Max 5 failures / 15 min per IP and 20 / hour overall, then 429 with `retryAfterSeconds`. 503 `ADMIN_NOT_CONFIGURED` if the server has no (or a too-short) access code.',
  })
  @ApiOkResponse({
    description: 'data: { token, expiresAt, expiresInSeconds }',
    schema: {
      example: {
        success: true,
        statusCode: 200,
        message: 'Success',
        data: { token: 'eyJhbGciOi…', expiresAt: '2026-12-07T10:00:00.000Z', expiresInSeconds: 43200 },
      },
    },
  })
  @ApiResponse({ status: 401, description: 'Invalid access code' })
  @ApiResponse({ status: 429, description: 'Locked out; see retryAfterSeconds' })
  @ApiResponse({ status: 503, description: 'ADMIN_NOT_CONFIGURED' })
  login(@Body() dto: AdminLoginDto, @ClientIp() ip: string) {
    return this.auth.login(dto.code, ip);
  }

  @AdminOnly()
  @Get('me')
  @ApiOperation({ summary: 'Who am I (also validates the token)' })
  me(@Req() req: any) {
    return { role: 'OWNER', expiresAt: new Date(req.admin.exp * 1000).toISOString() };
  }

  @AdminOnly()
  @AuditAction('auth.logout')
  @Post('logout')
  @HttpCode(200)
  @ApiOperation({ summary: 'Logout (stateless: the client just drops the token)' })
  logout() {
    return { ok: true };
  }
}
