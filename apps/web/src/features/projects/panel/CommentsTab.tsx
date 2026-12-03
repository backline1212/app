import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";

import * as boardApi from "../../board/api";
import type { CommentOut } from "../../board/api";
import { qk } from "../../../lib/query-keys";
import * as pagesApi from "../../pages/api";
import * as workspacesApi from "../../workspaces/api";
import { CommentDetail } from "./comments/CommentDetail";
import { CommentsList } from "./comments/CommentsList";
import { FilterSortBar } from "./comments/FilterSortBar";
import { commentLanes } from "./comments/lanes";
import { STATUS_META, commentBrowser, commentDeviceType } from "./comments/types";
import { ViewOptionsBar } from "./comments/ViewOptionsBar";
import { useCommentFilters } from "./comments/useCommentFilters";
import type { TouchPanel } from "../../assets/TouchReview";

interface CommentsTabProps {
  projectId: string;
  workspaceId: string;
  currentPageId: string | null;
  selectedCommentId?: string | null;
  /** Selects a comment and takes the canvas to its pin, switching pages if it has to
   * (ProjectOverviewPage's revealComment). */
  onRevealComment?: (commentId: string) => void;
  onMovePin?: (commentId: string) => void;
  /** A pin clicked in the canvas (or a BugHunt AI finding): open that comment here. */
  openCommentRequest?: { commentId: string; nonce: number } | null;
  onOpenRequestHandled?: (nonce: number) => void;
  /** Phone and tablet file review: the list covers the file on screen only. */
  touch?: TouchPanel;
}

