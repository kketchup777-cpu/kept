# Kept privacy notice

Last updated 2026-12-09. Applies to the Kept Forge app for Jira as built from this repository.

## Summary

- Kept runs entirely on Atlassian's Forge platform. It has no `remotes`, no
  `permissions.external`, and makes no network calls outside Atlassian. `forge eligibility`
  reports the current development build (v2.0.0) as eligible for **Runs on Atlassian**.
- Kept stores data in two places only: the app's Forge storage (`storage:app`), and one Jira
  issue property named `kept` on customer tickets that hold a promise.
- Kept calls no AI model. It sends no analytics or telemetry and sets no cookies. It shares
  nothing with third parties.

## What Kept reads from Jira

Kept reads through the Jira REST API inside your site, mostly as the signed-in user (`asUser`),
so it sees only what that user can see:

- the issue in context, its issue links and its Fix Versions;
- versions of the related projects, including their release dates;
- comments and the description of a customer ticket, to suggest a promised date. The text is
  parsed in memory while the panel loads. Only the excerpt a user confirms is stored.

Events and the hourly sweep read as the app (`asApp`) so they can refresh promises when no user
is present. Their results are shown to a user only after that user's own permissions are checked.
A promise on a ticket you can't open is counted, never shown.

## What Kept stores

**Forge storage** (hosted by Atlassian, scoped to the installation):

| Data | Contents |
| --- | --- |
| Promise record | customer issue ID and key; customer label (a name the user typed, or the ticket summary, at most 120 characters); promised date; quoted commitment (at most 280 characters, entered or confirmed by a user); dev issue ID and key; Fix Version ID and name at the time of recording; Atlassian account ID of the user who recorded it; time recorded |
| History | up to 20 entries per promise: time, previous and new version name and date, state, slip days, and whether it counted as an alert |
| Last verdict | the most recent computed state for each promise |
| Lookup indexes | keys mapping issue and project IDs to promise IDs |
| Metadata | the sample workspace's created item IDs per project; the sweep's cursor |

**Jira issue property** `kept` on each customer ticket that holds a promise:
`{ state, slipDays, count }`. Jira indexes `state` and `slipDays` for JQL, so people and apps that
can read the ticket can see this summary and search on it. The property is deleted when the ticket
no longer holds a promise.

## What Kept writes to Jira

- The `kept` issue property described above.
- Only when a project administrator chooses **Seed sample workspace**: sample versions, issues,
  issue links and comments in that project, all marked `[Kept sample]`. **Reset sample** removes
  only the items Kept created.

Kept does not edit your issues, versions or comments in any other way. Alerts are kept in the
promise history shown in Kept. Kept doesn't send emails, notifications or Jira comments.

## Rovo

The Promise Keeper agent's conversation is processed by Atlassian Rovo under Atlassian's own terms.
Kept's three agent actions are read-only. They run as the asking user, and return promise facts
only for tickets that user can open.

## Deleting data

- **Remove promise** in the issue panel deletes that promise's record, history, last verdict and
  index entries, and updates or removes the ticket's `kept` property.
- **Reset sample** removes the sample items and the promises bound to them.
- Uninstalling Kept removes the app's access. Atlassian then handles the app's Forge storage under
  its Forge data retention policy. `kept` properties already written to issues stay in Jira
  until they are deleted through the Jira REST API or the issue is deleted.

## Contact

Questions about this notice: open an issue on the project's GitHub repository, or contact the
entrant through the Codegeist 2026 submission page.
