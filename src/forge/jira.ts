/**
 * JiraGateway: the only surface Kept uses to talk to Jira.
 *
 * Two implementations share it:
 *   - forge-jira.ts  → `api.asUser()` / `api.asApp()` `requestJira(route…)` inside Forge;
 *   - fake-jira.ts   → an in-memory Jira used by tests and the offline demo.
 *
 * Permission outcomes are values, never exceptions. Jira answers 404 for an issue the caller cannot
 * browse, so `missing` is also what an unauthorised viewer gets; 401/403 map to `denied`. Callers
 * must treat both as "you may not know anything about this" and never as a green state.
 */

import type { ISODate, VersionInfo } from '../core/types';

export type JiraFailure = { status: 'denied' } | { status: 'missing' } | { status: 'error'; httpStatus?: number; message?: string };
export type JiraResult<T> = { status: 'ok'; data: T } | JiraFailure;

export interface JiraVersionRef {
  id: string;
  name: string;
  releaseDate: ISODate | null;
  released: boolean;
}

export interface JiraIssueLink {
  id: string;
  typeName: string;
  /** Direction of the OTHER issue relative to this one. */
  direction: 'inward' | 'outward';
  issue: { id: string; key: string; summary?: string };
}

export interface JiraIssue {
  id: string;
  key: string;
  summary: string;
  projectId: string;
  projectKey: string;
  issueTypeName: string | null;
  /** Plain text (ADF already flattened). */
  description: string;
  /** ISO timestamp. */
  created: string;
  /** As embedded in the issue response. Kept always re-reads each version resource before trusting a date. */
  fixVersions: JiraVersionRef[];
  links: JiraIssueLink[];
}

export interface JiraComment {
  id: string;
  /** ISO timestamp. */
  created: string;
  /** Plain text (ADF already flattened). */
  text: string;
}

export interface JiraProject {
  id: string;
  key: string;
  name: string;
}

export interface JiraIssueType {
  id: string;
  name: string;
  subtask: boolean;
}

export interface JiraLinkType {
  id: string;
  name: string;
  inward: string;
  outward: string;
}

export interface CreateVersionInput {
  projectId: string;
  name: string;
  releaseDate: ISODate | null;
  description?: string;
}

export interface UpdateVersionInput {
  name?: string;
  releaseDate?: ISODate | null;
  released?: boolean;
  releasedDate?: ISODate | null;
}

export interface CreateIssueInput {
  projectId: string;
  issueTypeId: string;
  summary: string;
  description?: string;
  fixVersionIds?: string[];
}

export interface UpdateIssueInput {
  summary?: string;
  fixVersionIds?: string[];
}

export interface CreateLinkInput {
  typeName: string;
  inwardIssueKey: string;
  outwardIssueKey: string;
}

export interface JiraGateway {
  getIssue(keyOrId: string): Promise<JiraResult<JiraIssue>>;
  getVersion(id: string): Promise<JiraResult<VersionInfo>>;
  listProjectVersions(projectIdOrKey: string): Promise<JiraResult<VersionInfo[]>>;
  getIssueLinks(keyOrId: string): Promise<JiraResult<JiraIssueLink[]>>;
  getComments(issueKeyOrId: string): Promise<JiraResult<JiraComment[]>>;
  getProject(projectIdOrKey: string): Promise<JiraResult<JiraProject>>;
  setIssueProperty(keyOrId: string, propertyKey: string, value: unknown): Promise<JiraResult<null>>;
  /** `missing` covers both "no such issue" and "no such property" (Jira answers 404 for both). */
  getIssueProperty(keyOrId: string, propertyKey: string): Promise<JiraResult<unknown>>;
  deleteIssueProperty(keyOrId: string, propertyKey: string): Promise<JiraResult<null>>;
  searchJql(jql: string, maxResults?: number): Promise<JiraResult<Array<{ id: string; key: string }>>>;
  createVersion(input: CreateVersionInput): Promise<JiraResult<VersionInfo>>;
  updateVersion(id: string, patch: UpdateVersionInput): Promise<JiraResult<VersionInfo>>;
  deleteVersion(id: string): Promise<JiraResult<null>>;
  createIssue(input: CreateIssueInput): Promise<JiraResult<{ id: string; key: string }>>;
  updateIssue(keyOrId: string, patch: UpdateIssueInput): Promise<JiraResult<null>>;
  deleteIssue(keyOrId: string): Promise<JiraResult<null>>;
  createIssueLink(input: CreateLinkInput): Promise<JiraResult<null>>;
  addComment(keyOrId: string, text: string): Promise<JiraResult<{ id: string }>>;
  getIssueTypes(projectIdOrKey: string): Promise<JiraResult<JiraIssueType[]>>;
  getLinkTypes(): Promise<JiraResult<JiraLinkType[]>>;
  hasProjectPermission(projectKey: string, permission: 'ADMINISTER_PROJECTS'): Promise<JiraResult<boolean>>;
  /** `GET /rest/api/3/mypermissions?issueKey=…&permissions=…` for the caller on one issue. */
  hasIssuePermission(issueKey: string, permission: 'EDIT_ISSUES'): Promise<JiraResult<boolean>>;
}

export function mapHttpFailure(status: number, message?: string): JiraFailure {
  if (status === 401 || status === 403) return { status: 'denied' };
  if (status === 404) return { status: 'missing' };
  return { status: 'error', httpStatus: status, message };
}

export function isOk<T>(r: JiraResult<T>): r is { status: 'ok'; data: T } {
  return r.status === 'ok';
}

/** Minimal ADF document for a plain-text body (comments, descriptions). */
export function textToAdf(text: string): unknown {
  return {
    type: 'doc',
    version: 1,
    content: text.split('\n').map((line) => ({
      type: 'paragraph',
      content: line ? [{ type: 'text', text: line }] : [],
    })),
  };
}
