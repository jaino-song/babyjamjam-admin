"use client";

import { useEffect, useEffectEvent, useRef } from "react";

const HISTORY_KEY = "__bjjLayer";

interface Layer {
  token: string;
  close: () => void;
}

/** Open layers that own a history entry, bottom first. The browser's Back closes the last one. */
const layers: Layer[] = [];
/** Traversals this module started itself; their popstate events close nothing. */
let ownTraversals = 0;
let listening = false;
let tokenSeed = 0;

function currentToken(): unknown {
  const state: unknown = window.history.state;
  return typeof state === "object" && state !== null
    ? (state as Record<string, unknown>)[HISTORY_KEY]
    : undefined;
}

function handlePopState() {
  if (ownTraversals > 0) {
    ownTraversals -= 1;
    return;
  }
  const top = layers.pop();
  if (top) top.close();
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

function pushLayer(close: () => void): string {
  tokenSeed += 1;
  const token = `${Date.now()}-${tokenSeed}`;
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

/** A layer closed by its own controls gives its history entry back, with those of the layers above it. */
function releaseLayer(token: string) {
  const index = layers.findIndex((layer) => layer.token === token);
  if (index === -1) return;
  const released = layers.splice(index);
  // After a navigation the entry on top is another page's; going back would undo that navigation.
  if (currentToken() === released.at(-1)?.token) {
    ownTraversals += 1;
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
 * Pass `isOpen` only for layers opened by an interaction. A layer that is open
 * because of the URL (a deep link) already has its own entry.
 */
export function useBackClosesLayer(isOpen: boolean, onClose: () => void) {
  const tokenRef = useRef<string | null>(null);
  const releaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const close = useEffectEvent(() => {
    tokenRef.current = null;
    onClose();
  });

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
  if (listening) {
    listening = false;
    window.removeEventListener("popstate", handlePopState);
  }
}
