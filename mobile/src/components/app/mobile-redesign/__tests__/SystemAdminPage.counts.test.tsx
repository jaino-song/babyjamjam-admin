import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";

import * as systemApi from "@/lib/api/system-admin";

import { SystemAdminPage } from "../SystemAdminPage";

let mockParams = new URLSearchParams("section=branches");
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  useSearchParams: () => mockParams,
}));
jest.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: jest.fn() }) }));
jest.mock("@/components/app/mobile-redesign/primitives", () => ({ MobileSectionNav: () => null }));
jest.mock("@/components/app/mobile-redesign/sliding-card", () => ({
  SlidingCard: ({ list }: { list: ReactNode }) => <div>{list}</div>,
}));
jest.mock("@/lib/api/system-admin", () => ({
  getSystemAdminBranchRequests: jest.fn(), getSystemAdminUsers: jest.fn(),
  createSystemAdminBranch: jest.fn(), updateSystemAdminBranch: jest.fn(),
  approveSystemAdminMessageSenderApproval: jest.fn(), approveSystemAdminUser: jest.fn(),
  rejectSystemAdminUser: jest.fn(), updateSystemAdminUserAccount: jest.fn(),
}));

const getBranches = jest.mocked(systemApi.getSystemAdminBranchRequests);
const getUsers = jest.mocked(systemApi.getSystemAdminUsers);

const branch = (id: string, name: string, approvalStatus: "pending" | "approved" | "not_requested"): systemApi.SystemAdminBranchRequest => ({
  id, name, slug: id, admin: null, region: "서울", district: null, address: null, phone: null, email: null,
  isActive: true, createdAt: null, updatedAt: null,
  messageSenderApproval: { approvalStatus, requestedAt: null, approvedAt: null, requestedBy: null },
});
const account: systemApi.SystemAdminUser = {
  id: "qa-user", email: "qa@example.invalid", name: "QA 계정", phone: "010", birthDate: "2000-01-01", profileImage: null, role: "manager",
  createdAt: "2026-11-01T00:00:00Z", emailVerified: true, authProvider: "email", kakaoId: null, branches: [],
  approvalStatus: "approved", requestedRole: "manager",
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><SystemAdminPage /></QueryClientProvider>);
}

const countOf = () => document.querySelector('[data-component$="header_title-row_count"]') as HTMLElement;
const chip = (name: RegExp) => screen.getByRole("button", { name });

beforeEach(() => {
  jest.resetAllMocks();
  mockParams = new URLSearchParams("section=branches");
});

describe("system admin list counts", () => {
  it("hides only the branch count digits until the list resolves, then shows 2", async () => {
    const pending = deferred<systemApi.SystemAdminBranchRequest[]>();
    getBranches.mockReturnValue(pending.promise);
    getUsers.mockResolvedValue([]);
    mount();

    // Title, search, filters, badge and the 개 unit are already in place; no "0" anywhere.
    const title = screen.getByRole("heading", { name: "지점 관리" });
    const badge = countOf();
    const search = screen.getByRole("textbox", { name: "지점 검색" });
    const chips = ["전체 지점", "메시지 신청", "승인 완료", "미신청"].map((label) => chip(new RegExp(`^${label}`)));
    expect(badge).toHaveTextContent("개");
    expect(within(badge).getByRole("status", { name: "개수를 불러오는 중" })).toBeInTheDocument();
    expect(badge.textContent).not.toMatch(/\d/);
    for (const filter of chips) {
      expect(filter.textContent).not.toMatch(/\d/);
      expect(within(filter).getByRole("status", { name: "개수를 불러오는 중" })).toBeInTheDocument();
    }
    expect(screen.queryByText("조건에 맞는 지점이 없습니다.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "지점 추가" })).toBeInTheDocument();

    await act(async () => pending.resolve([branch("b1", "강남점", "pending"), branch("b2", "서초점", "approved")]));

    await waitFor(() => expect(countOf()).toHaveTextContent("2개"));
    expect(screen.getByRole("heading", { name: "지점 관리" })).toBe(title);
    expect(countOf()).toBe(badge);
    expect(screen.getByRole("textbox", { name: "지점 검색" })).toBe(search);
    expect(chip(/^전체 지점/)).toBe(chips[0]);
    expect(chips[0]).toHaveTextContent("전체 지점 2");
    expect(chips[1]).toHaveTextContent("메시지 신청 1");
    expect(chips[2]).toHaveTextContent("승인 완료 1");
    expect(chips[3]).toHaveTextContent("미신청 0");
    expect(screen.queryByRole("status", { name: "개수를 불러오는 중" })).not.toBeInTheDocument();
  });

  it("hides only the account count digits until the list resolves, then shows 1", async () => {
    mockParams = new URLSearchParams("section=accounts");
    const pending = deferred<systemApi.SystemAdminUser[]>();
    getBranches.mockResolvedValue([]);
    getUsers.mockReturnValue(pending.promise);
    mount();

    const badge = countOf();
    const all = chip(/^전체/);
    expect(screen.getByRole("heading", { name: "계정 관리" })).toBeInTheDocument();
    expect(badge).toHaveTextContent("개");
    expect(badge.textContent).not.toMatch(/\d/);
    for (const label of ["가입 대기", "지점장", "매니저", "회원", "오너"]) {
      expect(chip(new RegExp(`^${label}`)).textContent).not.toMatch(/\d/);
    }
    expect(screen.queryByText("조건에 맞는 계정이 없습니다.")).not.toBeInTheDocument();

    await act(async () => pending.resolve([account]));

    await waitFor(() => expect(countOf()).toHaveTextContent("1개"));
    expect(countOf()).toBe(badge);
    expect(chip(/^전체/)).toBe(all);
    expect(all).toHaveTextContent("전체 1");
    expect(chip(/^매니저/)).toHaveTextContent("매니저 1");
    expect(chip(/^지점장/)).toHaveTextContent("지점장 0");
  });

  it("shows a real 0 only after a successful empty result", async () => {
    getBranches.mockResolvedValue([]);
    getUsers.mockResolvedValue([]);
    mount();

    expect(countOf().textContent).not.toMatch(/\d/);
    await waitFor(() => expect(countOf()).toHaveTextContent("0개"));
    expect(chip(/^전체 지점/)).toHaveTextContent("전체 지점 0");
    expect(screen.getByText("조건에 맞는 지점이 없습니다.")).toBeInTheDocument();
  });

  it("never reads a failed load as 0 and offers a retry that refetches once", async () => {
    getBranches.mockRejectedValueOnce(new Error("offline"));
    getUsers.mockResolvedValue([]);
    mount();

    expect(await screen.findByText("지점 정보를 불러오지 못했습니다.")).toBeInTheDocument();
    expect(countOf()).not.toHaveTextContent("0");
    expect(chip(/^전체 지점/).textContent).not.toMatch(/\d/);
    expect(screen.queryByText("조건에 맞는 지점이 없습니다.")).not.toBeInTheDocument();

    getBranches.mockResolvedValueOnce([branch("b1", "강남점", "pending"), branch("b2", "서초점", "approved")]);
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await waitFor(() => expect(countOf()).toHaveTextContent("2개"));
    expect(getBranches).toHaveBeenCalledTimes(2);
  });
});
