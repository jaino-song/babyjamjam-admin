import { randomUUID } from "node:crypto";
import fs from "node:fs";
import type { ResetServiceRecordLinkResponse } from "@babyjamjam/shared/types/service-record";
import { fireEvent, render, screen, cleanup, waitFor, within } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { serviceRecordsApi } from "@/features/service-records/api/service-records.api";
import { serviceRecordKeys } from "@/features/service-records/hooks/keys";

const mockRouter = { replace: jest.fn(), push: jest.fn() };
let mockSearchParams = new URLSearchParams();
const mockDirectory = jest.fn();
const mockListSummary = jest.fn();
let mockMissingData: { count: number; items: Array<{ clientId: number; clientName: string; primaryEmployeeName: string; unwrittenThroughSessionIndex: number }> } | undefined;
const mockServiceRecordMissing = jest.fn(() => ({ data: mockMissingData, error: null, refetch: jest.fn() }));
let mockActiveBranchId = "branch-a";
let mockClientFromParam: { id: number; name: string; serviceStatus?: string | null; bookingConfirmedAt?: string | null } | undefined;
const mockClientRefetch = jest.fn();
const mockToast = jest.fn();
const IDLE_MOCK_CLIENT_QUERY = { isError: false, isFetching: false, isPaused: false, isLoading: false };
let mockClientQueryState: { isError: boolean; isFetching: boolean; isPaused: boolean; isLoading: boolean } = IDLE_MOCK_CLIENT_QUERY;
const mockQueryClient = {
  cancelQueries: jest.fn(),
  getQueryData: jest.fn(),
  invalidateQueries: jest.fn(),
  setQueryData: jest.fn(),
};
const mockCreatedClient = { id: 901, name: "새로 등록한 고객" };
let mockDirectoryState: Record<string, unknown>;

jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => mockSearchParams,
}));

jest.mock("@tanstack/react-query", () => ({
  useMutation: () => ({ mutate: jest.fn(), mutateAsync: jest.fn(), isPending: false }),
  useQuery: () => ({ data: undefined, isLoading: false }),
  useQueryClient: () => mockQueryClient,
}));

jest.mock("use-debounce", () => ({
  useDebounce: <T,>(value: T) => [value],
}));

let mockAuthUser: { role: string; branchRole: string | null } = { role: "owner", branchRole: null };

jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({
    data: mockAuthUser,
    isPending: false,
    isLoading: false,
    isFetching: false,
    isError: false,
  }),
}));

jest.mock("@/features/system-templates/branch-context", () => ({
  getActiveBranchId: () => mockActiveBranchId,
  useActiveBranchId: () => mockActiveBranchId,
}));

jest.mock("@/components/app/clients/UnlinkedDocuments", () => ({
  UnlinkedDocumentsCard: () => null,
  UnlinkedDocumentsPanel: () => null,
}));
jest.mock("@/features/clients/hooks/use-clients", () => ({
  useClientDirectory: () => mockDirectory(),
  useClientDocumentSummary: () => ({ data: undefined }),
  useClientListSummary: () => mockListSummary(),
  useServiceRecordMissingClients: () => mockServiceRecordMissing(),
  useDeleteClient: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useClient: () => ({
    data: mockClientFromParam,
    isBranchContextReady: mockActiveBranchId !== null,
    refetch: mockClientRefetch,
    ...mockClientQueryState,
  }),
}));

jest.mock("@/features/clients/hooks/use-send-client-receipt", () => ({
  useSendClientReceipt: () => ({ isSending: false, sendReceipt: jest.fn() }),
}));

jest.mock("@/features/service-records/api/service-records.api", () => ({
  serviceRecordsApi: {
    getClientOverview: jest.fn(),
    resetLink: jest.fn(),
  },
}));

jest.mock("@/hooks/use-toast", () => ({
  useToast: () => ({ toast: mockToast }),
}));

jest.mock("@/lib/client/badges", () => ({
  getClientAvatarBadge: () => null,
  getClientBadgeAvatarClassName: () => "",
  getClientBadges: () => [],
  getPrimaryClientBadge: () => undefined,
  isContractInfoMismatchBadge: () => false,
  prioritizeClientBadges: () => [],
}));

jest.mock("@/components/app/clients/ClientFormDialog", () => ({
  CLIENT_FORM_STEPPER_STEPS: [
    { label: "이용자 정보" },
    { label: "바우처 정보" },
    { label: "제공인력 정보" },
    { label: "계약 정보" },
  ],
  ClientFormDialog: ({ open, client, onClose }: {
    open: boolean;
    client?: { id: number; allocationVersion?: string };
    onClose: () => void;
  }) => open ? (
    <div role="dialog" aria-label="고객 수정" data-client-id={client?.id} data-allocation-version={client?.allocationVersion}>
      <button type="button" onClick={onClose}>고객 수정 닫기</button>
    </div>
  ) : null,
  ClientFormPanel: ({
    client,
    onBeforeClose,
    onClose,
    onDirtyChange,
    onSuccess,
  }: {
    client?: { allocationVersion?: string };
    onBeforeClose?: () => boolean;
    onClose: () => void;
    onDirtyChange?: (dirty: boolean) => void;
    onSuccess?: (client: typeof mockCreatedClient) => void;
  }) => (
    <div data-testid="client-form-panel" data-allocation-version={client?.allocationVersion}>
      <button type="button" onClick={() => onDirtyChange?.(true)}>
        입력 시작
      </button>
      <button type="button" onClick={() => onDirtyChange?.(false)}>
        입력 되돌리기
      </button>
      <button
        type="button"
        onClick={() => {
          if (onBeforeClose && !onBeforeClose()) return;
          onClose();
        }}
      >
        고객 추가 취소
      </button>
      <button
        type="button"
        onClick={() => {
          onSuccess?.(mockCreatedClient);
          onClose();
        }}
      >
        고객 저장
      </button>
    </div>
  ),
}));

jest.mock("@/components/app/clients/MaternityContractDialog", () => ({
  MaternityContractDialog: () => null,
}));

jest.mock("@/components/app/contracts/ContractClientSelector", () => ({
  canCreateNewContractDocument: () => false,
}));

jest.mock("@/components/app/clients/ClientDetailPanel", () => ({
  ClientDetailPanel: ({ client, trailing, onBookingConfirmed, tabRequest }: {
    client: { id: number; name: string; bookingConfirmedAt?: string | null; serviceStatus?: string | null };
    trailing?: ReactNode;
    tabRequest?: { clientId: number; tab: string; nonce: number } | null;
    onBookingConfirmed?: (booking: { id: number; bookingConfirmedAt: string; serviceStatus: "waiting" }) => void;
  }) => {
    const { useState } = jest.requireActual<typeof import("react")>("react");
    const [chosenTab, setChosenTab] = useState<string | null>(null);
    return (
      <div data-testid="client-detail" data-tab={chosenTab ?? tabRequest?.tab ?? "basic"} data-nonce={tabRequest?.nonce} data-booking-confirmed-at={client.bookingConfirmedAt} data-service-status={client.serviceStatus}>
        <div data-slot="detail-panel-scroll-content">
          {client.name}
          <button onClick={() => setChosenTab("service-records")}>제공기록지 탭</button>
        </div>
        {trailing}
        <button onClick={() => onBookingConfirmed?.({ id: client.id, bookingConfirmedAt: "2026-10-13T00:00:00.000Z", serviceStatus: "waiting" })}>확정 응답 적용</button>
      </div>
    );
  },
}));

jest.mock("@/components/app/clients/client-display", () => ({
  getClientDisplayLabel: (label: string) => label,
}));

jest.mock("@/components/app/ui/TwoButtonModal", () => ({
  TwoButtonModal: ({
    approvalDisabled,
    approvalLabel,
    children,
    description,
    isPending,
    onApprove,
    open,
    title,
  }: {
    approvalDisabled?: boolean;
    approvalLabel: ReactNode;
    children?: ReactNode;
    description?: ReactNode;
    isPending?: boolean;
    onApprove: () => void;
    open: boolean;
    title: ReactNode;
  }) => open ? (
    <div role="alertdialog">
      <h2>{title}</h2>
      {description}
      {children}
      <button type="button" disabled={approvalDisabled || isPending} onClick={onApprove}>{approvalLabel}</button>
    </div>
  ) : null,
}));

jest.mock("@/components/app/ui/automation-status-notice", () => ({
  AutomationStatusNotice: () => null,
}));

jest.mock("@/components/app/ui/NotificationOneButtonModal", () => ({
  NotificationOneButtonModal: () => null,
}));

jest.mock("@/components/app/clients/ClientDetailModal", () => ({
  ClientDetailModal: () => null,
}));

jest.mock("@/components/app/service-record/ServiceRecordScheduleDialog", () => ({
  ServiceRecordScheduleDialog: ({ clientId, clientName, onOpenChange, onSaved }: {
    clientId: number;
    clientName: string;
    onOpenChange: (open: boolean) => void;
    onSaved: () => void | Promise<void>;
  }) => (
    <div data-testid="service-record-schedule-dialog" data-client-id={clientId}>
      {clientName}
      <button onClick={() => onOpenChange(false)}>일정 창 닫기</button>
      <button onClick={() => void onSaved()}>일정 저장 완료</button>
    </div>
  ),
}));

jest.mock("@/providers/LocaleProvider", () => ({
  useLocale: () => "ko",
}));

