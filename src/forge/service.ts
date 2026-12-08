/**
 * KeptService: every Kept read and write, independent of Forge.
 *
 * Two Jira clients, two jobs:
 *   - `userJira` answers "what may THIS viewer see?" — every panel/ledger/agent read goes through
 *     it, so a viewer who cannot browse the dev issue gets UNKNOWN and nothing about the plan;
 *   - `appJira` is the authoritative recompute: it re-reads the dev issue and each version live,
 *     writes the customer's `kept` entity property (indexed for JQL) and the promise history.
 *
 * K1 lessons this file enforces:
 *   - Never trust an event payload for dates. Changelog items only produce the human-readable
 *     transition ("4.2.1 → 4.3"); the verdict always comes from a fresh live read.
 *   - Events can be lost (K1's first event never arrived), so every read recomputes and repairs
 *     a missing/drifted property (`reconciled: true`), and the hourly sweep does the same.
 *   - A missing property is never ON_TRACK; an empty promise list deletes the property.
 * Writes are idempotent: each is derived from a fresh live read, so replays converge.
 */

import { formatDay } from '../core/labels';
import { suggestPromises, type Suggestion, type TextSource } from '../core/parser';
import { simulate as simulateCore, type ImpactReport, type ImpactRow, type LivePlan, type Scenario } from '../core/impact';
import { aggregateProperty, classifyChange, computeVerdict, isIsoDate, planVersion, type AggregateProperty } from '../core/state';
import type { DevView, ISODate, PromiseRecord, PromiseState, Verdict, VersionInfo } from '../core/types';
import type { JiraGateway, JiraIssue } from './jira';
import type { HistoryEntry, HistorySource, PromiseEnvelope, PromiseStore } from './store';

export const PROPERTY_KEY = 'kept';
export const QUOTE_MAX = 280;
export const LABEL_MAX = 120;

/**
 * Fits a customer label into LABEL_MAX characters. Long labels end on a word boundary with an
 * ellipsis, so a summary-derived label never stops mid-word ("…Lyon and R").
 */
export function clipLabel(text: string): string {
  if (text.length <= LABEL_MAX) return text;
  const cut = text.slice(0, LABEL_MAX - 1);
  const space = cut.lastIndexOf(' ');
  const head = space >= LABEL_MAX / 2 ? cut.slice(0, space) : cut;
  return `${head.replace(/[\s,;:.—–-]+$/u, '')}…`;
}
export const SWEEP_BATCH = 100;

export const JQL = {
  slipped: 'issue.property[kept].state = "SLIPPED"',
  atRisk: 'issue.property[kept].state in ("SLIPPED", "UNSCHEDULED", "UNKNOWN")',
} as const;

export interface KeptDeps {
  userJira: JiraGateway;
  appJira: JiraGateway;
  store: PromiseStore;
  /** ISO timestamp. */
  clock: () => string;
  /** ISO date (YYYY-MM-DD). */
  today: () => ISODate;
}

export class KeptError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/* ------------------------------------------------------------------ models */

export interface PanelPromise {
  record: PromiseRecord;
  verdict: Verdict;
  history: HistoryEntry[];
  dev: { key: string; summary?: string } | null;
}

export interface DependentRow {
  customerIssueKey: string;
  customerLabel: string;
  promisedDate: ISODate;
  verdict: Verdict;
}

export interface PanelModel {
  issue: { key: string; id: string; summary: string; projectKey: string; projectId: string };
  viewer: { accountId: string };
  promises: PanelPromise[];
  dependents: null | {
    devIssue: { key: string; summary: string };
    planVersion: VersionInfo | null;
    visible: DependentRow[];
    restrictedCount: number;
    /**
     * For each candidate version: promises that would become slipped, slip further, or stay slipped
     * there (`late` is their sum). `late === 0` is the only case the panel calls "on time".
     */
    moveOptions: Array<{ version: VersionInfo; newlySlipped: number; worsened: number; stillSlipped: number; late: number; maxSlipDays: number }>;
  };
  suggestions: Suggestion[];
  linkedIssues: Array<{ key: string; id: string; summary: string; fixVersions: VersionInfo[] }>;
  catalog: VersionInfo[];
  jql: { slipped: string; atRisk: string };
  reconciled: boolean;
  computedAt: string;
  today: ISODate;
}

export interface LedgerRow {
  record: PromiseRecord;
  verdict: Verdict;
  customerVisible: boolean;
}

export interface LedgerModel {
  project: { key: string; id: string; name: string };
  groups: Array<{ version: VersionInfo | null; promises: LedgerRow[] }>;
  restrictedCount: number;
  counts: Record<PromiseState, number>;
  versions: VersionInfo[];
  devIssues: Array<{ key: string; id: string; summary: string; fixVersions: VersionInfo[] }>;
  sample: { present: boolean; canManage: boolean };
  jql: { slipped: string; atRisk: string };
  reconciled: boolean;
  computedAt: string;
  today: ISODate;
}

