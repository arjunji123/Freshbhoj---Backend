import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'crypto';
import { promisify } from 'util';
import { STAFF_CODE_PREFIX } from '../admin.constants';

type ScryptOpts = { N: number; r: number; p: number; maxmem: number };
const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: ScryptOpts) => Promise<Buffer>;

/** scrypt cost: ~50-100 ms per check, 16 MiB. Cost is bounded because the code carries a lookup id, so one login = ONE hash. */
const N = 16384;
const R = 8;
const P = 1;
const KEYLEN = 32;
const MAXMEM = 64 * 1024 * 1024;

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no look-alikes (0/o, 1/l/i)
function randomId(len: number): string {
  const b = randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += ALPHABET[b[i] % ALPHABET.length];
  return out;
}

export interface GeneratedCode {
  code: string;
  prefix: string;
  hash: string;
}

/** `fba_<10 char non-secret lookup id>_<32 char secret (24 random bytes, base64url)>`. Shown once, never stored. */
export async function generateStaffCode(): Promise<GeneratedCode> {
  const prefix = randomId(10);
  const secret = randomBytes(24).toString('base64url');
  return { code: `${STAFF_CODE_PREFIX}${prefix}_${secret}`, prefix, hash: await hashSecret(secret) };
}

export async function hashSecret(secret: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(secret, salt, KEYLEN, { N, r: R, p: P, maxmem: MAXMEM });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

/** Constant-time check of a secret against a stored hash. Never throws. */
export async function verifySecret(secret: string, stored: string): Promise<boolean> {
  try {
    const [alg, n, r, p, salt, key] = stored.split('$');
    if (alg !== 'scrypt') return false;
    const expected = Buffer.from(key, 'base64');
    const got = await scrypt(secret, Buffer.from(salt, 'base64'), expected.length, { N: +n, r: +r, p: +p, maxmem: MAXMEM });
    return got.length === expected.length && timingSafeEqual(got, expected);
  } catch {
    return false;
  }
}

/** Split a candidate into lookup id + secret, or null when it is not shaped like a staff code. */
export function parseStaffCode(code: string): { prefix: string; secret: string } | null {
  const m = /^fba_([a-z0-9]{10})_([A-Za-z0-9_-]{16,64})$/.exec(code.trim());
  return m ? { prefix: m[1], secret: m[2] } : null;
}

/** Unknown-prefix logins burn one hash too, so response time does not reveal which lookup ids exist. */
let dummy: Promise<string> | undefined;
export async function burnDummyVerify(secret: string): Promise<void> {
  dummy ??= hashSecret('dummy-secret-for-constant-time');
  await verifySecret(secret, await dummy);
}
