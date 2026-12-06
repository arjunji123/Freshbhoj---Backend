import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';

const SENSITIVE = /code|password|token|secret|otp/i;
const MAX_STR = 500;

/** Recursively drops sensitive keys and truncates long strings. */
export function redact(value: unknown, depth = 0): unknown {
  if (value == null || depth > 6) return value ?? null;
  if (typeof value === 'string') return value.length > MAX_STR ? `${value.slice(0, MAX_STR)}…` : value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE.test(k)) continue;
      out[k] = redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

export interface AdminAuditEntry {
  action: string;
  entityType?: string | null;
  entityId?: string | null;
  summary: string;
  metadata?: unknown;
  ip?: string | null;
}

@Injectable()
export class AdminAuditService {
  private readonly logger = new Logger(AdminAuditService.name);
  constructor(private readonly prisma: PrismaService) {}

  /** Never throws: auditing must not break the request it describes. */
  async log(entry: AdminAuditEntry): Promise<void> {
    try {
      await this.prisma.adminAuditLog.create({
        data: {
          action: entry.action.slice(0, 120),
          entityType: entry.entityType ?? null,
          entityId: entry.entityId ?? null,
          summary: entry.summary.slice(0, 500),
          metadata:
            entry.metadata === undefined
              ? undefined
              : (redact(entry.metadata) as Prisma.InputJsonValue),
          ip: entry.ip ?? null,
        },
      });
    } catch (e) {
      this.logger.error(`Failed to write admin audit log: ${(e as Error).message}`);
    }
  }
}
