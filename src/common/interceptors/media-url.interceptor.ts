import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { enrichMedia } from '../utils/media-url';

/**
 * Adds derived thumbnail / poster fields (see utils/media-url.ts) to every customer-facing JSON GET response.
 * Purely additive. Admin and partner portals keep their raw payloads (they show originals and care about size).
 * Must sit right BEFORE TransformInterceptor in the global list so it sees the enveloped `{ data }`.
 */
@Injectable()
export class MediaUrlInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const req = context.switchToHttp().getRequest();
    const path = String(req?.originalUrl ?? req?.url ?? '');
    const skip = req?.method !== 'GET' || /\/(admin|partner|cron|invoices)(\/|\?|$)/.test(path);
    return next.handle().pipe(
      map((body) => {
        if (skip || !body || typeof body !== 'object' || body.data === undefined) return body;
        enrichMedia(body.data);
        return body;
      }),
    );
  }
}
