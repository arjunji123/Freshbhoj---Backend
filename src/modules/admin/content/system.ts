import { Body, Controller, Delete, Get, Injectable, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Max,
  MaxLength, Min, MinLength,
} from 'class-validator';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { paymentsEnabled } from '../../../common/utils/payments';
import { PRICING } from '../../../common/utils/pricing';
import { COMMISSION_CONFIG_KEY, getPlatformCommissionPercent } from '../../../common/utils/commission';
import { CHECKOUT_LIMITS, CheckoutLimitName, getCheckoutLimit } from '../../../common/utils/checkout-config';
import { AppConfigService, CONFIG_FIELDS, ConfigField } from '../../platform/app-config/app-config.service';
import { SupportService } from '../../platform/support/support.service';
import { AdminOnly, AuditAction } from '../core/admin.decorators';
import { AdminBadRequest, AdminListQueryDto, ApiAdminList, CSV_MAX_ROWS, buildOrderBy, csvResponse, paginate } from '../common';
import { BoolQuery, ConfirmQuery, requireConfirm } from './content.shared';
import { ReorderDto } from './growth';

// ═════════════════════════════ APP CONFIG ═════════════════════════════
export class UpdateConfigDto {
  /** key -> value. `null` resets the key to its default. Unknown keys are rejected. */
  @IsObject() values: Record<string, number | string | null>;
}

@Injectable()
export class AdminConfigService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly appConfig: AppConfigService,
    private readonly support: SupportService,
  ) {}

  async get() {
    const rows = await this.prisma.appConfig.findMany();
    const stored = new Map(rows.map((r) => [r.key, r]));
    const channels = this.support.getContactChannels();
    const effectiveSupport: Record<string, unknown> = {
      'support.whatsapp': channels.whatsapp?.number ?? null, 'support.phone': channels.phone, 'support.email': channels.email, 'support.hours': channels.hours,
    };
    const fields = CONFIG_FIELDS.map((f) => {
      const row = stored.get(f.key);
      const effective = f.pricing ? f.pricing.fromPricing(PRICING[f.pricing.prop])
        : f.key === COMMISSION_CONFIG_KEY ? getPlatformCommissionPercent()
        : Object.values(CHECKOUT_LIMITS).some((d) => d.key === f.key) ? getCheckoutLimit(Object.entries(CHECKOUT_LIMITS).find(([, d]) => d.key === f.key)![0] as CheckoutLimitName)
        : effectiveSupport[f.key];
      return {
        key: f.key, group: f.group, label: f.label, type: f.type,
        ...(f.min !== undefined && { min: f.min }), ...(f.max !== undefined && { max: f.max }),
        ...(f.maxLength && { maxLength: f.maxLength }), ...(f.patternHint && { format: f.patternHint }),
        value: effective, default: this.appConfig.defaultFor(f),
        source: row ? 'DB' : 'DEFAULT', updatedAt: row?.updatedAt ?? null,
      };
    });
    return {
      fields,
      readOnly: [],
      notes: ['Support fields without a stored value fall back to environment variables / built-in text', 'Commission changes apply to NEW orders only (each order keeps the % it was created with); a per-kitchen override beats this value','Changes apply to the live server immediately; other instances pick them up within 60s'],
    };
  }

  private validate(f: ConfigField, v: unknown): number | string {
    if (f.type === 'string') {
      if (typeof v !== 'string' || !v.trim()) throw AdminBadRequest.invalidField(f.key, 'must be a non-empty string (or null to reset)');
      const s = v.trim();
      if (f.maxLength && s.length > f.maxLength) throw AdminBadRequest.invalidField(f.key, `max ${f.maxLength} characters`);
      if (f.pattern && !f.pattern.test(s)) throw AdminBadRequest.invalidField(f.key, `must be ${f.patternHint}`);
      return s;
    }
    if (typeof v !== 'number' || !Number.isFinite(v)) throw AdminBadRequest.invalidField(f.key, 'must be a number (or null to reset)');
    if (f.type === 'int' && !Number.isInteger(v)) throw AdminBadRequest.invalidField(f.key, 'must be a whole number');
    if (f.type === 'number' && Math.round(v * 100) / 100 !== v) throw AdminBadRequest.invalidField(f.key, 'at most 2 decimals');
    if ((f.min !== undefined && v < f.min) || (f.max !== undefined && v > f.max)) throw AdminBadRequest.invalidField(f.key, `must be between ${f.min} and ${f.max}`);
    return v;
  }

  async update(values: Record<string, number | string | null>) {
    const entries = Object.entries(values);
    if (!entries.length) throw AdminBadRequest.invalidField('values', 'provide at least one key');
    const byKey = new Map(CONFIG_FIELDS.map((f) => [f.key, f]));
    const writes: Prisma.PrismaPromise<unknown>[] = [];
    for (const [key, v] of entries) {
      const f = byKey.get(key);
      if (!f) throw AdminBadRequest.invalidField(key, `unknown config key. Allowed: ${CONFIG_FIELDS.map((x) => x.key).join(', ')}`);
      if (v === null) writes.push(this.prisma.appConfig.deleteMany({ where: { key } }));
      else {
        const value = this.validate(f, v);
        writes.push(this.prisma.appConfig.upsert({ where: { key }, create: { key, value }, update: { value } }));
      }
    }
    await this.prisma.$transaction(writes);
    await this.appConfig.refresh();
    return this.get();
  }
}

