# Kept

**Every date your team gives a customer, bound to the Jira plan it depends on.**

Kept is an Atlassian Forge app for Jira, built for Codegeist 2026 (Apps for Business Teams, and
Best Agents with Rovo).

## Install on your Jira Cloud site

[**Install Kept for Jira Cloud**][install] using Atlassian’s Production sharing link. A site admin
installs the app; a project admin can then open **Kept ledger → Seed sample workspace** in a Jira
Software project. Use a fresh test project.

Sample dates are computed relative to the day you click **Seed sample workspace**: both customers
are promised that day + 14, versions 4.2 and 4.2.1 ship on that same day, and 4.3 ships 35 days
later. The demo video and the first three screenshots in this README were recorded on Dec 11, 2026 on Production
`v2.2.0`, so they show Dec 25 and Jan 29; the other README captures are from Dec 9 (`v2.1.0`, Dec 23 and Jan 27).
Your dates will differ, but the gaps are the same: 4.2.1 lands on the promised day and 4.3 is **+35d**.

Production `v2.4.0` is eligible for **Runs on Atlassian**. Forge App ID:
`ari:cloud:ecosystem::app/b5b0b93d-a601-4801-9c97-c122f8051dac`.

[install]: https://developer.atlassian.com/console/install/b5b0b93d-a601-4801-9c97-c122f8051dac?signature=AYABePsYxzNHNP6VPvc85xWeJ%2BYAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB1G7xQ6kndzzTQzL7w7Dn2QAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDLu86I5c4FY5x1BXagIBEIA7dkPiEdpmiwRtQ4C5eMJVO6%2BcA2vFMMUPFP4NErlizHLrvkNytv1wng5bI8EnXEp7oJcmuQCjyrDmydkAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGsGdetSOZ9pkgpwB0heb7DAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQM%2F7Sc4PxZEzyXkalGAgEQgDtwC8cTUVEzEbjlu4qkc6dMrZhQ5ujBx6ZProvD9V4zKuGN37e2BIZBo%2BBcP4mnFZU59NbAlShwsjlwzwAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEASeYYqVohSyGTtB%2FAFkREIwAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwnEJE%2FJ4JsOav5bnICARCAO%2F%2Ff4ERD4z0EnjqAhpQVgo5Vte44ryGQHeR7982hjgO2T1RApY0CYPEF%2FPNtvQuru2BOQGPpTuNR9j0qAgAAAAAMAAAQAAAAAAAAAAAAAAAAAFXEMRRYOM9Ngcm0oQpHCzH%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLAWsUzzs5pnCPi92CYoi08IyqOeY20PAy0w3ioxU23UxOwkPAm37J5xodt5a1r9CNMVChtobf8Iwl8b6qnqPfxmNI%3D&product=jira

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

A move that keeps the same date (4.2 → 4.2.1, both on the promised day) is recorded but stays silent. Only
real slips raise an alert. Developers see the dependent customer dates on the dev issue itself,
before they move it.

## Screenshots (Live Production Jira + JSM + Rovo)

Captured in English Jira Cloud. The first three images are frames from the Dec 11, 2026 recording on Production `v2.2.0` (relative dates Dec 25 / Jan 29; ACME `KEPT-57` and Globex `KEPT-58`, both bound to dev fix `KEPT-59`). The JSM, JQL and Rovo captures are from Dec 9 on `v2.1.0` (Dec 23 / Jan 27; ACME `KEPT-17`, Globex `KEPT-18`, fix `KEPT-19`, plus a live cross-project promise recorded on JSM `service_desk` request `ENGS-29`), before the Dec 11 UI restyle. The ring marks the day promised to the customer; the post marks the current release date. Select an image for the full-size capture.

| The release moved | Before you move the dev ticket |
| --- | --- |
| [![Ledger showing ACME and Globex 35 days past the promised date](docs/img/ledger-slipped.png)](docs/img/ledger-slipped.png) | [![Dev ticket panel warning before moving KEPT-59 from 4.2 to 4.3](docs/img/dev-panel-warning.png)](docs/img/dev-panel-warning.png) |
| Moving `KEPT-59` to 4.3 shifts both ACME (`KEPT-57`) and Globex (`KEPT-58`) from Dec 25 to Jan 29, **+35d** late. | Engineers see both dependent customer dates (ACME and Globex) *before* changing Fix Version on `KEPT-59`. |