export type SimulationModel = ImpactReport & { restrictedCount: number };

export interface RecordInput {
  promisedDate?: unknown;
  devIssueKey?: unknown;
  quoteExcerpt?: unknown;
  customerLabel?: unknown;
  sourceId?: unknown;
}

export interface FixVersionItem {
  field?: string;
  fieldId?: string;
  fieldtype?: string;
  from?: string | null;
  fromString?: string | null;
  to?: string | null;
  /** Jira's field name shadows Object.prototype.toString, so it is read only when it is a string. */
  toString?: unknown;
}

export interface IssueEventLike {
  issue?: { id?: string | number; key?: string };
  changelog?: { id?: string | number; items?: FixVersionItem[] };
}

export interface VersionEventLike {
  version?: { id?: string | number; projectId?: string | number; name?: string };
  versionId?: string | number;
}

/* ------------------------------------------------------------------ live reads */

interface DevRead {
  view: DevView;
  issue: JiraIssue | null;
}

/**
 * Reads dev issues and their versions once per operation. Each fix version is re-read from its
 * own resource (K1: never trust a date carried by an issue or event payload); the embedded copy
 * is only a fallback when the version resource itself cannot be read.
 */
export class DevReader {
  private readonly jira: JiraGateway;
  private readonly issues = new Map<string, Promise<DevRead>>();
  private readonly versions = new Map<string, Promise<VersionInfo | null>>();

  constructor(jira: JiraGateway) {
    this.jira = jira;
  }

  /** Seed with a read already made by a client that sees no more than this one. */
  prime(keyOrId: string, read: DevRead): void {
    if (read.view.status === 'ok') {
      this.issues.set(read.view.id, Promise.resolve(read));
      this.issues.set(read.view.key, Promise.resolve(read));
    }
    void keyOrId;
  }

  read(keyOrId: string): Promise<DevRead> {
    const cached = this.issues.get(keyOrId);
    if (cached) return cached;
    const p = this.load(keyOrId);
    this.issues.set(keyOrId, p);
    return p;
  }

  version(id: string): Promise<VersionInfo | null> {
    const cached = this.versions.get(id);
    if (cached) return cached;
    const p = this.jira.getVersion(id).then((r) => (r.status === 'ok' ? r.data : null));
    this.versions.set(id, p);
    return p;
  }

  private async load(keyOrId: string): Promise<DevRead> {
    const r = await this.jira.getIssue(keyOrId);
    if (r.status !== 'ok') return { view: { status: r.status }, issue: null };
    const issue = r.data;
    const fixVersions: VersionInfo[] = [];
    for (const ref of issue.fixVersions) {
      const live = await this.version(ref.id);
      fixVersions.push(live ?? { id: ref.id, name: ref.name, releaseDate: ref.releaseDate, released: ref.released, projectId: issue.projectId });
    }
    return { view: { status: 'ok', key: issue.key, id: issue.id, summary: issue.summary, fixVersions }, issue };
  }
}

/* ------------------------------------------------------------------ helpers */

function isFixVersionItem(item: FixVersionItem | null | undefined): boolean {
  if (!item || (item.fieldtype && item.fieldtype !== 'jira')) return false;
  if (item.fieldId) return item.fieldId === 'fixVersions';
  return ['fix version', 'fix versions', 'fixversion', 'fixversions'].includes(String(item.field ?? '').toLowerCase());
}

/** "4.2.1 → 4.3" from Jira's two-item (addition + removal) changelog shape, or a single pair. */
export function transitionFromItems(items: FixVersionItem[]): string {
  const removed: string[] = [];
  const added: string[] = [];
  for (const item of items) {
    const fromName = Object.hasOwn(item, 'fromString') && typeof item.fromString === 'string' ? item.fromString : '';
    const toName = Object.hasOwn(item, 'toString') && typeof item.toString === 'string' ? item.toString : '';
    if (item.from != null && fromName) removed.push(fromName);
    if (item.to != null && toName) added.push(toName);
  }
  if (removed.length === 0 && added.length === 0) return 'fix version changed';
  return `${removed.join(', ') || 'none'} → ${added.join(', ') || 'none'}`;
}

function sameProperty(current: unknown, next: AggregateProperty | null): boolean {
  if (next === null) return current === null || current === undefined;
  if (!current || typeof current !== 'object') return false;
  const c = current as Record<string, unknown>;
  return c.state === next.state && c.slipDays === next.slipDays && c.count === next.count;
}

function sameVerdict(a: Verdict | null, b: Verdict): boolean {
  return (
    !!a &&
    a.state === b.state &&
    a.slipDays === b.slipDays &&
    a.planDate === b.planDate &&
    a.planVersionId === b.planVersionId &&
    a.planVersionName === b.planVersionName &&
    a.reason === b.reason
  );
}

