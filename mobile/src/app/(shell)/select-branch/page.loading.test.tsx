import { readFileSync } from "node:fs";
import path from "node:path";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import SelectBranchPage from "./page";
import { getUserBranches, setCurrentBranch } from "./actions";

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }) }));
const mockUseInitialUser = jest.fn();
jest.mock("@/providers/UserProvider", () => ({ useInitialUser: () => mockUseInitialUser() }));
jest.mock("@/lib/auth/authority-state", () => ({ resetAuthorityState: jest.fn().mockResolvedValue(undefined) }));
jest.mock("@/lib/notifications/push-endpoint", () => ({ getCurrentPushEndpoint: jest.fn().mockResolvedValue(null) }));
jest.mock("@/app/(shell)/logout/actions", () => ({ logout: jest.fn(() => new Promise(() => {})) }));
jest.mock("./actions", () => ({ getUserBranches: jest.fn(), setCurrentBranch: jest.fn() }));

const branches = [{ id: "qa", name: "개발QA점", slug: "dev-qa", description: null, role: "owner" }];

function expectBusyButton(name: string, idleLabel: string) {
  const button = screen.getByRole("button", { name });
  expect(button).toBeDisabled();
  expect(button).toHaveAttribute("aria-busy", "true");
  expect(button).toHaveAttribute("data-loading", "");
  expect(button).toHaveClass("relative");
  const idle = button.querySelector('[data-slot="button-idle"]');
  expect(idle).toHaveAttribute("aria-hidden", "true");
  expect(idle).toHaveClass("contents", "invisible");
  expect(idle).toHaveTextContent(idleLabel);
  expect(button.querySelector('[data-slot="spinner"]')).not.toBeNull();
}

