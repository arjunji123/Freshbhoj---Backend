import { applyDecorators } from '@nestjs/common';
import { ApiOkResponse, ApiQuery } from '@nestjs/swagger';

/**
 * Documents the shared list params + `{ items, meta }` response. Param `sort`
 * lists the module's whitelist. (Params also come from the DTO; this only adds
 * the human description, so do not worry about duplicates.)
 */
export const ApiAdminList = (opts: { sort?: string[]; csv?: boolean } = {}) =>
  applyDecorators(
    ApiQuery({ name: 'page', required: false, type: Number, description: '1-based, default 1' }),
    ApiQuery({ name: 'limit', required: false, type: Number, description: 'Default 20, max 100' }),
    ApiQuery({ name: 'q', required: false, type: String, description: 'Free-text search' }),
    ApiQuery({
      name: 'sort',
      required: false,
      type: String,
      enum: opts.sort,
      description: `Sort field${opts.sort ? ` (one of: ${opts.sort.join(', ')})` : ''}`,
    }),
    ApiQuery({ name: 'order', required: false, enum: ['asc', 'desc'] }),
    ApiQuery({ name: 'from', required: false, type: String, description: 'IST day YYYY-MM-DD, inclusive' }),
    ApiQuery({ name: 'to', required: false, type: String, description: 'IST day YYYY-MM-DD, inclusive' }),
    ...(opts.csv
      ? [ApiQuery({ name: 'format', required: false, enum: ['json', 'csv'], description: 'csv downloads up to 10,000 rows' })]
      : []),
    ApiOkResponse({
      description:
        'Envelope with data: { items: T[], meta: { page, limit, total, totalPages, hasNextPage } }',
    }),
  );
