# Kept

**Every date your team gives a customer, bound to the Jira plan it depends on.**

Kept is an Atlassian Forge app for Jira, built for Codegeist 2026 (Apps for Business Teams, and
Best Agents with Rovo).

## The problem

A support agent tells a customer "the fix ships in 4.2, by December 15". The date goes into a
comment and nothing connects it to the plan. A week later a developer moves the fix to 4.3, or
someone pushes 4.2's release date out. Nobody on the support side finds out until the customer
asks where their fix is.

Kept records that date as a promise on the customer's ticket and binds it to the dev issue that
has to ship. From then on it checks the promise against the dev issue's live Fix Version:

- If the plan still meets the date, the promise is **on track**.
- If it lands later, the promise has **slipped**, by an exact number of days.
- If the fix has no dated release, it is **unscheduled**.
- If the viewer can't see the dev issue, it is **unknown**. An unknown promise is never shown as
  green.

A move that keeps the same date (4.2 → 4.2.1, both Dec 15) is recorded but stays silent. Only
real slips raise an alert. Developers see the dependent customer dates on the dev issue itself,
before they move it.

## What's in the app

| Forge module | Key | What it does |
| --- | --- | --- |
| `jira:issuePanel` | `kept-panel` | On a customer ticket: each promise as a sentence plus the **Promise Line** (promised day as a ringed stop, live release day as a solid post, the gap in days), its history, and **Record promise**, which can be pre-filled from a date found in the ticket's comments. On a dev ticket: the customer dates that depend on it, a count of promises on tickets the viewer can't open, and what each candidate Fix Version would do to them. |
| `jira:projectPage` | `kept-ledger` | **Kept ledger.** All promises in the project grouped by Fix Version on one shared day axis, a what-if simulator (shift a release date, or move an issue to another version), and a one-click sample workspace for project admins. |
| `rovo:agent` | `promise-keeper` | **Promise Keeper.** Answers "which promises are at risk", "what happens if this issue moves", and drafts customer updates from exact facts. |
| `action` ×3 | `check-release-impact`, `list-at-risk-promises`, `draft-customer-update` | Read-only (`GET`) Rovo actions. Each runs as the asking user and returns only promises on tickets that user can open. |
| `trigger` | `kept-issue-updated` (`avi:jira:updated:issue`), `kept-version-updated` (`avi:jira:updated:version`) | Recompute the affected promises when a Fix Version changes or a version's date is edited in place. |
| `scheduledTrigger` | `kept-sweep` (hourly) | Repairs anything a missed event left stale. |
| `jira:entityProperty` | `kept-index` | Indexes the `kept` issue property (`state`, `slipDays`), so plain JQL finds slipped promises: `issue.property[kept].state = "SLIPPED"`. |

Scopes: `read:jira-work`, `write:jira-work`, `manage:jira-project`, `storage:app`. No Org-Admin
or Teamwork Graph scopes, no `remotes`, no `permissions.external`.

## Architecture

```
            Jira Cloud (customer + dev projects, Fix Versions)
              │ issue / version events          ▲ REST via requestJira (asUser / asApp)
              ▼                                 │
  ┌───────────────────────── Forge functions (Runs on Atlassian) ─────────────────────────┐
  │ forge/events.ts     issueUpdated · versionUpdated · hourly sweep                      │
  │ forge/resolvers.ts  getPanel · recordPromise · removePromise · getLedger · simulate   │
  │                     seedSample · resetSample                                          │
  │ forge/actions.ts    3 read-only Rovo actions                                          │
  │        └──► forge/service.ts ──► src/core (pure: verdicts, comment parser, what-if)   │
  │                    │                                                                  │
  │                    ├──► Forge KVS (storage:app): promises, indexes, history           │
  │                    └──► Jira issue property `kept` {state, slipDays, count} ─► JQL    │
  └───────────────────────────────────────────────────────────────────────────────────────┘
              ▲ @forge/bridge invoke                    ▲ Rovo action calls
   Custom UI: issue panel + project page          Rovo agent "Promise Keeper"
   (vanilla DOM, bundled, no CDN)                 (model run by Atlassian Rovo)
```

The design follows a live spike (K1) we ran on a separate throwaway Forge app before writing
Kept:

- **Recompute on every read.** In K1 the first Jira event after install never arrived. So every
  panel, ledger and agent read re-fetches the dev issue and its versions and computes the verdict
  live. Events and the hourly sweep only keep the searchable property fresh. Kept does not promise
  an event-delivery time.
- **Exact event names.** `avi:jira:updated:version` fires on an in-place release-date edit. The
  inverted spelling `avi:jira:version:updated` passes `forge lint` but never fires.
- **Changelogs are only labels.** Jira sends two `fixVersions` items per move (an add and a
  remove). Kept uses them for the "4.2.1 → 4.3" text and always re-reads the current Fix Versions.
- **`src/core` is pure.** No I/O, clock or randomness; "today" is passed in. A gate in `eval.sh`
  enforces this.

[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) has the full contract (types, verdict rules,
resolver shapes).

