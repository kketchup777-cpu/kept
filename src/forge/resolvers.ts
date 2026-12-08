/**
 * UI resolvers (`@forge/resolver`) for the issue panel and the project ledger.
 *
 * Contract: every resolver returns `{ ok: true, data } | { ok: false, error: { code, message } }`.
 * Identity and location come ONLY from the Forge context: the accountId from `context.accountId`,
 * the issue from `context.extension.issue.key`, the project from `context.extension.project.key`.
 * Anything the payload claims about who or where is ignored.
 *
 * `handlers` is a plain map the demo server and tests call with `(payload, context, deps)`, so the
 * offline harness exercises exactly the code Forge runs.
 */

import ResolverImport from '@forge/resolver';

import { liveUserDeps } from './runtime';
import { resetSample as resetSampleOp, seedSample as seedSampleOp } from './sample';
import { KeptError, KeptService, type KeptDeps } from './service';

export interface ResolverContext {
  accountId?: string;
  extension?: {
    issue?: { key?: string; id?: string };
    project?: { key?: string; id?: string };
  };
}

export type ResolverResult<T = unknown> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };
export type Handler = (payload: unknown, context: ResolverContext, deps: KeptDeps) => Promise<ResolverResult>;

function fail(code: string, message: string): ResolverResult<never> {
  return { ok: false, error: { code, message } };
}

function issueKeyOf(context: ResolverContext): string | null {
  const key = context?.extension?.issue?.key;
  return typeof key === 'string' && key.trim() ? key.trim().toUpperCase() : null;
}

function projectKeyOf(context: ResolverContext): string | null {
  const key = context?.extension?.project?.key;
  if (typeof key === 'string' && key.trim()) return key.trim().toUpperCase();
  const issueKey = issueKeyOf(context);
  return issueKey && issueKey.includes('-') ? issueKey.slice(0, issueKey.lastIndexOf('-')) : null;
}

function accountOf(context: ResolverContext): string | null {
  const id = context?.accountId;
  return typeof id === 'string' && id.trim() ? id : null;
}

function asObject(payload: unknown): Record<string, unknown> {
  return payload && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : {};
}

async function run<T>(fn: () => Promise<T>): Promise<ResolverResult> {
  try {
    return { ok: true, data: await fn() };
  } catch (error) {
    if (error instanceof KeptError) return fail(error.code, error.message);
    console.error(JSON.stringify({ at: 'resolver', error: (error as Error).message }));
    return fail('INTERNAL', 'Kept could not complete this request. Try again; nothing was changed by the failure.');
  }
}

function withIssue(fn: (svc: KeptService, issueKey: string, accountId: string, payload: Record<string, unknown>) => Promise<unknown>): Handler {
  return async (payload, context, deps) => {
    const accountId = accountOf(context);
    if (!accountId) return fail('NOT_SIGNED_IN', 'Kept needs a signed-in Jira user.');
    const issueKey = issueKeyOf(context);
    if (!issueKey) return fail('NO_ISSUE', 'This view did not supply an issue.');
    return run(() => fn(new KeptService(deps), issueKey, accountId, asObject(payload)));
  };
}

function withProject(fn: (deps: KeptDeps, projectKey: string, accountId: string, payload: Record<string, unknown>) => Promise<unknown>): Handler {
  return async (payload, context, deps) => {
    const accountId = accountOf(context);
    if (!accountId) return fail('NOT_SIGNED_IN', 'Kept needs a signed-in Jira user.');
    const projectKey = projectKeyOf(context);
    if (!projectKey) return fail('NO_PROJECT', 'This view did not supply a project.');
    return run(() => fn(deps, projectKey, accountId, asObject(payload)));
  };
}

export const handlers = {
  getPanel: withIssue((svc, issueKey, accountId) => svc.panel(issueKey, accountId)),
  recordPromise: withIssue((svc, issueKey, accountId, p) =>
    svc.recordPromise(issueKey, accountId, {
      promisedDate: p.promisedDate,
      devIssueKey: p.devIssueKey,
      quoteExcerpt: p.quoteExcerpt,
      customerLabel: p.customerLabel,
      sourceId: p.sourceId,
    }).then(({ promise, verdict }) => ({ promise, verdict })),
  ),
  removePromise: withIssue((svc, issueKey, accountId, p) => svc.removePromise(issueKey, accountId, p.id)),
  getLedger: withProject((deps, projectKey, accountId) => new KeptService(deps).ledger(projectKey, accountId)),
  simulate: withProject((deps, projectKey, accountId, p) => new KeptService(deps).simulate(projectKey, p.scenario, accountId)),
  seedSample: withProject((deps, projectKey, accountId) => seedSampleOp(deps, projectKey, accountId)),
  resetSample: withProject((deps, projectKey, accountId) => resetSampleOp(deps, projectKey, accountId)),
} satisfies Record<string, Handler>;

export type ResolverName = keyof typeof handlers;

// `@forge/resolver` ships CommonJS; the constructor is either the default export or its `default`.
const ResolverCtor = ((ResolverImport as unknown as { default?: unknown }).default ?? ResolverImport) as new () => {
  define(key: string, fn: (args: { payload: unknown; context: unknown }) => unknown): void;
  getDefinitions(): unknown;
};

const resolver = new ResolverCtor();
for (const [name, fn] of Object.entries(handlers) as Array<[ResolverName, Handler]>) {
  resolver.define(name, ({ payload, context }) => fn(payload, (context ?? {}) as ResolverContext, liveUserDeps()));
}

/** Manifest: `handler: forge/resolvers.handler`. */
export const handler = resolver.getDefinitions();
