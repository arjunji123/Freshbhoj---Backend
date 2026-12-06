import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { FoodType, GoalTag, MealSlot } from '@prisma/client';
import { ArrayMinSize, ArrayUnique, IsIn, IsUUID, ValidateIf } from 'class-validator';

export class CreateMealCustomizationOptionDto {
  @ApiProperty({ example: 'Extra Butter' })
  @IsString()
  @MaxLength(60)
  name: string;

  @ApiPropertyOptional({ example: 30, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  priceDelta?: number;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}

export class CreateMealCustomizationGroupDto {
  @ApiProperty({ example: 'Add-ons' })
  @IsString()
  @MaxLength(40)
  name: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isRequired?: boolean;

  @ApiPropertyOptional({ example: 0, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  minSelect?: number;

  @ApiPropertyOptional({ example: 5, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  maxSelect?: number;

  @ApiProperty({ type: [CreateMealCustomizationOptionDto] })
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => CreateMealCustomizationOptionDto)
  options: CreateMealCustomizationOptionDto[];
}

/**
 * Create/replace shape for a dish. Nutrition fields are optional on the DTO
 * but the service refuses to publish (`isAvailable: true`) without calories
 * and protein set — the whole product's trust promise depends on that data
 * being real, not a gap the kitchen forgot to fill.
 */
export class UpsertMealDto {
  @ApiProperty({ example: 'Special North Indian Thali' })
  @IsString()
  @MinLength(3)
  @MaxLength(80)
  name: string;

  @ApiPropertyOptional({ example: 'Dal Makhani, Paneer, Raita, 4 Butter Rotis, Rice and Salad.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiProperty({ type: [String], description: 'Upload via POST /upload first, then send the URLs' })
  @IsArray()
  @ArrayMaxSize(6)
  @IsString({ each: true }) @MaxLength(300, { each: true })
  images: string[];

  @ApiProperty({ example: 249 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  price: number;

  @ApiPropertyOptional({ example: 299, description: 'Strike-through price' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  mrp?: number;

  @ApiProperty({ enum: FoodType, example: FoodType.VEG })
  @IsEnum(FoodType)
  foodType: FoodType;

  @ApiPropertyOptional({
    default: false,
    description: 'Can be prepared Jain-style (no onion/garlic/root veg) — only valid when foodType is VEG or VEGAN',
  })
  @IsOptional()
  @IsBoolean()
  isJainAvailable?: boolean;

  @ApiPropertyOptional({ description: 'Time-slot category slug, e.g. "lunch"' })
  @IsOptional()
  @IsString()
  categorySlug?: string;

  @ApiPropertyOptional({ description: 'Cuisine slug, e.g. "thali"' })
  @IsOptional()
  @IsString()
  cuisineSlug?: string;

  @ApiPropertyOptional({ enum: MealSlot, isArray: true, example: [MealSlot.LUNCH, MealSlot.DINNER] })
  @IsOptional()
  @IsArray()
  @IsEnum(MealSlot, { each: true })
  slots?: MealSlot[];

  @ApiPropertyOptional({ enum: GoalTag, isArray: true })
  @IsOptional()
  @IsArray()
  @IsEnum(GoalTag, { each: true })
  goalTags?: GoalTag[];

  @ApiProperty({ example: 720, description: 'kcal per serving — required to publish' })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  calories: number;

  @ApiProperty({ example: 28, description: 'grams per serving — required to publish' })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  proteinG: number;

  @ApiPropertyOptional({ example: 88, nullable: true, description: 'Send null to clear' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  carbsG?: number | null;

  @ApiPropertyOptional({ example: 24, nullable: true, description: 'Send null to clear' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  fatG?: number | null;

  @ApiPropertyOptional({ example: 11, nullable: true, description: 'Send null to clear' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  fiberG?: number | null;

  @ApiPropertyOptional({ example: '1 full thali (approx. 650 g)' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  servingSize?: string;

  @ApiPropertyOptional({ type: [String], example: ['Whole urad dal', 'Paneer', 'Basmati rice'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true }) @MaxLength(300, { each: true })
  ingredients?: string[];

  @ApiPropertyOptional({ type: [String], example: ['Dairy', 'Gluten'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(15)
  @IsString({ each: true }) @MaxLength(300, { each: true })
  allergens?: string[];

  @ApiPropertyOptional({ example: 25, default: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(180)
  prepTimeMins?: number;

  @ApiPropertyOptional({
    default: true,
    description: 'Off by default for a brand-new dish so the kitchen can preview it first',
  })
  @IsOptional()
  @IsBoolean()
  isAvailable?: boolean;

  @ApiPropertyOptional({ type: [CreateMealCustomizationGroupDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(6)
  @ValidateNested({ each: true })
  @Type(() => CreateMealCustomizationGroupDto)
  customizationGroups?: CreateMealCustomizationGroupDto[];
}

/** Same shape, every field optional — used for PATCH. */
export class UpdateMealDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MinLength(3) @MaxLength(80) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) description?: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(6) @IsString({ each: true }) @MaxLength(300, { each: true }) images?: string[];
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000) price?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000) mrp?: number;
  @ApiPropertyOptional({ enum: FoodType }) @IsOptional() @IsEnum(FoodType) foodType?: FoodType;
  @ApiPropertyOptional({ description: 'Only valid when foodType (existing or newly-set) is VEG or VEGAN' }) @IsOptional() @IsBoolean() isJainAvailable?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() categorySlug?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() cuisineSlug?: string;
  @ApiPropertyOptional({ enum: MealSlot, isArray: true }) @IsOptional() @IsArray() @IsEnum(MealSlot, { each: true }) slots?: MealSlot[];
  @ApiPropertyOptional({ enum: GoalTag, isArray: true }) @IsOptional() @IsArray() @IsEnum(GoalTag, { each: true }) goalTags?: GoalTag[];
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsNumber() @Min(0) calories?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsNumber() @Min(0) proteinG?: number;
  @ApiPropertyOptional({ nullable: true, description: 'Send null to clear' }) @IsOptional() @Type(() => Number) @IsNumber() @Min(0) carbsG?: number | null;
  @ApiPropertyOptional({ nullable: true, description: 'Send null to clear' }) @IsOptional() @Type(() => Number) @IsNumber() @Min(0) fatG?: number | null;
  @ApiPropertyOptional({ nullable: true, description: 'Send null to clear' }) @IsOptional() @Type(() => Number) @IsNumber() @Min(0) fiberG?: number | null;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(80) servingSize?: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) @MaxLength(300, { each: true }) ingredients?: string[];
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(15) @IsString({ each: true }) @MaxLength(300, { each: true }) allergens?: string[];
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(180) prepTimeMins?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isAvailable?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() isBestseller?: boolean;
  @ApiPropertyOptional({
    type: [CreateMealCustomizationGroupDto],
    description: 'When present, REPLACES all of the dish’s customization groups (send [] to clear them). Omit to leave them untouched.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(6)
  @ValidateNested({ each: true })
  @Type(() => CreateMealCustomizationGroupDto)
  customizationGroups?: CreateMealCustomizationGroupDto[];
}

export class MenuQueryDto {
  @ApiPropertyOptional({
    default: true,
    description: 'Include unavailable/draft dishes too — defaults on, since this is the partner’s own view.',
  })
  @IsOptional()
  @Transform(({ value }) => value === undefined || value === true || value === 'true')
  @IsBoolean()
  includeUnavailable?: boolean = true;
}

export class SetMealAvailabilityDto {
  @ApiProperty({ example: true })
  @IsBoolean()
  isAvailable: boolean;
}

export class AnalyzeMealDto {
  @ApiProperty({ example: 'Paneer Butter Masala' })
  @IsString()
  @MinLength(3)
  @MaxLength(80)
  name: string;

  @ApiPropertyOptional({ example: 'Creamy tomato gravy, cottage cheese, butter, served with 2 rotis' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({ type: [String], example: ['paneer', 'butter', 'tomato', 'cream'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true }) @MaxLength(300, { each: true })
  ingredients?: string[];
}

export const BULK_MENU_MAX = 100;
export const BULK_PERCENT_MIN = -50;
export const BULK_PERCENT_MAX = 100;
export const BULK_AMOUNT_MAX = 1000;

/**
 * One bulk operation over many of the kitchen's own dishes. Atomic: if any id is not yours, or any new
 * price is out of bounds, nothing changes. `preview: true` returns the before/after without writing.
 */
export class BulkMenuActionDto {
  @ApiProperty({ type: [String], description: `1-${BULK_MENU_MAX} dish ids, all must belong to your kitchen` })
  @IsArray()
  @ArrayMinSize(1, { message: 'Select at least one dish' })
  @ArrayMaxSize(BULK_MENU_MAX, { message: `You can change at most ${BULK_MENU_MAX} dishes at once` })
  @ArrayUnique()
  @IsUUID('all', { each: true })
  ids: string[];

  @ApiProperty({ enum: ['SET_AVAILABILITY', 'CHANGE_PRICE', 'DELETE'] })
  @IsIn(['SET_AVAILABILITY', 'CHANGE_PRICE', 'DELETE'])
  action: 'SET_AVAILABILITY' | 'CHANGE_PRICE' | 'DELETE';

  @ApiPropertyOptional({ description: 'SET_AVAILABILITY: true = on, false = pause' })
  @ValidateIf((o) => o.action === 'SET_AVAILABILITY')
  @IsBoolean()
  isAvailable?: boolean;

  @ApiPropertyOptional({ enum: ['PERCENT', 'AMOUNT'], description: 'CHANGE_PRICE: relative % or a flat rupee amount (+/-)' })
  @ValidateIf((o) => o.action === 'CHANGE_PRICE')
  @IsIn(['PERCENT', 'AMOUNT'])
  priceMode?: 'PERCENT' | 'AMOUNT';

  @ApiPropertyOptional({ example: -10, description: `PERCENT: ${BULK_PERCENT_MIN}..${BULK_PERCENT_MAX}; AMOUNT: -${BULK_AMOUNT_MAX}..${BULK_AMOUNT_MAX}` })
  @ValidateIf((o) => o.action === 'CHANGE_PRICE')
  @Type(() => Number)
  @IsNumber()
  priceValue?: number;

  @ApiPropertyOptional({ default: false, description: 'Compute and return the result without saving' })
  @IsOptional()
  @IsBoolean()
  preview?: boolean;

  @ApiPropertyOptional({ description: 'DELETE only: must be true (permanent)' })
  @IsOptional()
  @IsBoolean()
  confirm?: boolean;
}
