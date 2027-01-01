import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Clock3 } from "lucide-react";

import {
  createTestQueryClient,
  JobsTestWrapper,
  makeJob,
  makeJobList,
  makeSummary,
  setBranchCookie,
} from "@/features/document-jobs/testing/jobs-test-utils";
import { eformsignApi } from "@/services/api";
import { api } from "@/lib/api/client";
import { eformsignDocumentJobsQueryKeys } from "@/hooks/useEformsignDocumentJobs";

import { StatsBar } from "../StatsBar";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn() }),
  usePathname: () => "/dashboard",
}));

const ITEMS = [
  { icon: Clock3, value: 1, label: "첫째", counter: "건" },
  { icon: Clock3, value: 2, label: "둘째", counter: "건" },
];

const CARD = { name: "전자문서 처리중 작업 보기" };

describe("StatsBar document jobs card", () => {
  beforeEach(() => {
    setBranchCookie("branch-a");
    window.sessionStorage.clear();
    jest.spyOn(eformsignApi, "getDocumentJobs").mockResolvedValue(makeJobList());
  });

  afterEach(() => {
    setBranchCookie(null);
    jest.restoreAllMocks();
  });

  it("hides the whenActive card while there is nothing active or unresolved", async () => {
    const getSummary = jest.spyOn(eformsignApi, "getDocumentJobSummary").mockResolvedValue(makeSummary());

    render(
      <JobsTestWrapper queryClient={createTestQueryClient()}>
        <StatsBar name="dashboard" items={ITEMS} showDocumentJobs="whenActive" />
      </JobsTestWrapper>,
    );

    await waitFor(() => expect(getSummary).toHaveBeenCalled());
    expect(screen.queryByRole("button", CARD)).not.toBeInTheDocument();
    expect(screen.getByText("첫째")).toBeInTheDocument();
  });

  it("shows the whenActive card as the first child once there are jobs", async () => {
    jest.spyOn(eformsignApi, "getDocumentJobSummary").mockResolvedValue(makeSummary({ activeCount: 2 }));

    render(
      <JobsTestWrapper queryClient={createTestQueryClient()}>
        <StatsBar name="dashboard" items={ITEMS} showDocumentJobs="whenActive" />
      </JobsTestWrapper>,
    );

    const card = await screen.findByRole("button", CARD);
    const bar = document.querySelector('[data-component="dashboard_stats"]') as HTMLElement;
    expect(bar.firstElementChild).toBe(card);
    expect(card).toHaveTextContent("2");
    expect(card).not.toHaveClass("ms-auto");
  });

  it("shows the whenActive card for unresolved failures alone", async () => {
    jest
      .spyOn(eformsignApi, "getDocumentJobSummary")
      .mockResolvedValue(makeSummary({ unresolvedJobIds: ["a"] }));

    render(
      <JobsTestWrapper queryClient={createTestQueryClient()}>
        <StatsBar name="dashboard" items={ITEMS} showDocumentJobs="whenActive" />
      </JobsTestWrapper>,
    );

    const card = await screen.findByRole("button", { name: "문서 처리 실패 작업 보기" });
    expect(card).toHaveTextContent("1건문서 처리 실패");
    expect(card.querySelector('[data-slot="stat-mini-marker"]')).toBeNull();
  });

  it("keeps an always-visible card in the same slot until the pending summary resolves to zero", async () => {
    let resolveSummary!: (summary: ReturnType<typeof makeSummary>) => void;
    jest.spyOn(eformsignApi, "getDocumentJobSummary").mockReturnValue(new Promise((resolve) => { resolveSummary = resolve; }));

    const { container } = render(
      <JobsTestWrapper queryClient={createTestQueryClient()}>
        <StatsBar name="contracts" items={ITEMS} showDocumentJobs="always" />
      </JobsTestWrapper>,
    );

    const card = screen.getByRole("button", CARD);
    const label = within(card).getByText("전자문서 처리중");
    const bar = container.querySelector('[data-slot="stats-bar"]');
    const sibling = card.nextElementSibling;
    expect(bar?.firstElementChild).toBe(card);
    expect(card.querySelector('[data-slot="stat-mini-value"]')).toHaveClass("skeleton-base");

    await act(async () => { resolveSummary(makeSummary()); });
    await waitFor(() => expect(card).toHaveTextContent("0건"));
    expect(screen.getByRole("button", CARD)).toBe(card);
    expect(within(card).getByText("전자문서 처리중")).toBe(label);
    expect(card.nextElementSibling).toBe(sibling);
    expect(card).not.toHaveTextContent("실패");
  });

  it("preserves the always-visible slot when the summary changes its label to a failure", async () => {
    let resolveSummary!: (summary: ReturnType<typeof makeSummary>) => void;
    jest.spyOn(eformsignApi, "getDocumentJobSummary").mockReturnValue(new Promise((resolve) => { resolveSummary = resolve; }));

    render(
      <JobsTestWrapper queryClient={createTestQueryClient()}>
        <StatsBar name="desktop_messages_sections" items={ITEMS} showDocumentJobs="always" />
      </JobsTestWrapper>,
    );

    const card = screen.getByRole("button", CARD);
    const label = within(card).getByText("전자문서 처리중");
    expect(label).toHaveClass("break-words", "leading-[calc(16.8px*var(--glint-ui-scale,1))]");
    expect(card).not.toHaveClass("[&_[data-slot=stat-mini-label]]:min-h-[calc(34px*var(--glint-ui-scale,1))]");
    await act(async () => { resolveSummary(makeSummary({ unresolvedJobIds: ["job-failed"] })); });

    expect(await screen.findByRole("button", { name: "문서 처리 실패 작업 보기" })).toBe(card);
    expect(within(card).getByText("문서 처리 실패")).toBe(label);
    expect(card).toHaveTextContent("1건");
  });

  it.each([390, 1280])("clears branch-A confirmation and detail after a branch switch at %spx", async width => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    const job = makeJob({ jobId: "branch-a-job", cancellable: true, status: "requires_attention" });
    jest.spyOn(eformsignApi, "getDocumentJobSummary").mockResolvedValue(makeSummary({ unresolvedJobIds: [job.jobId] }));
    jest.mocked(eformsignApi.getDocumentJobs).mockResolvedValue(makeJobList({ requiresAttention: [job] }));
    const post = jest.spyOn(api, "post").mockResolvedValue({ data: {} });
    const queryClient = createTestQueryClient();
    try {
      render(<JobsTestWrapper queryClient={queryClient}>
        <StatsBar name="desktop_clients_page" items={[]} showDocumentJobs="whenActive" />
      </JobsTestWrapper>);
      fireEvent.click(await screen.findByRole("button", { name: "문서 처리 실패 작업 보기" }));
      fireEvent.click(await screen.findByRole("button", { name: /김하늘.*상세 보기/ }));
      fireEvent.click(screen.getByRole("button", { name: "취소" }));
      const confirmation = await screen.findByRole("dialog", { name: "이 작업을 취소할까요?" });
      const approve = within(confirmation).getByRole("button", { name: "작업 취소" });

      // Keep both branch caches populated so reset cannot rely on a loading gap or missing job.
      queryClient.setQueryData(eformsignDocumentJobsQueryKeys.summary("branch-b"), makeSummary({ unresolvedJobIds: [job.jobId] }));
      queryClient.setQueryData(eformsignDocumentJobsQueryKeys.list("branch-b"), makeJobList({ requiresAttention: [job] }));
      act(() => { setBranchCookie("branch-b"); window.dispatchEvent(new Event("focus")); });
      await waitFor(() => expect(confirmation).not.toBeInTheDocument());
      expect(screen.getByRole("dialog", { name: "전자문서 작업" })).toBeInTheDocument();
      expect(document.querySelector('[data-slot="sliding-detail-panel"]')).toHaveAttribute("data-open", "false");
      expect(screen.queryByRole("button", { name: "취소" })).not.toBeInTheDocument();
      fireEvent.click(approve);
      expect(post).not.toHaveBeenCalled();
    } finally {
      queryClient.clear();
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
    }
  });

  it.each([390, 1280])("refuses approval if the branch cookie changed before focus at %spx", async width => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    const job = makeJob({ jobId: "branch-a-job", cancellable: true, status: "requires_attention" });
    jest.spyOn(eformsignApi, "getDocumentJobSummary").mockResolvedValue(makeSummary({ unresolvedJobIds: [job.jobId] }));
    jest.mocked(eformsignApi.getDocumentJobs).mockResolvedValue(makeJobList({ requiresAttention: [job] }));
    const post = jest.spyOn(api, "post").mockResolvedValue({ data: {} });
    const queryClient = createTestQueryClient();
    try {
      render(<JobsTestWrapper queryClient={queryClient}>
        <StatsBar name="desktop_clients_page" items={[]} showDocumentJobs="whenActive" />
      </JobsTestWrapper>);
      fireEvent.click(await screen.findByRole("button", { name: "문서 처리 실패 작업 보기" }));
      fireEvent.click(await screen.findByRole("button", { name: /김하늘.*상세 보기/ }));
      fireEvent.click(screen.getByRole("button", { name: "취소" }));
      const confirmation = await screen.findByRole("dialog", { name: "이 작업을 취소할까요?" });
      // No focus/pageshow notification: the approval callback must read the cookie itself.
      setBranchCookie("branch-b");
      fireEvent.click(within(confirmation).getByRole("button", { name: "작업 취소" }));
      await waitFor(() => expect(confirmation).not.toBeInTheDocument());
      expect(post).not.toHaveBeenCalled();
    } finally {
      queryClient.clear();
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
    }
  });

  // Caller ownership is also checked by the real page/manager render suites.
  it.each([390, 1280])("keeps the empty list open after cancelling the last unresolved job at %spx, then hides the card on close", async width => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    const base = "desktop_clients_page";
    const job = makeJob({ cancellable: true, status: "requires_attention" });
    let cancelled = false;
    jest.mocked(eformsignApi.getDocumentJobs).mockRestore();
    const get = jest.spyOn(api, "get").mockImplementation(async url => {
      if (url === "/eformsign-docs/jobs/summary") {
        return { data: makeSummary({ unresolvedJobIds: cancelled ? [] : [job.jobId] }) };
      }
      if (url === "/eformsign-docs/jobs") {
        return { data: makeJobList({ requiresAttention: cancelled ? [] : [job] }) };
      }
      throw new Error(`Unexpected GET ${url}`);
    });
    const post = jest.spyOn(api, "post").mockImplementation(async () => {
      cancelled = true;
      return { data: { jobId: job.jobId, outcome: "cancelled" } };
    });

    try {
      render(
        <JobsTestWrapper queryClient={createTestQueryClient()}>
          <StatsBar name={base} density="responsive-square" items={[]} showDocumentJobs="whenActive" />
        </JobsTestWrapper>,
      );
      const trigger = await screen.findByRole("button", { name: "문서 처리 실패 작업 보기" });
      fireEvent.click(trigger);
      fireEvent.click(await screen.findByRole("button", { name: /김하늘.*상세 보기/ }));
      const cancelButton = screen.getByRole("button", { name: "취소" });
      const panes = width < 1024 ? "body_panes" : "panes";
      expect(cancelButton).toHaveAttribute("data-component",
        `${base}_stats_document-jobs-popover_${panes}_slide_detail-pane_body_scroll_job_progress_cancel_button`);
      expect(cancelButton.getAttribute("data-component")).toMatch(/^desktop_.*_job_progress_cancel_button$/);
      fireEvent.click(cancelButton);
      const confirmation = await screen.findByRole("dialog", { name: "이 작업을 취소할까요?" });
      expect(post).not.toHaveBeenCalled();
      // Let the real outside-pointer listeners observe the portalled approval.
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      const approve = within(confirmation).getByRole("button", { name: "작업 취소" });
      fireEvent.pointerDown(approve);
      fireEvent.mouseDown(approve);
      fireEvent.click(approve);

      await waitFor(() => expect(post).toHaveBeenCalledWith(`/eformsign-docs/jobs/${job.jobId}/cancel`));
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "이 작업을 취소할까요?" })).not.toBeInTheDocument());
      expect(screen.getByRole("dialog", { name: "전자문서 작업" })).toBeInTheDocument();
      expect(trigger).toBeInTheDocument();
      expect(trigger).toHaveTextContent("0");
      expect(screen.getByText("처리중인 전자문서가 없습니다.")).toBeVisible();
      expect(screen.getByText("확인이 필요한 전자문서가 없습니다.")).toBeVisible();
      expect(screen.queryByRole("button", { name: /김하늘.*상세 보기/ })).not.toBeInTheDocument();
      expect(document.querySelector('[data-slot="sliding-detail-panel"]')).toHaveAttribute("data-open", "false");
      const close = screen.getByRole("button", { name: "전자문서 작업 닫기" });
      await waitFor(() => expect(close).toHaveFocus());
      expect(get.mock.calls.filter(([url]) => url === "/eformsign-docs/jobs/summary").length).toBeGreaterThan(1);
      expect(get.mock.calls.filter(([url]) => url === "/eformsign-docs/jobs").length).toBeGreaterThan(1);
      fireEvent.click(close);
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "전자문서 작업" })).not.toBeInTheDocument());
      expect(trigger).not.toBeInTheDocument();
      expect(document.querySelector(`[data-component="${base}_stats"]`)).not.toBeInTheDocument();
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
    }
  });

  it("renders nothing when it has no items and the jobs card is hidden", async () => {
    const getSummary = jest.spyOn(eformsignApi, "getDocumentJobSummary").mockResolvedValue(makeSummary());

    render(
      <JobsTestWrapper queryClient={createTestQueryClient()}>
        <StatsBar name="dashboard" items={[]} showDocumentJobs="whenActive" />
      </JobsTestWrapper>,
    );

    await waitFor(() => expect(getSummary).toHaveBeenCalled());
    expect(document.querySelector('[data-component="dashboard_stats"]')).not.toBeInTheDocument();
  });

  it("shows an item-less bar once the jobs card has something to show", async () => {
    jest.spyOn(eformsignApi, "getDocumentJobSummary").mockResolvedValue(makeSummary({ activeCount: 1 }));

    render(
      <JobsTestWrapper queryClient={createTestQueryClient()}>
        <StatsBar name="dashboard" items={[]} showDocumentJobs="whenActive" />
      </JobsTestWrapper>,
    );

    expect(await screen.findByRole("button", CARD)).toBeInTheDocument();
    expect(document.querySelector('[data-component="dashboard_stats"]')).toBeInTheDocument();
  });

  it("renders no jobs card and needs no provider when the prop is omitted", () => {
    render(<StatsBar name="plain" items={ITEMS} />);

    expect(screen.queryByRole("button", CARD)).not.toBeInTheDocument();
    expect(screen.getByText("둘째")).toBeInTheDocument();
  });
  it("supports independent item loading while retaining the shared default", () => {
    const { container } = render(<StatsBar name="desktop_chat_stats" isLoading items={[
      { icon: Clock3, value: 7, label: "공유 로딩" },
      { icon: Clock3, value: 0, label: "독립 완료", isLoading: false },
      { icon: Clock3, value: 9, label: "독립 로딩", isLoading: true },
    ]} />);
    expect(screen.getByText("0")).toBeInTheDocument();
    expect(screen.queryByText("7")).not.toBeInTheDocument();
    expect(screen.queryByText("9")).not.toBeInTheDocument();
    expect(container.querySelector('[data-component="desktop_chat_stats_stats_item-1"]')).toHaveTextContent("독립 완료");
  });
});

