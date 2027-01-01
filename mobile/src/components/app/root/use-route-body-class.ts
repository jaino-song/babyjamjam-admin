"use client";

import { useEffect } from "react";

/** Applies a route-scoped class to `document.body` while the calling screen is mounted. */
export function useRouteBodyClass(className: string): void {
  useEffect(() => {
    document.body.classList.add(className);
    return () => {
      document.body.classList.remove(className);
    };
  }, [className]);
}
