import { act, renderHook } from "@testing-library/react";

import { resetBackClosesLayerForTests, useBackClosesLayer } from "../use-back-closes-layer";

/** Back to the page's own entry, as the browser would leave history. */
function goBackToPage() {
  window.history.replaceState({ kept: true }, "");
  firePopState();
}

function firePopState() {
  act(() => {
    window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state }));
  });
}

describe("useBackClosesLayer", () => {
  let pushSpy: jest.SpyInstance;
  let goSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    resetBackClosesLayerForTests();
    window.history.replaceState({ kept: true }, "");
    pushSpy = jest.spyOn(window.history, "pushState");
    goSpy = jest.spyOn(window.history, "go").mockImplementation(() => undefined);
  });

  afterEach(() => {
    pushSpy.mockRestore();
    goSpy.mockRestore();
    jest.useRealTimers();
  });

  it("adds no history entry while the layer is closed", () => {
    renderHook(() => useBackClosesLayer(false, jest.fn()));
    expect(pushSpy).not.toHaveBeenCalled();
  });

  it("closes the layer on Back without going back a second time", () => {
    const onClose = jest.fn();
    const { rerender } = renderHook(({ open }) => useBackClosesLayer(open, onClose), {
      initialProps: { open: true },
    });
    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect(pushSpy.mock.calls[0][0]).toMatchObject({ kept: true });
    expect(pushSpy.mock.calls[0][2]).toBeUndefined();

    goBackToPage();
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender({ open: false });
    act(() => { jest.runAllTimers(); });
    expect(goSpy).not.toHaveBeenCalled();
  });

  it("gives its entry back when the layer is closed by its own controls", () => {
    const onClose = jest.fn();
    const { rerender } = renderHook(({ open }) => useBackClosesLayer(open, onClose), {
      initialProps: { open: true },
    });
    rerender({ open: false });
    act(() => { jest.runAllTimers(); });
    expect(goSpy).toHaveBeenCalledWith(-1);
    expect(onClose).not.toHaveBeenCalled();

    // The traversal it started itself closes nothing.
    firePopState();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("leaves history alone when another page's entry is on top", () => {
    const { rerender } = renderHook(({ open }) => useBackClosesLayer(open, jest.fn()), {
      initialProps: { open: true },
    });
    window.history.replaceState({ other: "page" }, "");
    rerender({ open: false });
    act(() => { jest.runAllTimers(); });
    expect(goSpy).not.toHaveBeenCalled();
  });

  it("closes nested layers innermost first", () => {
    const closeSheet = jest.fn();
    const closePreview = jest.fn();
    renderHook(() => useBackClosesLayer(true, closeSheet));
    const sheetState = window.history.state as Record<string, unknown>;
    renderHook(() => useBackClosesLayer(true, closePreview));

    window.history.replaceState(sheetState, "");
    firePopState();
    expect(closePreview).toHaveBeenCalledTimes(1);
    expect(closeSheet).not.toHaveBeenCalled();

    goBackToPage();
    expect(closeSheet).toHaveBeenCalledTimes(1);
  });

  it("returns every entry above it when an outer layer closes first", () => {
    const outer = renderHook(({ open }) => useBackClosesLayer(open, jest.fn()), {
      initialProps: { open: true },
    });
    renderHook(() => useBackClosesLayer(true, jest.fn()));
    outer.rerender({ open: false });
    act(() => { jest.runAllTimers(); });
    expect(goSpy).toHaveBeenCalledWith(-2);
  });

  it("returns both entries when an inner layer and its outer layer close together", () => {
    const outer = renderHook(({ open }) => useBackClosesLayer(open, jest.fn()), { initialProps: { open: true } });
    const inner = renderHook(({ open }) => useBackClosesLayer(open, jest.fn()), { initialProps: { open: true } });
    // The inner one unmounts first, as a child does; its traversal has not happened when the outer releases.
    inner.rerender({ open: false });
    outer.rerender({ open: false });
    act(() => { jest.runAllTimers(); });
    expect(goSpy).toHaveBeenCalledTimes(2);
    expect(goSpy).toHaveBeenNthCalledWith(1, -1);
    expect(goSpy).toHaveBeenNthCalledWith(2, -1);
  });

  it("keeps the outer layer open when Forward returns to the entry a closed inner layer left", () => {
    const closeSheet = jest.fn();
    const closePreview = jest.fn();
    renderHook(() => useBackClosesLayer(true, closeSheet));
    const sheetState = window.history.state as Record<string, unknown>;
    renderHook(() => useBackClosesLayer(true, closePreview));
    const previewState = window.history.state as Record<string, unknown>;

    // Back: history is on the sheet's entry again.
    window.history.replaceState(sheetState, "");
    firePopState();
    expect(closePreview).toHaveBeenCalledTimes(1);

    // Forward: into the entry the preview left behind.
    window.history.replaceState(previewState, "");
    firePopState();
    expect(closeSheet).not.toHaveBeenCalled();

    // Back twice: the sheet's entry, then the page's own.
    window.history.replaceState(sheetState, "");
    firePopState();
    expect(closeSheet).not.toHaveBeenCalled();
    window.history.replaceState({ kept: true }, "");
    firePopState();
    expect(closeSheet).toHaveBeenCalledTimes(1);
  });

  it("closes the layer on Back even when an older layer entry lies beneath it", () => {
    const onClose = jest.fn();
    const { rerender } = renderHook(({ open }) => useBackClosesLayer(open, onClose), { initialProps: { open: false } });
    window.history.replaceState({ __bjjLayer: 5 }, "");
    rerender({ open: true });
    window.history.replaceState({ __bjjLayer: 5 }, "");
    firePopState();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("steps past an entry whose layer is gone when the screen mounts on it", () => {
    window.history.replaceState({ __bjjLayer: 5 }, "");
    const onClose = jest.fn();
    renderHook(() => useBackClosesLayer(false, onClose), { reactStrictMode: true });
    renderHook(() => useBackClosesLayer(false, onClose));
    expect(goSpy).toHaveBeenCalledTimes(1);
    expect(goSpy).toHaveBeenCalledWith(-1);
    expect(pushSpy).not.toHaveBeenCalled();

    goBackToPage();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("does not step back when a later hook mounts on an open layer's entry", () => {
    renderHook(() => useBackClosesLayer(true, jest.fn()));
    renderHook(() => useBackClosesLayer(false, jest.fn()));
    expect(goSpy).not.toHaveBeenCalled();
  });

  it("keeps one entry when the effect runs twice for the same opening", () => {
    const { rerender } = renderHook(({ open, tick }) => {
      void tick;
      useBackClosesLayer(open, jest.fn());
    }, { initialProps: { open: true, tick: 0 }, reactStrictMode: true });
    rerender({ open: true, tick: 1 });
    act(() => { jest.runAllTimers(); });
    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect(goSpy).not.toHaveBeenCalled();
  });
});
