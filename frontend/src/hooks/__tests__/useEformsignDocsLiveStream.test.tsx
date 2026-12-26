import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider, QueryObserver, useQueries, useQuery } from "@tanstack/react-query";
import { useEformsignDocsLiveStream } from "../useEformsignDocsLiveStream";

const mockRefreshAppAuthSession = jest.fn<Promise<void>, []>();
const mockRedirectToLoginOnce = jest.fn<Promise<void>, []>();
jest.mock("@/lib/api/client", () => ({
  refreshAppAuthSession: () => mockRefreshAppAuthSession(),
  redirectToLoginOnce: () => mockRedirectToLoginOnce(),
}));

// jsdom has no EventSource — provide a controllable fake so we can drive
// open/message/error and inspect how many connections the hook opens.
type SseListener = (event: { type: string; data?: string }) => void;

class MockEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static instances: MockEventSource[] = [];

  readonly url: string;
  readyState: number = MockEventSource.CONNECTING;
  closed = false;
  private readonly listeners = new Map<string, Set<SseListener>>();

  constructor(url: string) {
    this.url = url;
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, cb: SseListener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(cb);
  }

  removeEventListener(type: string, cb: SseListener) {
    this.listeners.get(type)?.delete(cb);
  }

  close() {
    this.closed = true;
    this.readyState = MockEventSource.CLOSED;
  }

  // --- test helpers ---
  emit(type: string, data?: unknown) {
    const event =
      type === "open"
        ? { type }
        : { type, data: typeof data === "string" ? data : JSON.stringify(data ?? {}) };
    this.listeners.get(type)?.forEach((cb) => cb(event as { type: string; data?: string }));
  }

  fireOpen() {
    this.readyState = MockEventSource.OPEN;
    this.emit("open");
  }
}

function setVisibility(state: "visible" | "hidden", notify = true) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
  if (notify) document.dispatchEvent(new Event("visibilitychange"));
}

const ENDPOINT = "/api/eformsign-docs/events";
const WAKE_EVENTS = ["pageshow", "focus", "online"] as const;
const QUERY_KEYS = [
  ["eformsign-documents", "list", "qa-branch"],
  ["eformsign-client-names", "qa-branch"],
  ["eformsign-status-counts", "qa-branch"],
] as const;
const QUERY_OPTIONS = {
  staleTime: 600_000,
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
} as const;

function dispatchWakeEvents() {
  for (const event of WAKE_EVENTS) window.dispatchEvent(new Event(event));
}

// A reconnect goes through fetch + a session refresh before it constructs the
// EventSource; let those promise chains settle (timers stay fake).
const flush = () =>
  act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });

// Advance the fake clock, then let any reconnect probe it kicked off settle.
const advance = async (ms: number) => {
  act(() => {
    jest.advanceTimersByTime(ms);
  });
  await flush();
};

const unauthorizedRefresh = () => Object.assign(new Error("401"), { response: { status: 401 } });

function controlledRead() {
  let resolveRead!: (value: string) => void;
  let rejectRead!: (error: Error) => void;
  const pendingRead = new Promise<string>((resolve, reject) => {
    resolveRead = resolve;
    rejectRead = reject;
  });
  const onAbort = jest.fn();
  const queryFn = jest.fn<Promise<string>, [{ signal: AbortSignal }]>()
    .mockImplementationOnce(({ signal }) => {
      signal.addEventListener("abort", onAbort);
      return pendingRead;
    })
    .mockResolvedValue("current");
  return { queryFn, onAbort, resolveRead, rejectRead };
}

