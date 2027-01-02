"use client";

import { parse } from "cookie";
import { useSyncExternalStore } from "react";

import { safeStorageGetItem, safeStorageSetItem } from "@/lib/safe-storage";

const PREFIX = "bjj:layout-count:";
const MAX_HINT = 99;

/** Last item count a list had, kept only to reserve space while the next load is pending. */
export function readLayoutCountHint(key: string | null): number | null {
  if (key === null) return null;
  const stored = safeStorageGetItem("local", PREFIX + key);
  return stored !== null && /^\d{1,2}$/.test(stored) ? Number(stored) : null;
}

export function rememberLayoutCount(key: string | null, count: number): void {
  if (key === null || !Number.isInteger(count) || count < 0) return;
  const storageKey = PREFIX + key;
  const stored = String(Math.min(count, MAX_HINT));
  if (safeStorageGetItem("local", storageKey) !== stored) {
    safeStorageSetItem("local", storageKey, stored);
  }
}

function subscribe() {
  return () => {};
}

/** `null` on the server, during hydration, and when nothing was remembered. */
export function useLayoutCountHint(key: string | null): number | null {
  return useSyncExternalStore(subscribe, () => readLayoutCountHint(key), () => null);
}

function readSelectedBranchScope(): string | null {
  return parse(document.cookie).selected_branch_id || null;
}

export function useSelectedBranchScope(): string | null {
  return useSyncExternalStore(subscribe, readSelectedBranchScope, () => null);
}
