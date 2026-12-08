/**
 * The promise state machine: what does the live Jira plan mean for one customer date?
 *
 * Two rules shape everything here:
 *  - A missing date is never green. No fix version, an undated version, or a dev issue we cannot
 *    read can only produce UNSCHEDULED or UNKNOWN, never ON_TRACK. A promise nobody can check is
 *    not a promise that is being kept.
 *  - Only the customer-visible date matters. Moving the fix from 4.2 to 4.2.1 on the same day
 *    changes nothing for the customer, so it is recorded but never alerts.
 */

import type { DevView, ISODate, PromiseRecord, PromiseState, Verdict, VersionInfo } from './types';

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

/** Days in a month of the proleptic Gregorian calendar (month is 1-12). */
export function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/** True when `s` is a real calendar day written as `YYYY-MM-DD` (rejects 2026-02-30 and timestamps). */
export function isIsoDate(s: unknown): s is ISODate {
  if (typeof s !== 'string') return false;
  const m = ISO_DATE.exec(s);
  if (!m) return false;
  const month = Number(m[2]);
  const day = Number(m[3]);
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(Number(m[1]), month);
}

/** UTC day number (days since 1970-01-01) of an ISO date. Throws RangeError on a non-date. */
export function dayNumber(d: ISODate): number {
  if (!isIsoDate(d)) throw new RangeError(`Not an ISO date: ${String(d)}`);
  const [y, m, day] = d.split('-').map(Number);
  return Date.UTC(y, m - 1, day) / MS_PER_DAY;
}

/** ISO date for a UTC day number (inverse of dayNumber). */
export function fromDayNumber(n: number): ISODate {
  return new Date(n * MS_PER_DAY).toISOString().slice(0, 10);
}

/** Whole days from `a` to `b` (b − a). Pure UTC-day arithmetic, so month, year and leap boundaries are exact. */
export function daysBetween(a: ISODate, b: ISODate): number {
  return dayNumber(b) - dayNumber(a);
}

/** `d` shifted by `n` whole days (n may be negative). */
export function addDays(d: ISODate, n: number): ISODate {
  return fromDayNumber(dayNumber(d) + Math.trunc(n));
}

/** Day of week of an ISO date, 0 = Sunday … 6 = Saturday. 1970-01-01 was a Thursday. */
export function dayOfWeek(d: ISODate): number {
  return (((dayNumber(d) + 4) % 7) + 7) % 7;
}

/**
 * The date a version reaches customers: the actual release day once released
 * (`releasedDate`, falling back to the planned `releaseDate`), otherwise the planned `releaseDate`.
 * Malformed dates count as no date.
 */
export function effectiveDate(v: VersionInfo): ISODate | null {
  const d = v.released ? (v.releasedDate ?? v.releaseDate) : v.releaseDate;
  return isIsoDate(d) ? d : null;
}

/**
 * The version the dev fix actually ships in: the EARLIEST dated version among the dev issue's
 * current fixVersions, because the customer gets the fix at the first release that contains it.
 * Ties keep Jira's order. If none is dated, the first undated one is returned (→ UNSCHEDULED).
 * Empty list → null.
 */
export function planVersion(fixVersions: VersionInfo[]): VersionInfo | null {
  if (!Array.isArray(fixVersions) || fixVersions.length === 0) return null;
  let best: VersionInfo | null = null;
  let bestDay = Infinity;
  for (const v of fixVersions) {
    const d = effectiveDate(v);
    if (d === null) continue;
    const n = dayNumber(d);
    if (n < bestDay) {
      best = v;
      bestDay = n;
    }
  }
  return best ?? fixVersions[0];
}

const DEV_REASON = { denied: 'DEV_DENIED', missing: 'DEV_MISSING', error: 'DEV_ERROR' } as const;

/**
 * Judge one promise against the live dev issue. Rules, first match wins:
 *  1. dev denied / missing / error → UNKNOWN. Nothing about the dev side is copied into the
 *     verdict (no version name, no date), so a viewer without access learns nothing.
 *  2. no fix version → UNSCHEDULED (NO_FIX_VERSION).
 *  3. plan version without a release date → UNSCHEDULED (NO_RELEASE_DATE). Never green.
 *  4. released on/before the promise → KEPT; released after it → SLIPPED (RELEASED_LATE).
 *  5. planned on/before the promise → ON_TRACK, slip 0; after it → SLIPPED by the exact day count.
 * A promise whose own promisedDate is corrupt cannot be judged; it is UNKNOWN (DEV_ERROR), never green.
 */
