import { test } from 'node:test';
import assert from 'node:assert/strict';
import { suggestPromises } from '../src/core/parser';
import type { Suggestion, TextSource } from '../src/core/parser';
import type { VersionInfo } from '../src/core/types';

const CATALOG: VersionInfo[] = [
  { id: 'v42', name: '4.2', releaseDate: '2026-12-15', released: false },
  { id: 'v421', name: '4.2.1', releaseDate: '2026-12-18', released: false },
  { id: 'v43', name: '4.3', releaseDate: '2027-01-19', released: false },
  { id: 'v50', name: '5.0', releaseDate: null, released: false },
];

// 2026-12-01 is a Tuesday; its week runs Mon Nov 30 – Sun Dec 6.
const CREATED = '2026-12-01';

function suggest(text: string, createdDate = CREATED, catalog = CATALOG): Suggestion[] {
  const source: TextSource = { id: 'c1', kind: 'comment', createdDate, text };
  return suggestPromises([source], catalog);
}

type Case = [phrase: string, date: string, version: string | null, basis: Suggestion['basis']];

const CASES: Case[] = [
  ["We'll have it by Dec 15.", '2026-12-15', null, 'explicit-date'],
  ['The fix will be ready December 15th.', '2026-12-15', null, 'explicit-date'],
  ['We promised 15 December.', '2026-12-15', null, 'explicit-date'],
  ['Delivery committed for the 15th of December.', '2026-12-15', null, 'explicit-date'],
  ['ETA 2026-12-15 per the dev team.', '2026-12-15', null, 'explicit-date'],
  ['We will deliver 12/15.', '2026-12-15', null, 'explicit-date'],
  ['We will deliver 12/15/2026.', '2026-12-15', null, 'explicit-date'],
  ['We will ship Dec. 15 for sure.', '2026-12-15', null, 'explicit-date'],
  ['It ships in 4.2.', '2026-12-15', '4.2', 'version-mention'],
  ['Fixed in release 4.2.1 for you.', '2026-12-18', '4.2.1', 'version-mention'],
  ['Expect it in v4.3.', '2027-01-19', '4.3', 'version-mention'],
  ['The patch goes out with 4.2.1, I promise.', '2026-12-18', '4.2.1', 'version-mention'],
  ["We'll ship in two weeks.", '2026-12-15', null, 'relative-date'],
  ['It should land in 10 days.', '2026-12-11', null, 'relative-date'],
  ['We will ship next week.', '2026-12-08', null, 'relative-date'],
  ["We'll get it to you by Friday.", '2026-12-04', null, 'relative-date'],
  ['Expect it by the end of the month.', '2026-12-31', null, 'relative-date'],
  ['Promised for end of next week.', '2026-12-11', null, 'relative-date'],
  ['Told Globex the export fix lands Dec 15, 2026 with release 4.2.', '2026-12-15', '4.2', 'explicit-date'],
  ['v4.3 will be available by January 19th, 2027.', '2027-01-19', '4.3', 'explicit-date'],
  ["Confirmed with ACME on the call: we'll ship the SSO session fix in 4.2, by December 15.", '2026-12-15', '4.2', 'explicit-date'],
  ['Customer was told Jan 19, 2027 at the latest, we will hold to it.', '2027-01-19', null, 'explicit-date'],
];

for (const [phrase, date, version, basis] of CASES) {
  test(`parses "${phrase}" → ${date}${version ? ` / ${version}` : ''}`, () => {
    const got = suggest(phrase);
    assert.equal(got.length, 1, JSON.stringify(got));
    const [s] = got;
    assert.equal(s.promisedDate, date);
    assert.equal(s.version?.name ?? null, version);
    assert.equal(s.basis, basis);
    assert.equal(s.confidence, 'high');
    assert.equal(s.sourceId, 'c1');
    assert.equal(s.quoteExcerpt, phrase);
  });
}

test('"4.2.1" never matches 4.2; "14.2" and "4.25" match nothing', () => {
  const got = suggest('The patch goes out with 4.2.1, I promise.');
  assert.deepEqual(got.map((s) => s.version?.name), ['4.2.1']);
  assert.deepEqual(suggest('We will ship 14.2 and 4.25 later.'), []);
});

test('year rollover: created 2026-12-20, "by Jan 5" → 2027-01-05', () => {
  const [s] = suggest("We'll have it by Jan 5.", '2026-12-20');
  assert.equal(s.promisedDate, '2027-01-05');
  // a date up to 7 days before the comment still means this year
  const [recent] = suggest("We'll have it by Dec 15.", '2026-12-20');
  assert.equal(recent.promisedDate, '2026-12-15');
  // Feb 29 skips to the next leap year
  const [leap] = suggest("We'll have it by Feb 29.", '2026-12-20');
  assert.equal(leap.promisedDate, '2028-02-29');
});

test('date + version in one sentence → ONE suggestion carrying both', () => {
  const got = suggest('We will ship 4.3 on Jan 25.');
  assert.equal(got.length, 1);
  assert.equal(got[0].promisedDate, '2027-01-25', 'the explicit date wins over the catalog date');
  assert.equal(got[0].version?.id, 'v43');
});

