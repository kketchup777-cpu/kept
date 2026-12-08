/**
 * JiraGateway over Forge's `requestJira`.
 *
 * `createForgeJira('user')` runs every call as the invoking user, so Jira's own browse permissions
 * bound what a panel, ledger or Rovo action can see. `createForgeJira('app')` is used only for
 * writes the app owns (the `kept` entity property, the sample workspace after an admin check) and
 * for event/scheduled handlers, which have no user.
 *
 * Every request is a `route` tagged template with values interpolated, never a whole path
 * (SpecFence lesson: a path interpolation is rejected at call time).
 */

import api, { route } from '@forge/api';
import type { Route } from '@forge/api';

import { adfToText } from '../core/adf';
import type { VersionInfo } from '../core/types';
import {
  mapHttpFailure,
  textToAdf,
  type CreateIssueInput,
  type CreateLinkInput,
  type CreateVersionInput,
  type JiraComment,
  type JiraGateway,
  type JiraIssue,
  type JiraIssueLink,
  type JiraIssueType,
  type JiraLinkType,
  type JiraProject,
  type JiraResult,
  type UpdateIssueInput,
  type UpdateVersionInput,
} from './jira';

type Actor = 'user' | 'app';

interface RawVersion {
  id?: string | number;
  name?: string;
  releaseDate?: string;
  released?: boolean;
  archived?: boolean;
  projectId?: string | number;
}

interface RawIssueRef {
  id?: string | number;
  key?: string;
  fields?: { summary?: string };
}

interface RawIssue {
  id?: string | number;
  key?: string;
  fields?: {
    summary?: string;
    project?: { id?: string | number; key?: string };
    issuetype?: { name?: string };
    description?: unknown;
    created?: string;
    fixVersions?: RawVersion[];
    issuelinks?: Array<{
      id?: string | number;
      type?: { name?: string };
      inwardIssue?: RawIssueRef;
      outwardIssue?: RawIssueRef;
    }>;
  };
}

const ISSUE_FIELDS = 'summary,project,issuetype,description,created,fixVersions,issuelinks';

export function normalizeVersion(raw: RawVersion): VersionInfo {
  const date = typeof raw.releaseDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.releaseDate) ? raw.releaseDate : null;
  return {
    id: String(raw.id ?? ''),
    name: String(raw.name ?? ''),
    releaseDate: date,
    released: raw.released === true,
    archived: raw.archived === true,
    ...(raw.projectId != null ? { projectId: String(raw.projectId) } : {}),
  };
}

function normalizeLinks(raw: RawIssue): JiraIssueLink[] {
  const out: JiraIssueLink[] = [];
  for (const link of raw.fields?.issuelinks ?? []) {
    const other = link.inwardIssue ?? link.outwardIssue;
    if (!other?.key || other.id == null) continue;
    out.push({
      id: String(link.id ?? ''),
      typeName: String(link.type?.name ?? ''),
      direction: link.inwardIssue ? 'inward' : 'outward',
      issue: { id: String(other.id), key: other.key, summary: other.fields?.summary },
    });
  }
  return out;
}

export function normalizeIssue(raw: RawIssue): JiraIssue {
  const f = raw.fields ?? {};
  return {
    id: String(raw.id ?? ''),
    key: String(raw.key ?? ''),
    summary: String(f.summary ?? ''),
    projectId: String(f.project?.id ?? ''),
    projectKey: String(f.project?.key ?? ''),
    issueTypeName: f.issuetype?.name ?? null,
    description: f.description == null ? '' : adfToText(f.description),
    created: String(f.created ?? ''),
    fixVersions: (f.fixVersions ?? []).map((v) => {
      const n = normalizeVersion(v);
      return { id: n.id, name: n.name, releaseDate: n.releaseDate, released: n.released };
    }),
    links: normalizeLinks(raw),
  };
}

class ForgeJira implements JiraGateway {
  private readonly actor: Actor;

  constructor(actor: Actor) {
    this.actor = actor;
  }

