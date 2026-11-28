import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";

import { qk } from "../../lib/query-keys";
import * as mcpApi from "../mcp/api";
import { useCopy } from "../mcp/use-copy";
import type { WorkspaceOut } from "../workspaces/api";
import * as assistantApi from "./api";

const API_ADDRESS = mcpApi.MCP_SERVER_URL.replace(/\/mcp$/, "");

const IS_WINDOWS = navigator.userAgent.includes("Windows");

/** One file to double-click: a batch line that runs the rest of itself as Python
 * (`-x` skips that first line). */
function startFile(script: string, key: string): string {
  const first = `@python -x "%~f0" --url ${API_ADDRESS} --key ${key} & pause & exit /b`;
  return `${first}\n${script}`.replace(/\r?\n/g, "\r\n");
}

function download(filename: string, content: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type: "text/x-python" }));
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/** The two ways to power Backline AI (docs/tdr/0250): the member's own computer, or
 * their own Claude API key. Backline supplies no model. */
export function AssistantSetup({ workspace }: { workspace: WorkspaceOut }) {
  const queryClient = useQueryClient();
  const queryKey = qk.assistant(workspace.id);
  const { copied, copy } = useCopy();
  const [command, setCommand] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState<assistantApi.AssistantModel>("claude-opus-5-5");
  const state = useQuery({ queryKey, queryFn: () => assistantApi.getAssistant(workspace.id), refetchInterval: 5_000 });
  const refresh = () => queryClient.invalidateQueries({ queryKey });
  const data = state.data;

  // Read only: the connector only looks things up; approved changes run as you, here.
  const connectorKey = async () => {
    const issued = await mcpApi.createMcpToken(workspace.id, { label: "Backline AI connector", agentHint: "claude", access: "read", expiresInDays: 90 });
    void queryClient.invalidateQueries({ queryKey: qk.mcpTokens(workspace.id) });
    return issued.token;
  };
  const start = useMutation({
    mutationFn: async () => {
      // The script first, so a failure there doesn't leave an unused key behind.
      const file = await assistantApi.getConnectorScript(workspace.id);
      download("Start Backline AI.cmd", startFile(file.content, await connectorKey()));
    },
  });
  const script = useMutation({
    mutationFn: () => assistantApi.getConnectorScript(workspace.id),
    onSuccess: (file) => download(file.filename, file.content),
  });
  const createKey = useMutation({
    mutationFn: connectorKey,
    onSuccess: (key) => setCommand(`python "$HOME/Downloads/backline_connector.py" --url ${API_ADDRESS} --key ${key}`),
  });
  const save = useMutation({
    mutationFn: () => assistantApi.saveApiKey(workspace.id, apiKey.trim(), model),
    onSuccess: async () => { setApiKey(""); await refresh(); },
  });
  const changeModel = useMutation({ mutationFn: (next: assistantApi.AssistantModel) => assistantApi.saveModel(workspace.id, next), onSettled: refresh });
  const remove = useMutation({ mutationFn: () => assistantApi.removeApiKey(workspace.id), onSettled: refresh });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (apiKey.trim()) save.mutate();
  }

  const connectorError = start.error ?? script.error ?? createKey.error;
  const keyError = save.error ?? changeModel.error ?? remove.error;

  return (
    <div className="bl-ai-engines">
      {state.isError && (
        <p role="alert" className="bl-error">{state.error.message} <button type="button" className="bl-quiet" onClick={() => void state.refetch()}>Try again</button></p>
      )}
      <section className="bl-ai-engine" aria-label="Use your computer">
        <header>
          <h2>Use your computer</h2>
          {data && <span className={`bl-ai-state is-${data.connector_online ? "ready" : "off"}`}>{data.connector_online ? "Connected" : "Not connected"}</span>}
        </header>
        <p>Claude Code on your computer answers, signed in as you. No API key needed. It needs Python and Claude Code installed, and the connector window left open.</p>
        {IS_WINDOWS && (
          <ol>
            <li>
              Download your start file. It holds a new read-only Backline API key (90 days).
              <br />
              <button type="button" className="bl-button" disabled={start.isPending} onClick={() => start.mutate()}>{start.isPending ? "Preparing…" : "Download start file"}</button>
            </li>
            <li>
              Open <strong>Start Backline AI</strong> from your Downloads. It is a program file, so your browser may ask
              whether to keep it, and Windows may warn you: choose <strong>More info</strong>, then <strong>Run anyway</strong>.
            </li>
            <li>Leave its window open while you use Backline AI. Next time, just open the same file.</li>
          </ol>
        )}
        {start.isSuccess && <p role="status">Downloaded. Keep the file private: it contains your key.</p>}
        <details open={!IS_WINDOWS}>
          <summary>{IS_WINDOWS ? "Use a terminal instead" : "Start it from a terminal"}</summary>
          <ol>
            <li>
              Download the connector.
              <br />
              <button type="button" className="bl-quiet" disabled={script.isPending} onClick={() => script.mutate()}>Download connector</button>
            </li>
            <li>
              Create its Backline API key (read only, 90 days) and copy the command.
              <br />
              <button type="button" className="bl-quiet" disabled={createKey.isPending} onClick={() => createKey.mutate()}>{createKey.isPending ? "Creating…" : "Create key and command"}</button>
            </li>
            <li>Run the command in a terminal. After the first time, running the file without anything after it is enough.</li>
          </ol>
          {command && (
            <div className="bl-mcp-client">
              <div className="bl-code-actions">
                <span className="bl-mono">Shown once. It contains your key.</span>
                <button type="button" className="bl-quiet" onClick={() => void copy("command", command)}>{copied === "command" ? "Copied" : "Copy command"}</button>
              </div>
              <pre className="bl-code">{command}</pre>
            </div>
          )}
        </details>
        {connectorError && <p role="alert" className="bl-error">{connectorError.message}</p>}
      </section>

      <section className="bl-ai-engine" aria-label="Use your Claude API key">
        <header>
          <h2>Use your Claude API key</h2>
          {data && <span className={`bl-ai-state is-${data.api_key_hint ? "ready" : "off"}`}>{data.api_key_hint ? "Key saved" : "No key"}</span>}
        </header>
        <p>Works without anything running on your computer. Anthropic bills the key&apos;s owner. Some Claude plans include monthly API credits: claim them in your claude.ai billing settings, then create a key in the Claude Console.</p>
        <p>Backline stores the key encrypted, uses it only for your own chat, and sends the ticket text it looks up to Anthropic.</p>
        {data?.api_key_hint ? (
          <>
            <p>Saved key ending <strong>{data.api_key_hint}</strong></p>
            <form onSubmit={(event) => event.preventDefault()}>
              <select className="bl-select" aria-label="Model" value={data.model} disabled={changeModel.isPending} onChange={(event) => changeModel.mutate(event.target.value as assistantApi.AssistantModel)}>
                {assistantApi.MODELS.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
              <button type="button" className="bl-quiet bl-int-danger" disabled={remove.isPending} onClick={() => remove.mutate()}>Remove key</button>
            </form>
          </>
        ) : (
          <form onSubmit={submit}>
            <input type="password" autoComplete="off" className="bl-input" aria-label="Claude API key" placeholder="sk-ant-…" value={apiKey} onChange={(event) => setApiKey(event.target.value)} />
            <select className="bl-select" aria-label="Model" value={model} onChange={(event) => setModel(event.target.value as assistantApi.AssistantModel)}>
              {assistantApi.MODELS.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
            <button type="submit" className="bl-button" disabled={!apiKey.trim() || save.isPending}>{save.isPending ? "Checking…" : "Save key"}</button>
          </form>
        )}
        {keyError && <p role="alert" className="bl-error">{keyError.message}</p>}
      </section>
    </div>
  );
}
