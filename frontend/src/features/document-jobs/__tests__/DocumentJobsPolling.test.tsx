import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";

import { DocumentJobsStatMini } from "@/components/app/contracts/DocumentJobsStatMini";
import {
  eformsignDocumentJobsQueryKeys,
  type EformsignDocumentJobList,
  useEformsignDocumentJobs,
} from "@/hooks/useEformsignDocumentJobs";
import { useRealtimeInvalidation } from "@/hooks/useRealtimeInvalidation";
import { getQueryClient } from "@/lib/queryClient";
import { eformsignApi } from "@/services/api";

import { useDocumentJobs } from "../DocumentJobsProvider";
import { JobsTestWrapper, makeJob, makeJobList, makeSummary, setBranchCookie } from "../testing/jobs-test-utils";

const mockRouter = { push: jest.fn() };
jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  usePathname: () => "/contracts",
}));

const BRANCH = "polling-test-branch";
const LIST_KEY = eformsignDocumentJobsQueryKeys.list(BRANCH);
const SUMMARY_KEY = eformsignDocumentJobsQueryKeys.summary(BRANCH);
const LIST_INTERVAL = 3_000;
const SUMMARY_INTERVAL = 10_000;
const OLD_ROW = makeJob({ jobId: "old-job", status: "processing", clientName: "Test old row" });
const CURRENT_ROW = makeJob({ jobId: "current-job", status: "processing", clientName: "Test current row" });
const TRANSIENT_JOB = makeJob({ jobId: "transient-job", clientName: "Test failure" });

const advance = (ms: number) => act(async () => {
  await jest.advanceTimersByTimeAsync(ms);
});

const failurePopups = () => within(screen.getByRole("region", { name: "전자문서 처리 실패 알림" }));

