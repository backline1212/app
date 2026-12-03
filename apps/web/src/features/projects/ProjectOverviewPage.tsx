import type { Schemas } from "@backline/types";
import { useConnectionStore } from "../../stores/connectionStore";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type CSSProperties, type KeyboardEvent, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useOutletContext, useParams, useSearchParams } from "react-router-dom";

import { useWSEvent } from "../../app/WSProvider";
import { API_BASE_URL, apiFetch } from "../../lib/api-client";
import { removeProjectComment, upsertProjectComment } from "../../lib/comment-cache";
import { projectCan } from "../../lib/project-roles";
import { qk } from "../../lib/query-keys";
import { redactReviewUrl, reviewPageLabel } from "../../lib/review-page-path";
import { useDocumentTitle } from "../../lib/use-document-title";
import { useSearchParamsUpdater } from "../../lib/use-search-params-updater";
import { ticketRef } from "../../lib/ticket-ref";
import { WORKFLOW_STATUSES } from "../../lib/workflow";
import { NewTicket } from "../tickets/components/NewTicket";
import { PreviewRecorder } from "./PreviewRecorder";
import { listMembers } from "../workspaces/api";
import { useAuth } from "../auth/AuthContext";
import * as boardApi from "../board/api";
import { useToast } from "../../components/Toast";
import type { CommentOut, CommentStatus } from "../board/api";
import * as shareLinksApi from "../share-links/api";
import { reviewLinkState, useReviewLinkClock } from "../share-links/link-state";
import { ShareProjectModal } from "../workspaces/ShareProjectModal";
import type { WorkspaceOut } from "../workspaces/api";
import { ProjectFooter, type CanvasMode } from "./footer/ProjectFooter";
import { VIEWPORTS, type ViewportOption } from "./footer/ViewportMenu";
import { BROWSERS, type BrowserOption } from "./footer/browsers";
import { useBrowserRenderSnapshot } from "./render-api";
import {
  ArrowLeftIcon,
  CommentsIcon,
  ExternalLinkIcon,
  GlobeIcon,
  PointerIcon,
  ReloadIcon,
  ShareIcon,
} from "./panel/icons";
import { ProjectSidePanel } from "./panel/ProjectSidePanel";
import { ScreenshotBoard } from "./ScreenshotBoard";
import { canvasOrigin } from "./canvas-origin";
import { CanvasResizer, type ResizePhase } from "./CanvasResizer";
import { ProjectForm } from "./ProjectForm";
import { ProjectMenu } from "./ProjectMenu";
import { ProjectPagesModal } from "./ProjectPagesModal";
import { useProject } from "./use-project";
import { ThemeToggle } from "../../components/ThemeToggle";
import { QuickToolsDock } from "./footer/QuickToolsDock";
import { ShortcutsModal } from "./ShortcutsModal";
import { loadShortcuts } from "./shortcuts";
import { NativeReviewButton } from "../review/NativeReviewButton";
import { reviewLinkUrl, useReviewDomain } from "../workspaces/review-url";
import { realBrowserSiteName } from "../../lib/real-browser-sites";

const AssetReview = lazy(() => import("../assets/AssetReview").then(module => ({ default: module.AssetReview })));

type PageOut = Schemas["PageOut"];

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 1.5;
// The review screen opens on this device. Narrow screens open on "Fit canvas", where a
// desktop-sized frame would only be a sliver to scroll across.
const OPENING_VIEWPORT = VIEWPORTS.find((option) => option.name === "Desktop") ?? null;
const WIDE_SCREEN = "(min-width: 901px)";

// Playwright needs a concrete pixel size to launch a viewport with - unlike the live
// iframe, which can just fill whatever CSS gives it ("Fit canvas" / is-fit below), a
// render request always needs real numbers. Used only when the reviewer hasn't picked
// an explicit viewport from ViewportMenu.
const DEFAULT_RENDER_WIDTH = 1440;
const DEFAULT_RENDER_HEIGHT = 900;

// Matches backend/app/modules/browser_render/schemas.py's ENGINE_BY_BROWSER - shown so
// a reviewer knows "Safari" really means the WebKit engine, not a UA-spoofed Chromium.
const ENGINE_LABEL: Record<string, string> = {
  Chrome: "Chromium",
  Edge: "Chromium",
  Safari: "WebKit",
  Firefox: "Firefox",
};

function clampZoom(value: number) {
  if (!Number.isFinite(value)) return 1;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(value * 20) / 20));
}


function pageLabel(page: PageOut) {
  return reviewPageLabel(page);
}

// Where the canvas is in showing the selected comment's pin - what the frame's status
// line reports instead of promising "locating its pin" whether or not there is one.
type LocateState =
  | "switching-page"
  | "locating"
  | "found"
  | "not-on-page"
  | "element-missing"
  | "team-only";

/** Normalizes a saved shortcut key ("Ctrl .", "ArrowRight", user-edited "CTRL C") and
 * a live KeyboardEvent to the same "ctrl+alt+shift+key" shape so they can be compared
 * case-insensitively - ShortcutsModal's own capture logic doesn't keep consistent
 * casing between the defaults and a freshly-recorded binding. */
function normalizeCombo(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .sort()
    .join("+");
}

// The DOM's KeyboardEvent, not React's - this file also imports the latter (as
// `KeyboardEvent`, from "react") for the page-tab arrow-key handler below, and a
// window-level "keydown" listener always receives the native DOM event.
function comboFromEvent(event: globalThis.KeyboardEvent): string {
  const parts: string[] = [];
  if (event.ctrlKey) parts.push("ctrl");
  if (event.altKey) parts.push("alt");
  if (event.shiftKey) parts.push("shift");
  if (!["Control", "Alt", "Shift", "Meta"].includes(event.key)) {
    parts.push(event.key.toLowerCase());
  }
  return parts.sort().join("+");
}

