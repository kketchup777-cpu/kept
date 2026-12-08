/**
 * Sample seeder: admin-only, idempotent, reuses a team's own version by name, and reset removes
 * only what the app created.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createHarness } from '../fixtures/demo-world';
import { handlers } from '../src/forge/resolvers';
import { resetSample, seedSample } from '../src/forge/sample';
import { SAMPLE } from '../src/core/sample';

function world() {
  const h = createHarness();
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
  assert.equal(acmePanel.promises[0].record.promisedDate, '2026-12-15');
  const globexPanel = await h.service('admin').panel(first.suggestionIssueKey!, 'admin');
  assert.equal(globexPanel.promises.length, 0);
  assert.equal(globexPanel.suggestions[0].promisedDate, '2026-12-15');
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