jest.mock("@/lib/i18n/translations", () => ({
  t: (_locale: string, key: string) => ({
    "clients.add": "고객 추가",
    "clients.no-data": "고객이 없습니다",
    "clients.search-placeholder": "고객 검색",
  }[key] ?? key),
}));

jest.mock("@/components/ui/skeleton", () => ({ Skeleton: () => <div /> }));

jest.mock("@/components/ui/alert", () => ({
  Alert: ({ children, ...props }: { children: ReactNode }) => <div role="alert" {...props}>{children}</div>,
  AlertDescription: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  AlertTitle: ({ children }: { children: ReactNode }) => <h3>{children}</h3>,
}));

jest.mock("@/components/ui/button", () => ({
  ...jest.requireActual("@/components/ui/button"),
  Button: ({ children, ...props }: { children: ReactNode }) => <button {...props}>{children}</button>,
}));

jest.mock("@/components/ui/switch", () => ({ Switch: () => null }));

jest.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuItem: ({ children, onClick }: { children: ReactNode; onClick?: () => void }) => <button onClick={onClick}>{children}</button>,
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

jest.mock("@/components/app/v3", () => ({
  AnimatedSlotList: ({
    isLoading,
    items = [],
    onSlotClick,
    render: renderItem,
  }: {
    isLoading?: boolean;
    items?: Array<{ id: number }>;
    onSlotClick?: (item: { id: number }) => void;
    render: (props: { item: { id: number }; isLoading: boolean }) => ReactNode;
  }) => (
    <div data-testid="clients-slot-list" data-loading={String(Boolean(isLoading))}>
      {isLoading ? null : items.map((item) => (
        <button key={item.id} type="button" onClick={() => onSlotClick?.(item)}>
          {renderItem({ item, isLoading: false })}
        </button>
      ))}
    </div>
  ),
  AnimatedSlotListItemContent: ({ title }: { title: ReactNode }) => <span>{title}</span>,
  DetailPanel: ({ children, overlay }: { children?: ReactNode; overlay?: ReactNode }) => <div>{overlay}{children}</div>,
  EmptyState: ({ message }: { message: ReactNode }) => <div>{message}</div>,
  FilterChips: () => null,
  HeaderActionButton: ({ label, onClick }: { label: ReactNode; onClick: () => void }) => <button type="button" onClick={onClick}>{label}</button>,
  InfoCard: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ListEmptyState: ({ message }: { message: ReactNode }) => <div>{message}</div>,
  ListPanel: ({ children, emptyState, headerActions, onSearchChange, searchValue, subHeader, subtitle, title }: { children: ReactNode; emptyState?: ReactNode; headerActions?: ReactNode; onSearchChange?: (value: string) => void; searchValue?: string; subHeader?: ReactNode; subtitle?: ReactNode; title: ReactNode }) => (
    <section>
      <h2>{title}</h2>
      {subtitle ? <div data-testid="clients-list-subtitle">{subtitle}</div> : null}
      <input aria-label="고객 검색" value={searchValue ?? ""} onChange={(event) => onSearchChange?.(event.target.value)} />
      {headerActions}
      {subHeader}
      {emptyState}
      {children}
    </section>
  ),
  PageSection: ({ children }: { children: ReactNode }) => <main>{children}</main>,
  SectionNav: ({ items, onSelect }: { items: Array<{ id: string; label: string }>; onSelect: (id: string) => void }) => (
    <nav>{items.map((item) => <button key={item.id} type="button" onClick={() => onSelect(item.id)}>{item.label}</button>)}</nav>
  ),
  SplitLayout: ({ children, hasSelection }: { children: ReactNode; hasSelection?: boolean }) => (
    <div data-testid="clients-split-layout" data-has-selection={String(Boolean(hasSelection))}>{children}</div>
  ),
  StatsBar: ({ items = [], isLoading, trailing }: { items?: Array<{ label: string; value: unknown }>; isLoading?: boolean; trailing?: ReactNode }) => (
    <div data-testid="clients-stats" data-loading={String(Boolean(isLoading))}>
      {trailing}
      {items.map((item) => (
        <span key={item.label} data-testid={`clients-stat-${item.label}`}>{String(item.value)}</span>
      ))}
    </div>
  ),
  StatusBadge: () => null,
  SteppedWizardStepper: () => null,
}));

jest.mock("@/lib/phone", () => ({
  formatKoreanPhoneNumber: (phone: string) => phone,
}));

jest.mock("@/services/api", () => ({
  eformsignApi: { getDocument: jest.fn().mockResolvedValue({ fields: [] }) },
  settingsApi: {
    getClientRegistrationPolicy: jest.fn(),
    updateClientRegistrationPolicy: jest.fn(),
  },
}));

afterEach(() => {
  mockMissingData = undefined;
  mockAuthUser = { role: "owner", branchRole: null };
  mockActiveBranchId = "branch-a";
  mockClientFromParam = undefined;
  mockClientQueryState = IDLE_MOCK_CLIENT_QUERY;
  mockClientRefetch.mockReset();
  mockToast.mockClear();
});

const source = fs.readFileSync(require.resolve("./page"), "utf8");
// The detail menu and its dialogs are shared with the dashboard.
const actionsSource = fs.readFileSync(require.resolve("@/components/app/clients/useClientDetailActions"), "utf8");
const formSource = fs.readFileSync(
  require.resolve("../../../components/app/clients/ClientFormDialog"),
  "utf8",
);

describe("ClientsPage deletion conflicts", () => {
  it("should close the confirmation optimistically before awaiting deletion", () => {
    const handler = actionsSource.slice(
      actionsSource.indexOf("const handleDeleteConfirm"),
      actionsSource.indexOf("const handleMaternityContractSuccess"),
    );

    expect(handler).toContain("setDeleteTargetClientId(null)");
    expect(handler).toContain("await deleteClient.mutateAsync");
    expect(handler.indexOf("setDeleteTargetClientId(null)")).toBeLessThan(
      handler.indexOf("await deleteClient.mutateAsync"),
    );
    // The delete failure resolves through the problem contract — the verified
    // catalog copy or the locally authored fallback; the legacy message
    // adapter is gone.
    expect(handler).toContain("normalizeApiError");
    expect(handler).toContain('"고객 삭제에 실패했어요. 다시 시도해 주세요."');
    expect(handler).not.toContain("getApiErrorMessage");
    expect(actionsSource).toContain("data-component={`${dialogName}_modals_delete-error-notification`}");
    expect(source).toContain('dialogName: "desktop_clients_page"');
  });
});

describe("ClientsPage visual conventions", () => {
  it("renders the list status through ClientListStatus instead of page-local badge markup", () => {
    expect(source).toContain("<ClientListStatus");
    expect(source).toContain(
      'data-component="desktop_clients_page_sections_section-content_list-section_split-layout_list-panel_content_item_status_badges"',
    );
    expect(source).toContain("badges={sortedClientBadges}");
    expect(source).not.toContain("+{remainingClientBadges.length}");
    // The avatar keeps the service-status tone even when "정보 불일치" leads the badges.
    expect(source).toContain("getClientBadgeAvatarClassName(avatarClientBadge)");
  });

  it("uses the people icon for the empty client list", () => {
    expect(source).toContain(
      '<ListEmptyState icon={Users} message={t(locale, "clients.no-data")} />',
    );
  });

  it("names the shared detail menu after this page", () => {
    expect(source).toContain('menuName: "desktop_clients_page_sections_section-content_list-section_split-layout_detail-selection_detail-panel_header_menu"');
  });

  it("uses the destructive dropdown variant for delete", () => {
    const deleteMenuItem = actionsSource.slice(
      actionsSource.indexOf("data-component={`${menuName}_delete`}"),
      actionsSource.indexOf("</DropdownMenuItem>", actionsSource.indexOf("data-component={`${menuName}_delete`}")),
    );

    expect(deleteMenuItem).toContain('variant="destructive"');
  });

  it("opens the read-only service-record editor from the customer menu", () => {
    const marker = actionsSource.indexOf("data-component={`${menuName}_view-service-record`}");
    const menuItem = actionsSource.slice(
      actionsSource.lastIndexOf("<DropdownMenuItem", marker),
      actionsSource.indexOf("</DropdownMenuItem>", marker),
    );

    expect(menuItem).toContain("asChild");
    expect(menuItem).toContain("제공기록지 보기");
    expect(menuItem).toContain('target="_blank"');
    expect(menuItem).toContain('rel="noopener noreferrer"');
    expect(menuItem).toContain("encodeURIComponent");
  });

  it("offers the service-record schedule change right under the viewer, behind the same branch-management gate", () => {
    const viewMarker = actionsSource.indexOf("data-component={`${menuName}_view-service-record`}");
    const scheduleMarker = actionsSource.indexOf("data-component={`${menuName}_edit-service-record-schedule`}");
    expect(viewMarker).toBeGreaterThan(-1);
    expect(scheduleMarker).toBeGreaterThan(viewMarker);
    // No other item sits between the viewer and the schedule item (only the schedule item's own opening tag does).
    const between = actionsSource.slice(viewMarker, scheduleMarker);
    expect(between.match(/<DropdownMenuItem/g)).toHaveLength(1);

    // The gate directly in front of the item is the branch-management gate AND the booking-confirmed gate:
    // a 예약 전 client has no service-record case yet, so the schedule change can never load for it.
    const gateStart = actionsSource.lastIndexOf("{canManageBranchFeatures && canEditServiceRecordSchedule(client) && (", scheduleMarker);
    const scheduleItem = actionsSource.slice(actionsSource.lastIndexOf("<DropdownMenuItem", scheduleMarker), actionsSource.indexOf("</DropdownMenuItem>", scheduleMarker));
    expect(gateStart).toBeGreaterThan(viewMarker);
    expect(actionsSource.slice(gateStart, scheduleMarker)).not.toContain("</DropdownMenuItem>");
    expect(scheduleItem).toContain("제공기록지 일정 변경");
    expect(scheduleItem).toContain("setServiceRecordScheduleClient(client)");
  });
});