describe("branch route loading presentation", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseInitialUser.mockReturnValue(null);
    jest.mocked(getUserBranches).mockResolvedValue({ success: true, branches });
    jest.mocked(setCurrentBranch).mockReturnValue(new Promise(() => {}));
  });

  it("renders a neutral frame with the ready chooser's slots and no visible spinner, text or controls on cold load", () => {
    jest.mocked(getUserBranches).mockReturnValue(new Promise(() => {}));
    const { container } = render(<SelectBranchPage />);
    const status = screen.getByRole("status", { name: "지점 목록을 불러오는 중" });
    expect(status.parentElement).toHaveClass("sr-only");
    expect(screen.getByText("지점 목록을 불러오는 중")).toHaveClass("sr-only");
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();

    const slot = (name: string) => container.querySelector(`[data-component="mobile_select-branch_page_${name}"]`);
    expect(container.firstElementChild).toHaveAttribute("data-slot", "select-branch-page");
    for (const name of ["header", "actions"]) {
      expect(slot(name)).toHaveAttribute("aria-hidden", "true");
      expect(slot(name)).toHaveAttribute("inert");
      expect(slot(name)).toHaveClass("invisible");
    }
    expect(slot("list")).toHaveClass("branch-list");
    expect(slot("actions")?.children).toHaveLength(2);
    expect(slot("actions_confirm")).toHaveClass("branch-btn");
    expect(slot("actions_logout")).toHaveClass("logout-link");
    expect(container.textContent?.replace(/\u00a0|지점 목록을 불러오는 중/g, "")).toBe("");
  });

  it("keeps the header, list and actions in place from pending through ready", async () => {
    const { container } = render(<SelectBranchPage />);
    const slot = (name: string) => container.querySelector(`[data-component="mobile_select-branch_page_${name}"]`);
    const header = slot("header");
    const list = slot("list");
    await screen.findByRole("button", { name: "개발QA점으로 이동" });
    expect(slot("header")).toBe(header);
    expect(slot("list")).toBe(list);
    expect(header).not.toHaveAttribute("aria-hidden");
    expect(header).not.toHaveClass("invisible");
    expect(slot("actions")).not.toHaveClass("invisible");
    expect(screen.getByText("지점 선택")).toBeInTheDocument();
  });

  it("retains the selected branch label while showing a centered busy indicator", async () => {
    render(<SelectBranchPage />);
    fireEvent.click(await screen.findByRole("button", { name: "개발QA점으로 이동" }));
    expectBusyButton("이동 중", "개발QA점으로 이동");
    expect(screen.getByRole("button", { name: "로그아웃" })).toBeDisabled();
    await waitFor(() => expect(setCurrentBranch).toHaveBeenCalledWith("qa"));
  });

  it.each([[branches], [[]]])("shows a named Spinner for logout with populated or empty branches (%j)", async (rows) => {
    jest.mocked(getUserBranches).mockResolvedValue({ success: true, branches: rows });
    render(<SelectBranchPage />);
    fireEvent.click(await screen.findByRole("button", { name: "로그아웃" }));
    expectBusyButton("로그아웃 중", "로그아웃");
  });

  it("identifies the retry, login, refresh and logout controls with component paths and slots", async () => {
    jest.mocked(getUserBranches).mockResolvedValue({ success: false, error: "실패" });
    const { unmount } = render(<SelectBranchPage />);
    const retry = await screen.findByRole("button", { name: "다시 시도" });
    expect(retry).toHaveAttribute("data-component", "mobile_select-branch_page_error_actions_retry");
    expect(retry).toHaveAttribute("data-slot", "retry");
    const login = screen.getByRole("button", { name: "로그인 페이지로 돌아가기" });
    expect(login).toHaveAttribute("data-component", "mobile_select-branch_page_error_actions_login");
    expect(login).toHaveAttribute("data-slot", "login");
    expect(retry.parentElement).toHaveAttribute("data-component", "mobile_select-branch_page_error_actions");
    expect(retry.parentElement).toHaveAttribute("data-slot", "branch-actions");
    unmount();

    jest.mocked(getUserBranches).mockResolvedValue({ success: true, branches: [] });
    const empty = render(<SelectBranchPage />);
    const refresh = await screen.findByRole("button", { name: "새로고침" });
    expect(refresh).toHaveAttribute("data-component", "mobile_select-branch_page_actions_refresh");
    expect(refresh).toHaveAttribute("data-slot", "branch-btn");
    const logoutButton = screen.getByRole("button", { name: "로그아웃" });
    expect(logoutButton).toHaveAttribute("data-component", "mobile_select-branch_page_actions_logout");
    expect(logoutButton).toHaveAttribute("data-slot", "logout-link");
    empty.unmount();

    jest.mocked(getUserBranches).mockResolvedValue({ success: true, branches: [...branches, { ...branches[0], id: "b" }] });
    render(<SelectBranchPage />);
    const confirm = await screen.findByRole("button", { name: "개발QA점으로 이동" });
    expect(confirm).toHaveAttribute("data-component", "mobile_select-branch_page_actions_confirm");
    expect(confirm).toHaveAttribute("data-slot", "branch-btn");
  });

  it("keeps a long branch name accessible in full while bounding the confirm label to one line", async () => {
    const name = "가".repeat(58);
    jest.mocked(getUserBranches).mockResolvedValue({ success: true, branches: [{ ...branches[0], name }] });
    const { container } = render(<SelectBranchPage />);
    const confirm = await screen.findByRole("button", { name: `${name}으로 이동` });
    expect(confirm).toHaveClass("branch-btn");
    expect(confirm).toHaveTextContent(`${name}으로 이동`);
    expect(container.querySelector('[data-slot="branch-actions"]')?.children).toHaveLength(2);
    const css = readFileSync(path.join(process.cwd(), "src/components/app/mobile-redesign/redesign.css"), "utf8");
    const rule = css.match(/\n\.branch-btn \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/white-space:\s*nowrap/);
    expect(rule).toMatch(/overflow:\s*hidden/);
    expect(rule).toMatch(/text-overflow:\s*ellipsis/);
  });

  it("pairs each pending semantic class with a same-element slot", () => {
    jest.mocked(getUserBranches).mockReturnValue(new Promise(() => {}));
    mockUseInitialUser.mockReturnValue({ name: "A", email: "a@b.c" });
    const { container } = render(<SelectBranchPage />);
    for (const cls of ["branch-header", "branch-title", "branch-user", "branch-user-avatar", "branch-user-info", "branch-user-name", "branch-user-email", "branch-list", "branch-btn", "logout-link"]) {
      const el = container.querySelector(`.${cls}`);
      expect(el).toHaveAttribute("data-slot", cls);
    }
  });
});
