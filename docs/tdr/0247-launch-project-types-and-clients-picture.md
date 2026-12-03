# TDR-0247: First launch project types, and the Clients empty picture

Date: 2026-11-28
Status: Proposed

## Decision

- The first launch offers Website, Images and PDF. Web app and mobile app (app screens) come with
  the second launch. The setup list, the New project dialog and the project type tabs follow
  `apps/web/src/lib/launch-project-types.ts`.
- Projects already created as a web app or mobile app keep working, and their tab shows while any
  exist. It offers no "new" card.
- The Clients empty screen uses a larger drawing with even proportions, in the same frame as the
  empty ticket screen.

## Consequences

- Only the dashboard changes. The API still accepts the `webapp` and `mobile` variants, so the
  MCP server or a direct request can create one. Rejecting them needs an API change if the limit
  must be enforced.
