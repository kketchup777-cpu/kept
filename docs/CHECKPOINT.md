# Checkpoint — 2026-12-08 (offline vertical slice, not registered or deployed)

State: `./eval.sh` → 9 passed, 0 failed, 0 skipped (116 tests, judge story through Jira-shaped
events, strict tsc, core purity, manifest K1 invariants, UI build, zero egress, real `forge lint`
0 errors / 0 warnings + 1 benign scope-change approval notice).

Run: `npm install`, `./eval.sh`, `npm run serve:demo` → http://127.0.0.1:4417/ (review console;
`panel.html?issue=SUP-12&viewer=support-lead`, `ledger.html?project=APP&viewer=dev-lead`).

Layout: `src/core` pure verdict/parser/impact; `src/forge` Forge glue (resolvers, events, Rovo
actions, seeder, KVS store, fake Jira); `src/ui` panel + ledger (vanilla DOM, Promise Line);
`review/` offline-only shim + console (kept outside `src/` so Forge never lints/packages it);
`docs/ARCHITECTURE.md` is the contract; design-stage notes live in `.pipi/design/` (gitignored).

Resume tonight:
1. Re-render the drawer after the new pre-filled Customer field (labels like "Initech" instead of
   the full summary) and finish design workflow stage 10 (report).
2. Register a NEW Forge app for Kept, put its id in manifest.yml (currently a placeholder
   `00000000-0000-4000-8000-000000000000`; the lint gate lints a temp copy with the K1 spike id),
   deploy to development, `forge eligibility`, install on the test site.
3. Live checks: seeder on a scratch project, first-event-after-install recompute-on-read, the
   JQL `issue.property[kept].state = "SLIPPED"`, the three Rovo actions in Promise Keeper.
4. README / submission copy / demo script (not written yet).
