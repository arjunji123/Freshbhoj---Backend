import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PageMetaDto } from '../../../../common/dto/api-response.dto';
import { NOTIFICATION_CATEGORIES } from './notifications.dto';

export class CustomerNotificationDto {
  @ApiProperty({ description: 'Stable id, prefixed with its source (e.g. `order-event:<uuid>`)' }) id: string;
  @ApiProperty({ enum: NOTIFICATION_CATEGORIES }) category: string;
  @ApiProperty() title: string;
  @ApiProperty() body: string;
  @ApiPropertyOptional({
    description: 'Deep-link hints: `{ orderId }`, `{ subscriptionId }` or `{ walletTransactionId }`',
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  data: Record<string, string> | null;
  @ApiProperty() isRead: boolean;
  @ApiProperty() createdAt: Date;
}

export class NotificationInboxDto {
  @ApiProperty({ type: [CustomerNotificationDto] }) items: CustomerNotificationDto[];
  @ApiProperty({ type: PageMetaDto }) meta: PageMetaDto;
  @ApiProperty({ description: 'Unread count, restricted to the requested `category` when one is given (all categories otherwise)' }) unreadCount: number;
}

export class UnreadCountDto {
  @ApiProperty() unreadCount: number;
}

export class MarkReadResultDto {
  @ApiProperty() readAt: Date;
  @ApiPropertyOptional({ enum: NOTIFICATION_CATEGORIES, nullable: true, description: 'The category that was marked read, null for read-all' })
  category?: string | null;
  @ApiPropertyOptional({ description: 'Unread count across all categories after this call' })
  unreadCount?: number;
  @ApiPropertyOptional({ nullable: true, description: 'Unread count for `category` after this call (null when no category)' })
  categoryUnreadCount?: number | null;
  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'number' }, description: 'Unread count per category' })
  unreadByCategory?: Record<string, number>;
}

export class MarkOneReadResultDto extends MarkReadResultDto {
  @ApiProperty({ example: 'order-event:3f2c...' }) notificationId: string;
}