| A move that stays silent | Live cross-project Jira Service Management (JSM) |
| --- | --- |
| [![ACME issue panel showing Same date · silent with No alerts recorded](docs/img/samedate-silent.png)](docs/img/samedate-silent.png) | [![Kept panel running live on JSM Service Request ENGS-29 with a +35d Promise Line bound to KEPT-19 beside SLAs](docs/img/jsm-panel-live.png)](docs/img/jsm-panel-live.png) |
| Moving `4.2 → 4.2.1` keeps Dec 25 intact: recorded quietly as **Same date · silent**, **No alerts recorded**. | Real cross-project promise recorded on JSM `service_desk` request `ENGS-29` against dev ticket `KEPT-19`, rendering a live **+35d** Promise Line beside SLAs. |

| Find slipped tickets via native JQL | Promise Keeper in Rovo |
| --- | --- |
| [![Jira search returning both slipped customer tickets KEPT-17 and KEPT-18](docs/img/jql-slipped-search.png)](docs/img/jql-slipped-search.png) | [![Promise Keeper comparing two Fix Versions and a ten-day delay](docs/img/rovo-preventive-oracle.png)](docs/img/rovo-preventive-oracle.png) |
| Ordinary Jira search filters on `issue.property[kept].state = "SLIPPED"` and returns both `KEPT-17` and `KEPT-18`. | Rovo compares 4.2.1 (safe), 4.2 +10d, and 4.3 (+35d) in one turn. |

