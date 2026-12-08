/**
 * Rovo actions for the Promise Keeper agent (all `actionVerb: GET`).
 *
 * Every read runs as the invoking user (`asUser`), so the agent can only report customers the
 * user may browse; anything else is a count (`restrictedCount`). Outputs are compact JSON: a
 * one-sentence `summary`, exact `facts` (ISO dates, integer slipDays, version names, customer
 * keys) and `groundingRules` telling the model never to invent a date.
 *
 * Payload shapes (SpecFence lesson): Rovo passes the declared inputs at the top level of the
 * payload and the invocation location in `payload.context` (e.g. `context.jira.issueKey`), while
 * a function's second argument may carry `extension` instead. Both are read; neither is trusted
 * for identity — the user is whoever `asUser()` acts as.
 */

import { formatDay, formatDayLong, formatSlip } from '../core/labels';
import { isIsoDate } from '../core/state';
import type { Scenario } from '../core/impact';
import { liveUserDeps } from './runtime';
import { KeptError, KeptService, moveCounts, type KeptDeps, type SimulationModel } from './service';

export const GROUNDING_RULES =
  'Use only the dates, versions, slip days and issue keys in `facts`. Never invent, estimate or round a date. ' +
  'If a value is null or a promise is UNKNOWN, say it is unknown. Mention restricted promises only as a count; never guess their customers.';

interface JiraLocation {
  issueKey?: string;
  projectKey?: string;
}

export interface ActionPayload {
  devIssueKey?: string;
  targetVersion?: string;
  versionName?: string;
  shiftDays?: string | number;
  newReleaseDate?: string;
  projectKey?: string;
  customerIssueKey?: string;
  context?: { jira?: JiraLocation; extension?: { issue?: { key?: string }; project?: { key?: string } } };
}

export interface ActionContext {
  extension?: { issue?: { key?: string }; project?: { key?: string } };
  jira?: JiraLocation;
}

export type ActionResult =
  | { ok: true; summary: string; facts: Record<string, unknown>; groundingRules: string }
  | { ok: false; error: { code: string; message: string }; groundingRules: string };

function clean(v: unknown): string | null {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function upper(v: unknown): string | null {
  const s = clean(v);
  return s ? s.toUpperCase() : null;
}

function contextIssueKey(payload: ActionPayload, context: ActionContext): string | null {
  return upper(payload.context?.jira?.issueKey) ?? upper(payload.context?.extension?.issue?.key) ?? upper(context?.extension?.issue?.key) ?? upper(context?.jira?.issueKey);
}

function contextProjectKey(payload: ActionPayload, context: ActionContext): string | null {
  return upper(payload.context?.jira?.projectKey) ?? upper(payload.context?.extension?.project?.key) ?? upper(context?.extension?.project?.key) ?? upper(context?.jira?.projectKey);
}

function failure(code: string, message: string): ActionResult {
  return { ok: false, error: { code, message }, groundingRules: GROUNDING_RULES };
}

async function guard(fn: () => Promise<ActionResult>): Promise<ActionResult> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof KeptError) return failure(error.code, error.message);
    return failure('INTERNAL', 'Kept could not read Jira for this request.');
  }
}

function impactFacts(report: SimulationModel): Record<string, unknown> {
  const row = (r: SimulationModel['affected'][number]) => ({
    customerIssueKey: r.promise.customerIssueKey,
    customer: r.promise.customerLabel,
    promisedDate: r.promise.promisedDate,
    stateBefore: r.before.state,
    stateAfter: r.after.state,
    planBefore: { version: r.before.planVersionName, date: r.before.planDate },
    planAfter: { version: r.after.planVersionName, date: r.after.planDate },
    slipDays: r.after.slipDays,
  });
  return {
    scenario: report.scenarioLabel,
    newlySlipped: report.newlySlipped.map(row),
    worsened: report.worsened.map(row),
    recovered: report.recovered.map(row),
    unchanged: report.unchanged.map(row),
    maxSlipDays: report.maxSlipDays,
    restrictedCount: report.restrictedCount,
    safestAlternative: report.safestAlternative
      ? {
          version: report.safestAlternative.version.name,
          releaseDate: report.safestAlternative.version.releaseDate,
          keepsAll: report.safestAlternative.keepsAll,
          totalSlipDays: report.safestAlternative.totalSlipDays,
        }
      : null,
  };
}

