import { Controller, Get, Headers, HttpCode, HttpStatus, Post, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiExcludeController } from '@nestjs/swagger';
import { timingSafeEqual } from 'crypto';
import { Public } from '../../../common/decorators/public.decorator';
import { BroadcastsService } from './broadcasts.service';

/**
 * Scheduler hook: sends every due scheduled broadcast. Same contract as `cron/payout-batches`
 * (GET with `Authorization: Bearer $CRON_SECRET`, or POST with `x-cron-secret`; fails closed without CRON_SECRET).
 * Idempotent: each broadcast is claimed atomically, so overlapping or repeated runs never double-send.
 */
@ApiExcludeController()
@Public()
@Controller('cron')
export class CronBroadcastsController {
  constructor(private readonly broadcasts: BroadcastsService, private readonly config: ConfigService) {}

  private assertSecret(authorization?: string, headerSecret?: string) {
    const configured = this.config.get<string>('CRON_SECRET') ?? '';
    if (configured.length < 16) throw new UnauthorizedException('Cron is not configured');
    const provided = (headerSecret || (authorization ?? '').replace(/^Bearer\s+/i, '')).trim();
    const a = Buffer.from(provided);
    const b = Buffer.from(configured);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new UnauthorizedException('Invalid cron secret');
  }

  @Get('broadcasts')
  @HttpCode(HttpStatus.OK)
  async get(@Headers('authorization') auth?: string, @Headers('x-cron-secret') secret?: string) {
    this.assertSecret(auth, secret);
    return { message: 'Broadcast run', data: await this.broadcasts.runDue() };
  }

  @Post('broadcasts')
  @HttpCode(HttpStatus.OK)
  async post(@Headers('authorization') auth?: string, @Headers('x-cron-secret') secret?: string) {
    return this.get(auth, secret);
  }
}
