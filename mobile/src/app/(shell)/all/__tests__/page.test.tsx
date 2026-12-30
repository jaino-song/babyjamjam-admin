import { fireEvent, render, screen, within } from "@testing-library/react";

import AllMenuPage from "../page";

type TestAuthUser = { id: string; name: string; role?: string; branchRole?: string | null };
let mockAuthUser: TestAuthUser | null | undefined = null;
let mockInitialUser: TestAuthUser | null = null;
let mockAuthFetching = false;
let mockAuthError = false;
const mockRefetchAuth = jest.fn();

jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({
    data: mockAuthUser,
    isPending: false,
    isLoading: false,
    isFetching: mockAuthFetching,
    isError: mockAuthError,
    refetch: mockRefetchAuth,
  }),
}));

jest.mock("@/hooks/useClients", () => ({
  useAllClients: () => ({ data: [], isLoading: false, isError: false, error: null }),
}));
jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({ data: [], isLoading: false, isError: false, error: null }),
}));
jest.mock("@/hooks/use-message-templates", () => ({
  useMessageTemplates: () => ({ data: [], isLoading: false, isError: false, error: null }),
}));
jest.mock("@/hooks/usePushNotification", () => ({
  usePushNotification: () => ({ isLoading: false, isSubscribed: false }),
}));
jest.mock("@/hooks/use-consultation-inquiries", () => ({
  useConsultationInquiries: () => ({ data: { total: 0 }, isLoading: false, isError: false, error: null }),
}));

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn() }),
  usePathname: () => "/all",
}));
jest.mock("@/providers/UserProvider", () => ({
  useInitialUser: () => mockInitialUser,
}));

function settingsGroup(): HTMLElement {
  const title = screen.getByText("설정", { selector: ".menu-group-title" });
  return title.closest(".menu-group") as HTMLElement;
}

