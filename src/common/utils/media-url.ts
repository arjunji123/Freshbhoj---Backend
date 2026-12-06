/**
 * Pure helpers that derive small, fast media URLs from the URLs we store.
 *
 * Uploaded media lives on Cloudinary with `f_auto,q_auto` (images) / `q_auto` (videos) already in the path, e.g.
 *   https://res.cloudinary.com/<cloud>/image/upload/f_auto,q_auto/v123/freshbhoj/meals/abc.jpg
 *   https://res.cloudinary.com/<cloud>/video/upload/q_auto/v123/freshbhoj/reels/abc.mp4
 * The helpers REPLACE that transformation segment (never stack a second one), so they are idempotent:
 * `thumb(thumb(u)) === thumb(u)`. Anything that is not a Cloudinary delivery URL is passed through untouched
 * (Unsplash demo photos only get their `w=` hint adjusted), and null/empty input stays null so callers can fall back.
 */

const CLOUDINARY_RE = /^(https?:)?\/\/res\.cloudinary\.com\/([^/]+)\/(image|video)\/upload\/(.+)$/i;
/** A path segment like `v1700000000` is the asset version, not a transformation. */
const VERSION_SEG = /^v\d+$/;
/** Transformation segments look like `f_auto,q_auto` / `w_400,c_fill` (key_value pairs joined by commas). */
const TRANSFORM_SEG = /^([a-z]{1,3}_[^/,]+)(,[a-z]{1,3}_[^/,]+)*$/i;

export interface ParsedCloudinary {
  cloud: string;
  type: 'image' | 'video';
  /** Everything after the transformation segment: `v123/folder/id.ext` (or `folder/id.ext`). */
  rest: string;
}

