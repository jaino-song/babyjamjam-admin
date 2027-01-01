"use client";

import { useRouteBodyClass } from "@/components/app/root/use-route-body-class";

/** Body class that gives the notification route the same full-height geometry as the /all route. */
const NOTIFICATION_ROUTE_BODY_CLASS = "mobile-all-route";

export function useNotificationRouteBody(): void {
  useRouteBodyClass(NOTIFICATION_ROUTE_BODY_CLASS);
}
