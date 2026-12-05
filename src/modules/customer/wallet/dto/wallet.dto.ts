import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsObject, IsPositive, IsString, Max, MaxLength, registerDecorator, ValidationOptions } from 'class-validator';

/** A flat map of at most 6 short string values — keeps ad-hoc JSON payloads bounded. */
function IsShortStringMap(options?: ValidationOptions) {
  return (target: object, propertyName: string) =>
    registerDecorator({
      name: 'isShortStringMap',
      target: target.constructor,
      propertyName,
      options: { message: `${propertyName} must be a small map of short text values`, ...options },
      validator: {
        validate(value: unknown) {
          if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
          const entries = Object.entries(value as Record<string, unknown>);
          return (
            entries.length > 0 &&
            entries.length <= 6 &&
            entries.every(([k, v]) => k.length <= 40 && typeof v === 'string' && v.length <= 120)
          );
        },
      },
    });
}

export class TopUpWalletDto {
  @ApiProperty({ example: 5000, description: 'Whole rupees, added to the wallet immediately — no payment gateway is wired' })
  @Type(() => Number)
  @IsInt()
  @IsPositive()
  @Max(100000)
  amountRs: number;
}

export class RequestWithdrawalDto {
  @ApiProperty({ example: 500 })
  @Type(() => Number)
  @IsInt()
  @IsPositive()
  @Max(100000)
  amountRs: number;

  @ApiProperty({
    example: { upiId: 'name@okhdfcbank' },
    description: 'Ad-hoc destination captured for this request only — no saved payout-destination feature exists for customers yet',
  })
  @IsObject()
  @IsShortStringMap()
  destination: Record<string, string>;
}

export class FailWithdrawalDto {
  @ApiProperty({ example: 'UPI ID could not be verified' })
  @IsString()
  @MaxLength(300)
  reason: string;
}
