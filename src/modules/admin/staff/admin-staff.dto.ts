import { IsBoolean, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { STAFF_ROLES } from '../core/admin-permissions';
import { AdminListQueryDto } from '../common';
import { TrimString } from '../common/query-helpers';

export class CreateStaffDto {
  @TrimString() @IsString() @MinLength(2) @MaxLength(60) name!: string;
  @IsIn([...STAFF_ROLES]) role!: (typeof STAFF_ROLES)[number];
  @IsOptional() @TrimString() @IsString() @MaxLength(300) note?: string;
}

export class UpdateStaffDto {
  @IsOptional() @TrimString() @IsString() @MinLength(2) @MaxLength(60) name?: string;
  @IsOptional() @IsIn([...STAFF_ROLES]) role?: (typeof STAFF_ROLES)[number];
  @IsOptional() @TrimString() @IsString() @MaxLength(300) note?: string;
}

export class ListStaffQuery extends AdminListQueryDto {
  @IsOptional() @IsIn([...STAFF_ROLES]) role?: string;
  @IsOptional() @IsIn(['active', 'inactive']) state?: string;
}

export class DeleteStaffQuery {
  @IsOptional() @IsString() confirm?: string;
}
