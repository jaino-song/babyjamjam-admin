import { fireEvent, render, screen, within } from "@testing-library/react";

import { useAllConsultationInquiries, useConsultationInquiries } from "@/hooks/useConsultationInquiries";
import type { ConsultationInquiry, ConsultationInquiryListResponse } from "@/services/api";
import ConsultationsPage from "./page";

jest.mock("next/navigation", () => ({
  ...jest.requireActual("next/navigation"),
  usePathname: () => "/consultations",
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
}));
let mockDocumentJobs: Record<string, unknown> = {};
jest.mock("@/features/document-jobs/DocumentJobsProvider", () => {
  const actual = jest.requireActual("@/features/document-jobs/DocumentJobsProvider");
  return { ...actual, useDocumentJobs: () => ({ ...actual.useDocumentJobs(), ...mockDocumentJobs }) };
});
jest.mock("@/hooks/useConsultationInquiries", () => ({
  useConsultationInquiries: jest.fn(),
  useAllConsultationInquiries: jest.fn(),
  useMarkConsultationInquiryRead: () => ({ mutate: jest.fn() }),
}));

const inquiry: ConsultationInquiry = {
  id: "1", branchId: "test", publicBranchSlug: "test", motherName: "캐시 상담",
  phone: "01000000000", address: "서울", dueDate: "2026-10-01", birthExperience: "초산",
  voucherType: null, preferredCaregiverName: null, referralSource: "", privacyAcceptedAt: "2026-10-01",
  selectedServices: null, additionalNotes: null, source: "website", status: "contacted", readAt: null,
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
};

function response(rows: ConsultationInquiry[]): ConsultationInquiryListResponse {
  return { data: rows, total: rows.length, page: 1, limit: 50, totalPages: 1 };
}

const listRefetch = jest.fn();
const searchRefetch = jest.fn();
const statsRefetch = jest.fn();
type QueryState = { data: ConsultationInquiryListResponse | undefined; isError: boolean; isLoading: boolean; isFetching: boolean; isPaused?: boolean; status?: string; fetchStatus?: string; refetch: typeof listRefetch };
let list: QueryState;
let search: QueryState;
let stats: QueryState;

function statValues(container: HTMLElement) {
  // The shared jobs card is not a statistic of this page; its own loading is covered separately.
  return Array.from(container.querySelectorAll('[data-slot="stat-mini-value"]'))
    .filter((node) => !node.closest('[data-component*="_stats_document-jobs"]'))
    .map((node) => node.textContent);
}

const JOBS_CARD = '[data-component*="_stats_document-jobs"]';
const jobsStates = {
  pending: { summary: undefined, isSummaryLoading: true, total: 0, unresolvedCount: 0 },
  zero: { summary: { activeCount: 0, unresolvedCount: 0 }, isSummaryLoading: false, total: 0, unresolvedCount: 0 },
  active: { summary: { activeCount: 1, unresolvedCount: 0 }, isSummaryLoading: false, total: 1, unresolvedCount: 0 },
} as const;

function jobsCard(container: HTMLElement) {
  return container.querySelector(`[data-slot="document-jobs-trigger"]${JOBS_CARD}`) as HTMLElement;
}

function pageStatCards(container: HTMLElement) {
  return Array.from(container.querySelectorAll('[data-slot="stat-mini"]'))
    .filter((card) => !card.closest('[data-component*="_stats_document-jobs"]') && !card.matches('[data-component*="_stats_document-jobs"]'));
}

function enterSearch() {
  fireEvent.click(screen.getByRole("button", { name: "검색 열기" }));
  fireEvent.change(screen.getByRole("textbox", { name: "검색어" }), { target: { value: "캐시" } });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockDocumentJobs = {};
  list = { data: undefined, isError: true, isLoading: false, isFetching: false, refetch: listRefetch };
  search = { ...list, refetch: searchRefetch };
  stats = { ...list, refetch: statsRefetch };
  // Query boundaries are mocked, not the page's real list, stats or failure components.
  jest.mocked(useConsultationInquiries).mockImplementation((params) =>
    (params.readState === "all" ? stats : list) as unknown as ReturnType<typeof useConsultationInquiries>);
  jest.mocked(useAllConsultationInquiries).mockImplementation(() => search as unknown as ReturnType<typeof useAllConsultationInquiries>);
});

