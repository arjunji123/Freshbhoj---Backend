import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { PRICING, PRICING_DEFAULTS, PricingConfig } from '../../../common/utils/pricing';
import { setRuntimeOverrides } from '../../../common/utils/runtime-config';

export interface ConfigField {
  key: string;
  group: 'pricing' | 'support';
  label: string;
  type: 'int' | 'number' | 'string';
  min?: number;
  max?: number;
  maxLength?: number;
  pattern?: RegExp;
  patternHint?: string;
  /** Map to the live PRICING object (stored value is converted by `toPricing`). */
  pricing?: { prop: keyof PricingConfig; toPricing: (v: number) => number; fromPricing: (v: number) => number };
}

import { CHECKOUT_LIMITS } from '../../../common/utils/checkout-config';
import { COMMISSION_CONFIG_KEY, COMMISSION_MAX, COMMISSION_MIN, DEFAULT_COMMISSION_PERCENT } from '../../../common/utils/commission';

const id = (v: number) => v;
export const CONFIG_FIELDS: ConfigField[] = [
  { key: 'pricing.deliveryFeeRs', group: 'pricing', label: 'Delivery fee (Rs)', type: 'int', min: 0, max: 500, pricing: { prop: 'DELIVERY_FEE', toPricing: id, fromPricing: id } },
  { key: 'pricing.freeDeliveryAboveRs', group: 'pricing', label: 'Free delivery above (Rs)', type: 'int', min: 0, max: 10000, pricing: { prop: 'FREE_DELIVERY_ABOVE', toPricing: id, fromPricing: id } },
  { key: 'pricing.taxRatePercent', group: 'pricing', label: 'GST rate (%)', type: 'number', min: 0, max: 28, pricing: { prop: 'TAX_RATE', toPricing: (v) => v / 100, fromPricing: (v) => Math.round(v * 10000) / 100 } },
  { key: 'pricing.minOrderValueRs', group: 'pricing', label: 'Minimum order value (Rs)', type: 'int', min: 0, max: 5000, pricing: { prop: 'MIN_ORDER_VALUE', toPricing: id, fromPricing: id } },
  { key: 'pricing.coinsMinOrderValueRs', group: 'pricing', label: 'Min items subtotal to redeem coins (Rs)', type: 'int', min: 0, max: 20000, pricing: { prop: 'COINS_MIN_ORDER_VALUE', toPricing: id, fromPricing: id } },
  { key: 'pricing.maxRedeemableCoinsPerOrder', group: 'pricing', label: 'Max coins per order', type: 'int', min: 0, max: 5000, pricing: { prop: 'MAX_REDEEMABLE_COINS', toPricing: id, fromPricing: id } },
  { key: COMMISSION_CONFIG_KEY, group: 'pricing', label: 'Platform commission (%)', type: 'number', min: COMMISSION_MIN, max: COMMISSION_MAX },
  ...Object.values(CHECKOUT_LIMITS).map((d): ConfigField => ({ key: d.key, group: 'pricing', label: d.label, type: 'int', min: d.min, max: d.max })),
  { key: 'support.whatsapp', group: 'support', label: 'Support WhatsApp number', type: 'string', maxLength: 20, pattern: /^\+?\d{8,15}$/, patternHint: 'digits with optional leading +, 8-15 digits' },
  { key: 'support.phone', group: 'support', label: 'Support phone', type: 'string', maxLength: 20, pattern: /^\+?\d{8,15}$/, patternHint: 'digits with optional leading +, 8-15 digits' },
  { key: 'support.email', group: 'support', label: 'Support email', type: 'string', maxLength: 120, pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/, patternHint: 'a valid email address' },
  { key: 'support.hours', group: 'support', label: 'Support hours text', type: 'string', maxLength: 120 },
];

/**
 * Owner-editable runtime config backed by the `app_configs` table. Loads on boot, refreshes every
 * minute (so several API instances converge) and immediately after an admin write. Pricing keys are
 * applied onto the live PRICING object, so order placement, cart quotes and `/config/pricing` agree.
 */
@Injectable()
export class AppConfigService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(AppConfigService.name);
  private timer?: NodeJS.Timeout;

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    await this.refresh();
    this.timer = setInterval(() => void this.refresh(), 60_000);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  async refresh() {
    try {
      const rows = await this.prisma.appConfig.findMany();
      this.apply(Object.fromEntries(rows.map((r) => [r.key, r.value])));
    } catch (e: any) {
      this.logger.error(`app config refresh failed (keeping previous values): ${e?.message}`);
    }
  }

  /** Overrides = stored rows; anything absent reverts to the built-in default. */
  apply(values: Record<string, unknown>) {
    const known: Record<string, unknown> = {};
    for (const f of CONFIG_FIELDS) if (f.key in values) known[f.key] = values[f.key];
    setRuntimeOverrides(known);
    for (const f of CONFIG_FIELDS) {
      if (!f.pricing) continue;
      const stored = known[f.key];
      PRICING[f.pricing.prop] = typeof stored === 'number' ? f.pricing.toPricing(stored) : PRICING_DEFAULTS[f.pricing.prop];
    }
  }

  defaultFor(f: ConfigField): unknown {
    if (f.pricing) return f.pricing.fromPricing(PRICING_DEFAULTS[f.pricing.prop]);
    if (f.key === COMMISSION_CONFIG_KEY) return DEFAULT_COMMISSION_PERCENT;
    const lim = Object.values(CHECKOUT_LIMITS).find((d) => d.key === f.key);
    if (lim) return lim.def;
    return null; // support.*: default is env / built-in text, resolved by SupportService
  }
}