function redact(record: PromiseRecord): PromiseRecord {
  return { ...record, devIssueKey: '', devIssueId: '', boundVersionId: null, boundVersionName: null };
}

function emptyCounts(): Record<PromiseState, number> {
  return { ON_TRACK: 0, SLIPPED: 0, UNSCHEDULED: 0, UNKNOWN: 0, KEPT: 0 };
}

function promiseId(customerIssueId: string, devIssueId: string, promisedDate: ISODate): string {
  return `p-${customerIssueId}-${devIssueId}-${promisedDate}`;
}

function dateOf(timestamp: string): ISODate | null {
  const d = String(timestamp ?? '').slice(0, 10);
  return isIsoDate(d) ? d : null;
}

function byReleaseDate(a: VersionInfo, b: VersionInfo): number {
  const da = a.releaseDate ?? '9999-12-31';
  const db = b.releaseDate ?? '9999-12-31';
  return da === db ? a.name.localeCompare(b.name) : da < db ? -1 : 1;
}

interface RefreshOptions {
  source: HistorySource;
  /** Compare against the stored property and write only when drifted (reads, sweep). */
  compare: boolean;
  transitionFor?: (env: PromiseEnvelope, prev: Verdict | null, next: Verdict) => string | undefined;
  reader?: DevReader;
}

interface RefreshResult {
  verdicts: Map<string, Verdict>;
  reconciled: number;
  recomputed: number;
  alerts: number;
}

/* ------------------------------------------------------------------ service */

export class KeptService {
  readonly deps: KeptDeps;

  constructor(deps: KeptDeps) {
    this.deps = deps;
  }

  private get store(): PromiseStore {
    return this.deps.store;
  }

  async envelopes(ids: string[]): Promise<PromiseEnvelope[]> {
    const out: PromiseEnvelope[] = [];
    for (const id of [...new Set(ids)]) {
      const env = await this.store.getPromise(id);
      if (env) out.push(env);
    }
    return out;
  }

  /**
   * Authoritative recompute for every promise on the given customer issues, using the app's live
   * view. Appends history for real changes, keeps the last verdict, and writes the `kept` property.
   */
  async refreshCustomers(customerIssueIds: string[], options: RefreshOptions): Promise<RefreshResult> {
    const reader = options.reader ?? new DevReader(this.deps.appJira);
    const result: RefreshResult = { verdicts: new Map(), reconciled: 0, recomputed: 0, alerts: 0 };
    for (const customerId of [...new Set(customerIssueIds)]) {
      const envs = await this.envelopes(await this.store.idsByCustomer(customerId));
      const verdicts: Verdict[] = [];
      for (const env of envs) {
        const { view } = await reader.read(env.record.devIssueId);
        const next = computeVerdict(env.record, view);
        const prev = await this.store.getLastVerdict(env.record.id);
        const change = classifyChange(prev, next);
        if (!sameVerdict(prev, next)) {
          if (change.kind !== 'NO_CHANGE') {
            const transition = options.transitionFor?.(env, prev, next);
            await this.store.appendHistory(env.record.id, {
              at: this.deps.clock(),
              kind: change.kind,
              alert: change.alert,
              from: prev ? { versionName: prev.planVersionName, planDate: prev.planDate } : null,
              to: { versionName: next.planVersionName, planDate: next.planDate },
              state: next.state,
              slipDays: next.slipDays,
              source: options.source,
              ...(transition ? { transition } : {}),
            });
            if (change.alert) result.alerts += 1;
          }
          await this.store.setLastVerdict(env.record.id, next);
        }
        result.verdicts.set(env.record.id, next);
        result.recomputed += 1;
        verdicts.push(next);
      }
      const property = aggregateProperty(verdicts);
      if (options.compare) {
        const current = await this.deps.appJira.getIssueProperty(customerId, PROPERTY_KEY);
        if (current.status === 'error' || current.status === 'denied') continue;
        const value = current.status === 'ok' ? current.data : null;
        if (sameProperty(value, property)) continue;
        result.reconciled += 1;
      }
      if (property) await this.deps.appJira.setIssueProperty(customerId, PROPERTY_KEY, property);
      else await this.deps.appJira.deleteIssueProperty(customerId, PROPERTY_KEY);
    }
    return result;
  }

  /** The app reader, primed with viewer reads that succeeded (the app sees at least as much). */
  private appReaderFrom(userReads: DevRead[]): DevReader {
    const reader = new DevReader(this.deps.appJira);
    for (const read of userReads) if (read.view.status === 'ok') reader.prime(read.view.id, read);
    return reader;
  }

