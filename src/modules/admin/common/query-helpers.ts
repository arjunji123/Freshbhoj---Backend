import { Transform } from 'class-transformer';
import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/** `?flag=true|false|1|0` -> boolean (anything else is left as-is so @IsBoolean rejects it). */
export const QueryBool = () =>
  Transform(({ value, obj, key }) => {
    // The global pipe uses enableImplicitConversion, which turns the string 'false' into `true` BEFORE this runs: read the raw input.
    const raw = obj && key in obj ? obj[key] : value;
    if (raw === 'true' || raw === '1' || raw === true) return true;
    if (raw === 'false' || raw === '0' || raw === false) return false;
    return raw;
  });

/** Trims strings; empty string -> undefined. */
export const TrimString = () =>
  Transform(({ value }) => (typeof value === 'string' ? value.trim() || undefined : value));

export const insensitive = (contains: string) => ({ contains, mode: 'insensitive' as const });

/** Maps a unique-constraint violation (P2002) to a 409 with a readable message. */
export function rethrowUnique(e: unknown, message: string): never {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
    throw new ConflictException(message);
  }
  throw e;
}

export function slugify(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}
