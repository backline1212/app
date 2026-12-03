# TDR-0249: Design review changes to the preview screens

Date: 2026-11-28. Amends TDR-0245 (move window) and TDR-0246 (setup list).

## Context

A review of the redesign preview asked for clearer, less text-heavy screens.

## Decisions

| Area | Change |
|---|---|
| Setup list | Copying the review link completes "Get your first feedback" (remembered in this browser); a real comment still does too. Solid tick and a "Done" label. The row stays open before "Setup complete" replaces the list. |
| Connect form | Numbered steps beside a picture of the result, drawn with grey bars so it shows no made-up content. |
| Integrations | Larger cards tinted with the provider's colour; the whole card opens the form. |
| Account, Security | Password, signed-in devices and account deletion as separate cards. |
| Notifications | One dark card at the bottom right for every kind; only the icon is coloured. |
| Clients | The pointed-at row gets a dark outline and a dark Share button. |
| Projects | Types are underlined tabs; status filters are chips with their colour. The separate colour legend is gone; progress bar segments name themselves on hover. |
| Project menu | Three quick actions, a two-column grid, then move, archive and delete. "Manage share links", "Rename project" and "Duplicate project" are shortened. Reasons show beside unavailable rows only. |
| Move window | From and to workspaces, client choices as cards, what moves and changes as short tiles. With no destination: a picture and "Create a workspace". |
| Sign-up and reset | Caps Lock pill; password meter lists the four things it counts. |

## Verification

- Web type check, lint and build.
- Edge, on the running preview page with every API request answered by made-up data:
  screenshots of each screen, light and some dark, one narrow width; copying the link puts
  it on the clipboard, shows 3 of 3, and "Setup complete" after reload.
- Not verified: against a real API, other browsers, screen readers, the apps/e2e suite.
