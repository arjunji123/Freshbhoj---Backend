import { Controller, Get, Query } from '@nestjs/common';
import { PublicCache, CACHE_LISTING } from '../../../common/http/http-cache';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { User } from '@prisma/client';
import { HomeService } from './home.service';
import { Public } from '../../../common/decorators/public.decorator';
import { OptionalUser } from '../../../common/decorators/optional-user.decorator';
import { HomeBannersQueryDto } from './dto/home.dto';
import { HomeBannerDto, HomeFeedDto, SearchSuggestionsDto } from './dto/home.response.dto';
import { ApiEnvelope, ApiEnvelopeArray } from '../../../common/decorators/api-envelope.decorator';

@ApiTags('Discovery · Home')
@Controller('home')
export class HomeController {
  constructor(private readonly homeService: HomeService) {}

  @Public()
  @Get('feed')
  @ApiOperation({
    summary: 'Everything above the Home meal feed in one call',
    description:
      'Greeting, goal chips, categories, featured kitchens, recommended meals, trending reels and any active order. Personalises when a bearer token is present, works signed-out too.',
  })
  @ApiEnvelope(HomeFeedDto, { description: 'Everything above the Home meal feed' })
  async feed(@OptionalUser() user?: User) {
    return { message: 'Home feed fetched', data: await this.homeService.getFeed(user?.id) };
  }

  @Public()
  @PublicCache(CACHE_LISTING)
  @Get('banners')
  @ApiOperation({
    summary: 'Promo banners for the Home screen',
    description: 'Only active banners inside their start/end window, ordered by sortOrder. Banners with no city show everywhere.',
  })
  @ApiEnvelopeArray(HomeBannerDto)
  async banners(@Query() query: HomeBannersQueryDto) {
    return { message: 'Banners fetched', data: await this.homeService.getBanners(query.placement, query.city) };
  }

  @Public()
  @PublicCache(CACHE_LISTING)
  @Get('search-suggestions')
  @ApiOperation({ summary: 'Trending searches shown on the empty Search screen' })
  @ApiEnvelope(SearchSuggestionsDto)
  async suggestions() {
    return {
      message: 'Suggestions fetched',
      data: await this.homeService.getSearchSuggestions(),
    };
  }
}