/** Force an absolute https URL: `http://x` and `//x` become `https://x`; other strings are returned as-is. */
export function toHttps(url: string | null | undefined): string | null {
  if (typeof url !== 'string') return null;
  const u = url.trim();
  if (!u) return null;
  if (u.startsWith('//')) return `https:${u}`;
  if (/^http:\/\//i.test(u)) return `https://${u.slice(7)}`;
  return u;
}

export function isCloudinaryUrl(url: string | null | undefined): boolean {
  return typeof url === 'string' && CLOUDINARY_RE.test(url.trim());
}

export function parseCloudinary(url: string | null | undefined): ParsedCloudinary | null {
  const u = toHttps(url);
  if (!u) return null;
  const m = CLOUDINARY_RE.exec(u);
  if (!m) return null;
  const segments = m[4].split('/');
  // Drop any leading transformation segments (we always re-add our own).
  while (segments.length > 1 && !VERSION_SEG.test(segments[0]) && TRANSFORM_SEG.test(segments[0])) segments.shift();
  return { cloud: m[2], type: m[3].toLowerCase() as 'image' | 'video', rest: segments.join('/') };
}

function build(p: ParsedCloudinary, transform: string, ext?: string): string {
  const rest = ext ? p.rest.replace(/\.[a-z0-9]+(\?.*)?$/i, `.${ext}`) : p.rest;
  return `https://res.cloudinary.com/${p.cloud}/${p.type}/upload/${transform}/${rest}`;
}

const clampDim = (n: number | undefined, fallback?: number) =>
  n && Number.isFinite(n) && n > 0 ? Math.min(Math.round(n), 2000) : fallback;

/**
 * Small image for lists: Cloudinary `w_<w>[,h_<h>],c_fill,f_auto,q_auto`. A Cloudinary VIDEO url yields its poster frame.
 * Unsplash URLs get `w=<w>` (and `h=` + `fit=crop` if a height is given). Everything else is returned unchanged (https-normalised).
 */
export function thumb(url: string | null | undefined, w = 400, h?: number): string | null {
  const u = toHttps(url);
  if (!u) return null;
  const p = parseCloudinary(u);
  const width = clampDim(w, 400)!;
  const height = clampDim(h);
  if (p) {
    if (p.type === 'video') return videoPoster(u, width);
    return build(p, `w_${width}${height ? `,h_${height}` : ''},c_fill,f_auto,q_auto`);
  }
  if (/^https:\/\/images\.unsplash\.com\//i.test(u)) {
    try {
      const x = new URL(u);
      x.searchParams.set('w', String(width));
      if (height) { x.searchParams.set('h', String(height)); x.searchParams.set('fit', 'crop'); }
      if (!x.searchParams.has('q')) x.searchParams.set('q', '70');
      if (!x.searchParams.has('auto')) x.searchParams.set('auto', 'format');
      return x.toString();
    } catch { return u; }
  }
  return u;
}

/** First-frame JPEG of a Cloudinary video (`so_0,f_jpg,w_<w>,q_auto`, `.jpg`). Non-video/non-Cloudinary input passes through. */
export function videoPoster(url: string | null | undefined, w = 720): string | null {
  const u = toHttps(url);
  if (!u) return null;
  const p = parseCloudinary(u);
  if (!p || p.type !== 'video') return u;
  return build(p, `so_0,f_jpg,w_${clampDim(w, 720)},q_auto`, 'jpg');
}

/** Smaller mp4 for mobile playback: `q_auto:good,w_720,vc_auto`. Non-video/non-Cloudinary input passes through. */
export function videoStream(url: string | null | undefined, w = 720): string | null {
  const u = toHttps(url);
  if (!u) return null;
  const p = parseCloudinary(u);
  if (!p || p.type !== 'video') return u;
  return build(p, `q_auto:good,w_${clampDim(w, 720)},vc_auto`, 'mp4');
}

/**
 * Renditions Cloudinary should build AT UPLOAD TIME for every public video (poster + 720p stream), so the first viewer
 * never waits ~4 s for an on-the-fly derivation. The strings MUST equal what videoStream()/videoPoster() put in URLs
 * (transformation + extension), otherwise Cloudinary treats them as different derived assets and derives again.
 */
export const VIDEO_EAGER_STREAM = 'q_auto:good,w_720,vc_auto';
export const VIDEO_EAGER_POSTER = 'so_0,f_jpg,w_720,q_auto';
/** `eager` upload param in Cloudinary's string form ("<transformation>/<format>" joined by "|"). */
export const VIDEO_EAGER_PARAM = `${VIDEO_EAGER_STREAM}/mp4|${VIDEO_EAGER_POSTER}/jpg`;

const VIDEO_EXT = /\.(mp4|mov|webm|m4v)(\?.*)?$/i;

/**
 * Walks a JSON-ish response tree (plain objects/arrays only) and ADDS derived media fields next to the stored ones.
 * Existing fields are never removed or changed, except a null `thumbnailUrl` next to a video being filled with its poster.
 *   - `{ videoUrl }` or `{ mediaType: 'VIDEO', mediaUrl }`  -> `posterUrl`, `streamUrl`, `thumbnailUrl` (if null)
 *   - `{ mediaType: 'IMAGE', mediaUrl }`                    -> `thumbnailUrl` (if null)
 *   - `{ logoUrl }` / `{ coverImage }`                      -> `logoThumbUrl` / `coverThumbUrl`
 *   - `{ images: string[] }`                                -> `thumbnailUrl` (if absent) = thumb of the first image
 *   - `{ imageUrl }` (banners, cuisines, order items)       -> `imageThumbUrl`
 * Idempotent, so it is safe on cached/shared objects.
 */
export function enrichMedia<T>(node: T, depth = 0): T {
  if (depth > 8 || node === null || typeof node !== 'object') return node;
  if (Array.isArray(node)) {
    for (const n of node) enrichMedia(n, depth + 1);
    return node;
  }
  const proto = Object.getPrototypeOf(node);
  if (proto !== Object.prototype && proto !== null) return node; // Date, Decimal, Buffer...
  const o = node as Record<string, any>;

  const videoUrl = typeof o.videoUrl === 'string' ? o.videoUrl : null;
  const mediaUrl = typeof o.mediaUrl === 'string' ? o.mediaUrl : null;
  const isVideoMedia = mediaUrl && (o.mediaType === 'VIDEO' || (o.mediaType === undefined && VIDEO_EXT.test(mediaUrl)));
  const video = videoUrl ?? (isVideoMedia ? mediaUrl : null);
  if (video) {
    const poster = videoPoster(video);
    if (poster) {
      if (o.posterUrl === undefined) o.posterUrl = poster;
      if (o.thumbnailUrl === null || o.thumbnailUrl === '') o.thumbnailUrl = thumb(poster, 480);
      if (o.streamUrl === undefined) o.streamUrl = videoStream(video);
    }
  } else if (mediaUrl && o.mediaType === 'IMAGE' && (o.thumbnailUrl === null || o.thumbnailUrl === '')) {
    o.thumbnailUrl = thumb(mediaUrl, 480);
  }
  if (typeof o.logoUrl === 'string' && o.logoThumbUrl === undefined) o.logoThumbUrl = thumb(o.logoUrl, 160);
  if (typeof o.coverImage === 'string' && o.coverThumbUrl === undefined) o.coverThumbUrl = thumb(o.coverImage, 640);
  if (typeof o.imageUrl === 'string' && o.imageThumbUrl === undefined) o.imageThumbUrl = thumb(o.imageUrl, 480);
  if (Array.isArray(o.images) && o.images.length && typeof o.images[0] === 'string' && o.thumbnailUrl === undefined) {
    o.thumbnailUrl = thumb(o.images[0], 400);
  }
  for (const k of Object.keys(o)) {
    const v = o[k];
    if (v !== null && typeof v === 'object') enrichMedia(v, depth + 1);
  }
  return node;
}
