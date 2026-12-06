import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class StoryFeedQueryDto {
  @ApiPropertyOptional({
    example: 'Jaipur',
    description: 'City to scope the rail to. Defaults to the launch city.',
  })
  @IsOptional()
  @IsString()
  city?: string;

  @ApiPropertyOptional({
    example: 30, minimum: 1, maximum: 60, default: 30,
    description: 'Max kitchens (rail avatars) returned, newest stories first. Keeps the payload small on a city with hundreds of kitchens.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(60)
  limit?: number;
}
