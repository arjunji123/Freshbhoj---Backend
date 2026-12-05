import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DayOfWeek, FoodType, MealSlot } from '@prisma/client';
import { PrismaService } from '../../../../../prisma/prisma.service';
import { RateLimitService } from '../../../../../redis/rate-limit.service';
import { PRICING } from '../../../../../common/utils/pricing';
import { KitchenAiDraftDto } from './ai-draft.dto';
import { CuisineTemplate, DishTemplate, pickTemplate } from './ai-draft.templates';

const DRAFTS_PER_HOUR = 10;
/** Must stay under the serverless function limit (vercel.json maxDuration) so a slow AI never becomes a gateway timeout. */
const GEMINI_TIMEOUT_MS = Number(process.env.GEMINI_DRAFT_TIMEOUT_MS) || 22_000;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const FOOD_TYPES = Object.values(FoodType) as string[];
const SLOTS = Object.values(MealSlot) as string[];
const DAYS: DayOfWeek[] = [
  DayOfWeek.MONDAY, DayOfWeek.TUESDAY, DayOfWeek.WEDNESDAY, DayOfWeek.THURSDAY,
  DayOfWeek.FRIDAY, DayOfWeek.SATURDAY, DayOfWeek.SUNDAY,
];

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    tagline: { type: 'STRING' },
    description: { type: 'STRING' },
    cuisineSlugs: { type: 'ARRAY', items: { type: 'STRING' } },
    specialities: { type: 'ARRAY', items: { type: 'STRING' } },
    prepTimeMins: { type: 'NUMBER' },
    opensAt: { type: 'STRING' },
    closesAt: { type: 'STRING' },
    lunchStart: { type: 'STRING' },
    lunchEnd: { type: 'STRING' },
    dinnerStart: { type: 'STRING' },
    dinnerEnd: { type: 'STRING' },
    minimumOrderRs: { type: 'NUMBER' },
    deliveryRadiusKm: { type: 'NUMBER' },
    dishes: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          name: { type: 'STRING' },
          description: { type: 'STRING' },
          foodType: { type: 'STRING' },
          categorySlug: { type: 'STRING' },
          cuisineSlug: { type: 'STRING' },
          slots: { type: 'ARRAY', items: { type: 'STRING' } },
          prepTimeMins: { type: 'NUMBER' },
          minRs: { type: 'NUMBER' },
          maxRs: { type: 'NUMBER' },
          isJainAvailable: { type: 'BOOLEAN' },
        },
        required: ['name', 'description', 'foodType', 'slots', 'minRs', 'maxRs'],
      },
    },
  },
  required: ['tagline', 'description', 'specialities', 'dishes'],
};

export interface AiDraftMeal {
  /** Valid body for POST /partner/menu except the fields listed in `menuNeedsBeforeSave`. */
  meal: {
    name: string;
    description: string;
    images: string[];
    price: number;
    foodType: FoodType;
    isJainAvailable?: boolean;
    categorySlug?: string;
    cuisineSlug?: string;
    slots: MealSlot[];
    prepTimeMins: number;
    isAvailable: boolean;
  };
  priceRange: { minRs: number; maxRs: number };
}

@Injectable()
export class KitchenAiDraftService {
  private readonly logger = new Logger(KitchenAiDraftService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly rateLimit: RateLimitService,
  ) {}

  /** Never saves anything and never throws a 5xx: AI trouble degrades to the template draft. */
  async generate(accountId: string, dto: KitchenAiDraftDto) {
    // Per-kitchen cap. A DB hiccup in the limiter must not take the feature down.
    try {
      await this.rateLimit.consumeOrThrow(
        `aidraft:${accountId}`,
        DRAFTS_PER_HOUR,
        3600,
        `You can generate up to ${DRAFTS_PER_HOUR} AI drafts per hour. Please try again later.`,
      );
    } catch (e: any) {
      if (e?.getStatus?.() === 429) throw e;
      this.logger.warn(`ai-draft limiter unavailable: ${e?.message}`);
    }

    const includeMenu = dto.includeMenu !== false;
    const language = dto.language ?? 'en';
    const catalog = await this.loadCatalog();
    const template = pickTemplate(`${dto.cuisine ?? ''} ${dto.notes ?? ''} ${dto.kitchenType ?? ''}`);

    let source: 'AI' | 'TEMPLATE' = 'TEMPLATE';
    let notice: string | null = null;
    let raw: any = null;

    const apiKey = this.config.get<string>('gemini.apiKey');
    if (!apiKey) {
      notice = 'AI is not configured right now, so this is a generic starter draft. Please edit it before saving.';
    } else {
      try {
        raw = await this.callGemini(apiKey, dto, language, catalog, includeMenu);
        source = 'AI';
      } catch (e: any) {
        this.logger.warn(`Gemini draft failed, using template: ${e?.message}`);
        notice = 'AI is busy right now, so this is a generic starter draft. Please edit it before saving.';
      }
    }

    return this.assemble(raw, template, dto, catalog, includeMenu, source, notice);
  }

