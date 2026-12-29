import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import SelectBranchPage from "./page";
import LogoutPage from "@/app/logout/page";

const mockReplace = jest.fn();
const mockBranches = jest.fn();
const mockSelect = jest.fn();
const mockLogout = jest.fn();
const mockRouter = { replace: mockReplace, push: jest.fn() };

jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => new URLSearchParams(),
}));
jest.mock("./actions", () => ({ getUserBranches: () => mockBranches(), setCurrentBranch: () => mockSelect() }));
jest.mock("@/app/logout/actions", () => ({ logout: () => mockLogout() }));
jest.mock("@/lib/auth/authority-state", () => ({ resetAuthorityState: jest.fn() }));
jest.mock("@/lib/notifications/push-endpoint", () => ({ getCurrentPushEndpoint: jest.fn() }));

let queryClient: QueryClient;
beforeEach(() => {
  jest.clearAllMocks();
  queryClient = new QueryClient();
  mockBranches.mockReturnValue(new Promise(() => {}));
  mockLogout.mockReturnValue(new Promise(() => {}));
  mockSelect.mockReturnValue(new Promise(() => {}));
});
afterEach(() => queryClient.clear());

function renderBranches() {
  return render(<QueryClientProvider client={queryClient}><SelectBranchPage /></QueryClientProvider>);
}

it("renders a neutral frame with the ready chooser's slots and no visible spinner, text or controls while branches load", () => {
  const { container } = renderBranches();
  const status = screen.getByRole("status", { name: "지점 불러오는 중" });
  expect(status).toHaveAttribute("data-slot", "loading-state");
  expect(status.parentElement).toHaveClass("sr-only");
  expect(status.querySelector(".sr-only")).toHaveTextContent("지점 불러오는 중");
  expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();

  const slot = (name: string) => container.querySelector(`[data-component="${name}"]`);
  const header = slot("desktop_select-branch_header");
  expect(header).toHaveAttribute("aria-hidden", "true");
  expect(header).toHaveAttribute("inert");
  expect(header).toHaveClass("invisible");
  expect(slot("desktop_select-branch_title")?.textContent).toBe("\u00a0");
  expect(slot("desktop_select-branch_subtitle")?.textContent).toBe("");
  expect(slot("desktop_select-branch_content")?.children).toHaveLength(2);
  expect(slot("desktop_select-branch_list")).toHaveClass("flex-1", "overflow-y-auto");
  const pagination = slot("desktop_select-branch_content_pagination");
  expect(pagination).toHaveAttribute("aria-hidden", "true");
  expect(pagination).toHaveAttribute("inert");
  expect(pagination).toHaveClass("invisible", "mt-auto");
  expect(slot("desktop_select-branch_content_pagination_navigation_position")).toHaveClass("min-w-[8ch]", "text-center");
  expect(container.textContent?.replace(/\u00a0|지점 불러오는 중/g, "")).toBe("");
});

it("keeps the chooser's header, list and pagination slots in place from pending through ready", async () => {
  mockBranches.mockResolvedValue({ success: true, branches: [
    { id: "a", name: "강남점", slug: "a", role: "admin", description: null },
    { id: "b", name: "송도점", slug: "b", role: "admin", description: null },
  ] });
  const { container } = renderBranches();
  const content = container.querySelector('[data-component="desktop_select-branch_content"]');
  const header = container.querySelector('[data-component="desktop_select-branch_header"]');
  const list = container.querySelector('[data-component="desktop_select-branch_list"]');
  const pagination = container.querySelector('[data-component="desktop_select-branch_content_pagination"]');
  await screen.findByRole("button", { name: "강남점 지점 선택" });
  expect(container.querySelector('[data-component="desktop_select-branch_content"]')).toBe(content);
  expect(container.querySelector('[data-component="desktop_select-branch_header"]')).toBe(header);
  expect(container.querySelector('[data-component="desktop_select-branch_list"]')).toBe(list);
  expect(header).not.toHaveAttribute("aria-hidden");
  expect(header).not.toHaveClass("invisible");
  expect(container.querySelector('[data-component="desktop_select-branch_content_pagination"]')).toBe(pagination);
  expect(pagination).toHaveAttribute("data-slot", "pagination");
  expect(pagination).not.toHaveAttribute("aria-hidden");
  expect(pagination).not.toHaveAttribute("inert");
  expect(pagination).not.toHaveClass("invisible");
  const position = container.querySelector('[data-component="desktop_select-branch_content_pagination_navigation_position"]');
  expect(position).toHaveTextContent("1 / 1");
  expect(position).toHaveClass("min-w-[8ch]", "text-center");
  expect(screen.getByRole("heading", { name: "지점 선택" })).toBeInTheDocument();
});

