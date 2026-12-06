import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { KitchenAccount } from '@prisma/client';
import { KitchenAuthGuard } from '../../../identity/kitchen-auth/guards/kitchen-auth.guard';
import { CurrentKitchenAccount } from '../../../identity/kitchen-auth/decorators/current-kitchen.decorator';
import { KitchenScope } from '../../../../common/decorators/kitchen-scope.decorator';
import { KitchenCouponsService } from './kitchen-coupons.service';
import { CreateKitchenCouponDto, SetKitchenCouponActiveDto, UpdateKitchenCouponDto } from './kitchen-coupons.dto';

@ApiTags('Kitchen · Coupons')
@ApiBearerAuth('JWT-auth')
@UseGuards(KitchenAuthGuard)
@KitchenScope()
@Controller('partner/coupons')
export class KitchenCouponsController {
  constructor(private readonly svc: KitchenCouponsService) {}

  @Get()
  @ApiOperation({ summary: 'Your coupons + the limits you can set (percent / flat / validity bounds)' })
  async list(@CurrentKitchenAccount() a: KitchenAccount) {
    return { message: 'Coupons fetched', data: await this.svc.list(a.id) };
  }

  @Post()
  @ApiOperation({
    summary: 'Create a coupon for your own meals',
    description: 'Only applies to your kitchen\'s carts. You bear the discount (commission is charged on the discounted subtotal). Bounds are owner-configurable (default: up to 50% capped at Rs 200, flat up to Rs 200).',
  })
  async create(@CurrentKitchenAccount() a: KitchenAccount, @Body() dto: CreateKitchenCouponDto) {
    return { message: 'Coupon created', data: await this.svc.create(a.id, dto) };
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Edit a coupon (code and type are fixed)' })
  async update(@CurrentKitchenAccount() a: KitchenAccount, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateKitchenCouponDto) {
    return { message: 'Coupon updated', data: await this.svc.update(a.id, id, dto) };
  }

  @Post(':id/active')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Switch a coupon on or off' })
  async setActive(@CurrentKitchenAccount() a: KitchenAccount, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SetKitchenCouponActiveDto) {
    return { message: 'Coupon updated', data: await this.svc.setActive(a.id, id, dto.isActive) };
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a coupon that was never redeemed' })
  async remove(@CurrentKitchenAccount() a: KitchenAccount, @Param('id', ParseUUIDPipe) id: string) {
    return { message: 'Coupon deleted', data: await this.svc.remove(a.id, id) };
  }
}
