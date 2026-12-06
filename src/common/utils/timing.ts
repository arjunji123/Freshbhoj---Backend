/** "HH:mm" -> minutes since midnight. */
export function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map((v) => parseInt(v, 10));
  return h * 60 + m;
}

/**
 * Validates one opening window. End must be strictly after start unless the partner explicitly flagged
 * the window as overnight (closes after midnight), in which case end must be before start (so 00:01-00:00
 * is only valid as an overnight window and equal times are never valid).
 * Returns an error message, or null when fine.
 */
export function timingProblem(start: string, end: string, overnight: boolean): string | null {
  const s = hhmmToMinutes(start);
  const e = hhmmToMinutes(end);
  if (s === e) return `Closing time (${end}) must be different from opening time (${start}).`;
  if (overnight) {
    return e < s ? null : `Overnight hours must close after midnight (earlier than ${start}); turn off "closes after midnight" for ${start}-${end}.`;
  }
  return e > s ? null : `Closing time (${end}) must be after opening time (${start}). If you close after midnight, switch on "closes after midnight".`;
}
