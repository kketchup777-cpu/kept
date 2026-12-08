import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays,
  aggregateProperty,
  classifyChange,
  computeVerdict,
  daysBetween,
  isIsoDate,
  planVersion,
  worstState,
} from '../src/core/state';
import type { DevView, PromiseRecord, Verdict, VersionInfo } from '../src/core/types';

const V42: VersionInfo = { id: 'v42', name: '4.2', releaseDate: '2026-12-15', released: false };
const V421: VersionInfo = { id: 'v421', name: '4.2.1', releaseDate: '2026-12-15', released: false };
const V43: VersionInfo = { id: 'v43', name: '4.3', releaseDate: '2027-01-19', released: false };
const UNDATED: VersionInfo = { id: 'v5', name: '5.0', releaseDate: null, released: false };

function promise(over: Partial<PromiseRecord> = {}): PromiseRecord {
  return {
    id: 'p1',
    customerIssueKey: 'CUS-1',
    customerIssueId: '10001',
    customerLabel: 'ACME',
    promisedDate: '2026-12-15',
    quoteExcerpt: "we'll ship in 4.2, by December 15",
    devIssueKey: 'DEV-1',
    devIssueId: '20001',
    boundVersionId: 'v42',
    boundVersionName: '4.2',
    createdBy: 'acc-1',
    createdAt: '2026-12-01T10:00:00.000Z',
    ...over,
  };
}

function dev(fixVersions: VersionInfo[]): DevView {
  return { status: 'ok', key: 'DEV-1', id: '20001', summary: 'Fix SAML loop', fixVersions };
}

test('daysBetween is exact across month, year and leap boundaries', () => {
  assert.equal(daysBetween('2026-12-15', '2027-01-19'), 35);
  assert.equal(daysBetween('2026-01-31', '2026-02-01'), 1);
  assert.equal(daysBetween('2026-12-31', '2027-01-01'), 1);
  assert.equal(daysBetween('2028-02-28', '2028-03-01'), 2);
  assert.equal(daysBetween('2027-02-28', '2027-03-01'), 1);
  assert.equal(daysBetween('2027-01-19', '2026-12-15'), -35);
  assert.equal(addDays('2026-12-15', 14), '2026-12-29');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(addDays('2027-01-05', -10), '2026-12-26');
});

test('isIsoDate accepts only real calendar days', () => {
  assert.equal(isIsoDate('2028-02-29'), true);
  assert.equal(isIsoDate('2027-02-29'), false);
  assert.equal(isIsoDate('2026-13-01'), false);
  assert.equal(isIsoDate('2026-12-15T00:00:00Z'), false);
  assert.equal(isIsoDate(null), false);
  assert.throws(() => daysBetween('nope', '2026-12-15'), RangeError);
});

test('ON_TRACK when the plan date is on or before the promise, slip 0', () => {
  const same = computeVerdict(promise(), dev([V42]));
  assert.equal(same.state, 'ON_TRACK');
  assert.equal(same.slipDays, 0);
  assert.equal(same.reason, 'ON_OR_BEFORE');
  assert.equal(same.planDate, '2026-12-15');
  assert.equal(same.renamedFromBound, false);
  const early = computeVerdict(promise({ promisedDate: '2026-12-20' }), dev([V42]));
  assert.equal(early.state, 'ON_TRACK');
  assert.equal(early.slipDays, 0);
});

test('SLIPPED with exact integer slipDays: Dec 15 promised vs Jan 19 plan = 35', () => {
  const v = computeVerdict(promise(), dev([V43]));
  assert.equal(v.state, 'SLIPPED');
  assert.equal(v.slipDays, 35);
  assert.equal(v.reason, 'AFTER');
  assert.equal(v.planVersionName, '4.3');
});

test('SLIPPED across a leap day: 2028-02-28 → 2028-03-01 = 2', () => {
  const v = computeVerdict(
    promise({ promisedDate: '2028-02-28' }),
    dev([{ id: 'x', name: '9.0', releaseDate: '2028-03-01', released: false }]),
  );
  assert.equal(v.state, 'SLIPPED');
  assert.equal(v.slipDays, 2);
});

test('UNSCHEDULED when the dev issue has no fix version (never green)', () => {
  const v = computeVerdict(promise(), dev([]));
  assert.equal(v.state, 'UNSCHEDULED');
  assert.equal(v.reason, 'NO_FIX_VERSION');
  assert.equal(v.planDate, null);
  assert.equal(v.slipDays, 0);
});

