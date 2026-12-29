import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { clientKeys } from "@/features/clients/hooks/keys";
import { openAuthenticatedEventSource } from "@/lib/api/authenticated-fetch";
import { allEntityQueryRoots, queryRootsForKinds } from "@/lib/realtime/entity-query-keys";

import { useRealtimeInvalidation } from "../useRealtimeInvalidation";

jest.mock("@/lib/api/authenticated-fetch", () => ({
  openAuthenticatedEventSource: jest.fn(),
}));

const mockOpenAuthenticatedEventSource = jest.mocked(openAuthenticatedEventSource);

type EventSourceListener = (event: Event) => void;

class MockEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static instances: MockEventSource[] = [];

  readonly url: string | URL;
  readyState: number = MockEventSource.CONNECTING;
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

  dispatch(type: string, data?: string, lastEventId?: string) {
    if (type === "open") this.readyState = MockEventSource.OPEN;
    const event = data === undefined
      ? new Event(type)
      : new MessageEvent(type, { data, ...(lastEventId === undefined ? {} : { lastEventId }) });
    this.listeners.get(type)?.forEach((listener) => listener(event));
  }

  close() {
    this.closed = true;
    this.readyState = MockEventSource.CLOSED;
  }
}

const IDENTITY = "user-1:branch-1";

function setVisibilityState(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
  document.dispatchEvent(new Event("visibilitychange"));
}

async function flushConnection() {
  await act(async () => {
    await Promise.resolve();
  });
}

function invalidatedRoots(spy: jest.SpyInstance): string[] {
  return spy.mock.calls.map(([filters]) => JSON.stringify((filters as { queryKey: unknown }).queryKey));
}