test('undated version mention → no suggestion', () => {
  assert.deepEqual(suggest("We'll ship it in 5.0 eventually."), []);
});

test('non-commitment chit-chat is kept as medium confidence (documented choice)', () => {
  const got = suggest('We met on Dec 3 at the conference.');
  assert.equal(got.length, 1);
  assert.equal(got[0].promisedDate, '2026-12-03');
  assert.equal(got[0].confidence, 'medium');
});

test('lower-case "may" is a verb, not a month', () => {
  assert.deepEqual(suggest('Version 2 may slip a bit.'), []);
  assert.equal(suggest('We will ship May 4.')[0].promisedDate, '2027-05-04');
});

test('dedupe by (promisedDate, sourceId) keeps the strongest evidence; sort high → newest → earliest', () => {
  const sources: TextSource[] = [
    { id: 'old', kind: 'comment', createdDate: '2026-11-20', text: 'It ships in 4.2. We will deliver on Dec 15. Maybe Jan 30 too.' },
    { id: 'new', kind: 'comment', createdDate: '2026-12-01', text: 'We will deliver 4.3. Also Dec 20 was mentioned.' },
    { id: 'desc', kind: 'description', createdDate: '2026-12-01', text: 'We will ship Dec 18.' },
  ];
  const got = suggestPromises(sources, CATALOG);
  const old = got.filter((s) => s.sourceId === 'old');
  const dec15 = old.filter((s) => s.promisedDate === '2026-12-15');
  assert.equal(dec15.length, 1, 'version mention + explicit date on the same day merge');
  assert.equal(dec15[0].basis, 'explicit-date');
  assert.equal(dec15[0].version?.name, '4.2', 'version kept from the weaker duplicate');
  assert.deepEqual(
    got.map((s) => `${s.confidence}:${s.sourceId}:${s.promisedDate}`),
    [
      'high:desc:2026-12-18',
      'high:new:2027-01-19',
      'high:old:2026-12-15',
      'medium:new:2026-12-20',
      'medium:old:2027-01-30',
    ],
  );
});

test('quoteExcerpt is ≤ 160 chars, cut on word boundaries, and contains the matched phrase', () => {
  const filler = 'the customer success team reviewed the escalation notes again and ';
  const text = `${filler.repeat(4)}we will ship by December 15th without fail, ${filler.repeat(4)}end`;
  const [s] = suggest(text);
  assert.equal(s.promisedDate, '2026-12-15');
  assert.ok(s.quoteExcerpt.length <= 160, `length ${s.quoteExcerpt.length}`);
  assert.ok(s.quoteExcerpt.includes('December 15th'));
  assert.ok(s.quoteExcerpt.startsWith('…') && s.quoteExcerpt.endsWith('…'));
  const words = new Set(text.split(' '));
  for (const w of s.quoteExcerpt.replace(/…/g, '').split(' ')) assert.ok(words.has(w), `whole word: ${w}`);
});

test('garbage, emoji and wrong types never throw', () => {
  assert.deepEqual(suggestPromises(null as unknown as TextSource[], null as unknown as VersionInfo[]), []);
  assert.deepEqual(suggestPromises([null, 5, 'x'] as unknown as TextSource[], CATALOG), []);
  const weird = [
    { id: 'a', kind: 'comment', createdDate: 'not a date', text: '🎉🎉 Dec 15 🎉 2026-12-15 💥' },
    { id: 'b', kind: 'comment', createdDate: CREATED, text: { nested: true } },
    { id: 'c', kind: 'comment', createdDate: CREATED, text: '\u0000\uFFFF 13/45 2026-02-30 Feb 30 in 0 days 99/99/9999 v v. .' },
  ] as unknown as TextSource[];
  const got = suggestPromises(weird, [{ id: 'z' } as unknown as VersionInfo, null as unknown as VersionInfo]);
  assert.deepEqual(got.map((s) => s.promisedDate), ['2026-12-15'], 'only the ISO date survives a bad createdDate');
});

test('huge input (100k chars) returns quickly', { timeout: 5000 }, () => {
  const chunk = 'We will ship 4.2 by Dec 15 or 12/15 🎉 aaaa.bbbb.cccc 1111-22-33 ';
  const big = chunk.repeat(Math.ceil(100_000 / chunk.length)).slice(0, 100_000);
  const got = suggest(big);
  assert.equal(got.length, 1);
  assert.equal(got[0].promisedDate, '2026-12-15');
  const noBreaks = '9'.repeat(50_000) + 'Dec'.repeat(20_000);
  assert.deepEqual(suggest(noBreaks), []);
});

test('empty catalog still finds dates; version mentions simply do not match', () => {
  const got = suggest('We will ship 4.2 by Dec 15.', CREATED, []);
  assert.equal(got.length, 1);
  assert.equal(got[0].version, null);
  assert.deepEqual(suggest('It ships in 4.2.', CREATED, []), []);
});
