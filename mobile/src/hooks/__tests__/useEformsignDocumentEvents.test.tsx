import { QueryClient, useQuery } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";

import { eformsignQueryKeys } from "@/hooks/useEformsignDocuments";
import { openAuthenticatedEventSource } from "@/lib/api/authenticated-fetch";
import { invalidateContractDocumentQueries } from "@/lib/contracts/invalidate-document-queries";

import { useEformsignDocumentEvents } from "../useEformsignDocumentEvents";

jest.mock("@/lib/api/authenticated-fetch", () => ({
  openAuthenticatedEventSource: jest.fn(),
}));

const mockOpenAuthenticatedEventSource = jest.mocked(openAuthenticatedEventSource);

type EventSourceListener = (event: Event) => void;

class MockEventSource {
  static readonly OPEN = 1;
  static instances: MockEventSource[] = [];

  readonly url: string | URL;
  readyState = 0;
  closed = false;
  private readonly listeners = new Map<string, Set<EventSourceListener>>();

  constructor(url: string | URL) {
    this.url = url;
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: EventSourceListener) {
    const listeners = this.listeners.get(type) ?? new Set<EventSourceListener>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  dispatch(type: string, data?: string) {
    if (type === "open" && !this.closed) this.readyState = MockEventSource.OPEN;
    const event = type === "docs-changed" ? new MessageEvent(type, { data }) : new Event(type);
    this.listeners.get(type)?.forEach((listener) => listener(event));
  }

  close() {
    this.closed = true;
    this.readyState = 2;
  }
}

function setVisibilityState(state: DocumentVisibilityState, notify = true) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: state,
  });
  if (notify) document.dispatchEvent(new Event("visibilitychange"));
}

function setOnline(online: boolean) {
  Object.defineProperty(navigator, "onLine", { configurable: true, value: online });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}

async function flushConnection() {
  await act(async () => {
    await Promise.resolve();
  });
}

