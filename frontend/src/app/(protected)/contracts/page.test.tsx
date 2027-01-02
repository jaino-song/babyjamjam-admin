import fs from "node:fs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Clock3 } from "lucide-react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import type { EformsignDocClientSummary, EformsignDocument as EformsignApiDocument } from "@babyjamjam/shared/types/eformsign";

import { api } from "@/lib/api/client";
import { eformsignApi } from "@/services/api";
import { messageTriggerKeys } from "@/features/message-triggers/hooks/keys";
import { serviceRecordsApi } from "@/features/service-records/api/service-records.api";
import type { ServiceRecordOverview, ServiceRecordSession } from "@/features/service-records/types";
import type { EformsignDocument } from "@/lib/eformsign/types";
import { queryKeyRootsForKinds } from "@/lib/realtime/entity-query-keys";
import { CONTRACT_END_DATE_ALIASES } from "@/lib/eformsign/contract-field-dates";
import { ContractStatsBar } from "@/components/app/contracts/ContractStatsBar";

import ContractsPage, { ContractDetail, contractStatsQueryKeys, getContractStatsValues } from "./page";

const source = fs.readFileSync(require.resolve("./page"), "utf8");

describe("ContractsPage provider summaries", () => {
  it("joins repeated provider names and renders only populated provider cards", () => {
    expect(source).toContain("const provider1Names =");
    expect(source).toContain('const provider1Name = provider1Names.join(", ")');
    expect(source).toContain('value: provider1Name || "–"');
    expect(source).toContain("const providers =");
    expect(source).toContain(".filter((provider) => provider.name || provider.contact)");
    expect(source).toContain('providers.length === 1 ? "제공인력"');
  });

  it("derives the contract end date through split and full-field aliases", () => {
    expect(source).toContain("formatIsoDateInput(\n    extractFieldDate(detailedDocument");
    expect(CONTRACT_END_DATE_ALIASES.full).toEqual(["계약 종료일", "계약종료일", "endDate", "contractEndDate"]);
  });
});

describe("ContractsPage server-side search", () => {
  // A guard against reintroduction, not a behaviour test. Filtering the server's
  // pages client-side is what left hasNextPage describing the UNfiltered table,
  // so the list kept pulling pages that were filtered away and never stopped.
  // What the search actually sends is covered for real in
  // src/hooks/__tests__/useInfiniteContracts.search.test.tsx, which drives the
  // hook and asserts on the request; those tests fail when the fix is reverted.
  //
  // Asserting on source text cannot tell working code from a plausible string,
  // so this file deliberately keeps only the absence check: it survives
  // renames and formatting, and there is no way to satisfy it while still
  // filtering.
  it("no longer filters the server's pages client-side", () => {
    expect(source).not.toContain("matchesDocumentSearch");
  });
});

describe("ContractsPage infinite-scroll presentation", () => {
  it("does not append placeholder rows while fetching the next page", () => {
    expect(source).not.toContain("fetchingMoreCount");
  });
});

describe("ContractsPage maternity template whitelist", () => {
  // A guard against reintroduction, not a behaviour test. The maternity list once
  // showed every non-제공기록지 document in the eformsign account — including
  // unrelated templates (e.g. 근로계약서) — because the section's filter was a
  // blacklist. It was later whitelisted by client-side template arithmetic, which
  // mobile never picked up and the two surfaces diverged. The decision now lives
  // in the backend (EformsignTemplateScopeService resolves the branch's
  // area_template registry from section=maternity), so the page must only name
  // the section; computing template lists here would silently drift from mobile
  // again.
  it("names the section and lets the server resolve the template filter", () => {
    expect(source).toContain("section: contractsSection");
    expect(source).not.toContain("buildContractTemplateFilter(");
    expect(source).not.toContain("maternityTemplateIds");
  });
});

const CONTRACT_STATS_ITEMS: ComponentProps<typeof ContractStatsBar>["items"] = [
  { icon: Clock3, value: 0, label: "검토 필요", counter: "건" },
  { icon: Clock3, value: 0, label: "서명 완료", counter: "건" },
  { icon: Clock3, value: 0, label: "이용자 완료 필요", counter: "건" },
  { icon: Clock3, value: 0, label: "작성 대기중", counter: "건" },
  { icon: Clock3, value: 0, label: "기간 만료", counter: "건" },
];

function renderContractStatsBar(
  overrides: Partial<ComponentProps<typeof ContractStatsBar>> = {},
) {
  return render(
    <ContractStatsBar
      name="contracts"
      items={CONTRACT_STATS_ITEMS}
      showDocumentJobs={false}
      {...overrides}
    />,
  );
}

describe("ContractsPage contract stats states", () => {
  it("keeps successful empty responses as genuine zeroes while undefined stays unavailable", () => {
    expect(getContractStatsValues(undefined)).toBeNull();
    expect(getContractStatsValues({ documents: [] })).toEqual({
      reviewNeeded: 0,
      signed: 0,
      sendRequired: 0,
      drafting: 0,
      expired: 0,
    });
  });

  it("shows unavailable markers and a local retry after an initial stats failure", () => {
    const onRetryStats = jest.fn();
    renderContractStatsBar({
      items: CONTRACT_STATS_ITEMS.map((item) => ({ ...item, value: "—" })),
      statsError: new Error("status counts unavailable"),
      onRetryStats,
    });

    expect(screen.getByRole("alert")).toHaveTextContent("계약 통계를 불러오지 못했어요");
    expect(screen.getAllByText("—")).toHaveLength(CONTRACT_STATS_ITEMS.length);
    expect(screen.queryAllByText("0")).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "계약 통계 다시 시도" }));
    expect(onRetryStats).toHaveBeenCalledTimes(1);
  });

  it("retains successful values and marks the bar stale after a refresh failure", () => {
    renderContractStatsBar({
      items: CONTRACT_STATS_ITEMS.map((item, index) => ({ ...item, value: index + 1 })),
      statsError: new Error("refresh failed"),
      statsHasData: true,
      onRetryStats: jest.fn(),
    });

    expect(screen.getByRole("alert")).toHaveTextContent("최근 성공한 통계를 표시하고 있어요");
    expect(screen.getByRole("alert")).toHaveTextContent("계약 통계를 최신 상태로 불러오지 못했어요");
    for (const value of [1, 2, 3, 4, 5]) {
      expect(screen.getByText(String(value))).toBeInTheDocument();
    }
  });

  it("partitions status-counts caches by the authorized branch scope", () => {
    expect(contractStatsQueryKeys.statusCounts("branch-a")).not.toEqual(
      contractStatsQueryKeys.statusCounts("branch-b"),
    );
    expect(contractStatsQueryKeys.statusCounts("branch-a")).toEqual([
      "eformsign-status-counts",
      "branch-a",
    ]);
    expect(contractStatsQueryKeys.statusCounts(null)).toEqual([
      "eformsign-status-counts",
      "unavailable",
    ]);
  });
});

function pendingDetailDocumentFixture(): EformsignDocument {
  // status_type "060" (customer signature step: step_type "05", step_name "이용자")
  // — the customer has NOT signed yet, so the receipt-send gate must withhold
  // the button (backend would reject the send with contract_not_signed).
  return {
    ...receiptDetailDocumentFixture(),
    current_status: {
      status_type: "060",
      status_doc_type: "",
      status_doc_detail: "",
      step_type: "05",
      step_index: "1",
      step_name: "이용자",
      step_recipients: [],
      step_group: 0,
      expired_date: 0,
      _expired: false,
    },
  } as unknown as EformsignDocument;
}

// ---------------------------------------------------------------------------
// F2: behavioral coverage of the manual receipt-send interaction (trigger ->
// confirm dialog -> mutation), rendering ContractDetail directly rather than
// the full ContractsPage list/search tree. Mutants this guards against:
//   - ReceiptSendConfirmDialog's onConfirm wired to a no-op
//   - the "영수증 문자 발송" trigger calling sendReceiptLink.mutate() directly,
//     bypassing the confirm dialog
// ---------------------------------------------------------------------------
interface MockPdfDocumentProps {
  children: ReactNode;
  onLoadSuccess?: (info: { numPages: number }) => void;
}
interface MockPdfPageProps {
  pageNumber: number;
}

// 문서 보기 is present (disabled) while the detail loads; it opens only once the detail settles.
async function enabledPreviewTrigger() {
  return waitFor(() => {
    const trigger = screen.getByRole("button", { name: "문서 보기" });
    expect(trigger).toBeEnabled();
    return trigger;
  });
}

jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/contracts",
}));
jest.mock("@/hooks/useEformsignAuth", () => ({
  useEformsignAuth: () => ({ isAuthenticated: true, isLoading: false, error: null }),
}));
jest.mock("@/hooks/useEformsignDocsLiveStream", () => ({
  useEformsignDocsLiveStream: () => undefined,
}));
jest.mock("@/lib/pdf-config", () => ({}));
jest.mock("react-pdf", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  return {
    Document: ({ children, onLoadSuccess }: MockPdfDocumentProps) => {
      React.useEffect(() => {
        onLoadSuccess?.({ numPages: 1 });
      }, [onLoadSuccess]);
      return <div data-testid="pdf-document">{children}</div>;
    },
    Page: ({ pageNumber }: MockPdfPageProps) => <div data-testid={`pdf-page-${pageNumber}`}>Page {pageNumber}</div>,
  };
});

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function receiptDetailDocumentFixture(): EformsignDocument {
  return {
    id: "doc-1",
    document_number: "C-0001",
    template: { id: "template-1", name: "산모 서비스 계약서" },
    document_name: "산모신생아건강관리서비스 계약서",
    creator: { recipient_type: "01", id: "creator", name: "인천 아이미래로" },
    created_date: 1756800000000,
    last_editor: { recipient_type: "01", id: "editor", name: "인천 아이미래로" },
    updated_date: 1756800000000,
    // status_type "003" (doc_complete) resolves to the "completed" category, which
    // always shows the single unconditional "문서 보기" trigger (never the
    // 검토 필요 review-action branch) — keeps this test's render surface minimal.
    current_status: {
      status_type: "003",
      status_doc_type: "",
      status_doc_detail: "",
      step_type: "05",
      step_index: "2",
      step_name: "이용자",
      step_recipients: [],
      step_group: 0,
      expired_date: 0,
      _expired: false,
    },
    fields: [],
    next_status: [],
    previous_status: [],
    histories: [],
    recipients: [],
    detail_template_info: [],
  } as unknown as EformsignDocument;
}

function serviceRecordReviewNeededFixture(): EformsignDocument {
  // 060 + 제공기관 검토 step (no contract end date) resolves to "검토 필요",
  // which routes ContractDetail into the review-action header branch.
  return {
    ...receiptDetailDocumentFixture(),
    template: { id: "template-2", name: "산모·신생아 건강관리 서비스 제공기록지" },
    document_name: "김고객 제공기록지",
    current_status: {
      status_type: "060",
      status_doc_type: "",
      status_doc_detail: "",
      step_type: "06",
      step_index: "3",
      step_name: "제공기관 검토",
      step_recipients: [{ recipient_type: "01" }],
      step_group: 0,
      expired_date: 0,
      _expired: false,
    },
  } as unknown as EformsignDocument;
}

async function renderContractDetailAndOpenPreview() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const doc = receiptDetailDocumentFixture();

  render(
    <QueryClientProvider client={queryClient}>
      <ContractDetail data-component="desktop_contracts_detail" document={doc} />
    </QueryClientProvider>,
  );

  fireEvent.click(await enabledPreviewTrigger());
  await screen.findByTestId("pdf-document");

  const sendButton = document.body.querySelector(
    '[data-component="desktop_contracts_detail_dialogs_document-preview_footer_file-actions_receipt-send"]',
  ) as HTMLButtonElement | null;
  expect(sendButton).not.toBeNull();
  return { sendButton: sendButton as HTMLButtonElement, queryClient };
}

describe("ContractDetail manual receipt-send interaction", () => {
  const originalFetch = global.fetch;

  beforeAll(() => {
    global.ResizeObserver = ResizeObserverMock as typeof ResizeObserver;
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  beforeEach(() => {
    global.fetch = jest.fn(async () => ({ ok: true, status: 200 })) as unknown as typeof fetch;
    jest.spyOn(api, "get").mockImplementation(async (url: string) => {
      if (typeof url === "string" && url.startsWith("/eformsign/documents/")) {
        return { data: receiptDetailDocumentFixture() };
      }
      return { data: [] };
    });
    jest.spyOn(api, "post").mockResolvedValue({ data: {} } as never);
    jest.spyOn(eformsignApi, "getDocument").mockResolvedValue(receiptDetailDocumentFixture() as never);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each(["1986.7.9", "1986년 7월 9일", "1986. 7. 9.", "1986 07 09", "86.7.9", "１９８６．７．９", "1986-07-09 00:00:00"])("renders document birthday %s as YYYY-MM-DD", async (raw) => {
    const doc = receiptDetailDocumentFixture();
    doc.fields = [{ id: "이용자 생년월일", value: raw, type: "text" }];
    jest.spyOn(eformsignApi, "getDocument").mockResolvedValue(doc as never);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <ContractDetail data-component="desktop_contracts_detail" document={doc} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("1986-07-09")).toBeInTheDocument();
    expect(screen.queryByText(raw)).not.toBeInTheDocument();
  });

  it("keeps the 문서 보기 label disabled and holds the review slot with a skeleton while loading", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const doc = receiptDetailDocumentFixture();
    let resolveDetail: (document: EformsignDocument) => void = () => {};
    const pendingDetail = new Promise<EformsignDocument>((resolve) => {
      resolveDetail = resolve;
    });
    jest.spyOn(eformsignApi, "getDocument").mockReturnValue(pendingDetail as never);

    render(
      <QueryClientProvider client={queryClient}>
        <ContractDetail data-component="desktop_contracts_detail" document={doc} />
      </QueryClientProvider>,
    );

    expect(screen.getByRole("status", { name: "계약 작업 불러오는 중" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "문서 보기" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "검토 완료 확인" })).not.toBeInTheDocument();

    await act(async () => {
      resolveDetail(doc);
      await pendingDetail;
    });

    await waitFor(() =>
      expect(screen.queryByRole("status", { name: "계약 작업 불러오는 중" })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "문서 보기" })).toBeInTheDocument();
  });

  // The detail response carries the backend's serve-time display_status. An unassigned
  // contract (no client) at the provider-review step is 고객 등록 필요 in the list, which
  // offers no finalize button; the detail must say the same instead of re-deriving 검토 필요.
  describe("provider-review step contract", () => {
    function providerReviewContractFixture(displayStatus: string | undefined): EformsignDocument {
      return {
        ...serviceRecordReviewNeededFixture(),
        template: { id: "template-1", name: "산모 서비스 계약서" },
        document_name: "산모신생아건강관리서비스 계약서",
        current_status: {
          ...(serviceRecordReviewNeededFixture().current_status as object),
          status_type: "070",
        },
        ...(displayStatus === undefined ? {} : { display_status: displayStatus }),
      } as unknown as EformsignDocument;
    }

    async function renderProviderReviewDetail(listRow: EformsignDocument, detail: EformsignDocument) {
      jest.spyOn(eformsignApi, "getDocument").mockResolvedValue(detail as never);
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={queryClient}>
          <ContractDetail data-component="desktop_contracts_detail" document={listRow} />
        </QueryClientProvider>,
      );
      await waitFor(() =>
        expect(screen.queryByRole("status", { name: "계약 작업 불러오는 중" })).not.toBeInTheDocument(),
      );
    }

    it("offers no finalize button for an unassigned contract once the detail loads", async () => {
      await renderProviderReviewDetail(
        providerReviewContractFixture("unassigned"),
        providerReviewContractFixture("unassigned"),
      );

      expect(screen.queryByRole("button", { name: "검토 완료 확인" })).not.toBeInTheDocument();
      expect(screen.queryByText("검토 필요")).not.toBeInTheDocument();
      expect(screen.getAllByText("고객 등록 필요").length).toBeGreaterThan(0);
    });

    it("lets the detail's display_status win over the list row's", async () => {
      // The list row still says review; the detail (fresher) says the contract is unassigned.
      await renderProviderReviewDetail(
        providerReviewContractFixture("review"),
        providerReviewContractFixture("unassigned"),
      );

      expect(screen.queryByRole("button", { name: "검토 완료 확인" })).not.toBeInTheDocument();
    });

    it("keeps the finalize button for an assigned contract the backend resolves to review", async () => {
      await renderProviderReviewDetail(
        providerReviewContractFixture("review"),
        providerReviewContractFixture("review"),
      );

      expect(await screen.findByRole("button", { name: "검토 완료 확인" })).toBeInTheDocument();
    });
  });

  it("clicking the trigger opens the confirm dialog without calling the send API", async () => {
    const sendReceiptLink = jest.spyOn(eformsignApi, "sendReceiptLink").mockResolvedValue({
      jobId: "job-1",
      scheduledFor: "2026-09-03T00:00:00.000Z",
      clientName: "김산모",
    } as never);

    const { sendButton } = await renderContractDetailAndOpenPreview();
    fireEvent.click(sendButton);

    expect(await screen.findByText("서비스 종료 안내 문자를 보낼까요?")).toBeInTheDocument();
    expect(sendReceiptLink).not.toHaveBeenCalled();
  });

  it("clicking the dialog's confirm button calls the send API exactly once with the selected document id", async () => {
    const sendReceiptLink = jest.spyOn(eformsignApi, "sendReceiptLink").mockResolvedValue({
      jobId: "job-1",
      scheduledFor: "2026-09-03T00:00:00.000Z",
      clientName: "김산모",
    } as never);

    const { sendButton } = await renderContractDetailAndOpenPreview();
    fireEvent.click(sendButton);
    await screen.findByText("서비스 종료 안내 문자를 보낼까요?");

    fireEvent.click(screen.getByRole("button", { name: "발송하기" }));

    await waitFor(() => expect(sendReceiptLink).toHaveBeenCalledTimes(1));
    expect(sendReceiptLink).toHaveBeenCalledWith("doc-1");
    // Let the mutation's onSuccess (closes the confirm dialog, fires a toast) settle
    // inside act() before the test ends, or React logs an act() warning.
    await waitFor(() =>
      expect(screen.queryByText("서비스 종료 안내 문자를 보낼까요?")).not.toBeInTheDocument(),
    );
  });

  it("refreshes the upcoming and client-history message lists after the send succeeds", async () => {
    jest.spyOn(eformsignApi, "sendReceiptLink").mockResolvedValue({
      jobId: "job-1",
      scheduledFor: "2026-09-03T00:00:00.000Z",
      clientName: "김산모",
    } as never);

    const { sendButton, queryClient } = await renderContractDetailAndOpenPreview();
    const invalidateSpy = jest.spyOn(queryClient, "invalidateQueries");
    fireEvent.click(sendButton);
    await screen.findByText("서비스 종료 안내 문자를 보낼까요?");

    fireEvent.click(screen.getByRole("button", { name: "발송하기" }));

    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: messageTriggerKeys.upcoming() }),
    );
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: [...messageTriggerKeys.all, "client-history"],
    });
    await waitFor(() =>
      expect(screen.queryByText("서비스 종료 안내 문자를 보낼까요?")).not.toBeInTheDocument(),
    );
  });

  it("disables the preview modal's trigger button while the send is pending", async () => {
    let resolveSend: (value: { jobId: string; scheduledFor: string; clientName: string }) => void = () => {};
    const pending = new Promise<{ jobId: string; scheduledFor: string; clientName: string }>((resolve) => {
      resolveSend = resolve;
    });
    jest.spyOn(eformsignApi, "sendReceiptLink").mockReturnValue(pending as never);

    const { sendButton } = await renderContractDetailAndOpenPreview();
    fireEvent.click(sendButton);
    await screen.findByText("서비스 종료 안내 문자를 보낼까요?");

    fireEvent.click(screen.getByRole("button", { name: "발송하기" }));

    await waitFor(() => expect(sendButton).toBeDisabled());

    resolveSend({ jobId: "job-1", scheduledFor: "2026-09-03T00:00:00.000Z", clientName: "김산모" });
    // Flush the mutation's onSuccess state updates inside act() before the test ends.
    await waitFor(() =>
      expect(screen.queryByText("서비스 종료 안내 문자를 보낼까요?")).not.toBeInTheDocument(),
    );
  });

  // F8: onSendReceiptLink must be undefined on the 제공기록지 preview surface
  // (reviewAction="preview") — ContractDocumentPreviewModal.test.tsx already pins
  // that the button doesn't render without a handler ("hides the button without a
  // handler and disables it while sending"); this pins the page-level wiring that
  // withholds the handler for that surface.
  it("does not offer the receipt-send button on the 제공기록지 preview surface (reviewAction=preview)", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const doc = receiptDetailDocumentFixture();

    render(
      <QueryClientProvider client={queryClient}>
        <ContractDetail data-component="desktop_contracts_detail" document={doc} reviewAction="preview" />
      </QueryClientProvider>,
    );

    fireEvent.click(await enabledPreviewTrigger());
    await screen.findByTestId("pdf-document");

    expect(screen.queryByRole("button", { name: "영수증 문자 발송" })).toBeNull();
  });

  // The 제공기록지 review-needed surface reuses the 계약서 preview trigger: 문서 보기
  // opens the shared preview modal (the service-record document itself), whose 확인
  // action continues into the same 검토 완료 confirm flow; the receipt-send button
  // stays withheld on that surface.
  it("previews the 제공기록지 document from the reused preview trigger while review is needed", async () => {
    jest.spyOn(eformsignApi, "getDocument").mockResolvedValue(serviceRecordReviewNeededFixture() as never);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const doc = serviceRecordReviewNeededFixture();

    render(
      <QueryClientProvider client={queryClient}>
        <ContractDetail data-component="desktop_contracts_detail" document={doc} reviewAction="preview" />
      </QueryClientProvider>,
    );

    expect(await enabledPreviewTrigger()).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "검토하기" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "문서 보기" }));
    await screen.findByTestId("pdf-document");

    fireEvent.click(screen.getByRole("button", { name: "확인" }));
    expect(await screen.findByText("제공기록지를 검토 완료 처리합니다.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "영수증 문자 발송" })).toBeNull();
  });

  // Signed gate: the receipt-send button must be withheld while the document is
  // still awaiting the customer's signature (status 060, 이용자 step) — the backend
  // rejects such sends with contract_not_signed. The completed (003) fixtures
  // above pin the button's presence once the document is signed/completed.
  it("does not offer the receipt-send button while the customer has not signed yet (status 060)", async () => {
    jest.spyOn(eformsignApi, "getDocument").mockResolvedValue(pendingDetailDocumentFixture() as never);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const doc = pendingDetailDocumentFixture();

    render(
      <QueryClientProvider client={queryClient}>
        <ContractDetail data-component="desktop_contracts_detail" document={doc} />
      </QueryClientProvider>,
    );

    fireEvent.click(await enabledPreviewTrigger());
    await screen.findByTestId("pdf-document");

    expect(screen.queryByRole("button", { name: "영수증 문자 발송" })).toBeNull();
  });
});

