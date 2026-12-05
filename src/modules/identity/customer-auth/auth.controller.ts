import {
  Controller,
  Post,
  Body,
  HttpCode,
  HttpStatus,
  UseGuards,
  Request,
  Get,
} from '@nestjs/common';
import { ClientIp } from '../../../common/decorators/client-ip.decorator';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiBody } from '@nestjs/swagger';
import { AuthService } from './auth.service';
import { SendOtpDto, VerifyOtpDto, RefreshTokenDto, AccountTypeDto, IdentifyDto } from './dto/auth.dto';
import { Public } from '../../../common/decorators/public.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { User } from '@prisma/client';
import {
  AccountTypeResultDto,
  IdentifyResultDto,
  SendOtpResultDto,
  TokenPairDto,
  UserDto,
  VerifyOtpResultDto,
} from './dto/auth.response.dto';
import {
  ApiEnvelope,
  ApiEnvelopeError,
  ApiEnvelopeNull,
} from '../../../common/decorators/api-envelope.decorator';

@ApiTags('Identity · Customer Auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  // ──────────────────────────────────────────────────────────────────────────
  // POST /auth/otp/send
  // Public: Send OTP to mobile number
  // ──────────────────────────────────────────────────────────────────────────
  @Public()
  @Post('otp/send')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Send OTP to mobile number',
    description:
      'Rate limited to 5 SMS per number per hour. With OTP_DEV_MODE=true the code is always 123456 and is echoed back as `devOtp` so you can log in from this page.',
  })
  @ApiBody({ type: SendOtpDto })
  @ApiEnvelope(SendOtpResultDto, { description: 'OTP sent' })
  @ApiEnvelopeError(400, 'Not a valid Indian mobile number')
  @ApiEnvelopeError(429, 'Too many OTP requests — wait before retrying')
  async sendOtp(@Body() dto: SendOtpDto, @ClientIp() ip: string) {
    const result = await this.authService.sendOtp(dto.phone, ip);
    return {
      message: result.message,
      data: {
        expiresInMinutes: result.expiresInMinutes,
        ...(result.devOtp && { devOtp: result.devOtp }),
      },
    };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // POST /auth/account-deletion/request
  // Public: Send an OTP to prove ownership before deleting an account
  // ──────────────────────────────────────────────────────────────────────────
  @Public()
  @Post('account-deletion/request')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Request account deletion — sends an OTP to confirm',
    description:
      'Powers the public account-deletion page. No prior login required — OTP ownership proof is enough. Always responds the same way whether or not an account exists for the number, to avoid revealing account existence.',
  })
  @ApiBody({ type: SendOtpDto })
  @ApiEnvelope(SendOtpResultDto, { description: 'Code sent (if an account exists)' })
  @ApiEnvelopeError(429, 'Too many requests — wait before retrying')
  async requestAccountDeletion(@Body() dto: SendOtpDto, @ClientIp() ip: string) {
    const result = await this.authService.requestAccountDeletion(dto.phone, ip);
    return {
      message: result.message,
      data: {
        expiresInMinutes: result.expiresInMinutes,
        ...(result.devOtp && { devOtp: result.devOtp }),
      },
    };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // POST /auth/account-deletion/confirm
  // Public: Verify the OTP and permanently delete the account's personal data
  // ──────────────────────────────────────────────────────────────────────────
  @Public()
  @Post('account-deletion/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Confirm account deletion with the OTP',
    description:
      'Scrubs all personal data (name, email, photo, address, saved cards, favorites, follows, likes, notification preferences) and revokes every session. Order/review history is kept, now attached to an anonymized account, for the kitchen partners\' and platform\'s legitimate transaction-record retention needs.',
  })
  @ApiBody({ type: VerifyOtpDto })
  @ApiEnvelopeNull({ description: 'Account deleted (or no account existed for this number)' })
  @ApiEnvelopeError(400, 'Code expired, not found, or the account owns a kitchen listing')
  @ApiEnvelopeError(401, 'Incorrect code')
  @ApiEnvelopeError(429, 'Too many incorrect attempts')
  async confirmAccountDeletion(@Body() dto: VerifyOtpDto, @ClientIp() ip: string) {
    const result = await this.authService.confirmAccountDeletion(dto.phone, dto.otp, ip);
    return { message: result.message, data: null };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // POST /auth/account-type
  // Public: Resolve which OTP flow a phone number belongs to
  // ──────────────────────────────────────────────────────────────────────────
  @Public()
  @Post('account-type')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Detect whether a phone number is a kitchen-partner or customer account',
    description:
      'Call this before sending any OTP from a single, combined phone-entry screen. A phone with an existing kitchen-partner account (any status) resolves to KITCHEN; everything else — including brand-new numbers — resolves to CUSTOMER.',
  })
  @ApiBody({ type: AccountTypeDto })
  @ApiEnvelope(AccountTypeResultDto, { description: 'Account type resolved' })
  @ApiEnvelopeError(400, 'Not a valid Indian mobile number')
  async getAccountType(@Body() dto: AccountTypeDto) {
    const result = await this.authService.getAccountType(dto.phone);
    return { message: 'Account type resolved', data: result };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // POST /auth/identify
  // Public: unified sign-in lookup (customer + kitchen)
  // ──────────────────────────────────────────────────────────────────────────
  @Public()
  @Post('identify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Unified sign-in lookup: is this phone a customer, a kitchen partner, or both?',
    description:
      'Call before sending an OTP from a single sign-in screen, then use the matching system\'s OTP endpoints (`/auth/otp/*` for customers, `/partner/auth/*` for kitchens). Reveals whether a number is registered, so it is rate limited to 10 lookups per number and 30 per IP per 10 minutes. Deleted accounts are reported as absent; banned/suspended ones set `isBlocked`.',
  })
  @ApiBody({ type: IdentifyDto })
  @ApiEnvelope(IdentifyResultDto, { description: 'Lookup result' })
  @ApiEnvelopeError(400, 'Not a valid Indian mobile number')
  @ApiEnvelopeError(429, 'Too many lookups — wait before retrying')
  async identify(@Body() dto: IdentifyDto, @ClientIp() ip: string) {
    const result = await this.authService.identify(dto.phone, ip);
    return { message: 'Identified', data: result };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // POST /auth/otp/verify
  // Public: Verify OTP → returns tokens + isNewUser flag
  // ──────────────────────────────────────────────────────────────────────────
  @Public()
  @Post('otp/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Verify OTP and retrieve access tokens',
    description:
      'Creates the user on first login and returns `isNewUser: true`, which is the app’s signal to run the profile and location onboarding steps. Copy `accessToken` into the Authorize dialog to try protected endpoints here.',
  })
  @ApiBody({ type: VerifyOtpDto })
  @ApiEnvelope(VerifyOtpResultDto, { description: 'Logged in' })
  @ApiEnvelopeError(400, 'OTP expired or never requested')
  @ApiEnvelopeError(401, 'Incorrect OTP — the message says how many attempts remain')
  @ApiEnvelopeError(429, 'Too many incorrect attempts — request a new OTP')
  async verifyOtp(@Body() dto: VerifyOtpDto, @ClientIp() ip: string) {
    const result = await this.authService.verifyOtp(dto.phone, dto.otp, ip);
    return {
      message: result.message,
      data: {
        isNewUser: result.isNewUser,
        user: result.user,
        tokens: {
          accessToken: result.tokens.accessToken,
          refreshToken: result.tokens.refreshToken,
          expiresIn: result.tokens.expiresIn,
          tokenType: 'Bearer',
        },
      },
    };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // POST /auth/token/refresh
  // Public: Rotate refresh token → new access token
  // ──────────────────────────────────────────────────────────────────────────
  @Public()
  @Post('token/refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Rotate the refresh token for a new access token',
    description: 'The old refresh token is revoked, so each token is single-use.',
  })
  @ApiBody({ type: RefreshTokenDto })
  @ApiEnvelope(TokenPairDto, { description: 'A fresh token pair' })
  @ApiEnvelopeError(401, 'Refresh token invalid, expired or already revoked')
  async refreshToken(@Body() dto: RefreshTokenDto) {
    const tokens = await this.authService.refreshToken(dto.refreshToken);
    return {
      message: 'Token refreshed successfully',
      data: {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresIn: tokens.expiresIn,
        tokenType: 'Bearer',
      },
    };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // POST /auth/logout
  // Protected: Revoke tokens
  // ──────────────────────────────────────────────────────────────────────────
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({
    summary: 'Logout and revoke refresh tokens',
    description: 'Omit the body to sign out of every device.',
  })
  @ApiEnvelopeNull({ description: 'Refresh tokens revoked' })
  @ApiEnvelopeError(401, 'Missing, expired or invalid access token')
  @ApiBody({ schema: { type: 'object', properties: { refreshToken: { type: 'string', description: 'Pass refresh token to logout from current device only. Omit to logout from all devices.' } } }, required: false })
  async logout(
    @CurrentUser() user: User,
    @Body() body: { refreshToken?: string },
  ) {
    await this.authService.logout(user.id, body.refreshToken);
    return { message: 'Logged out successfully', data: null };
  }

  // ──────────────────────────────────────────────────────────────────────────
  // GET /auth/me
  // Protected: Get current user (sanity check)
  // ──────────────────────────────────────────────────────────────────────────
  @Get('me')
  @ApiBearerAuth('JWT-auth')
  @ApiOperation({ summary: 'Get details of the currently authenticated user' })
  @ApiEnvelope(UserDto)
  @ApiEnvelopeError(401, 'Missing, expired or invalid access token')
  async me(@CurrentUser() user: User) {
    return {
      message: 'Authenticated user',
      data: user,
    };
  }
}
