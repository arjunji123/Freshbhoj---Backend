import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { buildOrderBy, CSV_MAX_ROWS, dateRangeFilter, paginate } from '../common';
import { insensitive, rethrowUnique, slugify } from '../common/query-helpers';
import {
  CreateCategoryDto, CreateCuisineDto, ListMealsQuery, ListTaxonomyQuery, MEAL_SORT, UpdateCategoryDto, UpdateCuisineDto, UpdateMealDto,
} from './admin-catalog.dto';

const MEAL_LIST_SELECT = {
  id: true, name: true, slug: true, images: true, price: true, mrp: true, foodType: true, isJainAvailable: true, slots: true,
  isAvailable: true, isBestseller: true, rating: true, ratingCount: true, orderCount: true, prepTimeMins: true, createdAt: true,
  kitchen: { select: { id: true, name: true, slug: true, status: true, city: true } },
  category: { select: { id: true, name: true, slug: true } },
  cuisine: { select: { id: true, name: true, slug: true } },
} satisfies Prisma.MealSelect;
type MealRow = Prisma.MealGetPayload<{ select: typeof MEAL_LIST_SELECT }>;

@Injectable()
export class AdminCatalogService {
  constructor(private readonly prisma: PrismaService) {}

  // ───────────────────────────── MEALS ─────────────────────────────

  private mealWhere(q: ListMealsQuery): Prisma.MealWhereInput {
    const and: Prisma.MealWhereInput[] = [];
    const range = dateRangeFilter(q.from, q.to);
    if (range) and.push({ createdAt: range });
    if (q.kitchenId) and.push({ kitchenId: q.kitchenId });
    if (q.isAvailable !== undefined) and.push({ isAvailable: q.isAvailable });
    if (q.isBestseller !== undefined) and.push({ isBestseller: q.isBestseller });
    if (q.foodType) and.push({ foodType: q.foodType });
    if (q.slot) and.push({ slots: { has: q.slot } });
    if (q.category) and.push({ category: { OR: [{ id: q.category }, { slug: q.category }] } });
    if (q.cuisine) and.push({ cuisine: { OR: [{ id: q.cuisine }, { slug: q.cuisine }] } });
    if (q.minPrice !== undefined || q.maxPrice !== undefined) {
      if (q.minPrice !== undefined && q.maxPrice !== undefined && q.minPrice > q.maxPrice) {
        throw new BadRequestException('minPrice must be <= maxPrice');
      }
      and.push({ price: { ...(q.minPrice !== undefined && { gte: q.minPrice }), ...(q.maxPrice !== undefined && { lte: q.maxPrice }) } });
    }
    if (q.q?.trim()) {
      const t = q.q.trim();
      and.push({ OR: [{ name: insensitive(t) }, { description: insensitive(t) }, { kitchen: { name: insensitive(t) } }] });
    }
    return and.length ? { AND: and } : {};
  }

  private toMealRow(m: MealRow) {
    const { images, ...rest } = m;
    return { ...rest, image: images[0] ?? null, discountPct: m.mrp && m.mrp > m.price ? Math.round(((m.mrp - m.price) / m.mrp) * 100) : 0 };
  }

  async listMeals(q: ListMealsQuery, all = false) {
    const where = this.mealWhere(q);
    if (all) {
      const rows = await this.prisma.meal.findMany({ where, orderBy: buildOrderBy(q, MEAL_SORT), select: MEAL_LIST_SELECT, take: CSV_MAX_ROWS });
      return rows.map((r) => this.toMealRow(r));
    }
    return paginate(this.prisma.meal, { where, orderBy: buildOrderBy(q, MEAL_SORT), select: MEAL_LIST_SELECT }, q, (r) => this.toMealRow(r));
  }

  async mealStats() {
    const [total, available, bestsellers, byFood, noCategory, offline] = await Promise.all([
      this.prisma.meal.count(),
      this.prisma.meal.count({ where: { isAvailable: true } }),
      this.prisma.meal.count({ where: { isBestseller: true } }),
      this.prisma.meal.groupBy({ by: ['foodType'], _count: { _all: true } }),
      this.prisma.meal.count({ where: { categoryId: null } }),
      this.prisma.meal.count({ where: { kitchen: { status: { not: 'ACTIVE' } } } }),
    ]);
    return {
      all: total, available, unavailable: total - available, bestsellers, uncategorised: noCategory,
      hiddenByKitchenStatus: offline, byFoodType: Object.fromEntries(byFood.map((r) => [r.foodType, r._count._all])),
    };
  }

