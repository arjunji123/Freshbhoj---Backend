import { Prisma } from '@prisma/client';

/**
 * A JS Date as a value comparable with our `timestamp` (without time zone) columns, which hold UTC wall-clock time.
 * Binding the Date directly makes Postgres convert the column using the SESSION time zone, so raw-SQL date ranges
 * silently shift (e.g. by 5:30 on an Asia/Kolkata server). Use this in every $queryRaw / Prisma.sql date comparison.
 */
export const sqlUtc = (d: Date): Prisma.Sql => Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
