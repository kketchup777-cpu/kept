/**
 * Offline review server (zero dependencies, loopback only).
 *
 *   GET  /, /<file>            → demo/ (built by `node scripts/build-ui.mjs --demo`); `/` is the review console
 *   POST /__resolver/<name>    { payload, context: { issueKey?, projectKey?, accountId } }
 *                              → the REAL resolver handler over FakeJira + MemoryPromiseStore
 *   GET  /__demo/state         → world summary for the console
 *   POST /__demo/<op>          → a simulated Jira edit made THROUGH FakeJira, so Jira-shaped events fire
 *                                into the real event handlers (moveIssue, shiftVersion, setVersionDate,
 *                                renameVersion, releaseVersion, dropNextEvent, reset)
 *
 * Fixed demo "today": 2026-12-08. Nothing here leaves 127.0.0.1.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';

import { buildDemoWorld, DEMO_TODAY, type KeptHarness } from '../fixtures/demo-world';
import { handlers, type ResolverContext, type ResolverName } from '../src/forge/resolvers';
import { addDays, isIsoDate } from '../src/core/state';
import { formatDay } from '../src/core/labels';

const repoRoot = join(import.meta.dirname, '..');
const demoDir = join(repoRoot, 'demo');
const port = Number(process.env.PORT ?? 4417);
const DEV_PROJECT = 'APP';
const EDITOR = 'dev-lead';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const VIEWER_LABELS: Record<string, string> = {
  'support-lead': 'Support lead (SUP, VIP, APP)',
  'dev-lead': 'Dev lead (APP admin)',
  'dev-contractor': 'Dev contractor (no VIP access)',
  'support-agent': 'Support agent (SUP only, cannot see APP)',
  'support-observer': 'Support observer (browse only, cannot edit)',
};

let harness: KeptHarness = await buildDemoWorld();

/* ------------------------------------------------------------------ helpers */

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  const parsed = JSON.parse(text) as unknown;
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
}

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';
}

/** Demo context → the shape Forge hands a UI resolver. */
function forgeContext(raw: unknown): ResolverContext {
  const c = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const issueKey = str(c.issueKey);
  const projectKey = str(c.projectKey) || (issueKey.includes('-') ? issueKey.slice(0, issueKey.lastIndexOf('-')) : '');
  return {
    accountId: str(c.accountId) || undefined,
    extension: {
      ...(issueKey ? { issue: { key: issueKey } } : {}),
      ...(projectKey ? { project: { key: projectKey } } : {}),
    },
  };
}

function worldState() {
  const w = harness.world;
  const dev = w.projectByKey(DEV_PROJECT)!;
  const devVersions = [...w.versions.values()].filter((v) => v.projectId === dev.id);
  const issues = [...w.issues.values()].sort((a, b) => a.key.localeCompare(b.key, 'en', { numeric: true }));
  return {
    today: DEMO_TODAY,
    viewers: [...w.viewers.keys()].map((id) => ({ id, label: VIEWER_LABELS[id] ?? id })),
    projects: [...w.projects.values()].map((p) => ({ key: p.key, name: p.name })),
    versions: devVersions.map((v) => ({ name: v.name, releaseDate: v.releaseDate, released: v.released })),
    devIssues: issues
      .filter((i) => i.projectId === dev.id)
      .map((i) => ({ key: i.key, summary: i.summary, fixVersions: i.fixVersionIds.map((id) => w.versions.get(id)?.name ?? id) })),
    customerIssues: issues.filter((i) => i.projectId !== dev.id).map((i) => ({ key: i.key, summary: i.summary })),
  };
}

/** One sentence per event: what Jira emitted and what the real handler did with it. */
function describeEvents(before: { emitted: number; dropped: number; handled: number }): string {
  const w = harness.world;
  const parts: string[] = [];
  const dropped = w.dropped.length - before.dropped;
  if (dropped > 0) parts.push(`${dropped} event(s) were dropped (simulated lost delivery); open a panel to watch it recompute and repair`);
  for (const h of harness.handled.slice(before.handled)) {
    const r = h.result as { handled?: boolean; reason?: string; recomputed?: number; alerts?: number; transition?: string };
    parts.push(
      r.handled
        ? `${h.eventType} → ${r.recomputed} promise(s) recomputed from a live re-read, ${r.alerts} alert(s)${r.transition ? ` (${r.transition})` : ''}`
        : `${h.eventType} → ignored (${r.reason})`,
    );
  }
  if (w.emitted.length === before.emitted && dropped === 0) parts.push('no event fired');
  return parts.join('; ');
}

function version(name: string) {
  const v = harness.world.versionByName(DEV_PROJECT, name);
  if (!v) throw new Error(`No version "${name}" in ${DEV_PROJECT}.`);
  return v;
}

function check(r: { status: string; message?: string }, what: string): void {
  if (r.status !== 'ok') throw new Error(`${what} failed in Jira (${r.status}${r.message ? `: ${r.message}` : ''}).`);
}

/* ------------------------------------------------------------------ simulated Jira edits */

