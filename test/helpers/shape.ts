/**
 * Tiny structural matcher for response-DTO contracts.
 *   'string' | 'number' | 'boolean' | 'object' | 'array'   - exact typeof
 *   'string?' etc.                                           - typeof OR null
 *   nested object                                            - recursive
 * Extra keys are allowed (additive changes are not breaking); missing keys / wrong types fail.
 */
export type Shape = string | { [k: string]: Shape };

export function shapeErrors(value: any, shape: Shape, path = '$'): string[] {
  if (typeof shape === 'string') {
    const nullable = shape.endsWith('?');
    const type = nullable ? shape.slice(0, -1) : shape;
    if (value === null || value === undefined) return nullable && value === null ? [] : [`${path}: expected ${shape}, got ${value}`];
    if (type === 'array') return Array.isArray(value) ? [] : [`${path}: expected array`];
    if (type === 'any') return [];
    return typeof value === type ? [] : [`${path}: expected ${type}, got ${typeof value}`];
  }
  if (value === null || typeof value !== 'object') return [`${path}: expected object, got ${value}`];
  return Object.entries(shape).flatMap(([k, s]) => shapeErrors(value[k], s, `${path}.${k}`));
}

export function expectShape(value: any, shape: Shape) {
  const errs = shapeErrors(value, shape);
  if (errs.length) throw new Error(`Shape mismatch:\n  ${errs.join('\n  ')}\nvalue: ${JSON.stringify(value).slice(0, 400)}`);
}

export const META: Shape = { page: 'number', limit: 'number', total: 'number', totalPages: 'number', hasNextPage: 'boolean' };
export const MEAL_CARD: Shape = {
  id: 'string', name: 'string', slug: 'string', image: 'string?', images: 'array', price: 'number', foodType: 'string',
  goalTags: 'array', slots: 'array', nutrition: { calories: 'number?', proteinG: 'number?', carbsG: 'number?', fatG: 'number?' },
  ratingCount: 'number', isBestseller: 'boolean', isAvailable: 'boolean', isOrderable: 'boolean', isFavorite: 'boolean',
  kitchen: { id: 'string', name: 'string', slug: 'string', isVerified: 'boolean', isOpenNow: 'boolean' },
};
export const KITCHEN_CARD: Shape = {
  id: 'string', slug: 'string', name: 'string', isVerified: 'boolean', rating: 'number?', ratingCount: 'number', followerCount: 'number',
  prepTimeMins: 'number?', isOpenNow: 'boolean', openingHours: { opensAt: 'string?', closesAt: 'string?' },
};
export const REEL: Shape = {
  id: 'string', videoUrl: 'string', stats: { views: 'number', likes: 'number', shares: 'number' }, isLiked: 'boolean', isSaved: 'boolean',
  kitchen: { id: 'string', name: 'string', isVerified: 'boolean' },
};
