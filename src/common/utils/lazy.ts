/**
 * Defers `require()` of a heavy SDK (firebase-admin ~50 ms, cloudinary ~60 ms, twilio ~80 ms, sentry ~70 ms,
 * swagger ~190 ms) until the first property access. On Vercel every cold start pays module load time, and most
 * requests never touch these SDKs. Property reads are forwarded to the real module; functions are bound to it.
 */
export function lazyModule<T extends object>(load: () => T): T {
  let mod: T | undefined;
  return new Proxy({} as T, {
    get(_t, prop) {
      mod ??= load();
      const v = (mod as any)[prop];
      return typeof v === 'function' ? v.bind(mod) : v;
    },
  });
}
