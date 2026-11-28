import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useOutletContext, useSearchParams } from "react-router-dom";
import { useDocumentTitle } from "../../lib/use-document-title";
import { useAuth } from "../auth/AuthContext";
import { qk } from "../../lib/query-keys";
import { timeAgo } from "../../lib/time";
import { useOnClickOutside } from "../../lib/use-click-outside";
import { STATUS_COLORS, STATUS_LABELS } from "../../lib/workflow";
import { listClients } from "../clients/api";
import { getDashboard } from "../tickets/api";
import { NewTicket } from "../tickets/components/NewTicket";
import { listMembers } from "../workspaces/api";
import { ShareProjectModal } from "../workspaces/ShareProjectModal";
import type { WorkspaceOut } from "../workspaces/api";
import * as api from "./api";
import { ProjectForm } from "./ProjectForm";
import { DuplicateProjectDialog, ProjectMenu } from "./ProjectMenu";
import { ProjectPagesModal } from "./ProjectPagesModal";
import { ProjectArtwork } from "./ProjectArtwork";
import { LockIcon, PlusIcon } from "../../components/icons";
import { CheckCircleIcon } from "./panel/icons";
import { projectCan, roleLabel } from "../../lib/project-roles";
import { redactReviewUrl } from "../../lib/review-page-path";
import { isLaunchProjectKind } from "../../lib/launch-project-types";
import { EmptyArt } from "../../components/illustrations";
import { GetStartedCard } from "./GetStartedCard";
import { WaitingOnYou } from "./WaitingOnYou";

const TYPE_LABELS: Record<string, string> = { website: "Website", webapp: "Web App", mobile: "Mobile App", image: "Images", pdf: "PDF" };
type ProjectKind = "website" | "webapp" | "mobile" | "image" | "pdf";
// Web App / Mobile App are review flavours of website / image projects.
function projectKind(project: api.ProjectOut): ProjectKind {
  return project.variant ?? project.project_type ?? "website";
}

const BAR_STATUSES = ["todo", "in_progress", "in_review", "blocked", "wont_fix"] as const;

// While a card's site screenshot is being taken (TDR-0058) the grid checks back until it
// lands. A capture normally takes seconds; one asked for minutes ago is stuck (no worker
// running), and the server retries those itself, so the grid stops waiting.
function capturingNow(p: api.ProjectOut): boolean {
  return p.preview_status === "queued" && !p.archived_at && Boolean(p.preview_requested_at) && Date.now() - Date.parse(p.preview_requested_at!) < 3 * 60_000;
}

// design/index.html's project toolbar: which projects still need something.
const HEALTH_FILTERS = [
  { id: "all", label: "All" },
  { id: "active", label: "Active" },
  { id: "review", label: "In review" },
  { id: "blocked", label: "Blocked" },
  { id: "resolved", label: "Resolved" },
] as const;
type ProjectStats = Awaited<ReturnType<typeof getDashboard>>["project_stats"][number];

function matchesHealth(key: string, stats: ProjectStats | undefined) {
  const count = (status: string) => stats?.status_counts?.[status] ?? 0;
  if (key === "active") return count("todo") + count("in_progress") > 0;
  if (key === "review") return count("in_review") > 0;
  if (key === "blocked") return count("blocked") > 0;
  // A project nobody has commented on yet has not been "resolved".
  if (key === "resolved") return (stats?.total ?? 0) > 0 && stats?.open === 0;
  return true;
}

interface PickerOption { id: string; label: string; sub: string }

