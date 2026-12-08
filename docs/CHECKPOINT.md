# Development checkpoint (archived)

This note records the development build before the Production walkthrough. For the current
installation link and the results from Production v2.0.0, see [Status](../README.md#status).

State: `./eval.sh` → 9 passed, 0 failed, 0 skipped on Node 22.23 and Node 26.14 (117 tests, judge
story through Jira-shaped events, strict tsc, core purity, manifest K1 invariants, UI build, zero
egress, real `forge lint` 0 errors / 0 warnings, now linted in place against the real app id).

Forge: app `Kept`, id `b5b0b93d-a601-4801-9c97-c122f8051dac` (developer space `specfence-dev`).
`development` v2.0.0 deployed; `forge eligibility -e development` → eligible for Runs on Atlassian.
Installed (development, Jira) on `specfence-dev.atlassian.net` and `one-atlas-vfan.atlassian.net`,
both "Up-to-date". At this checkpoint neither staging nor production had been deployed.

Run: `npm install`, `./eval.sh`, `npm run serve:demo` → http://127.0.0.1:4417/ (review console;
`panel.html?issue=SUP-12&viewer=support-lead`, `ledger.html?project=APP&viewer=dev-lead`).

Layout: `src/core` pure verdict/parser/impact; `src/forge` Forge glue (resolvers, events, Rovo
actions, seeder, KVS store, fake Jira); `src/ui` panel + ledger (vanilla DOM, Promise Line);
`review/` offline-only shim + console (kept outside `src/` so Forge never lints/packages it);
`docs/ARCHITECTURE.md` is the contract; design-stage notes live in `.pipi/design/` (gitignored).

Fixed in this step:
- Record promise drawer: the Customer field pre-fills names up to 80 characters (was 40, so long
  account names left it empty); its placeholder is a hint instead of the clipped ticket summary;
  the three controls share a 40 px height. Labels that fall back to the summary are cut on a word
  boundary with an ellipsis (`clipLabel`, tested). Promise Line date labels are placed by measured
  pixels, so they no longer overlap or run off the frame at 390 px.
- `tsconfig.json` had `noEmit: true`, which made `forge deploy` fail ("TypeScript emitted no
  output") although `forge lint` was clean. The type-check gate now rejects that.
- `node --test tests/` fails on Node 22 (directory import); tests now run with a quoted glob and
  the spec reporter.

Follow-up planned at that checkpoint:
1. Live checks through Aside on a scratch project (never `PAY`): seed, panel, same-date move
   stays silent, +35d slip, in-place version date edit, JQL `issue.property[kept].state =
   "SLIPPED"`, iframe height, "Open in search", and the three Rovo actions in Promise Keeper on
   `one-atlas-vfan`.
2. Production deploy only after the live checks pass, then the demo video and submission copy.
