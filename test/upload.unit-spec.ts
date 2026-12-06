import { ConfigService } from '@nestjs/config';

// Cloudinary is mocked: no network, deterministic signing.
const privateDownloadUrl = jest.fn((publicId: string, format: string, o: any) => `signed://${publicId}.${format}?t=${o.type}&exp=${o.expires_at}`);
const uploadStream = jest.fn();
const destroy = jest.fn(async () => ({ result: 'ok' }));
jest.mock('cloudinary', () => ({
  v2: {
    config: jest.fn(),
    utils: { private_download_url: (...a: any[]) => (privateDownloadUrl as any)(...a) },
    uploader: { upload_stream: (...a: any[]) => (uploadStream as any)(...a), destroy: (...a: any[]) => (destroy as any)(...a) },
  },
}));

import { UploadService } from '../src/upload/upload.service';
import { assertFileContentMatches, sniffKind } from '../src/upload/file-sniff';

const cfg = (values: Record<string, any>) => ({ get: (k: string, d?: any) => (k in values ? values[k] : d) }) as unknown as ConfigService;
const CLD = 'cloudinary://key123:secret456@democloud';
const cld = () => new UploadService(cfg({ 'cloudinary.url': CLD, 'cloudinary.rootFolder': 'fbtest', 'app.nodeEnv': 'test' }));

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32)]);
const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(32)]);
const HTML = Buffer.from('<html><script>alert(1)</script></html>');
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypisom'), Buffer.alloc(32)]);
const MOV = Buffer.concat([Buffer.from([0, 0, 0, 0x14]), Buffer.from('ftypqt  '), Buffer.alloc(32)]);
const EXE = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(64)]);
const f = (buffer: Buffer, originalname: string, mimetype = 'application/octet-stream') => ({ buffer, originalname, mimetype }) as any;

describe('file-sniff', () => {
  it.each([[PNG, 'png'], [JPG, 'jpeg'], [PDF, 'pdf'], [MP4, 'mp4'], [MOV, 'mov']] as const)('recognises magic bytes (%#)', (b, kind) => {
    expect(sniffKind(b)).toBe(kind);
  });
  it('recognises webp, webm and heic', () => {
    expect(sniffKind(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(8)]))).toBe('webp');
    expect(sniffKind(Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(16)]))).toBe('webm');
    expect(sniffKind(Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic'), Buffer.alloc(16)]))).toBe('heic');
  });
  it('returns null for unknown / too-short / empty input', () => {
    expect(sniffKind(EXE)).toBeNull();
    expect(sniffKind(HTML)).toBeNull();
    expect(sniffKind(Buffer.alloc(4))).toBeNull();
    expect(sniffKind(Buffer.alloc(0))).toBeNull();
    expect(sniffKind(undefined as any)).toBeNull();
  });
  it('accepts matching extension + content (case-insensitive ext, octet-stream mime)', () => {
    expect(() => assertFileContentMatches(f(PNG, 'a.PNG'))).not.toThrow();
    expect(() => assertFileContentMatches(f(JPG, 'a.jpeg', 'image/jpeg'))).not.toThrow();
    expect(() => assertFileContentMatches(f(PDF, 'doc.pdf', 'application/pdf'))).not.toThrow();
  });
  it('mp4 and mov are interchangeable containers', () => {
    expect(() => assertFileContentMatches(f(MOV, 'clip.mp4', 'video/mp4'))).not.toThrow();
    expect(() => assertFileContentMatches(f(MP4, 'clip.mov', 'video/quicktime'))).not.toThrow();
  });
  it.each([
    ['html renamed .jpg', HTML, 'x.jpg'],
    ['exe renamed .png', EXE, 'x.png'],
    ['png renamed .pdf', PNG, 'x.pdf'],
    ['pdf renamed .jpg', PDF, 'x.jpg'],
    ['jpeg renamed .mp4', JPG, 'x.mp4'],
    ['unknown extension on real png', PNG, 'x.svg'],
    ['double extension exe', EXE, 'x.jpg.exe'],
  ])('rejects %s', (_n, buf, name) => {
    expect(() => assertFileContentMatches(f(buf, name))).toThrow();
  });
  it('rejects a declared mimetype that disagrees with the bytes', () => {
    expect(() => assertFileContentMatches(f(PNG, 'x.png', 'image/jpeg'))).toThrow(/declared type/);
  });
});

