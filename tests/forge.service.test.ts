/**
 * Service behaviour: verdict edge cases, recording rules, suggestions, dual-role panel, ledger.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildDemoWorld, createHarness } from '../fixtures/demo-world';
import { clipLabel, KeptError, LABEL_MAX, transitionFromItems } from '../src/forge/service';

async function rejects(p: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(p, (e: unknown) => e instanceof KeptError && e.code === code);
}

test('UNSCHEDULED when the dev issue has no fix version or only an undated one', async () => {
  const h = await buildDemoWorld();
  const undated = await h.service('support-lead').panel('SUP-21', 'support-lead');
  assert.equal(undated.promises[0].verdict.state, 'UNSCHEDULED');
  assert.equal(undated.promises[0].verdict.reason, 'NO_RELEASE_DATE');
  assert.deepEqual(h.world.property('SUP-21'), { state: 'UNSCHEDULED', slipDays: 0, count: 1 });

  await h.world.as('dev-lead').updateIssue('APP-41', { fixVersionIds: [] });
  const none = await h.service('support-lead').panel('SUP-12', 'support-lead');
  assert.equal(none.promises[0].verdict.state, 'UNSCHEDULED');
  assert.equal(none.promises[0].verdict.reason, 'NO_FIX_VERSION');
  assert.equal(none.reconciled, false, 'the event already wrote it');
  assert.deepEqual(h.world.property('SUP-12'), { state: 'UNSCHEDULED', slipDays: 0, count: 1 });
  const last = none.promises[0].history.at(-1)!;
  assert.equal(last.kind, 'UNSCHEDULED');
  assert.equal(last.alert, true, 'losing a dated plan alerts');
});

test('recordPromise validates date, quote length, dev visibility and self-binding; idempotent on duplicates', async () => {
  const h = await buildDemoWorld();
  const svc = h.service('support-lead');
  await rejects(svc.recordPromise('SUP-15', 'support-lead', { promisedDate: '2026-02-30', devIssueKey: 'APP-41' }), 'INVALID_DATE');
  await rejects(svc.recordPromise('SUP-15', 'support-lead', { promisedDate: 'Dec 15', devIssueKey: 'APP-41' }), 'INVALID_DATE');
  await rejects(svc.recordPromise('SUP-15', 'support-lead', { promisedDate: '2026-12-15', devIssueKey: 'APP-41', quoteExcerpt: 'x'.repeat(281) }), 'QUOTE_TOO_LONG');
  await rejects(svc.recordPromise('SUP-15', 'support-lead', { promisedDate: '2026-12-15', devIssueKey: 'APP-999' }), 'DEV_NOT_VISIBLE');
  await rejects(svc.recordPromise('SUP-15', 'support-lead', { promisedDate: '2026-12-15', devIssueKey: 'SUP-15' }), 'SELF_BINDING');
  await rejects(h.service('support-agent').recordPromise('SUP-15', 'support-agent', { promisedDate: '2026-12-15', devIssueKey: 'APP-41' }), 'DEV_NOT_VISIBLE');

  const first = await svc.recordPromise('SUP-15', 'support-lead', { promisedDate: '2026-12-15', devIssueKey: 'app-41', quoteExcerpt: 'x'.repeat(280) });
  assert.equal(first.duplicate, false);
  assert.equal(first.promise.customerLabel, 'Initech — SSO users bounced to login after idle', 'label defaults to the trimmed summary');
  assert.equal(first.promise.boundVersionName, '4.2');
  assert.equal(first.verdict.state, 'ON_TRACK');
  const again = await svc.recordPromise('SUP-15', 'support-lead', { promisedDate: '2026-12-15', devIssueKey: 'APP-41', quoteExcerpt: 'other' });
  assert.equal(again.duplicate, true);
  assert.equal(again.promise.id, first.promise.id);
  const issue = h.world.issueByKeyOrId('SUP-15')!;
  assert.equal((await h.store.idsByCustomer(issue.id)).length, 1);
  assert.equal((await h.store.getHistory(first.promise.id)).length, 1);
});

test('clipLabel keeps short labels and ends long ones on a word boundary with an ellipsis', () => {
  assert.equal(clipLabel('ACME'), 'ACME');
  assert.equal(clipLabel('x'.repeat(LABEL_MAX)), 'x'.repeat(LABEL_MAX));
  const long = 'Umbrella Pharmaceuticals International Holdings (EMEA Regional Subsidiaries) — SAML federation for the Basel, Lyon and Rotterdam sites';
  const clipped = clipLabel(long);
  assert.ok(clipped.length <= LABEL_MAX, 'fits the limit');
  assert.ok(clipped.endsWith('…'), 'marks the cut');
  assert.equal(clipped, 'Umbrella Pharmaceuticals International Holdings (EMEA Regional Subsidiaries) — SAML federation for the Basel, Lyon and…');
  assert.equal(clipLabel('y'.repeat(LABEL_MAX + 10)), `${'y'.repeat(LABEL_MAX - 1)}…`, 'one unbroken word is cut hard');
});

test('panel suggests the confirmable comment with the catalog version, and hides it once recorded', async () => {
  const h = await buildDemoWorld();
  const svc = h.service('support-lead');
  const before = await svc.panel('SUP-15', 'support-lead');
  assert.equal(before.promises.length, 0);
  assert.deepEqual(before.linkedIssues.map((l) => l.key), ['APP-41']);
  assert.deepEqual(before.catalog.map((v) => v.name), ['4.2', '4.2.1', '4.3', '5.0']);
  const s = before.suggestions[0];
  assert.equal(s.promisedDate, '2026-12-15');
  assert.equal(s.version?.name, '4.2');
  assert.match(s.quoteExcerpt, /Initech/);
  assert.equal(before.jql.slipped, 'issue.property[kept].state = "SLIPPED"');

  await svc.recordPromise('SUP-15', 'support-lead', { promisedDate: s.promisedDate, devIssueKey: 'APP-41', quoteExcerpt: s.quoteExcerpt, sourceId: s.sourceId });
  const after = await svc.panel('SUP-15', 'support-lead');
  assert.equal(after.promises.length, 1);
  assert.ok(!after.suggestions.some((x) => x.promisedDate === '2026-12-15'));
});

test('dev-role panel: dependents, plan version and move options that preview the blast radius', async () => {
  const h = await buildDemoWorld();
  const p = await h.service('dev-lead').panel('APP-41', 'dev-lead');
  assert.ok(p.dependents);
  assert.equal(p.dependents.planVersion?.name, '4.2');
  assert.deepEqual(p.dependents.visible.map((v) => v.customerIssueKey).sort(), ['SUP-12', 'VIP-3']);
  const opts = Object.fromEntries(p.dependents.moveOptions.map((o) => [o.version.name, [o.newlySlipped, o.maxSlipDays]]));
  assert.deepEqual(opts, { '4.2.1': [0, 0], '4.3': [2, 35] }, 'undated 5.0 and the current 4.2 are not offered');

  const plain = await h.service('dev-lead').panel('APP-44', 'dev-lead');
  assert.ok(plain.dependents);
  assert.equal(plain.dependents.visible[0].customerIssueKey, 'SUP-19');
  const noDeps = await h.service('dev-lead').panel('SUP-15', 'dev-lead');
  assert.equal(noDeps.dependents, null);
});

test('ledger groups by live plan version, counts states, and reports sample/admin flags', async () => {
  const h = await buildDemoWorld();
  const l = await h.service('support-lead').ledger('SUP', 'support-lead');
  assert.equal(l.project.key, 'SUP');
  assert.deepEqual(l.counts, { ON_TRACK: 2, SLIPPED: 0, UNSCHEDULED: 1, UNKNOWN: 0, KEPT: 0 });
  assert.deepEqual(l.groups.map((g) => g.version?.name ?? null), ['4.2', '4.3', '5.0']);
  assert.equal(l.restrictedCount, 0);
  assert.deepEqual(l.sample, { present: false, canManage: true });

  const app = await h.service('dev-lead').ledger('APP', 'dev-lead');
  assert.deepEqual(app.devIssues.map((d) => d.key).sort(), ['APP-41', 'APP-44', 'APP-47']);
  assert.equal(app.groups.flatMap((g) => g.promises).length, 4);
  assert.deepEqual(app.versions.map((v) => v.name), ['4.2', '4.2.1', '4.3', '5.0']);
});

test('released versions: on time → KEPT, late → SLIPPED (RELEASED_LATE)', async () => {
  const h = await buildDemoWorld();
  const v42 = h.world.versionByName('APP', '4.2')!;
  await h.world.as('dev-lead').updateVersion(v42.id, { released: true, releasedDate: '2026-12-14' });
  assert.deepEqual(h.world.property('SUP-12'), { state: 'KEPT', slipDays: 0, count: 1 });
  await h.world.as('dev-lead').updateVersion(v42.id, { releasedDate: '2026-12-18' });
  assert.deepEqual(h.world.property('SUP-12'), { state: 'SLIPPED', slipDays: 3, count: 1 });
});

test('simulate validates scenarios and resolves shift/set scenarios on the version', async () => {
  const h = await buildDemoWorld();
  const svc = h.service('dev-lead');
  await rejects(svc.simulate('APP', { kind: 'shiftVersion', versionId: 'x', days: 'lots' }, 'dev-lead'), 'INVALID_SCENARIO');
  await rejects(svc.simulate('APP', { kind: 'nope' }, 'dev-lead'), 'INVALID_SCENARIO');
  const v42 = h.world.versionByName('APP', '4.2')!;
  const shift = await svc.simulate('APP', { kind: 'shiftVersion', versionId: v42.id, days: 14 }, 'dev-lead');
  assert.equal(shift.scenarioLabel, 'Push 4.2 by +14d (Dec 15 → Dec 29)');
  assert.equal(shift.newlySlipped.length, 2);
  assert.equal(shift.maxSlipDays, 14);
  const set = await svc.simulate('APP', { kind: 'setVersionDate', versionId: v42.id, releaseDate: '2026-12-10' }, 'dev-lead');
  assert.equal(set.newlySlipped.length, 0);
  // Simulation never writes.
  assert.equal(h.world.versions.get(v42.id)!.releaseDate, '2026-12-15');
});

test('transition text handles Jira two-item shape and single-pair shape', () => {
  assert.equal(
    transitionFromItems([
      { fieldId: 'fixVersions', from: null, to: '3', toString: '4.3' },
      { fieldId: 'fixVersions', from: '2', fromString: '4.2.1', to: null },
    ]),
    '4.2.1 → 4.3',
  );
  assert.equal(transitionFromItems([{ fieldId: 'fixVersions', from: '1', fromString: '4.2', to: '2', toString: '4.2.1' }]), '4.2 → 4.2.1');
  assert.equal(transitionFromItems([{ fieldId: 'fixVersions', from: null, to: '9', toString: '5.0' }]), 'none → 5.0');
});

test('fake Jira JQL: project scoping, IN lists, numeric slipDays, viewer filtering, unsupported → error', async () => {
  const h = await buildDemoWorld();
  const v43 = h.world.versionByName('APP', '4.3')!;
  await h.world.as('dev-lead').updateIssue('APP-41', { fixVersionIds: [v43.id] });
  const app = h.world.asApp();
  const keys = async (gw: typeof app, jql: string) => {
    const r = await gw.searchJql(jql);
    return r.status === 'ok' ? r.data.map((i) => i.key) : r.status;
  };
  assert.deepEqual(await keys(app, 'issue.property[kept].state = "SLIPPED"'), ['SUP-12', 'VIP-3']);
  assert.deepEqual(await keys(app, 'project = SUP AND issue.property[kept].state = "SLIPPED"'), ['SUP-12']);
  assert.deepEqual(await keys(app, 'issue.property[kept].state in ("SLIPPED","UNSCHEDULED")'), ['SUP-12', 'SUP-21', 'VIP-3']);
  assert.deepEqual(await keys(app, 'issue.property[kept].slipDays > 30 ORDER BY key'), ['SUP-12', 'VIP-3']);
  assert.deepEqual(await keys(h.world.as('dev-contractor'), 'issue.property[kept].state = "SLIPPED"'), ['SUP-12']);
  assert.equal(await keys(app, 'assignee = currentUser()'), 'error');
});

test('a harness without promises: panel works on a bare issue with no links (own-project catalog)', async () => {
  const h = createHarness();
  h.world.addProject({ key: 'ZZ', name: 'Z' });
  h.world.addViewer('u', { browse: 'all' });
  h.world.addVersion({ projectKey: 'ZZ', name: '1.0', releaseDate: '2027-03-01' });
  h.world.addIssue({ projectKey: 'ZZ', summary: 'Customer', description: 'We will deliver this in 1.0.' });
  const p = await h.service('u').panel('ZZ-1', 'u');
  assert.deepEqual(p.catalog.map((v) => v.name), ['1.0']);
  assert.equal(p.suggestions[0]?.promisedDate, '2027-03-01');
  assert.equal(p.reconciled, false);
  assert.equal(p.today, '2026-12-08');
});

test('transition text never picks up the inherited Object.prototype.toString', () => {
  assert.equal(transitionFromItems([{ fieldId: 'fixVersions', from: '2', fromString: '4.2.1', to: '3' }]), '4.2.1 → none');
});

test('a customer-project ledger offers its dev projects\' releases to the what-if, and simulates against them', async () => {
  const h = await buildDemoWorld();
  const ledger = await h.service('support-lead').ledger('SUP', 'support-lead');
  const names = ledger.versions.map((v) => v.name);
  for (const n of ['4.2', '4.2.1', '4.3']) assert.ok(names.includes(n), `SUP ledger catalog includes APP ${n}`);
  assert.ok(ledger.devIssues.some((d) => d.key === 'APP-41'), 'dev issues from other projects are offered for moves');
  const v42 = h.world.versionByName('APP', '4.2')!;
  const shift = await h.service('support-lead').simulate('SUP', { kind: 'shiftVersion', versionId: v42.id, days: 14 }, 'support-lead');
  assert.deepEqual(shift.newlySlipped.map((r) => r.promise.customerIssueKey), ['SUP-12'], 'only SUP promises are in a SUP simulation');
  // A support agent who cannot list APP gets no APP versions, and simulating against one is refused.
  const agent = await h.service('support-agent').ledger('SUP', 'support-agent');
  assert.ok(!agent.versions.some((v) => v.id === v42.id));
  await rejects(h.service('support-agent').simulate('SUP', { kind: 'shiftVersion', versionId: v42.id, days: 14 }, 'support-agent'), 'INVALID_VERSION');
});

test('"If you move it" counts promises that stay slipped or slip further, never calling them on time', async () => {
  const h = await buildDemoWorld();
  // Put APP-41 on 4.3 first: ACME and Globex are already 35 days late.
  await h.world.as('dev-lead').updateIssue('APP-41', { fixVersionIds: [h.world.versionByName('APP', '4.3')!.id] });
  // A same-day sibling of 4.3 and a later release to compare against.
  h.world.addVersion({ projectKey: 'APP', name: '4.3.1', releaseDate: '2027-01-19' });
  h.world.addVersion({ projectKey: 'APP', name: '4.4', releaseDate: '2027-02-02' });

  const p = await h.service('dev-lead').panel('APP-41', 'dev-lead');
  assert.ok(p.dependents);
  assert.equal(p.dependents.planVersion?.name, '4.3');
  const opts = Object.fromEntries(
    p.dependents.moveOptions.map((o) => [o.version.name, { newlySlipped: o.newlySlipped, worsened: o.worsened, stillSlipped: o.stillSlipped, late: o.late, max: o.maxSlipDays }]),
  );
  // Back to 4.2 / 4.2.1: both recover, nothing late.
  assert.deepEqual(opts['4.2'], { newlySlipped: 0, worsened: 0, stillSlipped: 0, late: 0, max: 0 });
  assert.deepEqual(opts['4.2.1'], { newlySlipped: 0, worsened: 0, stillSlipped: 0, late: 0, max: 0 });
  // Same date as today's plan: no new slip, but both promises are STILL 35 days late.
  assert.deepEqual(opts['4.3.1'], { newlySlipped: 0, worsened: 0, stillSlipped: 2, late: 2, max: 35 });
  // Later: both slip further (+49d).
  assert.deepEqual(opts['4.4'], { newlySlipped: 0, worsened: 2, stillSlipped: 0, late: 2, max: 49 });
  for (const o of p.dependents.moveOptions) {
    if (o.maxSlipDays > 0) assert.ok(o.late > 0, `${o.version.name} has a slip but would be shown as on time`);
  }
});
