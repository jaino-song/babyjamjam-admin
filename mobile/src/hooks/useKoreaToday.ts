import { useEffect, useState } from "react";

import { isoDateInKorea } from "@/lib/date/business-days";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const KOREA_OFFSET_MS = 9 * HOUR_MS;

/** A Date inside the current calendar day in Korea. The value is replaced when that day changes. */
export function useKoreaToday(): Date {
  const [today, setToday] = useState(() => new Date());

  useEffect(() => {
    let timeout: number | undefined;

    function refresh() {
      const now = new Date();
      const koreaDate = isoDateInKorea(now);
      setToday((previous) => (isoDateInKorea(previous) === koreaDate ? previous : now));

      const koreaTime = now.getTime() + KOREA_OFFSET_MS;
      const nextMidnight = (Math.floor(koreaTime / DAY_MS) + 1) * DAY_MS;
      window.clearTimeout(timeout);
      timeout = window.setTimeout(refresh, nextMidnight - koreaTime);
    }

    function onVisibilityChange() {
      if (document.visibilityState === "visible") {
        refresh();
      }
    }

    refresh();
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", refresh);

    return () => {
      window.clearTimeout(timeout);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", refresh);
    };
  }, []);

  return today;
}
