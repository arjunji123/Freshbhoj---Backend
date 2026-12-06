import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Matches, MaxLength, Min } from 'class-validator';
import { SubscriptionStatus } from '@prisma/client';
import { AdminListQueryDto, CsvArray } from '../common';

export class ListAdminSubscriptionsQuery extends AdminListQueryDto {
  @ApiPropertyOptional({ enum: SubscriptionStatus, isArray: true })
  @IsOptional() @CsvArray() @IsIn(Object.values(SubscriptionStatus), { each: true })
  status?: SubscriptionStatus[];
  @IsOptional() @IsString() kitchenId?: string;
  @IsOptional() @IsString() userId?: string;
  @IsOptional() @IsString() planId?: string;
}

export class ListAdminPlansQuery extends AdminListQueryDto {
  @IsOptional() @IsString() kitchenId?: string;
  @ApiPropertyOptional({ enum: ['active', 'inactive'] })
  @IsOptional() @IsIn(['active', 'inactive']) status?: 'active' | 'inactive';
}

export class AdminPauseDto {
  @ApiPropertyOptional({ example: '2026-12-20', description: 'IST date the pause auto-ends on; omit for an indefinite pause' })
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'until must be YYYY-MM-DD' }) until?: string;
}

export class AdminCancelSubscriptionDto {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(300) reason: string;
  @ApiPropertyOptional({ default: false, description: 'Refund to the customer wallet (wallet-paid subscriptions only)' })
  @IsOptional() @IsBoolean() refund?: boolean;
  @ApiPropertyOptional({ description: 'Required when refund=true on an ACTIVE/PAUSED subscription (whole rupees, capped to billed minus refunded). PENDING requests refund the first cycle automatically.' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) refundAmountRs?: number;
}

export class AdminSkipDeliveryDto {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(300) reason: string;
}

export class AdminPlanActiveDto {
  @ApiProperty() @Transform(({ value }) => (value === 'true' ? true : value === 'false' ? false : value)) @IsBoolean() isActive: boolean;
}
