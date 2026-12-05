import { ApiPropertyOptional, ApiProperty } from '@nestjs/swagger';
import { KitchenType } from '@prisma/client';
import { IsBoolean, IsEnum, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export const AI_DRAFT_LANGUAGES = ['en', 'hi', 'hinglish'] as const;
export type AiDraftLanguage = (typeof AI_DRAFT_LANGUAGES)[number];

export class KitchenAiDraftDto {
  @ApiProperty({ example: 'Annapurna Kitchen' })
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  kitchenName: string;

  @ApiPropertyOptional({ example: 'North Indian home-style', description: 'Cuisine / food style hint, free text' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  cuisine?: string;

  @ApiPropertyOptional({ enum: KitchenType })
  @IsOptional()
  @IsEnum(KitchenType)
  kitchenType?: KitchenType;

  @ApiPropertyOptional({ example: 'Jaipur' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  city?: string;

  @ApiPropertyOptional({ example: 'Malviya Nagar' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  area?: string;

  @ApiPropertyOptional({ example: 'Pure veg, Jain options, mom-made pickles', description: 'Anything else the kitchen wants mentioned' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;

  @ApiPropertyOptional({ enum: AI_DRAFT_LANGUAGES, default: 'en' })
  @IsOptional()
  @IsIn(AI_DRAFT_LANGUAGES as unknown as string[])
  language?: AiDraftLanguage;

  @ApiPropertyOptional({ default: true, description: 'Also return 6-8 starter dish drafts' })
  @IsOptional()
  @IsBoolean()
  includeMenu?: boolean;
}
