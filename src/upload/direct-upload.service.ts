import { VIDEO_EAGER_PARAM } from '../common/utils/media-url';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { cloudinary } from './upload.service';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RateLimitService } from '../redis/rate-limit.service';
import { UploadService } from './upload.service';
import { SniffedKind, sniffKind } from './file-sniff';

export type DirectOwner = { type: 'USER' | 'KITCHEN'; id: string };
type ResourceType = 'image' | 'video' | 'raw';

/** Customer-side purpose (kitchen purposes are the KitchenUploadPurpose enum). */
export const PROFILE_IMAGE_PURPOSE = 'PROFILE_IMAGE';

const MB = 1024 * 1024;
const IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
const VIDEO_MIMES = ['video/mp4', 'video/quicktime', 'video/webm'];
const PRIVATE = new Set(['DOCUMENT', 'FSSAI_ASSISTANCE_DOCUMENT']);

/** Per-purpose limits. Direct uploads bypass the 4.5MB serverless body cap, so videos may be large. */
export const DIRECT_POLICY: Record<string, { mimes: string[]; maxBytes: number }> = {
  PROFILE_IMAGE: { mimes: IMAGE_MIMES, maxBytes: 10 * MB },
  MENU_IMAGE: { mimes: IMAGE_MIMES, maxBytes: 10 * MB },
  KITCHEN_LOGO: { mimes: IMAGE_MIMES, maxBytes: 10 * MB },
  KITCHEN_COVER: { mimes: IMAGE_MIMES, maxBytes: 10 * MB },
  REEL_THUMBNAIL: { mimes: IMAGE_MIMES, maxBytes: 10 * MB },
  STORY_MEDIA: { mimes: [...IMAGE_MIMES, ...VIDEO_MIMES], maxBytes: 100 * MB },
  REEL_VIDEO: { mimes: VIDEO_MIMES, maxBytes: 100 * MB },
  DOCUMENT: { mimes: [...IMAGE_MIMES, 'application/pdf'], maxBytes: 15 * MB },
  FSSAI_ASSISTANCE_DOCUMENT: { mimes: [...IMAGE_MIMES, 'application/pdf'], maxBytes: 15 * MB },
};

const MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif',
  'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'application/pdf': 'pdf',
};
/** Cloudinary-reported `format` values acceptable per resource type. */
const FORMATS: Record<'image' | 'video', string[]> = {
  image: ['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif'],
  video: ['mp4', 'mov', 'webm', 'm4v'],
};
/** Content family of a sniffed kind / a Cloudinary format - they must agree. */
const KIND_FAMILY: Record<SniffedKind, string> = { jpeg: 'jpeg', png: 'png', webp: 'webp', heic: 'heic', mp4: 'iso', mov: 'iso', webm: 'webm', pdf: 'pdf' };
const FORMAT_FAMILY: Record<string, string> = {
  jpg: 'jpeg', jpeg: 'jpeg', png: 'png', webp: 'webp', heic: 'heic', heif: 'heic', mp4: 'iso', mov: 'iso', m4v: 'iso', webm: 'webm', pdf: 'pdf',
};

const SIGN_TTL_SECONDS = 15 * 60;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

@Injectable()
export class DirectUploadService {
  private readonly logger = new Logger(DirectUploadService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly upload: UploadService,
    private readonly rateLimit: RateLimitService,
  ) {}

  private policy(owner: DirectOwner, purpose: string) {
    const policy = DIRECT_POLICY[purpose];
    const isProfile = purpose === PROFILE_IMAGE_PURPOSE;
    if (!policy || isProfile !== (owner.type === 'USER')) throw new BadRequestException('Unknown upload purpose');
    return { ...policy, isPrivate: PRIVATE.has(purpose) };
  }

  private resourceTypeOf(mime: string): ResourceType {
    return mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : 'raw';
  }

  private ownerPrefix(owner: DirectOwner, purpose: string): string {
    const root = this.upload.cloudinaryRoot;
    return owner.type === 'USER'
      ? `${root}/users/profile-images/${owner.id}/`
      : `${root}/kitchens/${owner.id}/${UploadService.purposeFolder(purpose)}/`;
  }

