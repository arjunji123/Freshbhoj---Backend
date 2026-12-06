import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

export const DASH_RANGES = ['today', '7d', '30d', '90d'] as const;
export type DashRange = (typeof DASH_RANGES)[number];

export class DashRangeQuery {
  @IsOptional() @IsIn(DASH_RANGES as unknown as string[], { message: 'range must be one of today, 7d, 30d, 90d' })
  range?: DashRange = '7d';
}

export const TIMESERIES_METRICS = ['orders', 'gmv', 'users', 'commission'] as const;
export type TimeseriesMetric = (typeof TIMESERIES_METRICS)[number];

export class TimeseriesQuery extends DashRangeQuery {
  @IsIn(TIMESERIES_METRICS as unknown as string[], { message: 'metric must be one of orders, gmv, users, commission' })
  metric: TimeseriesMetric;
}

export const TOP_BY = ['kitchens', 'meals', 'customers'] as const;
export type TopBy = (typeof TOP_BY)[number];

export class TopQuery extends DashRangeQuery {
  @IsIn(TOP_BY as unknown as string[], { message: 'by must be one of kitchens, meals, customers' })
  by: TopBy;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50)
  limit?: number = 10;
}
