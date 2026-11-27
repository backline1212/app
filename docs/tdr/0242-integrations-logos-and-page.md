# TDR-0242: Provider logos and a searchable Integrations page

Date: 2026-11-28
Status: Proposed

## Context

Most providers on the Integrations page showed a coloured letter instead of a logo (only
Slack, ClickUp and Trello had bundled images). The page was a bordered table with empty cells,
and there was no way to search it or to show only what is connected.

Four tests in `backend/tests/test_integrations.py` failed before any change here: their setup
attached a made-up screenshot key, which comment creation now rejects.

## Decision

- Providers without a bundled logo show their own site icon, loaded through
  `https://www.google.com/s2/favicons`, with `referrerPolicy="no-referrer"`. If the image does
  not load, the old letter is shown. The generic webhook has a small bundled icon.
- Logos sit on a white tile so dark marks stay visible in the dark theme.
- The page has search, four views (All, Connected, Issue trackers, Notifications), one card per
  provider, and an empty state. An open connect form takes the full row. Escape closes an empty
  form and leaves a filled one open.
- The tests now upload a one pixel image before referring to it. The upload rule itself is unchanged.

No API, schema or permission change.

## Consequences

- The browser contacts Google to fetch seven icons. Google sees the viewer's IP address and the
  provider's domain, not the workspace or page. If that is not acceptable, bundle each logo file
  under `apps/web/src/assets/icons/` and set `logo` in `providers.ts`; the code already prefers it.
  Check each brand's usage rules before bundling.
- If the icon service is blocked, the page falls back to letters.
- Live connections to Slack, GitHub and the other providers were not tested; they need real
  webhook links and tokens.
