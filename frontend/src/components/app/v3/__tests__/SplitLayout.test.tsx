import { act, render } from "@testing-library/react";
import { renderToString } from "react-dom/server.node";
import { SplitLayout } from "../SplitLayout";

describe("SplitLayout", () => {
  it("scales the fixed desktop list track from the shared UI scale token", () => {
    const { container } = render(
      <SplitLayout data-component="desktop_v3_tests_split-layout-track">
        <div>목록</div>
        <div>상세</div>
      </SplitLayout>,
    );

    const root = container.querySelector<HTMLElement>('[data-slot="split-layout"]');

    expect(root).toHaveClass(
      "grid-cols-[calc(400px*var(--glint-ui-scale,1))_minmax(0,1fr)]",
    );
    expect(root?.style.transform).toBe("");
  });

  it("remeasures panels when the shell width changes after a window resize", () => {
    jest.useFakeTimers();
    const originalObserver = global.ResizeObserver;
    let notifyResize: ResizeObserverCallback = () => undefined;
    const disconnect = jest.fn();
    const observer = { observe: jest.fn(), unobserve: jest.fn(), disconnect };
    global.ResizeObserver = jest.fn((callback: ResizeObserverCallback) => {
      notifyResize = callback;
      return observer;
    }) as unknown as typeof ResizeObserver;
    let availableWidth = 298.5625;
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    const rectSpy = jest.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const width = this.dataset.testid === "split-parent"
        ? availableWidth
        : this.dataset.panel === "detail"
          ? Number.parseFloat(this.closest<HTMLElement>('[data-slot="split-layout"]')?.style.getPropertyValue("--compact-detail-width") ?? "0")
          : 0;
      return width ? { ...originalRect.call(this), width } as DOMRect : originalRect.call(this);
    });
    const frameSpy = jest.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => window.setTimeout(() => callback(0), 0));
    const cancelSpy = jest.spyOn(window, "cancelAnimationFrame").mockImplementation(window.clearTimeout);

    try {
      const { container, unmount } = render(
        <main data-slot="main-content">
          <section data-testid="split-parent">
            <SplitLayout data-component="desktop_v3_tests_split-layout-resize" hasSelection>
              <div>목록</div>
              <div>상세</div>
            </SplitLayout>
          </section>
        </main>,
      );
      const root = container.querySelector<HTMLElement>('[data-slot="split-layout"]')!;
      expect(root.style.getPropertyValue("--compact-detail-width")).toBe("298.5625px");

      act(() => {
        availableWidth = 288;
        notifyResize([], observer as ResizeObserver);
        jest.runOnlyPendingTimers();
      });

      expect(root.style.getPropertyValue("--compact-detail-width")).toBe("288px");
      expect(root.style.getPropertyValue("--compact-list-offset")).toBe("304px");
      unmount();
      expect(disconnect).toHaveBeenCalled();
    } finally {
      global.ResizeObserver = originalObserver;
      rectSpy.mockRestore();
      frameSpy.mockRestore();
      cancelSpy.mockRestore();
      jest.useRealTimers();
    }
  });

  it("mounts both panels at their resting geometry", () => {
    const { container } = render(
      <SplitLayout data-component="desktop_v3_tests_split-layout" hasSelection>
        <div>목록</div>
        <div key="selected-detail">상세</div>
      </SplitLayout>,
    );

    expect(container.querySelector('[data-slot="split-layout"]')).not.toHaveClass("animate-v3-slide-up");
    expect(container.querySelector('[data-panel="list"]')).not.toHaveClass("animate-v3-slide-up");
    expect(container.querySelector('[data-panel="detail"]')).not.toHaveClass("animate-v3-slide-up");
  });

  it("keeps the detail track mounted as an unselected state becomes a keyed detail", () => {
    const layout = (hasSelection: boolean) => (
      <SplitLayout data-component="desktop_v3_tests_split-layout-2" hasSelection={hasSelection}>
        <div>목록</div>
        {hasSelection ? <div key="document-a">선택한 문서</div> : <div>빈 상태</div>}
      </SplitLayout>
    );
    const { container, rerender } = render(layout(false));
    const detail = container.querySelector('[data-panel="detail"]');
    expect(detail).not.toHaveClass("animate-v3-slide-up");
    rerender(layout(true));
    expect(container.querySelector('[data-panel="detail"]')).toBe(detail);
    expect(detail).toHaveTextContent("선택한 문서");
    expect(detail).not.toHaveClass("animate-v3-slide-up");
  });

  it("keeps extra children inside the detail panel in two-column mode", () => {
    const { container } = render(
      <SplitLayout data-component="desktop_v3_tests_split-layout-3" hasSelection>
        <div data-testid="list-panel-child">목록</div>
        <div data-testid="retained-hidden-child">유지 중인 숨김 세션</div>
        <div data-testid="selected-detail-child">상세</div>
      </SplitLayout>,
    );

    const panels = container.querySelectorAll('[data-slot="split-layout-panel"]');

    expect(panels).toHaveLength(2);
    expect(panels[0]).toHaveAttribute("data-panel", "list");
    expect(panels[1]).toHaveAttribute("data-panel", "detail");
    expect(panels[0].querySelector('[data-testid="list-panel-child"]')).toBeInTheDocument();
    expect(panels[1].querySelector('[data-testid="retained-hidden-child"]')).toBeInTheDocument();
    expect(panels[1].querySelector('[data-testid="selected-detail-child"]')).toBeInTheDocument();
  });
  describe("compactBelowBreakpointCss", () => {
    const COMPACT_ROOT = [
      "max-[1280px]:block",
      "max-[1280px]:relative",
      "max-[1280px]:w-full",
      "max-[1280px]:overflow-hidden",
    ];
    const layout = (optIn: boolean) => (
      <SplitLayout data-component="desktop_v3_tests_split-layout-css" compactBelowBreakpointCss={optIn}>
        <div>목록</div>
        <div>상세</div>
      </SplitLayout>
    );

    it("ships the compact geometry in the pre-hydration markup so panel widths never jump", () => {
      const html = renderToString(layout(true));
      const host = document.createElement("div");
      host.innerHTML = html;
      const root = host.querySelector('[data-slot="split-layout"]')!;
      const track = host.querySelector('[data-slot="split-layout-track"]')!;
      const panels = host.querySelectorAll('[data-slot="split-layout-panel"]');

      // Server markup is still in the unmeasured "desktop" mode; CSS must already be compact below 1280px.
      expect(root.getAttribute("data-mode")).toBe("desktop");
      for (const name of COMPACT_ROOT) expect(root).toHaveClass(name);
      expect(track).toHaveClass("max-[1280px]:flex", "max-[1280px]:h-full");
      expect(panels).toHaveLength(2);
      for (const panel of panels) {
        expect(panel).toHaveClass("max-[1280px]:w-full", "max-[1280px]:shrink-0", "max-[1280px]:overflow-y-auto");
      }
      expect(track).not.toHaveClass("data-[mode=compact]:transition-transform");
      // Desktop (>= 1280px) geometry stays the scaled fixed list track.
      expect(root).toHaveClass("grid-cols-[calc(400px*var(--glint-ui-scale,1))_minmax(0,1fr)]");
    });

    it("shows the selected detail track in the pre-hydration markup, only when a record is selected", () => {
      const selectedClass = "max-[1280px]:[transform:translateX(calc(-100%-var(--compact-panel-gap)))]";
      const trackOf = (html: string) => {
        const host = document.createElement("div");
        host.innerHTML = html;
        return host.querySelector('[data-slot="split-layout-track"]')!;
      };
      const selected = trackOf(renderToString(
        <SplitLayout data-component="desktop_v3_tests_split-layout-css" compactBelowBreakpointCss hasSelection>
          <div>목록</div>
          <div>상세</div>
        </SplitLayout>,
      ));
      expect(selected).toHaveClass(selectedClass);
      expect(trackOf(renderToString(layout(true)))).not.toHaveClass(selectedClass);
      expect(trackOf(renderToString(
        <SplitLayout data-component="desktop_v3_tests_split-layout-css" hasSelection>
          <div>목록</div>
          <div>상세</div>
        </SplitLayout>,
      ))).not.toHaveClass(selectedClass);
    });

    it("leaves other split layouts untouched unless they opt in", () => {
      const { container } = render(layout(false));
      expect(container.querySelector('[data-slot="split-layout"]')?.className).not.toContain("max-[1280px]");
      expect(container.querySelector('[data-slot="split-layout-track"]')?.className).not.toContain("max-[1280px]");
      expect(container.querySelector('[data-slot="split-layout-panel"]')?.className).not.toContain("max-[1280px]");
    });

    it("enables the slide transition only after the first measured frames, keeping intentional navigation animated", () => {
      jest.useFakeTimers();
      const frameSpy = jest.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => window.setTimeout(() => callback(0), 0));
      const cancelSpy = jest.spyOn(window, "cancelAnimationFrame").mockImplementation(window.clearTimeout);
      const previousWidth = window.innerWidth;
      try {
        window.innerWidth = 1024;
        const { container } = render(
          <main data-slot="main-content">
            <section>{layout(true)}</section>
          </main>,
        );
        const track = container.querySelector('[data-slot="split-layout-track"]')!;
        expect(track).not.toHaveClass("data-[mode=compact]:transition-transform");
        act(() => { jest.runAllTimers(); });
        expect(track).toHaveClass("data-[mode=compact]:transition-transform");
      } finally {
        window.innerWidth = previousWidth;
        frameSpy.mockRestore();
        cancelSpy.mockRestore();
        jest.useRealTimers();
      }
    });
  });
});
