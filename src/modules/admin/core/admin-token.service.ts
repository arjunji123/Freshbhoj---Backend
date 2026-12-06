import { Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHash, timingSafeEqual } from 'crypto';
import {
  ADMIN_AUDIENCE,
  ADMIN_TOKEN_TTL_SECONDS,
  ADMIN_TOKEN_TYP,
  MIN_ACCESS_CODE_LENGTH,
} from '../admin.constants';
import { ADMIN_ROLES, AdminRole } from './admin-permissions';

export interface AdminTokenPayload {
  sub: 'admin';
  role: AdminRole;
  typ: 'admin';
  aud: string;
  /** Staff account id. Absent on the owner (and on tokens issued before staff accounts existed = OWNER). */
  adminId?: string;
  /** Token version (see AdminAccount.tokenVersion / owner key). Absent = 0. */
  tv?: number;
  iat: number;
  exp: number;
}

@Injectable()
export class AdminTokenService {
  private readonly jwt = new JwtService({});

  constructor(private readonly config: ConfigService) {}

  private accessCode(): string | undefined {
    return process.env.ADMIN_ACCESS_CODE;
  }

  /** Fail-closed: admin is only on when a >=24 char code is configured. */
  isConfigured(): boolean {
    const c = this.accessCode();
    return !!c && c.length >= MIN_ACCESS_CODE_LENGTH;
  }

  assertConfigured(): void {
    if (!this.isConfigured()) {
      throw new ServiceUnavailableException({
        message: 'Admin access is not configured on this server',
        code: 'ADMIN_NOT_CONFIGURED',
      });
    }
  }

  private secret(): string {
    return (
      process.env.ADMIN_JWT_SECRET ||
      `${this.config.get<string>('jwt.accessSecret')}:admin`
    );
  }

  /** Constant-time comparison of SHA-256 digests (equal length, no length leak). */
  codeMatches(candidate: string): boolean {
    const a = createHash('sha256').update(candidate, 'utf8').digest();
    const b = createHash('sha256').update(this.accessCode() ?? '', 'utf8').digest();
    return timingSafeEqual(a, b);
  }

  issue(who: { role: AdminRole; adminId?: string; tv?: number } = { role: 'OWNER' }): { token: string; expiresAt: string; expiresInSeconds: number } {
    const token = this.jwt.sign(
      { sub: 'admin', role: who.role, typ: ADMIN_TOKEN_TYP, ...(who.adminId && { adminId: who.adminId }), tv: who.tv ?? 0 },
      {
        secret: this.secret(),
        algorithm: 'HS256',
        audience: ADMIN_AUDIENCE,
        expiresIn: ADMIN_TOKEN_TTL_SECONDS,
      },
    );
    const { exp } = this.jwt.decode(token) as { exp: number };
    return {
      token,
      expiresAt: new Date(exp * 1000).toISOString(),
      expiresInSeconds: ADMIN_TOKEN_TTL_SECONDS,
    };
  }

  verify(token: string): AdminTokenPayload {
    let p: AdminTokenPayload;
    try {
      p = this.jwt.verify<AdminTokenPayload>(token, {
        secret: this.secret(),
        algorithms: ['HS256'],
        audience: ADMIN_AUDIENCE,
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired admin token');
    }
    const roleOk = ADMIN_ROLES.includes(p.role);
    // A non-owner token MUST name its staff account; an owner token must not.
    const shapeOk = p.role === 'OWNER' ? !p.adminId : !!p.adminId;
    if (p.typ !== ADMIN_TOKEN_TYP || p.sub !== 'admin' || !roleOk || !shapeOk) {
      throw new UnauthorizedException('Invalid or expired admin token');
    }
    return p;
  }
}
