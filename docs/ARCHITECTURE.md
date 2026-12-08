# Kept architecture contract

Kept is a Jira Cloud app built on Forge. The contract below covers the verdict rules, the Jira
properties and storage they depend on, and the interfaces used by the app and its tests.

## Hard rules
- No `remotes`, no `permissions.external`, no external URLs/CDNs, no LLM calls. Scopes exactly:
  read:jira-work, write:jira-work, manage:jira-project, storage:app.
- `src/core/**` imports NOTHING outside src/core (no Forge, no node: modules, no Date.now()/new Date() without args,
  no Math.random). All "today" values are passed in as ISO date strings.
- TypeScript must use erasable syntax only (Node 26 type-stripping runs tests): no enums, no namespaces, no
  parameter properties, `import type` for types. Imports are extensionless (`'./state'`) — Forge's bundler needs that;
  tests run with `node --no-deprecation --import ./scripts/resolve-ts.mjs --test-reporter=spec --test 'tests/**/*.test.ts'` (hook copied from SpecFence; the quoted glob works on Node 22 and 26).
- Dates: ISO `YYYY-MM-DD`, compared as UTC days via Date.UTC math. No timezones.

## K1 lessons (live verified — must hold)
- Events: `avi:jira:updated:issue` and `avi:jira:updated:version` (NOT `avi:jira:version:updated`, which lints but never fires).
- Jira emits TWO fixVersions changelog items per move (one with `to`, one with `from`). Use them only for the human-readable
  transition text ("4.2.1 → 4.3"); ALWAYS re-read the dev issue's current `fixVersions` and each version resource.
- First event after install may never arrive → recompute-on-read in every UI/agent read + hourly scheduledTrigger sweep.
  Never advertise an event SLA.
- Index fragment (exact):
  jira:entityProperty: [{ key: kept-index, entityType: issue, propertyKey: kept, values: [{path: state, type: string}, {path: slipDays, type: number}] }]
- `filter: { ignoreSelf: false }` is supported on triggers.
- Missing property must never be treated as ON_TRACK.

## src/core (pure)
types.ts
```ts
export type ISODate = string;
export type PromiseState = 'ON_TRACK' | 'SLIPPED' | 'UNSCHEDULED' | 'UNKNOWN' | 'KEPT';
export interface PromiseRecord {
  id: string; customerIssueKey: string; customerIssueId: string; customerLabel: string;
  promisedDate: ISODate; quoteExcerpt: string;
  devIssueKey: string; devIssueId: string; boundVersionId: string | null; boundVersionName: string | null;
  createdBy: string; createdAt: string; // createdAt is an ISO timestamp supplied by the caller
}
export interface VersionInfo { id: string; name: string; releaseDate: ISODate | null; released: boolean; releasedDate?: ISODate | null; archived?: boolean; projectId?: string }
export type DevView =
  | { status: 'ok'; key: string; id: string; summary?: string; fixVersions: VersionInfo[] }  // fixVersions resolved live
  | { status: 'denied' } | { status: 'missing' } | { status: 'error' };
export type ReasonCode = 'ON_OR_BEFORE' | 'AFTER' | 'NO_FIX_VERSION' | 'NO_RELEASE_DATE' | 'DEV_DENIED' | 'DEV_MISSING' | 'DEV_ERROR' | 'RELEASED_IN_TIME' | 'RELEASED_LATE';
export interface Verdict {
  state: PromiseState; slipDays: number; promisedDate: ISODate;
  planDate: ISODate | null; planVersionId: string | null; planVersionName: string | null;
  reason: ReasonCode;
  renamedFromBound: boolean; // plan version differs from bound version but same date as promise-safe
}
```
state.ts
- `daysBetween(a: ISODate, b: ISODate): number` (b − a, integer days). `isIsoDate(s)`. `addDays(d, n)`.
- `planVersion(fixVersions: VersionInfo[]): VersionInfo | null` — the dev fix lands in the EARLIEST dated fix version among the
  dev issue's current fixVersions (customer gets it at the first release containing it). If none dated → returns the first undated
  (→ UNSCHEDULED). Empty → null.
- `computeVerdict(p: PromiseRecord, dev: DevView): Verdict` rules, in order:
  dev denied/missing/error → UNKNOWN (slipDays 0, planDate null, reason DEV_*; never leak anything);
  no fix version → UNSCHEDULED/NO_FIX_VERSION; plan version without releaseDate → UNSCHEDULED/NO_RELEASE_DATE;
  version.released && (releasedDate ?? releaseDate) <= promised → KEPT/RELEASED_IN_TIME;
  released late → SLIPPED/RELEASED_LATE with slipDays;
  planDate <= promised → ON_TRACK slip 0; planDate > promised → SLIPPED slipDays = daysBetween(promised, planDate).
