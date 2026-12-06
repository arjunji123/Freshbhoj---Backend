import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { PRICING } from '../../../common/utils/pricing';
import { TIP_CHIPS, getCheckoutLimit } from '../../../common/utils/checkout-config';
import { paymentsEnabled } from '../../../common/utils/payments';
import { SupportService } from '../support/support.service';
import { CatalogService } from '../../discovery/catalog/catalog.service';
import { CuisinesService } from '../../discovery/catalog/cuisines.service';
import { PremiumService } from '../../kitchen/portal/premium/premium.service';
import { getPlatformCommissionPercent } from '../../../common/utils/commission';
import { MONTHLY_CYCLE_WEEKS, PRICE_PER_MEAL_RS } from '../../kitchen/portal/subscriptions/kitchen-subscriptions.service';
import {
  CUSTOMER_ONBOARDING_SLIDES,
  FOOD_TYPE_OPTIONS,
  KITCHEN_SORT_OPTIONS,
  MEAL_SLOT_OPTIONS,
  MEAL_SORT_OPTIONS,
  PARTNER_ONBOARDING_SLIDES,
} from './config.constants';

/** Everything the apps and website used to hard-code, served from one place. All values are what the backend actually applies. */
@Injectable()
export class PublicConfigService {
  private readonly logger = new Logger(PublicConfigService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly support: SupportService,
    private readonly catalog: CatalogService,
    private readonly cuisines: CuisinesService,
    private readonly premium: PremiumService,
  ) {}

  getSupport() {
    return this.support.getContactChannels();
  }

  getPricing() {
    const enabled = paymentsEnabled();
    return {
      currency: 'INR',
      deliveryFeeRs: PRICING.DELIVERY_FEE,
      freeDeliveryAboveRs: PRICING.FREE_DELIVERY_ABOVE,
      taxRatePercent: Math.round(PRICING.TAX_RATE * 10000) / 100,
      minOrderValueRs: PRICING.MIN_ORDER_VALUE,
      coins: {
        minOrderValueRs: PRICING.COINS_MIN_ORDER_VALUE,
        maxRedeemablePerOrder: PRICING.MAX_REDEEMABLE_COINS,
        coinValueRs: 1,
      },
      /** Percent of delivered-order revenue FreshBhoj keeps from a kitchen partner (what payouts actually deduct). */
      partnerCommissionPercent: getPlatformCommissionPercent(),
      /** Optional tip at checkout: quick chips (<= max) and the owner-configured max. Custom amounts up to `maxRs`. */
      tip: { maxRs: getCheckoutLimit('tipMaxRs'), chips: TIP_CHIPS.filter((c) => c <= getCheckoutLimit('tipMaxRs')) },
      scheduling: { maxDaysAhead: getCheckoutLimit('scheduleMaxDays'), bufferMins: getCheckoutLimit('scheduleBufferMins') },
      paymentsEnabled: enabled,
      paymentMethods: [
        { value: 'COD', label: 'Cash on delivery', available: true },
        { value: 'UPI', label: 'UPI', available: enabled },
        { value: 'CARD', label: 'Card', available: enabled },
        { value: 'WALLET', label: 'FreshBhoj wallet', available: enabled },
      ],
    };
  }

  getFilters() {
    return {
      goalTags: this.catalog.getGoalTags(),
      foodTypes: FOOD_TYPE_OPTIONS,
      slots: MEAL_SLOT_OPTIONS,
      mealSortOptions: MEAL_SORT_OPTIONS,
      kitchenSortOptions: KITCHEN_SORT_OPTIONS,
    };
  }

  getOnboardingSlides() {
    return { customer: CUSTOMER_ONBOARDING_SLIDES, partner: PARTNER_ONBOARDING_SLIDES };
  }

  getPlans() {
    const enabled = paymentsEnabled();
    return {
      partnerPremium: {
        purchasable: enabled,
        tiers: this.premium.listTiers(),
      },
      customerSubscription: {
        billingCycles: [
          { value: 'WEEKLY', label: 'Weekly', weeks: 1 },
          { value: 'MONTHLY', label: 'Monthly', weeks: MONTHLY_CYCLE_WEEKS },
        ],
        mealsPerDayOptions: [1, 2, 3],
        deliveryDays: ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'],
        /** Flat per-meal rate used when a kitchen has not authored its own plan. Use POST /customer/subscriptions/quote for exact prices. */
        defaultPricePerMealRs: PRICE_PER_MEAL_RS,
      },
    };
  }

  /** Active serviceable areas grouped by city. */
  async getCities() {
    const areas = await this.catalog.getServiceableAreas({} as any);
    const byCity = new Map<string, { city: string; state: string; areas: { locality: string; pincode: string }[] }>();
    for (const a of areas) {
      const entry = byCity.get(a.city) ?? { city: a.city, state: a.state, areas: [] };
      entry.areas.push({ locality: a.locality, pincode: a.pincode });
      byCity.set(a.city, entry);
    }
    return Array.from(byCity.values());
  }

  /** One round trip for app start-up / website footer. Each block degrades independently. */
  async getAll() {
    const safe = async <T>(label: string, fn: () => Promise<T> | T, fallback: T): Promise<T> => {
      try {
        return await fn();
      } catch (e: any) {
        this.logger.error(`config block "${label}" failed: ${e?.message}`);
        return fallback;
      }
    };
    const [faqs, categories, cuisines, cities] = await Promise.all([
      safe('faqs', () => this.support.getFaqs({} as any), []),
      safe('categories', () => this.catalog.getCategories(), []),
      safe('cuisines', () => this.cuisines.findAll(), []),
      safe('cities', () => this.getCities(), []),
    ]);
    return {
      support: this.getSupport(),
      pricing: this.getPricing(),
      filters: this.getFilters(),
      onboardingSlides: this.getOnboardingSlides(),
      plans: this.getPlans(),
      categories,
      cuisines,
      cities,
      faqs,
    };
  }
}
