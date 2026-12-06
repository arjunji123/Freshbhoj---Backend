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

export interface AdminTokenPayload {
  sub: 'admin';
  role: 'OWNER';
  typ: 'admin';
  aud: string;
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

  issue(): { token: string; expiresAt: string; expiresInSeconds: number } {
    const token = this.jwt.sign(
      { sub: 'admin', role: 'OWNER', typ: ADMIN_TOKEN_TYP },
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
    if (p.typ !== ADMIN_TOKEN_TYP || p.role !== 'OWNER' || p.sub !== 'admin') {
      throw new UnauthorizedException('Invalid or expired admin token');
    }
    return p;
  }
}