describe("useEformsignDocsLiveStream", () => {
  let queryClient: QueryClient;
  let invalidateSpy: jest.SpyInstance;
  let fetchMock: jest.Mock;

  // Probe results in order; once exhausted every probe answers 200.
  const probeResults = (...statuses: number[]) => {
    for (const status of statuses) fetchMock.mockResolvedValueOnce({ status });
  };

  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );

  const mountStream = (enabled = true) =>
    renderHook(() => useEformsignDocsLiveStream(enabled), { wrapper });

  beforeEach(() => {
    jest.useFakeTimers();
    MockEventSource.instances = [];
    (global as unknown as { EventSource: unknown }).EventSource = MockEventSource;
    fetchMock = jest.fn().mockResolvedValue({ status: 200 });
    (global as unknown as { fetch: unknown }).fetch = fetchMock;
    mockRefreshAppAuthSession.mockReset().mockResolvedValue(undefined);
    mockRedirectToLoginOnce.mockReset().mockResolvedValue(undefined);
    queryClient = new QueryClient();
    invalidateSpy = jest
      .spyOn(queryClient, "invalidateQueries")
      .mockResolvedValue(undefined as never);
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    delete (global as unknown as { EventSource?: unknown }).EventSource;
    delete (global as unknown as { fetch?: unknown }).fetch;
    // Reset the visibility getter WITHOUT dispatching — dispatching here would
    // run a still-mounted hook's handler after EventSource has been removed.
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
  });

  test("opens a single EventSource to the events endpoint when enabled", () => {
    mountStream(true);
    expect(MockEventSource.instances).toHaveLength(1);
    expect(MockEventSource.instances[0].url).toBe(ENDPOINT);
  });

  test("does not connect when disabled", () => {
    mountStream(false);
    expect(MockEventSource.instances).toHaveLength(0);
  });

  test("invalidates document + client-name caches on docs-changed", () => {
    mountStream();
    act(() => {
      MockEventSource.instances[0].fireOpen();
      MockEventSource.instances[0].emit("docs-changed", { documentId: "doc-1" });
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["eformsign-documents"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["eformsign-client-names"] });
  });

  test("reconnects once after an error; old source closed, exactly one new source", async () => {
    mountStream();
    const first = MockEventSource.instances[0];
    act(() => first.fireOpen());

    act(() => {
      first.emit("error");
      first.emit("error"); // rapid second error must NOT spawn a second reconnect
    });
    expect(MockEventSource.instances).toHaveLength(1); // reconnect is delayed

    await advance(3000);
    expect(MockEventSource.instances).toHaveLength(2);
    expect(first.closed).toBe(true);
  });

  test("reconnects when no heartbeat/data arrives within the timeout", async () => {
    mountStream();
    const first = MockEventSource.instances[0];
    act(() => first.fireOpen());

    await advance(70_000); // heartbeat watchdog fires
    await advance(1); // run the immediate reconnect
    expect(MockEventSource.instances).toHaveLength(2);
    expect(first.closed).toBe(true);
  });

  test("ping resets the heartbeat watchdog (no reconnect while pings flow)", () => {
    mountStream();
    const first = MockEventSource.instances[0];
    act(() => first.fireOpen());

    act(() => {
      jest.advanceTimersByTime(60_000);
      first.emit("ping", { at: 1 });
      jest.advanceTimersByTime(60_000); // 60s since the ping → still under timeout
    });
    expect(MockEventSource.instances).toHaveLength(1);
    expect(first.closed).toBe(false);
  });

  test("reconnects immediately when tab becomes visible and stream is not open", async () => {
    mountStream();
    // first instance is never opened → readyState stays CONNECTING
    act(() => setVisibility("visible"));
    await advance(1);
    expect(MockEventSource.instances).toHaveLength(2);
  });

  test("does not reconnect on visibility when the stream is already open", () => {
    mountStream();
    const first = MockEventSource.instances[0];
    act(() => first.fireOpen());
    act(() => {
      setVisibility("visible");
      jest.advanceTimersByTime(5000);
    });
    expect(MockEventSource.instances).toHaveLength(1);
  });

  test("catch-up invalidate fires only on reopen, not the initial open", async () => {
    mountStream();
    const first = MockEventSource.instances[0];
    act(() => first.fireOpen());
    expect(invalidateSpy).not.toHaveBeenCalled(); // initial open: no catch-up

    act(() => first.emit("error"));
    await advance(3000);
    const second = MockEventSource.instances[1];
    act(() => second.fireOpen());

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["eformsign-documents"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["eformsign-client-names"] });
  });

  test("cleans up on unmount: closes source and never reconnects afterwards", () => {
    const { unmount } = mountStream();
    const first = MockEventSource.instances[0];
    act(() => first.fireOpen());

    act(() => unmount());
    expect(first.closed).toBe(true);

    act(() => {
      first.emit("error");
      jest.advanceTimersByTime(100_000);
    });
    expect(MockEventSource.instances).toHaveLength(1);
  });

  test.each(["visible", "hidden"] as const)("coalesces docs-changed hints during cold reads in a %s tab", async (visibility) => {
    invalidateSpy.mockRestore();
    act(() => setVisibility(visibility));
    const reads = QUERY_KEYS.map(() => controlledRead());
    renderHook(() => useQueries({
      queries: QUERY_KEYS.map((queryKey, index) => ({ ...QUERY_OPTIONS, queryKey, queryFn: reads[index].queryFn })),
    }), { wrapper });
    mountStream();
    const source = MockEventSource.instances[0];
    act(() => source.fireOpen());
    const snapshot = () => ({
      reads: reads.map(({ queryFn }) => queryFn.mock.calls.length),
      aborts: reads.map(({ onAbort }) => onAbort.mock.calls.length),
      data: QUERY_KEYS.map((queryKey) => queryClient.getQueryData(queryKey)),
    });
    const pending = { reads: [1, 1, 1], aborts: [0, 0, 0], data: [undefined, undefined, undefined] };
    expect(snapshot()).toEqual(pending);
    for (let hint = 0; hint < 3; hint += 1) {
      act(() => source.emit("docs-changed"));
      await flush();
      expect(snapshot()).toEqual(pending);
      expect(QUERY_KEYS.map((queryKey) => queryClient.getQueryState(queryKey)?.isInvalidated)).toEqual([true, true, true]);
    }

    for (const { resolveRead } of reads) resolveRead("old");
    await flush();
    const afterSettle = snapshot();
    act(() => setVisibility("visible"));
    await advance(1);
    const settled = { reads: [2, 2, 2], aborts: [0, 0, 0], data: ["current", "current", "current"] };
    expect({ afterSettle, afterWake: snapshot() }).toEqual({ afterSettle: settled, afterWake: settled });
    expect(MockEventSource.instances).toEqual([source]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test.each(["inactive", "rejected"] as const)("does not repeat a cold read after docs-changed when it becomes %s", async (outcome) => {
    invalidateSpy.mockRestore();
    const queryKey = QUERY_KEYS[0];
    const { queryFn, onAbort, resolveRead, rejectRead } = controlledRead();
    const { rerender } = renderHook(({ enabled }) => useQuery({ ...QUERY_OPTIONS, queryKey, queryFn, enabled }), {
      wrapper,
      initialProps: { enabled: true },
    });
    mountStream();
    const source = MockEventSource.instances[0];
    act(() => {
      source.fireOpen();
      source.emit("docs-changed");
    });
    expect(queryClient.getQueryState(queryKey)).toMatchObject({ fetchStatus: "fetching", isInvalidated: true });
    expect(queryFn).toHaveBeenCalledTimes(1);

    const error = new Error("Synthetic cold read failure");
    if (outcome === "inactive") {
      rerender({ enabled: false });
      expect(queryClient.getQueryCache().find({ queryKey })?.isActive()).toBe(false);
      resolveRead("old");
    } else {
      rejectRead(error);
    }
    await flush();
    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(onAbort).not.toHaveBeenCalled();
    expect(queryClient.getQueryState(queryKey)).toMatchObject({
      data: outcome === "inactive" ? "old" : undefined,
      error: outcome === "rejected" ? error : null,
      fetchStatus: "idle",
    });
  });

  describe("hidden tab reconnect", () => {
    test("keeps the initial connect and healthy live updates running in a hidden tab", async () => {
      act(() => setVisibility("hidden"));
      mountStream();
      const first = MockEventSource.instances[0];
      act(() => first.fireOpen());
      await advance(30_000);
      act(() => first.emit("ping"));
      await advance(30_000);
      act(() => first.emit("docs-changed", { ignored: true }));
      await advance(60_000);

      expect(first.closed).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(invalidateSpy.mock.calls).toEqual(
        QUERY_KEYS.map(([family]) => [{ queryKey: [family] }]),
      );
    });

    test("three 50s proxy expiries plus 3s retry windows spend no hidden requests and refresh all three fresh queries on wake", async () => {
      invalidateSpy.mockRestore();
      const initial = [["old-doc"], { client: "old-name" }, { completed: 1 }];
      const current = [["new-doc"], { client: "new-name" }, { completed: 2 }];
      let serverValues = initial;
      const reads = QUERY_KEYS.map((queryKey, index) => {
        queryClient.setQueryData(queryKey, initial[index]);
        return jest.fn(async () => serverValues[index]);
      });
      renderHook(() => useQueries({
        queries: QUERY_KEYS.map((queryKey, index) => ({ ...QUERY_OPTIONS, queryKey, queryFn: reads[index] })),
      }), { wrapper });
      mountStream();
      const first = MockEventSource.instances[0];
      act(() => first.fireOpen());
      const count = () => ({
        reconnects: MockEventSource.instances.length - 1,
        probes: fetchMock.mock.calls.length,
        sessionRefreshes: mockRefreshAppAuthSession.mock.calls.length,
        queryReads: reads.map((read) => read.mock.calls.length),
      });
      expect(count()).toEqual({ reconnects: 0, probes: 0, sessionRefreshes: 0, queryReads: [0, 0, 0] });

      act(() => setVisibility("hidden"));
      const hiddenCycles = [];
      for (let cycle = 0; cycle < 3; cycle += 1) {
        await advance(50_000);
        const last = MockEventSource.instances[MockEventSource.instances.length - 1];
        if (!last.closed) act(() => last.emit("error"));
        await advance(3_000);
        const next = MockEventSource.instances[MockEventSource.instances.length - 1];
        if (next !== last) act(() => next.fireOpen());
        await flush();
        hiddenCycles.push(count());
      }
      expect(first.closed).toBe(true);
      serverValues = current;
      const beforeWake = count();
      act(() => {
        setVisibility("visible");
        dispatchWakeEvents();
      });
      await advance(1);
      const afterWake = count();
      const resumed = MockEventSource.instances[MockEventSource.instances.length - 1];
      act(() => dispatchWakeEvents()); // CONNECTING (or already OPEN on the original hook)
      await advance(1);
      const afterDuplicateWake = count();
      if (resumed !== first && resumed.readyState === MockEventSource.CONNECTING) act(() => resumed.fireOpen());
      await flush();
      act(() => dispatchWakeEvents());
      await advance(1);
      const afterOpen = count();
      const cachedValues = QUERY_KEYS.map((key) => queryClient.getQueryData(key));
      expect({ hiddenCycles, beforeWake, afterWake, afterDuplicateWake, afterOpen, cachedValues }).toEqual({
        hiddenCycles: Array.from({ length: 3 }, () => ({
          reconnects: 0, probes: 0, sessionRefreshes: 0, queryReads: [0, 0, 0],
        })),
        beforeWake: { reconnects: 0, probes: 0, sessionRefreshes: 0, queryReads: [0, 0, 0] },
        afterWake: { reconnects: 1, probes: 1, sessionRefreshes: 0, queryReads: [0, 0, 0] },
        afterDuplicateWake: { reconnects: 1, probes: 1, sessionRefreshes: 0, queryReads: [0, 0, 0] },
        afterOpen: { reconnects: 1, probes: 1, sessionRefreshes: 0, queryReads: [1, 1, 1] },
        cachedValues: current,
      });
    });

    test.each(WAKE_EVENTS)("%s wakes an expired hidden backoff if visibilitychange was missed", async (wakeEvent) => {
      mountStream();
      const first = MockEventSource.instances[0];
      act(() => {
        dispatchWakeEvents(); // Initial source is still connecting.
        first.fireOpen();
        first.emit("error");
        dispatchWakeEvents(); // Visible retry still owes its 3s backoff.
      });
      await advance(2_999);
      expect(fetchMock).not.toHaveBeenCalled();
      act(() => {
        setVisibility("hidden");
        dispatchWakeEvents();
      });
      await advance(1);
      expect(first.closed).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
      act(() => {
        setVisibility("visible", false);
        window.dispatchEvent(new Event(wakeEvent));
      });
      await advance(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(MockEventSource.instances).toHaveLength(2);
    });

    test("defers a missed heartbeat while hidden and ignores callbacks from the closed source", async () => {
      mountStream();
      const first = MockEventSource.instances[0];
      act(() => {
        first.fireOpen();
        setVisibility("hidden");
      });
      await advance(69_999);
      expect(first.closed).toBe(false);
      await advance(1);
      expect(first.closed).toBe(true);
      act(() => {
        first.emit("open");
        first.emit("ping");
        first.emit("docs-changed");
        first.emit("error");
      });
      await advance(100_000);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(invalidateSpy).not.toHaveBeenCalled();
      act(() => setVisibility("visible"));
      await advance(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      act(() => MockEventSource.instances[1].fireOpen());
      expect(invalidateSpy).toHaveBeenCalledTimes(3);
    });

    test("preserves a running probe across visibility changes and catches up after a drop before open", async () => {
      let resolveProbe!: (value: { status: number }) => void;
      fetchMock.mockReturnValueOnce(new Promise((resolve) => { resolveProbe = resolve; }));
      mountStream();
      const first = MockEventSource.instances[0];
      act(() => {
        first.fireOpen();
        first.emit("error");
      });
      await advance(3_000);
      const signal = fetchMock.mock.calls[0][1].signal as AbortSignal;
      act(() => {
        setVisibility("hidden");
        setVisibility("visible");
        dispatchWakeEvents();
        setVisibility("hidden");
      });
      await advance(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(signal.aborted).toBe(false);

      resolveProbe({ status: 200 });
      await flush();
      const second = MockEventSource.instances[1];
      expect(second.closed).toBe(false);
      expect(invalidateSpy).not.toHaveBeenCalled();
      act(() => second.emit("error"));
      await advance(6_000); // The failed source never opened, so backoff has doubled.
      expect(second.closed).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      act(() => setVisibility("visible"));
      await advance(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(MockEventSource.instances).toHaveLength(3);
      act(() => second.emit("open"));
      expect(invalidateSpy).not.toHaveBeenCalled();
      act(() => MockEventSource.instances[2].fireOpen());
      expect(invalidateSpy).toHaveBeenCalledTimes(3);
    });

    test("a terminal probe still redirects once if the tab hides while it is running", async () => {
      let resolveProbe!: (value: { status: number }) => void;
      fetchMock.mockReturnValueOnce(new Promise((resolve) => { resolveProbe = resolve; }));
      mockRefreshAppAuthSession.mockRejectedValue(unauthorizedRefresh());
      mountStream();
      const first = MockEventSource.instances[0];
      act(() => {
        first.fireOpen();
        setVisibility("hidden");
        first.emit("error");
      });
      act(() => setVisibility("visible"));
      await advance(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      act(() => setVisibility("hidden"));
      resolveProbe({ status: 401 });
      await flush();
      expect(mockRedirectToLoginOnce).toHaveBeenCalledTimes(1);
      act(() => {
        setVisibility("visible");
        dispatchWakeEvents();
      });
      await advance(120_000);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(MockEventSource.instances).toHaveLength(1);
      expect(mockRedirectToLoginOnce).toHaveBeenCalledTimes(1);
    });

    test("unmounting a deferred reconnect leaves all wake events inert", async () => {
      const { unmount } = mountStream();
      const first = MockEventSource.instances[0];
      act(() => {
        first.fireOpen();
        setVisibility("hidden");
        first.emit("error");
      });
      unmount();
      act(() => {
        setVisibility("visible");
        dispatchWakeEvents();
        first.emit("open");
      });
      await advance(120_000);
      expect(first.closed).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(invalidateSpy).not.toHaveBeenCalled();
    });

    test.each([
      { scenario: "deferred", hidden: true, dispose: false, finalValue: "current", readCount: 2 },
      { scenario: "disposed", hidden: true, dispose: true, finalValue: "old", readCount: 1 },
      { scenario: "visible-only", hidden: false, dispose: false, finalValue: "current", readCount: 2 },
      { scenario: "deferred with cached data", hidden: true, dispose: false, finalValue: "current", readCount: 2, cached: "seed" },
      { scenario: "visible-only with cached data", hidden: false, dispose: false, finalValue: "current", readCount: 2, cached: "seed" },
    ])("handles an already pending read after a $scenario reconnect", async ({ hidden, dispose, finalValue, readCount, cached }) => {
      invalidateSpy.mockRestore();
      const queryKey = QUERY_KEYS[0];
      if (cached) queryClient.setQueryData(queryKey, cached);
      const { queryFn, onAbort, resolveRead } = controlledRead();
      renderHook(() => useQuery({ ...QUERY_OPTIONS, queryKey, queryFn, refetchOnMount: "always" }), { wrapper });
      const { unmount } = mountStream();
      const first = MockEventSource.instances[0];
      act(() => {
        first.fireOpen();
        if (hidden) setVisibility("hidden");
        first.emit("error");
      });
      if (hidden) {
        await advance(2_000);
        act(() => setVisibility("visible"));
      }
      await advance(hidden ? 1 : 3_000);
      act(() => MockEventSource.instances[1].fireOpen());
      const immediateReplacement = !hidden && cached !== undefined;
      const expectedAborts = immediateReplacement ? 1 : 0;
      expect({ reads: queryFn.mock.calls.length, aborts: onAbort.mock.calls.length }).toEqual({
        reads: immediateReplacement ? 2 : 1, aborts: expectedAborts,
      });
      expect(queryClient.getQueryState(queryKey)).toMatchObject({
        data: cached, fetchStatus: "fetching", isInvalidated: true,
      });

      if (dispose) unmount(); // Query observer remains mounted and owns the request.
      resolveRead("old");
      await flush();
      expect(onAbort).toHaveBeenCalledTimes(expectedAborts);
      expect({
        reads: queryFn.mock.calls.length,
        data: queryClient.getQueryData(queryKey),
        invalidated: queryClient.getQueryState(queryKey)?.isInvalidated,
      }).toEqual({ reads: readCount, data: finalValue, invalidated: false });
    });

    describe("settling an active read during deferred catch-up", () => {
      const queryKey = QUERY_KEYS[0];
      let unsubscribeRead: (() => void) | undefined;

      afterEach(() => {
        unsubscribeRead?.();
        unsubscribeRead = undefined;
      });

      async function reopenWithPendingRead() {
        invalidateSpy.mockRestore();
        queryClient.setQueryData(queryKey, "stale", { updatedAt: Date.now() - QUERY_OPTIONS.staleTime });
        const read = controlledRead();
        const { queryFn, onAbort } = read;
        mountStream();
        // Keep the query active without a React render rebuilding the cleared cache.
        const observer = new QueryObserver(queryClient, { ...QUERY_OPTIONS, queryKey, queryFn });
        unsubscribeRead = observer.subscribe(() => undefined);
        const first = MockEventSource.instances[0];
        act(() => {
          first.fireOpen();
          setVisibility("hidden");
          first.emit("error");
        });
        expect(fetchMock).not.toHaveBeenCalled();
        act(() => setVisibility("visible"));
        await advance(1);
        expect(MockEventSource.instances).toHaveLength(2);
        act(() => MockEventSource.instances[1].fireOpen());
        expect(queryFn).toHaveBeenCalledTimes(1);
        expect(onAbort).not.toHaveBeenCalled();
        expect(queryClient.getQueryCache().find({ queryKey })?.isActive()).toBe(true);
        expect(queryClient.getQueryState(queryKey)).toMatchObject({
          data: "stale", error: null, fetchStatus: "fetching", isInvalidated: true,
        });
        return read;
      }

      function readState(queryFn: jest.Mock) {
        const state = queryClient.getQueryState(queryKey);
        return {
          reads: queryFn.mock.calls.length,
          data: state?.data,
          error: state?.error,
          fetchStatus: state?.fetchStatus,
          invalidated: state?.isInvalidated,
        };
      }

      test("preserves cached data when the active read is deliberately cancelled", async () => {
        const { queryFn, onAbort, resolveRead } = await reopenWithPendingRead();
        await act(() => queryClient.cancelQueries({ queryKey, exact: true }));
        resolveRead("late");
        await advance(1);

        expect(onAbort).toHaveBeenCalledTimes(1);
        expect(queryClient.getQueryCache().find({ queryKey })?.isActive()).toBe(true);
        expect(readState(queryFn)).toEqual({
          reads: 1, data: "stale", error: null, fetchStatus: "idle", invalidated: false,
        });
      });

      test.each([
        ["a terminal error", new Error("Synthetic read failure")],
        ["a simulated 401", Object.assign(new Error("Synthetic read 401"), { response: { status: 401 } })],
      ] as const)("preserves %s with retry disabled", async (_scenario, error) => {
        const { queryFn, onAbort, rejectRead } = await reopenWithPendingRead();
        rejectRead(error);
        await advance(1);

        expect(onAbort).not.toHaveBeenCalled();
        expect(readState(queryFn)).toEqual({
          reads: 1, data: "stale", error, fetchStatus: "idle", invalidated: true,
        });
        expect(queryClient.getQueryState(queryKey)?.error).toBe(error);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(mockRefreshAppAuthSession).not.toHaveBeenCalled();
        expect(mockRedirectToLoginOnce).not.toHaveBeenCalled();
      });

      test("leaves catch-up to a newer read that replaces the pending read", async () => {
        const { queryFn, onAbort, resolveRead } = await reopenWithPendingRead();
        await act(() => queryClient.refetchQueries({ queryKey, exact: true }));
        resolveRead("late");
        await advance(1);

        expect(onAbort).toHaveBeenCalledTimes(1);
        expect(readState(queryFn)).toEqual({
          reads: 2, data: "current", error: null, fetchStatus: "idle", invalidated: false,
        });
      });

      test("does not recreate the query after cancel and clear", async () => {
        const { queryFn, onAbort, resolveRead } = await reopenWithPendingRead();
        await act(async () => {
          const cancellation = queryClient.cancelQueries({ queryKey, exact: true });
          queryClient.clear();
          await cancellation;
        });
        resolveRead("late");
        await advance(1);

        expect(onAbort).toHaveBeenCalledTimes(1);
        expect(queryFn).toHaveBeenCalledTimes(1);
        expect(queryClient.getQueryState(queryKey)).toBeUndefined();
      });
    });
  });

  describe("authenticated reconnect", () => {
    const errorAndReconnect = async (from: MockEventSource, delayMs = 3000) => {
      act(() => from.emit("error"));
      await advance(delayMs);
      return MockEventSource.instances[MockEventSource.instances.length - 1];
    };

    test("the first connect is direct; a reconnect probes /api/auth/me and refreshes nothing while valid", async () => {
      mountStream();
      const first = MockEventSource.instances[0];
      act(() => first.fireOpen());
      expect(fetchMock).not.toHaveBeenCalled();

      await errorAndReconnect(first);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toBe("/api/auth/me");
      expect(mockRefreshAppAuthSession).not.toHaveBeenCalled();
      expect(MockEventSource.instances).toHaveLength(2);
      expect(MockEventSource.instances[1].url).toBe(ENDPOINT);
    });

    test("an expired access token (probe 401) triggers exactly one refresh, then the stream reopens", async () => {
      probeResults(401, 200);
      mountStream();
      const first = MockEventSource.instances[0];
      act(() => first.fireOpen());

      const second = await errorAndReconnect(first);

      expect(mockRefreshAppAuthSession).toHaveBeenCalledTimes(1);
      expect(MockEventSource.instances).toHaveLength(2);
      expect(second.closed).toBe(false);
      expect(mockRedirectToLoginOnce).not.toHaveBeenCalled();
    });

    test("a refresh that waits out AUTH_REFRESH_REPLAY_CONCURRENT still reopens the stream", async () => {
      probeResults(401, 200);
      mockRefreshAppAuthSession.mockImplementation(
        () => new Promise<void>((resolve) => setTimeout(resolve, 1000)),
      );
      mountStream();
      const first = MockEventSource.instances[0];
      act(() => first.fireOpen());

      act(() => first.emit("error"));
      await advance(3000);
      expect(MockEventSource.instances).toHaveLength(1);

      await advance(1000);
      expect(MockEventSource.instances).toHaveLength(2);
      expect(mockRefreshAppAuthSession).toHaveBeenCalledTimes(1);
    });

    test("an error whose probe is already 200 reconnects without a refresh", async () => {
      mountStream();
      const first = MockEventSource.instances[0];
      act(() => first.fireOpen());

      await errorAndReconnect(first);

      expect(mockRefreshAppAuthSession).not.toHaveBeenCalled();
      expect(MockEventSource.instances).toHaveLength(2);
    });

    test("a refresh rejected with 401 stops reconnecting and sends the user to login once", async () => {
      probeResults(401);
      mockRefreshAppAuthSession.mockRejectedValue(unauthorizedRefresh());
      mountStream();
      const first = MockEventSource.instances[0];
      act(() => first.fireOpen());

      await errorAndReconnect(first);
      expect(mockRedirectToLoginOnce).toHaveBeenCalledTimes(1);

      await advance(300_000);
      act(() => setVisibility("visible"));
      await advance(300_000);

      expect(MockEventSource.instances).toHaveLength(1);
      expect(mockRefreshAppAuthSession).toHaveBeenCalledTimes(1);
      expect(mockRedirectToLoginOnce).toHaveBeenCalledTimes(1);
    });

    test("transient failures back off 3,6,12,24,48,60,60 s and only an open resets it to 3 s", async () => {
      fetchMock.mockRejectedValue(new TypeError("network down"));
      mountStream();
      const first = MockEventSource.instances[0];
      act(() => first.fireOpen());
      act(() => first.emit("error"));

      for (const delay of [3000, 6000, 12_000, 24_000, 48_000, 60_000, 60_000]) {
        const before = fetchMock.mock.calls.length;
        await advance(delay - 1);
        expect(fetchMock.mock.calls.length).toBe(before);
        await advance(1);
        expect(fetchMock.mock.calls.length).toBe(before + 1);
      }
      expect(MockEventSource.instances).toHaveLength(1);

      fetchMock.mockResolvedValue({ status: 200 });
      await advance(60_000);
      const reopened = MockEventSource.instances[1];
      expect(reopened).toBeDefined();

      act(() => reopened.fireOpen());
      act(() => reopened.emit("error"));
      const before = fetchMock.mock.calls.length;
      await advance(2999);
      expect(fetchMock.mock.calls.length).toBe(before);
      await advance(1);
      expect(fetchMock.mock.calls.length).toBe(before + 1); // back to 3 s
    });

    test("a probe still in flight when the hook unmounts never constructs an EventSource", async () => {
      let resolveProbe: (value: { status: number }) => void = () => undefined;
      const { unmount } = mountStream();
      const first = MockEventSource.instances[0];
      act(() => first.fireOpen());
      fetchMock.mockReturnValueOnce(new Promise((resolve) => (resolveProbe = resolve)));

      act(() => first.emit("error"));
      await advance(3000);
      const signal = fetchMock.mock.calls[0][1].signal as AbortSignal;

      unmount();
      expect(signal.aborted).toBe(true);
      resolveProbe({ status: 200 });
      await flush();
      await advance(120_000);

      expect(MockEventSource.instances).toHaveLength(1);
    });

    test("a change made while disconnected is reflected: the reopen invalidates the document caches", async () => {
      probeResults(401, 200);
      mountStream();
      const first = MockEventSource.instances[0];
      act(() => first.fireOpen());

      const second = await errorAndReconnect(first);
      expect(invalidateSpy).not.toHaveBeenCalled();
      act(() => second.fireOpen());

      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["eformsign-documents"] });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["eformsign-client-names"] });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["eformsign-status-counts"] });
    });
  });
});
