"use client";

import { useLayoutEffect, useSyncExternalStore } from "react";

const GLINT_UI_BASE_VIEWPORT_WIDTH = 1600;
const GLINT_UI_MOBILE_BREAKPOINT = 768;
const GLINT_UI_MIN_DESKTOP_SCALE = 0.765;
const GLINT_UI_MAX_DESKTOP_SCALE = 0.99;
// Page-zoom steps offered by Chrome/Edge and Safari. Firefox-only steps are left
// out on purpose: every extra step makes it likelier that a docked DevTools pane
// or browser side panel (which also widens outerWidth) is mistaken for zoom.
const BROWSER_ZOOM_LEVELS = [
  0.5, 0.63, 0.67, 0.75, 0.8, 0.85, 0.9, 1, 1.1, 1.15, 1.25, 1.5, 1.75, 2, 2.5, 3,
] as const;
const BROWSER_ZOOM_MATCH_TOLERANCE = 0.015;

export function getGlintUiScaleForViewport(width: number, _height?: number): number {
  // Keep the second argument for existing callers while intentionally sizing from width only.
  void _height;

  if (width < GLINT_UI_MOBILE_BREAKPOINT) {
    return 1;
  }

  return Number((
    Math.min(
      GLINT_UI_MAX_DESKTOP_SCALE,
      Math.max(GLINT_UI_MIN_DESKTOP_SCALE, width / GLINT_UI_BASE_VIEWPORT_WIDTH),
    )
  ).toFixed(4));
}

/**
 * Width the UI should be sized from, with browser zoom taken out.
 *
 * Page zoom shrinks innerWidth (CSS px) but leaves outerWidth (the browser
 * window) unchanged in Chrome/Edge/Safari, so outerWidth / innerWidth is the
 * zoom factor. Sizing from the unzoomed width keeps the scale constant under
 * zoom, so zooming always enlarges (or shrinks) the UI instead of being undone
 * by a smaller scale. The ratio only counts as zoom when it matches a real
 * zoom step; anything else (DevTools docked, a side panel, a browser that
 * reports outerWidth in zoomed pixels) falls back to innerWidth, which is the
 * previous behaviour.
 */
export function getUnzoomedViewportWidth(innerWidth: number, outerWidth: number): number {
  if (!(innerWidth > 0) || !(outerWidth > 0)) return innerWidth;

  const ratio = outerWidth / innerWidth;
  const zoom = BROWSER_ZOOM_LEVELS.find(
    (level) => Math.abs(ratio - level) / level <= BROWSER_ZOOM_MATCH_TOLERANCE,
  );
  // A panel whose width happens to produce a zoom-step ratio is read as zoom;
  // the result is then about the full window width, which is harmless.
  return zoom === undefined ? innerWidth : Math.round(innerWidth * zoom);
}

export function getGlintUiScaleForWindow(
  target: Pick<Window, "innerWidth" | "outerWidth">,
): number {
  // The handset breakpoint is a CSS-pixel layout decision, so it stays on innerWidth.
  if (target.innerWidth < GLINT_UI_MOBILE_BREAKPOINT) {
    return 1;
  }
  return getGlintUiScaleForViewport(
    Math.max(GLINT_UI_MOBILE_BREAKPOINT, getUnzoomedViewportWidth(target.innerWidth, target.outerWidth)),
  );
}

let rootScale = 1;
const scaleListeners = new Set<() => void>();

function subscribeToScale(listener: () => void) {
  scaleListeners.add(listener);
  return () => {
    scaleListeners.delete(listener);
  };
}

function publishScale(scale: number) {
  if (rootScale === scale) return;
  rootScale = scale;
  for (const listener of scaleListeners) listener();
}

export function useGlintUiScaleValue(): number {
  return useSyncExternalStore(subscribeToScale, () => rootScale, () => 1);
}

export function useGlintUiScaleRoot(enabled: boolean): void {
  useLayoutEffect(() => {
    if (!enabled) return;

    const { style } = document.documentElement;
    const viewport = window.visualViewport;
    let animationFrameId = 0;
    const writeScale = () => {
      const scale = getGlintUiScaleForWindow(window);
      style.setProperty("--glint-ui-scale", String(scale));
      publishScale(scale);
    };
    const queueScaleUpdate = () => {
      window.cancelAnimationFrame(animationFrameId);
      animationFrameId = window.requestAnimationFrame(writeScale);
    };

    writeScale();
    window.addEventListener("resize", queueScaleUpdate);
    viewport?.addEventListener("resize", queueScaleUpdate);

    return () => {
      window.cancelAnimationFrame(animationFrameId);
      window.removeEventListener("resize", queueScaleUpdate);
      viewport?.removeEventListener("resize", queueScaleUpdate);
      style.removeProperty("--glint-ui-scale");
      publishScale(1);
    };
  }, [enabled]);
}