describe("ClientsPage directory and summary contracts", () => {
  it("uses the server-paginated directory and independent summary hooks", () => {
    expect(source).toContain("useClientDirectory");
    expect(source).toContain("useClientListSummary");
    expect(source).toContain("limit: 20");
    expect(source).toContain("tab: activeFilter");
    expect(source).toContain("search: debouncedSearchQuery || undefined");
    // The summary is branch-wide: it takes no search and is not gated on the search debounce.
    expect(source).toContain("useClientListSummary()");
    expect(source).toContain("const isSummaryInitialLoading = listSummary.isInitialLoading;");
    expect(source).not.toContain("useClients(1, 50)");
    expect(source).not.toContain("matchesSearchQuery");
    expect(source).not.toContain("const filteredClients");
  });

  it("keeps the matched total separate from loaded rows and reaches the final page", () => {
    expect(source).toContain("matchedTotal");
    expect(source).toContain("`검색 결과 ${matchedTotal}명`");
    expect(source).not.toContain("명 표시");
    expect(source).toContain("const listScopeSubtitle");
    expect(source).toContain("subtitle={listScopeSubtitle}");
    expect(source).not.toContain('data-component="desktop_clients_page_sections_section-content_list-section_split-layout_list-panel_scope_count"');
    expect(source).toContain("hasMore={Boolean(directory.hasNextPage && !directory.isNextPageError)}");
    expect(source).toContain("onLoadMore={() => void directory.fetchNextPage()}");
    expect(source).toContain("isFetchingMore={directory.isFetchingNextPage}");
    expect(source).toContain("directory.isNextPageError");
    // The end of the list is not announced: the scope subtitle already says how many are shown.
    expect(source).not.toContain("모든 검색 결과를 불러왔어요");
  });

  it("labels dueDate months and keeps the summary unscoped by search", () => {
    expect(source).toContain("이번 달 출산 예정");
    expect(source).toContain("다음 달 출산 예정");
    expect(source).toContain("서비스 종료 예정");
    expect(source).not.toContain("이번달 dueDate");
    expect(source).not.toContain("다음달 dueDate");
    expect(source).not.toContain("summaryScopeLabel");
    expect(source).not.toContain("현재 검색 범위");
    expect(source).not.toContain('data-component="desktop_clients_page_summary_scope"');
    expect(source).toContain('thisMonthCount: summary?.dueDate.thisMonth ?? "—"');
  });

  it("distinguishes unavailable, initial, refresh, and next-page failures from a real empty result", () => {
    expect(source).toContain("isDirectoryUnavailable");
    expect(source).toContain("isLoading={isDirectoryInitialLoading}");
    expect(source).toContain("현재 지점 정보를 확인한 뒤 다시 시도해 주세요.");
    expect(source).toContain("isDirectoryInitialError");
    expect(source).toContain("directory.hasStaleData");
    expect(source).toContain("listSummary.isInitialError");
    expect(source).not.toContain("desktop_clients_page_summary_stale");
    expect(source).not.toContain("list-panel_cached-data-error_retry");
    expect(source).toContain("directory.isSuccessfulEmpty");
    expect(source).toContain('aria-label="고객 목록 다시 시도"');
    expect(source).toContain('aria-label="고객 목록 더 불러오기 다시 시도"');
  });
});

describe("ClientsPage selection and draft transitions", () => {
  it("clears URL selection sources and selection on a different tab", () => {
    expect(source).toContain("const handleFilterChange");
    expect(source).toContain("applyFilterChange(normalizedFilter)");
    expect(source).toContain("clearClientSelectionSources");
    expect(source).toContain("urlSelectionSuppressed");
    expect(source).toContain("effectiveClientIdParam");
    expect(source).toContain("effectiveOpenClientForm");
    expect(source).toContain("setUrlSelectionSuppressed(true)");
    expect(source).toContain('router.replace("/clients")');
    expect(source).toContain("setSelectedClient(null)");
    expect(source).toContain("onBack={handleCompactBack}");
  });

  it("guards repeated add and all dirty panel transitions with a two-button discard modal", () => {
    expect(source).toContain("if (shouldShowClientFormPanel) return;");
    expect(source).toContain("onBeforeClose={handleFormPanelBeforeClose}");
    expect(source).toContain("onDirtyChange={handleCreateFormDirtyChange}");
    expect(source).toContain("pendingCreateDiscard");
    expect(source).toContain('data-component="desktop_clients_page_modals_create-discard-approval"');
    expect(source).toContain("onApprove={handleDiscardCreateDraft}");
    expect(source).toContain("setPendingCreateDiscard({ type: \"filter\"");
    expect(source).toContain("setPendingCreateDiscard({ type: \"select\"");
    expect(source).toContain("setPendingCreateDiscard({ type: \"back\" }");
    expect(source).toContain("setPendingCreateDiscard({ type: \"close\" }");
  });

  it("exports dirty tracking and intercepts close before the form resets", () => {
    expect(formSource).toContain("onDirtyChange?: (dirty: boolean) => void");
    expect(formSource).toContain("onBeforeClose?: () => boolean");
    expect(formSource).toContain("formDataBaselineRef");
    expect(formSource).toContain("JSON.stringify(formData) !== JSON.stringify(getEffectiveBaseline())");
    expect(formSource).toContain("if (onBeforeClose && !onBeforeClose()) {");
    expect(formSource).toContain("return;");
    expect(formSource.indexOf("if (onBeforeClose && !onBeforeClose())")).toBeLessThan(
      formSource.indexOf("setPendingDurationConfirmation(null);", formSource.indexOf("if (onBeforeClose && !onBeforeClose())")),
    );
  });
});