function impactSummary(report: SimulationModel): string {
  const hit = report.newlySlipped.length + report.worsened.length;
  const restricted = report.restrictedCount ? ` (${report.restrictedCount} more promise(s) you cannot view are also in scope)` : '';
  if (report.affected.length === 0 && report.restrictedCount === 0) return `${report.scenarioLabel}: no recorded customer promise depends on this.`;
  const stillLate = moveCounts(report).stillSlipped;
  if (hit === 0 && stillLate > 0) return `${report.scenarioLabel}: no customer date gets worse, but ${stillLate} visible customer promise(s) would stay late${restricted}.`;
  if (hit === 0) return `${report.scenarioLabel}: keeps every visible customer promise${restricted}.`;
  const names = [...report.newlySlipped, ...report.worsened].map((r) => `${r.promise.customerIssueKey} (${formatSlip(r.after.slipDays)})`).join(', ');
  const alt = report.safestAlternative?.keepsAll ? ` Safest alternative: ${report.safestAlternative.version.name} (${formatDayLong(report.safestAlternative.version.releaseDate ?? '')}).` : '';
  return `${report.scenarioLabel}: breaks ${hit} customer promise(s), worst slip ${formatSlip(report.maxSlipDays)}: ${names}${restricted}.${alt}`;
}

/* ------------------------------------------------------------------ check-release-impact */

export async function runCheckReleaseImpact(payload: ActionPayload = {}, context: ActionContext = {}, deps: KeptDeps): Promise<ActionResult> {
  return guard(async () => {
    const svc = new KeptService(deps);
    const devIssueKey = upper(payload.devIssueKey) ?? contextIssueKey(payload, context);
    const targetVersion = clean(payload.targetVersion);
    const versionName = clean(payload.versionName);
    const shiftRaw = clean(payload.shiftDays);
    const newDate = clean(payload.newReleaseDate);
    let projectKey = upper(payload.projectKey);

    let devProject: { key: string; id: string } | null = null;
    if (devIssueKey) {
      const dev = await deps.userJira.getIssue(devIssueKey);
      if (dev.status !== 'ok') return failure('DEV_NOT_VISIBLE', `${devIssueKey} does not exist or you cannot view it.`);
      devProject = { key: dev.data.projectKey, id: dev.data.projectId };
      projectKey ??= dev.data.projectKey;
    }
    projectKey ??= contextProjectKey(payload, context);

    const versionsOf = async (key: string) => {
      const r = await deps.userJira.listProjectVersions(key);
      if (r.status !== 'ok') throw new KeptError('PROJECT_NOT_VISIBLE', `Project ${key} is not visible to you.`);
      return r.data;
    };
    const findVersion = (list: Awaited<ReturnType<typeof versionsOf>>, name: string) =>
      list.find((v) => v.name === name) ?? list.find((v) => v.name.toLowerCase() === name.toLowerCase()) ?? list.find((v) => v.id === name) ?? null;

    let scenario: Scenario | null = null;
    if (devIssueKey && targetVersion && devProject) {
      const versions = await versionsOf(devProject.key);
      const target = findVersion(versions, targetVersion);
      if (!target) return failure('UNKNOWN_VERSION', `No version named "${targetVersion}" in ${devProject.key}. Known: ${versions.map((v) => v.name).join(', ')}.`);
      const dev = await deps.userJira.getIssue(devIssueKey);
      scenario = { kind: 'moveIssue', devIssueId: dev.status === 'ok' ? dev.data.id : devIssueKey, toVersionId: target.id };
      projectKey = devProject.key;
    } else if (versionName && projectKey && (shiftRaw !== null || newDate !== null)) {
      const versions = await versionsOf(projectKey);
      const v = findVersion(versions, versionName);
      if (!v) return failure('UNKNOWN_VERSION', `No version named "${versionName}" in ${projectKey}. Known: ${versions.map((x) => x.name).join(', ')}.`);
      if (newDate !== null) {
        if (!isIsoDate(newDate)) return failure('INVALID_DATE', 'newReleaseDate must be YYYY-MM-DD.');
        scenario = { kind: 'setVersionDate', versionId: v.id, releaseDate: newDate };
      } else {
        const days = Number(shiftRaw);
        if (!Number.isInteger(days)) return failure('INVALID_SHIFT', 'shiftDays must be a whole number of days, e.g. 14 or -3.');
        scenario = { kind: 'shiftVersion', versionId: v.id, days };
      }
    }

    if (scenario && projectKey) {
      const report = await svc.simulate(projectKey, scenario, '');
      return { ok: true, summary: impactSummary(report), facts: impactFacts(report), groundingRules: GROUNDING_RULES };
    }

    if (devIssueKey) {
      // No change proposed: report who depends on this dev issue right now.
      const panel = await svc.panel(devIssueKey, '');
      const deps2 = panel.dependents;
      const rows = (deps2?.visible ?? []).map((r) => ({
        customerIssueKey: r.customerIssueKey,
        customer: r.customerLabel,
        promisedDate: r.promisedDate,
        state: r.verdict.state,
        slipDays: r.verdict.slipDays,
        plan: { version: r.verdict.planVersionName, date: r.verdict.planDate },
      }));
      const restrictedCount = deps2?.restrictedCount ?? 0;
      const plan = deps2?.planVersion ?? null;
      const summary =
        rows.length + restrictedCount === 0
          ? `No recorded customer promise depends on ${devIssueKey}.`
          : `${devIssueKey} ships in ${plan ? `${plan.name} (${plan.releaseDate ? formatDayLong(plan.releaseDate) : 'no release date'})` : 'no fix version'}; ` +
            `${rows.length + restrictedCount} customer promise(s) depend on it${restrictedCount ? `, ${restrictedCount} of them not visible to you` : ''}.`;
      return {
        ok: true,
        summary,
        facts: {
          devIssueKey,
          plan: plan ? { version: plan.name, date: plan.releaseDate } : null,
          dependents: rows,
          restrictedCount,
          moveOptions: (deps2?.moveOptions ?? []).map((m) => ({ version: m.version.name, releaseDate: m.version.releaseDate, newlySlipped: m.newlySlipped, worsened: m.worsened, stillSlipped: m.stillSlipped, maxSlipDays: m.maxSlipDays })),
        },
        groundingRules: GROUNDING_RULES,
      };
    }
    return failure(
      'NEED_INPUT',
      'Give devIssueKey (optionally with targetVersion), or versionName with shiftDays or newReleaseDate and a projectKey.',
    );
  });
}

