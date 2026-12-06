import { Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { AdminSecretGuard } from '../../../common/guards/admin-secret.guard';
import { ADMIN_PUBLIC_ROUTE_KEY } from '../admin.constants';
import { AdminGuard } from './admin.guard';

/**
 * Startup assertion: every controller mounted under `admin` must have AdminGuard
 * (class or route level), except routes marked @AdminPublicRoute() (login) and
 * the legacy V0 `admin/kitchen-accounts` controller (AdminSecretGuard).
 * The app REFUSES TO BOOT if a route is unguarded.
 */
@Injectable()
export class AdminRouteCheckService implements OnApplicationBootstrap {
  constructor(private readonly discovery: DiscoveryService) {}

  onApplicationBootstrap() {
    const offenders: string[] = [];
    for (const w of this.discovery.getControllers()) {
      const cls = w.metatype as any;
      if (!cls) continue;
      const raw = Reflect.getMetadata(PATH_METADATA, cls);
      const base = (Array.isArray(raw) ? raw[0] : raw) ?? '';
      if (!/^\/?admin(\/|$)/.test(base)) continue;

      const classGuards: any[] = Reflect.getMetadata(GUARDS_METADATA, cls) ?? [];
      const classOk = classGuards.some((g) => g === AdminGuard || g === AdminSecretGuard);
      const proto = cls.prototype;
      for (const name of Object.getOwnPropertyNames(proto)) {
        const fn = proto[name];
        if (name === 'constructor' || typeof fn !== 'function') continue;
        if (Reflect.getMetadata(PATH_METADATA, fn) === undefined) continue; // not a route
        const routeGuards: any[] = Reflect.getMetadata(GUARDS_METADATA, fn) ?? [];
        const ok =
          classOk ||
          routeGuards.some((g) => g === AdminGuard) ||
          Reflect.getMetadata(ADMIN_PUBLIC_ROUTE_KEY, fn) === true;
        if (!ok) offenders.push(`${cls.name}.${name}`);
      }
    }
    if (offenders.length) {
      throw new Error(
        `Unguarded admin routes (add @AdminOnly()): ${offenders.join(', ')}`,
      );
    }
  }
}
