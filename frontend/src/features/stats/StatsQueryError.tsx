"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { useStatsRetry } from "./StatsRetryScope";

interface StatsQueryErrorProps {
  dataComponent: string;
  /** The server render ended with at least one failed request. Always rendered, so recovery keeps its height. */
  failed: boolean;
  /**
   * Keep the banner's row in every state, also while the requests are still loading and when none fails.
   * A page that streams its data uses this so a failure that arrives later fills a row that was already
   * there instead of pushing the content down.
   */
  reserveRow?: boolean;
}

export function StatsQueryError({ dataComponent, failed, reserveRow = false }: StatsQueryErrorProps) {
  const router = useRouter();
  const [isRetrying, startTransition] = useTransition();
  const scope = useStatsRetry();
  // Inside a retry scope only the requests that are still failed are retried, and the banner
  // clears once none is left. Elsewhere the whole route refreshes and the server decides.
  const active = failed && (scope ? scope.hasFailures : true);

  const [wasShown, setWasShown] = useState(active);
  if (active && !wasShown) setWasShown(true);

  if (!active) {
    if (!wasShown && !reserveRow) return null;
    // The banner was on screen (or its row is reserved) and there is no failure now. The alert leaves the accessibility
    // tree but its row keeps the exact same box, so the period selector and the cards below
    // never move on recovery.
    return (
      <div
        aria-hidden="true"
        inert
        data-component={`${dataComponent}_reserved`}
        data-slot="query-error-reserved"
        className="invisible"
      >
        <QueryErrorState
          dataComponent={`${dataComponent}_reserved_state`}
          size="inline"
          title="통계를 불러오지 못했습니다"
          onRetry={() => undefined}
        />
      </div>
    );
  }

  return (
    <QueryErrorState
      dataComponent={dataComponent}
      size="inline"
      title="통계를 불러오지 못했습니다"
      isRetrying={scope ? scope.isAnyRetrying : isRetrying}
      onRetry={scope ? scope.retryAllFailed : () => startTransition(() => router.refresh())}
    />
  );
}
