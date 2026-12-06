import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsEnum, IsInt, IsOptional, IsString, IsUrl, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { FoodType, GoalTag, MealSlot } from '@prisma/client';
import { AdminListQueryDto } from '../common';
import { QueryBool, TrimString } from '../common/query-helpers';

export const MEAL_SORT = {
  createdAt: 'createdAt', name: 'name', price: 'price', rating: 'rating', ratingCount: 'ratingCount',
  orders: 'orderCount', kitchen: 'kitchen.name', prepTimeMins: 'prepTimeMins',
};

export class ListMealsQuery extends AdminListQueryDto {
  @IsOptional() @IsString() kitchenId?: string;
  @IsOptional() @QueryBool() @IsBoolean() isAvailable?: boolean;
  @IsOptional() @IsEnum(FoodType) foodType?: FoodType;
  /** MealCategory id or slug. */
  @IsOptional() @IsString() @MaxLength(80) category?: string;
  @IsOptional() @IsEnum(MealSlot) slot?: MealSlot;
  @IsOptional() @IsString() @MaxLength(80) cuisine?: string;
  @IsOptional() @QueryBool() @IsBoolean() isBestseller?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) minPrice?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) maxPrice?: number;
}

export class SetMealAvailabilityDto { @IsBoolean() isAvailable!: boolean; }
export class SetMealBestsellerDto { @IsBoolean() isBestseller!: boolean; }

export class UpdateMealDto {
  @IsOptional() @TrimString() @IsString() @MinLength(2) @MaxLength(100) name?: string;
  @IsOptional() @IsString() @MaxLength(1500) description?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000) price?: number;
  /** null clears the strike-through price. */
  @IsOptional() @ValidateIf((_, v) => v !== null) @Type(() => Number) @IsInt() @Min(1) @Max(100000) mrp?: number | null;
  @IsOptional() @IsEnum(FoodType) foodType?: FoodType;
  @IsOptional() @IsBoolean() isJainAvailable?: boolean;
  @IsOptional() @IsArray() @IsEnum(MealSlot, { each: true }) slots?: MealSlot[];
  /** Goal tags (high-protein etc.). */
  @IsOptional() @IsArray() @IsEnum(GoalTag, { each: true }) goalTags?: GoalTag[];
  @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) @MaxLength(40, { each: true }) ingredients?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(40, { each: true }) allergens?: string[];
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(240) prepTimeMins?: number;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() categoryId?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsString() cuisineId?: string | null;
}

export class DeleteMealQuery { @IsOptional() @IsString() confirm?: string; }

export class ListTaxonomyQuery {
  @IsOptional() @QueryBool() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsString() @MaxLength(80) q?: string;
}

export class CreateCategoryDto {
  @IsString() @MinLength(2) @MaxLength(60) name!: string;
  @IsOptional() @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/, { message: 'slug must be lowercase letters, digits and hyphens' }) @MaxLength(60) slug?: string;
  @IsOptional() @IsUrl({ require_tld: false }) iconUrl?: string;
  @IsOptional() @IsEnum(MealSlot) slot?: MealSlot;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10000) sortOrder?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class UpdateCategoryDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(60) name?: string;
  @IsOptional() @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/, { message: 'slug must be lowercase letters, digits and hyphens' }) @MaxLength(60) slug?: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsUrl({ require_tld: false }) iconUrl?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsEnum(MealSlot) slot?: MealSlot | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10000) sortOrder?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class CreateCuisineDto {
  @IsString() @MinLength(2) @MaxLength(60) name!: string;
  @IsOptional() @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/, { message: 'slug must be lowercase letters, digits and hyphens' }) @MaxLength(60) slug?: string;
  @IsOptional() @IsUrl({ require_tld: false }) iconUrl?: string;
  @IsOptional() @IsUrl({ require_tld: false }) imageUrl?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10000) sortOrder?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class UpdateCuisineDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(60) name?: string;
  @IsOptional() @Matches(/^[a-z0-9]+(-[a-z0-9]+)*$/, { message: 'slug must be lowercase letters, digits and hyphens' }) @MaxLength(60) slug?: string;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsUrl({ require_tld: false }) iconUrl?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== null) @IsUrl({ require_tld: false }) imageUrl?: string | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10000) sortOrder?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
