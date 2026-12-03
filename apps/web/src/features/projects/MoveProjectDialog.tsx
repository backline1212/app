import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { Schemas } from "@backline/types";

import { Dialog } from "../../components/Dialog";
import { useToast } from "../../components/Toast";
import { invalidateProjectMutation, qk } from "../../lib/query-keys";
import { listWorkspaces } from "../workspaces/api";
import * as api from "./api";
import { showMoveResult } from "./move-result";

type Preview = Schemas["ProjectTransferPreview"];
type ClientPick = "link" | "contact" | "name" | "none";

interface Choices {
  client: ClientPick | null;
  people: string[];
  keepLinks: boolean;
  copyActivity: boolean;
}

const NO_CHOICES: Choices = { client: null, people: [], keepLinks: true, copyActivity: false };

function hasContact(client: NonNullable<Preview["client"]>) {
  return Boolean(client.contact_name || client.email);
}

/** What is selected for the client until the person picks something else. */
function defaultClient(preview: Preview): ClientPick {
  if (!preview.client) return "none";
  if (preview.existing_client) return "link";
  return hasContact(preview.client) ? "contact" : "name";
}

function plural(count: number, one: string, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

/** Two workspaces and the project passing between them. */
function MoveArt() {
  return <svg className="bl-move-art" viewBox="0 0 280 120" fill="none" aria-hidden="true">
    <rect className="is-card" x="8" y="22" width="92" height="76" rx="10" />
    <rect className="is-ink" x="20" y="34" width="14" height="14" rx="4" />
    <path className="is-line" d="M42 41h42M20 62h68M20 74h48" />
    <rect className="is-empty" x="180" y="22" width="92" height="76" rx="10" />
    <path className="is-plus" d="M226 48v24M214 60h24" />
    <path className="is-path" d="M108 60h58M157 51l10 9-10 9" />
    <rect className="is-chip" x="118" y="30" width="34" height="22" rx="5" />
    <circle className="is-pin" cx="152" cy="30" r="6" />
  </svg>;
}

/** Moves a project, archived or not, to another workspace the person runs (TDR-0243),
 *  showing first what can travel with it (TDR-0245). */
export function MoveProjectDialog({ project, onClose }: { project: api.ProjectOut; onClose: () => void }) {
  const cache = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const { toast } = useToast();
  const [targetId, setTargetId] = useState("");
  const [typedName, setTypedName] = useState("");
  const [choices, setChoices] = useState<Choices>(NO_CHOICES);
  const workspaces = useQuery({ queryKey: qk.workspaces(), queryFn: listWorkspaces });
  const destinations = (workspaces.data ?? []).filter((w) => w.id !== project.workspace_id && (w.role === "owner" || w.role === "admin"));
  const target = destinations.find((w) => w.id === targetId);
  const preview = useQuery({
    queryKey: ["project", project.id, "transfer-preview", targetId],
    queryFn: () => api.previewTransfer(project.id, targetId),
    enabled: Boolean(targetId),
    // Seats and clients change elsewhere; ask again each time the dialog is opened.
    staleTime: 0,
    gcTime: 0,
  });
  const data = preview.data;
  const nameMatches = typedName.trim() === project.name.trim();
  const clientPick = choices.client ?? (data ? defaultClient(data) : "none");
  const people = data?.people ?? [];
  const adding = choices.people.filter((id) => people.some((person) => person.user_id === id));
  const freeSeats = data?.member_limit == null ? null : Math.max(0, data.member_limit - data.member_count);
  const tooMany = freeSeats !== null && adding.length > freeSeats;
  const ready = Boolean(data) && nameMatches && !tooMany;

  const move = useMutation({
    mutationFn: () => api.transferProject(project.id, {
      target_workspace_id: targetId,
      project_name: typedName,
      client: clientPick === "link" ? "name" : clientPick,
      client_match: clientPick === "link" ? "existing" : "new",
      add_member_ids: adding,
      keep_issue_links: choices.keepLinks,
      copy_activity: choices.copyActivity,
    }),
    onSuccess: (moved) => {
      const openPath = moved.archived ? `/w/${moved.workspace_slug}?archived=true` : `/w/${moved.workspace_slug}/p/${moved.project_id}`;
      if (moved.unassigned.length > 0 || moved.invite_emails_failed > 0) {
        showMoveResult({ projectName: project.name, openPath, outcome: moved });
      } else {
        toast(`${project.name} moved to ${moved.workspace_name}.`, "success", { action: { label: "Open", onClick: () => navigate(openPath) } });
      }
      const sourceSlug = workspaces.data?.find((w) => w.id === project.workspace_id)?.slug;
      const onThisProject = location.pathname.includes(`/p/${project.id}`);
      onClose();
      // Last: refreshing removes this project's card, and this dialog with it.
      void invalidateProjectMutation(cache, project.workspace_id);
      void invalidateProjectMutation(cache, moved.workspace_id);
      void cache.invalidateQueries({ queryKey: qk.members(moved.workspace_id) });
      // The screen being looked at belongs to a project that is no longer here.
      if (onThisProject && sourceSlug) navigate(`/w/${sourceSlug}`);
    },
  });
  const close = () => { if (!move.isPending) onClose(); };
  const update = (patch: Partial<Choices>) => setChoices((current) => ({ ...current, ...patch }));

  function clientOption(value: ClientPick, label: string, note: string) {
    return <label className="bl-move-card">
      <input type="radio" name="move-client" disabled={move.isPending} checked={clientPick === value} onChange={() => update({ client: value })} />
      <strong>{label}</strong>
      <small>{note}</small>
    </label>;
  }

  const source = workspaces.data?.find((w) => w.id === project.workspace_id);
  const nowhere = Boolean(workspaces.data) && destinations.length === 0;

  if (nowhere) {
    return <Dialog title={`Move “${project.name}”`} onClose={close}>
      <div className="bl-move-empty">
        <MoveArt />
        <h3>You need a second workspace</h3>
        <p>A project can move to any workspace where you are an owner or admin. Create one, then come back to move this project.</p>
        <div>
          <button type="button" className="bl-quiet" onClick={onClose}>Not now</button>
          <button type="button" className="bl-button" onClick={() => { onClose(); navigate("/"); }}>Create a workspace</button>
        </div>
      </div>
    </Dialog>;
  }

  return <Dialog title={`Move “${project.name}” to another workspace`} onClose={close}>
    <form className="bl-compact-form bl-move-form" onSubmit={(event) => { event.preventDefault(); if (ready && !move.isPending) move.mutate(); }}>
      {workspaces.isLoading && <p role="status">Loading your workspaces…</p>}
      {workspaces.error && <p role="alert" className="bl-error">{workspaces.error.message}</p>}
      {workspaces.data && <>
          <div className="bl-move-route">
            <div className="bl-move-ws">
              <span className="bl-move-mark" aria-hidden="true">{source?.name[0]?.toUpperCase() ?? "·"}</span>
              <span><small>From</small><strong>{source?.name ?? "This workspace"}</strong></span>
            </div>
            <svg className="bl-move-arrow" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 12h15M13 6l6 6-6 6" /></svg>
            <div className={`bl-move-ws is-target${target ? " is-chosen" : ""}`}>
              <span className="bl-move-mark" aria-hidden="true">{target?.name[0]?.toUpperCase() ?? "?"}</span>
              <label><small>To</small>
                <select className="bl-input" aria-label="Destination workspace" required disabled={move.isPending} value={targetId}
                  onChange={(event) => { setTargetId(event.target.value); setChoices(NO_CHOICES); move.reset(); }}>
                  <option value="" disabled>Choose a workspace…</option>
                  {destinations.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                </select>
              </label>
            </div>
          </div>
          {preview.isFetching && !data && <p role="status" className="bl-move-line">Checking what can move…</p>}
          {preview.error && <p role="alert" className="bl-error">{preview.error.message} <button type="button" className="bl-quiet" onClick={() => void preview.refetch()}>Try again</button></p>}
          {data && target && <>
            {data.client && <fieldset className="bl-move-set">
              <legend>Client: {data.client.name}</legend>
              <div className="bl-move-cards">
                {data.existing_client && clientOption("link", "Use existing", `“${data.existing_client.name}” in ${target.name}, unchanged`)}
                {hasContact(data.client) && clientOption("contact", "Name and contact", [data.client.contact_name, data.client.email].filter(Boolean).join(" · "))}
                {clientOption("name", "Name only", data.existing_client ? "Adds a second client" : "No contact details")}
                {clientOption("none", "Don’t bring", "The project has no client there")}
              </div>
              <p role="status">
                {clientPick === "none" || data.client_shared
                  ? `${data.client.name} stays in this workspace${data.client_shared ? ", where other projects use it" : ""}.`
                  : `${data.client.name} leaves this workspace’s client list, because this is its only project here.`}
              </p>
            </fieldset>}
            {people.length > 0 && <fieldset className="bl-move-set">
              <legend>Bring people</legend>
              <p>Ticked people join {target.name} with an invite email and keep their tickets. Others are unassigned.</p>
              {people.map((person) => {
                const ticked = adding.includes(person.user_id);
                return <label key={person.user_id} className="bl-move-option">
                  <input type="checkbox" checked={ticked} disabled={move.isPending || (!ticked && freeSeats !== null && adding.length >= freeSeats)}
                    onChange={() => update({ people: ticked ? adding.filter((id) => id !== person.user_id) : [...adding, person.user_id] })} />
                  <span>{person.name}<small>{person.email} · {plural(person.ticket_count, "ticket")}</small></span>
                </label>;
              })}
              <p role="status" className={tooMany ? "bl-error" : undefined}>
                {data.member_limit == null
                  ? `${target.name} has no member limit.`
                  : freeSeats === 0
                    ? `${target.name} is using all ${data.member_limit} member seats. Upgrade it to add people.`
                    : `${target.name} uses ${data.member_count} of ${data.member_limit} member seats. Adding ${adding.length} leaves ${Math.max(0, (freeSeats ?? 0) - adding.length)} free.`}
              </p>
            </fieldset>}
            {data.issue_link_count > 0 && <label className="bl-move-option bl-move-extra">
              <input type="checkbox" disabled={move.isPending} checked={choices.keepLinks} onChange={(event) => update({ keepLinks: event.target.checked })} />
              <span>Keep links to external issues ({data.issue_link_count})<small>{target.name} can see the link addresses. Untick if that team should file its own.</small></span>
            </label>}
            {data.activity_count > 0 && <label className="bl-move-option bl-move-extra">
              <input type="checkbox" disabled={move.isPending} checked={choices.copyActivity} onChange={(event) => update({ copyActivity: event.target.checked })} />
              <span>Copy past activity ({plural(data.activity_count, "entry", "entries")})<small>Shows {target.name} who did what, including people who are not members there.</small></span>
            </label>}
          </>}
          <div className="bl-move-summary">
            <h3>Moves with it{project.archived_at ? " (stays archived)" : ""}</h3>
            <ul className="bl-move-chips">
              {["Pages", "Comments", "Tickets and history", "Files", "Client review links"].map((label) => <li key={label}>{label}</li>)}
            </ul>
            <h3>What changes</h3>
            <ul className="bl-move-changes">
              <li><b aria-hidden="true">#</b>Tickets get new numbers</li>
              <li><b aria-hidden="true">−</b>People not in the destination lose access and are unassigned</li>
              <li><b aria-hidden="true">↻</b>Set up integrations, extension connections and deploy notifications again</li>
              <li><b aria-hidden="true">×</b>Its notifications are cleared</li>
            </ul>
          </div>
          <label><span>Type <strong>{project.name}</strong> to confirm</span>
            <input className="bl-input" autoComplete="off" disabled={move.isPending} value={typedName} onChange={(event) => setTypedName(event.target.value)} />
          </label>
        </>}
      {move.error && <p role="alert" className="bl-error">{move.error.message}</p>}
      <footer className="bl-dialog-actions">
        <button type="button" className="bl-quiet" disabled={move.isPending} onClick={close}>Cancel</button>
        <button className="bl-button" disabled={!ready || move.isPending}>{move.isPending ? "Moving…" : "Move project"}</button>
      </footer>
    </form>
  </Dialog>;
}