  /** Step 1: validates the request and returns a short-lived Cloudinary signature for exactly one asset. */
  async sign(owner: DirectOwner, input: { purpose: string; mimeType: string; sizeBytes: number }) {
    const policy = this.policy(owner, input.purpose);
    const mime = (input.mimeType ?? '').toLowerCase();
    if (!this.upload.directUploadAvailable) {
      // Storage is not Cloudinary (or not configured): clients fall back to the multipart endpoint.
      return { mode: 'server' as const };
    }
    await this.rateLimit.consumeOrThrow(`upload-sign:${owner.type}:${owner.id}`, 60, 3600, 'Too many uploads. Please try again later.');
    if (!policy.mimes.includes(mime)) throw new BadRequestException('This file type is not allowed here');
    if (!Number.isInteger(input.sizeBytes) || input.sizeBytes <= 0) throw new BadRequestException('Invalid file size');
    if (input.sizeBytes > policy.maxBytes) {
      throw new BadRequestException(`File is too large (max ${Math.round(policy.maxBytes / MB)} MB for this upload)`);
    }

    const resourceType = this.resourceTypeOf(mime);
    const key = UploadService.kitchenOrProfileKey(owner, input.purpose, resourceType === 'raw' ? `.${MIME_EXT[mime]}` : '');
    const publicId = `${this.upload.cloudinaryRoot}/${key}`;
    const timestamp = Math.floor(Date.now() / 1000);
    const params: Record<string, string> = {
      public_id: publicId,
      timestamp: String(timestamp),
      type: policy.isPrivate ? 'authenticated' : 'upload',
      overwrite: 'false',
    };
    if (resourceType === 'video' && !policy.isPrivate) {
      params.eager = VIDEO_EAGER_PARAM; // poster + 720p stream are built in the background right after upload
      params.eager_async = 'true';
    }
    if (resourceType !== 'raw') params.allowed_formats = FORMATS[resourceType].join(',');
    const secret = (cloudinary.config().api_secret as string) ?? '';
    const signature = cloudinary.utils.api_sign_request(params, secret);

    return {
      mode: 'direct' as const,
      cloudName: this.upload.cloudinaryCloudName,
      apiKey: this.upload.cloudinaryApiKey,
      resourceType,
      uploadUrl: `https://api.cloudinary.com/v1_1/${this.upload.cloudinaryCloudName}/${resourceType}/upload`,
      publicId,
      params, // send every field here as multipart form fields, plus api_key, signature and the file
      signature,
      maxBytes: policy.maxBytes,
      expiresAt: new Date((timestamp + SIGN_TTL_SECONDS) * 1000).toISOString(),
    };
  }

