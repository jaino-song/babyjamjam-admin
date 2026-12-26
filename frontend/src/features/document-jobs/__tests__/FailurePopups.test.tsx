import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { onlineManager, type QueryClient } from "@tanstack/react-query";

import { eformsignDocumentJobsQueryKeys } from "@/hooks/useEformsignDocumentJobs";
import { eformsignApi } from "@/services/api";
import type { EformsignDocumentJobSummary } from "@/services/api";

import { failureSeenStorageKey } from "../failure-seen-storage";
import {
  createTestQueryClient,
  JobsTestWrapper,
  makeJob,
  makeJobList,
  makeSummary,
  setBranchCookie,
} from "../testing/jobs-test-utils";

const mockPush = jest.fn();
const mockRouter = { push: mockPush };
let mockPathname = "/dashboard";

jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  usePathname: () => mockPathname,
}));

const SEEN_KEY_A = failureSeenStorageKey("user-1", "branch-a");
const HISTORY_KEY_A = `${SEEN_KEY_A}:history:v1`;
const historyTitle = (count: number) => `지난 전자문서 처리 실패 ${count}건`;

function versionedSummary(
  head: string,
  liveJobOrdinals: Record<string, string> = {},
  unresolvedCount = Object.keys(liveJobOrdinals).length,
) {
  return { ...makeSummary({ unresolvedJobIds: Object.keys(liveJobOrdinals), unresolvedCount }),
    failureHistory: { head, liveJobOrdinals } };
}

function mockSummaries(summary: EformsignDocumentJobSummary) {
  return jest.spyOn(eformsignApi, "getDocumentJobSummary").mockResolvedValue(summary);
}

function renderStack(queryClient: QueryClient = createTestQueryClient()) {
  render(<JobsTestWrapper queryClient={queryClient}>{null}</JobsTestWrapper>);
  return queryClient;
}

