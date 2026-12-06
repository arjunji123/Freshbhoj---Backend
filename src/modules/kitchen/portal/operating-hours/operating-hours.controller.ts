import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseEnumPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { DayOfWeek, KitchenAccount } from '@prisma/client';
import { OperatingHoursService } from './operating-hours.service';
import { CreateClosureDto, RemoveClosureQuery, UpdateDayHoursDto, UpsertHolidayDto } from './dto/operating-hours.dto';
import { HolidayOverrideDto, OperatingHoursDayDto, WeeklyScheduleDto } from './dto/operating-hours.response.dto';
import { KitchenAuthGuard } from '../../../identity/kitchen-auth/guards/kitchen-auth.guard';
import { CurrentKitchenAccount } from '../../../identity/kitchen-auth/decorators/current-kitchen.decorator';
import { ApiEnvelope } from '../../../../common/decorators/api-envelope.decorator';
import { KitchenScope } from '../../../../common/decorators/kitchen-scope.decorator';

/**
 * Emergency Close needs no endpoint here — it's the pre-existing
 * `PATCH /partner/kitchen/accepting-orders` (`KitchenProfileController`), the
 * Timings screen just calls it too.
 */
@ApiTags('Kitchen · Operating Hours')
@ApiBearerAuth('JWT-auth')
@UseGuards(KitchenAuthGuard)
@KitchenScope()
@Controller('partner/operating-hours')
export class OperatingHoursController {
  constructor(private readonly operatingHoursService: OperatingHoursService) {}

  @Get()
  @ApiOperation({ summary: 'Weekly schedule (lazily backfilled from opensAt/closesAt on first read) plus upcoming holiday overrides' })
  @ApiEnvelope(WeeklyScheduleDto)
  async getWeekly(@CurrentKitchenAccount() account: KitchenAccount) {
    return { message: 'Operating hours fetched', data: await this.operatingHoursService.getWeekly(account.id) };
  }

  @Put(':dayOfWeek')
  @ApiOperation({ summary: "Replace one day's sessions" })
  @ApiEnvelope(OperatingHoursDayDto)
  async updateDay(
    @CurrentKitchenAccount() account: KitchenAccount,
    @Param('dayOfWeek', new ParseEnumPipe(DayOfWeek)) dayOfWeek: DayOfWeek,
    @Body() dto: UpdateDayHoursDto,
  ) {
    return {
      message: `${dayOfWeek} hours updated`,
      data: await this.operatingHoursService.updateDay(account.id, dayOfWeek, dto),
    };
  }

  @Post('holidays')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Add or replace a one-off override for a specific date' })
  @ApiEnvelope(HolidayOverrideDto)
  async upsertHoliday(@CurrentKitchenAccount() account: KitchenAccount, @Body() dto: UpsertHolidayDto) {
    return { message: 'Holiday override saved', data: await this.operatingHoursService.upsertHoliday(account.id, dto) };
  }

  @Post('closures')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Schedule a closure (e.g. Diwali 12-14 Nov) with an optional customer-facing message',
    description: 'Closes the kitchen for every day in the range (IST), skips scheduled subscription deliveries in it, and shows customers "Closed until <date>". Max 60 days ahead.',
  })
  async createClosure(@CurrentKitchenAccount() account: KitchenAccount, @Body() dto: CreateClosureDto) {
    return { message: 'Closure scheduled', data: await this.operatingHoursService.createClosure(account.id, dto) };
  }

  @Delete('closures')
  @ApiOperation({ summary: 'Cancel a scheduled closure range; deliveries it skipped are restored' })
  async removeClosure(@CurrentKitchenAccount() account: KitchenAccount, @Query() q: RemoveClosureQuery) {
    return { message: 'Closure removed', data: await this.operatingHoursService.removeClosure(account.id, q.from, q.to) };
  }

  @Delete('holidays/:date')
  @ApiOperation({ summary: 'Remove an override — falls back to the regular weekly schedule for that day' })
  async removeHoliday(@CurrentKitchenAccount() account: KitchenAccount, @Param('date') date: string) {
    return { message: 'Holiday override removed', data: await this.operatingHoursService.removeHoliday(account.id, date) };
  }
}