describe("AllMenuPage 설정 group", () => {
  beforeEach(() => {
    mockAuthUser = null;
    mockInitialUser = null;
    mockAuthFetching = false;
    mockAuthError = false;
    mockRefetchAuth.mockClear();
  });

  it("places the main agent group first, above branch management", () => {
    render(<AllMenuPage />);
    const titles = screen.getAllByText(/^(메인|지점 관리|서비스 관리|설정)$/, { selector: ".menu-group-title" });
    expect(titles.map((title) => title.textContent)).toEqual(["메인", "지점 관리", "서비스 관리", "설정"]);
    const main = titles[0].closest(".menu-group") as HTMLElement;
    const links = within(main).getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAccessibleName(/에이전트/);
    expect(links[0]).toHaveAttribute("href", "/agent");
  });

  it("shows 공휴일 before 알림 설정 for a branch manager, linking to /holidays", () => {
    mockAuthUser = { id: "u1", name: "관리자", role: "staff", branchRole: "manager" };
    render(<AllMenuPage />);

    const group = settingsGroup();
    const link = within(group).getByRole("link", { name: /공휴일/ });
    expect(link).toHaveAttribute("href", "/holidays");

    const labels = within(group)
      .getAllByRole("link")
      .map((row) => row.textContent ?? "");
    const notificationIndex = labels.findIndex((text) => text.includes("알림 설정"));
    const holidaysIndex = labels.findIndex((text) => text.includes("공휴일"));
    expect(notificationIndex).toBeGreaterThanOrEqual(0);
    expect(holidaysIndex).toBe(notificationIndex - 1);
  });

  it("shows 공휴일 for a branch admin and an owner too", () => {
    mockAuthUser = { id: "u2", name: "지점장", role: "staff", branchRole: "admin" };
    const { unmount } = render(<AllMenuPage />);
    expect(within(settingsGroup()).getByText("공휴일")).toBeInTheDocument();
    unmount();

    mockAuthUser = { id: "u3", name: "오너", role: "owner", branchRole: null };
    render(<AllMenuPage />);
    expect(within(settingsGroup()).getByText("공휴일")).toBeInTheDocument();
  });

  it("keeps the holiday slot as a generic, noninteractive row for a branch member", () => {
    mockAuthFetching = true;
    const { rerender } = render(<AllMenuPage />);
    const group = settingsGroup();
    const notification = within(group).getByRole("link", { name: /알림 설정/ });
    const pendingRow = notification.previousElementSibling;
    expect(pendingRow).toHaveAttribute("data-slot", "menu-row-placeholder");
    expect(pendingRow).toHaveClass("menu-row");
    expect(group).not.toHaveTextContent(/공휴일|출시 예정/);

    mockAuthUser = { id: "u4", name: "직원", role: "staff", branchRole: "member" };
    mockAuthFetching = false;
    rerender(<AllMenuPage />);

    expect(settingsGroup()).toBe(group);
    expect(within(group).getByRole("link", { name: /알림 설정/ })).toBe(notification);
    expect(group.children).toHaveLength(3);
    const restrictedRow = notification.previousElementSibling as HTMLElement;
    expect(restrictedRow).toHaveClass("menu-row", "menu-row-static");
    expect(restrictedRow).toHaveTextContent("관리자 전용 설정");
    expect(restrictedRow).toHaveTextContent("권한 필요");
    expect(restrictedRow.matches("a, button, [tabindex], [href]")).toBe(false);
    expect(within(restrictedRow).queryByRole("link")).not.toBeInTheDocument();
    expect(within(restrictedRow).queryByRole("button")).not.toBeInTheDocument();
    expect(group).not.toHaveTextContent("공휴일");
    expect(group.querySelector('[href="/holidays"], [data-component*="holiday"]')).toBeNull();
  });

  it("reserves owner rows and the branch switch during refetch, then reflects a revoked role", () => {
    const owner = { id: "u1", name: "관리자", role: "owner" };
    mockAuthUser = undefined;
    mockInitialUser = owner;
    mockAuthFetching = true;
    const { rerender } = render(<AllMenuPage />);
    const group = settingsGroup();
    const logout = screen.getByRole("button", { name: "로그아웃" });
    const ownerLinks = () => within(group).getAllByRole("link", { name: /오너 관리자|홈페이지 관리/ });
    const branchSwitch = logout.previousElementSibling;
    expect(group.children).toHaveLength(5);
    expect(branchSwitch).toBeDisabled();

    mockAuthUser = owner;
    mockAuthFetching = false;
    rerender(<AllMenuPage />);
    expect(ownerLinks().map((link) => link.getAttribute("href"))).toEqual(["/system-admin", "/website-admin"]);
    expect(screen.getByRole("button", { name: "지점 변경" })).toBe(branchSwitch);

    mockAuthFetching = true;
    rerender(<AllMenuPage />);
    expect(settingsGroup()).toBe(group);
    expect(group.children).toHaveLength(5);
    expect(Array.from(group.children).slice(-2).every((row) =>
      row.matches('.menu-row[data-slot="menu-row-placeholder"][aria-hidden="true"]'),
    )).toBe(true);
    expect(group).not.toHaveTextContent(/오너 관리자|홈페이지 관리|공휴일/);
    expect(group.querySelector('[href="/system-admin"], [href="/website-admin"], [href="/holidays"]')).toBeNull();
    expect(screen.queryByText("지점 변경")).not.toBeInTheDocument();
    expect(logout.previousElementSibling).toBe(branchSwitch);
    expect(branchSwitch).toHaveClass("branch-switch-btn");
    expect(branchSwitch).toBeDisabled();
    expect(branchSwitch).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByRole("button", { name: "지점 변경" })).not.toBeInTheDocument();

    mockAuthFetching = false;
    rerender(<AllMenuPage />);
    expect(group.children).toHaveLength(5);
    expect(ownerLinks()).toHaveLength(2);
    expect(screen.getByRole("button", { name: "지점 변경" })).toBe(branchSwitch);

    mockAuthFetching = true;
    rerender(<AllMenuPage />);
    mockAuthFetching = false;
    mockAuthUser = { ...owner, role: "staff", branchRole: "member" };
    rerender(<AllMenuPage />);
    expect(group.children).toHaveLength(3);
    expect(group).not.toHaveTextContent(/오너 관리자|홈페이지 관리|공휴일/);
    expect(logout.previousElementSibling).toBe(group);
    expect(screen.queryByText("지점 변경")).not.toBeInTheDocument();
  });

  it("reserves neutral menu rows until the current access check resolves", () => {
    mockAuthUser = { id: "u1", name: "관리자", role: "staff", branchRole: "manager" };
    mockAuthFetching = true;
    const { container, rerender } = render(<AllMenuPage />);
    const notification = screen.getByRole("link", { name: /알림 설정/ });

    expect(screen.queryByText("공휴일")).not.toBeInTheDocument();
    expect(screen.queryByText("발송 자동화")).not.toBeInTheDocument();
    expect(container.querySelectorAll('[data-slot="menu-row-placeholder"]')).toHaveLength(2);
    expect(notification.previousElementSibling).toHaveAttribute("data-slot", "menu-row-placeholder");

    mockAuthFetching = false;
    rerender(<AllMenuPage />);
    expect(notification.previousElementSibling).toBe(screen.getByRole("link", { name: /공휴일/ }));
    expect(screen.getByRole("link", { name: /발송 자동화/ })).toBeInTheDocument();
  });

  it("offers a retry when access cannot be confirmed and keeps protected entries out of the menu", () => {
    mockAuthUser = { id: "u1", name: "관리자", role: "owner" };
    mockInitialUser = mockAuthUser;
    mockAuthError = true;
    render(<AllMenuPage />);

    expect(screen.queryByText("발송 자동화")).not.toBeInTheDocument();
    expect(screen.queryByText("공휴일")).not.toBeInTheDocument();
    expect(screen.queryByText("오너 관리자")).not.toBeInTheDocument();
    expect(screen.queryByText("홈페이지 관리")).not.toBeInTheDocument();
    expect(screen.queryByText("지점 변경")).not.toBeInTheDocument();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("메뉴 접근 권한을 확인하지 못했습니다");
    fireEvent.click(within(alert).getByRole("button", { name: /다시 시도/ }));
    expect(mockRefetchAuth).toHaveBeenCalledTimes(1);
  });
});
