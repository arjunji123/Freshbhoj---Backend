import { IsEnum, IsOptional, IsString, IsUUID } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationQueryDto } from '../../../../common/dto/pagination.dto';

export enum ReelFeedType {
  /** Ranked mix — the default "For You" feed. */
  FOR_YOU = 'for_you',
  /** Only kitchens the user follows. */
  FOLLOWING = 'following',
  /** Highest engagement in the last week. */
  TRENDING = 'trending',
}

export class ReelFeedQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description:
      'Keyset cursor from a previous response (`meta.nextCursor`). Stable under inserts, O(page) at any depth, no COUNT (`meta.total` is null). `page` is ignored when a cursor is sent.',
  })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({ enum: ReelFeedType, default: ReelFeedType.FOR_YOU })
  @IsOptional()
  @IsEnum(ReelFeedType)
  feed?: ReelFeedType = ReelFeedType.FOR_YOU;

  @ApiPropertyOptional({ description: 'Restrict the feed to one kitchen' })
  @IsOptional()
  @IsUUID()
  kitchenId?: string;

  @ApiPropertyOptional({
    description: 'Restrict the feed to reels whose shoppable dish is in this cuisine — non-shoppable reels are excluded',
  })
  @IsOptional()
  @IsUUID()
  cuisineId?: string;

  @ApiPropertyOptional({ example: 'tandoori', description: 'Search captions, hashtags, kitchen names / usernames and dish names' })
  @IsOptional()
  @IsString()
  q?: string;
}
