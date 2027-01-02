import { act, renderHook } from "@testing-library/react";

import { resetBackClosesLayerForTests, useBackClosesLayer } from "../use-back-closes-layer";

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

    firePopState();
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
    renderHook(() => useBackClosesLayer(true, closePreview));

    firePopState();
    expect(closePreview).toHaveBeenCalledTimes(1);
    expect(closeSheet).not.toHaveBeenCalled();

    firePopState();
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
