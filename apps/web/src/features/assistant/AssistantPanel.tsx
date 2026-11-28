import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { LoadingScreen } from "../../components/LoadingScreen";
import { XIcon } from "../../components/icons";
import { invalidateTicketsAndDashboard, qk } from "../../lib/query-keys";
import { useAssistantStore } from "../../stores/assistantStore";
import type { WorkspaceOut } from "../workspaces/api";
import * as assistantApi from "./api";

const SUGGESTIONS = ["What needs my attention today?", "Summarize the newest open ticket", "Draft a reply for ticket #1"];
const STATUS_LABELS: Record<string, string> = {
  todo: "To do", in_progress: "In progress", in_review: "In review", blocked: "Blocked", resolved: "Resolved", wont_fix: "Won't fix",
};

function ActionCard({ action, busy, onDecide }: { action: assistantApi.AssistantAction; busy: boolean; onDecide: (decision: "approve" | "dismiss") => void }) {
  const toClient = action.type === "reply_to_ticket" && action.visibility === "client";
  const title = action.type === "reply_to_ticket" ? "Post a reply" : action.type === "submit_fix" ? "Report a fix and move to In review" : "Update";
  return (
    <div className="bl-chat-action">
      <strong>{title} on {action.ticket_label}</strong>
      <span>{action.ticket_title}</span>
      {action.type === "reply_to_ticket" && (
        <span className={toClient ? "is-client" : undefined}>{toClient ? "The client will see this reply." : "Only your team will see this reply."}</span>
      )}
      {action.new_status && <span>Status: {STATUS_LABELS[action.new_status] ?? action.new_status}</span>}
      {action.priority && <span>Priority: {action.priority}</span>}
      {action.message && <blockquote>{action.message}</blockquote>}
      {action.preview_url && <span>Preview: {action.preview_url}</span>}
      {action.change_url && <span>Change: {action.change_url}</span>}
      {action.status === "proposed" ? (
        <div>
          <button type="button" className="bl-button" disabled={busy} onClick={() => onDecide("approve")}>Approve</button>
          <button type="button" className="bl-quiet" disabled={busy} onClick={() => onDecide("dismiss")}>Dismiss</button>
        </div>
      ) : (
        <span role="status" className={action.status === "failed" ? "bl-error" : undefined}>
          {action.status === "dismissed" ? "Dismissed. Nothing changed." : action.status === "running" ? "Applying…" : action.result}
        </span>
      )}
    </div>
  );
}

/** The member's private chat with Backline AI (docs/tdr/0250). Answers come from their
 * own computer or their own Claude API key, so the panel polls while one is pending,
 * showing the answer as far as it has been written.
 * It sits beside the page rather than over it as a dialog, so the work stays usable. */
