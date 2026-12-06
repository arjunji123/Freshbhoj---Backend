import { AdminBadRequest } from './admin-errors';

/**
 * Builds a Prisma `orderBy` from `?sort=&order=`.
 * `whitelist`: array of field names, or a map of public name -> column path
 * (dotted for relations: { kitchen: 'kitchen.name' }). Unknown sort -> 400.
 * A stable `id` tiebreaker is appended.
 */
export function buildOrderBy(
  query: { sort?: string; order?: 'asc' | 'desc' },
  whitelist: string[] | Record<string, string>,
  fallback: { field: string; order?: 'asc' | 'desc' } = { field: 'createdAt', order: 'desc' },
): any[] {
  const map: Record<string, string> = Array.isArray(whitelist)
    ? Object.fromEntries(whitelist.map((f) => [f, f]))
    : whitelist;
  const nest = (path: string, dir: 'asc' | 'desc') =>
    path.split('.').reduceRight<any>((acc, key) => ({ [key]: acc }), dir);

  let path: string;
  let dir: 'asc' | 'desc';
  if (query.sort) {
    if (!Object.prototype.hasOwnProperty.call(map, query.sort)) throw AdminBadRequest.invalidSort(query.sort, Object.keys(map));
    path = map[query.sort];
    dir = query.order ?? 'asc';
  } else {
    path = map[fallback.field] ?? fallback.field;
    dir = query.order ?? fallback.order ?? 'desc';
  }
  const orderBy = [nest(path, dir)];
  if (path !== 'id') orderBy.push({ id: 'asc' });
  return orderBy;
}
