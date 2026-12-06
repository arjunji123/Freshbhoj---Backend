import { Global, Module } from '@nestjs/common';
import { UploadService } from './upload.service';
import { DirectUploadService } from './direct-upload.service';
import { UploadsController } from './uploads.controller';

@Global()
@Module({
  controllers: [UploadsController],
  providers: [UploadService, DirectUploadService],
  exports: [UploadService, DirectUploadService],
})
export class UploadModule {}