describe('UploadService (storage unconfigured)', () => {
  const svc = (nodeEnv: string) => new UploadService(cfg({ 'app.nodeEnv': nodeEnv }));
  it('development: returns a dev placeholder URL', async () => {
    const url = await svc('development').uploadForKitchen(f(PNG, 'a.png', 'image/png'), 'acc1', 'MENU_IMAGE');
    expect(url).toMatch(/^https:\/\/.+kitchens\/acc1\/menu-image\/[0-9a-f-]{36}\.png$/);
  });
  it('non-development: refuses (500) rather than faking success', async () => {
    await expect(svc('production').uploadForKitchen(f(PNG, 'a.png', 'image/png'), 'acc1', 'MENU_IMAGE')).rejects.toThrow(/not configured/);
  });
  it('sniffing happens before storage: fake extension is a 400 even in dev', async () => {
    await expect(svc('development').uploadForKitchen(f(HTML, 'a.jpg', 'image/jpeg'), 'acc1', 'MENU_IMAGE')).rejects.toThrow(/valid image|match/);
    await expect(svc('development').uploadProfileImage(f(EXE, 'a.png', 'image/png'), 'u1')).rejects.toThrow();
  });
  it('getSignedReadUrl passes the URL through untouched and tolerates null', async () => {
    const s = svc('development');
    expect(await s.getSignedReadUrl(null)).toBeNull();
    expect(await s.getSignedReadUrl('https://x.test/a.pdf')).toBe('https://x.test/a.pdf');
  });
  it('purpose privacy', () => {
    const s = svc('development');
    expect(s.isPrivatePurpose('DOCUMENT')).toBe(true);
    expect(s.isPrivatePurpose('FSSAI_ASSISTANCE_DOCUMENT')).toBe(true);
    expect(s.isPrivatePurpose('MENU_IMAGE')).toBe(false);
  });
  it('normalizeStoredUrl strips query + hash and leaves garbage alone', () => {
    const s = svc('development');
    expect(s.normalizeStoredUrl('https://a.test/x/y.pdf?X-Goog-Signature=abc#h')).toBe('https://a.test/x/y.pdf');
    expect(s.normalizeStoredUrl('not a url')).toBe('not a url');
  });
  it('rejects a malformed CLOUDINARY_URL at construction', () => {
    expect(() => new UploadService(cfg({ 'cloudinary.url': 'cloudinary://bad' }))).toThrow(/CLOUDINARY_URL/);
  });
});

