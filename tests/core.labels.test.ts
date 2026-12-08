import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatDay, formatDayLong, formatSlip, stateLabel } from '../src/core/labels';
import { partitionByVisibility } from '../src/core/visibility';
import { SAMPLE, SAMPLE_PREFIX } from '../src/core/sample';
import { suggestPromises } from '../src/core/parser';
import type { VersionInfo } from '../src/core/types';

test('formatDay / formatDayLong', () => {
  assert.equal(formatDay('2026-12-15'), 'Dec 15');
  assert.equal(formatDay('2027-01-05'), 'Jan 5');
  assert.equal(formatDayLong('2026-12-15'), 'Dec 15, 2026');
  assert.equal(formatDay('garbage'), 'garbage');
});

test('formatSlip signs the number of days', () => {
  assert.equal(formatSlip(35), '+35d');
  assert.equal(formatSlip(0), '0d');
  assert.equal(formatSlip(-3), '-3d');
});

test('stateLabel', () => {
  assert.equal(stateLabel('ON_TRACK'), 'On track');
  assert.equal(stateLabel('SLIPPED'), 'Slipped');
  assert.equal(stateLabel('UNSCHEDULED'), 'Unscheduled');
  assert.equal(stateLabel('UNKNOWN'), 'Unknown');
  assert.equal(stateLabel('KEPT'), 'Kept');
});

test('partitionByVisibility fails closed and accepts record / row shapes', () => {
  const items = [
    { customerIssueKey: 'CUS-1' },
    { promise: { customerIssueKey: 'CUS-2' } },
    { record: { customerIssueKey: 'SECRET-1' } },
    { customerIssueKey: 'BOOM-1' },
  ];
  const { visible, restrictedCount } = partitionByVisibility(items, (key) => {
    if (key.startsWith('BOOM')) throw new Error('permission check failed');
    return key.startsWith('CUS');
  });
  assert.equal(visible.length, 2);
  assert.equal(restrictedCount, 2);
});

test('sample fixture matches the contract and its comments parse to the promised dates', () => {
  assert.equal(SAMPLE.prefix, '[Kept sample]');
  assert.deepEqual(
    SAMPLE.versions.map((v) => [v.name, v.releaseDate]),
    [['4.2', '2026-12-15'], ['4.2.1', '2026-12-15'], ['4.3', '2027-01-19']],
  );
  for (const issue of [...SAMPLE.customers, ...SAMPLE.devIssues]) assert.ok(issue.summary.startsWith(SAMPLE_PREFIX));
  const catalog: VersionInfo[] = SAMPLE.versions.map((v) => ({ id: v.ref, name: v.name, releaseDate: v.releaseDate, released: false }));
  for (const c of SAMPLE.customers) {
    const [s] = suggestPromises([{ id: c.ref, kind: 'comment', createdDate: '2026-12-01', text: c.comment }], catalog);
    assert.equal(s.promisedDate, c.promisedDate);
    assert.equal(s.version?.id, c.versionRef);
    assert.equal(s.confidence, 'high');
  }
  assert.deepEqual(SAMPLE.devIssues.find((d) => d.ref === 'distractor')?.relatesTo, []);
});
