import { IsBoolean, IsEnum, IsOptional, IsUUID, Matches } from 'class-validator';
import { ConversationStatus } from '@prisma/client';
import { AdminListQueryDto } from '../common';
import { QueryBool } from '../common/query-helpers';

export const CONVERSATION_SORT = ['updatedAt', 'createdAt', 'messages'];

export class ListConversationsQuery extends AdminListQueryDto {
  @IsOptional() @IsUUID() accountId?: string;
  @IsOptional() @IsUUID() kitchenId?: string;
  @IsOptional() @IsEnum(ConversationStatus) status?: ConversationStatus;
  /** Conversations with at least one human-escalation ticket (true) or none (false). */
  @IsOptional() @QueryBool() @IsBoolean() escalated?: boolean;
  /** Conversations where a tool call failed. */
  @IsOptional() @QueryBool() @IsBoolean() hasError?: boolean;
  /** Tool name the assistant called, e.g. getOrderStatus. */
  @IsOptional() @Matches(/^[A-Za-z0-9_]{1,60}$/, { message: 'tool must be a tool name' }) tool?: string;
}

export class BhojAiStatsQuery {
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'from must be YYYY-MM-DD' }) from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'to must be YYYY-MM-DD' }) to?: string;
}
