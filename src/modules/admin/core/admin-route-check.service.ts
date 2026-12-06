import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { AdminSecretGuard } from '../../../common/guards/admin-secret.guard';
import { ADMIN_PERM_KEY, ADMIN_PUBLIC_ROUTE_KEY, ADMIN_RESOURCE_KEY } from '../admin.constants';
import { AdminGuard } from './admin.guard';

/**
 * Pure check (unit-testable): returns the admin routes that are unguarded, and the guarded ones that resolve to no RBAC
 * permission (need `@AdminOnly('Area', 'resource')` on the controller or `@AdminPerm('resource:action')` on the route).
 */
export function findAdminRouteOffenders(controllers: any[]): { unguarded: string[]; noPermission: string[] } {
  const unguarded: string[] = [];
  const noPermission: string[] = [];
  for (const cls of controllers) {
    if (!cls) continue;
    const raw = Reflect.getMetadata(PATH_METADATA, cls);
    const base = (Array.isArray(raw) ? raw[0] : raw) ?? '';
    if (!/^\/?admin(\/|$)/.test(base)) continue;

    const classGuards: any[] = Reflect.getMetadata(GUARDS_METADATA, cls) ?? [];
    const classOk = classGuards.some((g) => g === AdminGuard || g === AdminSecretGuard);
    const legacy = classGuards.some((g) => g === AdminSecretGuard);
    const classPerm = Reflect.getMetadata(ADMIN_RESOURCE_KEY, cls) !== undefined || Reflect.getMetadata(ADMIN_PERM_KEY, cls) !== undefined;
    const proto = cls.prototype;
    for (const name of Object.getOwnPropertyNames(proto)) {
      const fn = proto[name];
      if (name === 'constructor' || typeof fn !== 'function') continue;
      if (Reflect.getMetadata(PATH_METADATA, fn) === undefined) continue; // not a route
      const routeGuards: any[] = Reflect.getMetadata(GUARDS_METADATA, fn) ?? [];
      const isPublic = Reflect.getMetadata(ADMIN_PUBLIC_ROUTE_KEY, fn) === true;
      const guarded = classOk || routeGuards.some((g) => g === AdminGuard);
      if (!guarded && !isPublic) unguarded.push(`${cls.name}.${name}`);
      else if (guarded && !legacy && !classPerm && Reflect.getMetadata(ADMIN_PERM_KEY, fn) === undefined) noPermission.push(`${cls.name}.${name}`);
    }
  }
  return { unguarded, noPermission };
}

/**
 * Startup assertion: every controller mounted under `admin` must have AdminGuard (class or route level), except routes
 * marked @AdminPublicRoute() (login) and the legacy V0 `admin/kitchen-accounts` controller (AdminSecretGuard), and every
 * guarded route must declare a permission. The app REFUSES TO BOOT otherwise.
 */
@Injectable()
export class AdminRouteCheckService implements OnApplicationBootstrap {
  constructor(private readonly discovery: DiscoveryService) {}

  onApplicationBootstrap() {
    const { unguarded, noPermission } = findAdminRouteOffenders(this.discovery.getControllers().map((w) => w.metatype));
    if (unguarded.length) throw new Error(`Unguarded admin routes (add @AdminOnly()): ${unguarded.join(', ')}`);
    if (noPermission.length) {
      throw new Error(
        `Admin routes without a permission (add a resource: @AdminOnly('Area', 'resource'), or @AdminPerm('resource:action') on the route): ${noPermission.join(', ')}`,
      );
    }
  }
}
