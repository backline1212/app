# TDR-0252: Compact workspace menu, AI tabs and settings-only connections

Date: 2026-11-28
Status: Proposed

## Decision

- The workspace menu opens on the current workspace and the list. "New workspace" is one row that
  opens a larger create view; it is no longer open by default.
- Integrations and AI are reached from the settings menu. The daily menu's Tools group keeps the
  browser extension.
- MCP server and API keys are tabs of AI, with usage under Overview. Their addresses are
  unchanged.

## Consequences

- A fuller AI assistant is being built separately (`feat/backline-ai-assistant`) and folds the
  MCP page into AI. These tabs are navigation only and are expected to give way to it.
