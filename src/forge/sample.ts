/**
 * Sample workspace seeder (judge setup in one click).
 *
 * - Requires the viewer to administer the project, checked AS THE USER. Only then does the app
 *   create items AS THE APP (so the sample works without the user holding version-admin rights
 *   on every field, and so reset can prove it only removes what it created).
 * - Versions are reused by exact name (a team's own "4.2" is used, never deleted) and otherwise
 *   created with the sample description marker.
 * - Every created id is tracked in storage under `sample:<projectId>`; a second seed creates
 *   nothing new, and reset deletes only tracked, app-created items: issues first, then versions,
 *   then the promises bound to them — then seeds again.
 * - Issue keys are never hardcoded; they come back from Jira.
 * - Dates are relative to the seed day (`deps.today()`): promise, 4.2 and 4.2.1 on today + 14,
 *   4.3 35 days later. The seed day is stored with the state, so a repeat seed on a later day
 *   reuses the same dates instead of recording a second promise; reset starts from today again.
 */

import { buildSample } from '../core/sample';
import { isIsoDate } from '../core/state';
import type { ISODate } from '../core/types';
import type { JiraGateway } from './jira';
import { KeptError, KeptService } from './service';
import type { KeptDeps } from './service';

export interface SampleState {
  projectId: string;
  projectKey: string;
  versions: Record<string, { id: string; name: string; created: boolean }>;
  issues: Record<string, { id: string; key: string; created: boolean }>;
  links: string[];
  /** The day the sample dates are counted from (absent in states saved before relative dates). */
  seededOn?: ISODate;
}

export interface SeedResult {
  created: { versions: Record<string, string>; issues: Record<string, string> };
  newlyCreated: { versions: number; issues: number; links: number; comments: number };
  reusedVersions: string[];
  promises: number;
  openIssueKey: string | null;
  suggestionIssueKey: string | null;
}

function metaKey(projectId: string): string {
  return `sample:${projectId}`;
}

async function requireAdmin(user: JiraGateway, projectKey: string): Promise<{ id: string; key: string }> {
  const project = await user.getProject(projectKey);
  if (project.status !== 'ok') throw new KeptError('PROJECT_NOT_VISIBLE', `Project ${projectKey} is not visible to you.`);
  const perm = await user.hasProjectPermission(project.data.key, 'ADMINISTER_PROJECTS');
  if (perm.status !== 'ok' || perm.data !== true) {
    throw new KeptError('NOT_PROJECT_ADMIN', `Only an administrator of ${project.data.key} can load or reset the sample workspace.`);
  }
  return { id: project.data.id, key: project.data.key };
}

function fail(what: string, r: { status: string; message?: string }): never {
  throw new KeptError('SAMPLE_FAILED', `${what} failed (${r.status}${r.message ? `: ${r.message}` : ''}).`);
}