  private async customerVisible(customerIssueKey: string, cache: Map<string, boolean>): Promise<boolean> {
    const cached = cache.get(customerIssueKey);
    if (cached !== undefined) return cached;
    const r = await this.deps.userJira.getIssue(customerIssueKey);
    const visible = r.status === 'ok';
    cache.set(customerIssueKey, visible);
    return visible;
  }

  /* ---------------------------------------------------------------- panel */

  async panel(issueKey: string, accountId: string): Promise<PanelModel> {
    const issueRes = await this.deps.userJira.getIssue(issueKey);
    if (issueRes.status !== 'ok') throw new KeptError('ISSUE_NOT_VISIBLE', `Issue ${issueKey} is not visible to you.`);
    const issue = issueRes.data;
    const userReader = new DevReader(this.deps.userJira);
    const userReads: DevRead[] = [];

    // Promises on THIS issue (customer role), judged as the viewer sees the dev side.
    const own = await this.envelopes(await this.store.idsByCustomer(issue.id));
    const ownReads = new Map<string, DevRead>();
    for (const env of own) {
      const read = await userReader.read(env.record.devIssueId);
      ownReads.set(env.record.id, read);
      userReads.push(read);
    }

    // Dependents (dev role): promises other customers hold against this issue.
    const asDev = await this.envelopes(await this.store.idsByDev(issue.id));
    const selfRead = asDev.length > 0 ? await userReader.read(issue.id) : null;
    if (selfRead) userReads.push(selfRead);

    // Authoritative recompute + property repair for every customer touched by this view.
    const appReader = this.appReaderFrom(userReads);
    const refreshed = await this.refreshCustomers(
      [...(own.length > 0 ? [issue.id] : []), ...asDev.map((e) => e.record.customerIssueId)],
      { source: 'read', compare: true, reader: appReader },
    );

    const promises: PanelPromise[] = [];
    for (const env of own) {
      const read = ownReads.get(env.record.id)!;
      const verdict = computeVerdict(env.record, read.view);
      if (read.view.status !== 'ok') {
        // The viewer cannot see the dev issue: UNKNOWN, and nothing about the plan leaks.
        promises.push({ record: redact(env.record), verdict, history: [], dev: null });
      } else {
        promises.push({
          record: env.record,
          verdict,
          history: await this.store.getHistory(env.record.id),
          dev: { key: read.view.key, summary: read.view.summary },
        });
      }
    }

    let dependents: PanelModel['dependents'] = null;
    if (selfRead && selfRead.view.status === 'ok') {
      const view = selfRead.view;
      const visibility = new Map<string, boolean>();
      const visible: DependentRow[] = [];
      let restrictedCount = 0;
      for (const env of asDev) {
        if (await this.customerVisible(env.record.customerIssueKey, visibility)) {
          visible.push({
            customerIssueKey: env.record.customerIssueKey,
            customerLabel: env.record.customerLabel,
            promisedDate: env.record.promisedDate,
            verdict: computeVerdict(env.record, view),
          });
        } else {
          restrictedCount += 1;
        }
      }
      const current = planVersion(view.fixVersions);
      const versionsRes = await this.deps.userJira.listProjectVersions(issue.projectId);
      const versions = versionsRes.status === 'ok' ? versionsRes.data : [];
      const plan: LivePlan = {
        devIssues: { [issue.id]: view },
        versions: Object.fromEntries([...versions, ...view.fixVersions].map((v) => [v.id, v])),
      };
      const records = asDev.map((e) => e.record);
      const moveOptions = versions
        .filter((v) => !v.released && !v.archived && v.releaseDate && v.id !== current?.id)
        .sort(byReleaseDate)
        .map((v) => {
          const report = simulateCore(records, plan, { kind: 'moveIssue', devIssueId: issue.id, toVersionId: v.id });
          return { version: v, ...moveCounts(report), maxSlipDays: report.maxSlipDays };
        });
      dependents = {
        devIssue: { key: issue.key, summary: issue.summary },
        planVersion: current,
        visible,
        restrictedCount,
        moveOptions,
      };
    }

    // Candidate dev issues: this issue's links the viewer can see, with live fix versions.
    const linkedIssues: PanelModel['linkedIssues'] = [];
    const catalogProjects: string[] = [];
    for (const link of issue.links) {
      if (link.issue.id === issue.id || linkedIssues.some((l) => l.id === link.issue.id)) continue;
      const read = await userReader.read(link.issue.id);
      if (read.view.status !== 'ok' || !read.issue) continue;
      linkedIssues.push({ key: read.view.key, id: read.view.id, summary: read.view.summary ?? '', fixVersions: read.view.fixVersions });
      if (!catalogProjects.includes(read.issue.projectId)) catalogProjects.push(read.issue.projectId);
    }
    if (catalogProjects.length === 0) catalogProjects.push(issue.projectId);
    const catalog: VersionInfo[] = [];
    for (const projectId of catalogProjects) {
      const r = await this.deps.userJira.listProjectVersions(projectId);
      if (r.status === 'ok') for (const v of r.data) if (!v.archived) catalog.push(v);
    }
    catalog.sort(byReleaseDate);

    // Suggestions from this issue's own words, minus dates already recorded here.
    const sources: TextSource[] = [];
    const created = dateOf(issue.created) ?? this.deps.today();
    if (issue.description.trim()) sources.push({ id: `description:${issue.id}`, kind: 'description', createdDate: created, text: issue.description });
    const comments = await this.deps.userJira.getComments(issue.id);
    if (comments.status === 'ok') {
      for (const c of comments.data) {
        sources.push({ id: `comment:${c.id}`, kind: 'comment', createdDate: dateOf(c.created) ?? created, text: c.text });
      }
    }
    const recorded = new Set(own.map((e) => e.record.promisedDate));
    const suggestions = suggestPromises(sources, catalog).filter((s) => !recorded.has(s.promisedDate));

    return {
      issue: { key: issue.key, id: issue.id, summary: issue.summary, projectKey: issue.projectKey, projectId: issue.projectId },
      viewer: { accountId },
      promises,
      dependents,
      suggestions,
      linkedIssues,
      catalog,
      jql: { ...JQL },
      reconciled: refreshed.reconciled > 0,
      computedAt: this.deps.clock(),
      today: this.deps.today(),
    };
  }

