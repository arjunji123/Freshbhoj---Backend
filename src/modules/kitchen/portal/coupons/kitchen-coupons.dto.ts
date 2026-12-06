import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsEnum, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { CouponType } from '@prisma/client';

const upper = () => Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value));
const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

/** Hard DTO ceilings; the real (tighter, owner-configurable) bounds are enforced in KitchenCouponsService. */
export class CreateKitchenCouponDto {
  @upper() @IsString() @Matches(/^[A-Z0-9]{4,16}$/, { message: 'code must be 4-16 letters or digits' })
  code: string;

  @trim() @IsString() @MinLength(3) @MaxLength(60) title: string;
  @IsOptional() @trim() @IsString() @MaxLength(200) description?: string;
  @IsEnum(CouponType) type: CouponType;
  @Type(() => Number) @IsInt() @Min(1) @Max(100) value: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(5000) minOrderValue?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(2000) maxDiscount?: number;
  @IsOptional() @IsDateString() validFrom?: string;
  @IsDateString() validTill: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100_000) usageLimit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10) perUserLimit?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

/** `code` and `type` are immutable (redeemed codes must keep their meaning). null clears maxDiscount/usageLimit. */
export class UpdateKitchenCouponDto {
  @IsOptional() @trim() @IsString() @MinLength(3) @MaxLength(60) title?: string;
  @IsOptional() @trim() @IsString() @MaxLength(200) description?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) value?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(5000) minOrderValue?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(2000) maxDiscount?: number | null;
  @IsOptional() @IsDateString() validFrom?: string;
  @IsOptional() @IsDateString() validTill?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100_000) usageLimit?: number | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10) perUserLimit?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class SetKitchenCouponActiveDto {
  @IsBoolean() isActive: boolean;
}
