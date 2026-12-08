/**
 * Permission isolation: a viewer never learns anything about issues they cannot browse.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildDemoWorld } from '../fixtures/demo-world';
import { handlers } from '../src/forge/resolvers';

const ctxIssue = (accountId: string, key: string) => ({ accountId, extension: { issue: { key }, project: { key: key.split('-')[0] } } });
const ctxProject = (accountId: string, key: string) => ({ accountId, extension: { project: { key } } });

const GLOBEX_SECRETS = ['VIP-3', 'Globex', 'CSV export truncates', 'Strategic Accounts'];

test('dev-contractor on the shared dev issue sees ACME and a restricted count of 1, nothing about Globex', async () => {
  const h = await buildDemoWorld();
  const res = await handlers.getPanel({}, ctxIssue('dev-contractor', 'APP-41'), h.depsFor('dev-contractor'));
  assert.equal(res.ok, true);
  if (!res.ok) return;
  const data = res.data as { dependents: { visible: Array<{ customerIssueKey: string }>; restrictedCount: number } };
  assert.deepEqual(data.dependents.visible.map((v) => v.customerIssueKey), ['SUP-12']);
  assert.equal(data.dependents.restrictedCount, 1);
  const json = JSON.stringify(res);
  for (const secret of GLOBEX_SECRETS) assert.ok(!json.includes(secret), `panel JSON leaked "${secret}"`);
});

test('support-lead (who can browse VIP) sees both customers on the dev issue', async () => {
  const h = await buildDemoWorld();
  const res = await handlers.getPanel({}, ctxIssue('support-lead', 'APP-41'), h.depsFor('support-lead'));
  assert.ok(res.ok);
  const data = res.data as { dependents: { visible: Array<{ customerIssueKey: string }>; restrictedCount: number } };
  assert.deepEqual(data.dependents.visible.map((v) => v.customerIssueKey).sort(), ['SUP-12', 'VIP-3']);
  assert.equal(data.dependents.restrictedCount, 0);
});

test('a customer viewer who cannot see the dev issue gets UNKNOWN with no dev key, version or date', async () => {
  const h = await buildDemoWorld();
  const res = await handlers.getPanel({}, ctxIssue('support-agent', 'SUP-12'), h.depsFor('support-agent'));
  assert.ok(res.ok);
  const data = res.data as {
    promises: Array<{ record: Record<string, unknown>; verdict: Record<string, unknown>; history: unknown[]; dev: unknown }>;
    linkedIssues: unknown[];
    dependents: unknown;
  };
  assert.equal(data.promises.length, 1);
  const p = data.promises[0];
  assert.equal(p.verdict.state, 'UNKNOWN');
  assert.equal(p.verdict.planVersionName, null);
  assert.equal(p.verdict.planDate, null);
  assert.equal(p.record.boundVersionName, null);
  assert.equal(p.record.devIssueKey, '');
  assert.equal(p.dev, null);
  assert.deepEqual(p.history, []);
  assert.deepEqual(data.linkedIssues, []);
  // Nothing from the dev side anywhere, except the customer's own quoted words.
  const { quoteExcerpt, ...rest } = p.record;
  void quoteExcerpt;
  const json = JSON.stringify({ ...data, promises: [{ ...p, record: rest }], suggestions: [] });
  for (const secret of ['APP-41', 'SAML', '2026-12-15T', 'Atlas App']) assert.ok(!json.includes(secret), `leaked ${secret}`);
  assert.ok(!/"4\.2(\.1)?"/.test(json), 'no version name');

  // The authoritative (app) view still keeps the index correct, so JQL users are not misled.
  assert.deepEqual(h.world.property('SUP-12'), { state: 'ON_TRACK', slipDays: 0, count: 1 });
});

test('ledger and simulate count restricted customers and never name them', async () => {
  const h = await buildDemoWorld();
  const ledger = await handlers.getLedger({}, ctxProject('dev-contractor', 'APP'), h.depsFor('dev-contractor'));
  assert.ok(ledger.ok);
  const l = ledger.data as { restrictedCount: number; groups: Array<{ promises: Array<{ record: { customerIssueKey: string } }> }> };
  assert.equal(l.restrictedCount, 1);
  assert.ok(!l.groups.flatMap((g) => g.promises).some((p) => p.record.customerIssueKey === 'VIP-3'));
  for (const secret of GLOBEX_SECRETS.filter((s) => s !== 'Strategic Accounts')) assert.ok(!JSON.stringify(ledger).includes(secret));

  const v43 = h.world.versionByName('APP', '4.3')!;
  const dev = h.world.issueByKeyOrId('APP-41')!;
  const sim = await handlers.simulate(
    { scenario: { kind: 'moveIssue', devIssueId: dev.id, toVersionId: v43.id } },
    ctxProject('dev-contractor', 'APP'),
    h.depsFor('dev-contractor'),
  );
  assert.ok(sim.ok);
  const s = sim.data as { restrictedCount: number; newlySlipped: Array<{ promise: { customerIssueKey: string } }>; customers: string[]; maxSlipDays: number };
  assert.equal(s.restrictedCount, 1);
  assert.deepEqual(s.newlySlipped.map((r) => r.promise.customerIssueKey), ['SUP-12']);
  assert.deepEqual(s.customers, ['ACME']);
  assert.equal(s.maxSlipDays, 35);
  for (const secret of GLOBEX_SECRETS) assert.ok(!JSON.stringify(sim).includes(secret), `simulate leaked ${secret}`);
});

test('resolvers take identity and location from context only, never from the payload', async () => {
  const h = await buildDemoWorld();
  // Payload claims to be support-lead on VIP-3; context says dev-contractor on SUP-15.
  const forged = { accountId: 'support-lead', issueKey: 'VIP-3', projectKey: 'VIP', promisedDate: '2026-12-15', devIssueKey: 'APP-41', quoteExcerpt: 'x' };
  const res = await handlers.recordPromise(forged, ctxIssue('dev-contractor', 'SUP-15'), h.depsFor('dev-contractor'));
  assert.ok(res.ok, JSON.stringify(res));
  const { promise } = res.data as { promise: { customerIssueKey: string; createdBy: string } };
  assert.equal(promise.customerIssueKey, 'SUP-15');
  assert.equal(promise.createdBy, 'dev-contractor');

  // With no accountId in context, nothing happens even if the payload names one.
  const anon = await handlers.getPanel({ accountId: 'support-lead' }, { extension: { issue: { key: 'VIP-3' } } }, h.depsFor('support-lead'));
  assert.deepEqual(anon, { ok: false, error: { code: 'NOT_SIGNED_IN', message: 'Kept needs a signed-in Jira user.' } });

  // A viewer cannot open a panel on an issue they cannot browse by naming it in the payload.
  const peek = await handlers.getPanel({ issueKey: 'VIP-3' }, ctxIssue('dev-contractor', 'SUP-12'), h.depsFor('dev-contractor'));
  assert.ok(peek.ok);
  assert.equal((peek.data as { issue: { key: string } }).issue.key, 'SUP-12');
  const direct = await handlers.getPanel({}, ctxIssue('dev-contractor', 'VIP-3'), h.depsFor('dev-contractor'));
  assert.deepEqual(direct.ok ? null : direct.error.code, 'ISSUE_NOT_VISIBLE');
});

test('removePromise only removes promises held by the issue in context', async () => {
  const h = await buildDemoWorld();
  const vip = h.world.issueByKeyOrId('VIP-3')!;
  const [globexPromise] = await h.store.idsByCustomer(vip.id);
  const res = await handlers.removePromise({ id: globexPromise }, ctxIssue('support-lead', 'SUP-12'), h.depsFor('support-lead'));
  assert.deepEqual(res.ok ? null : res.error.code, 'NOT_FOUND');
  assert.ok(await h.store.getPromise(globexPromise));

  const ok = await handlers.removePromise({ id: globexPromise }, ctxIssue('support-lead', 'VIP-3'), h.depsFor('support-lead'));
  assert.deepEqual(ok, { ok: true, data: { removed: true } });
  assert.equal(await h.store.getPromise(globexPromise), null);
  assert.equal(h.world.property('VIP-3'), undefined, 'no promises left → property deleted, never left as ON_TRACK');
});

test('a browse-only viewer (no EDIT_ISSUES) can read the panel but cannot record or remove a promise', async () => {
  const h = await buildDemoWorld();
  const sup12 = h.world.issueByKeyOrId('SUP-12')!;
  const [acmePromise] = await h.store.idsByCustomer(sup12.id);
  const before = structuredClone(h.world.property('SUP-12'));
  const checksBefore = h.world.calls.get('hasIssuePermission') ?? 0;

  // Reading still works: browse access is enough to see the verdict.
  const panel = await handlers.getPanel({}, ctxIssue('support-observer', 'SUP-12'), h.depsFor('support-observer'));
  assert.ok(panel.ok);

  const record = await handlers.recordPromise(
    { promisedDate: '2026-12-15', devIssueKey: 'APP-41', quoteExcerpt: 'Told Initech the session fix lands Dec 15, 2026 with release 4.2.' },
    ctxIssue('support-observer', 'SUP-15'),
    h.depsFor('support-observer'),
  );
  assert.deepEqual(record.ok ? null : record.error.code, 'NO_EDIT_PERMISSION');
  assert.match(record.ok ? '' : record.error.message, /permission to edit/);
  const sup15 = h.world.issueByKeyOrId('SUP-15')!;
  assert.deepEqual(await h.store.idsByCustomer(sup15.id), [], 'nothing was recorded');
  assert.equal(h.world.property('SUP-15'), undefined, 'no property was written');

  const remove = await handlers.removePromise({ id: acmePromise }, ctxIssue('support-observer', 'SUP-12'), h.depsFor('support-observer'));
  assert.deepEqual(remove.ok ? null : remove.error.code, 'NO_EDIT_PERMISSION');
  assert.ok(await h.store.getPromise(acmePromise), 'the promise survives');
  assert.deepEqual(h.world.property('SUP-12'), before);

  // The check is per issue, as the user: an editor on the same ticket succeeds.
  assert.equal((h.world.calls.get('hasIssuePermission') ?? 0) - checksBefore, 2);
  const ok = await handlers.removePromise({ id: acmePromise }, ctxIssue('support-lead', 'SUP-12'), h.depsFor('support-lead'));
  assert.ok(ok.ok, JSON.stringify(ok));
  assert.equal(await h.store.getPromise(acmePromise), null);
});