  async mealDetail(id: string) {
    const m = await this.prisma.meal.findUnique({
      where: { id },
      include: {
        kitchen: { select: { id: true, name: true, slug: true, status: true, isAcceptingOrders: true, city: true } },
        category: true, cuisine: true,
        customizationGroups: { include: { options: true }, orderBy: { id: 'asc' } },
        _count: { select: { orderItems: true, reviews: true, favorites: true, reels: true, stories: true, cartItems: true } },
      },
    });
    if (!m) throw new NotFoundException(`Meal ${id} not found`);
    const [sold, recentReviews] = await Promise.all([
      this.prisma.orderItem.aggregate({ where: { mealId: id, order: { status: 'DELIVERED' } }, _sum: { quantity: true, lineTotal: true } }),
      this.prisma.review.findMany({
        where: { mealId: id }, orderBy: { createdAt: 'desc' }, take: 5,
        select: { id: true, rating: true, comment: true, createdAt: true, user: { select: { id: true, fullName: true } } },
      }),
    ]);
    const { _count, ...meal } = m;
    return {
      ...meal,
      visibleToCustomers: m.isAvailable && m.kitchen.status === 'ACTIVE',
      stats: {
        orderLines: _count.orderItems, reviews: _count.reviews, favourites: _count.favorites, reels: _count.reels,
        stories: _count.stories, inCarts: _count.cartItems,
        deliveredUnits: sold._sum.quantity ?? 0, deliveredRevenue: sold._sum.lineTotal ?? 0,
      },
      recentReviews,
    };
  }

  private async loadMeal(id: string) {
    const m = await this.prisma.meal.findUnique({ where: { id }, select: { id: true, slug: true, price: true, mrp: true, foodType: true, isJainAvailable: true, isAvailable: true, isBestseller: true } });
    if (!m) throw new NotFoundException(`Meal ${id} not found`);
    return m;
  }

  async setAvailability(id: string, isAvailable: boolean) {
    const m = await this.loadMeal(id);
    if (m.isAvailable === isAvailable) throw new ConflictException(`Meal is already ${isAvailable ? 'available' : 'unavailable'}.`);
    return this.prisma.meal.update({ where: { id }, data: { isAvailable }, select: { id: true, name: true, isAvailable: true } });
  }

  async setBestseller(id: string, isBestseller: boolean) {
    const m = await this.loadMeal(id);
    if (m.isBestseller === isBestseller) throw new ConflictException(`Meal is already ${isBestseller ? '' : 'not '}a bestseller.`);
    return this.prisma.meal.update({ where: { id }, data: { isBestseller }, select: { id: true, name: true, isBestseller: true } });
  }

  async updateMeal(id: string, dto: UpdateMealDto) {
    const m = await this.loadMeal(id);
    const data: Prisma.MealUpdateInput = {};
    for (const k of ['name', 'description', 'price', 'foodType', 'isJainAvailable', 'slots', 'goalTags', 'ingredients', 'allergens', 'prepTimeMins'] as const) {
      if (dto[k] !== undefined) (data as any)[k] = dto[k];
    }
    if (dto.mrp !== undefined) data.mrp = dto.mrp;
    const price = dto.price ?? m.price;
    const mrp = dto.mrp === undefined ? m.mrp : dto.mrp;
    if (mrp != null && mrp < price) throw new BadRequestException(`mrp (${mrp}) must be greater than or equal to price (${price}).`);
    const food = dto.foodType ?? m.foodType;
    const jain = dto.isJainAvailable ?? m.isJainAvailable;
    if (jain && !['VEG', 'VEGAN'].includes(food)) throw new BadRequestException('isJainAvailable is only valid for VEG or VEGAN dishes.');
    if (dto.categoryId !== undefined) {
      if (dto.categoryId === null) data.category = { disconnect: true };
      else {
        if (!(await this.prisma.mealCategory.findUnique({ where: { id: dto.categoryId }, select: { id: true } }))) throw new BadRequestException('categoryId does not exist.');
        data.category = { connect: { id: dto.categoryId } };
      }
    }
    if (dto.cuisineId !== undefined) {
      if (dto.cuisineId === null) data.cuisine = { disconnect: true };
      else {
        if (!(await this.prisma.cuisine.findUnique({ where: { id: dto.cuisineId }, select: { id: true } }))) throw new BadRequestException('cuisineId does not exist.');
        data.cuisine = { connect: { id: dto.cuisineId } };
      }
    }
    if (!Object.keys(data).length) throw new BadRequestException('Nothing to update: send at least one editable field.');
    await this.prisma.meal.update({ where: { id }, data });
    return this.mealDetail(id);
  }

  /** No soft-delete column on Meal: refuse when order history references it (hide via availability instead). */
  async deleteMeal(id: string, confirm?: string) {
    const m = await this.loadMeal(id);
    if (confirm !== m.slug) throw new BadRequestException(`Confirmation required: repeat the meal slug as ?confirm=${m.slug}`);
    const [orders, subs] = await Promise.all([
      this.prisma.orderItem.count({ where: { mealId: id } }),
      this.prisma.subscriptionDelivery.count({ where: { mealId: id } }),
    ]);
    if (orders > 0 || subs > 0) {
      throw new ConflictException(`Meal appears in ${orders} order line(s) and ${subs} subscription delivery record(s); it cannot be deleted. Hide it with PATCH /admin/catalog/meals/${id}/availability {"isAvailable":false}.`);
    }
    await this.prisma.meal.delete({ where: { id } });
    return { ok: true, deleted: id };
  }

