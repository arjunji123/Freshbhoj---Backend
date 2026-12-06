import { Controller, Get, Headers, HttpCode, HttpStatus, Post, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiExcludeController } from '@nestjs/swagger';
import { timingSafeEqual } from 'crypto';
import { Public } from '../../../../common/decorators/public.decorator';
import { PayoutBatchService } from './payout-batch.service';

/**
 * Scheduler hook (Vercel Cron sends GET with `Authorization: Bearer $CRON_SECRET`; any other scheduler may POST).
 * Fails closed when CRON_SECRET is not configured. Idempotent: running it twice creates nothing new.
 */
@ApiExcludeController()
@Public()
@Controller('cron')
export class CronController {
  constructor(private readonly batches: PayoutBatchService, private readonly config: ConfigService) {}

  private assertSecret(authorization?: string, headerSecret?: string) {
    const configured = this.config.get<string>('CRON_SECRET') ?? '';
    if (configured.length < 16) throw new UnauthorizedException('Cron is not configured');
    const provided = (headerSecret || (authorization ?? '').replace(/^Bearer\s+/i, '')).trim();
    const a = Buffer.from(provided);
    const b = Buffer.from(configured);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new UnauthorizedException('Invalid cron secret');
  }

  @Get('payout-batches')
  @HttpCode(HttpStatus.OK)
  async get(@Headers('authorization') auth?: string, @Headers('x-cron-secret') secret?: string) {
    this.assertSecret(auth, secret);
    return { message: 'Payout batch run', data: await this.batches.run() };
  }

  @Post('payout-batches')
  @HttpCode(HttpStatus.OK)
  async post(@Headers('authorization') auth?: string, @Headers('x-cron-secret') secret?: string) {
    return this.get(auth, secret);
  }
}
