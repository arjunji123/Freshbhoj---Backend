import { VIDEO_EAGER_PARAM } from '../src/common/utils/media-url';
import { v2 as cloudinary } from 'cloudinary';
import { bootApp, TestApp } from './helpers/app';
import { Api } from './helpers/client';
import { loginCustomer, loginPartner } from './helpers/fixtures';
import { DirectUploadService } from '../src/upload/direct-upload.service';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(64)]);
const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(64)]);
const HTML = Buffer.from('<html><script>alert(1)</script></html>padding');

/** Cloudinary is fully mocked: no network. Covers signing policy, signature integrity, ownership and claim-once. */
describe('direct uploads (Cloudinary mocked)', () => {
  let t: TestApp; let api: Api;
  let partner: Awaited<ReturnType<typeof loginPartner>>; let other: Awaited<ReturnType<typeof loginPartner>>;
  let cust: Awaited<ReturnType<typeof loginCustomer>>;
  let head: Buffer; let resource: any; let destroyed: string[];
  const prev = process.env.CLOUDINARY_URL;

  beforeAll(async () => {
    process.env.CLOUDINARY_URL = 'cloudinary://123456:testsecret@testcloud';
    t = await bootApp(); api = new Api(t);
    partner = await loginPartner(api); other = await loginPartner(api); cust = await loginCustomer(api);
    jest.spyOn(DirectUploadService.prototype, 'fetchHead').mockImplementation(async () => head);
    jest.spyOn(cloudinary.api, 'resource').mockImplementation((async () => {
      if (!resource) throw { error: { http_code: 404 } };
      return resource;
    }) as any);
    jest.spyOn(cloudinary.uploader, 'destroy').mockImplementation((async (id: string) => { destroyed.push(id); return {}; }) as any);
  });
  afterAll(async () => { process.env.CLOUDINARY_URL = prev; jest.restoreAllMocks(); await t.close(); });
  beforeEach(() => { destroyed = []; resource = null; head = PNG; });

  const sign = (body: any, token = partner.token) => api.post('/partner/upload/sign', { token, body });
  const confirm = (body: any, token = partner.token) => api.post('/partner/upload/confirm', { token, body });
  const asset = (publicId: string, over: any = {}) => ({
    public_id: publicId, resource_type: 'image', type: 'upload', format: 'png', bytes: 5000,
    secure_url: `https://res.cloudinary.com/testcloud/image/upload/v1/${publicId}.png`, ...over,
  });

  it('requires the right token realm', async () => {
    expect((await api.post('/partner/upload/sign', { body: { purpose: 'MENU_IMAGE', mimeType: 'image/png', sizeBytes: 10 } })).status).toBe(401);
    expect((await sign({ purpose: 'MENU_IMAGE', mimeType: 'image/png', sizeBytes: 10 }, cust.token)).status).toBe(401);
    expect((await api.post('/uploads/sign', { token: partner.token, body: { mimeType: 'image/png', sizeBytes: 10 } })).status).toBe(401);
  });

  it('signs a reel video with the SAME folder layout and a verifiable signature', async () => {
    const r = await sign({ purpose: 'REEL_VIDEO', mimeType: 'video/mp4', sizeBytes: 60 * 1024 * 1024 });
    expect(r.status).toBe(200);
    const d = r.data;
    expect(d).toMatchObject({ mode: 'direct', resourceType: 'video', cloudName: 'testcloud', apiKey: '123456' });
    expect(d.publicId).toMatch(new RegExp(`^[a-z-]+/kitchens/${partner.userId}/reel-video/[0-9a-f-]{36}$`));
    expect(d.params.type).toBe('upload');
    expect(d.params.allowed_formats).toContain('mp4');
    expect(d.signature).toBe(cloudinary.utils.api_sign_request(d.params, 'testsecret'));
    // public videos get their 720p stream + poster built at upload time (signed, so a client cannot drop/alter it)
    expect(d.params.eager).toBe(VIDEO_EAGER_PARAM);
    expect(d.params.eager_async).toBe('true');
    // tampering with any signed param invalidates the signature
    expect(d.signature).not.toBe(cloudinary.utils.api_sign_request({ ...d.params, public_id: d.params.public_id.replace(partner.userId, other.userId) }, 'testsecret'));
    expect(d.signature).not.toBe(cloudinary.utils.api_sign_request({ ...d.params, type: 'authenticated' }, 'testsecret'));
  });

  it('images never get video renditions', async () => {
    const r = await sign({ purpose: 'MENU_IMAGE', mimeType: 'image/png', sizeBytes: 1000 });
    expect(r.status).toBe(200);
    expect(r.data.params.eager).toBeUndefined();
  });

  it('documents are signed as authenticated (private); PDFs are raw', async () => {
    const r = await sign({ purpose: 'DOCUMENT', mimeType: 'application/pdf', sizeBytes: 1000 });
    expect(r.data.resourceType).toBe('raw');
    expect(r.data.params.type).toBe('authenticated');
    expect(r.data.publicId).toMatch(/\.pdf$/);
  });

  it('rejects bad purpose / mime / size / over-limit', async () => {
    expect((await sign({ purpose: 'NOPE', mimeType: 'image/png', sizeBytes: 10 })).status).toBe(400);
    expect((await sign({ purpose: 'MENU_IMAGE', mimeType: 'video/mp4', sizeBytes: 10 })).status).toBe(400);
    expect((await sign({ purpose: 'MENU_IMAGE', mimeType: 'text/html', sizeBytes: 10 })).status).toBe(400);
    expect((await sign({ purpose: 'MENU_IMAGE', mimeType: 'image/png', sizeBytes: 0 })).status).toBe(400);
    expect((await sign({ purpose: 'MENU_IMAGE', mimeType: 'image/png', sizeBytes: 11 * 1024 * 1024 })).status).toBe(400);
    expect((await sign({ purpose: 'REEL_VIDEO', mimeType: 'video/mp4', sizeBytes: 101 * 1024 * 1024 })).status).toBe(400);
  });

  it('confirm: happy path returns the normalized URL once, second confirm is 409', async () => {
    const s = (await sign({ purpose: 'MENU_IMAGE', mimeType: 'image/png', sizeBytes: 5000 })).data;
    resource = asset(s.publicId);
    const r = await confirm({ purpose: 'MENU_IMAGE', publicId: s.publicId, resourceType: 'image' });
    expect(r.status).toBe(200);
    expect(r.data.url).toContain('/upload/f_auto,q_auto/');
    expect(r.data).toMatchObject({ isPrivate: false });
    expect((await confirm({ purpose: 'MENU_IMAGE', publicId: s.publicId, resourceType: 'image' })).status).toBe(409);
  });

  it('confirm: another account cannot claim my asset, nor re-purpose it', async () => {
    const s = (await sign({ purpose: 'MENU_IMAGE', mimeType: 'image/png', sizeBytes: 5000 })).data;
    resource = asset(s.publicId);
    expect((await confirm({ purpose: 'MENU_IMAGE', publicId: s.publicId, resourceType: 'image' }, other.token)).status).toBe(403);
    expect((await confirm({ purpose: 'DOCUMENT', publicId: s.publicId, resourceType: 'image' })).status).toBe(403);
    const root = s.publicId.split('/')[0];
    expect((await confirm({ purpose: 'MENU_IMAGE', publicId: `${root}/kitchens/${partner.userId}/menu-image/../../x`, resourceType: 'image' })).status).toBe(403);
    expect((await confirm({ purpose: 'MENU_IMAGE', publicId: `${root}/kitchens/${partner.userId}/menu-image/not-a-uuid`, resourceType: 'image' })).status).toBe(403);
    expect(destroyed).toEqual([]);
  });

  it('confirm: missing asset is a clean 400', async () => {
    const s = (await sign({ purpose: 'MENU_IMAGE', mimeType: 'image/png', sizeBytes: 5000 })).data;
    expect((await confirm({ purpose: 'MENU_IMAGE', publicId: s.publicId, resourceType: 'image' })).status).toBe(400);
  });

  it('confirm: oversize asset is rejected and deleted', async () => {
    const s = (await sign({ purpose: 'MENU_IMAGE', mimeType: 'image/png', sizeBytes: 5000 })).data;
    resource = asset(s.publicId, { bytes: 50 * 1024 * 1024 });
    const r = await confirm({ purpose: 'MENU_IMAGE', publicId: s.publicId, resourceType: 'image' });
    expect(r.status).toBe(400);
    expect(destroyed).toEqual([s.publicId]);
  });

  it('confirm: fake-extension content (HTML named .png) is rejected and deleted', async () => {
    const s = (await sign({ purpose: 'MENU_IMAGE', mimeType: 'image/png', sizeBytes: 5000 })).data;
    resource = asset(s.publicId); head = HTML;
    const r = await confirm({ purpose: 'MENU_IMAGE', publicId: s.publicId, resourceType: 'image' });
    expect(r.status).toBe(400);
    expect(destroyed).toEqual([s.publicId]);
  });

  it('confirm: a video whose bytes are an image is rejected; wrong delivery type rejected', async () => {
    const s = (await sign({ purpose: 'REEL_VIDEO', mimeType: 'video/mp4', sizeBytes: 5000 })).data;
    resource = asset(s.publicId, { resource_type: 'video', format: 'mp4' }); head = PNG;
    expect((await confirm({ purpose: 'REEL_VIDEO', publicId: s.publicId, resourceType: 'video' })).status).toBe(400);
    const s2 = (await sign({ purpose: 'REEL_VIDEO', mimeType: 'video/mp4', sizeBytes: 5000 })).data;
    resource = asset(s2.publicId, { resource_type: 'video', format: 'mp4', type: 'authenticated' }); head = MP4;
    expect((await confirm({ purpose: 'REEL_VIDEO', publicId: s2.publicId, resourceType: 'video' })).status).toBe(400);
    const s3 = (await sign({ purpose: 'REEL_VIDEO', mimeType: 'video/mp4', sizeBytes: 5000 })).data;
    resource = asset(s3.publicId, { resource_type: 'video', format: 'mp4', secure_url: `https://res.cloudinary.com/testcloud/video/upload/v1/${s3.publicId}.mp4` }); head = MP4;
    const ok = await confirm({ purpose: 'REEL_VIDEO', publicId: s3.publicId, resourceType: 'video' });
    expect(ok.status).toBe(200);
    expect(ok.data.url).toContain('/upload/q_auto/');
  });

  it('private PDF document confirms as authenticated and returns a signed previewUrl', async () => {
    const s = (await sign({ purpose: 'DOCUMENT', mimeType: 'application/pdf', sizeBytes: 5000 })).data;
    resource = { public_id: s.publicId, resource_type: 'raw', type: 'authenticated', bytes: 900,
      secure_url: `https://res.cloudinary.com/testcloud/raw/authenticated/v1/${s.publicId}` };
    head = PDF;
    const r = await confirm({ purpose: 'DOCUMENT', publicId: s.publicId, resourceType: 'raw' });
    expect(r.status).toBe(200);
    expect(r.data.isPrivate).toBe(true);
    expect(r.data.previewUrl).toContain('/v1_1/testcloud/raw/download');
  });

  it('customer profile image: sign, confirm, then save by URL (only own claimed URLs)', async () => {
    const s = await api.post('/uploads/sign', { token: cust.token, body: { mimeType: 'image/jpeg', sizeBytes: 3_000_000 } });
    expect(s.status).toBe(200);
    expect(s.data.publicId).toContain(`users/profile-images/${cust.userId}/`);
    // a customer cannot ask for a kitchen purpose: there is no purpose field and a body with one is rejected
    expect((await api.post('/uploads/sign', { token: cust.token, body: { purpose: 'DOCUMENT', mimeType: 'image/jpeg', sizeBytes: 5 } })).status).toBe(400);
    head = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64)]);
    resource = asset(s.data.publicId, { format: 'jpg', secure_url: `https://res.cloudinary.com/testcloud/image/upload/v1/${s.data.publicId}.jpg` });
    const c = await api.post('/uploads/confirm', { token: cust.token, body: { publicId: s.data.publicId, resourceType: 'image' } });
    expect(c.status).toBe(200);
    const save = await api.patch('/customer/profile/image-url', { token: cust.token, body: { url: c.data.url } });
    expect(save.status).toBe(200);
    // somebody else's customer can't save that URL, and arbitrary URLs are refused
    const cust2 = await loginCustomer(api);
    expect((await api.patch('/customer/profile/image-url', { token: cust2.token, body: { url: c.data.url } })).status).toBe(400);
    expect((await api.patch('/customer/profile/image-url', { token: cust.token, body: { url: 'https://evil.example/x.jpg' } })).status).toBe(400);
  });

  it('rate limits signing', async () => {
    const p = await loginPartner(api);
    let last = 0;
    for (let i = 0; i < 62; i++) last = (await sign({ purpose: 'MENU_IMAGE', mimeType: 'image/png', sizeBytes: 5 }, p.token)).status;
    expect(last).toBe(429);
  });
});

describe('direct uploads - storage not Cloudinary', () => {
  let t: TestApp; let api: Api;
  beforeAll(async () => { t = await bootApp(); api = new Api(t); });
  afterAll(async () => { await t.close(); });
  it("sign answers {mode:'server'} so clients use multipart; confirm is unavailable", async () => {
    const p = await loginPartner(api);
    const r = await api.post('/partner/upload/sign', { token: p.token, body: { purpose: 'MENU_IMAGE', mimeType: 'image/png', sizeBytes: 5 } });
    expect(r.status).toBe(200);
    expect(r.data).toEqual({ mode: 'server' });
    const c = await api.post('/partner/upload/confirm', { token: p.token, body: { purpose: 'MENU_IMAGE', publicId: 'x', resourceType: 'image' } });
    expect(c.status).toBe(503);
  });
});
