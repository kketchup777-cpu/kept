/**
 * The judge story end to end through Jira-shaped events, plus the two K1 failure modes:
 * a lost event (recompute-on-read repairs it) and property drift (the sweep repairs it).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { runJudgeStory, setupJudgeWorld, JUDGE } from '../fixtures/judge-story';
import { JQL } from '../src/forge/service';

test('judge story: same-date move is silent, slip is 35, recovery clears JQL, in-place date edit slips 7', async () => {
  const { steps, keys, harness } = await runJudgeStory();
  const byName = (prefix: string) => steps.find((s) => s.step.startsWith(prefix))!;

  const confirm = byName('confirm Globex');
  assert.deepEqual(confirm.acme, { state: 'ON_TRACK', slipDays: 0 });
  assert.deepEqual(confirm.globex, { state: 'ON_TRACK', slipDays: 0 });

  const same = byName('move dev 4.2 → 4.2.1');
  assert.deepEqual(same.acme, { state: 'ON_TRACK', slipDays: 0 });
  assert.deepEqual(same.globex, { state: 'ON_TRACK', slipDays: 0 });
  assert.equal(same.alerts, 0, 'a same-date move must not alert');
  assert.equal(same.entries, 2, 'the same-date move is still recorded in history (silently)');
  assert.deepEqual(same.jqlSlipped, []);

  const slip = byName('move dev 4.2.1 → 4.3');
  assert.deepEqual(slip.acme, { state: 'SLIPPED', slipDays: 35 });
  assert.deepEqual(slip.globex, { state: 'SLIPPED', slipDays: 35 });
  assert.equal(slip.alerts, 2);
  assert.deepEqual(slip.jqlSlipped, [keys.acme, keys.globex], 'indexed JQL returns exactly both customer keys');

  const back = byName('move dev 4.3 → 4.2');
  assert.deepEqual(back.acme, { state: 'ON_TRACK', slipDays: 0 });
  assert.deepEqual(back.globex, { state: 'ON_TRACK', slipDays: 0 });
  assert.equal(back.alerts, 0);
  assert.deepEqual(back.jqlSlipped, []);

  const shifted = byName('version 4.2 date +7');
  assert.deepEqual(shifted.acme, { state: 'SLIPPED', slipDays: 7 });
  assert.deepEqual(shifted.globex, { state: 'SLIPPED', slipDays: 7 });

  // Events were the only path: 3 issue events + 1 version event, no handler errors.
  assert.equal(harness.world.emitted.filter((e) => e.eventType === 'avi:jira:updated:issue').length, 3);
  assert.equal(harness.world.emitted.filter((e) => e.eventType === 'avi:jira:updated:version').length, 1);
  assert.deepEqual(harness.world.eventErrors, []);

  // The transition text comes from Jira's two changelog items, the dates from a live re-read.
  const acmeId = harness.world.issueByKeyOrId(keys.acme)!.id;
  const [promiseId] = await harness.store.idsByCustomer(acmeId);
  const history = await harness.store.getHistory(promiseId);
  const slipEntry = history.find((e) => e.kind === 'SLIPPED' && e.source === 'issue-event')!;
  assert.equal(slipEntry.transition, '4.2.1 → 4.3');
  assert.deepEqual(slipEntry.to, { versionName: '4.3', planDate: '2027-01-26' }); // seeded 2026-12-08: promise Dec 22, 4.3 = +35d
  const sameEntry = history.find((e) => e.kind === 'SAME_DATE_MOVE')!;
  assert.equal(sameEntry.alert, false);
  assert.equal(sameEntry.transition, '4.2 → 4.2.1');
  const versionEntry = history[history.length - 1];
  assert.equal(versionEntry.source, 'version-event');
  assert.equal(versionEntry.transition, '4.2 Dec 22 → Dec 29');
});

test('fake Jira emits TWO fixVersions changelog items per move (addition + removal)', async () => {
  const { harness, keys, versionIds } = await setupJudgeWorld();
  await harness.world.as(JUDGE).updateIssue(keys.dev, { fixVersionIds: [versionIds['4.3']] });
  const event = harness.world.emitted.at(-1)!;
  assert.equal(event.eventType, 'avi:jira:updated:issue');
  if (event.eventType !== 'avi:jira:updated:issue') return;
  const items = event.changelog.items.filter((i) => i.fieldId === 'fixVersions');
  assert.equal(items.length, 2);
  assert.deepEqual(
    items.map((i) => [i.from, i.fromString, i.to, i.toString]),
    [
      [null, null, versionIds['4.3'], '4.3'],
      [versionIds['4.2'], '4.2', null, null],
    ],
  );
});

test('first event dropped: property stays stale, panel read recomputes live and reconciles (reconciled:true)', async () => {
  const { harness, keys, versionIds } = await setupJudgeWorld();
  harness.world.dropNextEvents(1);
  await harness.world.as(JUDGE).updateIssue(keys.dev, { fixVersionIds: [versionIds['4.3']] });
  assert.equal(harness.world.dropped.length, 1);
  // The event never arrived, so the indexed value still says ON_TRACK…
  assert.deepEqual(harness.world.property(keys.acme), { state: 'ON_TRACK', slipDays: 0, count: 1 });

  // …but the panel never trusts it: it re-reads the dev issue and version and repairs the index.
  const panel = await harness.service(JUDGE).panel(keys.acme, JUDGE);
  assert.equal(panel.promises[0].verdict.state, 'SLIPPED');
  assert.equal(panel.promises[0].verdict.slipDays, 35);
  assert.equal(panel.reconciled, true);
  assert.deepEqual(harness.world.property(keys.acme), { state: 'SLIPPED', slipDays: 35, count: 1 });
  const hits = await harness.world.asApp().searchJql(JQL.slipped);
  assert.ok(hits.status === 'ok' && hits.data.some((i) => i.key === keys.acme));

  // A second read finds nothing to repair.
  const again = await harness.service(JUDGE).panel(keys.acme, JUDGE);
  assert.equal(again.reconciled, false);
  // The missed transition is still in history, attributed to the read that caught it.
  assert.ok(panel.promises[0].history.some((e) => e.kind === 'SLIPPED' && e.source === 'read' && e.alert));
});

test('missing property is never ON_TRACK: a deleted property is restored by the next read', async () => {
  const { harness, keys } = await setupJudgeWorld();
  await harness.world.asApp().deleteIssueProperty(keys.acme, 'kept');
  assert.equal(harness.world.property(keys.acme), undefined);
  const panel = await harness.service(JUDGE).panel(keys.acme, JUDGE);
  assert.equal(panel.reconciled, true);
  assert.deepEqual(harness.world.property(keys.acme), { state: 'ON_TRACK', slipDays: 0, count: 1 });
});

test('hourly sweep repairs drift left by lost events, in cursor batches', async () => {
  const { harness, keys, versionIds } = await setupJudgeWorld();
  harness.world.dropNextEvents(1);
  await harness.world.as(JUDGE).updateIssue(keys.dev, { fixVersionIds: [versionIds['4.3']] });
  await harness.world.asApp().setIssueProperty(keys.globex, 'kept', { state: 'ON_TRACK', slipDays: 0, count: 1 });

  const result = await harness.service('sweeper').sweep();
  assert.equal(result.done, true);
  assert.ok(result.processed >= 1);
  assert.ok(result.repaired >= 1);
  assert.deepEqual(harness.world.property(keys.acme), { state: 'SLIPPED', slipDays: 35, count: 1 });
  // Globex has no promise yet, so the sweep does not touch it (it only walks recorded promises).
  assert.deepEqual(harness.world.property(keys.globex), { state: 'ON_TRACK', slipDays: 0, count: 1 });

  const second = await harness.service('sweeper').sweep();
  assert.equal(second.repaired, 0, 'a second sweep has nothing left to repair');
});

test('sweep walks every promise in batches of 100 using the stored cursor', async () => {
  const { harness, keys } = await setupJudgeWorld();
  // 150 extra customer issues, each with one promise on the dev issue.
  const svc = harness.service(JUDGE);
  for (let i = 0; i < 150; i += 1) {
    const issue = harness.world.addIssue({ projectKey: 'KPT', summary: `Customer ${i}` });
    await svc.recordPromise(issue.key, JUDGE, { promisedDate: '2026-12-31', devIssueKey: keys.dev, quoteExcerpt: '' });
  }
  const first = await harness.service('sweeper').sweep();
  assert.equal(first.processed, 100);
  assert.equal(first.done, false);
  const second = await harness.service('sweeper').sweep();
  assert.equal(second.processed, 51);
  assert.equal(second.done, true);
});

test('issue events for issues without dependents, or without a fixVersions change, exit fast', async () => {
  const { harness, keys } = await setupJudgeWorld();
  const before = harness.world.calls.get('getIssue') ?? 0;
  await harness.world.as(JUDGE).updateIssue(keys.distractor, { fixVersionIds: [] });
  await harness.world.as(JUDGE).updateIssue(keys.dev, { summary: 'Renamed dev issue' });
  const results = harness.handled.slice(-2).map((h) => (h.result as { reason?: string }).reason);
  assert.deepEqual(results, ['no-dependents', 'no-fix-version-change']);
  assert.equal(harness.world.calls.get('getIssue') ?? 0, before, 'no Jira reads on the fast path');
});

test('version events identify the version only by version.id (never a top-level id)', async () => {
  const { harness } = await setupJudgeWorld();
  const svc = harness.service('x');
  assert.deepEqual(await svc.onVersionEvent({ id: '10000' } as never), { handled: false, reason: 'ambiguous-version' });
  assert.deepEqual(await svc.onVersionEvent({ version: { id: '1' }, versionId: '2' }), { handled: false, reason: 'ambiguous-version' });
});
