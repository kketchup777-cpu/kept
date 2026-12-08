# Kept privacy notice

Updated 2026-12-09 for the production Jira app, v2.1.0. `forge eligibility -e production` reports this version eligible for Runs on Atlassian. Kept has no external remotes, analytics, tracking cookies or external AI calls.

## What Kept reads and stores

Kept reads Jira issues, links, Fix Versions and release dates. The issue panel checks the description and up to 100 comments visible to the signed-in user for promised dates. It parses that text in memory; it does not save a separate copy of the comment thread or description.

Kept stores the following in Forge storage for your installation:

- **Promise:** customer and development issue IDs, keys and project IDs; a customer label (typed or taken from the issue summary, up to 120 characters); promised date; commitment excerpt (up to 280 characters); original Fix Version ID, name and plan date; and the recorder’s Atlassian account ID and recording time.
- **Status and history:** the latest verdict and up to 20 changes per promise, including version names, dates, slip days and whether the change triggered an alert.
- **Bookkeeping:** promise lookup indexes, sample issue and version IDs, which versions were reused, sample link references and the hourly sweep’s progress.

Separately, Forge operational logs can contain issue or version IDs, counts and error messages.

On each customer ticket with a promise, Kept writes a Jira issue property, `kept`, containing only `{ state, slipDays, count }`. Anyone who can read the ticket can read this summary, even if they cannot open the development issue. Jira indexes `state` and `slipDays` for search.

## Who can see promise details

The panel, project ledger and Rovo actions check the viewer’s Jira access. A customer ticket the viewer cannot open can contribute to counts and impact estimates, but Kept does not list its promise details. If the customer ticket is visible but the development issue is not, the panel shows the status as **UNKNOWN** and hides the plan and its history. Kept refreshes stored verdicts and Jira properties as the app when views load, on Jira events and during the hourly sweep.

Recording or removing a promise requires the Jira **Edit Issues** (`EDIT_ISSUES`) permission on the customer ticket, checked as the signed-in user. Browse access alone lets a person see the panel but not change which promises a ticket holds.

Promise Keeper's three Rovo actions (`actionVerb: GET`) never edit Jira issues, versions, or comments. Like the panel, they may refresh Kept's own status property and history on read.

If you use **Promise Keeper**, Atlassian Rovo processes the conversation and the facts Kept returns under Atlassian’s terms. A draft can include the saved commitment excerpt. Kept does not post the draft or send emails; alerts appear in promise history.

## Sample workspace and Reset

Only a project admin can use **Seed sample workspace** or **Reset sample** in the project ledger. Seed creates four Jira issues with `[Kept sample]` in their summaries, adds links and comments, and records one example promise. Sample dates are computed from the day you seed (promise and 4.2 on that day + 14, 4.3 35 days later). Seed and Reset are the only features that use the `manage:jira-project` scope, to create and delete the sample Fix Versions. Seed reuses project versions with matching names and creates any missing ones.

**Reset sample recreates the demo; it does not leave the project empty.** Kept deletes the issues and versions it tracked as its own, then removes promises bound to a tracked sample issue on either side. This includes a promise on a real customer ticket bound to a sample development issue: the real ticket stays, but its promise is removed and its `kept` property is refreshed. Edits and comments on deleted sample issues are lost. Kept then seeds fresh issues with new Jira keys and records the starter promise again. Reused team versions keep their existing dates; Reset does not restore those dates. Use a test project and avoid assigning sample-created versions to real work.

## Removing data without reseeding

- **One promise:** choose **Remove promise**, then **Confirm remove**, on the customer issue panel (you need Edit Issues permission on that ticket). This deletes its Forge record, history, verdict and index entries. Kept updates the Jira property for any remaining promises or removes it after the last one. The Jira issue and original comment or description stay.
- **Sample Jira items:** there is no delete-only sample button. To leave no demo issues or versions, remove the associated promises first, then delete the sample issues and sample-created versions in Jira. Keep any reused team versions.
- **Uninstall:** Kept loses access to the site. Atlassian’s Forge retention policy governs stored app data; uninstall is not an immediate purge. Sample items and existing `kept` properties can remain in Jira. A property can be deleted through the Jira REST API or by deleting its issue.

## Contact

Open an issue on the project’s GitHub repository or contact the entrant through the Codegeist 2026 submission page. Do not include private ticket text in a public issue.
