"use client";

import { useEffect, useMemo, useState } from "react";

import type { EformsignDocumentJobSummary } from "@/services/api";

import {
  type FailureHistoryProgress,
  failureSeenStorageKey,
  parseFailureOrdinal,
  readFailureHistory,
  readSeenFailureIds,
  writeFailureHistory,
  writeSeenFailureIds,
} from "./failure-seen-storage";

export const MAX_VISIBLE_FAILURE_POPUPS = 3;

export type FailurePopupEntry =
  | { key: string; kind: "session"; count: number }
  | { key: string; kind: "job"; jobId: string };

interface PopupState {
  /** sessionStorage key of the user+branch this state belongs to; null while either is unknown. */
  scope: string | null;
  /** The summary object the state was last derived from. */
  summary: EformsignDocumentJobSummary | undefined;
  /** False until the first summary of this scope has been seen. */
  initialized: boolean;
  /** Ids already announced, pruned to the ones the server still lists or that have an open popup. */
  seen: ReadonlySet<string>;
  popups: readonly FailurePopupEntry[];
  nextKey: number;
  historyByScope: ReadonlyMap<string, FailureHistoryProgress>;
}

const EMPTY_SET: ReadonlySet<string> = new Set();

function reduceSummary(
  state: PopupState,
  scope: string | null,
  summary: EformsignDocumentJobSummary | undefined,
): PopupState {
  let base = state;
  if (state.scope !== scope) {
    base = {
      scope,
      summary: undefined,
      initialized: false,
      seen: scope ? readSeenFailureIds(scope) : EMPTY_SET,
      popups: [],
      nextKey: state.nextKey,
      historyByScope: state.historyByScope,
    };
  }
  if (!scope || !summary) return { ...base, summary };

  const history = summary.failureHistory;
  const head = parseFailureOrdinal(history?.head);
  const known = base.historyByScope.get(scope);
  // A late versioned result cannot rewind history or introduce obsolete live announcements.
  if (head !== undefined && known && head < known.cursor) return { ...base, summary };

  const ids = summary.unresolvedJobIds ?? [];
  const unseen = ids.filter((id) => !base.seen.has(id));
  let nextKey = base.nextKey;
  const additions: FailurePopupEntry[] = [];

  if (!base.initialized) {
    if (unseen.length > 0) {
      additions.push({
        key: `session-${nextKey++}`,
        kind: "session",
        count: summary.unresolvedCount ?? ids.length,
      });
    }
  } else {
    for (const jobId of unseen) {
      additions.push({ key: `job-${nextKey++}`, kind: "job", jobId });
    }
  }

  // Popups persist until the user closes them (or the scope resets): a job missing from this
  // summary may merely have fallen outside the capped id window, so absence never removes one.
  const popups = [...base.popups, ...additions];

  // Prune the seen-set to what the server still lists so the stored set cannot grow without
  // bound, but keep every id that still has an open popup so it is never announced twice.
  const seen = new Set(ids);
  for (const entry of popups) if (entry.kind === "job") seen.add(entry.jobId);

  let historyByScope = base.historyByScope;
  if (head !== undefined && (!known || head > known.cursor)) {
    const previous = known ?? readFailureHistory(scope);
    let pendingCount = BigInt(0);
    if (previous && previous.cursor <= head) {
      const announced = new Set<bigint>();
      for (const id of unseen) {
        const ordinal = parseFailureOrdinal(history?.liveJobOrdinals?.[id]);
        if (ordinal !== undefined && previous.cursor < ordinal && ordinal <= head) {
          announced.add(ordinal);
        }
      }
      // Both the session banner and collapsed job popups announce their named ids.
      pendingCount = previous.pendingCount + (head - previous.cursor) - BigInt(announced.size);
    }
    historyByScope = new Map(historyByScope).set(scope, { cursor: head, pendingCount });
  }

  return {
    scope,
    summary,
    initialized: true,
    seen,
    popups,
    nextKey,
    historyByScope,
  };
}

interface UseDocumentJobFailurePopupsOptions {
  summary: EformsignDocumentJobSummary | undefined;
  userId: string | null;
  branchId: string | null;
}

/**
 * Decides which failure popups exist from summary snapshots. Seen live ids and
 * the history cursor belong to a single user, branch and browser session.
 *
 * - First summary of a page load with ids this session has not seen: ONE popup
 *   summarising them, instead of a burst of per-job popups.
 * - Any id that shows up later: one popup for that job.
 * - A popup stays until the user closes it or the user/branch scope changes; a job
 *   missing from a later summary (resolved elsewhere, or pushed out of the capped id
 *   window) never removes its popup.
 *
 * The state is derived while rendering, from the summary and the scope, so a
 * branch or user change can never show one render of the previous scope's popups.
 */
export function useDocumentJobFailurePopups({
  summary,
  userId,
  branchId,
}: UseDocumentJobFailurePopupsOptions) {
  const scope = userId && branchId ? failureSeenStorageKey(userId, branchId) : null;
  const [state, setState] = useState<PopupState>({
    scope: null,
    summary: undefined,
    initialized: false,
    seen: EMPTY_SET,
    popups: [],
    nextKey: 0,
    historyByScope: new Map(),
  });

  let current = state;
  if (state.scope !== scope || state.summary !== summary) {
    current = reduceSummary(state, scope, summary);
    setState(current);
  }

  useEffect(() => {
    if (current.scope && current.initialized) writeSeenFailureIds(current.scope, current.seen);
  }, [current.scope, current.initialized, current.seen]);

  const history = scope ? current.historyByScope.get(scope) : undefined;
  useEffect(() => {
    if (scope && history) writeFailureHistory(scope, history);
  }, [scope, history]);

  const dismissHistory = () => {
    setState((prev) => {
      if (!scope || scope !== prev.scope) return prev;
      const progress = prev.historyByScope.get(scope);
      if (!progress) return prev;
      const historyByScope = new Map(prev.historyByScope)
        .set(scope, { ...progress, pendingCount: BigInt(0) });
      return { ...prev, historyByScope };
    });
  };

  const dismiss = (key: string) => {
    setState((prev) => ({ ...prev, popups: prev.popups.filter((entry) => entry.key !== key) }));
  };

  /** Drop every popup that is only represented by the "N건 더 보기" collapse. */
  const dismissHidden = () => {
    setState((prev) => ({ ...prev, popups: prev.popups.slice(0, MAX_VISIBLE_FAILURE_POPUPS) }));
  };

  const { popups } = current;
  const visible = useMemo(() => popups.slice(0, MAX_VISIBLE_FAILURE_POPUPS), [popups]);
  const hiddenCount = Math.max(0, popups.length - MAX_VISIBLE_FAILURE_POPUPS);
  const jobIds = useMemo(
    () => popups.flatMap((entry) => (entry.kind === "job" ? [entry.jobId] : [])),
    [popups],
  );

  return { visible, hiddenCount, jobIds, dismiss, dismissHidden, historyCount: history?.pendingCount, dismissHistory };
}