  /** Test seam: first bytes of an asset (Range request, never the whole file). */
  async fetchHead(url: string, bytes = 64): Promise<Buffer> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10_000);
    try {
      const res = await fetch(url, { headers: { Range: `bytes=0-${bytes - 1}` }, signal: ctrl.signal });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      const chunks: Buffer[] = [];
      let total = 0;
      while (total < bytes) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(Buffer.from(value));
        total += value.length;
      }
      await reader.cancel().catch(() => undefined);
      return Buffer.concat(chunks).subarray(0, bytes);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Step 2: verifies the uploaded asset and returns the stored URL (same shape as the multipart endpoint). */
  async confirm(owner: DirectOwner, input: { purpose: string; publicId: string; resourceType: ResourceType }) {
    const policy = this.policy(owner, input.purpose);
    if (!this.upload.directUploadAvailable) throw new ServiceUnavailableException('Direct uploads are not enabled');
    await this.rateLimit.consumeOrThrow(`upload-confirm:${owner.type}:${owner.id}`, 120, 3600, 'Too many uploads. Please try again later.');

    // Ownership + shape: <root>/<owner folder>/<uuid>[.pdf] - nothing else is ever accepted.
    const prefix = this.ownerPrefix(owner, input.purpose);
    const id = input.publicId;
    const esc = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(`^${esc}${UUID}(\\.pdf)?$`).test(id)) {
      throw new ForbiddenException('That file was not uploaded by your account for this purpose');
    }
    const expectedType: ResourceType = id.endsWith('.pdf') ? 'raw' : input.resourceType;
    if (input.resourceType !== expectedType || (expectedType === 'raw' && !policy.mimes.includes('application/pdf'))) {
      throw new BadRequestException('Unexpected file type for this upload');
    }
    if (expectedType !== 'raw' && !policy.mimes.some((m) => this.resourceTypeOf(m) === expectedType)) {
      throw new BadRequestException('This file type is not allowed here');
    }
    if (await this.prisma.uploadClaim.findUnique({ where: { publicId: id } })) {
      throw new ConflictException('This upload was already used');
    }

    const deliveryType = policy.isPrivate ? 'authenticated' : 'upload';
    let res: any;
    try {
      res = await cloudinary.api.resource(id, { resource_type: expectedType, type: deliveryType });
    } catch (e: any) {
      if (e?.error?.http_code === 404 || e?.http_code === 404) {
        throw new BadRequestException('Upload not found. It may have expired - please try again');
      }
      this.logger.error(`Cloudinary resource lookup failed: ${e?.message ?? e?.error?.message}`);
      throw new ServiceUnavailableException('Could not verify the upload. Please try again');
    }

    const reject = async (message: string): Promise<never> => {
      await cloudinary.uploader.destroy(id, { resource_type: expectedType, type: deliveryType, invalidate: true }).catch(() => undefined);
      throw new BadRequestException(message);
    };

    if (res.type !== deliveryType || (res.resource_type ?? expectedType) !== expectedType) return reject('Unexpected file type for this upload');
    const bytes = Number(res.bytes ?? 0);
    if (bytes <= 0) return reject('The uploaded file is empty');
    if (bytes > policy.maxBytes) return reject(`File is too large (max ${Math.round(policy.maxBytes / MB)} MB for this upload)`);

    const format = String(expectedType === 'raw' ? 'pdf' : res.format ?? '').toLowerCase();
    if (expectedType !== 'raw' && !FORMATS[expectedType].includes(format)) return reject('This file type is not allowed here');
    const wantFamily = FORMAT_FAMILY[format];

    // Real content check on the first bytes only - catches a fake-extension file (HTML renamed .jpg, ...).
    let head: Buffer;
    try {
      const readUrl = policy.isPrivate
        ? cloudinary.utils.private_download_url(id, expectedType === 'raw' ? '' : format, {
            resource_type: expectedType, type: 'authenticated', expires_at: Math.floor(Date.now() / 1000) + 120,
          })
        : (res.secure_url as string);
      head = await this.fetchHead(readUrl);
    } catch (e: any) {
      this.logger.warn(`Could not read upload head for ${id}: ${e?.message}`);
      throw new ServiceUnavailableException('Could not verify the upload. Please try again');
    }
    const kind = sniffKind(head);
    if (!kind || KIND_FAMILY[kind] !== wantFamily) return reject('The file contents do not match its type');
    const allowedFamilies = new Set(policy.mimes.map((m) => FORMAT_FAMILY[MIME_EXT[m]]));
    if (!allowedFamilies.has(KIND_FAMILY[kind])) return reject('This file type is not allowed here');

    try {
      await this.prisma.uploadClaim.create({ data: { publicId: id, ownerType: owner.type, ownerId: owner.id, purpose: input.purpose, bytes } });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('This upload was already used');
      throw e;
    }

    const url = this.upload.finalizeCloudinaryUrl(res.secure_url as string, expectedType, policy.isPrivate);
    const previewUrl = policy.isPrivate ? await this.upload.getSignedReadUrl(url) : url;
    return { url, previewUrl, isPrivate: policy.isPrivate };
  }

  /** True when `url` is an asset this owner previously confirmed (used by "save profile image by URL"). */
  async isClaimedBy(url: string, owner: DirectOwner): Promise<boolean> {
    const id = this.upload.cloudinaryPublicIdOf(url);
    if (!id) return false;
    const claim = await this.prisma.uploadClaim.findUnique({ where: { publicId: id } });
    return !!claim && claim.ownerType === owner.type && claim.ownerId === owner.id;
  }
}
