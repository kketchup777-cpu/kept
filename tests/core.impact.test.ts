import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyScenario, dependents, simulate } from '../src/core/impact';
import type { LivePlan } from '../src/core/impact';
import type { PromiseRecord, VersionInfo } from '../src/core/types';

const P = 'proj-1';
const V: Record<string, VersionInfo> = {
  v41: { id: 'v41', name: '4.1', releaseDate: '2026-11-20', released: true, releasedDate: '2026-11-20', projectId: P },
  v42: { id: 'v42', name: '4.2', releaseDate: '2026-12-15', released: false, projectId: P },
  v421: { id: 'v421', name: '4.2.1', releaseDate: '2026-12-15', released: false, projectId: P },
  v43: { id: 'v43', name: '4.3', releaseDate: '2027-01-19', released: false, projectId: P },
  v44: { id: 'v44', name: '4.4', releaseDate: '2027-02-20', released: false, projectId: P },
  other: { id: 'other', name: '9.9', releaseDate: '2027-03-01', released: false, projectId: 'proj-2' },
};

function plan(): LivePlan {
  return {
    versions: structuredClone(V),
    devIssues: {
      d1: { status: 'ok', key: 'DEV-1', id: 'd1', summary: 'Fix SAML session refresh loop', fixVersions: [structuredClone(V.v42)] },
      d2: { status: 'ok', key: 'DEV-2', id: 'd2', summary: 'Upgrade structured logging library', fixVersions: [structuredClone(V.v43)] },
      d3: { status: 'ok', key: 'DEV-3', id: 'd3', summary: 'Late fix', fixVersions: [structuredClone(V.v43)] },
      d4: { status: 'denied' },
    },
  };
}

function promise(id: string, customerLabel: string, devIssueId: string, promisedDate = '2026-12-15'): PromiseRecord {
  return {
    id,
    customerIssueKey: `CUS-${id}`,
    customerIssueId: `1${id}`,
    customerLabel,
    promisedDate,
    quoteExcerpt: '',
    devIssueKey: devIssueId.toUpperCase(),
    devIssueId,
    boundVersionId: null,
    boundVersionName: null,
    createdBy: 'acc',
    createdAt: '2026-12-01T00:00:00.000Z',
  };
}

const PROMISES: PromiseRecord[] = [
  promise('1', 'ACME', 'd1'),
  promise('2', 'Globex', 'd1'),
  promise('3', 'Initech', 'd2', '2027-01-31'), // distractor dev issue, on track
  promise('4', 'Umbrella', 'd3', '2026-12-20'), // already slipped 30 days on 4.3
  promise('5', 'Hooli', 'd4'), // dev issue not readable
];

test('moveIssue DEV-1 → 4.3: two promises newly slip +35, safest alternative is 4.2.1', () => {
  const r = simulate(PROMISES, plan(), { kind: 'moveIssue', devIssueId: 'd1', toVersionId: 'v43' });
  assert.equal(r.scenarioLabel, 'Move DEV-1 to 4.3 (Jan 19)');
  assert.equal(r.affected.length, 2);
  assert.equal(r.newlySlipped.length, 2);
  for (const row of r.newlySlipped) {
    assert.equal(row.after.slipDays, 35);
    assert.equal(row.deltaDays, 35);
    assert.equal(row.change.kind, 'SLIPPED');
    assert.equal(row.change.alert, true);
  }
  assert.deepEqual(r.customers, ['ACME', 'Globex']);
  assert.equal(r.maxSlipDays, 35);
  assert.deepEqual(r.worsened, []);
  assert.deepEqual(r.recovered, []);
  assert.ok(!r.affected.some((row) => row.promise.customerLabel === 'Initech'), 'distractor untouched');
  assert.equal(r.safestAlternative?.version.name, '4.2.1', 'latest dated version keeping all, never the current 4.2');
  assert.equal(r.safestAlternative?.keepsAll, true);
  assert.equal(r.safestAlternative?.totalSlipDays, 0);
});

test('shiftVersion 4.2 by +14 → both promises slip +14', () => {
  const r = simulate(PROMISES, plan(), { kind: 'shiftVersion', versionId: 'v42', days: 14 });
  assert.equal(r.scenarioLabel, 'Push 4.2 by +14d (Dec 15 → Dec 29)');
  assert.equal(r.newlySlipped.length, 2);
  assert.deepEqual(r.newlySlipped.map((row) => [row.promise.customerLabel, row.after.slipDays, row.deltaDays]), [
    ['ACME', 14, 14],
    ['Globex', 14, 14],
  ]);
  assert.equal(r.maxSlipDays, 14);
  assert.equal(r.safestAlternative, null, 'only computed for moveIssue');
  assert.ok(!r.customers.includes('Initech'));
});

test('shiftVersion on a version nobody depends on → 0 affected', () => {
  const r = simulate(PROMISES, plan(), { kind: 'shiftVersion', versionId: 'v44', days: 30 });
  assert.equal(r.affected.length, 0);
  assert.deepEqual(r.customers, []);
  assert.equal(r.maxSlipDays, 0);
  assert.equal(r.scenarioLabel, 'Push 4.4 by +30d (Feb 20 → Mar 22)');
});

