import { Avatar } from "@backline/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useProjectRole } from "../../use-project";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import * as boardApi from "../../../board/api";
import type { CommentOut, CommentStatus } from "../../../board/api";
import { ConfirmDialog } from "../../../../components/ConfirmDialog";
import { useToast } from "../../../../components/Toast";
import { qk } from "../../../../lib/query-keys";
import { upsertProjectComment } from "../../../../lib/comment-cache";
import { useFloatingPosition } from "../../../../lib/use-floating-position";
import { useOnClickOutside } from "../../../../lib/use-click-outside";
import { renderWithMentions } from "../../../../lib/mentions";
import { ticketRef } from "../../../../lib/ticket-ref";
import { timeAgo } from "../../../../lib/time";
import { isClosed } from "../../../../lib/workflow";
import type { MemberOut } from "../../../workspaces/api";
import { PRIORITY_META, STATUS_META, STATUS_ORDER, dueMeta } from "./types";

export interface CommentRowProps {
  comment: CommentOut;
  projectId: string;
  replyCount: number;
  members: MemberOut[];
  /** What the second line starts with: the page when grouped by status, the status
   * when grouped by page. */
  context: string;
  onNavigate: (commentId: string) => void;
  selected?: boolean;
}

// The one step a ticket row offers: the next status in the usual order.
const NEXT_STEP: Record<CommentStatus, { to: CommentStatus; label: string }> = {
  todo: { to: "in_progress", label: "Start" },
  in_progress: { to: "in_review", label: "Review" },
  in_review: { to: "resolved", label: "Resolve" },
  blocked: { to: "in_progress", label: "Unblock" },
  resolved: { to: "todo", label: "Reopen" },
  wont_fix: { to: "todo", label: "Reopen" },
};

function memberName(members: MemberOut[], userId: string): string {
  const member = members.find((m) => m.user_id === userId);
  return member?.name || member?.email || "Former member";
}

