import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsInt, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { KitchenUploadPurpose } from '../../modules/kitchen/portal/upload/dto/kitchen-upload.dto';

export class SignUploadBodyDto {
  @ApiProperty({ example: 'image/jpeg' })
  @IsString() @MaxLength(100)
  mimeType: string;

  @ApiProperty({ example: 2_400_000, description: 'File size in bytes, as measured by the client.' })
  @IsInt() @Min(1) @Max(1_000_000_000)
  sizeBytes: number;
}

export class ConfirmUploadBodyDto {
  @ApiProperty({ description: 'publicId exactly as returned by /sign' })
  @IsString() @MaxLength(300) @Matches(/^[A-Za-z0-9_\-./]+$/)
  publicId: string;

  @ApiProperty({ enum: ['image', 'video', 'raw'] })
  @IsEnum(['image', 'video', 'raw'] as const)
  resourceType: 'image' | 'video' | 'raw';
}

export class KitchenSignUploadDto extends SignUploadBodyDto {
  @ApiProperty({ enum: KitchenUploadPurpose })
  @IsEnum(KitchenUploadPurpose)
  purpose: KitchenUploadPurpose;
}

export class KitchenConfirmUploadDto extends ConfirmUploadBodyDto {
  @ApiProperty({ enum: KitchenUploadPurpose })
  @IsEnum(KitchenUploadPurpose)
  purpose: KitchenUploadPurpose;
}
