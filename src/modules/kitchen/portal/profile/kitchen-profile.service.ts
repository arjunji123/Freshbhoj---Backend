import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { usernameProblem } from '../../../../common/utils/username';
import { ratingOrNull } from '../../../../common/utils/rating';
import { Kitchen } from '@prisma/client';
import { getSupportContact } from '../../../../common/utils/support-contact';
import { timingProblem } from '../../../../common/utils/timing';
import { PrismaService } from '../../../../prisma/prisma.service';
import { SetAcceptingOrdersDto, UpdateKitchenProfileDto } from './dto/kitchen-profile.dto';

@Injectable()
export class KitchenProfileService {
  constructor(private readonly prisma: PrismaService) {}

  async getOwn(accountId: string) {
    const kitchen = await this.requireKitchen(accountId);
    return this.toDto(kitchen);
  }

  async update(accountId: string, dto: UpdateKitchenProfileDto) {
    const kitchen = await this.requireKitchen(accountId);

    const cuisineIds = dto.cuisineSlugs
      ? (
          await this.prisma.cuisine.findMany({
            where: { slug: { in: dto.cuisineSlugs } },
            select: { id: true },
          })
        ).map((c) => c.id)
      : undefined;

    if (dto.username !== undefined && dto.username !== kitchen.username) {
      const problem = usernameProblem(dto.username);
      if (problem) throw new BadRequestException(problem);
      const taken = await this.prisma.kitchen.findFirst({
        where: { username: dto.username, id: { not: kitchen.id } },
        select: { id: true },
      });
      if (taken) throw new ConflictException('That username is already taken');
    }

    if (dto.opensAt !== undefined || dto.closesAt !== undefined) {
      const opens = dto.opensAt ?? kitchen.opensAt;
      const closes = dto.closesAt ?? kitchen.closesAt;
      const problem = timingProblem(opens, closes, false);
      if (problem) throw new BadRequestException(problem);
    }

    let updated: Kitchen;
    try {
      updated = await this.prisma.kitchen.update({
      where: { id: kitchen.id },
      data: {
        ...(dto.username !== undefined && { username: dto.username }),
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.tagline !== undefined && { tagline: dto.tagline }),
        ...(dto.description !== undefined && { description: dto.description }),
        ...(dto.logoUrl !== undefined && { logoUrl: dto.logoUrl }),
        ...(dto.coverImage !== undefined && { coverImage: dto.coverImage }),
        ...(dto.contactPhone !== undefined && { contactPhone: dto.contactPhone }),
        ...(dto.gstin !== undefined && { gstin: dto.gstin }),
        ...(dto.prepTimeMins !== undefined && { prepTimeMins: dto.prepTimeMins }),
        ...(dto.opensAt !== undefined && { opensAt: dto.opensAt }),
        ...(dto.closesAt !== undefined && { closesAt: dto.closesAt }),
        ...(dto.specialities !== undefined && { specialities: dto.specialities }),
        ...(dto.capacity !== undefined && { capacity: dto.capacity }),
      },
      });
    } catch (error) {
      if ((error as { code?: string })?.code === 'P2002' && dto.username !== undefined) {
        throw new ConflictException('That username is already taken');
      }
      throw error;
    }

    // Only after the kitchen update succeeded — a rejected request must not have side effects.
    // Cuisines live on Meal, not Kitchen. Backfills the kitchen's primary
    // cuisine (the first selected slug) onto any dish that doesn't have one
    // yet; dishes the partner has already tagged individually are left
    // alone, and cuisines beyond the first are not applied per-dish since a
    // dish has one cuisine.
    if (cuisineIds && cuisineIds.length) {
      await this.prisma.meal.updateMany({
        where: { kitchenId: kitchen.id, cuisineId: null },
        data: { cuisineId: cuisineIds[0] },
      });
    }

    return this.toDto(updated);
  }

  async setAcceptingOrders(accountId: string, dto: SetAcceptingOrdersDto) {
    const kitchen = await this.requireKitchen(accountId);
    const updated = await this.prisma.kitchen.update({
      where: { id: kitchen.id },
      data: { isAcceptingOrders: dto.isAcceptingOrders },
    });
    return this.toDto(updated);
  }

  private async requireKitchen(accountId: string) {
    const kitchen = await this.prisma.kitchen.findUnique({ where: { accountId } });
    if (!kitchen) {
      throw new BadRequestException('Complete onboarding to create your kitchen profile first');
    }
    return kitchen;
  }

  private async toDto(kitchen: Kitchen) {
    const cuisines = await this.prisma.cuisine.findMany({
      where: { meals: { some: { kitchenId: kitchen.id } } },
      select: { slug: true },
    });

    return {
      id: kitchen.id,
      slug: kitchen.slug,
      username: kitchen.username,
      name: kitchen.name,
      tagline: kitchen.tagline,
      description: kitchen.description,
      logoUrl: kitchen.logoUrl,
      coverImage: kitchen.coverImage,
      status: kitchen.status,
      isVerified: kitchen.isVerified,
      rating: ratingOrNull(kitchen.rating),
      ratingCount: kitchen.ratingCount,
      followerCount: kitchen.followerCount,
      addressLine: kitchen.addressLine,
      locality: kitchen.locality,
      city: kitchen.city,
      pincode: kitchen.pincode,
      latitude: kitchen.latitude,
      longitude: kitchen.longitude,
      prepTimeMins: kitchen.prepTimeMins,
      opensAt: kitchen.opensAt,
      closesAt: kitchen.closesAt,
      isAcceptingOrders: kitchen.isAcceptingOrders,
      contactPhone: kitchen.contactPhone,
      fssaiLicense: kitchen.fssaiLicense,
      gstin: kitchen.gstin,
      hygieneScore: kitchen.hygieneScore,
      cuisines: cuisines.map((c) => c.slug),
      specialities: kitchen.specialities,
      capacity: kitchen.capacity,
      // Why an admin paused/suspended this kitchen (null when it is live or no reason was recorded).
      moderation:
        kitchen.status === 'PAUSED' || kitchen.status === 'SUSPENDED'
          ? { status: kitchen.status, reason: kitchen.moderationReason, at: kitchen.moderatedAt, support: getSupportContact() }
          : null,
      createdAt: kitchen.createdAt,
    };
  }
}
