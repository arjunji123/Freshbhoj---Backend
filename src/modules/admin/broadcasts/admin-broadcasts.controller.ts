import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { AdminOnly, AuditAction } from '../core/admin.decorators';
import { ApiAdminList } from '../common';
import { BroadcastsService } from './broadcasts.service';
import { AudienceFields, BROADCAST_SORT, CreateBroadcastDto, ListBroadcastsQuery, TestBroadcastDto } from './broadcasts.dto';

@AdminOnly('Broadcasts', 'content')
@Controller('admin/broadcasts')
export class AdminBroadcastsController {
  constructor(private readonly svc: BroadcastsService) {}

  @Get() @ApiAdminList({ sort: BROADCAST_SORT })
  @ApiOperation({ summary: 'Broadcast history with per-broadcast stats (+ daily-limit summary)' })
  list(@Query() q: ListBroadcastsQuery) { return this.svc.list(q); }

  @Get('audience') @ApiOperation({ summary: 'Live audience size for a segment (customers / kitchens, with push-capable device counts)' })
  audience(@Query() q: AudienceFields) { return this.svc.preview(q); }

  @Get(':id') @ApiOperation({ summary: 'One broadcast with stats' })
  get(@Param('id') id: string) { return this.svc.get(id); }

  @Post() @AuditAction('broadcast.submit', 'Broadcast')
  @ApiOperation({ summary: 'Create a broadcast and send now, or schedule it with sendAt. Audiences over 100 answer 409 CONFIRM_REQUIRED until confirmAudience equals the audience size.' })
  create(@Body() dto: CreateBroadcastDto) { return this.svc.create(dto); }

  @Post('test') @HttpCode(HttpStatus.OK) @AuditAction('broadcast.test', 'Broadcast')
  @ApiOperation({ summary: 'Send a [Test] notification to one account (by phone). Not counted toward the daily limit.' })
  test(@Body() dto: TestBroadcastDto) { return this.svc.testSend(dto); }

  @Post(':id/send-now') @HttpCode(HttpStatus.OK) @AuditAction('broadcast.send-now-request', 'Broadcast')
  @ApiOperation({ summary: 'Send a scheduled broadcast immediately' })
  sendNow(@Param('id') id: string) { return this.svc.sendNow(id); }

  @Post(':id/cancel') @HttpCode(HttpStatus.OK) @AuditAction('broadcast.cancel', 'Broadcast')
  @ApiOperation({ summary: 'Cancel a scheduled broadcast' })
  cancel(@Param('id') id: string) { return this.svc.cancel(id); }
}
