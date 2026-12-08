/**
 * Shared types for Kept's pure core.
 *
 * Everything in src/core is pure: no Forge, no Node built-ins, no clock, no randomness.
 * "Today" never appears here; callers pass ISO dates in.
 */

/** Calendar day as `YYYY-MM-DD`, compared as a UTC day (no time zones). */
export type ISODate = string;

export type PromiseState = 'ON_TRACK' | 'SLIPPED' | 'UNSCHEDULED' | 'UNKNOWN' | 'KEPT';

/** A customer-facing date, bound to the dev issue (and the version it sat on) it depends on. */
export interface PromiseRecord {
  id: string;
  customerIssueKey: string;
  customerIssueId: string;
  customerLabel: string;
  promisedDate: ISODate;
  quoteExcerpt: string;
  devIssueKey: string;
  devIssueId: string;
  boundVersionId: string | null;
  boundVersionName: string | null;
  createdBy: string;
  /** ISO timestamp supplied by the caller (never read from a clock inside core). */
  createdAt: string;
}

export interface VersionInfo {
  id: string;
  name: string;
  releaseDate: ISODate | null;
  released: boolean;
  releasedDate?: ISODate | null;
  archived?: boolean;
  projectId?: string;
}

/** The dev issue as the viewer/app can currently see it. fixVersions are resolved live. */
export type DevView =
  | { status: 'ok'; key: string; id: string; summary?: string; fixVersions: VersionInfo[] }
  | { status: 'denied' }
  | { status: 'missing' }
  | { status: 'error' };

export type ReasonCode =
  | 'ON_OR_BEFORE'
  | 'AFTER'
  | 'NO_FIX_VERSION'
  | 'NO_RELEASE_DATE'
  | 'DEV_DENIED'
  | 'DEV_MISSING'
  | 'DEV_ERROR'
  | 'RELEASED_IN_TIME'
  | 'RELEASED_LATE';

export interface Verdict {
  state: PromiseState;
  slipDays: number;
  promisedDate: ISODate;
  planDate: ISODate | null;
  planVersionId: string | null;
  planVersionName: string | null;
  reason: ReasonCode;
  /** The plan version differs from the bound version, yet the promise is still safe (e.g. 4.2 renamed/moved to 4.2.1 on the same date). */
  renamedFromBound: boolean;
}
