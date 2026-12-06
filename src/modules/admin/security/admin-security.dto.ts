import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { OtpPurpose } from '@prisma/client';
import { IsEnum } from 'class-validator';
import { AdminListQueryDto } from '../common';

export const OTP_SORT = ['createdAt', 'attempts'];
export const SESSION_SORT = ['createdAt', 'expiresAt'];
export const OTP_STATUSES = ['PENDING', 'USED', 'EXPIRED', 'LOCKED'] as const;

export class ListOtpLogsQuery extends AdminListQueryDto {
  @IsOptional() @IsIn([...OTP_STATUSES]) status?: (typeof OTP_STATUSES)[number];
  @IsOptional() @IsEnum(OtpPurpose) purpose?: OtpPurpose;
}

export class ListSessionsQuery extends AdminListQueryDto {
  @IsOptional() @IsIn(['customer', 'kitchen']) type?: 'customer' | 'kitchen';
  @IsOptional() @IsIn(['active', 'revoked', 'expired']) state?: 'active' | 'revoked' | 'expired';
  @IsOptional() @IsUUID() subjectId?: string;
}

export class RevokeSubjectDto {
  @IsIn(['customer', 'kitchen']) type!: 'customer' | 'kitchen';
  @IsUUID() subjectId!: string;
}

export class ForceLogoutAllDto {
  @IsIn(['customers', 'kitchens', 'all']) scope!: 'customers' | 'kitchens' | 'all';
  /** Must be exactly "LOGOUT ALL". */
  @IsString() @MaxLength(20) confirm!: string;
}
