/**
 * Tiny abuse filter for kitchen-authored public text (e.g. review replies). Deliberately small and
 * word-boundary based (so "class" or "Scunthorpe"-style words are not flagged); not a moderation system -
 * admins can still hide the parent review. Covers common English and Hinglish abuse.
 */
const BLOCKED = [
  'fuck', 'fucking', 'fucker', 'shit', 'bitch', 'bastard', 'asshole', 'dick', 'slut', 'whore', 'cunt',
  'madarchod', 'behenchod', 'bhenchod', 'chutiya', 'chutiye', 'gandu', 'harami', 'haramkhor', 'randi', 'bhosdike', 'lund', 'saala', 'kutta', 'kamina',
];
const RX = new RegExp(`(^|[^a-z0-9])(${BLOCKED.join('|')})([^a-z0-9]|$)`, 'i');

export function containsProfanity(text: string): boolean {
  return RX.test(text.normalize('NFKD').replace(/[̀-ͯ]/g, ''));
}
