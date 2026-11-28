# TDR-0246: Setup list, comment ticket rows and the empty ticket screen

Date: 2026-11-28
Status: Proposed

## Context

Clickable prototypes were reviewed on 2026-11-28 (`backline-design`, branch
`design/comment-panel-redesign`, folder `design/redesign/`). Four designs were chosen to build:
comments as ticket rows, a large centred empty screen for ticket lists, one spacing scale for the
ticket page header, and a quiet setup list on the dashboard in place of the Get started card.

## Decision

### New workspaces start empty (amends F7 and TDR-0236)

- `create_workspace` no longer seeds the Example Project. Workspaces that already have one keep
  it, and the code that reads and marks legacy sample projects is unchanged.
- While a workspace has no projects at all, an owner or admin sees only the page header and the
  setup list: no waiting list, filters or "new project" card.

### Setup list

- Four rows: add a project, get feedback, invite a teammate, connect a tool (optional, not
  counted). Each row opens in place.
- It reuses the existing flows: the New project dialog (with the typed address filled in), the
  review link and Share dialog, the invite API and Invite dialog, and the integration connect form.
- "Copy review link" copies an active link to the clipboard. With no active link the row offers
  "Create review link", which opens Share.
- "Hide setup" folds the list to one line. Dismiss appears only once the three counted steps are
  done, and "Setup complete" is shown only in a browser that saw the list unfinished.
- A card dismissed before this change stays dismissed while the workspace has projects.
- Fold and dismiss are interface preferences kept in the browser.

### Comments in the project panel

- The list is lanes by status (or by page) of one-line ticket rows. Resolved and Won't fix start
  folded; filtering opens every lane.
- A row offers the next status and a menu (move, delete) to editors and managers.
- The status chips, the Comfortable/Compact choice and the "no grouping" choice are removed.
  Rows no longer show the screenshot, attachments, tags or device icon; the detail still does.
- The detail has previous and next, following the list's order.

### Ticket pages

- The title carries the filtered count and the summary line is one sentence. Filters sit in one
  bar.
- An empty list shows a large scene, the existing actions and, when nothing is filtered, three
  links: unassigned tickets, projects and activity.

No API or schema change.

## Consequences

- New owners no longer have example comments to explore before adding a project.
- First feedback still counts any comment on a real project, including the team's own. Counting
  only client comments needs a new value from the API.
- Old `?display=compact` links open the normal list.
- Not built from the prototypes: dragging rows between lanes, keyboard J and K, the reordered
  comment detail, @mention and upload failure changes, and the notification, activity and browser
  switcher designs, for which no option was chosen.
