import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";

import { ConfirmDialog } from "../../components/ConfirmDialog";
import { LoadingScreen } from "../../components/LoadingScreen";
import { formatRelativeTime } from "../../lib/date-format";
import { qk } from "../../lib/query-keys";
import type { WorkspaceOut } from "../workspaces/api";
import * as mcpApi from "./api";
import { useCopy } from "./use-copy";
import { MCP_CLIENTS, MCP_CLIENT_BY_ID, MCP_TOOLS, TOKEN_PLACEHOLDER } from "./clients";

// The "connect your own AI tools" part of the AI page. A real Backline-hosted MCP server (docs/implementation/slack-ai-mcp-architecture.md
// §2, TDR-0046) - no OAuth dance, since Backline has no app-review relationship with
// any of these tools. A member mints a personal access token here and pastes it into
// their own tool's MCP config; the agent then works on this workspace's tickets as
// that member, within the token's access and the member's role.
export function McpConnections({ workspace }: { workspace: WorkspaceOut }) {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [label, setLabel] = useState("");
  const [access, setAccess] = useState<mcpApi.McpAccess>("read_write");
  const [expiry, setExpiry] = useState<mcpApi.McpExpiry>(90);
  const [revealed, setRevealed] = useState<mcpApi.McpTokenIssued | null>(null);
  const [revokeCandidate, setRevokeCandidate] = useState<mcpApi.McpTokenOut | null>(null);
  const revealRef = useRef<HTMLDivElement>(null);
  const { copied, copy } = useCopy();

  const clientId = searchParams.get("client");
  const client = MCP_CLIENT_BY_ID.get((clientId ?? "claude") as mcpApi.AgentHint) ?? MCP_CLIENTS[0];
  const chooseClient = (id: string) => {
    const next = new URLSearchParams(searchParams);
    next.set("client", id);
    setSearchParams(next, { replace: true });
  };

  const queryKey = qk.mcpTokens(workspace.id);
  const tokens = useQuery({ queryKey, queryFn: () => mcpApi.listMcpTokens(workspace.id) });
  const invalidate = () => queryClient.invalidateQueries({ queryKey });

  const create = useMutation({
    mutationFn: () =>
      mcpApi.createMcpToken(workspace.id, { label: label.trim() || `My laptop - ${client.name}`, agentHint: client.id, access, expiresInDays: expiry }),
    onSuccess: (issued) => {
      setLabel("");
      setRevealed(issued);
      void invalidate();
      requestAnimationFrame(() => revealRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    },
  });
  const revoke = useMutation({
    mutationFn: (tokenId: string) => mcpApi.revokeMcpToken(tokenId),
    onSuccess: () => {
      setRevokeCandidate(null);
      void invalidate();
    },
  });

  function handleCreate(event: FormEvent) {
    event.preventDefault();
    // An empty name uses the suggested one shown in the field.
    create.mutate();
  }

  const token = revealed?.token ?? TOKEN_PLACEHOLDER;
  const snippets = client.snippets(mcpApi.MCP_SERVER_URL, token);
  const activeTokens = (tokens.data ?? []).filter((item) => !item.revoked_at);

  return (
    <section id="connect" className="bl-ai-connect" aria-label="Connect your other AI tools">
      <h2 className="bl-ai-section-title">Use Backline from your other AI tools</h2>
      <p>
        Create a Backline API key and add it to Claude Code, Cursor, Codex, Antigravity or any MCP client. That tool
        can then read open feedback, get a brief for any ticket, reply and move fixes to review. The key works for
        these AI connections only; it doesn't open the rest of Backline's API.
      </p>

      <section className="bl-attention bl-int-section">
        <header>
          <h2>1. Create a Backline API key</h2>
          <span>Keys act as you, in {workspace.name}. Revoke one any time.</span>
        </header>
        <div className="bl-mcp-body">
          <form className="bl-mcp-form" onSubmit={handleCreate}>
            <input
              maxLength={200}
              placeholder={`My laptop - ${client.name}`}
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              className="bl-input"
              aria-label="Key name"
            />
            <div className="bl-segment" role="group" aria-label="Access">
              <button type="button" aria-pressed={access === "read_write"} onClick={() => setAccess("read_write")}>
                Read &amp; write
              </button>
              <button type="button" aria-pressed={access === "read"} onClick={() => setAccess("read")}>
                Read only
              </button>
            </div>
            <select className="bl-select" aria-label="Key expires" value={expiry ?? "never"} onChange={(event) => setExpiry(event.target.value === "never" ? null : Number(event.target.value) as 30 | 90 | 365)}>
              <option value="30">Expires in 30 days</option>
              <option value="90">Expires in 90 days</option>
              <option value="365">Expires in 1 year</option>
              <option value="never">Never expires</option>
            </select>
            <button type="submit" className="bl-button" disabled={create.isPending}>
              {create.isPending ? "Creating…" : `Create key for ${client.name}`}
            </button>
          </form>
          <p className="bl-mono">
            {access === "read_write"
              ? "Read & write: the agent can also reply on tickets, change status/priority and file tickets in connected trackers."
              : "Read only: the agent can list and read tickets and build implementation prompts, nothing else."}
          </p>
          {create.isError && (
            <p role="alert" className="bl-error">
              {create.error instanceof Error ? create.error.message : "Could not create a key."}
            </p>
          )}
          {revealed && (
            <div ref={revealRef} className="bl-int-secret">
              <strong>Your new key - copy it now, it won't be shown again</strong>
              <div className="bl-mcp-url">
                <input
                  readOnly
                  className="bl-input bl-mono"
                  value={revealed.token}
                  onFocus={(event) => event.target.select()}
                  aria-label="New key"
                />
                <button type="button" className="bl-quiet" onClick={() => void copy("token", revealed.token)}>
                  {copied === "token" ? "Copied" : "Copy key"}
                </button>
              </div>
              <p className="bl-mono">The setup below already includes it. Leaving this page hides it for good.</p>
              <div>
                <button type="button" className="bl-quiet" onClick={() => setRevealed(null)}>
                  Done
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      <section className="bl-attention bl-int-section">
        <header>
          <h2>2. Add Backline to your agent</h2>
          <span>Server: {mcpApi.MCP_SERVER_URL}</span>
        </header>
        <div className="bl-mcp-body">
          <div className="bl-mcp-clients">
            <nav className="bl-tabs" aria-label="MCP client">
              {MCP_CLIENTS.map((item) => (
                <button key={item.id} type="button" aria-pressed={item.id === client.id} onClick={() => chooseClient(item.id)}>
                  {item.name}
                </button>
              ))}
            </nav>
            <div className="bl-mcp-client">
              <p>{client.intro}</p>
              {!revealed && (
                <p className="bl-mono">
                  Showing {TOKEN_PLACEHOLDER} - create a key above and it's filled in here.
                </p>
              )}
              {snippets.map((snippet) => (
                <div key={snippet.label} className="bl-mcp-client">
                  <div className="bl-code-actions">
                    <span className="bl-mono">{snippet.label}</span>
                    <button
                      type="button"
                      className="bl-quiet"
                      onClick={() => void copy(snippet.label, snippet.code)}
                    >
                      {copied === snippet.label ? "Copied" : "Copy"}
                    </button>
                  </div>
                  <pre className="bl-code">{snippet.code}</pre>
                </div>
              ))}
              {client.install && revealed && (
                <div className="bl-code-actions">
                  <a className="bl-button" href={client.install.href(mcpApi.MCP_SERVER_URL, revealed.token)}>
                    {client.install.label}
                  </a>
                  <span className="bl-mono">Opens {client.name} with Backline pre-filled.</span>
                </div>
              )}
              <p>{client.after}</p>
            </div>
          </div>
        </div>
      </section>

      <section className="bl-attention bl-int-section">
        <header>
          <h2>What your agent can do</h2>
          <span>Every call acts as you and follows your workspace role.</span>
        </header>
        <div className="bl-mcp-body">
          <div className="bl-mcp-tools">
            {MCP_TOOLS.map((tool) => (
              <div key={tool.name} className="bl-mcp-tool">
                <strong>
                  {tool.name}
                  {tool.write && <span className="bl-scope-badge">write</span>}
                </strong>
                {tool.description}
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="bl-attention bl-int-section">
        <header>
          <h2>
            Your Backline API keys <span className="bl-count">{activeTokens.length}</span>
          </h2>
        </header>
        {tokens.isLoading && <LoadingScreen inline />}
        {tokens.isError && (
          <p role="alert" className="bl-error" style={{ margin: 16 }}>
            {tokens.error instanceof Error ? tokens.error.message : "Could not load your keys."}
          </p>
        )}
        {tokens.isSuccess && activeTokens.length === 0 && (
          <p className="bl-mono" style={{ padding: 16 }}>
            No keys yet.
          </p>
        )}
        <div className="bl-mcp-body" style={{ padding: 0, gap: 0 }}>
          {activeTokens.map((item) => {
            const writes = item.scopes?.includes(mcpApi.WRITE_SCOPE);
            return (
              <div key={item.id} className="bl-mcp-token-row">
                <div>
                  <strong>
                    {item.label}
                    <span className="bl-scope-badge">{writes ? "read & write" : "read only"}</span>
                    {item.agent_hint && (
                      <span className="bl-scope-badge">{MCP_CLIENT_BY_ID.get(item.agent_hint)?.name ?? item.agent_hint}</span>
                    )}
                  </strong>
                  <span className="bl-mono">
                    Created {formatRelativeTime(item.created_at)} ·{" "}
                    {item.last_used_at ? `last used ${formatRelativeTime(item.last_used_at)}` : "never used"} ·{" "}
                    {mcpApi.expiryLabel(item.expires_at, formatRelativeTime)}
                  </span>
                </div>
                <button
                  type="button"
                  className="bl-quiet bl-int-danger"
                  onClick={() => setRevokeCandidate(item)}
                  disabled={revoke.isPending}
                >
                  Revoke
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {revokeCandidate && (
        <ConfirmDialog
          title="Revoke key?"
          message={
            <>
              <p>Any agent using <strong>{revokeCandidate.label}</strong> loses access to Backline immediately.</p>
              {revoke.error && <p role="alert" className="bl-error">{revoke.error.message}</p>}
            </>
          }
          confirmLabel={revoke.isPending ? "Revoking…" : "Revoke key"}
          destructive
          pending={revoke.isPending}
          onCancel={() => { revoke.reset(); setRevokeCandidate(null); }}
          onConfirm={() => revoke.mutate(revokeCandidate.id)}
        />
      )}
    </section>
  );
}