export function CommentsTab({
  projectId,
  workspaceId,
  currentPageId,
  selectedCommentId,
  onRevealComment,
  onMovePin,
  openCommentRequest,
  onOpenRequestHandled,
  touch,
}: CommentsTabProps) {
  const commentsQuery = useQuery({
    queryKey: qk.projectComments(projectId),
    queryFn: () => boardApi.listProjectComments(projectId),
  });
  const comments = commentsQuery.data;

  const { data: members = [] } = useQuery({
    queryKey: qk.members(workspaceId),
    queryFn: () => workspacesApi.listMembers(workspaceId),
    enabled: !!workspaceId,
  });

  const { data: pages = [] } = useQuery({
    queryKey: qk.projectPages(projectId),
    queryFn: () => pagesApi.listProjectPages(projectId),
  });

  const {
    activeStatus,
    setActiveStatus,
    hideResolved,
    setHideResolved,
    layerFilter,
    setLayerFilter,
    sortOrder,
    setSortOrder,
    currentPageOnly,
    setCurrentPageOnly,
    lostOnly,
    setLostOnly,
    activeTags,
    setActiveTags,
    activeDeviceTypes,
    setActiveDeviceTypes,
    activeBrowsers,
    setActiveBrowsers,
    activeAssignees,
    setActiveAssignees,
    groupBy,
    setGroupBy,
    openThreadId,
    setOpenThreadId,
    clearFilters,
  } = useCommentFilters();

  const allThreads = useMemo(() => (comments ?? []).filter((c) => !c.parent_id), [comments]);
  // On a phone or tablet the list is for the file on screen, like the count on the bar;
  // another file's comments are found by opening that file.
  const listedThreads = useMemo(() => touch && currentPageId ? allThreads.filter((c) => c.page_id === currentPageId) : allThreads, [touch, currentPageId, allThreads]);
  const lostCount = listedThreads.filter((c) => c.recovery_status !== "ok" && !["resolved", "wont_fix"].includes(c.status)).length;

  // Replies (parent_id set) share the same flat list as top-level comments - grouped
  // here for the reply-count badge and the thread view, the same way BoardPage's own
  // repliesByParent works for the ticket board's copy of this same data.
  const repliesByParent = useMemo(() => {
    const map = new Map<string, CommentOut[]>();
    for (const comment of comments ?? []) {
      if (!comment.parent_id) continue;
      const list = map.get(comment.parent_id) ?? [];
      list.push(comment);
      map.set(comment.parent_id, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.created_at.localeCompare(b.created_at));
    }
    return map;
  }, [comments]);

  const replyCountByCommentId = useMemo(() => {
    const map = new Map<string, number>();
    for (const [parentId, replies] of repliesByParent) map.set(parentId, replies.length);
    return map;
  }, [repliesByParent]);

  const openThreadComment = allThreads.find((c) => c.id === openThreadId) ?? null;

  // Finished lanes start folded; the choice lasts while the panel is open.
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set(["resolved", "wont_fix"]));
  function toggleLane(lane: string) {
    setFolded((current) => {
      const next = new Set(current);
      if (next.has(lane)) next.delete(lane); else next.add(lane);
      return next;
    });
  }

  const filteredThreads = listedThreads.filter((c) => {
    if (hideResolved && c.status === "resolved") return false;
    if (activeStatus && c.status !== activeStatus) return false;
    if (layerFilter !== "all" && c.layer !== layerFilter) return false;
    if (currentPageOnly && currentPageId && c.page_id !== currentPageId) return false;
    if (lostOnly && c.recovery_status === "ok") return false;
    if (activeTags.length > 0 && !activeTags.some((t) => c.tags?.includes(t as NonNullable<CommentOut["tags"]>[number]))) return false;
    if (activeDeviceTypes.length > 0 && !activeDeviceTypes.includes(commentDeviceType(c) ?? "")) return false;
    if (activeBrowsers.length > 0 && !activeBrowsers.includes(commentBrowser(c) ?? "")) return false;
    if (activeAssignees.length > 0 && !activeAssignees.some((a) => c.assignee_id === a || c.assignee_ids?.includes(a))) return false;
    return true;
  });

  const sortedThreads = useMemo(
    () =>
      filteredThreads
        .slice()
        .sort((a, b) =>
          sortOrder === "newest"
            ? b.created_at.localeCompare(a.created_at)
            : a.created_at.localeCompare(b.created_at),
        ),
    [filteredThreads, sortOrder],
  );

  // Clicking a comment opens its detail here *and* takes the canvas to its pin, the
  // two halves of "show me this comment". The canvas side (ProjectOverviewPage) knows
  // which page is loaded and switches to the comment's own page when it isn't that one.
  function openComment(commentId: string) {
    setOpenThreadId(commentId);
    onRevealComment?.(commentId);
  }

  // A pin clicked in the canvas (or a BugHunt AI finding) opens that comment's detail,
  // whether the list or another comment's detail was showing.
  useEffect(() => {
    if (!openCommentRequest) return;
    setOpenThreadId(openCommentRequest.commentId);
    onOpenRequestHandled?.(openCommentRequest.nonce);
  }, [openCommentRequest, onOpenRequestHandled, setOpenThreadId]);

  // A ?thread= link (or an open detail) whose comment was deleted - here or by someone
  // else - falls back to the list instead of keeping a dead id in the URL.
  // Not while a refetch is in flight: a comment just posted in the canvas can be asked
  // for a moment before it reaches this list.
  const settled = commentsQuery.isSuccess && !commentsQuery.isFetching;
  useEffect(() => {
    if (!openThreadId || !settled) return;
    if (!allThreads.some((c) => c.id === openThreadId)) setOpenThreadId(null);
  }, [openThreadId, settled, allThreads, setOpenThreadId]);

  if (openThreadComment) {
    // Previous and next walk the rows in the order the list draws them.
    const order = commentLanes(sortedThreads, groupBy, pages).flatMap((lane) => lane.comments);
    const at = order.findIndex((c) => c.id === openThreadComment.id);
    const nav = at < 0 ? undefined : {
      position: `${at + 1} of ${order.length}`,
      onPrev: at > 0 ? () => openComment(order[at - 1].id) : undefined,
      onNext: at < order.length - 1 ? () => openComment(order[at + 1].id) : undefined,
    };
    return (
      <CommentDetail
        key={openThreadComment.id}
        comment={openThreadComment}
        replies={repliesByParent.get(openThreadComment.id) ?? []}
        projectId={projectId}
        workspaceId={workspaceId}
        members={members}
        pages={pages}
        onBack={() => setOpenThreadId(null)}
        nav={nav}
        onShowOnPage={(commentId) => onRevealComment?.(commentId)}
        onMovePin={onMovePin}
        touch={touch}
      />
    );
  }

  return (
    <div className={`flex flex-col gap-3 p-4${touch ? " bl-touch-comments" : ""}`}>
      <p className="bl-cm-count">
        {filteredThreads.length === listedThreads.length
          ? `${listedThreads.length} ${listedThreads.length === 1 ? "comment" : "comments"}`
          : `${filteredThreads.length} of ${listedThreads.length} comments`}
        {touch && currentPageId && <span>on this file</span>}
        {/* A status that arrives in a link still applies, and says so. */}
        {activeStatus && (
          <span className="bl-tfil-chip">
            {STATUS_META[activeStatus]?.label ?? activeStatus}
            <button type="button" aria-label="Stop filtering by status" onClick={() => setActiveStatus(null)}>×</button>
          </span>
        )}
      </p>

      <FilterSortBar
        allThreads={listedThreads}
        members={members}
        sortOrder={sortOrder}
        setSortOrder={setSortOrder}
        layerFilter={layerFilter}
        setLayerFilter={setLayerFilter}
        activeTags={activeTags}
        setActiveTags={setActiveTags}
        activeDeviceTypes={activeDeviceTypes}
        setActiveDeviceTypes={setActiveDeviceTypes}
        activeBrowsers={activeBrowsers}
        setActiveBrowsers={setActiveBrowsers}
        activeAssignees={activeAssignees}
        setActiveAssignees={setActiveAssignees}
      />

      <ViewOptionsBar
        currentPageId={currentPageId}
        currentPageOnly={currentPageOnly}
        setCurrentPageOnly={setCurrentPageOnly}
        hideResolved={hideResolved}
        setHideResolved={setHideResolved}
        groupBy={groupBy}
        setGroupBy={setGroupBy}
        hidePageOnly={Boolean(touch)}
      />

      {(lostCount > 0 || lostOnly) && (
        <div className="bl-lost-pins" role="status">
          <span>{lostOnly ? lostCount === 0 ? "Every open comment is pinned again." : `Showing ${lostCount} ${lostCount === 1 ? "comment" : "comments"} whose element wasn't found after a site change. Open one and choose Re-pin.` : `${lostCount} ${lostCount === 1 ? "comment has" : "comments have"} lost ${lostCount === 1 ? "its" : "their"} place after a site change.`}</span>
          <button type="button" className="bl-quiet" onClick={() => setLostOnly(!lostOnly)}>{lostOnly ? "Show all" : "Show them"}</button>
        </div>
      )}

      <CommentsList
        isLoading={commentsQuery.isLoading}
        isError={commentsQuery.isError}
        onRetry={() => commentsQuery.refetch()}
        allThreads={listedThreads}
        filteredThreads={filteredThreads}
        sortedThreads={sortedThreads}
        groupBy={groupBy}
        folded={folded}
        onToggleLane={toggleLane}
        projectId={projectId}
        pages={pages}
        members={members}
        replyCountByCommentId={replyCountByCommentId}
        onNavigate={openComment}
        onClearFilters={clearFilters}
        selectedCommentId={selectedCommentId}
      />
    </div>
  );
}
