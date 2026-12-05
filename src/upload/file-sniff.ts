import { BadRequestException } from '@nestjs/common';
import * as path from 'path';

export type SniffedKind = 'jpeg' | 'png' | 'webp' | 'heic' | 'mp4' | 'mov' | 'webm' | 'pdf';

/** Content families: mp4/mov share the ISO-BMFF container, so either extension may carry either brand. */
const FAMILY: Record<SniffedKind, string> = {
  jpeg: 'jpeg', png: 'png', webp: 'webp', heic: 'heic', mp4: 'iso-video', mov: 'iso-video', webm: 'webm', pdf: 'pdf',
};

const EXT_TO_FAMILY: Record<string, string> = {
  '.jpg': 'jpeg', '.jpeg': 'jpeg', '.png': 'png', '.webp': 'webp', '.heic': 'heic', '.heif': 'heic',
  '.mp4': 'iso-video', '.m4v': 'iso-video', '.mov': 'iso-video', '.webm': 'webm', '.pdf': 'pdf',
};

const MIME_TO_FAMILY: Record<string, string> = {
  'image/jpeg': 'jpeg', 'image/jpg': 'jpeg', 'image/pjpeg': 'jpeg', 'image/png': 'png', 'image/webp': 'webp',
  'image/heic': 'heic', 'image/heif': 'heic', 'image/heic-sequence': 'heic', 'image/heif-sequence': 'heic',
  'video/mp4': 'iso-video', 'video/quicktime': 'iso-video', 'video/x-m4v': 'iso-video', 'video/webm': 'webm',
  'application/pdf': 'pdf',
};

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1']);

/** Identifies a file by its leading bytes (magic numbers). Returns null when unrecognised. */
export function sniffKind(buf: Buffer): SniffedKind | null {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'webm';
  if (buf.toString('ascii', 0, 5) === '%PDF-') return 'pdf';
  if (buf.toString('ascii', 4, 8) === 'ftyp') {
    const brand = buf.toString('ascii', 8, 12);
    if (HEIC_BRANDS.has(brand)) return 'heic';
    if (brand === 'qt  ') return 'mov';
    return 'mp4';
  }
  return null;
}

/**
 * Rejects a file whose real content (magic bytes) disagrees with its file
 * extension or declared mimetype - e.g. an .exe or HTML renamed to .jpg.
 */
export function assertFileContentMatches(file: Pick<Express.Multer.File, 'buffer' | 'originalname' | 'mimetype'>): void {
  const kind = sniffKind(file.buffer);
  if (!kind) {
    throw new BadRequestException('This file is not a valid image, video or PDF');
  }
  const detected = FAMILY[kind];
  const ext = path.extname(file.originalname ?? '').toLowerCase();
  const extFamily = EXT_TO_FAMILY[ext];
  if (ext && !extFamily) {
    throw new BadRequestException('Unsupported file type');
  }
  if (extFamily && extFamily !== detected) {
    throw new BadRequestException('The file contents do not match its extension');
  }
  const mimeFamily = MIME_TO_FAMILY[(file.mimetype ?? '').toLowerCase()];
  // Generic/unknown declared types (e.g. application/octet-stream from some mobile clients) are not a mismatch.
  if (mimeFamily && mimeFamily !== detected) {
    throw new BadRequestException('The file contents do not match its declared type');
  }
}
