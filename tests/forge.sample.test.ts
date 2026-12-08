/**
 * Sample seeder: admin-only, idempotent, reuses a team's own version by name, and reset removes
 * only what the app created.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createHarness } from '../fixtures/demo-world';
import { handlers } from '../src/forge/resolvers';
import { resetSample, seedSample } from '../src/forge/sample';
import { buildSample } from '../src/core/sample';

// The harness's fixed today is 2026-12-08, so the sample promise and 4.2 land on Dec 22.
const SAMPLE = buildSample('2026-12-08');

function world(today?: string) {
  const h = createHarness(today ? { today } : {});
  h.world.addProject({ key: 'SBX', name: 'Sandbox' });
  h.world.addViewer('admin', { browse: 'all', admin: ['SBX'] });
  h.world.addViewer('member', { browse: ['SBX'] });
  return h;
}

const counts = (h: ReturnType<typeof world>) => ({
  issues: h.world.issues.size,
  versions: h.world.versions.size,
  links: h.world.links.length,
  comments: [...h.world.issues.values()].reduce((n, i) => n + i.comments.length, 0),
  promises: h.store.memory.data.size,
});

test('seeding twice creates nothing new and records exactly one promise', async () => {
  const h = world();
  const first = await seedSample(h.depsFor('admin'), 'SBX', 'admin');
  assert.deepEqual(first.newlyCreated, { versions: 3, issues: 4, links: 2, comments: 2 });
  assert.equal(first.promises, 1);
  const after1 = counts(h);
  const second = await seedSample(h.depsFor('admin'), 'SBX', 'admin');
  assert.deepEqual(second.newlyCreated, { versions: 0, issues: 0, links: 0, comments: 0 });
  assert.deepEqual(counts(h), after1);
  assert.deepEqual(second.created, first.created);

  // Created through Jira, with marker descriptions and the sample prefix; keys come from Jira.
  for (const v of SAMPLE.versions) assert.equal(h.world.versionByName('SBX', v.name)?.description, v.description);
  assert.ok([...h.world.issues.values()].every((i) => i.summary.startsWith(SAMPLE.prefix)));
  assert.match(first.openIssueKey!, /^SBX-\d+$/);
  // ACME recorded (bound to 4.2), Globex left as a suggestion.
  const acmePanel = await h.service('admin').panel(first.openIssueKey!, 'admin');
  assert.equal(acmePanel.promises[0].record.boundVersionName, '4.2');
  assert.equal(acmePanel.promises[0].record.promisedDate, '2026-12-22');
  const globexPanel = await h.service('admin').panel(first.suggestionIssueKey!, 'admin');
  assert.equal(globexPanel.promises.length, 0);
  assert.equal(globexPanel.suggestions[0].promisedDate, '2026-12-22');
  assert.equal(globexPanel.suggestions[0].version?.name, '4.2');
});

test('a pre-existing team version named 4.2 is reused and survives reset; reset removes only app-created items', async () => {
  const h = world();
  const own = h.world.addVersion({ projectKey: 'SBX', name: '4.2', releaseDate: '2026-12-15', description: 'Team release' });
  const ownIssue = h.world.addIssue({ projectKey: 'SBX', summary: 'A real team issue' });
  const seeded = await seedSample(h.depsFor('admin'), 'SBX', 'admin');
  assert.deepEqual(seeded.reusedVersions, ['4.2']);
  assert.equal(seeded.created.versions['4.2'], own.id);
  assert.equal(seeded.newlyCreated.versions, 2);

  // Simulate the demo: move the dev issue and slip.
  const dev = seeded.created.issues.fix;
  await h.world.as('admin').updateIssue(dev, { fixVersionIds: [seeded.created.versions['4.3']] });
  assert.equal((h.world.property(seeded.openIssueKey!) as { state: string }).state, 'SLIPPED');

  const reset = await resetSample(h.depsFor('admin'), 'SBX', 'admin');
  assert.deepEqual(reset.removed, { issues: 4, versions: 2, promises: 1 });
  assert.ok(h.world.versions.has(own.id), 'the team version is never deleted');
  assert.equal(h.world.versions.get(own.id)!.description, 'Team release');
  assert.ok(h.world.issues.has(ownIssue.id), 'non-sample issues are untouched');
  // Re-seeded fresh: same shape, ACME back on track, new keys.
  assert.equal(reset.newlyCreated.issues, 4);
  assert.notEqual(reset.openIssueKey, seeded.openIssueKey);
  assert.deepEqual(h.world.property(reset.openIssueKey!), { state: 'ON_TRACK', slipDays: 0, count: 1 });
  assert.equal(h.world.issues.size, 5);
  assert.equal(h.world.versions.size, 3);
});

test('seeding on 2027-01-12 (judging window) dates 4.2, 4.2.1, ACME and Globex Jan 26 and 4.3 Mar 2', async () => {
  const h = world('2027-01-12');
  const seeded = await seedSample(h.depsFor('admin'), 'SBX', 'admin');
  const date = (name: string) => h.world.versionByName('SBX', name)?.releaseDate;
  assert.equal(date('4.2'), '2027-01-26');
  assert.equal(date('4.2.1'), '2027-01-26');
  assert.equal(date('4.3'), '2027-03-02');

  const acme = await h.service('admin').panel(seeded.openIssueKey!, 'admin');
  assert.equal(acme.promises[0].record.promisedDate, '2027-01-26');
  assert.equal(acme.promises[0].verdict.state, 'ON_TRACK');
  assert.equal(acme.promises[0].verdict.planDate, '2027-01-26');

  const globexIssue = h.world.issueByKeyOrId(seeded.suggestionIssueKey!)!;
  assert.equal(globexIssue.comments[0].text, 'Told Globex the export fix lands Jan 26, 2027 with release 4.2.');
  const globex = await h.service('admin').panel(seeded.suggestionIssueKey!, 'admin');
  assert.equal(globex.suggestions.length, 1);
  assert.equal(globex.suggestions[0].promisedDate, '2027-01-26');
  assert.equal(globex.suggestions[0].confidence, 'high');
  assert.equal(globex.suggestions[0].version?.name, '4.2');

  // Moving the fix to 4.3 is the +35d slip the walkthrough shows.
  await h.world.as('admin').updateIssue(seeded.created.issues.fix, { fixVersionIds: [seeded.created.versions['4.3']] });
  assert.deepEqual(h.world.property(seeded.openIssueKey!), { state: 'SLIPPED', slipDays: 35, count: 1 });
});

test('a repeat seed on a later day keeps the first seed day: no second promise, same dates', async () => {
  let today = '2027-01-12';
  const h = createHarness({ today: undefined });
  h.world.addProject({ key: 'SBX', name: 'Sandbox' });
  h.world.addViewer('admin', { browse: 'all', admin: ['SBX'] });
  const deps = () => ({ ...h.depsFor('admin'), today: () => today });
  const first = await seedSample(deps(), 'SBX', 'admin');
  today = '2027-01-20';
  const again = await seedSample(deps(), 'SBX', 'admin');
  assert.equal(again.promises, 1);
  assert.deepEqual(again.newlyCreated, { versions: 0, issues: 0, links: 0, comments: 0 });
  assert.equal(h.world.versionByName('SBX', '4.2')?.releaseDate, '2027-01-26');
  // Reset starts the clock again from the reset day.
  const reset = await resetSample(deps(), 'SBX', 'admin');
  assert.equal(h.world.versionByName('SBX', '4.2')?.releaseDate, '2027-02-03');
  assert.equal(h.world.versionByName('SBX', '4.3')?.releaseDate, '2027-03-10');
  assert.equal(reset.promises, 1);
  assert.notEqual(reset.openIssueKey, first.openIssueKey);
});

test('non-admins cannot seed or reset (checked as the user), and nothing is created', async () => {
  const h = world();
  const before = counts(h);
  const res = await handlers.seedSample({}, { accountId: 'member', extension: { project: { key: 'SBX' } } }, h.depsFor('member'));
  assert.equal(res.ok, false);
  assert.equal(res.ok ? '' : res.error.code, 'NOT_PROJECT_ADMIN');
  const reset = await handlers.resetSample({}, { accountId: 'member', extension: { project: { key: 'SBX' } } }, h.depsFor('member'));
  assert.equal(reset.ok ? '' : reset.error.code, 'NOT_PROJECT_ADMIN');
  assert.deepEqual(counts(h), before);

  const ok = await handlers.seedSample({}, { accountId: 'admin', extension: { project: { key: 'SBX' } } }, h.depsFor('admin'));
  assert.equal(ok.ok, true);
  const ledger = await handlers.getLedger({}, { accountId: 'admin', extension: { project: { key: 'SBX' } } }, h.depsFor('admin'));
  assert.ok(ledger.ok);
  assert.deepEqual((ledger.data as { sample: unknown }).sample, { present: true, canManage: true });
  const memberLedger = await handlers.getLedger({}, { accountId: 'member', extension: { project: { key: 'SBX' } } }, h.depsFor('member'));
  assert.ok(memberLedger.ok);
  assert.deepEqual((memberLedger.data as { sample: unknown }).sample, { present: true, canManage: false });
});