/* ------------------------------------------------------------------ list-at-risk-promises */

export async function runListAtRiskPromises(payload: ActionPayload = {}, context: ActionContext = {}, deps: KeptDeps): Promise<ActionResult> {
  return guard(async () => {
    const projectKey = upper(payload.projectKey) ?? contextProjectKey(payload, context) ?? (contextIssueKey(payload, context)?.replace(/-\d+$/, '') || null);
    if (!projectKey) return failure('NEED_INPUT', 'projectKey is required (for example SUP or APP).');
    const versionName = clean(payload.versionName);
    const ledger = await new KeptService(deps).ledger(projectKey, '');
    const rows = ledger.groups
      .flatMap((g) => g.promises)
      .filter((r) => r.verdict.state === 'SLIPPED' || r.verdict.state === 'UNSCHEDULED' || r.verdict.state === 'UNKNOWN')
      .filter((r) => !versionName || r.verdict.planVersionName === versionName || r.record.boundVersionName === versionName)
      .sort((a, b) => b.verdict.slipDays - a.verdict.slipDays || a.record.promisedDate.localeCompare(b.record.promisedDate))
      .map((r) => ({
        customerIssueKey: r.record.customerIssueKey,
        customer: r.record.customerLabel,
        promisedDate: r.record.promisedDate,
        state: r.verdict.state,
        slipDays: r.verdict.slipDays,
        plan: { version: r.verdict.planVersionName, date: r.verdict.planDate },
        devIssueKey: r.record.devIssueKey || null,
      }));
    const scope = versionName ? ` on ${versionName}` : '';
    const summary =
      rows.length === 0
        ? `No visible promise in ${projectKey}${scope} is at risk.${ledger.restrictedCount ? ` ${ledger.restrictedCount} promise(s) are not visible to you.` : ''}`
        : `${rows.length} promise(s) in ${projectKey}${scope} are at risk; worst: ${rows[0].customerIssueKey} ${rows[0].state}${rows[0].slipDays ? ` ${formatSlip(rows[0].slipDays)}` : ''}.` +
          (ledger.restrictedCount ? ` ${ledger.restrictedCount} more promise(s) are not visible to you.` : '');
    return {
      ok: true,
      summary,
      facts: { projectKey, versionName, atRisk: rows, counts: ledger.counts, restrictedCount: ledger.restrictedCount, jql: ledger.jql.atRisk },
      groundingRules: GROUNDING_RULES,
    };
  });
}