export async function seedSample(deps: KeptDeps, projectKey: string, accountId: string): Promise<SeedResult> {
  const project = await requireAdmin(deps.userJira, projectKey);
  const app = deps.appJira;
  const state: SampleState = (await deps.store.getMeta<SampleState>(metaKey(project.id))) ?? {
    projectId: project.id,
    projectKey: project.key,
    versions: {},
    issues: {},
    links: [],
  };
  if (!isIsoDate(state.seededOn)) state.seededOn = deps.today();
  const SAMPLE = buildSample(state.seededOn);
  const newly = { versions: 0, issues: 0, links: 0, comments: 0 };
  const reusedVersions: string[] = [];
  const save = () => deps.store.setMeta(metaKey(project.id), state);

  // Versions: tracked → exact-name reuse → create with marker.
  const listed = await app.listProjectVersions(project.id);
  if (listed.status !== 'ok') fail('Reading project versions', listed);
  for (const def of SAMPLE.versions) {
    const tracked = state.versions[def.ref];
    if (tracked && listed.data.some((v) => v.id === tracked.id)) continue;
    const existing = listed.data.find((v) => v.name === def.name);
    if (existing) {
      state.versions[def.ref] = { id: existing.id, name: existing.name, created: false };
      reusedVersions.push(existing.name);
    } else {
      const created = await app.createVersion({ projectId: project.id, name: def.name, releaseDate: def.releaseDate, description: def.description });
      if (created.status !== 'ok') fail(`Creating version ${def.name}`, created);
      state.versions[def.ref] = { id: created.data.id, name: def.name, created: true };
      newly.versions += 1;
    }
    await save();
  }

  // Issue type: Task, else the first non-subtask type.
  const types = await app.getIssueTypes(project.id);
  if (types.status !== 'ok') fail('Reading issue types', types);
  const type = types.data.find((t) => t.name === 'Task' && !t.subtask) ?? types.data.find((t) => !t.subtask);
  if (!type) throw new KeptError('SAMPLE_FAILED', `Project ${project.key} has no standard issue type.`);

  const ensureIssue = async (ref: string, summary: string, fixVersionRef: string | null, comment: string | null) => {
    const tracked = state.issues[ref];
    if (tracked && (await app.getIssue(tracked.id)).status === 'ok') return tracked;
    const created = await app.createIssue({
      projectId: project.id,
      issueTypeId: type.id,
      summary,
      ...(fixVersionRef ? { fixVersionIds: [state.versions[fixVersionRef].id] } : {}),
    });
    if (created.status !== 'ok') fail(`Creating issue "${summary}"`, created);
    state.issues[ref] = { id: created.data.id, key: created.data.key, created: true };
    newly.issues += 1;
    await save();
    if (comment) {
      const c = await app.addComment(created.data.id, comment);
      if (c.status !== 'ok') fail('Adding the sample comment', c);
      newly.comments += 1;
    }
    return state.issues[ref];
  };

  for (const c of SAMPLE.customers) await ensureIssue(c.ref, c.summary, null, c.comment);
  for (const d of SAMPLE.devIssues) await ensureIssue(d.ref, d.summary, d.fixVersionRef, null);

  // Links (customer "relates to" dev), skipped when already present.
  const linkTypes = await app.getLinkTypes();
  if (linkTypes.status !== 'ok') fail('Reading link types', linkTypes);
  const linkType = linkTypes.data.find((t) => t.name === SAMPLE.linkType) ?? linkTypes.data[0];
  if (!linkType) throw new KeptError('SAMPLE_FAILED', 'This site has no issue link types.');
  for (const d of SAMPLE.devIssues) {
    const dev = state.issues[d.ref];
    const devLinks = await app.getIssueLinks(dev.id);
    for (const customerRef of d.relatesTo) {
      const customer = state.issues[customerRef];
      const id = `${customer.id}->${dev.id}`;
      const linked = devLinks.status === 'ok' && devLinks.data.some((l) => l.issue.id === customer.id);
      if (linked) {
        if (!state.links.includes(id)) state.links.push(id);
        continue;
      }
      const r = await app.createIssueLink({ typeName: linkType.name, inwardIssueKey: customer.key, outwardIssueKey: dev.key });
      if (r.status !== 'ok') fail('Linking sample issues', r);
      state.links.push(id);
      newly.links += 1;
      await save();
    }
  }

  // Record the first customer's promise (bound to the dev fix's current version); every other
  // customer's comment stays a suggestion the judge confirms in one click.
  const service = new KeptService(deps);
  const first = SAMPLE.customers[0];
  const fixDev = SAMPLE.devIssues.find((d) => d.relatesTo.includes(first.ref)) ?? SAMPLE.devIssues[0];
  await service.recordPromise(state.issues[first.ref].key, accountId, {
    promisedDate: first.promisedDate,
    devIssueKey: state.issues[fixDev.ref].key,
    quoteExcerpt: first.comment,
    customerLabel: first.label,
  });
  await save();

  const promiseIds = new Set<string>();
  for (const issue of Object.values(state.issues)) {
    for (const id of await deps.store.idsByCustomer(issue.id)) promiseIds.add(id);
  }

  return {
    created: {
      versions: Object.fromEntries(Object.values(state.versions).map((v) => [v.name, v.id])),
      issues: Object.fromEntries(Object.entries(state.issues).map(([ref, i]) => [ref, i.key])),
    },
    newlyCreated: newly,
    reusedVersions,
    promises: promiseIds.size,
    openIssueKey: state.issues[first.ref]?.key ?? null,
    suggestionIssueKey: SAMPLE.customers[1] ? state.issues[SAMPLE.customers[1].ref]?.key ?? null : null,
  };
}

export async function resetSample(
  deps: KeptDeps,
  projectKey: string,
  accountId: string,
): Promise<SeedResult & { removed: { issues: number; versions: number; promises: number } }> {
  const project = await requireAdmin(deps.userJira, projectKey);
  const removed = { issues: 0, versions: 0, promises: 0 };
  const state = await deps.store.getMeta<SampleState>(metaKey(project.id));
  if (state) {
    // Promises bound to sample issues are collected before the issues disappear.
    const promiseIds = new Set<string>();
    for (const issue of Object.values(state.issues)) {
      for (const id of await deps.store.idsByCustomer(issue.id)) promiseIds.add(id);
      for (const id of await deps.store.idsByDev(issue.id)) promiseIds.add(id);
    }
    for (const issue of Object.values(state.issues)) {
      if (!issue.created) continue;
      const r = await deps.appJira.deleteIssue(issue.id);
      if (r.status === 'ok') removed.issues += 1;
      else if (r.status !== 'missing') fail(`Deleting ${issue.key}`, r);
    }
    for (const v of Object.values(state.versions)) {
      if (!v.created) continue; // a team's own version is reused, never deleted
      const r = await deps.appJira.deleteVersion(v.id);
      if (r.status === 'ok') removed.versions += 1;
      else if (r.status !== 'missing') fail(`Deleting version ${v.name}`, r);
    }
    const sampleIssueIds = new Set(Object.values(state.issues).map((i) => i.id));
    const otherCustomers = new Set<string>();
    for (const id of promiseIds) {
      const env = await deps.store.getPromise(id);
      if (env && !sampleIssueIds.has(env.record.customerIssueId)) otherCustomers.add(env.record.customerIssueId);
      await deps.store.removePromise(id);
      removed.promises += 1;
    }
    // A team's own ticket that was bound to a sample dev issue loses that promise; refresh its index.
    if (otherCustomers.size > 0) await new KeptService(deps).refreshCustomers([...otherCustomers], { source: 'read', compare: false });
    await deps.store.deleteMeta(metaKey(project.id));
  }
  const seeded = await seedSample(deps, project.key, accountId);
  return { ...seeded, removed };
}
