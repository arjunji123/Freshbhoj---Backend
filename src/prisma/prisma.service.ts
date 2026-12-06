import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { perfTraceEnabled, recordQuery } from '../common/perf/request-perf';
import { tuneDatabaseUrl } from './database-url';
import { refCache } from '../common/cache/ttl-cache';

/** Writes to these models drop the matching in-memory reference-data cache entries (see common/cache/ttl-cache.ts). */
const CACHE_INVALIDATIONS: Record<string, string[]> = {
  MealCategory: ['catalog:categories', 'config:'],
  Cuisine: ['catalog:cuisines', 'config:'],
  ServiceableArea: ['catalog:areas', 'config:'],
  FaqItem: ['faq:', 'config:'],
  HomeBanner: ['banners:'],
  LegalContent: ['legal:'],
  LegalContentRevision: ['legal:'],
  AppConfig: ['config:'],
};
const WRITE_ACTIONS = new Set(['create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany']);

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    const url = tuneDatabaseUrl(process.env.DATABASE_URL);
    super({
      ...(url && url !== process.env.DATABASE_URL ? { datasourceUrl: url } : {}),
      log: process.env.PRISMA_LOG_QUERIES === 'true' && process.env.NODE_ENV === 'development'
        ? [{ level: 'query', emit: 'event' }, 'info', 'warn', 'error']
        : ['warn', 'error'],
    });
  }

  async onModuleInit() {
    await this.$connect();
    this.logger.log('✅ Prisma connected to PostgreSQL');

    this.$use(async (params, next) => {
      const result = await next(params);
      const prefixes = params.model && WRITE_ACTIONS.has(params.action) ? CACHE_INVALIDATIONS[params.model] : undefined;
      if (prefixes) for (const p of prefixes) refCache.invalidate(p);
      return result;
    });

    if (perfTraceEnabled()) {
      // Test/debug-only per-request query counter (see common/perf/request-perf.ts).
      this.$use(async (params, next) => {
        const t0 = Date.now();
        try { return await next(params); } finally { recordQuery(Date.now() - t0); }
      });
    }

    if (process.env.PRISMA_LOG_QUERIES === 'true' && process.env.NODE_ENV === 'development') {
      // @ts-ignore
      this.$on('query', (e: any) => {
        this.logger.debug(`Query: ${e.query} | Duration: ${e.duration}ms`);
      });
    }
  }

  async onModuleDestroy() {
    await this.$disconnect();
    this.logger.log('🔌 Prisma disconnected from PostgreSQL');
  }

  /**
   * Helper to clean up during tests
   */
  async cleanDatabase() {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Cannot clean DB in production!');
    }
    const tablenames = await this.$queryRaw<Array<{ tablename: string }>>`
      SELECT tablename FROM pg_tables WHERE schemaname='public'
    `;
    for (const { tablename } of tablenames) {
      if (tablename !== '_prisma_migrations') {
        await this.$executeRawUnsafe(`TRUNCATE TABLE "public"."${tablename}" CASCADE;`);
      }
    }
  }
}
