# TDR-0257: The dashboard records for comments written in the preview

Date: 2026-11-29
Status: Proposed

## Context

The preview is a frame on another origin with no `allow` attribute, and the dashboard's
Permissions-Policy lets only its own origin use the microphone and screen. "Record screen"
and "Voice note" in that frame were refused.

## Decision

- A framed widget asks its parent to record. The dashboard shows its own bar, and nothing
  starts until Start is pressed there. The finished file is posted to that frame only, and
  the widget attaches it as before.
- The dashboard accepts requests only from the preview frame at the frame's origin. If no
  parent answers in 1.5 seconds, the widget records itself.
- No change to the Permissions-Policy and no `allow` attribute, so the reviewed website's
  scripts are never given the microphone or screen.

## Consequences

- The reviewed website runs in the frame that receives the file, so its scripts could read
  a recording the member chose to make for it, as they can read other attachments there.
- A website's own script can make the bar appear; it can't start a recording.
- Direct review links and the extension are unchanged.
