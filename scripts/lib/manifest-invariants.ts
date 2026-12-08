/**
 * Kept manifest invariants (K1 live-verified lessons + hard rules), as a pure check over the
 * manifest text. Used by scripts/check-manifest.ts and tests/forge.manifest.test.ts.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';

export const REQUIRED_SCOPES = ['read:jira-work', 'write:jira-work', 'manage:jira-project', 'storage:app'];
export const ISSUE_EVENT = 'avi:jira:updated:issue';
export const VERSION_EVENT = 'avi:jira:updated:version';
/** Lints, never fires (K1). Built from parts so this file does not itself contain the string. */
export const WRONG_VERSION_EVENT = ['avi', 'jira', 'version', 'updated'].join(':');
export const ENTITY_PROPERTY = [
  {
    key: 'kept-index',
    entityType: 'issue',
    propertyKey: 'kept',
    values: [
      { path: 'state', type: 'string' },
      { path: 'slipDays', type: 'number' },
    ],
  },
];

type Obj = Record<string, unknown>;
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? (v as Obj[]) : []);

function stripComments(text: string): string {
  return text
    .split('\n')
    .map((line) => line.replace(/(^|\s)#.*$/, ''))
    .join('\n');
}

/**
 * Returns a list of violations (empty = OK). When `repoRoot` is given, handler modules are
 * imported to prove each handler is an exported function (needs the resolve-ts hook).
 */
export async function manifestFindings(manifestText: string, repoRoot?: string): Promise<string[]> {
  const findings: string[] = [];
  let m: Obj;
  try {
    m = (parse(manifestText) ?? {}) as Obj;
  } catch (error) {
    return [`manifest.yml is not valid YAML: ${(error as Error).message}`];
  }
  const app = (m.app ?? {}) as Obj;
  const modules = (m.modules ?? {}) as Obj;
  const permissions = (m.permissions ?? {}) as Obj;

  if (stripComments(manifestText).includes(WRONG_VERSION_EVENT)) findings.push(`${WRONG_VERSION_EVENT} must not appear (it lints but never fires)`);
  if ((app.runtime as Obj | undefined)?.name !== 'nodejs24.x') findings.push('app.runtime.name must be nodejs24.x');
  if (m.remotes !== undefined) findings.push('remotes are not allowed');
  if (permissions.external !== undefined) findings.push('permissions.external is not allowed');
  if (permissions.content !== undefined) findings.push('permissions.content (CSP relaxation) is not allowed');

  const scopes = Array.isArray(permissions.scopes) ? (permissions.scopes as string[]) : [];
  if (scopes.length !== REQUIRED_SCOPES.length || REQUIRED_SCOPES.some((s) => !scopes.includes(s))) {
    findings.push(`scopes must be exactly ${REQUIRED_SCOPES.join(', ')} (got ${scopes.join(', ') || 'none'})`);
  }

  // Triggers: both verified event names, each with filter.ignoreSelf: false.
  const triggers = arr(modules.trigger);
  for (const event of [ISSUE_EVENT, VERSION_EVENT]) {
    const t = triggers.find((x) => Array.isArray(x.events) && (x.events as string[]).includes(event));
    if (!t) findings.push(`no trigger subscribes to ${event}`);
    else if ((t.filter as Obj | undefined)?.ignoreSelf !== false) findings.push(`trigger for ${event} must set filter.ignoreSelf: false`);
  }

  if (JSON.stringify(modules['jira:entityProperty']) !== JSON.stringify(ENTITY_PROPERTY)) {
    findings.push('jira:entityProperty must be exactly the K1 kept-index fragment');
  }

  const sched = arr(modules.scheduledTrigger);
  if (!sched.some((s) => s.interval === 'hour' && typeof s.function === 'string')) findings.push('an hourly scheduledTrigger (sweep) is required');

  // Function references.
  const functions = arr(modules.function);
  const functionKeys = new Set(functions.map((f) => String(f.key)));
  for (const f of functions) if (String(f.key).length > 23) findings.push(`function key ${f.key} exceeds 23 characters`);
  const refs: Array<[string, unknown]> = [];
  for (const t of triggers) refs.push([`trigger ${t.key}`, t.function]);
  for (const s of sched) refs.push([`scheduledTrigger ${s.key}`, s.function]);
  for (const a of arr(modules.action)) refs.push([`action ${a.key}`, a.function]);
  for (const kind of ['jira:issuePanel', 'jira:projectPage']) {
    const list = arr(modules[kind]);
    if (list.length === 0) findings.push(`${kind} module missing`);
    for (const u of list) refs.push([`${kind} ${u.key}`, (u.resolver as Obj | undefined)?.function]);
  }
  for (const [where, fn] of refs) if (typeof fn !== 'string' || !functionKeys.has(fn)) findings.push(`${where} references unknown function ${String(fn)}`);

  // Rovo: every agent action exists and every action is read-only.
  const actions = arr(modules.action);
  const actionKeys = new Map(actions.map((a) => [String(a.key), a]));
  const agents = arr(modules['rovo:agent']);
  if (agents.length === 0) findings.push('rovo:agent missing');
  for (const agent of agents) {
    for (const key of Array.isArray(agent.actions) ? (agent.actions as string[]) : []) {
      if (!actionKeys.has(key)) findings.push(`agent ${agent.key} references unknown action ${key}`);
    }
  }
  for (const a of actions) if (a.actionVerb !== 'GET') findings.push(`action ${a.key} must be actionVerb GET`);

  // Resources.
  const resources = arr(m.resources);
  for (const [key, path] of [['panel', 'build/panel'], ['ledger', 'build/ledger'], ['prompts', 'prompts']]) {
    if (!resources.some((r) => r.key === key && r.path === path)) findings.push(`resource ${key} → ${path} missing`);
  }

  if (repoRoot) {
    for (const agent of agents) {
      const prompt = String(agent.prompt ?? '');
      const match = /^resource:prompts;(.+)$/.exec(prompt);
      if (match && !existsSync(join(repoRoot, 'prompts', match[1]))) findings.push(`agent prompt file prompts/${match[1]} missing`);
    }
    for (const f of functions) {
      const handler = String(f.handler ?? '');
      const dot = handler.lastIndexOf('.');
      if (dot <= 0 || handler.startsWith('src/')) {
        findings.push(`function ${f.key} handler ${handler} must be <path relative to src>.<export>`);
        continue;
      }
      const file = join(repoRoot, 'src', `${handler.slice(0, dot)}.ts`);
      if (!existsSync(file)) {
        findings.push(`function ${f.key}: ${file} does not exist`);
        continue;
      }
      const mod = (await import(pathToFileURL(file).href)) as Obj;
      const exported = mod[handler.slice(dot + 1)];
      if (typeof exported !== 'function') findings.push(`function ${f.key}: ${handler} is not an exported function`);
    }
  }
  return findings;
}