  /* ---------------------------------------------------------------- record / remove */

  /**
   * Recording or removing a promise makes the app write the customer ticket's `kept` property, so
   * the viewer must be allowed to edit that ticket (EDIT_ISSUES, checked as the user). Browse
   * access alone is not enough; an unreadable answer fails closed.
   */
  private async requireEdit(issueKey: string, action: string): Promise<void> {
    const perm = await this.deps.userJira.hasIssuePermission(issueKey, 'EDIT_ISSUES');
    if (perm.status !== 'ok' || perm.data !== true) {
      throw new KeptError('NO_EDIT_PERMISSION', `You can view ${issueKey}, but you need permission to edit it to ${action} it.`);
    }
  }

  async recordPromise(issueKey: string, accountId: string, input: RecordInput): Promise<{ promise: PromiseRecord; verdict: Verdict; duplicate: boolean }> {
    const promisedDate = typeof input.promisedDate === 'string' ? input.promisedDate.trim() : '';
    if (!isIsoDate(promisedDate)) throw new KeptError('INVALID_DATE', 'promisedDate must be a real calendar date in YYYY-MM-DD form.');
    const devIssueKey = typeof input.devIssueKey === 'string' ? input.devIssueKey.trim().toUpperCase() : '';
    if (!devIssueKey) throw new KeptError('INVALID_DEV_ISSUE', 'devIssueKey is required.');
    const quote = typeof input.quoteExcerpt === 'string' ? input.quoteExcerpt.trim() : '';
    if (quote.length > QUOTE_MAX) throw new KeptError('QUOTE_TOO_LONG', `quoteExcerpt must be at most ${QUOTE_MAX} characters.`);
    if (input.quoteExcerpt !== undefined && typeof input.quoteExcerpt !== 'string') throw new KeptError('INVALID_QUOTE', 'quoteExcerpt must be text.');

    const customerRes = await this.deps.userJira.getIssue(issueKey);
    if (customerRes.status !== 'ok') throw new KeptError('ISSUE_NOT_VISIBLE', `Issue ${issueKey} is not visible to you.`);
    const customer = customerRes.data;
    await this.requireEdit(customer.key, 'record a promise on');

    const userReader = new DevReader(this.deps.userJira);
    const devRead = await userReader.read(devIssueKey);
    if (devRead.view.status !== 'ok' || !devRead.issue) {
      throw new KeptError('DEV_NOT_VISIBLE', `Dev issue ${devIssueKey} does not exist or is not visible to you.`);
    }
    const dev = devRead.issue;
    if (dev.id === customer.id) throw new KeptError('SELF_BINDING', 'A promise must be bound to a different (dev) issue.');

    const rawLabel = typeof input.customerLabel === 'string' ? input.customerLabel.trim() : '';
    const customerLabel = clipLabel(rawLabel || customer.summary.trim());
    const id = promiseId(customer.id, dev.id, promisedDate);
    const appReader = this.appReaderFrom([devRead]);

    const existing = await this.store.getPromise(id);
    if (existing) {
      await this.refreshCustomers([customer.id], { source: 'read', compare: true, reader: appReader });
      return { promise: existing.record, verdict: computeVerdict(existing.record, devRead.view), duplicate: true };
    }

    const bound = planVersion(devRead.view.fixVersions);
    const record: PromiseRecord = {
      id,
      customerIssueKey: customer.key,
      customerIssueId: customer.id,
      customerLabel,
      promisedDate,
      quoteExcerpt: quote,
      devIssueKey: dev.key,
      devIssueId: dev.id,
      boundVersionId: bound?.id ?? null,
      boundVersionName: bound?.name ?? null,
      createdBy: accountId,
      createdAt: this.deps.clock(),
    };
    const verdict = computeVerdict(record, devRead.view);
    await this.store.putPromise({ record, customerProjectId: customer.projectId, devProjectId: dev.projectId, boundPlanDate: verdict.planDate });
    await this.store.appendHistory(id, {
      at: record.createdAt,
      kind: 'FIRST',
      alert: false,
      from: null,
      to: { versionName: verdict.planVersionName, planDate: verdict.planDate },
      state: verdict.state,
      slipDays: verdict.slipDays,
      source: 'record',
    });
    await this.store.setLastVerdict(id, verdict);
    await this.refreshCustomers([customer.id], { source: 'record', compare: false, reader: appReader });
    return { promise: record, verdict, duplicate: false };
  }

