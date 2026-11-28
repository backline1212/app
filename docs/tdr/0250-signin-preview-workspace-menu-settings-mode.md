# TDR-0250: Sign-in preview, workspace menu and settings mode

Date: 2026-11-28
Status: Proposed

## Context

Three options each were prototyped (`backline-design`, branch
`design/signin-workspace-options`). Chosen: sign-in A, new workspace A, workspace B.

## Decision

- The sign-in page's right side is a looping preview of one comment going from pin to fix on a
  flat ink panel. It names nobody. It can be paused, and reduced motion shows the finished state.
- The workspace menu shows the new workspace field at once, with a mark and address preview, and
  a room code can be entered there. A request that needs approval says so in place.
- On General, Team, Joining, Client branding, Billing, Integrations, MCP server and API keys,
  the left menu becomes a settings menu with "Back to projects". The daily menu replaces its
  Team, Billing and Settings entries with one "Workspace settings" link; Tools stay.
- Settings is three pages (`?section=joining|branding`, otherwise General) in one narrow column.
  Joining also sends email invites.
- Team, Billing, Integrations, MCP server and API keys keep their page content.

No API, schema or permission change.

## Consequences

- Reaching Team or Billing from the daily menu takes one extra click.
- Integrations, MCP server and API keys are listed in both menus, and opening one switches to
  the settings menu.