export function ProjectOverviewPage() {
  const linkNow = useReviewLinkClock();
  const { workspace } = useOutletContext<{ workspace: WorkspaceOut }>();
  const { projectId } = useParams<{ projectId: string }>();
  const [searchParams] = useSearchParams();
  // Every URL change here goes through this so that two in one event compose (see
  // use-search-params-updater.ts) - revealing a comment switches mode and page together.
  const updateSearchParams = useSearchParamsUpdater();
  const [showShare, setShowShare] = useState(false);
  const [showPages, setShowPages] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showTeamNote, setShowTeamNote] = useState(false);
  const membersQuery = useQuery({ queryKey: qk.members(workspace.id), queryFn: () => listMembers(workspace.id), enabled: showTeamNote });
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [currentPageId, setCurrentPageId] = useState<string | null>(null);
  // "Move pin" (TDR-0186): which comment is waiting for the reviewer to pick an element.
  const [moving, setMoving] = useState<string | null>(null);
  const movingRef = useRef<string | null>(null);
  movingRef.current = moving;
  const { toast } = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const reanchor = useMutation({
    mutationFn: ({ commentId, anchor }: { commentId: string; anchor: Schemas["AnchorIn"] }) => boardApi.reanchorComment(commentId, anchor),
    onSuccess: (saved) => {
      postToCanvasRef.current({ type: "backline:comment-reanchored", comment: saved });
      toast(`Pin for ${ticketRef(saved)} moved.`);
      void queryClient.invalidateQueries({ queryKey: qk.projectComments(projectId ?? "") });
    },
    onError: (error) => toast(error instanceof Error ? error.message : "Couldn't move the pin.", "error"),
  });
  const saveAnchorRef = useRef((commentId: string, anchor: unknown) => { reanchor.mutate({ commentId, anchor: anchor as Schemas["AnchorIn"] }); });
  saveAnchorRef.current = (commentId: string, anchor: unknown) => { reanchor.mutate({ commentId, anchor: anchor as Schemas["AnchorIn"] }); };
  const postToCanvasRef = useRef<(message: Record<string, unknown>) => void>(() => undefined);
  const [selectedCommentId, setSelectedCommentId] = useState<string | null>(null);
  // A pin clicked in the canvas opens that comment's detail in the drawer. The nonce
  // makes a second click on the same pin (after going back to the list) count again.
  const [openCommentRequest, setOpenCommentRequest] = useState<{ commentId: string; nonce: number } | null>(null);
  const [locate, setLocate] = useState<{ commentId: string; state: LocateState } | null>(null);
  // A comment picked from the drawer that lives on another page: the canvas is sent to
  // that page first, and asked to show the comment once its widget reports in.
  const pendingRevealRef = useRef<string | null>(null);
  const [iframeStatus, setIframeStatus] = useState<"loading" | "loaded" | "error">("loading");
  // Set when the in-page widget reports it could not start (widget index.ts safeInit),
  // so the status bar stops inviting clicks that nothing will pick up.
  const [widgetError, setWidgetError] = useState<string | null>(null);
  const widgetReady = useRef(false);
  const [widgetConnected, setWidgetConnected] = useState(false);
  const [proxyUnconfirmed, setProxyUnconfirmed] = useState(false);
  const lastCanvasSource = useRef<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const canvasRef = useRef<HTMLIFrameElement>(null);
  const nativeReviewTrigger = useRef<HTMLButtonElement>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  // The canvas's width inside its padding, which the side panel and rail change.
  const [stageNode, setStageNode] = useState<HTMLDivElement | null>(null);
  const [stageRoom, setStageRoom] = useState(0);
  const attachStage = useCallback((node: HTMLDivElement | null) => {
    stageRef.current = node;
    setStageNode(node);
  }, []);
  useEffect(() => {
    if (!stageNode) return;
    const measure = () => {
      const style = window.getComputedStyle(stageNode);
      setStageRoom(Math.max(0, stageNode.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stageNode);
    return () => observer.disconnect();
  }, [stageNode]);
  const frameShellRef = useRef<HTMLDivElement>(null);
  // Memoizes the canvas URL against the target it was built for - see where iframeSrc
  // is assembled below for why the mode can't be part of that rebuild.
  const frameSrcRef = useRef<{ target: string | null; frameKey: string | null; src: string | null }>({ target: null, frameKey: null, src: null });
  // The page the canvas navigated to by itself (a link, a login redirect, an SPA route
  // change). The URL follows it so the page stays selected, but the iframe is already
  // showing it - reloading would double every navigation and throw away a signed-in
  // SPA's in-memory session. Cleared whenever a page is picked from outside the frame.
  const frameDrivenPageRef = useRef<string | null>(null);
  const pageTabsRef = useRef<HTMLDivElement>(null);
  // Live width while the resize handle is held down. `undefined` means "not
  // resizing" and defers to the URL-persisted width; `null` is a real value the
  // drag can produce (snapped back to filling the container).
  const [dragWidth, setDragWidth] = useState<number | null | undefined>(undefined);
  const queryClient = useQueryClient();
  const reviewDomain = useReviewDomain(workspace.id);
  const reviewUrl = (token: string) => reviewLinkUrl(token, reviewDomain);
  const { user } = useAuth();

  useEffect(() => {
    const handleOpenShortcuts = () => setShowShortcuts(true);
    window.addEventListener("backline:open-shortcuts", handleOpenShortcuts);
    return () => window.removeEventListener("backline:open-shortcuts", handleOpenShortcuts);
  }, []);

  const activePageIdParam = searchParams.get("page");
  const searchMode = searchParams.get("mode");
  const requestedMode: CanvasMode = searchMode === "browse" ? "browse" : searchMode === "draw" ? "draw" : "comment";
  const orientation = searchParams.get("orientation") === "landscape" ? "landscape" : "portrait";
  const [wideScreen, setWideScreen] = useState(() => window.matchMedia(WIDE_SCREEN).matches);
  useEffect(() => {
    const query = window.matchMedia(WIDE_SCREEN);
    const update = () => setWideScreen(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const viewport = useMemo<ViewportOption | null>(() => {
    const name = searchParams.get("viewport");
    // A link that only carries a dragged width means the responsive frame.
    if (!name) return wideScreen && !searchParams.has("stageWidth") ? OPENING_VIEWPORT : null;
    if (name === "Custom") {
      const width = Number(searchParams.get("viewportWidth"));
      const height = Number(searchParams.get("viewportHeight"));
      if (width >= 280 && width <= 2560 && height >= 320 && height <= 2000) {
        return { name, width, height };
      }
      return null;
    }
    return VIEWPORTS.find((option) => option.name === name) ?? null;
  }, [searchParams, wideScreen]);
  // Width the reviewer dragged the responsive ("Fit canvas") frame to. Only meaningful
  // without a viewport preset: a preset owns both of its dimensions, so its frame is
  // resized from ViewportMenu rather than by dragging, exactly like device mode in
  // Chrome DevTools.
  const stageWidth = useMemo<number | null>(() => {
    const raw = Number(searchParams.get("stageWidth"));
    if (!Number.isFinite(raw) || raw < 280 || raw > 4096) return null;
    return Math.round(raw);
  }, [searchParams]);
  const fitWidth = dragWidth !== undefined ? dragWidth : stageWidth;
  const isResizingFrame = dragWidth !== undefined;
  const browser = useMemo<BrowserOption>(() => {
    const name = searchParams.get("browser");
    if (!name) return BROWSERS[0];
    return BROWSERS.find((option) => option.name === name) ?? BROWSERS[0];
  }, [searchParams]);

  const pagesQuery = useQuery({
    queryKey: qk.projectPages(projectId ?? ""),
    queryFn: () => apiFetch<PageOut[]>(`/api/v1/projects/${projectId}/pages`),
    enabled: !!projectId,
  });
  const projectQuery = useProject(projectId);
  const reviewSourceKey = `${projectId}|${projectQuery.data?.target_origin ?? ""}|${projectQuery.data?.start_url ?? ""}`;
  // A viewer's canvas (TDR-0056) shows the pins and opens their cards but never a
  // composer: "view" stands in for Comment and Draw. The API enforces the same thing -
  // the widget's session acts for this member (TDR-0057) - this just doesn't offer it.
  const canComment = projectCan(projectQuery.data, "comment");
  const canTriage = projectCan(projectQuery.data, "edit");
  const canManageProject = projectCan(projectQuery.data, "manage");
  // Image and PDF projects render AssetReview below and never load the website canvas,
  // its proxy session or the website-only keyboard shortcuts.
  const isWebsiteProject = (projectQuery.data?.project_type ?? "website") === "website";
  const mode: CanvasMode = canComment ? requestedMode : requestedMode === "browse" ? "browse" : "view";
  // The canvas loads through the project's own canvas link, with a widget session bound
  // to this member (TDR-0057) - not through a client review link, which a viewer is
  // never handed. The server reuses the member's session, so this is cached for good.
  const canvasSessionQuery = useQuery({
    queryKey: qk.canvasSession(projectId ?? ""),
    queryFn: () => shareLinksApi.createCanvasSession(projectId!),
    enabled: !!projectId && !!projectQuery.data && !projectQuery.data.archived_at && isWebsiteProject,
    staleTime: Infinity,
  });
  const canvasSession = canvasSessionQuery.data ?? null;
  const canvasSourceKey = `${reviewSourceKey}|${canvasSession?.token ?? ""}|${browser.name}`;
  // Client review links, for "Open review" - only for those allowed to see them.
  const shareLinksQuery = useQuery({
    queryKey: qk.shareLinks(projectId ?? ""),
    queryFn: () => shareLinksApi.listShareLinks(projectId!),
    enabled: !!projectId && canComment,
  });
  const commentsQuery = useQuery({
    queryKey: qk.projectComments(projectId ?? ""),
    queryFn: () => boardApi.listProjectComments(projectId!),
    enabled: !!projectId,
    // The live connection already merges every comment change into this list, so only
    // re-download it (it can be several MB) on tab focus when that connection is down.
    refetchOnWindowFocus: () => useConnectionStore.getState().status !== "connected",
  });
  useDocumentTitle([projectQuery.data?.name, "Review"]);
  const hasProxyCandidate = canvasSession !== null;

  // Hoisted above every early return below (project.isLoading/.error/.archived_at/
  // non-website type) so useBrowserRenderSnapshot is never called conditionally -
  // React's Rules of Hooks require every hook to run in the same order on every
  // render, loading/error states included. None of these actually need the narrowed
  // `project` const those guards produce, only the raw queries, so they're safe here.
  const sortedPages = [...(pagesQuery.data ?? [])].sort((a, b) => a.sort_order - b.sort_order);
  // Opening the project starts at its configured URL. Only an explicit selection
  // or the running frame selects a saved page; an old first page may name a prior site.
  const activePage =
    sortedPages.find((page) => page.id === activePageIdParam) ??
    sortedPages.find((page) => {
      if (page.id !== currentPageId || !projectQuery.data?.target_origin) return false;
      try { return new URL(page.url_normalized).origin === new URL(projectQuery.data.target_origin).origin; }
      catch { return false; }
    }) ??
    null;
  const visibleWidth = viewport
    ? orientation === "portrait"
      ? viewport.width
      : viewport.height
    : undefined;
  const visibleHeight = viewport
    ? orientation === "portrait"
      ? viewport.height
      : viewport.width
    : undefined;
  // Until the reviewer sets a zoom, a device frame wider than the canvas is scaled down
  // to fit it (never below the smallest zoom, and never enlarged).
  const fitZoom = visibleWidth && stageRoom > 0
    ? Math.max(ZOOM_MIN, Math.min(1, Math.floor((stageRoom / (visibleWidth + 2)) * 20) / 20))
    : 1;
  const zoomParam = searchParams.get("zoom");
  const zoomScale = zoomParam === null ? fitZoom : clampZoom(Number(zoomParam));
  // Chrome (BROWSERS[0]) stays the live, interactive proxy iframe exactly as before -
  // only a real non-Chrome pick, on a project that has opted into the real-render
  // project setting, switches the stage over to a rendered screenshot. Projects that
  // haven't turned the setting on keep today's behavior unchanged: the dropdown still
  // tags the browser on new comments (the blBrowser search param below), it just
  // doesn't visually change the canvas.
  const isCrossBrowserRenderActive =
    browser.name !== BROWSERS[0].name &&
    Boolean(projectQuery.data?.settings.enable_cross_browser_render);
  // Deliberately the *un*-swapped viewport (not visibleWidth/visibleHeight above,
  // which already flip width/height for landscape display) - the render request sends
  // this plus `orientation` separately, and backend/app/modules/browser_render/
  // service.py's run_render() does its own single portrait/landscape swap. Feeding it
  // the already-swapped display dimensions would flip them a second time and cancel
  // the swap out, producing a portrait-shaped render for a landscape request.
  const renderBaseWidth = viewport?.width ?? DEFAULT_RENDER_WIDTH;
  const renderBaseHeight = viewport?.height ?? DEFAULT_RENDER_HEIGHT;
  // For the snapshot shell's own CSS box (visual only) - this one *should* already
  // reflect orientation, the same way the live iframe shell's visibleWidth/
  // visibleHeight do below.
  const renderWidth = visibleWidth ?? renderBaseWidth;
  const renderHeight = visibleHeight ?? renderBaseHeight;
  const browserRender = useBrowserRenderSnapshot({
    projectId: isCrossBrowserRenderActive ? (projectQuery.data?.id ?? null) : null,
    pageId: isCrossBrowserRenderActive ? (activePage?.id ?? null) : null,
    browser: browser.name,
    width: renderBaseWidth,
    height: renderBaseHeight,
    orientation,
    // hasProxyCandidate rather than the later `iframeSrc`: this hook is declared
    // before the early-return guards, so it can't reference anything computed after
    // them, but the canvas session having loaded is a close-enough stand-in for "there's
    // something to render" without duplicating iframeSrc's own resolution logic here.
    enabled: isCrossBrowserRenderActive && Boolean(activePage) && hasProxyCandidate,
  });

  // Global hotkeys for the shortcuts ShortcutsModal/QuickToolsDock advertise ("Add
  // Comment (C)", "Draw Region (D)", ...) - without this the modal only ever relabeled
  // a key, it never actually bound one. Reads the reviewer's saved bindings (or the
  // defaults) fresh on every keydown rather than once, so editing a shortcut applies
  // immediately. Suppressed while any modal is open or while typing in a field, so it
  // never hijacks normal text entry (e.g. a comment body that happens to contain "c").
  // setMode/goToPage are read through a ref, so the listener always runs this render's
  // copies of them (they also reset selection state that belongs to this render).
  const hotkeyActionsRef = useRef({ setMode, goToPage });
  useEffect(() => {
    hotkeyActionsRef.current = { setMode, goToPage };
  });
  useEffect(() => {
    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (!isWebsiteProject || showShare || showPages || showSettings || showShortcuts) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) return;

      // "?" is typed with Shift on most layouts, so it is matched by the character
      // rather than by a key combo.
      if (event.key === "?" && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        setShowShortcuts(true);
        return;
      }

      const combo = comboFromEvent(event);
      const shortcut = loadShortcuts().find((s) => normalizeCombo(s.key) === combo);
      if (!shortcut) return;

      if (shortcut.id === "comment" || shortcut.id === "draw" || shortcut.id === "browse") {
        event.preventDefault();
        hotkeyActionsRef.current.setMode(shortcut.id);
        return;
      }
      if (shortcut.id === "next-page" || shortcut.id === "prev-page") {
        const ids = [...(pagesQuery.data ?? [])]
          .sort((a, b) => a.sort_order - b.sort_order)
          .map((page) => page.id);
        if (ids.length === 0) return;
        const currentIndex = Math.max(0, ids.indexOf(activePageIdParam ?? ""));
        const step = shortcut.id === "next-page" ? 1 : -1;
        event.preventDefault();
        hotkeyActionsRef.current.goToPage(ids[(currentIndex + step + ids.length) % ids.length]);
      }
      // "hide-dock" (Ctrl .) is already handled by QuickToolsDock's own listener.
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isWebsiteProject, showShare, showPages, showSettings, showShortcuts, activePageIdParam, pagesQuery.data]);

  const upsertComment = useCallback(
    (payload: CommentOut & { project_id: string }) => {
      if (payload.project_id !== projectId) return;
      upsertProjectComment(queryClient, projectId ?? "", payload);
    },
    [projectId, queryClient],
  );
  useWSEvent("comment.updated", upsertComment);
  // A new thread also changes its page's comment count (Manage pages).
  const addComment = useCallback(
    (payload: CommentOut & { project_id: string }) => {
      if (payload.project_id !== projectId) return;
      upsertProjectComment(queryClient, projectId ?? "", payload);
      if (!payload.parent_id) void queryClient.invalidateQueries({ queryKey: qk.projectPages(projectId ?? "") });
    },
    [projectId, queryClient],
  );
  useWSEvent("comment.created", addComment);

  const removeComment = useCallback(
    (payload: { comment_id: string; parent_id?: string | null; project_id: string }) => {
      if (payload.project_id !== projectId) return;
      removeProjectComment(queryClient, projectId ?? "", payload.comment_id);
      if (!payload.parent_id) void queryClient.invalidateQueries({ queryKey: qk.projectPages(projectId ?? "") });
    },
    [projectId, queryClient],
  );
  useWSEvent("comment.deleted", removeComment);

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const canvasWindow = canvasRef.current?.contentWindow;
      if (!canvasWindow || event.source !== canvasWindow || event.origin !== canvasOrigin(canvasRef.current)) return;
      if (event.data?.type === "backline:widget-error") {
        setWidgetError(typeof event.data.message === "string" ? event.data.message : "Unknown error");
        return;
      }
      // The proxy recognised a bot-protection challenge instead of the site (TDR-0197):
      // no point waiting for comment tools that can't connect.
      if (event.data?.type === "backline:site-blocked") {
        setWidgetError("This website's bot protection (for example Cloudflare) answered Backline's preview with a challenge page instead of the site.");
        return;
      }
      if (event.data?.type !== "backline:page-registered") return;
      widgetReady.current = true;
      setWidgetConnected(true);
      setProxyUnconfirmed(false);
      setWidgetError(null);
      const pageId = event.data.pageId as string;
      frameDrivenPageRef.current = pageId;
      setCurrentPageId(pageId);
      setIframeStatus("loaded");
      // A page the preview just registered (the first visit, or a link followed inside
      // the site) isn't in the tab list yet.
      const knownPages = queryClient.getQueryData<PageOut[]>(qk.projectPages(projectId ?? ""));
      if (!knownPages?.some((page) => page.id === pageId)) {
        void queryClient.invalidateQueries({ queryKey: qk.projectPages(projectId ?? "") });
      }
      // The page a drawer comment was on has loaded: now it can be shown.
      const pending = pendingRevealRef.current;
      if (pending) {
        pendingRevealRef.current = null;
        setLocate((current) =>
          current?.commentId === pending && current.state !== "team-only" ? { commentId: pending, state: "locating" } : current,
        );
        canvasWindow.postMessage({ type: "backline:scroll-to-comment", commentId: pending }, event.origin);
      }
      updateSearchParams((next) => {
        if (next.get("page") === pageId) return false;
        next.set("page", pageId);
      });
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [updateSearchParams, projectId, queryClient]);

  // Clicking an existing pin inside the canvas (widget thread-manager.ts) opens the
  // Comments drawer on that comment's detail - the reverse of clicking a comment in the
  // drawer to find its pin. The widget also reports how a scroll-to-comment went, and
  // any comment posted in the canvas (so the list has it even without the websocket).
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (event.source !== canvasRef.current?.contentWindow) return;
      const data = event.data;
      if (data?.type === "backline:comment-opened") {
        const commentId: unknown = data.commentId;
        if (typeof commentId !== "string") return;
        pendingRevealRef.current = null;
        setSelectedCommentId(commentId);
        setLocate({ commentId, state: "found" });
        setOpenCommentRequest({ commentId, nonce: Date.now() });
        // A pin for a comment someone else just left can be clicked before the
        // websocket delivers it to this list.
        const cached = queryClient.getQueryData<CommentOut[]>(qk.projectComments(projectId ?? ""));
        if (cached && !cached.some((comment) => comment.id === commentId)) {
          void queryClient.invalidateQueries({ queryKey: qk.projectComments(projectId ?? "") });
        }
        return;
      }
      if (data?.type === "backline:comment-located") {
        const commentId: unknown = data.commentId;
        if (typeof commentId !== "string") return;
        const state: LocateState = data.found === true
          ? "found"
          : data.reason === "element-missing"
            ? "element-missing"
            : "not-on-page";
        setLocate((current) =>
          current?.commentId === commentId && current.state !== "team-only" ? { commentId, state } : current,
        );
        return;
      }
      if (data?.type === "backline:comment-created") {
        void queryClient.invalidateQueries({ queryKey: qk.projectComments(projectId ?? "") });
        void queryClient.invalidateQueries({ queryKey: qk.projectPages(projectId ?? "") });
      }
      if (data?.type === "backline:anchor-picked" || data?.type === "backline:anchor-pick-cancelled") {
        if (typeof data.commentId !== "string" || movingRef.current !== data.commentId) return;
        setMoving(null);
        if (data.type === "backline:anchor-picked") saveAnchorRef.current(data.commentId, data.anchor);
        else if (data.reason === "not-on-page") toastRef.current("That comment isn't on the page showing now.", "warning");
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [projectId, queryClient]);

  // Hands the canvas widget the member's own session on the canvas link (widget
  // guest-session.ts's requestDashboardCanvasSession, TDR-0057). The widget can't make
  // one itself: the API only issues canvas sessions to a signed-in member. Sent only to
  // the frame this page loaded, at the origin it's on.
  useEffect(() => {
    if (!canvasSession) return;
    function onMessage(event: MessageEvent) {
      const canvasWindow = canvasRef.current?.contentWindow;
      if (!canvasWindow || event.source !== canvasWindow) return;
      if (event.data?.type !== "backline:request-canvas-session" || !canvasSession) return;
      canvasWindow.postMessage(
        {
          type: "backline:canvas-session",
          guestSessionToken: canvasSession.guest_session_token,
          displayName: canvasSession.display_name,
        },
        event.origin,
      );
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [canvasSession]);

  // Answers the canvas widget's name request (widget guest-session.ts's
  // requestDashboardDisplayName) with the signed-in member's own name, so the widget
  // doesn't show its guest "Your name" prompt to someone who's already signed in. Only
  // a widget from before TDR-0057 still asks.
  const memberDisplayName = user?.name.trim() || user?.email || "";
  useEffect(() => {
    if (!memberDisplayName) return;
    function onMessage(event: MessageEvent) {
      const canvasWindow = canvasRef.current?.contentWindow;
      if (!canvasWindow || event.source !== canvasWindow) return;
      if (event.data?.type !== "backline:request-display-name") return;
      canvasWindow.postMessage({ type: "backline:display-name", displayName: memberDisplayName }, event.origin);
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [memberDisplayName]);

  // The canvas widget's comment card has a status menu in its header (widget
  // dashboard-bridge.ts), but the widget itself runs as a guest, and guests can't change
  // a status - so it asks this page, where the member is signed in, to make the change
  // with the member's own session. comment:update_status needs an editor on the project
  // (backend core/permissions.py PROJECT_PERMISSIONS); anyone else gets the card's
  // read-only status.
  const canUpdateStatus = canTriage;
  const statusMutation = useMutation({
    mutationFn: ({ commentId, status }: { commentId: string; status: CommentStatus }) => {
      const current = commentsQuery.data?.find(comment => comment.id === commentId);
      if (!current) throw new Error("This comment is no longer available. Reload before changing its status.");
      return boardApi.updateComment(commentId, { status }, current.revision ?? 0);
    },
    onSuccess: (updated) => upsertProjectComment(queryClient, projectId ?? "", updated),
  });
  const updateStatusFromCanvas = statusMutation.mutateAsync;
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const canvasWindow = canvasRef.current?.contentWindow;
      if (!canvasWindow || event.source !== canvasWindow) return;
      const data = event.data;
      if (data?.type === "backline:request-status-access") {
        canvasWindow.postMessage({ type: "backline:status-access", canUpdateStatus }, event.origin);
        return;
      }
      if (data?.type !== "backline:update-comment-status") return;
      const { requestId, commentId, status } = data as { requestId: unknown; commentId: unknown; status: unknown };
      if (typeof requestId !== "string" || typeof commentId !== "string") return;
      const origin = event.origin;
      const reply = (result: { ok: true; status: CommentStatus } | { ok: false }) =>
        canvasWindow.postMessage({ type: "backline:comment-status-result", requestId, ...result }, origin);
      if (!canUpdateStatus || !WORKFLOW_STATUSES.includes(status as CommentStatus)) {
        reply({ ok: false });
        return;
      }
      updateStatusFromCanvas({ commentId, status: status as CommentStatus }).then(
        (updated) => reply({ ok: true, status: updated.status }),
        () => reply({ ok: false }),
      );
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [canUpdateStatus, updateStatusFromCanvas]);

  // Switching Comment/Browse/Draw is driven into the already-loaded canvas rather than
  // reloading it with a new blMode (the widget's own set-mode listener, index.ts): a
  // reload discarded every pin, open thread, unsent composer and the reviewer's scroll
  // position, and visibly re-fetched the whole site on each toggle. Only once the frame
  // has actually loaded - postMessage to an origin the frame isn't on yet is dropped
  // (and logged) by the browser, and a fresh load is covered by the handler below.
  useEffect(() => {
    if (iframeStatus !== "loaded") return;
    canvasRef.current?.contentWindow?.postMessage({ type: "backline:set-mode", mode }, canvasOrigin(canvasRef.current));
  }, [iframeStatus, mode]);

  // Every fresh widget instance announces itself with page-registered, including one
  // from a link the reviewer followed inside the canvas - that navigation carries no
  // blMode of its own, so this is what keeps Browse mode from quietly turning back
  // into Comment mode one click into the site.
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const canvasWindow = canvasRef.current?.contentWindow;
      if (!canvasWindow || event.source !== canvasWindow) return;
      if (event.data?.type !== "backline:page-registered") return;
      canvasWindow.postMessage({ type: "backline:set-mode", mode }, canvasOrigin(canvasRef.current));
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [mode]);

  // Deliberately not keyed on `mode`: mode changes no longer reload the canvas, so a
  // "loading" state entered here would have no load event left to clear it and would
  // sit there until the timeout below called it an error.
  useEffect(() => {
    if (!hasProxyCandidate) return;
    const sourceChanged = lastCanvasSource.current !== canvasSourceKey;
    lastCanvasSource.current = canvasSourceKey;
    // The frame reported this page itself, so it's already loaded - a "loading" state
    // here would have no load event coming to clear it and would time out as an error.
    if (!sourceChanged && activePageIdParam !== null && activePageIdParam === frameDrivenPageRef.current) return;
    setIframeStatus("loading");
    widgetReady.current = false;
    setWidgetConnected(false);
    setWidgetError(null);
    setProxyUnconfirmed(false);
    const timer = window.setTimeout(() => {
      setIframeStatus((current) => current === "loading" ? "error" : current);
      if (!widgetReady.current) setProxyUnconfirmed(true);
    }, 15000);
    return () => window.clearTimeout(timer);
  }, [activePageIdParam, hasProxyCandidate, projectId, retryCount, canvasSourceKey]);

  function updateViewParams(values: Record<string, string | null>) {
    updateSearchParams((next) => {
      for (const [key, value] of Object.entries(values)) {
        if (value === null) next.delete(key);
        else next.set(key, value);
      }
    });
  }

  function goToPage(pageId: string, options: { keepSelection?: boolean } = {}) {
    frameDrivenPageRef.current = null;
    setCurrentPageId(null);
    if (!options.keepSelection) {
      setSelectedCommentId(null);
      setLocate(null);
      pendingRevealRef.current = null;
    }
    updateViewParams({ page: pageId || null });
  }

  function postToCanvas(message: Record<string, unknown>) {
    const frame = canvasRef.current;
    frame?.contentWindow?.postMessage(message, canvasOrigin(frame));
  }
  postToCanvasRef.current = postToCanvas;

  /** "Move pin": take the canvas to the comment's page, then let the reviewer pick. */
  function startMovePin(commentId: string) {
    const comment = (commentsQuery.data ?? []).find((c) => c.id === commentId);
    if (!comment) return;
    if (comment.layer === "team") { toast("Team-only comments aren't shown in the canvas, so their pin can't be moved here.", "warning"); return; }
    setSelectedCommentId(commentId);
    const commentPage = sortedPages.find((page) => page.id === comment.page_id);
    if (commentPage && commentPage.id !== activePage?.id) goToPage(commentPage.id, { keepSelection: true });
    setMoving(commentId);
  }
  function cancelMovePin() {
    postToCanvas({ type: "backline:cancel-pick" });
    setMoving(null);
  }
  // Ask the widget to pick once it shows the comment's page.
  const movingPageId = moving ? (commentsQuery.data ?? []).find((c) => c.id === moving)?.page_id ?? null : null;
  useEffect(() => {
    if (!moving || !widgetConnected || currentPageId !== movingPageId) return;
    postToCanvasRef.current({ type: "backline:pick-anchor", commentId: moving });
  }, [moving, widgetConnected, currentPageId, movingPageId]);
  useEffect(() => {
    if (!moving) return;
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === "Escape") { postToCanvasRef.current({ type: "backline:cancel-pick" }); setMoving(null); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [moving]);

  /**
   * "Show me this comment", from the drawer's list or detail, or BugHunt AI: selects it
   * and takes the canvas to its pin - first to the page it was left on when that isn't
   * the one showing, since the widget only ever holds the loaded page's comments.
   */
  function revealComment(commentId: string) {
    const comment = (commentsQuery.data ?? []).find((c) => c.id === commentId);
    // Browse hides every pin, so showing one means Comment mode.
    if (mode === "browse") setMode("comment");
    setSelectedCommentId(commentId);
    // The canvas widget runs with the client's view, which never holds a team-only
    // comment, so it can't be pinned - but its page is still shown, and the widget is
    // still asked, so a card left open for another comment closes.
    const teamOnly = comment?.layer === "team";
    const commentPage = comment ? sortedPages.find((page) => page.id === comment.page_id) : undefined;
    if (commentPage && commentPage.id !== activePage?.id) {
      pendingRevealRef.current = commentId;
      setLocate({ commentId, state: teamOnly ? "team-only" : "switching-page" });
      goToPage(commentPage.id, { keepSelection: true });
      return;
    }
    if (teamOnly) {
      pendingRevealRef.current = null;
      setLocate({ commentId, state: "team-only" });
      postToCanvas({ type: "backline:scroll-to-comment", commentId });
      return;
    }
    // The right page, but its widget hasn't reported in yet (still loading): ask once it
    // has, since a request now would reach nothing listening.
    if (activePage && currentPageId !== activePage.id) {
      pendingRevealRef.current = commentId;
      setLocate({ commentId, state: "locating" });
      return;
    }
    pendingRevealRef.current = null;
    setLocate({ commentId, state: "locating" });
    postToCanvas({ type: "backline:scroll-to-comment", commentId });
  }

  function setMode(nextMode: CanvasMode) {
    if (!widgetReady.current || iframeStatus !== "loaded" || widgetError || proxyUnconfirmed || isCrossBrowserRenderActive) return;
    // "view" is never stored in the URL: it is what Comment and Draw become for a viewer.
    const stored = nextMode === "view" || (!canComment && nextMode === "draw") ? "comment" : nextMode;
    updateViewParams({ mode: stored === "comment" ? null : stored });
  }

  function setViewport(nextViewport: ViewportOption | null) {
    updateViewParams({
      viewport: nextViewport?.name ?? "fit",
      viewportWidth: nextViewport?.name === "Custom" ? String(nextViewport.width) : null,
      viewportHeight: nextViewport?.name === "Custom" ? String(nextViewport.height) : null,
      orientation: nextViewport ? searchParams.get("orientation") : null,
      // Picking any viewport - including "Fit canvas" - is an explicit size choice, so
      // it clears a width left behind by an earlier drag instead of silently restoring it.
      stageWidth: null,
      zoom: null,
    });
  }

  // A typed width resizes the responsive frame, or turns a device preset into a custom
  // size that keeps the preset's current height (within the custom size's limits).
  function setFrameWidth(width: number) {
    if (!viewport) {
      updateViewParams({ stageWidth: String(width) });
      return;
    }
    const height = Math.min(2000, Math.max(320, visibleHeight ?? viewport.height));
    updateViewParams({
      viewport: "Custom",
      viewportWidth: String(width),
      viewportHeight: String(height),
      orientation: null,
      stageWidth: null,
      zoom: null,
    });
  }

  function onFrameResize(nextWidth: number | null, phase: ResizePhase) {
    if (phase === "drag") {
      setDragWidth(nextWidth);
      return;
    }
    setDragWidth(undefined);
    updateViewParams({ viewport: "fit", stageWidth: nextWidth === null ? null : String(nextWidth) });
  }

  function setZoom(nextZoom: number) {
    const normalized = clampZoom(nextZoom);
    updateViewParams({ zoom: normalized === fitZoom ? null : normalized.toFixed(2) });
  }

  function reloadPreview() {
    // Rebuilt from the selected page, not the src first handed to the frame - that one
    // may be several in-frame navigations behind what the reviewer is looking at.
    frameDrivenPageRef.current = null;
    frameSrcRef.current = { target: null, frameKey: null, src: null };
    setIframeStatus("loading");
    setRetryCount((count) => count + 1);
  }

  function onPageTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number, pageIds: string[]) {
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % pageIds.length;
    if (event.key === "ArrowLeft") nextIndex = (index - 1 + pageIds.length) % pageIds.length;
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = pageIds.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    goToPage(pageIds[nextIndex]);
    requestAnimationFrame(() => {
      const tabs = pageTabsRef.current?.querySelectorAll<HTMLButtonElement>("[data-page-tab]");
      tabs?.[nextIndex!]?.focus();
    });
  }

  if (projectQuery.isLoading) {
    return (
      <main className="bl-review-gate" aria-busy="true">
        <span className="bl-loading-mark" aria-hidden="true">B</span>
        <div className="bl-review-gate-copy">
          <span className="bl-review-eyebrow">Review workspace</span>
          <h1>Opening project</h1>
          <div className="bl-review-gate-line" aria-hidden="true"><i /></div>
        </div>
      </main>
    );
  }

  if (projectQuery.error || !projectQuery.data) {
    return (
      <main className="bl-review-gate">
        <span className="bl-loading-mark" aria-hidden="true">B</span>
        <div className="bl-review-gate-copy">
          <span className="bl-review-eyebrow">Review workspace</span>
          <h1>{projectQuery.error ? "Couldn’t load this project" : "Project not found"}</h1>
          <p>{projectQuery.error?.message ?? "The project may have moved or you may no longer have access."}</p>
          <div className="bl-review-gate-actions">
            {projectQuery.error && <button type="button" className="bl-button" onClick={() => void projectQuery.refetch()}>Try again</button>}
            <Link className="bl-quiet" to={`/w/${workspace.slug}`}>All projects</Link>
          </div>
        </div>
      </main>
    );
  }

  const project = projectQuery.data;
  if (project.archived_at) {
    return (
      <main className="bl-review-gate">
        <span className="bl-loading-mark" aria-hidden="true">B</span>
        <div className="bl-review-gate-copy">
          <span className="bl-review-eyebrow">Archived project</span>
          <h1>{project.name}</h1>
          <p>Restore this project before opening its review workspace. Its comments and history are still retained.</p>
          <Link className="bl-button" to={`/w/${workspace.slug}?archived=true`}>View archived projects</Link>
        </div>
      </main>
    );
  }

  if (project.project_type && project.project_type !== "website") {
    // Image and PDF projects share the website review's chrome: the same header tools,
    // the same Details/Comments/MCP/Integrations side panel and the same dialogs.
    return <Suspense fallback={<div className="bl-asset-loading" role="status">Opening file review…</div>}>
      <AssetReview
        key={project.id}
        projectId={project.id}
        project={project}
        title={project.name}
        workspaceSlug={workspace.slug}
        requestedComment={commentsQuery.data?.find(comment => comment.id === (searchParams.get("thread") ?? searchParams.get("comment")))}
        onShare={() => setShowShare(true)}
        onSettings={canManageProject ? () => setShowSettings(true) : undefined}
        renderSidePanel={(panel) => (
          <ProjectSidePanel
            project={project}
            workspaceId={workspace.id}
            workspaceSlug={workspace.slug}
            workspaceName={workspace.name}
            currentPageId={panel.currentPageId}
            selectedCommentId={panel.selectedCommentId}
            onRevealComment={panel.onRevealComment}
            openCommentRequest={panel.openCommentRequest}
            touch={panel.touch}
          />
        )}
      />
      {showShare && (
        <ShareProjectModal
          project={project}
          workspaceId={workspace.id}
          workspaceSlug={workspace.slug}
          workspaceName={workspace.name}
          onClose={() => setShowShare(false)}
        />
      )}
      {showSettings && canManageProject && <ProjectForm workspace={workspace} project={project} onClose={() => setShowSettings(false)} />}
    </Suspense>;
  }

  const activeLinks = (shareLinksQuery.data ?? []).filter((link) => reviewLinkState(link, linkNow) === "active");
  const reviewLink = activeLinks[0] ?? null;
  // The canvas link's own preview origin when the API reports one (docs/tdr/0040), so
  // the site runs at its real paths; the legacy path on the API origin otherwise.
  const canvasBase = canvasSession
    ? canvasSession.preview_origin ?? `${API_BASE_URL}/proxy/${canvasSession.token}`
    : null;
  const canvasUrl = canvasBase ? `${canvasBase}/` : null;

  function proxyRequestFor(page: PageOut | null): { path: string; search: URLSearchParams; hash: string } | null {
    try {
      const pageUrl = new URL(page?.url_normalized ?? project.start_url ?? project.target_origin);
      const targetUrl = new URL(project.target_origin);
      if (pageUrl.origin !== targetUrl.origin) return null;
      return { path: pageUrl.pathname.replace(/^\//, ""), search: new URLSearchParams(pageUrl.search), hash: pageUrl.hash };
    } catch {
      return null;
    }
  }

  const activePageRequest = proxyRequestFor(activePage);
  const iframeSearch = new URLSearchParams(activePageRequest?.search);
  // Threads the footer's BrowserMenu selection into the widget so it's recorded on any
  // comment created from this canvas - see the widget's blBrowser handling in index.ts.
  iframeSearch.set("blBrowser", browser.name);
  const canvasTarget = canvasUrl && activePageRequest
    ? `${canvasBase}/${activePageRequest.path}?${iframeSearch.toString()}${activePageRequest.hash}`
    : null;
  // blMode is the mode the canvas is *loaded* with, so it's only rebuilt when the
  // target itself changes (a different page, a different browser, a revoked link).
  // Putting the live mode in here instead would change the iframe's src on every
  // Comment/Browse/Draw toggle and reload the whole site; postCanvasMode above carries
  // the switch into the running widget instead. The ref is a memo of the URL already
  // handed to the iframe, not state - nothing renders off it but the iframe itself.
  // Everything but the page: a different link or browser still reloads the canvas, even
  // on a page the frame navigated to by itself.
  const frameKey = canvasSession ? canvasSourceKey : null;
  if (frameSrcRef.current.target !== canvasTarget || frameSrcRef.current.frameKey !== frameKey) {
    const keepFrame =
      canvasTarget !== null &&
      frameSrcRef.current.src !== null &&
      frameSrcRef.current.frameKey === frameKey &&
      activePageIdParam !== null &&
      activePageIdParam === frameDrivenPageRef.current;
    frameSrcRef.current = {
      target: canvasTarget,
      frameKey,
      src: keepFrame ? frameSrcRef.current.src : canvasTarget ? (() => {
        const url = new URL(canvasTarget);
        url.searchParams.set("blMode", mode);
        return url.href;
      })() : null,
    };
  }
  const iframeSrc = frameSrcRef.current.src;
  const displayUrl = activePage?.url_normalized || project.start_url || project.target_origin;
  const displayAddress = redactReviewUrl(displayUrl);
  const topLevelComments = (commentsQuery.data ?? []).filter((comment) => !comment.parent_id);
  // The same "#14" the drawer, board and pins print - not the comment's position in
  // this project's list, which matched none of them.
  const selectedComment = selectedCommentId
    ? topLevelComments.find((comment) => comment.id === selectedCommentId) ?? null
    : null;
  const selectedLocate = selectedComment && locate?.commentId === selectedComment.id ? locate.state : null;
  // "Open with extension" opens the thread selected here (or in the ?thread= link) on
  // the live page, when it belongs to the page being opened.
  const threadParam = searchParams.get("thread") ?? searchParams.get("comment");
  const extensionFocus = selectedComment ?? topLevelComments.find((comment) => comment.id === threadParam) ?? null;
  const extensionFocusId = extensionFocus && extensionFocus.page_id === activePage?.id ? extensionFocus.id : undefined;
  const selectedCommentPage = selectedComment
    ? sortedPages.find((page) => page.id === selectedComment.page_id) ?? null
    : null;
  const selectionStatus = (() => {
    if (!selectedComment || mode === "browse") return null;
    const ref = `Comment ${ticketRef(selectedComment)}`;
    switch (selectedLocate) {
      case "switching-page":
        return `${ref} is on ${selectedCommentPage ? pageLabel(selectedCommentPage) : "another page"} — opening it`;
      case "locating":
        return `${ref} selected — locating its pin`;
      case "not-on-page":
        return `${ref} has no pin on this page`;
      case "element-missing":
        return `${ref}'s element isn't on this page any more — it may have changed since`;
      case "team-only":
        return `${ref} is team-only — only client-visible comments are pinned in the canvas`;
      default:
        return `${ref} selected`;
    }
  })();
  const pageIds = sortedPages.map((page) => page.id);
  const effectiveFrameStatus = !iframeSrc ? "unavailable"
    : iframeStatus === "error" || widgetError || proxyUnconfirmed ? "error"
    : widgetConnected ? iframeStatus : "loading";
  const canvasToolsReady = effectiveFrameStatus === "loaded" && !isCrossBrowserRenderActive;
  const previewFailed = effectiveFrameStatus === "error";
  // Plan B (TDR-0197): feedback on its screenshots - automatic when the preview can't
  // load the site, or chosen from the canvas bar.
  const shotsRequested = searchParams.get("canvas") === "shots";
  const showShots = previewFailed || shotsRequested;
  function openFromShots(comment: CommentOut) {
    setSelectedCommentId(comment.id);
    updateViewParams({ panel: "comments" });
  }
  const realBrowserSite = realBrowserSiteName(project.target_origin);
  const toolsUnavailableReason = previewFailed
    ? "Open with extension or retry the preview to leave feedback."
    : isCrossBrowserRenderActive ? "Switch to the live preview to leave feedback."
    : "Comment tools will be available when the website connects.";

  return (
    <main className="bl-review-workspace">
      <header className="bl-review-header">
        <div className="bl-review-identity">
          <Link to={`/w/${workspace.slug}`} className="bl-review-icon-button" aria-label="Back to all projects" title="All projects">
            <ArrowLeftIcon />
          </Link>
          <div>
            <div className="bl-review-title-line">
              <h1>{project.name}</h1>
              <span className={`bl-review-environment is-${project.environment}`}>
                <i aria-hidden="true" />
                {project.environment}
              </span>
              {project.variant === "webapp" && <span className="bl-review-environment is-file" title="Comments ask for steps to reproduce and can carry console and network errors"><i aria-hidden="true" />Web app</span>}
            </div>
            <a href={displayUrl} target="_blank" rel="noreferrer" className="bl-review-url" title="Open the live page in a new tab">
              <span>{displayAddress.replace(/^https?:\/\//, "")}</span>
              <ExternalLinkIcon width={10} height={10} />
            </a>
          </div>
        </div>

        <div className="bl-review-header-tools">
          {/* Browser review exists to leave comments, which the API refuses a viewer. */}
          {user && canComment && activePageRequest && <NativeReviewButton triggerRef={nativeReviewTrigger} projectId={project.id} url={displayUrl} member={{ workspaceId: workspace.id, userId: user.id }}
            focusCommentId={extensionFocusId} />}
          <div className="bl-review-mode" aria-label="Canvas mode">
            <button type="button" aria-pressed={mode === "browse"} disabled={!canvasToolsReady} title={canvasToolsReady ? undefined : toolsUnavailableReason} onClick={() => setMode("browse")}>
              <PointerIcon width={13} height={13} />
              Browse
            </button>
            {canComment ? (
              <>
                <button type="button" aria-pressed={mode === "comment"} disabled={!canvasToolsReady} title={canvasToolsReady ? undefined : toolsUnavailableReason} onClick={() => setMode("comment")}>
                  <CommentsIcon width={13} height={13} />
                  Comment
                </button>
                {/* Draw was reachable only from the dock (and D); with it missing here, drawing
                    left this switch showing no mode at all. */}
                <button type="button" aria-pressed={mode === "draw"} disabled={!canvasToolsReady} onClick={() => setMode("draw")} title={canvasToolsReady ? "Draw an area to comment on (D)" : toolsUnavailableReason}>
                  <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeDasharray="3 2.5" aria-hidden="true">
                    <rect x="3.5" y="3.5" width="17" height="17" rx="2" />
                  </svg>
                  Draw
                </button>
              </>
            ) : (
              <button
                type="button"
                aria-pressed={mode === "view"}
                disabled={!canvasToolsReady}
                onClick={() => setMode("view")}
                title={canvasToolsReady ? "You can read comments on this project. Ask a project manager to make you a commenter to leave your own." : toolsUnavailableReason}
              >
                <CommentsIcon width={13} height={13} />
                View comments
              </button>
            )}
          </div>
          <button type="button" className="bl-review-icon-button" aria-label="Reload preview" title="Reload preview" onClick={reloadPreview} disabled={!iframeSrc}>
            <ReloadIcon className={iframeStatus === "loading" && iframeSrc ? "bl-is-spinning" : ""} />
          </button>
          <a className="bl-review-icon-button" href={displayUrl} target="_blank" rel="noreferrer" aria-label="Open live page" title="Open live page">
            <ExternalLinkIcon />
          </a>
          {/* A client review link - never shown to a viewer, who isn't given one (TDR-0057). */}
          {reviewLink ? (
            <a className="bl-review-control bl-review-open" href={reviewUrl(reviewLink.token)} target="_blank" rel="noreferrer">
              Open review
              <ExternalLinkIcon width={12} height={12} />
            </a>
          ) : canComment ? (
            <button type="button" className="bl-review-control" disabled title="Create a review link from Share first">Open review</button>
          ) : null}
          <button type="button" className="bl-review-control" onClick={() => setShowShare(true)}>
            <ShareIcon width={13} height={13} />
            Share
          </button>
          <ThemeToggle />
          <ProjectMenu
            project={project}
            workspaceSlug={workspace.slug}
            onManagePages={() => setShowPages(true)}
            onShare={() => setShowShare(true)}
            onSettings={() => setShowSettings(true)}
          />
        </div>
      </header>

      {((!previewFailed && !widgetConnected) || realBrowserSite) && <div className={`bl-review-browser-help${realBrowserSite ? " is-recommended" : ""}`}>
        <div>
          <strong>{realBrowserSite ? `${realBrowserSite} works best with the extension` : "Trouble loading this site or signing in?"}</strong>
          <p>{realBrowserSite
            ? `${realBrowserSite} blocks embedded previews and sign-in, so the preview may be blank or limited. Open with extension reviews the real site in your own browser, signed in as you. Your saved feedback stays in Backline.`
            : "If the preview or website sign-in doesn't work, Open with extension uses the real website. Your saved feedback stays in Backline."}</p>
        </div>
        {user && canComment && activePageRequest && <button type="button" className="bl-button" onClick={() => nativeReviewTrigger.current?.click()}>Open with extension</button>}
      </div>}

      <div className="bl-review-pagebar">
        <div className="bl-review-page-tabs" ref={pageTabsRef} role={sortedPages.length > 0 ? "tablist" : undefined} aria-label={sortedPages.length > 0 ? "Project pages" : undefined}>
          {pagesQuery.isLoading && (
            <div className="bl-review-tabs-loading" role="status" aria-label="Loading project pages">
              <i /><i /><i />
            </div>
          )}
          {pagesQuery.error && (
            <div className="bl-review-page-error" role="alert">
              <span>Pages unavailable.</span>
              <button type="button" onClick={() => void pagesQuery.refetch()}>Retry</button>
            </div>
          )}
          {!pagesQuery.isLoading && !pagesQuery.error && sortedPages.length === 0 && (
            <span className="bl-review-page-empty">No pages yet. Pages you open in the preview are added here.</span>
          )}
          {sortedPages.map((page, index) => (
            <button
              key={page.id}
              type="button"
              role="tab"
              data-page-tab
              tabIndex={activePage ? activePage.id === page.id ? 0 : -1 : index === 0 ? 0 : -1}
              aria-selected={activePage?.id === page.id}
              onClick={() => goToPage(page.id)}
              onKeyDown={(event) => onPageTabKeyDown(event, index, pageIds)}
            >
              <span>{pageLabel(page)}</span>
              {activePage?.id === page.id && <i aria-hidden="true" />}
            </button>
          ))}
        </div>
        <button type="button" className="bl-review-manage-pages" onClick={() => setShowPages(true)}>
          Manage pages
        </button>
      </div>

      <section className="bl-review-main" aria-label="Website review canvas">
        <PreviewRecorder frameRef={canvasRef} originOf={canvasOrigin} />
        {moving && (
          <div className="bl-move-pin-banner" role="status">
            <span>{reanchor.isPending ? "Saving the new pin…" : <>Click the element {(() => { const c = commentsQuery.data?.find((item) => item.id === moving); return c ? ticketRef(c) : "this comment"; })()} is about on the page. <kbd>Esc</kbd> cancels.</>}</span>
            <button type="button" className="bl-quiet" onClick={cancelMovePin}>Cancel</button>
          </div>
        )}
        <div
          ref={attachStage}
          className={`bl-review-stage ${mode === "comment" || mode === "draw" ? "is-commenting" : "is-browsing"} ${mode === "draw" ? "is-drawing" : ""}`}
        >
          {canvasSessionQuery.isLoading ? (
            <div className="bl-review-empty-canvas" role="status">
              <span className="bl-review-loader" aria-hidden="true" />
              <strong>Preparing the review source</strong>
              <p>Loading the website and connecting your review tools…</p>
            </div>
          ) : canvasSessionQuery.error ? (
            <div className="bl-review-empty-canvas" role="alert">
              <span className="bl-review-state-icon is-warning"><GlobeIcon /></span>
              <strong>Couldn’t open the review canvas</strong>
              <p>{canvasSessionQuery.error.message}</p>
              <button type="button" className="bl-button" onClick={() => void canvasSessionQuery.refetch()}>Try again</button>
              <button type="button" className="bl-quiet" onClick={() => updateViewParams({ panel: "comments" })}>View saved feedback</button>
            </div>
          ) : canvasSession && !activePageRequest ? (
            <div className="bl-review-empty-canvas" role="alert">
              <span className="bl-review-state-icon is-warning"><GlobeIcon /></span>
              <strong>This saved page is outside the project URL</strong>
              <p>The saved page has a different website origin from this project. Its feedback is still available. Open the current website, or ask a project manager to correct the URL.</p>
              <div className="bl-review-empty-actions">
                <button type="button" className="bl-button" onClick={() => goToPage("")}>Open current website</button>
                <button type="button" className="bl-quiet" onClick={() => updateViewParams({ panel: "comments" })}>View saved feedback</button>
                <button type="button" className="bl-quiet" onClick={() => setShowPages(true)}>Manage pages</button>
                {canManageProject ? <button type="button" className="bl-quiet" onClick={() => setShowSettings(true)}>Check project URL</button> : <p>Ask a project manager to check the project URL.</p>}
              </div>
            </div>
          ) : iframeSrc && isCrossBrowserRenderActive ? (
            <div
              className="bl-live-frame-shell is-fixed bl-render-snapshot"
              style={{ width: renderWidth, height: renderHeight, zoom: zoomScale } as CSSProperties}
            >
              <div className="bl-live-frame-bar">
                <span className="bl-live-frame-lights" aria-hidden="true"><i /><i /><i /></span>
                <span className="bl-live-frame-address" title={displayAddress}>{displayAddress.replace(/^https?:\/\//, "")}</span>
                <span className="bl-live-frame-source">
                  <i aria-hidden="true" />
                  Rendered as {browser.name}
                </span>
                <button
                  type="button"
                  onClick={browserRender.refresh}
                  aria-label={`Refresh the ${browser.name} render`}
                  title={`Refresh the ${browser.name} render`}
                  disabled={browserRender.isLoading}
                >
                  <ReloadIcon width={13} height={13} className={browserRender.isLoading ? "bl-is-spinning" : ""} />
                </button>
              </div>
              <div className="bl-live-frame-canvas">
                {browserRender.error ? (
                  <div className="bl-iframe-state is-error" role="alert">
                    <span className="bl-review-state-icon is-warning"><GlobeIcon /></span>
                    <strong>Couldn’t request a {browser.name} render</strong>
                    <p>{browserRender.error}</p>
                    <div>
                      <button type="button" className="bl-button" onClick={browserRender.refresh}>Try again</button>
                    </div>
                  </div>
                ) : browserRender.status?.status === "failed" ? (
                  <div className="bl-iframe-state is-error" role="alert">
                    <span className="bl-review-state-icon is-warning"><GlobeIcon /></span>
                    <strong>The {browser.name} render failed</strong>
                    <p>{browserRender.status.error ?? "The target page didn’t load in time for this engine."}</p>
                    <div>
                      <button type="button" className="bl-button" onClick={browserRender.refresh}>Try again</button>
                    </div>
                  </div>
                ) : browserRender.status?.status === "ready" && browserRender.status.screenshot_url ? (
                  <img
                    src={browserRender.status.screenshot_url}
                    alt={`${displayAddress} rendered in ${browser.name}`}
                    className="bl-render-snapshot-img"
                  />
                ) : (
                  <div className="bl-iframe-state is-loading" role="status">
                    <span className="bl-review-loader" aria-hidden="true" />
                    <strong>Rendering in {browser.name}</strong>
                    <span className="bl-iframe-steps" aria-hidden="true"><i /><i /><i /></span>
                    <p>Backline is loading this page in a real {browser.name} engine on its render worker. This usually takes a few seconds.</p>
                  </div>
                )}
              </div>
              <div className="bl-live-frame-meta">
                <span>
                  {browserRender.status?.status === "ready" && browserRender.status.rendered_at
                    ? `Static ${browser.name} screenshot — comment pins aren’t available here yet. Switch to Chrome to comment.`
                    : `Preparing a real ${browser.name} render…`}
                </span>
                <span>Source: {ENGINE_LABEL[browser.name] ?? "render worker"}</span>
              </div>
            </div>
          ) : iframeSrc ? (
            <div
              ref={frameShellRef}
              className={`bl-live-frame-shell ${viewport ? "is-fixed" : "is-fit"}${isResizingFrame ? " is-resizing" : ""}`}
              style={{ width: visibleWidth ?? fitWidth ?? undefined, height: visibleHeight, zoom: zoomScale } as CSSProperties}
            >
              <div className="bl-live-frame-bar">
                <span className="bl-live-frame-lights" aria-hidden="true"><i /><i /><i /></span>
                <span className="bl-live-frame-address" title={displayAddress}>{displayAddress.replace(/^https?:\/\//, "")}</span>
                <span className="bl-live-frame-source"><i aria-hidden="true" />Website preview</span>
                <button
                  type="button"
                  className={`bl-live-frame-shots${showShots ? " is-on" : ""}`}
                  aria-pressed={showShots}
                  disabled={previewFailed}
                  title={previewFailed ? "The preview couldn't load, so feedback is shown on screenshots" : showShots ? "Back to the live preview" : "Show feedback on its screenshots"}
                  onClick={() => updateViewParams({ canvas: shotsRequested ? null : "shots" })}
                >Screenshots</button>
                <button type="button" onClick={reloadPreview} aria-label="Reload proxy preview" title="Reload proxy preview">
                  <ReloadIcon width={13} height={13} className={iframeStatus === "loading" ? "bl-is-spinning" : ""} />
                </button>
              </div>
              <div className="bl-live-frame-canvas">
                <iframe
                  key={`${retryCount}-${frameKey}-${iframeSrc}`}
                  ref={canvasRef}
                  src={iframeSrc}
                  title={`${project.name} preview`}
                  onLoad={() => setIframeStatus("loaded")}
                  onError={() => setIframeStatus("error")}
                />
                {effectiveFrameStatus === "loading" && !showShots && (
                  <div className="bl-iframe-state is-loading" role="status">
                    <span className="bl-review-loader" aria-hidden="true" />
                    <strong>Loading {displayAddress.replace(/^https?:\/\//, "")}</strong>
                    <span className="bl-iframe-steps" aria-hidden="true"><i /><i /><i /></span>
                    <p>Wait for the comment tools to connect. If this website needs its normal browser login, use Open with extension.</p>
                    <button type="button" className="bl-quiet" onClick={() => updateViewParams({ canvas: "shots" })}>View saved feedback</button>
                  </div>
                )}
                {showShots && (
                  <div className="bl-iframe-shots">
                    {previewFailed ? (
                      <div className="bl-shotboard-note is-warning" role="alert">
                        <span className="bl-review-state-icon is-warning"><GlobeIcon /></span>
                        <div>
                          <strong>This website couldn't open in the preview</strong>
                          <p>It may block automated visitors or need its normal sign-in. Your feedback is shown on its screenshots below; Open with extension uses the real website.</p>
                          <div className="bl-shotboard-actions">
                            {user && canComment && <button type="button" className="bl-button" onClick={() => nativeReviewTrigger.current?.click()}>Open with extension</button>}
                            <button type="button" className="bl-quiet" onClick={reloadPreview}>Retry preview</button>
                            <a className="bl-quiet" href={displayUrl} target="_blank" rel="noreferrer">Open live page</a>
                            {canManageProject ? <button type="button" className="bl-quiet" onClick={() => setShowSettings(true)}>Check URL</button> : null}
                          </div>
                          {widgetError && <details><summary>Connection details</summary><p>{widgetError}</p></details>}
                        </div>
                      </div>
                    ) : (
                      <div className="bl-shotboard-note">
                        <p>Feedback on the screenshots it was posted with. Select one to open its thread.</p>
                        <button type="button" className="bl-quiet" onClick={() => updateViewParams({ canvas: null })}>Back to live preview</button>
                      </div>
                    )}
                    <ScreenshotBoard comments={commentsQuery.data ?? []} pages={sortedPages} activePageId={activePage?.id ?? null} selectedId={selectedCommentId} onOpen={openFromShots} />
                  </div>
                )}
              </div>
              <div className="bl-live-frame-meta">
                <span className={previewFailed ? "bl-frame-error" : undefined} title={widgetError ?? selectionStatus ?? undefined} role="status">{previewFailed ? "Preview unavailable — feedback is shown on its screenshots" : shotsRequested ? "Screenshot view — select a card to open its thread" : !widgetConnected ? "Connecting comment tools…" : selectionStatus ?? (mode === "comment" ? "Comment mode — click the page to place a pin" : mode === "draw" ? "Draw mode — click and drag to select an area" : mode === "view" ? "View only — open a pin to read it. Your role on this project can't add comments" : "Browse mode — comments are hidden, use the site as normal")}</span>
                <span>Review inside Backline</span>
              </div>
              {!viewport && (
                <CanvasResizer
                  shellRef={frameShellRef}
                  stageRef={stageRef}
                  zoom={zoomScale}
                  width={fitWidth}
                  onResize={onFrameResize}
                />
              )}
            </div>
          ) : (
            <div className="bl-review-empty-canvas" role="status">
              <span className="bl-review-loader" aria-hidden="true" />
              <strong>Preparing the review source</strong>
              <p>Loading the website and connecting your review tools…</p>
            </div>
          )}
        </div>

        <QuickToolsDock
          environment={project.environment}
          mode={mode}
          canComment={canComment}
          toolsReady={canvasToolsReady}
          toolsUnavailableReason={toolsUnavailableReason}
          onModeChange={(m) => setMode(m)}
        />

        <ProjectSidePanel
          project={project}
          workspaceId={workspace.id}
          workspaceSlug={workspace.slug}
          workspaceName={workspace.name}
          currentPageId={activePage?.id ?? null}
          selectedCommentId={selectedCommentId}
          onRevealComment={revealComment}
          onMovePin={canTriage && !previewFailed ? startMovePin : undefined}
          openCommentRequest={openCommentRequest}
        />
      </section>

      <ProjectFooter
        project={project}
        workspaceId={workspace.id}
        workspaceSlug={workspace.slug}
        workspaceName={workspace.name}
        totalComments={topLevelComments.length}
        commentsUnavailable={Boolean(commentsQuery.error)}
        unresolvedCount={commentsQuery.data ? commentsQuery.data.filter(comment => comment.page_id === activePage?.id && !comment.parent_id && !["resolved", "wont_fix"].includes(comment.status)).length : null}
        onTeamNote={() => setShowTeamNote(true)}
        canAddTeamNote={canTriage}
        currentPageId={activePage?.id ?? null}
        onSelectPage={goToPage}
        viewport={viewport}
        onWidthChange={setFrameWidth}
        onViewportChange={setViewport}
        fitWidth={fitWidth}
        browser={browser}
        onBrowserChange={(nextBrowser) => updateViewParams({ browser: nextBrowser.name === BROWSERS[0].name ? null : nextBrowser.name })}
        orientation={orientation}
        onOrientationChange={(nextOrientation) => updateViewParams({ orientation: nextOrientation === "portrait" ? null : nextOrientation })}
        zoomScale={zoomScale}
        onZoomChange={setZoom}
        iframeStatus={effectiveFrameStatus}
      />

      {showShare && (
        <ShareProjectModal
          project={project}
          workspaceId={workspace.id}
          workspaceSlug={workspace.slug}
          workspaceName={workspace.name}
          onClose={() => setShowShare(false)}
        />
      )}
      {showPages && (
        <ProjectPagesModal
          project={project}
          activePageId={activePage?.id ?? null}
          onOpenPage={goToPage}
          onClose={() => setShowPages(false)}
        />
      )}
      {showShortcuts && <ShortcutsModal onClose={() => setShowShortcuts(false)} />}
      {showSettings && canManageProject && <ProjectForm workspace={workspace} project={project} onClose={() => setShowSettings(false)} />}
      {showTeamNote && canTriage && <NewTicket key={`${workspace.id}:${project.id}`} workspace={workspace} members={membersQuery.data ?? []} initialProjectId={project.id} initialPageId={activePage?.id ?? ""} teamNote onClose={() => setShowTeamNote(false)} />}
    </main>
  );
}
