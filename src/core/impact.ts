/**
 * Blast radius and what-if: which customer dates does a plan change break, before anyone makes it?
 *
 * A scenario is applied to a pure copy of the live plan, every dependent promise is judged before
 * and after with the same state machine the app uses for real events, and the difference is
 * reported. Nothing here touches Jira.
 */

import type { DevView, ISODate, PromiseRecord, Verdict, VersionInfo } from './types';
import { addDays, classifyChange, computeVerdict, effectiveDate, isIsoDate, planVersion } from './state';
import type { Change } from './state';
import { formatDay, formatSlip } from './labels';

export interface LivePlan {
  devIssues: Record<string /* devIssueId */, DevView>;
  versions: Record<string, VersionInfo>;
}

export type Scenario =
  | { kind: 'moveIssue'; devIssueId: string; toVersionId: string }
  | { kind: 'shiftVersion'; versionId: string; days: number }
  | { kind: 'setVersionDate'; versionId: string; releaseDate: ISODate };

export interface ImpactRow {
  promise: PromiseRecord;
  before: Verdict;
  after: Verdict;
  /** Change in customer-facing slip: after.slipDays − before.slipDays. (Plan-date delta is in change.deltaDays.) */
  deltaDays: number;
  change: Change;
}

export interface ImpactReport {
  scenario: Scenario;
  scenarioLabel: string;
  /** Every promise the scenario touches (see dependents()). */
  affected: ImpactRow[];
  /** Became SLIPPED. */
  newlySlipped: ImpactRow[];
  /** Was already slipped and slips further, or lost its date (UNSCHEDULED). */
  worsened: ImpactRow[];
  /** Was SLIPPED/undated and is now ON_TRACK. */
  recovered: ImpactRow[];
  /** Everything else: no customer-visible change for the worse (includes same-date and earlier moves). */
  unchanged: ImpactRow[];
  /** customerLabel of each affected promise, de-duplicated, in order (the caller filters visibility). */
  customers: string[];
  maxSlipDays: number;
  safestAlternative: { version: VersionInfo; keepsAll: boolean; totalSlipDays: number } | null;
}

const MISSING: DevView = { status: 'missing' };

function devOf(plan: LivePlan, devIssueId: string): DevView {
  return plan.devIssues[devIssueId] ?? MISSING;
}

/**
 * The promises a change to `target` would touch, judged on the live plan (not the bound version):
 * by devIssueId → promises on that dev issue; by versionId → promises whose dev issue currently
 * has that fix version. Both given → both must hold. Neither → [].
 */
export function dependents(
  promises: PromiseRecord[],
  plan: LivePlan,
  target: { devIssueId?: string; versionId?: string },
): PromiseRecord[] {
  if (target.devIssueId === undefined && target.versionId === undefined) return [];
  return promises.filter((p) => {
    if (target.devIssueId !== undefined && p.devIssueId !== target.devIssueId) return false;
    if (target.versionId !== undefined) {
      const dev = devOf(plan, p.devIssueId);
      if (dev.status !== 'ok' || !dev.fixVersions.some((v) => v.id === target.versionId)) return false;
    }
    return true;
  });
}

/** Copy of the plan; `replace` (if given) substitutes that version everywhere it appears. */
function copyPlan(plan: LivePlan, replace?: VersionInfo): LivePlan {
  const versions: Record<string, VersionInfo> = {};
  for (const [id, v] of Object.entries(plan.versions)) versions[id] = replace && id === replace.id ? { ...replace } : { ...v };
  const devIssues: Record<string, DevView> = {};
  for (const [id, dev] of Object.entries(plan.devIssues)) {
    devIssues[id] =
      dev.status === 'ok'
        ? { ...dev, fixVersions: dev.fixVersions.map((v) => (replace && v.id === replace.id ? { ...replace } : { ...v })) }
        : { ...dev };
  }
  return { devIssues, versions };
}

/**
 * The plan as it would look after the scenario, as a new object (the input is never mutated).
 * moveIssue replaces the dev issue's fix versions with the target version; shiftVersion moves a
 * dated version by N days (undated versions stay undated); setVersionDate sets the planned date.
 * Unknown ids leave the plan unchanged.
 */
export function applyScenario(plan: LivePlan, s: Scenario): LivePlan {
  if (s.kind === 'moveIssue') {
    const copy = copyPlan(plan);
    const target = plan.versions[s.toVersionId];
    const dev = copy.devIssues[s.devIssueId];
    if (target && dev && dev.status === 'ok') copy.devIssues[s.devIssueId] = { ...dev, fixVersions: [{ ...target }] };
    return copy;
  }
  const v = plan.versions[s.versionId];
  if (!v) return copyPlan(plan);
  let releaseDate = v.releaseDate;
  if (s.kind === 'shiftVersion') {
    releaseDate = isIsoDate(v.releaseDate) ? addDays(v.releaseDate, s.days) : v.releaseDate;
  } else if (isIsoDate(s.releaseDate)) {
    releaseDate = s.releaseDate;
  }
  return copyPlan(plan, { ...v, releaseDate });
}

function dayOrNone(d: ISODate | null): string {
  return d ? formatDay(d) : 'no date';
}

