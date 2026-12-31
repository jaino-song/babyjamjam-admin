import type { Page } from "@playwright/test";

import type { DashboardDueData } from "../../src/hooks/useDashboardDue";
import type { PaginatedResponse } from "../../src/lib/client/types";

export type DashboardDueRow = DashboardDueData["rows"][number];

type DashboardDueResponse = Omit<DashboardDueData, "rows"> &
  PaginatedResponse<DashboardDueRow> & { windowBusinessDays: number };

interface DashboardDueSummaryOverrides {
  asOf?: string;
  stats?: Partial<DashboardDueData["stats"]>;
  counts?: DashboardDueData["counts"];
  total?: number;
  totalPages?: number;
}

interface DashboardDueFixtureOptions extends DashboardDueSummaryOverrides {
  pages?: DashboardDueRow[][];
  status?: number;
  waitFor?: Promise<void>;
}

function buildDashboardDueResponse(
  rows: DashboardDueRow[],
  {
    asOf = "2026-06-10",
    stats,
    counts,
    total = rows.length,
    totalPages,
  }: DashboardDueSummaryOverrides,
): DashboardDueResponse {
  const limit = 100;
  const starting = rows.filter(({ due }) => due.group === "starting").length;

  return {
    asOf,
    windowBusinessDays: 3,
    stats: {
      activeClients: 0,
      contractsPendingSignature: 0,
      contractsNotSent: 0,
      upcomingThisMonth: 0,
      upcomingNextMonth: 0,
      ...stats,
    },
    counts: counts ?? { starting, ending: rows.length - starting, total: rows.length },
    data: rows,
    total,
    page: 1,
    limit,
    totalPages: totalPages ?? Math.ceil(total / limit),
  };
}

export async function installDashboardDueFixture(
  page: Page,
  { pages, status = 200, waitFor, ...overrides }: DashboardDueFixtureOptions = {},
): Promise<void> {
  const response = buildDashboardDueResponse(pages?.flat() ?? [], {
    totalPages: pages && pages.length > 1 ? pages.length : undefined,
    ...overrides,
  });

  await page.route("**/api/dashboard/due*", async (route) => {
    await waitFor;
    if (status !== 200) {
      await route.fulfill({ status, json: { message: "Dashboard due fixture failure" } });
      return;
    }

    const pageNumber = Number(new URL(route.request().url()).searchParams.get("page") ?? 1);
    const data = pages?.[pageNumber - 1] ?? [];
    await route.fulfill({ status, json: { ...response, page: pageNumber, data } });
  });
}
