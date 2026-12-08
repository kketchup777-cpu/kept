/**
 * Trigger handlers.
 *
 *   issueUpdated   ← avi:jira:updated:issue   (filter.ignoreSelf: false)
 *   versionUpdated ← avi:jira:updated:version (filter.ignoreSelf: false) — NOT avi:jira:version:updated,
 *                    which lints but never fires (K1).
 *   sweep          ← scheduledTrigger, hourly: repairs anything a lost event left behind.
 *
 * Event delivery is not guaranteed (K1: the first event after install never arrived), so these
 * handlers only make the indexed property fresher sooner; every read recomputes regardless.
 * Logs carry ids and counts only — never summaries, labels, quotes or account ids.
 */

import { liveAppDeps } from './runtime';
import { KeptService, type IssueEventLike, type KeptDeps, type VersionEventLike } from './service';

function log(kind: string, details: Record<string, unknown>): void {
  console.log(JSON.stringify({ kind, ...details }));
}

export function handleIssueUpdated(event: IssueEventLike, deps: KeptDeps) {
  return new KeptService(deps).onIssueEvent(event);
}

export function handleVersionUpdated(event: VersionEventLike, deps: KeptDeps) {
  return new KeptService(deps).onVersionEvent(event);
}

export function handleSweep(deps: KeptDeps) {
  return new KeptService(deps).sweep();
}

export async function issueUpdated(event: IssueEventLike): Promise<unknown> {
  try {
    const result = await handleIssueUpdated(event, liveAppDeps());
    if (result.handled) log('issue-event', { issueId: String(event?.issue?.id ?? ''), recomputed: result.recomputed, alerts: result.alerts });
    return result;
  } catch (error) {
    log('issue-event-failed', { error: (error as Error).message });
    return { handled: false, reason: 'error' };
  }
}

export async function versionUpdated(event: VersionEventLike): Promise<unknown> {
  try {
    const result = await handleVersionUpdated(event, liveAppDeps());
    if (result.handled) log('version-event', { versionId: String(event?.version?.id ?? event?.versionId ?? ''), recomputed: result.recomputed, alerts: result.alerts });
    return result;
  } catch (error) {
    log('version-event-failed', { error: (error as Error).message });
    return { handled: false, reason: 'error' };
  }
}

export async function sweep(): Promise<unknown> {
  try {
    const result = await handleSweep(liveAppDeps());
    log('sweep', result);
    return result;
  } catch (error) {
    log('sweep-failed', { error: (error as Error).message });
    return { processed: 0, error: true };
  }
}