describe("StatsBar trailing slot", () => {
  it("renders trailing after existing mapped items", () => {
    render(<JobsTestWrapper queryClient={createTestQueryClient()}>
      <StatsBar name="desktop_clients_page" items={ITEMS} trailing={<span>추가 통계</span>} />
    </JobsTestWrapper>);
    const bar = document.querySelector('[data-component="desktop_clients_page_stats"]')!;
    expect(bar.lastElementChild).toHaveTextContent("추가 통계");
    expect(bar.children[0]).toHaveAttribute("data-component", "desktop_clients_page_stats_item-0");
    expect(bar.children[1]).toHaveAttribute("data-component", "desktop_clients_page_stats_item-1");
  });

  it("preserves the empty-row early return even with a trailing slot", () => {
    render(<JobsTestWrapper queryClient={createTestQueryClient()}>
      <StatsBar name="desktop_clients_page" items={[]} trailing={<span>추가 통계</span>} />
    </JobsTestWrapper>);
    expect(document.querySelector('[data-component="desktop_clients_page_stats"]')).toBeNull();
    expect(screen.queryByText("추가 통계")).not.toBeInTheDocument();
  });
});

describe("StatsBar overflow=\"scroll\"", () => {
  const renderRow = (onClick = jest.fn()) => {
    render(
      <JobsTestWrapper queryClient={createTestQueryClient()}>
        <StatsBar name="clients" items={ITEMS} overflow="scroll" trailing={<button type="button" onClick={onClick}>열기</button>} />
      </JobsTestWrapper>,
    );
    const row = document.querySelector<HTMLElement>('[data-slot="stats-bar-scroll"]')!;
    Object.defineProperty(row, "scrollWidth", { configurable: true, value: 900 });
    Object.defineProperty(row, "clientWidth", { configurable: true, value: 400 });
    return { row, onClick, button: screen.getByRole("button", { name: "열기" }) };
  };
  const pointer = (type: string, clientX: number) =>
    Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX }), { pointerType: "mouse" });

  it("slides the row with a mouse drag and does not open the card under it", () => {
    const { row, onClick, button } = renderRow();

    fireEvent(button, pointer("pointerdown", 300));
    fireEvent(window, pointer("pointermove", 180));
    expect(row.scrollLeft).toBe(120);
    fireEvent(window, pointer("pointerup", 180));
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();

    fireEvent(window, pointer("pointermove", 100));
    expect(row.scrollLeft).toBe(120);
  });

  it("marks only the ends that still hide cards", () => {
    const { row } = renderRow();
    const scrollTo = (left: number) => {
      row.scrollLeft = left;
      fireEvent.scroll(row);
      return [row.dataset.moreStart, row.dataset.moreEnd];
    };

    expect(scrollTo(0)).toEqual(["false", "true"]);
    expect(scrollTo(200)).toEqual(["true", "true"]);
    expect(scrollTo(500)).toEqual(["true", "false"]);

    Object.defineProperty(row, "scrollWidth", { configurable: true, value: 400 });
    expect(scrollTo(0)).toEqual(["false", "false"]);
  });

  it("keeps a plain click on a card", () => {
    const { row, onClick, button } = renderRow();

    fireEvent(button, pointer("pointerdown", 300));
    fireEvent(window, pointer("pointermove", 298));
    fireEvent(window, pointer("pointerup", 298));
    fireEvent.click(button);
    expect(row.scrollLeft).toBe(0);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("puts the summary notice under the row instead of inside it", async () => {
    setBranchCookie("branch-a");
    jest.spyOn(eformsignApi, "getDocumentJobs").mockResolvedValue(makeJobList());
    jest.spyOn(eformsignApi, "getDocumentJobSummary").mockRejectedValue(new Error("down"));
    render(
      <JobsTestWrapper queryClient={createTestQueryClient()}>
        <StatsBar name="clients" items={ITEMS} overflow="scroll" showDocumentJobs="always" />
      </JobsTestWrapper>,
    );

    const notice = await screen.findByText("전자문서 처리 현황을 불러오지 못했어요");
    expect(document.querySelector('[data-slot="stats-bar-scroll"]')).not.toContainElement(notice);
    setBranchCookie(null);
    jest.restoreAllMocks();
  });
});
