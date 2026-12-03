import type { CommentGrouping } from "./lanes";

export interface ViewOptionsBarProps {
  currentPageId: string | null;
  currentPageOnly: boolean;
  setCurrentPageOnly: (value: boolean) => void;
  hideResolved: boolean;
  setHideResolved: (value: boolean) => void;
  groupBy: CommentGrouping;
  setGroupBy: (groupBy: CommentGrouping) => void;
  /** The list is already limited to the page on screen. */
  hidePageOnly?: boolean;
}

export function ViewOptionsBar({
  currentPageId,
  currentPageOnly,
  setCurrentPageOnly,
  hideResolved,
  setHideResolved,
  groupBy,
  setGroupBy,
  hidePageOnly,
}: ViewOptionsBarProps) {
  return (
    <div className="bl-view-options flex flex-col gap-3 border-b pb-3" style={{ borderColor: "var(--line-soft)" }}>
      <div className="flex flex-col gap-2">
        {!hidePageOnly && <label
          className="bl-check"
          style={!currentPageId ? { color: "var(--ink-4)" } : undefined}
          title={currentPageId ? undefined : "Load a page in the canvas first"}
        >
          <input
            type="checkbox"
            checked={currentPageOnly}
            disabled={!currentPageId}
            onChange={(event) => setCurrentPageOnly(event.target.checked)}
          />
          Show comments on current page only
        </label>}
        <label className="bl-check">
          <input
            type="checkbox"
            checked={hideResolved}
            onChange={(event) => setHideResolved(event.target.checked)}
          />
          Hide resolved threads
        </label>
      </div>

      <label className="flex items-center gap-2 text-xs">
        Group by
        <select
          value={groupBy}
          onChange={(e) => setGroupBy(e.target.value as CommentGrouping)}
          className="bl-select"
        >
          <option value="status">Status</option>
          <option value="page">Page</option>
        </select>
      </label>
    </div>
  );
}