const OPS: Record<string, (body: Record<string, unknown>) => Promise<string>> = {
  async moveIssue(body) {
    const key = str(body.devIssueKey).toUpperCase();
    const v = version(str(body.toVersionName));
    const issue = harness.world.issueByKeyOrId(key);
    if (!issue) throw new Error(`No issue ${key}.`);
    const from = issue.fixVersionIds.map((id) => harness.world.versions.get(id)?.name).join(', ') || 'no version';
    check(await harness.world.as(EDITOR).updateIssue(key, { fixVersionIds: [v.id] }), 'Moving the issue');
    return `${EDITOR} moved ${key} Fix Version ${from} → ${v.name}`;
  },
  async shiftVersion(body) {
    const v = version(str(body.versionName));
    const days = Number(body.days);
    if (!Number.isInteger(days)) throw new Error('days must be a whole number.');
    if (!v.releaseDate) throw new Error(`${v.name} has no release date to shift.`);
    const from = v.releaseDate;
    const to = addDays(from, days);
    check(await harness.world.as(EDITOR).updateVersion(v.id, { releaseDate: to }), 'Editing the version');
    return `${EDITOR} changed ${v.name} release date ${formatDay(from)} → ${formatDay(to)} in place`;
  },
  async setVersionDate(body) {
    const v = version(str(body.versionName));
    const date = str(body.releaseDate);
    if (date && !isIsoDate(date)) throw new Error('releaseDate must be YYYY-MM-DD (or empty to clear it).');
    const from = v.releaseDate;
    check(await harness.world.as(EDITOR).updateVersion(v.id, { releaseDate: date || null }), 'Editing the version');
    return `${EDITOR} set ${v.name} release date ${from ? formatDay(from) : 'none'} → ${date ? formatDay(date) : 'none'}`;
  },
  async renameVersion(body) {
    const v = version(str(body.versionName));
    const name = str(body.newName);
    if (!name) throw new Error('newName is required.');
    const old = v.name;
    check(await harness.world.as(EDITOR).updateVersion(v.id, { name }), 'Renaming the version');
    return `${EDITOR} renamed version ${old} → ${name}`;
  },
  async releaseVersion(body) {
    const v = version(str(body.versionName));
    const releasedDate = str(body.releasedDate) || DEMO_TODAY;
    if (!isIsoDate(releasedDate)) throw new Error('releasedDate must be YYYY-MM-DD.');
    check(await harness.world.as(EDITOR).updateVersion(v.id, { released: true, releasedDate }), 'Releasing the version');
    return `${EDITOR} released ${v.name} on ${formatDay(releasedDate)}`;
  },
  async dropNextEvent() {
    harness.world.dropNextEvents(1);
    return 'The next Jira event will be lost, as K1 observed after install';
  },
  async reset() {
    harness = await buildDemoWorld();
    return 'Demo world reset to its starting state';
  },
};

/* ------------------------------------------------------------------ server */

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
  try {
    if (url.pathname.startsWith('/__resolver/')) {
      if (req.method !== 'POST') return send(res, 405, { ok: false, error: { code: 'METHOD', message: 'POST only' } });
      const name = decodeURIComponent(url.pathname.slice('/__resolver/'.length));
      if (!Object.hasOwn(handlers, name)) return send(res, 404, { ok: false, error: { code: 'UNKNOWN_RESOLVER', message: `No resolver ${name}.` } });
      const body = await readJson(req);
      const context = forgeContext(body.context);
      const deps = harness.depsFor(context.accountId ?? '');
      return send(res, 200, await handlers[name as ResolverName](body.payload ?? {}, context, deps));
    }

    if (url.pathname === '/__demo/state') return send(res, 200, worldState());

    if (url.pathname.startsWith('/__demo/')) {
      if (req.method !== 'POST') return send(res, 405, { ok: false, error: { message: 'POST only' } });
      const op = url.pathname.slice('/__demo/'.length);
      if (!Object.hasOwn(OPS, op)) return send(res, 404, { ok: false, error: { message: `Unknown demo op ${op}.` } });
      const body = await readJson(req);
      const before = { emitted: harness.world.emitted.length, dropped: harness.world.dropped.length, handled: harness.handled.length };
      const what = await OPS[op](body);
      const events = op === 'reset' || op === 'dropNextEvent' ? '' : `. Events: ${describeEvents(before)}.`;
      return send(res, 200, { ok: true, message: `${what}${events}` });
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { ok: false, error: { message: 'GET only' } });
    const requested = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
    const path = normalize(join(demoDir, requested));
    if (path !== demoDir && !path.startsWith(demoDir + sep)) {
      res.writeHead(403).end('forbidden');
      return;
    }
    const body = await readFile(path);
    res.writeHead(200, { 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : body);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'EISDIR') {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found');
      return;
    }
    send(res, url.pathname.startsWith('/__') ? 400 : 500, { ok: false, error: { code: 'DEMO_ERROR', message: (error as Error).message } });
  }
});

if (!existsSync(join(demoDir, 'index.html'))) {
  console.warn('demo/ is not built yet: run `node scripts/build-ui.mjs --demo` (npm run serve:demo does this).');
}

server.listen(port, '127.0.0.1', () => {
  console.log(`Kept offline demo: http://127.0.0.1:${port}/`);
  console.log(`  today is fixed at ${DEMO_TODAY}; viewers: ${[...harness.world.viewers.keys()].join(', ')}`);
  console.log('  panel.html?issue=SUP-12&viewer=support-lead   ledger.html?project=APP&viewer=dev-lead');
});