describe("desktop document job polling", () => {
  let client: QueryClient;
  let visibility: jest.SpyInstance;
  let wasOnline: boolean;
  let getJobs: jest.SpyInstance;
  let getSummary: jest.SpyInstance;
  let eventSourceDescriptor: PropertyDescriptor | undefined;

  function changeVisibility(state: DocumentVisibilityState) {
    visibility.mockReturnValue(state);
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
  }

  function goOffline() {
    window.dispatchEvent(new Event("offline"));
  }

  function reconnect() {
    window.dispatchEvent(new Event("online"));
  }

  function jobsWrapper({ children }: { children: ReactNode }) {
    return <JobsTestWrapper queryClient={client}>{children}</JobsTestWrapper>;
  }

  async function openProviderList() {
    const view = renderHook(useDocumentJobs, { wrapper: jobsWrapper });
    await advance(1);
    act(() => view.result.current.setPopoverOpen(true));
    await advance(1);
    expect(getJobs).toHaveBeenCalledTimes(1);
    return view.result;
  }

  beforeEach(() => {
    jest.useFakeTimers();
    visibility = jest.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    wasOnline = onlineManager.isOnline();
    onlineManager.setOnline(true);
    eventSourceDescriptor = Object.getOwnPropertyDescriptor(window, "EventSource");
    setBranchCookie(BRANCH);
    window.sessionStorage.clear();
    client = new QueryClient({ defaultOptions: getQueryClient().getDefaultOptions() });
    getJobs = jest.spyOn(eformsignApi, "getDocumentJobs").mockResolvedValue(makeJobList());
    getSummary = jest.spyOn(eformsignApi, "getDocumentJobSummary").mockResolvedValue(makeSummary());
  });

  afterEach(() => {
    cleanup();
    client.clear();
    onlineManager.setOnline(wasOnline);
    if (eventSourceDescriptor) Object.defineProperty(window, "EventSource", eventSourceDescriptor);
    else Reflect.deleteProperty(window, "EventSource");
    setBranchCookie(null);
    window.sessionStorage.clear();
    jest.restoreAllMocks();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it("only polls the open list while visible and refreshes its fresh rows on return", async () => {
    const start = Date.now();
    const summaryTimes: number[] = [];
    getSummary.mockImplementation(async () => {
      summaryTimes.push(Date.now() - start);
      return makeSummary({ activeCount: 1 });
    });
    getJobs.mockResolvedValue(makeJobList({ active: [OLD_ROW] }));
    render(<JobsTestWrapper queryClient={client}><DocumentJobsStatMini mode="always" name="contracts" /></JobsTestWrapper>);
    await advance(1);
    fireEvent.click(screen.getByRole("button", { name: "전자문서 처리중 작업 보기" }));
    await advance(1);
    expect(screen.getByRole("button", { name: /Test old row.*상세 보기$/ })).toBeInTheDocument();

    const beforeVisible = getJobs.mock.calls.length;
    await advance(2 * LIST_INTERVAL);
    expect(getJobs.mock.calls.length - beforeVisible).toBe(2);

    act(() => changeVisibility("hidden"));
    const beforeHidden = getJobs.mock.calls.length;
    await advance(3 * SUMMARY_INTERVAL);
    const hiddenListCalls = getJobs.mock.calls.length - beforeHidden;
    expect(summaryTimes).toEqual([0, 10_000, 20_000, 30_000]);
    expect(client.getQueryCache().find({ queryKey: LIST_KEY })?.isStale()).toBe(false);

    getJobs.mockResolvedValue(makeJobList({ active: [CURRENT_ROW] }));
    const beforeReturn = getJobs.mock.calls.length;
    act(() => changeVisibility("visible"));
    await advance(1);
    const visibilityListCalls = getJobs.mock.calls.length - beforeReturn;
    const currentRowOnReturn = screen.queryByRole("button", { name: /Test current row.*상세 보기$/ }) !== null;
    const beforeNextTick = getJobs.mock.calls.length;
    await advance(LIST_INTERVAL);
    const intervalListCalls = getJobs.mock.calls.length - beforeNextTick;

    expect({ hiddenListCalls, visibilityListCalls, currentRowOnReturn, intervalListCalls }).toEqual({
      hiddenListCalls: 0,
      visibilityListCalls: 1,
      currentRowOnReturn: true,
      intervalListCalls: 1,
    });
    expect(summaryTimes).toEqual([0, 10_000, 20_000, 30_000]);
  });

  it("fetches two detail responses for a transient failure while hidden and retains one popup", async () => {
    await openProviderList();
    act(() => changeVisibility("hidden"));
    getSummary.mockResolvedValue(makeSummary({ unresolvedJobIds: [TRANSIENT_JOB.jobId] }));
    await advance(SUMMARY_INTERVAL);
    expect(failurePopups().getAllByText("전자문서 작업 실패")).toHaveLength(1);

    const beforeDetails = getJobs.mock.calls.length;
    await advance(LIST_INTERVAL);
    expect(getJobs.mock.calls.length - beforeDetails).toBe(1);
    getJobs.mockResolvedValue(makeJobList({ requiresAttention: [TRANSIENT_JOB] }));
    await advance(LIST_INTERVAL);
    await advance(1);
    expect(getJobs.mock.calls.length - beforeDetails).toBe(2);
    expect(failurePopups().getAllByText("계약서 자동 전송 실패")).toHaveLength(1);

    getSummary.mockResolvedValue(makeSummary());
    await advance(2 * SUMMARY_INTERVAL);
    expect(getSummary).toHaveBeenCalledTimes(4);
    expect(client.getQueryData(SUMMARY_KEY)).toEqual(makeSummary());
    expect(failurePopups().getAllByText("계약서 자동 전송 실패")).toHaveLength(1);
    expect(getJobs.mock.calls.length - beforeDetails).toBe(2);
  });

  it("recovers the hidden summary after an offline gap with no forced fresh list fetch", async () => {
    await openProviderList();
    act(() => {
      changeVisibility("hidden");
      goOffline();
    });
    // Reconnect before the next tick so there is no paused request to continue.
    await advance(2_000);
    expect(getJobs).toHaveBeenCalledTimes(1);
    expect(getSummary).toHaveBeenCalledTimes(1);

    act(reconnect);
    await advance(1);
    expect(getJobs).toHaveBeenCalledTimes(1);
    expect(getSummary).toHaveBeenCalledTimes(1);

    getSummary.mockResolvedValue(makeSummary({ unresolvedJobIds: [TRANSIENT_JOB.jobId] }));
    await advance(8_000);
    expect(getSummary).toHaveBeenCalledTimes(2);
    expect(failurePopups().getAllByText("전자문서 작업 실패")).toHaveLength(1);
    expect(getJobs).toHaveBeenCalledTimes(1);

    await advance(LIST_INTERVAL);
    expect(getJobs).toHaveBeenCalledTimes(2);
    await advance(LIST_INTERVAL);
    expect(getJobs).toHaveBeenCalledTimes(3);
    await advance(2 * SUMMARY_INTERVAL);
    expect(getSummary).toHaveBeenCalledTimes(4);
    expect(getJobs).toHaveBeenCalledTimes(3);
    expect(failurePopups().getAllByText("전자문서 작업 실패")).toHaveLength(1);
  });

  it("refreshes a fresh list on visible reconnect and keeps its in-flight response across visibility events", async () => {
    const jobs = await openProviderList();
    let resolveRefresh: (value: EformsignDocumentJobList) => void = () => {};
    getJobs.mockImplementationOnce(() => new Promise<EformsignDocumentJobList>((resolve) => {
      resolveRefresh = resolve;
    }));

    act(() => {
      goOffline();
      reconnect();
    });
    await advance(1);
    expect(getJobs).toHaveBeenCalledTimes(2);
    expect(getSummary).toHaveBeenCalledTimes(1);

    act(() => {
      changeVisibility("hidden");
      changeVisibility("visible");
      goOffline();
      reconnect();
    });
    await advance(1);
    expect(getJobs).toHaveBeenCalledTimes(2);
    expect(client.getQueryState(LIST_KEY)?.fetchStatus).toBe("fetching");

    await act(async () => resolveRefresh(makeJobList({ active: [CURRENT_ROW] })));
    await advance(1);
    expect(jobs.current.jobs?.active).toEqual([CURRENT_ROW]);
    expect(getJobs).toHaveBeenCalledTimes(2);
  });

  it("lets TanStack continue a paused list request once visibility returns after reconnect", async () => {
    await openProviderList();
    act(goOffline);
    await advance(LIST_INTERVAL);
    expect(client.getQueryState(LIST_KEY)?.fetchStatus).toBe("paused");
    expect(getJobs).toHaveBeenCalledTimes(1);

    act(() => {
      changeVisibility("hidden");
      reconnect();
    });
    await advance(1);
    expect(client.getQueryState(LIST_KEY)?.fetchStatus).toBe("paused");
    expect(getJobs).toHaveBeenCalledTimes(1);

    act(() => changeVisibility("visible"));
    await advance(1);
    expect(client.getQueryState(LIST_KEY)?.fetchStatus).toBe("idle");
    expect(getJobs).toHaveBeenCalledTimes(2);
  });

  it("refetches both enabled queries on a broad document event while hidden", async () => {
    const source = Object.assign(new EventTarget(), { close: jest.fn() });
    Object.defineProperty(window, "EventSource", { configurable: true, value: jest.fn(() => source) });
    const { result } = renderHook(() => {
      useRealtimeInvalidation(true, BRANCH);
      return useDocumentJobs();
    }, { wrapper: jobsWrapper });
    await advance(1);
    act(() => {
      result.current.setPopoverOpen(true);
      changeVisibility("hidden");
    });
    await advance(1);
    expect(getJobs).toHaveBeenCalledTimes(1);
    expect(getSummary).toHaveBeenCalledTimes(1);

    act(() => source.dispatchEvent(new MessageEvent("entity-changed", {
      data: JSON.stringify({ entities: ["document"] }),
    })));
    await advance(1);
    expect(getJobs).toHaveBeenCalledTimes(2);
    expect(getSummary).toHaveBeenCalledTimes(2);
    await advance(1_500);
    expect(getJobs).toHaveBeenCalledTimes(3);
    expect(getSummary).toHaveBeenCalledTimes(3);
  });

  it("does not fetch a disabled list on visibility or reconnect, even with active jobs", async () => {
    getSummary.mockResolvedValue(makeSummary({ activeCount: 1 }));
    const jobs = await openProviderList();
    act(() => jobs.current.setPopoverOpen(false));
    act(() => {
      changeVisibility("hidden");
      changeVisibility("visible");
      goOffline();
      reconnect();
    });
    await advance(LIST_INTERVAL);
    expect(getJobs).toHaveBeenCalledTimes(1);

    act(() => {
      setBranchCookie(null);
      window.dispatchEvent(new Event("pageshow"));
    });
    act(() => jobs.current.setPopoverOpen(true));
    expect(jobs.current.isPopoverOpen).toBe(true);
    expect(jobs.current.jobs).toBeUndefined();
    act(() => {
      changeVisibility("hidden");
      changeVisibility("visible");
      goOffline();
      reconnect();
    });
    await advance(SUMMARY_INTERVAL);
    expect(getJobs).toHaveBeenCalledTimes(1);
    expect(getSummary).toHaveBeenCalledTimes(1);
  });

  it("keeps the default hook polling while hidden without a forced focus fetch", async () => {
    const { result } = renderHook(() => useEformsignDocumentJobs({ isPopoverOpen: true }), {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    await advance(1);
    expect(getJobs).toHaveBeenCalledTimes(1);

    act(() => changeVisibility("hidden"));
    await advance(3 * LIST_INTERVAL);
    expect(getJobs).toHaveBeenCalledTimes(4);
    expect(result.current.isStale).toBe(false);

    act(() => changeVisibility("visible"));
    await advance(1);
    expect(getJobs).toHaveBeenCalledTimes(4);
    expect(getSummary).toHaveBeenCalledTimes(1);
  });
});
