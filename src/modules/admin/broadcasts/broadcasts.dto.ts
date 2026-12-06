import { Type } from 'class-transformer';
import {
  IsDateString, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength,
} from 'class-validator';
import { AdminListQueryDto } from '../common';

export const BROADCAST_AUDIENCES = ['CUSTOMERS', 'KITCHENS', 'BOTH'] as const;
export const CUSTOMER_SEGMENTS = ['ALL', 'CITY', 'ORDERED_RECENT', 'NEVER_ORDERED', 'SUBSCRIBERS'] as const;
export const KITCHEN_SEGMENTS = ['ALL', 'STATUS'] as const;
export const KITCHEN_STATUSES = ['PENDING_VERIFICATION', 'ONBOARDING', 'UNDER_REVIEW', 'ACTIVE', 'REJECTED', 'SUSPENDED'] as const;
export const BROADCAST_KINDS = ['PROMOTION', 'SERVICE'] as const;
export const BROADCAST_STATUSES = ['SCHEDULED', 'SENDING', 'SENT', 'FAILED', 'CANCELLED'] as const;

/** Who gets it. Flat so the same fields serve the GET preview query and the POST body. */
export class AudienceFields {
  @IsIn(BROADCAST_AUDIENCES as unknown as string[], { message: `audience must be one of ${BROADCAST_AUDIENCES.join(', ')}` })
  audience: (typeof BROADCAST_AUDIENCES)[number];

  @IsOptional() @IsIn(CUSTOMER_SEGMENTS as unknown as string[], { message: `customerSegment must be one of ${CUSTOMER_SEGMENTS.join(', ')}` })
  customerSegment?: (typeof CUSTOMER_SEGMENTS)[number];

  @IsOptional() @IsString() @MinLength(2) @MaxLength(60)
  customerCity?: string;

  /** For ORDERED_RECENT: ordered within the last N days. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(365)
  customerDays?: number;

  @IsOptional() @IsIn(KITCHEN_SEGMENTS as unknown as string[], { message: `kitchenSegment must be one of ${KITCHEN_SEGMENTS.join(', ')}` })
  kitchenSegment?: (typeof KITCHEN_SEGMENTS)[number];

  @IsOptional() @IsIn(KITCHEN_STATUSES as unknown as string[], { message: `kitchenStatus must be one of ${KITCHEN_STATUSES.join(', ')}` })
  kitchenStatus?: (typeof KITCHEN_STATUSES)[number];

  @IsOptional() @IsString() @MinLength(2) @MaxLength(60)
  kitchenCity?: string;
}

export class CreateBroadcastDto extends AudienceFields {
  @IsString() @IsNotEmpty() @MinLength(2) @MaxLength(65)
  title: string;

  @IsString() @IsNotEmpty() @MinLength(2) @MaxLength(240)
  body: string;

  /** In-app path, e.g. /k/some-kitchen. Only with a single-audience broadcast. */
  @IsOptional() @IsString() @MaxLength(200)
  deepLink?: string;

  @IsOptional() @IsIn(BROADCAST_KINDS as unknown as string[])
  kind?: (typeof BROADCAST_KINDS)[number];

  /** ISO time. Omit to send immediately. */
  @IsOptional() @IsDateString()
  sendAt?: string;

  /** Audiences over the threshold need the exact audience size echoed back (2-step confirm). */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0)
  confirmAudience?: number;
}

export class TestBroadcastDto {
  @IsString() @IsNotEmpty() @MinLength(2) @MaxLength(65)
  title: string;

  @IsString() @IsNotEmpty() @MinLength(2) @MaxLength(240)
  body: string;

  @IsOptional() @IsString() @MaxLength(200)
  deepLink?: string;

  /** Phone of a customer and/or kitchen partner account (yours) that receives the test. */
  @IsString() @Matches(/^\+?\d{10,15}$/, { message: 'phone must be 10-15 digits' })
  phone: string;
}

export class ListBroadcastsQuery extends AdminListQueryDto {
  @IsOptional() @IsIn(BROADCAST_STATUSES as unknown as string[])
  status?: (typeof BROADCAST_STATUSES)[number];

  @IsOptional() @IsIn(BROADCAST_AUDIENCES as unknown as string[])
  audience?: (typeof BROADCAST_AUDIENCES)[number];
}

export const BROADCAST_SORT = ['createdAt', 'scheduledAt', 'sentAt', 'status', 'targetedCount'];
