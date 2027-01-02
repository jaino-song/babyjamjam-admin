"use client";

import { useEffect, useEffectEvent, useRef } from "react";

const HISTORY_KEY = "__bjjLayer";

interface Layer {
  close: () => void;
  closeDisabled: () => boolean;
}

interface LayerEntry {
  /** Grows with every entry ever pushed, across reloads, so an older entry always has a smaller one. */
  token: number;
  /** A closed layer can leave its entry under another layer that is still open. */
  layer: Layer | null;
}

/** This page's layers and the entries they cover, bottom first. */
const entries: LayerEntry[] = [];
const pendingPushes = new Set<() => void>();
const pendingReleases = new Map<LayerEntry, () => void>();
const releaseCallbacks: Array<() => void> = [];
let releaseTimer: ReturnType<typeof setTimeout> | null = null;
let callbackTimer: ReturnType<typeof setTimeout> | null = null;
/** Traversals this module started itself; their popstate events close nothing. */
let ownTraversals = 0;
/** The entry history will be on once those traversals have run. */
let tokenAfterOwnTraversals: number | null = null;
let listening = false;
let lastToken = 0;

function currentToken(): number | null {
  const state: unknown = window.history.state;
  const value = typeof state === "object" && state !== null
    ? (state as Record<string, unknown>)[HISTORY_KEY]
    : undefined;
  return typeof value === "number" ? value : null;
}

function traverse(offset: number, destination: number | null) {
  ownTraversals += 1;
  tokenAfterOwnTraversals = destination;
  startListening();
  window.history.go(offset);
}

function removeLeftovers(): number {
  const previousLength = entries.length;
  let top = entries.at(-1);
  while (top && !top.layer && !pendingReleases.has(top)) {
    entries.pop();
    top = entries.at(-1);
  }
  return previousLength - entries.length;
}

function handlePopState() {
  if (ownTraversals > 0) {
    ownTraversals -= 1;
    // Returning to the screen can reveal more orphaned entries, including tracked leftovers.
    if (ownTraversals === 0 && !entries.some((entry) => entry.layer)) leaveOrphanedEntry();
    if (ownTraversals === 0) {
      for (const push of pendingPushes) {
        pendingPushes.delete(push);
        push();
      }
    }
    stopListeningIfIdle();
    scheduleReleaseCallbacks();
    return;
  }

  const token = currentToken();
  const arrivedIndex = entries.findLastIndex((entry) => entry.token <= (token ?? Number.NEGATIVE_INFINITY));
  // Forward into an entry a closed layer left behind does not leave any open layer.
  for (let index = entries.length - 1; index > arrivedIndex; index--) {
    const entry = entries[index];
    const layer = pendingReleases.has(entry) ? null : entry.layer;
    if (layer?.closeDisabled()) {
      // Count the entries between the destination and this layer, including any leftovers.
      traverse(index - arrivedIndex, entry.token);
      return;
    }
    entries.pop();
    layer?.close();
  }

  // Back can expose an entry whose layer closed while another layer covered it.
  if (entries.at(-1)?.token === token) {
    const skipped = removeLeftovers();
    if (skipped > 0) traverse(-skipped, entries.at(-1)?.token ?? null);
  }
  stopListeningIfIdle();
}

function startListening() {
  if (listening) return;
  listening = true;
  window.addEventListener("popstate", handlePopState);
}

function stopListeningIfIdle() {
  if (!listening || ownTraversals > 0 || entries.some((entry) => entry.layer)) return;
  listening = false;
  window.removeEventListener("popstate", handlePopState);
}

function pushLayer(layer: Layer): LayerEntry {
  const previousToken = currentToken();
  const token = Math.max(Date.now(), lastToken + 1, (previousToken ?? 0) + 1);
  lastToken = token;
  const state: unknown = window.history.state;
  // No URL: the entry is the same page, so the router has nothing to load when it is left.
  window.history.pushState(
    { ...(typeof state === "object" && state !== null ? state : {}), [HISTORY_KEY]: token },
    "",
  );
  const entry = { token, layer };
  // A push discards forward history. A different page also starts its own stack.
  entries.length = entries.findLastIndex((existing) => existing.token <= (previousToken ?? Number.NEGATIVE_INFINITY)) + 1;
  // Forward can put us on a closed layer's entry. Once covered by a new layer, it
  // counts toward both the Back skip and the distance to restore a disabled layer.
  if (previousToken !== null && entries.at(-1)?.token !== previousToken) {
    entries.push({ token: previousToken, layer: null });
  }
  entries.push(entry);
  startListening();
  return entry;
}

/** A screen returned to with Back can mount on an entry its closed layer left behind. */
function leaveOrphanedEntry() {
  const token = currentToken();
  if (token === null || ownTraversals > 0 || entries.some((entry) => entry.token === token && entry.layer)) return;
  const skipped = entries.at(-1)?.token === token ? removeLeftovers() : 1;
  if (skipped > 0) traverse(-skipped, entries.at(-1)?.token ?? null);
}

