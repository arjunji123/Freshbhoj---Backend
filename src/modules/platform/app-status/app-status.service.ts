import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';

export const APP_STATUS_KEY = 'platform.appStatus';
const CACHE_TTL_MS = 15_000;

export type UpdateMode = 'SOFT' | 'FORCE';
export interface PlatformVersions {
  minVersion: string | null;
  latestVersion: string | null;
  /** What happens when the app is older than `latestVersion` (older than `minVersion` always blocks). */
  updateMode: UpdateMode;
  storeUrl: string | null;
}
export interface AppStatusSettings {
  maintenance: { enabled: boolean; message: string; endsAt: string | null };
  android: PlatformVersions;
  ios: PlatformVersions;
}

const EMPTY_PLATFORM: PlatformVersions = { minVersion: null, latestVersion: null, updateMode: 'SOFT', storeUrl: null };
export const DEFAULT_MAINTENANCE_MESSAGE = 'FreshBhoj is getting a quick upgrade. We will be back shortly.';
export const DEFAULT_SETTINGS: AppStatusSettings = {
  maintenance: { enabled: false, message: DEFAULT_MAINTENANCE_MESSAGE, endsAt: null },
  android: { ...EMPTY_PLATFORM },
  ios: { ...EMPTY_PLATFORM },
};

/** Compare dotted numeric versions ("1.10.2" > "1.9"). Missing parts count as 0. Returns -1 | 0 | 1. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

@Injectable()
export class AppStatusService {
  private readonly logger = new Logger(AppStatusService.name);
  private cache: { at: number; value: AppStatusSettings } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  invalidate() { this.cache = null; }

  /** Stored settings merged over defaults (admin view). Never throws: on DB failure the last good value (or defaults) is used. */
  async getSettings(force = false): Promise<AppStatusSettings> {
    if (!force && this.cache && Date.now() - this.cache.at < CACHE_TTL_MS) return this.cache.value;
    try {
      const row = await this.prisma.appConfig.findUnique({ where: { key: APP_STATUS_KEY } });
      const stored = (row?.value ?? {}) as Partial<AppStatusSettings>;
      const value: AppStatusSettings = {
        maintenance: { ...DEFAULT_SETTINGS.maintenance, ...(stored.maintenance ?? {}) },
        android: { ...EMPTY_PLATFORM, ...(stored.android ?? {}) },
        ios: { ...EMPTY_PLATFORM, ...(stored.ios ?? {}) },
      };
      this.cache = { at: Date.now(), value };
      return value;
    } catch (e: any) {
      this.logger.error(`app status load failed: ${e?.message}`);
      return this.cache?.value ?? DEFAULT_SETTINGS; // fail open
    }
  }

  async save(settings: AppStatusSettings) {
    await this.prisma.appConfig.upsert({
      where: { key: APP_STATUS_KEY }, create: { key: APP_STATUS_KEY, value: settings as any }, update: { value: settings as any },
    });
    this.invalidate();
    return this.getSettings(true);
  }

  /** Maintenance is active when switched on and the optional scheduled end has not passed. */
  isMaintenanceActive(s: AppStatusSettings, now = Date.now()): boolean {
    if (!s.maintenance.enabled) return false;
    if (s.maintenance.endsAt && new Date(s.maintenance.endsAt).getTime() <= now) return false;
    return true;
  }

  async isMaintenanceOn(): Promise<boolean> {
    return this.isMaintenanceActive(await this.getSettings());
  }

  /** Public, no-auth payload. Contains nothing admin-only. */
  async getPublicStatus() {
    const s = await this.getSettings();
    const active = this.isMaintenanceActive(s);
    const pub = (p: PlatformVersions) => ({ minVersion: p.minVersion, latestVersion: p.latestVersion, updateMode: p.updateMode, storeUrl: p.storeUrl });
    return {
      maintenance: { active, message: active ? s.maintenance.message : null, endsAt: active ? s.maintenance.endsAt : null },
      platforms: { android: pub(s.android), ios: pub(s.ios) },
      serverTime: new Date().toISOString(),
    };
  }
}
