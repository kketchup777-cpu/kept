/**
 * The offline demo world and the harness that wires FakeJira events into the real handlers.
 *
 * Used by the demo server, the scenario runner and the tests, so all three exercise the same
 * KeptService / event-handler code Forge runs, against a Jira that behaves like K1 observed.
 *
 * World (fixed "today" 2026-12-08):
 *   APP  dev project   — versions 4.2 (Dec 15 2026), 4.2.1 (Dec 15 2026), 4.3 (Jan 19 2027), 5.0 (undated)
 *        APP-41 shared fix on 4.2, APP-44 distractor on 4.3, APP-47 on undated 5.0
 *   SUP  support       — SUP-12 ACME (recorded promise → APP-41), SUP-15 Initech (comment to confirm),
 *                        SUP-19 long-name customer (recorded → APP-44), SUP-21 (recorded → APP-47, unscheduled)
 *   VIP  restricted    — VIP-3 Globex (recorded promise → APP-41)
 *   viewers: support-lead (SUP, VIP, APP; admin SUP), dev-lead (APP, SUP, VIP; admin APP),
 *            dev-contractor (APP, SUP — not VIP), support-agent (SUP only — cannot see the dev side),
 *            support-observer (browses SUP, APP but cannot edit issues — may not record or remove promises)
 */

import { FakeJiraWorld, type FakeJiraEvent } from '../src/forge/fake-jira';
import { handleIssueUpdated, handleVersionUpdated } from '../src/forge/events';
import { KeptService, type KeptDeps } from '../src/forge/service';
import { MemoryPromiseStore } from '../src/forge/store';

export const DEMO_TODAY = '2026-12-08';
export const DEMO_START = Date.UTC(2026, 11, 8, 9, 0, 0);

export interface KeptHarness {
  world: FakeJiraWorld;
  store: MemoryPromiseStore;
  clock: () => string;
  depsFor(accountId: string): KeptDeps;
  appDeps(): KeptDeps;
  service(accountId: string): KeptService;
  /** Results of every delivered event handler, in order. */
  handled: Array<{ eventType: string; result: unknown }>;
}

/** Deterministic clock: one second per reading, starting 2026-12-08T09:00:00Z. */
export function tickingClock(start = DEMO_START): () => string {
  let n = 0;
  return () => new Date(start + 1000 * n++).toISOString();
}

export function createHarness(options: { world?: FakeJiraWorld; today?: string; clock?: () => string } = {}): KeptHarness {
  const clock = options.clock ?? tickingClock();
  const world = options.world ?? new FakeJiraWorld({ now: clock });
  const store = new MemoryPromiseStore();
  const today = () => options.today ?? DEMO_TODAY;
  const app = world.asApp();
  const handled: KeptHarness['handled'] = [];
  const harness: KeptHarness = {
    world,
    store,
    clock,
    handled,
    depsFor: (accountId) => ({ userJira: world.as(accountId), appJira: app, store, clock, today }),
    appDeps: () => ({ userJira: app, appJira: app, store, clock, today }),
    service: (accountId) => new KeptService(harness.depsFor(accountId)),
  };
  world.subscribe(async (event: FakeJiraEvent) => {
    const result =
      event.eventType === 'avi:jira:updated:issue'
        ? await handleIssueUpdated(event, harness.appDeps())
        : await handleVersionUpdated(event, harness.appDeps());
    handled.push({ eventType: event.eventType, result });
  });
  return harness;
}

export const LONG_CUSTOMER =
  'Umbrella Pharmaceuticals International Holdings (EMEA Regional Subsidiaries) — SAML federation for the Basel, Lyon and Rotterdam sites';