describe('UploadService (Cloudinary mocked)', () => {
  beforeEach(() => { privateDownloadUrl.mockClear(); uploadStream.mockReset(); destroy.mockClear(); });
  const docUrl = (acc: string, ext = 'pdf') => `https://res.cloudinary.com/democloud/raw/authenticated/v1700000000/fbtest/kitchens/${acc}/document/abc.${ext}`;
  const imgDoc = (acc: string) => `https://res.cloudinary.com/democloud/image/authenticated/s--sig--/v1700000000/fbtest/kitchens/${acc}/document/abc.jpg`;

  function mockUpload(resp: any, fail?: Error) {
    uploadStream.mockImplementation((_opts: any, cb: any) => ({ end: () => (fail ? cb(fail) : cb(null, resp)) }));
  }

  it('private document upload: authenticated type, raw resource for pdf, URL not rewritten', async () => {
    mockUpload({ secure_url: docUrl('acc1'), public_id: 'fbtest/kitchens/acc1/document/x.pdf' });
    const url = await cld().uploadForKitchen(f(PDF, 'lic.pdf', 'application/pdf'), 'acc1', 'DOCUMENT');
    const opts = uploadStream.mock.calls[0][0];
    expect(opts).toMatchObject({ type: 'authenticated', resource_type: 'raw', overwrite: false });
    expect(opts.public_id).toMatch(/^fbtest\/kitchens\/acc1\/document\/[0-9a-f-]{36}\.pdf$/);
    expect(url).toBe(docUrl('acc1'));
  });
  it('public image upload: type upload, extension stripped from public_id, f_auto,q_auto injected', async () => {
    mockUpload({ secure_url: 'https://res.cloudinary.com/democloud/image/upload/v1/fbtest/kitchens/acc1/menu-image/z.png', public_id: 'p' });
    const url = await cld().uploadForKitchen(f(PNG, 'a.png', 'image/png'), 'acc1', 'MENU_IMAGE');
    const opts = uploadStream.mock.calls[0][0];
    expect(opts).toMatchObject({ type: 'upload', resource_type: 'image' });
    expect(opts.public_id).not.toMatch(/\.png$/);
    expect(url).toContain('/upload/f_auto,q_auto/');
  });
  it('video upload gets q_auto only', async () => {
    mockUpload({ secure_url: 'https://res.cloudinary.com/democloud/video/upload/v1/fbtest/kitchens/acc1/reel-video/z.mp4', public_id: 'p' });
    const url = await cld().uploadForKitchen(f(MP4, 'a.mp4', 'video/mp4'), 'acc1', 'REEL_VIDEO');
    expect(uploadStream.mock.calls[0][0].resource_type).toBe('video');
    expect(url).toContain('/upload/q_auto/');
  });
  it('Cloudinary failure becomes a clean 500 without leaking the provider message', async () => {
    mockUpload(null, new Error('api_secret=secret456 invalid'));
    await expect(cld().uploadForKitchen(f(PNG, 'a.png', 'image/png'), 'acc1', 'LOGO')).rejects.toThrow('Failed to upload file. Please try again.');
  });
  it('fake extension is rejected before any Cloudinary call', async () => {
    await expect(cld().uploadForKitchen(f(HTML, 'a.png', 'image/png'), 'acc1', 'LOGO')).rejects.toThrow();
    expect(uploadStream).not.toHaveBeenCalled();
  });

  it('signs a private document URL (raw: no format; image: format split off) with ttl', async () => {
    const s = cld();
    const before = Math.floor(Date.now() / 1000);
    const raw = await s.getSignedReadUrl(docUrl('acc1'), 60);
    expect(raw).toMatch(/^signed:\/\/fbtest\/kitchens\/acc1\/document\/abc\.pdf/);
    const [, , o1] = privateDownloadUrl.mock.calls[0] as any;
    expect(o1).toMatchObject({ resource_type: 'raw', type: 'authenticated' });
    expect(o1.expires_at).toBeGreaterThanOrEqual(before + 60);
    expect(o1.expires_at).toBeLessThanOrEqual(before + 62);
    await s.getSignedReadUrl(imgDoc('acc1'));
    const [pid, fmt, o2] = privateDownloadUrl.mock.calls[1] as any;
    expect([pid, fmt, o2.resource_type]).toEqual(['fbtest/kitchens/acc1/document/abc', 'jpg', 'image']);
  });
  it('does not sign public, foreign-cloud or non-document URLs', async () => {
    const s = cld();
    const pub = 'https://res.cloudinary.com/democloud/image/upload/v1/fbtest/kitchens/acc1/menu-image/a.jpg';
    const foreign = 'https://res.cloudinary.com/othercloud/raw/authenticated/v1/fbtest/kitchens/acc1/document/a.pdf';
    const nonDoc = 'https://res.cloudinary.com/democloud/raw/authenticated/v1/fbtest/kitchens/acc1/logo/a.pdf';
    for (const u of [pub, foreign, nonDoc, 'https://evil.test/a.pdf']) expect(await s.getSignedReadUrl(u)).toBe(u);
    expect(privateDownloadUrl).not.toHaveBeenCalled();
  });
  it('strips a stale signature query before parsing', async () => {
    expect(await cld().getSignedReadUrl(docUrl('acc1') + '?__cld_token__=old')).toMatch(/^signed:\/\//);
  });
  it('signing failure returns null, not a throw', async () => {
    privateDownloadUrl.mockImplementationOnce(() => { throw new Error('boom'); });
    expect(await cld().getSignedReadUrl(docUrl('acc1'))).toBeNull();
  });

  describe('ownership (normalizeOwnedUrl)', () => {
    it('allows own document, rejects another account\'s private document', () => {
      const s = cld();
      expect(s.normalizeOwnedUrl(docUrl('acc1') + '?x=1', 'acc1')).toBe(docUrl('acc1'));
      expect(() => s.normalizeOwnedUrl(docUrl('acc2'), 'acc1')).toThrow(/not uploaded by your account/);
      expect(() => s.normalizeOwnedUrl(imgDoc('acc2'), 'acc1')).toThrow();
    });
    it('prefix trick: acc1 must not match acc10', () => {
      expect(() => cld().normalizeOwnedUrl(docUrl('acc10'), 'acc1')).toThrow();
    });
    it('non-document URLs are not ownership-checked', () => {
      const u = 'https://res.cloudinary.com/democloud/image/upload/v1/fbtest/kitchens/acc2/menu-image/a.jpg';
      expect(cld().normalizeOwnedUrl(u, 'acc1')).toBe(u);
    });
  });

  describe('deleteFile', () => {
    it('destroys our own asset with the right type/resource', async () => {
      await cld().deleteFile(docUrl('acc1'));
      expect(destroy).toHaveBeenCalledWith('fbtest/kitchens/acc1/document/abc.pdf', expect.objectContaining({ resource_type: 'raw', type: 'authenticated' }));
    });
    it('never deletes shared demo media, foreign URLs or placeholders', async () => {
      const s = cld();
      await s.deleteFile('https://res.cloudinary.com/democloud/image/upload/v1/fbtest/demo/kitchens/a.jpg');
      await s.deleteFile('https://res.cloudinary.com/other/image/upload/v1/fbtest/kitchens/a/b.jpg');
      await s.deleteFile('https://api.dicebear.com/7.x/initials/svg?seed=x');
      expect(destroy).not.toHaveBeenCalled();
    });
  });
});