  async removePromise(issueKey: string, accountId: string, id: unknown): Promise<{ removed: true }> {
    void accountId;
    const customerRes = await this.deps.userJira.getIssue(issueKey);
    if (customerRes.status !== 'ok') throw new KeptError('ISSUE_NOT_VISIBLE', `Issue ${issueKey} is not visible to you.`);
    await this.requireEdit(customerRes.data.key, 'remove a promise from');
    const env = typeof id === 'string' ? await this.store.getPromise(id) : null;
    // Only promises held by the issue in context can be removed from it.
    if (!env || env.record.customerIssueId !== customerRes.data.id) throw new KeptError('NOT_FOUND', 'No such promise on this issue.');
    await this.store.removePromise(env.record.id);
    await this.refreshCustomers([customerRes.data.id], { source: 'read', compare: false });
    return { removed: true };
  }

  /* ---------------------------------------------------------------- ledger */

  /**
   * Versions of this project plus those of every dev project the given reads belong to, as the
   * viewer can list them, sorted by release date. Projects the viewer cannot list contribute none.
   */
  private async catalogFor(projectId: string, reads: DevRead[]): Promise<VersionInfo[]> {
    const projectIds = [projectId];
    for (const r of reads) if (r.issue && !projectIds.includes(r.issue.projectId)) projectIds.push(r.issue.projectId);
    const out = new Map<string, VersionInfo>();
    for (const id of projectIds) {
      const res = await this.deps.userJira.listProjectVersions(id);
      if (res.status === 'ok') for (const v of res.data) if (!out.has(v.id)) out.set(v.id, v);
    }
    return [...out.values()].sort(byReleaseDate);
  }

  async projectPromises(projectId: string): Promise<PromiseEnvelope[]> {
    return this.envelopes([...(await this.store.idsByCustomerProject(projectId)), ...(await this.store.idsByDevProject(projectId))]);
  }

  async ledger(projectKey: string, accountId: string): Promise<LedgerModel> {
    void accountId;
    const projectRes = await this.deps.userJira.getProject(projectKey);
    if (projectRes.status !== 'ok') throw new KeptError('PROJECT_NOT_VISIBLE', `Project ${projectKey} is not visible to you.`);
    const project = projectRes.data;
    const envs = await this.projectPromises(project.id);

    const userReader = new DevReader(this.deps.userJira);
    const visibility = new Map<string, boolean>();
    const rows: Array<{ env: PromiseEnvelope; read: DevRead; verdict: Verdict }> = [];
    let restrictedCount = 0;
    for (const env of envs) {
      if (!(await this.customerVisible(env.record.customerIssueKey, visibility))) {
        restrictedCount += 1;
        continue;
      }
      const read = await userReader.read(env.record.devIssueId);
      rows.push({ env, read, verdict: computeVerdict(env.record, read.view) });
    }

    const refreshed = await this.refreshCustomers(
      envs.map((e) => e.record.customerIssueId),
      { source: 'read', compare: true, reader: this.appReaderFrom(rows.map((r) => r.read)) },
    );

    // A customer project usually has no versions of its own: the what-if needs the release
    // catalog of every dev project its visible promises depend on, read as the viewer.
    const versions = await this.catalogFor(project.id, rows.map((r) => r.read));
    const known = new Map<string, VersionInfo>(versions.map((v) => [v.id, v]));
    const groups = new Map<string, { version: VersionInfo | null; promises: LedgerRow[] }>();
    const counts = emptyCounts();
    const devIssues = new Map<string, LedgerModel['devIssues'][number]>();
    for (const { env, read, verdict } of rows) {
      counts[verdict.state] += 1;
      const devVisible = read.view.status === 'ok';
      if (read.view.status === 'ok') {
        for (const v of read.view.fixVersions) if (!known.has(v.id)) known.set(v.id, v);
        if (read.issue && !devIssues.has(read.view.id)) {
          devIssues.set(read.view.id, { key: read.view.key, id: read.view.id, summary: read.view.summary ?? '', fixVersions: read.view.fixVersions });
        }
      }
      const groupKey = devVisible && verdict.planVersionId ? verdict.planVersionId : '';
      if (!groups.has(groupKey)) groups.set(groupKey, { version: groupKey ? known.get(groupKey) ?? null : null, promises: [] });
      groups.get(groupKey)!.promises.push({ record: devVisible ? env.record : redact(env.record), verdict, customerVisible: true });
    }
    const ordered = [...groups.values()].sort((a, b) => {
      if (!a.version) return 1;
      if (!b.version) return -1;
      return byReleaseDate(a.version, b.version);
    });
    for (const g of ordered) g.promises.sort((a, b) => (a.record.promisedDate < b.record.promisedDate ? -1 : a.record.promisedDate > b.record.promisedDate ? 1 : a.record.customerIssueKey.localeCompare(b.record.customerIssueKey)));

    const sample = await this.store.getMeta<unknown>(`sample:${project.id}`);
    const admin = await this.deps.userJira.hasProjectPermission(project.key, 'ADMINISTER_PROJECTS');

    return {
      project,
      groups: ordered,
      restrictedCount,
      counts,
      versions,
      devIssues: [...devIssues.values()],
      sample: { present: !!sample, canManage: admin.status === 'ok' && admin.data === true },
      jql: { ...JQL },
      reconciled: refreshed.reconciled > 0,
      computedAt: this.deps.clock(),
      today: this.deps.today(),
    };
  }