export async function buildDemoWorld(): Promise<KeptHarness> {
  const h = createHarness();
  const w = h.world;
  w.addProject({ key: 'APP', name: 'Atlas App' });
  w.addProject({ key: 'SUP', name: 'Customer Support' });
  w.addProject({ key: 'VIP', name: 'Strategic Accounts' });
  w.addViewer('support-lead', { browse: ['SUP', 'VIP', 'APP'], admin: ['SUP'] });
  w.addViewer('dev-lead', { browse: ['APP', 'SUP', 'VIP'], admin: ['APP'] });
  w.addViewer('dev-contractor', { browse: ['APP', 'SUP'] });
  w.addViewer('support-agent', { browse: ['SUP'] });
  w.addViewer('support-observer', { browse: ['SUP', 'APP'], edit: [] });

  w.addVersion({ projectKey: 'APP', name: '4.2', releaseDate: '2026-12-15' });
  w.addVersion({ projectKey: 'APP', name: '4.2.1', releaseDate: '2026-12-15' });
  w.addVersion({ projectKey: 'APP', name: '4.3', releaseDate: '2027-01-19' });
  w.addVersion({ projectKey: 'APP', name: '5.0', releaseDate: null });

  w.addIssue({ projectKey: 'APP', key: 'APP-41', summary: 'Fix SAML session refresh loop', fixVersions: ['4.2'], created: '2026-11-20T10:00:00.000Z' });
  w.addIssue({ projectKey: 'APP', key: 'APP-44', summary: 'Upgrade structured logging library', fixVersions: ['4.3'], created: '2026-11-21T10:00:00.000Z' });
  w.addIssue({ projectKey: 'APP', key: 'APP-47', summary: 'Rework SCIM provisioning for nested groups', fixVersions: ['5.0'], created: '2026-11-22T10:00:00.000Z' });

  w.addIssue({ projectKey: 'SUP', key: 'SUP-12', summary: 'ACME — SSO login loop blocks rollout', created: '2026-12-01T09:00:00.000Z' });
  w.addComment('SUP-12', "Confirmed with ACME on the call: we'll ship the SSO session fix in 4.2, by December 15.", '2026-12-02T15:30:00.000Z');
  w.addIssue({ projectKey: 'SUP', key: 'SUP-15', summary: 'Initech — SSO users bounced to login after idle', created: '2026-12-03T09:00:00.000Z' });
  w.addComment('SUP-15', 'Told Initech the session fix lands Dec 15, 2026 with release 4.2.', '2026-12-04T11:00:00.000Z');
  w.addIssue({ projectKey: 'SUP', key: 'SUP-19', summary: LONG_CUSTOMER, created: '2026-12-02T09:00:00.000Z' });
  w.addComment('SUP-19', 'We committed to Umbrella that the logging upgrade ships by January 29, 2027.', '2026-12-02T10:00:00.000Z');
  w.addIssue({ projectKey: 'SUP', key: 'SUP-21', summary: 'Hooli — nested group sync for SCIM', created: '2026-12-05T09:00:00.000Z' });
  w.addComment('SUP-21', 'Promised Hooli nested group sync by February 1, 2027.', '2026-12-05T10:00:00.000Z');

  w.addIssue({ projectKey: 'VIP', key: 'VIP-3', summary: 'Globex — CSV export truncates long invoices', created: '2026-12-01T12:00:00.000Z' });
  w.addComment('VIP-3', 'Told Globex the export fix lands Dec 15, 2026 with release 4.2.', '2026-12-02T16:00:00.000Z');

  w.link('SUP-12', 'APP-41');
  w.link('SUP-15', 'APP-41');
  w.link('VIP-3', 'APP-41');
  w.link('SUP-19', 'APP-44');
  w.link('SUP-21', 'APP-47');

  const lead = h.service('support-lead');
  await lead.recordPromise('SUP-12', 'support-lead', {
    promisedDate: '2026-12-15',
    devIssueKey: 'APP-41',
    quoteExcerpt: "Confirmed with ACME on the call: we'll ship the SSO session fix in 4.2, by December 15.",
    customerLabel: 'ACME',
  });
  await lead.recordPromise('VIP-3', 'support-lead', {
    promisedDate: '2026-12-15',
    devIssueKey: 'APP-41',
    quoteExcerpt: 'Told Globex the export fix lands Dec 15, 2026 with release 4.2.',
    customerLabel: 'Globex',
  });
  await lead.recordPromise('SUP-19', 'support-lead', {
    promisedDate: '2027-01-29',
    devIssueKey: 'APP-44',
    quoteExcerpt: 'We committed to Umbrella that the logging upgrade ships by January 29, 2027.',
  });
  await lead.recordPromise('SUP-21', 'support-lead', {
    promisedDate: '2027-02-01',
    devIssueKey: 'APP-47',
    quoteExcerpt: 'Promised Hooli nested group sync by February 1, 2027.',
    customerLabel: 'Hooli',
  });
  return h;
}
