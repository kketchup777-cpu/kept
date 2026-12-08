/**
 * Display helpers shared by the UI and the agent, so both say the same thing the same way.
 * Inputs that are not ISO dates are returned unchanged rather than throwing.
 */

import type { ISODate, PromiseState } from './types';
import { isIsoDate } from './state';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `2026-12-15` → `Dec 15`. Year omitted: used where the year is obvious from context. */
export function formatDay(d: ISODate): string {
  if (!isIsoDate(d)) return String(d);
  const [, m, day] = d.split('-').map(Number);
  return `${MONTHS[m - 1]} ${day}`;
}

/** `2026-12-15` → `Dec 15, 2026`. */
export function formatDayLong(d: ISODate): string {
  if (!isIsoDate(d)) return String(d);
  return `${formatDay(d)}, ${d.slice(0, 4)}`;
}

/** Slip in days with an explicit sign: 35 → `+35d`, 0 → `0d`, -3 → `-3d`. */
export function formatSlip(days: number): string {
  const n = Math.trunc(Number(days) || 0);
  if (n > 0) return `+${n}d`;
  return `${n === 0 ? 0 : n}d`;
}

const STATE_LABELS: Record<PromiseState, string> = {
  ON_TRACK: 'On track',
  SLIPPED: 'Slipped',
  UNSCHEDULED: 'Unscheduled',
  UNKNOWN: 'Unknown',
  KEPT: 'Kept',
};

/** Human label for a promise state. */
export function stateLabel(state: PromiseState): string {
  return STATE_LABELS[state] ?? String(state);
}
