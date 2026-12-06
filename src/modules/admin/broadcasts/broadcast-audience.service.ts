import { Injectable } from '@nestjs/common';
import { KitchenAccountStatus, OrderStatus, Prisma, SubscriptionStatus } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { demoKitchenWhere, isDemoVisible } from '../../../common/utils/demo';
import { AdminBadRequest } from '../common';
import { AudienceFields } from './broadcasts.dto';

export interface CustomerSegment {
  type: 'ALL' | 'CITY' | 'ORDERED_RECENT' | 'NEVER_ORDERED' | 'SUBSCRIBERS';
  city?: string;
  days?: number;
}
export interface KitchenSegment {
  type: 'ALL' | 'STATUS';
  status?: string;
  city?: string;
}
export interface BroadcastSegment {
  customers?: CustomerSegment;
  kitchens?: KitchenSegment;
}

export const DEFAULT_RECENT_DAYS = 30;
/** Audiences larger than this need the 2-step confirm. */
export const CONFIRM_THRESHOLD = 100;

/** An order that actually reached a kitchen: PENDING_PAYMENT never completed checkout. */
const REAL_ORDER: Prisma.OrderWhereInput = { status: { not: OrderStatus.PENDING_PAYMENT } };

/**
 * Turns the flat admin form into a validated segment, and a segment into recipient ids.
 *
 * Demo data: curated demo kitchens (and the orders / plans / accounts tied to them) are invisible to
 * customer-facing queries unless SHOW_DEMO_DATA=true, so they neither make a customer "an order-er" nor
 * receive kitchen broadcasts while the flag is off.
 */
@Injectable()
export class BroadcastAudienceService {
  constructor(private readonly prisma: PrismaService) {}

  /** Validates the combination of fields and normalises it. Throws 400 with a field-specific message. */
  normalize(f: AudienceFields): BroadcastSegment {
    const seg: BroadcastSegment = {};
    const wantsCustomers = f.audience === 'CUSTOMERS' || f.audience === 'BOTH';
    const wantsKitchens = f.audience === 'KITCHENS' || f.audience === 'BOTH';

    if (wantsCustomers) {
      const type = f.customerSegment ?? 'ALL';
      if (type === 'CITY') {
        if (!f.customerCity?.trim()) throw AdminBadRequest.invalidField('customerCity', 'required for customerSegment CITY');
      } else if (f.customerCity) throw AdminBadRequest.invalidField('customerCity', 'only valid with customerSegment CITY');
      if (type === 'ORDERED_RECENT') {
        /* days defaults */
      } else if (f.customerDays !== undefined) throw AdminBadRequest.invalidField('customerDays', 'only valid with customerSegment ORDERED_RECENT');
      seg.customers = {
        type,
        ...(type === 'CITY' && { city: f.customerCity!.trim() }),
        ...(type === 'ORDERED_RECENT' && { days: f.customerDays ?? DEFAULT_RECENT_DAYS }),
      };
    } else if (f.customerSegment || f.customerCity || f.customerDays !== undefined) {
      throw AdminBadRequest.invalidField('customerSegment', 'customer filters need audience CUSTOMERS or BOTH');
    }

    if (wantsKitchens) {
      const type = f.kitchenSegment ?? 'ALL';
      if (type === 'STATUS') {
        if (!f.kitchenStatus) throw AdminBadRequest.invalidField('kitchenStatus', 'required for kitchenSegment STATUS');
      } else if (f.kitchenStatus) throw AdminBadRequest.invalidField('kitchenStatus', 'only valid with kitchenSegment STATUS');
      seg.kitchens = {
        type,
        ...(type === 'STATUS' && { status: f.kitchenStatus }),
        ...(f.kitchenCity?.trim() && { city: f.kitchenCity.trim() }),
      };
    } else if (f.kitchenSegment || f.kitchenStatus || f.kitchenCity) {
      throw AdminBadRequest.invalidField('kitchenSegment', 'kitchen filters need audience KITCHENS or BOTH');
    }
    return seg;
  }

  customerWhere(seg: CustomerSegment, now = new Date()): Prisma.UserWhereInput {
    const base: Prisma.UserWhereInput = { role: 'USER', status: 'ACTIVE' };
    const orderKitchen = { kitchen: demoKitchenWhere() };
    switch (seg.type) {
      case 'CITY':
        return { ...base, city: { equals: seg.city, mode: 'insensitive' } };
      case 'ORDERED_RECENT': {
        const since = new Date(now.getTime() - (seg.days ?? DEFAULT_RECENT_DAYS) * 86_400_000);
        return { ...base, orders: { some: { ...REAL_ORDER, ...orderKitchen, createdAt: { gte: since } } } };
      }
      case 'NEVER_ORDERED':
        return { ...base, orders: { none: { ...REAL_ORDER, ...orderKitchen } } };
      case 'SUBSCRIBERS':
        return {
          ...base,
          subscriptions: { some: { status: { in: [SubscriptionStatus.ACTIVE, SubscriptionStatus.PAUSED] }, kitchen: demoKitchenWhere() } },
        };
      default:
        return base;
    }
  }

  kitchenWhere(seg: KitchenSegment): Prisma.KitchenAccountWhereInput {
    const status = seg.type === 'STATUS' ? (seg.status as KitchenAccountStatus) : KitchenAccountStatus.ACTIVE;
    const kitchenFilter: Prisma.KitchenWhereInput = {
      ...(seg.city && { city: { equals: seg.city, mode: 'insensitive' } }),
      ...(isDemoVisible() ? {} : { isDemo: false }),
    };
    const needsKitchen = Boolean(seg.city);
    return {
      status,
      ...(needsKitchen
        ? { kitchen: { is: kitchenFilter } }
        : isDemoVisible()
          ? {}
          : { OR: [{ kitchen: { is: null } }, { kitchen: { is: { isDemo: false } } }] }),
    };
  }

  async customerIds(seg: CustomerSegment): Promise<string[]> {
    const rows = await this.prisma.user.findMany({ where: this.customerWhere(seg), select: { id: true }, orderBy: { id: 'asc' } });
    return rows.map((r) => r.id);
  }

  async kitchenAccountIds(seg: KitchenSegment): Promise<string[]> {
    const rows = await this.prisma.kitchenAccount.findMany({ where: this.kitchenWhere(seg), select: { id: true }, orderBy: { id: 'asc' } });
    return rows.map((r) => r.id);
  }

  /** Live audience size + how many of them have a push-capable device. */
  async preview(seg: BroadcastSegment) {
    const [customers, customerDevices, kitchens, kitchenDevices] = await Promise.all([
      seg.customers ? this.prisma.user.count({ where: this.customerWhere(seg.customers) }) : 0,
      seg.customers ? this.prisma.deviceToken.count({ where: { user: { is: this.customerWhere(seg.customers) } } }) : 0,
      seg.kitchens ? this.prisma.kitchenAccount.count({ where: this.kitchenWhere(seg.kitchens) }) : 0,
      seg.kitchens ? this.prisma.deviceToken.count({ where: { account: { is: this.kitchenWhere(seg.kitchens) } } }) : 0,
    ]);
    return {
      customers: { count: customers, devices: customerDevices },
      kitchens: { count: kitchens, devices: kitchenDevices },
      total: customers + kitchens,
      confirmThreshold: CONFIRM_THRESHOLD,
      requiresConfirm: customers + kitchens > CONFIRM_THRESHOLD,
    };
  }
}