test('UNSCHEDULED when the plan version has no release date (never green)', () => {
  const v = computeVerdict(promise(), dev([UNDATED]));
  assert.equal(v.state, 'UNSCHEDULED');
  assert.equal(v.reason, 'NO_RELEASE_DATE');
  assert.equal(v.planVersionName, '5.0');
  assert.equal(v.planDate, null);
  const malformed = computeVerdict(promise(), dev([{ ...V42, releaseDate: '15/12/2026' }]));
  assert.equal(malformed.state, 'UNSCHEDULED');
});

test('UNKNOWN for denied / missing / error dev issues, leaking nothing', () => {
  const cases: Array<[DevView, Verdict['reason']]> = [
    [{ status: 'denied' }, 'DEV_DENIED'],
    [{ status: 'missing' }, 'DEV_MISSING'],
    [{ status: 'error' }, 'DEV_ERROR'],
  ];
  for (const [view, reason] of cases) {
    const v = computeVerdict(promise(), view);
    assert.equal(v.state, 'UNKNOWN');
    assert.equal(v.reason, reason);
    assert.equal(v.slipDays, 0);
    assert.equal(v.planDate, null);
    assert.equal(v.planVersionId, null);
    assert.equal(v.planVersionName, null);
    assert.ok(!JSON.stringify(v).includes('4.2'), 'no version name leaked');
  }
});

test('KEPT when released on/before the promise, via releasedDate or releaseDate', () => {
  const viaReleasedDate = computeVerdict(promise(), dev([{ ...V43, released: true, releasedDate: '2026-12-14' }]));
  assert.equal(viaReleasedDate.state, 'KEPT');
  assert.equal(viaReleasedDate.reason, 'RELEASED_IN_TIME');
  assert.equal(viaReleasedDate.planDate, '2026-12-14');
  const viaReleaseDate = computeVerdict(promise(), dev([{ ...V42, released: true }]));
  assert.equal(viaReleaseDate.state, 'KEPT');
  assert.equal(viaReleaseDate.slipDays, 0);
});

test('released late → SLIPPED / RELEASED_LATE with slipDays', () => {
  const v = computeVerdict(promise(), dev([{ ...V42, released: true, releasedDate: '2026-12-22' }]));
  assert.equal(v.state, 'SLIPPED');
  assert.equal(v.reason, 'RELEASED_LATE');
  assert.equal(v.slipDays, 7);
});

test('earliest dated fix version wins when there are several', () => {
  assert.equal(planVersion([V43, UNDATED, V42])?.id, 'v42');
  assert.equal(planVersion([V42, V421])?.id, 'v42', 'tie keeps Jira order');
  assert.equal(planVersion([UNDATED])?.id, 'v5');
  assert.equal(planVersion([]), null);
  const v = computeVerdict(promise(), dev([V43, V42]));
  assert.equal(v.state, 'ON_TRACK');
  assert.equal(v.planVersionName, '4.2');
});

test('renamedFromBound when a different version keeps the promise', () => {
  const v = computeVerdict(promise(), dev([V421]));
  assert.equal(v.state, 'ON_TRACK');
  assert.equal(v.renamedFromBound, true);
  assert.equal(computeVerdict(promise(), dev([V43])).renamedFromBound, false, 'not when slipped');
  assert.equal(computeVerdict(promise({ boundVersionId: null }), dev([V421])).renamedFromBound, false);
});

test('corrupt promisedDate is UNKNOWN, never green', () => {
  const v = computeVerdict(promise({ promisedDate: 'soon' }), dev([V42]));
  assert.equal(v.state, 'UNKNOWN');
});