  /* ---------------------------------------------------------------- what-if */

  async simulate(projectKey: string, scenario: unknown, accountId: string): Promise<SimulationModel> {
    void accountId;
    const s = parseScenario(scenario);
    const projectRes = await this.deps.userJira.getProject(projectKey);
    if (projectRes.status !== 'ok') throw new KeptError('PROJECT_NOT_VISIBLE', `Project ${projectKey} is not visible to you.`);
    const project = projectRes.data;
    // Promises whose customer OR dev issue lives here, as in the ledger the simulator sits beside.
    const envs = await this.projectPromises(project.id);
    if (s.kind === 'moveIssue' && !envs.some((e) => e.record.devIssueId === s.devIssueId)) {
      // The moved issue may have no promises yet; still validate it exists for the viewer.
      const r = await this.deps.userJira.getIssue(s.devIssueId);
      if (r.status !== 'ok') throw new KeptError('DEV_NOT_VISIBLE', 'That dev issue is not visible to you.');
    }
    const reader = new DevReader(this.deps.userJira);
    const devIssues: Record<string, DevView> = {};
    const ids = new Set(envs.map((e) => e.record.devIssueId));
    if (s.kind === 'moveIssue') ids.add(s.devIssueId);
    const reads: DevRead[] = [];
    for (const id of ids) {
      const read = await reader.read(id);
      reads.push(read);
      devIssues[id] = read.view;
    }
    const catalog = await this.catalogFor(project.id, reads);
    const versions: Record<string, VersionInfo> = {};
    for (const v of catalog) versions[v.id] = v;
    for (const view of Object.values(devIssues)) if (view.status === 'ok') for (const v of view.fixVersions) versions[v.id] ??= v;
    const targetVersion = s.kind === 'moveIssue' ? s.toVersionId : s.versionId;
    if (!catalog.some((v) => v.id === targetVersion)) {
      throw new KeptError('INVALID_VERSION', 'That version is not in this project or in a project its promises depend on.');
    }

    const report = simulateCore(envs.map((e) => e.record), { devIssues, versions }, s);
    const visibility = new Map<string, boolean>();
    const hidden = new Set<string>();
    for (const row of report.affected) {
      if (!(await this.customerVisible(row.promise.customerIssueKey, visibility))) hidden.add(row.promise.id);
    }
    const keep = (rows: ImpactRow[]) => rows.filter((r) => !hidden.has(r.promise.id));
    const affected = keep(report.affected);
    const customers: string[] = [];
    for (const r of affected) if (!customers.includes(r.promise.customerLabel)) customers.push(r.promise.customerLabel);
    return {
      ...report,
      affected,
      newlySlipped: keep(report.newlySlipped),
      worsened: keep(report.worsened),
      recovered: keep(report.recovered),
      unchanged: keep(report.unchanged),
      customers,
      restrictedCount: hidden.size,
    };
  }

  /* ---------------------------------------------------------------- events + sweep */

