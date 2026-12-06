import { bootApp, TestApp } from './helpers/app';
import { Api } from './helpers/client';
import { loginPartner } from './helpers/fixtures';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(64)]);

/** Cloudinary/Firebase are unset in the test env, so the service runs in its dev-placeholder mode (needs NODE_ENV=development). */
describe('POST /partner/upload (multipart, storage unconfigured)', () => {
  let t: TestApp; let api: Api; let token: string;
  const prevEnv = process.env.NODE_ENV;
  beforeAll(async () => {
    process.env.NODE_ENV = 'development';
    t = await bootApp(); api = new Api(t);
    token = (await loginPartner(api)).token;
  });
  afterAll(async () => { process.env.NODE_ENV = prevEnv; await t.close(); });

  const up = (file: [string, Buffer, string, string] | undefined, purpose: string | undefined, tk: string | null = token) =>
    api.post('/partner/upload', { token: tk ?? undefined, file, form: purpose ? { purpose } : {} });

  it('requires a partner token', async () => {
    expect((await up(['file', PNG, 'a.png', 'image/png'], 'MENU_IMAGE', null)).status).toBe(401);
  });
  it('accepts a real PNG and returns {url, previewUrl, isPrivate:false}', async () => {
    const r = await up(['file', PNG, 'a.png', 'image/png'], 'MENU_IMAGE');
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ url: expect.stringContaining('menu-image'), isPrivate: false });
    expect(r.data.previewUrl).toBe(r.data.url);
  });
  it('document purpose is flagged private', async () => {
    const r = await up(['file', PDF, 'licence.pdf', 'application/pdf'], 'DOCUMENT');
    expect(r.status).toBe(201);
    expect(r.data.isPrivate).toBe(true);
  });
  it('rejects fake extensions / mismatched content with 400', async () => {
    expect((await up(['file', Buffer.from('<html>x</html> padding padding'), 'a.jpg', 'image/jpeg'], 'MENU_IMAGE')).status).toBe(400);
    expect((await up(['file', PNG, 'a.pdf', 'application/pdf'], 'DOCUMENT')).status).toBe(400);
    expect((await up(['file', PNG, 'a.exe', 'application/octet-stream'], 'MENU_IMAGE')).status).toBe(400);
  });
  it('rejects missing file, missing/invalid purpose', async () => {
    expect((await up(undefined, 'MENU_IMAGE')).status).toBe(400);
    expect((await up(['file', PNG, 'a.png', 'image/png'], undefined)).status).toBe(400);
    expect((await up(['file', PNG, 'a.png', 'image/png'], 'NOPE')).status).toBe(400);
  });
  it('rejects a file over 20MB (never a 5xx)', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(21 * 1024 * 1024)]);
    const r = await up(['file', big, 'big.png', 'image/png'], 'MENU_IMAGE');
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.status).toBeLessThan(500);
  });
});