describe("ConsultationsPage load failure", () => {
  it.each([false, true])("keeps paused unknown search=%s and stats loading", (searching) => {
    list = { ...list, isError: false, isPaused: true, status: "pending", fetchStatus: "paused" };
    search = { ...list, refetch: searchRefetch };
    stats = { ...list, refetch: statsRefetch };
    const { container } = render(<ConsultationsPage />);
    if (searching) enterSearch();
    expect(statValues(container)).not.toContain("0");
    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
    expect(screen.queryByText("상담 문의가 없습니다")).not.toBeInTheDocument();
    expect(screen.queryByText("검색 결과가 없습니다")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([false, true])("keeps already loaded stats while list/search=%s is still waiting, then resolves the list only", (searching) => {
    const contacted = { ...inquiry, id: "1", status: "contacted" as const };
    const closed = { ...inquiry, id: "2", motherName: "종료 상담", status: "closed" as const };
    const pendingQuery = { data: undefined, isError: false, isLoading: true, isFetching: true, status: "pending", fetchStatus: "fetching" };
    list = { ...list, ...pendingQuery };
    search = { ...search, ...pendingQuery };
    stats = { ...stats, data: response([contacted, closed]), isError: false };
    const { container, rerender } = render(<ConsultationsPage />);
    if (searching) enterSearch();

    const statCards = pageStatCards(container);
    // Stats follow only the stats response: real values and no waiting slots in the stat cards.
    expect(statValues(container)).toEqual(["2", "2", "1", "1"]);
    for (const card of statCards) {
      expect(card).not.toHaveAttribute("aria-busy");
      expect(card.querySelector('[data-slot="skeleton"]')).not.toBeInTheDocument();
    }
    // The list is the only waiting region and does not claim an empty result.
    expect(container.querySelector('[data-slot="list-panel"] [data-slot="skeleton"]')).toBeInTheDocument();
    expect(screen.queryByText("상담 문의가 없습니다")).not.toBeInTheDocument();
    expect(screen.queryByText("검색 결과가 없습니다")).not.toBeInTheDocument();

    list = { ...list, data: response([contacted, closed]), isLoading: false, isFetching: false };
    search = { ...search, data: response([contacted, closed]), isLoading: false, isFetching: false };
    rerender(<ConsultationsPage />);
    expect(pageStatCards(container)).toEqual(statCards);
    expect(statValues(container)).toEqual(["2", "2", "1", "1"]);
    expect(screen.getByText("캐시 상담")).toBeVisible();
    expect(container.querySelector('[data-slot="list-panel"] [data-slot="skeleton"]')).not.toBeInTheDocument();
  });

  it("ignores the disabled no-term search while the list and stats succeeded", () => {
    list = { ...list, data: response([]), isError: false };
    stats = { ...stats, data: response([]), isError: false };
    search = { ...search, isError: false, status: "pending", fetchStatus: "idle", isPaused: false };
    const { container } = render(<ConsultationsPage />);
    expect(jest.mocked(useAllConsultationInquiries)).toHaveBeenLastCalledWith(expect.anything(), false);
    expect(statValues(container)).toEqual(["0", "0", "0", "0"]);
    expect(screen.getByText("상담 문의가 없습니다")).toBeVisible();
    expect(container.querySelector('[data-slot="skeleton"]')).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps paused unknown stats loading independently of a successful empty list", () => {
    list = { ...list, data: response([]), isError: false };
    stats = { ...stats, isError: false, isPaused: true, status: "pending", fetchStatus: "paused" };
    const { container } = render(<ConsultationsPage />);
    expect(statValues(container)).not.toContain("0");
    for (const label of ["이번달 전체 상담", "읽지 않음", "연락 완료", "종료"]) {
      const statLabel = screen.getByText(label, { selector: '[data-slot="stat-mini-label"]' });
      const card = statLabel.closest('[data-slot="stat-mini"]');
      expect(statLabel).toBeVisible();
      expect(card).toHaveAttribute("aria-busy", "true");
      expect(card?.querySelector('[data-slot="stat-mini-value"].skeleton-base')).toBeVisible();
      expect(card?.querySelector('[data-slot="stat-mini-counter"]')).toBeVisible();
    }
    expect(screen.getByText("상담 문의가 없습니다")).toBeVisible();
    expect(container.querySelector('[data-slot="list-panel"] [data-slot="skeleton"]')).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([false, true])("keeps cached search=%s and stats visible while paused", (searching) => {
    list = { ...list, data: response([inquiry]), isError: false, isPaused: true };
    search = { ...list, refetch: searchRefetch };
    stats = { ...list, refetch: statsRefetch };
    const { container } = render(<ConsultationsPage />);
    if (searching) enterSearch();
    expect(statValues(container)).toEqual(["1", "1", "1", "0"]);
    expect(screen.getByText("캐시 상담")).toBeVisible();
    expect(container.querySelector('[data-slot="skeleton"]')).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([false, true])("shows an actionable panel, not empty or zero, for failed search=%s", (searching) => {
    const { container } = render(<ConsultationsPage />);
    if (searching) enterSearch();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveAttribute("data-size", "panel");
    expect(alert).toHaveTextContent("불러오지 못했습니다");
    expect(alert).toHaveClass("pointer-events-auto");
    expect(screen.queryByText("상담 문의가 없습니다")).not.toBeInTheDocument();
    expect(screen.queryByText("검색 결과가 없습니다")).not.toBeInTheDocument();
    expect(statValues(container)).toEqual(["—", "—", "—", "—"]);
    fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
    expect(searching ? searchRefetch : listRefetch).toHaveBeenCalledTimes(1);
    expect(searching ? listRefetch : searchRefetch).not.toHaveBeenCalled();
  });

  it.each([false, true])("shows successful empty search=%s with real zeroes and no alert", (searching) => {
    list = { ...list, data: response([]), isError: false };
    search = { ...search, data: response([]), isError: false };
    stats = { ...stats, data: response([]), isError: false };
    const { container } = render(<ConsultationsPage />);
    if (searching) enterSearch();
    expect(screen.getByText(searching ? "검색 결과가 없습니다" : "상담 문의가 없습니다")).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(statValues(container)).toEqual(["0", "0", "0", "0"]);
  });

  it.each([false, true])("keeps cached search=%s rows and stats with one notice and in-flight retry disabled", (searching) => {
    list = { ...list, data: response([inquiry]), isError: false };
    search = { ...search, data: response([inquiry]), isError: false };
    stats = { ...stats, data: response([inquiry]), isError: false };
    const { container, rerender } = render(<ConsultationsPage />);
    if (searching) enterSearch();
    list = { ...list, isError: true };
    search = { ...search, isError: true };
    stats = { ...stats, isError: true };
    rerender(<ConsultationsPage />);
    const alert = screen.getByRole("alert");
    const row = screen.getByText("캐시 상담");
    expect(alert).toHaveAttribute("data-size", "inline");
    expect(alert).toHaveTextContent("최신 정보를 불러오지 못했습니다");
    expect(alert.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row).toBeVisible();
    expect(statValues(container)).toEqual(["1", "1", "1", "0"]);
    fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
    expect(searching ? searchRefetch : listRefetch).toHaveBeenCalledTimes(1);
    list = { ...list, isFetching: true };
    search = { ...search, isFetching: true };
    rerender(<ConsultationsPage />);
    expect(within(screen.getByRole("alert")).getByRole("button", { name: "다시 시도 중" })).toBeDisabled();
    expect(screen.getByText("캐시 상담")).toBeVisible();
  });

  it("preserves a cached empty response on failed refetch with an inline notice", () => {
    list = { ...list, data: response([]) };
    stats = { ...stats, data: response([]) };
    const { container } = render(<ConsultationsPage />);
    expect(screen.getByRole("alert")).toHaveAttribute("data-size", "inline");
    expect(screen.getByText("상담 문의가 없습니다")).toBeVisible();
    expect(statValues(container)).toEqual(["0", "0", "0", "0"]);
  });

  it("keeps stats unknown independently when the list succeeded", () => {
    list = { ...list, data: response([]), isError: false };
    const { container } = render(<ConsultationsPage />);
    expect(screen.getByText("상담 문의가 없습니다")).toBeVisible();
    expect(statValues(container)).toEqual(["—", "—", "—", "—"]);
  });

  it("keeps a selected row when a later query has no response and fails", () => {
    list = { ...list, data: response([inquiry]), isError: false };
    stats = { ...stats, data: response([inquiry]), isError: false };
    const { rerender } = render(<ConsultationsPage />);
    fireEvent.click(screen.getByRole("button", { name: /캐시 상담/ }));
    list = { ...list, data: undefined, isError: true };
    rerender(<ConsultationsPage />);
    expect(screen.getByRole("alert")).toHaveAttribute("data-size", "inline");
    expect(screen.getByRole("button", { name: /캐시 상담/ })).toBeVisible();
    expect(screen.queryByText("상담 문의가 없습니다")).not.toBeInTheDocument();
  });

  it("keeps existing loading skeletons during a no-data retry", () => {
    list = { ...list, isError: false, isLoading: true, isFetching: true };
    const { container } = render(<ConsultationsPage />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("상담 문의가 없습니다")).not.toBeInTheDocument();
    expect(container.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
  });
});

describe("ConsultationsPage document jobs slot", () => {
  it("keeps the jobs card first and in place from pending to loaded while the stats follow only their own query", () => {
    const loaded = { ...list, data: response([{ ...inquiry, status: "contacted" as const }]), isError: false };
    list = loaded; search = loaded; stats = loaded;
    mockDocumentJobs = jobsStates.pending;
    const { container, rerender } = render(<ConsultationsPage />);
    const bar = container.querySelector('[data-slot="stats-bar"]') as HTMLElement;
    const card = jobsCard(container);

    expect(bar.firstElementChild).toBe(card);
    expect(card).toHaveAttribute("aria-busy", "true");
    expect(within(card).getByText("전자문서 처리중")).toBeVisible();
    expect(pageStatCards(container)).toHaveLength(4);
    // A pending jobs summary never makes the page's own stats wait.
    for (const stat of pageStatCards(container)) expect(stat).not.toHaveAttribute("aria-busy");
    expect(statValues(container)).toEqual(["1", "1", "1", "0"]);

    for (const state of [jobsStates.zero, jobsStates.active]) {
      mockDocumentJobs = state;
      rerender(<ConsultationsPage />);
      expect(jobsCard(container)).toBe(card);
      expect(bar.firstElementChild).toBe(card);
      expect(card).not.toHaveAttribute("aria-busy");
      expect(within(card).getByText("전자문서 처리중")).toBeVisible();
      expect(within(card).getByText(String(state.summary.activeCount))).toBeVisible();
      expect(statValues(container)).toEqual(["1", "1", "1", "0"]);
    }
  });

  it("does not make the jobs card wait for the page stats", () => {
    mockDocumentJobs = jobsStates.zero;
    list = { ...list, isError: false, isPaused: true, status: "pending", fetchStatus: "paused" };
    search = { ...list, refetch: searchRefetch };
    stats = { ...list, refetch: statsRefetch };
    const { container } = render(<ConsultationsPage />);
    expect(container.querySelector('[data-slot="stats-bar"]')?.firstElementChild).toBe(jobsCard(container));
    expect(jobsCard(container)).not.toHaveAttribute("aria-busy");
    for (const stat of pageStatCards(container)) expect(stat).toHaveAttribute("aria-busy", "true");
  });
});
