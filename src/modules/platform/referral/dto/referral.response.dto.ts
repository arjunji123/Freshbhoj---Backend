import { ApiProperty } from '@nestjs/swagger';
import { PageMetaDto } from '../../../../common/dto/api-response.dto';

export class ReferralSummaryDto {
  @ApiProperty({ example: 'AB3XQZ' })
  code: string;

  @ApiProperty({ example: 250, description: 'FreshBhoj Coins balance' })
  coinsBalance: number;

  @ApiProperty({ example: 3, description: 'Number of people who redeemed this code' })
  invitesCount: number;

  @ApiProperty({ example: false, description: 'Whether this account has already redeemed a code' })
  hasRedeemed: boolean;

  @ApiProperty({ example: 100, description: 'Coins the code owner earns when someone redeems their code' })
  referrerBonusCoins: number;

  @ApiProperty({ example: 50, description: 'Coins a new user earns for redeeming a code' })
  refereeBonusCoins: number;
}

export class RedeemReferralResponseDto extends ReferralSummaryDto {
  @ApiProperty({ example: 50, description: 'Coins just credited for this redemption' })
  coinsEarned: number;
}

export class ReferralHistoryItemDto {
  @ApiProperty() id: string;
  @ApiProperty({ example: 'Priya S.', description: 'First name + last initial only' }) name: string;
  @ApiProperty({ description: 'When the friend created their account' }) joinedAt: Date;
  @ApiProperty({ enum: ['JOINED', 'REWARDED'] }) status: string;
  @ApiProperty({ example: 100, description: 'Coins the referrer earned for this friend' }) coinsEarned: number;
  @ApiProperty({ nullable: true, description: 'When the coins were credited' }) rewardedAt: Date | null;
}

export class ReferralHistoryTotalsDto {
  @ApiProperty() friendsJoined: number;
  @ApiProperty() totalCoinsEarned: number;
}

export class ReferralHistoryDto {
  @ApiProperty({ type: [ReferralHistoryItemDto] }) items: ReferralHistoryItemDto[];
  @ApiProperty({ type: PageMetaDto }) meta: PageMetaDto;
  @ApiProperty({ type: ReferralHistoryTotalsDto }) totals: ReferralHistoryTotalsDto;
}
