import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateNested,
} from 'class-validator';

export class QuoteLineDto {
  @ApiProperty() @IsUUID() mealId: string;

  @ApiPropertyOptional({ default: 1, minimum: 1, maximum: 20 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(20)
  quantity?: number = 1;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsUUID('all', { each: true })
  customizationIds?: string[];
}

export class CartQuoteDto {
  @ApiPropertyOptional({ description: 'Optional safety check: every item must belong to this kitchen' })
  @IsOptional() @IsUUID()
  kitchenId?: string;

  @ApiProperty({ type: [QuoteLineDto] })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(30)
  @ValidateNested({ each: true }) @Type(() => QuoteLineDto)
  items: QuoteLineDto[];

  @ApiPropertyOptional({ example: 'WELCOME50' })
  @IsOptional() @IsString() @MaxLength(30)
  couponCode?: string;
}
