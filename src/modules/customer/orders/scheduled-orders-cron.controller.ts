import { Controller, Get, Headers, HttpCode, HttpStatus, Post, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiExcludeController } from '@nestjs/swagger';
import { timingSafeEqual } from 'crypto';
import { Public } from '../../../common/decorators/public.decorator';
import { OrdersService } from './orders.service';

/**
 * Scheduler hook for the scheduled-order promotion job (same CRON_SECRET pattern as the payout cron:
 * Vercel Cron sends GET with `Authorization: Bearer $CRON_SECRET`, other schedulers may POST or use `x-cron-secret`).
 * Fails closed when CRON_SECRET is not configured. Idempotent: a second run releases nothing twice.
 */
@ApiExcludeController()
@Public()
@Controller('cron')
export class ScheduledOrdersCronController {
  constructor(private readonly orders: OrdersService, private readonly config: ConfigService) {}

  private assertSecret(authorization?: string, headerSecret?: string) {
    const configured = this.config.get<string>('CRON_SECRET') ?? '';
    if (configured.length < 16) throw new UnauthorizedException('Cron is not configured');
    const provided = (headerSecret || (authorization ?? '').replace(/^Bearer\s+/i, '')).trim();
    const a = Buffer.from(provided);
    const b = Buffer.from(configured);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new UnauthorizedException('Invalid cron secret');
  }

  @Get('scheduled-orders')
  @HttpCode(HttpStatus.OK)
  async get(@Headers('authorization') auth?: string, @Headers('x-cron-secret') secret?: string) {
    this.assertSecret(auth, secret);
    return { message: 'Scheduled orders promoted', data: await this.orders.promoteDueScheduledOrders() };
  }

  @Post('scheduled-orders')
  @HttpCode(HttpStatus.OK)
  async post(@Headers('authorization') auth?: string, @Headers('x-cron-secret') secret?: string) {
    return this.get(auth, secret);
  }
}
