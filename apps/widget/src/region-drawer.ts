import type { ApiClient } from "./api-client";
import { createCommentSubmission } from "./comment-submission";
import type { CommentRecord } from "./types";
import { computeRegionAnchor } from "./anchor";
import { renderPin, openComposer, type ComposerDetails } from "./ui";
import { composerHasDraft, nudgeComposer } from "./ui-composer";
import { captureScreenshot, hasCaptureEngine } from "./screenshot";
import { markerOf, startEarly, withMarker } from "./capture-marker";
import { uploadScreenshot, uploadAttachment } from "./attachment-upload";
import { parseUserAgent } from "./user-agent";
import type { createThreadManager } from "./thread-manager";

/**
 * The element a drawn area is anchored to: the innermost one, from where the drag
 * started outwards, whose box holds the whole area. The anchor stores the area as
 * fractions of that element's box, clamped to it - anchored to the element under the
 * pointer (a button, say) an area drawn past its edges was squashed onto it.
 */
function containerFor(start: Element, rect: { x: number; y: number; width: number; height: number }): Element {
  const slack = 1;
  for (let el: Element | null = start; el && el !== document.documentElement; el = el.parentElement) {
    const box = el.getBoundingClientRect();
    const left = box.left + window.scrollX;
    const top = box.top + window.scrollY;
    if (
      left <= rect.x + slack &&
      top <= rect.y + slack &&
      left + box.width >= rect.x + rect.width - slack &&
      top + box.height >= rect.y + rect.height - slack
    ) {
      return el;
    }
  }
  return document.body;
}

