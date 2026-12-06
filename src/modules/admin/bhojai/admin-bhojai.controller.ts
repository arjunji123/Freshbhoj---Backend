import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { AdminOnly } from '../core/admin.decorators';
import { ApiAdminList } from '../common';
import { AdminBhojAiService } from './admin-bhojai.service';
import { BhojAiStatsQuery, CONVERSATION_SORT, ListConversationsQuery } from './admin-bhojai.dto';

/** Read-only. Phone numbers are masked (last 4 digits). Opening a conversation is written to the audit log. */
@AdminOnly('BhojAI', 'bhojai')
@Controller('admin/bhojai')
export class AdminBhojAiController {
  constructor(private readonly svc: AdminBhojAiService) {}

  @Get('conversations')
  @ApiOperation({ summary: 'Kitchen BhojAI conversations (filters: kitchenId/accountId, status, escalated, hasError, tool, from/to = started, q)' })
  @ApiAdminList({ sort: CONVERSATION_SORT })
  list(@Query() q: ListConversationsQuery) { return this.svc.list(q); }

  @Get('conversations/:id')
  @ApiOperation({ summary: 'One conversation with messages, tool calls and tool results (masked, audited view)' })
  detail(@Param('id', ParseUUIDPipe) id: string) { return this.svc.detail(id); }

  @Get('stats')
  @ApiOperation({ summary: 'Usage: conversations/messages per day (IST), top tools, tool error rate, escalation rate. Default last 14 days, max 120.' })
  stats(@Query() q: BhojAiStatsQuery) { return this.svc.stats(q); }
}
