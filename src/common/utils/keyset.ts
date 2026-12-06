import { BadRequestException } from '@nestjs/common';

/**
 * Keyset ("cursor") pagination helpers. Offset pagination (`skip`) re-reads and discards every earlier row, so deep
 * pages get slower, and rows can be duplicated or skipped when data is inserted between page loads. A cursor encodes
 * the sort-key values of the last row served; the next page is `WHERE (key1, key2, ..., id) is after the cursor`,
 * which an index with the same column order answers in O(page size) regardless of depth, and which is stable under
 * concurrent inserts (new rows ahead of the cursor never shift later pages).
 *
 * Every key list MUST end with a unique key (`id`) so the ordering is total.
 */
export interface KeysetKey {
  field: string;
  dir: 'asc' | 'desc';
  /** How to revive the value after JSON round-trip. */
  kind?: 'date' | 'number' | 'boolean' | 'string';
}

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
const unb64 = (s: string) => Buffer.from(s, 'base64url').toString('utf8');

/** `extra` carries opaque state a service wants back with the next cursor (e.g. how many pages were served). */
export function encodeCursor(row: Record<string, any>, keys: KeysetKey[], extra?: number): string {
  const vals = keys.map((k) => {
    const v = row[k.field];
    return v instanceof Date ? v.toISOString() : v;
  });
  return b64(JSON.stringify(extra === undefined ? vals : [vals, extra]));
}

export function decodeCursor(cursor: string, keys: KeysetKey[]): { values: any[]; extra?: number } {
  try {
    const parsed = JSON.parse(unb64(cursor));
    const hasExtra = Array.isArray(parsed) && Array.isArray(parsed[0]);
    const raw: any[] = hasExtra ? parsed[0] : parsed;
    if (!Array.isArray(raw) || raw.length !== keys.length) throw new Error('shape');
    const values = raw.map((v, i) => {
      if (v === null || v === undefined) throw new Error('null');
      switch (keys[i].kind) {
        case 'date': {
          const d = new Date(v);
          if (Number.isNaN(d.getTime())) throw new Error('date');
          return d;
        }
        case 'number': if (typeof v !== 'number') throw new Error('num'); return v;
        case 'boolean': if (typeof v !== 'boolean') throw new Error('bool'); return v;
        default: if (typeof v !== 'string') throw new Error('str'); return v;
      }
    });
    return { values, extra: hasExtra ? Number(parsed[1]) : undefined };
  } catch {
    throw new BadRequestException('Invalid cursor');
  }
}

/** Prisma `where` fragment: rows strictly AFTER the cursor values in the given ordering. */
export function keysetWhere(keys: KeysetKey[], values: any[]): Record<string, any> {
  const or: Record<string, any>[] = [];
  for (let i = 0; i < keys.length; i++) {
    const clause: Record<string, any> = {};
    for (let j = 0; j < i; j++) clause[keys[j].field] = values[j];
    if (keys[i].kind === 'boolean') {
      // Prisma has no lt/gt on booleans: "after true (desc)" is exactly `false`; "after false (asc)" is `true`.
      const v = values[i] as boolean;
      const dir = keys[i].dir;
      if ((dir === 'desc' && v === false) || (dir === 'asc' && v === true)) continue; // nothing sorts after it
      clause[keys[i].field] = !v;
    } else {
      clause[keys[i].field] = { [keys[i].dir === 'desc' ? 'lt' : 'gt']: values[i] };
    }
    or.push(clause);
  }
  return { OR: or };
}

/** Prisma `orderBy` for the key list. */
export function keysetOrderBy(keys: KeysetKey[]): Record<string, 'asc' | 'desc'>[] {
  return keys.map((k) => ({ [k.field]: k.dir }));
}

/** Fetch `limit + 1` rows to learn `hasNext` without a COUNT; returns the page and the next cursor (or null). */
export function sliceKeyset<T extends Record<string, any>>(
  rows: T[],
  limit: number,
  keys: KeysetKey[],
  extra?: number,
): { items: T[]; hasNext: boolean; nextCursor: string | null } {
  const hasNext = rows.length > limit;
  const items = hasNext ? rows.slice(0, limit) : rows;
  const last = items[items.length - 1];
  return { items, hasNext, nextCursor: hasNext && last ? encodeCursor(last, keys, extra) : null };
}
