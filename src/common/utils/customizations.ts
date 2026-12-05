import { BadRequestException } from '@nestjs/common';

export interface CustomizationGroupRule {
  name?: string | null;
  isRequired?: boolean;
  minSelect?: number;
  maxSelect?: number;
  options: { id: string; isAvailable?: boolean }[];
}

/**
 * Server-side enforcement of a meal's customisation groups - the app UI is
 * never trusted. Shared by add-to-cart, the stateless cart quote and
 * placeOrder so all three apply the same rules:
 *  - every picked id must be an available option of this meal, picked once;
 *  - a group's effective minimum is `max(minSelect, isRequired ? 1 : 0)`
 *    (skipped if the group currently has no available option to pick);
 *  - a group's `maxSelect` (when > 0) is an upper bound.
 * Errors name the group.
 */
export function assertValidCustomizationSelection(
  groups: CustomizationGroupRule[],
  customizationIds: string[],
  mealName?: string,
): void {
  const prefix = mealName ? `${mealName}: ` : '';
  if (new Set(customizationIds).size !== customizationIds.length) {
    throw new BadRequestException(`${prefix}Each add-on can only be selected once`);
  }
  const available = new Set(
    groups.flatMap((g) => g.options.filter((o) => o.isAvailable !== false).map((o) => o.id)),
  );
  if (customizationIds.some((id) => !available.has(id))) {
    throw new BadRequestException(`${prefix}One or more selected add-ons are not available for this meal`);
  }

  const chosen = new Set(customizationIds);
  for (const group of groups) {
    const label = group.name ?? 'this group';
    const picked = group.options.filter((o) => chosen.has(o.id)).length;
    const hasChoices = group.options.some((o) => o.isAvailable !== false);
    const min = Math.max(group.minSelect ?? 0, group.isRequired ? 1 : 0);
    if (hasChoices && picked < min) {
      throw new BadRequestException(
        `${prefix}Please choose ${min === 1 ? 'an option' : `at least ${min} options`} for "${label}"`,
      );
    }
    if (group.maxSelect && picked > group.maxSelect) {
      throw new BadRequestException(`${prefix}You can pick at most ${group.maxSelect} option(s) for "${label}"`);
    }
  }
}
