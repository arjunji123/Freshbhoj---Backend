import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

export class AdminLoginDto {
  @ApiProperty({ description: 'The owner access code (ADMIN_ACCESS_CODE)', example: '<your 24+ char access code>' })
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  code: string;
}
