import { act, render, renderHook } from "@testing-library/react";
import { useState } from "react";
import { flushSync } from "react-dom";

import { resetBackClosesLayerForTests, runAfterLayerRelease, useBackClosesLayer } from "../use-back-closes-layer";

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

  it.each(["Back", "its own control"])("keeps the inner entry until %s closes it", (control) => {
    const closeOuter = jest.fn();
    const closeInner = jest.fn();
    const { rerender } = renderHook(({ outer, inner }) => {
      useBackClosesLayer(outer, closeOuter);
      useBackClosesLayer(inner, closeInner);
    }, {
      initialProps: { outer: true, inner: true },
    });
    const outerState: unknown = pushSpy.mock.calls[0][0];
    expect(pushSpy).toHaveBeenCalledTimes(2);
    rerender({ outer: false, inner: true });
    act(() => { jest.runAllTimers(); });
    expect(goSpy).not.toHaveBeenCalled();
    expect(closeInner).not.toHaveBeenCalled();

    if (control === "Back") {
      window.history.replaceState(outerState, "");
      firePopState();
      expect(closeInner).toHaveBeenCalledTimes(1);
    }
    rerender({ outer: false, inner: false });
    act(() => { jest.runAllTimers(); });
    expect(goSpy.mock.calls).toEqual([[control === "Back" ? -1 : -2]]);

    goBackToPage();
    expect(window.history.state).toEqual({ kept: true });
    expect(closeOuter).not.toHaveBeenCalled();
    expect(closeInner).toHaveBeenCalledTimes(control === "Back" ? 1 : 0);
    expect(pushSpy).toHaveBeenCalledTimes(2);
  });

  it("returns both entries when outer cleanup runs before inner cleanup in the same commit", () => {
    const close = jest.fn();
    const { rerender } = renderHook(({ open }) => {
      useBackClosesLayer(open, close);
      useBackClosesLayer(open, close);
    }, { initialProps: { open: true } });
    const history = [{ kept: true }, ...pushSpy.mock.calls.map(([state]) => state as unknown)];
    let position = history.length - 1;
    rerender({ open: false });
    act(() => { jest.runAllTimers(); });

    expect(goSpy.mock.calls.flat().reduce((sum: number, offset: number) => sum + offset, 0)).toBe(-2);
    for (const [offset] of goSpy.mock.calls) {
      position += offset;
      window.history.replaceState(history[position], "");
      firePopState();
    }
    expect(window.history.state).toEqual({ kept: true });
    expect(close).not.toHaveBeenCalled();
    expect(pushSpy).toHaveBeenCalledTimes(2);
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

describe("opening a layer after Forward", () => {
  const previousPage = { page: "previous" };
  const currentPage = { page: "current" };
  let history: unknown[];
  let position: number;
  let traversals: number[];
  let push: jest.SpyInstance;
  let go: jest.SpyInstance;

  beforeEach(() => {
    resetBackClosesLayerForTests();
    history = [previousPage, currentPage];
    position = 1;
    traversals = [];
    window.history.replaceState(currentPage, "");
    push = jest.spyOn(window.history, "pushState").mockImplementation((state) => {
      history.splice(position + 1, history.length, state);
      position += 1;
      window.history.replaceState(state, "");
    });
    go = jest.spyOn(window.history, "go").mockImplementation((offset) => {
      if (offset === undefined) throw new Error("Expected a history traversal offset");
      traversals.push(offset);
    });
  });

  afterEach(() => {
    resetBackClosesLayerForTests();
    push.mockRestore();
    go.mockRestore();
  });

  function completeTraversal() {
    const offset = traversals.shift();
    if (offset === undefined) throw new Error("No traversal to complete");
    position += offset;
    if (position < 0 || position >= history.length) throw new Error(`Traversal went past history at ${position}`);
    window.history.replaceState(history[position], "");
    firePopState();
  }

  function userTraverse(offset: number) {
    expect(traversals).toEqual([]);
    window.history.go(offset);
    completeTraversal();
  }

  function renderLayer(closeDisabled = false) {
    const layer = renderHook(({ disabled }) => {
      const [open, setOpen] = useState(false);
      useBackClosesLayer(open, () => setOpen(false), { closeDisabled: disabled });
      return { open, setOpen };
    }, { initialProps: { disabled: closeDisabled } });
    return {
      open: () => {
        act(() => layer.result.current.setOpen(true));
        return window.history.state as unknown;
      },
      isOpen: () => layer.result.current.open,
      enableClose: () => layer.rerender({ disabled: false }),
    };
  }

  function openPastClosedInnerLayer(closeDisabled = false) {
    const outer = renderLayer();
    const inner = renderLayer();
    const next = renderLayer(closeDisabled);
    const outerEntry = outer.open();
    const innerEntry = inner.open();
    userTraverse(-1);
    expect(inner.isOpen()).toBe(false);
    userTraverse(1);
    expect(window.history.state).toEqual(innerEntry);
    expect(inner.isOpen()).toBe(false);
    expect(outer.isOpen()).toBe(true);
    const nextEntry = next.open();
    return { outer, next, outerEntry, nextEntry };
  }

  it("skips the closed entry so each Back closes the next visible layer", () => {
    const { outer, next, outerEntry } = openPastClosedInnerLayer();
    userTraverse(-1);
    expect(next.isOpen()).toBe(false);
    expect(outer.isOpen()).toBe(true);
    expect(traversals).toEqual([-1]);
    completeTraversal();
    expect(window.history.state).toEqual(outerEntry);

    userTraverse(-1);
    expect(outer.isOpen()).toBe(false);
    expect(window.history.state).toEqual(currentPage);
    userTraverse(-1);
    expect(window.history.state).toEqual(previousPage);
  });

  it("counts the closed entry when restoring a disabled layer after a two-entry jump", () => {
    const { outer, next, outerEntry, nextEntry } = openPastClosedInnerLayer(true);
    userTraverse(-2);
    expect(window.history.state).toEqual(outerEntry);
    expect(traversals).toEqual([2]);
    completeTraversal();
    expect(window.history.state).toEqual(nextEntry);
    expect(next.isOpen()).toBe(true);
    expect(outer.isOpen()).toBe(true);
    expect(push).toHaveBeenCalledTimes(3);

    next.enableClose();
    userTraverse(-1);
    expect(traversals).toEqual([-1]);
    completeTraversal();
    expect(window.history.state).toEqual(outerEntry);
    expect(next.isOpen()).toBe(false);
    expect(outer.isOpen()).toBe(true);
  });

  it("returns to the page after closing a new layer opened on a closed entry", () => {
    const first = renderLayer();
    const next = renderLayer();
    const firstEntry = first.open();
    userTraverse(-1);
    expect(first.isOpen()).toBe(false);
    userTraverse(1);
    expect(window.history.state).toEqual(firstEntry);
    expect(first.isOpen()).toBe(false);
    next.open();

    userTraverse(-1);
    expect(next.isOpen()).toBe(false);
    expect(traversals).toEqual([-1]);
    completeTraversal();
    expect(window.history.state).toEqual(currentPage);
    userTraverse(-1);
    expect(window.history.state).toEqual(previousPage);
  });

  it("lets Back return to the page after Forward when no new layer opens", () => {
    const layer = renderLayer();
    const layerEntry = layer.open();
    userTraverse(-1);
    expect(layer.isOpen()).toBe(false);
    userTraverse(1);
    expect(window.history.state).toEqual(layerEntry);
    expect(layer.isOpen()).toBe(false);

    userTraverse(-1);
    expect(window.history.state).toEqual(currentPage);
    expect(traversals).toEqual([]);
  });
});

describe("opening a layer during a mount-time orphan skip", () => {
  const previousPage = { page: "previous" };
  const currentPage = { page: "current" };
  let history: unknown[];
  let position: number;
  let destinations: number[];
  let trace: string[];
  let push: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    resetBackClosesLayerForTests();
    history = [previousPage, currentPage];
    position = 1;
    destinations = [];
    trace = [];
    window.history.replaceState(currentPage, "");
    push = jest.spyOn(window.history, "pushState").mockImplementation((state) => {
      trace.push(`pushState from ${position}`);
      history.splice(position + 1, history.length, state);
      position += 1;
      window.history.replaceState(state, "");
    });
    jest.spyOn(window.history, "go").mockImplementation((offset) => {
      if (offset === undefined) throw new Error("Expected a history traversal offset");
      trace.push(`go(${offset}) from ${position}`);
      // Chromium resolves the destination before a later push can change the current entry.
      destinations.push(position + offset);
    });
  });

  afterEach(() => {
    resetBackClosesLayerForTests();
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  async function deliverTraversal() {
    const destination = destinations.shift();
    if (destination === undefined || destination < 0 || destination >= history.length) {
      throw new Error(`Invalid traversal destination: ${destination}`);
    }
    // Deliver separately from go() so intervening effects can push or cancel an entry.
    await act(async () => {
      await Promise.resolve();
      position = destination;
      window.history.replaceState(history[position], "");
      trace.push(`popstate at ${position}`);
      window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state }));
    });
  }

  async function userTraverse(offset: number) {
    expect(destinations).toEqual([]);
    window.history.go(offset);
    await deliverTraversal();
  }

  function MountedHook() {
    useBackClosesLayer(false, () => undefined);
    return null;
  }

  function Layer({ open, onClose }: { open: boolean; onClose: () => void }) {
    useBackClosesLayer(open, onClose);
    return open ? <MountedHook /> : null;
  }

  async function forwardToClosedEntry() {
    const first = renderHook(() => {
      const [open, setOpen] = useState(true);
      useBackClosesLayer(open, () => setOpen(false));
      return open;
    });
    const closedEntry: unknown = window.history.state;
    const onClose = jest.fn();
    const { rerender } = render(<Layer open={false} onClose={onClose} />);
    await userTraverse(-1);
    expect(first.result.current).toBe(false);
    await userTraverse(1);
    expect(window.history.state).toEqual(closedEntry);
    expect(first.result.current).toBe(false);
    trace.length = 0;
    return { onClose, setOpen: (open: boolean) => rerender(<Layer open={open} onClose={onClose} />) };
  }

  it("keeps the new layer's entry when its child mounts on a closed entry (S1)", async () => {
    const layer = await forwardToClosedEntry();
    layer.setOpen(true);
    await deliverTraversal();

    expect(trace).toEqual(["go(-1) from 2", "popstate at 1", "pushState from 1"]);
    expect(push).toHaveBeenCalledTimes(2);
    expect(window.history.state).toEqual(push.mock.lastCall?.[0]);
    expect(layer.onClose).not.toHaveBeenCalled();

    await userTraverse(-1);
    expect(layer.onClose).toHaveBeenCalledTimes(1);
    expect(window.history.state).toEqual(currentPage);
    await userTraverse(-1);
    expect(window.history.state).toEqual(previousPage);
  });

  it("returns directly to the page when its own control closes the new layer (S2)", async () => {
    const layer = await forwardToClosedEntry();
    layer.setOpen(true);
    await deliverTraversal();
    expect(window.history.state).toEqual(push.mock.lastCall?.[0]);

    layer.setOpen(false);
    act(() => { jest.runAllTimers(); });
    expect(destinations).toEqual([1]);
    await deliverTraversal();
    expect(window.history.state).toEqual(currentPage);
    expect(layer.onClose).not.toHaveBeenCalled();
    expect(push).toHaveBeenCalledTimes(2);
    await userTraverse(-1);
    expect(window.history.state).toEqual(previousPage);
  });

  it("cancels the push when the layer opens and closes before the traversal arrives (S3)", async () => {
    const layer = await forwardToClosedEntry();
    const addListener = jest.spyOn(window, "addEventListener");
    const removeListener = jest.spyOn(window, "removeEventListener");

    layer.setOpen(true);
    layer.setOpen(false);
    expect(trace).toEqual(["go(-1) from 2"]);

    await deliverTraversal();
    act(() => { jest.runAllTimers(); });
    expect(trace).toEqual(["go(-1) from 2", "popstate at 1"]);
    expect(window.history.state).toEqual(currentPage);
    expect(push).toHaveBeenCalledTimes(1);
    const listener = addListener.mock.calls.find(([type]) => type === "popstate")?.[1];
    expect(listener).toBeDefined();
    expect(removeListener).toHaveBeenCalledWith("popstate", listener);

    await userTraverse(-1);
    expect(window.history.state).toEqual(previousPage);
    expect(layer.onClose).not.toHaveBeenCalled();
  });

  it("still skips a closed entry when the screen mounts without opening a layer (S4)", async () => {
    await forwardToClosedEntry();
    render(<MountedHook />);

    await deliverTraversal();
    expect(trace).toEqual(["go(-1) from 2", "popstate at 1"]);
    expect(window.history.state).toEqual(currentPage);
    expect(push).toHaveBeenCalledTimes(1);
  });

  it("runs the release callback only after the new entry is pushed (S5)", async () => {
    const layer = await forwardToClosedEntry();
    layer.setOpen(true);
    const callback = jest.fn(() => { trace.push(`callback at ${position}`); });
    runAfterLayerRelease(callback);

    act(() => { jest.runAllTimers(); });
    expect(callback).not.toHaveBeenCalled();
    await deliverTraversal();
    act(() => { jest.runAllTimers(); });
    expect(trace).toEqual(["go(-1) from 2", "popstate at 1", "pushState from 1", "callback at 2"]);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(window.history.state).toEqual(push.mock.lastCall?.[0]);
  });
});

