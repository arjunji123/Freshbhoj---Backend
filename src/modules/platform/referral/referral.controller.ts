import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { User } from '@prisma/client';
import { ReferralService } from './referral.service';
import { PaginationQueryDto } from '../../../common/dto/pagination.dto';
import { RedeemReferralDto } from './dto/referral.dto';
import { ReferralHistoryDto, RedeemReferralResponseDto, ReferralSummaryDto } from './dto/referral.response.dto';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { ApiEnvelope } from '../../../common/decorators/api-envelope.decorator';

@ApiTags('Platform · Referral')
@ApiBearerAuth('JWT-auth')
@Controller('referral')
export class ReferralController {
  constructor(private readonly referralService: ReferralService) {}

  @Get('me')
  @ApiOperation({ summary: "The signed-in user's referral code, coins balance and invite count" })
  @ApiEnvelope(ReferralSummaryDto)
  async me(@CurrentUser() user: User) {
    return { message: 'Referral summary fetched', data: await this.referralService.getSummary(user.id) };
  }

  @Get('history')
  @ApiOperation({
    summary: 'Friends who joined with your code and the coins you earned from each',
    description: 'Names are masked (first name + last initial); phone and email are never returned.',
  })
  @ApiEnvelope(ReferralHistoryDto)
  async history(@CurrentUser() user: User, @Query() query: PaginationQueryDto) {
    return {
      message: 'Referral history fetched',
      data: await this.referralService.getHistory(user.id, query.page, query.limit),
    };
  }

  @Post('redeem')
  @ApiOperation({ summary: "Redeem someone else's referral code (one-time per account)" })
  @ApiEnvelope(RedeemReferralResponseDto)
  async redeem(@CurrentUser() user: User, @Body() dto: RedeemReferralDto) {
    return {
      message: 'Referral code applied',
      data: await this.referralService.redeem(user.id, dto.code),
    };
  }
}
