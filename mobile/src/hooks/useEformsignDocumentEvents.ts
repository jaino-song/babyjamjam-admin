"use client";

import { useEffect, useRef } from "react";

import { openAuthenticatedEventSource } from "@/lib/api/authenticated-fetch";

export interface EformsignDocsChangedEvent {
  branchId?: string;
  documentId?: string;
  reason?: string;
  snapshotGeneration?: number;
}

interface UseEformsignDocumentEventsOptions {
  enabled: boolean;
  onDocsChanged: (event: EformsignDocsChangedEvent) => void;
}

const EFORM_DOC_EVENTS_URL = "/api/eformsign-docs/events";
const RECONNECT_DELAY_MS = 30 * 1000;
const INVALIDATE_DEBOUNCE_MS = 300;
const DUPLICATE_EVENT_SUPPRESSION_MS = 2 * 1000;

function parseDocsChangedEvent(event: Event): EformsignDocsChangedEvent {
  if (!(event instanceof MessageEvent) || typeof event.data !== "string") {
    return {};
  }

  try {
    const data = JSON.parse(event.data) as EformsignDocsChangedEvent;
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

function getDocsChangedEventKey(event: EformsignDocsChangedEvent): string {
  return [
    event.branchId ?? "",
    event.documentId ?? "",
    event.reason ?? "",
  ].join("\u001f");
}

function isDocumentHidden(): boolean {
  return document.visibilityState === "hidden";
}

function isOffline(): boolean {
  return !navigator.onLine;
}

export function useEformsignDocumentEvents({
  enabled,
  onDocsChanged,
}: UseEformsignDocumentEventsOptions) {
  const onDocsChangedRef = useRef(onDocsChanged);

  useEffect(() => {
    onDocsChangedRef.current = onDocsChanged;
  }, [onDocsChanged]);

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    if (typeof EventSource === "undefined") return;

    let source: EventSource | null = null;
    let reconnectTimer: number | null = null;
    let invalidateTimer: number | null = null;
    let pendingEvent: {
      payload: EformsignDocsChangedEvent;
      snapshotGeneration?: number;
    } | undefined;
    let needsCatchUp = isDocumentHidden() || isOffline();
    let windowBlurred = false;
    let lastDeliveredEventKey: string | null = null;
    let lastDeliveredSnapshotGeneration: number | undefined;
    let lastDeliveredAt = 0;
    let disposed = false;
    let bootstrapController: AbortController | null = null;

    const canSync = () => !disposed && !isDocumentHidden() && !isOffline();

    const clearReconnectTimer = () => {
      if (!reconnectTimer) return;
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    };

    const clearInvalidateTimer = () => {
      if (!invalidateTimer) return;
      window.clearTimeout(invalidateTimer);
      invalidateTimer = null;
    };

    const closeSource = () => {
      const currentSource = source;
      source = null;
      clearInvalidateTimer();
      pendingEvent = undefined;
      currentSource?.close();
    };

    const scheduleReconnect = () => {
      if (!canSync() || reconnectTimer) return;
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        void connect();
      }, RECONNECT_DELAY_MS);
    };

    const scheduleInvalidation = (currentSource: EventSource) => {
      if (!canSync()) {
        needsCatchUp = true;
        return;
      }
      // Coalesce events that arrive just after open without delaying catch-up indefinitely.
      if (needsCatchUp && invalidateTimer !== null) return;
      clearInvalidateTimer();
      invalidateTimer = window.setTimeout(() => {
        invalidateTimer = null;
        if (source !== currentSource) return;
        if (!canSync()) {
          needsCatchUp = true;
          return;
        }

        const catchUp = needsCatchUp;
        const { payload, snapshotGeneration } = pendingEvent ?? {};
        needsCatchUp = false;
        pendingEvent = undefined;

        if (payload) {
          const eventKey = getDocsChangedEventKey(payload);
          const now = Date.now();
          const sameEvent = lastDeliveredEventKey === eventKey;
          const duplicate = sameEvent &&
            (snapshotGeneration === undefined || snapshotGeneration === lastDeliveredSnapshotGeneration) &&
            now - lastDeliveredAt < DUPLICATE_EVENT_SUPPRESSION_MS;
          lastDeliveredSnapshotGeneration = snapshotGeneration ??
            (sameEvent ? lastDeliveredSnapshotGeneration : undefined);
          lastDeliveredEventKey = eventKey;
          lastDeliveredAt = now;
          if (!catchUp && duplicate) return;
        }

        onDocsChangedRef.current(payload ?? {});
      }, INVALIDATE_DEBOUNCE_MS);
    };

    async function connect() {
      if (!canSync() || source || bootstrapController) return;

      const controller = new AbortController();
      bootstrapController = controller;

      try {
        const currentSource = await openAuthenticatedEventSource(EFORM_DOC_EVENTS_URL, {
          signal: controller.signal,
        });
        if (!canSync() || controller.signal.aborted) {
          currentSource.close();
          return;
        }
        source = currentSource;
        currentSource.addEventListener("open", () => {
          if (source === currentSource && needsCatchUp) scheduleInvalidation(currentSource);
        });
        currentSource.addEventListener("docs-changed", (event) => {
          if (source !== currentSource) return;
          const payload = parseDocsChangedEvent(event);
          const pendingGeneration = pendingEvent?.snapshotGeneration;
          pendingEvent = { payload, snapshotGeneration: payload.snapshotGeneration ?? pendingGeneration };
          // Keep the deadline and carry the newest snapshot generation through coalescing.
          if (pendingGeneration !== undefined && invalidateTimer !== null) return;
          scheduleInvalidation(currentSource);
        });
        currentSource.addEventListener("error", () => {
          if (source !== currentSource) return;
          needsCatchUp = true;
          closeSource();
          scheduleReconnect();
        });
      } catch {
        if (!disposed && !controller.signal.aborted) {
          needsCatchUp = true;
          closeSource();
          scheduleReconnect();
        }
      } finally {
        if (bootstrapController === controller) {
          bootstrapController = null;
        }
      }
    }

    const suspend = () => {
      needsCatchUp = true;
      clearReconnectTimer();
      clearInvalidateTimer();
      pendingEvent = undefined;
      bootstrapController?.abort();
      bootstrapController = null;
    };

    const resume = () => {
      if (!canSync()) return;
      clearReconnectTimer();

      // The browser may leave the stream OPEN throughout an offline gap.
      if (source?.readyState === EventSource.OPEN && needsCatchUp) {
        scheduleInvalidation(source);
      }
      void connect();
    };

    const catchUpOnReturn = () => {
      // Visibility and pageshow also account for a subsequent window focus.
      windowBlurred = false;
      needsCatchUp = true;
      if (reconnectTimer === null) resume();
    };

    const handleVisibilityChange = () => {
      if (isDocumentHidden()) {
        suspend();
        closeSource();
        return;
      }

      // A visible transition can arrive even if the browser never notified us of hiding.
      if (canSync()) clearReconnectTimer();
      catchUpOnReturn();
    };

    const handleWindowBlur = (event: FocusEvent) => {
      if (event.target === window) windowBlurred = true;
    };

    const handleWindowFocus = (event: FocusEvent) => {
      if (event.target === window && windowBlurred && !isDocumentHidden()) catchUpOnReturn();
    };

    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) catchUpOnReturn();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("blur", handleWindowBlur);
    window.addEventListener("focus", handleWindowFocus);
    window.addEventListener("pageshow", handlePageShow);
    window.addEventListener("offline", suspend);
    window.addEventListener("online", resume);
    void connect();

    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("blur", handleWindowBlur);
      window.removeEventListener("focus", handleWindowFocus);
      window.removeEventListener("pageshow", handlePageShow);
      window.removeEventListener("offline", suspend);
      window.removeEventListener("online", resume);
      clearReconnectTimer();
      bootstrapController?.abort();
      closeSource();
    };
  }, [enabled]);
}