describe("useRealtimeInvalidation", () => {
  const originalEventSource = globalThis.EventSource;
  let queryClient: QueryClient;
  let invalidateSpy: jest.SpyInstance;

  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );

  const latest = () => MockEventSource.instances[MockEventSource.instances.length - 1];

  beforeEach(() => {
    jest.useFakeTimers();
    MockEventSource.instances = [];
    globalThis.EventSource = MockEventSource as unknown as typeof EventSource;
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    mockOpenAuthenticatedEventSource.mockReset();
    mockOpenAuthenticatedEventSource.mockImplementation(
      async (url) => new MockEventSource(url) as unknown as EventSource,
    );
    queryClient = new QueryClient();
    invalidateSpy = jest.spyOn(queryClient, "invalidateQueries");
  });

  afterEach(() => {
    jest.useRealTimers();
    globalThis.EventSource = originalEventSource;
  });

  it("opens the same-origin stream through the authenticated opener", async () => {
    renderHook(() => useRealtimeInvalidation(IDENTITY), { wrapper });
    await flushConnection();

    expect(mockOpenAuthenticatedEventSource).toHaveBeenCalledWith(
      "/api/realtime/events",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(MockEventSource.instances).toHaveLength(1);
  });

  it("does not connect without an identity (logged out)", async () => {
    renderHook(() => useRealtimeInvalidation(null), { wrapper });
    await flushConnection();

    expect(mockOpenAuthenticatedEventSource).not.toHaveBeenCalled();
  });

  it("invalidates the missing-clients query on service-record events without invalidating client lists", async () => {
    // Use the real cache matcher, so a wrong or overly broad root is observable.
    invalidateSpy.mockRestore();
    invalidateSpy = jest.spyOn(queryClient, "invalidateQueries");
    const missingKey = clientKeys.serviceRecordMissing();
    const listKey = clientKeys.list({ page: 1 });
    queryClient.setQueryData(missingKey, { count: 1, items: [] });
    queryClient.setQueryData(listKey, { data: [] });

    renderHook(() => useRealtimeInvalidation(IDENTITY), { wrapper });
    await flushConnection();
    act(() => {
      latest().dispatch("open");
      latest().dispatch("entity-changed", JSON.stringify({ entities: ["service-record"] }));
    });

    expect(queryClient.getQueryState(missingKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(false);
  });

  it("invalidates the roots of the changed kinds now and again after 1500 ms", async () => {
    renderHook(() => useRealtimeInvalidation(IDENTITY), { wrapper });
    await flushConnection();

    act(() => {
      latest().dispatch("open");
      latest().dispatch("entity-changed", JSON.stringify({ entities: ["employee"] }));
    });

    expect(invalidatedRoots(invalidateSpy)).toEqual([JSON.stringify(["employees"])]);

    act(() => {
      jest.advanceTimersByTime(1499);
    });
    expect(invalidateSpy).toHaveBeenCalledTimes(1);

    act(() => {
      jest.advanceTimersByTime(1);
    });
    expect(invalidatedRoots(invalidateSpy)).toEqual([
      JSON.stringify(["employees"]),
      JSON.stringify(["employees"]),
    ]);

    act(() => {
      jest.advanceTimersByTime(10_000);
    });
    expect(invalidateSpy).toHaveBeenCalledTimes(2);
  });

  it("coalesces a burst into one follow-up over the union of its roots", async () => {
    renderHook(() => useRealtimeInvalidation(IDENTITY), { wrapper });
    await flushConnection();

    act(() => {
      latest().dispatch("open");
      latest().dispatch("entity-changed", JSON.stringify({ entities: ["employee"] }));
    });
    act(() => {
      jest.advanceTimersByTime(1000);
      latest().dispatch("entity-changed", JSON.stringify({ entities: ["service-record"] }));
    });
    expect(invalidateSpy).toHaveBeenCalledTimes(5);

    act(() => {
      jest.advanceTimersByTime(1500);
    });

    expect(invalidatedRoots(invalidateSpy).slice(5).sort()).toEqual([
      JSON.stringify(["clients", "service-record-missing"]),
      JSON.stringify(["eformsign-doc-client-names"]),
      JSON.stringify(["employees"]),
      JSON.stringify(["service-records"]),
    ]);
  });

  describe("trailing pass window", () => {
    const FOLLOW_UP = 1500;

    it("invalidates each mapped root exactly once after a burst of the same kind", async () => {
      renderHook(() => useRealtimeInvalidation(IDENTITY), { wrapper });
      await flushConnection();

      act(() => {
        latest().dispatch("open");
        for (let i = 0; i < 3; i += 1) {
          latest().dispatch("entity-changed", JSON.stringify({ entities: ["client"] }));
        }
      });
      const clientRoots = queryRootsForKinds(["client"]);
      // 3 immediate passes over the client roots.
      expect(invalidateSpy).toHaveBeenCalledTimes(3 * clientRoots.length);

      act(() => {
        jest.advanceTimersByTime(FOLLOW_UP);
      });

      expect(invalidatedRoots(invalidateSpy).slice(3 * clientRoots.length).sort()).toEqual(
        clientRoots.map((root) => JSON.stringify(root)).sort(),
      );
    });

    it("covers the union of different kinds in the window, each root once", async () => {
      renderHook(() => useRealtimeInvalidation(IDENTITY), { wrapper });
      await flushConnection();

      act(() => {
        latest().dispatch("open");
        // "client" and "document" both map to ["dashboard"].
        latest().dispatch("entity-changed", JSON.stringify({ entities: ["client"] }));
        latest().dispatch("entity-changed", JSON.stringify({ entities: ["document", "employee"] }));
      });
      const immediate = invalidateSpy.mock.calls.length;

      act(() => {
        jest.advanceTimersByTime(FOLLOW_UP);
      });

      const trailing = invalidatedRoots(invalidateSpy).slice(immediate);
      expect(new Set(trailing).size).toBe(trailing.length);
      expect([...trailing].sort()).toEqual(
        queryRootsForKinds(["client", "document", "employee"])
          .map((root) => JSON.stringify(root))
          .sort(),
      );
    });

    it("fires FOLLOW_UP ms after the first event, not after the last, and includes later roots", async () => {
      renderHook(() => useRealtimeInvalidation(IDENTITY), { wrapper });
      await flushConnection();

      act(() => {
        latest().dispatch("open");
        latest().dispatch("entity-changed", JSON.stringify({ entities: ["employee"] }));
      });
      act(() => {
        jest.advanceTimersByTime(FOLLOW_UP - 100);
        latest().dispatch("entity-changed", JSON.stringify({ entities: ["service-record"] }));
      });
      expect(invalidateSpy).toHaveBeenCalledTimes(5);

      act(() => {
        jest.advanceTimersByTime(99);
      });
      expect(invalidateSpy).toHaveBeenCalledTimes(5);

      act(() => {
        jest.advanceTimersByTime(1);
      });
      expect(invalidatedRoots(invalidateSpy).slice(5).sort()).toEqual([
        JSON.stringify(["clients", "service-record-missing"]),
        JSON.stringify(["eformsign-doc-client-names"]),
        JSON.stringify(["employees"]),
        JSON.stringify(["service-records"]),
      ]);

      act(() => {
        jest.advanceTimersByTime(FOLLOW_UP * 2);
      });
      expect(invalidateSpy).toHaveBeenCalledTimes(9);
    });

    it("starts a fresh window for an event after the trailing pass fired", async () => {
      renderHook(() => useRealtimeInvalidation(IDENTITY), { wrapper });
      await flushConnection();

      act(() => {
        latest().dispatch("open");
        latest().dispatch("entity-changed", JSON.stringify({ entities: ["employee"] }));
      });
      act(() => {
        jest.advanceTimersByTime(FOLLOW_UP);
      });
      expect(invalidateSpy).toHaveBeenCalledTimes(2);

      act(() => {
        latest().dispatch("entity-changed", JSON.stringify({ entities: ["service-record"] }));
      });
      expect(invalidateSpy).toHaveBeenCalledTimes(6);

      act(() => {
        jest.advanceTimersByTime(FOLLOW_UP - 1);
      });
      expect(invalidateSpy).toHaveBeenCalledTimes(6);

      act(() => {
        jest.advanceTimersByTime(1);
      });
      // Only the new window's root: the earlier window's roots are not replayed.
      expect(invalidatedRoots(invalidateSpy).slice(6)).toEqual([
        JSON.stringify(["service-records"]), JSON.stringify(["employees"]),
        JSON.stringify(["clients", "service-record-missing"]),
        JSON.stringify(["eformsign-doc-client-names"]),
      ]);
    });
  });

  it("ignores unknown kinds and malformed payloads", async () => {
    renderHook(() => useRealtimeInvalidation(IDENTITY), { wrapper });
    await flushConnection();

    act(() => {
      latest().dispatch("open");
      latest().dispatch("entity-changed", JSON.stringify({ entities: ["voucher"] }));
      latest().dispatch("entity-changed", "garbage");
      jest.advanceTimersByTime(5000);
    });

    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it("reconnects 3 s after an error and invalidates every mapped root once on re-open", async () => {
    renderHook(() => useRealtimeInvalidation(IDENTITY), { wrapper });
    await flushConnection();

    const first = latest();
    act(() => {
      first.dispatch("open");
    });
    expect(invalidateSpy).not.toHaveBeenCalled();

    act(() => {
      first.dispatch("error");
    });
    expect(first.closed).toBe(true);

    act(() => {
      jest.advanceTimersByTime(2999);
    });
    expect(MockEventSource.instances).toHaveLength(1);

    act(() => {
      jest.advanceTimersByTime(1);
    });
    await flushConnection();
    expect(MockEventSource.instances).toHaveLength(2);

    act(() => {
      latest().dispatch("open");
    });
    expect([...invalidatedRoots(invalidateSpy)].sort()).toEqual(
      allEntityQueryRoots().map((root) => JSON.stringify(root)).sort(),
    );
    expect(invalidateSpy.mock.calls.every(([filters]) => (
      Object.keys(filters as object).join() === "queryKey"
    ))).toBe(true);
  });

  it("retries after the authenticated opener fails", async () => {
    mockOpenAuthenticatedEventSource.mockRejectedValueOnce(new Error("session expired"));
    renderHook(() => useRealtimeInvalidation(IDENTITY), { wrapper });
    await flushConnection();
    expect(MockEventSource.instances).toHaveLength(0);

    act(() => {
      jest.advanceTimersByTime(3000);
    });
    await flushConnection();

    expect(MockEventSource.instances).toHaveLength(1);
  });

  it("reconnects when no ping arrives for 70 s, and pings keep it alive", async () => {
    renderHook(() => useRealtimeInvalidation(IDENTITY), { wrapper });
    await flushConnection();
    const first = latest();
    act(() => {
      first.dispatch("open");
    });

    act(() => {
      jest.advanceTimersByTime(60_000);
      first.dispatch("ping", JSON.stringify({ at: 1 }));
      jest.advanceTimersByTime(60_000);
    });
    expect(first.closed).toBe(false);

    act(() => {
      jest.advanceTimersByTime(10_000);
    });
    expect(first.closed).toBe(true);
    act(() => {
      jest.advanceTimersByTime(1);
    });
    await flushConnection();
    expect(MockEventSource.instances).toHaveLength(2);
  });

  it("reconnects immediately when the tab becomes visible and the stream is not open", async () => {
    renderHook(() => useRealtimeInvalidation(IDENTITY), { wrapper });
    await flushConnection();
    const first = latest();
    act(() => {
      first.dispatch("open");
      first.readyState = MockEventSource.CLOSED;
    });

    act(() => {
      setVisibilityState("visible");
      jest.advanceTimersByTime(1);
    });
    await flushConnection();

    expect(first.closed).toBe(true);
    expect(MockEventSource.instances).toHaveLength(2);
  });

  it("keeps an open stream when the tab becomes visible", async () => {
    renderHook(() => useRealtimeInvalidation(IDENTITY), { wrapper });
    await flushConnection();
    act(() => {
      latest().dispatch("open");
    });

    act(() => {
      setVisibilityState("visible");
      jest.advanceTimersByTime(1);
    });
    await flushConnection();

    expect(MockEventSource.instances).toHaveLength(1);
  });

  it("closes the stream and cancels pending timers on unmount", async () => {
    const { unmount } = renderHook(() => useRealtimeInvalidation(IDENTITY), { wrapper });
    await flushConnection();
    const source = latest();
    act(() => {
      source.dispatch("open");
      source.dispatch("entity-changed", JSON.stringify({ entities: ["client"] }));
    });
    const callsBeforeUnmount = invalidateSpy.mock.calls.length;

    unmount();
    act(() => {
      jest.advanceTimersByTime(200_000);
    });

    expect(source.closed).toBe(true);
    expect(invalidateSpy).toHaveBeenCalledTimes(callsBeforeUnmount);
    expect(MockEventSource.instances).toHaveLength(1);
  });

  it("closes a stream that finishes opening after unmount", async () => {
    let resolveOpen!: (source: EventSource) => void;
    mockOpenAuthenticatedEventSource.mockImplementationOnce(
      () => new Promise<EventSource>((resolve) => {
        resolveOpen = resolve;
      }),
    );
    const { unmount } = renderHook(() => useRealtimeInvalidation(IDENTITY), { wrapper });
    unmount();

    const late = new MockEventSource("/api/realtime/events");
    await act(async () => {
      resolveOpen(late as unknown as EventSource);
      await Promise.resolve();
    });

    expect(late.closed).toBe(true);
  });

  describe("bootstrap that never settles", () => {
    function pendingOpeners() {
      const attempts: {
        signal: AbortSignal;
        resolve: (source: EventSource) => void;
        reject: (error: unknown) => void;
      }[] = [];
      mockOpenAuthenticatedEventSource.mockImplementation(
        (_url, options) => new Promise<EventSource>((resolve, reject) => {
          attempts.push({ signal: options?.signal as AbortSignal, resolve, reject });
        }),
      );
      return attempts;
    }

    it("aborts the stalled attempt after the bootstrap bound and retries on the normal 3 s delay", async () => {
      const attempts = pendingOpeners();
      renderHook(() => useRealtimeInvalidation(IDENTITY), { wrapper });
      await flushConnection();
      expect(attempts).toHaveLength(1);

      act(() => {
        jest.advanceTimersByTime(19_999);
      });
      expect(attempts[0].signal.aborted).toBe(false);

      act(() => {
        jest.advanceTimersByTime(1);
      });
      expect(attempts[0].signal.aborted).toBe(true);
      expect(attempts).toHaveLength(1);

      act(() => {
        jest.advanceTimersByTime(3000);
      });
      await flushConnection();
      expect(attempts).toHaveLength(2);
      expect(attempts[1].signal.aborted).toBe(false);
    });

    it("closes the source of an abandoned attempt that resolves late and keeps exactly one live source", async () => {
      const attempts = pendingOpeners();
      renderHook(() => useRealtimeInvalidation(IDENTITY), { wrapper });
      await flushConnection();

      act(() => {
        jest.advanceTimersByTime(20_000 + 3000);
      });
      await flushConnection();
      expect(attempts).toHaveLength(2);

      const stale = new MockEventSource("/api/realtime/events");
      const fresh = new MockEventSource("/api/realtime/events");
      await act(async () => {
        attempts[1].resolve(fresh as unknown as EventSource);
        await Promise.resolve();
      });
      await act(async () => {
        attempts[0].resolve(stale as unknown as EventSource);
        await Promise.resolve();
      });

      expect(stale.closed).toBe(true);
      expect(fresh.closed).toBe(false);
      act(() => {
        fresh.dispatch("entity-changed", JSON.stringify({ entities: ["employee"] }));
      });
      expect(invalidateSpy).toHaveBeenCalled();
      act(() => {
        stale.dispatch("entity-changed", JSON.stringify({ entities: ["client"] }));
      });
      expect(invalidatedRoots(invalidateSpy)).not.toContain(JSON.stringify(["clients"]));
    });

    it("ignores a retired attempt that rejects after its replacement is live", async () => {
      const attempts = pendingOpeners();
      const { unmount } = renderHook(() => useRealtimeInvalidation(IDENTITY), { wrapper });
      await flushConnection();

      // Attempt 1 stalls past the bound; attempt 2 replaces it and connects.
      act(() => {
        jest.advanceTimersByTime(20_000 + 3000);
      });
      await flushConnection();
      expect(attempts).toHaveLength(2);
      const replacement = new MockEventSource("/api/realtime/events");
      await act(async () => {
        attempts[1].resolve(replacement as unknown as EventSource);
        await Promise.resolve();
      });
      act(() => {
        replacement.dispatch("open");
      });

      // The abandoned refresh finally settles: the aborted opener rejects.
      await act(async () => {
        attempts[0].reject(new DOMException("aborted", "AbortError"));
        await Promise.resolve();
      });
      act(() => {
        jest.advanceTimersByTime(10_000);
      });
      await flushConnection();

      // The replacement is still the live handle: it keeps receiving events.
      expect(replacement.closed).toBe(false);
      act(() => {
        replacement.dispatch("entity-changed", JSON.stringify({ entities: ["employee"] }));
      });
      expect(invalidatedRoots(invalidateSpy)).toContain(JSON.stringify(["employees"]));

      // A visibility change with the stream open must not open a second source.
      act(() => {
        setVisibilityState("visible");
        jest.advanceTimersByTime(1);
      });
      await flushConnection();
      expect(attempts).toHaveLength(2);
      expect(replacement.closed).toBe(false);

      // And unmount closes the replacement: no live source survives.
      expect(MockEventSource.instances.filter((source) => !source.closed)).toHaveLength(1);
      unmount();
      expect(MockEventSource.instances.filter((source) => !source.closed)).toHaveLength(0);
    });

    it("does not start an overlapping attempt when the tab becomes visible during a pending bootstrap", async () => {
      const attempts = pendingOpeners();
      renderHook(() => useRealtimeInvalidation(IDENTITY), { wrapper });
      await flushConnection();

      act(() => {
        setVisibilityState("visible");
        jest.advanceTimersByTime(1000);
      });
      await flushConnection();

      expect(attempts).toHaveLength(1);
      expect(attempts[0].signal.aborted).toBe(false);
    });
  });

  // Resume cursor + `ready` capability marker (wire contract, cycle 3). Expected
  // values come from the contract: a reopen is a full refresh unless it sent a
  // cursor AND this connection's `ready` says `resumed: true`.
  describe("reconnect catch-up", () => {
    const READY_TIMEOUT = 5000;
    const ENDPOINT = "/api/realtime/events";
    const fullRootKeys = () => allEntityQueryRoots().map((root) => JSON.stringify(root)).sort();
    const expectFullInvalidations = (count: number) => {
      expect([...invalidatedRoots(invalidateSpy)].sort()).toEqual(
        Array.from({ length: count }, () => fullRootKeys()).flat().sort(),
      );
    };

    async function mount(identity = IDENTITY) {
      const view = renderHook(
        ({ id }: { id: string | null }) => useRealtimeInvalidation(id),
        { wrapper, initialProps: { id: identity as string | null } },
      );
      await flushConnection();
      return view;
    }

    async function reconnect() {
      act(() => {
        latest().dispatch("error");
        jest.advanceTimersByTime(3000);
      });
      await flushConnection();
      return latest();
    }

    const ready = (source: MockEventSource, resumed: boolean, id: string) =>
      source.dispatch("ready", JSON.stringify({ resumed }), id);

    it("first connect has no since; reconnect carries the last id of ready, ping, reset and entity-changed", async () => {
      await mount();
      expect(MockEventSource.instances[0].url).toBe(ENDPOINT);

      act(() => {
        latest().dispatch("open");
        ready(latest(), false, "100-0");
      });
      expect((await reconnect()).url).toBe(`${ENDPOINT}?since=100-0`);

      act(() => {
        latest().dispatch("open");
        ready(latest(), true, "100-0");
        latest().dispatch("ping", "{}", "100-3");
      });
      expect((await reconnect()).url).toBe(`${ENDPOINT}?since=100-3`);

      act(() => {
        latest().dispatch("open");
        ready(latest(), true, "100-3");
        latest().dispatch("entity-changed", JSON.stringify({ entities: ["employee"] }), "100-5");
      });
      expect((await reconnect()).url).toBe(`${ENDPOINT}?since=100-5`);

      act(() => {
        latest().dispatch("open");
        ready(latest(), true, "100-5");
        latest().dispatch("reset", "{}", "100-9");
      });
      expect((await reconnect()).url).toBe(`${ENDPOINT}?since=100-9`);
    });

    it("does not remember empty or malformed ids", async () => {
      await mount();
      act(() => {
        latest().dispatch("open");
        ready(latest(), false, "");
        latest().dispatch("ping", "{}", "has space");
        latest().dispatch("ping", "{}", "x".repeat(65));
        latest().dispatch("ping", "{}", "a/b");
      });
      expect((await reconnect()).url).toBe(ENDPOINT);

      act(() => {
        latest().dispatch("open");
        ready(latest(), false, "7-1");
        latest().dispatch("ping", "{}", "bad id");
      });
      expect((await reconnect()).url).toBe(`${ENDPOINT}?since=7-1`);
    });

    it("never refreshes on the first connect, whatever ready says", async () => {
      await mount();
      act(() => {
        latest().dispatch("open");
        ready(latest(), false, "1-0");
      });
      expect(invalidateSpy).not.toHaveBeenCalled();
    });

    it("resumed true with no change: two reconnects cause zero full refreshes and the second sends the ping id", async () => {
      await mount();
      act(() => {
        latest().dispatch("open");
        ready(latest(), false, "50-0");
      });

      const second = await reconnect();
      expect(second.url).toBe(`${ENDPOINT}?since=50-0`);
      act(() => {
        second.dispatch("open");
        ready(second, true, "50-0");
        second.dispatch("ping", "{}", "50-4");
        jest.advanceTimersByTime(READY_TIMEOUT * 2);
      });

      const third = await reconnect();
      expect(third.url).toBe(`${ENDPOINT}?since=50-4`);
      act(() => {
        third.dispatch("open");
        ready(third, true, "50-4");
        jest.advanceTimersByTime(READY_TIMEOUT * 2);
      });
      expect(invalidateSpy).not.toHaveBeenCalled();
    });

    it("a replayed entity-changed invalidates only its kinds' roots", async () => {
      await mount();
      act(() => {
        latest().dispatch("open");
        ready(latest(), false, "50-0");
      });
      const second = await reconnect();
      act(() => {
        second.dispatch("open");
        ready(second, true, "50-0");
        second.dispatch("entity-changed", JSON.stringify({ entities: ["employee"] }), "50-2");
      });
      expect(invalidatedRoots(invalidateSpy)).toEqual([JSON.stringify(["employees"])]);

      act(() => {
        jest.advanceTimersByTime(1500);
      });
      expect(invalidatedRoots(invalidateSpy)).toEqual([
        JSON.stringify(["employees"]),
        JSON.stringify(["employees"]),
      ]);
    });

    it("ready with resumed false on a reopen refreshes everything exactly once", async () => {
      await mount();
      act(() => {
        latest().dispatch("open");
        ready(latest(), false, "50-0");
      });
      const second = await reconnect();
      act(() => {
        second.dispatch("open");
        ready(second, false, "60-0");
        second.dispatch("ping", "{}", "60-1");
        jest.advanceTimersByTime(READY_TIMEOUT * 2);
      });
      expectFullInvalidations(1);
    });

    it("a reopen whose first message is not ready refreshes everything once", async () => {
      await mount();
      act(() => {
        latest().dispatch("open");
        ready(latest(), false, "50-0");
      });
      const second = await reconnect();
      act(() => {
        second.dispatch("open");
        second.dispatch("ping", "{}");
        second.dispatch("ping", "{}");
        jest.advanceTimersByTime(READY_TIMEOUT * 2);
      });
      expectFullInvalidations(1);
    });

    it("a reopen that starts with an entity-changed refreshes everything once plus that event's roots", async () => {
      await mount();
      act(() => {
        latest().dispatch("open");
        ready(latest(), false, "50-0");
      });
      const second = await reconnect();
      act(() => {
        second.dispatch("open");
        second.dispatch("entity-changed", JSON.stringify({ entities: ["employee"] }));
      });
      expect([...invalidatedRoots(invalidateSpy)].sort()).toEqual(
        [...fullRootKeys(), JSON.stringify(["employees"])].sort(),
      );
    });

    it("refreshes everything once when no ready arrives within 5 s of open, and a late ready does not repeat it", async () => {
      await mount();
      act(() => {
        latest().dispatch("open");
        ready(latest(), false, "50-0");
      });
      const second = await reconnect();
      act(() => {
        second.dispatch("open");
        jest.advanceTimersByTime(READY_TIMEOUT - 1);
      });
      expect(invalidateSpy).not.toHaveBeenCalled();

      act(() => {
        jest.advanceTimersByTime(1);
      });
      expectFullInvalidations(1);

      act(() => {
        ready(second, true, "50-0");
        jest.advanceTimersByTime(READY_TIMEOUT * 2);
      });
      expectFullInvalidations(1);
    });

    it("old backend: Nest auto ids without ready are never sent as since, and every reopen refreshes everything once", async () => {
      await mount();
      act(() => {
        latest().dispatch("open");
        latest().dispatch("entity-changed", JSON.stringify({ entities: ["employee"] }), "1");
        latest().dispatch("ping", "{}", "2");
      });
      invalidateSpy.mockClear();

      const second = await reconnect();
      expect(second.url).toBe(ENDPOINT);
      act(() => {
        second.dispatch("open");
        second.dispatch("ping", "{}", "1");
        second.dispatch("entity-changed", JSON.stringify({ entities: ["client"] }), "2");
      });

      const third = await reconnect();
      expect(third.url).toBe(ENDPOINT);
      // Drop the trailing pass of the events above, which fires during the reconnect delay.
      invalidateSpy.mockClear();
      act(() => {
        third.dispatch("open");
      });
      expectFullInvalidations(1);

      const fourth = await reconnect();
      expect(fourth.url).toBe(ENDPOINT);
    });

    it("a mid-stream reset refreshes everything once and moves the cursor", async () => {
      await mount();
      act(() => {
        latest().dispatch("open");
        ready(latest(), false, "50-0");
      });
      const second = await reconnect();
      act(() => {
        second.dispatch("open");
        ready(second, true, "50-0");
      });
      expect(invalidateSpy).not.toHaveBeenCalled();

      act(() => {
        second.dispatch("reset", "{}", "70-0");
      });
      expectFullInvalidations(1);
      expect((await reconnect()).url).toBe(`${ENDPOINT}?since=70-0`);
    });

    it("a reset on the first connect also refreshes everything once", async () => {
      await mount();
      act(() => {
        latest().dispatch("open");
        ready(latest(), false, "50-0");
        latest().dispatch("reset", "{}", "51-0");
      });
      expectFullInvalidations(1);
    });

    it("a reset as the first message of a reopen does not double the full refresh", async () => {
      await mount();
      act(() => {
        latest().dispatch("open");
        ready(latest(), false, "50-0");
      });
      const second = await reconnect();
      act(() => {
        second.dispatch("open");
        second.dispatch("reset", "{}");
      });
      expectFullInvalidations(1);
    });

    it("clears the cursor on an identity change and still refreshes everything on the first open", async () => {
      const view = await mount("user-1:branch-A");
      act(() => {
        latest().dispatch("open");
        ready(latest(), false, "50-0");
        latest().dispatch("ping", "{}", "50-3");
      });
      expect(invalidateSpy).not.toHaveBeenCalled();

      view.rerender({ id: "user-1:branch-B" });
      await flushConnection();
      const forB = latest();
      expect(forB.url).toBe(ENDPOINT);

      act(() => {
        forB.dispatch("open");
      });
      expectFullInvalidations(1);

      // B's own ready adds nothing, and the old identity's cursor is gone.
      act(() => {
        ready(forB, false, "90-0");
      });
      expectFullInvalidations(1);
      expect((await reconnect()).url).toBe(`${ENDPOINT}?since=90-0`);
    });

    it("an identity change with a resumable cursor still refreshes everything on the first open", async () => {
      const view = await mount("user-1:branch-A");
      act(() => {
        latest().dispatch("open");
        ready(latest(), true, "50-0");
      });
      view.rerender({ id: "user-2:branch-A" });
      await flushConnection();
      act(() => {
        latest().dispatch("open");
        ready(latest(), true, "50-0");
      });
      expectFullInvalidations(1);
    });
  });

  describe("subscription identity", () => {
    it("closes the old stream and opens exactly one new one when the user or branch changes", async () => {
      const { rerender } = renderHook(
        ({ identity }: { identity: string | null }) => useRealtimeInvalidation(identity),
        { wrapper, initialProps: { identity: "user-1:branch-A" } },
      );
      await flushConnection();
      const forA = latest();
      act(() => {
        forA.dispatch("open");
      });
      expect(invalidateSpy).not.toHaveBeenCalled();

      rerender({ identity: "user-1:branch-B" });
      await flushConnection();

      expect(forA.closed).toBe(true);
      expect(MockEventSource.instances).toHaveLength(2);
      const forB = latest();
      expect(forB.closed).toBe(false);

      // The cache still holds branch A's rows, so the first open refreshes everything.
      act(() => {
        forB.dispatch("open");
      });
      expect([...invalidatedRoots(invalidateSpy)].sort()).toEqual(
        allEntityQueryRoots().map((root) => JSON.stringify(root)).sort(),
      );
    });

    it("keeps the single source when it re-renders with an unchanged identity", async () => {
      const { rerender } = renderHook(
        ({ identity }: { identity: string | null }) => useRealtimeInvalidation(identity),
        { wrapper, initialProps: { identity: "user-1:branch-A" } },
      );
      await flushConnection();
      const first = latest();
      act(() => {
        first.dispatch("open");
      });

      rerender({ identity: "user-1:branch-A" });
      await flushConnection();

      expect(first.closed).toBe(false);
      expect(MockEventSource.instances).toHaveLength(1);
      expect(invalidateSpy).not.toHaveBeenCalled();
    });

    it("closes the stream when the identity becomes null (logged out)", async () => {
      const { rerender } = renderHook(
        ({ identity }: { identity: string | null }) => useRealtimeInvalidation(identity),
        { wrapper, initialProps: { identity: "user-1:branch-A" as string | null } },
      );
      await flushConnection();
      const first = latest();

      rerender({ identity: null });
      await flushConnection();

      expect(first.closed).toBe(true);
      expect(MockEventSource.instances).toHaveLength(1);
    });
  });
});