describe("layer history coordination", () => {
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

  function arriveAt(state: unknown) {
    window.history.replaceState(state, "");
    firePopState();
  }

  it("steps over all three orphaned entries after a reload", () => {
    window.history.replaceState({ __bjjLayer: 3 }, "");
    const close = jest.fn();
    renderHook(() => useBackClosesLayer(false, close));
    expect(goSpy.mock.calls).toEqual([[-1]]);

    arriveAt({ __bjjLayer: 2 });
    expect(goSpy.mock.calls).toEqual([[-1], [-1]]);
    arriveAt({ __bjjLayer: 1 });
    expect(goSpy.mock.calls).toEqual([[-1], [-1], [-1]]);
    goBackToPage();
    expect(goSpy).toHaveBeenCalledTimes(3);
    expect(window.history.state).toEqual({ kept: true });
    expect(close).not.toHaveBeenCalled();
    expect(pushSpy).not.toHaveBeenCalled();
  });

  it("skips tracked leftovers beneath an untracked entry when returning to the screen", () => {
    const close = jest.fn();
    const { unmount } = renderHook(() => {
      useBackClosesLayer(true, close);
      useBackClosesLayer(true, close);
      useBackClosesLayer(true, close);
    });
    const topState: unknown = window.history.state;
    expect(pushSpy).toHaveBeenCalledTimes(3);

    // The screen unmounts after navigation has already moved history away from its layers.
    window.history.replaceState({ other: "page" }, "");
    unmount();
    act(() => { jest.runAllTimers(); });
    expect(goSpy).not.toHaveBeenCalled();

    window.history.replaceState({ __bjjLayer: Number.MAX_SAFE_INTEGER }, "");
    renderHook(() => useBackClosesLayer(false, close));
    expect(goSpy.mock.calls).toEqual([[-1]]);
    arriveAt(topState);
    expect(goSpy.mock.calls).toEqual([[-1], [-3]]);
    goBackToPage();
    expect(goSpy).toHaveBeenCalledTimes(2);
    expect(close).not.toHaveBeenCalled();
    expect(pushSpy).toHaveBeenCalledTimes(3);
  });

  it("steps over a released middle entry without closing the outer layer", () => {
    const closeOuter = jest.fn();
    const closeMiddle = jest.fn();
    const closeInner = jest.fn();
    const { rerender } = renderHook(({ middle }) => {
      useBackClosesLayer(true, closeOuter);
      useBackClosesLayer(middle, closeMiddle);
      useBackClosesLayer(true, closeInner);
    }, { initialProps: { middle: true } });
    const [outerState, middleState] = pushSpy.mock.calls.map(([state]) => state as unknown);
    rerender({ middle: false });
    act(() => { jest.runAllTimers(); });
    expect(goSpy).not.toHaveBeenCalled();

    arriveAt(middleState);
    expect(goSpy.mock.calls).toEqual([[-1]]);
    expect(closeInner).toHaveBeenCalledTimes(1);
    arriveAt(outerState);
    expect(closeMiddle).not.toHaveBeenCalled();
    expect(closeOuter).not.toHaveBeenCalled();

    goBackToPage();
    expect(closeOuter).toHaveBeenCalledTimes(1);
    expect(pushSpy).toHaveBeenCalledTimes(3);
    expect(goSpy).toHaveBeenCalledTimes(1);
  });

  it("restores the disabled entry with Forward and reads the latest option on the next Back", () => {
    const close = jest.fn();
    const { rerender } = renderHook(({ disabled }) => {
      useBackClosesLayer(true, close, { closeDisabled: disabled });
    }, { initialProps: { disabled: true } });
    const entry: unknown = window.history.state;

    goBackToPage();
    expect(close).not.toHaveBeenCalled();
    expect(goSpy.mock.calls).toEqual([[1]]);
    arriveAt(entry);
    expect(close).not.toHaveBeenCalled();

    rerender({ disabled: false });
    goBackToPage();
    expect(close).toHaveBeenCalledTimes(1);
    expect(goSpy.mock.calls).toEqual([[1]]);
    expect(pushSpy).toHaveBeenCalledTimes(1);
  });

  it("releases a disabled layer when its own control closes it", () => {
    const close = jest.fn();
    const { rerender } = renderHook(({ open }) => {
      useBackClosesLayer(open, close, { closeDisabled: true });
    }, { initialProps: { open: true } });
    rerender({ open: false });
    act(() => { jest.runAllTimers(); });

    expect(goSpy.mock.calls).toEqual([[-1]]);
    goBackToPage();
    expect(close).not.toHaveBeenCalled();
    expect(pushSpy).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("stops at the disabled layer on a multi-entry Back (outer entry: %s)", (outer) => {
    const closeOuter = jest.fn();
    const closeDisabled = jest.fn();
    const closeInner = jest.fn();
    renderHook(() => {
      useBackClosesLayer(outer, closeOuter);
      useBackClosesLayer(true, closeDisabled, { closeDisabled: true });
      useBackClosesLayer(true, closeInner);
    });
    const distance = outer ? 2 : 1;
    const disabledState: unknown = pushSpy.mock.calls[distance - 1][0];

    goBackToPage();
    expect(closeInner).toHaveBeenCalledTimes(1);
    expect(closeDisabled).not.toHaveBeenCalled();
    expect(closeOuter).not.toHaveBeenCalled();
    expect(goSpy.mock.calls).toEqual([[distance]]);

    arriveAt(disabledState);
    expect(closeInner).toHaveBeenCalledTimes(1);
    expect(closeDisabled).not.toHaveBeenCalled();
    expect(closeOuter).not.toHaveBeenCalled();
    expect(pushSpy).toHaveBeenCalledTimes(distance + 1);
  });

  it("waits for every release and its popstate before running the callback once", () => {
    const navigate = jest.fn();
    const close = jest.fn();
    const { rerender } = renderHook(({ outer, inner }) => {
      useBackClosesLayer(outer, close);
      useBackClosesLayer(inner, close);
    }, { initialProps: { outer: true, inner: true } });
    const outerState: unknown = pushSpy.mock.calls[0][0];

    runAfterLayerRelease(navigate);
    rerender({ outer: true, inner: false });
    rerender({ outer: false, inner: false });
    act(() => { jest.runAllTimers(); });
    expect(goSpy.mock.calls).toEqual([[-1], [-1]]);
    expect(navigate).not.toHaveBeenCalled();

    arriveAt(outerState);
    act(() => { jest.runAllTimers(); });
    expect(navigate).not.toHaveBeenCalled();

    goBackToPage();
    act(() => { jest.runAllTimers(); });
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate.mock.invocationCallOrder[0]).toBeGreaterThan(goSpy.mock.invocationCallOrder[1]);
    expect(close).not.toHaveBeenCalled();
    expect(pushSpy).toHaveBeenCalledTimes(2);
  });

  it("waits for the disabled entry's restore popstate before running the callback", () => {
    const close = jest.fn();
    const navigate = jest.fn();
    renderHook(() => useBackClosesLayer(true, close, { closeDisabled: true }));
    const disabledState: unknown = window.history.state;
    goBackToPage();
    runAfterLayerRelease(navigate);

    act(() => { jest.runAllTimers(); });
    expect(goSpy.mock.calls).toEqual([[1]]);
    expect(navigate).not.toHaveBeenCalled();
    arriveAt(disabledState);
    act(() => { jest.runAllTimers(); });
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate.mock.invocationCallOrder[0]).toBeGreaterThan(goSpy.mock.invocationCallOrder[0]);
    expect(close).not.toHaveBeenCalled();
    expect(pushSpy).toHaveBeenCalledTimes(1);
  });

  it("runs the callback after the popstate for a close flushed after an await", async () => {
    const events: string[] = [];
    const close = jest.fn();
    goSpy.mockImplementation((offset: number) => { events.push(`go ${offset}`); });
    const { result } = renderHook(() => {
      const [open, setOpen] = useState(true);
      useBackClosesLayer(open, close);
      return async () => {
        await Promise.resolve();
        flushSync(() => setOpen(false));
        runAfterLayerRelease(() => { events.push("callback"); });
      };
    });

    await act(async () => {
      await result.current();
      jest.runAllTimers();
    });
    expect(events).toEqual(["go -1"]);

    window.addEventListener("popstate", () => { events.push("popstate"); }, { once: true });
    goBackToPage();
    act(() => { jest.runAllTimers(); });
    expect(events).toEqual(["go -1", "popstate", "callback"]);
    expect(close).not.toHaveBeenCalled();
    expect(pushSpy).toHaveBeenCalledTimes(1);
  });

  it("runs promptly after the commit when there is no release", () => {
    const navigate = jest.fn();
    const { unmount } = renderHook(() => useBackClosesLayer(false, jest.fn()));
    unmount();
    act(() => { jest.runAllTimers(); });
    expect(navigate).not.toHaveBeenCalled();

    runAfterLayerRelease(navigate);
    expect(navigate).not.toHaveBeenCalled();
    act(() => { jest.runOnlyPendingTimers(); });
    expect(navigate).toHaveBeenCalledTimes(1);
    act(() => { jest.runAllTimers(); });
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(pushSpy).not.toHaveBeenCalled();
    expect(goSpy).not.toHaveBeenCalled();
  });
});
