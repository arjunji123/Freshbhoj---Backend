import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { AuthService } from '../auth.service';

export interface JwtPayload {
  sub: string;    // userId
  phone: string;
  role: string;
  iat?: number;
  exp?: number;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    private readonly configService: ConfigService,
    private readonly authService: AuthService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: configService.get<string>('jwt.accessSecret'),
    });
  }

  async validate(payload: JwtPayload) {
    // Defence in depth: admin/kitchen tokens are never customer tokens.
    if ((payload as any).typ === 'admin' || (payload as any).aud) {
      throw new UnauthorizedException('Invalid token');
    }
    const user = await this.authService.validateUser(payload.sub);

    if (!user) {
      throw new UnauthorizedException('User not found or deactivated');
    }

    if (user.status === 'DELETED') {
      throw new UnauthorizedException('User not found or deactivated');
    }

    if (user.status === 'BANNED') {
      throw new UnauthorizedException('Your account has been suspended');
    }

    return user; // This is attached to request.user
  }
}
