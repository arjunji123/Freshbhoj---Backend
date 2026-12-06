import { ConflictException, Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { AdminAccount, Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { buildPageMeta } from '../../../common/dto/pagination.dto';
import { currentAdminActor } from '../core/admin-actor';
import { insensitive } from '../common/query-helpers';
import { CreateStaffDto, ListStaffQuery, UpdateStaffDto } from './admin-staff.dto';
import { generateStaffCode } from './staff-codes';

/** Never includes codeHash. `codeId` (the non-secret lookup id) lets the owner tell codes apart. */
export function publicStaff(a: AdminAccount) {
  return {
    id: a.id, name: a.name, role: a.role, note: a.note, isActive: a.isActive, codeId: `fba_${a.codePrefix}`,
    lockedUntil: a.lockedUntil && a.lockedUntil > new Date() ? a.lockedUntil : null,
    lastLoginAt: a.lastLoginAt, lastLoginIp: a.lastLoginIp, codeRotatedAt: a.codeRotatedAt, createdByName: a.createdByName,
    createdAt: a.createdAt, updatedAt: a.updatedAt,
  };
}

@Injectable()
export class AdminStaffService {
  constructor(private readonly prisma: PrismaService) {}

  async list(q: ListStaffQuery) {
    const page = q.page ?? 1;
    const limit = q.limit ?? 20;
    const where: Prisma.AdminAccountWhereInput = {
      ...(q.role && { role: q.role as any }),
      ...(q.state && { isActive: q.state === 'active' }),
      ...(q.q?.trim() && { OR: [{ name: insensitive(q.q.trim()) }, { note: insensitive(q.q.trim()) }] }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.adminAccount.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (page - 1) * limit, take: limit }),
      this.prisma.adminAccount.count({ where }),
    ]);
    return { items: rows.map(publicStaff), meta: buildPageMeta(page, limit, total) };
  }

  private async load(id: string) {
    const a = await this.prisma.adminAccount.findUnique({ where: { id } });
    if (!a) throw new NotFoundException(`Staff account ${id} not found`);
    return a;
  }

  /** The ONLY response that ever carries the code. */
  async create(dto: CreateStaffDto) {
    if (await this.prisma.adminAccount.count() >= 50) throw new ConflictException('Staff limit reached (50). Remove unused accounts first.');
    const g = await generateStaffCode();
    const a = await this.prisma.adminAccount.create({
      data: { name: dto.name, role: dto.role, note: dto.note ?? null, codePrefix: g.prefix, codeHash: g.hash, createdByName: currentAdminActor()?.name ?? 'Owner' },
    });
    return { ...publicStaff(a), accessCode: g.code, accessCodeShownOnce: true };
  }

  async update(id: string, dto: UpdateStaffDto) {
    await this.load(id);
    const data: Prisma.AdminAccountUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.role !== undefined) data.role = dto.role;
    if (dto.note !== undefined) data.note = dto.note;
    if (!Object.keys(data).length) throw new BadRequestException('Nothing to update: send name, role or note.');
    return publicStaff(await this.prisma.adminAccount.update({ where: { id }, data }));
  }

  /** New code; the old one stops working at once, and so does every session issued with it. */
  async rotate(id: string) {
    await this.load(id);
    const g = await generateStaffCode();
    const a = await this.prisma.adminAccount.update({
      where: { id },
      data: { codePrefix: g.prefix, codeHash: g.hash, codeRotatedAt: new Date(), tokenVersion: { increment: 1 }, failedAttempts: 0, lockedUntil: null },
    });
    return { ...publicStaff(a), accessCode: g.code, accessCodeShownOnce: true };
  }

  async setActive(id: string, isActive: boolean) {
    const a = await this.load(id);
    if (a.isActive === isActive) throw new ConflictException(isActive ? 'Account is already active.' : 'Account is already deactivated.');
    return publicStaff(await this.prisma.adminAccount.update({
      where: { id },
      data: { isActive, ...(isActive ? { failedAttempts: 0, lockedUntil: null } : { tokenVersion: { increment: 1 } }) },
    }));
  }

  async remove(id: string, confirm: string | undefined) {
    const a = await this.load(id);
    if (!confirm || confirm.trim().toLowerCase() !== a.name.toLowerCase()) {
      throw new BadRequestException(`Confirmation required: repeat the name as ?confirm=${encodeURIComponent(a.name)}`);
    }
    await this.prisma.adminAccount.delete({ where: { id } });
    return { ok: true, deleted: id };
  }
}