@AdminOnly('Content · Config', 'config')
@Controller('admin/content/config')
export class AdminConfigController {
  constructor(private readonly svc: AdminConfigService) {}

  @Get() @ApiOperation({ summary: 'Pricing + support config: effective value, default, and whether it is overridden in the DB' })
  get() { return this.svc.get(); }

  @Patch() @AuditAction('config.update', 'AppConfig')
  @ApiOperation({ summary: 'Update keys (validated per key); null resets a key to its default. Public /config/* reflects it immediately' })
  update(@Body() dto: UpdateConfigDto) { return this.svc.update(dto.values); }
}

// ═════════════════════════════ FAQs ═════════════════════════════
export class ListFaqsQuery extends AdminListQueryDto {
  @IsOptional() @IsString() @MaxLength(40) category?: string;
  @IsOptional() @BoolQuery() @IsIn([true, false]) active?: boolean;
}
const FAQ_SORT = ['sortOrder', 'category', 'question'];

export class CreateFaqDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(40) category?: string;
  @IsString() @MinLength(5) @MaxLength(300) question: string;
  @IsString() @MinLength(2) @MaxLength(4000) answer: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100000) sortOrder?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
export class UpdateFaqDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(40) category?: string;
  @IsOptional() @IsString() @MinLength(5) @MaxLength(300) question?: string;
  @IsOptional() @IsString() @MinLength(2) @MaxLength(4000) answer?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100000) sortOrder?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

