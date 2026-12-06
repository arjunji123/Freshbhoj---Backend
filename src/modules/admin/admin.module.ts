import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { AdminCoreModule } from './core/admin-core.module';
import { AdminNoStoreMiddleware } from './core/admin-no-store.middleware';
import { AdminRouteCheckService } from './core/admin-route-check.service';
import { AdminAuthModule } from './auth/admin-auth.module';
import { AdminAuditModule } from './audit/admin-audit.module';
import { AdminKitchensModule } from './kitchens/admin-kitchens.module';
import { AdminUsersModule } from './users/admin-users.module';
import { AdminOrdersModule } from './orders/admin-orders.module';
import { AdminPaymentsModule } from './payments/admin-payments.module';
import { AdminCatalogModule } from './catalog/admin-catalog.module';
import { AdminContentModule } from './content/admin-content.module';
import { AdminSubscriptionsModule } from './subscriptions/admin-subscriptions.module';
import { AdminDashboardModule } from './dashboard/admin-dashboard.module';
import { AdminPlatformModule } from './platform/admin-platform.module';
import { AdminBroadcastsModule } from './broadcasts/admin-broadcasts.module';
import { AdminStaffModule } from './staff/admin-staff.module';
import { AdminBhojAiModule } from './bhojai/admin-bhojai.module';
import { AdminSecurityModule } from './security/admin-security.module';
import { AdminLedgerModule } from './ledger/admin-ledger.module';

/**
 * Swagger's `include` only walks controllers declared directly in a module, so the
 * admin docs list every sub-module. ADD NEW ADMIN SUB-MODULES HERE TOO.
 */
export const ADMIN_SWAGGER_MODULES = [
  AdminAuthModule,
  AdminAuditModule,
  AdminDashboardModule,
  AdminKitchensModule,
  AdminUsersModule,
  AdminOrdersModule,
  AdminPaymentsModule,
  AdminCatalogModule,
  AdminContentModule,
  AdminSubscriptionsModule,
  AdminPlatformModule,
  AdminStaffModule,
  AdminBhojAiModule,
  AdminSecurityModule,
  AdminLedgerModule,
  AdminBroadcastsModule,
];

/** Owner admin API root. Add new feature sub-modules to `imports`. */
@Module({
  imports: [
    DiscoveryModule,
    AdminCoreModule,
    AdminAuthModule,
    AdminAuditModule,
    AdminDashboardModule,
    AdminKitchensModule,
    AdminUsersModule,
    AdminOrdersModule,
    AdminPaymentsModule,
    AdminCatalogModule,
    AdminContentModule,
    AdminSubscriptionsModule,
    AdminPlatformModule,
    AdminStaffModule,
    AdminBhojAiModule,
    AdminSecurityModule,
    AdminLedgerModule,
    AdminBroadcastsModule,
  ],
  providers: [AdminRouteCheckService],
})
export class AdminModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(AdminNoStoreMiddleware).forRoutes('admin/*');
  }
}
