import { Module } from '@nestjs/common';
import { SupportModule } from '../support/support.module';
import { BhojuController } from './bhoju.controller';
import { BhojuService } from './bhoju.service';

@Module({
  imports: [SupportModule],
  controllers: [BhojuController],
  providers: [BhojuService],
})
export class BhojuModule {}
