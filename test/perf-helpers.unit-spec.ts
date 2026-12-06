import { TtlCache } from '../src/common/cache/ttl-cache';
import { weakEtag } from '../src/common/http/http-cache';
import { decodeCursor, encodeCursor, keysetOrderBy, keysetWhere, sliceKeyset, KeysetKey } from '../src/common/utils/keyset';
import { tuneDatabaseUrl } from '../src/prisma/database-url';

describe('TtlCache', () => {
  it('caches within the TTL, de-duplicates concurrent loads, invalidates by prefix, and never caches errors', async () => {
    const c = new TtlCache();
    let n = 0;
    const load = async () => { n++; await new Promise((r) => setTimeout(r, 5)); return n; };
    const [a, b] = await Promise.all([c.getOrSet('x:1', 1000, load), c.getOrSet('x:1', 1000, load)]);
    expect([a, b, n]).toEqual([1, 1, 1]);
    expect(await c.getOrSet('x:1', 1000, load)).toBe(1);
    c.invalidate('x:');
    expect(await c.getOrSet('x:1', 1000, load)).toBe(2);
    await expect(c.getOrSet('bad', 1000, async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(await c.getOrSet('bad', 1000, async () => 'ok')).toBe('ok');
  });

  it('expires entries', async () => {
    const c = new TtlCache();
    let n = 0;
    await c.getOrSet('k', 10, async () => ++n);
    await new Promise((r) => setTimeout(r, 25));
    expect(await c.getOrSet('k', 10, async () => ++n)).toBe(2);
  });
});

describe('weakEtag', () => {
  const body = (data: unknown, ts: string) => Buffer.from(JSON.stringify({ success: true, statusCode: 200, message: 'ok', data, timestamp: ts }));
  it('ignores the envelope timestamp but changes with the data', () => {
    const a = weakEtag(body({ a: 1 }, '2026-12-06T10:00:00.000Z'));
    expect(a).toMatch(/^W\/"[0-9a-f]+-[A-Za-z0-9+/]{27}"$/);
    expect(weakEtag(body({ a: 1 }, '2026-12-06T10:00:09.123Z'))).toBe(a);
    expect(weakEtag(body({ a: 2 }, '2026-12-06T10:00:00.000Z'))).not.toBe(a);
  });
});

describe('keyset cursors', () => {
  const keys: KeysetKey[] = [
    { field: 'publishedAt', dir: 'desc', kind: 'date' },
    { field: 'likeCount', dir: 'desc', kind: 'number' },
    { field: 'id', dir: 'asc', kind: 'string' },
  ];
  it('round-trips values (dates revived) and the extra counter', () => {
    const row = { publishedAt: new Date('2026-12-01T00:00:00.000Z'), likeCount: 7, id: 'abc' };
    const { values, extra } = decodeCursor(encodeCursor(row, keys, 3), keys);
    expect(values[0]).toEqual(row.publishedAt);
    expect(values.slice(1)).toEqual([7, 'abc']);
    expect(extra).toBe(3);
  });
  it('rejects garbage, wrong shape and wrong types with 400', () => {
    for (const bad of ['', 'not-base64!!', Buffer.from('[1]').toString('base64url'), Buffer.from('["x",1,"a"]').toString('base64url')]) {
      expect(() => decodeCursor(bad, keys)).toThrow('Invalid cursor');
    }
  });
  it('builds the lexicographic OR chain and an order matching the keys', () => {
    const w = keysetWhere(keys, [new Date('2026-12-01'), 7, 'abc']);
    expect(w.OR).toHaveLength(3);
    expect(w.OR[0]).toEqual({ publishedAt: { lt: new Date('2026-12-01') } });
    expect(w.OR[1]).toEqual({ publishedAt: new Date('2026-12-01'), likeCount: { lt: 7 } });
    expect(w.OR[2]).toEqual({ publishedAt: new Date('2026-12-01'), likeCount: 7, id: { gt: 'abc' } });
    expect(keysetOrderBy(keys)).toEqual([{ publishedAt: 'desc' }, { likeCount: 'desc' }, { id: 'asc' }]);
  });
  it('sliceKeyset uses the extra row to report hasNext without a COUNT', () => {
    const rows = [1, 2, 3].map((n) => ({ publishedAt: new Date(2026, 0, n), likeCount: n, id: `id${n}` }));
    const s = sliceKeyset(rows, 2, keys);
    expect(s.items).toHaveLength(2);
    expect(s.hasNext).toBe(true);
    expect(s.nextCursor).toBeTruthy();
    expect(sliceKeyset(rows.slice(0, 2), 2, keys)).toMatchObject({ hasNext: false, nextCursor: null });
  });
});

describe('tuneDatabaseUrl', () => {
  const url = 'postgresql://u:p@ep-x-pooler.eu.aws.neon.tech/db?sslmode=require';
  it('is a no-op locally and tunes the pool on Vercel without overriding explicit values', () => {
    expect(tuneDatabaseUrl(url, {})).toBe(url);
    const t = new URL(tuneDatabaseUrl(url, { VERCEL: '1' })!);
    expect(t.searchParams.get('connection_limit')).toBe('3');
    expect(t.searchParams.get('pgbouncer')).toBe('true');
    expect(t.searchParams.get('pool_timeout')).toBe('15');
    expect(t.searchParams.get('sslmode')).toBe('require');
    const keep = new URL(tuneDatabaseUrl(`${url}&connection_limit=9`, { VERCEL: '1' })!);
    expect(keep.searchParams.get('connection_limit')).toBe('9');
    expect(new URL(tuneDatabaseUrl('postgresql://u@db.internal:5432/x', { VERCEL: '1' })!).searchParams.has('pgbouncer')).toBe(false);
  });
});
