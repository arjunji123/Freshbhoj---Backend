/**
 * In-memory view of owner-editable config (`app_configs` table), kept in sync by
 * AppConfigService. Sync getters let hot paths (pricing, support contacts) stay
 * synchronous. Missing key => caller falls back to its built-in default / env.
 */
const overrides = new Map<string, unknown>();

export function setRuntimeOverrides(values: Record<string, unknown>) {
  overrides.clear();
  for (const [k, v] of Object.entries(values)) overrides.set(k, v);
}

export function getRuntimeOverride<T = unknown>(key: string): T | undefined {
  return overrides.get(key) as T | undefined;
}
