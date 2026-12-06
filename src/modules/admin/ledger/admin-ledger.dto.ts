import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsUUID, Matches, Max, Min } from 'class-validator';
import { AdminListQueryDto } from '../common';

export const LEDGER_SORT = ['createdAt', 'amount'];
export const LEDGER_SOURCES = ['CUSTOMER_WALLET', 'COINS', 'KITCHEN_WALLET'] as const;

export class ListLedgerQuery extends AdminListQueryDto {
  @IsOptional() @IsIn([...LEDGER_SOURCES]) source?: (typeof LEDGER_SOURCES)[number];
  @IsOptional() @IsIn(['CREDIT', 'DEBIT']) type?: 'CREDIT' | 'DEBIT';
  @IsOptional() @Matches(/^[A-Z_]{2,40}$/, { message: 'reason must be an upper-case reason code' }) reason?: string;
  @IsOptional() @IsUUID() userId?: string;
  @IsOptional() @IsUUID() kitchenId?: string;
  /** Magnitude (Rs for wallets, coins for coins). */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100000000) amountMin?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100000000) amountMax?: number;
}

export class ListUserLedgerQuery extends AdminListQueryDto {
  @IsOptional() @IsIn(['CREDIT', 'DEBIT']) type?: 'CREDIT' | 'DEBIT';
  @IsOptional() @Matches(/^[A-Z_]{2,40}$/, { message: 'reason must be an upper-case reason code' }) reason?: string;
}
