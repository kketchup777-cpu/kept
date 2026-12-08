/**
 * The judge story, end to end through Jira-shaped events (no direct recompute calls):
 *
 *   seed sample → ACME recorded by the seeder → confirm Globex's suggestion in one click →
 *   move dev 4.2 → 4.2.1 (same date: ON_TRACK, zero alerts) → 4.2.1 → 4.3 (SLIPPED/35, JQL finds both) →
 *   4.3 → 4.2 (ON_TRACK/0, JQL empty) → 4.2 date +7 in place (version event: SLIPPED/7).
 *
 * Each step's state is read from the customer issues' `kept` entity property — the value the
 * event handlers wrote — never from a panel read, which would repair a missed event and hide it.
 */

import { addDays } from '../src/core/state';
import { formatDay } from '../src/core/labels';
import { seedSample } from '../src/forge/sample';
import { JQL } from '../src/forge/service';
import { createHarness, type KeptHarness } from './demo-world';

export interface StoryStep {
  step: string;
  acme: { state: string; slipDays: number } | null;
  globex: { state: string; slipDays: number } | null;
  /** Alerting history entries added by this step (both promises). */
  alerts: number;
  /** History entries added by this step (both promises). */
  entries: number;
  jqlSlipped: string[];
}

export interface StoryResult {
  harness: KeptHarness;
  keys: { project: string; acme: string; globex: string; dev: string; distractor: string };
  versionIds: Record<string, string>;
  steps: StoryStep[];
}

export const JUDGE = 'judge-admin';
export const JUDGE_PROJECT = 'KPT';

export async function setupJudgeWorld(): Promise<{ harness: KeptHarness; keys: StoryResult['keys']; versionIds: Record<string, string> }> {
  const harness = createHarness();
  harness.world.addProject({ key: JUDGE_PROJECT, name: 'Kept judge scratch' });
  harness.world.addViewer(JUDGE, { browse: 'all', admin: [JUDGE_PROJECT] });
  const seeded = await seedSample(harness.depsFor(JUDGE), JUDGE_PROJECT, JUDGE);
  const keys = {
    project: JUDGE_PROJECT,
    acme: seeded.created.issues.acme,
    globex: seeded.created.issues.globex,
    dev: seeded.created.issues.fix,
    distractor: seeded.created.issues.distractor,
  };
  return { harness, keys, versionIds: seeded.created.versions };
}

function prop(h: KeptHarness, key: string): { state: string; slipDays: number } | null {
  const v = h.world.property(key) as { state?: string; slipDays?: number } | undefined;
  return v && typeof v.state === 'string' ? { state: v.state, slipDays: Number(v.slipDays) } : null;
}

export async function runJudgeStory(): Promise<StoryResult> {
  const { harness, keys, versionIds } = await setupJudgeWorld();
  const h = harness;
  const svc = h.service(JUDGE);
  const steps: StoryStep[] = [];

  const historyCounts = async () => {
    let alerts = 0;
    let entries = 0;
    for (const key of [keys.acme, keys.globex]) {
      const issue = h.world.issueByKeyOrId(key)!;
      for (const id of await h.store.idsByCustomer(issue.id)) {
        const hist = await h.store.getHistory(id);
        entries += hist.length;
        alerts += hist.filter((e) => e.alert).length;
      }
    }
    return { alerts, entries };
  };

  let before = await historyCounts();
  const snap = async (step: string) => {
    const now = await historyCounts();
    const search = await h.world.asApp().searchJql(JQL.slipped);
    steps.push({
      step,
      acme: prop(h, keys.acme),
      globex: prop(h, keys.globex),
      alerts: now.alerts - before.alerts,
      entries: now.entries - before.entries,
      jqlSlipped: search.status === 'ok' ? search.data.map((i) => i.key) : [`<${search.status}>`],
    });
    before = now;
  };

  await snap('seed (ACME recorded by seeder)');

  const panel = await svc.panel(keys.globex, JUDGE);
  const suggestion = panel.suggestions[0];
  if (!suggestion) throw new Error('Globex suggestion missing');
  const dev = panel.linkedIssues.find((l) => l.key === keys.dev);
  if (!dev) throw new Error('Globex panel does not offer the dev issue');
  await svc.recordPromise(keys.globex, JUDGE, {
    promisedDate: suggestion.promisedDate,
    devIssueKey: dev.key,
    quoteExcerpt: suggestion.quoteExcerpt,
    sourceId: suggestion.sourceId,
  });
  await snap('confirm Globex suggestion');

  const user = h.world.as(JUDGE);
  const move = async (to: string) => {
    const r = await user.updateIssue(keys.dev, { fixVersionIds: [versionIds[to]] });
    if (r.status !== 'ok') throw new Error(`move failed: ${r.status}`);
  };
  await move('4.2.1');
  await snap('move dev 4.2 → 4.2.1 (same date)');
  await move('4.3');
  await snap('move dev 4.2.1 → 4.3');
  await move('4.2');
  await snap('move dev 4.3 → 4.2');
  // Sample dates count from the seed day, so the +7 edit is relative to 4.2's live date.
  const v42Date = h.world.versions.get(versionIds['4.2'])!.releaseDate!;
  const v42Later = addDays(v42Date, 7);
  const r = await user.updateVersion(versionIds['4.2'], { releaseDate: v42Later });
  if (r.status !== 'ok') throw new Error(`version edit failed: ${r.status}`);
  await snap(`version 4.2 date +7 (${formatDay(v42Date)} → ${formatDay(v42Later)})`);

  return { harness: h, keys, versionIds, steps };
}
