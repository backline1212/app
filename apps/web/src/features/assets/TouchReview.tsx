import { useRef } from "react";
import { CommentsIcon, PointerIcon } from "../projects/panel/icons";

export type ReviewTool = "view" | "comment" | "draw";

/** What the team's side panel needs on a phone or tablet. Without it the panel is the desktop one. */
export interface TouchPanel {
  /** Set when the panel slides up, so it can show its grab handle. */
  sheet?: { full: boolean; onFull: (full: boolean) => void };
  /** Starts moving a pin on the file by tapping its new spot. */
  onMovePin?: (commentId: string) => void;
}

/** The docked bottom bar of the phone and tablet file review. */
export function TouchReviewBar({ tool, canComment, locked, count, commentsOpen, onTool, onComments }: {
  tool: ReviewTool;
  canComment: boolean;
  /** A draft is open: switching tools would strand it. */
  locked: boolean;
  count: number;
  commentsOpen: boolean;
  onTool: (tool: ReviewTool) => void;
  onComments: () => void;
}) {
  return (
    <nav className="bl-touch-bar" aria-label="Review tools">
      <button type="button" aria-pressed={tool === "view"} disabled={locked} onClick={() => onTool("view")}>
        <PointerIcon width={18} height={18} /><span>View</span>
      </button>
      <button type="button" aria-pressed={tool === "comment"} disabled={!canComment} onClick={() => onTool("comment")}>
        <CommentsIcon width={18} height={18} /><span>Comment</span>
      </button>
      <button type="button" aria-pressed={tool === "draw"} disabled={!canComment} onClick={() => onTool("draw")}>
        <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeDasharray="3 3" aria-hidden="true">
          <rect x="4" y="4" width="16" height="16" rx="2" />
        </svg>
        <span>Draw</span>
      </button>
      <button type="button" aria-pressed={commentsOpen} onClick={onComments}>
        <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden="true">
          <path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />
        </svg>
        <span>Comments</span>
        <em aria-label={`${count} open`}>{count}</em>
      </button>
    </nav>
  );
}

/** The grab handle of a slide-up panel: swipe down to close, up to make it taller. */
export function SheetHandle({ full, onFull, onClose }: { full: boolean; onFull: (full: boolean) => void; onClose: () => void }) {
  const start = useRef<number | null>(null);
  const swiped = useRef(false);
  return (
    <button
      type="button"
      className="bl-touch-handle"
      aria-label={full ? "Make panel smaller" : "Make panel taller"}
      onPointerDown={(event) => { start.current = event.clientY; swiped.current = false; event.currentTarget.setPointerCapture(event.pointerId); }}
      onPointerUp={(event) => {
        if (start.current === null) return;
        const distance = event.clientY - start.current;
        start.current = null;
        if (Math.abs(distance) < 40) return;
        swiped.current = true;
        if (distance < 0) onFull(true);
        else if (full) onFull(false);
        else onClose();
      }}
      onPointerCancel={() => { start.current = null; }}
      onClick={() => { if (!swiped.current) onFull(!full); swiped.current = false; }}
    >
      <i aria-hidden="true" />
    </button>
  );
}
