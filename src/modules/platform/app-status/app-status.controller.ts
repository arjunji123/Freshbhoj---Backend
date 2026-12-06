import { Controller, Get, Header } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '../../../common/decorators/public.decorator';
import { AppStatusService } from './app-status.service';

@ApiTags('Platform · Config')
@Public()
@Controller('config')
export class AppStatusController {
  constructor(private readonly status: AppStatusService) {}

  @Get('app-status')
  @Header('Cache-Control', 'public, max-age=30, stale-while-revalidate=60')
  @ApiOperation({ summary: 'Maintenance mode + per-platform minimum/latest app version and store URL. Public, cacheable, no auth' })
  async get() {
    return { message: 'App status fetched', data: await this.status.getPublicStatus() };
  }
}
