import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { FoodType } from '@prisma/client';
import { PrismaService } from '../../../../prisma/prisma.service';
import { MEAL_DETAIL_SELECT, toMealDetail } from '../../../discovery/meals/meals.selectors';
import { BULK_AMOUNT_MAX, BULK_PERCENT_MAX, BULK_PERCENT_MIN, BulkMenuActionDto, UpdateMealDto, UpsertMealDto } from './dto/kitchen-menu.dto';
import { OnboardingService } from '../../onboarding/onboarding.service';

/**
 * The partner's own menu — full CRUD scoped to their kitchen.
 *
 * Every read and write is preceded by an ownership check, and publishing a
 * dish (`isAvailable: true`) is refused without calories and protein: the
 * platform's whole "nutrition transparency" trust promise collapses the moment
 * one kitchen is allowed to skip it.
 */
@Injectable()
export class KitchenMenuService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly onboardingService: OnboardingService,
  ) {}

  async list(accountId: string, includeUnavailable = true) {
    const kitchen = await this.requireKitchen(accountId);

    const meals = await this.prisma.meal.findMany({
      where: { kitchenId: kitchen.id, ...(includeUnavailable ? {} : { isAvailable: true }) },
      orderBy: [{ isAvailable: 'desc' }, { createdAt: 'desc' }],
      select: MEAL_DETAIL_SELECT,
    });

    const cuisineSlugs = await this.cuisineSlugsFor(meals.map((meal) => meal.id));
    return meals.map((meal) => ({ ...toMealDetail(meal), cuisineSlug: cuisineSlugs.get(meal.id) ?? null }));
  }

  async findOne(accountId: string, mealId: string) {
    await this.getOwnedMeal(accountId, mealId);
    const meal = await this.prisma.meal.findUniqueOrThrow({
      where: { id: mealId },
      select: MEAL_DETAIL_SELECT,
    });
    return this.withCuisine(toMealDetail(meal as any));
  }

  async create(accountId: string, dto: UpsertMealDto) {
    const kitchen = await this.requireKitchen(accountId);

    const wantsPublished = dto.isAvailable ?? false;
    if (wantsPublished) this.assertPublishable(dto.calories, dto.proteinG);
    if (dto.isJainAvailable) this.assertJainEligible(dto.foodType);
    if (dto.mrp !== undefined && dto.mrp < dto.price) {
      throw new BadRequestException('MRP cannot be lower than the selling price');
    }

    const [categoryId, cuisineId] = await Promise.all([
      this.resolveCategoryId(dto.categorySlug),
      this.resolveCuisineId(dto.cuisineSlug),
    ]);

    const meal = await this.prisma.meal.create({
      data: {
        kitchenId: kitchen.id,
        name: dto.name,
        slug: await this.buildUniqueSlug(kitchen.id, dto.name),
        description: dto.description,
        images: dto.images,
        price: dto.price,
        mrp: dto.mrp,
        foodType: dto.foodType,
        isJainAvailable: dto.isJainAvailable ?? false,
        categoryId,
        cuisineId,
        slots: dto.slots ?? [],
        goalTags: dto.goalTags ?? [],
        calories: dto.calories,
        proteinG: dto.proteinG,
        carbsG: dto.carbsG,
        fatG: dto.fatG,
        fiberG: dto.fiberG,
        servingSize: dto.servingSize,
        ingredients: dto.ingredients ?? [],
        allergens: dto.allergens ?? [],
        prepTimeMins: dto.prepTimeMins ?? 25,
        isAvailable: wantsPublished,
        ...(dto.customizationGroups?.length && {
          customizationGroups: {
            create: dto.customizationGroups.map((group, groupIndex) => ({
              name: group.name,
              isRequired: group.isRequired ?? false,
              minSelect: group.minSelect ?? 0,
              maxSelect: group.maxSelect ?? 1,
              sortOrder: groupIndex,
              options: {
                create: group.options.map((option, optionIndex) => ({
                  name: option.name,
                  priceDelta: option.priceDelta ?? 0,
                  isDefault: option.isDefault ?? false,
                  sortOrder: optionIndex,
                })),
              },
            })),
          },
        }),
      },
      select: MEAL_DETAIL_SELECT,
    });

    // First dish ever added moves the onboarding funnel forward.
    await this.onboardingService.markMenuStarted(accountId);

    return this.withCuisine(toMealDetail(meal as any));
  }

  async update(accountId: string, mealId: string, dto: UpdateMealDto) {
    const existing = await this.getOwnedMeal(accountId, mealId);

    const nextCalories = dto.calories ?? existing.calories ?? undefined;
    const nextProtein = dto.proteinG ?? existing.proteinG ?? undefined;
    if (dto.isAvailable === true) this.assertPublishable(nextCalories, nextProtein);
    if (dto.isJainAvailable === true) this.assertJainEligible(dto.foodType ?? existing.foodType);
    // Switching a Jain-flagged dish to egg/non-veg would leave it contradictory.
    if (dto.foodType !== undefined && dto.isJainAvailable === undefined && existing.isJainAvailable) {
      this.assertJainEligible(dto.foodType);
    }
    if (dto.mrp !== undefined || dto.price !== undefined) {
      const nextPrice = dto.price ?? existing.price;
      const nextMrp = dto.mrp ?? existing.mrp;
      if (nextMrp !== null && nextMrp !== undefined && nextMrp < nextPrice) {
        throw new BadRequestException('MRP cannot be lower than the selling price');
      }
    }

    const [categoryId, cuisineId] = await Promise.all([
      dto.categorySlug !== undefined ? this.resolveCategoryId(dto.categorySlug) : undefined,
      dto.cuisineSlug !== undefined ? this.resolveCuisineId(dto.cuisineSlug) : undefined,
    ]);

    const updated = await this.prisma.meal.update({
      where: { id: mealId },
      data: {
        ...(dto.customizationGroups !== undefined && {
          // Replace-all semantics: order items snapshot their chosen
          // customizations as JSON, so deleting old groups is safe.
          customizationGroups: {
            deleteMany: {},
            create: dto.customizationGroups.map((group, groupIndex) => ({
              name: group.name,
              isRequired: group.isRequired ?? false,
              minSelect: group.minSelect ?? 0,
              maxSelect: group.maxSelect ?? 1,
              sortOrder: groupIndex,
              options: {
                create: group.options.map((option, optionIndex) => ({
                  name: option.name,
                  priceDelta: option.priceDelta ?? 0,
                  isDefault: option.isDefault ?? false,
                  sortOrder: optionIndex,
                })),
              },
            })),
          },
        }),
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.description !== undefined && { description: dto.description }),
        ...(dto.images !== undefined && { images: dto.images }),
        ...(dto.price !== undefined && { price: dto.price }),
        ...(dto.mrp !== undefined && { mrp: dto.mrp }),
        ...(dto.foodType !== undefined && { foodType: dto.foodType }),
        ...(dto.isJainAvailable !== undefined && { isJainAvailable: dto.isJainAvailable }),
        ...(categoryId !== undefined && { categoryId }),
        ...(cuisineId !== undefined && { cuisineId }),
        ...(dto.slots !== undefined && { slots: dto.slots }),
        ...(dto.goalTags !== undefined && { goalTags: dto.goalTags }),
        ...(dto.calories !== undefined && { calories: dto.calories }),
        ...(dto.proteinG !== undefined && { proteinG: dto.proteinG }),
        ...(dto.carbsG !== undefined && { carbsG: dto.carbsG }),
        ...(dto.fatG !== undefined && { fatG: dto.fatG }),
        ...(dto.fiberG !== undefined && { fiberG: dto.fiberG }),
        ...(dto.servingSize !== undefined && { servingSize: dto.servingSize }),
        ...(dto.ingredients !== undefined && { ingredients: dto.ingredients }),
        ...(dto.allergens !== undefined && { allergens: dto.allergens }),
        ...(dto.prepTimeMins !== undefined && { prepTimeMins: dto.prepTimeMins }),
        ...(dto.isAvailable !== undefined && { isAvailable: dto.isAvailable }),
        ...(dto.isBestseller !== undefined && { isBestseller: dto.isBestseller }),
      },
      select: MEAL_DETAIL_SELECT,
    });

    return this.withCuisine(toMealDetail(updated as any));
  }

  async setAvailability(accountId: string, mealId: string, isAvailable: boolean) {
    const existing = await this.getOwnedMeal(accountId, mealId);
    if (isAvailable) this.assertPublishable(existing.calories ?? undefined, existing.proteinG ?? undefined);

    const updated = await this.prisma.meal.update({
      where: { id: mealId },
      data: { isAvailable },
      select: { id: true, isAvailable: true },
    });
    return updated;
  }

  /**
   * Atomic bulk edit. Ownership of EVERY id is verified up front (one foreign/unknown id fails the whole
   * request, no partial writes), then the change is applied in a single transaction.
   */
  async bulk(accountId: string, dto: BulkMenuActionDto) {
    const kitchen = await this.requireKitchen(accountId);
    const meals = await this.prisma.meal.findMany({
      where: { id: { in: dto.ids } },
      select: { id: true, name: true, kitchenId: true, price: true, mrp: true, isAvailable: true, calories: true, proteinG: true },
    });
    if (meals.length !== dto.ids.length) throw new NotFoundException('One or more dishes were not found');
    if (meals.some((m) => m.kitchenId !== kitchen.id)) throw new ForbiddenException('One or more dishes do not belong to your kitchen');
    const preview = dto.preview === true;

    if (dto.action === 'SET_AVAILABILITY') {
      if (dto.isAvailable) {
        const blocked = meals.filter((m) => m.calories == null || m.proteinG == null).map((m) => m.name);
        if (blocked.length) throw new BadRequestException(`Add calories and protein before making these available: ${blocked.slice(0, 5).join(', ')}${blocked.length > 5 ? '...' : ''}`);
      }
      const changing = meals.filter((m) => m.isAvailable !== dto.isAvailable);
      if (!preview && changing.length) {
        await this.prisma.meal.updateMany({ where: { id: { in: changing.map((m) => m.id) }, kitchenId: kitchen.id }, data: { isAvailable: dto.isAvailable } });
      }
      return { action: dto.action, preview, affected: changing.length, unchanged: meals.length - changing.length, items: meals.map((m) => ({ id: m.id, name: m.name, from: m.isAvailable, to: dto.isAvailable })) };
    }

    if (dto.action === 'CHANGE_PRICE') {
      const value = dto.priceValue as number;
      if (dto.priceMode === 'PERCENT' && (value < BULK_PERCENT_MIN || value > BULK_PERCENT_MAX)) {
        throw new BadRequestException(`Percent change must be between ${BULK_PERCENT_MIN}% and +${BULK_PERCENT_MAX}%`);
      }
      if (dto.priceMode === 'AMOUNT' && Math.abs(value) > BULK_AMOUNT_MAX) {
        throw new BadRequestException(`Amount change must be within ±₹${BULK_AMOUNT_MAX}`);
      }
      if (value === 0) throw new BadRequestException('Enter a change other than 0');
      const items = meals.map((m) => {
        const raw = dto.priceMode === 'PERCENT' ? m.price * (1 + value / 100) : m.price + value;
        const to = Math.round(raw);
        return { id: m.id, name: m.name, from: m.price, to, mrp: m.mrp, mrpRemoved: m.mrp != null && m.mrp < to };
      });
      const bad = items.filter((i) => i.to < 1 || i.to > 100000);
      if (bad.length) {
        throw new BadRequestException(`New price must stay between ₹1 and ₹100000 (check: ${bad.slice(0, 5).map((b) => b.name).join(', ')})`);
      }
      const changing = items.filter((i) => i.to !== i.from);
      if (!preview && changing.length) {
        await this.prisma.$transaction(
          changing.map((i) =>
            this.prisma.meal.update({ where: { id: i.id }, data: { price: i.to, ...(i.mrpRemoved && { mrp: null }) } }),
          ),
        );
      }
      return { action: dto.action, preview, affected: changing.length, unchanged: items.length - changing.length, items };
    }

    // DELETE
    if (!preview && dto.confirm !== true) throw new BadRequestException('Deleting dishes is permanent: send confirm: true');
    if (!preview) {
      try {
        await this.prisma.meal.deleteMany({ where: { id: { in: dto.ids }, kitchenId: kitchen.id } });
      } catch (e) {
        if ((e as { code?: string })?.code === 'P2003') {
          throw new ConflictException('Some of these dishes are used by an active subscription delivery. Pause them instead of deleting.');
        }
        throw e;
      }
    }
    return { action: dto.action, preview, affected: meals.length, unchanged: 0, items: meals.map((m) => ({ id: m.id, name: m.name })) };
  }

  async remove(accountId: string, mealId: string) {
    await this.getOwnedMeal(accountId, mealId);
    await this.prisma.meal.delete({ where: { id: mealId } });
    return { id: mealId };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // INTERNAL
  // ──────────────────────────────────────────────────────────────────────────

  /** The shared meal selector doesn't carry the cuisine; the edit form needs it to pre-select. */
  private async cuisineSlugsFor(mealIds: string[]): Promise<Map<string, string | null>> {
    if (!mealIds.length) return new Map();
    const rows = await this.prisma.meal.findMany({
      where: { id: { in: mealIds } },
      select: { id: true, cuisine: { select: { slug: true } } },
    });
    return new Map(rows.map((row) => [row.id, row.cuisine?.slug ?? null]));
  }

  private async withCuisine<T extends { id: string }>(detail: T): Promise<T & { cuisineSlug: string | null }> {
    const slugs = await this.cuisineSlugsFor([detail.id]);
    return { ...detail, cuisineSlug: slugs.get(detail.id) ?? null };
  }

  private assertPublishable(calories?: number | null, proteinG?: number | null) {
    if (calories === null || calories === undefined || proteinG === null || proteinG === undefined) {
      throw new BadRequestException(
        'Calories and protein must be set before this dish can be made available — nutrition transparency is the core FreshBhoj promise.',
      );
    }
  }

  private assertJainEligible(foodType?: FoodType) {
    if (foodType === FoodType.EGG || foodType === FoodType.NON_VEG) {
      throw new BadRequestException('Jain can only be offered for veg/vegan dishes');
    }
  }

  private async requireKitchen(accountId: string) {
    const kitchen = await this.prisma.kitchen.findUnique({ where: { accountId } });
    if (!kitchen) {
      throw new BadRequestException('Complete onboarding to create your kitchen first');
    }
    return kitchen;
  }

  /**
   * Always pulls `id`, `kitchenId`, `calories`, `proteinG` and `foodType`
   * alongside whatever the caller asks for — every call site here only ever
   * needs a subset of that fixed set, so one shape avoids fighting Prisma's
   * generic `select` inference for what would be a single-use type parameter.
   */
  private async getOwnedMeal(accountId: string, mealId: string) {
    const kitchen = await this.prisma.kitchen.findUnique({
      where: { accountId },
      select: { id: true },
    });
    if (!kitchen) throw new BadRequestException('Complete onboarding to create your kitchen first');

    const meal = await this.prisma.meal.findUnique({
      where: { id: mealId },
      select: { id: true, kitchenId: true, calories: true, proteinG: true, foodType: true, isJainAvailable: true, price: true, mrp: true },
    });
    if (!meal) throw new NotFoundException('Meal not found');
    if (meal.kitchenId !== kitchen.id) {
      throw new ForbiddenException('This dish does not belong to your kitchen');
    }

    return meal;
  }

  private async resolveCategoryId(slug?: string): Promise<string | null> {
    if (!slug) return null;
    const category = await this.prisma.mealCategory.findUnique({ where: { slug }, select: { id: true } });
    if (!category) throw new BadRequestException(`Unknown category "${slug}"`);
    return category.id;
  }

  private async resolveCuisineId(slug?: string): Promise<string | null> {
    if (!slug) return null;
    const cuisine = await this.prisma.cuisine.findUnique({ where: { slug }, select: { id: true } });
    if (!cuisine) throw new BadRequestException(`Unknown cuisine "${slug}"`);
    return cuisine.id;
  }

  private async buildUniqueSlug(kitchenId: string, name: string): Promise<string> {
    const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'dish';
    let slug = base;
    let suffix = 1;
    while (
      await this.prisma.meal.findUnique({
        where: { kitchenId_slug: { kitchenId, slug } },
        select: { id: true },
      })
    ) {
      suffix += 1;
      slug = `${base}-${suffix}`;
    }
    return slug;
  }
}
