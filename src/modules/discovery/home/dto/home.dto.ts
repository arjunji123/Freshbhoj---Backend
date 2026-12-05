import { ApiPropertyOptional } from '@nestjs/swagger';
import { HomeBannerPlacement } from '@prisma/client';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';

export class HomeBannersQueryDto {
  @ApiPropertyOptional({ enum: HomeBannerPlacement })
  @IsOptional()
  @IsEnum(HomeBannerPlacement)
  placement?: HomeBannerPlacement;

  @ApiPropertyOptional({ example: 'Jaipur', description: 'Also include banners targeted at this city' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  city?: string;
}
