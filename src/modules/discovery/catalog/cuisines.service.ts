import { activeKitchenWhere, DEMO_ONLY_CUISINE_SLUGS, isDemoVisible } from '../../../common/utils/demo';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { refCache } from '../../../common/cache/ttl-cache';

/**
 * Cuisines are the *style* of food (Thali, Biryani, South Indian) and are
 * distinct from `MealCategory`, which is the time slot (Breakfast, Lunch).
 * Home surfaces both: pills and the cover-flow carousel are cuisines, the
 * four-tile grid is categories.
 */
@Injectable()
export class CuisinesService {
  constructor(private readonly prisma: PrismaService) {}

  /** Cached 60 s per demo-flag state (mealCount may lag a minute; cuisine edits invalidate immediately). */
  findAll() {
    return refCache.getOrSet(`catalog:cuisines:${isDemoVisible()}`, 60_000, () => this.queryAll());
  }

  private async queryAll() {
    const cuisines = await this.prisma.cuisine.findMany({
      where: { isActive: true, ...(isDemoVisible() ? {} : { slug: { notIn: DEMO_ONLY_CUISINE_SLUGS } }) },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: {
        id: true,
        slug: true,
        name: true,
        iconUrl: true,
        imageUrl: true,
        _count: { select: { meals: { where: { isAvailable: true, kitchen: activeKitchenWhere() } } } },
      },
    });

    return cuisines.map((cuisine) => ({
      id: cuisine.id,
      slug: cuisine.slug,
      name: cuisine.name,
      iconUrl: cuisine.iconUrl,
      imageUrl: cuisine.imageUrl,
      mealCount: cuisine._count.meals,
    }));
  }
}
