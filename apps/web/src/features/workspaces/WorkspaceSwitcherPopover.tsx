import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { qk } from "../../lib/query-keys";
import { createWorkspace, listWorkspaces, submitJoinRequest } from "./api";
import type { WorkspaceOut } from "./api";
import { useOnClickOutside } from "../../lib/use-click-outside";

interface WorkspaceSwitcherPopoverProps {
  currentWorkspace: WorkspaceOut;
  /** "1 project · 2 people" for the workspace that is open. */
  summary: string;
  onClose: () => void;
}

// design/index.html wsPop marks: the current workspace is ink/mint, the others get a color.
const WS_COLORS = ["#E86A33", "#7C6BE8", "#2C4B69", "#0A6B4B", "#A8401F", "#6B520B"];

const roleName = (role: string | null | undefined) => (role ? role.charAt(0).toUpperCase() + role.slice(1) : "Member");

function slugify(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "workspace";
}

export function WorkspaceSwitcherPopover({
  currentWorkspace,
  summary,
  onClose,
}: WorkspaceSwitcherPopoverProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const popRef = useRef<HTMLDivElement>(null);
  const itemsRef = useRef<HTMLButtonElement[]>([]);
  const [focusIndex, setFocusIndex] = useState(-1);

  const [view, setView] = useState<"list" | "new">("list");
  const [newName, setNewName] = useState("");
  const [joining, setJoining] = useState(false);
  const [code, setCode] = useState("");
  const [creating, setCreating] = useState(false);
  const busy = useRef(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const { data: workspaces = [], isLoading, isError, refetch } = useQuery({
    queryKey: qk.workspaces(),
    queryFn: listWorkspaces,
  });
  const join = useMutation({
    mutationFn: () => submitJoinRequest(code.trim()),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: qk.workspaces() });
      if (result.status !== "pending" && result.workspace_slug) {
        navigate(`/w/${result.workspace_slug}`);
        onClose();
      }
    },
  });

  function handleJoin(e: FormEvent) {
    e.preventDefault();
    if (code.trim() && !join.isPending) join.mutate();
  }

  // Close on outside click
  useOnClickOutside(popRef, onClose);

  useEffect(() => {
    const previous = document.activeElement;
    popRef.current?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);

  // Close on Escape
  useEffect(() => {
    function handleKey(e: globalThis.KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [onClose]);

  async function handleSwitch(ws: WorkspaceOut) {
    if (busy.current) return;
    if (ws.id === currentWorkspace.id) {
      onClose();
      return;
    }
    busy.current = true;
    setCreating(true);
    setCreateError(null);
    try {
      // The destination layout owns token switching, avoiding a race with the old route.
      navigate(`/w/${ws.slug}`);
      onClose();
    } finally {
      busy.current = false;
      setCreating(false);
    }
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (!newName.trim() || busy.current) return;
    busy.current = true;
    setCreating(true);
    setCreateError(null);
    try {
      const ws = await createWorkspace(newName.trim());
      queryClient.setQueryData<WorkspaceOut[]>(qk.workspaces(), (old) => [...(old ?? []), ws]);
      navigate(`/w/${ws.slug}`);
      onClose();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Could not create workspace.");
    } finally {
      busy.current = false;
      setCreating(false);
    }
  }

  function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.target instanceof HTMLInputElement) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      const next = Math.min(focusIndex + 1, workspaces.length - 1);
      setFocusIndex(next);
      itemsRef.current[next]?.focus();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const next = Math.max(focusIndex - 1, 0);
      setFocusIndex(next);
      itemsRef.current[next]?.focus();
    }
  }

  const slugPreview = newName.trim() ? slugify(newName) : "";

  return (
    <div
      ref={popRef}
      className="bl-ws-pop"
      role="dialog"
      tabIndex={-1}
      aria-label="Switch workspace"
      onKeyDown={handleKeyDown}
    >
      {view === "list" ? (
        <>
          <div className="bl-ws-current">
            <span className="bl-ws-big" aria-hidden="true">{currentWorkspace.name.slice(0, 1).toUpperCase()}</span>
            <div><b>{currentWorkspace.name}</b><small>{roleName(currentWorkspace.role)} · {summary}</small></div>
          </div>
          <div className="bl-ws-actions">
            <Link to={`/w/${currentWorkspace.slug}/settings`} onClick={onClose}>Settings</Link>
            <Link to={`/w/${currentWorkspace.slug}/members`} onClick={onClose}>Invite people</Link>
          </div>
          <div className="bl-pop-label">SWITCH WORKSPACE</div>
          <div className="bl-ws-pop-list" role="listbox" aria-label="Workspaces">
            {isLoading && <p role="status">Loading workspaces…</p>}
            {isError && <p role="alert">Could not load workspaces. <button onClick={() => void refetch()}>Retry</button></p>}
            {workspaces.map((ws, i) => {
              const current = ws.id === currentWorkspace.id;
              return (
                <button
                  key={ws.id}
                  ref={(el) => { if (el) itemsRef.current[i] = el; }}
                  className="bl-ws-item"
                  role="option"
                  aria-selected={current}
                  disabled={creating}
                  onFocus={() => setFocusIndex(i)}
                  onClick={() => void handleSwitch(ws)}
                >
                  <span className="bl-ws-item-mk" style={current ? undefined : { background: WS_COLORS[i % WS_COLORS.length], color: "#fff" }}>{ws.name.slice(0, 1).toUpperCase()}</span>
                  <span className="bl-ws-item-name">
                    {ws.name}
                    <span>{roleName(ws.role)}</span>
                  </span>
                  <span className="bl-ws-item-tick" aria-hidden="true">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M20 6L9 17l-5-5" /></svg>
                  </span>
                </button>
              );
            })}
          </div>
          <button type="button" className="bl-ws-add" onClick={() => setView("new")}>
            <i aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="M12 5v14M5 12h14" /></svg></i>
            <span><b>New workspace</b><small>Separate projects, clients and team</small></span>
          </button>
        </>
      ) : (
        <div className="bl-ws-new">
          <button type="button" className="bl-ws-back" onClick={() => setView("list")}>← Back</button>
          <div className="bl-ws-new-head">
            <span aria-hidden="true" style={{ background: WS_COLORS[workspaces.length % WS_COLORS.length] }}>{(newName.trim()[0] ?? "W").toUpperCase()}</span>
            <b>New workspace</b>
            <small>Its own projects, clients, team and plan.</small>
          </div>
          <form onSubmit={(e) => void handleCreate(e)}>
            <label htmlFor="new-workspace-name">Workspace name</label>
            <input
              id="new-workspace-name"
              className="bl-input"
              autoFocus
              placeholder="e.g. your studio or company"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              maxLength={120}
              autoComplete="off"
              required
            />
            <p className="bl-ws-hint">
              {slugPreview ? <>Address: <b>/w/{slugPreview}</b> · a suffix is added if taken</> : "You can rename it later in Settings."}
            </p>
            {createError && <p className="bl-error" role="alert">{createError}</p>}
            <button type="submit" className="bl-button mint" disabled={creating || !newName.trim()}>
              {creating ? "Creating…" : "Create workspace"}
            </button>
          </form>
          {!joining ? (
            <button type="button" className="bl-ws-join-link" onClick={() => setJoining(true)}>Have a room code? Join a workspace</button>
          ) : (
            <form onSubmit={handleJoin}>
              <label htmlFor="join-room-code">Room code</label>
              <div className="bl-ws-join-row">
                <input id="join-room-code" className="bl-input" autoFocus placeholder="Enter the code" value={code} autoComplete="off"
                  onChange={(e) => { setCode(e.target.value); join.reset(); }} />
                <button type="submit" className="bl-quiet" disabled={!code.trim() || join.isPending}>{join.isPending ? "Asking…" : "Ask to join"}</button>
              </div>
              {join.error && <p className="bl-error" role="alert">{join.error.message}</p>}
              {join.data?.status === "pending" && <p className="bl-ws-hint" role="status">Request sent to {join.data.workspace_name}. An owner or admin approves it.</p>}
            </form>
          )}
        </div>
      )}
    </div>
  );
}
