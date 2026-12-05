/**
 * Kitchen usernames: the unique @handle shown under a kitchen's name and under its story circle.
 * Stored lowercase. Letters, digits, `.` and `_`; 3-30 chars; starts and ends with a letter/digit;
 * no `..` / `__` / `._` / `_.` runs.
 */
export const USERNAME_MIN = 3;
export const USERNAME_MAX = 30;
export const USERNAME_PATTERN = /^[a-z0-9](?:[a-z0-9]|[._](?=[a-z0-9]))*$/;

/** Names nobody but FreshBhoj itself should be able to claim. */
const RESERVED = new Set([
  'freshbhoj', 'fresh.bhoj', 'fresh_bhoj', 'bhoj', 'bhoju', 'bhojfit', 'bhoj.fit', 'bhoj_fit', 'bhojai',
  'admin', 'administrator', 'support', 'help', 'official', 'team', 'staff', 'moderator', 'root',
  'system', 'api', 'www', 'app', 'null', 'undefined', 'kitchen', 'kitchens', 'partner', 'partners',
  'delivery', 'orders', 'order', 'wallet', 'coins', 'stories', 'reels', 'verified',
]);

export const normalizeUsername = (raw: string): string => raw.trim().toLowerCase().replace(/^@/, '');

/** Returns a human-readable reason when the username is unusable, else `null`. Format only — uniqueness is checked against the DB. */
export function usernameProblem(username: string): string | null {
  if (username.length < USERNAME_MIN) return `Username must be at least ${USERNAME_MIN} characters`;
  if (username.length > USERNAME_MAX) return `Username can be at most ${USERNAME_MAX} characters`;
  if (!/^[a-z0-9._]+$/.test(username)) return 'Use only letters, numbers, dots and underscores';
  if (!/^[a-z0-9]/.test(username)) return 'Username must start with a letter or number';
  if (!/[a-z0-9]$/.test(username)) return 'Username must end with a letter or number';
  if (/[._]{2}/.test(username)) return 'No two dots or underscores in a row';
  if (!USERNAME_PATTERN.test(username)) return 'That username format is not allowed';
  if (RESERVED.has(username)) return 'That username is reserved';
  return null;
}
