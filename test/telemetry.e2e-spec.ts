import * as sentry from '../src/telemetry/sentry';
import { scrubDeep, scrubSentryEvent, scrubString } from '../src/telemetry/scrub';
import { bootApp, TestApp } from './helpers/app';
import { Api } from './helpers/client';

describe('telemetry scrubbing (unit)', () => {
  it('removes phones, emails, JWTs, bearer tokens and OTP values', () => {
    const s = scrubString('call +919876543210 or 9876543210, a@b.com Bearer abcdefghijklmnop token=eyJhbGciOi.eyJzdWIiOiIx.sig1234 otp: 123456 {"otp":"654321"}');
    expect(s).not.toMatch(/9876543210|a@b\.com|abcdefghijklmnop|eyJ|123456|654321/);
    expect(s).toContain('[phone]');
  });
  it('drops request bodies/headers/user from Sentry events and redacts sensitive keys', () => {
    const ev = scrubSentryEvent({
      user: { id: 'u1', phone: '+919876543210' },
      request: { method: 'POST', url: 'https://x/api/v1/auth/otp/verify?otp=123456', data: { otp: '123456' }, headers: { authorization: 'Bearer abc' }, cookies: { a: 'b' } },
      extra: { phone: '+919876543210', note: 'hello 9876543210', nested: { token: 'zzz' } },
      exception: { values: [{ value: 'failed for +919876543210' }] },
    });
    expect(JSON.stringify(ev)).not.toMatch(/9876543210|123456|Bearer abc|zzz/);
    expect(ev.user).toBeUndefined();
    expect(ev.request).toEqual({ method: 'POST', url: 'https://x/api/v1/auth/otp/verify' });
    expect(scrubDeep({ authorization: 'x', ok: 1 })).toEqual({ authorization: '[redacted]', ok: 1 });
  });
});

describe('POST /telemetry/client-error', () => {
  let t: TestApp; let api: Api;
  beforeAll(async () => { t = await bootApp(); api = new Api(t); });
  afterAll(async () => { jest.restoreAllMocks(); await t.close(); });
  const body = (o: any = {}) => ({ source: 'app-user', message: 'boom for +919876543210', stack: 'at x (Bearer abcdefghijklmnop)', platform: 'android', ...o });

  it('does nothing when no DSN is configured', async () => {
    const cap = jest.spyOn(sentry, 'captureClientReport');
    const r = await api.post('/telemetry/client-error', { body: body() });
    expect(r.status).toBe(200);
    expect(r.data).toEqual({ enabled: false });
    expect(cap).not.toHaveBeenCalled();
  });

  it('with a DSN it relays a scrubbed report, validates input, and rate limits per IP', async () => {
    jest.spyOn(sentry, 'sentryEnabled').mockReturnValue(true);
    const cap = jest.spyOn(sentry, 'captureClientReport').mockImplementation(() => undefined);
    const ok = await api.post('/telemetry/client-error', { body: body(), headers: { 'x-forwarded-for': '203.0.113.9' } });
    expect(ok.status).toBe(200);
    expect(cap).toHaveBeenCalledTimes(1);
    const [msg, , extra] = cap.mock.calls[0];
    expect(JSON.stringify([msg, extra])).not.toMatch(/9876543210|abcdefghijklmnop/);
    expect((await api.post('/telemetry/client-error', { body: body({ source: 'nope' }) })).status).toBe(400);
    expect((await api.post('/telemetry/client-error', { body: body({ message: 'x'.repeat(301) }) })).status).toBe(400);
    expect((await api.post('/telemetry/client-error', { body: body({ extraField: 1 }) })).status).toBe(400);
    let last = 0;
    for (let i = 0; i < 32; i++) last = (await api.post('/telemetry/client-error', { body: body(), headers: { 'x-forwarded-for': '203.0.113.77' } })).status;
    expect(last).toBe(429);
  });
});
