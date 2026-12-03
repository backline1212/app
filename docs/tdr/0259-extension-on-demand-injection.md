# TDR-0259: Extension injects on demand instead of running on every site

Date: 2026-12-03. Supersedes the injection parts of TDR-0227 and TDR-0232.

## Problem

The extension kept being rejected by the Chrome Web Store. 0.5.14 (reason not given),
0.5.15 (automated review: `scripting` "requested but not used"), 0.5.16 (dropped
`scripting`). The common thread is a `<all_urls>` **content script**: the manifest
injected `content-script.js` into every page the user visited, even though the extension
only ever acts on a site the user opens for review from Backline's dashboard. A content
script that loads everywhere, sets up polling timers and can talk to a remote server is
exactly what a review flags as a broad, hard-to-justify footprint, and it keeps making
individual permissions look unused relative to how widely the extension runs.

## Decision

Run on a page only when the user chooses to.

- The manifest now declares one static content script, on the **dashboard origin only**
  (`https://backline-qa.vercel.app/*`, set from `BACKLINE_DASHBOARD_BASE_URL` at build
  time). That instance is just the bridge (`installDashboardBridge`) the dashboard uses
  to reach the extension for "Open with extension". It touches no other site.
- The review/annotation content script is placed on demand with
  `chrome.scripting.executeScript` into the one tab the user opens for review:
  - `native-review.ts` injects it when a review launches into an existing tab, and a
    new `chrome.tabs.onUpdated` listener re-injects it whenever a tab that holds a review
    session finishes loading a document (the launch navigation, or a link the reviewer
    follows on the site). The script starts itself from the stored session, so the
    toolbar returns on each page. The old "reload the tab to load the content script"
    fallback is gone - injection reaches a pre-existing tab directly, with no reload.
  - The popup's "Add comment" / "Draw region" injects it into the active tab before
    activating.
- `scripting` is back in `permissions`, now genuinely used, and `<all_urls>` host access
  is used for that injection and for `tabs.captureVisibleTab`. `storage` is unchanged.
  `web_accessible_resources` still carries only the packaged `main-world.js` diagnostics
  script.

Net effect: the extension runs on no third-party site until the user starts a review
(or clicks the popup on a site), which is both the honest single purpose and a far
smaller, more defensible footprint for review.

## Trade-off

Standalone popup annotations no longer survive a full-page navigation (the script is not
re-placed because there is no review session for that tab); the reviewer clicks the popup
again on the new page. Native reviews are unaffected - their session drives re-injection.

## Verification

Real Chromium (persistent context, `--load-extension`, under Xvfb), production-shaped
build against a local stack:

- A site opened directly, with no review, has **no** Backline content script or toolbar
  (0 `[data-backline-root]`).
- "Open with extension" through the dashboard bridge returns `ready: true`; the review
  tab shows the native toolbar (`data-backline-extension-review="active"`).
- Reloading the review tab re-injects the toolbar (the `onUpdated` path).
- Comment mode opens the composer on a page click.
- Extension lint, typecheck; web lint/typecheck/build.

## Chrome Web Store

Package `apps/web/public/backline-extension-0.5.17.zip`, 70069 bytes, SHA-256
`3b550e86b99a1369cce968c22e6bcbce24291ec510655aedd94417a16abd2f41`. Permissions
`storage`, `scripting`, host `<all_urls>`. In the Privacy practices tab, add a `scripting`
justification (see the handoff doc) and keep `storage` and host justifications.
