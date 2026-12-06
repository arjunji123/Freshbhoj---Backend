import { BadRequestException, Injectable, Logger, InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type * as AdminNS from 'firebase-admin';
import type { v2 as CloudinaryV2 } from 'cloudinary';
import { lazyModule } from '../common/utils/lazy';
import { VIDEO_EAGER_POSTER, VIDEO_EAGER_STREAM } from '../common/utils/media-url';
import { v4 as uuidv4 } from 'uuid';
import * as path from 'path';
import { assertFileContentMatches } from './file-sniff';

// Heavy SDKs load on first use (Vercel cold start), not at import.
export const admin = lazyModule(() => require('firebase-admin') as typeof AdminNS);
export const cloudinary = lazyModule(() => require('cloudinary').v2 as typeof CloudinaryV2);

/** Upload purposes (KitchenUploadPurpose) holding KYC / licence documents. */
const PRIVATE_PURPOSES = new Set(['DOCUMENT', 'FSSAI_ASSISTANCE_DOCUMENT']);
/** Storage folders those purposes land in - see uploadForKitchen. */
const PRIVATE_KEY_PATTERN = /^kitchens\/[^/]+\/(document|fssai-assistance-document)\//;

@Injectable()
export class UploadService {
  private readonly logger = new Logger(UploadService.name);
  private readonly bucketName: string;
  private readonly cdnUrl: string;
  private readonly configured: boolean;
  private readonly cloudinaryOn: boolean;
  private readonly cloudName: string;
  private readonly rootFolder: string;

  constructor(private readonly configService: ConfigService) {
    this.bucketName = this.configService.get<string>('firebase.storageBucket', '');
    this.cdnUrl = this.configService.get<string>('firebase.cdnUrl', '');

    const projectId = this.configService.get<string>('firebase.projectId', '');
    const clientEmail = this.configService.get<string>('firebase.clientEmail', '');
    const privateKey = this.configService.get<string>('firebase.privateKey', '');
    const cloudinaryUrl = this.configService.get<string>('cloudinary.url', '');
    this.rootFolder = this.configService.get<string>('cloudinary.rootFolder', 'freshbhoj');
    this.cloudinaryOn = Boolean(cloudinaryUrl);
    this.cloudName = '';
    if (this.cloudinaryOn) {
      const m = cloudinaryUrl.match(/^cloudinary:\/\/([^:]+):([^@]+)@(.+)$/);
      if (!m) throw new Error('CLOUDINARY_URL must look like cloudinary://<api_key>:<api_secret>@<cloud_name>');
      this.cloudName = m[3];
      cloudinary.config({ cloud_name: m[3], api_key: m[1], api_secret: m[2], secure: true });
    }
    // With Cloudinary on, Firebase is never used for new uploads.
    this.configured = this.cloudinaryOn || Boolean(projectId && clientEmail && privateKey && this.bucketName);

    if (!this.cloudinaryOn && this.configured && !admin.apps.length) {
      admin.initializeApp({
        credential: admin.credential.cert({ projectId, clientEmail, privateKey }),
        storageBucket: this.bucketName,
      });
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Upload Profile Image
  // ──────────────────────────────────────────────────────────────────────────

  async uploadProfileImage(
    file: Express.Multer.File,
    userId: string,
  ): Promise<string> {
    assertFileContentMatches(file);
    const ext = path.extname(file.originalname).toLowerCase();
    const key = UploadService.profileKey(userId, ext);

    return this.uploadFile(file.buffer, key, file.mimetype);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Upload Kitchen Partner Media (menu photos, story clips, reels, documents, branding)
  // ──────────────────────────────────────────────────────────────────────────

  async uploadForKitchen(
    file: Express.Multer.File,
    accountId: string,
    purpose: string,
  ): Promise<string> {
    assertFileContentMatches(file);
    const ext = path.extname(file.originalname).toLowerCase();
    const key = UploadService.kitchenKey(accountId, purpose, ext);

    // Identity / licence documents are private: never makePublic, read via signed URL.
    return this.uploadFile(file.buffer, key, file.mimetype, PRIVATE_PURPOSES.has(purpose));
  }

  /** Storage key layouts - the ONE place both the multipart path and signed direct uploads build keys. */
  static profileKey(userId: string, ext = ''): string {
    return `users/profile-images/${userId}/${uuidv4()}${ext}`;
  }
  static kitchenKey(accountId: string, purpose: string, ext = ''): string {
    return `kitchens/${accountId}/${UploadService.purposeFolder(purpose)}/${uuidv4()}${ext}`;
  }
  static kitchenOrProfileKey(owner: { type: 'USER' | 'KITCHEN'; id: string }, purpose: string, ext = ''): string {
    return owner.type === 'USER' ? UploadService.profileKey(owner.id, ext) : UploadService.kitchenKey(owner.id, purpose, ext);
  }
  static purposeFolder(purpose: string): string {
    return purpose.toLowerCase().replace(/_/g, '-');
  }

  /** True when direct-to-Cloudinary uploads are possible (otherwise clients fall back to multipart). */
  get directUploadAvailable(): boolean {
    return this.cloudinaryOn;
  }
  get cloudinaryRoot(): string {
    return this.rootFolder;
  }
  get cloudinaryCloudName(): string {
    return this.cloudName;
  }
  get cloudinaryApiKey(): string {
    return cloudinary.config().api_key as string;
  }

  /** Applies the same delivery transformation as a server-side upload (f_auto/q_auto for public media). */
  finalizeCloudinaryUrl(secureUrl: string, resourceType: 'image' | 'video' | 'raw', isPrivate: boolean): string {
    if (!isPrivate && resourceType !== 'raw') {
      return secureUrl.replace('/upload/', resourceType === 'image' ? '/upload/f_auto,q_auto/' : '/upload/q_auto/');
    }
    return secureUrl;
  }

  /** True for upload purposes whose files must never be publicly readable. */
  isPrivatePurpose(purpose: string): boolean {
    return PRIVATE_PURPOSES.has(purpose);
  }

  /**
   * Strips any query string (e.g. an expired signed URL the client echoed back)
   * so the DB only ever stores the stable object URL.
   */
  normalizeStoredUrl(url: string): string {
    try {
      const u = new URL(url);
      u.search = '';
      u.hash = '';
      return u.toString();
    } catch {
      return url;
    }
  }

  /**
   * `normalizeStoredUrl` plus an ownership check: a private document URL must
   * live under the caller's own `kitchens/<accountId>/` prefix. Without this a
   * partner could save another partner's document URL and then be handed a
   * signed read link to it.
   */
  normalizeOwnedUrl(url: string, accountId: string): string {
    const normalized = this.normalizeStoredUrl(url);
    const key = this.logicalKey(normalized);
    if (key && PRIVATE_KEY_PATTERN.test(key) && !key.startsWith(`kitchens/${accountId}/`)) {
      throw new BadRequestException('That file was not uploaded by your account');
    }
    return normalized;
  }

  /**
   * Short-lived signed read URL for a private document. Returns the URL unchanged
   * when it is not one of ours / storage is not configured, and never throws.
   */
  async getSignedReadUrl(url: string | null | undefined, ttlSeconds = 15 * 60): Promise<string | null> {
    if (!url) return null;
    if (!this.configured) return url;
    if (this.cloudinaryOn) return this.cloudinarySignedReadUrl(url, ttlSeconds);
    const key = this.extractKeyFromUrl(this.normalizeStoredUrl(url));
    if (!key || !PRIVATE_KEY_PATTERN.test(key)) return url;
    try {
      const [signed] = await admin
        .storage()
        .bucket()
        .file(key)
        .getSignedUrl({ version: 'v4', action: 'read', expires: Date.now() + ttlSeconds * 1000 });
      return signed;
    } catch (error) {
      this.logger.error(`Failed to sign ${key}: ${error.message}`);
      return null;
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Generic Upload — Firebase Cloud Storage
  // ──────────────────────────────────────────────────────────────────────────

  private async uploadFile(
    buffer: Buffer,
    key: string,
    contentType: string,
    isPrivate = false,
  ): Promise<string> {
    // Dev mode / missing Firebase credentials: skip the real upload, return a
    // placeholder so the rest of the app keeps working end-to-end locally.
    const isDevMode = this.configService.get<string>('app.nodeEnv') === 'development';
    if (!this.configured) {
      if (!isDevMode) {
        throw new InternalServerErrorException('File storage is not configured');
      }
      const placeholder = `https://api.dicebear.com/7.x/initials/svg?seed=${key}`;
      this.logger.warn(`[DEV MODE] Firebase Storage not configured. Returning placeholder: ${placeholder}`);
      return placeholder;
    }

    if (this.cloudinaryOn) return this.uploadToCloudinary(buffer, key, contentType, isPrivate);

    try {
      const bucket = admin.storage().bucket();
      const file = bucket.file(key);

      await file.save(buffer, {
        contentType,
        metadata: { cacheControl: isPrivate ? 'private, max-age=0' : 'public, max-age=31536000' },
      });
      if (!isPrivate) await file.makePublic();

      const url = this.cdnUrl ? `${this.cdnUrl}/${key}` : `https://storage.googleapis.com/${this.bucketName}/${key}`;

      this.logger.log(`File uploaded to Firebase Storage: ${url}`);
      return url;
    } catch (error) {
      this.logger.error('Firebase Storage upload failed:', error.message);
      throw new InternalServerErrorException('Failed to upload file. Please try again.');
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Delete File from Firebase Storage
  // ──────────────────────────────────────────────────────────────────────────

  async deleteFile(url: string): Promise<void> {
    if (!this.configured) return;
    if (this.cloudinaryOn) return this.cloudinaryDelete(url);

    const key = this.extractKeyFromUrl(url);
    if (!key) return;

    try {
      await admin.storage().bucket().file(key).delete();
      this.logger.log(`File deleted from Firebase Storage: ${key}`);
    } catch (error) {
      this.logger.error('Firebase Storage delete failed:', error.message);
    }
  }

  // ──────────────────────────────────────────────────────────────────────────
  // Cloudinary
  //
  // Layout (one root folder per environment, see CLOUDINARY_ROOT_FOLDER):
  //   <root>/users/profile-images/<userId>/<uuid>
  //   <root>/kitchens/<accountId>/<purpose>/<uuid>      purpose = menu-photo, reel-video, story, logo, ...
  //   <root>/kitchens/<accountId>/document/...          PRIVATE (type=authenticated, signed reads only)
  //   <root>/demo/...                                   seeded demo media (not written by this service)
  // ──────────────────────────────────────────────────────────────────────────

  private static readonly CLD_URL =
    /^https:\/\/res\.cloudinary\.com\/([^/]+)\/(image|video|raw)\/(upload|authenticated)\/(?:[^/]+\/)*?v\d+\/(.+)$/;

  private parseCloudinaryUrl(url: string) {
    const m = UploadService.CLD_URL.exec(this.normalizeStoredUrl(url));
    if (!m || m[1] !== this.cloudName) return null;
    const resourceType = m[2] as 'image' | 'video' | 'raw';
    const type = m[3] as 'upload' | 'authenticated';
    let publicId = decodeURIComponent(m[4]);
    let format = '';
    if (resourceType !== 'raw') {
      const dot = publicId.lastIndexOf('.');
      if (dot > publicId.lastIndexOf('/')) {
        format = publicId.slice(dot + 1);
        publicId = publicId.slice(0, dot);
      }
    }
    return { resourceType, type, publicId, format };
  }

  /** Cloudinary public id (incl. environment root) of one of our asset URLs, or null. */
  cloudinaryPublicIdOf(url: string): string | null {
    if (!this.cloudinaryOn) return null;
    return this.parseCloudinaryUrl(url)?.publicId ?? null;
  }

  /** Key without the environment root folder, e.g. `kitchens/<id>/document/<uuid>`. */
  private logicalKey(url: string): string | null {
    if (this.cloudinaryOn) {
      const p = this.parseCloudinaryUrl(url);
      if (!p) return null;
      return p.publicId.startsWith(`${this.rootFolder}/`) ? p.publicId.slice(this.rootFolder.length + 1) : p.publicId;
    }
    return this.extractKeyFromUrl(url);
  }

  private async uploadToCloudinary(
    buffer: Buffer,
    key: string,
    contentType: string,
    isPrivate: boolean,
  ): Promise<string> {
    const resourceType: 'image' | 'video' | 'raw' = contentType.startsWith('image/')
      ? 'image'
      : contentType.startsWith('video/')
        ? 'video'
        : 'raw';
    // Raw files keep their extension in the public id; images/videos carry it in the URL format.
    const ext = path.extname(key);
    const publicId = `${this.rootFolder}/${resourceType === 'raw' ? key : key.slice(0, key.length - ext.length)}`;
    try {
      const result: any = await new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
          {
            public_id: publicId,
            resource_type: resourceType,
            type: isPrivate ? 'authenticated' : 'upload',
            overwrite: false,
            unique_filename: false,
            use_filename: false,
            // Public videos: build the 720p stream + poster now (in the background) so first playback is instant.
            ...(resourceType === 'video' && !isPrivate
              ? { eager: [
                  { raw_transformation: VIDEO_EAGER_STREAM, format: 'mp4' },
                  { raw_transformation: VIDEO_EAGER_POSTER, format: 'jpg' },
                ], eager_async: true }
              : {}),
          },
          (err, res) => (err ? reject(err) : resolve(res)),
        );
        stream.end(buffer);
      });
      // Public media: let Cloudinary pick the best format/quality per device (cuts bandwidth a lot).
      const url = this.finalizeCloudinaryUrl(result.secure_url, resourceType, isPrivate);
      this.logger.log(`File uploaded to Cloudinary: ${result.public_id}`);
      return url;
    } catch (error) {
      this.logger.error(`Cloudinary upload failed: ${(error as Error)?.message}`);
      throw new InternalServerErrorException('Failed to upload file. Please try again.');
    }
  }

  private cloudinarySignedReadUrl(url: string, ttlSeconds: number): string | null {
    const p = this.parseCloudinaryUrl(url);
    if (!p || p.type !== 'authenticated') return url; // public / not ours: unchanged
    const key = this.logicalKey(url);
    if (!key || !PRIVATE_KEY_PATTERN.test(key)) return url;
    try {
      return cloudinary.utils.private_download_url(p.publicId, p.format, {
        resource_type: p.resourceType,
        type: 'authenticated',
        expires_at: Math.floor(Date.now() / 1000) + ttlSeconds,
      });
    } catch (error) {
      this.logger.error(`Failed to sign ${p.publicId}: ${(error as Error)?.message}`);
      return null;
    }
  }

  private async cloudinaryDelete(url: string): Promise<void> {
    const p = this.parseCloudinaryUrl(url);
    if (!p) return; // not one of ours (e.g. demo/placeholder URL)
    if (p.publicId.startsWith(`${this.rootFolder}/demo/`)) return; // shared seeded demo media is never deleted by users
    try {
      await cloudinary.uploader.destroy(p.publicId, { resource_type: p.resourceType, type: p.type, invalidate: true });
      this.logger.log(`File deleted from Cloudinary: ${p.publicId}`);
    } catch (error) {
      this.logger.error(`Cloudinary delete failed: ${(error as Error)?.message}`);
    }
  }

  private extractKeyFromUrl(url: string): string | null {
    try {
      const urlObj = new URL(url);
      let pathname = decodeURIComponent(urlObj.pathname.replace(/^\//, ''));
      // Raw (non-CDN) storage.googleapis.com URLs carry the bucket name as the
      // first path segment — the CDN form doesn't, so only strip it when present.
      if (pathname.startsWith(`${this.bucketName}/`)) {
        pathname = pathname.slice(this.bucketName.length + 1);
      }
      return pathname;
    } catch {
      return null;
    }
  }
}
