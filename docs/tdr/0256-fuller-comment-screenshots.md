# TDR-0256: Fuller comment screenshots from a separately loaded renderer

Date: 2026-11-28
Status: Proposed

## Context

The widget's own renderer draws the page through an SVG image, which cannot load anything.
Pictures and logos came out blank, and on some sites no picture was made at all.

## Decision

- Add `modern-screenshot` (MIT), which inlines styles, pictures and fonts. It is built as
  `dist/capture.js` and loaded from the API origin only when a screenshot is needed, so
  `sdk.js` stays within 40 KB gzipped (about 37.8 KB; `capture.js` about 9.9 KB).
- Capture starts when the composer opens. Each picture or font may take 5 seconds and the
  whole capture 12; after that, or if the file cannot load, the previous renderer's
  picture is used.
- Content well below the screen is left out, which took a 2,100-element page from about 23
  to about 5 seconds.
- Privacy: content inside `data-backline-private` is not copied, frames are not drawn, both
  are painted over, and values typed into fields are removed.
- The browser extension keeps the previous renderer and its native capture. It may not run
  remote code.

## Consequences

- A snippet site whose Content-Security-Policy allows the API origin in `script-src` already
  allows the new file.
- Pictures or fonts served from another origin without permission stay blank.
- Frames, including embedded video, show as a plain block.
- The renderer is loaded into the reviewed page and sets `window.__backlineCapture`.
