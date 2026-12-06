import { Type } from 'class-transformer';
import {
  IsBoolean, IsEmail, IsEnum, IsIn, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, IsInt, ValidateIf,
} from 'class-validator';
import { DocumentStatus, KitchenAccountStatus, KitchenStatus, KitchenType } from '@prisma/client';
import { AdminListQueryDto } from '../common';
import { QueryBool, TrimString } from '../common/query-helpers';

export const KITCHEN_SORT = {
  createdAt: 'createdAt',
  name: 'name',
  rating: 'rating',
  ratingCount: 'ratingCount',
  followerCount: 'followerCount',
  city: 'city',
  status: 'status',
  orders: 'orders', // handled specially (relation count)
  meals: 'meals', // handled specially (relation count)
  revenue: 'revenue', // handled specially (aggregate)
  lastLoginAt: 'lastLoginAt', // account.lastLoginAt
} as const;

export class ListKitchensQuery extends AdminListQueryDto {
  @IsOptional() @IsEnum(KitchenStatus) status?: KitchenStatus;

  /** Any KitchenAccountStatus; `REJECTED` also matches applications sent back with a rejection reason. */
  @IsOptional() @IsIn([...Object.values(KitchenAccountStatus)]) accountStatus?: KitchenAccountStatus;

  @IsOptional() @QueryBool() @IsBoolean() verified?: boolean;
  @IsOptional() @QueryBool() @IsBoolean() accepting?: boolean;
  @IsOptional() @TrimString() @IsString() @MaxLength(80) city?: string;
  @IsOptional() @IsEnum(KitchenType) type?: KitchenType;
  @IsOptional() @QueryBool() @IsBoolean() hasMenu?: boolean;
  /** true = demo kitchens only, false = real kitchens only. */
  @IsOptional() @QueryBool() @IsBoolean() isDemo?: boolean;
}

export class RejectKitchenDto {
  @IsString() @MinLength(5, { message: 'reason must be at least 5 characters' }) @MaxLength(500)
  reason!: string;
}

export class DeactivateKitchenDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

export class SuspendKitchenDto {
  @IsString() @MinLength(5, { message: 'reason must be at least 5 characters' }) @MaxLength(500)
  reason!: string;
}

export class SetVerifiedDto {
  @IsBoolean() isVerified!: boolean;
}

export class SetAcceptingDto {
  @IsBoolean() isAcceptingOrders!: boolean;
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export class UpdateKitchenDto {
  @IsOptional() @TrimString() @IsString() @MinLength(2) @MaxLength(80) name?: string;
  @IsOptional() @IsString() @MaxLength(120) tagline?: string;
  @IsOptional() @IsString() @MaxLength(2000) description?: string;
  @IsOptional() @Matches(/^[0-9+\-\s]{8,15}$/, { message: 'contactPhone must be a valid phone number' }) contactPhone?: string;
  @IsOptional() @IsString() @MaxLength(200) addressLine?: string;
  @IsOptional() @IsString() @MaxLength(100) locality?: string;
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) city?: string;
  @IsOptional() @IsString() @MaxLength(80) state?: string;
  @IsOptional() @Matches(/^\d{6}$/, { message: 'pincode must be 6 digits' }) pincode?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(5) @Max(240) prepTimeMins?: number;
  @IsOptional() @Matches(HHMM, { message: 'opensAt must be HH:mm (24h)' }) opensAt?: string;
  @IsOptional() @Matches(HHMM, { message: 'closesAt must be HH:mm (24h)' }) closesAt?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0.5) @Max(50) serviceRadiusKm?: number;
  @IsOptional() @IsEnum(KitchenType) kitchenType?: KitchenType;
  @IsOptional() @Matches(/^\d{14}$/, { message: 'fssaiLicense must be a 14-digit FSSAI number' }) fssaiLicense?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(10) hygieneScore?: number;
  @IsOptional() @Matches(/^[a-z0-9._]{3,30}$/, { message: 'username must be 3-30 chars: lowercase letters, digits, "." or "_"' })
  username?: string;
}

export class UpdateOwnerDto {
  @IsOptional() @TrimString() @IsString() @MinLength(2) @MaxLength(80) ownerName?: string;
  @IsOptional() @IsEmail() email?: string;
}

export class ReviewDocumentDto {
  @IsEnum(DocumentStatus) status!: DocumentStatus;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class DeleteKitchenQuery {
  @IsString() @IsOptional() confirm?: string;
  @IsOptional() @QueryBool() @IsBoolean() deleteAccount?: boolean;
}

export class SetCommissionDto {
  /** 0-50 with at most 2 decimals; `null` clears the override (kitchen follows the platform-wide commission). */
  @ValidateIf((_, v) => v !== null) @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(50)
  percent: number | null;
}
