import { buildPageMeta, PageMeta } from '../../../common/dto/pagination.dto';
import { AdminListQueryDto } from './admin-list-query.dto';

export interface PrismaListDelegate {
  findMany(args?: any): Promise<any[]>;
  count(args?: any): Promise<number>;
}

export interface AdminPage<T> {
  items: T[];
  meta: PageMeta;
}

/**
 * Runs findMany + count in parallel and shapes the standard list response.
 * `args` is a normal Prisma findMany arg object (where/orderBy/select/include).
 *
 *   paginate(this.prisma.kitchen, { where, orderBy, include }, query)
 */
export async function paginate<T = any>(
  delegate: PrismaListDelegate,
  args: { where?: any; orderBy?: any; select?: any; include?: any },
  query: Pick<AdminListQueryDto, 'page' | 'limit'>,
  map?: (row: any) => T,
): Promise<AdminPage<T>> {
  const page = Math.max(query.page ?? 1, 1);
  const limit = Math.min(Math.max(query.limit ?? 20, 1), 100);
  const [rows, total] = await Promise.all([
    delegate.findMany({ ...args, skip: (page - 1) * limit, take: limit }),
    delegate.count({ where: args.where }),
  ]);
  return { items: map ? rows.map(map) : rows, meta: buildPageMeta(page, limit, total) };
}
