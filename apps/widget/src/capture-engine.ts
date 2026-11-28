// The fuller screenshot renderer (TDR-0256), built as its own file (dist/capture.js) and
// loaded only when a screenshot is needed, so sdk.js stays within its size budget.
// modern-screenshot inlines styles, images and fonts, which the SDK's own small renderer
// (screenshot.ts, still the fallback) can't: pictures and logos came out blank with it.

import { domToCanvas } from "modern-screenshot";

const PRIVATE = "[data-backline-private]";
// Painted over: what a private mark covers, and other documents.
const COVERED = `${PRIVATE}, iframe, object, embed`;
const SKIPPED = "[data-backline-root], script, noscript, template";
// Carries a covered element's on-screen size to its copy, so hiding its content
// doesn't move the rest of the page (and the pin with it).
const SIZE = "data-backline-box";
const TYPED_VALUE = ["button", "submit", "reset", "checkbox", "radio", "image"];

function parentOf(element: Element): Element | null {
  if (element.parentElement) return element.parentElement;
  const root = element.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

function isPrivate(element: Element | null): boolean {
  for (let current = element; current; current = parentOf(current)) {
    if (current.matches(PRIVATE)) return true;
  }
  return false;
}

/** Private content and frames, including inside open shadow roots. */
function coveredElements(root: Document | ShadowRoot, found: Element[] = []): Element[] {
  for (const element of Array.from(root.querySelectorAll("*"))) {
    if (element.matches("[data-backline-root]")) continue;
    if (element.matches(COVERED)) found.push(element);
    if (element.shadowRoot) coveredElements(element.shadowRoot, found);
  }
  return found;
}

/** The part of the page on screen now, as a JPEG. */
export async function renderPage(background: string): Promise<Blob | null> {
  const width = window.innerWidth;
  const height = window.innerHeight;
  const startX = Math.round(window.scrollX);
  const startY = Math.round(window.scrollY);
  const hidden = coveredElements(document);
  const covered = hidden.map((element) => element.getBoundingClientRect());

  const keep = (node: Node): boolean => {
    if (!(node instanceof Element)) return !isPrivate(node.parentElement);
    // A frame's own document is never drawn.
    if (node.ownerDocument !== document || node.matches(SKIPPED) || isPrivate(parentOf(node))) return false;
    if (!(node instanceof HTMLElement) || node.matches("source, track, option, optgroup")) return true;
    const style = window.getComputedStyle(node);
    if (style.display === "none") return false;
    // Nothing starting well below the screen can show in the picture, and leaving it
    // out is most of the speed on a long page. Positions are as at the start, so a
    // reviewer scrolling while this runs doesn't change what is kept.
    const box = node.getBoundingClientRect();
    return !(box.height > 0 && box.top + (window.scrollY - startY) > height * 1.2 && style.position !== "fixed");
  };

  hidden.forEach((element, index) => element.setAttribute(SIZE, `${covered[index].width}x${covered[index].height}`));
  const canvas = await domToCanvas(document.documentElement, {
    width,
    height,
    scale: 1,
    backgroundColor: background,
    // Longest wait for any one picture or font.
    timeout: 5000,
    // The page has usually loaded them already; take the browser's copy.
    fetch: { requestInit: { cache: "force-cache" } },
    style: { transform: `translate(${-startX}px, ${-startY}px)`, transformOrigin: "top left" },
    filter: keep,
    onCloneEachNode: (node) => {
      if (!(node instanceof Element)) return;
      // The library copies what is typed into a field; the picture must not carry it.
      const tag = node.tagName.toLowerCase();
      if (tag === "textarea" || (tag === "input" && !TYPED_VALUE.includes((node.getAttribute("type") ?? "text").toLowerCase()))) {
        node.removeAttribute("value");
      }
      const style = (node as HTMLElement).style;
      if (!style) return;
      const size = node.getAttribute(SIZE);
      if (size) {
        const [boxWidth, boxHeight] = size.split("x");
        if (style.display === "inline") style.display = "inline-block";
        style.boxSizing = "border-box";
        style.width = `${boxWidth}px`;
        style.height = `${boxHeight}px`;
        style.visibility = "hidden";
      }
      // Fixed headers and footers stay where the reviewer sees them on a scrolled page.
      if (style.position === "fixed" && (startX || startY)) style.translate = `${startX}px ${startY}px`;
    },
  }).finally(() => hidden.forEach((element) => element.removeAttribute(SIZE)));

  const context = canvas.getContext("2d");
  if (!context) return null;
  // Painted over the finished picture as well, so a layout difference can't uncover it.
  context.fillStyle = "#d5dad7";
  for (const box of covered) context.fillRect(box.left, box.top, box.width, box.height);

  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.8));
}

window.__backlineCapture = renderPage;
