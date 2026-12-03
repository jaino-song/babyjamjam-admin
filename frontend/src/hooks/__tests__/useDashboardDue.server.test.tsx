/** @jest-environment node */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToString } from "react-dom/server";

import { useDashboardDue } from "../useDashboardStats";

it("renders the dashboard hook with a server snapshot", () => {
  function DashboardProbe() {
    useDashboardDue("2026-06-10");
    return null;
  }

  expect(renderToString(
    <QueryClientProvider client={new QueryClient()}>
      <DashboardProbe />
    </QueryClientProvider>,
  )).toBe("");
});