@Injectable()
export class AdminFaqsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(q: ListFaqsQuery, res: any) {
    const where: Prisma.FaqItemWhereInput = {
      ...(q.category && { category: { equals: q.category.toUpperCase() } }),
      ...(q.active !== undefined && { isActive: q.active }),
      ...(q.q && { OR: [{ question: { contains: q.q, mode: 'insensitive' } }, { answer: { contains: q.q, mode: 'insensitive' } }] }),
    };
    const orderBy = q.sort ? buildOrderBy(q, FAQ_SORT) : [{ category: 'asc' }, { sortOrder: 'asc' }, { id: 'asc' }];
    if (q.format === 'csv') {
      const rows = await this.prisma.faqItem.findMany({ where, orderBy: orderBy as any, take: CSV_MAX_ROWS });
      return csvResponse(res, 'faqs', [
        { header: 'Category', value: (r: any) => r.category }, { header: 'Question', value: (r: any) => r.question },
        { header: 'Answer', value: (r: any) => r.answer }, { header: 'Order', value: (r: any) => r.sortOrder }, { header: 'Active', value: (r: any) => r.isActive },
      ], rows);
    }
    const page = await paginate(this.prisma.faqItem, { where, orderBy }, q);
    const stored = await this.prisma.faqItem.count();
    return { ...page, usingBuiltInDefaults: stored === 0 };
  }

  async detail(id: string) {
    const f = await this.prisma.faqItem.findUnique({ where: { id } });
    if (!f) throw AdminBadRequest.notFound('FAQ', id);
    return f;
  }

  async create(dto: CreateFaqDto) {
    const category = (dto.category ?? 'GENERAL').trim().toUpperCase().replace(/\s+/g, '_');
    let sortOrder = dto.sortOrder;
    if (sortOrder === undefined) {
      const max = await this.prisma.faqItem.aggregate({ where: { category }, _max: { sortOrder: true } });
      sortOrder = (max._max.sortOrder ?? -10) + 10;
    }
    const dup = await this.prisma.faqItem.findFirst({ where: { category, question: { equals: dto.question.trim(), mode: 'insensitive' } }, select: { id: true } });
    if (dup) throw AdminBadRequest.conflict('This question already exists in the category');
    return this.prisma.faqItem.create({ data: { category, question: dto.question.trim(), answer: dto.answer.trim(), sortOrder, isActive: dto.isActive ?? true } });
  }

  async update(id: string, dto: UpdateFaqDto) {
    const cur = await this.detail(id);
    const category = dto.category ? dto.category.trim().toUpperCase().replace(/\s+/g, '_') : cur.category;
    const question = dto.question?.trim() ?? cur.question;
    if (category !== cur.category || question !== cur.question) {
      const dup = await this.prisma.faqItem.findFirst({ where: { id: { not: id }, category, question: { equals: question, mode: 'insensitive' } }, select: { id: true } });
      if (dup) throw AdminBadRequest.conflict('This question already exists in the category');
    }
    return this.prisma.faqItem.update({
      where: { id },
      data: { category, question, ...(dto.answer !== undefined && { answer: dto.answer.trim() }), ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }), ...(dto.isActive !== undefined && { isActive: dto.isActive }) },
    });
  }

  async remove(id: string) {
    const r = await this.prisma.faqItem.deleteMany({ where: { id } });
    if (!r.count) throw AdminBadRequest.notFound('FAQ', id);
    return { ok: true };
  }

  async reorder(ids: string[]) {
    const rows = await this.prisma.faqItem.findMany({ where: { id: { in: ids } }, select: { id: true, category: true } });
    const missing = ids.filter((i) => !rows.some((r) => r.id === i));
    if (missing.length) throw AdminBadRequest.notFound('FAQ', missing.join(', '));
    if (new Set(rows.map((r) => r.category)).size > 1) throw AdminBadRequest.invalidField('ids', 'all FAQs in one reorder call must share a category');
    await this.prisma.$transaction(ids.map((id, i) => this.prisma.faqItem.update({ where: { id }, data: { sortOrder: i * 10 } })));
    return { ok: true, items: await this.prisma.faqItem.findMany({ where: { id: { in: ids } }, orderBy: { sortOrder: 'asc' } }) };
  }
}

@AdminOnly('Content · FAQs', 'content')
@Controller('admin/content/faqs')
export class AdminFaqsController {
  constructor(private readonly svc: AdminFaqsService) {}

  @Get() @ApiAdminList({ sort: FAQ_SORT, csv: true })
  list(@Query() q: ListFaqsQuery, @Res({ passthrough: true }) res: any) { return this.svc.list(q, res); }
  @Post('reorder') @AuditAction('faq.reorder', 'FaqItem')
  reorder(@Body() dto: ReorderDto) { return this.svc.reorder(dto.ids); }
  @Get(':id') detail(@Param('id') id: string) { return this.svc.detail(id); }
  @Post() @AuditAction('faq.create', 'FaqItem') create(@Body() dto: CreateFaqDto) { return this.svc.create(dto); }
  @Patch(':id') @AuditAction('faq.update', 'FaqItem') update(@Param('id') id: string, @Body() dto: UpdateFaqDto) { return this.svc.update(id, dto); }
  @Delete(':id') @AuditAction('faq.delete', 'FaqItem')
  del(@Param('id') id: string, @Query() c: ConfirmQuery) { requireConfirm(c, 'this FAQ'); return this.svc.remove(id); }
}

