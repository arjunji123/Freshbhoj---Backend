/**
 * Ratings are stored as 0 when nothing has been reviewed yet. Clients must never
 * render that as "0.0" - a brand-new kitchen is "New". Every response funnels
 * the stored value through here so it is `null` until there is a real rating.
 */
export function ratingOrNull(rating: number | null | undefined): number | null {
  return typeof rating === 'number' && rating > 0 ? rating : null;
}
