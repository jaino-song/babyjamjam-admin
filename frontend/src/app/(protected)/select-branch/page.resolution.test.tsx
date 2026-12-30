import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import SelectBranchPage from "./page";

const mockReplace = jest.fn();
const mockPush = jest.fn();
const mockBranches = jest.fn();
const mockSelect = jest.fn();
const mockRouter = { replace: mockReplace, push: mockPush };

jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => new URLSearchParams(),
}));
jest.mock("./actions", () => ({ getUserBranches: () => mockBranches(), setCurrentBranch: (id: string) => mockSelect(id) }));
jest.mock("@/app/logout/actions", () => ({ logout: jest.fn() }));
jest.mock("@/lib/auth/authority-state", () => ({ resetAuthorityState: jest.fn().mockResolvedValue(undefined) }));
jest.mock("@/lib/notifications/push-endpoint", () => ({ getCurrentPushEndpoint: jest.fn() }));

type BranchesResult = { success: true; branches: unknown[] } | { success: false; error: string };

const manager = { id: "b1", name: "강남점", slug: "gangnam", description: "서울 강남", role: "manager" };
const owner = { id: "b2", name: "송도점", slug: "songdo", description: null, role: "owner" };

let queryClient: QueryClient;
let resolveBranches: (result: BranchesResult) => void;
let resolveSelect: (result: { success: boolean; error?: string }) => void;

function renderBranches() {
  return render(<QueryClientProvider client={queryClient}><SelectBranchPage /></QueryClientProvider>);
}
const card = () => document.querySelector('[data-component="desktop_select-branch_container"]');
const content = () => document.querySelector('[data-component="desktop_select-branch_content"]');
// jsdom has no layout, so pin the classes that give the card one height in every state
// and confine variable content to an inner scroll region.
const expectStableFrame = () => {
  const frame = card() as HTMLElement;
  expect(frame.className).toContain("h-[70vh]");
  expect(frame.className).not.toContain("min-h-[70vh]");
  expect(frame.className).toContain("overflow-hidden");
  expect((content() as HTMLElement).className).toContain("min-h-0");
};
const expectNeutral = () => {
  expect(screen.getByRole("status", { name: "지점 불러오는 중" })).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "지점 선택" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  expect(document.querySelector('[data-slot="skeleton"]')).toBeNull();
};

beforeEach(() => {
  jest.clearAllMocks();
  queryClient = new QueryClient();
  mockBranches.mockImplementation(() => new Promise((resolve) => { resolveBranches = resolve; }));
  mockSelect.mockImplementation(() => new Promise((resolve) => { resolveSelect = resolve; }));
});
afterEach(() => queryClient.clear());

describe("select-branch resolution without a fake chooser", () => {
  it("stays neutral for a single non-owner branch and redirects without ever flashing the chooser", async () => {
    renderBranches();
    expectNeutral();
    expect(mockSelect).not.toHaveBeenCalled();

    await act(async () => resolveBranches({ success: true, branches: [manager] }));
    await waitFor(() => expect(mockSelect).toHaveBeenCalledTimes(1));
    expect(mockSelect).toHaveBeenCalledWith("b1");
    expectNeutral();
    expect(screen.queryByText("강남점")).not.toBeInTheDocument();

    await act(async () => resolveSelect({ success: true }));
    expect(mockReplace).toHaveBeenCalledWith("/dashboard");
    expectNeutral();
  });

  it("stays neutral for two branches until confirmed, then shows the real title and cards in the same frame", async () => {
    renderBranches();
    expectNeutral();
    expectStableFrame();
    const frame = card();
    expect(frame).not.toBeNull();

    await act(async () => resolveBranches({ success: true, branches: [manager, owner] }));

    expect(screen.getByRole("heading", { name: "지점 선택" })).toBeInTheDocument();
    expect(card()).toBe(frame);
    expectStableFrame();
    const list = document.querySelector('[data-component="desktop_select-branch_list"]') as HTMLElement;
    expect(list.className).toContain("overflow-y-auto");
    expect(list.className).toContain("min-h-0");
    for (const row of screen.getAllByRole("button", { name: /지점 선택$/ })) {
      expect(row.className).toContain("shrink-0");
    }
    expect(screen.queryByRole("status", { name: "지점 불러오는 중" })).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="skeleton"]')).toBeNull();
    expect(screen.getAllByRole("button", { name: /지점 선택$/ })).toHaveLength(2);
    expect(mockSelect).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "송도점 지점 선택" }));
    await waitFor(() => expect(mockSelect).toHaveBeenCalledTimes(1));
    expect(mockSelect).toHaveBeenCalledWith("b2");
  });

  it("keeps the same stable frame for five rows and for the single-branch auto-redirect", async () => {
    renderBranches();
    const frame = card();
    const five = Array.from({ length: 5 }, (_, i) => ({ ...manager, id: `b${i}`, name: `지점${i}` }));
    await act(async () => resolveBranches({ success: true, branches: five }));
    expect(card()).toBe(frame);
    expectStableFrame();
    expect(screen.getAllByRole("button", { name: /지점 선택$/ })).toHaveLength(5);
  });

  it("shows the chooser for a single owner branch and does not select automatically", async () => {
    renderBranches();
    await act(async () => resolveBranches({ success: true, branches: [owner] }));
    expect(screen.getByRole("heading", { name: "지점 선택" })).toBeInTheDocument();
    expect(mockSelect).not.toHaveBeenCalled();
  });

  it("falls back to the already loaded branch with the selection error when automatic selection fails", async () => {
    renderBranches();
    await act(async () => resolveBranches({ success: true, branches: [manager] }));
    await waitFor(() => expect(mockSelect).toHaveBeenCalledTimes(1));
    await act(async () => resolveSelect({ success: false, error: "지점 선택에 실패했어요." }));

    expect(await screen.findByRole("heading", { name: "지점 선택" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "강남점 지점 선택" })).toBeEnabled();
    expect(screen.getByText("지점 선택에 실패했어요.")).toBeInTheDocument();
    expect(mockSelect).toHaveBeenCalledTimes(1);
  });

  it("ends in a recoverable failure and retries the lookup into the real chooser", async () => {
    renderBranches();
    await act(async () => resolveBranches({ success: false, error: "지점 목록을 불러오는데 실패했어요." }));

    expect(await screen.findByText("지점 목록을 불러오는데 실패했어요.")).toBeInTheDocument();
    expectStableFrame();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(mockSelect).not.toHaveBeenCalled();
    expect(mockBranches).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expectNeutral();
    expect(mockBranches).toHaveBeenCalledTimes(2);
    await act(async () => resolveBranches({ success: true, branches: [manager, owner] }));

    expect(screen.getByRole("heading", { name: "지점 선택" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /지점 선택$/ })).toHaveLength(2);
    expect(mockSelect).not.toHaveBeenCalled();
  });

  it("returns to login from the failure state without selecting anything", async () => {
    renderBranches();
    await act(async () => resolveBranches({ success: false, error: "실패" }));
    fireEvent.click(await screen.findByRole("button", { name: "로그인 페이지로 돌아가기" }));
    expect(mockPush).toHaveBeenCalledWith("/login");
    expect(mockSelect).not.toHaveBeenCalled();
  });
});
