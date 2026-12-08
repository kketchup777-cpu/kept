/**
 * In-memory Jira for tests and the offline demo.
 *
 * Faithful where Kept depends on Jira behaviour (all live-verified in spike K1 unless noted):
 *   - A viewer without browse permission on a project gets 404 → `missing` for its issues,
 *     versions, comments and properties — the same answer as "does not exist".
 *   - Changing an issue's fixVersions emits ONE `avi:jira:updated:issue` whose changelog carries TWO
 *     `fixVersions` items per move: an addition `{from:null,to:id,toString:name}` and a removal
 *     `{from:id,fromString:name,to:null}` — never a single old/new pair.
 *   - Editing a version in place emits `avi:jira:updated:version` with `{ version: { id, … } }`.
 *   - Writes made by the app also emit events (`filter.ignoreSelf: false`).
 *   - `dropNextEvents(n)` simulates K1's lost first event after install.
 *   - JQL supports `issue.property[kept].state = "X"`, `… in ("A","B")`, `issue.property[kept].slipDays > N`
 *     and `project = K AND …`; anything else is a 400 (`error`), as an unsupported query should be.
 */

import type { VersionInfo } from '../core/types';
import type {
  CreateIssueInput,
  CreateLinkInput,
  CreateVersionInput,
  JiraComment,
  JiraGateway,
  JiraIssue,
  JiraIssueLink,
  JiraIssueType,
  JiraLinkType,
  JiraProject,
  JiraResult,
  UpdateIssueInput,
  UpdateVersionInput,
} from './jira';

export interface FakeProject extends JiraProject {
  issueTypes: JiraIssueType[];
}

export interface FakeIssue {
  id: string;
  key: string;
  projectId: string;
  issueTypeId: string;
  summary: string;
  description: string;
  created: string;
  fixVersionIds: string[];
  comments: JiraComment[];
  properties: Map<string, unknown>;
}

export interface FakeVersion extends VersionInfo {
  projectId: string;
  description?: string;
}

export interface FakeLink {
  id: string;
  typeName: string;
  inwardIssueId: string;
  outwardIssueId: string;
}

export interface FakeViewer {
  accountId: string;
  browse: Set<string> | 'all';
  admin: Set<string>;
  /** Projects where the viewer may edit issues (EDIT_ISSUES); `null` means wherever they can browse. */
  edit: Set<string> | 'all' | null;
}

export interface ChangelogItem {
  field: string;
  fieldtype: string;
  fieldId: string;
  from: string | null;
  fromString: string | null;
  to: string | null;
  toString: string | null;
}

export interface IssueUpdatedEvent {
  eventType: 'avi:jira:updated:issue';
  timestamp: string;
  atlassianId: string | null;
  issue: { id: string; key: string; fields: { summary: string; project: { id: string; key: string } } };
  changelog: { id: string; items: ChangelogItem[] };
}

export interface VersionUpdatedEvent {
  eventType: 'avi:jira:updated:version';
  timestamp: string;
  atlassianId: string | null;
  version: { id: string; name: string; projectId: number; releaseDate?: string; released: boolean; archived: boolean };
}

export type FakeJiraEvent = IssueUpdatedEvent | VersionUpdatedEvent;
export type EventListener = (event: FakeJiraEvent) => unknown;

type Actor = { kind: 'app' } | { kind: 'user'; accountId: string };