describe("ContractDetail service completion date", () => {
  type DetailProps = ComponentProps<typeof ContractDetail>;
  type OverviewResponse = Awaited<ReturnType<typeof serviceRecordsApi.getClientOverview>>;
  const clientSummary: EformsignDocClientSummary = {
    documentId: "doc-1", clientId: 42, clientName: "QA-고객", clientPhone: null, providerName: null,
  };
  const emptyOverview: ServiceRecordOverview = { record: null, assignments: [] };
  const originalResizeObserver = global.ResizeObserver;

  function documentFixture(overrides: Partial<EformsignApiDocument> = {}): EformsignApiDocument {
    return {
      ...serviceRecordReviewNeededFixture(),
      template: { id: "template-1", name: "산모 서비스 계약서" },
      document_name: "산모신생아건강관리서비스 계약서",
      display_status: "review",
      contract_end_date: "2026-03-20T00:30:00+09:00",
      fields: [
        { id: "계약 종료 년도", value: "2026", type: "text" },
        { id: "계약 종료 월", value: "3", type: "text" },
        { id: "계약 종료 일", value: "17", type: "text" },
      ],
      ...overrides,
    };
  }

  function session(serviceDate: string, overrides: Partial<ServiceRecordSession> = {}): ServiceRecordSession {
    return {
      sessionIndex: 1, serviceDate, locked: true, submittedAt: null, updatedAt: "",
      answers: {}, etcService: null, notes: null, paymentConfirmed: false, hasMomApproval: false,
      ...overrides,
    };
  }

  function caseOverview(id: string, ...sessions: ServiceRecordSession[]): ServiceRecordOverview {
    return {
      assignments: [],
      record: {
        id, status: "IN_PROGRESS", totalSessions: 10, startDate: "2026-03-01", endDate: "2026-03-10",
        completedAt: null, finalizationDueAt: null, finalizedAt: null, documentsCompletedAt: null,
        lastError: null, header: null, sessions, signatureDocs: [],
      },
    };
  }

  function assignments(...sessions: ServiceRecordSession[]): ServiceRecordOverview["assignments"] {
    return [{
      scheduleId: 1, startDate: "2026-03-01", endDate: "2026-04-01", replaced: false,
      employee: { id: 1, name: "QA-제공인력", phone: "" },
      link: { status: "none", scheduledFor: null, sentCount: 0, lastSentAt: null, token: null },
      header: null, totalSessions: 10, sessions, signatureDoc: null,
    }];
  }

  function caseSummary(caseId: string, retired = false): NonNullable<ServiceRecordOverview["cases"]>[number] {
    return {
      caseId, retired, babyId: caseId, rank: retired ? null : 1, babyCount: 2, legacyName: null,
      status: "IN_PROGRESS", assignees: [], totalSessions: 10, submittedSessions: 1,
    };
  }

  function overviewResponse(data: OverviewResponse["data"]): OverviewResponse {
    return { data } as OverviewResponse;
  }

  function deferredOverview() {
    let resolve!: (response: OverviewResponse) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<OverviewResponse>((finish, fail) => {
      resolve = finish;
      reject = fail;
    });
    return { promise, resolve: (data: ServiceRecordOverview) => resolve(overviewResponse(data)), reject };
  }

  function deferredMapping() {
    let resolve!: (summaries: EformsignDocClientSummary[]) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<EformsignDocClientSummary[]>((finish, fail) => {
      resolve = finish;
      reject = fail;
    });
    return { promise, resolve, reject };
  }

  async function renderContractsPage(
    pendingMapping: Promise<EformsignDocClientSummary[]>,
    initialMapping: EformsignDocClientSummary[] | Error = [clientSummary],
    openingMapping: Promise<EformsignDocClientSummary[]> = initialMapping instanceof Error
      ? Promise.resolve([])
      : Promise.resolve(initialMapping),
  ) {
    const doc = documentFixture();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // Calls: the page load, the refetch opening the review dialog makes (answers at once, unchanged),
    // then every later refetch waits on `pendingMapping`.
    const getMapping = jest.spyOn(eformsignApi, "getDocumentClientNames")
      .mockImplementationOnce(() => initialMapping instanceof Error ? Promise.reject(initialMapping) : Promise.resolve(initialMapping))
      .mockReturnValueOnce(openingMapping)
      .mockReturnValue(pendingMapping);
    jest.spyOn(eformsignApi, "getDocumentStatusCounts").mockResolvedValue({ documents: [] });
    jest.spyOn(eformsignApi, "getAllDocuments").mockResolvedValue({ documents: [doc], total_rows: 1, limit: 20, skip: 0 });
    jest.spyOn(eformsignApi, "getDocument").mockResolvedValue(doc);
    render(<QueryClientProvider client={queryClient}><ContractsPage /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole("button", { name: /산모신생아건강관리서비스 계약서.*발송/ }));
    return { queryClient, getMapping };
  }

  function renderDetail(overrides: Partial<DetailProps> = {}, doc = documentFixture()) {
    jest.spyOn(eformsignApi, "getDocument").mockResolvedValue(doc);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (props: Partial<DetailProps>, document = doc) => (
      <QueryClientProvider client={queryClient}>
        <ContractDetail data-component="desktop_contracts_detail" document={document} documentClientSummary={clientSummary} {...props} />
      </QueryClientProvider>
    );
    const { rerender } = render(view(overrides));
    return { update: (props: Partial<DetailProps>, document?: EformsignApiDocument) => rerender(view(props, document)) };
  }

  async function openReview() {
    fireEvent.click(await screen.findByRole("button", { name: "검토 완료 확인" }));
    const dialog = within(await screen.findByRole("dialog"));
    return {
      date: dialog.getByLabelText("서비스 완료일"),
      submit: dialog.getByRole("button", { name: "완료" }),
      cancel: dialog.getByRole("button", { name: "취소" }),
    };
  }

  beforeEach(() => {
    global.ResizeObserver = ResizeObserverMock as typeof ResizeObserver;
    document.cookie = "selected_branch_id=qa-branch; path=/";
    jest.spyOn(api, "get").mockResolvedValue({ data: [] });
    jest.spyOn(serviceRecordsApi, "getClientOverview").mockResolvedValue(overviewResponse(emptyOverview));
    jest.spyOn(eformsignApi, "enqueueDocumentFinalization").mockResolvedValue({ jobId: "job-qa", status: "queued", existing: false });
  });

  afterEach(() => {
    document.cookie = "selected_branch_id=; Max-Age=0; path=/";
    global.ResizeObserver = originalResizeObserver;
    jest.restoreAllMocks();
  });

  it("submits the latest locked visit from a partial record regardless of order, approval or planned period", async () => {
    jest.mocked(serviceRecordsApi.getClientOverview).mockResolvedValue(overviewResponse(caseOverview("case-a",
      session("2026-03-18T23:45:00-07:00", { sessionIndex: 11 }),
      session("2026-03-11", { sessionIndex: 2, submittedAt: "2026-03-21T00:00:00Z" }),
      session("2026-03-23", { sessionIndex: 3, locked: false, submittedAt: "2026-03-23T00:00:00Z" }),
      session("2026-04-31", { sessionIndex: 4 }),
      session("", { sessionIndex: 5 }),
    )));
    renderDetail();
    await screen.findByRole("button", { name: "검토 완료 확인" });
    expect(serviceRecordsApi.getClientOverview).not.toHaveBeenCalled();

    const { date, submit } = await openReview();
    await waitFor(() => expect(date).toHaveValue("2026-03-18"));
    expect(serviceRecordsApi.getClientOverview).toHaveBeenCalledWith(42);
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    await waitFor(() => expect(eformsignApi.enqueueDocumentFinalization).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: "doc-1", prefillEndDate: "2026-03-18" }),
    ));
  });

  it("uses locked sessions in legacy assignments without a case record", async () => {
    jest.mocked(serviceRecordsApi.getClientOverview).mockResolvedValue(overviewResponse({
      assignments: assignments(session("2026-03-12"), session("2026-04-01", { locked: false })),
    }));
    renderDetail();

    const { date } = await openReview();
    await waitFor(() => expect(date).toHaveValue("2026-03-12"));
  });

  it.each(["2026-12-14", "2026-12-19"])("compares the root unbound visit with active twins when the latest twin visit is %s", async (twinDate) => {
    const getOverview = jest.mocked(serviceRecordsApi.getClientOverview);
    getOverview
      .mockResolvedValueOnce(overviewResponse({
        ...emptyOverview,
        cases: [caseSummary("case-a"), caseSummary("case-b"), caseSummary("retired", true)],
        assignments: assignments(session("2026-12-25")),
        latestUnboundSubmittedServiceDate: "2026-12-18",
      }))
      .mockResolvedValueOnce(overviewResponse(caseOverview("case-a", session("2026-12-12"))))
      .mockResolvedValueOnce(overviewResponse({
        ...caseOverview("case-b", session(twinDate), session("2026-12-24", { locked: false })),
        latestUnboundSubmittedServiceDate: "2026-12-25",
      }));
    renderDetail();

    const { date } = await openReview();
    await waitFor(() => expect(date).toHaveValue(twinDate === "2026-12-14" ? "2026-12-18" : twinDate));
    expect(getOverview.mock.calls).toEqual([[42], [42, "case-a"], [42, "case-b"]]);
  });

  it("uses the root unbound date when there are no cases or visible sessions", async () => {
    jest.mocked(serviceRecordsApi.getClientOverview).mockResolvedValue(overviewResponse({
      ...emptyOverview, cases: [], latestUnboundSubmittedServiceDate: "2026-12-18",
    }));
    renderDetail();

    const { date } = await openReview();
    await waitFor(() => expect(date).toHaveValue("2026-12-18"));
  });

  it.each([null, undefined, "2026-02-30", "2026-12-25T00:00:00Z", "2026-12-25\n"])(
    "ignores an absent or invalid root unbound date (%j)",
    async (unboundDate) => {
      jest.mocked(serviceRecordsApi.getClientOverview).mockResolvedValue(overviewResponse({
        ...emptyOverview, latestUnboundSubmittedServiceDate: unboundDate,
      }));
      renderDetail();

      const { date } = await openReview();
      await waitFor(() => expect(date).toHaveValue("2026-03-20"));
    },
  );

  it.each([false, true])("waits for both active case details and handles second-case failure=%s", async (fails) => {
    const second = deferredOverview();
    const getOverview = jest.mocked(serviceRecordsApi.getClientOverview);
    getOverview.mockImplementation((_clientId, caseId) => {
      if (caseId === "case-a") return Promise.resolve(overviewResponse(caseOverview("case-a", session("2026-03-08"))));
      if (caseId === "case-b") return second.promise;
      return Promise.resolve(overviewResponse({
        ...emptyOverview, cases: [caseSummary("case-a"), caseSummary("case-b"), caseSummary("retired", true)],
        latestUnboundSubmittedServiceDate: "2026-03-10",
      }));
    });
    renderDetail();

    const { date, submit } = await openReview();
    expect(date).toHaveValue("");
    expect(submit).toBeDisabled();
    await waitFor(() => expect(getOverview).toHaveBeenCalledWith(42, "case-b"));
    expect(date).toHaveValue("");
    expect(submit).toBeDisabled();
    await act(async () => {
      if (fails) second.reject(new Error("case unavailable"));
      else second.resolve(caseOverview("case-b", session("2026-03-12")));
    });
    await waitFor(() => expect(date).toHaveValue(fails ? "2026-03-20" : "2026-03-12"));
    expect(submit).toBeEnabled();
    expect(getOverview.mock.calls).toEqual([[42], [42, "case-a"], [42, "case-b"]]);
  });

  it.each([false, true])("ignores a retired singleton and its assignment copy with record=%s", async (withRecord) => {
    jest.mocked(serviceRecordsApi.getClientOverview).mockResolvedValue(overviewResponse({
      record: withRecord ? caseOverview("retired", session("2026-03-29")).record : null,
      cases: [caseSummary("retired", true)],
      assignments: assignments(session("2026-03-30")),
    }));
    renderDetail();

    const { date } = await openReview();
    await waitFor(() => expect(date).toHaveValue("2026-03-20"));
    expect(serviceRecordsApi.getClientOverview).toHaveBeenCalledTimes(1);
  });

  it.each([
    { reason: "the case detail marks it retired", recordId: "case-b", retired: true, expectedDate: "2026-03-08" },
    { reason: "the case detail returns a different record ID", recordId: "case-x", retired: false, expectedDate: "2026-03-20" },
  ])("isolates case detail dates when $reason", async ({ recordId, retired, expectedDate }) => {
    const getOverview = jest.mocked(serviceRecordsApi.getClientOverview);
    getOverview
      .mockResolvedValueOnce(overviewResponse({
        ...emptyOverview, cases: [caseSummary("case-a"), caseSummary("case-b")],
      }))
      .mockResolvedValueOnce(overviewResponse(caseOverview("case-a", session("2026-03-08"))))
      .mockResolvedValueOnce(overviewResponse({
        ...caseOverview(recordId, session("2026-03-29")),
        cases: [caseSummary("case-b", retired)],
        assignments: assignments(session("2026-03-30")),
      }));
    renderDetail();

    const { date, submit } = await openReview();
    await waitFor(() => expect(date).toHaveValue(expectedDate));
    expect(submit).toBeEnabled();
    expect(getOverview.mock.calls).toEqual([[42], [42, "case-a"], [42, "case-b"]]);
  });

  it.each(["no records", "no locked dates", "lookup failed", "missing client", "failed client mapping"])("uses the contract date with %s", async (scenario) => {
    const getOverview = jest.mocked(serviceRecordsApi.getClientOverview);
    if (scenario === "lookup failed") getOverview.mockRejectedValue(new Error("overview unavailable"));
    if (scenario === "no locked dates") getOverview.mockResolvedValue(overviewResponse(caseOverview("case-a",
      session("2026-03-28", { locked: false }), session("invalid"),
    )));
    const props: Partial<DetailProps> = {};
    if (scenario === "missing client") props.documentClientSummary = null;
    if (scenario === "failed client mapping") props.documentClientSummaryStatus = "error";
    renderDetail(props);

    const { date, submit } = await openReview();
    await waitFor(() => expect(date).toHaveValue("2026-03-20"));
    expect(submit).toBeEnabled();
    if (scenario === "missing client" || scenario === "failed client mapping") expect(getOverview).not.toHaveBeenCalled();
  });

  it.each([
    ["the client's final end date when no visit was submitted", emptyOverview, "2026-03-24"],
    ["the latest submitted visit before the client's final end date", caseOverview("case-a", session("2026-03-18")), "2026-03-18"],
  ])("uses %s", async (_label, overview, expected) => {
    jest.mocked(serviceRecordsApi.getClientOverview).mockResolvedValue(overviewResponse(overview));
    renderDetail({ documentClientSummary: { ...clientSummary, clientEndDate: "2026-03-24" } });

    const { date } = await openReview();
    await waitFor(() => expect(date).toHaveValue(expected));
  });

  it("falls back to the split contract fields when contract_end_date is invalid", async () => {
    renderDetail({ documentClientSummary: null }, documentFixture({ contract_end_date: "2026-02-30" }));

    const { date } = await openReview();
    expect(date).toHaveValue("2026-03-17");
  });

  it("preserves the written calendar day from a full contract date field", async () => {
    renderDetail({ documentClientSummary: null }, documentFixture({
      contract_end_date: null,
      fields: [{ id: "계약 종료일", value: "2026-03-20T23:45:00-07:00", type: "text" }],
    }));

    const { date } = await openReview();
    expect(date).toHaveValue("2026-03-20");
  });

  it("leaves the date empty and disables submit when neither source provides a date", async () => {
    renderDetail({}, documentFixture({ contract_end_date: null, fields: [] }));

    const { date, submit } = await openReview();
    await waitFor(() => expect(serviceRecordsApi.getClientOverview).toHaveBeenCalledWith(42));
    expect(date).toHaveValue("");
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(eformsignApi.enqueueDocumentFinalization).not.toHaveBeenCalled();
  });

  it("waits for the linked-client mapping and then fills the open dialog with fresh data", async () => {
    const pending = deferredOverview();
    jest.mocked(serviceRecordsApi.getClientOverview).mockReturnValue(pending.promise);
    const detail = renderDetail({ documentClientSummary: clientSummary, documentClientSummaryStatus: "pending" });

    const { date, submit } = await openReview();
    expect(date).toHaveValue("");
    expect(submit).toBeDisabled();
    expect(serviceRecordsApi.getClientOverview).not.toHaveBeenCalled();
    detail.update({ documentClientSummary: clientSummary });
    await waitFor(() => expect(serviceRecordsApi.getClientOverview).toHaveBeenCalledWith(42));
    expect(date).toHaveValue("");
    expect(submit).toBeDisabled();
    await act(async () => pending.resolve(caseOverview("case-a", session("2026-03-18"))));
    await waitFor(() => expect(date).toHaveValue("2026-03-18"));
    expect(submit).toBeEnabled();
  });

  it("keeps the open page review date during a refetch, and waits for settled mapping on reopen", async () => {
    const mapping = deferredMapping();
    const getOverview = jest.mocked(serviceRecordsApi.getClientOverview);
    getOverview.mockImplementation(async (clientId) => overviewResponse(clientId === 42
      ? caseOverview("case-a", session("2026-03-15"))
      : caseOverview("case-b", session("2026-03-18"))));
    const { queryClient, getMapping } = await renderContractsPage(mapping.promise);

    const opened = await openReview();
    await waitFor(() => expect(opened.date).toHaveValue("2026-03-15"));
    expect(getOverview.mock.calls).toEqual([[42]]);
    getOverview.mockClear();

    act(() => { void queryClient.invalidateQueries({ queryKey: ["eformsign-client-names"] }); });
    await waitFor(() => expect(opened.submit).toBeDisabled());
    expect(opened.date).toHaveValue("2026-03-15");
    fireEvent.click(opened.submit);
    expect(eformsignApi.enqueueDocumentFinalization).not.toHaveBeenCalled();
    expect(getMapping).toHaveBeenCalledTimes(3);
    expect(queryClient.getQueryData(["eformsign-client-names", "qa-branch"])).toEqual([clientSummary]);
    fireEvent.click(opened.cancel);

    const reopened = await openReview();
    expect(reopened.date).toHaveValue("");
    expect(reopened.submit).toBeDisabled();
    expect(getOverview).not.toHaveBeenCalled();
    await act(async () => mapping.resolve([{ ...clientSummary, clientId: 43 }]));

    await waitFor(() => expect(reopened.date).toHaveValue("2026-03-18"));
    expect(reopened.submit).toBeEnabled();
    expect(getOverview.mock.calls).toEqual([[43]]);
  });

  it("keeps the contract date during a refetch for a settled unlinked document", async () => {
    const mapping = deferredMapping();
    const { queryClient } = await renderContractsPage(mapping.promise, []);

    const { date, submit } = await openReview();
    await waitFor(() => expect(date).toHaveValue("2026-03-20"));
    expect(submit).toBeEnabled();

    act(() => { void queryClient.invalidateQueries({ queryKey: ["eformsign-client-names"] }); });
    await waitFor(() => expect(submit).toBeDisabled());
    expect(date).toHaveValue("2026-03-20");

    await act(async () => mapping.resolve([]));
    await waitFor(() => expect(submit).toBeEnabled());
    expect(date).toHaveValue("2026-03-20");
    expect(serviceRecordsApi.getClientOverview).not.toHaveBeenCalled();
  });

  it("blocks auto-date submission when a refetch starts before the page renders the disabled button", async () => {
    const mapping = deferredMapping();
    const { queryClient } = await renderContractsPage(mapping.promise);
    const { submit } = await openReview();
    await waitFor(() => expect(submit).toBeEnabled());

    await act(async () => {
      void queryClient.invalidateQueries({ queryKey: ["eformsign-client-names"] });
      expect(submit).toBeEnabled();
      fireEvent.click(submit);
    });

    expect(eformsignApi.enqueueDocumentFinalization).not.toHaveBeenCalled();
    await act(async () => mapping.resolve([clientSummary]));
    await waitFor(() => expect(submit).toBeEnabled());
  });

  it("waits for the mapping when a refetch starts just before opening the page dialog", async () => {
    const mapping = deferredMapping();
    const { queryClient } = await renderContractsPage(mapping.promise);
    const trigger = await screen.findByRole("button", { name: "검토 완료 확인" });
    expect(queryClient.getQueryData(["eformsign-client-names", "qa-branch"])).toEqual([clientSummary]);

    act(() => {
      void queryClient.invalidateQueries({ queryKey: ["eformsign-client-names"] });
      fireEvent.click(trigger);
    });

    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByLabelText("서비스 완료일")).toHaveValue("");
    expect(dialog.getByRole("button", { name: "완료" })).toBeDisabled();
    expect(serviceRecordsApi.getClientOverview).not.toHaveBeenCalled();
    await act(async () => mapping.resolve([clientSummary]));
    await waitFor(() => expect(dialog.getByLabelText("서비스 완료일")).toHaveValue("2026-03-20"));
  });

  describe("client end date freshness", () => {
    const withEndDate = (clientEndDate: string): EformsignDocClientSummary[] => [{ ...clientSummary, clientEndDate }];

    it("shows the end date of a client change that arrived while the page was open", async () => {
      const refetched = deferredMapping();
      const { queryClient } = await renderContractsPage(refetched.promise, withEndDate("2026-03-24"));
      const { date, submit } = await openReview();
      await waitFor(() => expect(date).toHaveValue("2026-03-24"));

      // What the realtime stream does for a `client` event.
      act(() => {
        for (const queryKey of queryKeyRootsForKinds(["client"])) void queryClient.invalidateQueries({ queryKey });
      });
      await waitFor(() => expect(submit).toBeDisabled());
      await act(async () => refetched.resolve(withEndDate("2026-03-27")));

      await waitFor(() => expect(date).toHaveValue("2026-03-27"));
      expect(submit).toBeEnabled();
    });

    it("reads the summary again on opening, holds completion until it settles, then shows the fresh date", async () => {
      const opening = deferredMapping();
      const { getMapping } = await renderContractsPage(deferredMapping().promise, withEndDate("2026-03-24"), opening.promise);
      const trigger = await screen.findByRole("button", { name: "검토 완료 확인" });
      expect(getMapping).toHaveBeenCalledTimes(1);

      fireEvent.click(trigger);
      const dialog = within(await screen.findByRole("dialog"));
      expect(getMapping).toHaveBeenCalledTimes(2);
      expect(dialog.getByLabelText("서비스 완료일")).toHaveValue("");
      expect(dialog.getByRole("button", { name: "완료" })).toBeDisabled();
      expect(serviceRecordsApi.getClientOverview).not.toHaveBeenCalled();

      await act(async () => opening.resolve(withEndDate("2026-03-27")));
      await waitFor(() => expect(dialog.getByLabelText("서비스 완료일")).toHaveValue("2026-03-27"));
      expect(dialog.getByRole("button", { name: "완료" })).toBeEnabled();
    });

    it("keeps a date the staff typed while the refetch settles", async () => {
      const opening = deferredMapping();
      await renderContractsPage(deferredMapping().promise, withEndDate("2026-03-24"), opening.promise);

      const { date, submit } = await openReview();
      expect(submit).toBeDisabled();
      fireEvent.change(date, { target: { value: "20260319" } });
      expect(date).toHaveValue("2026-03-19");
      expect(submit).toBeEnabled();

      await act(async () => opening.resolve(withEndDate("2026-03-27")));
      await waitFor(() => expect(submit).toBeEnabled());
      expect(date).toHaveValue("2026-03-19");
    });

    it("keeps the cached client end date when the refetch fails", async () => {
      const opening = deferredMapping();
      await renderContractsPage(deferredMapping().promise, withEndDate("2026-03-24"), opening.promise);

      const { date, submit } = await openReview();
      expect(submit).toBeDisabled();
      await act(async () => opening.reject(new Error("summaries unavailable")));

      await waitFor(() => expect(submit).toBeEnabled());
      expect(date).toHaveValue("2026-03-24");
    });

    it("falls back to the contract date when the first load failed and nothing is cached", async () => {
      const opening = deferredMapping();
      await renderContractsPage(deferredMapping().promise, new Error("summaries unavailable"), opening.promise);

      const { date, submit } = await openReview();
      await act(async () => opening.reject(new Error("still unavailable")));

      await waitFor(() => expect(date).toHaveValue("2026-03-20"));
      expect(submit).toBeEnabled();
    });
  });

  it.each([false, true])("reuses the same client lookup through a mapping refetch, in flight=%s", async (inFlight) => {
    const mapping = deferredMapping();
    const overview = deferredOverview();
    const getOverview = jest.mocked(serviceRecordsApi.getClientOverview);
    getOverview.mockReturnValue(overview.promise);
    const { queryClient, getMapping } = await renderContractsPage(mapping.promise);

    const { date, submit } = await openReview();
    await waitFor(() => expect(getOverview.mock.calls).toEqual([[42]]));
    const records = caseOverview("case-a", session("2026-03-15"));
    if (!inFlight) {
      await act(async () => overview.resolve(records));
      await waitFor(() => expect(submit).toBeEnabled());
    }
    act(() => { void queryClient.invalidateQueries({ queryKey: ["eformsign-client-names"] }); });
    await waitFor(() => expect(getMapping).toHaveBeenCalledTimes(3));
    if (inFlight) await act(async () => overview.resolve(records));
    await waitFor(() => expect(date).toHaveValue("2026-03-15"));
    await waitFor(() => expect(submit).toBeDisabled());
    await act(async () => mapping.resolve([{ ...clientSummary, clientName: "QA-고객 변경" }]));
    await waitFor(() => expect(submit).toBeEnabled());
    expect(date).toHaveValue("2026-03-15");
    expect(getOverview.mock.calls).toEqual([[42]]);
  });

  // A failed refetch is not an answer: the cached summary stays, so the client and its last visit still apply.
  it.each([43, null, "error"])("discards the old default in the same page dialog when the mapping settles to %s", async (clientId) => {
    const mapping = deferredMapping();
    const newClient = deferredOverview();
    const getOverview = jest.mocked(serviceRecordsApi.getClientOverview);
    getOverview
      .mockResolvedValueOnce(overviewResponse(caseOverview("case-a", session("2026-03-15"))))
      .mockReturnValueOnce(newClient.promise);
    const { queryClient } = await renderContractsPage(mapping.promise);

    const { date, submit } = await openReview();
    await waitFor(() => expect(date).toHaveValue("2026-03-15"));
    act(() => { void queryClient.invalidateQueries({ queryKey: ["eformsign-client-names"] }); });
    await waitFor(() => expect(submit).toBeDisabled());
    expect(date).toHaveValue("2026-03-15");
    await act(async () => {
      if (clientId === "error") mapping.reject(new Error("mapping unavailable"));
      else mapping.resolve(typeof clientId === "number" ? [{ ...clientSummary, clientId }] : []);
    });

    if (clientId === "error") {
      await waitFor(() => expect(submit).toBeEnabled());
      expect(date).toHaveValue("2026-03-15");
      expect(getOverview.mock.calls).toEqual([[42]]);
    } else if (clientId === null) {
      await waitFor(() => expect(date).toHaveValue("2026-03-20"));
      expect(getOverview.mock.calls).toEqual([[42]]);
    } else {
      await waitFor(() => expect(getOverview.mock.calls).toEqual([[42], [43]]));
      expect(date).toHaveValue("");
      expect(submit).toBeDisabled();
      await act(async () => newClient.resolve(caseOverview("case-b", session("2026-03-18"))));
      await waitFor(() => expect(date).toHaveValue("2026-03-18"));
    }
    expect(submit).toBeEnabled();
  });

  it.each(["2026-03-19", ""])("keeps the manual input %j when a page refetch changes the linked client", async (manualDate) => {
    const mapping = deferredMapping();
    const getOverview = jest.mocked(serviceRecordsApi.getClientOverview);
    getOverview
      .mockResolvedValueOnce(overviewResponse(caseOverview("case-a", session("2026-03-15"))))
      .mockResolvedValueOnce(overviewResponse(caseOverview("case-b", session("2026-03-18"))));
    const { queryClient } = await renderContractsPage(mapping.promise);

    const { date, submit } = await openReview();
    await waitFor(() => expect(date).toHaveValue("2026-03-15"));
    act(() => { void queryClient.invalidateQueries({ queryKey: ["eformsign-client-names"] }); });
    await waitFor(() => expect(submit).toBeDisabled());
    fireEvent.change(date, { target: { value: manualDate } });
    await act(async () => mapping.resolve([{ ...clientSummary, clientId: 43 }]));
    await waitFor(() => expect(getOverview.mock.calls).toEqual([[42], [43]]));

    expect(date).toHaveValue(manualDate);
    if (manualDate) {
      expect(submit).toBeEnabled();
      fireEvent.click(submit);
      await waitFor(() => expect(eformsignApi.enqueueDocumentFinalization).toHaveBeenCalledWith(
        expect.objectContaining({ documentId: "doc-1", prefillEndDate: manualDate }),
      ));
    } else {
      expect(submit).toBeDisabled();
      expect(eformsignApi.enqueueDocumentFinalization).not.toHaveBeenCalled();
    }
  });

  it.each([false, true])("submits a manual edit while waiting, including when data eventually arrives=%s", async (resolves) => {
    const pending = deferredOverview();
    jest.mocked(serviceRecordsApi.getClientOverview).mockReturnValue(pending.promise);
    renderDetail();

    const { date, submit } = await openReview();
    expect(submit).toBeDisabled();
    fireEvent.change(date, { target: { value: "20260319" } });
    expect(submit).toBeEnabled();
    if (resolves) await act(async () => pending.resolve(caseOverview("case-a", session("2026-03-18"))));
    expect(date).toHaveValue("2026-03-19");
    fireEvent.click(submit);
    await waitFor(() => expect(eformsignApi.enqueueDocumentFinalization).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: "doc-1", prefillEndDate: "2026-03-19" }),
    ));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("keeps a manual clear through lookup completion and refreshes on reopen with no stale default", async () => {
    const first = deferredOverview();
    const second = deferredOverview();
    jest.mocked(serviceRecordsApi.getClientOverview).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    renderDetail();

    const { date, submit, cancel } = await openReview();
    await waitFor(() => expect(serviceRecordsApi.getClientOverview).toHaveBeenCalledTimes(1));
    fireEvent.change(date, { target: { value: "2026-03-19" } });
    fireEvent.change(date, { target: { value: "" } });
    await act(async () => first.resolve(caseOverview("case-a", session("2026-03-15"))));
    expect(date).toHaveValue("");
    expect(submit).toBeDisabled();
    fireEvent.click(cancel);

    const reopened = await openReview();
    expect(reopened.date).toHaveValue("");
    expect(reopened.submit).toBeDisabled();
    await waitFor(() => expect(serviceRecordsApi.getClientOverview).toHaveBeenCalledTimes(2));
    await act(async () => second.resolve(caseOverview("case-a", session("2026-03-18"))));
    await waitFor(() => expect(reopened.date).toHaveValue("2026-03-18"));
    expect(reopened.submit).toBeEnabled();
  });

  it("discards an old client lookup after the document's linked client changes", async () => {
    const first = deferredOverview();
    const second = deferredOverview();
    const getOverview = jest.mocked(serviceRecordsApi.getClientOverview);
    getOverview.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const detail = renderDetail();

    const { date, submit } = await openReview();
    await waitFor(() => expect(getOverview).toHaveBeenCalledWith(42));
    detail.update({ documentClientSummary: { ...clientSummary, clientId: 43 } });
    await waitFor(() => expect(getOverview).toHaveBeenCalledWith(43));
    await act(async () => first.resolve(caseOverview("case-a", session("2026-03-19"))));
    expect(date).toHaveValue("");
    expect(submit).toBeDisabled();
    await act(async () => second.resolve(caseOverview("case-b", session("2026-03-18"))));
    await waitFor(() => expect(date).toHaveValue("2026-03-18"));
  });

  it("does not load case details after the dialog's branch changes", async () => {
    const pending = deferredOverview();
    const getOverview = jest.mocked(serviceRecordsApi.getClientOverview);
    getOverview.mockReturnValueOnce(pending.promise);
    renderDetail();

    await openReview();
    await waitFor(() => expect(getOverview).toHaveBeenCalledWith(42));
    act(() => {
      document.cookie = "selected_branch_id=other-qa-branch; path=/";
      window.dispatchEvent(new Event("focus"));
    });
    await act(async () => pending.resolve({ ...emptyOverview, cases: [caseSummary("case-a")] }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    act(() => {
      document.cookie = "selected_branch_id=qa-branch; path=/";
      window.dispatchEvent(new Event("focus"));
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(getOverview).toHaveBeenCalledTimes(1);
  });

  it("does not carry a pending lookup or manual input into another document's dialog", async () => {
    const first = deferredOverview();
    const second = deferredOverview();
    const getOverview = jest.mocked(serviceRecordsApi.getClientOverview);
    getOverview.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const detail = renderDetail();

    const opened = await openReview();
    await waitFor(() => expect(getOverview.mock.calls).toEqual([[42]]));
    fireEvent.change(opened.date, { target: { value: "2026-03-19" } });
    const nextDocument = documentFixture({ id: "doc-2" });
    jest.mocked(eformsignApi.getDocument).mockResolvedValue(nextDocument);
    detail.update({ documentClientSummary: { ...clientSummary, documentId: nextDocument.id } }, nextDocument);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    const next = await openReview();
    await waitFor(() => expect(getOverview.mock.calls).toEqual([[42], [42]]));
    await act(async () => first.resolve({ ...emptyOverview, cases: [caseSummary("case-a")] }));
    expect(next.date).toHaveValue("");
    expect(next.submit).toBeDisabled();
    expect(getOverview.mock.calls).toEqual([[42], [42]]);
    await act(async () => second.resolve(caseOverview("case-b", session("2026-03-18"))));
    await waitFor(() => expect(next.date).toHaveValue("2026-03-18"));
  });

  it("does not enqueue a valid review after the branch cookie changes before a focus event", async () => {
    renderDetail();
    const { date, submit } = await openReview();
    await waitFor(() => expect(date).toHaveValue("2026-03-20"));
    expect(submit).toBeEnabled();

    document.cookie = "selected_branch_id=other-qa-branch; path=/";
    await act(async () => { fireEvent.click(submit); });

    expect(eformsignApi.enqueueDocumentFinalization).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// BJJ-439 계약 파기 (D2): a voided document overrides every eformsign code. Its detail view must
// not read as live — no pending stage, no 현재 marker, no re-request — while the history that
// really happened (sent, signed) stays.
// ---------------------------------------------------------------------------
describe("ContractDetail voided (파기됨) contract", () => {
  const VOIDED_AT = "2026-10-01T03:04:00.000Z";

  beforeAll(() => {
    global.ResizeObserver = ResizeObserverMock as typeof ResizeObserver;
  });

  beforeEach(() => {
    global.fetch = jest.fn(async () => ({ ok: true, status: 200 })) as unknown as typeof fetch;
    jest.spyOn(api, "get").mockResolvedValue({ data: [] } as never);
    jest.spyOn(api, "post").mockResolvedValue({ data: {} } as never);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  async function renderDetail(doc: EformsignDocument) {
    jest.spyOn(eformsignApi, "getDocument").mockResolvedValue(doc as never);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <ContractDetail
          data-component="desktop_contracts_detail"
          document={doc}
          onDeleteRequest={jest.fn()}
        />
      </QueryClientProvider>,
    );
    await screen.findByRole("button", { name: "계약서 단계 보기" });
  }

  async function openActivity() {
    fireEvent.click(screen.getByRole("button", { name: "계약서 단계 보기" }));
    return screen.findByRole("dialog", { name: "계약서 단계" });
  }

  async function openMenu() {
    const trigger = screen.getByRole("button", { name: "계약 작업 더보기" });
    // Contract actions stay locked until the current detail has arrived.
    await waitFor(() => expect(trigger).toBeEnabled());
    fireEvent.keyDown(trigger, { key: "Enter" });
    return screen.findByRole("menu");
  }

  it("closes the stage of a voided unsigned 060 document instead of leaving it waiting", async () => {
    await renderDetail({
      ...pendingDetailDocumentFixture(),
      display_status: "voided",
      voided_at: VOIDED_AT,
    } as unknown as EformsignDocument);

    expect((await screen.findAllByText("파기됨")).length).toBeGreaterThan(0);
    const dialog = await openActivity();

    expect(within(dialog).getByText("계약이 파기됐어요")).toBeInTheDocument();
    expect(within(dialog).queryByText("이용자 문서 열람 대기중입니다")).toBeNull();
    expect(within(dialog).queryByText("이용자 서명 대기중입니다")).toBeNull();
    expect(within(dialog).queryByText("현재")).toBeNull();
    // The timeline's real history is untouched.
    expect(within(dialog).getByText("문서가 생성되었습니다")).toBeInTheDocument();
  });

  it("shows no live marker when the voided document carries no voided_at", async () => {
    await renderDetail({
      ...pendingDetailDocumentFixture(),
      display_status: "voided",
    } as unknown as EformsignDocument);

    const dialog = await openActivity();

    expect(within(dialog).getByText("계약이 파기됐어요")).toBeInTheDocument();
    expect(within(dialog).queryByText("현재")).toBeNull();
  });

  it("does not offer 재요청 for a voided 060 document, and keeps 삭제", async () => {
    await renderDetail({
      ...pendingDetailDocumentFixture(),
      display_status: "voided",
      voided_at: VOIDED_AT,
    } as unknown as EformsignDocument);

    const menu = await openMenu();

    expect(within(menu).queryByText("재요청")).toBeNull();
    expect(within(menu).getByText("삭제")).toBeInTheDocument();
  });

  it("keeps the historical signature event of a voided signed document", async () => {
    await renderDetail({
      ...receiptDetailDocumentFixture(),
      // The customer signed (060 handing over to step 3) before the contract was voided.
      histories: [{ status_type: "060", step_index: "3", updated_date: 1756900000000 }],
      display_status: "voided",
      voided_at: VOIDED_AT,
    } as unknown as EformsignDocument);

    const dialog = await openActivity();

    expect(within(dialog).getByText(/서명을 완료했습니다/)).toBeInTheDocument();
    expect(within(dialog).getByText("계약이 파기됐어요")).toBeInTheDocument();
    expect(within(dialog).queryByText("현재")).toBeNull();
  });

  it("keeps the completion history of a completed then voided document, with the void last", async () => {
    await renderDetail({
      ...receiptDetailDocumentFixture(),
      histories: [{ status_type: "060", step_index: "3", updated_date: 1756900000000 }],
      display_status: "voided",
      voided_at: VOIDED_AT,
    } as unknown as EformsignDocument);

    const dialog = await openActivity();

    expect(within(dialog).getByText("제공기관 검토 완료")).toBeInTheDocument();
    expect(within(dialog).getByText("계약서가 완료되었습니다")).toBeInTheDocument();
    expect(within(dialog).getByText("계약이 파기됐어요")).toBeInTheDocument();
    expect(within(dialog).queryByText("현재")).toBeNull();
    const text = dialog.textContent ?? "";
    expect(text.indexOf("제공기관 검토 완료")).toBeLessThan(text.indexOf("계약서가 완료되었습니다"));
    expect(text.indexOf("계약서가 완료되었습니다")).toBeLessThan(text.indexOf("계약이 파기됐어요"));
    expect(text.indexOf("계약이 파기됐어요")).toBe(text.lastIndexOf("계약이 파기됐어요"));
    expect(text.slice(text.indexOf("계약이 파기됐어요"))).not.toMatch(/완료되었습니다|검토 완료/);
  });

  it("still shows the completed history without a void entry for a non-voided 003 document", async () => {
    await renderDetail(receiptDetailDocumentFixture());

    const dialog = await openActivity();

    expect(within(dialog).getByText("제공기관 검토 완료")).toBeInTheDocument();
    expect(within(dialog).getByText("계약서가 완료되었습니다")).toBeInTheDocument();
    expect(within(dialog).queryByText("계약이 파기됐어요")).toBeNull();
    expect(within(dialog).queryByText("현재")).toBeNull();
  });

  it("does not leave a live 제공기관 검토 필요 stage in the header stepper of a voided 060 document", async () => {
    await renderDetail({
      ...serviceRecordReviewNeededFixture(),
      display_status: "voided",
      voided_at: VOIDED_AT,
    } as unknown as EformsignDocument);

    expect(screen.queryByText("제공기관 검토 필요")).toBeNull();
    const stepper = screen.getByRole("button", { name: "계약서 단계 보기" });
    expect(within(stepper).getAllByText("파기됨").length).toBeGreaterThan(0);
  });

  // The visible header stepper only: Stepper renders a second, hidden copy of the steps for
  // measuring, and only the visible copy exposes the stepper data-component hooks.
  function visibleStepperSteps() {
    const root = document.querySelector('[data-component="desktop_v3_stepper"]') as HTMLElement;
    const labels = Array.from(root.querySelectorAll('[data-component="desktop_v3_stepper_label"]'));
    return {
      root,
      labels: labels.map((label) => label.textContent),
      done: labels.map((label) => label.className.includes("text-v3-primary")),
    };
  }

  function expectAllReached(steps: ReturnType<typeof visibleStepperSteps>) {
    expect(steps.done.every(Boolean)).toBe(true);
  }

  const VOIDED = { display_status: "voided", voided_at: VOIDED_AT };

  it("ends the header stepper of a voided unsigned 060 document in a reached 파기됨 step", async () => {
    await renderDetail({ ...pendingDetailDocumentFixture(), ...VOIDED } as unknown as EformsignDocument);

    const steps = visibleStepperSteps();
    expect(steps.labels).toEqual(["문서 생성", "발송 완료", "파기됨"]);
    expectAllReached(steps);
  });

  it("keeps the opened stage in the header stepper of a voided document that was opened but not signed", async () => {
    await renderDetail({
      ...pendingDetailDocumentFixture(),
      histories: [{ status_type: "064", step_index: "1", updated_date: 1756800000000 }],
      ...VOIDED,
    } as unknown as EformsignDocument);

    const steps = visibleStepperSteps();
    expect(steps.labels).toEqual(["문서 생성", "발송 완료", "이용자 문서 열람", "파기됨"]);
    expectAllReached(steps);
  });

  it("ends the header stepper of a voided document the customer had signed in 이용자 서명 완료, 파기됨", async () => {
    await renderDetail({
      ...serviceRecordReviewNeededFixture(),
      ...VOIDED,
    } as unknown as EformsignDocument);

    const steps = visibleStepperSteps();
    expect(steps.labels).toEqual(["문서 생성", "발송 완료", "이용자 문서 열람", "이용자 서명 완료", "파기됨"]);
    expectAllReached(steps);
  });

  it("ends the header stepper of a completed then voided document in 계약서 완료, 파기됨", async () => {
    await renderDetail({ ...receiptDetailDocumentFixture(), ...VOIDED } as unknown as EformsignDocument);

    const steps = visibleStepperSteps();
    expect(steps.labels).toEqual([
      "문서 생성",
      "발송 완료",
      "이용자 문서 열람",
      "이용자 서명 완료",
      "제공기관 검토 완료",
      "계약서 완료",
      "파기됨",
    ]);
    expectAllReached(steps);
  });

  it("keeps 파기됨 on screen when the header stepper collapses", async () => {
    // Drive the real overflow path: the header row is narrower than title + full stepper.
    const rectSpy = jest
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function mockRect(this: HTMLElement) {
        const isHeaderRow = this.parentElement?.getAttribute("data-slot") === "detail-panel-header";
        const width = isHeaderRow ? 100 : 500;
        return { width, height: 0, top: 0, left: 0, right: width, bottom: 0, x: 0, y: 0, toJSON: () => ({}) };
      });
    try {
      await renderDetail({ ...pendingDetailDocumentFixture(), ...VOIDED } as unknown as EformsignDocument);

      await waitFor(() => {
        expect(visibleStepperSteps().root.getAttribute("data-collapsed")).toBe("true");
      });
      const steps = visibleStepperSteps();
      expect(steps.labels).toContain("파기됨");
      expect(steps.labels).toEqual(["발송 완료", "파기됨"]);
      expectAllReached(steps);
    } finally {
      rectSpy.mockRestore();
    }
  });

  it("collapses a completed then voided header stepper to 계약서 완료, 파기됨", async () => {
    const rectSpy = jest
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function mockRect(this: HTMLElement) {
        const isHeaderRow = this.parentElement?.getAttribute("data-slot") === "detail-panel-header";
        const width = isHeaderRow ? 100 : 500;
        return { width, height: 0, top: 0, left: 0, right: width, bottom: 0, x: 0, y: 0, toJSON: () => ({}) };
      });
    try {
      await renderDetail({ ...receiptDetailDocumentFixture(), ...VOIDED } as unknown as EformsignDocument);

      await waitFor(() => {
        expect(visibleStepperSteps().root.getAttribute("data-collapsed")).toBe("true");
      });
      expect(visibleStepperSteps().labels).toEqual(["계약서 완료", "파기됨"]);
    } finally {
      rectSpy.mockRestore();
    }
  });

  it("keeps all six header stepper steps of a non-voided completed 003 document", async () => {
    await renderDetail(receiptDetailDocumentFixture());

    const steps = visibleStepperSteps();
    expect(steps.labels).toEqual([
      "문서 생성",
      "발송 완료",
      "이용자 문서 열람",
      "이용자 서명 완료",
      "제공기관 검토 완료",
      "계약서 완료",
    ]);
    expectAllReached(steps);
  });

  it("keeps all six header stepper steps of a non-voided 060 review-needed document, review still ahead", async () => {
    await renderDetail(serviceRecordReviewNeededFixture());

    const steps = visibleStepperSteps();
    expect(steps.labels).toEqual([
      "문서 생성",
      "발송 완료",
      "이용자 문서 열람",
      "이용자 서명 완료",
      "제공기관 검토 필요",
      "계약서 완료",
    ]);
    expect(steps.done).toEqual([true, true, true, true, false, false]);
  });

  it("keeps the 제공기관 검토 필요 stage in the header stepper of a non-voided 060 document", async () => {
    await renderDetail(serviceRecordReviewNeededFixture());

    const stepper = screen.getByRole("button", { name: "계약서 단계 보기" });
    expect(within(stepper).getAllByText("제공기관 검토 필요").length).toBeGreaterThan(0);
  });

  it("still shows the pending stage and 재요청 for a non-voided 060 document", async () => {
    await renderDetail(pendingDetailDocumentFixture());

    const dialog = await openActivity();
    expect(within(dialog).getByText("이용자 문서 열람 대기중입니다")).toBeInTheDocument();
    expect(within(dialog).getByText("현재")).toBeInTheDocument();
    expect(within(dialog).queryByText("계약이 파기됐어요")).toBeNull();
    fireEvent.keyDown(dialog, { key: "Escape" });

    const menu = await openMenu();
    expect(within(menu).getByText("재요청")).toBeInTheDocument();
  });
});