describe("useEformsignDocumentEvents", () => {
  const originalEventSource = globalThis.EventSource;
  const originalOnLine = Object.getOwnPropertyDescriptor(navigator, "onLine");

  beforeEach(() => {
    jest.useFakeTimers();
    MockEventSource.instances = [];
    globalThis.EventSource = MockEventSource as unknown as typeof EventSource;
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    mockOpenAuthenticatedEventSource.mockImplementation(async (url) => (
      new MockEventSource(url) as unknown as EventSource
    ));
  });

  afterEach(() => {
    globalThis.EventSource = originalEventSource;
    if (originalOnLine) {
      Object.defineProperty(navigator, "onLine", originalOnLine);
    } else {
      Reflect.deleteProperty(navigator, "onLine");
    }
    mockOpenAuthenticatedEventSource.mockReset();
    jest.useRealTimers();
  });

  it("debounces docs-changed events and closes the stream on unmount", async () => {
    const onDocsChanged = jest.fn();
    const { unmount } = renderHook(() =>
      useEformsignDocumentEvents({ enabled: true, onDocsChanged }),
    );
    await flushConnection();

    expect(MockEventSource.instances).toHaveLength(1);
    expect(MockEventSource.instances[0]?.url).toBe("/api/eformsign-docs/events");

    act(() => {
      MockEventSource.instances[0]?.dispatch("open");
      jest.advanceTimersByTime(300);
    });
    expect(onDocsChanged).not.toHaveBeenCalled();

    act(() => {
      MockEventSource.instances[0]?.dispatch(
        "docs-changed",
        JSON.stringify({ documentId: "doc-1", reason: "doc:complete" }),
      );
      jest.advanceTimersByTime(299);
    });

    expect(onDocsChanged).not.toHaveBeenCalled();

    act(() => {
      jest.advanceTimersByTime(1);
    });

    expect(onDocsChanged).toHaveBeenCalledWith({
      documentId: "doc-1",
      reason: "doc:complete",
    });

    unmount();
    expect(MockEventSource.instances[0]?.closed).toBe(true);
  });

  it("suppresses duplicate docs-changed payloads while allowing distinct payloads", async () => {
    const onDocsChanged = jest.fn();
    renderHook(() =>
      useEformsignDocumentEvents({ enabled: true, onDocsChanged }),
    );
    await flushConnection();

    act(() => {
      MockEventSource.instances[0]?.dispatch(
        "docs-changed",
        JSON.stringify({ documentId: "doc-1", reason: "doc:complete" }),
      );
      jest.advanceTimersByTime(300);
    });

    expect(onDocsChanged).toHaveBeenCalledTimes(1);

    act(() => {
      MockEventSource.instances[0]?.dispatch(
        "docs-changed",
        JSON.stringify({ documentId: "doc-1", reason: "doc:complete" }),
      );
      jest.advanceTimersByTime(300);
    });

    expect(onDocsChanged).toHaveBeenCalledTimes(1);

    act(() => {
      MockEventSource.instances[0]?.dispatch(
        "docs-changed",
        JSON.stringify({ documentId: "doc-1", reason: "doc:archived" }),
      );
      jest.advanceTimersByTime(300);
    });

    expect(onDocsChanged).toHaveBeenCalledTimes(2);
    expect(onDocsChanged).toHaveBeenLastCalledWith({
      documentId: "doc-1",
      reason: "doc:archived",
    });
  });

  it("refreshes for distinct snapshot generations even with identical explicit event details", async () => {
    const onDocsChanged = jest.fn();
    renderHook(() => useEformsignDocumentEvents({ enabled: true, onDocsChanged }));
    await flushConnection();

    const stream = MockEventSource.instances[0];
    const explicit = { branchId: "branch-1", documentId: "doc-1", reason: "mirror:changed" };
    const dispatch = (snapshotGeneration?: number) => {
      stream.dispatch("docs-changed", JSON.stringify({ ...explicit, snapshotGeneration }));
    };

    act(() => {
      dispatch(1);
      jest.advanceTimersByTime(300);
      dispatch(1);
      jest.advanceTimersByTime(300);
      dispatch();
      jest.advanceTimersByTime(300);
    });
    expect(onDocsChanged).toHaveBeenCalledTimes(1);

    act(() => {
      dispatch(2);
      jest.advanceTimersByTime(300);
    });
    expect(onDocsChanged).toHaveBeenCalledTimes(2);
    expect(onDocsChanged).toHaveBeenLastCalledWith({ ...explicit, snapshotGeneration: 2 });

    act(() => {
      dispatch(3);
      jest.advanceTimersByTime(200);
      dispatch();
      jest.advanceTimersByTime(100);
    });
    expect(onDocsChanged).toHaveBeenCalledTimes(3);
    expect(onDocsChanged).toHaveBeenLastCalledWith(explicit);
  });

  it("closes while hidden and refreshes once the visible stream opens", async () => {
    const onDocsChanged = jest.fn();
    renderHook(() =>
      useEformsignDocumentEvents({ enabled: true, onDocsChanged }),
    );
    await flushConnection();

    const firstSource = MockEventSource.instances[0];

    act(() => {
      firstSource?.dispatch("open");
      firstSource?.dispatch("docs-changed", JSON.stringify({ documentId: "queued-before-hide" }));
      window.dispatchEvent(new Event("blur"));
      setVisibilityState("hidden");
    });

    expect(firstSource?.closed).toBe(true);

    act(() => {
      setVisibilityState("visible");
    });
    await flushConnection();

    expect(MockEventSource.instances).toHaveLength(2);
    expect(MockEventSource.instances[1]?.closed).toBe(false);

    act(() => {
      firstSource?.dispatch("open");
      firstSource?.dispatch("error");
      firstSource?.dispatch("docs-changed", JSON.stringify({ documentId: "stale" }));
      jest.advanceTimersByTime(300);
    });
    expect(MockEventSource.instances[1]?.closed).toBe(false);
    expect(onDocsChanged).not.toHaveBeenCalled();

    act(() => {
      const stream = MockEventSource.instances[1];
      stream?.dispatch("open");
      stream?.dispatch("docs-changed", JSON.stringify({ documentId: "doc-1" }));
      jest.advanceTimersByTime(300);
      window.dispatchEvent(new Event("focus"));
      stream?.dispatch("docs-changed", JSON.stringify({ documentId: "doc-1" }));
      jest.advanceTimersByTime(300);
    });
    expect(onDocsChanged).toHaveBeenCalledTimes(1);
    expect(onDocsChanged).toHaveBeenCalledWith({ documentId: "doc-1" });
  });

  it("refreshes a fresh contract query after each silent return on the same open stream", async () => {
    const queryClient = new QueryClient();
    const queryKey = eformsignQueryKeys.allDocuments();
    let mirrorStatus = "waiting";
    const readContracts = jest.fn(async () => mirrorStatus);
    queryClient.setQueryData(queryKey, mirrorStatus);

    const { unmount } = renderHook(() => {
      useQuery({ queryKey, queryFn: readContracts, staleTime: 300_000 }, queryClient);
      useEformsignDocumentEvents({
        enabled: true,
        onDocsChanged: () => invalidateContractDocumentQueries(queryClient, [eformsignQueryKeys.documents()]),
      });
    });
    await flushConnection();
    const stream = MockEventSource.instances[0];

    act(() => {
      stream.dispatch("open");
      window.dispatchEvent(new Event("focus"));
      // The popup hides the page without a hidden notification or a window blur.
      setVisibilityState("hidden", false);
      mirrorStatus = "completed";
      jest.advanceTimersByTime(30_000);
    });
    expect(readContracts).not.toHaveBeenCalled();

    await act(async () => {
      setVisibilityState("visible");
      jest.advanceTimersByTime(300);
    });
    expect(readContracts).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(queryKey)).toBe("completed");

    act(() => {
      window.dispatchEvent(new Event("focus"));
      jest.advanceTimersByTime(300);
    });
    expect(readContracts).toHaveBeenCalledTimes(1);

    await act(async () => {
      setVisibilityState("hidden", false);
      mirrorStatus = "archived";
      setVisibilityState("visible");
      window.dispatchEvent(new Event("focus"));
      jest.advanceTimersByTime(300);
    });
    expect(readContracts).toHaveBeenCalledTimes(2);
    expect(queryClient.getQueryData(queryKey)).toBe("archived");
    expect(stream.readyState).toBe(MockEventSource.OPEN);
    expect(mockOpenAuthenticatedEventSource).toHaveBeenCalledTimes(1);

    act(() => jest.advanceTimersByTime(60_000));
    expect(readContracts).toHaveBeenCalledTimes(2);
    unmount();
    queryClient.clear();
  });

  it.each(["focus", "persisted pageshow"])("coalesces a %s return with a document event", async (signal) => {
    const onDocsChanged = jest.fn();
    renderHook(() => useEformsignDocumentEvents({ enabled: true, onDocsChanged }));
    await flushConnection();
    const stream = MockEventSource.instances[0];

    act(() => {
      stream.dispatch("open");
      window.dispatchEvent(new Event("blur"));
      jest.advanceTimersByTime(300);
    });
    expect(onDocsChanged).not.toHaveBeenCalled();

    act(() => {
      if (signal === "focus") {
        window.dispatchEvent(new Event("focus"));
      } else {
        window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      }
      jest.advanceTimersByTime(200);
      stream.dispatch("docs-changed", JSON.stringify({ documentId: "doc-1" }));
      jest.advanceTimersByTime(100);
    });
    expect(onDocsChanged).toHaveBeenCalledTimes(1);
    expect(onDocsChanged).toHaveBeenCalledWith({ documentId: "doc-1" });

    act(() => {
      window.dispatchEvent(new Event("focus"));
      jest.advanceTimersByTime(300);
    });
    expect(onDocsChanged).toHaveBeenCalledTimes(1);
    expect(mockOpenAuthenticatedEventSource).toHaveBeenCalledTimes(1);
  });

  it("ignores initial pageshow, stray window focus, and input focus transitions", async () => {
    const onDocsChanged = jest.fn();
    renderHook(() => useEformsignDocumentEvents({ enabled: true, onDocsChanged }));
    await flushConnection();
    const input = document.createElement("input");
    document.body.append(input);

    act(() => {
      MockEventSource.instances[0].dispatch("open");
      window.dispatchEvent(new PageTransitionEvent("pageshow"));
      window.dispatchEvent(new Event("focus"));
      input.focus();
      input.blur();
      input.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
      window.dispatchEvent(new Event("focus"));
      jest.advanceTimersByTime(300);
    });
    input.remove();
    expect(onDocsChanged).not.toHaveBeenCalled();
    expect(mockOpenAuthenticatedEventSource).toHaveBeenCalledTimes(1);
  });

  it.each(["disable", "unmount"])("cancels pending return catch-up on %s", async (cleanup) => {
    const onDocsChanged = jest.fn();
    const { rerender, unmount } = renderHook(
      (enabled) => useEformsignDocumentEvents({ enabled, onDocsChanged }),
      { initialProps: true },
    );
    await flushConnection();
    const stream = MockEventSource.instances[0];

    act(() => {
      stream.dispatch("open");
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    if (cleanup === "disable") rerender(false);
    else unmount();

    act(() => {
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      jest.advanceTimersByTime(30_000);
    });
    expect(stream.closed).toBe(true);
    expect(onDocsChanged).not.toHaveBeenCalled();
    expect(mockOpenAuthenticatedEventSource).toHaveBeenCalledTimes(1);
  });

  it.each(["foreground", "background"])("catches up after an offline gap with the same open stream in the %s", async (location) => {
    const onDocsChanged = jest.fn();
    renderHook(() => useEformsignDocumentEvents({ enabled: true, onDocsChanged }));
    await flushConnection();
    const stream = MockEventSource.instances[0];

    act(() => {
      stream.dispatch("open");
      jest.advanceTimersByTime(300);
      expect(onDocsChanged).not.toHaveBeenCalled();
      if (location === "foreground") {
        stream.dispatch("docs-changed", JSON.stringify({ documentId: "queued-before-offline" }));
      }
      setOnline(false);
      if (location === "background") setVisibilityState("hidden", false);
      jest.advanceTimersByTime(300);
    });
    expect(onDocsChanged).not.toHaveBeenCalled();

    act(() => {
      setOnline(true);
      if (location === "background") {
        jest.advanceTimersByTime(42_000);
        expect(onDocsChanged).not.toHaveBeenCalled();
        setVisibilityState("visible");
        window.dispatchEvent(new Event("focus"));
      }
      jest.advanceTimersByTime(300);
      expect(onDocsChanged).toHaveBeenCalledTimes(1);
      window.dispatchEvent(new Event("focus"));
      jest.advanceTimersByTime(300);
    });

    expect(stream.readyState).toBe(MockEventSource.OPEN);
    expect(mockOpenAuthenticatedEventSource).toHaveBeenCalledTimes(1);
    expect(onDocsChanged).toHaveBeenCalledTimes(1);
  });

  it("coalesces online and visible recovery with a stream error and reopen", async () => {
    const onDocsChanged = jest.fn();
    renderHook(() => useEformsignDocumentEvents({ enabled: true, onDocsChanged }));
    await flushConnection();
    const firstSource = MockEventSource.instances[0];

    act(() => {
      firstSource.dispatch("open");
      setOnline(false);
      setOnline(true);
      firstSource.dispatch("error");
      setVisibilityState("hidden", false);
      setVisibilityState("visible");
      window.dispatchEvent(new Event("focus"));
      jest.advanceTimersByTime(300);
    });
    await flushConnection();
    expect(onDocsChanged).not.toHaveBeenCalled();
    expect(mockOpenAuthenticatedEventSource).toHaveBeenCalledTimes(2);

    act(() => {
      firstSource.dispatch("docs-changed", JSON.stringify({ documentId: "stale" }));
      MockEventSource.instances[1].dispatch("open");
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      jest.advanceTimersByTime(30_000);
    });
    expect(onDocsChanged).toHaveBeenCalledTimes(1);
    expect(onDocsChanged).toHaveBeenCalledWith({});
    expect(mockOpenAuthenticatedEventSource).toHaveBeenCalledTimes(2);
  });

  it("holds a reconnect while offline until the page is visible and online", async () => {
    const onDocsChanged = jest.fn();
    renderHook(() => useEformsignDocumentEvents({ enabled: true, onDocsChanged }));
    await flushConnection();

    act(() => {
      MockEventSource.instances[0].dispatch("open");
      MockEventSource.instances[0].dispatch("error");
      setOnline(false);
      setVisibilityState("visible");
      jest.advanceTimersByTime(30_000);
      setVisibilityState("hidden", false);
      setOnline(true);
      jest.advanceTimersByTime(30_000);
    });
    expect(mockOpenAuthenticatedEventSource).toHaveBeenCalledTimes(1);
    expect(onDocsChanged).not.toHaveBeenCalled();

    act(() => setVisibilityState("visible"));
    await flushConnection();
    expect(mockOpenAuthenticatedEventSource).toHaveBeenCalledTimes(2);

    act(() => {
      MockEventSource.instances[1].dispatch("open");
      jest.advanceTimersByTime(300);
    });
    expect(onDocsChanged).toHaveBeenCalledTimes(1);
  });

  it("delivers catch-up at the original deadline while document events keep arriving", async () => {
    const onDocsChanged = jest.fn();
    renderHook(() => useEformsignDocumentEvents({ enabled: true, onDocsChanged }));
    await flushConnection();

    act(() => {
      setVisibilityState("hidden");
      setVisibilityState("visible");
    });
    await flushConnection();

    const stream = MockEventSource.instances[1];
    act(() => {
      stream.dispatch("open");
      jest.advanceTimersByTime(100);
      stream.dispatch("docs-changed", JSON.stringify({ documentId: "doc-1" }));
      jest.advanceTimersByTime(100);
      stream.dispatch("docs-changed", JSON.stringify({ documentId: "doc-2" }));
      jest.advanceTimersByTime(99);
    });
    expect(onDocsChanged).not.toHaveBeenCalled();

    act(() => jest.advanceTimersByTime(1));
    expect(onDocsChanged).toHaveBeenCalledTimes(1);
    expect(onDocsChanged).toHaveBeenCalledWith({ documentId: "doc-2" });
  });

  it("delivers catch-up even when its coalesced event would be suppressed as a duplicate", async () => {
    const onDocsChanged = jest.fn();
    const payload = { documentId: "doc-1", reason: "doc:complete" };
    renderHook(() => useEformsignDocumentEvents({ enabled: true, onDocsChanged }));
    await flushConnection();

    act(() => {
      MockEventSource.instances[0].dispatch("open");
      MockEventSource.instances[0].dispatch("docs-changed", JSON.stringify(payload));
      jest.advanceTimersByTime(300);
      setVisibilityState("hidden");
      setVisibilityState("visible");
    });
    await flushConnection();
    expect(onDocsChanged).toHaveBeenCalledTimes(1);

    act(() => {
      MockEventSource.instances[1].dispatch("open");
      MockEventSource.instances[1].dispatch("docs-changed", JSON.stringify(payload));
      jest.advanceTimersByTime(300);
    });
    expect(onDocsChanged).toHaveBeenCalledTimes(2);
    expect(onDocsChanged).toHaveBeenLastCalledWith(payload);
  });

  it("uses controlled backoff and refreshes only once on a successful reopen", async () => {
    const onDocsChanged = jest.fn();
    const { unmount } = renderHook(() =>
      useEformsignDocumentEvents({ enabled: true, onDocsChanged }),
    );
    await flushConnection();

    act(() => {
      MockEventSource.instances[0]?.dispatch("open");
      MockEventSource.instances[0]?.dispatch("error");
      window.dispatchEvent(new Event("blur"));
      window.dispatchEvent(new Event("focus"));
      jest.advanceTimersByTime(29_999);
    });

    expect(MockEventSource.instances[0]?.closed).toBe(true);
    expect(MockEventSource.instances).toHaveLength(1);

    act(() => {
      jest.advanceTimersByTime(1);
    });
    await flushConnection();

    expect(MockEventSource.instances).toHaveLength(2);
    expect(onDocsChanged).not.toHaveBeenCalled();

    act(() => {
      MockEventSource.instances[1]?.dispatch("open");
      jest.advanceTimersByTime(300);
      MockEventSource.instances[1]?.dispatch("open");
      jest.advanceTimersByTime(300);
    });
    expect(onDocsChanged).toHaveBeenCalledTimes(1);
    expect(onDocsChanged).toHaveBeenCalledWith({});

    unmount();
    expect(MockEventSource.instances[1]?.closed).toBe(true);

    act(() => {
      MockEventSource.instances[1]?.dispatch("docs-changed");
      jest.advanceTimersByTime(300);
    });
    expect(onDocsChanged).toHaveBeenCalledTimes(1);
  });

  it.each(["bootstrap", "stream"])("catches up after the first %s attempt fails", async (failure) => {
    if (failure === "bootstrap") {
      mockOpenAuthenticatedEventSource.mockRejectedValueOnce(new Error("offline"));
    }
    const onDocsChanged = jest.fn();
    renderHook(() => useEformsignDocumentEvents({ enabled: true, onDocsChanged }));
    await flushConnection();

    act(() => {
      if (failure === "stream") MockEventSource.instances[0]?.dispatch("error");
      jest.advanceTimersByTime(30_000);
    });
    await flushConnection();
    expect(mockOpenAuthenticatedEventSource).toHaveBeenCalledTimes(2);
    expect(onDocsChanged).not.toHaveBeenCalled();

    act(() => {
      MockEventSource.instances.at(-1)?.dispatch("open");
      jest.advanceTimersByTime(300);
    });

    expect(onDocsChanged).toHaveBeenCalledTimes(1);
    expect(onDocsChanged).toHaveBeenCalledWith({});
  });

  it("restarts on wake while the abandoned bootstrap is still settling", async () => {
    let resolveAbandoned: ((source: EventSource) => void) | undefined;
    mockOpenAuthenticatedEventSource.mockImplementationOnce(() => new Promise((resolve) => {
      resolveAbandoned = resolve;
    }));
    const onDocsChanged = jest.fn();
    renderHook(() => useEformsignDocumentEvents({ enabled: true, onDocsChanged }));

    act(() => {
      setVisibilityState("hidden");
      setVisibilityState("visible");
    });
    await flushConnection();
    expect(mockOpenAuthenticatedEventSource).toHaveBeenCalledTimes(2);

    const abandoned = new MockEventSource("/api/eformsign-docs/events");
    await act(async () => {
      resolveAbandoned?.(abandoned as unknown as EventSource);
    });
    act(() => {
      abandoned.dispatch("open");
      MockEventSource.instances[0]?.dispatch("open");
      jest.advanceTimersByTime(300);
    });
    expect(abandoned.closed).toBe(true);
    expect(MockEventSource.instances[0]?.closed).toBe(false);
    expect(onDocsChanged).toHaveBeenCalledTimes(1);
  });

  it("does not open a stream when EventSource is unavailable", () => {
    globalThis.EventSource = undefined as unknown as typeof EventSource;

    renderHook(() =>
      useEformsignDocumentEvents({ enabled: true, onDocsChanged: jest.fn() }),
    );

    expect(MockEventSource.instances).toHaveLength(0);
  });

  it("waits for authenticated session recovery before opening the stream", async () => {
    let resolveBootstrap: ((source: EventSource) => void) | undefined;
    mockOpenAuthenticatedEventSource.mockImplementation(() => new Promise<EventSource>((resolve) => {
      resolveBootstrap = resolve;
    }));

    renderHook(() =>
      useEformsignDocumentEvents({ enabled: true, onDocsChanged: jest.fn() }),
    );

    expect(mockOpenAuthenticatedEventSource).toHaveBeenCalledWith(
      "/api/eformsign-docs/events",
      expect.objectContaining({
        signal: expect.any(AbortSignal),
      }),
    );
    expect(MockEventSource.instances).toHaveLength(0);

    await act(async () => {
      resolveBootstrap?.(new MockEventSource("/api/eformsign-docs/events") as unknown as EventSource);
      await Promise.resolve();
    });

    expect(MockEventSource.instances).toHaveLength(1);
  });
});
