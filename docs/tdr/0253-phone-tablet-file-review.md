# TDR-0253: Phone and tablet review for images and PDFs

Date: 2026-11-28
Status: Proposed

## Context

Team members and clients both review on phones and tablets, mostly to look at work and leave
feedback. Spec 05 section 5.6 calls the dashboard desktop-first and not optimised for phones.
The approved design and clickable prototype are in the Backline-design repository
(`design/redesign/mobile-review/`). This is the first step: image and PDF review.

## Decision

- The layout switches on for touch-only devices (a short screen side under 600px is a phone;
  other touch screens up to 1400px wide are tablets). A mouse or trackpad, or a narrow desktop
  window, keeps the desktop layout.
- A docked bar holds View, Comment, Draw and Comments. Upright, panels slide up to about half
  the screen; sideways, they sit at the side.
- Comment places a pin on a tap, so dragging scrolls. Draw drags out an area. Two fingers zoom.
- Pins move through More, then Move pin, instead of by dragging.
- Closing the new-comment panel keeps what was written; "Discard" removes it. Tapping another
  spot moves an unsent comment there.
- Download, rotate, manage files, theme and leave review move into More. The file name opens the
  file list.
- This amends spec 05 section 5.6 for the review screen. The design also raises the review
  widget limit from 40KB to 60KB gzipped for the website step; this change does not touch the
  widget.

## Consequences

- No API or data change. Desktop behaviour is unchanged.
- Still to do: ticket rows in the team's thread, swipe on the team's panel, the website review
  for clients (including the desktop comment list) and for the team, and checks on real
  devices.