## Status

Last updated 2026-12-09.

| Area | State | Evidence |
| --- | --- | --- |
| Verdict core, comment parser, what-if | Done, verified offline | `./eval.sh` 9/9 gates, 117 unit and integration tests |
| Event handling, sweep, JQL property | Done, verified offline against a fake Jira that emits Jira-shaped events | "Judge story" gate: 6 steps (on track → silent same-date move → +35d slip → back → +7d in-place date edit), states, alerts and JQL results |
| Issue panel, ledger, what-if, Record promise | Done, rendered offline at 1440, 760 and 390 px | Offline demo server (below); real-browser walk through Record promise |
| `forge lint` | 0 errors, 0 warnings | `eval.sh` runs the real CLI |
| Zero external egress | Verified statically | `eval.sh` scans `src/`, `prompts/` and the deployed UI bundles |
| Forge app registered and deployed | `development` v2.0.0 | App ID `b5b0b93d-a601-4801-9c97-c122f8051dac` |
| Runs on Atlassian | Eligible (`development` v2.0.0) | `forge eligibility -e development` |
| Installed | `development` on `specfence-dev.atlassian.net` and `one-atlas-vfan.atlassian.net` (Jira), both "Up-to-date" | `forge install list` |
| Live Jira walkthrough (panel, ledger, seeder, events, JQL) | **Deployed to dev; live UI verification next** | K1 verified the events, the JQL index and recompute-on-read on a separate spike app, not on this build |
| Promise Keeper in Rovo | **Deployed to dev; live UI verification next** | Actions are unit-tested offline |
| Production deployment | Not deployed | |
| Jira Service Management portals | Not tested | K1 confirmed standard Jira Software projects only |
| Jira dark theme | Not supported; Kept renders light | |

## Run it

Requirements: Node 22.6 or newer (Node 22 or 24 for the Forge CLI), and `@forge/cli` for
deployment.

```bash
npm install
./eval.sh               # 9 gates: tests, judge story, tsc, core purity, manifest, UI build, egress, forge lint
npm run serve:demo      # offline demo on http://127.0.0.1:4417/ (fake Jira, real resolvers and event handlers)
```

The demo serves a review console at `/`, and the two surfaces at
`panel.html?issue=SUP-12&viewer=support-lead` and `ledger.html?project=APP&viewer=dev-lead`.
The demo's "today" is fixed at 2026-12-08.

Deploy to your own site:

```bash
forge register Kept             # writes a new app id into manifest.yml
npm run build:ui
forge lint
forge deploy -e development
forge install --site <your-site>.atlassian.net --product jira -e development
```

Then open a Jira Software project you administer, go to **Kept ledger** in the project
sidebar, and choose **Seed sample workspace**. It creates versions 4.2, 4.2.1 and 4.3 (or reuses
versions with those names), two customer tickets (ACME and Globex, each with a comment quoting a
date), a dev ticket on 4.2 linked to both, and an unlinked distractor dev ticket on 4.3. Created
items are marked `[Kept sample]`. It records ACME's promise and leaves Globex's comment as a
suggestion to confirm in the panel. **Reset sample** puts the dates back and removes only what
Kept created.

## Repository layout

```
src/core/      pure logic: verdicts, ADF to text, comment parser, what-if, visibility, labels
src/forge/     Forge glue: resolvers, events, Rovo actions, storage, Jira gateway, sample seeder
src/ui/        issue panel + project page (vanilla DOM), the Promise Line, one stylesheet
prompts/       Promise Keeper's agent prompt
tests/         node --test suites (core, service, actions, permissions, manifest, story)
scripts/       UI build, offline demo server, eval gates
review/        offline-only demo shim and review console (never deployed)
docs/          architecture contract and checkpoint notes
```

## Privacy

Kept stores promise records in Forge storage and a small status property on Jira issues. It sends
nothing outside Atlassian. See [PRIVACY.md](PRIVACY.md).

## AI disclosure

Kept was built with AI coding agents under human direction. The entrant chose the idea and made
every scope, product and acceptance decision.

| Tool | Role |
| --- | --- |
| **Claude Opus 5.5** (Anthropic), via the pi coding-agent harness | Lead implementer and its subagents: architecture contract, pure core, Forge backend, UI and Promise Line, tests and eval gates, Forge registration and deployment, this README. |
| **Claude Opus 5.5**, **GPT 6.2 Astra**, **Gemini 4** | Independent idea panel: three models proposed and then blind-critiqued candidate entries; Kept ranked first in two of three critiques. |
| **Gemini 4** | Orchestration: delegating tasks, summarising results, checking gate output. |

The agents commit under the entrant's git identity, so `git log` shows one author
(`kketchup777-cpu`). Generated code is checked by the deterministic gates in `./eval.sh`.

At runtime Kept calls no model. Verdicts are computed in plain TypeScript inside Forge functions.
Promise Keeper's conversation runs on Atlassian Rovo; Kept's three actions only return facts
computed by that code.

## License

[MIT](LICENSE)
