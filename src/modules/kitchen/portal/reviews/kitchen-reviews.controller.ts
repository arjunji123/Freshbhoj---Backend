import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { KitchenAccount } from '@prisma/client';
import { KitchenAuthGuard } from '../../../identity/kitchen-auth/guards/kitchen-auth.guard';
import { CurrentKitchenAccount } from '../../../identity/kitchen-auth/decorators/current-kitchen.decorator';
import { KitchenScope } from '../../../../common/decorators/kitchen-scope.decorator';
import { KitchenReviewsService } from './kitchen-reviews.service';
import { KitchenReviewsQueryDto, ReplyToReviewDto } from './dto/kitchen-reviews.dto';

@ApiTags('Kitchen · Reviews')
@ApiBearerAuth('JWT-auth')
@UseGuards(KitchenAuthGuard)
@KitchenScope()
@Controller('partner/reviews')
export class KitchenReviewsController {
  constructor(private readonly service: KitchenReviewsService) {}

  @Get()
  @ApiOperation({ summary: 'Reviews on your kitchen and dishes (not admin-hidden ones), with your replies' })
  async list(@CurrentKitchenAccount() account: KitchenAccount, @Query() q: KitchenReviewsQueryDto) {
    return { message: 'Reviews fetched', data: await this.service.list(account.id, q) };
  }

  @Put(':id/reply')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reply to (or edit your reply on) a review - one public reply per review; notifies the reviewer' })
  async reply(
    @CurrentKitchenAccount() account: KitchenAccount,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReplyToReviewDto,
  ) {
    return { message: 'Reply saved', data: await this.service.setReply(account.id, id, dto.text) };
  }

  @Delete(':id/reply')
  @ApiOperation({ summary: 'Delete your reply' })
  async remove(@CurrentKitchenAccount() account: KitchenAccount, @Param('id', ParseUUIDPipe) id: string) {
    return { message: 'Reply deleted', data: await this.service.removeReply(account.id, id) };
  }
}
