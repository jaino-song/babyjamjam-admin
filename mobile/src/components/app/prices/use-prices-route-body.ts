"use client";

import { useRouteBodyClass } from "@/components/app/root/use-route-body-class";

/** Body class that scopes the prices route's shell geometry in redesign.css. */
const PRICES_ROUTE_BODY_CLASS = "mobile-prices-route";

export function usePricesRouteBody(): void {
  useRouteBodyClass(PRICES_ROUTE_BODY_CLASS);
}