describe("ClientsPage directory subtitle behavior", () => {
  let ClientsPage: ComponentType;

  beforeAll(async () => {
    const pageModule = await import("./page");
    ClientsPage = pageModule.default as ComponentType;
  });

  beforeEach(() => {
    mockSearchParams = new URLSearchParams();
    mockRouter.replace.mockReset();
    mockDirectory.mockReset();
    mockListSummary.mockReset();
    mockListSummary.mockReturnValue({
      data: undefined,
      isBranchContextReady: true,
      isInitialError: false,
      isInitialLoading: false,
      isRefreshError: false,
    });
  });

  afterEach(() => {
    cleanup();
  });

  function renderClientsPage(overrides: Record<string, unknown> = {}) {
    mockDirectoryState = {
      clients: [],
      data: undefined,
      fetchNextPage: jest.fn(),
      hasNextPage: false,
      hasStaleData: false,
      isBranchContextReady: true,
      isEndOfList: false,
      isFetchNextPageError: false,
      isFetchingNextPage: false,
      isInitialError: false,
      isInitialLoading: false,
      isNextPageError: false,
      isRefetchError: false,
      isRefreshError: false,
      isSuccessfulEmpty: false,
      matchedTotal: 0,
      refetch: jest.fn(),
      ...overrides,
    };
    mockDirectory.mockImplementation(() => mockDirectoryState);
    return render(<ClientsPage />);
  }

  it("hides the match subtitle while the current directory query is pending", () => {
    renderClientsPage({ isInitialLoading: true });

    expect(screen.queryByTestId("clients-list-subtitle")).not.toBeInTheDocument();
  });

  it("shows a genuine successful empty zero and populated current count", () => {
    const { rerender } = renderClientsPage({
      data: { pages: [{ data: [], total: 0 }] },
      isSuccessfulEmpty: true,
    });

    expect(screen.getByTestId("clients-list-subtitle")).toHaveTextContent(/^0명$/);

    mockDirectoryState = {
      ...mockDirectoryState,
      clients: [{ id: 1, name: "기존 고객" }],
      data: { pages: [{ data: [{ id: 1, name: "기존 고객" }], total: 4 }] },
      isSuccessfulEmpty: false,
      matchedTotal: 4,
    };
    rerender(<ClientsPage />);

    expect(screen.getByTestId("clients-list-subtitle")).toHaveTextContent(/^4명$/);
  });

  it("prefixes the count with 검색 결과 while a search is applied and leaves the stats untouched", () => {
    mockListSummary.mockReturnValue({
      data: { dueDate: { thisMonth: 3, nextMonth: 5 }, byTab: { active: 7, waiting: 2 }, serviceEnd: { count: 1 }, total: 89 },
      isBranchContextReady: true,
      isInitialError: false,
      isInitialLoading: false,
      isRefreshError: false,
    });
    renderClientsPage({
      clients: [{ id: 1, name: "김예지" }],
      data: { pages: [{ data: [{ id: 1, name: "김예지" }], total: 89 }] },
      matchedTotal: 89,
    });
    const statsBefore = screen.getByTestId("clients-stats").textContent;
    expect(screen.getByTestId("clients-list-subtitle")).toHaveTextContent(/^89명$/);

    mockDirectoryState = { ...mockDirectoryState, matchedTotal: 8 };
    fireEvent.change(screen.getByLabelText("고객 검색"), { target: { value: "김예지" } });

    expect(screen.getByTestId("clients-list-subtitle")).toHaveTextContent(/^검색 결과 8명$/);
    expect(mockListSummary).toHaveBeenCalled();
    expect(screen.getByTestId("clients-stats")).toHaveAttribute("data-loading", "false");
    expect(screen.getByTestId("clients-stats").textContent).toBe(statsBefore);
  });

  it("keeps the cached match count visible when a same-scope refresh fails", () => {
    mockListSummary.mockReturnValue({
      data: { dueDate: { thisMonth: 3, nextMonth: 5 }, byTab: { active: 7, waiting: 2 }, serviceEnd: { count: 1 }, total: 89 },
      isBranchContextReady: true,
      isInitialError: false,
      isInitialLoading: false,
      isRefreshError: true,
    });
    renderClientsPage({
      clients: [{ id: 1, name: "기존 고객" }],
      data: { pages: [{ data: [{ id: 1, name: "기존 고객" }], total: 4 }] },
      hasStaleData: true,
      isRefetchError: true,
      isRefreshError: true,
      matchedTotal: 4,
    });

    expect(screen.getByTestId("clients-list-subtitle")).toHaveTextContent(/^4명$/);
    const notice = document.querySelector('[data-component="desktop_clients_page_sections_section-content_list-section_split-layout_list-panel_cached-data-error"]');
    expect(notice).toBeInTheDocument();
    expect(notice).toHaveAttribute("role", "status");
    expect(notice).toHaveTextContent("새로 불러오지 못해 최근에 확인된 목록을 표시하고 있어요");
    expect(screen.queryByRole("button", { name: "고객 목록 다시 시도" })).toBeNull();
    expect(screen.queryByText("고객 요약을 새로 불러오지 못했어요")).toBeNull();
  });

  it("does not render a URL-selected detail from branch A after a cross-tab branch switch to B", () => {
    mockSearchParams = new URLSearchParams("id=7");
    mockClientFromParam = { id: 7, name: "지점 A 고객" };

    const { rerender } = renderClientsPage({
      clients: [],
      data: { pages: [{ data: [], total: 0 }] },
    });

    expect(screen.getByTestId("client-detail")).toHaveTextContent("지점 A 고객");

    mockActiveBranchId = "branch-b";
    rerender(<ClientsPage />);

    expect(screen.queryByTestId("client-detail")).not.toBeInTheDocument();
  });

  it("keeps normal same-branch URL selection visible", () => {
    mockSearchParams = new URLSearchParams("id=8");
    mockClientFromParam = { id: 8, name: "지점 A 고객 2" };

    renderClientsPage({
      clients: [],
      data: { pages: [{ data: [], total: 0 }] },
    });

    expect(screen.getByTestId("client-detail")).toHaveTextContent("지점 A 고객 2");
  });

  it("reopens the edit dialog using a fresh allocation projection", async () => {
    mockSearchParams = new URLSearchParams("id=8");
    mockClientFromParam = { id: 8, name: "지점 A 고객 2" };
    mockClientRefetch.mockResolvedValueOnce({
      isSuccess: true, data: { ...mockClientFromParam, allocationVersion: "opened-version" },
    }).mockResolvedValueOnce({
      isSuccess: true, data: { ...mockClientFromParam, allocationVersion: "latest-version" },
    });
    renderClientsPage({ clients: [], data: { pages: [{ data: [], total: 0 }] } });

    fireEvent.click(screen.getByRole("button", { name: "common.edit" }));
    const dialog = await screen.findByRole("dialog", { name: "고객 수정" });
    expect(dialog).toHaveAttribute("data-client-id", "8");
    expect(dialog).toHaveAttribute("data-allocation-version", "opened-version");
    expect(screen.queryByTestId("client-form-panel")).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "고객 수정 닫기" }));
    expect(dialog).not.toBeInTheDocument();
    expect(screen.getByTestId("client-detail")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "common.edit" }));
    expect(await screen.findByRole("dialog", { name: "고객 수정" })).toHaveAttribute("data-allocation-version", "latest-version");
    expect(mockClientRefetch).toHaveBeenCalledTimes(2);
  });

  it("shows the error toast and leaves both form surfaces closed when the fresh read fails", async () => {
    mockSearchParams = new URLSearchParams("id=8");
    mockClientFromParam = { id: 8, name: "지점 A 고객 2" };
    mockClientRefetch.mockResolvedValueOnce({ isSuccess: false });
    renderClientsPage({ clients: [], data: { pages: [{ data: [], total: 0 }] } });

    fireEvent.click(screen.getByRole("button", { name: "common.edit" }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith({
      variant: "destructive",
      description: "고객 정보를 불러오지 못했어요. 다시 시도해 주세요.",
    }));
    expect(screen.queryByRole("dialog", { name: "고객 수정" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("client-form-panel")).not.toBeInTheDocument();
  });

  describe("service-record schedule menu item", () => {
    // Booking-confirmed client: the backend only creates the service-record case once the booking is confirmed.
    const CONFIRMED_CLIENT = {
      id: 8,
      name: "지점 A 고객 2",
      serviceStatus: "waiting",
      bookingConfirmedAt: "2026-10-13T00:00:00.000Z",
    };
    const selectClient = (client: NonNullable<typeof mockClientFromParam> = CONFIRMED_CLIENT) => {
      mockSearchParams = new URLSearchParams("id=8");
      mockClientFromParam = client;
      renderClientsPage({ clients: [], data: { pages: [{ data: [], total: 0 }] } });
    };

    const firstTarget = { caseId: "10000000-0000-4000-8000-000000000001", assignmentVersion: 3 };
    const secondTarget = { caseId: "10000000-0000-4000-8000-000000000002", assignmentVersion: 7 };
    const expiresAt = "2026-12-31T00:00:00Z";
    const firstLink = {
      ...firstTarget, babyId: "20000000-0000-4000-8000-000000000001", activeRank: 1, expiresAt,
      serviceRecordUrl: "https://mobile.test/service-record/first",
    };
    const secondLink = {
      ...secondTarget, babyId: "20000000-0000-4000-8000-000000000002", activeRank: 2, expiresAt,
      serviceRecordUrl: "https://mobile.test/service-record/second",
    };
    const overview = (secondEmployee: number, secondCompleted = false) => ({
      data: {
        assignments: [],
        cases: [firstLink, secondLink].map(({ caseId, babyId, activeRank, assignmentVersion }) => {
          const employeeId = activeRank === 1 ? 31 : secondEmployee;
          return {
            caseId, babyId, rank: activeRank, babyCount: 2, retired: false,
            assignees: [{ id: employeeId, name: employeeId === 31 ? "김봄" : "이봄" }],
            linkAssignments: activeRank === 2 && secondCompleted ? [] : [{ assignmentVersion, scheduleId: 51, employeeId }],
          };
        }),
      },
    } as Awaited<ReturnType<typeof serviceRecordsApi.getClientOverview>>);
    const getOverview = jest.mocked(serviceRecordsApi.getClientOverview);
    const reset = jest.mocked(serviceRecordsApi.resetLink);
    const originalRandomUUID = Object.getOwnPropertyDescriptor(globalThis.crypto, "randomUUID");
    const resetResponse = (data: ResetServiceRecordLinkResponse) => ({ data } as Awaited<ReturnType<typeof serviceRecordsApi.resetLink>>);
    const openReset = async () => {
      selectClient();
      fireEvent.click(screen.getByRole("button", { name: "제공기록지 링크 재설정" }));
      const approval = screen.getByRole("button", { name: "링크 재설정" });
      expect(approval).toBeDisabled();
      await waitFor(() => expect(approval).toBeEnabled());
      return approval;
    };

    beforeEach(() => {
      getOverview.mockReset();
      reset.mockReset();
      mockQueryClient.invalidateQueries.mockClear();
    });

    beforeAll(() => Object.defineProperty(globalThis.crypto, "randomUUID", { configurable: true, value: randomUUID }));
    afterAll(() => {
      if (originalRandomUUID) Object.defineProperty(globalThis.crypto, "randomUUID", originalRandomUUID);
      else Reflect.deleteProperty(globalThis.crypto, "randomUUID");
    });

    it("resets both babies, shows each v1 URL in rank order and copies a single message", async () => {
      const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
      const copy = jest.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } });
      try {
        getOverview.mockResolvedValue(overview(31));
        reset.mockResolvedValueOnce(resetResponse({ kind: "group", employeeId: 31, members: [secondLink, firstLink] }));
        const approval = await openReset();
        expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["김봄 · 첫째 아기, 둘째 아기"]);
        fireEvent.click(approval);

        await screen.findByRole("button", { name: "링크 복사" });
        expect(getOverview.mock.calls).toEqual([[8], [8]]);
        expect(reset.mock.calls).toEqual([[51, { employeeId: 31, members: [firstTarget, secondTarget] }, expect.any(String)]]);
        const fields = screen.getAllByRole("textbox", { name: /첫째|둘째/ });
        expect(fields[0]).toHaveAccessibleName("첫째");
        expect(fields[0]).toHaveValue(firstLink.serviceRecordUrl);
        expect(fields[1]).toHaveAccessibleName("둘째");
        expect(fields[1]).toHaveValue(secondLink.serviceRecordUrl);
        fireEvent.click(screen.getByRole("button", { name: "링크 복사" }));
        await waitFor(() => expect(copy).toHaveBeenCalledWith(
          `첫째: ${firstLink.serviceRecordUrl}\n둘째: ${secondLink.serviceRecordUrl}`,
        ));
        expect(mockQueryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: serviceRecordKeys.clientOverview(8) });
      } finally {
        if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
        else Reflect.deleteProperty(navigator, "clipboard");
      }
    });

    it("keeps the confirm dialog open if the second caregiver reset fails and retries only that caregiver", async () => {
      getOverview.mockResolvedValue(overview(32));
      reset.mockResolvedValueOnce(resetResponse({ kind: "group", version: 1, employeeId: 31, members: [firstLink] }))
        .mockRejectedValueOnce(new Error("second reset failed"))
        .mockResolvedValueOnce(resetResponse({ kind: "group", version: 1, employeeId: 32, members: [secondLink] }));
      const approval = await openReset();
      expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["김봄 · 첫째 아기", "이봄 · 둘째 아기"]);
      fireEvent.click(approval);

      await waitFor(() => expect(mockToast).toHaveBeenCalledWith({
        variant: "destructive", description: "제공기록지 링크를 재설정하지 못했어요. 잠시 후 다시 시도해 주세요",
      }));
      expect(reset.mock.calls).toEqual([
        [51, { employeeId: 31, members: [firstTarget] }], [51, { employeeId: 32, members: [secondTarget] }],
      ]);
      expect(screen.getByRole("button", { name: "링크 재설정" })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "링크 복사" })).not.toBeInTheDocument();

      expect(approval).toBeEnabled();
      fireEvent.click(approval);

      expect(await screen.findByRole("textbox", { name: "첫째" })).toHaveValue(firstLink.serviceRecordUrl);
      expect(screen.getByRole("textbox", { name: "둘째" })).toHaveValue(secondLink.serviceRecordUrl);
      expect(reset.mock.calls).toEqual([
        [51, { employeeId: 31, members: [firstTarget] }],
        [51, { employeeId: 32, members: [secondTarget] }],
        [51, { employeeId: 32, members: [secondTarget] }],
      ]);
    });

    it("labels the only reset link and names the twin whose link could not be reset", async () => {
      getOverview.mockResolvedValue(overview(31, true));
      reset.mockResolvedValueOnce(resetResponse({ kind: "group", employeeId: 31, members: [firstLink] }));
      fireEvent.click(await openReset());
      expect(await screen.findByRole("textbox", { name: "첫째" })).toHaveValue(firstLink.serviceRecordUrl);
      expect(screen.getByText("둘째 링크는 재설정하지 못했어요.")).toBeInTheDocument();
      expect(screen.queryByRole("textbox", { name: "둘째" })).not.toBeInTheDocument();
      expect(reset.mock.calls).toEqual([[51, { employeeId: 31, members: [firstTarget] }]]);
    });

    it("rejects confirmation when the reviewed caregiver assignment changes", async () => {
      getOverview.mockResolvedValueOnce(overview(31)).mockResolvedValueOnce(overview(32));
      fireEvent.click(await openReset());

      await waitFor(() => expect(mockToast).toHaveBeenCalledWith({
        variant: "destructive", description: "배정이 변경되었어요. 재설정할 제공기록지를 다시 확인해 주세요",
      }));
      expect(reset).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "링크 재설정" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "링크 복사" })).not.toBeInTheDocument();
    });

    it("reuses the reset key on retry and copies one v2 URL for both babies", async () => {
      const serviceRecordUrl = `https://mobile.test/service-record/efl_bundle__${"A".repeat(35)}`;
      const request = { employeeId: 31, members: [firstTarget, secondTarget] };
      getOverview.mockResolvedValue(overview(31));
      reset.mockRejectedValueOnce(new Error("reset response lost"))
        .mockResolvedValueOnce(resetResponse({
          kind: "group", version: 2, employeeId: 31, serviceRecordUrl,
          bundleId: "30000000-0000-4000-8000-000000000001",
          members: [{ ...firstLink, serviceRecordUrl }, { ...secondLink, serviceRecordUrl }],
        }));
      const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
      const copy = jest.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } });
      try {
        const approval = await openReset();
        fireEvent.click(approval);
        await waitFor(() => expect(approval).toBeEnabled());
        expect(reset.mock.calls).toEqual([[51, request, expect.stringMatching(/^[\da-f-]{36}$/i)]]);
        expect(screen.queryByRole("button", { name: "링크 복사" })).not.toBeInTheDocument();
        fireEvent.click(approval);

        expect(await screen.findByRole("textbox", { name: "첫째, 둘째" })).toHaveValue(serviceRecordUrl);
        expect(screen.getAllByRole("textbox", { name: /첫째|둘째/ })).toHaveLength(1);
        expect(reset.mock.calls).toEqual([reset.mock.calls[0], reset.mock.calls[0]]);
        fireEvent.click(screen.getByRole("button", { name: "링크 복사" }));
        await waitFor(() => expect(copy.mock.calls).toEqual([[serviceRecordUrl]]));
      } finally {
        if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
        else Reflect.deleteProperty(navigator, "clipboard");
      }
    });

    it("sits right below 제공기록지 보기 for a branch manager and opens the dialog for the selected client", () => {
      selectClient();

      const view = screen.getByText("제공기록지 보기");
      const item = screen.getByRole("button", { name: "제공기록지 일정 변경" });
      expect(view.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.queryByTestId("service-record-schedule-dialog")).not.toBeInTheDocument();

      fireEvent.click(item);

      const dialog = screen.getByTestId("service-record-schedule-dialog");
      expect(dialog).toHaveAttribute("data-client-id", "8");
      expect(dialog).toHaveTextContent("지점 A 고객 2");
    });

    it("closes the dialog when it asks to, and refreshes the client data after a save", async () => {
      mockQueryClient.invalidateQueries.mockClear();
      selectClient();
      fireEvent.click(screen.getByRole("button", { name: "제공기록지 일정 변경" }));

      fireEvent.click(screen.getByRole("button", { name: "일정 저장 완료" }));
      await waitFor(() => expect(mockQueryClient.invalidateQueries).toHaveBeenCalledWith({ queryKey: ["clients"] }));

      fireEvent.click(screen.getByRole("button", { name: "일정 창 닫기" }));
      expect(screen.queryByTestId("service-record-schedule-dialog")).not.toBeInTheDocument();
    });

    it("works for a branch admin or manager too", () => {
      mockAuthUser = { role: "staff", branchRole: "manager" };
      selectClient();

      expect(screen.getByRole("button", { name: "제공기록지 일정 변경" })).toBeInTheDocument();
    });

    it.each([
      ["has the pre_booking status", { id: 8, name: "지점 A 고객 2", serviceStatus: "pre_booking", bookingConfirmedAt: null }],
      ["has no status yet", { id: 8, name: "지점 A 고객 2", serviceStatus: null, bookingConfirmedAt: null }],
      ["omits the status", { id: 8, name: "지점 A 고객 2" }],
    ])("is hidden while the client %s (예약 전: no service-record case to load)", (_name, client) => {
      selectClient(client);

      expect(screen.getByTestId("client-detail")).toBeInTheDocument();
      expect(screen.getByText("제공기록지 보기")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "제공기록지 일정 변경" })).not.toBeInTheDocument();
      expect(screen.queryByTestId("service-record-schedule-dialog")).not.toBeInTheDocument();
    });

    it("appears without a reload once the booking is confirmed", () => {
      selectClient({ id: 8, name: "지점 A 고객 2", serviceStatus: "pre_booking", bookingConfirmedAt: null });
      expect(screen.queryByRole("button", { name: "제공기록지 일정 변경" })).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "확정 응답 적용" }));

      expect(screen.getByTestId("client-detail")).toHaveAttribute("data-service-status", "waiting");
      expect(screen.getByRole("button", { name: "제공기록지 일정 변경" })).toBeInTheDocument();
    });

    it("is absent for a user who cannot manage the branch", () => {
      mockAuthUser = { role: "staff", branchRole: "employee" };
      selectClient();

      expect(screen.getByTestId("client-detail")).toBeInTheDocument();
      expect(screen.queryByText("제공기록지 보기")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "제공기록지 일정 변경" })).not.toBeInTheDocument();
      expect(screen.queryByTestId("service-record-schedule-dialog")).not.toBeInTheDocument();
    });
  });
});

