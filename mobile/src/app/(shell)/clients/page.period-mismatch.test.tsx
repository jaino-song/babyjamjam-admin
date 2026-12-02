import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";

import { useServiceRecordMissingClients } from "@/features/clients/hooks/use-clients";
import { useInfiniteClients } from "@/hooks/useInfiniteClients";
import type { Client } from "@/lib/client/types";
import ClientsPage from "./page";

jest.mock("next/navigation", () => ({
  useRouter: () => ({}),
  useSearchParams: () => ({ get: () => null }),
}));
jest.mock("@/features/clients/hooks/use-clients", () => ({
  useServiceRecordMissingClients: jest.fn(),
}));
jest.mock("@/hooks/useInfiniteClients", () => ({ useInfiniteClients: jest.fn() }));
jest.mock("@/hooks/useListInfiniteScroll", () => ({
  useListInfiniteScroll: () => ({ visibleCount: 10 }),
}));
jest.mock("@/components/app/clients/client-detail-controller", () => ({
  useClientDetailController: () => ({ detailClient: null }),
}));
jest.mock("@/components/app/clients/client-detail", () => ({
  GROUPS: [{ key: "active", title: "진행 중", counter: "명", match: () => true }],
}));
jest.mock("@/components/app/mobile-redesign/detail-sheet", () => ({
  MobileDetailSheet: ({ list }: { list: ReactNode }) => <>{list}</>,
  MobileSearchBar: () => null,
}));
jest.mock("@/components/app/mobile-redesign/ClientRegistrationPolicySettings", () => ({
  ClientRegistrationPolicySettings: () => null,
}));

const client: Client = {
  id: 1,
  name: "QA 고객",
  birthday: null,
  dueDate: null,
  birthDate: null,
  address: null,
  phone: null,
  primaryEmployee: null,
  secondaryEmployee: null,
  type: null,
  duration: null,
  fullPrice: null,
  grant: null,
  actualPrice: null,
  startDate: null,
  endDate: null,
  careCenter: false,
  voucherClient: false,
  breastPump: true,
  serviceStatus: "active",
  bookingConfirmedAt: null,
  eDocId: null,
  hasSigned: false,
  documentStatus: null,
  badges: [
    { key: "service_status", status: "active", label: "진행중" },
    { key: "breast_pump", status: "breastPump" },
  ],
};

const warningTitle = "서비스 기간 밖에 기록된 회차가 있어요";
const getRow = () => screen.getByRole("button", { name: /QA 고객/ });

function setClient(row: Client) {
  jest.mocked(useInfiniteClients).mockReturnValue({
    allClients: [row],
    allFilteredClients: [row],
    total: 1,
    isLoading: false,
    isFetching: false,
    isError: false,
  } as ReturnType<typeof useInfiniteClients>);
}

beforeEach(() => {
  jest.mocked(useServiceRecordMissingClients).mockReturnValue({
    data: {
      count: 1,
      items: [{ clientId: 1, clientName: "QA 고객", primaryEmployeeName: "QA 제공인력", unwrittenThroughSessionIndex: 1 }],
    },
    isLoading: false,
    isError: false,
  } as ReturnType<typeof useServiceRecordMissingClients>);
});

it("replaces both badges with the indicator and uses the same row in 기록지 미작성", () => {
  setClient({ ...client, servicePeriodMismatch: true });
  render(<ClientsPage />);

  for (const filter of ["전체 1", "기록지 미작성 1"]) {
    fireEvent.click(screen.getByRole("button", { name: filter }));
    const row = within(getRow());
    expect(row.getByRole("img", { name: warningTitle })).toHaveAttribute(
      "data-component",
      "mobile_clients_detail-sheet_stack_list-page_content_list-card_body_section_row_period-mismatch-warning",
    );
    expect(row.queryByText("진행중")).not.toBeInTheDocument();
    expect(row.queryByText("+1")).not.toBeInTheDocument();
  }
});

it("renders identical badge markup for false and for a missing field", () => {
  setClient({ ...client, servicePeriodMismatch: false });
  const view = render(<ClientsPage />);

  function expectBadges() {
    const row = within(getRow());
    expect(row.getByText("진행중")).toBeInTheDocument();
    expect(row.getByText("+1")).toBeInTheDocument();
    expect(row.queryByRole("img", { name: warningTitle })).not.toBeInTheDocument();
    return getRow().innerHTML;
  }

  const falseMarkup = expectBadges();
  setClient(client);
  view.rerender(<ClientsPage />);
  expect(expectBadges()).toBe(falseMarkup);
});
