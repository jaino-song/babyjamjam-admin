import { fireEvent, render, screen } from "@testing-library/react";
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
  useListInfiniteScroll: () => ({ visibleCount: 50 }),
}));
jest.mock("@/components/app/clients/client-detail-controller", () => ({
  useClientDetailController: () => ({ detailClient: null }),
}));
// The real group list: the chips, their order and their membership are what is under test.
jest.mock("@/components/app/clients/client-detail", () => ({
  GROUPS: jest.requireActual("@/components/app/clients/client-detail").GROUPS,
}));
jest.mock("@/components/app/mobile-redesign/detail-sheet", () => ({
  MobileDetailSheet: ({ list }: { list: ReactNode }) => <>{list}</>,
  MobileSearchBar: () => null,
}));
jest.mock("@/components/app/mobile-redesign/ClientRegistrationPolicySettings", () => ({
  ClientRegistrationPolicySettings: () => null,
}));

function makeClient(id: number, name: string, serviceStatus: Client["serviceStatus"], extra: Partial<Client> = {}): Client {
  return {
    id,
    name,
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
    breastPump: false,
    serviceStatus,
    bookingConfirmedAt: null,
    eDocId: null,
    hasSigned: false,
    documentStatus: null,
    ...extra,
  };
}

const incomplete = (id: number, name: string) =>
  makeClient(id, name, "completed", {
    serviceRecordOverdue: true,
    badges: [{ key: "service_status", status: "recordIncomplete", label: "기록 미완료", tone: "warning" }],
  });

const clients: Client[] = [
  makeClient(1, "진행 고객", "active"),
  makeClient(2, "대기 고객", "waiting"),
  makeClient(3, "중단 고객", "terminated"),
  makeClient(4, "교체 고객", "replacement_requested"),
  makeClient(5, "예약 전 고객", "pre_booking"),
  makeClient(6, "완료 고객", "completed", { serviceRecordOverdue: false }),
  makeClient(7, "완료 고객 둘", "completed"),
  incomplete(8, "미완료 고객 하나"),
  incomplete(9, "미완료 고객 둘"),
  incomplete(10, "미완료 고객 셋"),
];

function setClients(rows: Client[]) {
  jest.mocked(useInfiniteClients).mockReturnValue({
    allClients: rows,
    allFilteredClients: rows,
    total: rows.length,
    isLoading: false,
    isFetching: false,
    isError: false,
  } as ReturnType<typeof useInfiniteClients>);
}

function pills() {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('[data-component$="_pill"]')).map((pill) => ({
    label: pill.firstChild?.textContent?.trim() ?? "",
    count: Number(pill.querySelector(".count")?.textContent),
    pill,
  }));
}

function pill(label: string) {
  const found = pills().find((item) => item.label === label);
  if (!found) throw new Error(`no chip ${label}`);
  return found;
}

function rowNames() {
  return Array.from(document.querySelectorAll(".section-block .list-name")).map((node) => node.textContent);
}

beforeEach(() => {
  jest.mocked(useServiceRecordMissingClients).mockReturnValue({
    data: { count: 0, items: [] },
    isLoading: false,
    isError: false,
  } as unknown as ReturnType<typeof useServiceRecordMissingClients>);
  setClients(clients);
});

describe("기록 미완료 chip", () => {
  it("sits right before 완료 and shows how many clients are in that state", () => {
    render(<ClientsPage />);

    const labels = pills().map((item) => item.label);
    expect(labels.indexOf("기록 미완료")).toBe(labels.indexOf("완료") - 1);
    expect(pill("기록 미완료").count).toBe(3);
  });

  it("filters the list to the clients whose end date passed with an incomplete record", () => {
    render(<ClientsPage />);
    fireEvent.click(pill("기록 미완료").pill);

    expect(pill("기록 미완료").pill).toHaveAttribute("aria-pressed", "true");
    expect(rowNames()).toEqual(["미완료 고객 하나", "미완료 고객 둘", "미완료 고객 셋"]);
  });

  it("keeps those clients out of the 완료 chip and its list", () => {
    render(<ClientsPage />);

    expect(pill("완료").count).toBe(2);
    fireEvent.click(pill("완료").pill);
    expect(rowNames()).toEqual(["완료 고객", "완료 고객 둘"]);
  });

  it("counts every client in exactly one status chip, so the chips add up to 전체", () => {
    render(<ClientsPage />);

    const all = pill("전체").count;
    const statusChips = pills().filter((item) => !["전체", "계약서 필요", "기록지 미작성"].includes(item.label));
    expect(all).toBe(clients.length);
    expect(statusChips.reduce((sum, item) => sum + item.count, 0)).toBe(all);
    expect(pill("진행중").count).toBe(1);
    expect(rowNames()).toHaveLength(clients.length);
  });

  it("does not put an incomplete-record client under 진행중", () => {
    render(<ClientsPage />);
    fireEvent.click(pill("진행중").pill);

    expect(rowNames()).toEqual(["진행 고객"]);
  });

  it("shows the badge on the row in the list for all clients", () => {
    render(<ClientsPage />);

    const row = screen.getByRole("button", { name: /미완료 고객 하나/ });
    expect(row.querySelector('[data-component$="_row_badges"]')).toHaveTextContent("기록 미완료");
    expect(row.querySelector(".list-avatar")).toHaveClass("av-orange");
  });
});
