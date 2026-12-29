import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

import SelectBranchPage from "./page";
import { getUserBranches, setCurrentBranch } from "./actions";

const mockPush = jest.fn();

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("@/providers/UserProvider", () => ({ useInitialUser: () => null }));
jest.mock("@/lib/auth/authority-state", () => ({ resetAuthorityState: jest.fn().mockResolvedValue(undefined) }));
jest.mock("@/lib/notifications/push-endpoint", () => ({ getCurrentPushEndpoint: jest.fn().mockResolvedValue(null) }));
jest.mock("@/app/(shell)/logout/actions", () => ({ logout: jest.fn(() => new Promise(() => {})) }));
jest.mock("./actions", () => ({ getUserBranches: jest.fn(), setCurrentBranch: jest.fn() }));

type BranchesResult = Awaited<ReturnType<typeof getUserBranches>>;

const manager = { id: "b1", name: "강남점", slug: "gangnam", description: null, role: "manager" };
const owner = { id: "b2", name: "송도점", slug: "songdo", description: null, role: "owner" };

let resolveBranches: (result: BranchesResult) => void;

const ROW = '[data-component="mobile_select-branch_page_list_row"]';
const expectNeutral = () => {
  expect(screen.getByRole("status", { name: "지점 목록을 불러오는 중" })).toBeInTheDocument();
  expect(screen.queryByText("지점 선택")).not.toBeInTheDocument();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getUserBranches).mockImplementation(() => new Promise((resolve) => { resolveBranches = resolve; }));
  jest.mocked(setCurrentBranch).mockImplementation(() => new Promise(() => {}));
});

describe("mobile select-branch resolution without a fake chooser", () => {
  it("stays neutral for a single non-owner branch and selects it without a chooser flash", async () => {
    render(<SelectBranchPage />);
    expectNeutral();
    expect(setCurrentBranch).not.toHaveBeenCalled();

    await act(async () => resolveBranches({ success: true, branches: [manager] }));
    await waitFor(() => expect(setCurrentBranch).toHaveBeenCalledTimes(1));
    expect(setCurrentBranch).toHaveBeenCalledWith("b1");
    expectNeutral();
    expect(screen.queryByText("강남점")).not.toBeInTheDocument();
  });

  it("stays neutral for two branches until confirmed, then shows the real title and rows with the first selected", async () => {
    const { container } = render(<SelectBranchPage />);
    expectNeutral();
    const page = container.querySelector('[data-slot="select-branch-page"]');

    await act(async () => resolveBranches({ success: true, branches: [manager, owner] }));

    expect(screen.getByText("지점 선택")).toBeInTheDocument();
    expect(container.querySelector('[data-slot="select-branch-page"]')).toBe(page);
    expect(screen.queryByRole("status", { name: "지점 목록을 불러오는 중" })).not.toBeInTheDocument();
    const rows = Array.from(container.querySelectorAll<HTMLButtonElement>(ROW));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toBeEnabled();
    expect(rows[1]).toBeEnabled();
    expect(setCurrentBranch).not.toHaveBeenCalled();

    expect(screen.getByRole("button", { name: "강남점으로 이동" })).toBeEnabled();
    fireEvent.click(rows[1]);
    fireEvent.click(screen.getByRole("button", { name: "송도점으로 이동" }));
    await waitFor(() => expect(setCurrentBranch).toHaveBeenCalledTimes(1));
    expect(setCurrentBranch).toHaveBeenCalledWith("b2");
  });

  it("ends in a recoverable failure and retries the lookup into the chooser", async () => {
    render(<SelectBranchPage />);
    await act(async () => resolveBranches({ success: false, error: "지점 목록을 불러오는데 실패했어요." }));

    expect(await screen.findByRole("alert")).toHaveTextContent("지점 목록을 불러오는데 실패했어요.");
    expect(setCurrentBranch).not.toHaveBeenCalled();
    expect(getUserBranches).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expectNeutral();
    expect(getUserBranches).toHaveBeenCalledTimes(2);
    await act(async () => resolveBranches({ success: true, branches: [manager, owner] }));

    expect(screen.getByText("지점 선택")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "강남점으로 이동" })).toBeEnabled();
    expect(setCurrentBranch).not.toHaveBeenCalled();
  });

  it("reconciles a stale selection with the refreshed list after a failed switch and retry", async () => {
    const third = { id: "b3", name: "판교점", slug: "pangyo", description: null, role: "owner" };
    jest.mocked(setCurrentBranch).mockResolvedValueOnce({ success: false, error: "지점 선택에 실패했어요." });
    const { container } = render(<SelectBranchPage />);
    await act(async () => resolveBranches({ success: true, branches: [manager, owner] }));

    fireEvent.click(screen.getByRole("button", { name: "강남점으로 이동" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("지점 선택에 실패했어요.");
    expect(setCurrentBranch).toHaveBeenCalledTimes(1);
    expect(setCurrentBranch).toHaveBeenLastCalledWith("b1");

    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    await act(async () => resolveBranches({ success: true, branches: [owner, third] }));

    expect(screen.queryByText("강남점")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "지점을 선택하세요" })).not.toBeInTheDocument();
    const rows = Array.from(container.querySelectorAll<HTMLButtonElement>(ROW));
    expect(rows).toHaveLength(2);
    const submit = screen.getByRole("button", { name: "송도점으로 이동" });
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    await waitFor(() => expect(setCurrentBranch).toHaveBeenCalledTimes(2));
    expect(setCurrentBranch).toHaveBeenLastCalledWith("b2");
    expect(setCurrentBranch).not.toHaveBeenCalledWith("b3");
  });

  it("returns to login from the failure state without selecting anything", async () => {
    render(<SelectBranchPage />);
    await act(async () => resolveBranches({ success: false, error: "실패" }));
    fireEvent.click(await screen.findByRole("button", { name: "로그인 페이지로 돌아가기" }));
    expect(mockPush).toHaveBeenCalledWith("/login");
    expect(setCurrentBranch).not.toHaveBeenCalled();
  });
});
