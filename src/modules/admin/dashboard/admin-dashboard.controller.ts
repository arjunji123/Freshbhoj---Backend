import { Controller, Get, Query } from '@nestjs/common';
import { adminAgg } from '../../../common/cache/ttl-cache';
import { ApiOperation } from '@nestjs/swagger';
import { AdminOnly } from '../core/admin.decorators';
import { AdminDashboardService } from './admin-dashboard.service';
import { DashRangeQuery, TimeseriesQuery, TopQuery } from './dashboard.dto';

@AdminOnly('Dashboard', 'dashboard')
@Controller('admin/dashboard')
export class AdminDashboardController {
  constructor(private readonly dash: AdminDashboardService) {}

  @Get('ping')
  @ApiOperation({ summary: 'Cheap token check: 200 { ok: true } if the admin token is valid' })
  ping() {
    return { ok: true };
  }

  @Get('overview')
  @ApiOperation({ summary: 'KPI cards (current vs previous period) + attention counters. range=today|7d|30d|90d (IST days)' })
  overview(@Query() q: DashRangeQuery) {
    return adminAgg(`dash:overview:${q.range}`, () => this.dash.overview(q.range!));
  }

  @Get('timeseries')
  @ApiOperation({ summary: 'Zero-filled day-wise series (IST days). metric=orders|gmv|users|commission' })
  timeseries(@Query() q: TimeseriesQuery) {
    return adminAgg(`dash:ts:${q.metric}:${q.range}`, () => this.dash.timeseries(q.metric, q.range!));
  }

  @Get('top')
  @ApiOperation({ summary: 'Leaderboard. by=kitchens|meals|customers, limit<=50' })
  top(@Query() q: TopQuery) {
    return adminAgg(`dash:top:${q.by}:${q.range}:${q.limit ?? 10}`, () => this.dash.top(q.by, q.range!, q.limit ?? 10));
  }

  @Get('recent')
  @ApiOperation({ summary: 'Latest orders, signups and kitchen applications (10 each)' })
  recent() {
    return this.dash.recent();
  }

  @Get('breakdowns')
  @ApiOperation({ summary: 'Orders by status/payment method/city/meal slot, user growth by city' })
  breakdowns(@Query() q: DashRangeQuery) {
    return adminAgg(`dash:bd:${q.range}`, () => this.dash.breakdowns(q.range!));
  }
}
