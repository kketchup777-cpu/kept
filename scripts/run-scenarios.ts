/**
 * Judge-story scenario gate: runs the story through FakeJira events and prints one row per step.
 * Exits 1 if any step differs from the expected state/slip/alerts/JQL result.
 */

import { runJudgeStory, type StoryStep } from '../fixtures/judge-story';

const story = await runJudgeStory();
const { acme, globex } = story.keys;

type Expect = { state: string; slipDays: number; alerts: number; jql: string[] };
const expected: Expect[] = [
  { state: 'ON_TRACK', slipDays: 0, alerts: 0, jql: [] },
  { state: 'ON_TRACK', slipDays: 0, alerts: 0, jql: [] },
  { state: 'ON_TRACK', slipDays: 0, alerts: 0, jql: [] },
  { state: 'SLIPPED', slipDays: 35, alerts: 2, jql: [acme, globex] },
  { state: 'ON_TRACK', slipDays: 0, alerts: 0, jql: [] },
  { state: 'SLIPPED', slipDays: 7, alerts: 2, jql: [acme, globex] },
];

const fmt = (p: StoryStep['acme']) => (p ? `${p.state}/${p.slipDays}` : 'absent');
const pad = (s: string, n: number) => (s.length >= n ? s : s + ' '.repeat(n - s.length));
const rows = [['step', 'ACME', 'Globex', 'alerts', 'JQL SLIPPED', 'ok']];
let failures = 0;

story.steps.forEach((step, i) => {
  const e = expected[i];
  // ACME is recorded at seed; Globex only from step 2 on.
  const globexExpected = i === 0 ? null : { state: e.state, slipDays: e.slipDays };
  const ok =
    !!e &&
    fmt(step.acme) === `${e.state}/${e.slipDays}` &&
    fmt(step.globex) === (globexExpected ? `${globexExpected.state}/${globexExpected.slipDays}` : 'absent') &&
    step.alerts === e.alerts &&
    JSON.stringify(step.jqlSlipped) === JSON.stringify(e.jql);
  if (!ok) failures += 1;
  rows.push([step.step, fmt(step.acme), fmt(step.globex), String(step.alerts), step.jqlSlipped.join(', ') || '[]', ok ? 'PASS' : 'FAIL']);
});
if (story.steps.length !== expected.length) failures += 1;

const widths = rows[0].map((_, c) => Math.max(...rows.map((r) => r[c].length)));
for (const r of rows) console.log(r.map((cell, c) => pad(cell, widths[c])).join('  '));
const errors = story.harness.world.eventErrors.length;
console.log(`events delivered: ${story.harness.world.emitted.length}, handler errors: ${errors}`);
if (failures > 0 || errors > 0) {
  console.error(`FAIL: ${failures} step(s) differ from the expected story`);
  process.exit(1);
}
console.log(`OK: ${story.steps.length} judge-story steps match (states, slip days, alerts, indexed JQL)`);
