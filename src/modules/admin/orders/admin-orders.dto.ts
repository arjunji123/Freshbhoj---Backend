import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Max, MaxLength, Min,
} from 'class-validator';
import { DeliverySlotType, OrderStatus, PaymentMethod, PaymentStatus } from '@prisma/client';
import { AdminListQueryDto, CsvArray } from '../common';

export class ListAdminOrdersQuery extends AdminListQueryDto {
  @ApiPropertyOptional({ enum: OrderStatus, isArray: true, description: 'Comma-separated or repeated' })
  @IsOptional() @CsvArray() @IsIn(Object.values(OrderStatus), { each: true })
  status?: OrderStatus[];

  @IsOptional() @IsIn(Object.values(PaymentMethod)) paymentMethod?: PaymentMethod;
  @IsOptional() @IsIn(Object.values(PaymentStatus)) paymentStatus?: PaymentStatus;
  @IsOptional() @IsString() kitchenId?: string;
  @IsOptional() @IsString() userId?: string;

  @ApiPropertyOptional({ enum: ['instant', 'scheduled'] })
  @IsOptional() @IsIn(['instant', 'scheduled']) type?: 'instant' | 'scheduled';

  @IsOptional() @Type(() => Number) @IsInt() @Min(0) minTotal?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) maxTotal?: number;
  @IsOptional() @IsString() @MaxLength(40) couponCode?: string;
}

export class AdminCancelOrderDto {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(300) reason: string;
  @ApiPropertyOptional({ default: true, description: 'Return wallet-paid money to the wallet' })
  @IsOptional() @IsBoolean() refund?: boolean;
}

export class AdminOrderStatusDto {
  @ApiProperty({ enum: OrderStatus }) @IsIn(Object.values(OrderStatus)) status: OrderStatus;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) note?: string;
}

export class AdminRefundDto {
  @ApiProperty({ description: 'Whole rupees' }) @Type(() => Number) @IsInt() @Min(1) @Max(1_000_000) amount: number;
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(300) reason: string;
  @ApiPropertyOptional({
    enum: ['WALLET', 'MANUAL'], default: 'WALLET',
    description: 'WALLET credits the customer wallet. MANUAL (no gateway exists: UPI/card) records a "refund owed" entry for ops to pay out',
  })
  @IsOptional() @IsIn(['WALLET', 'MANUAL']) to?: 'WALLET' | 'MANUAL';
  @ApiPropertyOptional({ description: 'Same key + same order => replay returns the original refund, no second credit' })
  @IsOptional() @IsString() @MaxLength(100) idempotencyKey?: string;
}

export class AdminOrderNoteDto {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(1000) note: string;
}