  // ───────────────────────────── Gemini ─────────────────────────────

  private async callGemini(
    apiKey: string,
    dto: KitchenAiDraftDto,
    language: string,
    catalog: Catalog,
    includeMenu: boolean,
  ): Promise<any> {
    const model = this.config.get<string>('gemini.model', 'gemini-2.0-flash');
    const langLine =
      language === 'hi'
        ? 'Write all free text in simple Hindi (Devanagari).'
        : language === 'hinglish'
          ? 'Write all free text in simple Hinglish (Hindi in Roman script).'
          : 'Write all free text in simple, warm English.';

    const prompt = [
      'You help a home/cloud kitchen in India fill in its profile on a food-delivery app. Draft the content below.',
      langLine,
      'HARD RULES: never invent or include an FSSAI/licence number, phone number, address, email, website, rating, review count,',
      'award, "years in business", or any claim that is not in the hints. Do not say the kitchen is "rated" or "best". Keep it modest and true to the hints.',
      'Prices are only suggested ranges in rupees for one serving. Dish names must be real, common Indian dishes that fit the cuisine hint.',
      `tagline: max 80 characters. description: 2-3 sentences, max 450 characters. specialities: 3-6 short tags. opensAt/closesAt/lunchStart/lunchEnd/dinnerStart/dinnerEnd: HH:mm 24h.`,
      `prepTimeMins 10-90. minimumOrderRs ${PRICING.MIN_ORDER_VALUE}-400. deliveryRadiusKm 1-10.`,
      `foodType must be one of: ${FOOD_TYPES.join(', ')}. slots from: ${SLOTS.join(', ')}.`,
      catalog.cuisines.length ? `cuisineSlugs / dish cuisineSlug only from: ${catalog.cuisines.join(', ')}` : 'Leave cuisineSlugs empty.',
      catalog.categories.length ? `dish categorySlug only from: ${catalog.categories.map((c) => c.slug).join(', ')}` : 'Leave categorySlug empty.',
      includeMenu ? 'Return 8 starter dishes in "dishes", at least half vegetarian unless the hints say otherwise.' : 'Return an empty "dishes" array.',
      '',
      `Kitchen name: ${dto.kitchenName}`,
      dto.cuisine ? `Cuisine / style: ${dto.cuisine}` : '',
      dto.kitchenType ? `Kitchen type: ${dto.kitchenType}` : '',
      dto.city || dto.area ? `Location (for tone only, do not write an address): ${[dto.area, dto.city].filter(Boolean).join(', ')}` : '',
      dto.notes ? `Extra notes from the kitchen: ${dto.notes}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const startedAt = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), GEMINI_TIMEOUT_MS);
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: 'application/json', responseSchema: RESPONSE_SCHEMA, temperature: 0.5 },
          }),
        },
      );
      this.logger.log(`Gemini draft responded ${response.status} in ${Date.now() - startedAt}ms`);
      if (!response.ok) throw new Error(`Gemini ${response.status}`);
      const payload: any = await response.json();
      const text = payload?.candidates?.[0]?.content?.parts?.find((p: any) => typeof p?.text === 'string')?.text;
      if (!text) throw new Error('Gemini returned no text');
      return JSON.parse(text);
    } finally {
      clearTimeout(timer);
    }
  }

  // ───────────────────────────── Assemble + sanitise ─────────────────────────────

  private assemble(
    raw: any,
    template: CuisineTemplate,
    dto: KitchenAiDraftDto,
    catalog: Catalog,
    includeMenu: boolean,
    source: 'AI' | 'TEMPLATE',
    notice: string | null,
  ) {
    const name = dto.kitchenName.trim();
    const place = [dto.area, dto.city].map((s) => s?.trim()).filter(Boolean).join(', ');
    const style = dto.cuisine?.trim() || template.style;

    const fallbackTagline = clip(`Fresh ${style}, cooked daily`, 120);
    const fallbackDescription = clip(
      `${name} cooks ${style}${place ? ` for customers around ${place}` : ''}. ` +
        'Every order is prepared fresh with simple, honest ingredients and packed with care.',
      1000,
    );

    const tagline = cleanText(raw?.tagline, 120) || fallbackTagline;
    const description = cleanText(raw?.description, 1000) || fallbackDescription;

    const slugsFrom = (list: unknown[]) =>
      uniq(list.map((s) => String(s).toLowerCase().trim()).filter((s) => catalog.cuisines.includes(s)));
    const aiSlugs = slugsFrom(Array.isArray(raw?.cuisineSlugs) ? raw.cuisineSlugs : []);
    // Template slugs only fill in when the AI gave none (or AI was unavailable).
    const cuisineSlugs = (aiSlugs.length ? aiSlugs : slugsFrom(template.cuisineSlugs)).slice(0, 3);

    const specialities = uniq(
      (Array.isArray(raw?.specialities) && raw.specialities.length ? raw.specialities : template.specialities)
        .map((s: unknown) => cleanText(s, 40))
        .filter(Boolean),
    ).slice(0, 6);

    const opensAt = hhmm(raw?.opensAt) ?? '08:00';
    let closesAt = hhmm(raw?.closesAt) ?? '22:30';
    if (closesAt <= opensAt) closesAt = '22:30';

    const lunchStart = hhmm(raw?.lunchStart) ?? '11:00';
    const lunchEnd = hhmm(raw?.lunchEnd) ?? '15:00';
    const dinnerStart = hhmm(raw?.dinnerStart) ?? '18:30';
    const dinnerEnd = hhmm(raw?.dinnerEnd) ?? closesAt;
    const twoSessions = lunchStart < lunchEnd && lunchEnd < dinnerStart && dinnerStart < dinnerEnd;

    const operatingHours = DAYS.map((dayOfWeek) =>
      twoSessions
        ? { dayOfWeek, isClosed: false, session1Start: lunchStart, session1End: lunchEnd, session2Start: dinnerStart, session2End: dinnerEnd }
        : { dayOfWeek, isClosed: false, session1Start: opensAt, session1End: closesAt },
    );

    const prepTimeMins = clamp(Math.round(Number(raw?.prepTimeMins)), 10, 90, template.prepTimeMins);

    const result: Record<string, unknown> = {
      source,
      notice,
      /** Send as-is to PATCH /partner/kitchen (UpdateKitchenProfileDto). */
      profile: { tagline, description, cuisineSlugs, specialities, prepTimeMins, opensAt, closesAt },
      /** Each item is a valid body for PUT /partner/operating-hours/:dayOfWeek (omit dayOfWeek from the body). */
      operatingHours,
      /** Informational, no save endpoint takes these directly. */
      suggestions: {
        minimumOrderRs: clamp(Math.round(Number(raw?.minimumOrderRs)), PRICING.MIN_ORDER_VALUE, 400, 149),
        deliveryRadiusKm: clamp(Number(raw?.deliveryRadiusKm), 1, 10, 4),
        platformMinimumOrderRs: PRICING.MIN_ORDER_VALUE,
      },
      menu: includeMenu ? this.buildMenu(raw?.dishes, template, catalog) : [],
      menuNeedsBeforeSave: ['images', 'calories', 'proteinG'],
      disclaimer:
        'AI-assisted draft. Nothing is saved until you review, edit and save it. Prices are suggestions only. ' +
        'We never generate FSSAI numbers, addresses, phone numbers or ratings.',
    };
    return result;
  }

  private buildMenu(rawDishes: unknown, template: CuisineTemplate, catalog: Catalog): AiDraftMeal[] {
    const out: AiDraftMeal[] = [];
    const seen = new Set<string>();

    const push = (d: {
      name: unknown; description: unknown; foodType: unknown; slots: unknown; categorySlug?: unknown; cuisineSlug?: unknown;
      prepTimeMins?: unknown; minRs: unknown; maxRs: unknown; isJainAvailable?: unknown;
    }) => {
      const name = cleanText(d.name, 80);
      if (!name || name.length < 3 || seen.has(name.toLowerCase())) return;
      const foodType = FOOD_TYPES.includes(String(d.foodType)) ? (d.foodType as FoodType) : FoodType.VEG;
      let minRs = Math.round(Number(d.minRs));
      let maxRs = Math.round(Number(d.maxRs));
      if (!(minRs > 0 && maxRs > 0)) return;
      if (minRs > maxRs) [minRs, maxRs] = [maxRs, minRs];
      minRs = Math.min(minRs, 2000);
      maxRs = Math.min(maxRs, 3000);
      const slots = uniq((Array.isArray(d.slots) ? d.slots : []).map(String).filter((s) => SLOTS.includes(s))) as MealSlot[];
      if (!slots.length) slots.push(MealSlot.LUNCH);
      const primary = slots[0];
      const cat = catalog.categories.find((c) => c.slug === String(d.categorySlug ?? '').toLowerCase())
        ?? catalog.categories.find((c) => c.slot === primary);
      const cuisine = catalog.cuisines.includes(String(d.cuisineSlug ?? '').toLowerCase())
        ? String(d.cuisineSlug).toLowerCase()
        : template.cuisineSlugs.find((s) => catalog.cuisines.includes(s));
      seen.add(name.toLowerCase());
      out.push({
        meal: {
          name,
          description: cleanText(d.description, 500) || `${name}, freshly prepared.`,
          images: [],
          price: Math.max(5, Math.round((minRs + maxRs) / 2 / 5) * 5),
          foodType,
          ...((foodType === FoodType.VEG || foodType === FoodType.VEGAN) && d.isJainAvailable === true && { isJainAvailable: true }),
          ...(cat && { categorySlug: cat.slug }),
          ...(cuisine && { cuisineSlug: cuisine }),
          slots,
          prepTimeMins: clamp(Math.round(Number(d.prepTimeMins)), 5, 180, template.prepTimeMins),
          isAvailable: false,
        },
        priceRange: { minRs, maxRs },
      });
    };

    if (Array.isArray(rawDishes)) rawDishes.slice(0, 12).forEach((d) => d && typeof d === 'object' && push(d as any));
    for (const t of template.dishes) {
      if (out.length >= 8) break;
      push(this.fromTemplate(t));
    }
    return out.slice(0, 8);
  }

  private fromTemplate(t: DishTemplate) {
    return { name: t.name, description: t.description, foodType: t.foodType, slots: t.slots, minRs: t.minRs, maxRs: t.maxRs, prepTimeMins: t.prepTimeMins, isJainAvailable: t.jain };
  }

  private async loadCatalog(): Promise<Catalog> {
    try {
      const [categories, cuisines] = await Promise.all([
        this.prisma.mealCategory.findMany({ where: { isActive: true }, select: { slug: true, slot: true }, orderBy: { sortOrder: 'asc' } }),
        this.prisma.cuisine.findMany({ where: { isActive: true }, select: { slug: true }, orderBy: { sortOrder: 'asc' } }),
      ]);
      return { categories, cuisines: cuisines.map((c) => c.slug) };
    } catch (e: any) {
      this.logger.warn(`catalog lookup failed: ${e?.message}`);
      return { categories: [], cuisines: [] };
    }
  }
}

interface Catalog {
  categories: { slug: string; slot: MealSlot | null }[];
  cuisines: string[];
}

function uniq<T>(arr: T[]): T[] {
  return Array.from(new Set(arr));
}
function clip(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
}
function clamp(n: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : fallback;
}
function hhmm(v: unknown): string | null {
  return typeof v === 'string' && HHMM.test(v.trim()) ? v.trim() : null;
}

/**
 * Cleans AI text: drops anything that looks like a phone/FSSAI number, URL or email, and any
 * sentence making ratings/awards claims. Returns '' when nothing safe is left.
 */
function cleanText(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  const sentences = v
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[.!?])\s+/)
    .filter(
      (s) =>
        !/\d[\d\s-]{7,}\d/.test(s) &&
        !/https?:\/\/|www\.|@\w+\.\w+/i.test(s) &&
        !/\b(fssai|licen[cs]e no|rated|rating|stars?|award|award-winning|best in|#1|no\.? ?1)\b/i.test(s),
    );
  const out = sentences.join(' ').trim();
  return out.length > max ? clip(out, max) : out;
}