function flushReleases() {
  releaseTimer = null;
  // React can clean up parent and child in either order. Unregister the whole batch before
  // giving any entries back, so only a layer that stays open can keep leftovers underneath.
  for (const [entry, release] of pendingReleases) {
    entry.layer = null;
    release();
  }
  for (const entry of pendingReleases.keys()) {
    pendingReleases.delete(entry);
    // Earlier traversals may still be queued. After a navigation to another page, leave its entry alone.
    const onTop = ownTraversals > 0 ? tokenAfterOwnTraversals : currentToken();
    if (onTop !== entry.token || entries.at(-1) !== entry) continue;
    // Keep the existing order for entries released from the top down. Entries released earlier
    // underneath this one are now adjacent leftovers and can be returned with it.
    const skipped = removeLeftovers();
    traverse(-skipped, entries.at(-1)?.token ?? null);
  }
  stopListeningIfIdle();
  scheduleReleaseCallbacks();
}

function scheduleReleaseCallbacks() {
  if (releaseCallbacks.length === 0 || callbackTimer !== null) return;
  callbackTimer = setTimeout(() => {
    callbackTimer = null;
    if (pendingReleases.size > 0 || ownTraversals > 0) return;
    // Run after the commit and after other popstate listeners, including the router's.
    for (const callback of releaseCallbacks.splice(0)) callback();
  }, 0);
}

/**
 * Run an action after the current commit's layer releases and their history traversals.
 * Any layer entry waiting on those traversals is pushed before the action runs.
 * Call this from the synchronous event handler that requests the close, or after
 * `flushSync(() => setOpen(false))` from `react-dom` has committed the close.
 * A close that commits later can give its history entry back after navigation starts.
 */
export function runAfterLayerRelease(callback: () => void): void {
  releaseCallbacks.push(callback);
  scheduleReleaseCallbacks();
}

/**
 * Makes the browser's Back (Android's back button, an edge swipe) close an open
 * sheet or in-sheet view instead of leaving the screen.
 *
 * While `isOpen` is true the layer owns one history entry for the same URL.
 * It waits for any traversal already started by the hook before pushing its entry.
 * Closing during that wait cancels the push.
 * Back closes layers innermost first. When a layer closes under another open
 * layer, its entry stays in place until Back or a close control reveals it.
 * The hook then skips that entry so it takes no extra press.
 *
 * If `options.closeDisabled` is true when Back reaches this layer, the hook
 * returns to its entry and keeps it and the layers beneath it open.
 *
 * To close a layer and navigate in the same event, pass the navigation to
 * `runAfterLayerRelease` so the router starts after the layer's traversal ends.
 * A screen reloaded or returned to with Back skips entries that have no open layer.
 *
 * Pass `isOpen` only for layers opened by an interaction. A layer that is open
 * because of the URL (a deep link) already has its own entry.
 */
export function useBackClosesLayer(
  isOpen: boolean,
  onClose: () => void,
  options?: { closeDisabled?: boolean },
): void {
  const entryRef = useRef<LayerEntry | null>(null);
  const close = useEffectEvent(() => {
    entryRef.current = null;
    onClose();
  });
  const closeDisabled = useEffectEvent(() => options?.closeDisabled === true);

  useEffect(() => {
    leaveOrphanedEntry();
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    let entry = entryRef.current;
    const push = () => {
      entry = pushLayer({ close: () => close(), closeDisabled: () => closeDisabled() });
      entryRef.current = entry;
    };
    if (entry) {
      // The effect ran again for the same opening (Strict Mode): keep its entry.
      pendingReleases.delete(entry);
    } else if (ownTraversals > 0) {
      // A traversal already chose its destination and could land below a new entry.
      pendingPushes.add(push);
    } else {
      push();
    }
    return () => {
      pendingPushes.delete(push);
      if (!entry || entryRef.current !== entry) return;
      // Deferred so that an immediate re-run can keep the entry instead of racing a traversal.
      pendingReleases.set(entry, () => { entryRef.current = null; });
      releaseTimer ??= setTimeout(flushReleases, 0);
    };
  }, [isOpen]);
}

/** Test-only: forget every layer between tests. */
export function resetBackClosesLayerForTests() {
  if (releaseTimer !== null) clearTimeout(releaseTimer);
  if (callbackTimer !== null) clearTimeout(callbackTimer);
  releaseTimer = null;
  callbackTimer = null;
  pendingPushes.clear();
  pendingReleases.clear();
  releaseCallbacks.length = 0;
  entries.length = 0;
  ownTraversals = 0;
  tokenAfterOwnTraversals = null;
  if (listening) {
    listening = false;
    window.removeEventListener("popstate", handlePopState);
  }
}