Also pictured: [ACME's slipped customer panel](docs/img/customer-slipped.png), [Globex comment date suggestion (`Confirm Dec 23`)](docs/img/comment-suggestion.png), [Rovo customer update draft](docs/img/rovo-customer-draft.png), and [the 2-customer ledger on track](docs/img/ledger-ontrack.png).

## Demo video

Watch the 2:54 demo (78.2% continuous live Jira Cloud screen recording) on YouTube: [https://youtu.be/dAvhwsax_rs](https://youtu.be/dAvhwsax_rs)

It was recorded on Dec 11, 2026 in our own Jira Cloud site with Kept 2.2.0 (Production), as continuous takes with the pointer, clicks and typing as they happened. It shows the sample reset, a comment date confirmed from the issue panel, two Fix Version moves (the same-date move stays silent, the +35d move turns the ledger red), the native JQL filter, and the Promise Keeper Rovo agent. Page loads, the sample reset and Rovo's thinking time play faster where the on-screen badge says so. The narration is a synthetic voice.

## What's in the app

| Forge module | Key | What it does |
| --- | --- | --- |
| `jira:issuePanel` | `kept-panel` | On a customer ticket: each promise as a sentence plus the **Promise Line** (promised day as a ringed stop, live release day as a solid post, the gap in days), its history, and **Record promise**, which can be pre-filled from a date found in the ticket's comments. On a dev ticket: the customer dates that depend on it, a count of promises on tickets the viewer can't open, and what each candidate Fix Version would do to them. |
| `jira:projectPage` | `kept-ledger` | **Kept ledger.** All promises in the project grouped by Fix Version on one shared day axis, a what-if simulator (shift a release date, or move an issue to another version), and a one-click sample workspace for project admins. |
| `rovo:agent` | `promise-keeper` | **Promise Keeper.** Answers "which promises are at risk", "what happens if this issue moves", and drafts customer updates from exact facts. |
| `action` ×3 | `check-release-impact`, `list-at-risk-promises`, `draft-customer-update` | Rovo actions (`actionVerb: GET`). They never edit Jira issues, versions, or comments (they may refresh Kept's own status property and history on read). Each runs as the asking user and returns only promises on tickets that user can open. |
| `trigger` | `kept-issue-updated` (`avi:jira:updated:issue`), `kept-version-updated` (`avi:jira:updated:version`) | Recompute the affected promises when a Fix Version changes or a version's date is edited in place. |
| `scheduledTrigger` | `kept-sweep` (hourly) | Repairs anything a missed event left stale. |
| `jira:entityProperty` | `kept-index` | Indexes the `kept` issue property (`state`, `slipDays`), so plain JQL finds slipped promises: `issue.property[kept].state = "SLIPPED"`. |

Scopes: `read:jira-work`, `write:jira-work`, `manage:jira-project`, `storage:app`. No Org-Admin
or Teamwork Graph scopes, no `remotes`, no `permissions.external`. `manage:jira-project` is used
only when a project admin clicks **Seed sample workspace** or **Reset sample**, to create and
delete the sample Fix Versions; normal promise tracking never uses it.

## Architecture

```
            Jira Cloud (customer + dev projects, Fix Versions)
              │ issue / version events          ▲ REST via requestJira (asUser / asApp)
              ▼                                 │
  ┌───────────────────────── Forge functions (Runs on Atlassian) ─────────────────────────┐
  │ forge/events.ts     issueUpdated · versionUpdated · hourly sweep                      │
  │ forge/resolvers.ts  getPanel · recordPromise · removePromise · getLedger · simulate   │
  │                     seedSample · resetSample                                          │
  │ forge/actions.ts    3 Rovo GET actions (never edit Jira issues or versions)           │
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

- **Recompute on every read.** In K1 we saw no event for the first Fix Version move after install. Every
  panel, ledger and agent read re-fetches the dev issue and its versions and computes the verdict
  live. Events and the hourly sweep only keep the searchable property fresh. Kept does not promise
  an event-delivery time.
- **Exact event names.** `avi:jira:updated:version` fires on an in-place release-date edit. The
  inverted spelling `avi:jira:version:updated` also passed `forge lint`, but was absent from the
  event catalogue; we did not deploy it.
- **Changelogs are only labels.** Jira sends two `fixVersions` items per move (an add and a
  remove). Kept uses them for the "4.2.1 → 4.3" text and always re-reads the current Fix Versions.
- **`src/core` is pure.** No I/O, clock or randomness; "today" is passed in. A gate in `eval.sh`
  enforces this.

[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) has the full contract (types, verdict rules,
resolver shapes).

## Status

On Dec 13, 2026, `v2.4.0` fixed overlapping week labels in narrow Jira issue panels and a clipped first date in the ledger. The five Devpost images come from the Dec 11 recording.

Production `v2.2.0` (Dec 11, 2026) restyled the issue panel and ledger with Atlassian design tokens and dark-mode support, and `v2.3.0` the same day dropped the amber for undated promises and made the seed button secondary once a project has promises; the demo video was recorded on `v2.2.0` (the `v2.3.0` changes do not appear in its flows) (`KEPT-57/58/59`, Dec 25 / Jan 29). The checks below were first verified live on Production `v2.1.0` on 2026-12-09 in the `KEPT` project (`KEPT-17` ACME, `KEPT-18` Globex, `KEPT-19` SAML fix, dates Dec 23 / Jan 27) and cross-project on JSM `ENGS-29` on `one-atlas-vfan.atlassian.net`. The Dec 8 walkthrough and demo video ran on `v2.0.0` with pre-reset keys (`KEPT-9/10/11`, Dec 15 / Jan 19). Jira assigns new keys on another site or after a reset.

| Check | Result |
| --- | --- |
| Deployment & distribution | Production **v2.1.0** (relative sample dates, Edit Issues check, two-step Remove, same 4 scopes) deployed via `forge deploy -e production`; `forge eligibility -e production` confirmed **Runs on Atlassian** eligibility. Both installations upgraded without a new consent; [Production sharing link][install] unchanged. |
| Installations | Production only on both Jira Cloud test sites: `one-atlas-vfan.atlassian.net` and `specfence-dev.atlassian.net`. |
| Sample workspace & issue panels | One-click seed and **Reset sample** verified on `v2.1.0`. **Confirm Dec 23** recorded Globex’s comment suggestion on `KEPT-18`. The dev panel on `KEPT-19` showed both dependent customer dates (`KEPT-17`, `KEPT-18`) and warned before moving Fix Version (`4.2.1` safe, `4.3` 2 would slip up to +35d). |
| Same-date move | `4.2 → 4.2.1`: **Same date · silent**, **No alerts recorded**; the slipped-ticket query returned `[]` ([capture](docs/img/samedate-silent.png)). |
| Slip | `4.2.1 → 4.3`: two crimson Promise Lines on one shared ledger axis, **+35d** (`Dec 23 → Jan 27`), 2 alerts ([ledger](docs/img/ledger-slipped.png)). Native JQL `project = KEPT AND issue.property[kept].state = "SLIPPED"` returned both `KEPT-18` and `KEPT-17` ([search](docs/img/jql-slipped-search.png)). |
| Revert | `4.3 → 4.2` put both promises back on track; the same query returned `[]`. |
| Date edit & reconciliation | Editing the release date in place produced a +7d slip via `avi:jira:updated:version`. The hourly scheduled sweep (`kept-sweep`) also ran. |
| Promise Keeper in live Rovo | Verified live on `v2.0.0` (Dec 8, pre-reset keys `KEPT-9/10/11`): `list-at-risk-promises` found both customers; `draft-customer-update` drafted ACME’s update; `check-release-impact` compared 4.3 (+35d), 4.2.1 (same date), and a 10-day delay to 4.2 (+10d) in one turn. |
| Production logs | 0 errors in `forge logs -e production`. |
| Repository checks | `./eval.sh`: 9/9 gates, including 123 tests, a Jira event replay, type checks, UI build, external egress scan and real `forge lint` (0 errors, 0 warnings). |
| Coverage & JSM | Verified live in both Jira Software (`KEPT`) and cross-project in Jira Service Management agent view (`ENGS-29`, `service_desk` request: recorded a real promise bound to Jira Software ticket `KEPT-19`, verified live **+35d** Promise Line beside SLAs, then removed it cleanly via two-step **Remove promise**; [capture](docs/img/jsm-panel-live.png)). External JSM customer-facing portal views are outside this app's scope. Kept renders in light theme only. |

## Run it

Use Node 22.6 or newer. The lint gate also needs `@forge/cli` on Node 22 or 24; the local demo
does not need Forge credentials.

```bash
npm install
./eval.sh               # 9 gates: tests, judge story, tsc, core purity, manifest, UI build, egress, forge lint
npm run serve:demo      # offline demo on http://127.0.0.1:4417/ (fake Jira, real resolvers and event handlers)
```

The demo serves a review console at `/`, and the two surfaces at
`panel.html?issue=SUP-12&viewer=support-lead` and `ledger.html?project=APP&viewer=dev-lead`.
The demo's "today" is fixed at 2026-12-08.

### What the sample changes

**Seed sample workspace** sets up two customer issues, two dev issues and three versions in your
project. Dates count from the seed day: the promise, 4.2 and 4.2.1 fall on that day + 14 and 4.3
35 days later. ACME and Globex both link to the SAML fix on 4.2; the other dev issue has no
customer promise. ACME starts with a recorded promise. Open the Globex issue’s Kept panel and
choose **Confirm** on the suggested date (it shows the promised day, e.g. **Confirm Jan 26** for a
seed on Jan 12) to record the second. If a version already has a sample name (4.2, 4.2.1 or
4.3), Kept reuses it without changing its date.

**Reset sample** rebuilds the workspace with dates counted from the reset day. It deletes the issues and versions tracked as created by
Kept and removes promises bound to the tracked sample issues, including promises on other tickets
bound to a sample dev issue. It leaves reused versions alone, refreshes the affected customer
properties, then seeds again. It does not leave an empty project.

## Repository layout

```
src/core/      pure logic: verdicts, ADF to text, comment parser, what-if, visibility, labels
src/forge/     Forge glue: resolvers, events, Rovo actions, storage, Jira gateway, sample seeder
src/ui/        issue panel + project page (vanilla DOM), the Promise Line, one stylesheet
prompts/       Promise Keeper's agent prompt
tests/         node --test suites (core, service, actions, permissions, manifest, story)
scripts/       UI build, offline demo server, eval gates
review/        offline-only demo shim and review console (never deployed)
docs/          architecture contract and screenshots
```

## Privacy

Kept stores promise records in Forge storage and a small status property on Jira issues. It sends
nothing outside Atlassian. See [PRIVACY.md](PRIVACY.md).

## AI disclosure

Kept was built with AI coding agents under human direction. The entrant chose the idea and made
every scope, product and acceptance decision.

| Tool | Role |
| --- | --- |
| **Claude Opus 5.5** (Anthropic), via the pi coding-agent harness | Lead implementer and its subagents: architecture contract, pure core, Forge backend, UI and Promise Line, tests and eval gates, Forge registration and deployment, the initial README, and the fixes after the blind-judge audit. |
| **Claude Opus 5.5**, **GPT 6.2 Astra**, **Gemini 4** | Independent idea panel: three models proposed and then blind-critiqued candidate entries; Kept ranked first in two of three critiques. |
| **GPT 6.2 Astra** | Production documentation, screenshot gallery, demo video and submission preparation. |
| **Gemini 4** | Orchestration: delegating tasks, summarising results, checking gate output. |
| **Kokoro v1.0** | Local neural text-to-speech for the demo voiceover. |
| **Claude Opus 5.5**, via the pi coding-agent harness | Replacement demo video (Dec 10, 2026): drove the live Jira session in the entrant's own browser, recorded it, and added captions and narration. |

The agents commit under the entrant's git identity, so `git log` shows one author
(`kketchup777-cpu`). Generated code is checked by the deterministic gates in `./eval.sh`.

Kept’s Forge functions make no runtime AI calls. They compute verdicts in plain TypeScript.
Promise Keeper's conversation runs on Atlassian Rovo; Kept's three actions only return facts
computed by that code.

## License

[MIT](LICENSE)
