import type { CSSProperties } from "react";
import type { CommentOut } from "../../../board/api";
import type { PageOut } from "../../../pages/api";
import { CommentRow } from "./CommentRow";
import { commentLanes, type CommentGrouping } from "./lanes";
import { STATUS_META } from "./types";
import type { MemberOut } from "../../../workspaces/api";
import { pageLabel } from "./lanes";

export interface CommentsListProps {
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  allThreads: CommentOut[];
  filteredThreads: CommentOut[];
  sortedThreads: CommentOut[];
  groupBy: CommentGrouping;
  /** Which lanes are folded, by status or page id. */
  folded: ReadonlySet<string>;
  onToggleLane: (lane: string) => void;
  projectId: string;
  pages: PageOut[];
  members: MemberOut[];
  replyCountByCommentId: Map<string, number>;
  onNavigate: (commentId: string) => void;
  /** Resets every list filter - offered when nothing matches them. */
  onClearFilters?: () => void;
  selectedCommentId?: string | null;
}

export function CommentsList({
  isLoading,
  isError,
  onRetry,
  allThreads,
  filteredThreads,
  sortedThreads,
  groupBy,
  folded,
  onToggleLane,
  projectId,
  pages,
  members,
  replyCountByCommentId,
  onNavigate,
  onClearFilters,
  selectedCommentId,
}: CommentsListProps) {
  if (isLoading) {
    return (
      <div className="flex flex-col gap-2 p-3" role="status" aria-label="Loading comments">
        {[0, 1, 2].map((i) => (
          <div key={i} className="bl-skeleton" style={{ height: 84, borderRadius: 3 }} />
        ))}
      </div>
    );
  }

  if (isError) {
    return (
      <div className="bl-review-inline-error" role="alert">
        <span>Comments could not load.</span>
        <button type="button" onClick={onRetry}>
          Try again
        </button>
      </div>
    );
  }

  if (allThreads.length === 0) {
    return (
      <div className="bl-state-panel">
        <h3>No comments yet</h3>
        <p>Click anywhere on the page in Comment mode to leave the first one. Everything left on this project shows up here.</p>
      </div>
    );
  }

  if (filteredThreads.length === 0) {
    return (
      <div className="bl-state-panel">
        <h3>No comments match</h3>
        <p>Nothing matches the current filters. Clear them to see every comment.</p>
        {onClearFilters && (
          <button type="button" className="bl-quiet" onClick={onClearFilters}>
            Clear filters
          </button>
        )}
      </div>
    );
  }

  const lanes = commentLanes(sortedThreads, groupBy, pages);
  // Filtering is asking to see what matches, so nothing stays folded away.
  const narrowed = filteredThreads.length !== allThreads.length;

  return (
    <div className="bl-cm-lanes">
      {lanes.map((lane) => {
        const holdsSelected = lane.comments.some((c) => c.id === selectedCommentId);
        const open = narrowed || holdsSelected || !folded.has(lane.id);
        return (
          <section key={lane.id} className={`bl-cm-lane${open ? " is-open" : ""}`} style={lane.color ? ({ "--c": lane.color } as CSSProperties) : undefined} aria-label={`${lane.title} (${lane.comments.length})`}>
            <button type="button" className="bl-cm-head" aria-expanded={open} onClick={() => onToggleLane(lane.id)}>
              <svg className="bl-cm-chev" viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
              {lane.color && <i className="bl-status-dot" />}
              <span>{lane.title}</span>
              <b>{lane.comments.length}</b>
            </button>
            {open && (
              <ul className="bl-cm-rows">
                {lane.comments.map((comment) => (
                  <CommentRow
                    key={comment.id}
                    comment={comment}
                    projectId={projectId}
                    replyCount={replyCountByCommentId.get(comment.id) ?? 0}
                    members={members}
                    context={groupBy === "page" ? STATUS_META[comment.status].label : pageLabel(pages, comment.page_id)}
                    onNavigate={onNavigate}
                    selected={comment.id === selectedCommentId}
                  />
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