// ═════════════════════════════ SYSTEM HEALTH ═════════════════════════════
@Injectable()
export class AdminSystemService {
  constructor(private readonly prisma: PrismaService) {}

  async snapshot() {
    const t0 = process.hrtime.bigint();
    await this.prisma.$queryRaw`SELECT 1`;
    const dbLatencyMs = Math.round(Number(process.hrtime.bigint() - t0) / 1e4) / 100;

    const [counts, migrations] = await Promise.all([
      this.prisma.$queryRaw<any[]>`
        SELECT
          (SELECT count(*) FROM "users")::int AS users, (SELECT count(*) FROM "kitchen_accounts")::int AS kitchen_accounts,
          (SELECT count(*) FROM "kitchens")::int AS kitchens, (SELECT count(*) FROM "meals")::int AS meals,
          (SELECT count(*) FROM "orders")::int AS orders, (SELECT count(*) FROM "reviews")::int AS reviews,
          (SELECT count(*) FROM "reels")::int AS reels, (SELECT count(*) FROM "kitchen_stories")::int AS stories,
          (SELECT count(*) FROM "coupons")::int AS coupons, (SELECT count(*) FROM "home_banners")::int AS home_banners,
          (SELECT count(*) FROM "reel_campaigns")::int AS reel_campaigns, (SELECT count(*) FROM "subscriptions")::int AS subscriptions,
          (SELECT count(*) FROM "payouts")::int AS payouts, (SELECT count(*) FROM "customer_wallet_withdrawals")::int AS withdrawals,
          (SELECT count(*) FROM "web_user_preregistration")::int AS waitlist_users, (SELECT count(*) FROM "web_kitchen_preregistration")::int AS waitlist_kitchens,
          (SELECT count(*) FROM "admin_audit_logs")::int AS audit_logs, (SELECT count(*) FROM "faq_items")::int AS faqs,
          (SELECT count(*) FROM "app_configs")::int AS app_configs`,
      this.prisma.$queryRaw<any[]>`
        SELECT count(*)::int AS applied, count(*) FILTER (WHERE "finished_at" IS NULL)::int AS unfinished,
               (SELECT "migration_name" FROM "_prisma_migrations" ORDER BY "started_at" DESC LIMIT 1) AS latest
        FROM "_prisma_migrations"`,
    ]);
    const mem = process.memoryUsage();
    return {
      status: 'ok',
      time: new Date().toISOString(),
      node: { version: process.version, env: process.env.NODE_ENV ?? 'development', uptimeSeconds: Math.round(process.uptime()), pid: process.pid },
      memoryMb: { rss: Math.round(mem.rss / 1048576), heapUsed: Math.round(mem.heapUsed / 1048576) },
      database: { reachable: true, latencyMs: dbLatencyMs, migrations: { applied: migrations[0].applied, unfinished: migrations[0].unfinished, latest: migrations[0].latest } },
      rowCounts: counts[0],
      background: {
        cronJobs: [],
        note: 'No scheduler (@Cron) exists. Ad spend, subscription billing and premium renewal settle lazily on read; the only timers are an order-cleanup sweep (setInterval) and the app-config refresh (60s).',
      },
      features: { paymentsEnabled: paymentsEnabled(), redisEnabled: (process.env.REDIS_ENABLED ?? '').toLowerCase() === 'true' },
    };
  }
}

@AdminOnly('Content · System', 'platform')
@Controller('admin/content/system')
export class AdminSystemController {
  constructor(private readonly svc: AdminSystemService) {}
  @Get() @ApiOperation({ summary: 'Health snapshot: DB latency, row counts, migrations, uptime. Never exposes secrets' })
  snapshot() { return this.svc.snapshot(); }
}
