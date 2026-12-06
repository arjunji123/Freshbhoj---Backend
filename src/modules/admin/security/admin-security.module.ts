import { Module } from '@nestjs/common';
import { AdminSecurityController } from './admin-security.controller';
import { AdminSecurityService } from './admin-security.service';

@Module({ controllers: [AdminSecurityController], providers: [AdminSecurityService] })
export class AdminSecurityModule {}
