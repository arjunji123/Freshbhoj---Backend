import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsNotEmpty, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { DevicePlatform } from '@prisma/client';

export class RegisterDeviceDto {
  @ApiProperty({ description: 'FCM registration token' })
  @IsString() @IsNotEmpty() @MinLength(20) @MaxLength(4096) @Matches(/^\S+$/, { message: 'token must not contain whitespace' })
  token: string;

  @ApiProperty({ enum: DevicePlatform })
  @IsEnum(DevicePlatform)
  platform: DevicePlatform;

  @ApiPropertyOptional({ description: 'Stable per-install id. A new token with the same deviceId replaces the old one.' })
  @IsOptional() @IsString() @MinLength(4) @MaxLength(128)
  deviceId?: string;

  @ApiPropertyOptional()
  @IsOptional() @IsString() @MaxLength(32)
  appVersion?: string;
}

export class UnregisterDeviceDto {
  @ApiProperty()
  @IsString() @IsNotEmpty() @MaxLength(4096)
  token: string;
}
