import { BadRequestException, Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { AdminOnly, AuditAction } from '../core/admin.decorators';
import { ApiAdminList, csvResponse } from '../common';
import { AdminSecurityService } from './admin-security.service';
import { ForceLogoutAllDto, ListOtpLogsQuery, ListSessionsQuery, OTP_SORT, RevokeSubjectDto, SESSION_SORT } from './admin-security.dto';

/**
 * Device + OTP viewers. Phones are masked to the last 4 digits; OTP codes, OTP hashes and token values never leave the server.
 * Everything here needs `security:*` (OWNER and ADMIN only).
 */
@AdminOnly('Security', 'security')
@Controller('admin/security')
export class AdminSecurityController {
  constructor(private readonly svc: AdminSecurityService) {}

  @Get('otp-logs')
  @ApiOperation({ summary: 'OTP requests (phone masked, no codes). Filters: status PENDING|USED|EXPIRED|LOCKED, purpose, q (phone digits), from/to' })
  @ApiAdminList({ sort: OTP_SORT, csv: true })
  async otpLogs(@Query() q: ListOtpLogsQuery, @Res({ passthrough: true }) res: any) {
    if (q.format === 'csv') {
      const { items } = await this.svc.otpLogs(q, true);
      return csvResponse(res, 'otp-logs', [
        { header: 'When (UTC)', value: (r) => r.createdAt }, { header: 'Phone (masked)', value: (r) => r.phone }, { header: 'Purpose', value: (r) => r.purpose },
        { header: 'Status', value: (r) => r.status }, { header: 'Attempts', value: (r) => r.attempts }, { header: 'IP', value: (r) => r.ip },
      ], items);
    }
    return this.svc.otpLogs(q);
  }

  @Post('otp-logs/:id/reveal-phone') @HttpCode(200) @AuditAction('otp-log.reveal-phone', 'OtpLog')
  @ApiOperation({ summary: 'Reveal the full phone of one OTP row. Audited (who revealed which row).' })
  reveal(@Param('id', ParseUUIDPipe) id: string) { return this.svc.revealOtpPhone(id); }

  @Get('sessions')
  @ApiOperation({ summary: 'Customer + partner login sessions (refresh tokens; never the token). Filters: type, state, subjectId, q, from/to' })
  @ApiAdminList({ sort: SESSION_SORT, csv: true })
  async sessions(@Query() q: ListSessionsQuery, @Res({ passthrough: true }) res: any) {
    if (q.format === 'csv') {
      const { items } = await this.svc.sessions(q, true);
      return csvResponse(res, 'sessions', [
        { header: 'Type', value: (r) => r.type }, { header: 'Name', value: (r) => r.subjectName }, { header: 'Phone (masked)', value: (r) => r.phone },
        { header: 'Device', value: (r) => r.device }, { header: 'IP', value: (r) => r.ip }, { header: 'Issued', value: (r) => r.issuedAt },
        { header: 'Expires', value: (r) => r.expiresAt }, { header: 'State', value: (r) => r.state },
      ], items);
    }
    return this.svc.sessions(q);
  }

  @Post('sessions/revoke-subject') @HttpCode(200) @AuditAction('session.revoke-subject', 'Session')
  @ApiOperation({ summary: 'Sign one customer or partner out of every device' })
  revokeSubject(@Body() dto: RevokeSubjectDto) { return this.svc.revokeSubject(dto); }

  @Post('sessions/force-logout-all') @HttpCode(200) @AuditAction('session.force-logout-all', 'Session')
  @ApiOperation({ summary: 'Kill switch: sign out every customer and/or partner. Body { scope: customers|kitchens|all, confirm: "LOGOUT ALL" }' })
  forceLogoutAll(@Body() dto: ForceLogoutAllDto) { return this.svc.forceLogoutAll(dto); }

  @Post('sessions/:type/:id/revoke') @HttpCode(200) @AuditAction('session.revoke', 'Session')
  @ApiOperation({ summary: 'Revoke one session (type = customer | kitchen)' })
  revoke(@Param('type') type: string, @Param('id', ParseUUIDPipe) id: string) {
    if (type !== 'customer' && type !== 'kitchen') throw new BadRequestException('type must be customer or kitchen');
    return this.svc.revokeSession(type, id);
  }
}
