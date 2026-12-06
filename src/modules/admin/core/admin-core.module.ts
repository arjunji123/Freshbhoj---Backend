import { Global, Module } from '@nestjs/common';
import { AdminTokenService } from './admin-token.service';
import { AdminGuard } from './admin.guard';
import { AdminAuditService } from '../audit/admin-audit.service';
import { AdminAuditInterceptor } from '../audit/admin-audit.interceptor';

/** Global so any admin sub-module can use @AdminOnly() with no extra imports. */
@Global()
@Module({
  providers: [AdminTokenService, AdminGuard, AdminAuditService, AdminAuditInterceptor],
  exports: [AdminTokenService, AdminGuard, AdminAuditService, AdminAuditInterceptor],
})
export class AdminCoreModule {}
