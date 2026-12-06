import { Module } from '@nestjs/common';
import { AdminCatalogController } from './admin-catalog.controller';
import { AdminCatalogService } from './admin-catalog.service';
import { AdminAreasController, AdminAreasService, AdminPartnersController, AdminPartnersService } from './admin-ops';

@Module({
  controllers: [AdminCatalogController, AdminAreasController, AdminPartnersController],
  providers: [AdminCatalogService, AdminAreasService, AdminPartnersService],
})
export class AdminCatalogModule {}