test('same-date move (4.2 → 4.2.1) slips nobody', () => {
  const r = simulate(PROMISES, plan(), { kind: 'moveIssue', devIssueId: 'd1', toVersionId: 'v421' });
  assert.equal(r.newlySlipped.length, 0);
  assert.equal(r.worsened.length, 0);
  assert.equal(r.unchanged.length, 2);
  assert.ok(r.unchanged.every((row) => row.change.kind === 'SAME_DATE_MOVE' && !row.change.alert));
});

test('recovering scenarios are listed in recovered', () => {
  const move = simulate(PROMISES, plan(), { kind: 'moveIssue', devIssueId: 'd3', toVersionId: 'v42' });
  assert.deepEqual(move.recovered.map((row) => [row.promise.customerLabel, row.before.slipDays, row.after.slipDays, row.deltaDays]), [
    ['Umbrella', 30, 0, -30],
  ]);
  const pullIn = simulate(PROMISES, plan(), { kind: 'setVersionDate', versionId: 'v43', releaseDate: '2026-12-18' });
  assert.equal(pullIn.scenarioLabel, 'Set 4.3 to Dec 18 (Jan 19 → Dec 18)');
  assert.deepEqual(pullIn.recovered.map((row) => row.promise.customerLabel), ['Umbrella']);
  assert.deepEqual(pullIn.unchanged.map((row) => [row.promise.customerLabel, row.change.kind]), [['Initech', 'EARLIER']]);
});

test('worsened: an already-slipped promise slipping further, and losing the date', () => {
  const r = simulate(PROMISES, plan(), { kind: 'shiftVersion', versionId: 'v43', days: 7 });
  assert.deepEqual(r.worsened.map((row) => [row.promise.customerLabel, row.change.kind, row.after.slipDays]), [['Umbrella', 'SLIP_WORSENED', 37]]);
  assert.deepEqual(r.unchanged.map((row) => row.promise.customerLabel), ['Initech']);
  const p = plan();
  p.versions.v50 = { id: 'v50', name: '5.0', releaseDate: null, released: false, projectId: P };
  const undated = simulate(PROMISES, p, { kind: 'moveIssue', devIssueId: 'd1', toVersionId: 'v50' });
  assert.deepEqual(undated.worsened.map((row) => row.change.kind), ['UNSCHEDULED', 'UNSCHEDULED']);
  assert.equal(undated.scenarioLabel, 'Move DEV-1 to 5.0 (no date)');
});

test('safestAlternative falls back to the least total slip when nothing keeps every promise', () => {
  const tight = [promise('9', 'Stark', 'd3', '2026-12-10')];
  const r = simulate(tight, plan(), { kind: 'moveIssue', devIssueId: 'd3', toVersionId: 'v44' });
  assert.equal(r.safestAlternative?.keepsAll, false);
  assert.equal(r.safestAlternative?.totalSlipDays, 5);
  assert.equal(r.safestAlternative?.version.name, '4.2');
  assert.equal(simulate([], plan(), { kind: 'moveIssue', devIssueId: 'd1', toVersionId: 'v43' }).safestAlternative, null);
  const denied = simulate(PROMISES, plan(), { kind: 'moveIssue', devIssueId: 'd4', toVersionId: 'v43' });
  assert.equal(denied.safestAlternative, null);
  assert.equal(denied.affected[0].after.state, 'UNKNOWN');
});

test('applyScenario returns a copy and never mutates its input', () => {
  const p = plan();
  const snapshot = structuredClone(p);
  const moved = applyScenario(p, { kind: 'moveIssue', devIssueId: 'd1', toVersionId: 'v43' });
  const shifted = applyScenario(p, { kind: 'shiftVersion', versionId: 'v42', days: 14 });
  const set = applyScenario(p, { kind: 'setVersionDate', versionId: 'v43', releaseDate: '2027-02-01' });
  assert.deepEqual(p, snapshot);
  const d1 = moved.devIssues.d1;
  assert.ok(d1.status === 'ok' && d1.fixVersions.length === 1 && d1.fixVersions[0].id === 'v43');
  assert.equal(shifted.versions.v42.releaseDate, '2026-12-29');
  const s1 = shifted.devIssues.d1;
  assert.ok(s1.status === 'ok' && s1.fixVersions[0].releaseDate === '2026-12-29', 'fix versions follow the version change');
  assert.equal(set.versions.v43.releaseDate, '2027-02-01');
  assert.notEqual(moved.versions, p.versions);
  assert.deepEqual(applyScenario(p, { kind: 'shiftVersion', versionId: 'nope', days: 3 }), snapshot);
});

test('dependents() by devIssueId and by versionId', () => {
  const p = plan();
  assert.deepEqual(dependents(PROMISES, p, { devIssueId: 'd1' }).map((x) => x.id), ['1', '2']);
  assert.deepEqual(dependents(PROMISES, p, { versionId: 'v43' }).map((x) => x.id), ['3', '4']);
  assert.deepEqual(dependents(PROMISES, p, { versionId: 'v42' }).map((x) => x.id), ['1', '2']);
  assert.deepEqual(dependents(PROMISES, p, { versionId: 'v44' }), []);
  assert.deepEqual(dependents(PROMISES, p, { devIssueId: 'd2', versionId: 'v43' }).map((x) => x.id), ['3']);
  assert.deepEqual(dependents(PROMISES, p, { versionId: 'v42', devIssueId: 'd4' }), [], 'unreadable dev issues expose no version');
  assert.deepEqual(dependents(PROMISES, p, {}), []);
});