  // ───────────────────────────── CATEGORIES ─────────────────────────────

  async listCategories(q: ListTaxonomyQuery) {
    const rows = await this.prisma.mealCategory.findMany({
      where: { ...(q.isActive !== undefined && { isActive: q.isActive }), ...(q.q && { name: insensitive(q.q) }) },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: { _count: { select: { meals: true } } },
    });
    return { items: rows.map(({ _count, ...c }) => ({ ...c, mealsCount: _count.meals })) };
  }

  async createCategory(dto: CreateCategoryDto) {
    const slug = dto.slug ?? slugify(dto.name);
    if (!slug) throw new BadRequestException('Could not derive a slug from the name; provide one.');
    try {
      return await this.prisma.mealCategory.create({ data: { name: dto.name.trim(), slug, iconUrl: dto.iconUrl, slot: dto.slot, sortOrder: dto.sortOrder ?? 0, isActive: dto.isActive ?? true } });
    } catch (e) {
      rethrowUnique(e, `A category with slug "${slug}" already exists.`);
    }
  }

  async updateCategory(id: string, dto: UpdateCategoryDto) {
    if (!(await this.prisma.mealCategory.findUnique({ where: { id }, select: { id: true } }))) throw new NotFoundException(`Category ${id} not found`);
    if (!Object.keys(dto).length) throw new BadRequestException('Nothing to update.');
    try {
      return await this.prisma.mealCategory.update({ where: { id }, data: { ...dto, ...(dto.name && { name: dto.name.trim() }) } });
    } catch (e) {
      rethrowUnique(e, `A category with slug "${dto.slug}" already exists.`);
    }
  }

  async deleteCategory(id: string) {
    const c = await this.prisma.mealCategory.findUnique({ where: { id }, include: { _count: { select: { meals: true } } } });
    if (!c) throw new NotFoundException(`Category ${id} not found`);
    if (c._count.meals > 0) throw new ConflictException(`Category "${c.name}" is used by ${c._count.meals} meal(s). Reassign them, or deactivate the category instead (PATCH isActive=false).`);
    await this.prisma.mealCategory.delete({ where: { id } });
    return { ok: true, deleted: id };
  }

  // ───────────────────────────── CUISINES ─────────────────────────────

  async listCuisines(q: ListTaxonomyQuery) {
    const rows = await this.prisma.cuisine.findMany({
      where: { ...(q.isActive !== undefined && { isActive: q.isActive }), ...(q.q && { name: insensitive(q.q) }) },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: { _count: { select: { meals: true } } },
    });
    return { items: rows.map(({ _count, ...c }) => ({ ...c, mealsCount: _count.meals })) };
  }

  async createCuisine(dto: CreateCuisineDto) {
    const slug = dto.slug ?? slugify(dto.name);
    if (!slug) throw new BadRequestException('Could not derive a slug from the name; provide one.');
    try {
      return await this.prisma.cuisine.create({ data: { name: dto.name.trim(), slug, iconUrl: dto.iconUrl, imageUrl: dto.imageUrl, sortOrder: dto.sortOrder ?? 0, isActive: dto.isActive ?? true } });
    } catch (e) {
      rethrowUnique(e, `A cuisine with slug "${slug}" already exists.`);
    }
  }

  async updateCuisine(id: string, dto: UpdateCuisineDto) {
    if (!(await this.prisma.cuisine.findUnique({ where: { id }, select: { id: true } }))) throw new NotFoundException(`Cuisine ${id} not found`);
    if (!Object.keys(dto).length) throw new BadRequestException('Nothing to update.');
    try {
      return await this.prisma.cuisine.update({ where: { id }, data: { ...dto, ...(dto.name && { name: dto.name.trim() }) } });
    } catch (e) {
      rethrowUnique(e, `A cuisine with slug "${dto.slug}" already exists.`);
    }
  }

  async deleteCuisine(id: string) {
    const c = await this.prisma.cuisine.findUnique({ where: { id }, include: { _count: { select: { meals: true } } } });
    if (!c) throw new NotFoundException(`Cuisine ${id} not found`);
    if (c._count.meals > 0) throw new ConflictException(`Cuisine "${c.name}" is used by ${c._count.meals} meal(s). Reassign them, or deactivate the cuisine instead (PATCH isActive=false).`);
    await this.prisma.cuisine.delete({ where: { id } });
    return { ok: true, deleted: id };
  }
}
