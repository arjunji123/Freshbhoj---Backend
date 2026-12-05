import { Module } from '@nestjs/common';
import { CatalogModule } from '../../discovery/catalog/catalog.module';
import { PremiumModule } from '../../kitchen/portal/premium/premium.module';
import { CouponsModule } from '../coupons/coupons.module';
import { SupportModule } from '../support/support.module';
import { CartQuoteController } from './cart-quote.controller';
import { CartQuoteService } from './cart-quote.service';
import { PublicConfigController } from './public-config.controller';
import { PublicConfigService } from './public-config.service';

@Module({
  imports: [CatalogModule, PremiumModule, CouponsModule, SupportModule],
  controllers: [PublicConfigController, CartQuoteController],
  providers: [PublicConfigService, CartQuoteService],
})
export class PublicConfigModule {}