it("preserves the empty-branch logout action while announcing that logout is pending", async () => {
  mockBranches.mockResolvedValue({ success: true, branches: [] });
  renderBranches();
  fireEvent.click(await screen.findByRole("button", { name: "로그아웃" }));
  const button = screen.getByRole("button", { name: "로그아웃 중" });
  expect(button).toBeDisabled();
  expect(button.querySelector('[data-slot="button-idle"]')).toHaveTextContent("로그아웃");
  expect(button.querySelector('[data-slot="button-idle"]')).toHaveClass("invisible");
  await waitFor(() => expect(mockLogout).toHaveBeenCalledTimes(1));
});

it("labels the spinner in the selected branch row", async () => {
  mockBranches.mockResolvedValue({ success: true, branches: [{ id: "qa-branch", name: "개발QA점", slug: "dev-qa", role: "owner", description: null }] });
  renderBranches();
  fireEvent.click(await screen.findByRole("button", { name: /개발QA점/ }));
  const status = screen.getByRole("status", { name: "지점 선택 중" });
  expect(status.querySelector(".sr-only")).toHaveTextContent("지점 선택 중");
  expect(status.closest("button")).toBeDisabled();
  await waitFor(() => expect(mockSelect).toHaveBeenCalledTimes(1));
});

it("keeps the logout route's spinner until logout completes and then navigates", async () => {
  let resolveLogout!: (result: { success: boolean }) => void;
  mockLogout.mockImplementation(() => new Promise((resolve) => { resolveLogout = resolve; }));
  render(<LogoutPage />);
  const status = screen.getByRole("status", { name: "로그아웃 중" });
  expect(status.querySelector(".sr-only")).toHaveTextContent("로그아웃 중");
  await waitFor(() => expect(mockLogout).toHaveBeenCalledTimes(1));
  await act(async () => resolveLogout({ success: true }));
  expect(mockReplace).toHaveBeenCalledWith("/login");
});

it("identifies the retry, login, refresh and logout controls with component paths and slots", async () => {
  mockBranches.mockResolvedValue({ success: false, error: "실패" });
  const { unmount } = renderBranches();
  const retry = await screen.findByRole("button", { name: "다시 시도" });
  expect(retry).toHaveAttribute("data-component", "desktop_select-branch_error_actions_retry");
  expect(retry).toHaveAttribute("data-slot", "retry");
  const login = screen.getByRole("button", { name: "로그인 페이지로 돌아가기" });
  expect(login).toHaveAttribute("data-component", "desktop_select-branch_error_actions_login");
  expect(login).toHaveAttribute("data-slot", "login");
  expect(retry.parentElement).toHaveAttribute("data-slot", "error-actions");
  unmount();

  mockBranches.mockResolvedValue({ success: true, branches: [] });
  renderBranches();
  const refresh = await screen.findByRole("button", { name: "새로고침" });
  expect(refresh).toHaveAttribute("data-component", "desktop_select-branch_empty-state_actions_refresh");
  expect(refresh).toHaveAttribute("data-slot", "refresh");
  const logoutButton = screen.getByRole("button", { name: "로그아웃" });
  expect(logoutButton).toHaveAttribute("data-component", "desktop_select-branch_empty-state_actions_logout");
  expect(logoutButton).toHaveAttribute("data-slot", "logout");
  expect(refresh.parentElement).toHaveAttribute("data-slot", "empty-actions");
});

it("disables the entrance animation and sizes the subtitle placeholder like the loaded subtitle in every state", async () => {
  const card = (c: HTMLElement) => c.querySelector('[data-component="desktop_select-branch_container"]');
  const pending = renderBranches();
  expect(card(pending.container)).not.toHaveClass("animate-scale-in");
  const placeholder = pending.container.querySelector('[data-component="desktop_select-branch_subtitle"]');
  expect(placeholder).toHaveAttribute("data-placeholder-text", "지점을 선택해 주세요.");
  expect(placeholder?.className).toContain("before:content-[attr(data-placeholder-text)]");
  expect(placeholder?.className).not.toContain("text-[0px]");
  expect(placeholder?.className).not.toContain("md:before:text-");
  expect(placeholder?.childNodes).toHaveLength(0);
  pending.unmount();

  for (const result of [
    { success: true, branches: [
      { id: "a", name: "강남점", slug: "a", role: "admin", description: null },
      { id: "b", name: "송도점", slug: "b", role: "admin", description: null },
    ] },
    { success: true, branches: [] },
    { success: false, error: "실패" },
  ]) {
    mockBranches.mockResolvedValue(result);
    const view = renderBranches();
    await waitFor(() => expect(view.container.querySelector('[data-component="desktop_select-branch_header"]')).not.toHaveClass("invisible"));
    expect(card(view.container)).not.toHaveClass("animate-scale-in");
    view.unmount();
  }
});
