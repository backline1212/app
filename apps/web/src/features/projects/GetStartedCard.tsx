import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { projectCan } from "../../lib/project-roles";
import { LAUNCH_PROJECT_KINDS, type LaunchProjectKind } from "../../lib/launch-project-types";
import { qk } from "../../lib/query-keys";
import { planLimitUpgrade, type PaidPlanId } from "../billing/api";
import * as integrationsApi from "../integrations/api";
import { ConnectForm } from "../integrations/components/ConnectForm";
import { ProviderMark } from "../integrations/components/ProviderMark";
import { PROVIDER_BY_TYPE, providerName } from "../integrations/providers";
import * as shareLinksApi from "../share-links/api";
import { reviewLinkState } from "../share-links/link-state";
import * as workspacesApi from "../workspaces/api";
import type { WorkspaceOut } from "../workspaces/api";
import { reviewLinkUrl, useReviewDomain } from "../workspaces/review-url";
import { InviteDialog } from "../workspaces/team/InviteDialog";
import type * as api from "./api";
import { useQuickProject } from "./useQuickProject";

const KIND_LABELS: Record<LaunchProjectKind, string> = { website: "Website", image: "Images", pdf: "PDF" };
const TOOLS = (["slack", "jira", "github"] as const).flatMap((type) => PROVIDER_BY_TYPE.get(type) ?? []);

// Interface preferences only, kept in this browser. Blocked storage means defaults.
function readFlag(key: string): boolean {
  try { return localStorage.getItem(key) === "1"; } catch { return false; }
}
function writeFlag(key: string, on: boolean) {
  try { if (on) localStorage.setItem(key, "1"); else localStorage.removeItem(key); } catch { /* lasts for this visit only */ }
}

const Chevron = () => (
  <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
);
const Tick = () => (
  <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m5 13 4 4 10-10" /></svg>
);

/* A new workspace's next steps as a short list of setup tickets, ticked from what has
 * really happened (TDR-0236, TDR-0246). Each row opens in place. The list folds to one
 * line instead of disappearing, and can be dismissed once it is finished. */
