import { Body, Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { KitchenAccount, User } from '@prisma/client';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { KitchenScope } from '../../../common/decorators/kitchen-scope.decorator';
import { KitchenAuthGuard } from '../../identity/kitchen-auth/guards/kitchen-auth.guard';
import { CurrentKitchenAccount } from '../../identity/kitchen-auth/decorators/current-kitchen.decorator';
import { DevicesService } from './devices.service';
import { RegisterDeviceDto, UnregisterDeviceDto } from './devices.dto';

@ApiTags('Customer · Devices')
@ApiBearerAuth('JWT-auth')
@Controller('customer/devices')
export class CustomerDevicesController {
  constructor(private readonly devices: DevicesService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Register / refresh this device\'s push token (idempotent; one token per device)' })
  async register(@CurrentUser() user: User, @Body() dto: RegisterDeviceDto) {
    return { message: 'Device registered', data: await this.devices.register({ userId: user.id }, dto) };
  }

  @Post('unregister')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove this device\'s push token (call on logout; idempotent)' })
  async unregister(@CurrentUser() user: User, @Body() dto: UnregisterDeviceDto) {
    return { message: 'Device removed', data: await this.devices.unregister({ userId: user.id }, dto.token) };
  }
}

@ApiTags('Kitchen · Devices')
@ApiBearerAuth('JWT-auth')
@UseGuards(KitchenAuthGuard)
@KitchenScope()
@Controller('partner/devices')
export class KitchenDevicesController {
  constructor(private readonly devices: DevicesService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Register / refresh this device\'s push token (idempotent; one token per device)' })
  async register(@CurrentKitchenAccount() account: KitchenAccount, @Body() dto: RegisterDeviceDto) {
    return { message: 'Device registered', data: await this.devices.register({ accountId: account.id }, dto) };
  }

  @Post('unregister')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove this device\'s push token (call on logout; idempotent)' })
  async unregister(@CurrentKitchenAccount() account: KitchenAccount, @Body() dto: UnregisterDeviceDto) {
    return { message: 'Device removed', data: await this.devices.unregister({ accountId: account.id }, dto.token) };
  }
}