export function CommentRow({
  comment,
  projectId,
  replyCount,
  members,
  context,
  onNavigate,
  selected = false,
}: CommentRowProps) {
  const [showMenu, setShowMenu] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const queryClient = useQueryClient();
  const { toast } = useToast();
  // Moving and deleting threads is triage: editors and managers only (TDR-0056).
  const { canEdit } = useProjectRole(projectId);

  // Portaled to <body> (see the render below) so it can escape the review drawer's
  // own overflow-y:auto - a plain absolutely-positioned child gets clipped for any
  // row that isn't near the bottom of the drawer's visible scroll area.
  const popoverPos = useFloatingPosition(triggerRef, popoverRef, showMenu);
  useOnClickOutside([menuRef, popoverRef], () => setShowMenu(false));

  useEffect(() => {
    if (!showMenu) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      // Captured and stopped here, ahead of the review drawer's own Escape (which would
      // close the whole panel): Escape only closes this menu.
      event.stopPropagation();
      setShowMenu(false);
      triggerRef.current?.focus();
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [showMenu]);

  // Merged into the cached list straight away, like the detail's edits, rather than
  // refetching every comment in the project for one changed status.
  const statusMutation = useMutation({
    mutationFn: (status: CommentStatus) => boardApi.updateComment(comment.id, { status }, comment.revision ?? 0),
    onSuccess: (updated) => upsertProjectComment(queryClient, projectId, updated),
    onError: () => toast("Couldn't change that comment's status. Try again.", "error"),
  });

  const deleteThreadMutation = useMutation({
    mutationFn: () => boardApi.deleteThread(comment.id),
    onSuccess: () => {
      setConfirmDelete(false);
      queryClient.setQueryData<CommentOut[]>(qk.projectComments(projectId), (old) =>
        old ? old.filter((c) => c.id !== comment.id && c.parent_id !== comment.id) : old,
      );
      void queryClient.invalidateQueries({ queryKey: qk.projectPages(projectId) });
      toast(`Deleted ${ticketRef(comment)}`, "success");
    },
    onError: () => {
      setConfirmDelete(false);
      toast("Couldn't delete that thread. Try again.", "error");
    },
  });

  // A comment selected from its pin in the canvas (not from this list) can be scrolled
  // out of view in the drawer - bring it in. "nearest" is a no-op when the row is
  // already visible, which a row that was just clicked here always is.
  const rowRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (selected) rowRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [selected]);

  const priority = comment.priority ? PRIORITY_META[comment.priority] : null;
  const due = dueMeta(comment.due_at, isClosed(comment.status));
  const assigneeIds = comment.assignee_ids?.length
    ? comment.assignee_ids
    : comment.assignee_id
      ? [comment.assignee_id]
      : [];
  const orphaned = comment.recovery_status !== "ok";
  const step = NEXT_STEP[comment.status];
  const facts = [
    context,
    comment.author_name,
    timeAgo(comment.created_at),
    replyCount > 0 ? `${replyCount} ${replyCount === 1 ? "reply" : "replies"}` : null,
    comment.layer === "team" ? "Team only" : null,
    orphaned ? "Pin lost" : null,
  ].filter(Boolean).join(" · ");

  return (
    <li
      ref={rowRef}
      className={`bl-cm-row${selected ? " is-selected" : ""}${isClosed(comment.status) ? " is-closed" : ""}`}
    >
      <button
        type="button"
        className="bl-cm-open"
        onClick={() => onNavigate(comment.id)}
        aria-current={selected ? "true" : undefined}
        aria-label={`${ticketRef(comment)} by ${comment.author_name}: ${comment.body.slice(0, 80)}`}
        title={orphaned ? "This comment's position on the page could not be confirmed after a page change" : "Open this comment"}
      >
        <span className="bl-tk-prio" style={{ background: priority?.color ?? "var(--line)" }} title={priority ? `${priority.label} priority` : "No priority"} />
        <span className="bl-tid">{ticketRef(comment)}</span>
        <span className="bl-cm-main">
          <span className="bl-cm-title">{renderWithMentions(comment.body)}</span>
          <span className="bl-cm-facts">
            {facts}
            {due && <span className={`bl-due ${due.tone}`}> · {due.text}</span>}
          </span>
        </span>
        {assigneeIds.length > 0 && (
          <span className="bl-cm-faces" title={`Assigned to ${assigneeIds.map((id) => memberName(members, id)).join(", ")}`}>
            {assigneeIds.slice(0, 3).map((id) => (
              <Avatar key={id} name={memberName(members, id)} size={20} />
            ))}
          </span>
        )}
      </button>
      {/* Moving a thread is triage: editors and managers only. */}
      {canEdit && (
        <span className="bl-cm-actions">
          <button
            type="button"
            className="bl-cm-step"
            disabled={statusMutation.isPending}
            onClick={() => statusMutation.mutate(step.to)}
            title={`Move to ${STATUS_META[step.to].label}`}
          >
            {step.label}
          </button>
          <span className="bl-comment-popover-anchor" ref={menuRef}>
            <button
              ref={triggerRef}
              type="button"
              onClick={() => setShowMenu((prev) => !prev)}
              aria-label={`Options for ${ticketRef(comment)}`}
              aria-haspopup="menu"
              aria-expanded={showMenu}
              className="bl-cm-more"
            >
              <svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true">
                <circle cx="3" cy="8" r="1.3" />
                <circle cx="8" cy="8" r="1.3" />
                <circle cx="13" cy="8" r="1.3" />
              </svg>
            </button>
            {showMenu && createPortal(
              <div
                ref={popoverRef}
                className="bl-comment-popover bl-comment-menu"
                role="menu"
                aria-label="Comment options"
                style={{
                  position: "fixed",
                  top: popoverPos?.top ?? -9999,
                  left: popoverPos?.left ?? -9999,
                  visibility: popoverPos ? "visible" : "hidden",
                }}
              >
                <div className="bl-review-popover-label">Move to</div>
                {STATUS_ORDER.map((status) => (
                  <button
                    key={status}
                    type="button"
                    role="menuitemradio"
                    aria-checked={status === comment.status}
                    onClick={() => {
                      setShowMenu(false);
                      triggerRef.current?.focus();
                      if (status !== comment.status) statusMutation.mutate(status);
                    }}
                    className="bl-review-menu-row"
                  >
                    <span className="bl-cd-opt">
                      <span className="bl-status-dot" style={{ background: STATUS_META[status].color }} />
                      {STATUS_META[status].label}
                    </span>
                  </button>
                ))}
                <div style={{ borderTop: "1px solid var(--line-soft)", margin: "4px 0" }} />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setShowMenu(false);
                    setConfirmDelete(true);
                  }}
                  className="bl-review-menu-row"
                  style={{ color: "var(--bl-error)" }}
                >
                  Delete thread…
                </button>
              </div>,
              document.body
            )}
          </span>
        </span>
      )}

      {confirmDelete && createPortal(
          <ConfirmDialog
            title={`Delete ${ticketRef(comment)}?`}
            message={
              replyCount > 0
                ? `This deletes the comment and its ${replyCount} ${replyCount === 1 ? "reply" : "replies"} for everyone, including the client.`
                : "This deletes the comment for everyone, including the client."
            }
            confirmLabel="Delete thread"
            destructive
            pending={deleteThreadMutation.isPending}
            onConfirm={() => deleteThreadMutation.mutate()}
            onCancel={() => setConfirmDelete(false)}
          />,
        document.body,
      )}
    </li>
  );
}