  async onIssueEvent(event: IssueEventLike): Promise<{ handled: boolean; reason?: string; recomputed?: number; alerts?: number; transition?: string }> {
    const items = (Array.isArray(event?.changelog?.items) ? event.changelog!.items! : []).filter(isFixVersionItem);
    if (items.length === 0) return { handled: false, reason: 'no-fix-version-change' };
    const issueId = event?.issue?.id != null ? String(event.issue.id) : '';
    if (!issueId) return { handled: false, reason: 'no-issue-id' };
    const envs = await this.envelopes(await this.store.idsByDev(issueId));
    if (envs.length === 0) return { handled: false, reason: 'no-dependents' };
    const transition = transitionFromItems(items);
    // The changelog only labels the change; the verdict comes from a fresh live read.
    const result = await this.refreshCustomers(
      envs.map((e) => e.record.customerIssueId),
      {
        source: 'issue-event',
        compare: false,
        transitionFor: (env) => (env.record.devIssueId === issueId ? transition : undefined),
      },
    );
    return { handled: true, recomputed: result.recomputed, alerts: result.alerts, transition };
  }

  async onVersionEvent(event: VersionEventLike): Promise<{ handled: boolean; reason?: string; recomputed?: number; alerts?: number }> {
    // A top-level id could be the event id; only version.id / versionId identify the version (K1).
    const ids = [...new Set([event?.version?.id, event?.versionId].filter((v) => v != null).map(String))];
    if (ids.length !== 1) return { handled: false, reason: 'ambiguous-version' };
    const versionId = ids[0];
    const live = await this.deps.appJira.getVersion(versionId);
    const projectId = live.status === 'ok' && live.data.projectId ? live.data.projectId : event?.version?.projectId != null ? String(event.version.projectId) : '';
    if (!projectId) return { handled: false, reason: 'no-project' };
    const envs = await this.envelopes(await this.store.idsByDevProject(projectId));
    if (envs.length === 0) return { handled: false, reason: 'no-dependents' };
    const result = await this.refreshCustomers(
      envs.map((e) => e.record.customerIssueId),
      {
        source: 'version-event',
        compare: false,
        transitionFor: (_env, prev, next) => {
          if (next.planVersionId !== versionId) return undefined;
          const from = prev?.planDate ? formatDay(prev.planDate) : 'no date';
          const to = next.planDate ? formatDay(next.planDate) : 'no date';
          return `${next.planVersionName ?? 'version'} ${from} → ${to}`;
        },
      },
    );
    return { handled: true, recomputed: result.recomputed, alerts: result.alerts };
  }

  async sweep(): Promise<{ processed: number; repaired: number; alerts: number; done: boolean }> {
    const cursor = await this.store.getMeta<string>('sweep-cursor');
    const page = await this.store.pageAll(cursor, SWEEP_BATCH);
    const envs = await this.envelopes(page.ids);
    const result = await this.refreshCustomers(envs.map((e) => e.record.customerIssueId), { source: 'sweep', compare: true });
    if (page.cursor) await this.store.setMeta('sweep-cursor', page.cursor);
    else await this.store.deleteMeta('sweep-cursor');
    return { processed: envs.length, repaired: result.reconciled, alerts: result.alerts, done: page.cursor === null };
  }
}

/**
 * Counts for one "If you move it" row. A promise already slipped that stays slipped by the same
 * amount lands in `unchanged`, yet it is still late, so it counts as `stillSlipped`.
 */
export function moveCounts(report: ImpactReport): { newlySlipped: number; worsened: number; stillSlipped: number; late: number } {
  const newlySlipped = report.newlySlipped.length;
  const worsened = report.worsened.length;
  const stillSlipped = report.unchanged.filter((r) => r.after.state === 'SLIPPED' || r.after.state === 'UNSCHEDULED').length;
  return { newlySlipped, worsened, stillSlipped, late: newlySlipped + worsened + stillSlipped };
}

/* ------------------------------------------------------------------ scenario parsing */

export function parseScenario(raw: unknown): Scenario {
  const s = (raw ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
  if (s.kind === 'moveIssue' && str(s.devIssueId) && str(s.toVersionId)) {
    return { kind: 'moveIssue', devIssueId: str(s.devIssueId), toVersionId: str(s.toVersionId) };
  }
  if (s.kind === 'shiftVersion' && str(s.versionId) && Number.isInteger(Number(s.days)) && s.days !== '' && s.days !== null) {
    const days = Number(s.days);
    if (Math.abs(days) > 3650) throw new KeptError('INVALID_SCENARIO', 'days is out of range.');
    return { kind: 'shiftVersion', versionId: str(s.versionId), days };
  }
  if (s.kind === 'setVersionDate' && str(s.versionId) && isIsoDate(s.releaseDate)) {
    return { kind: 'setVersionDate', versionId: str(s.versionId), releaseDate: s.releaseDate as ISODate };
  }
  throw new KeptError('INVALID_SCENARIO', 'scenario must be moveIssue{devIssueId,toVersionId}, shiftVersion{versionId,days} or setVersionDate{versionId,releaseDate}.');
}

