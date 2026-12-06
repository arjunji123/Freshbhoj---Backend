import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { User } from '@prisma/client';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { DirectUploadService, PROFILE_IMAGE_PURPOSE } from './direct-upload.service';
import { ConfirmUploadBodyDto, SignUploadBodyDto } from './dto/direct-upload.dto';

/**
 * Customer direct-to-Cloudinary uploads (profile image). Vercel caps request bodies at 4.5 MB, so
 * clients sign here, upload straight to Cloudinary, then confirm. `{mode:'server'}` from /sign means
 * storage is not Cloudinary: fall back to the multipart endpoint (PATCH /users/profile/image).
 */
@ApiTags('Uploads')
@ApiBearerAuth('JWT-auth')
@Controller('uploads')
export class UploadsController {
  constructor(private readonly direct: DirectUploadService) {}

  @Post('sign')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sign a direct upload of a profile image' })
  async sign(@CurrentUser() user: User, @Body() dto: SignUploadBodyDto) {
    return { message: 'Upload signed', data: await this.direct.sign({ type: 'USER', id: user.id }, { purpose: PROFILE_IMAGE_PURPOSE, ...dto }) };
  }

  @Post('confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify a direct upload and get its stored URL' })
  async confirm(@CurrentUser() user: User, @Body() dto: ConfirmUploadBodyDto) {
    return { message: 'Upload verified', data: await this.direct.confirm({ type: 'USER', id: user.id }, { purpose: PROFILE_IMAGE_PURPOSE, ...dto }) };
  }
}