export function GetStartedCard({
  workspace,
  projects,
  stats,
  memberCount,
  onShare,
}: {
  workspace: WorkspaceOut;
  projects: api.ProjectOut[] | undefined;
  stats: Map<string, { total: number }>;
  memberCount: number | undefined;
  onShare: (project: api.ProjectOut) => void;
}) {
  const key = (name: string) => `backline:get-started-${name}:${workspace.id}`;
  const [dismissed, setDismissed] = useState(() => readFlag(key("dismissed")));
  const [folded, setFolded] = useState(() => readFlag(key("folded")));
  // Copying the review link finishes the second step; a real comment does too.
  const [linkCopied, setLinkCopied] = useState(() => readFlag(key("link-copied")));
  // null: the next step is open; -1: the person closed every row.
  const [picked, setPicked] = useState<number | null>(null);
  // Held here so closing a row does not lose a project that is being created.
  const quick = useQuickProject(workspace.id);
  const integrations = useQuery({ queryKey: qk.integrations(workspace.id), queryFn: () => integrationsApi.listIntegrations(workspace.id) });

  const ready = Boolean(projects) && memberCount !== undefined;
  const real = (projects ?? []).filter((project) => !project.is_sample && !project.archived_at);
  const firstReal = real[0];
  const received = real.some((project) => (stats.get(project.id)?.total ?? 0) > 0);
  const done = [
    real.length > 0,
    received || (linkCopied && real.length > 0),
    (memberCount ?? 0) > 1,
    (integrations.data?.length ?? 0) > 0,
  ];
  // Connecting a tool is optional and not counted.
  const required = [0, 1, 2];
  const doneCount = required.filter((i) => done[i]).length;
  const complete = doneCount === required.length;

  // "Setup complete" is only said to someone who saw the list unfinished here, so an
  // established workspace is not congratulated for work done long ago.
  const seenKey = key("seen");
  useEffect(() => {
    if (ready && !complete) writeFlag(seenKey, true);
  }, [ready, complete, seenKey]);

  if (!ready) return null;
  // With no projects at all the list is the only thing on the page, so it always shows.
  if (dismissed && projects!.length > 0) return null;
  if (complete && !readFlag(seenKey)) return null;

  function fold(next: boolean) { setFolded(next); writeFlag(key("folded"), next); }
  function dismiss() { setDismissed(true); writeFlag(key("dismissed"), true); }

  const firstOpen = required.find((i) => !done[i]) ?? 3;
  // A saved project ticks the first step, so that row is held open while its files
  // upload or after they fail, and the progress and retry stay in view.
  const open = picked ?? (quick.pending || quick.error ? 0 : firstOpen);

  const steps = [
    { title: "Add a project for a client", note: "Website, images or PDF", detail: "A website address, images or a PDF." },
    { title: "Get your first feedback", note: "Client comments without an account", detail: "Send the review link. Your client comments without an account." },
    { title: "Invite a teammate", note: "Assign and reply together", detail: "Assign feedback and reply together." },
    { title: "Connect Slack, Jira or GitHub", note: "Posts new feedback there", detail: "New feedback posts where your team already works.", optional: true },
  ];

  // The row just finished stays in view before the list gives way to this line.
  if (complete && picked !== 1) {
    return (
      <section className="bl-setup is-complete" aria-labelledby="bl-setup-title">
        <span className="bl-setup-ring" data-status="done" aria-hidden="true" />
        <div>
          <h2 id="bl-setup-title">Setup complete</h2>
          <p>{done[3] ? "A tool is connected for new feedback." : received ? "Your first review is running." : "Your review link is ready to send."}</p>
        </div>
        {!done[3] && <Link className="bl-quiet" to={`/w/${workspace.slug}/integrations`}>Connect a tool</Link>}
        <button type="button" className="bl-setup-toggle" onClick={dismiss}>Dismiss</button>
      </section>
    );
  }

  return (
    <section className={`bl-setup${folded ? " is-folded" : ""}`} aria-labelledby="bl-setup-title">
      <header>
        <h2 id="bl-setup-title">Get started</h2>
        <span>{doneCount} of {required.length} done</span>
        {folded && <span className="bl-setup-next">Next: {steps[firstOpen].title}</span>}
        <button type="button" className="bl-setup-toggle" aria-expanded={!folded} onClick={() => fold(!folded)}>
          {folded ? "Show setup" : "Hide setup"}<Chevron />
        </button>
      </header>
      {!folded && (
        <ol>
          {steps.map((step, i) => {
            const isOpen = open === i;
            return (
              <li key={step.title} className={`${isOpen ? "is-open" : ""}${done[i] ? " is-done" : ""}`}>
                <button type="button" className="bl-setup-row" aria-expanded={isOpen} onClick={() => setPicked(isOpen ? -1 : i)}>
                  <span className="bl-setup-ring" data-status={done[i] ? "done" : "todo"} aria-hidden="true" />
                  <span className="bl-setup-title">{step.title}{step.optional && <em> Optional</em>}</span>
                  <span className="bl-setup-note">{i === 1 && done[1] && !received ? "Link copied. Waiting for a comment" : step.note}</span>
                  <span className="bl-setup-side">
                    {done[i]
                      ? <span className="bl-setup-done"><Tick />Done</span>
                      : <span className="bl-setup-arrow"><Chevron /></span>}
                  </span>
                </button>
                {isOpen && (
                  <div className="bl-setup-detail">
                    <p>{step.detail}</p>
                    {i === 0 && <ProjectStep project={firstReal} workspaceSlug={workspace.slug} quick={quick} />}
                    {i === 1 && <FeedbackStep workspaceId={workspace.id} project={firstReal} received={received} copied={linkCopied} onCopied={() => { setLinkCopied(true); writeFlag(key("link-copied"), true); setPicked(1); }} onShare={onShare} onFirstStep={() => setPicked(0)} />}
                    {i === 2 && <InviteStep workspace={workspace} memberCount={memberCount!} />}
                    {i === 3 && <ConnectStep workspace={workspace} connected={integrations.data ?? []} />}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

function Result({ children }: { children: ReactNode }) {
  return <p className="bl-setup-result"><span className="bl-setup-ring" data-status="done" aria-hidden="true" /><span>{children}</span></p>;
}

function ProjectStep({ project, workspaceSlug, quick }: {
  project: api.ProjectOut | undefined;
  workspaceSlug: string;
  quick: ReturnType<typeof useQuickProject>;
}) {
  const [kind, setKind] = useState<LaunchProjectKind>("website");
  const [url, setUrl] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const needsUrl = kind === "website";
  const upgrade = planLimitUpgrade(quick.error);
  if (!quick.pending && quick.unfinished) {
    return (
      <>
        <p className="bl-error" role="alert">{quick.unfinished.name} was created, but its files did not all upload. {quick.error?.message}</p>
        <div className="bl-setup-form">
          <button type="button" className="bl-button" onClick={quick.retry}>Retry upload</button>
          <Link className="bl-text-link" to={`/w/${workspaceSlug}/p/${quick.unfinished.id}`}>Open project</Link>
        </div>
      </>
    );
  }
  if (!quick.pending && project) return <Result><Link className="bl-text-link" to={`/w/${workspaceSlug}/p/${project.id}`}>{project.name}</Link> is ready for review.</Result>;
  function submit(event: FormEvent) {
    event.preventDefault();
    if (kind !== "website") picker.current?.click();
    else if (url.trim()) quick.create({ kind, url });
  }
  return (
    <>
      <div className="bl-setup-kinds" role="group" aria-label="What are you reviewing?">
        {LAUNCH_PROJECT_KINDS.map((id) => <button key={id} type="button" aria-pressed={kind === id} disabled={quick.pending} onClick={() => setKind(id)}>{KIND_LABELS[id]}</button>)}
      </div>
      <form className="bl-setup-form" onSubmit={submit}>
        {needsUrl && <input className="bl-input" type="text" inputMode="url" aria-label="Website address" placeholder="client-site.com" value={url} disabled={quick.pending} onChange={(event) => setUrl(event.target.value)} />}
        <button type="submit" className="bl-button" disabled={quick.pending || (needsUrl && !url.trim())}>{quick.pending ? "Creating…" : needsUrl ? "Create project" : "Choose files"}</button>
        <input ref={picker} type="file" hidden multiple={kind === "image"} accept={kind === "pdf" ? "application/pdf" : "image/png,image/jpeg,image/webp,image/gif"} onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          // Cleared so that picking the same files again is noticed.
          event.target.value = "";
          if (kind !== "website" && files.length) quick.create({ kind, files });
        }} />
      </form>
      {!quick.pending && quick.error && <p className="bl-error" role="alert">{quick.error.message}{upgrade && <> <Link to={`/w/${workspaceSlug}/billing?upgrade=${upgrade}`}>See plans</Link></>}</p>}
    </>
  );
}

function FeedbackStep({ workspaceId, project, received, copied, onCopied, onShare, onFirstStep }: {
  workspaceId: string;
  project: api.ProjectOut | undefined;
  received: boolean;
  copied: boolean;
  onCopied: () => void;
  onShare: (project: api.ProjectOut) => void;
  onFirstStep: () => void;
}) {
  const canShare = Boolean(project && projectCan(project, "edit"));
  const links = useQuery({ queryKey: qk.shareLinks(project?.id ?? ""), queryFn: () => shareLinksApi.listShareLinks(project!.id), enabled: canShare && !received });
  const domain = useReviewDomain(workspaceId);
  const [failed, setFailed] = useState(false);

  if (received) return <Result>A comment has arrived on your project.</Result>;
  if (!project) {
    return (
      <>
        <p>Add a project first. The review link comes with it.</p>
        <button type="button" className="bl-quiet" onClick={onFirstStep}>Go to the first step</button>
      </>
    );
  }
  const link = links.data?.find((item) => reviewLinkState(item) === "active");
  if (!link) {
    const checking = canShare && links.isLoading;
    return (
      <>
        {links.isError && <p className="bl-error" role="alert">Review links could not load.</p>}
        <button type="button" className="bl-button" disabled={checking} onClick={() => onShare(project)}>
          {checking ? "Checking links…" : "Create review link"}
        </button>
      </>
    );
  }
  const address = reviewLinkUrl(link.token, domain);
  async function copyLink() {
    try { await navigator.clipboard.writeText(address); setFailed(false); onCopied(); } catch { setFailed(true); }
  }
  return (
    <>
      <div className="bl-setup-form">
        <input className="bl-input" readOnly aria-label={`Review link for ${project.name}`} value={address} onFocus={(event) => event.target.select()} />
        <button type="button" className={copied ? "bl-quiet bl-setup-copied" : "bl-button"} onClick={() => void copyLink()}>{copied ? <><Tick />Copied. Copy again</> : "Copy review link"}</button>
      </div>
      {copied && <p className="bl-setup-wait" role="status"><i aria-hidden="true" />Link copied. Send it to your client; their first comment shows up here.</p>}
      {failed && <p className="bl-error" role="alert">Select the link and copy it manually.</p>}
    </>
  );
}

function InviteStep({ workspace, memberCount }: { workspace: WorkspaceOut; memberCount: number }) {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [dialog, setDialog] = useState(false);
  const [upgrade, setUpgrade] = useState<PaidPlanId | null>(null);
  const invite = useMutation({
    mutationFn: () => workspacesApi.inviteMember(workspace.id, email.trim(), "member"),
    onSuccess: () => {
      setEmail("");
      void queryClient.invalidateQueries({ queryKey: qk.members(workspace.id) });
      void queryClient.invalidateQueries({ queryKey: qk.accessMatrix(workspace.id) });
    },
    onError: (error) => setUpgrade(planLimitUpgrade(error)),
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    setUpgrade(null);
    if (email.trim() && !invite.isPending) invite.mutate();
  }
  return (
    <>
      {memberCount > 1 && <Result>{memberCount} people are in this workspace.</Result>}
      <form className="bl-setup-form" onSubmit={submit}>
        <input className="bl-input" type="email" required aria-label="Teammate's email" placeholder="name@company.com" value={email} onChange={(event) => setEmail(event.target.value)} />
        <button type="submit" className="bl-button" disabled={!email.trim() || invite.isPending}>{invite.isPending ? "Sending…" : "Send invite"}</button>
      </form>
      {invite.error && <p className="bl-error" role="alert">{invite.error.message}{upgrade && <> <Link to={`/w/${workspace.slug}/billing?upgrade=${upgrade}`}>See plans</Link></>}</p>}
      {invite.data && (
        <p role="status" className="bl-setup-hint">
          {invite.data.invite_email_sent === false
            ? `${invite.data.email} was added, but the invitation email couldn't be sent. Use Resend invite on their profile.`
            : `Invite sent to ${invite.data.email}.`}
        </p>
      )}
      <p className="bl-setup-hint">They join as a member. <button type="button" className="bl-text-link" onClick={() => setDialog(true)}>Choose a role or use a room code</button></p>
      {dialog && <InviteDialog workspace={workspace} onClose={() => setDialog(false)} />}
    </>
  );
}

function ConnectStep({ workspace, connected }: { workspace: WorkspaceOut; connected: integrationsApi.IntegrationOut[] }) {
  const queryClient = useQueryClient();
  const [choice, setChoice] = useState<string | null>(null);
  const oauthApps = useQuery({ queryKey: qk.oauthApps(workspace.id), queryFn: integrationsApi.listOAuthApps, staleTime: 5 * 60_000 });
  const provider = TOOLS.find((item) => item.type === choice);
  const needsDestination = connected.find((item) => item.needs_destination);
  return (
    <>
      {connected.length > 0 && <Result>Connected: {[...new Set(connected.map((item) => providerName(item.type)))].join(", ")}.</Result>}
      {needsDestination && <p className="bl-setup-hint"><Link className="bl-text-link" to={`/w/${workspace.slug}/integrations?setup=${needsDestination.id}`}>Choose where tickets go</Link></p>}
      <div className="bl-setup-tools" role="group" aria-label="Choose a tool">
        {TOOLS.map((item) => (
          <button key={item.type} type="button" aria-pressed={choice === item.type} onClick={() => setChoice(choice === item.type ? null : item.type)}>
            <ProviderMark provider={item} size={36} />
            <span><strong>{item.name}</strong><small>{item.kind === "notifier" ? "Posts to a channel" : "Files issues"}</small></span>
          </button>
        ))}
        <Link className="bl-text-link" to={`/w/${workspace.slug}/integrations`}>All integrations</Link>
      </div>
      {provider && (
        <div className="bl-setup-connect">
          <ConnectForm
            key={provider.type}
            provider={provider}
            workspace={workspace}
            oauthApp={provider.oauth ? oauthApps.data?.find((app) => app.type === provider.type) : undefined}
            onConnected={() => { setChoice(null); void queryClient.invalidateQueries({ queryKey: qk.integrations(workspace.id) }); }}
            onCancel={() => setChoice(null)}
          />
        </div>
      )}
    </>
  );
}
