/**
 * The sample workspace, as data only (no I/O). The Forge layer creates these items in a real
 * Jira project, and the demo server and tests reuse the same definition. Every created item
 * carries the `[Kept sample]` prefix or version description so reset removes only what Kept made.
 *
 * Dates are relative to the seed day, passed in as `today` (core never reads a clock): the promise,
 * 4.2 and 4.2.1 land on today + 14 days, and 4.3 lands 35 days after that. A judge who seeds weeks
 * after these lines were written still sees a promise in the future, not a stale green.
 */

import type { ISODate } from './types';
import { addDays, isIsoDate } from './state';
import { formatDayLong } from './labels';

export const SAMPLE_PREFIX = '[Kept sample]';
export const SAMPLE_VERSION_DESCRIPTION = 'Created by Kept sample workspace';

export interface SampleVersion {
  ref: string;
  name: string;
  releaseDate: ISODate;
  description: string;
}

export interface SampleCustomer {
  ref: string;
  label: string;
  summary: string;
  comment: string;
  promisedDate: ISODate;
  versionRef: string;
}

export interface SampleDevIssue {
  ref: string;
  summary: string;
  fixVersionRef: string;
  /** Customer refs linked with the "Relates" link type. */
  relatesTo: string[];
}

export interface SampleDefinition {
  prefix: string;
  linkType: string;
  versions: SampleVersion[];
  customers: SampleCustomer[];
  devIssues: SampleDevIssue[];
}

/** Days from the seed day to the promised date (and to 4.2 / 4.2.1, which ship that same day). */
export const SAMPLE_PROMISE_OFFSET_DAYS = 14;
/** Days 4.3 lands after the promised date: the slip the demo shows. */
export const SAMPLE_SLIP_DAYS = 35;

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** `2027-01-26` → `January 26` (the way a support agent writes a date in a call note). */
function monthDay(d: ISODate): string {
  const [, m, day] = d.split('-').map(Number);
  return `${MONTH_NAMES[m - 1]} ${day}`;
}

/**
 * The sample for a seed made on `today` (YYYY-MM-DD). 4.2 and 4.2.1 share the promised day so the
 * same-date move can be shown; 4.3, 35 days later, is the slip target. Throws on a non-date.
 */
export function buildSample(today: ISODate): SampleDefinition {
  if (!isIsoDate(today)) throw new RangeError(`buildSample needs a YYYY-MM-DD date, got ${String(today)}`);
  const promised = addDays(today, SAMPLE_PROMISE_OFFSET_DAYS);
  const later = addDays(promised, SAMPLE_SLIP_DAYS);
  return {
    prefix: SAMPLE_PREFIX,
    linkType: 'Relates',
    versions: [
      { ref: 'v42', name: '4.2', releaseDate: promised, description: SAMPLE_VERSION_DESCRIPTION },
      { ref: 'v421', name: '4.2.1', releaseDate: promised, description: SAMPLE_VERSION_DESCRIPTION },
      { ref: 'v43', name: '4.3', releaseDate: later, description: SAMPLE_VERSION_DESCRIPTION },
    ],
    customers: [
      {
        ref: 'acme',
        label: 'ACME',
        summary: `${SAMPLE_PREFIX} ACME — SSO login loop blocks rollout`,
        comment: `Confirmed with ACME on the call: we'll ship the SSO session fix in 4.2, by ${monthDay(promised)}.`,
        promisedDate: promised,
        versionRef: 'v42',
      },
      {
        ref: 'globex',
        label: 'Globex',
        summary: `${SAMPLE_PREFIX} Globex — CSV export truncates long invoices`,
        comment: `Told Globex the export fix lands ${formatDayLong(promised)} with release 4.2.`,
        promisedDate: promised,
        versionRef: 'v42',
      },
    ],
    devIssues: [
      { ref: 'fix', summary: `${SAMPLE_PREFIX} Fix SAML session refresh loop`, fixVersionRef: 'v42', relatesTo: ['acme', 'globex'] },
      { ref: 'distractor', summary: `${SAMPLE_PREFIX} Upgrade structured logging library`, fixVersionRef: 'v43', relatesTo: [] },
    ],
  };
}
