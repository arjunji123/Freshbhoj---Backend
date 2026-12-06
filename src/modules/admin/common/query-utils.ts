import { Transform } from 'class-transformer';

/** `?status=A,B` or `?status=A&status=B` -> ['A','B'] (empty -> undefined). */
export const CsvArray = () =>
  Transform(({ value }) => {
    if (value == null || value === '') return undefined;
    const arr = (Array.isArray(value) ? value : [value])
      .flatMap((v) => String(v).split(','))
      .map((v) => v.trim())
      .filter(Boolean);
    return arr.length ? arr : undefined;
  });

/** Today's IST calendar day as YYYY-MM-DD. */
export function istTodayYmd(now: Date = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

export function addDaysYmd(ymd: string, days: number): string {
  return new Date(Date.parse(`${ymd}T00:00:00.000Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
