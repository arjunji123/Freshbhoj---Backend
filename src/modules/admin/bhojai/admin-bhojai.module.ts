import { Module } from '@nestjs/common';
import { AdminBhojAiController } from './admin-bhojai.controller';
import { AdminBhojAiService } from './admin-bhojai.service';

@Module({ controllers: [AdminBhojAiController], providers: [AdminBhojAiService] })
export class AdminBhojAiModule {}
