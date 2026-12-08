/**
 * The sample workspace, as data only (no I/O). The Forge layer creates these items in a real
 * Jira project, and the demo server and tests reuse the same definition. Every created item
 * carries the `[Kept sample]` prefix or version description so reset removes only what Kept made.
 */

import type { ISODate } from './types';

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

/** 4.2 and 4.2.1 share Dec 15 so the same-date move can be shown; 4.3 (Jan 19) is the slip target. */
export const SAMPLE: SampleDefinition = {
  prefix: SAMPLE_PREFIX,
  linkType: 'Relates',
  versions: [
    { ref: 'v42', name: '4.2', releaseDate: '2026-12-15', description: SAMPLE_VERSION_DESCRIPTION },
    { ref: 'v421', name: '4.2.1', releaseDate: '2026-12-15', description: SAMPLE_VERSION_DESCRIPTION },
    { ref: 'v43', name: '4.3', releaseDate: '2027-01-19', description: SAMPLE_VERSION_DESCRIPTION },
  ],
  customers: [
    {
      ref: 'acme',
      label: 'ACME',
      summary: `${SAMPLE_PREFIX} ACME — SSO login loop blocks rollout`,
      comment: "Confirmed with ACME on the call: we'll ship the SSO session fix in 4.2, by December 15.",
      promisedDate: '2026-12-15',
      versionRef: 'v42',
    },
    {
      ref: 'globex',
      label: 'Globex',
      summary: `${SAMPLE_PREFIX} Globex — CSV export truncates long invoices`,
      comment: 'Told Globex the export fix lands Dec 15, 2026 with release 4.2.',
      promisedDate: '2026-12-15',
      versionRef: 'v42',
    },
  ],
  devIssues: [
    { ref: 'fix', summary: `${SAMPLE_PREFIX} Fix SAML session refresh loop`, fixVersionRef: 'v42', relatesTo: ['acme', 'globex'] },
    { ref: 'distractor', summary: `${SAMPLE_PREFIX} Upgrade structured logging library`, fixVersionRef: 'v43', relatesTo: [] },
  ],
};