test('judge scenario sequence: only real slips alert', () => {
  const p = promise();
  let prev: Verdict | null = null;
  let alerts = 0;
  const log: string[] = [];
  const step = (fix: VersionInfo[], expectKind: string, expectAlert: boolean, expectSlip: number) => {
    const next = computeVerdict(p, dev(fix));
    const change = classifyChange(prev, next);
    assert.equal(change.kind, expectKind, `step ${log.length + 1}`);
    assert.equal(change.alert, expectAlert, `step ${log.length + 1} alert`);
    assert.equal(next.slipDays, expectSlip, `step ${log.length + 1} slip`);
    if (change.alert) alerts++;
    log.push(change.kind);
    prev = next;
    return { next, change };
  };

  step([V42], 'FIRST', false, 0); // bound to 4.2 (Dec 15)
  const rename = step([V421], 'SAME_DATE_MOVE', false, 0); // 4.2 → 4.2.1, same date
  assert.equal(rename.next.renamedFromBound, true);
  assert.equal(rename.change.deltaDays, 0);
  assert.equal(alerts, 0, 'a same-date move is silent');
  const slip = step([V43], 'SLIPPED', true, 35); // → 4.3 (Jan 19)
  assert.equal(slip.change.deltaDays, 35);
  step([V42], 'RECOVERED', false, 0); // back to 4.2
  step([{ ...V42, releaseDate: '2026-12-22' }], 'SLIPPED', true, 7); // 4.2 date +7 in place
  step([{ ...V42, releaseDate: '2026-12-29' }], 'SLIP_WORSENED', true, 14); // +7 more
  step([{ ...V42, releaseDate: '2026-12-29' }], 'NO_CHANGE', false, 14); // re-read, nothing moved
  step([{ ...V42, releaseDate: '2026-12-20' }], 'SLIP_REDUCED', false, 5);
  step([{ ...V42, releaseDate: '2026-12-10' }], 'RECOVERED', false, 0);
  const earlier = step([{ ...V42, releaseDate: '2026-12-08' }], 'EARLIER', false, 0); // earlier move
  assert.equal(earlier.change.deltaDays, -2);
  step([], 'UNSCHEDULED', true, 0); // ON_TRACK → UNSCHEDULED (fix version removed)
  step([UNDATED], 'NO_CHANGE', false, 0); // still undated
  step([V42], 'RECOVERED', false, 0);
  const lost = computeVerdict(p, { status: 'denied' });
  assert.deepEqual(classifyChange(prev, lost), { kind: 'UNKNOWN', alert: false, deltaDays: 0 });

  assert.equal(alerts, 4, `alerts over ${log.join(' → ')}`);
});

test('UNSCHEDULED alerts only when coming from a dated state', () => {
  const unscheduled = computeVerdict(promise(), dev([]));
  const unknown = computeVerdict(promise(), { status: 'missing' });
  assert.equal(classifyChange(unknown, unscheduled).alert, false);
  const slipped = computeVerdict(promise(), dev([V43]));
  assert.deepEqual(classifyChange(slipped, unscheduled), { kind: 'UNSCHEDULED', alert: true, deltaDays: 0 });
});

/** Deterministic LCG (Numerical Recipes constants) so the property test never depends on Math.random. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

test('property: 500 seeded date pairs keep the verdict invariants', () => {
  const rand = lcg(20261215);
  const base = '2026-01-01';
  for (let i = 0; i < 500; i++) {
    const promised = addDays(base, Math.floor(rand() * 900));
    const plan = addDays(base, Math.floor(rand() * 900));
    const p = promise({ promisedDate: promised });
    const v = computeVerdict(p, dev([{ id: 'x', name: 'X', releaseDate: plan, released: false }]));
    assert.ok(v.slipDays >= 0, `slip >= 0 (${promised} vs ${plan})`);
    assert.equal(v.state === 'ON_TRACK', plan <= promised, `ON_TRACK iff plan <= promised (${promised} vs ${plan})`);
    if (v.state === 'SLIPPED') assert.equal(v.slipDays, daysBetween(promised, plan));
    else assert.equal(v.slipDays, 0);

    const undated = computeVerdict(p, dev(rand() < 0.5 ? [] : [UNDATED]));
    assert.equal(undated.planDate, null);
    assert.notEqual(undated.state, 'ON_TRACK', 'never ON_TRACK without a plan date');
  }
});

test('worstState priority and empty → null', () => {
  const v = (state: Verdict['state'], slipDays = 0): Verdict => ({
    state,
    slipDays,
    promisedDate: '2026-12-15',
    planDate: null,
    planVersionId: null,
    planVersionName: null,
    reason: 'ON_OR_BEFORE',
    renamedFromBound: false,
  });
  assert.equal(worstState([]), null);
  assert.equal(worstState([v('KEPT'), v('ON_TRACK')]), 'ON_TRACK');
  assert.equal(worstState([v('ON_TRACK'), v('UNSCHEDULED'), v('KEPT')]), 'UNSCHEDULED');
  assert.equal(worstState([v('UNSCHEDULED'), v('UNKNOWN')]), 'UNKNOWN');
  assert.equal(worstState([v('UNKNOWN'), v('SLIPPED', 3), v('KEPT')]), 'SLIPPED');
  assert.equal(worstState([v('KEPT')]), 'KEPT');

  assert.equal(aggregateProperty([]), null, 'empty → delete the property');
  assert.deepEqual(aggregateProperty([v('ON_TRACK'), v('SLIPPED', 35), v('SLIPPED', 7)]), { state: 'SLIPPED', slipDays: 35, count: 3 });
  assert.deepEqual(aggregateProperty([v('UNKNOWN')]), { state: 'UNKNOWN', slipDays: 0, count: 1 });
});
