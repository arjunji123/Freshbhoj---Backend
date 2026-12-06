/**
 * Tiny in-memory TTL cache with in-flight de-duplication, for read-mostly reference data
 * (categories, cuisines, config, FAQs, legal, banners). Per process: on serverless each warm instance has its own
 * copy, so keep TTLs short (30-60 s) and call `invalidate*` from admin write paths for same-instance immediacy.
 * Cached values are shared references: never mutate them (the media enricher only adds idempotent fields).
 */
interface Entry<T> { value?: T; expires: number; pending?: Promise<T> }

export class TtlCache {
  private store = new Map<string, Entry<any>>();
  constructor(private readonly maxEntries = 500) {}

  async getOrSet<T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<T> {
    if (process.env.TTL_CACHE_DISABLED === 'true') return loader();
    const now = Date.now();
    const hit = this.store.get(key);
    if (hit) {
      if (hit.pending) return hit.pending;
      if (hit.expires > now) return hit.value as T;
    }
    const pending = loader().then(
      (value) => {
        this.store.set(key, { value, expires: Date.now() + ttlMs });
        return value;
      },
      (err) => {
        this.store.delete(key);
        throw err;
      },
    );
    this.store.set(key, { expires: 0, pending });
    if (this.store.size > this.maxEntries) this.evict();
    return pending;
  }

  /** Drop every key starting with `prefix` (or everything when omitted). */
  invalidate(prefix = ''): void {
    for (const k of [...this.store.keys()]) if (k.startsWith(prefix)) this.store.delete(k);
  }

  size(): number { return this.store.size; }

  private evict() {
    const now = Date.now();
    for (const [k, v] of this.store) if (!v.pending && v.expires <= now) this.store.delete(k);
    while (this.store.size > this.maxEntries) this.store.delete(this.store.keys().next().value as string);
  }
}

/** Shared instance used by the discovery/config/legal services. */
export const refCache = new TtlCache();

/** Short-lived cache for heavy admin aggregates (dashboard KPIs, stats, payment summaries). */
export const adminAggCache = new TtlCache(200);
/** ADMIN_AGG_CACHE_MS (default 15000; 0 disables, the test suite sets 0 so fixtures show up instantly). */
export function adminAgg<T>(key: string, loader: () => Promise<T>): Promise<T> {
  const ttl = Number(process.env.ADMIN_AGG_CACHE_MS ?? 15_000);
  return ttl > 0 ? adminAggCache.getOrSet(key, ttl, loader) : loader();
}
