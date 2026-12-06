import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { PaginationQueryDto } from '../../../../../common/dto/pagination.dto';

export const REVIEW_REPLY_MAX = 500;

export class ReplyToReviewDto {
  @ApiProperty({ example: 'Thank you! We are glad you enjoyed the thali.', maxLength: REVIEW_REPLY_MAX })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(2, { message: 'Reply must be at least 2 characters' })
  @MaxLength(REVIEW_REPLY_MAX, { message: `Reply can be at most ${REVIEW_REPLY_MAX} characters` })
  text!: string;
}

export class KitchenReviewsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Only reviews that have no reply yet' })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  unreplied?: boolean;

  @ApiPropertyOptional({ example: 1, minimum: 1, maximum: 5 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  rating?: number;
}