export function AssistantPanel({ workspace, onClose }: { workspace: WorkspaceOut; onClose: () => void }) {
  const queryClient = useQueryClient();
  const queryKey = qk.assistant(workspace.id);
  const [draft, setDraft] = useState("");
  const [chosen, setChosen] = useState<assistantApi.AssistantEngine | null>(null);
  const logEnd = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  const state = useQuery({
    queryKey,
    queryFn: () => assistantApi.getAssistant(workspace.id),
    refetchInterval: (query) => query.state.data?.messages.some((m) => m.status === "pending" || m.status === "running") ? 800 : 10_000,
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey });
  const data = state.data;
  const messages = data?.messages ?? [];
  const waiting = messages.some((m) => m.status === "pending" || m.status === "running");
  const hasKey = Boolean(data?.api_key_hint);
  const online = Boolean(data?.connector_online);
  const engine = chosen ?? (online || !hasKey ? "connector" : "api");
  const ready = engine === "api" ? hasKey : online;

  const send = useMutation({
    mutationFn: (text: string) => assistantApi.sendMessage(workspace.id, text, engine),
    onSuccess: async () => { setDraft(""); await refresh(); },
  });
  const cancel = useMutation({ mutationFn: () => assistantApi.cancelAnswer(workspace.id), onSettled: refresh });
  const clear = useMutation({ mutationFn: () => assistantApi.clearChat(workspace.id), onSettled: refresh });
  const decide = useMutation({
    mutationFn: (input: { messageId: string; actionId: string; decision: "approve" | "dismiss" }) =>
      assistantApi.decideAction(workspace.id, input.messageId, input.actionId, input.decision),
    onSettled: () => { void refresh(); void invalidateTicketsAndDashboard(queryClient, workspace.id); },
  });

  const last = messages[messages.length - 1];
  useEffect(() => { logEnd.current?.scrollIntoView({ block: "end" }); }, [last?.id, last?.status, last?.text]);
  useEffect(() => { input.current?.focus(); }, []);
  const prompt = useAssistantStore((store) => store.prompt);
  const takePrompt = useAssistantStore((store) => store.takePrompt);
  useEffect(() => {
    if (!prompt) return;
    setDraft(prompt);
    takePrompt();
    input.current?.focus();
  }, [prompt, takePrompt]);

  function submit(event?: FormEvent) {
    event?.preventDefault();
    const text = draft.trim();
    if (text && ready && !waiting && !send.isPending) send.mutate(text);
  }
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); submit(); }
  }

  const aiPage = `/w/${workspace.slug}/ai`;
  const error = send.error ?? decide.error ?? clear.error ?? cancel.error;

  return (
    <aside className="bl-chat" aria-label="Backline AI" onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } }}>
      <header>
        <div>
          <h2>Backline AI</h2>
          <small>{engine === "api" ? "Answered with your Claude API key" : online ? "Answered by Claude Code on your computer" : "Your computer isn't connected"}</small>
        </div>
        {messages.length > 0 && <button type="button" className="bl-quiet" disabled={clear.isPending} onClick={() => clear.mutate()}>Clear</button>}
        <button type="button" className="bl-icon" aria-label="Close Backline AI" onClick={onClose}><XIcon /></button>
      </header>

      <div className="bl-chat-log" aria-live="polite" aria-busy={waiting}>
        {state.isLoading && <LoadingScreen inline />}
        {state.isError && <p role="alert" className="bl-error">{state.error.message} <button type="button" className="bl-quiet" onClick={() => void state.refetch()}>Try again</button></p>}
        {data && messages.length === 0 && (
          <div className="bl-chat-empty">
            {ready ? (
              <>
                <p>Ask about your tickets. Any change waits for your approval.</p>
                {SUGGESTIONS.map((text) => <button key={text} type="button" className="bl-quiet" disabled={send.isPending} onClick={() => send.mutate(text)}>{text}</button>)}
              </>
            ) : (
              <p>Connect your computer or add your Claude API key to start. <Link to={aiPage} onClick={onClose}>Set up Backline AI</Link></p>
            )}
          </div>
        )}
        {messages.map((message) => (
          <div key={message.id} className={`bl-chat-msg is-${message.role}`}>
            {message.text && <p className="bl-chat-text">{message.text}</p>}
            {(message.status === "pending" || message.status === "running") && (
              <p className="bl-chat-wait">
                <span>{message.status === "running" ? (message.text ? "Writing…" : "Looking at your tickets…") : message.engine === "connector" ? "Waiting for your computer…" : "Starting…"}</span>
                <button type="button" className="bl-quiet" disabled={cancel.isPending} onClick={() => cancel.mutate()}>Cancel</button>
              </p>
            )}
            {message.status === "failed" && <p role="alert" className="bl-error">{message.error}</p>}
            {(message.actions ?? []).map((action) => (
              <ActionCard key={action.id} action={action} busy={decide.isPending} onDecide={(decision) => decide.mutate({ messageId: message.id, actionId: action.id, decision })} />
            ))}
          </div>
        ))}
        <div ref={logEnd} />
      </div>

      {error && <p role="alert" className="bl-error bl-chat-note">{error.message}</p>}
      {data && !ready && messages.length > 0 && (
        <p className="bl-chat-note">{engine === "api" ? "No API key saved." : "Start the connector on your computer to ask more."} <Link to={aiPage} onClick={onClose}>Set up</Link></p>
      )}
      <form onSubmit={submit}>
        <textarea ref={input} className="bl-input" rows={3} maxLength={4000} aria-label="Message Backline AI" placeholder="Ask about your tickets…" value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={onKeyDown} />
        <div>
          {hasKey ? (
            <select className="bl-select" aria-label="Answer with" value={engine} onChange={(event) => setChosen(event.target.value as assistantApi.AssistantEngine)}>
              <option value="connector">My computer</option>
              <option value="api">My API key</option>
            </select>
          ) : <span />}
          <button type="submit" className="bl-button" disabled={!draft.trim() || !ready || waiting || send.isPending}>Send</button>
        </div>
      </form>
    </aside>
  );
}
