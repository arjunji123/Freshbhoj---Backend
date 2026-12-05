import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { User } from '@prisma/client';
import { CustomerNotificationsService } from './notifications.service';
import { MarkAllReadDto, NotificationsQueryDto, UnreadCountQueryDto } from './dto/notifications.dto';
import { MarkOneReadResultDto, MarkReadResultDto, NotificationInboxDto, UnreadCountDto } from './dto/notifications.response.dto';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { ApiEnvelope } from '../../../common/decorators/api-envelope.decorator';

@ApiTags('Customer · Notifications')
@ApiBearerAuth('JWT-auth')
@Controller('customer/notifications')
export class CustomerNotificationsController {
  constructor(private readonly notificationsService: CustomerNotificationsService) {}

  @Get()
  @ApiOperation({
    summary: 'Notification inbox — order updates, kitchen messages, wallet credits and subscription changes, newest first',
  })
  @ApiEnvelope(NotificationInboxDto)
  async list(@CurrentUser() user: User, @Query() query: NotificationsQueryDto) {
    return {
      message: 'Notifications fetched',
      data: await this.notificationsService.list(user.id, query.page, query.limit, query.category),
    };
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'Unread badge count' })
  @ApiEnvelope(UnreadCountDto)
  async unreadCount(@CurrentUser() user: User, @Query() query: UnreadCountQueryDto) {
    return { message: 'Unread count fetched', data: await this.notificationsService.unreadCount(user.id, query.category) };
  }

  @Post('read-all')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Mark everything (or one category) in the inbox as read',
    description:
      'Optional `category` (ORDER | SUBSCRIPTION | WALLET) in the JSON body or query string marks only that category read. Without it, everything is marked read. Returns the new unread counts.',
  })
  @ApiEnvelope(MarkReadResultDto)
  async readAll(@CurrentUser() user: User, @Body() body?: MarkAllReadDto, @Query() query?: UnreadCountQueryDto) {
    const category = body?.category ?? query?.category;
    return { message: 'Notifications marked read', data: await this.notificationsService.markAllRead(user.id, category) };
  }

  @Post(':id/read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Mark a single notification read',
    description:
      '`id` is the notification id from the inbox list (e.g. `order-event:<uuid>`). Idempotent. 404 if it is not one of the caller\'s notifications.',
  })
  @ApiParam({ name: 'id', example: 'order-event:3f2c8a1e-0000-4000-8000-000000000000' })
  @ApiEnvelope(MarkOneReadResultDto)
  async readOne(@CurrentUser() user: User, @Param('id') id: string) {
    return { message: 'Notification marked read', data: await this.notificationsService.markRead(user.id, id) };
  }
}
