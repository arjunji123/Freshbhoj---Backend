import { Controller, Get, Query } from '@nestjs/common';
import { PublicCache, CACHE_STATIC } from '../../../common/http/http-cache';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../../common/decorators/public.decorator';
import { PublicConfigService } from './public-config.service';
import { SupportService } from '../support/support.service';
import { CatalogService } from '../../discovery/catalog/catalog.service';
import { CuisinesService } from '../../discovery/catalog/cuisines.service';
import { FaqQueryDto } from '../support/dto/support.dto';

/** Public, unauthenticated configuration: apps and the website render from this instead of hard-coding. */
@ApiTags('Platform · Config')
@Public()
@PublicCache(CACHE_STATIC)
@Controller('config')
export class PublicConfigController {
  constructor(
    private readonly config: PublicConfigService,
    private readonly support: SupportService,
    private readonly catalog: CatalogService,
    private readonly cuisines: CuisinesService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Everything in one call: support, pricing, filters, slides, plans, categories, cuisines, cities, FAQs' })
  async all() {
    return { message: 'Config fetched', data: await this.config.getAll() };
  }

  @Get('support')
  @ApiOperation({ summary: 'Support phone / WhatsApp / email / hours (from env)' })
  support_() {
    return { message: 'Support config fetched', data: this.config.getSupport() };
  }

  @Get('pricing')
  @ApiOperation({ summary: 'Delivery fee, tax, minimum order, coins rules, partner commission %, payment methods available' })
  pricing() {
    return { message: 'Pricing config fetched', data: this.config.getPricing() };
  }

  @Get('filters')
  @ApiOperation({ summary: 'Filter chips and sort options for meals and kitchens' })
  filters() {
    return { message: 'Filters fetched', data: this.config.getFilters() };
  }

  @Get('onboarding-slides')
  @ApiOperation({ summary: 'First-run slides for the customer and partner apps' })
  slides() {
    return { message: 'Slides fetched', data: this.config.getOnboardingSlides() };
  }

  @Get('plans')
  @ApiOperation({ summary: 'Partner premium tiers and customer subscription options' })
  plans() {
    return { message: 'Plans fetched', data: this.config.getPlans() };
  }

  @Get('cities')
  @ApiOperation({ summary: 'Serviceable cities with their areas' })
  async cities() {
    return { message: 'Cities fetched', data: await this.config.getCities() };
  }

  @Get('categories')
  @ApiOperation({ summary: 'Meal categories (time slots)' })
  async categories() {
    return { message: 'Categories fetched', data: await this.catalog.getCategories() };
  }

  @Get('faqs')
  @ApiOperation({ summary: 'FAQs (database content, or built-in answers when none are configured)' })
  async faqs(@Query() query: FaqQueryDto) {
    return { message: 'FAQs fetched', data: await this.support.getFaqs(query) };
  }
}
