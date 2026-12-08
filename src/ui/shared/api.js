/**
 * Transport. Deployed: `@forge/bridge` (bundled in by scripts/build-ui.mjs). Offline demo: the
 * same import is aliased to review/demo-bridge.js, which posts to the local review server.
 * Every resolver answers `{ ok: true, data }` or `{ ok: false, error: { code, message } }`.
 */
import { invoke, router } from '@forge/bridge';

export class KeptError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

export async function call(name, payload = {}) {
  let res;
  try {
    res = await invoke(name, payload);
  } catch (error) {
    throw new KeptError('TRANSPORT', 'Kept could not reach its Forge function. Reload the issue to try again.');
  }
  if (res && res.ok === true) return res.data;
  const err = (res && res.error) || {};
  throw new KeptError(err.code || 'UNKNOWN', err.message || 'Kept returned an unexpected response.');
}

/** Opens Jira issue search with a JQL query (same tab inside Jira). */
export function openSearch(jql) {
  const url = `/issues/?jql=${encodeURIComponent(jql)}`;
  try {
    return router.navigate ? router.navigate(url) : router.open(url);
  } catch {
    return undefined;
  }
}

/** Opens an issue by key. */
export function openIssue(key) {
  try {
    return router.navigate ? router.navigate(`/browse/${encodeURIComponent(key)}`) : router.open(`/browse/${encodeURIComponent(key)}`);
  } catch {
    return undefined;
  }
}
