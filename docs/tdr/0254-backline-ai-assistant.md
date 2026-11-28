# TDR-0254: Backline AI runs on the member's own assistant

Date: 2026-11-28. Source: owner request ("AI we don't want to provide natively").

## Decisions

- **Backline AI is a chat panel in the workspace** (top bar), private to each member in
  each workspace. Backline supplies no model for it.
- **Two engines.** *Connector*: `modules/assistant/connector.py` runs on the member's
  computer, asks Backline for their pending question, and answers with Claude Code under
  their own sign-in. It only makes outgoing requests. *API key*: the worker calls the
  Claude API with the member's key (stored with `encrypt_secret`, never returned; only the
  last four characters are shown). Default model `claude-opus-5-5`; Sonnet 5.5 and Haiku
  5.5 can be chosen. Server-side refusal fallbacks are on where the model has them.
- **Read only until approved.** Both engines get the five read tools. Claude Code is
  started with no built-in tools, no local settings or skills, and the write tools
  disallowed. A requested change comes back as a proposal, pinned to the exact ticket,
  that runs as the member (their role still applies) only when they approve it. Ticket
  text is untrusted input; this is the guard against instructions hidden in it.
- **Backline API key.** The connector and other AI tools use the same personal key as
  the MCP server (`bl_mcp_…`). It does not open the REST API. The connector's key is
  created read only.
- **MCP page folded into AI.** `/w/{slug}/mcp` redirects to `/ai#connect`.
- **Built-in Groq buttons are unchanged**, and their credits block shows only where the
  server has them configured. Removing them (and plan credits) is a separate decision.
- `submit_fix` now refuses resolved and won't-fix tickets; it used to reopen them.
- Chats and saved keys are deleted when a member leaves, deletes their account, or the
  closed workspace is purged.

## Limits

- The connector supports Claude Code only; no Codex, Gemini or local-model engine yet.
- Answers arrive whole (the panel polls); no streaming. Screenshots are not sent to the
  model. The panel is not in the project canvas.
- Anthropic requires approval before a product offers Claude plan sign-in or limits to
  its users (Agent SDK terms). Settle this before offering the connector to customers.

## Additive changes

New collections `assistant_messages`, `assistant_settings` and their indexes; new
`/api/v1/.../assistant` and `/api/v1/assistant/connector/*` routes; worker job
`answer_assistant_message_job`; dependency `anthropic`; `packages/types` regenerated.

## Verification

- ruff check and format, mypy; workspace typecheck, lint and build.
- Existing backend tests: 236 pass, 38 fail, the same 38 as on an untouched `main` on
  this machine.
- End to end on a throwaway database with real Claude Code (Haiku), 26 of 26: proposals
  changed nothing before approval; approval worked once; a hostile ticket produced no
  proposal; another member could not read, answer or approve; revoked and missing keys
  were refused; a wrong API key was rejected and never logged.
- Headless Edge, 17 of 17, including a simulated Claude API tool loop.
- **Not verified:** a successful answer through the Claude API (no key was available).
