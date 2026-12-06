import { CallHandler, ExecutionContext, HttpException, Injectable, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable, throwError } from 'rxjs';
import { catchError, mergeMap } from 'rxjs/operators';
import { resolveClientIp } from '../../../common/decorators/client-ip.decorator';
import { AUDIT_ACTION_KEY } from '../admin.constants';
import { adminActorStore } from '../core/admin-actor';
import { AdminAuditService, redact } from './admin-audit.service';

/** Records every non-GET admin request (applied by @AdminOnly()). */
@Injectable()
export class AdminAuditInterceptor implements NestInterceptor {
  constructor(
    private readonly audit: AdminAuditService,
    private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req0 = context.switchToHttp().getRequest();
    // Make the signed-in admin visible to AdminAuditService.log() anywhere below the handler (services included).
    if (req0.admin) {
      const actor = { id: req0.admin.adminId, name: req0.admin.name, role: req0.admin.role };
      return adminActorStore.run({ actor }, () => this.handle(context, next));
    }
    return this.handle(context, next);
  }

  private handle(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const req = http.getRequest();
    const res = http.getResponse();
    const method: string = req.method;
    if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return next.handle();

    const meta = this.reflector.getAllAndOverride<{ action: string; entityType?: string }>(
      AUDIT_ACTION_KEY,
      [context.getHandler(), context.getClass()],
    );
    const started = Date.now();
    const path: string = (req.originalUrl || req.url || '').split('?')[0];

    const write = (status: number) =>
      this.audit.log({
        action: meta?.action ?? `${method.toLowerCase()} ${path}`,
        entityType: meta?.entityType,
        entityId: req.params?.id ?? null,
        summary: `${method} ${path} -> ${status}`,
        metadata: {
          method,
          path,
          status,
          durationMs: Date.now() - started,
          params: redact(req.params),
          body: redact(req.body),
        },
        ip: resolveClientIp(req),
        actor: req.admin ? { id: req.admin.adminId, name: req.admin.name, role: req.admin.role } : undefined,
      });

    return next.handle().pipe(
      mergeMap(async (v) => {
        await write(res.statusCode);
        return v;
      }),
      catchError((err) => {
        const status = err instanceof HttpException ? err.getStatus() : 500;
        return new Observable<never>((sub) => {
          write(status).finally(() => sub.error(err));
        }).pipe(catchError((e) => throwError(() => e)));
      }),
    );
  }
}
