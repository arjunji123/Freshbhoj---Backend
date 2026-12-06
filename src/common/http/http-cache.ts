import { CallHandler, ExecutionContext, Injectable, NestInterceptor, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash } from 'crypto';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';

/**
 * HTTP caching policy.
 *
 *  - Every 2xx GET/HEAD response gets a WEAK ETag computed over the body WITHOUT the envelope `timestamp`
 *    (see `weakEtag`, installed with `app.set('etag', weakEtag)`), so unchanged data revalidates to a bodiless 304.
 *  - `@PublicCache(...)` marks a user-independent GET as CDN-cacheable. It only takes effect for requests with NO
 *    `Authorization` header; a signed-in request to the same URL is personalised (isFollowing, isLiked ...) and is
 *    answered `private, no-cache`. `Vary: Authorization` keeps shared caches honest.
 *  - Any other authenticated GET is `private, no-cache` (browser/app may store it but must revalidate via the ETag).
 *  - Handlers that already set Cache-Control (admin `no-store`) are left alone.
 */
export interface PublicCacheOptions {
  /** Browser/app freshness in seconds (default 0 = always revalidate, usually a cheap 304). */
  maxAge?: number;
  /** CDN (Vercel edge) freshness in seconds. */
  sMaxAge: number;
  /** stale-while-revalidate window in seconds. */
  swr?: number;
}

export const PUBLIC_CACHE_KEY = 'http:publicCache';
export const PublicCache = (opts: PublicCacheOptions) => SetMetadata(PUBLIC_CACHE_KEY, opts);

/** Presets so policies stay consistent and easy to audit (see docs/PERFORMANCE.md "Caching rules"). */
export const CACHE_STATIC: PublicCacheOptions = { maxAge: 60, sMaxAge: 300, swr: 600 }; // config, catalog, legal
export const CACHE_LISTING: PublicCacheOptions = { maxAge: 0, sMaxAge: 30, swr: 120 }; // kitchens/meals lists + detail

/** Express `etag` setting: weak validator over the body minus the trailing `"timestamp":"..."` of the envelope. */
export function weakEtag(body: any, encoding?: string): string {
  const buf: Buffer = Buffer.isBuffer(body) ? body : Buffer.from(String(body), (encoding as BufferEncoding) || 'utf8');
  let end = buf.length;
  // Envelope key order is fixed: ...,"data":{...},"timestamp":"2026-12-06T17:43:00.544Z"}  (24-char ISO date)
  const tail = buf.subarray(Math.max(0, buf.length - 48)).toString('latin1');
  const m = /,"timestamp":"[^"]{20,30}"\}$/.exec(tail);
  if (m) end = buf.length - m[0].length;
  const hash = createHash('sha1').update(buf.subarray(0, end)).digest('base64').slice(0, 27);
  return `W/"${end.toString(16)}-${hash}"`;
}

export function publicCacheControl(o: PublicCacheOptions): string {
  return `public, max-age=${o.maxAge ?? 0}, s-maxage=${o.sMaxAge}${o.swr ? `, stale-while-revalidate=${o.swr}` : ''}`;
}

@Injectable()
export class HttpCacheInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const http = context.switchToHttp();
    const req = http.getRequest();
    if (!req || (req.method !== 'GET' && req.method !== 'HEAD')) return next.handle();
    const res = http.getResponse();
    const opts = this.reflector.getAllAndOverride<PublicCacheOptions | undefined>(PUBLIC_CACHE_KEY, [context.getHandler(), context.getClass()]);
    const authed = !!req.headers?.authorization;

    return next.handle().pipe(
      tap(() => {
        if (res.headersSent || res.getHeader('Cache-Control')) return;
        if (opts) {
          res.vary?.('Authorization');
          res.setHeader('Cache-Control', authed ? 'private, no-cache' : publicCacheControl(opts));
        } else if (authed) {
          res.setHeader('Cache-Control', 'private, no-cache');
        }
      }),
    );
  }
}
