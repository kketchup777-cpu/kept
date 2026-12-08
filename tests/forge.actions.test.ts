/**
 * Rovo actions return grounded, compact facts (ISO dates, integer slips, visible keys only).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildDemoWorld } from '../fixtures/demo-world';
import { GROUNDING_RULES, runCheckReleaseImpact, runDraftCustomerUpdate, runListAtRiskPromises } from '../src/forge/actions';

test('draft-customer-update after a 4.2 → 4.3 move: slip 35, old 4.2 Dec 15 → new 4.3 Jan 19, reason from history', async () => {
  const h = await buildDemoWorld();
  const v43 = h.world.versionByName('APP', '4.3')!;
  await h.world.as('dev-lead').updateIssue('APP-41', { fixVersionIds: [v43.id] });

  const res = await runDraftCustomerUpdate({ customerIssueKey: 'sup-12' }, {}, h.depsFor('support-lead'));
  assert.equal(res.ok, true, JSON.stringify(res));
  if (!res.ok) return;
  assert.deepEqual(res.facts.oldPlan, { version: '4.2', date: '2026-12-15' });
  assert.deepEqual(res.facts.newPlan, { version: '4.3', date: '2027-01-19' });
  assert.equal(res.facts.slipDays, 35);
  assert.equal(res.facts.state, 'SLIPPED');
  assert.equal(res.facts.customer, 'ACME');
  assert.equal(res.facts.promisedDate, '2026-12-15');
  assert.equal(res.facts.reason, '4.2 → 4.3');
  assert.match(res.summary, /Dec 15, 2026.*4\.3.*Jan 19, 2027.*35 days late/);
  assert.equal(res.groundingRules, GROUNDING_RULES);
  assert.match(res.groundingRules, /Never invent/);
});

test('draft-customer-update for a viewer who cannot see the dev side: UNKNOWN, no plan', async () => {
  const h = await buildDemoWorld();
  const res = await runDraftCustomerUpdate({ customerIssueKey: 'SUP-12' }, {}, h.depsFor('support-agent'));
  assert.ok(res.ok);
  if (!res.ok) return;
  assert.equal(res.facts.state, 'UNKNOWN');
  assert.equal(res.facts.oldPlan, null);
  assert.equal(res.facts.newPlan, null);
  assert.equal(res.facts.devIssueKey, null);
  assert.ok(!JSON.stringify(res).includes('APP-41'));
});

test('draft-customer-update needs a key and a promise', async () => {
  const h = await buildDemoWorld();
  const none = await runDraftCustomerUpdate({}, {}, h.depsFor('support-lead'));
  assert.equal(none.ok ? '' : none.error.code, 'NEED_INPUT');
  const empty = await runDraftCustomerUpdate({ customerIssueKey: 'SUP-15' }, {}, h.depsFor('support-lead'));
  assert.equal(empty.ok ? '' : empty.error.code, 'NO_PROMISE');
  // The issue may also come from the Rovo invocation context.
  const ctx = await runDraftCustomerUpdate({ context: { jira: { issueKey: 'SUP-12' } } } as never, {}, h.depsFor('support-lead'));
  assert.equal(ctx.ok, true);
});

test('check-release-impact: move preview names visible customers, counts restricted ones, offers the safest version', async () => {
  const h = await buildDemoWorld();
  const res = await runCheckReleaseImpact({ devIssueKey: 'APP-41', targetVersion: '4.3' }, {}, h.depsFor('dev-contractor'));
  assert.ok(res.ok, JSON.stringify(res));
  if (!res.ok) return;
  const facts = res.facts as { newlySlipped: Array<{ customerIssueKey: string; slipDays: number; planAfter: unknown }>; restrictedCount: number; maxSlipDays: number; safestAlternative: unknown; scenario: string };
  assert.equal(facts.scenario, 'Move APP-41 to 4.3 (Jan 19)');
  assert.deepEqual(facts.newlySlipped.map((r) => [r.customerIssueKey, r.slipDays]), [['SUP-12', 35]]);
  assert.deepEqual(facts.newlySlipped[0].planAfter, { version: '4.3', date: '2027-01-19' });
  assert.equal(facts.restrictedCount, 1);
  assert.equal(facts.maxSlipDays, 35);
  assert.deepEqual(facts.safestAlternative, { version: '4.2.1', releaseDate: '2026-12-15', keepsAll: true, totalSlipDays: 0 });
  assert.ok(!JSON.stringify(res).includes('Globex') && !JSON.stringify(res).includes('VIP-3'));
  // Read-only: nothing moved.
  assert.equal(h.world.issueByKeyOrId('APP-41')!.fixVersionIds.length, 1);
  assert.equal(h.world.emitted.length, 0);
});

test('check-release-impact: version shift and explicit date, and current dependents with no change', async () => {
  const h = await buildDemoWorld();
  const shift = await runCheckReleaseImpact({ versionName: '4.2', shiftDays: '7', projectKey: 'APP' }, {}, h.depsFor('dev-lead'));
  assert.ok(shift.ok);
  if (!shift.ok) return;
  assert.equal((shift.facts as { maxSlipDays: number }).maxSlipDays, 7);
  assert.equal((shift.facts as { newlySlipped: unknown[] }).newlySlipped.length, 2);

  const set = await runCheckReleaseImpact({ versionName: '4.2', newReleaseDate: '2026-12-31', projectKey: 'APP' }, {}, h.depsFor('dev-lead'));
  assert.ok(set.ok && (set.facts as { maxSlipDays: number }).maxSlipDays === 16);

  const bad = await runCheckReleaseImpact({ versionName: '4.2', newReleaseDate: 'next week', projectKey: 'APP' }, {}, h.depsFor('dev-lead'));
  assert.equal(bad.ok ? '' : bad.error.code, 'INVALID_DATE');
  const unknown = await runCheckReleaseImpact({ devIssueKey: 'APP-41', targetVersion: '9.9' }, {}, h.depsFor('dev-lead'));
  assert.equal(unknown.ok ? '' : unknown.error.code, 'UNKNOWN_VERSION');

  const current = await runCheckReleaseImpact({}, { extension: { issue: { key: 'APP-41' } } }, h.depsFor('dev-lead'));
  assert.ok(current.ok);
  if (!current.ok) return;
  assert.deepEqual((current.facts as { plan: unknown }).plan, { version: '4.2', date: '2026-12-15' });
  assert.equal((current.facts as { dependents: unknown[] }).dependents.length, 2);

  const hidden = await runCheckReleaseImpact({ devIssueKey: 'APP-41' }, {}, h.depsFor('support-agent'));
  assert.equal(hidden.ok ? '' : hidden.error.code, 'DEV_NOT_VISIBLE');
});

test('list-at-risk-promises: slipped/unscheduled rows with exact facts, filtered by version, restricted counted', async () => {
  const h = await buildDemoWorld();
  const v43 = h.world.versionByName('APP', '4.3')!;
  await h.world.as('dev-lead').updateIssue('APP-41', { fixVersionIds: [v43.id] });

  const all = await runListAtRiskPromises({ projectKey: 'APP' }, {}, h.depsFor('dev-contractor'));
  assert.ok(all.ok);
  if (!all.ok) return;
  const rows = all.facts.atRisk as Array<{ customerIssueKey: string; state: string; slipDays: number; plan: unknown }>;
  assert.deepEqual(rows.map((r) => [r.customerIssueKey, r.state, r.slipDays]), [
    ['SUP-12', 'SLIPPED', 35],
    ['SUP-21', 'UNSCHEDULED', 0],
  ]);
  assert.equal(all.facts.restrictedCount, 1);
  assert.match(all.summary, /2 promise\(s\) in APP are at risk; worst: SUP-12 SLIPPED \+35d\. 1 more/);

  const only42 = await runListAtRiskPromises({ projectKey: 'APP', versionName: '4.2' }, {}, h.depsFor('support-lead'));
  assert.ok(only42.ok);
  if (!only42.ok) return;
  assert.deepEqual((only42.facts.atRisk as Array<{ customerIssueKey: string }>).map((r) => r.customerIssueKey).sort(), ['SUP-12', 'VIP-3']);

  const need = await runListAtRiskPromises({}, {}, h.depsFor('support-lead'));
  assert.equal(need.ok ? '' : need.error.code, 'NEED_INPUT');
});
