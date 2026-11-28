# TDR-0258: Find a website's pages and add several at once

Date: 2026-11-29
Status: Proposed

## Decision

- `POST /workspaces/{workspace_id}/projects/discover-pages` (`project:manage`, 10 a minute
  per member) reads robots.txt, sitemaps and the start page's links, and returns up to 200
  same-site pages with the `total` found and `partial` when a limit stopped the search.
- `POST /projects/{project_id}/pages/bulk` (`page:manage`, 10 a minute per member) adds up
  to 200 pages of the project's own site, skipping ones it has. Another site's address
  refuses the whole request.
- Every request uses the SSRF-guarded client. Limits: 5 MB per file after decompression,
  20 sitemaps, 5,000 addresses, 20 seconds each for the start page and the search. Nothing
  is rendered or run.

## Consequences

- No screen uses these yet. The New project screens wait for design approval.
- Sites without a sitemap show only the start page's links. Pages reached through buttons or
  a sign-in are missed.
- The search runs inside the web request.