/** Wait for the first (empty) summary to be fetched AND processed, so the next one is a "later" one. */
async function settleFirstSummary(queryClient: QueryClient, branchId = "branch-a") {
  await waitFor(() =>
    expect(queryClient.getQueryState(eformsignDocumentJobsQueryKeys.summary(branchId))?.status).toBe("success"),
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function refetchSummary(queryClient: QueryClient, branchId = "branch-a") {
  await act(async () => {
    await queryClient.invalidateQueries({ queryKey: eformsignDocumentJobsQueryKeys.summary(branchId) });
  });
}

const FAILURES = [
  makeJob({ jobId: "j-create", jobType: "create_document", recoveryKind: "manual_send", clientName: "김하늘" }),
  makeJob({ jobId: "j-finalize", jobType: "finalize_document", recoveryKind: "manual_send", clientName: "이수진" }),
  makeJob({ jobId: "j-verify", jobType: "create_document", recoveryKind: "verify_result", clientName: null }),
  makeJob({ jobId: "j-extra", jobType: "create_document", recoveryKind: "manual_send", clientName: "박민수" }),
];

describe("document job failure popups", () => {
  beforeEach(() => {
    mockPathname = "/dashboard";
    mockPush.mockClear();
    setBranchCookie("branch-a");
    window.sessionStorage.clear();
    jest.spyOn(eformsignApi, "getDocumentJobs").mockResolvedValue(makeJobList({ requiresAttention: FAILURES }));
  });

  afterEach(() => {
    jest.useRealTimers();
    setBranchCookie(null);
    jest.restoreAllMocks();
  });

  it("reports one historical notice after a failure appears and clears between successful offline snapshots", async () => {
    const getSummary = mockSummaries(versionedSummary("0"));
    const getJobs = jest.spyOn(eformsignApi, "getDocumentJobs");
    const visibility = jest.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const wasOnline = onlineManager.isOnline();
    const queryClient = renderStack();
    await settleFirstSummary(queryClient);

    try {
      act(() => {
        visibility.mockReturnValue("hidden");
        document.dispatchEvent(new Event("visibilitychange"));
        onlineManager.setOnline(false);
      });
      getSummary.mockResolvedValue(versionedSummary("1", { "j-create": "1" }));
      expect(getSummary).toHaveBeenCalledTimes(1);

      // The job is cleared while reads are unavailable.
      getSummary.mockResolvedValue(versionedSummary("1"));
      act(() => {
        onlineManager.setOnline(true);
        visibility.mockReturnValue("visible");
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await refetchSummary(queryClient);

      const title = await screen.findByText(historyTitle(1));
      expect(screen.getAllByRole("alert")).toHaveLength(1);
      expect(getJobs).not.toHaveBeenCalled();
      fireEvent.click(within(title.closest('[role="alert"]') as HTMLElement).getByRole("button", { name: "확인" }));
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(mockPush).not.toHaveBeenCalled();
    } finally {
      onlineManager.setOnline(wasOnline);
    }
  });

  it("subtracts an unseen live event represented by the first session popup after a reload", async () => {
    const getSummary = mockSummaries(versionedSummary("10"));
    const first = createTestQueryClient();
    const view = render(<JobsTestWrapper queryClient={first}>{null}</JobsTestWrapper>);
    await settleFirstSummary(first);
    const baseline = window.sessionStorage.getItem(HISTORY_KEY_A);
    expect(baseline).not.toBeNull();
    view.unmount();

    getSummary.mockResolvedValue(versionedSummary("11", { "j-create": "11" }));
    const second = renderStack();
    expect(await screen.findByText("확인이 필요한 전자문서 1건")).toBeInTheDocument();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(window.sessionStorage.getItem(HISTORY_KEY_A)).not.toBe(baseline);

    // A second snapshot of the same head still cannot add a history notice.
    await refetchSummary(second);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("counts overflow and cleared occurrences without subtracting unnamed jobs in the reload banner", async () => {
    const getSummary = mockSummaries(versionedSummary("0"));
    const first = createTestQueryClient();
    const view = render(<JobsTestWrapper queryClient={first}>{null}</JobsTestWrapper>);
    await settleFirstSummary(first);
    view.unmount();

    const live = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`job-${i}`, String(i + 4)]));
    getSummary.mockResolvedValue(versionedSummary("53", live, 52));
    renderStack();

    expect(await screen.findByText("확인이 필요한 전자문서 52건")).toBeInTheDocument();
    expect(screen.getByText(historyTitle(3))).toBeInTheDocument();
    expect(screen.getAllByRole("alert")).toHaveLength(2);
  });

  it("counts repeated failures while a live popup stays open, and counts collapsed live popups as announced", async () => {
    const getSummary = mockSummaries(versionedSummary("0"));
    const client = renderStack();
    await settleFirstSummary(client);
    getSummary.mockResolvedValue(versionedSummary("5", {
      "j-create": "2", "j-finalize": "3", "j-verify": "4", "j-extra": "5",
    }));
    await refetchSummary(client);
    expect(await screen.findByText(historyTitle(1))).toBeInTheDocument();
    expect(screen.getAllByRole("alert")).toHaveLength(5);
    const overflow = screen.getByText("실패 1건 더 보기").closest('[role="alert"]') as HTMLElement;
    fireEvent.click(within(overflow).getByRole("button", { name: "알림 닫기" }));
    expect(screen.getByText(historyTitle(1))).toBeInTheDocument();

    getSummary.mockResolvedValue(versionedSummary("5"));
    await refetchSummary(client);
    getSummary.mockResolvedValue(versionedSummary("6", { "j-create": "6" }));
    await refetchSummary(client);
    expect(await screen.findByText(historyTitle(2))).toBeInTheDocument();
    expect(screen.getAllByText("계약서 자동 전송 실패")).toHaveLength(1);
    expect(screen.getAllByRole("alert")).toHaveLength(4);

    const history = screen.getByText(historyTitle(2)).closest('[role="alert"]') as HTMLElement;
    fireEvent.click(within(history).getByRole("button", { name: "알림 닫기" }));
    expect(screen.queryByText(historyTitle(2))).not.toBeInTheDocument();
    expect(screen.getAllByRole("alert")).toHaveLength(3);
  });

  it("retains pending history across reload and across branch changes until dismissed", async () => {
    const getSummary = mockSummaries(versionedSummary("0"));
    const first = createTestQueryClient();
    const view = render(<JobsTestWrapper queryClient={first}>{null}</JobsTestWrapper>);
    await settleFirstSummary(first);
    getSummary.mockResolvedValue(versionedSummary("2"));
    await refetchSummary(first);
    expect(await screen.findByText(historyTitle(2))).toBeInTheDocument();
    view.unmount();

    const second = createTestQueryClient();
    const reloaded = render(<JobsTestWrapper queryClient={second}>{null}</JobsTestWrapper>);
    expect(await screen.findByText(historyTitle(2))).toBeInTheDocument();
    getSummary.mockResolvedValue(versionedSummary("80"));
    act(() => {
      setBranchCookie("branch-b");
      window.dispatchEvent(new Event("pageshow"));
    });
    await settleFirstSummary(second, "branch-b");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    getSummary.mockResolvedValue(versionedSummary("2"));
    act(() => {
      setBranchCookie("branch-a");
      window.dispatchEvent(new Event("pageshow"));
    });
    expect(await screen.findByText(historyTitle(2))).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "알림 닫기" }));
    reloaded.unmount();

    await settleFirstSummary(renderStack());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("ignores older versioned responses including their live ids", async () => {
    const getSummary = mockSummaries(versionedSummary("3"));
    const client = renderStack();
    await settleFirstSummary(client);
    getSummary.mockResolvedValue(versionedSummary("4"));
    await refetchSummary(client);
    await screen.findByText(historyTitle(1));

    getSummary.mockResolvedValue(versionedSummary("3", { "j-create": "3" }));
    await refetchSummary(client);
    await settleFirstSummary(client);
    getSummary.mockResolvedValue(versionedSummary("4"));
    await refetchSummary(client);
    await settleFirstSummary(client);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByText(historyTitle(1))).toBeInTheDocument();
    expect(eformsignApi.getDocumentJobs).not.toHaveBeenCalled();
  });

  it.each([
    ["a leading zero", { cursor: "03", pendingCount: "1" }],
    ["a cursor outside bigint", { cursor: "9223372036854775808", pendingCount: "1" }],
    ["a cursor ahead of the branch", { cursor: "10", pendingCount: "1" }],
    ["an impossible pending count", { cursor: "1", pendingCount: "2" }],
  ])("baselines an invalid stored cursor with %s and records subsequent gaps", async (_name, stored) => {
    window.sessionStorage.setItem(HISTORY_KEY_A, JSON.stringify(stored));
    const getSummary = mockSummaries(versionedSummary("3"));
    const client = renderStack();
    await settleFirstSummary(client);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    getSummary.mockResolvedValue(versionedSummary("4"));
    await refetchSummary(client);
    expect(await screen.findByText(historyTitle(1))).toBeInTheDocument();
  });

  it("shows ONE summary popup for unseen failures on first load, not one per job", async () => {
    mockSummaries(makeSummary({ unresolvedJobIds: ["j-create", "j-finalize"] }));
    const getJobs = jest.spyOn(eformsignApi, "getDocumentJobs");

    renderStack();

    expect(await screen.findByText("확인이 필요한 전자문서 2건")).toBeInTheDocument();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(getJobs).not.toHaveBeenCalled();
  });

  it("takes the summary popup's count from unresolvedCount, not the capped id list", async () => {
    mockSummaries(makeSummary({ unresolvedJobIds: ["j-create"], unresolvedCount: 73 }));

    renderStack();

    expect(await screen.findByText("확인이 필요한 전자문서 73건")).toBeInTheDocument();
  });

  it("opens the jobs list from the summary popup and closes the popup", async () => {
    mockSummaries(makeSummary({ unresolvedJobIds: ["j-create"] }));

    renderStack();
    fireEvent.click(await screen.findByRole("button", { name: "목록 보기" }));

    // No card is mounted in this tree, so the list lives on /contracts.
    expect(mockPush).toHaveBeenCalledWith("/contracts");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows nothing when this browser session has already seen every unresolved id", async () => {
    window.sessionStorage.setItem(SEEN_KEY_A, JSON.stringify(["j-create", "j-finalize"]));
    const getSummary = mockSummaries(makeSummary({ unresolvedJobIds: ["j-create", "j-finalize"] }));

    renderStack();

    await waitFor(() => expect(getSummary).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("gives each failure that appears later its own popup with copy for its recovery kind", async () => {
    const getSummary = mockSummaries(makeSummary());
    const queryClient = renderStack();
    await settleFirstSummary(queryClient);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    getSummary.mockResolvedValue(makeSummary({ unresolvedJobIds: ["j-create", "j-finalize", "j-verify"] }));
    await refetchSummary(queryClient);

    const create = await screen.findByText("계약서 자동 전송 실패");
    expect(within(create.closest('[role="alert"]') as HTMLElement).getByText(/김하늘 님/)).toBeInTheDocument();
    expect(within(create.closest('[role="alert"]') as HTMLElement).getByRole("button", { name: "확인하기" })).toBeInTheDocument();

    const finalize = await screen.findByText("검토완료 자동 처리 실패");
    expect(within(finalize.closest('[role="alert"]') as HTMLElement).getByText(/이수진 님/)).toBeInTheDocument();
    expect(within(finalize.closest('[role="alert"]') as HTMLElement).getByRole("button", { name: "직접 처리하기" })).toBeInTheDocument();

    const verify = await screen.findByText("전자문서 결과 확인 필요");
    expect(within(verify.closest('[role="alert"]') as HTMLElement).getByText(/고객 님/)).toBeInTheDocument();
    expect(within(verify.closest('[role="alert"]') as HTMLElement).getByRole("button", { name: "결과 확인" })).toBeInTheDocument();
    expect(screen.getAllByRole("alert")).toHaveLength(3);
  });

  it("uses generic copy while the job's details have not arrived", async () => {
    const getSummary = mockSummaries(makeSummary());
    jest.spyOn(eformsignApi, "getDocumentJobs").mockImplementation(() => new Promise(() => {}));
    const queryClient = renderStack();
    await settleFirstSummary(queryClient);

    getSummary.mockResolvedValue(makeSummary({ unresolvedJobIds: ["j-create"] }));
    await refetchSummary(queryClient);

    expect(await screen.findByText("전자문서 작업 실패")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "확인하기" })).toBeInTheDocument();
  });

  it("collapses failures beyond three into one '실패 N건 더 보기' popup", async () => {
    const getSummary = mockSummaries(makeSummary());
    const queryClient = renderStack();
    await settleFirstSummary(queryClient);

    getSummary.mockResolvedValue(
      makeSummary({ unresolvedJobIds: ["j-create", "j-finalize", "j-verify", "j-extra"] }),
    );
    await refetchSummary(queryClient);

    expect(await screen.findByText("실패 1건 더 보기")).toBeInTheDocument();
    expect(screen.getAllByRole("alert")).toHaveLength(4);

    fireEvent.click(within(screen.getByText("실패 1건 더 보기").closest('[role="alert"]') as HTMLElement).getByRole("button", { name: "목록 보기" }));
    expect(mockPush).toHaveBeenCalledWith("/contracts");
  });

  it("closing a popup removes only that popup and promotes a hidden one", async () => {
    const getSummary = mockSummaries(makeSummary());
    const queryClient = renderStack();
    await settleFirstSummary(queryClient);
    getSummary.mockResolvedValue(
      makeSummary({ unresolvedJobIds: ["j-create", "j-finalize", "j-verify", "j-extra"] }),
    );
    await refetchSummary(queryClient);
    await screen.findByText("실패 1건 더 보기");

    const first = (await screen.findByText("계약서 자동 전송 실패")).closest('[role="alert"]') as HTMLElement;
    fireEvent.click(within(first).getByRole("button", { name: "알림 닫기" }));

    await waitFor(() => expect(screen.queryByText("실패 1건 더 보기")).not.toBeInTheDocument());
    expect(screen.getByText("검토완료 자동 처리 실패")).toBeInTheDocument();
    expect(screen.getByText("전자문서 결과 확인 필요")).toBeInTheDocument();
    // j-create (first in order) is gone; j-extra, the former overflow, took its place.
    expect(screen.getAllByText("계약서 자동 전송 실패")).toHaveLength(1);
    expect(screen.getAllByRole("alert")).toHaveLength(3);
  });

  it("sends the action button to the recovery view for that job and closes the popup", async () => {
    const getSummary = mockSummaries(makeSummary());
    const queryClient = renderStack();
    await settleFirstSummary(queryClient);
    getSummary.mockResolvedValue(makeSummary({ unresolvedJobIds: ["j-create"] }));
    await refetchSummary(queryClient);

    // The generic loading copy shares the "확인하기" label, so wait for the job's own copy.
    const popup = (await screen.findByText("계약서 자동 전송 실패")).closest('[role="alert"]') as HTMLElement;
    fireEvent.click(within(popup).getByRole("button", { name: "확인하기" }));

    expect(mockPush).toHaveBeenCalledWith("/contracts?recoverJobId=j-create");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the popup of a job the server no longer lists until the user closes it", async () => {
    const getSummary = mockSummaries(makeSummary());
    const queryClient = renderStack();
    await settleFirstSummary(queryClient);
    getSummary.mockResolvedValue(makeSummary({ unresolvedJobIds: ["j-create", "j-finalize"] }));
    await refetchSummary(queryClient);
    await screen.findByText("검토완료 자동 처리 실패");

    getSummary.mockResolvedValue(makeSummary({ unresolvedJobIds: ["j-finalize"] }));
    await refetchSummary(queryClient);
    await settleFirstSummary(queryClient);

    expect(screen.getByText("계약서 자동 전송 실패")).toBeInTheDocument();
    expect(screen.getByText("검토완료 자동 처리 실패")).toBeInTheDocument();
  });

  it("keeps an announced popup when its id falls outside the newest-50 window of a later summary", async () => {
    const getSummary = mockSummaries(makeSummary());
    const queryClient = renderStack();
    await settleFirstSummary(queryClient);
    getSummary.mockResolvedValue(makeSummary({ unresolvedJobIds: ["j-create"] }));
    await refetchSummary(queryClient);
    await screen.findByText("계약서 자동 전송 실패");

    const newer = Array.from({ length: 50 }, (_, index) => `newer-${index}`);
    getSummary.mockResolvedValue(makeSummary({ unresolvedJobIds: newer, unresolvedCount: 51 }));
    await refetchSummary(queryClient);
    await settleFirstSummary(queryClient);

    expect(screen.getByText("계약서 자동 전송 실패")).toBeInTheDocument();
    // j-create keeps its seen entry while its popup is open, so it is not announced a second time.
    getSummary.mockResolvedValue(makeSummary({ unresolvedJobIds: ["j-create", ...newer.slice(0, 49)], unresolvedCount: 51 }));
    await refetchSummary(queryClient);
    await settleFirstSummary(queryClient);
    expect(screen.getAllByText("계약서 자동 전송 실패")).toHaveLength(1);
  });

  it("prunes the stored seen-set to the ids the server still lists", async () => {
    const getSummary = mockSummaries(makeSummary({ unresolvedJobIds: ["j-create", "j-finalize"] }));
    const queryClient = renderStack();
    await screen.findByText("확인이 필요한 전자문서 2건");
    expect(JSON.parse(window.sessionStorage.getItem(SEEN_KEY_A) ?? "[]")).toEqual(["j-create", "j-finalize"]);

    getSummary.mockResolvedValue(makeSummary({ unresolvedJobIds: ["j-finalize"] }));
    await refetchSummary(queryClient);

    await waitFor(() => expect(JSON.parse(window.sessionStorage.getItem(SEEN_KEY_A) ?? "[]")).toEqual(["j-finalize"]));
  });

  it("keeps ids seen on one branch from suppressing the same ids on another", async () => {
    const getSummary = mockSummaries(makeSummary({ unresolvedJobIds: ["j-create"] }));
    renderStack();
    fireEvent.click(await screen.findByRole("button", { name: "알림 닫기" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    getSummary.mockResolvedValue(makeSummary({ unresolvedJobIds: ["j-create"] }));
    act(() => {
      setBranchCookie("branch-b");
      window.dispatchEvent(new Event("pageshow"));
    });

    expect(await screen.findByText("확인이 필요한 전자문서 1건")).toBeInTheDocument();
    expect(window.sessionStorage.getItem(failureSeenStorageKey("user-1", "branch-b"))).toBe(
      JSON.stringify(["j-create"]),
    );
  });

  it("still works when sessionStorage throws", async () => {
    jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    mockSummaries(makeSummary({ unresolvedJobIds: ["j-create", "j-finalize"] }));

    renderStack();

    expect(await screen.findByText("확인이 필요한 전자문서 2건")).toBeInTheDocument();
  });

  it("stops asking for details after the list answers twice without the job", async () => {
    jest.useFakeTimers();
    const getSummary = mockSummaries(makeSummary());
    const getJobs = jest.spyOn(eformsignApi, "getDocumentJobs").mockResolvedValue(makeJobList());
    const queryClient = renderStack();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(10);
    });
    expect(getSummary).toHaveBeenCalledTimes(1);

    getSummary.mockResolvedValue(makeSummary({ unresolvedJobIds: ["j-gone"] }));
    await refetchSummary(queryClient);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(10);
    });
    expect(screen.getByText("전자문서 작업 실패")).toBeInTheDocument();

    // Let several list polling intervals pass; it must give up after two answers.
    for (let i = 0; i < 6; i += 1) {
      await act(async () => {
        await jest.advanceTimersByTimeAsync(3_000);
      });
    }
    const callsAfterGivingUp = getJobs.mock.calls.length;
    expect(callsAfterGivingUp).toBeLessThanOrEqual(3);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(9_000);
    });
    expect(getJobs.mock.calls.length).toBe(callsAfterGivingUp);
    expect(screen.getByText("전자문서 작업 실패")).toBeInTheDocument();
  });
});