// "A", "A and B", "A, B and C".
function joinNames(names: string[]): string {
  return names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

// Shared popover for both Sort and Layout: a labeled trigger + a panel of
// options, each with a one-line "what this means" caption and a checkmark on the
// active one - replaces the plain native <select>s the mockup's own richer pickers
// were modeled on.
function Picker({ label, icon, iconOnly = false, options, value, onChange }: { label: string; icon: React.ReactNode; iconOnly?: boolean; options: readonly PickerOption[]; value: string; onChange: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useOnClickOutside(ref, () => setOpen(false));
  const active = options.find((o) => o.id === value);
  return (
    <div className="bl-dropdown" ref={ref} onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}>
      <button type="button" className="bl-dropdown-trigger labeled" aria-haspopup="menu" aria-expanded={open} aria-label={`${label}: ${active?.label ?? label}`} title={iconOnly ? `${label}: ${active?.label ?? label}` : undefined} onClick={() => setOpen((v) => !v)}>
        {icon}{!iconOnly && (active?.label ?? label)}
        <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
      {open && (
        <div role="menu" className="bl-dropdown-pop" aria-label={label}>
          <p className="bl-dropdown-label">{label}</p>
          {options.map((o) => (
            <button key={o.id} type="button" role="menuitemradio" aria-checked={o.id === value} className="bl-dropdown-item" onClick={() => { onChange(o.id); setOpen(false); }}>
              <span className="stack">{o.label}<small>{o.sub}</small></span>
              <span className="tick" aria-hidden="true"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M20 6 9 17l-5-5" /></svg></span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const SORT_ICON = <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M3 6h18M7 12h10M11 18h2" /></svg>;
const VIEW_ICONS: Record<string, React.ReactNode> = {
  cards: <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></svg>,
  compact: <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true"><rect x="3" y="3" width="4.5" height="4.5" rx="1" /><rect x="10" y="3" width="4.5" height="4.5" rx="1" /><rect x="17" y="3" width="4.5" height="4.5" rx="1" /><rect x="3" y="10" width="4.5" height="4.5" rx="1" /><rect x="10" y="10" width="4.5" height="4.5" rx="1" /><rect x="17" y="10" width="4.5" height="4.5" rx="1" /></svg>,
  list: <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" /></svg>,
  table: <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="1" /><path d="M3 10h18M3 15h18M10 4v16" /></svg>,
};

// Live/staging describes a website's environment; image and PDF projects have none, so
// they only carry a chip once archived.
function ProjectStageChip({ project }: { project: api.ProjectOut }) {
  if (project.archived_at) return <span className="bl-chip">Archived</span>;
  if ((project.project_type ?? "website") !== "website") return null;
  const environment = project.environment ?? "live";
  return <span className={`bl-chip ${environment}`}>{environment === "live" && <i className="bl-live-dot" aria-hidden="true" />}{environment}</span>;
}

/** Image/PDF projects: sign-off on the current file versions (TDR-0184/0185). */
function FileApprovalChip({ summary }: { summary: { approved: number; total: number } }) {
  const all = summary.approved === summary.total;
  const label = all
    ? summary.total === 1 ? "File approved" : "All files approved"
    : `${summary.approved} of ${summary.total} ${summary.total === 1 ? "file" : "files"} approved`;
  return <span className={`bl-file-approval${all ? " is-done" : ""}`} title="Latest version of each file">{all && <CheckCircleIcon width={12} height={12} aria-hidden="true" />}{label}</span>;
}

export function ProjectsPage() {
  const { workspace } = useOutletContext<{ workspace: WorkspaceOut }>();
  const { user } = useAuth();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const archived = params.get("archived") === "true", search = params.get("search") ?? "", type = params.get("type") ?? "all", view = params.get("display") ?? "cards", sort = params.get("sort") ?? "activity";
  useDocumentTitle([workspace.name, archived ? "Archived Projects" : "Projects"]);
  const [createType, setCreateType] = useState<ProjectKind | null>(null);
  // Set when the setup list starts a project with an address already typed.
  const [createUrl, setCreateUrl] = useState("");
  // Get started is for whoever sets the workspace up: owners and admins.
  const canCreateProject = workspace.role === "owner" || workspace.role === "admin";
  const [share, setShare] = useState<api.ProjectOut | null>(null);
  const [duplicating, setDuplicating] = useState<api.ProjectOut | null>(null);
  const [edit, setEdit] = useState<api.ProjectOut | null>(null);
  const [managePages, setManagePages] = useState<api.ProjectOut | null>(null);
  const [showNewTicket, setShowNewTicket] = useState(false);
  // Live clock (ticks every minute) so the greeting's time-of-day and the head's
  // date/time readout are never more than a minute stale - always the viewer's own
  // local time, so it already reads correctly for whatever timezone they're in.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);
  const health = HEALTH_FILTERS.find((f) => f.id === params.get("status"))?.id ?? "all";
  function filter(key: string, value: string) { const next = new URLSearchParams(params); if (value) next.set(key, value); else next.delete(key); setParams(next); }
  function clearFilters() { const next = new URLSearchParams(params); ["search", "client", "status"].forEach((key) => next.delete(key)); setParams(next); }
  const projects = useQuery({
    queryKey: qk.projects(workspace.id),
    queryFn: () => api.listProjects(workspace.id, true),
    refetchInterval: (query) => query.state.data?.some(capturingNow) ? 5_000 : false,
  });
  const clients = useQuery({ queryKey: qk.clients(workspace.id), queryFn: () => listClients(workspace.id) });
  const members = useQuery({ queryKey: qk.members(workspace.id), queryFn: () => listMembers(workspace.id) });
  const summary = useQuery({ queryKey: qk.dashboard(workspace.id), queryFn: () => getDashboard(workspace.id) });
  const stats = useMemo(() => new Map(summary.data?.project_stats.map((s) => [s.project_id, s]) ?? []), [summary.data]);
  // Everything on this tab; the status buttons then narrow it, and count within it.
  const inScope = useMemo(() => (projects.data ?? []).filter((p) => Boolean(p.archived_at) === archived && (type === "all" || projectKind(p) === type) && (!params.get("client") || p.client_id === params.get("client")) && `${p.name} ${p.target_origin} ${p.start_url ?? ""}`.toLowerCase().includes(search.toLowerCase())), [projects.data, archived, type, params, search]);
  const visible = useMemo(() => inScope.filter((p) => matchesHealth(health, stats.get(p.id))).sort((a, b) => sort === "name" ? a.name.localeCompare(b.name) : sort === "open" ? (stats.get(b.id)?.open ?? 0) - (stats.get(a.id)?.open ?? 0) : sort === "added" ? b.created_at.localeCompare(a.created_at) : (stats.get(b.id)?.last_activity_at ?? b.updated_at).localeCompare(stats.get(a.id)?.last_activity_at ?? a.updated_at)), [inScope, health, sort, stats]);
  const clientFilter = params.get("client");
  const narrowed = Boolean(search || clientFilter) || health !== "all";
  const openThreads = Object.entries(summary.data?.statuses ?? {}).reduce((total, [status, count]) => status === "resolved" || status === "wont_fix" ? total : total + count, 0);

  // The landing state only (no search/type/archived filter active) gets the live
  // greeting; once someone is filtering or searching, a plain, functional heading
  // ("Results for …", "Archived projects") is more useful than "Good morning" again.
  const firstName = user?.name.trim().split(/\s+/)[0];
  const hour = now.getHours();
  const timeGreeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const headline = archived ? "Archived projects" : search ? `Results for "${search}"` : type !== "all" ? `${TYPE_LABELS[type] ?? "Projects"} projects` : firstName ? `${timeGreeting}, ${firstName}` : timeGreeting;
  const needsReply = summary.data?.needs_reply ?? 0;
  const newFromClients = summary.data?.new_from_clients ?? 0;
  const fullyResolved = (projects.data ?? []).filter((p) => !p.archived_at && (stats.get(p.id)?.total ?? 0) > 0 && stats.get(p.id)?.resolved === stats.get(p.id)?.total).map((p) => p.name);

  // A workspace with no projects at all stays empty: no waiting list, filters or "new
  // project" card, only the setup list for whoever can add one (TDR-0246).
  const noProjects = !archived && !search && type === "all" && !clientFilter && projects.data?.length === 0;

  function projectCard(p: api.ProjectOut) {
    const s = stats.get(p.id);
    const total = s?.total ?? 0, open = s?.open ?? 0, resolved = s?.resolved ?? 0;
    const isWebsite = (p.project_type ?? "website") === "website";
    const destination = `/w/${workspace.slug}/p/${p.id}`;
    const displayUrl = isWebsite ? redactReviewUrl(p.start_url ?? p.target_origin).replace(/^https?:\/\//, "") : p.project_type === "pdf" ? "PDF document" : p.variant === "mobile" ? "App screens" : "Image set";
    // The two preview layouts put the menu in the card's top-right corner, over the
    // artwork; the row layouts (list/table) have no corner to speak of and keep it in
    // the actions column at the end of the row.
    const cornerMenu = view === "cards" || view === "compact";
    const menu = <ProjectMenu project={p} workspaceSlug={workspace.slug} onShare={() => setShare(p)} onSettings={() => setEdit(p)} onManagePages={isWebsite ? () => setManagePages(p) : undefined} />;
    return <article key={p.id} className={`bl-project ${p.archived_at ? "archived" : ""}`}>
      {cornerMenu && <div className="bl-project-card-menu">{menu}</div>}
      <div className="bl-project-preview">
        <ProjectArtwork project={p} open={open} total={total} />
        <div className="bl-browser"><span aria-hidden="true"><i /><i /><i /></span><span>{displayUrl}</span></div>
        <span className="bl-preview-type">{TYPE_LABELS[projectKind(p)] ?? "Website"}</span>
        {!p.archived_at && <Link className="bl-project-preview-link" to={destination} aria-label={`Open ${p.name}`} />}
        {!p.archived_at && view === "cards" && (
          <div className="bl-project-overlay">
            <div className="bl-project-overlay-actions">
              {projectCan(p, "edit") && <button type="button" aria-label={`Duplicate ${p.name}`} title="Duplicate project" onClick={() => setDuplicating(p)}><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></button>}
              <button type="button" aria-label={`Share ${p.name}`} title="Share project" onClick={() => setShare(p)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="3.5"/><path d="M19 8v6M22 11h-6"/></svg></button>
            </div>
            <Link className="bl-project-overlay-open" to={destination}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><path d="M15 3h6v6M10 14 21 3"/></svg>Open Project</Link>
            <div className="bl-project-overlay-foot">
              <span className="bl-project-overlay-url">{displayUrl}</span>
              <button type="button" className="bl-project-overlay-badge" aria-label={`Who has access to ${p.name}`} title="Who has access" onClick={() => setShare(p)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="3.5"/><path d="m17 11 2 2 4-4"/></svg></button>
            </div>
          </div>
        )}
      </div>
      <div className="bl-project-body">
        <div className="bl-project-title">{p.archived_at ? <h2>{p.name}</h2> : <Link to={destination}><h2>{p.name}</h2></Link>}<ProjectStageChip project={p} /></div>
        <p className="bl-project-url">{displayUrl}</p>
        {(p.access.visibility === "private" || (p.my_role && p.my_role !== "manager")) && (
          <p className="bl-project-access">
            {p.access.visibility === "private" && <span className="is-private"><LockIcon />Private</span>}
            {p.my_role && p.my_role !== "manager" && <span className={`lens-${p.my_role}`} title={`Your role on this project: ${roleLabel(p.my_role)}`}>{roleLabel(p.my_role)}</span>}
          </p>
        )}
        {total > 0 && (
          <div className="bl-project-bar" role="img" aria-label={`${resolved} of ${total} comments resolved`}>
            {BAR_STATUSES.map((k) => (s?.status_counts?.[k] ?? 0) > 0 && <i key={k} style={{ flex: s?.status_counts?.[k] ?? 0, background: STATUS_COLORS[k] }} />)}
            {resolved > 0 && <i style={{ flex: resolved, background: STATUS_COLORS.resolved }} />}
          </div>
        )}
        <div className="bl-project-stats"><Link to={`/w/${workspace.slug}/tickets?project_id=${p.id}&open=1`}><strong>{open}</strong> open</Link><span><strong>{resolved}</strong> resolved</span><small>{timeAgo(s?.last_activity_at ?? p.updated_at)}</small></div>
      </div>
      <footer className="bl-project-actions">
        <span className="bl-project-client">{clients.data?.find((c) => c.id === p.client_id)?.name ?? "Internal project"}</span>
        {p.file_approval && p.file_approval.approved > 0 && <FileApprovalChip summary={p.file_approval} />}
        {!cornerMenu && menu}
      </footer>
    </article>;
  }

  function newProjectTile(className = "bl-new-card") {
    // A tab for a type that comes later only exists for projects made before launch.
    if (archived || search || health !== "all" || (type !== "all" && !isLaunchProjectKind(String(type)))) return null;
    return <button className={className} onClick={() => setCreateType(type in TYPE_LABELS ? type as ProjectKind : "website")}><span className="bl-new-card-plus"><PlusIcon /></span><strong>{type === "image" ? "Upload images to review" : type === "pdf" ? "Upload a PDF to review" : type === "mobile" ? "Upload app screens to review" : type === "webapp" ? "Add a web app to review" : "Add a website to review"}</strong><small>{type === "image" ? "Pin feedback directly to campaign and product artwork." : type === "pdf" ? "Collect precise comments across every page of a document." : type === "mobile" ? "Screens from a TestFlight, APK or device build, grouped by build." : type === "webapp" ? "Steps to reproduce and console errors come with every comment." : "Paste a URL and send your client a review link."}</small></button>;
  }

  // The Table layout is a real table (design/index.html's tableRows()), one column per
  // fact, rather than the card markup folded into a grid - that left a third of the row
  // empty and stacked the URL, the bar and the counts into one narrow column.
  function projectRow(p: api.ProjectOut) {
    const s = stats.get(p.id);
    const isWebsite = (p.project_type ?? "website") === "website";
    const destination = `/w/${workspace.slug}/p/${p.id}`;
    const displayUrl = isWebsite ? redactReviewUrl(p.start_url ?? p.target_origin).replace(/^https?:\/\//, "") : p.project_type === "pdf" ? "PDF document" : p.variant === "mobile" ? "App screens" : "Image set";
    const count = (value: number) => <td className={`bl-col-num${value > 0 ? " has-value" : ""}`}>{value}</td>;
    return <tr key={p.id} className={p.archived_at ? "is-archived" : ""}>
      <td>{p.archived_at
        ? <span className="bl-table-name is-archived">{p.name}<span className="bl-arch-tag">Archived</span></span>
        : <Link className="bl-table-name" to={destination}>{p.access.visibility === "private" && <LockIcon className="bl-table-lock" aria-label="Private" role="img" />}{p.name}</Link>}</td>
      <td><span className="bl-table-source" title={displayUrl}>{displayUrl}</span></td>
      <td><ProjectStageChip project={p} />{p.file_approval && p.file_approval.approved > 0 && <FileApprovalChip summary={p.file_approval} />}</td>
      <td className={`bl-col-num${(s?.open ?? 0) > 0 ? " has-value is-strong" : ""}`}>{(s?.open ?? 0) > 0 ? <Link to={`/w/${workspace.slug}/tickets?project_id=${p.id}&open=1`}>{s?.open ?? 0}</Link> : 0}</td>
      {count(s?.status_counts?.in_review ?? 0)}
      {count(s?.status_counts?.blocked ?? 0)}
      {count(s?.resolved ?? 0)}
      <td><span className="bl-table-client">{clients.data?.find((c) => c.id === p.client_id)?.name ?? "Internal project"}</span></td>
      <td className="bl-col-num">{timeAgo(s?.last_activity_at ?? p.updated_at)}</td>
      <td className="bl-col-actions"><ProjectMenu project={p} workspaceSlug={workspace.slug} onShare={() => setShare(p)} onSettings={() => setEdit(p)} onManagePages={isWebsite ? () => setManagePages(p) : undefined} /></td>
    </tr>;
  }

  return <>
    <main className="bl-wrap">
      <header className="bl-head">
        <div><h1>{headline}</h1><p>{archived ? "Finished for now. Restore a project to review it again." : search ? `${visible.length} result${visible.length === 1 ? "" : "s"} for "${search}".` : type !== "all" ? `Every ${(TYPE_LABELS[type] ?? "project").toLowerCase()} review, all in one place.` : <>{needsReply > 0 ? <><b>{needsReply} comment{needsReply === 1 ? "" : "s"}</b> {needsReply === 1 ? "is" : "are"} waiting on a reply from you</> : newFromClients > 0 ? <><b>{newFromClients} new client comment{newFromClients === 1 ? "" : "s"}</b> {newFromClients === 1 ? "needs" : "need"} an owner</> : <><b>Nothing</b> is waiting on a reply from you</>}{fullyResolved.length > 0 ? `, and all feedback on ${joinNames(fullyResolved)} is resolved.` : "."}</>}</p></div>
        <div className="bl-head-actions">
          <time className="bl-mono bl-head-clock">{now.toLocaleDateString(undefined, { weekday: "short", day: "2-digit", month: "short" }).toUpperCase()}<br />{now.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</time>
        </div>
      </header>

      {!archived && !search && type === "all" && canCreateProject && (
        <GetStartedCard
          workspace={workspace}
          projects={projects.data}
          stats={stats}
          memberCount={members.data?.length}
          onNewProject={(kind, url) => { setCreateUrl(url); setCreateType(kind); }}
          onShare={setShare}
        />
      )}

      {noProjects && !canCreateProject && (
        <div className="bl-empty"><EmptyArt kind="projects" /><h2>No projects yet</h2><p>Projects you are given access to appear here.</p></div>
      )}

      {!archived && !noProjects && (
        <WaitingOnYou
          workspaceId={workspace.id}
          workspaceSlug={workspace.slug}
          openCount={openThreads}
          // With no live project there's nowhere to file a ticket yet, so offer the step that comes first.
          emptyAction={(projects.data ?? []).some((p) => !p.archived_at && !p.is_sample)
            ? <button type="button" className="bl-quiet" onClick={() => setShowNewTicket(true)}><PlusIcon /> New ticket</button>
            : canCreateProject && <button type="button" className="bl-quiet" onClick={() => setCreateType("website")}><PlusIcon /> Add your first project</button>}
        />
      )}

      {!noProjects && <>
      <div className="bl-tabs" aria-label="Project types">{[['all', 'All projects'], ['website', 'Website'], ['webapp', 'Web App'], ['mobile', 'Mobile App'], ['image', 'Images'], ['pdf', 'PDF']].filter(([key]) => key === "all" || isLaunchProjectKind(key) || (projects.data ?? []).some((p) => projectKind(p) === key)).map(([key, label]) => <button key={key} aria-pressed={type === key} onClick={() => filter("type", key)}>{label}<span className="bl-count">{(projects.data ?? []).filter((p) => Boolean(p.archived_at) === archived && (key === "all" || projectKind(p) === key)).length}</span></button>)}</div>

      <>

      {/* A client or search that arrives in a link still applies, and says so. */}
      {(search || clientFilter) && (
        <div className="bl-tfil-chips">
          {clientFilter && <span className="bl-tfil-chip">Client: {clients.data?.find((c) => c.id === clientFilter)?.name ?? "…"}<button type="button" aria-label="Stop filtering by client" onClick={() => filter("client", "")}>×</button></span>}
          {search && <span className="bl-tfil-chip">Search: {search}<button type="button" aria-label="Stop filtering by search" onClick={() => filter("search", "")}>×</button></span>}
        </div>
      )}

      <div className="bl-filter-bar">
        <div className="bl-segment" role="group" aria-label="Filter projects">
          {HEALTH_FILTERS.map((f) => (
            <button key={f.id} type="button" aria-pressed={health === f.id} onClick={() => filter("status", f.id === "all" ? "" : f.id)}>
              {f.label}<span className="bl-count">{inScope.filter((p) => matchesHealth(f.id, stats.get(p.id))).length}</span>
            </button>
          ))}
        </div>
        <div className="bl-tool-right">
          <Picker label="Sort by" icon={SORT_ICON} value={sort} onChange={(v) => filter("sort", v)} options={[
            { id: "activity", label: "Last activity", sub: "Most recently commented first" },
            { id: "added", label: "Recently added", sub: "Newest projects first" },
            { id: "open", label: "Most open comments", sub: "Busiest projects first" },
            { id: "name", label: "Name A–Z", sub: "Alphabetical" },
          ]} />
          <Picker label="Layout" iconOnly icon={VIEW_ICONS[view] ?? VIEW_ICONS.cards} value={view} onChange={(v) => filter("display", v)} options={[
            { id: "cards", label: "Cards", sub: "Big previews, quick glance" },
            { id: "compact", label: "Compact", sub: "Smaller previews, more per row" },
            { id: "list", label: "List", sub: "One row per project" },
            { id: "table", label: "Table", sub: "Dense, spreadsheet-style" },
          ]} />
        </div>
      </div>

      {!archived && visible.length > 0 && (
        <div className="bl-legend" aria-hidden="true">
          {([...BAR_STATUSES, "resolved"] as const).map((k) => <span key={k}><i style={{ background: STATUS_COLORS[k] }} />{STATUS_LABELS[k]}</span>)}
        </div>
      )}

      {projects.isLoading ? <>
        <p role="status" className="sr-only">Loading projects…</p>
        <div className="bl-projects cards" aria-hidden="true">{[0, 1, 2].map((i) => <div key={i} className="bl-project"><div className="bl-project-preview bl-skeleton" /><div className="bl-project-body"><div className="bl-skeleton" style={{ height: 14, width: "55%", marginBottom: 10 }} /><div className="bl-skeleton" style={{ height: 11, width: "35%" }} /></div></div>)}</div>
      </> : <>
        {projects.error && <p className="bl-error" role="alert">{projects.error.message}</p>}
        {summary.error && <p className="bl-error" role="alert">Project counts could not load: {summary.error.message}</p>}
        {/* Keyed on the active filters so switching tabs/sort/search replays the fade-in
            (UX-AUD-005: motion is decorative only - prefers-reduced-motion already
            flattens every animation/transition duration to ~0 globally, see backline.css). */}
        {view === "table" ? (
          <div key={`${type}-${archived}-${health}-${sort}-${search}-${clientFilter ?? ""}`}>
            <div className="bl-table-wrap bl-projects-table">
              <table className="bl-table">
                <thead><tr>
                  <th scope="col">Project</th>
                  <th scope="col">Source</th>
                  <th scope="col">State</th>
                  <th scope="col" className="bl-col-num">Open</th>
                  <th scope="col" className="bl-col-num">In review</th>
                  <th scope="col" className="bl-col-num">Blocked</th>
                  <th scope="col" className="bl-col-num">Resolved</th>
                  <th scope="col">Client</th>
                  <th scope="col" className="bl-col-num">Last activity</th>
                  <th scope="col" className="bl-col-actions"><span className="sr-only">Actions</span></th>
                </tr></thead>
                <tbody>{visible.map(projectRow)}</tbody>
              </table>
            </div>
            {newProjectTile("bl-new-card bl-new-row")}
          </div>
        ) : (
          <div className={`bl-projects ${view}`} key={`${type}-${archived}-${health}-${sort}-${search}-${clientFilter ?? ""}`}>
            {visible.map(projectCard)}
            {newProjectTile()}
          </div>
        )}
        {/* A project-type tab with nothing in it already shows its "add" tile; only a
            filter or the archive gets a separate empty state. */}
        {!projects.error && visible.length === 0 && (archived || narrowed) && <div className="bl-empty"><EmptyArt kind={narrowed ? "search" : "projects"} /><h2>{narrowed ? "No matching projects" : "No archived projects"}</h2><p>{narrowed ? "Nothing here matches this filter." : "Archived projects appear here. Restore one to review it again."}</p>{narrowed && <button type="button" className="bl-quiet" onClick={clearFilters}>Show all projects</button>}</div>}
      </>}
      </>
      </>}
    </main>
    {createType && <ProjectForm workspace={workspace} initialType={createType} initialUrl={createUrl || undefined} onClose={() => { setCreateType(null); setCreateUrl(""); }} />}{edit && <ProjectForm workspace={workspace} project={edit} onClose={() => setEdit(null)} />}
    {duplicating && <DuplicateProjectDialog project={duplicating} workspaceSlug={workspace.slug} onClose={() => setDuplicating(null)} />}
    {share && <ShareProjectModal project={share} workspaceId={workspace.id} workspaceSlug={workspace.slug} workspaceName={workspace.name} onClose={() => setShare(null)} />}
    {managePages && <ProjectPagesModal project={managePages} activePageId={null} onOpenPage={(pageId) => navigate(`/w/${workspace.slug}/p/${managePages.id}${pageId ? `?page=${encodeURIComponent(pageId)}` : ""}`)} onClose={() => setManagePages(null)} />}
    {showNewTicket && <NewTicket key={workspace.id} workspace={workspace} members={members.data ?? []} onClose={() => setShowNewTicket(false)} />}
  </>;
}