  private async call(target: Route, init?: { method?: string; body?: unknown }): Promise<JiraResult<unknown>> {
    const client = this.actor === 'user' ? api.asUser() : api.asApp();
    let res;
    try {
      res = await client.requestJira(target, {
        method: init?.method ?? 'GET',
        headers: {
          Accept: 'application/json',
          ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
    } catch (error) {
      return { status: 'error', message: (error as Error).message };
    }
    if (!res.ok) return mapHttpFailure(res.status, res.statusText);
    if (res.status === 204) return { status: 'ok', data: null };
    const text = await res.text();
    if (!text) return { status: 'ok', data: null };
    try {
      return { status: 'ok', data: JSON.parse(text) };
    } catch {
      return { status: 'error', httpStatus: res.status, message: 'invalid JSON from Jira' };
    }
  }

  private static map<A, B>(r: JiraResult<A>, fn: (a: A) => B): JiraResult<B> {
    return r.status === 'ok' ? { status: 'ok', data: fn(r.data) } : r;
  }

  async getIssue(keyOrId: string): Promise<JiraResult<JiraIssue>> {
    const r = await this.call(route`/rest/api/3/issue/${keyOrId}?fields=${ISSUE_FIELDS}`);
    return ForgeJira.map(r, (d) => normalizeIssue(d as RawIssue));
  }

  async getVersion(id: string): Promise<JiraResult<VersionInfo>> {
    const r = await this.call(route`/rest/api/3/version/${id}`);
    return ForgeJira.map(r, (d) => normalizeVersion(d as RawVersion));
  }

  async listProjectVersions(projectIdOrKey: string): Promise<JiraResult<VersionInfo[]>> {
    const r = await this.call(route`/rest/api/3/project/${projectIdOrKey}/versions`);
    return ForgeJira.map(r, (d) => (Array.isArray(d) ? d : []).map((v) => normalizeVersion(v as RawVersion)));
  }

  async getIssueLinks(keyOrId: string): Promise<JiraResult<JiraIssueLink[]>> {
    const r = await this.call(route`/rest/api/3/issue/${keyOrId}?fields=issuelinks`);
    return ForgeJira.map(r, (d) => normalizeLinks(d as RawIssue));
  }

  async getComments(issueKeyOrId: string): Promise<JiraResult<JiraComment[]>> {
    const r = await this.call(route`/rest/api/3/issue/${issueKeyOrId}/comment?orderBy=created&maxResults=100`);
    return ForgeJira.map(r, (d) =>
      ((d as { comments?: Array<{ id?: string | number; created?: string; body?: unknown }> }).comments ?? []).map((c) => ({
        id: String(c.id ?? ''),
        created: String(c.created ?? ''),
        text: adfToText(c.body),
      })),
    );
  }

  async getProject(projectIdOrKey: string): Promise<JiraResult<JiraProject>> {
    const r = await this.call(route`/rest/api/3/project/${projectIdOrKey}`);
    return ForgeJira.map(r, (d) => {
      const p = d as { id?: string | number; key?: string; name?: string };
      return { id: String(p.id ?? ''), key: String(p.key ?? ''), name: String(p.name ?? '') };
    });
  }

  async setIssueProperty(keyOrId: string, propertyKey: string, value: unknown): Promise<JiraResult<null>> {
    const r = await this.call(route`/rest/api/3/issue/${keyOrId}/properties/${propertyKey}`, { method: 'PUT', body: value });
    return ForgeJira.map(r, () => null);
  }

  async getIssueProperty(keyOrId: string, propertyKey: string): Promise<JiraResult<unknown>> {
    const r = await this.call(route`/rest/api/3/issue/${keyOrId}/properties/${propertyKey}`);
    return ForgeJira.map(r, (d) => (d as { value?: unknown })?.value ?? null);
  }

  async deleteIssueProperty(keyOrId: string, propertyKey: string): Promise<JiraResult<null>> {
    const r = await this.call(route`/rest/api/3/issue/${keyOrId}/properties/${propertyKey}`, { method: 'DELETE' });
    return ForgeJira.map(r, () => null);
  }

  async searchJql(jql: string, maxResults = 100): Promise<JiraResult<Array<{ id: string; key: string }>>> {
    const r = await this.call(route`/rest/api/3/search/jql?jql=${jql}&fields=key&maxResults=${maxResults}`);
    return ForgeJira.map(r, (d) =>
      ((d as { issues?: Array<{ id?: string | number; key?: string }> }).issues ?? []).map((i) => ({
        id: String(i.id ?? ''),
        key: String(i.key ?? ''),
      })),
    );
  }

  async createVersion(input: CreateVersionInput): Promise<JiraResult<VersionInfo>> {
    const r = await this.call(route`/rest/api/3/version`, {
      method: 'POST',
      body: {
        projectId: Number(input.projectId),
        name: input.name,
        ...(input.releaseDate ? { releaseDate: input.releaseDate } : {}),
        ...(input.description ? { description: input.description } : {}),
      },
    });
    return ForgeJira.map(r, (d) => normalizeVersion(d as RawVersion));
  }

  async updateVersion(id: string, patch: UpdateVersionInput): Promise<JiraResult<VersionInfo>> {
    const body: Record<string, unknown> = {};
    if (patch.name !== undefined) body.name = patch.name;
    if (patch.releaseDate !== undefined) body.releaseDate = patch.releaseDate;
    if (patch.released !== undefined) body.released = patch.released;
    const r = await this.call(route`/rest/api/3/version/${id}`, { method: 'PUT', body });
    return ForgeJira.map(r, (d) => normalizeVersion(d as RawVersion));
  }

  async deleteVersion(id: string): Promise<JiraResult<null>> {
    const r = await this.call(route`/rest/api/3/version/${id}`, { method: 'DELETE' });
    return ForgeJira.map(r, () => null);
  }

  async createIssue(input: CreateIssueInput): Promise<JiraResult<{ id: string; key: string }>> {
    const r = await this.call(route`/rest/api/3/issue`, {
      method: 'POST',
      body: {
        fields: {
          project: { id: input.projectId },
          issuetype: { id: input.issueTypeId },
          summary: input.summary,
          ...(input.description ? { description: textToAdf(input.description) } : {}),
          ...(input.fixVersionIds ? { fixVersions: input.fixVersionIds.map((id) => ({ id })) } : {}),
        },
      },
    });
    return ForgeJira.map(r, (d) => {
      const c = d as { id?: string | number; key?: string };
      return { id: String(c.id ?? ''), key: String(c.key ?? '') };
    });
  }

  async updateIssue(keyOrId: string, patch: UpdateIssueInput): Promise<JiraResult<null>> {
    const fields: Record<string, unknown> = {};
    if (patch.summary !== undefined) fields.summary = patch.summary;
    if (patch.fixVersionIds !== undefined) fields.fixVersions = patch.fixVersionIds.map((id) => ({ id }));
    const r = await this.call(route`/rest/api/3/issue/${keyOrId}`, { method: 'PUT', body: { fields } });
    return ForgeJira.map(r, () => null);
  }

  async deleteIssue(keyOrId: string): Promise<JiraResult<null>> {
    const r = await this.call(route`/rest/api/3/issue/${keyOrId}`, { method: 'DELETE' });
    return ForgeJira.map(r, () => null);
  }

  async createIssueLink(input: CreateLinkInput): Promise<JiraResult<null>> {
    const r = await this.call(route`/rest/api/3/issueLink`, {
      method: 'POST',
      body: {
        type: { name: input.typeName },
        inwardIssue: { key: input.inwardIssueKey },
        outwardIssue: { key: input.outwardIssueKey },
      },
    });
    return ForgeJira.map(r, () => null);
  }

  async addComment(keyOrId: string, text: string): Promise<JiraResult<{ id: string }>> {
    const r = await this.call(route`/rest/api/3/issue/${keyOrId}/comment`, { method: 'POST', body: { body: textToAdf(text) } });
    return ForgeJira.map(r, (d) => ({ id: String((d as { id?: string | number })?.id ?? '') }));
  }

  async getIssueTypes(projectIdOrKey: string): Promise<JiraResult<JiraIssueType[]>> {
    const r = await this.call(route`/rest/api/3/project/${projectIdOrKey}?expand=issueTypes`);
    return ForgeJira.map(r, (d) =>
      ((d as { issueTypes?: Array<{ id?: string | number; name?: string; subtask?: boolean }> }).issueTypes ?? []).map((t) => ({
        id: String(t.id ?? ''),
        name: String(t.name ?? ''),
        subtask: t.subtask === true,
      })),
    );
  }

  async getLinkTypes(): Promise<JiraResult<JiraLinkType[]>> {
    const r = await this.call(route`/rest/api/3/issueLinkType`);
    return ForgeJira.map(r, (d) =>
      ((d as { issueLinkTypes?: Array<{ id?: string | number; name?: string; inward?: string; outward?: string }> }).issueLinkTypes ?? []).map(
        (t) => ({ id: String(t.id ?? ''), name: String(t.name ?? ''), inward: String(t.inward ?? ''), outward: String(t.outward ?? '') }),
      ),
    );
  }

  async hasProjectPermission(projectKey: string, permission: 'ADMINISTER_PROJECTS'): Promise<JiraResult<boolean>> {
    const r = await this.call(route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=${permission}`);
    return ForgeJira.map(
      r,
      (d) => (d as { permissions?: Record<string, { havePermission?: boolean }> }).permissions?.[permission]?.havePermission === true,
    );
  }

  async hasIssuePermission(issueKey: string, permission: 'EDIT_ISSUES'): Promise<JiraResult<boolean>> {
    const r = await this.call(route`/rest/api/3/mypermissions?issueKey=${issueKey}&permissions=${permission}`);
    return ForgeJira.map(
      r,
      (d) => (d as { permissions?: Record<string, { havePermission?: boolean }> }).permissions?.[permission]?.havePermission === true,
    );
  }
}

export function createForgeJira(actor: Actor): JiraGateway {
  return new ForgeJira(actor);
}
