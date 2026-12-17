import { act, renderHook } from "@testing-library/react";
import {
  getGlintUiScaleForViewport,
  getGlintUiScaleForWindow,
  getUnzoomedViewportWidth,
  useGlintUiScaleRoot,
  useGlintUiScaleValue,
} from "../useGlintUiScale";

describe("Glint UI Scale", () => {
  const originalViewport = {
    width: window.innerWidth,
    height: window.innerHeight,
    outerWidth: window.outerWidth,
    devicePixelRatio: window.devicePixelRatio,
  };

  afterEach(() => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: originalViewport.width,
    });
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      value: originalViewport.height,
    });
    Object.defineProperty(window, "outerWidth", {
      configurable: true,
      value: originalViewport.outerWidth,
    });
    Object.defineProperty(window, "devicePixelRatio", {
      configurable: true,
      value: originalViewport.devicePixelRatio,
    });
  });

  describe("browser zoom", () => {
    it.each([
      ["100%", 1440, 1440],
      ["110%", 1309, 1440],
      ["125%", 1152, 1440],
      ["150%", 960, 1440],
      ["175%", 823, 1440],
    ])("keeps the 1440px-window scale at %s zoom so zoom always enlarges", (_zoom, innerWidth, outerWidth) => {
      expect(getGlintUiScaleForWindow({ innerWidth, outerWidth })).toBe(0.9);
    });

    it("zooming out shrinks too: 80% on a 1440px window keeps the unzoomed scale", () => {
      expect(getUnzoomedViewportWidth(1800, 1440)).toBe(1440);
      expect(getGlintUiScaleForWindow({ innerWidth: 1800, outerWidth: 1440 })).toBe(0.9);
    });

    it("treats a thin window frame (Windows) as 100%, not zoom", () => {
      expect(getUnzoomedViewportWidth(1440, 1456)).toBe(1440);
    });

    it.each([
      ["DevTools docked (400px)", 1040, 1440],
      ["side panel (320px)", 1120, 1440],
      ["side panel (360px) at 125% zoom", 864, 1440],
    ])("falls back to the page width when the ratio is not a zoom step: %s", (_case, innerWidth, outerWidth) => {
      expect(getUnzoomedViewportWidth(innerWidth, outerWidth)).toBe(innerWidth);
    });

    it("falls back to the page width when outerWidth is unavailable", () => {
      expect(getUnzoomedViewportWidth(1300, 0)).toBe(1300);
    });

    it("keeps handsets at full size even when zoomed", () => {
      expect(getGlintUiScaleForWindow({ innerWidth: 700, outerWidth: 875 })).toBe(1);
    });
  });

  it.each([[390, 844], [390, 400], [767, 844]])(
    "keeps handset text at full size for %sx%s",
    (width, height) => {
      expect(getGlintUiScaleForViewport(width, height)).toBe(1);
    },
  );

  it.each([[768, 844], [844, 390], [1024, 600], [1024, 1400]])(
    "keeps desktop shells at the minimum scale when their width is below the reference for %sx%s",
    (width, height) => {
      expect(getGlintUiScaleForViewport(width, height)).toBe(0.765);
    },
  );

  it("clamps the width ratio to the approved desktop range", () => {
    expect(getGlintUiScaleForViewport(1440, 700)).toBe(0.9);
    expect(getGlintUiScaleForViewport(1300, 900)).toBe(0.8125);
    expect(getGlintUiScaleForViewport(1584, 500)).toBe(0.99);
    expect(getGlintUiScaleForViewport(1920, 1080)).toBe(0.99);
  });

  it("uses width only so changing height preserves scale and scroll capacity", () => {
    expect(getGlintUiScaleForViewport(1280, 720)).toBe(
      getGlintUiScaleForViewport(1280, 400),
    );
  });

  describe("root scale", () => {
    const rootStyle = document.documentElement.style;
    const readScale = () => rootStyle.getPropertyValue("--glint-ui-scale");

    function setWidth(innerWidth: number, outerWidth = innerWidth) {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: innerWidth });
      Object.defineProperty(window, "outerWidth", { configurable: true, value: outerWidth });
    }

    beforeEach(() => {
      setWidth(1280);
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    function resize(target: EventTarget = window) {
      act(() => {
        target.dispatchEvent(new Event("resize"));
        jest.advanceTimersByTime(16);
      });
    }

    it("writes the root scale immediately and updates it on the next frame after resize", () => {
      renderHook(() => useGlintUiScaleRoot(true));
      expect(readScale()).toBe("0.8");

      setWidth(1440);
      act(() => window.dispatchEvent(new Event("resize")));
      expect(readScale()).toBe("0.8");
      act(() => jest.advanceTimersByTime(16));
      expect(readScale()).toBe("0.9");
    });

    it("writes only while enabled and removes the scale on disable and unmount", () => {
      const { rerender, unmount } = renderHook(({ enabled }) => useGlintUiScaleRoot(enabled), {
        initialProps: { enabled: false },
      });

      resize();
      expect(readScale()).toBe("");

      rerender({ enabled: true });
      expect(readScale()).toBe("0.8");
      act(() => window.dispatchEvent(new Event("resize")));
      rerender({ enabled: false });
      expect(readScale()).toBe("");
      setWidth(1440);
      resize();
      expect(readScale()).toBe("");

      rerender({ enabled: true });
      expect(readScale()).toBe("0.9");
      unmount();
      expect(readScale()).toBe("");
    });

    it("publishes the written scale to a separately mounted subscriber", () => {
      const { result } = renderHook(() => useGlintUiScaleValue());
      expect(result.current).toBe(1);

      const { unmount } = renderHook(() => useGlintUiScaleRoot(true));
      expect(result.current).toBe(0.8);

      setWidth(1440);
      resize();
      expect(result.current).toBe(0.9);

      unmount();
      expect(result.current).toBe(1);
    });

    it("updates on visual viewport resize", () => {
      const viewport = new EventTarget();
      const originalViewport = Object.getOwnPropertyDescriptor(window, "visualViewport");
      Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });

      try {
        const { unmount } = renderHook(() => useGlintUiScaleRoot(true));
        setWidth(1440);
        resize(viewport);
        expect(readScale()).toBe("0.9");
        unmount();
        resize(viewport);
        expect(readScale()).toBe("");
      } finally {
        if (originalViewport) {
          Object.defineProperty(window, "visualViewport", originalViewport);
        } else {
          Reflect.deleteProperty(window, "visualViewport");
        }
      }
    });

    it("does not resize the scale when only the viewport height changes", () => {
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 720 });
      renderHook(() => useGlintUiScaleRoot(true));
      expect(readScale()).toBe("0.8");

      Object.defineProperty(window, "innerHeight", { configurable: true, value: 420 });
      resize();
      expect(readScale()).toBe("0.8");
    });

    it("keeps the scale when browser zoom narrows the page", () => {
      setWidth(1440);
      renderHook(() => useGlintUiScaleRoot(true));
      expect(readScale()).toBe("0.9");

      setWidth(1152, 1440);
      resize();
      expect(readScale()).toBe("0.9");
    });
  });
});
