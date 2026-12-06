import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags, ApiBody } from '@nestjs/swagger';
import { KitchenAccount } from '@prisma/client';
import * as path from 'path';
import { UploadService } from '../../../../upload/upload.service';
import { DirectUploadService } from '../../../../upload/direct-upload.service';
import { KitchenConfirmUploadDto, KitchenSignUploadDto } from '../../../../upload/dto/direct-upload.dto';
import { KitchenAuthGuard } from '../../../identity/kitchen-auth/guards/kitchen-auth.guard';
import { CurrentKitchenAccount } from '../../../identity/kitchen-auth/decorators/current-kitchen.decorator';
import { KitchenScope } from '../../../../common/decorators/kitchen-scope.decorator';
import { ApiEnvelope, ApiEnvelopeError } from '../../../../common/decorators/api-envelope.decorator';
import { KitchenUploadDto, KitchenUploadPurpose } from './dto/kitchen-upload.dto';
import { KitchenUploadResultDto } from './dto/kitchen-upload.response.dto';

const ALLOWED_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif', '.mp4', '.mov', '.webm', '.pdf'];

/**
 * One shared upload endpoint for every kitchen media need — menu photos, story
 * clips, reel video/thumbnail, onboarding documents, logo/cover. Everything
 * else (menu, stories, reels, onboarding documents, kitchen profile) takes a
 * plain URL string; get that URL from here first.
 */
@ApiTags('Kitchen · Upload')
@ApiBearerAuth('JWT-auth')
@UseGuards(KitchenAuthGuard)
@KitchenScope()
@Controller('partner/upload')
export class KitchenUploadController {
  constructor(
    private readonly uploadService: UploadService,
    private readonly direct: DirectUploadService,
  ) {}

  @Post('sign')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Sign a direct-to-Cloudinary upload (large videos, no 4.5MB body cap)',
    description: "Returns {mode:'direct', uploadUrl, params, signature, ...} or {mode:'server'} when storage is not Cloudinary (use the multipart endpoint then).",
  })
  async sign(@CurrentKitchenAccount() account: KitchenAccount, @Body() dto: KitchenSignUploadDto) {
    return { message: 'Upload signed', data: await this.direct.sign({ type: 'KITCHEN', id: account.id }, dto) };
  }

  @Post('confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify a direct upload and get the URL to pass to the save endpoints' })
  @ApiEnvelopeError(400, 'Asset missing, wrong type/size, or content does not match')
  async confirm(@CurrentKitchenAccount() account: KitchenAccount, @Body() dto: KitchenConfirmUploadDto) {
    return { message: 'Upload verified', data: await this.direct.confirm({ type: 'KITCHEN', id: account.id }, dto) };
  }

  @Post()
  @ApiOperation({
    summary: 'Upload a menu photo, story clip, reel video/thumbnail, document, or branding image',
    description: 'Multipart. Returns the URL to pass to menu/stories/reels/onboarding/profile endpoints.',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: { type: 'string', format: 'binary' },
        purpose: { type: 'string', enum: Object.values(KitchenUploadPurpose) },
      },
      required: ['file', 'purpose'],
    },
  })
  @ApiEnvelope(KitchenUploadResultDto)
  @ApiEnvelopeError(400, 'Missing file, unsupported type, or file too large')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 20 * 1024 * 1024 }, // 20MB — covers a short story video, not just a photo
      fileFilter: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        if (ALLOWED_EXTENSIONS.includes(ext)) {
          cb(null, true);
        } else {
          cb(
            new BadRequestException(
              'Only JPG, PNG, WEBP, HEIC images, MP4, MOV, WEBM videos, or PDF documents are allowed',
            ),
            false,
          );
        }
      },
    }),
  )
  async upload(
    @CurrentKitchenAccount() account: KitchenAccount,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() dto: KitchenUploadDto,
  ) {
    if (!file) throw new BadRequestException('A file is required');

    const url = await this.uploadService.uploadForKitchen(file, account.id, dto.purpose);
    // Private documents are not world-readable: `url` is the stable reference to
    // send back to the save endpoints; `previewUrl` is a 15-minute signed link to display it.
    const isPrivate = this.uploadService.isPrivatePurpose(dto.purpose);
    const previewUrl = isPrivate ? await this.uploadService.getSignedReadUrl(url) : url;
    return { message: 'File uploaded', data: { url, previewUrl, isPrivate } };
  }
}
