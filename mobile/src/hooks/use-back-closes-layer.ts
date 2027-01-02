"use client";

import { useEffect, useEffectEvent, useRef } from "react";

const HISTORY_KEY = "__bjjLayer";

interface Layer {
  /** Grows with every entry ever pushed, across reloads, so an older entry always has a smaller one. */
  token: number;
  close: () => void;
}

/** Open layers that own a history entry, bottom first. The browser's Back closes the last one. */
const layers: Layer[] = [];
/** Traversals this module started itself; their popstate events close nothing. */
let ownTraversals = 0;
/** The entry history will be on once those traversals have run: a layer's token, or null for the page's own. */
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

function handlePopState() {
  if (ownTraversals > 0) {
    ownTraversals -= 1;
    if (layers.length === 0) stopListening();
    return;
  }
  // Every layer whose entry lies after the one history is on now has been left. Going forward into an
  // entry that a closed layer left behind leaves none, so it closes nothing.
  const arrivedAt = currentToken() ?? Number.NEGATIVE_INFINITY;
  while (layers.length > 0 && layers[layers.length - 1].token > arrivedAt) {
    layers.pop()?.close();
  }
  if (layers.length === 0) stopListening();
}

function startListening() {
  if (listening) return;
  listening = true;
  window.addEventListener("popstate", handlePopState);
}

function stopListening() {
  if (!listening || ownTraversals > 0) return;
  listening = false;
  window.removeEventListener("popstate", handlePopState);
}

function pushLayer(close: () => void): number {
  const token = Math.max(Date.now(), lastToken + 1, (currentToken() ?? 0) + 1);
  lastToken = token;
  const state: unknown = window.history.state;
  // No URL: the entry is the same page, so the router has nothing to load when it is left.
  window.history.pushState(
    { ...(typeof state === "object" && state !== null ? state : {}), [HISTORY_KEY]: token },
    "",
  );
  layers.push({ token, close });
  startListening();
  return token;
}

/**
 * An entry whose layer is gone is a step that shows nothing: a screen that was left with a layer open
 * and is returned to with Back comes up on it, with the layer closed. Step past it to the page's own.
 */
function leaveOrphanedEntry() {
  const token = currentToken();
  if (token === null || ownTraversals > 0 || layers.some((layer) => layer.token === token)) return;
  ownTraversals += 1;
  tokenAfterOwnTraversals = null;
  startListening();
  window.history.go(-1);
}

/** A layer closed by its own controls gives its history entry back, with those of the layers above it. */
function releaseLayer(token: number) {
  const index = layers.findIndex((layer) => layer.token === token);
  if (index === -1) return;
  const released = layers.splice(index);
  // A traversal this module queued has not happened yet, so history.state still shows the entry it
  // leaves: nested layers that close together each return their own entry.
  const onTop = ownTraversals > 0 ? tokenAfterOwnTraversals : currentToken();
  // After a navigation the entry on top is another page's; going back would undo that navigation.
  if (onTop === released.at(-1)?.token) {
    ownTraversals += 1;
    tokenAfterOwnTraversals = layers.at(-1)?.token ?? null;
    window.history.go(-released.length);
  } else if (layers.length === 0) {
    stopListening();
  }
}

/**
 * Makes the browser's Back (Android's back button, an edge swipe) close an open
 * sheet or in-sheet view instead of leaving the screen.
 *
 * While `isOpen` is true the layer owns one history entry for the same URL.
 * Back pops that entry and calls `onClose`; closing the layer any other way
 * removes the entry again, so Back never has to be pressed twice. Nested layers
 * close innermost first.
 *
 * A screen that is left with a layer open (a link inside the sheet) and returned
 * to with Back skips the entry that layer left behind.
 *
 * Pass `isOpen` only for layers opened by an interaction. A layer that is open
 * because of the URL (a deep link) already has its own entry.
 */
export function useBackClosesLayer(isOpen: boolean, onClose: () => void) {
  const tokenRef = useRef<number | null>(null);
  const releaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const close = useEffectEvent(() => {
    tokenRef.current = null;
    onClose();
  });

  useEffect(() => {
    leaveOrphanedEntry();
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    if (releaseTimerRef.current !== null) {
      // The effect ran again for the same opening (Strict Mode): keep its entry.
      clearTimeout(releaseTimerRef.current);
      releaseTimerRef.current = null;
    }
    if (tokenRef.current === null) tokenRef.current = pushLayer(() => close());
    const token = tokenRef.current;
    return () => {
      if (tokenRef.current !== token) return;
      // Deferred so that an immediate re-run can keep the entry instead of racing a traversal.
      releaseTimerRef.current = setTimeout(() => {
        releaseTimerRef.current = null;
        if (tokenRef.current !== token) return;
        tokenRef.current = null;
        releaseLayer(token);
      }, 0);
    };
  }, [isOpen]);
}

/** Test-only: forget every layer between tests. */
export function resetBackClosesLayerForTests() {
  layers.length = 0;
  ownTraversals = 0;
  tokenAfterOwnTraversals = null;
  if (listening) {
    listening = false;
    window.removeEventListener("popstate", handlePopState);
  }
}