const LINK_TYPES: JiraLinkType[] = [
  { id: '10000', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
  { id: '10001', name: 'Cloners', inward: 'is cloned by', outward: 'clones' },
  { id: '10002', name: 'Duplicate', inward: 'is duplicated by', outward: 'duplicates' },
  { id: '10003', name: 'Relates', inward: 'relates to', outward: 'relates to' },
];

export class FakeJiraWorld {
  readonly projects = new Map<string, FakeProject>();
  readonly issues = new Map<string, FakeIssue>();
  readonly versions = new Map<string, FakeVersion>();
  readonly links: FakeLink[] = [];
  readonly viewers = new Map<string, FakeViewer>();
  readonly emitted: FakeJiraEvent[] = [];
  readonly dropped: FakeJiraEvent[] = [];
  readonly eventErrors: Array<{ event: FakeJiraEvent; error: string }> = [];
  /** Count of Jira REST calls, per gateway method (useful for "fast path" assertions). */
  readonly calls = new Map<string, number>();

  private readonly listeners: EventListener[] = [];
  private dropCount = 0;
  private seq = { project: 10000, issue: 10000, version: 10000, link: 10000, comment: 10000, changelog: 10000 };
  private readonly issueCounters = new Map<string, number>();
  private readonly now: () => string;

  constructor(options: { now?: () => string } = {}) {
    this.now = options.now ?? (() => '2026-12-08T09:00:00.000Z');
  }

  /* ---------------------------------------------------------------- world building (no events) */

  addProject(input: { key: string; name: string; id?: string }): FakeProject {
    const id = input.id ?? String(this.seq.project++);
    const project: FakeProject = {
      id,
      key: input.key,
      name: input.name,
      issueTypes: [
        { id: `${id}1`, name: 'Task', subtask: false },
        { id: `${id}2`, name: 'Sub-task', subtask: true },
        { id: `${id}3`, name: 'Bug', subtask: false },
      ],
    };
    this.projects.set(id, project);
    return project;
  }

  /** `edit` defaults to every project the viewer can browse; pass `[]` for a browse-only viewer. */
  addViewer(accountId: string, access: { browse: string[] | 'all'; admin?: string[]; edit?: string[] | 'all' }): void {
    this.viewers.set(accountId, {
      accountId,
      browse: access.browse === 'all' ? 'all' : new Set(access.browse),
      admin: new Set(access.admin ?? []),
      edit: access.edit === undefined ? null : access.edit === 'all' ? 'all' : new Set(access.edit),
    });
  }

  addVersion(input: { projectKey: string; name: string; releaseDate: string | null; released?: boolean; description?: string }): FakeVersion {
    const project = this.projectByKey(input.projectKey);
    if (!project) throw new Error(`no project ${input.projectKey}`);
    const v: FakeVersion = {
      id: String(this.seq.version++),
      name: input.name,
      releaseDate: input.releaseDate,
      released: input.released === true,
      archived: false,
      projectId: project.id,
      ...(input.description ? { description: input.description } : {}),
    };
    this.versions.set(v.id, v);
    return v;
  }

  addIssue(input: { projectKey: string; summary: string; key?: string; description?: string; fixVersions?: string[]; created?: string }): FakeIssue {
    const project = this.projectByKey(input.projectKey);
    if (!project) throw new Error(`no project ${input.projectKey}`);
    const key = input.key ?? this.nextKey(project.key);
    if (input.key) {
      const n = Number(input.key.split('-')[1]);
      if (Number.isFinite(n)) this.issueCounters.set(project.key, Math.max(this.issueCounters.get(project.key) ?? 0, n));
    }
    const fixVersionIds = (input.fixVersions ?? []).map((name) => {
      const v = this.versionByName(project.id, name);
      if (!v) throw new Error(`no version ${name} in ${project.key}`);
      return v.id;
    });
    const issue: FakeIssue = {
      id: String(this.seq.issue++),
      key,
      projectId: project.id,
      issueTypeId: project.issueTypes[0].id,
      summary: input.summary,
      description: input.description ?? '',
      created: input.created ?? this.now(),
      fixVersionIds,
      comments: [],
      properties: new Map(),
    };
    this.issues.set(issue.id, issue);
    return issue;
  }

  addComment(issueKey: string, text: string, created?: string): JiraComment {
    const issue = this.issueByKeyOrId(issueKey);
    if (!issue) throw new Error(`no issue ${issueKey}`);
    const c: JiraComment = { id: String(this.seq.comment++), created: created ?? this.now(), text };
    issue.comments.push(c);
    return c;
  }

  link(inwardKey: string, outwardKey: string, typeName = 'Relates'): void {
    const a = this.issueByKeyOrId(inwardKey);
    const b = this.issueByKeyOrId(outwardKey);
    if (!a || !b) throw new Error(`cannot link ${inwardKey} ${outwardKey}`);
    this.links.push({ id: String(this.seq.link++), typeName, inwardIssueId: a.id, outwardIssueId: b.id });
  }

  /* ---------------------------------------------------------------- lookup helpers */

  projectByKey(keyOrId: string): FakeProject | undefined {
    return this.projects.get(keyOrId) ?? [...this.projects.values()].find((p) => p.key === keyOrId);
  }

  issueByKeyOrId(keyOrId: string): FakeIssue | undefined {
    return this.issues.get(keyOrId) ?? [...this.issues.values()].find((i) => i.key === keyOrId);
  }

  versionByName(projectKeyOrId: string, name: string): FakeVersion | undefined {
    const project = this.projectByKey(projectKeyOrId);
    if (!project) return undefined;
    return [...this.versions.values()].find((v) => v.projectId === project.id && v.name === name);
  }

  property(issueKey: string, propertyKey = 'kept'): unknown {
    return this.issueByKeyOrId(issueKey)?.properties.get(propertyKey);
  }

  private nextKey(projectKey: string): string {
    const n = (this.issueCounters.get(projectKey) ?? 0) + 1;
    this.issueCounters.set(projectKey, n);
    return `${projectKey}-${n}`;
  }

  /* ---------------------------------------------------------------- events */

  subscribe(listener: EventListener): () => void {
    this.listeners.push(listener);
    return () => {
      const i = this.listeners.indexOf(listener);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }

  /** The next `n` events are lost (K1: the first event after install never arrived). */
  dropNextEvents(n = 1): void {
    this.dropCount += n;
  }

  async emit(event: FakeJiraEvent): Promise<void> {
    if (this.dropCount > 0) {
      this.dropCount -= 1;
      this.dropped.push(event);
      return;
    }
    this.emitted.push(event);
    for (const listener of [...this.listeners]) {
      try {
        await listener(event);
      } catch (error) {
        this.eventErrors.push({ event, error: (error as Error).stack ?? String(error) });
      }
    }
  }

  /* ---------------------------------------------------------------- gateways */

  as(accountId: string): JiraGateway {
    return new FakeJiraClient(this, { kind: 'user', accountId });
  }

  asApp(): JiraGateway {
    return new FakeJiraClient(this, { kind: 'app' });
  }

  /* ---------------------------------------------------------------- internals used by the client */

  canBrowse(actor: Actor, projectId: string): boolean {
    if (actor.kind === 'app') return true;
    const viewer = this.viewers.get(actor.accountId);
    if (!viewer) return false;
    if (viewer.browse === 'all') return true;
    const project = this.projects.get(projectId);
    return !!project && viewer.browse.has(project.key);
  }

  canAdmin(actor: Actor, projectId: string): boolean {
    if (actor.kind === 'app') return true;
    const project = this.projects.get(projectId);
    const viewer = this.viewers.get(actor.accountId);
    return !!project && !!viewer && viewer.admin.has(project.key) && this.canBrowse(actor, projectId);
  }

  canEdit(actor: Actor, projectId: string): boolean {
    if (actor.kind === 'app') return true;
    if (!this.canBrowse(actor, projectId)) return false;
    const viewer = this.viewers.get(actor.accountId);
    if (!viewer) return false;
    if (viewer.edit === null || viewer.edit === 'all') return true;
    const project = this.projects.get(projectId);
    return !!project && viewer.edit.has(project.key);
  }

  count(method: string): void {
    this.calls.set(method, (this.calls.get(method) ?? 0) + 1);
  }

  nextChangelogId(): string {
    return String(this.seq.changelog++);
  }

  nextIssueId(): string {
    return String(this.seq.issue++);
  }

  nextVersionId(): string {
    return String(this.seq.version++);
  }

  nextLinkId(): string {
    return String(this.seq.link++);
  }

  nextCommentId(): string {
    return String(this.seq.comment++);
  }

  allocateKey(projectKey: string): string {
    return this.nextKey(projectKey);
  }

  timestamp(): string {
    return this.now();
  }
}

function ok<T>(data: T): JiraResult<T> {
  return { status: 'ok', data };
}

const MISSING = { status: 'missing' } as const;
const DENIED = { status: 'denied' } as const;

function versionInfo(v: FakeVersion): VersionInfo {
  return {
    id: v.id,
    name: v.name,
    releaseDate: v.releaseDate,
    released: v.released,
    archived: v.archived === true,
    projectId: v.projectId,
    ...(v.releasedDate !== undefined ? { releasedDate: v.releasedDate } : {}),
  };
}

function keyOrder(a: string, b: string): number {
  const [pa, na] = a.split('-');
  const [pb, nb] = b.split('-');
  return pa === pb ? Number(na) - Number(nb) : pa < pb ? -1 : 1;
}

class FakeJiraClient implements JiraGateway {
  private readonly world: FakeJiraWorld;
  private readonly actor: Actor;

  constructor(world: FakeJiraWorld, actor: Actor) {
    this.world = world;
    this.actor = actor;
  }

  private visibleIssue(keyOrId: string): FakeIssue | null {
    const issue = this.world.issueByKeyOrId(String(keyOrId));
    if (!issue || !this.world.canBrowse(this.actor, issue.projectId)) return null;
    return issue;
  }

  private toJiraIssue(issue: FakeIssue): JiraIssue {
    const project = this.world.projects.get(issue.projectId)!;
    return {
      id: issue.id,
      key: issue.key,
      summary: issue.summary,
      projectId: project.id,
      projectKey: project.key,
      issueTypeName: project.issueTypes.find((t) => t.id === issue.issueTypeId)?.name ?? null,
      description: issue.description,
      created: issue.created,
      fixVersions: issue.fixVersionIds
        .map((id) => this.world.versions.get(id))
        .filter((v): v is FakeVersion => !!v)
        .map((v) => ({ id: v.id, name: v.name, releaseDate: v.releaseDate, released: v.released })),
      links: this.linksOf(issue),
    };
  }

  private linksOf(issue: FakeIssue): JiraIssueLink[] {
    const out: JiraIssueLink[] = [];
    for (const link of this.world.links) {
      let otherId: string | null = null;
      let direction: 'inward' | 'outward' = 'outward';
      if (link.inwardIssueId === issue.id) {
        otherId = link.outwardIssueId;
        direction = 'outward';
      } else if (link.outwardIssueId === issue.id) {
        otherId = link.inwardIssueId;
        direction = 'inward';
      }
      if (!otherId) continue;
      const other = this.world.issues.get(otherId);
      // Jira omits links to issues the caller cannot browse.
      if (!other || !this.world.canBrowse(this.actor, other.projectId)) continue;
      out.push({ id: link.id, typeName: link.typeName, direction, issue: { id: other.id, key: other.key, summary: other.summary } });
    }
    return out;
  }

  async getIssue(keyOrId: string): Promise<JiraResult<JiraIssue>> {
    this.world.count('getIssue');
    const issue = this.visibleIssue(keyOrId);
    return issue ? ok(this.toJiraIssue(issue)) : MISSING;
  }

  async getVersion(id: string): Promise<JiraResult<VersionInfo>> {
    this.world.count('getVersion');
    const v = this.world.versions.get(String(id));
    if (!v || !this.world.canBrowse(this.actor, v.projectId)) return MISSING;
    return ok(versionInfo(v));
  }

  async listProjectVersions(projectIdOrKey: string): Promise<JiraResult<VersionInfo[]>> {
    this.world.count('listProjectVersions');
    const project = this.world.projectByKey(String(projectIdOrKey));
    if (!project || !this.world.canBrowse(this.actor, project.id)) return MISSING;
    return ok([...this.world.versions.values()].filter((v) => v.projectId === project.id).map(versionInfo));
  }

  async getIssueLinks(keyOrId: string): Promise<JiraResult<JiraIssueLink[]>> {
    this.world.count('getIssueLinks');
    const issue = this.visibleIssue(keyOrId);
    return issue ? ok(this.linksOf(issue)) : MISSING;
  }

  async getComments(issueKeyOrId: string): Promise<JiraResult<JiraComment[]>> {
    this.world.count('getComments');
    const issue = this.visibleIssue(issueKeyOrId);
    return issue ? ok(issue.comments.map((c) => ({ ...c }))) : MISSING;
  }

  async getProject(projectIdOrKey: string): Promise<JiraResult<JiraProject>> {
    this.world.count('getProject');
    const project = this.world.projectByKey(String(projectIdOrKey));
    if (!project || !this.world.canBrowse(this.actor, project.id)) return MISSING;
    return ok({ id: project.id, key: project.key, name: project.name });
  }

  async setIssueProperty(keyOrId: string, propertyKey: string, value: unknown): Promise<JiraResult<null>> {
    this.world.count('setIssueProperty');
    const issue = this.visibleIssue(keyOrId);
    if (!issue) return MISSING;
    issue.properties.set(propertyKey, structuredClone(value));
    return ok(null);
  }

  async getIssueProperty(keyOrId: string, propertyKey: string): Promise<JiraResult<unknown>> {
    this.world.count('getIssueProperty');
    const issue = this.visibleIssue(keyOrId);
    if (!issue || !issue.properties.has(propertyKey)) return MISSING;
    return ok(structuredClone(issue.properties.get(propertyKey)));
  }

  async deleteIssueProperty(keyOrId: string, propertyKey: string): Promise<JiraResult<null>> {
    this.world.count('deleteIssueProperty');
    const issue = this.visibleIssue(keyOrId);
    if (!issue || !issue.properties.has(propertyKey)) return MISSING;
    issue.properties.delete(propertyKey);
    return ok(null);
  }

  async searchJql(jql: string, maxResults = 100): Promise<JiraResult<Array<{ id: string; key: string }>>> {
    this.world.count('searchJql');
    const predicate = parseJql(jql, this.world);
    if (!predicate) return { status: 'error', httpStatus: 400, message: `unsupported JQL: ${jql}` };
    const hits = [...this.world.issues.values()]
      .filter((i) => this.world.canBrowse(this.actor, i.projectId) && predicate(i))
      .sort((a, b) => keyOrder(a.key, b.key))
      .slice(0, maxResults)
      .map((i) => ({ id: i.id, key: i.key }));
    return ok(hits);
  }

  private adminGate(projectId: string): JiraResult<null> | null {
    if (!this.world.canBrowse(this.actor, projectId)) return MISSING;
    if (!this.world.canAdmin(this.actor, projectId)) return DENIED;
    return null;
  }

  async createVersion(input: CreateVersionInput): Promise<JiraResult<VersionInfo>> {
    this.world.count('createVersion');
    const project = this.world.projectByKey(String(input.projectId));
    if (!project) return MISSING;
    const gate = this.adminGate(project.id);
    if (gate) return gate as JiraResult<VersionInfo>;
    if (this.world.versionByName(project.id, input.name)) {
      return { status: 'error', httpStatus: 400, message: 'A version with this name already exists in this project.' };
    }
    const v: FakeVersion = {
      id: this.world.nextVersionId(),
      name: input.name,
      releaseDate: input.releaseDate ?? null,
      released: false,
      archived: false,
      projectId: project.id,
      ...(input.description ? { description: input.description } : {}),
    };
    this.world.versions.set(v.id, v);
    return ok(versionInfo(v));
  }

  async updateVersion(id: string, patch: UpdateVersionInput): Promise<JiraResult<VersionInfo>> {
    this.world.count('updateVersion');
    const v = this.world.versions.get(String(id));
    if (!v) return MISSING;
    const gate = this.adminGate(v.projectId);
    if (gate) return gate as JiraResult<VersionInfo>;
    if (patch.name !== undefined) v.name = patch.name;
    if (patch.releaseDate !== undefined) v.releaseDate = patch.releaseDate;
    if (patch.released !== undefined) v.released = patch.released;
    if (patch.releasedDate !== undefined) v.releasedDate = patch.releasedDate;
    await this.world.emit({
      eventType: 'avi:jira:updated:version',
      timestamp: this.world.timestamp(),
      atlassianId: this.actor.kind === 'user' ? this.actor.accountId : null,
      version: {
        id: v.id,
        name: v.name,
        projectId: Number(v.projectId),
        ...(v.releaseDate ? { releaseDate: v.releaseDate } : {}),
        released: v.released,
        archived: v.archived === true,
      },
    });
    return ok(versionInfo(v));
  }

  async deleteVersion(id: string): Promise<JiraResult<null>> {
    this.world.count('deleteVersion');
    const v = this.world.versions.get(String(id));
    if (!v) return MISSING;
    const gate = this.adminGate(v.projectId);
    if (gate) return gate;
    this.world.versions.delete(v.id);
    // Jira removes a deleted version from every issue's fixVersions (no updated:issue event).
    for (const issue of this.world.issues.values()) issue.fixVersionIds = issue.fixVersionIds.filter((x) => x !== v.id);
    return ok(null);
  }

  async createIssue(input: CreateIssueInput): Promise<JiraResult<{ id: string; key: string }>> {
    this.world.count('createIssue');
    const project = this.world.projectByKey(String(input.projectId));
    if (!project || !this.world.canBrowse(this.actor, project.id)) return MISSING;
    if (!project.issueTypes.some((t) => t.id === input.issueTypeId)) {
      return { status: 'error', httpStatus: 400, message: 'invalid issue type' };
    }
    const fixVersionIds = input.fixVersionIds ?? [];
    for (const vid of fixVersionIds) {
      const v = this.world.versions.get(vid);
      if (!v || v.projectId !== project.id) return { status: 'error', httpStatus: 400, message: 'invalid fix version' };
    }
    const issue: FakeIssue = {
      id: this.world.nextIssueId(),
      key: this.world.allocateKey(project.key),
      projectId: project.id,
      issueTypeId: input.issueTypeId,
      summary: input.summary,
      description: input.description ?? '',
      created: this.world.timestamp(),
      fixVersionIds: [...fixVersionIds],
      comments: [],
      properties: new Map(),
    };
    this.world.issues.set(issue.id, issue);
    return ok({ id: issue.id, key: issue.key });
  }

  async updateIssue(keyOrId: string, patch: UpdateIssueInput): Promise<JiraResult<null>> {
    this.world.count('updateIssue');
    const issue = this.visibleIssue(keyOrId);
    if (!issue) return MISSING;
    const items: ChangelogItem[] = [];
    if (patch.summary !== undefined && patch.summary !== issue.summary) {
      items.push({ field: 'summary', fieldtype: 'jira', fieldId: 'summary', from: null, fromString: issue.summary, to: null, toString: patch.summary });
      issue.summary = patch.summary;
    }
    if (patch.fixVersionIds !== undefined) {
      for (const vid of patch.fixVersionIds) {
        const v = this.world.versions.get(vid);
        if (!v || v.projectId !== issue.projectId) return { status: 'error', httpStatus: 400, message: 'invalid fix version' };
      }
      const before = issue.fixVersionIds;
      const after = [...new Set(patch.fixVersionIds)];
      const name = (id: string) => this.world.versions.get(id)?.name ?? null;
      // Jira's shape (K1): one addition item and one removal item per move, never a single pair.
      for (const added of after.filter((x) => !before.includes(x))) {
        items.push({ field: 'Fix Version', fieldtype: 'jira', fieldId: 'fixVersions', from: null, fromString: null, to: added, toString: name(added) });
      }
      for (const removed of before.filter((x) => !after.includes(x))) {
        items.push({ field: 'Fix Version', fieldtype: 'jira', fieldId: 'fixVersions', from: removed, fromString: name(removed), to: null, toString: null });
      }
      issue.fixVersionIds = after;
    }
    if (items.length > 0) {
      const project = this.world.projects.get(issue.projectId)!;
      await this.world.emit({
        eventType: 'avi:jira:updated:issue',
        timestamp: this.world.timestamp(),
        atlassianId: this.actor.kind === 'user' ? this.actor.accountId : null,
        issue: { id: issue.id, key: issue.key, fields: { summary: issue.summary, project: { id: project.id, key: project.key } } },
        changelog: { id: this.world.nextChangelogId(), items },
      });
    }
    return ok(null);
  }

  async deleteIssue(keyOrId: string): Promise<JiraResult<null>> {
    this.world.count('deleteIssue');
    const issue = this.visibleIssue(keyOrId);
    if (!issue) return MISSING;
    this.world.issues.delete(issue.id);
    for (let i = this.world.links.length - 1; i >= 0; i -= 1) {
      const l = this.world.links[i];
      if (l.inwardIssueId === issue.id || l.outwardIssueId === issue.id) this.world.links.splice(i, 1);
    }
    return ok(null);
  }

  async createIssueLink(input: CreateLinkInput): Promise<JiraResult<null>> {
    this.world.count('createIssueLink');
    const a = this.visibleIssue(input.inwardIssueKey);
    const b = this.visibleIssue(input.outwardIssueKey);
    if (!a || !b) return MISSING;
    if (!LINK_TYPES.some((t) => t.name === input.typeName)) return { status: 'error', httpStatus: 400, message: 'no link type' };
    this.world.links.push({ id: this.world.nextLinkId(), typeName: input.typeName, inwardIssueId: a.id, outwardIssueId: b.id });
    return ok(null);
  }

  async addComment(keyOrId: string, text: string): Promise<JiraResult<{ id: string }>> {
    this.world.count('addComment');
    const issue = this.visibleIssue(keyOrId);
    if (!issue) return MISSING;
    const c: JiraComment = { id: this.world.nextCommentId(), created: this.world.timestamp(), text };
    issue.comments.push(c);
    return ok({ id: c.id });
  }

  async getIssueTypes(projectIdOrKey: string): Promise<JiraResult<JiraIssueType[]>> {
    this.world.count('getIssueTypes');
    const project = this.world.projectByKey(String(projectIdOrKey));
    if (!project || !this.world.canBrowse(this.actor, project.id)) return MISSING;
    return ok(project.issueTypes.map((t) => ({ ...t })));
  }

  async getLinkTypes(): Promise<JiraResult<JiraLinkType[]>> {
    this.world.count('getLinkTypes');
    return ok(LINK_TYPES.map((t) => ({ ...t })));
  }

  async hasProjectPermission(projectKey: string, permission: 'ADMINISTER_PROJECTS'): Promise<JiraResult<boolean>> {
    this.world.count('hasProjectPermission');
    void permission;
    const project = this.world.projectByKey(projectKey);
    if (!project) return MISSING;
    return ok(this.world.canAdmin(this.actor, project.id));
  }

  async hasIssuePermission(issueKey: string, permission: 'EDIT_ISSUES'): Promise<JiraResult<boolean>> {
    this.world.count('hasIssuePermission');
    void permission;
    // Jira answers 404 for an issue the caller cannot browse.
    const issue = this.visibleIssue(issueKey);
    if (!issue) return MISSING;
    return ok(this.world.canEdit(this.actor, issue.projectId));
  }
}

/* ------------------------------------------------------------------ JQL subset */

type IssuePredicate = (issue: FakeIssue) => boolean;

function propertyValue(issue: FakeIssue, propertyKey: string, path: string): unknown {
  const value = issue.properties.get(propertyKey) as Record<string, unknown> | undefined;
  return value && typeof value === 'object' ? value[path] : undefined;
}

export function parseJql(jql: string, world: FakeJiraWorld): IssuePredicate | null {
  const body = jql.replace(/\s+ORDER\s+BY\s+[\s\S]*$/i, '').trim();
  if (!body) return null;
  const clauses = body.split(/\s+AND\s+/i).map((c) => c.trim().replace(/^\((.*)\)$/, '$1').trim());
  const predicates: IssuePredicate[] = [];
  for (const clause of clauses) {
    let m = /^project\s*=\s*"?([A-Za-z0-9_]+)"?$/i.exec(clause);
    if (m) {
      const key = m[1];
      predicates.push((i) => world.projects.get(i.projectId)?.key === key || i.projectId === key);
      continue;
    }
    m = /^issue\.property\[([\w.-]+)\]\.([\w]+)\s*=\s*"([^"]*)"$/i.exec(clause);
    if (m) {
      const [, prop, path, value] = m;
      predicates.push((i) => propertyValue(i, prop, path) === value);
      continue;
    }
    m = /^issue\.property\[([\w.-]+)\]\.([\w]+)\s+in\s*\(([^)]*)\)$/i.exec(clause);
    if (m) {
      const [, prop, path, list] = m;
      const values = list.split(',').map((v) => v.trim().replace(/^"(.*)"$/, '$1'));
      predicates.push((i) => values.includes(String(propertyValue(i, prop, path))));
      continue;
    }
    m = /^issue\.property\[([\w.-]+)\]\.([\w]+)\s*(=|>=|<=|>|<)\s*(-?\d+)$/i.exec(clause);
    if (m) {
      const [, prop, path, op, raw] = m;
      const n = Number(raw);
      predicates.push((i) => {
        const v = propertyValue(i, prop, path);
        if (typeof v !== 'number') return false;
        return op === '=' ? v === n : op === '>' ? v > n : op === '<' ? v < n : op === '>=' ? v >= n : v <= n;
      });
      continue;
    }
    return null;
  }
  return (i) => predicates.every((p) => p(i));
}
