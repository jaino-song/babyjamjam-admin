"use client";

import { useRouteBodyClass } from "@/components/app/root/use-route-body-class";

/** Body class that scopes the dashboard route's shell geometry in redesign.css. */
const DASHBOARD_ROUTE_BODY_CLASS = "mobile-dashboard-route";

export function useDashboardRouteBody(): void {
  useRouteBodyClass(DASHBOARD_ROUTE_BODY_CLASS);
}
