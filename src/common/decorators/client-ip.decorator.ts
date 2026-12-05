import { createParamDecorator, ExecutionContext } from '@nestjs/common';

/** Real client IP behind Vercel / a proxy: first hop of X-Forwarded-For, else the socket address. */
export function resolveClientIp(req: any): string {
  const xff = req?.headers?.['x-forwarded-for'];
  const first = (Array.isArray(xff) ? xff[0] : xff)?.split(',')[0]?.trim();
  return first || req?.ip || req?.socket?.remoteAddress || 'unknown';
}

export const ClientIp = createParamDecorator((_: unknown, ctx: ExecutionContext): string =>
  resolveClientIp(ctx.switchToHttp().getRequest()),
);
