import { createHash } from 'crypto';
import * as bcrypt from 'bcrypt';

/**
 * bcrypt silently ignores everything after the first 72 bytes. A JWT's first 72 bytes are the
 * (constant) header plus the start of the payload, so `bcrypt(rawJwt)` is IDENTICAL for every
 * refresh token a user ever gets: a revoked/rotated/logged-out token still "matched" any other
 * live session's stored hash. We therefore bcrypt a SHA-256 digest of the whole token.
 *
 * Tokens minted before this fix carry no `jti`; they keep the legacy raw compare so existing
 * sessions are not logged out by the deploy.
 */
export const refreshTokenDigest = (token: string): string => createHash('sha256').update(token).digest('base64');

export const hashRefreshToken = (token: string): Promise<string> => bcrypt.hash(refreshTokenDigest(token), 10);

/** `hasJti` = the (already signature-verified / decoded) token payload has a `jti`. */
export const matchesRefreshToken = (token: string, stored: string, hasJti: boolean): Promise<boolean> =>
  bcrypt.compare(hasJti ? refreshTokenDigest(token) : token, stored);
