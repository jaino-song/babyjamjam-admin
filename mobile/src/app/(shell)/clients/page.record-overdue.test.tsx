import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";

import { useServiceRecordMissingClients } from "@/features/clients/hooks/use-clients";
import { useInfiniteClients } from "@/hooks/useInfiniteClients";
import type { Client } from "@/lib/client/types";

import ClientsPage from "./page";

const mockController = jest.fn(() => ({ detailClient: null }));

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
  get useClientDetailController() { return mockController; },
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

const getRow = () => screen.getByRole("button", { name: /QA 고객/ });
const badgeSelector = '[data-component$="_row_badges"]';
const clientWithMismatch: Client = {
  ...client,
  badges: [
    ...(client.badges ?? []),
    { key: "contract_info_mismatch", status: "review", label: "정보 불일치", tone: "warning" },
  ],
};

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
  mockController.mockClear();
  jest.mocked(useServiceRecordMissingClients).mockReturnValue({
    data: {
      count: 1,
      items: [{ clientId: 1, clientName: "QA 고객", primaryEmployeeName: "QA 제공인력", unwrittenThroughSessionIndex: 1 }],
    },
    isLoading: false,
    isError: false,
  } as ReturnType<typeof useServiceRecordMissingClients>);
});

const recordIncompleteClient: Client = {
  ...client,
  serviceStatus: "completed",
  serviceRecordOverdue: true,
  badges: [
    { key: "service_status", status: "recordIncomplete", label: "기록 미완료", tone: "warning" },
    { key: "breast_pump", status: "breastPump" },
  ],
};

it("shows the 기록 미완료 badge in the warning tone with no overdue icon, and still selects the row when tapped", () => {
  setClient({
    ...recordIncompleteClient,
    badges: [
      ...(recordIncompleteClient.badges ?? []),
      { key: "contract_info_mismatch", status: "review", label: "정보 불일치", tone: "warning" },
    ],
  });
  render(<ClientsPage />);

  const row = getRow();
  expect(row.querySelector(badgeSelector)).toHaveTextContent("기록 미완료+2");
  expect(row.querySelector(".list-avatar")).toHaveClass("av-orange");
  expect(within(row).queryByRole("img")).not.toBeInTheDocument();
  expect(row.querySelector('[data-component$="_record-overdue-warning"]')).not.toBeInTheDocument();
  expect(row).not.toHaveTextContent("제공기록지가 완료되지 않았습니다");

  expect(mockController).toHaveBeenLastCalledWith(expect.objectContaining({ client: null }));
  fireEvent.click(row);
  expect(mockController).toHaveBeenLastCalledWith(expect.objectContaining({
    client: expect.objectContaining({ id: 1 }),
  }));
});

it("shows 기록 미완료 even when the server badge list still says 완료", () => {
  setClient({
    ...recordIncompleteClient,
    badges: [{ key: "service_status", status: "completed", label: "완료" }],
  });
  render(<ClientsPage />);

  const row = getRow();
  expect(row.querySelector(badgeSelector)).toHaveTextContent("기록 미완료");
  expect(row).not.toHaveTextContent("완료+");
  expect(row.querySelector(".list-avatar")).toHaveClass("av-orange");
});

it("keeps a normal completed row as 완료 in the green tone", () => {
  setClient({
    ...client,
    serviceStatus: "completed",
    serviceRecordOverdue: false,
    badges: [{ key: "service_status", status: "completed", label: "완료" }],
  });
  render(<ClientsPage />);

  const row = getRow();
  expect(row.querySelector(badgeSelector)).toHaveTextContent("완료");
  expect(row.querySelector(badgeSelector)).not.toHaveTextContent("기록 미완료");
  expect(row.querySelector(".list-avatar")).toHaveClass("av-green");
  expect(within(row).queryByRole("img")).not.toBeInTheDocument();
});

it("gives the period mismatch indicator priority when all three signals apply", () => {
  setClient({ ...clientWithMismatch, servicePeriodMismatch: true, serviceRecordOverdue: true });
  render(<ClientsPage />);

  const row = within(getRow());
  expect(row.getByRole("img", { name: "서비스 기간 밖에 기록된 회차가 있어요" })).toBeInTheDocument();
  expect(row.queryByRole("img", { name: "제공기록지가 완료되지 않았습니다" })).not.toBeInTheDocument();
  expect(getRow().querySelector(badgeSelector)).not.toBeInTheDocument();
});

it("keeps the service status and includes the contract mismatch in the badge overflow without either warning", () => {
  setClient(clientWithMismatch);
  render(<ClientsPage />);

  const row = getRow();
  expect(row.querySelector(badgeSelector)).toHaveTextContent("진행중+2");
  expect(within(row).queryByRole("img")).not.toBeInTheDocument();
});

it("renders identical badge markup when the overdue flag is false or absent", () => {
  setClient({ ...client, serviceRecordOverdue: false });
  const view = render(<ClientsPage />);

  function expectBadges() {
    const row = getRow();
    const badges = row.querySelector(badgeSelector);
    expect(badges).toHaveTextContent("진행중");
    expect(badges).toHaveTextContent("+1");
    expect(within(row).queryByRole("img", { name: "제공기록지가 완료되지 않았습니다" })).not.toBeInTheDocument();
    return row.outerHTML;
  }

  const falseMarkup = expectBadges();
  setClient(client);
  view.rerender(<ClientsPage />);
  expect(expectBadges()).toBe(falseMarkup);
});
