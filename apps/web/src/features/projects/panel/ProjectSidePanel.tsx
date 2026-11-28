import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";

import type { ProjectOut } from "../api";
import { CommentsTab } from "./CommentsTab";
import { DetailsTab } from "./DetailsTab";
import {
  CommentsIcon,
  DetailsIcon,
  IntegrationsIcon,
  SparkleIcon,
} from "./icons";
import { IntegrationsTab } from "./IntegrationsTab";
import { useAssistantStore } from "../../../stores/assistantStore";
import { projectCan } from "../../../lib/project-roles";
import { SheetHandle, type TouchPanel } from "../../assets/TouchReview";

type TabId = "details" | "comments" | "integrations";

const TABS: { id: TabId; label: string; icon: typeof DetailsIcon }[] = [
  { id: "details", label: "Details", icon: DetailsIcon },
  { id: "comments", label: "Comments", icon: CommentsIcon },
  { id: "integrations", label: "Integrations", icon: IntegrationsIcon },
];

const TAB_TITLES: Record<TabId, string> = {
  details: "About this project",
  comments: "Comments",
  integrations: "Integrations",
};

interface ProjectSidePanelProps {
  project: ProjectOut;
  workspaceId: string;
  workspaceSlug: string;
  workspaceName: string;
  /** The page selected in the canvas. */
  currentPageId: string | null;
  selectedCommentId?: string | null;
  /** Selects a comment and takes the canvas to its pin (ProjectOverviewPage). */
  onRevealComment?: (commentId: string) => void;
  onMovePin?: (commentId: string) => void;
  /** Set each time a pin is clicked in the canvas - brings up the Comments tab on that
   * comment's detail. */
  openCommentRequest?: { commentId: string; nonce: number } | null;
  /** Set on phone and tablet file reviews (docs/tdr/0253). */
  touch?: TouchPanel;
}

// Escape closes the drawer - except while it's being used for something Escape already
// means something else to: a field with text in it (which the drawer closing would
// throw away), a menu or date picker that handled the key itself, or a dialog on top.
function escapeClosesDrawer(event: KeyboardEvent): boolean {
  if (event.key !== "Escape" || event.defaultPrevented) return false;
  const target = event.target as HTMLElement | null;
  if (!target) return true;
  if (target.closest("dialog, [role='dialog'], .bl-dp, .bl-comment-popover")) return false;
  if (target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && target.type !== "checkbox")) {
    return target.value.trim() === "";
  }
  return !target.isContentEditable;
}

// Collapsed by default (just the icon rail) - clicking a tab opens its panel; clicking
// the already-open tab again, or its own close button, collapses it back. Only one tab
// panel is ever open at a time, matching the reference this was modeled on.
export function ProjectSidePanel({
  project,
  workspaceId,
  workspaceSlug,
  workspaceName,
  currentPageId,
  selectedCommentId,
  onRevealComment,
  onMovePin,
  openCommentRequest,
  touch,
}: ProjectSidePanelProps) {
  // BugHunt reviews a live website's open comments; offered on website projects.
  const isWebsite = (project.project_type ?? "website") === "website";
  const ask = useAssistantStore((state) => state.ask);
  // Persist panel choice without replacing the page/thread/filter parameters.
  // Legacy thread/comment links open Comments when no explicit panel was chosen.
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedPanel = searchParams.get("panel");
  const activeTab: TabId | null = requestedPanel === "closed" ? null
    : requestedPanel && Object.prototype.hasOwnProperty.call(TAB_TITLES, requestedPanel) ? requestedPanel as TabId
    : searchParams.get("thread") || searchParams.get("comment") ? "comments" : null;
  const setActiveTab = useCallback((id: TabId | null) => {
    setSearchParams(previous => {
      const next = new URLSearchParams(previous);
      next.set("panel", id ?? "closed");
      return next;
    }, { replace: true });
  }, [setSearchParams]);
  const openedRequest = useRef<number | null>(null);

  // A request is acted on once: reopening the Comments tab later mustn't jump back to
  // the comment some earlier pin click asked for.
  const [handledNonce, setHandledNonce] = useState(0);
  const latestOpenRequest = openCommentRequest && openCommentRequest.nonce > handledNonce ? openCommentRequest : null;

  // Whatever tab (if any) was open before, a pin click brings up Comments.
  useEffect(() => {
    if (openCommentRequest && openCommentRequest.nonce !== openedRequest.current) {
      openedRequest.current = openCommentRequest.nonce;
      setActiveTab("comments");
    }
  }, [openCommentRequest, setActiveTab]);

  function toggleTab(id: TabId) {
    setActiveTab(activeTab === id ? null : id);
  }

  useEffect(() => {
    if (!activeTab) return;
    function onKeyDown(event: KeyboardEvent) {
      if (escapeClosesDrawer(event)) setActiveTab(null);
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [activeTab, setActiveTab]);

  return (
    <div className="bl-review-sidepanel">
      {activeTab && (
        <div className="bl-review-drawer" role="complementary" aria-label={TAB_TITLES[activeTab]}>
          {touch?.sheet && <SheetHandle full={touch.sheet.full} onFull={touch.sheet.onFull} onClose={() => setActiveTab(null)} />}
          <div className="bl-review-drawer-head">
            <h2 className="text-sm font-semibold">{TAB_TITLES[activeTab]}</h2>
            <button
              onClick={() => setActiveTab(null)}
              aria-label="Close panel"
              className="bl-review-drawer-close"
            >
              ×
            </button>
          </div>
          <div className="flex-1 overflow-y-auto">
            {activeTab === "details" && (
              <DetailsTab
                project={project}
                workspaceId={workspaceId}
                workspaceSlug={workspaceSlug}
                workspaceName={workspaceName}
              />
            )}
            {activeTab === "comments" && (
              <CommentsTab
                projectId={project.id}
                workspaceId={workspaceId}
                currentPageId={currentPageId}
                selectedCommentId={selectedCommentId}
                onRevealComment={onRevealComment}
                onMovePin={onMovePin}
                openCommentRequest={latestOpenRequest}
                onOpenRequestHandled={setHandledNonce}
                touch={touch}
              />
            )}
            {activeTab === "integrations" && (
              <IntegrationsTab
                project={project}
                workspaceId={workspaceId}
                workspaceSlug={workspaceSlug}
              />
            )}
          </div>
        </div>
      )}

      <nav className="bl-review-panel-rail" aria-label="Project panel">
        {TABS.map(({ id, label, icon: TabIcon }) => (
          <button
            key={id}
            onClick={() => toggleTab(id)}
            aria-pressed={activeTab === id}
            aria-label={label}
            className={`bl-review-panel-tab ${activeTab === id ? "is-active" : ""}`}
          >
            <TabIcon />
            <span>{label}</span>
          </button>
        ))}

        {isWebsite && projectCan(project, "edit") && (
          <button
            type="button"
            onClick={() => ask(`Check the open tickets in the project "${project.name}": rank them by severity, point out likely duplicates and propose priority changes.`)}
            aria-label="BugHunt AI"
            className="bl-review-panel-tab bl-review-ai-tab"
          >
            <span className="bl-review-ai-mark">
              <SparkleIcon width={13} height={13} stroke="none" fill="currentColor" />
            </span>
            <span>BugHunt AI</span>
          </button>
        )}
        <button type="button" onClick={() => ask()} aria-label="Backline AI" className="bl-review-panel-tab bl-review-ask-tab">
          <SparkleIcon />
          <span>Backline AI</span>
        </button>
      </nav>
    </div>
  );
}
