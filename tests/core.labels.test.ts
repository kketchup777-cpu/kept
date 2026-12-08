import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatDay, formatDayLong, formatSlip, stateLabel } from '../src/core/labels';
import { partitionByVisibility } from '../src/core/visibility';
import { buildSample, SAMPLE_PREFIX } from '../src/core/sample';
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
  const SAMPLE = buildSample('2026-12-01');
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
  assert.equal(SAMPLE.customers[0].comment, "Confirmed with ACME on the call: we'll ship the SSO session fix in 4.2, by December 15.");
  assert.equal(SAMPLE.customers[1].comment, 'Told Globex the export fix lands Dec 15, 2026 with release 4.2.');
  assert.deepEqual(SAMPLE.devIssues.find((d) => d.ref === 'distractor')?.relatesTo, []);
});

test('sample seeded on 2027-01-12: promise, 4.2 and 4.2.1 on Jan 26, 4.3 on Mar 2 (+35d)', () => {
  const SAMPLE = buildSample('2027-01-12');
  assert.deepEqual(
    SAMPLE.versions.map((v) => [v.name, v.releaseDate]),
    [['4.2', '2027-01-26'], ['4.2.1', '2027-01-26'], ['4.3', '2027-03-02']],
  );
  const [acme, globex] = SAMPLE.customers;
  assert.equal(acme.promisedDate, '2027-01-26');
  assert.equal(globex.promisedDate, '2027-01-26');
  assert.equal(acme.comment, "Confirmed with ACME on the call: we'll ship the SSO session fix in 4.2, by January 26.");
  assert.equal(globex.comment, 'Told Globex the export fix lands Jan 26, 2027 with release 4.2.');

  // The comment as Jira stores it on the seed day parses back to the same day, with high confidence.
  const catalog: VersionInfo[] = SAMPLE.versions.map((v) => ({ id: v.ref, name: v.name, releaseDate: v.releaseDate, released: false }));
  for (const c of SAMPLE.customers) {
    const found = suggestPromises([{ id: `comment:${c.ref}`, kind: 'comment', createdDate: '2027-01-12', text: c.comment }], catalog);
    assert.equal(found.length, 1, `${c.label}: exactly one suggestion`);
    assert.equal(found[0].promisedDate, '2027-01-26');
    assert.equal(found[0].confidence, 'high');
    assert.equal(found[0].basis, 'explicit-date');
    assert.equal(found[0].version?.name, '4.2');
  }
});

test('sample dates hold across month and year ends (4.3 is always promise + 35d)', () => {
  for (const [today, promised, later] of [
    ['2026-12-20', '2027-01-03', '2027-02-07'],
    ['2027-02-20', '2027-03-06', '2027-04-10'],
    ['2028-02-15', '2028-02-29', '2028-04-04'],
  ]) {
    const s = buildSample(today);
    assert.deepEqual(s.versions.map((v) => v.releaseDate), [promised, promised, later], today);
    const catalog: VersionInfo[] = s.versions.map((v) => ({ id: v.ref, name: v.name, releaseDate: v.releaseDate, released: false }));
    for (const c of s.customers) {
      const [hit] = suggestPromises([{ id: c.ref, kind: 'comment', createdDate: today, text: c.comment }], catalog);
      assert.equal(hit.promisedDate, promised, `${today} ${c.label}`);
      assert.equal(hit.confidence, 'high');
    }
  }
  assert.throws(() => buildSample('Jan 12'), RangeError);
});
