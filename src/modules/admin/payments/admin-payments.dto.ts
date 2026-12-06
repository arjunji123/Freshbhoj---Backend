import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Matches, MaxLength, Min } from 'class-validator';
import { AdminListQueryDto } from '../common';

class AmountRange extends AdminListQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) minAmount?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) maxAmount?: number;
}

export class ListCustomerTransactionsQuery extends AmountRange {
  @IsOptional() @IsIn(['CREDIT', 'DEBIT']) type?: 'CREDIT' | 'DEBIT';
  @ApiPropertyOptional({ enum: ['TOPUP', 'ORDER_PAYMENT', 'SUBSCRIPTION_PAYMENT', 'WITHDRAWAL', 'REFUND'] })
  @IsOptional() @IsIn(['TOPUP', 'ORDER_PAYMENT', 'SUBSCRIPTION_PAYMENT', 'WITHDRAWAL', 'REFUND']) reason?: string;
  @IsOptional() @IsString() userId?: string;
}

export class ListKitchenTransactionsQuery extends AmountRange {
  @IsOptional() @IsIn(['CREDIT', 'DEBIT']) type?: 'CREDIT' | 'DEBIT';
  @ApiPropertyOptional({ enum: ['TOPUP', 'AD_BOOST', 'PREMIUM_PLAN', 'AD_REFUND'] })
  @IsOptional() @IsIn(['TOPUP', 'AD_BOOST', 'PREMIUM_PLAN', 'AD_REFUND']) reason?: string;
  @IsOptional() @IsString() kitchenId?: string;
}

export class PaymentsRangeQuery {
  @IsOptional() @IsString() from?: string;
  @IsOptional() @IsString() to?: string;
}

export class ListAdminPayoutsQuery extends AdminListQueryDto {
  @ApiPropertyOptional({ enum: ['REQUESTED', 'PROCESSING', 'PAID', 'FAILED'] })
  @IsOptional() @IsIn(['REQUESTED', 'PROCESSING', 'PAID', 'FAILED']) status?: string;
  @IsOptional() @IsString() kitchenId?: string;
}

export class MarkPayoutPaidDto {
  @ApiProperty({ example: 'UTR2026120612345' }) @IsString() @IsNotEmpty() @MaxLength(80) utr: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) note?: string;
}

export class RejectDto {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(300) reason: string;
}

const WD_STATUS = ['REQUESTED', 'PROCESSING', 'PAID', 'FAILED', 'PENDING', 'APPROVED', 'REJECTED'];
export class ListAdminWithdrawalsQuery extends AmountRange {
  @ApiPropertyOptional({
    enum: WD_STATUS,
    description: 'PENDING=REQUESTED, APPROVED=PROCESSING, REJECTED=FAILED (aliases)',
  })
  @IsOptional() @IsIn(WD_STATUS) status?: string;
  @IsOptional() @IsString() userId?: string;
}

export class ApproveWithdrawalDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) note?: string;
}

export class PayoutBatchQuery {
  /** Any date (YYYY-MM-DD) inside the IST week to calculate; default = last completed week. */
  @ApiPropertyOptional({ example: '2026-12-01' })
  @IsOptional() @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) week?: string;
}