/* ------------------------------------------------------------------ draft-customer-update */

const SEVERITY: Record<string, number> = { SLIPPED: 4, UNKNOWN: 3, UNSCHEDULED: 2, ON_TRACK: 1, KEPT: 0 };

export async function runDraftCustomerUpdate(payload: ActionPayload = {}, context: ActionContext = {}, deps: KeptDeps): Promise<ActionResult> {
  return guard(async () => {
    const customerIssueKey = upper(payload.customerIssueKey) ?? contextIssueKey(payload, context);
    if (!customerIssueKey) return failure('NEED_INPUT', 'customerIssueKey is required.');
    const panel = await new KeptService(deps).panel(customerIssueKey, '');
    if (panel.promises.length === 0) return failure('NO_PROMISE', `${customerIssueKey} has no recorded customer promise.`);
    const chosen = [...panel.promises].sort((a, b) => SEVERITY[b.verdict.state] - SEVERITY[a.verdict.state] || b.verdict.slipDays - a.verdict.slipDays)[0];
    const env = chosen.dev ? await deps.store.getPromise(chosen.record.id) : null;
    const latest = [...chosen.history].reverse().find((h) => h.transition) ?? null;
    const lastChange = chosen.history[chosen.history.length - 1] ?? null;
    const visible = chosen.dev !== null;
    const facts = {
      customerIssueKey: panel.issue.key,
      customer: chosen.record.customerLabel,
      promisedDate: chosen.record.promisedDate,
      state: chosen.verdict.state,
      slipDays: chosen.verdict.slipDays,
      oldPlan: visible ? { version: chosen.record.boundVersionName, date: env?.boundPlanDate ?? null } : null,
      newPlan: visible ? { version: chosen.verdict.planVersionName, date: chosen.verdict.planDate } : null,
      reason: latest?.transition ?? (lastChange && lastChange.kind !== 'FIRST' ? lastChange.kind : null),
      devIssueKey: chosen.dev?.key ?? null,
      quote: chosen.record.quoteExcerpt,
      otherPromises: panel.promises.length - 1,
    };
    let summary: string;
    if (!visible) {
      summary = `${facts.customer}'s promise for ${formatDayLong(facts.promisedDate)} depends on work you cannot view, so its status is UNKNOWN; do not state a new date.`;
    } else if (facts.state === 'SLIPPED') {
      summary =
        `${facts.customer} was promised ${formatDayLong(facts.promisedDate)}; the fix now ships in ${facts.newPlan?.version} on ${facts.newPlan?.date ? formatDayLong(facts.newPlan.date) : 'an unknown date'}, ` +
        `${facts.slipDays} days late${facts.reason ? ` (${facts.reason})` : ''}.`;
    } else if (facts.state === 'ON_TRACK' || facts.state === 'KEPT') {
      summary = `${facts.customer}'s ${formatDay(facts.promisedDate)} promise is ${facts.state === 'KEPT' ? 'kept' : 'on track'}${facts.newPlan?.version ? ` via ${facts.newPlan.version}` : ''}.`;
    } else {
      summary = `${facts.customer}'s ${formatDay(facts.promisedDate)} promise has no dated release behind it (${facts.state}); do not state a delivery date.`;
    }
    return { ok: true, summary, facts, groundingRules: GROUNDING_RULES };
  });
}

/* ------------------------------------------------------------------ Forge entry points */

export function checkReleaseImpact(payload: ActionPayload, context: ActionContext): Promise<ActionResult> {
  return runCheckReleaseImpact(payload ?? {}, context ?? {}, liveUserDeps());
}

export function listAtRiskPromises(payload: ActionPayload, context: ActionContext): Promise<ActionResult> {
  return runListAtRiskPromises(payload ?? {}, context ?? {}, liveUserDeps());
}

export function draftCustomerUpdate(payload: ActionPayload, context: ActionContext): Promise<ActionResult> {
  return runDraftCustomerUpdate(payload ?? {}, context ?? {}, liveUserDeps());
}