describe("ClientsPage create selection behavior", () => {
  let ClientsPage: ComponentType;

  beforeAll(async () => {
    const pageModule = await import("./page");
    ClientsPage = pageModule.default as ComponentType;
  });

  beforeEach(() => {
    mockSearchParams = new URLSearchParams();
    mockRouter.replace.mockReset();
    mockDirectory.mockReset();
    mockDirectory.mockReturnValue({
      clients: [],
      data: { pages: [{ data: [], total: 0 }] },
      fetchNextPage: jest.fn(),
      hasNextPage: false,
      hasStaleData: false,
      isBranchContextReady: true,
      isEndOfList: true,
      isFetchNextPageError: false,
      isFetchingNextPage: false,
      isInitialError: false,
      isInitialLoading: false,
      isNextPageError: false,
      isRefetchError: false,
      isRefreshError: false,
      isSuccessfulEmpty: true,
      matchedTotal: 0,
      refetch: jest.fn(),
    });
    mockListSummary.mockReturnValue({
      data: undefined,
      isBranchContextReady: true,
      isInitialError: false,
      isInitialLoading: false,
      isRefreshError: false,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("keeps the newly created detail selected through onSuccess then onClose", () => {
    render(<ClientsPage />);

    fireEvent.click(screen.getByRole("button", { name: "고객 추가" }));
    fireEvent.click(screen.getByRole("button", { name: "고객 저장" }));

    expect(screen.queryByTestId("client-form-panel")).not.toBeInTheDocument();
    expect(screen.getByTestId("client-detail")).toHaveTextContent("새로 등록한 고객");
  });

  it("clears the create panel and selection on an ordinary cancel close", () => {
    render(<ClientsPage />);

    fireEvent.click(screen.getByRole("button", { name: "고객 추가" }));
    fireEvent.click(screen.getByRole("button", { name: "고객 추가 취소" }));

    expect(screen.queryByTestId("client-form-panel")).not.toBeInTheDocument();
    expect(screen.queryByTestId("client-detail")).not.toBeInTheDocument();
    expect(screen.getByText("고객을 선택하면 상세 정보가 표시됩니다")).toBeInTheDocument();
  });

  it.each([false, true])("returns to the selected records pane and invoking action on create cancellation (dirty: %s)", (dirty) => {
    const client = { id: 12, name: "QA-기록 고객" };
    mockDirectory.mockReturnValue({ clients: [client], data: {}, matchedTotal: 1, isBranchContextReady: true });
    render(<ClientsPage />);
    fireEvent.click(screen.getByRole("button", { name: client.name }));
    fireEvent.click(screen.getByRole("button", { name: "제공기록지 탭" }));
    const detail = screen.getByTestId("client-detail");
    expect(detail).toHaveAttribute("data-tab", "service-records");
    const scroll = detail.querySelector<HTMLElement>('[data-slot="detail-panel-scroll-content"]')!;
    scroll.scrollTop = 137;

    const add = screen.getByRole("button", { name: "고객 추가" });
    fireEvent.click(add);
    expect(screen.getByTestId("client-form-panel")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "제공기록지 탭" })).not.toBeInTheDocument();
    scroll.scrollTop = 0;
    if (dirty) fireEvent.click(screen.getByRole("button", { name: "입력 시작" }));
    fireEvent.click(screen.getByRole("button", { name: "고객 추가 취소" }));
    if (dirty) fireEvent.click(screen.getByRole("button", { name: "버리기" }));

    expect(screen.queryByTestId("client-form-panel")).not.toBeInTheDocument();
    expect(screen.getByTestId("client-detail")).toBe(detail);
    expect(detail).toHaveTextContent(client.name);
    expect(detail).toHaveAttribute("data-tab", "service-records");
    expect(scroll.scrollTop).toBe(137);
    expect(add).toHaveFocus();
  });

  it("keeps dirty cancel and discard on the clearing path", () => {
    render(<ClientsPage />);

    fireEvent.click(screen.getByRole("button", { name: "고객 추가" }));
    fireEvent.click(screen.getByRole("button", { name: "입력 시작" }));
    fireEvent.click(screen.getByRole("button", { name: "고객 추가 취소" }));

    expect(screen.getByRole("alertdialog")).toHaveTextContent("작성 중인 고객 정보를 버리시겠습니까?");
    fireEvent.click(screen.getByRole("button", { name: "버리기" }));

    expect(screen.queryByTestId("client-form-panel")).not.toBeInTheDocument();
    expect(screen.queryByTestId("client-detail")).not.toBeInTheDocument();
    expect(screen.getByText("고객을 선택하면 상세 정보가 표시됩니다")).toBeInTheDocument();
  });
});

describe("ClientsPage unknown data is never shown as a definite value (paused / failed deep link)", () => {
  let ClientsPage: ComponentType;
  const PLACEHOLDER = "고객을 선택하면 상세 정보가 표시됩니다";
  const DEEP_LINK_TITLE = "고객 정보를 불러오지 못했습니다";
  const STAT_LABELS = [
    "이번 달 출산 예정",
    "다음 달 출산 예정",
    "서비스 진행중",
    "서비스 대기중",
    "서비스 종료 예정",
  ];
  const IDLE_CLIENT_QUERY = { isError: false, isFetching: false, isPaused: false, isLoading: false };
  const FAILED_CLIENT_QUERY = { ...IDLE_CLIENT_QUERY, isError: true };

  function successfulDirectory(clients: Array<{ id: number; name: string }>) {
    return {
      clients,
      data: { pages: [{ data: clients, total: clients.length }] },
      fetchNextPage: jest.fn(),
      hasNextPage: false,
      hasStaleData: false,
      isBranchContextReady: true,
      isEndOfList: true,
      isFetchNextPageError: false,
      isFetchingNextPage: false,
      isInitialError: false,
      isInitialLoading: false,
      isNextPageError: false,
      isRefetchError: false,
      isRefreshError: false,
      isSuccessfulEmpty: clients.length === 0,
      matchedTotal: clients.length,
      refetch: jest.fn(),
    };
  }

  beforeAll(async () => {
    const pageModule = await import("./page");
    ClientsPage = pageModule.default as ComponentType;
  });

  beforeEach(() => {
    mockSearchParams = new URLSearchParams();
    mockRouter.replace.mockReset();
    mockDirectory.mockReset();
    mockListSummary.mockReset();
    mockListSummary.mockReturnValue({
      data: undefined,
      isBranchContextReady: true,
      isInitialError: false,
      isInitialLoading: false,
      isRefreshError: false,
    });
    mockDirectory.mockReturnValue(successfulDirectory([]));
  });

  afterEach(() => {
    cleanup();
  });

  it("shows the loading placeholder, not the unavailable alert, while the branch context is hydrating", () => {
    mockDirectory.mockReturnValue({
      ...successfulDirectory([]),
      data: undefined,
      isBranchContextReady: false,
      isBranchContextUnavailable: false,
      isEndOfList: false,
      isInitialLoading: true,
      isSuccessfulEmpty: false,
    });

    render(<ClientsPage />);

    expect(screen.queryByText("고객 목록을 확인할 수 없어요")).not.toBeInTheDocument();
    expect(screen.getByTestId("clients-slot-list")).toHaveAttribute("data-loading", "true");
  });

  it("shows the unavailable alert after hydration when no branch is selected", () => {
    mockDirectory.mockReturnValue({
      ...successfulDirectory([]),
      data: undefined,
      isBranchContextReady: false,
      isBranchContextUnavailable: true,
      isEndOfList: false,
      isSuccessfulEmpty: false,
    });

    render(<ClientsPage />);

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("고객 목록을 확인할 수 없어요");
    expect(alert).toHaveTextContent("현재 지점 정보를 확인한 뒤 다시 시도해 주세요.");
  });

  // Characterisation: the hooks already report a paused first load (no data, device offline) as
  // isInitialLoading (pinned in use-clients.directory.test.ts); these assert what the page does with it.
  it("renders skeleton rows, no empty-list text and em-dash stats while the first load is paused", () => {
    mockDirectory.mockReturnValue({
      ...successfulDirectory([]),
      data: undefined,
      fetchStatus: "paused",
      isEndOfList: false,
      isError: false,
      isFetching: false,
      isInitialLoading: true,
      isLoading: false,
      isPaused: true,
      isPending: true,
      isSuccessfulEmpty: false,
      status: "pending",
    });
    mockListSummary.mockReturnValue({
      data: undefined,
      fetchStatus: "paused",
      isBranchContextReady: true,
      isError: false,
      isFetching: false,
      isInitialError: false,
      isInitialLoading: true,
      isLoading: false,
      isPaused: true,
      isPending: true,
      isRefreshError: false,
      status: "pending",
    });

    render(<ClientsPage />);

    expect(screen.getByTestId("clients-slot-list")).toHaveAttribute("data-loading", "true");
    expect(screen.getByTestId("clients-stats")).toHaveAttribute("data-loading", "true");
    expect(screen.queryByText("고객이 없습니다")).not.toBeInTheDocument();
    for (const label of STAT_LABELS) {
      expect(screen.getByTestId(`clients-stat-${label}`)).toHaveTextContent("—");
    }
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows the real empty text and no skeleton after a successful empty load", () => {
    render(<ClientsPage />);

    expect(screen.getByText("고객이 없습니다")).toBeInTheDocument();
    expect(screen.getByTestId("clients-slot-list")).toHaveAttribute("data-loading", "false");
  });

  describe("deep-linked client (?id=)", () => {
    beforeEach(() => {
      mockSearchParams = new URLSearchParams("id=123");
    });

    it("shows one failure alert with a retry that refetches the client query, instead of the placeholder", () => {
      mockClientQueryState = FAILED_CLIENT_QUERY;

      render(<ClientsPage />);

      const alerts = screen.getAllByRole("alert").filter((alert) => alert.textContent?.includes(DEEP_LINK_TITLE));
      expect(alerts).toHaveLength(1);
      expect(screen.queryByText(PLACEHOLDER)).not.toBeInTheDocument();
      expect(screen.queryByTestId("client-detail")).not.toBeInTheDocument();
      expect(screen.getByTestId("clients-split-layout")).toHaveAttribute("data-has-selection", "true");

      fireEvent.click(within(alerts[0]).getByRole("button", { name: /다시 시도/ }));
      expect(mockClientRefetch).toHaveBeenCalledTimes(1);
    });

    it("keeps the placeholder, not the failure, while the client query is loading or a failed one retries", () => {
      // react-query v5 resets a failed no-data query to pending (isError false, isLoading true) while it refetches,
      // so the failure panel disappears during a retry instead of staying up with a disabled button.
      mockClientQueryState = { ...IDLE_CLIENT_QUERY, isFetching: true, isLoading: true };

      render(<ClientsPage />);

      expect(screen.getByText(PLACEHOLDER)).toBeInTheDocument();
      expect(screen.queryByText(DEEP_LINK_TITLE)).not.toBeInTheDocument();
      expect(screen.queryAllByRole("alert").filter((alert) => alert.textContent?.includes(DEEP_LINK_TITLE))).toHaveLength(0);
      expect(screen.getByTestId("clients-split-layout")).toHaveAttribute("data-has-selection", "false");
    });

    it("keeps the placeholder while the client query is paused with no data", () => {
      mockClientQueryState = { ...IDLE_CLIENT_QUERY, isPaused: true };

      render(<ClientsPage />);

      expect(screen.getByText(PLACEHOLDER)).toBeInTheDocument();
      expect(screen.queryByText(DEEP_LINK_TITLE)).not.toBeInTheDocument();
    });

    it("shows the detail, not the failure, when the client query failed but the client is cached", () => {
      mockClientFromParam = { id: 123, name: "캐시된 고객" };
      mockClientQueryState = FAILED_CLIENT_QUERY;

      render(<ClientsPage />);

      expect(screen.getByTestId("client-detail")).toHaveTextContent("캐시된 고객");
      expect(screen.queryByText(DEEP_LINK_TITLE)).not.toBeInTheDocument();
    });

    it("shows the detail, not the failure, when the client is in the loaded list", () => {
      mockDirectory.mockReturnValue(successfulDirectory([{ id: 123, name: "목록 속 고객" }]));
      mockClientQueryState = FAILED_CLIENT_QUERY;

      render(<ClientsPage />);

      expect(screen.getByTestId("client-detail")).toHaveTextContent("목록 속 고객");
      expect(screen.queryByText(DEEP_LINK_TITLE)).not.toBeInTheDocument();
    });

    it("keeps the placeholder without a deep link even if the client query reports an error", () => {
      mockSearchParams = new URLSearchParams();
      mockClientQueryState = FAILED_CLIENT_QUERY;

      render(<ClientsPage />);

      expect(screen.getByText(PLACEHOLDER)).toBeInTheDocument();
      expect(screen.queryByText(DEEP_LINK_TITLE)).not.toBeInTheDocument();
    });
  });
});

describe("ClientsPage a new ?id= outranks a stale row selection (BJJ-432)", () => {
  let ClientsPage: ComponentType;
  const CLIENT_A = { id: 21, name: "목록에서 고른 고객" };
  const CLIENT_B = { id: 42, name: "알림으로 연 고객" };

  function directoryOf(clients: Array<{ id: number; name: string }>) {
    return {
      clients,
      data: { pages: [{ data: clients, total: clients.length }] },
      fetchNextPage: jest.fn(),
      hasNextPage: false,
      hasStaleData: false,
      isBranchContextReady: true,
      isEndOfList: true,
      isFetchNextPageError: false,
      isFetchingNextPage: false,
      isInitialError: false,
      isInitialLoading: false,
      isNextPageError: false,
      isRefetchError: false,
      isRefreshError: false,
      isSuccessfulEmpty: false,
      matchedTotal: clients.length,
      refetch: jest.fn(),
    };
  }

  beforeAll(async () => {
    const pageModule = await import("./page");
    ClientsPage = pageModule.default as ComponentType;
  });

  beforeEach(() => {
    mockSearchParams = new URLSearchParams();
    mockRouter.replace.mockReset();
    mockDirectory.mockReset();
    mockListSummary.mockReset();
    mockListSummary.mockReturnValue({
      data: undefined,
      isBranchContextReady: true,
      isInitialError: false,
      isInitialLoading: false,
      isRefreshError: false,
    });
    mockDirectory.mockReturnValue(directoryOf([CLIENT_A]));
  });

  afterEach(() => {
    cleanup();
  });

  it("patches booking fields without losing a locally selected client's name while the list is stale", () => {
    render(<ClientsPage />);
    fireEvent.click(screen.getByRole("button", { name: CLIENT_A.name }));
    fireEvent.click(screen.getByRole("button", { name: "확정 응답 적용" }));
    expect(screen.getByTestId("client-detail")).toHaveAttribute("data-booking-confirmed-at", "2026-10-13T00:00:00.000Z");
    expect(screen.getByTestId("client-detail")).toHaveAttribute("data-service-status", "waiting");
    expect(screen.getByTestId("client-detail")).toHaveTextContent(CLIENT_A.name);
  });

  it("patches a deep-linked snapshot when no row has been selected", () => {
    mockSearchParams = new URLSearchParams("id=42");
    mockClientFromParam = CLIENT_B;
    render(<ClientsPage />);
    fireEvent.click(screen.getByRole("button", { name: "확정 응답 적용" }));
    expect(screen.getByTestId("client-detail")).toHaveAttribute("data-service-status", "waiting");
    expect(screen.getByTestId("client-detail")).toHaveTextContent(CLIENT_B.name);
  });

  it("shows the URL-selected client after the id changes while another row is selected", () => {
    const { rerender } = render(<ClientsPage />);

    fireEvent.click(screen.getByRole("button", { name: CLIENT_A.name }));
    expect(screen.getByTestId("client-detail")).toHaveTextContent(CLIENT_A.name);

    mockSearchParams = new URLSearchParams(`id=${CLIENT_B.id}`);
    mockClientFromParam = CLIENT_B;
    rerender(<ClientsPage />);

    expect(screen.getByTestId("client-detail")).toHaveTextContent(CLIENT_B.name);
    expect(screen.getByTestId("client-detail")).not.toHaveTextContent(CLIENT_A.name);
  });

  it("keeps a row selected while the URL still carries the same id", () => {
    mockSearchParams = new URLSearchParams(`id=${CLIENT_B.id}`);
    mockClientFromParam = CLIENT_B;
    const { rerender } = render(<ClientsPage />);
    expect(screen.getByTestId("client-detail")).toHaveTextContent(CLIENT_B.name);

    fireEvent.click(screen.getByRole("button", { name: CLIENT_A.name }));
    expect(screen.getByTestId("client-detail")).toHaveTextContent(CLIENT_A.name);

    mockSearchParams = new URLSearchParams(`id=${CLIENT_B.id}`);
    rerender(<ClientsPage />);

    expect(screen.getByTestId("client-detail")).toHaveTextContent(CLIENT_A.name);
  });

  it("keeps a row selected across a rerender when the URL has no id", () => {
    const { rerender } = render(<ClientsPage />);

    fireEvent.click(screen.getByRole("button", { name: CLIENT_A.name }));
    expect(screen.getByTestId("client-detail")).toHaveTextContent(CLIENT_A.name);

    mockSearchParams = new URLSearchParams();
    rerender(<ClientsPage />);

    expect(screen.getByTestId("client-detail")).toHaveTextContent(CLIENT_A.name);
  });
});

describe("ClientsPage missing service record navigation", () => {
  let ClientsPage: ComponentType;
  const clientA = { id: 21, name: "QA-목록 고객" };
  const clientB = { id: 42, name: "QA-미작성 고객" };
  const openMissing = () => fireEvent.click(screen.getByRole("button", { name: "제공기록지 미작성 고객 보기" }));
  const clickMissing = () => fireEvent.click(screen.getByRole("button", { name: `${clientB.name} 제공기록지 보기` }));

  beforeAll(async () => { ClientsPage = (await import("./page")).default; });
  beforeEach(() => {
    mockSearchParams = new URLSearchParams();
    mockRouter.replace.mockReset();
    mockClientFromParam = undefined;
    mockListSummary.mockReturnValue({ data: undefined, isBranchContextReady: true });
    mockDirectory.mockReturnValue({
      clients: [clientA], data: { pages: [{ data: [clientA], total: 1 }] }, matchedTotal: 1,
      isBranchContextReady: true, isEndOfList: true, refetch: jest.fn(), fetchNextPage: jest.fn(),
    });
    mockMissingData = { count: 1, items: [{ clientId: clientB.id, clientName: clientB.name, primaryEmployeeName: "QA-관리사", unwrittenThroughSessionIndex: 3 }] };
  });
  afterEach(cleanup);

  it.each([true, false])("jumps via ?id= whether the client is in the current list: %s, then clears the tab request on list selection", inList => {
    if (inList) mockDirectory.mockReturnValue({ clients: [clientA, clientB], data: {}, matchedTotal: 2, isBranchContextReady: true });
    const { rerender } = render(<ClientsPage />);
    fireEvent.click(screen.getByRole("button", { name: clientA.name }));
    openMissing();
    clickMissing();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/clients?id=42");
    mockSearchParams = new URLSearchParams("id=42");
    mockClientFromParam = clientB;
    rerender(<ClientsPage />);
    expect(screen.getByTestId("client-detail")).toHaveTextContent(clientB.name);
    expect(screen.getByTestId("client-detail")).toHaveAttribute("data-tab", "service-records");
    fireEvent.click(screen.getByRole("button", { name: clientA.name }));
    expect(screen.getByTestId("client-detail")).toHaveTextContent(clientA.name);
    expect(screen.getByTestId("client-detail")).toHaveAttribute("data-tab", "basic");

    // Matching the original request's client id must not revive a stale request.
    mockDirectory.mockReturnValue({ clients: [clientA, clientB], data: {}, matchedTotal: 2, isBranchContextReady: true });
    rerender(<ClientsPage />);
    fireEvent.click(screen.getByRole("button", { name: clientB.name }));
    expect(screen.getByTestId("client-detail")).toHaveTextContent(clientB.name);
    expect(screen.getByTestId("client-detail")).toHaveAttribute("data-tab", "basic");
    expect(screen.getByTestId("client-detail")).not.toHaveAttribute("data-nonce");
  });

  it("keeps the missing modal open while a create discard confirmation is pending", () => {
    render(<ClientsPage />);
    fireEvent.click(screen.getByRole("button", { name: "고객 추가" }));
    fireEvent.click(screen.getByRole("button", { name: "입력 시작" }));
    fireEvent.click(screen.getByRole("button", { name: "고객 추가 취소" }));
    expect(screen.getByRole("alertdialog", { hidden: true })).toBeInTheDocument();

    // Reverting to the baseline clears dirty state while confirmation stays pending.
    // Otherwise the following dirty-form guard would hide a missing pending-dialog guard.
    fireEvent.click(screen.getByRole("button", { name: "입력 되돌리기" }));
    openMissing();
    clickMissing();

    expect(mockRouter.replace).not.toHaveBeenCalledWith(`/clients?id=${clientB.id}`);
    expect(screen.getByRole("dialog", { name: "제공기록지 미작성" })).toBeInTheDocument();
    expect(screen.getByRole("alertdialog", { hidden: true })).toBeInTheDocument();
    expect(screen.getByTestId("client-form-panel")).toBeInTheDocument();
  });

  it("clears the tab request on a same-client list click while its URL id stays unchanged", () => {
    mockSearchParams = new URLSearchParams(`id=${clientB.id}`);
    mockClientFromParam = clientB;
    mockDirectory.mockReturnValue({ clients: [clientB], data: {}, matchedTotal: 1, isBranchContextReady: true });
    const { rerender } = render(<ClientsPage />);
    openMissing();
    clickMissing();
    expect(screen.getByTestId("client-detail")).toHaveAttribute("data-tab", "service-records");

    fireEvent.click(screen.getByRole("button", { name: clientB.name }));
    rerender(<ClientsPage />);

    expect(mockSearchParams.get("id")).toBe(String(clientB.id));
    expect(screen.getByTestId("client-detail")).toHaveTextContent(clientB.name);
    expect(screen.getByTestId("client-detail")).toHaveAttribute("data-tab", "basic");
    expect(screen.getByTestId("client-detail")).not.toHaveAttribute("data-nonce");
  });

  it("clears a pending tab request when the branch changes before its URL navigation completes", () => {
    const { rerender } = render(<ClientsPage />);
    openMissing();
    clickMissing();
    expect(mockRouter.replace).toHaveBeenLastCalledWith(`/clients?id=${clientB.id}`);
    expect(mockSearchParams.has("id")).toBe(false);

    // The branch changes before Next applies the queued ?id=B navigation.
    // No URL effect has run to clear the request, and no list click masks it.
    mockActiveBranchId = "branch-b";
    rerender(<ClientsPage />);
    expect(mockSearchParams.has("id")).toBe(false);

    mockSearchParams = new URLSearchParams(`id=${clientB.id}`);
    mockClientFromParam = clientB;
    rerender(<ClientsPage />);

    expect(screen.getByTestId("client-detail")).toHaveTextContent(clientB.name);
    expect(screen.getByTestId("client-detail")).toHaveAttribute("data-tab", "basic");
    expect(screen.getByTestId("client-detail")).not.toHaveAttribute("data-nonce");
  });

  it("clears the tab request after deep-linking from B to C and back to B", () => {
    const clientC = { id: 63, name: "QA-다른 고객" };
    const { rerender } = render(<ClientsPage />);
    openMissing();
    clickMissing();
    mockSearchParams = new URLSearchParams(`id=${clientB.id}`);
    mockClientFromParam = clientB;
    rerender(<ClientsPage />);
    expect(screen.getByTestId("client-detail")).toHaveTextContent(clientB.name);
    expect(screen.getByTestId("client-detail")).toHaveAttribute("data-tab", "service-records");

    mockSearchParams = new URLSearchParams(`id=${clientC.id}`);
    mockClientFromParam = clientC;
    rerender(<ClientsPage />);
    expect(screen.getByTestId("client-detail")).toHaveTextContent(clientC.name);
    expect(screen.getByTestId("client-detail")).toHaveAttribute("data-tab", "basic");

    mockSearchParams = new URLSearchParams(`id=${clientB.id}`);
    mockClientFromParam = clientB;
    rerender(<ClientsPage />);
    expect(screen.getByTestId("client-detail")).toHaveTextContent(clientB.name);
    expect(screen.getByTestId("client-detail")).toHaveAttribute("data-tab", "basic");
    expect(screen.getByTestId("client-detail")).not.toHaveAttribute("data-nonce");
  });

  it("requests a new nonce for an already selected URL client", () => {
    mockSearchParams = new URLSearchParams("id=42");
    mockClientFromParam = clientB;
    render(<ClientsPage />);
    expect(screen.getByTestId("client-detail")).toHaveAttribute("data-tab", "basic");
    openMissing(); clickMissing();
    const previousNonce = screen.getByTestId("client-detail").getAttribute("data-nonce");
    expect(screen.getByTestId("client-detail")).toHaveAttribute("data-tab", "service-records");
    openMissing(); clickMissing();
    expect(screen.getByTestId("client-detail").getAttribute("data-nonce")).not.toBe(previousNonce);
  });

  it("switches automation to list and opens the URL client", () => {
    const { rerender } = render(<ClientsPage />);
    fireEvent.click(screen.getByRole("button", { name: "자동화" }));
    expect(screen.queryByRole("heading", { name: "고객 목록" })).not.toBeInTheDocument();
    openMissing(); clickMissing();
    expect(screen.getByRole("heading", { name: "고객 목록" })).toBeInTheDocument();
    mockSearchParams = new URLSearchParams("id=42"); mockClientFromParam = clientB;
    rerender(<ClientsPage />);
    expect(screen.getByTestId("client-detail")).toHaveTextContent(clientB.name);
    expect(screen.getByTestId("client-detail")).toHaveAttribute("data-tab", "service-records");
  });

  it.each([true, false])("protects a dirty create form and permits a clean create form: dirty=%s", dirty => {
    const { rerender } = render(<ClientsPage />);
    fireEvent.click(screen.getByRole("button", { name: "고객 추가" }));
    if (dirty) fireEvent.click(screen.getByRole("button", { name: "입력 시작" }));
    openMissing(); clickMissing();
    if (dirty) {
      expect(screen.getByRole("dialog", { name: "제공기록지 미작성" })).toBeInTheDocument();
      expect(mockRouter.replace).not.toHaveBeenCalledWith("/clients?id=42");
      expect(screen.getByTestId("client-form-panel")).toBeInTheDocument();
    } else {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.queryByTestId("client-form-panel")).not.toBeInTheDocument();
      mockSearchParams = new URLSearchParams("id=42"); mockClientFromParam = clientB;
      rerender(<ClientsPage />);
      expect(screen.getByTestId("client-detail")).toHaveAttribute("data-tab", "service-records");
    }
  });

  it("clears a request on branch change before the same client is opened again via URL", () => {
    mockSearchParams = new URLSearchParams("id=42"); mockClientFromParam = clientB;
    const { rerender } = render(<ClientsPage />);
    openMissing(); clickMissing();
    expect(screen.getByTestId("client-detail")).toHaveTextContent(clientB.name);
    expect(screen.getByTestId("client-detail")).toHaveAttribute("data-tab", "service-records");
    expect(screen.getByTestId("client-detail")).toHaveAttribute("data-nonce");

    mockActiveBranchId = "branch-b";
    rerender(<ClientsPage />);
    expect(screen.queryByTestId("client-detail")).not.toBeInTheDocument();
    expect(mockRouter.replace).toHaveBeenLastCalledWith("/clients");

    // Resolve the branch-change URL cleanup, then return without a list selection
    // (which would independently clear the request and mask a missing branch clear).
    mockSearchParams = new URLSearchParams();
    mockClientFromParam = undefined;
    rerender(<ClientsPage />);
    mockActiveBranchId = "branch-a";
    rerender(<ClientsPage />);
    mockSearchParams = new URLSearchParams("id=42");
    mockClientFromParam = clientB;
    rerender(<ClientsPage />);

    expect(screen.getByTestId("client-detail")).toHaveTextContent(clientB.name);
    expect(screen.getByTestId("client-detail")).toHaveAttribute("data-tab", "basic");
    expect(screen.getByTestId("client-detail")).not.toHaveAttribute("data-nonce");
  });
});
