"use client";

import { useCallback } from "react";

import { rememberLayoutCount, useLayoutCountHint, useSelectedBranchScope } from "@/lib/layout-count-hint";

/** Rows to reserve for the "예정" zone while it loads, from the last successful load on this device and branch. */
export function useUpcomingRowsHint(): { skeletonRows: number; remember: (count: number) => void } {
  const branchScope = useSelectedBranchScope();
  const key = branchScope === null ? null : `messages-upcoming:${branchScope}`;
  const hint = useLayoutCountHint(key);
  const remember = useCallback((count: number) => rememberLayoutCount(key, count), [key]);

  return { skeletonRows: Math.min(hint ?? 0, 6), remember };
}