- `classifyChange(prev: Verdict | null, next: Verdict): { kind: 'FIRST' | 'NO_CHANGE' | 'SAME_DATE_MOVE' | 'EARLIER' | 'SLIPPED' | 'SLIP_WORSENED' | 'SLIP_REDUCED' | 'RECOVERED' | 'UNSCHEDULED' | 'UNKNOWN' | 'KEPT'; alert: boolean; deltaDays: number }`
  alert === true ONLY for SLIPPED, SLIP_WORSENED, UNSCHEDULED (from a dated state). Same-date move/rename (4.2 → 4.2.1), earlier move,
  recovery, NO_CHANGE → alert false. deltaDays = next.planDate − prev.planDate when both dated, else 0.
- `worstState(verdicts)` priority SLIPPED > UNKNOWN > UNSCHEDULED > ON_TRACK > KEPT; `aggregateProperty(verdicts) → { state, slipDays (max), count }`
  (value written to the Jira entity property `kept`; empty list → null meaning "delete property").
adf.ts — `adfToText(doc: unknown): string` (Atlassian Document Format → plain text, paragraphs separated by \n; strings pass through).
parser.ts — Live-Catalog promise suggester.
```ts
export interface TextSource { id: string; kind: 'comment' | 'description'; createdDate: ISODate; text: string }
export interface Suggestion { promisedDate: ISODate; version: VersionInfo | null; quoteExcerpt: string; sourceId: string; confidence: 'high' | 'medium'; basis: 'explicit-date' | 'version-mention' | 'relative-date' }
export function suggestPromises(sources: TextSource[], catalog: VersionInfo[]): Suggestion[]
```
  Matches: ISO dates; "Dec 15", "December 15th", "15 December", "15th of December", with or without year; US "12/15" or "12/15/2026";
  version mentions that match a catalog version name exactly as a token ("4.2" must not match inside "4.2.1"; "v4.2", "release 4.2",
  "in 4.2", "version 4.2") → promisedDate = that version's releaseDate (skip if undated but still return version with medium? no: skip);
  relative: "in N days|weeks", "next week" (+7), "end of the month", "end of next week", "by Friday"/"next Friday" relative to the
  source's createdDate. Year inference: next occurrence on/after (createdDate − 7d). A sentence with a commitment cue
  (promise, promised, commit, committed, will, we'll, by, ship, ships, deliver, ETA, expect, available, land, fixed) → 'high', else 'medium'.
  quoteExcerpt = the sentence containing the match, trimmed to ≤ 160 chars on word boundaries. When an explicit date and a version
  in the same sentence both match, return ONE suggestion with promisedDate = explicit date and version = matched version.
  Dedupe by (promisedDate, sourceId). Sort: high first, then newest source, then earliest date. Never throws on any input.
impact.ts — blast radius + what-if.
```ts
export interface LivePlan { devIssues: Record<string /*devIssueId*/, DevView>; versions: Record<string, VersionInfo> }
export type Scenario =
  | { kind: 'moveIssue'; devIssueId: string; toVersionId: string }
  | { kind: 'shiftVersion'; versionId: string; days: number }
  | { kind: 'setVersionDate'; versionId: string; releaseDate: ISODate };
export interface ImpactRow { promise: PromiseRecord; before: Verdict; after: Verdict; deltaDays: number; change: ReturnType<typeof classifyChange> }
export interface ImpactReport {
  scenario: Scenario; scenarioLabel: string; // e.g. "Move DEV-1 to 4.3 (Jan 19)" / "Push 4.2 by +14d (Dec 15 → Dec 29)"
  affected: ImpactRow[]; newlySlipped: ImpactRow[]; worsened: ImpactRow[]; recovered: ImpactRow[]; unchanged: ImpactRow[];
  customers: string[]; // customerLabel list of affected promises (caller filters visibility)
  maxSlipDays: number;
  safestAlternative: { version: VersionInfo; keepsAll: boolean; totalSlipDays: number } | null; // moveIssue only: among unreleased, dated
     // catalog versions of the same project, the LATEST-dated one that keeps every affected promise; if none keeps all, the one with
     // minimal total slip (tie → earliest date). Never returns the current version for moveIssue.
}
export function applyScenario(plan: LivePlan, s: Scenario): LivePlan  // pure copy
export function simulate(promises: PromiseRecord[], plan: LivePlan, s: Scenario): ImpactReport
export function dependents(promises, plan, target: { devIssueId?: string; versionId?: string }): PromiseRecord[]
```
visibility.ts — `partitionByVisibility(items, isVisible: (customerIssueKey) => boolean) → { visible, restrictedCount }`.
sample.ts — fixture definition only (no I/O): `buildSample(today)` with prefix `[Kept sample]`; dates relative to the seed day:
  promise = 4.2 = 4.2.1 = today + 14, 4.3 = promise + 35 (seeded 2027-01-12 → Jan 26 / Jan 26 / Mar 2)
  (descriptions "Created by Kept sample workspace"); customer tickets ACME (summary "[Kept sample] ACME — SSO login loop blocks
  rollout", comment "Confirmed with ACME on the call: we'll ship the SSO session fix in 4.2, by January 26.") and Globex
  ("[Kept sample] Globex — CSV export truncates long invoices", comment "Told Globex the export fix lands Jan 26, 2027 with release 4.2."),
  dev ticket "[Kept sample] Fix SAML session refresh loop" on 4.2 linked (Relates) to both customers, distractor dev ticket
  "[Kept sample] Upgrade structured logging library" on 4.3, no customer links. The seeder stores the seed day so a repeat seed reuses it; reset counts from the reset day.
labels.ts — formatting helpers shared by UI + agent: `formatDay('2026-12-15') → 'Dec 15'`, `formatDayLong → 'Dec 15, 2026'`,
  `formatSlip(35) → '+35d'`, `stateLabel(state)`.

## src/forge (Forge glue) — see backend worker task
## src/ui — owned by the lead (do not create files there)

## Resolver contract (UI ⇄ backend) — `invoke(name, payload)` returns `{ ok: true, data } | { ok: false, error: { code, message } }`
- `getPanel({})` (issue from context) → PanelModel:
  { issue: { key, id, summary, projectKey, projectId }, viewer: { accountId },
    promises: Array<{ record: PromiseRecord; verdict: Verdict; history: HistoryEntry[]; dev: { key; summary? } | null }>,  // on THIS customer issue
    dependents: null | { devIssue: { key, summary }, planVersion: VersionInfo | null, visible: Array<{ customerIssueKey, customerLabel, promisedDate, verdict }>, restrictedCount: number,
                         moveOptions: Array<{ version: VersionInfo; newlySlipped: number; worsened: number; stillSlipped: number; late: number; maxSlipDays: number }> },  // preventive warning when this issue is a dev issue others depend on
    suggestions: Suggestion[],                      // from this issue's comments+description vs the catalog of the linked dev issues' projects (or own project)
    linkedIssues: Array<{ key, id, summary, fixVersions: VersionInfo[] }>,  // candidate dev issues (issue links), visible to viewer
    catalog: VersionInfo[],                         // versions of the candidate dev project(s)
    jql: { slipped: string; atRisk: string },       // e.g. issue.property[kept].state = "SLIPPED"
    reconciled: boolean,                            // true if recompute-on-read fixed a drifted/missing property
    computedAt: string }
  HistoryEntry: { at: string; kind: classifyChange kind; alert: boolean; from: { versionName, planDate } | null; to: { versionName, planDate }; slipDays: number; source: 'record' | 'issue-event' | 'version-event' | 'read' | 'sweep' }
- `recordPromise({ promisedDate, devIssueKey, quoteExcerpt, customerLabel?, sourceId? })` → { promise, verdict } (customer issue = context issue; createdBy = context.accountId)
- `removePromise({ id })` → { removed: true }
- Both require `EDIT_ISSUES` on the customer issue, checked as the user (`mypermissions?issueKey=…`); otherwise `NO_EDIT_PERMISSION`.
- `getLedger({})` (project from context) → LedgerModel:
  { project: { key, id, name }, groups: Array<{ version: VersionInfo | null /* null = unscheduled */, promises: Array<{record, verdict, customerVisible: boolean}> }>,
    restrictedCount, counts: { ON_TRACK, SLIPPED, UNSCHEDULED, UNKNOWN, KEPT }, versions: VersionInfo[], devIssues: Array<{key,id,summary,fixVersions}>,
    sample: { present: boolean; canManage: boolean }, jql: {...}, computedAt }
  The ledger lists promises whose CUSTOMER issue is in this project OR whose DEV issue is in this project; customers the viewer cannot browse are counted only.
- `simulate({ scenario })` → ImpactReport (customer rows the viewer cannot browse replaced by count `restrictedCount`).
- `seedSample({})` returns the sample issue keys, version IDs and promise count. It reuses matching versions without editing their dates.
- `resetSample({})` deletes tracked app-created issues and versions, removes promises bound to the tracked sample issues and refreshes affected non-sample customer properties. It clears sample metadata, seeds again and returns the seed result plus removal counts.
Demo server exposes the same functions at POST /__resolver/<name> plus POST /__demo/<op> for simulated Jira edits.
