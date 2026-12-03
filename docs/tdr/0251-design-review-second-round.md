# TDR-0251: Second round of the preview design review

Date: 2026-11-28. Amends TDR-0249.

## Context

Review of TDR-0249: the setup tick looked off centre, the integration cards pale, and the
search and filters sat far apart inside an empty box.

## Decisions

- The setup tick is a drawing centred on its circle, not a rotated border.
- Integration cards show the provider's colour at full strength with the logo centred on
  white and flat rings behind it. No gradients.
- Integrations filters are underlined tabs with counts, as on Projects, with the search
  field at the end of the same line. The surrounding box is gone.

## Verification

- Web type check, lint and build.
- Edge, with made-up API data: the tick measured within 1% of centre; cards, open form,
  dark theme and 390px width; the Notifications tab shows 4 and search narrows to 1.
- Not verified: against a real API, other browsers, screen readers, the apps/e2e suite.