export function computeVerdict(p: PromiseRecord, dev: DevView): Verdict {
  const unknown = (reason: Verdict['reason']): Verdict => ({
    state: 'UNKNOWN',
    slipDays: 0,
    promisedDate: p.promisedDate,
    planDate: null,
    planVersionId: null,
    planVersionName: null,
    reason,
    renamedFromBound: false,
  });

  if (!dev || dev.status !== 'ok') {
    const status = dev?.status;
    return unknown(status === 'denied' || status === 'missing' ? DEV_REASON[status] : 'DEV_ERROR');
  }
  if (!isIsoDate(p.promisedDate)) return unknown('DEV_ERROR');

  const v = planVersion(dev.fixVersions);
  if (!v) {
    return {
      state: 'UNSCHEDULED',
      slipDays: 0,
      promisedDate: p.promisedDate,
      planDate: null,
      planVersionId: null,
      planVersionName: null,
      reason: 'NO_FIX_VERSION',
      renamedFromBound: false,
    };
  }

  const planDate = effectiveDate(v);
  const base = { promisedDate: p.promisedDate, planVersionId: v.id, planVersionName: v.name };
  if (planDate === null) {
    return { ...base, state: 'UNSCHEDULED', slipDays: 0, planDate: null, reason: 'NO_RELEASE_DATE', renamedFromBound: false };
  }

  const slip = daysBetween(p.promisedDate, planDate);
  let state: PromiseState;
  let reason: Verdict['reason'];
  if (v.released) {
    state = slip <= 0 ? 'KEPT' : 'SLIPPED';
    reason = slip <= 0 ? 'RELEASED_IN_TIME' : 'RELEASED_LATE';
  } else {
    state = slip <= 0 ? 'ON_TRACK' : 'SLIPPED';
    reason = slip <= 0 ? 'ON_OR_BEFORE' : 'AFTER';
  }
  const safe = state === 'ON_TRACK' || state === 'KEPT';
  return {
    ...base,
    state,
    slipDays: Math.max(0, slip),
    planDate,
    reason,
    renamedFromBound: safe && p.boundVersionId !== null && p.boundVersionId !== undefined && p.boundVersionId !== v.id,
  };
}

export type ChangeKind =
  | 'FIRST'
  | 'NO_CHANGE'
  | 'SAME_DATE_MOVE'
  | 'EARLIER'
  | 'SLIPPED'
  | 'SLIP_WORSENED'
  | 'SLIP_REDUCED'
  | 'RECOVERED'
  | 'UNSCHEDULED'
  | 'UNKNOWN'
  | 'KEPT';

export interface Change {
  kind: ChangeKind;
  alert: boolean;
  deltaDays: number;
}

/**
 * What happened between two verdicts of the same promise, and whether a human must be told.
 *
 * alert is true ONLY when the customer date got worse: newly SLIPPED, SLIP_WORSENED, or a dated
 * plan losing its date (UNSCHEDULED from a dated state). Everything else is silent:
 *  - SAME_DATE_MOVE (4.2 → 4.2.1 on the same day, renames) does not change what the customer
 *    sees, and alerting on it is exactly the noise that makes people mute the tool;
 *  - EARLIER, SLIP_REDUCED, RECOVERED and KEPT are good news;
 *  - UNKNOWN (lost access) is shown in the UI but never alerts, so permission flips stay quiet.
 * deltaDays = next.planDate − prev.planDate when both are dated, else 0.
 * A dated plan that moves later but still on/before the promise is NO_CHANGE for the customer
 * (deltaDays still records the move).
 */
export function classifyChange(prev: Verdict | null, next: Verdict): Change {
  const deltaDays = prev && prev.planDate && next.planDate ? daysBetween(prev.planDate, next.planDate) : 0;
  const make = (kind: ChangeKind, alert = false): Change => ({ kind, alert, deltaDays });

  if (!prev) return make('FIRST');
  if (next.state === 'UNKNOWN') return make(prev.state === 'UNKNOWN' ? 'NO_CHANGE' : 'UNKNOWN');
  if (next.state === 'KEPT') return make(prev.state === 'KEPT' ? 'NO_CHANGE' : 'KEPT');
  if (next.state === 'UNSCHEDULED') {
    if (prev.state === 'UNSCHEDULED') return make('NO_CHANGE');
    return make('UNSCHEDULED', prev.planDate !== null);
  }

  // next is dated: ON_TRACK or SLIPPED.
  const prevDated = prev.planDate !== null;
  const moved = prev.planVersionId !== next.planVersionId;
  if (next.state === 'SLIPPED') {
    if (prev.state !== 'SLIPPED') return make('SLIPPED', true);
    if (next.slipDays > prev.slipDays) return make('SLIP_WORSENED', true);
    if (next.slipDays < prev.slipDays) return make('SLIP_REDUCED');
    return make(moved ? 'SAME_DATE_MOVE' : 'NO_CHANGE');
  }
  // next ON_TRACK
  if (!prevDated || prev.state === 'SLIPPED') return make('RECOVERED');
  if (deltaDays < 0) return make('EARLIER');
  if (deltaDays === 0 && moved) return make('SAME_DATE_MOVE');
  return make('NO_CHANGE');
}

const SEVERITY: Record<PromiseState, number> = { SLIPPED: 4, UNKNOWN: 3, UNSCHEDULED: 2, ON_TRACK: 1, KEPT: 0 };

/** The most urgent state in a list: SLIPPED > UNKNOWN > UNSCHEDULED > ON_TRACK > KEPT. Empty → null. */
export function worstState(verdicts: Verdict[]): PromiseState | null {
  let worst: PromiseState | null = null;
  for (const v of verdicts) {
    if (worst === null || SEVERITY[v.state] > SEVERITY[worst]) worst = v.state;
  }
  return worst;
}

export interface AggregateProperty {
  state: PromiseState;
  slipDays: number;
  count: number;
}

/**
 * The value written to the Jira entity property `kept` on a customer issue (indexed for JQL):
 * the worst state, the largest slip, and how many promises the issue carries.
 * Empty → null, meaning "delete the property" — an absent property is never read as ON_TRACK.
 */
export function aggregateProperty(verdicts: Verdict[]): AggregateProperty | null {
  const state = worstState(verdicts);
  if (state === null) return null;
  const slipDays = verdicts.reduce((max, v) => Math.max(max, v.slipDays), 0);
  return { state, slipDays, count: verdicts.length };
}
