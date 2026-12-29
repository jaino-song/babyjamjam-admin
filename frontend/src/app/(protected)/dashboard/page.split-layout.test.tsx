import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import DashboardPage from "./page";

const mockSearchParams = new URLSearchParams("clientId=523");
jest.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ replace: jest.fn() }),
  useSearchParams: () => mockSearchParams,
  redirect: jest.fn(),
}));
jest.mock("@/hooks/useDashboardStats", () => ({
  useDashboardDue: () => ({
    data: {
      pages: [{
        asOf: "2026-06-10",
        windowBusinessDays: 3,
        stats: { activeClients: 1, contractsNotSent: 0, contractsPendingSignature: 0, upcomingThisMonth: 0, upcomingNextMonth: 0 },
        counts: { starting: 0, ending: 1, total: 1 },
        data: [{ id: 1, name: "QA-고객", serviceStatus: "active", due: { group: "ending", date: "2026-06-11", businessDaysLeft: 1 } }],
        total: 1, page: 1, limit: 50, totalPages: 1,
      }],
      pageParams: [1],
    },
    isError: false, isLoading: false, isFetching: false,
  }),
}));
jest.mock("@/providers/UserProvider", () => ({ useInitialUser: () => ({ id: "qa" }) }));
jest.mock("@/hooks/useClients", () => ({ useClient: jest.fn(() => ({})) }));
jest.mock("@/components/app/clients/ClientDetailPanel", () => ({
  ClientDetailPanel: ({ trailing }: { trailing: ReactNode }) => <>{trailing}</>,
}));

it("opts the dashboard split layout into the pre-hydration compact CSS so the first paint is already compact", () => {
  render(<DashboardPage />);
  const root = document.querySelector('[data-slot="split-layout"]')!;
  const track = document.querySelector('[data-slot="split-layout-track"]')!;
  expect(root).toHaveClass("max-[1280px]:block", "max-[1280px]:relative", "max-[1280px]:w-full", "max-[1280px]:overflow-hidden");
  expect(track).toHaveClass("max-[1280px]:flex", "max-[1280px]:h-full");
});
