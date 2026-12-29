// The root layout emits this fixed source before the shell. Keep the viewport
// calculation in sync with useGlintUiScale.ts (covered by the SSR parity tests).
export const GLINT_UI_SCALE_BOOTSTRAP = `
(() => {
  const style = document.body.style;
  const zoomLevels = [0.5, 0.63, 0.67, 0.75, 0.8, 0.85, 0.9, 1, 1.1, 1.15, 1.25, 1.5, 1.75, 2, 2.5, 3];
  const mobileBreakpoint = 768;
  let frame = 0;

  function updateScale() {
    const { innerWidth, outerWidth } = window;
    let scale = 1;

    if (innerWidth >= mobileBreakpoint) {
      const ratio = outerWidth / innerWidth;
      const zoom = zoomLevels.find((level) => Math.abs(ratio - level) / level <= 0.015);
      const unzoomedWidth = zoom === undefined ? innerWidth : Math.round(innerWidth * zoom);
      const width = Math.max(mobileBreakpoint, unzoomedWidth);
      scale = Number(Math.min(0.99, Math.max(0.765, width / 1600)).toFixed(4));
    }

    style.setProperty("--glint-ui-viewport-scale", String(scale));
  }

  function scheduleUpdate() {
    window.cancelAnimationFrame(frame);
    frame = window.requestAnimationFrame(updateScale);
  }

  updateScale();
  window.addEventListener("resize", scheduleUpdate);
  window.visualViewport?.addEventListener("resize", scheduleUpdate);
})();
`;
