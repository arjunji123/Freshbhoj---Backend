import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, MaxLength, MinLength, ValidateNested } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class BhojuHistoryItemDto {
  @ApiProperty({ enum: ['user', 'bhoju'] })
  @IsIn(['user', 'bhoju'])
  role: 'user' | 'bhoju';

  // Over-long turns are truncated (not rejected) by the sanitiser.
  @ApiProperty()
  @IsString()
  @MaxLength(4000)
  text: string;
}

export class BhojuChatDto {
  @ApiProperty({ minLength: 1, maxLength: 500 })
  @Transform(trim)
  @IsString()
  @MinLength(1, { message: 'Please type a message' })
  @MaxLength(500)
  message: string;

  @ApiPropertyOptional({ type: [BhojuHistoryItemDto], description: 'Recent turns; only the last 6 are used' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => BhojuHistoryItemDto)
  history?: BhojuHistoryItemDto[];

  @ApiPropertyOptional({ maxLength: 60 })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(60)
  city?: string;

  @ApiPropertyOptional({ enum: ['web', 'app'], default: 'app', description: 'web = marketing-site chat: never returns dish cards or names dishes, only counts and an app-download nudge' })
  @IsOptional()
  @IsIn(['web', 'app'])
  channel?: 'web' | 'app';
}
