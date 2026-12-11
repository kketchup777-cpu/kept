/**
 * Offline review shim for `@forge/bridge` — used ONLY by the demo build (scripts/build-ui.mjs
 * aliases the import to this file for demo/). It posts to the local review server
 * (scripts/serve-demo.ts) on the same origin, which runs the real resolvers over an in-memory
 * Jira. The deployed bundles in build/ never contain this file.
 *
 * URL parameters pick the Jira context the real panel would receive:
 *   panel.html?issue=SUP-12&viewer=support-lead     ledger.html?project=APP&viewer=dev-lead
 */
const params = new URLSearchParams(window.location.search);

function context() {
  return {
    issueKey: params.get('issue') || undefined,
    projectKey: params.get('project') || undefined,
    accountId: params.get('viewer') || 'support-lead',
  };
}

export async function invoke(name, payload = {}) {
  const res = await fetch(`/__resolver/${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ payload, context: context() }),
  });
  return res.json();
}

export const view = {
  /** Jira loads its design tokens here; offline there are none, so kept.css keeps its light fallbacks. */
  theme: {
    async enable() {},
  },
  async getContext() {
    const c = context();
    return {
      accountId: c.accountId,
      extension: { issue: c.issueKey ? { key: c.issueKey } : undefined, project: c.projectKey ? { key: c.projectKey } : undefined },
    };
  },
};

/** In the review console, navigation is reported to the parent page instead of leaving it. */
export const router = {
  navigate(url) {
    window.parent.postMessage({ kept: 'navigate', url }, '*');
  },
  open(url) {
    window.parent.postMessage({ kept: 'navigate', url }, '*');
  },
};
