import * as bcrypt from 'bcrypt';
import {
  getIstCalendarDate, getIstDayOfWeek, getIstTodayDateOnly, isKitchenOpenNow, istMidnightUtcOf,
} from '../src/common/utils/kitchen';
import { PRICING_DEFAULTS, buildPriceBreakdown, calculateDeliveryFee, calculateTaxes, generateOrderNumber } from '../src/common/utils/pricing';
import { normalizePhone } from '../src/common/utils/phone';
import { normalizeUsername, usernameProblem } from '../src/common/utils/username';
import { hasNullByte } from '../src/common/interceptors/reject-null-bytes.interceptor';
import { hashRefreshToken, matchesRefreshToken, refreshTokenDigest } from '../src/common/utils/token-hash';
import { toCsv } from '../src/modules/admin/common/csv';
import { ratingOrNull } from '../src/common/utils/rating';
import { isDemoVisible, activeKitchenWhere, isKitchenCustomerVisible } from '../src/common/utils/demo';

const DAY = 86_400_000;

describe('IST date helpers (use getIstCalendarDate for @db.Date work)', () => {
  // 2026-09-29 20:00 UTC == 2026-09-30 01:30 IST  -> inside the IST 00:00-05:30 window where UTC and IST dates differ
  const earlyIst = new Date('2026-09-29T20:00:00Z');
  // 2026-09-30 10:00 UTC == 2026-09-30 15:30 IST
  const afternoonIst = new Date('2026-09-30T10:00:00Z');

  it('getIstCalendarDate returns literal UTC midnight of the IST calendar day', () => {
    expect(getIstCalendarDate(earlyIst).toISOString()).toBe('2026-09-30T00:00:00.000Z');
    expect(getIstCalendarDate(afternoonIst).toISOString()).toBe('2026-09-30T00:00:00.000Z');
    expect(getIstCalendarDate(new Date('2026-09-30T18:29:59Z')).toISOString()).toBe('2026-09-30T00:00:00.000Z');
    expect(getIstCalendarDate(new Date('2026-09-30T18:30:00Z')).toISOString()).toBe('2026-10-01T00:00:00.000Z');
  });
  it('is a fixed point: day-diff arithmetic is exact across the 00:00-05:30 IST window', () => {
    const a = getIstCalendarDate(earlyIst);
    const b = getIstCalendarDate(new Date(earlyIst.getTime() + 3 * DAY));
    expect(Math.round((b.getTime() - a.getTime()) / DAY)).toBe(3);
    expect(a.getUTCHours() + a.getUTCMinutes() + a.getUTCSeconds() + a.getUTCMilliseconds()).toBe(0);
  });
  it('crosses month/year boundaries', () => {
    expect(getIstCalendarDate(new Date('2026-12-31T19:00:00Z')).toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(getIstCalendarDate(new Date('2028-02-28T19:00:00Z')).toISOString()).toBe('2028-02-29T00:00:00.000Z'); // leap year
  });
  it('istMidnightUtcOf converts a calendar date to the real IST midnight instant (18:30 UTC previous day)', () => {
    expect(istMidnightUtcOf(getIstCalendarDate(afternoonIst)).toISOString()).toBe('2026-09-29T18:30:00.000Z');
    // the genuine IST midnight is what getIstTodayDateOnly returns
    expect(getIstTodayDateOnly(afternoonIst).toISOString()).toBe('2026-09-29T18:30:00.000Z');
  });
  it('getIstTodayDateOnly differs from getIstCalendarDate by exactly 5.5h (why it must not be written to @db.Date)', () => {
    const diff = getIstCalendarDate(afternoonIst).getTime() - getIstTodayDateOnly(afternoonIst).getTime();
    expect(diff).toBe(5.5 * 3_600_000);
  });
  it('getIstDayOfWeek follows IST, not UTC', () => {
    expect(getIstDayOfWeek(new Date('2026-09-29T20:00:00Z'))).toBe('WEDNESDAY'); // UTC Tue 20:00 -> IST Wed 01:30
    expect(getIstDayOfWeek(new Date('2026-09-29T10:00:00Z'))).toBe('TUESDAY');
  });
});

describe('isKitchenOpenNow', () => {
  const at = (hhmmIst: string) => {
    const [h, m] = hhmmIst.split(':').map(Number);
    return new Date(Date.UTC(2026, 8, 30, h, m) - 330 * 60_000); // Wed 2026-09-30 in IST
  };
  const day = (d: string, over: any = {}) => ({ dayOfWeek: d as any, isClosed: false, session1Start: '09:00', session1End: '12:00', session2Start: null, session2End: null, ...over });

  it('legacy window: inside / outside / boundaries (end exclusive)', () => {
    const k = { opensAt: '09:00', closesAt: '21:00' };
    expect(isKitchenOpenNow(k, at('09:00'))).toBe(true);
    expect(isKitchenOpenNow(k, at('08:59'))).toBe(false);
    expect(isKitchenOpenNow(k, at('20:59'))).toBe(true);
    expect(isKitchenOpenNow(k, at('21:00'))).toBe(false);
  });
  it('legacy window wrapping past midnight', () => {
    const k = { opensAt: '18:00', closesAt: '02:00' };
    expect(isKitchenOpenNow(k, at('23:30'))).toBe(true);
    expect(isKitchenOpenNow(k, at('01:00'))).toBe(true);
    expect(isKitchenOpenNow(k, at('12:00'))).toBe(false);
  });
  it('weekly schedule beats the legacy window; closed day is closed; two sessions', () => {
    const base = { opensAt: '00:00', closesAt: '23:59' };
    const wed = day('WEDNESDAY', { session2Start: '18:00', session2End: '22:00' });
    expect(isKitchenOpenNow({ ...base, operatingHours: [wed] }, at('10:00'))).toBe(true);
    expect(isKitchenOpenNow({ ...base, operatingHours: [wed] }, at('14:00'))).toBe(false);
    expect(isKitchenOpenNow({ ...base, operatingHours: [wed] }, at('19:00'))).toBe(true);
    expect(isKitchenOpenNow({ ...base, operatingHours: [day('WEDNESDAY', { isClosed: true })] }, at('10:00'))).toBe(false);
  });
  it('holiday override beats the weekly schedule', () => {
    const k = { opensAt: '00:00', closesAt: '23:59', operatingHours: [day('WEDNESDAY')], holidayOverride: day('WEDNESDAY', { isClosed: true }) };
    expect(isKitchenOpenNow(k, at('10:00'))).toBe(false);
  });
  it('a partial weekly schedule without today falls back to the legacy window', () => {
    expect(isKitchenOpenNow({ opensAt: '00:00', closesAt: '23:59', operatingHours: [day('MONDAY')] }, at('10:00'))).toBe(true);
  });
});

describe('pricing', () => {
  const P = PRICING_DEFAULTS;
  it('delivery fee flips exactly at the free-delivery threshold', () => {
    expect(calculateDeliveryFee(P.FREE_DELIVERY_ABOVE - 1)).toBe(P.DELIVERY_FEE);
    expect(calculateDeliveryFee(P.FREE_DELIVERY_ABOVE)).toBe(0);
  });
  it('taxes round and never go negative', () => {
    expect(calculateTaxes(-50)).toBe(0);
    expect(calculateTaxes(250)).toBe(Math.round(250 * P.TAX_RATE));
  });
  it('tax is charged on the post-discount subtotal; total adds up', () => {
    const b = buildPriceBreakdown(500, 100, 0);
    expect(b.taxes).toBe(calculateTaxes(400));
    expect(b.totalAmount).toBe(400 + b.deliveryFee + b.taxes);
    expect(b.discount).toBe(100);
  });
  it('discounts are clamped: coupon <= items, coins <= remainder, negatives ignored', () => {
    const b = buildPriceBreakdown(100, 500, 500);
    expect(b.couponDiscount).toBe(100);
    expect(b.coinDiscount).toBe(0);
    expect(b.totalAmount).toBeGreaterThanOrEqual(0);
    expect(buildPriceBreakdown(100, -10, -10).discount).toBe(0);
    expect(buildPriceBreakdown(-5).itemsTotal).toBe(0);
  });
  it('amountToFreeDelivery counts down to 0', () => {
    expect(buildPriceBreakdown(400).amountToFreeDelivery).toBe(P.FREE_DELIVERY_ABOVE - 400);
    expect(buildPriceBreakdown(600).amountToFreeDelivery).toBe(0);
  });
  it('order numbers are FB- plus 7 digits and well spread', () => {
    const set = new Set<string>();
    for (let i = 0; i < 2000; i++) { const n = generateOrderNumber(); expect(n).toMatch(/^FB-\d{7}$/); set.add(n); }
    expect(set.size).toBeGreaterThan(1990);
  });
});

describe('phone / username', () => {
  it('normalizePhone collapses all textual forms to +91XXXXXXXXXX', () => {
    for (const f of ['9876543210', '919876543210', '+919876543210', '+91 98765-43210', '09876543210']) expect(normalizePhone(f)).toBe('+919876543210');
  });
  it('normalizeUsername trims, lowercases and drops one leading @', () => {
    expect(normalizeUsername('  @Tasty.Bites ')).toBe('tasty.bites');
  });
  it.each([
    ['ab', /at least/], ['a'.repeat(31), /at most/], ['bad name', /only letters/], ['.abc', /start/], ['abc.', /end/],
    ['a..b', /two dots/], ['admin', /reserved/], ['wallet', /reserved/],
  ])('usernameProblem rejects %s', (u, re) => { expect(usernameProblem(u)).toMatch(re as RegExp); });
  it('usernameProblem accepts good names', () => {
    for (const u of ['tasty.bites', 'ma_kitchen', 'abc', 'k1tchen99']) expect(usernameProblem(u)).toBeNull();
  });
});

describe('hasNullByte', () => {
  it('detects NUL in strings, nested values and keys; ignores clean data and primitives', () => {
    expect(hasNullByte('a\u0000b')).toBe(true);
    expect(hasNullByte({ a: [{ b: 'x\u0000' }] })).toBe(true);
    expect(hasNullByte({ ['k\u0000']: 1 })).toBe(true);
    expect(hasNullByte({ a: 'ok', b: [1, 2, null, undefined, true] })).toBe(false);
    expect(hasNullByte(null)).toBe(false);
    expect(hasNullByte(42)).toBe(false);
  });
  it('terminates on very deep input', () => {
    let o: any = { v: 'x' }; for (let i = 0; i < 100; i++) o = { o };
    expect(hasNullByte(o)).toBe(false);
  });
});

describe('refresh token hashing (bcrypt 72-byte truncation regression)', () => {
  const head = 'h'.repeat(80); // identical first 72+ bytes, like JWTs sharing header+payload prefix
  const a = `${head}.AAAA`; const b = `${head}.BBBB`;
  it('digest differs for tokens that share a long prefix', () => {
    expect(refreshTokenDigest(a)).not.toBe(refreshTokenDigest(b));
  });
  it('with jti: only the exact token matches', async () => {
    const stored = await hashRefreshToken(a);
    expect(await matchesRefreshToken(a, stored, true)).toBe(true);
    expect(await matchesRefreshToken(b, stored, true)).toBe(false);
  });
  it('legacy (no jti): raw bcrypt compare is retained so existing sessions still work', async () => {
    const stored = await bcrypt.hash('legacy-token', 4);
    expect(await matchesRefreshToken('legacy-token', stored, false)).toBe(true);
    expect(await matchesRefreshToken('other', stored, false)).toBe(false);
  });
});

describe('toCsv', () => {
  const cols = [{ header: 'name', value: (r: any) => r.n }, { header: 'v', value: (r: any) => r.v }];
  it('prefixes formula triggers so spreadsheets do not execute them', () => {
    for (const evil of ['=1+1', '+SUM(A1)', '-2+3', '@cmd', '\tx', '\rx']) {
      const out = toCsv([{ n: evil, v: 1 }], cols);
      const dataRow = out.split('\r\n')[1];
      expect(dataRow.startsWith("'") || dataRow.startsWith('"\'')).toBe(true);
    }
  });
  it('quotes commas, quotes and newlines; serialises dates, objects, null', () => {
    const out = toCsv([{ n: 'a,"b"\nc', v: new Date('2026-01-02T03:04:05Z') }, { n: null, v: { x: 1 } }], cols);
    expect(out).toContain('"a,""b""\nc"');
    expect(out).toContain('2026-01-02T03:04:05.000Z');
    expect(out).toContain('"{""x"":1}"');
    expect(out.startsWith('﻿')).toBe(true);
  });
  it('header cells are escaped too', () => {
    expect(toCsv([], [{ header: '=HACK', value: () => '' }])).toContain("'=HACK");
  });
});

describe('misc helpers', () => {
  it('ratingOrNull hides 0 / null / NaN-ish', () => {
    expect(ratingOrNull(null)).toBeNull();
    expect(ratingOrNull(undefined)).toBeNull();
    expect(ratingOrNull(0)).toBeNull();
    expect(ratingOrNull(4.5)).toBe(4.5);
  });
  it('demo flag is read per call', () => {
    const prev = process.env.SHOW_DEMO_DATA;
    process.env.SHOW_DEMO_DATA = 'true'; expect(isDemoVisible()).toBe(true); expect(activeKitchenWhere()).toEqual({ status: 'ACTIVE' });
    process.env.SHOW_DEMO_DATA = 'false'; expect(isDemoVisible()).toBe(false); expect(activeKitchenWhere()).toEqual({ status: 'ACTIVE', isDemo: false });
    process.env.SHOW_DEMO_DATA = 'TRUE'; expect(isDemoVisible()).toBe(false); // strict: only the literal "true"
    delete process.env.SHOW_DEMO_DATA; expect(isDemoVisible()).toBe(false);
    process.env.SHOW_DEMO_DATA = 'false';
    expect(isKitchenCustomerVisible({ status: 'ACTIVE', isDemo: true })).toBe(false);
    expect(isKitchenCustomerVisible({ status: 'PAUSED', isDemo: false })).toBe(false);
    expect(isKitchenCustomerVisible({ status: 'ACTIVE', isDemo: false })).toBe(true);
    process.env.SHOW_DEMO_DATA = prev;
  });
});
