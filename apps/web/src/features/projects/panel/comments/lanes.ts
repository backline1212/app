import type { CommentOut } from "../../../board/api";
import type { PageOut } from "../../../pages/api";
import { reviewPageLabel } from "../../../../lib/review-page-path";
import { STATUS_META, STATUS_ORDER } from "./types";

export type CommentGrouping = "status" | "page";

export interface CommentLane {
  id: string;
  title: string;
  /** The status colour; a page lane has none. */
  color?: string;
  comments: CommentOut[];
}

export function pageLabel(pages: PageOut[], pageId: string): string {
  const page = pages.find((p) => p.id === pageId);
  return page ? reviewPageLabel(page) : "Untitled page";
}

/** The comment list as lanes of ticket rows, in the order they are drawn, so the
 * detail's previous and next walk the same order. Empty lanes are left out. */
export function commentLanes(sorted: CommentOut[], grouping: CommentGrouping, pages: PageOut[]): CommentLane[] {
  if (grouping === "page") {
    const byPage = new Map<string, CommentOut[]>();
    for (const comment of sorted) byPage.set(comment.page_id, [...(byPage.get(comment.page_id) ?? []), comment]);
    return Array.from(byPage, ([id, comments]) => ({ id, title: pageLabel(pages, id), comments }));
  }
  return STATUS_ORDER.map((status) => ({
    id: status,
    title: STATUS_META[status].label,
    color: STATUS_META[status].color,
    comments: sorted.filter((c) => c.status === status),
  })).filter((lane) => lane.comments.length > 0);
}
