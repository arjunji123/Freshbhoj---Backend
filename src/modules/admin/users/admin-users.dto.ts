import { Type } from 'class-transformer';
import { IsBoolean, IsEmail, IsEnum, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { UserRole, UserStatus } from '@prisma/client';
import { AdminListQueryDto } from '../common';
import { QueryBool, TrimString } from '../common/query-helpers';

export const USER_SORT = ['createdAt', 'name', 'lastActive', 'ordersCount', 'totalSpent', 'walletBalance', 'coins', 'city', 'status'];

export class ListUsersQuery extends AdminListQueryDto {
  @IsOptional() @IsEnum(UserStatus) status?: UserStatus;
  @IsOptional() @IsEnum(UserRole) role?: UserRole;
  @IsOptional() @TrimString() @IsString() @MaxLength(80) city?: string;
  @IsOptional() @QueryBool() @IsBoolean() hasOrders?: boolean;
}

export class UpdateUserDto {
  @IsOptional() @TrimString() @IsString() @MinLength(2) @MaxLength(80) fullName?: string;
  @IsOptional() @IsEmail() email?: string;
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) city?: string;
  @IsOptional() @IsString() @MaxLength(80) state?: string;
  @IsOptional() @Matches(/^\d{6}$/, { message: 'pincode must be 6 digits' }) pincode?: string;
}

export class BanUserDto {
  @IsString() @MinLength(5, { message: 'reason must be at least 5 characters' }) @MaxLength(500) reason!: string;
}

export class WalletAdjustDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(100000) amount!: number;
  @IsIn(['CREDIT', 'DEBIT']) type!: 'CREDIT' | 'DEBIT';
  @IsString() @MinLength(5, { message: 'reason must be at least 5 characters' }) @MaxLength(300) reason!: string;
}

export class CoinsAdjustDto {
  /** Signed: positive grants coins, negative removes them. */
  @Type(() => Number) @IsInt() @Min(-100000) @Max(100000) coins!: number;
  @IsString() @MinLength(5, { message: 'reason must be at least 5 characters' }) @MaxLength(300) reason!: string;
}

export class DeleteUserQuery {
  @IsOptional() @IsString() confirm?: string;
}
