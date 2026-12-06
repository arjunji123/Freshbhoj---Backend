import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { User } from '@prisma/client';
import { IsIn, IsString, MaxLength } from 'class-validator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { ORDER_ISSUE_TYPES, OrderIssueType, OrderSupportService, SUPPORT_LIMITS } from './order-support.service';

export class OpenOrderSupportDto {
  @IsIn(ORDER_ISSUE_TYPES.map((t) => t.value)) issueType: OrderIssueType;
  @IsString() @MaxLength(SUPPORT_LIMITS.messageMax) message: string;
}
export class OrderSupportMessageDto {
  @IsString() @MaxLength(SUPPORT_LIMITS.messageMax) message: string;
}

@ApiTags('Customer · Order help')
@ApiBearerAuth('JWT-auth')
@Controller('customer/orders/:orderId/support')
export class OrderSupportController {
  constructor(private readonly svc: OrderSupportService) {}

  @Get()
  @ApiOperation({ summary: 'Help thread for this order (issue types + the latest ticket with its messages)' })
  async get(@CurrentUser() user: User, @Param('orderId', ParseUUIDPipe) orderId: string) {
    return { message: 'Help fetched', data: await this.svc.get(user.id, orderId) };
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Get help with this order',
    description: 'Opens a support ticket linked to the order (or continues the open one). Kitchen-side issues also notify the kitchen. Rate limited; messages up to 1000 characters.',
  })
  async open(@CurrentUser() user: User, @Param('orderId', ParseUUIDPipe) orderId: string, @Body() dto: OpenOrderSupportDto) {
    return { message: 'Help request sent', data: await this.svc.open(user.id, orderId, dto.issueType, dto.message) };
  }

  @Post('messages')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Add a message to the help thread (reopens a resolved one)' })
  async reply(@CurrentUser() user: User, @Param('orderId', ParseUUIDPipe) orderId: string, @Body() dto: OrderSupportMessageDto) {
    return { message: 'Message sent', data: await this.svc.reply(user.id, orderId, dto.message) };
  }
}
