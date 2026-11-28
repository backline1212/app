import { useEffect, useState } from "react";

/**
 * Which phone or tablet review layout applies, or null for the desktop layout.
 * Touch decides, not width alone: a narrow desktop window keeps the desktop layout.
 */
export type TouchLayout = "phone" | "phoneLand" | "tabPort" | "tabLand";

const PHONE_SHORT_SIDE = 600;
// Wide enough for a 13-inch tablet held sideways (1376px).
const TABLET_MAX_WIDTH = 1400;

export function readTouchLayout(): TouchLayout | null {
  if (typeof window === "undefined" || !window.matchMedia) return null;
  // A mouse or trackpad, even beside a touch screen, keeps the desktop layout. It is told
  // by hover: a pen also counts as a "fine" pointer, so S Pen phones and tablets would
  // otherwise get the desktop screen.
  const touchOnly = window.matchMedia("(pointer: coarse)").matches && !window.matchMedia("(any-hover: hover)").matches;
  if (!touchOnly) return null;
  const width = window.innerWidth;
  const landscape = window.matchMedia("(orientation: landscape)").matches;
  // The screen's own short side, so an open keyboard (which shrinks the window) can't
  // turn a tablet into a phone.
  if (Math.min(window.screen.width, window.screen.height) < PHONE_SHORT_SIDE) return landscape ? "phoneLand" : "phone";
  if (width > TABLET_MAX_WIDTH) return null;
  return landscape ? "tabLand" : "tabPort";
}

export function useTouchLayout(): TouchLayout | null {
  const [layout, setLayout] = useState(readTouchLayout);
  useEffect(() => {
    const update = () => setLayout(readTouchLayout());
    window.addEventListener("resize", update);
    window.addEventListener("orientationchange", update);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("orientationchange", update);
    };
  }, []);
  return layout;
}

/** Height the on-screen keyboard covers, for panels fixed to the bottom of the screen. */
export function useKeyboardInset(active: boolean): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!active || !viewport) { setInset(0); return; }
    const update = () => setInset(Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop)));
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, [active]);
  return inset;
}
