import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { ClientIp } from '../common/decorators/client-ip.decorator';
import { Public } from '../common/decorators/public.decorator';
import { RateLimitService } from '../redis/rate-limit.service';
import { captureClientReport, sentryEnabled } from './sentry';
import { scrubString } from './scrub';

export class ClientErrorDto {
  @IsIn(['app-user', 'app-kitchen', 'web']) source: 'app-user' | 'app-kitchen' | 'web';
  @IsString() @MaxLength(300) message: string;
  @IsOptional() @IsString() @MaxLength(6000) stack?: string;
  @IsOptional() @IsString() @MaxLength(40) appVersion?: string;
  @IsOptional() @IsString() @MaxLength(20) platform?: string;
  @IsOptional() @IsString() @MaxLength(200) screen?: string;
  @IsOptional() @IsIn(['js', 'promise', 'render', 'native']) kind?: 'js' | 'promise' | 'render' | 'native';
  @IsOptional() @IsIn([true, false]) fatal?: boolean;
}

/**
 * Receives JS crash reports from the mobile apps (which cannot link a native Sentry SDK) and relays them to Sentry.
 * Public (an app can crash before/after sign-in), so it is rate limited per IP and carries no tokens or PII: fields
 * are length-capped, strings scrubbed of phones/emails/JWTs/OTPs, and nothing is stored when SENTRY_DSN is unset.
 */
@ApiTags('Telemetry')
@Public()
@Controller('telemetry')
export class TelemetryController {
  constructor(private readonly rateLimit: RateLimitService) {}

  @Post('client-error')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Report a client-side crash/error (no PII, rate limited)' })
  async clientError(@Body() dto: ClientErrorDto, @ClientIp() ip: string) {
    if (!sentryEnabled()) return { message: 'Error reporting is off', data: { enabled: false } };
    await this.rateLimit.consumeOrThrow(`client-error:${ip}`, 30, 3600, 'Too many error reports.');
    captureClientReport(
      scrubString(dto.message),
      { source: dto.source, kind: dto.kind ?? 'js', platform: dto.platform ?? '', appVersion: dto.appVersion ?? '', fatal: String(!!dto.fatal) },
      { stack: dto.stack ? scrubString(dto.stack) : undefined, screen: dto.screen ? scrubString(dto.screen) : undefined },
    );
    return { message: 'Report received', data: { enabled: true } };
  }
}
