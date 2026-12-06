import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { normalizeUsername, USERNAME_MAX, USERNAME_MIN } from '../../../../../common/utils/username';
import { ApiPropertyOptional } from '@nestjs/swagger';

/** Partial update of the kitchen's own profile — every field optional. */
export class UpdateKitchenProfileDto {
  @ApiPropertyOptional({ example: 'annapurna.kitchen', description: 'Unique @handle; must not be taken.' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? normalizeUsername(value) : value))
  @IsString()
  @MinLength(USERNAME_MIN)
  @MaxLength(USERNAME_MAX)
  username?: string;

  @ApiPropertyOptional({ example: 'Annapurna Kitchen' })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(80)
  name?: string;

  @ApiPropertyOptional({ example: 'Authentic Homemade North Indian' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  tagline?: string;

  @ApiPropertyOptional({ example: 'A family-run kitchen serving slow-cooked thalis.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  logoUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  coverImage?: string;

  @ApiPropertyOptional({ example: '08AABCU9603R1ZX', nullable: true, description: 'Optional GSTIN, printed on invoices. Send null to clear.' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value))
  @Matches(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, { message: 'Enter a valid 15-character GSTIN' })
  gstin?: string | null;

  @ApiPropertyOptional({ example: '+919876500011', nullable: true, description: 'Send null to clear the contact phone' })
  @IsOptional() // skips validation for undefined AND null: null clears the field
  @Matches(/^\+91[6-9]\d{9}$/, { message: 'Enter a valid Indian number with +91' })
  contactPhone?: string | null;

  @ApiPropertyOptional({ example: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(180)
  prepTimeMins?: number;

  @ApiPropertyOptional({ example: '08:00', description: 'HH:mm, IST' })
  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Use HH:mm, e.g. 08:00' })
  opensAt?: string;

  @ApiPropertyOptional({ example: '22:30' })
  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Use HH:mm, e.g. 22:30' })
  closesAt?: string;

  @ApiPropertyOptional({
    type: [String],
    description: 'Cuisine slugs this kitchen cooks — drives which Home rails it appears in',
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  cuisineSlugs?: string[];

  @ApiPropertyOptional({
    type: [String],
    example: ['North Indian', 'Home-style', 'Jain'],
    description: 'Free-text cuisine/theme tags shown on the kitchen profile',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  specialities?: string[];

  @ApiPropertyOptional({ example: 40, description: 'Max concurrent orders this kitchen can comfortably handle' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  capacity?: number;
}

/**
 * The one toggle a partner needs several times a day: "we are swamped, pause
 * new orders" without touching opening hours or going through support.
 */
export class SetAcceptingOrdersDto {
  @ApiPropertyOptional({ example: false })
  @IsBoolean()
  isAcceptingOrders: boolean;
}
