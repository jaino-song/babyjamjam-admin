"use client";

import { useEffect } from "react";

/** Registers the service worker so a failed page load can fall back to the offline page. */
export function registerOfflineServiceWorker(nodeEnv: string | undefined = process.env.NODE_ENV): void {
  if (nodeEnv !== "production") return;
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  // Best effort: without the worker the app behaves as before.
  void navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => undefined);
}

export function ServiceWorkerRegistration() {
  useEffect(() => {
    registerOfflineServiceWorker();
  }, []);
  return null;
}
