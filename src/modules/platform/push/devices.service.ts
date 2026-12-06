import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { RegisterDeviceDto } from './devices.dto';

export type DeviceOwner = { userId: string } | { accountId: string };

/** Max devices kept per customer / kitchen account; the least recently seen are dropped. */
export const MAX_DEVICES_PER_OWNER = 10;

/**
 * FCM token lifecycle. Idempotent: registering the same token again just refreshes it.
 * `token` is globally unique, so a device that is handed to another account moves the row to the new owner.
 * A new token carrying a known `deviceId` replaces that device's previous token (FCM rotates tokens).
 */
@Injectable()
export class DevicesService {
  constructor(private readonly prisma: PrismaService) {}

  async register(owner: DeviceOwner, dto: RegisterDeviceDto) {
    try {
      return await this.registerOnce(owner, dto);
    } catch (err) {
      // Two concurrent registrations of a brand-new token: the loser retries as an update.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return this.registerOnce(owner, dto);
      throw err;
    }
  }

  private async registerOnce(owner: DeviceOwner, dto: RegisterDeviceDto) {
    const ownerData = 'userId' in owner ? { userId: owner.userId, accountId: null } : { userId: null, accountId: owner.accountId };
    const ownerWhere: Prisma.DeviceTokenWhereInput = 'userId' in owner ? { userId: owner.userId } : { accountId: owner.accountId };
    const now = new Date();

    const row = await this.prisma.$transaction(async (tx) => {
      if (dto.deviceId) {
        // Rotation / account switch on the same install: no other token may remain for this device.
        await tx.deviceToken.deleteMany({ where: { deviceId: dto.deviceId, token: { not: dto.token } } });
      }
      const saved = await tx.deviceToken.upsert({
        where: { token: dto.token },
        create: { token: dto.token, platform: dto.platform, deviceId: dto.deviceId ?? null, appVersion: dto.appVersion ?? null, lastSeenAt: now, ...ownerData },
        update: { platform: dto.platform, deviceId: dto.deviceId ?? null, appVersion: dto.appVersion ?? null, lastSeenAt: now, ...ownerData },
      });
      const mine = await tx.deviceToken.findMany({ where: ownerWhere, orderBy: { lastSeenAt: 'desc' }, select: { id: true } });
      if (mine.length > MAX_DEVICES_PER_OWNER) {
        await tx.deviceToken.deleteMany({ where: { id: { in: mine.slice(MAX_DEVICES_PER_OWNER).map((m) => m.id) } } });
      }
      return saved;
    });
    return { id: row.id, platform: row.platform, registered: true };
  }

  /** Removes the caller's own token (logout). Idempotent: an unknown or someone else's token is a no-op. */
  async unregister(owner: DeviceOwner, token: string) {
    const ownerWhere: Prisma.DeviceTokenWhereInput = 'userId' in owner ? { userId: owner.userId } : { accountId: owner.accountId };
    const res = await this.prisma.deviceToken.deleteMany({ where: { token, ...ownerWhere } });
    return { removed: res.count };
  }

  /** Removes every device of an owner (account deletion). */
  async removeAll(owner: DeviceOwner) {
    const where: Prisma.DeviceTokenWhereInput = 'userId' in owner ? { userId: owner.userId } : { accountId: owner.accountId };
    return this.prisma.deviceToken.deleteMany({ where });
  }
}