export function setupRegionDrawer({
  shadow,
  api,
  projectId,
  pageId,
  documentUrl = location.href,
  browserOverride,
  threadManager,
  ownCommentIds,
  tooltip,
  composerDetails,
  onCommentCreated,
  screenshot = captureScreenshot,
  uploadScreenshotFile = uploadScreenshot,
  uploadFile = uploadAttachment,
  interceptEvents = false,
}: {
  shadow: ShadowRoot;
  api: ApiClient;
  projectId: string;
  pageId: string;
  documentUrl?: string;
  browserOverride: string | null;
  threadManager: ReturnType<typeof createThreadManager>;
  ownCommentIds: Set<string>;
  tooltip: { dismiss: () => void };
  composerDetails: (regionSize?: string) => ComposerDetails;
  /** Told about each comment this drawer posts (the guest widget passes it on to the
   * dashboard around the canvas). */
  onCommentCreated?: (created: CommentRecord) => void;
  screenshot?: () => Promise<Blob | null>;
  uploadScreenshotFile?: typeof uploadScreenshot;
  uploadFile?: typeof uploadAttachment;
  interceptEvents?: boolean;
}) {
  let startX = 0;
  let startY = 0;
  let isDrawing = false;
  let overlay: HTMLDivElement | null = null;
  let target: Element | null = null;

  // Signals "click and drag to select an area" the same way comment mode's cursor
  // signals "click to pin" - restored to whatever the page had on cleanup (mode
  // switched away from draw) rather than assumed to be the browser default.
  const previousCursor = document.body.style.cursor;
  document.body.style.cursor = "crosshair";

  // Pointer events, so Draw works with a finger or pen too (mouse-only events left a
  // phone scrolling the page instead of drawing).
  function onMouseDown(e: PointerEvent) {
    if (!e.isPrimary) return;
    target = e.target as Element | null;
    if (!target || target.closest("[data-backline-root]")) return;
    // Starting a new area would leave a half-written comment behind; point back at it.
    if (composerHasDraft()) {
      e.preventDefault();
      nudgeComposer();
      target = null;
      return;
    }

    e.preventDefault();
    if (interceptEvents) e.stopImmediatePropagation();
    isDrawing = true;
    startX = e.pageX;
    startY = e.pageY;

    // Inside the widget's shadow root (ui-styles.ts's .bl-region), so Browse mode hides
    // it along with the pins instead of leaving a box drawn over the site.
    overlay = document.createElement("div");
    overlay.className = "bl-region bl-region-draft";
    overlay.style.left = `${startX}px`;
    overlay.style.top = `${startY}px`;
    overlay.style.width = "0px";
    overlay.style.height = "0px";
    shadow.appendChild(overlay);
  }

  function onMouseMove(e: PointerEvent) {
    if (!isDrawing || !overlay) return;
    const currentX = e.pageX;
    const currentY = e.pageY;
    const left = Math.min(startX, currentX);
    const top = Math.min(startY, currentY);
    const width = Math.abs(currentX - startX);
    const height = Math.abs(currentY - startY);
    
    overlay.style.left = `${left}px`;
    overlay.style.top = `${top}px`;
    overlay.style.width = `${width}px`;
    overlay.style.height = `${height}px`;
  }

  function onMouseUp() {
    if (!isDrawing || !overlay || !target) return;
    isDrawing = false;
    overlay.classList.remove("bl-region-draft");
    
    const finalLeft = parseFloat(overlay.style.left);
    const finalTop = parseFloat(overlay.style.top);
    const finalWidth = parseFloat(overlay.style.width);
    const finalHeight = parseFloat(overlay.style.height);
    
    // If the region is too small, treat it as a point click (handled by click listener in index.ts)
    if (finalWidth < 5 || finalHeight < 5) {
      overlay.remove();
      return;
    }

    const rect = { x: finalLeft, y: finalTop, width: finalWidth, height: finalHeight };
    // Captured now: the drawer's own `target` is reassigned by the very next mousedown -
    // including the one on "Post comment", which is the widget's host element - so a
    // tracker reading it followed that (invisible) host and hid the new pin.
    const activeTarget = containerFor(target, rect);

    // Create a pin at the top-left of the region
    const pin = renderPin(shadow, finalLeft, finalTop);
    pin.classList.add("bl-pin-ghost");

    const targetRect = activeTarget.getBoundingClientRect();
    const offsetPct = {
      x: targetRect.width > 0
        ? (finalLeft - (targetRect.left + window.scrollX)) / targetRect.width
        : 0,
      y: targetRect.height > 0
        ? (finalTop - (targetRect.top + window.scrollY)) / targetRect.height
        : 0,
    };
    const untrack = threadManager.trackPinPosition(pin, () => activeTarget, (box) => ({
      x: box.width * offsetPct.x,
      y: box.height * offsetPct.y,
    }));

    const submission = createCommentSubmission(api, pageId, documentUrl);
    const activeOverlay = overlay;

    // The screenshot remembers where this area was when it was taken (TDR-0197).
    const marked = withMarker(screenshot, () => ({ left: finalLeft, top: finalTop, width: finalWidth, height: finalHeight }));
    // Only the widget's own renderer starts early: the extension's native capture would
    // photograph the composer.
    const shot = screenshot === captureScreenshot && hasCaptureEngine() ? startEarly(marked) : marked;
    const controls = openComposer(
      shadow,
      finalLeft,
      finalTop + finalHeight, // open below the region
      async ({ body, attachments, tags, diagnostics, stepsToReproduce, includeScreenshot, screenshot: previewed }) => {
        try {
          const created = await submission.submit(async () => {
            controls.setStatus(includeScreenshot ? "Capturing region anchor + screenshot..." : "Saving the region...");
            const anchor = await computeRegionAnchor(activeTarget, rect);
            const screenshotBlob = includeScreenshot ? previewed ?? await shot() : null;

            let screenshotKey: string | null = null;
            if (screenshotBlob) {
              controls.setStatus("Uploading screenshot...");
              screenshotKey = await uploadScreenshotFile(
                api,
                projectId,
                screenshotBlob,
              );
            }

            controls.setStatus("Posting comment...");
            const { browser: detectedBrowser, os, device_type: deviceType } = parseUserAgent(navigator.userAgent);
            const browser = browserOverride ?? detectedBrowser;

            return {
              body,
              layer: "client",
              anchor: { ...anchor, type: "region" },
              context: {
                browser,
                os,
                device_type: deviceType,
                viewport: { width: window.innerWidth, height: window.innerHeight },
                url: window.location.href,
                ...(diagnostics ? { diagnostics } : {}),
                ...(stepsToReproduce ? { steps_to_reproduce: stepsToReproduce } : {}),
              },
              screenshot_key: screenshotKey,
              screenshot_marker: screenshotKey ? markerOf(screenshotBlob) : null,
              capture_status: screenshotKey ? "ok" : includeScreenshot ? "failed" : "skipped",
              attachments,
              tags,
            };
          });
          pin.classList.remove("bl-pin-ghost");
          if (created.ticket_number != null) pin.textContent = String(created.ticket_number);
          ownCommentIds.add(created.id);
          threadManager.threadMessages.set(created.id, [created]);
          // The drawn box was placed once, at the drag's page coordinates; from here on
          // the saved area follows its element the way a reloaded one does.
          const tracked = threadManager.createRegionOverlay(created.anchor, () => activeTarget);
          if (tracked) activeOverlay.remove();
          threadManager.adoptPin(
            created.id,
            pin,
            () => {
              untrack();
              tracked?.untrack();
            },
            tracked?.overlay ?? activeOverlay,
          );
          threadManager.attachPinClickHandler(pin, created.id);
          tooltip.dismiss();
          if (created.capture_status === "failed") {
            controls.setStatus("Comment posted without an automatic screenshot. The text and location were saved.");
            controls.setCloseDelay(4000);
          } else if (created.screenshot_url) {
            controls.setStatus("Comment posted with screenshot.");
          } else {
            controls.setStatus("Comment posted.");
          }
          onCommentCreated?.(created);
          return true;
        } catch (error) {
          controls.setRetryLocked(submission.isPrepared());
          throw error;
        }
      },
      () => {
        untrack();
        pin.remove();
        activeOverlay.remove();
      },
      (file: File) => uploadFile(api, projectId, file),
      composerDetails(`${Math.round(finalWidth)} \u00d7 ${Math.round(finalHeight)}`),
      shot,
    );
  }

  const suppressClick = (event: MouseEvent) => {
    if ((event.target as Element | null)?.closest("[data-backline-root]")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  if (interceptEvents) document.addEventListener("click", suppressClick, true);
  document.addEventListener("pointerdown", onMouseDown, interceptEvents);
  document.addEventListener("pointermove", onMouseMove);
  document.addEventListener("pointerup", onMouseUp);
  document.addEventListener("pointercancel", onMouseUp);
  // Touch drags draw instead of scrolling the page while Draw is on.
  const previousTouchAction = document.documentElement.style.touchAction;
  document.documentElement.style.touchAction = "none";

  return () => {
    if (interceptEvents) document.removeEventListener("click", suppressClick, true);
    document.removeEventListener("pointerdown", onMouseDown, interceptEvents);
    document.removeEventListener("pointermove", onMouseMove);
    document.removeEventListener("pointerup", onMouseUp);
    document.removeEventListener("pointercancel", onMouseUp);
    document.documentElement.style.touchAction = previousTouchAction;
    document.body.style.cursor = previousCursor;
  };
}
