import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

/**
 * Base query for every admin LIST endpoint. The global ValidationPipe uses
 * forbidNonWhitelisted, so module filters must be declared on a subclass:
 *
 *   export class ListKitchensQuery extends AdminListQueryDto {
 *     @IsOptional() @IsString() status?: string;
 *   }
 */
export class AdminListQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000000)
  page?: number = 1;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  limit?: number = 20;

  @IsOptional() @IsString() @MaxLength(100)
  q?: string;

  @IsOptional() @IsString() @MaxLength(50)
  sort?: string;

  @IsOptional() @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';

  /** IST calendar day, inclusive. */
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from must be YYYY-MM-DD' })
  from?: string;

  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to must be YYYY-MM-DD' })
  to?: string;

  @IsOptional() @IsIn(['json', 'csv'])
  format?: 'json' | 'csv';
}