/** Human label for a scenario, e.g. "Move DEV-1 to 4.3 (Jan 19)" or "Push 4.2 by +14d (Dec 15 → Dec 29)". */
export function scenarioLabel(plan: LivePlan, s: Scenario): string {
  if (s.kind === 'moveIssue') {
    const dev = devOf(plan, s.devIssueId);
    const key = dev.status === 'ok' ? dev.key : s.devIssueId;
    const v = plan.versions[s.toVersionId];
    return v ? `Move ${key} to ${v.name} (${dayOrNone(v.releaseDate)})` : `Move ${key} to unknown version`;
  }
  const v = plan.versions[s.versionId];
  if (!v) return 'Change unknown version';
  const from = v.releaseDate;
  if (s.kind === 'shiftVersion') {
    const verb = s.days < 0 ? 'Pull' : 'Push';
    const to = isIsoDate(from) ? addDays(from, s.days) : null;
    const range = to ? `${dayOrNone(from)} → ${formatDay(to)}` : 'no release date';
    return `${verb} ${v.name} by ${formatSlip(s.days)} (${range})`;
  }
  return `Set ${v.name} to ${dayOrNone(s.releaseDate)} (${dayOrNone(from)} → ${dayOrNone(s.releaseDate)})`;
}

function judge(promises: PromiseRecord[], before: LivePlan, after: LivePlan): ImpactRow[] {
  return promises.map((promise) => {
    const b = computeVerdict(promise, devOf(before, promise.devIssueId));
    const a = computeVerdict(promise, devOf(after, promise.devIssueId));
    return { promise, before: b, after: a, deltaDays: a.slipDays - b.slipDays, change: classifyChange(b, a) };
  });
}

/**
 * For a moveIssue, the best version to move to instead: among unreleased, dated, non-archived
 * versions of the target's project (excluding the dev issue's current plan version), the
 * LATEST-dated one that keeps every affected promise — it buys the team the most time without
 * breaking a customer date. If none keeps all, the one with the least total slip (tie → earliest).
 * null when nothing depends on the issue or the issue is not readable.
 */
function safestAlternative(
  affected: PromiseRecord[],
  plan: LivePlan,
  s: Extract<Scenario, { kind: 'moveIssue' }>,
): ImpactReport['safestAlternative'] {
  const dev = devOf(plan, s.devIssueId);
  if (affected.length === 0 || dev.status !== 'ok') return null;
  const current = planVersion(dev.fixVersions);
  const projectId = plan.versions[s.toVersionId]?.projectId ?? current?.projectId;
  let best: { version: VersionInfo; keepsAll: boolean; totalSlipDays: number; date: ISODate } | null = null;
  for (const v of Object.values(plan.versions)) {
    const date = effectiveDate(v);
    if (v.released || v.archived || !date || v.id === current?.id) continue;
    if (projectId !== undefined && v.projectId !== undefined && v.projectId !== projectId) continue;
    const rows = judge(affected, plan, applyScenario(plan, { kind: 'moveIssue', devIssueId: s.devIssueId, toVersionId: v.id }));
    const keepsAll = rows.every((r) => r.after.state === 'ON_TRACK' || r.after.state === 'KEPT');
    const totalSlipDays = rows.reduce((sum, r) => sum + r.after.slipDays, 0);
    const cand = { version: v, keepsAll, totalSlipDays, date };
    if (!best) {
      best = cand;
    } else if (cand.keepsAll !== best.keepsAll) {
      if (cand.keepsAll) best = cand;
    } else if (cand.keepsAll) {
      if (cand.date > best.date) best = cand;
    } else if (cand.totalSlipDays < best.totalSlipDays || (cand.totalSlipDays === best.totalSlipDays && cand.date < best.date)) {
      best = cand;
    }
  }
  return best ? { version: best.version, keepsAll: best.keepsAll, totalSlipDays: best.totalSlipDays } : null;
}

/**
 * Simulate a scenario: judge every touched promise on the current plan and on the changed plan,
 * then bucket the rows by what the customer would experience. Same-date moves land in
 * `unchanged` (no customer-visible change), matching the silent rule of classifyChange.
 */
export function simulate(promises: PromiseRecord[], plan: LivePlan, s: Scenario): ImpactReport {
  const touched =
    s.kind === 'moveIssue'
      ? dependents(promises, plan, { devIssueId: s.devIssueId })
      : dependents(promises, plan, { versionId: s.versionId });
  const affected = judge(touched, plan, applyScenario(plan, s));
  const newlySlipped = affected.filter((r) => r.change.kind === 'SLIPPED');
  const worsened = affected.filter((r) => r.change.alert && r.change.kind !== 'SLIPPED');
  const recovered = affected.filter((r) => r.change.kind === 'RECOVERED');
  const unchanged = affected.filter((r) => !r.change.alert && r.change.kind !== 'RECOVERED');
  const customers: string[] = [];
  for (const r of affected) if (!customers.includes(r.promise.customerLabel)) customers.push(r.promise.customerLabel);
  return {
    scenario: s,
    scenarioLabel: scenarioLabel(plan, s),
    affected,
    newlySlipped,
    worsened,
    recovered,
    unchanged,
    customers,
    maxSlipDays: affected.reduce((max, r) => Math.max(max, r.after.slipDays), 0),
    safestAlternative: s.kind === 'moveIssue' ? safestAlternative(touched, plan, s) : null,
  };
}
