import { BadRequestException, CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';

/**
 * PostgreSQL text columns cannot contain U+0000: Prisma surfaces it as an unhandled query
 * error, i.e. an HTTP 500 for any `?q=%00` or `{"name":"a\u0000"}`. It is never legitimate
 * input, so reject it up-front with a 400 (runs after body/query parsing, before validation pipes).
 */
@Injectable()
export class RejectNullBytesInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    if (context.getType() === 'http') {
      const req = context.switchToHttp().getRequest();
      if (hasNullByte(req.query) || hasNullByte(req.body) || hasNullByte(req.params)) {
        throw new BadRequestException('Request contains an invalid character');
      }
    }
    return next.handle();
  }
}

export function hasNullByte(value: unknown, depth = 0): boolean {
  if (typeof value === 'string') return value.includes('\u0000');
  if (depth > 12 || value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((v) => hasNullByte(v, depth + 1));
  for (const [k, v] of Object.entries(value as object)) {
    if (k.includes('\u0000') || hasNullByte(v, depth + 1)) return true;
  }
  return false;
}
