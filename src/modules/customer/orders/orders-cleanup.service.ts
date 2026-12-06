import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { OrdersService } from './orders.service';

/** Orders stuck unpaid longer than this are cancelled. */
const ABANDON_AFTER_MINUTES = 30;
/** How often the sweep runs. */
const SWEEP_EVERY_MS = 5 * 60_000;
const PROMOTE_EVERY_MS = 60_000;

/**
 * Plain interval job (no @nestjs/schedule dependency in this project). Safe to
 * run on every instance: each order is claimed atomically in
 * `OrdersService.cancelAbandonedUnpaidOrders`. Set `ORDER_CLEANUP_DISABLED=true`
 * to turn it off (e.g. on serverless instances that should not hold timers).
 */
@Injectable()
export class OrdersCleanupService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OrdersCleanupService.name);
  private timer?: NodeJS.Timeout;
  private promoteTimer?: NodeJS.Timeout;
  private running = false;
  private promoting = false;

  constructor(private readonly orders: OrdersService) {}

  onModuleInit() {
    if (process.env.ORDER_CLEANUP_DISABLED === 'true') return;
    this.timer = setInterval(() => void this.sweep(), SWEEP_EVERY_MS);
    this.timer.unref();
    // Scheduled orders are released every minute on long-lived instances (the cron endpoint covers serverless).
    if (process.env.NODE_ENV === 'test') return; // tests drive promotion explicitly
    this.promoteTimer = setInterval(() => void this.promoteScheduled(), PROMOTE_EVERY_MS);
    this.promoteTimer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    if (this.promoteTimer) clearInterval(this.promoteTimer);
  }

  async promoteScheduled() {
    if (this.promoting) return;
    this.promoting = true;
    try {
      await this.orders.promoteDueScheduledOrders();
    } catch (err) {
      this.logger.error(`Scheduled-order promotion failed: ${err}`);
    } finally {
      this.promoting = false;
    }
  }

  async sweep() {
    if (this.running) return;
    this.running = true;
    try {
      await this.orders.cancelAbandonedUnpaidOrders(ABANDON_AFTER_MINUTES);
    } catch (err) {
      this.logger.error(`Abandoned-order sweep failed: ${err}`);
    } finally {
      this.running = false;
    }
  }
}
