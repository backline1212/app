# TDR-0255: The preview follows redirects that only change the origin

Date: 2026-11-28
Status: Proposed

## Context

On a link's preview origin, a redirect on the reviewed site is handed back to the browser as a
path (TDR-0040). A project saved as `example.com` whose site redirects to `www.example.com`
got back the same path it asked for, so the preview looped until the browser gave up, while
the address check reported that the page loads.

## Decision

- When a redirect stays on the reviewed site (apex/www, or http to https) and keeps the path
  and query, the proxy follows it itself, checking each address as before and keeping each
  hop's cookies. At most five hops.
- Every other redirect is handed to the browser as before.

## Consequences

- Existing projects work without changing their saved address.
- Such a site costs one extra request upstream for each proxied file.
