import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { RateLimitService } from '../../../redis/rate-limit.service';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../prisma/prisma.service';
import { RedisService } from '../../../redis/redis.service';
import { SmsService } from './sms.service';
import { ReferralService } from '../../platform/referral/referral.service';
import { User, OtpPurpose, UserStatus } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { randomInt, randomUUID } from 'crypto';
import { hashRefreshToken, matchesRefreshToken } from '../../../common/utils/token-hash';
import { v4 as uuidv4 } from 'uuid';
import { normalizePhone } from '../../../common/utils/phone';
import { getReviewerOtp } from '../../../common/utils/reviewer-phones';

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresIn: number; // seconds
}

export interface OtpSendResult {
  message: string;
  expiresInMinutes: number;
  /** Only returned in dev mode */
  devOtp?: string;
}

export interface VerifyOtpResult {
  isNewUser: boolean;
  user: Partial<User>;
  tokens: TokenPair;
  message: string;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  // OTP rate limit: 5 SMS per phone per hour
  private readonly SMS_RATE_LIMIT = 5;
  private readonly SMS_RATE_WINDOW_SECONDS = 3600;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly rateLimit: RateLimitService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly smsService: SmsService,
    private readonly referralService: ReferralService,
  ) {}

  // ──────────────────────────────────────────────────────────────────────────
  // SEND OTP
  // ──────────────────────────────────────────────────────────────────────────

  async sendOtp(rawPhone: string, ip = 'unknown'): Promise<OtpSendResult> {
    const phone = normalizePhone(rawPhone);

    await this.rateLimit.assertOtpSendAllowed('customer', phone, ip);

    const isDevMode = this.configService.get<boolean>('app.otp.devMode', true);
    const otpLength = this.configService.get<number>('app.otp.length', 6);
    const expiryMinutes = this.configService.get<number>('app.otp.expiryMinutes', 10);

    // A whitelisted app-store-reviewer number always gets the same fixed OTP,
    // so reviewers don't need real SMS access — every other number is
    // unaffected and still gets a real, random, SMS-delivered OTP.
    const reviewerOtp = getReviewerOtp(phone, this.configService.get<string>('app.otp.reviewerPhones'));
    const otp = reviewerOtp ?? (isDevMode ? '123456' : this.generateOtp(otpLength));

    // Hash OTP before storing
    const hashedOtp = await bcrypt.hash(otp, 10);

    // Store in Redis (TTL = expiry minutes * 60)
    const ttlSeconds = expiryMinutes * 60;
    await this.redis.setOtp(phone, hashedOtp, ttlSeconds);

    // Also log in DB for audit trail
    const existingUser = await this.prisma.user.findUnique({ where: { phone } });
    await this.prisma.otpLog.create({
      data: {
        phone,
        otp: hashedOtp,
        purpose: OtpPurpose.LOGIN,
        expiresAt: new Date(Date.now() + ttlSeconds * 1000),
        userId: existingUser?.id ?? null,
        ipAddress: ip === 'unknown' ? null : ip.slice(0, 64),
      },
    });

    // Send SMS — skip for a reviewer number, they already know the fixed code.
    if (!reviewerOtp) {
      await this.smsService.sendOtp(phone, otp);
    }

    const result: OtpSendResult = {
      message: 'OTP sent successfully',
      expiresInMinutes: expiryMinutes,
    };

    if (isDevMode) {
      result.devOtp = otp;
    }

    return result;
  }

  // ──────────────────────────────────────────────────────────────────────────
  // ACCOUNT TYPE DETECTION
  // Lets the app's single login screen route to the kitchen or customer OTP
  // flow before sending any OTP. A kitchen account existing for the phone
  // always wins — a kitchen owner never sees the customer flow by accident.
  // ──────────────────────────────────────────────────────────────────────────

  async getAccountType(rawPhone: string): Promise<{ accountType: 'KITCHEN' | 'CUSTOMER' }> {
    const phone = normalizePhone(rawPhone);
    const kitchenAccount = await this.prisma.kitchenAccount.findUnique({
      where: { phone },
      select: { id: true },
    });
    return { accountType: kitchenAccount ? 'KITCHEN' : 'CUSTOMER' };
  }

  /**
   * Unified sign-in lookup. Reveals whether a number is registered, so it is
   * heavily rate limited (per IP and per phone) and returns only coarse flags.
   * Deleted accounts count as absent; banned/suspended ones set `isBlocked`.
   */
  async identify(rawPhone: string, ip = 'unknown'): Promise<{
    isUser: boolean;
    isKitchen: boolean;
    isBlocked: boolean;
    kitchenStatus?: string;
  }> {
    const phone = normalizePhone(rawPhone);
    await this.rateLimit.consumeOrThrow('identify-ip:' + ip, 30, 600, 'Too many lookups from this network. Please try again later.');
    await this.rateLimit.consumeOrThrow('identify:' + phone, 10, 600, 'Too many attempts for this number. Please wait a few minutes.');

    const [user, kitchen] = await Promise.all([
      this.prisma.user.findUnique({ where: { phone }, select: { status: true } }),
      this.prisma.kitchenAccount.findUnique({ where: { phone }, select: { status: true } }),
    ]);
    const isUser = !!user && user.status !== UserStatus.DELETED;
    const isKitchen = !!kitchen && kitchen.status !== 'DELETED';
    const isBlocked =
      (isUser && user!.status === UserStatus.BANNED) || (isKitchen && kitchen!.status === 'SUSPENDED');
    return {
      isUser,
      isKitchen,
      isBlocked,
      ...(isKitchen && { kitchenStatus: kitchen!.status }),
    };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // ACCOUNT DELETION (self-serve, no human in the loop)
  // Powers the public /delete-account web page required by Play Store's
  // "Sign in details" data-safety declaration. Proving phone ownership via
  // OTP is the same trust level as logging in, so this needs no prior
  // session/token — a user can request deletion even if signed out.
  // ──────────────────────────────────────────────────────────────────────────

  async requestAccountDeletion(rawPhone: string, ip = 'unknown'): Promise<OtpSendResult> {
    const phone = normalizePhone(rawPhone);

    await this.rateLimit.assertOtpSendAllowed('customer-del', phone, ip);

    const isDevMode = this.configService.get<boolean>('app.otp.devMode', true);
    const otpLength = this.configService.get<number>('app.otp.length', 6);
    const expiryMinutes = this.configService.get<number>('app.otp.expiryMinutes', 10);

    const reviewerOtp = getReviewerOtp(phone, this.configService.get<string>('app.otp.reviewerPhones'));
    const otp = reviewerOtp ?? (isDevMode ? '123456' : this.generateOtp(otpLength));
    const hashedOtp = await bcrypt.hash(otp, 10);
    const ttlSeconds = expiryMinutes * 60;

    // Deliberately doesn't reveal whether an account exists for this number —
    // same OTP-request motions either way, so the response can't be used to
    // enumerate real accounts.
    const user = await this.prisma.user.findUnique({ where: { phone } });
    await this.prisma.otpLog.create({
      data: {
        phone,
        otp: hashedOtp,
        purpose: OtpPurpose.ACCOUNT_DELETION,
        expiresAt: new Date(Date.now() + ttlSeconds * 1000),
        userId: user?.id ?? null,
        ipAddress: ip === 'unknown' ? null : ip.slice(0, 64),
      },
    });

    if (!reviewerOtp) {
      await this.smsService.sendOtp(phone, otp);
    }

    const result: OtpSendResult = {
      message: 'If this number has a FreshBhoj account, a verification code has been sent.',
      expiresInMinutes: expiryMinutes,
    };
    if (isDevMode) result.devOtp = otp;
    return result;
  }

  async confirmAccountDeletion(rawPhone: string, otp: string, ip = 'unknown'): Promise<{ message: string }> {
    const phone = normalizePhone(rawPhone);
    const maxAttempts = this.configService.get<number>('app.otp.maxAttempts', 5);
    const expiryMinutes = this.configService.get<number>('app.otp.expiryMinutes', 10);
    await this.rateLimit.assertOtpVerifyAllowed('customer-del', phone, ip, maxAttempts);

    const otpLog = await this.prisma.otpLog.findFirst({
      where: { phone, purpose: OtpPurpose.ACCOUNT_DELETION, isUsed: false, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    if (!otpLog) {
      throw new BadRequestException('Code expired or not found. Please request a new one.');
    }
    if (!(await bcrypt.compare(otp, otpLog.otp))) {
      const left = await this.rateLimit.recordOtpFailure('customer-del', phone, ip, maxAttempts);
      throw new UnauthorizedException(left > 0 ? `Invalid code. ${left} attempt(s) remaining.` : 'Invalid code. Too many attempts - please try again later.');
    }
    await this.rateLimit.clearOtpFailures('customer-del', phone);

    await this.prisma.otpLog.update({ where: { id: otpLog.id }, data: { isUsed: true } });

    const user = await this.prisma.user.findUnique({ where: { phone } });

    // Same "don't reveal whether an account existed" principle as the request
    // step — a phone with no account (or already deleted) still reports success.
    if (user && user.status !== UserStatus.DELETED) {
      // A legacy kitchen-owner link needs a human to reassign/close the
      // listing first — never silently scrub the account under it.
      const ownedKitchenCount = await this.prisma.kitchen.count({ where: { ownerId: user.id } });
      if (ownedKitchenCount > 0) {
        throw new BadRequestException(
          'This account owns a kitchen listing. Please contact support to close it before deleting your account.',
        );
      }

      await this.prisma.$transaction([
        this.prisma.address.deleteMany({ where: { userId: user.id } }),
        this.prisma.savedCard.deleteMany({ where: { userId: user.id } }),
        this.prisma.favorite.deleteMany({ where: { userId: user.id } }),
        this.prisma.kitchenFollow.deleteMany({ where: { userId: user.id } }),
        this.prisma.reelLike.deleteMany({ where: { userId: user.id } }),
        this.prisma.reelSave.deleteMany({ where: { userId: user.id } }),
        this.prisma.kitchenStoryLike.deleteMany({ where: { userId: user.id } }),
        this.prisma.kitchenStoryView.deleteMany({ where: { userId: user.id } }),
        this.prisma.notificationPreference.deleteMany({ where: { userId: user.id } }),
        this.prisma.refreshToken.deleteMany({ where: { userId: user.id } }),
        this.prisma.deviceToken.deleteMany({ where: { userId: user.id } }),
        this.prisma.customerNotification.deleteMany({ where: { userId: user.id } }),
        this.prisma.cart.deleteMany({ where: { userId: user.id } }),
        this.prisma.otpLog.deleteMany({ where: { phone } }),
        this.prisma.user.update({
          where: { id: user.id },
          data: {
            // `phone` stays unique but is scrubbed — frees the real number up
            // for reuse and makes the account unreachable via OTP forever.
            phone: `deleted:${user.id}`,
            fullName: null,
            email: null,
            profileImage: null,
            address: null,
            city: null,
            state: null,
            pincode: null,
            latitude: null,
            longitude: null,
            fcmToken: null,
            isPhoneVerified: false,
            status: UserStatus.DELETED,
          },
        }),
      ]);

      // Orders/reviews/coin transactions are deliberately kept (now under an
      // anonymized account) — kitchens and accounting have a legitimate
      // retention need for completed-transaction records.
      this.logger.log(`Account deleted (self-serve): ${user.id}`);
    }

    return { message: 'Your account and personal data have been deleted.' };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // VERIFY OTP
  // ──────────────────────────────────────────────────────────────────────────

  async verifyOtp(rawPhone: string, otp: string, ip = 'unknown'): Promise<VerifyOtpResult> {
    const phone = normalizePhone(rawPhone);
    const maxAttempts = this.configService.get<number>('app.otp.maxAttempts', 5);
    const expiryMinutes = this.configService.get<number>('app.otp.expiryMinutes', 10);
    await this.rateLimit.assertOtpVerifyAllowed('customer', phone, ip, maxAttempts);

    // Fallback to reading from Database OTP log (because Redis is disabled)
    const otpLog = await this.prisma.otpLog.findFirst({
      // Only a LOGIN code can log in — a code issued for account deletion must not.
      where: { phone, purpose: OtpPurpose.LOGIN, isUsed: false, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    const storedHash = otpLog?.otp;
    if (!storedHash) {
      throw new BadRequestException('OTP expired or not found. Please request a new OTP.');
    }

    // Verify OTP
    const isValid = await bcrypt.compare(otp, storedHash);
    if (!isValid) {
      const left = await this.rateLimit.recordOtpFailure('customer', phone, ip, maxAttempts);
      throw new UnauthorizedException(
        left > 0
          ? `Invalid OTP. ${left} attempt(s) remaining.`
          : 'Invalid OTP. Too many attempts - please try again in 15 minutes.',
      );
    }
    await this.rateLimit.clearOtpFailures('customer', phone);

    // Single-use, atomically: of two concurrent verifies with the same code, only one wins.
    const claimed = await this.prisma.otpLog.updateMany({
      where: { id: otpLog.id, isUsed: false },
      data: { isUsed: true },
    });
    if (claimed.count === 0) {
      throw new BadRequestException('OTP expired or not found. Please request a new OTP.');
    }

    // Clear OTP from Redis
    await this.redis.deleteOtp(phone);

    // ── Find or create user ────────────────────────────────────────────────
    let user = await this.prisma.user.findUnique({ where: { phone } });
    let isNewUser = false;

    if (user?.status === UserStatus.BANNED) {
      throw new UnauthorizedException('Your account has been suspended');
    }

    if (!user) {
      // New user — create with PENDING_PROFILE status
      user = await this.prisma.user.create({
        data: {
          phone,
          isPhoneVerified: true,
        },
      });
      isNewUser = true;
      this.logger.log(`New user registered: ${user.id} (${phone})`);
      // Every user gets a shareable referral code from the moment they exist.
      await this.referralService.getOrCreateCode(user.id);
    } else {
      // Existing user — update last login & mark phone verified
      user = await this.prisma.user.update({
        where: { id: user.id },
        data: {
          isPhoneVerified: true,
          lastLoginAt: new Date(),
        },
      });
    }

    // Mark OTP as used in DB
    await this.prisma.otpLog.updateMany({
      where: { phone, isUsed: false },
      data: { isUsed: true },
    });

    // Generate token pair
    const tokens = await this.generateTokenPair(user);

    // Cache user in Redis
    await this.redis.cacheUser(user.id, this.sanitizeUser(user));

    return {
      isNewUser,
      user: this.sanitizeUser(user),
      tokens,
      message: isNewUser
        ? 'Welcome to FreshBhoj! Please complete your profile.'
        : 'Login successful. Welcome back!',
    };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // REFRESH TOKEN
  // ──────────────────────────────────────────────────────────────────────────

  async refreshToken(refreshTokenValue: string): Promise<TokenPair> {
    // Verify signature
    let payload: any;
    try {
      payload = this.jwtService.verify(refreshTokenValue, {
        secret: this.configService.get<string>('jwt.refreshSecret'),
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }

    // Find in DB — bcrypt hashes are salted, so we cannot look this up by an
    // equality WHERE clause on a freshly-computed hash. Load every active
    // session for this user and compare against each one to find the row
    // that actually matches the presented token.
    const candidates = await this.prisma.refreshToken.findMany({
      where: {
        userId: payload.sub,
        isRevoked: false,
        expiresAt: { gt: new Date() },
      },
      include: { user: true },
    });

    let storedToken: (typeof candidates)[number] | undefined;
    for (const candidate of candidates) {
      if (await matchesRefreshToken(refreshTokenValue, candidate.token, !!payload.jti)) {
        storedToken = candidate;
        break;
      }
    }

    if (!storedToken) {
      throw new UnauthorizedException('Refresh token not found or revoked');
    }

    if (storedToken.user.status === UserStatus.BANNED || storedToken.user.status === UserStatus.DELETED) {
      throw new UnauthorizedException('This account is no longer active');
    }

    // Rotate: revoke old, issue new. The conditional update makes a replayed
    // (or concurrently double-submitted) refresh token fail instead of minting two sessions.
    const rotated = await this.prisma.refreshToken.updateMany({
      where: { id: storedToken.id, isRevoked: false },
      data: { isRevoked: true },
    });
    if (rotated.count === 0) {
      throw new UnauthorizedException('Refresh token not found or revoked');
    }

    return this.generateTokenPair(storedToken.user);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // LOGOUT
  // ──────────────────────────────────────────────────────────────────────────

  async logout(userId: string, refreshToken?: string): Promise<void> {
    if (refreshToken) {
      // Revoke only the session this token belongs to — other devices stay signed in.
      const hasJti = !!(this.jwtService.decode(refreshToken) as any)?.jti;
      const active = await this.prisma.refreshToken.findMany({
        where: { userId, isRevoked: false, expiresAt: { gt: new Date() } },
        select: { id: true, token: true },
      });
      for (const candidate of active) {
        if (await matchesRefreshToken(refreshToken, candidate.token, hasJti)) {
          await this.prisma.refreshToken.update({ where: { id: candidate.id }, data: { isRevoked: true } });
          break;
        }
      }
    } else {
      // Revoke all tokens (logout from all devices)
      await this.prisma.refreshToken.updateMany({
        where: { userId },
        data: { isRevoked: true },
      });
    }

    // Invalidate Redis cache
    await this.redis.invalidateUser(userId);

    this.logger.log(`User ${userId} logged out`);
  }

  // ──────────────────────────────────────────────────────────────────────────
  // VALIDATE USER (used by JWT strategy)
  // ──────────────────────────────────────────────────────────────────────────

  async validateUser(userId: string): Promise<User | null> {
    // Check Redis cache first
    const cached = await this.redis.getCachedUser<User>(userId);
    if (cached) return cached;

    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (user) {
      await this.redis.cacheUser(userId, this.sanitizeUser(user));
    }
    return user;
  }

  // ──────────────────────────────────────────────────────────────────────────
  // PRIVATE HELPERS
  // ──────────────────────────────────────────────────────────────────────────

  private generateOtp(length: number): string {
    const digits = '0123456789';
    let otp = '';
    for (let i = 0; i < length; i++) {
      otp += digits[randomInt(0, 10)];
    }
    return otp;
  }

  private async generateTokenPair(user: User): Promise<TokenPair> {
    const payload = { sub: user.id, phone: user.phone, role: user.role };

    const accessSecret = this.configService.get<string>('jwt.accessSecret');
    const accessExpiry = this.configService.get<string>('jwt.accessExpiry', '15m');
    const refreshSecret = this.configService.get<string>('jwt.refreshSecret');
    const refreshExpiry = this.configService.get<string>('jwt.refreshExpiry', '30d');

    const accessToken = this.jwtService.sign(payload, {
      secret: accessSecret,
      expiresIn: accessExpiry,
    });

    // `jwtid` makes every refresh token unique. Without it two tokens minted for the same user in the
    // same second are byte-identical, so a rotated token equalled its predecessor and a single-device
    // logout could not tell sessions apart.
    const refreshTokenValue = this.jwtService.sign(payload, {
      secret: refreshSecret,
      expiresIn: refreshExpiry,
      jwtid: randomUUID(),
    });

    // Hash & store refresh token in DB
    const hashedRefreshToken = await hashRefreshToken(refreshTokenValue);
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 30); // 30 days

    await this.prisma.refreshToken.create({
      data: {
        token: hashedRefreshToken,
        userId: user.id,
        expiresAt,
      },
    });

    // Parse expiry to seconds
    const expiresIn = this.parseExpiryToSeconds(accessExpiry);

    return { accessToken, refreshToken: refreshTokenValue, expiresIn };
  }

  private parseExpiryToSeconds(expiry: string): number {
    const unit = expiry.slice(-1);
    const value = parseInt(expiry.slice(0, -1), 10);
    switch (unit) {
      case 's': return value;
      case 'm': return value * 60;
      case 'h': return value * 3600;
      case 'd': return value * 86400;
      default: return 900; // 15 min default
    }
  }

  private sanitizeUser(user: User): Partial<User> {
    const { ...rest } = user;
    return rest;
  }
}
