"use client";

import { useEffect, useRef } from "react";

import { openAuthenticatedEventSource } from "@/lib/api/authenticated-fetch";

export interface EformsignDocsChangedEvent {
  branchId?: string;
  documentId?: string;
  reason?: string;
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
    let pendingEvent: EformsignDocsChangedEvent | undefined;
    let needsCatchUp = isDocumentHidden();
    let lastDeliveredEventKey: string | null = null;
    let lastDeliveredAt = 0;
    let disposed = false;
    let bootstrapController: AbortController | null = null;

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
      if (disposed || reconnectTimer || isDocumentHidden()) return;
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        void connect();
      }, RECONNECT_DELAY_MS);
    };

    const scheduleInvalidation = (currentSource: EventSource) => {
      // Coalesce events that arrive just after open without delaying catch-up indefinitely.
      if (needsCatchUp && invalidateTimer !== null) return;
      clearInvalidateTimer();
      invalidateTimer = window.setTimeout(() => {
        invalidateTimer = null;
        if (source !== currentSource) return;

        const catchUp = needsCatchUp;
        const payload = pendingEvent;
        needsCatchUp = false;
        pendingEvent = undefined;

        if (payload) {
          const eventKey = getDocsChangedEventKey(payload);
          const now = Date.now();
          const duplicate = lastDeliveredEventKey === eventKey &&
            now - lastDeliveredAt < DUPLICATE_EVENT_SUPPRESSION_MS;
          lastDeliveredEventKey = eventKey;
          lastDeliveredAt = now;
          if (!catchUp && duplicate) return;
        }

        onDocsChangedRef.current(payload ?? {});
      }, INVALIDATE_DEBOUNCE_MS);
    };

    async function connect() {
      if (disposed || source || bootstrapController || isDocumentHidden()) return;

      const controller = new AbortController();
      bootstrapController = controller;

      try {
        const currentSource = await openAuthenticatedEventSource(EFORM_DOC_EVENTS_URL, {
          signal: controller.signal,
        });
        if (disposed || controller.signal.aborted || isDocumentHidden()) {
          currentSource.close();
          return;
        }
        source = currentSource;
        currentSource.addEventListener("open", () => {
          if (source === currentSource && needsCatchUp) scheduleInvalidation(currentSource);
        });
        currentSource.addEventListener("docs-changed", (event) => {
          if (source !== currentSource) return;
          pendingEvent = parseDocsChangedEvent(event);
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

    const handleVisibilityChange = () => {
      clearReconnectTimer();

      if (isDocumentHidden()) {
        needsCatchUp = true;
        bootstrapController?.abort();
        bootstrapController = null;
        closeSource();
        return;
      }

      void connect();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    void connect();

    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      clearReconnectTimer();
      bootstrapController?.abort();
      closeSource();
    };
  }, [enabled]);
}
