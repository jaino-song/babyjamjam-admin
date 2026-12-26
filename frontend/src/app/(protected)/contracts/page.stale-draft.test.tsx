/**
 * A submission keeps running after staff move on to another draft. Its late answer must not
 * write into, move or close the draft on screen, and a submission that has not written anything
 * yet is dropped. Real page + real ContractCreationForm, with the calendar check and every
 * server call under the test's control.
 */
import { makeJob, makeJobList } from "@/features/document-jobs/testing/jobs-test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import type { Client } from "@/lib/client/types";
import { createKrBusinessDayCalendar } from "@/lib/date/business-days";
import { eformsignApi } from "@/services/api";
import { useFormStore } from "@/stores/form-store";
import { syncMessageDraftScope } from "@/stores/message-draft-scope";

import ContractsPage from "./page";

jest.mock("@/services/eformsign", () => ({ eformsignApi: { openDocumentJobRecovery: jest.fn(), verifyDocumentJobRecovery: jest.fn() } }));

let mockParams = new URLSearchParams();
const mockReplace = jest.fn(() => {
  mockParams = new URLSearchParams();
});

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: mockReplace, refresh: jest.fn() }),
  useSearchParams: () => mockParams,
  usePathname: () => "/contracts",
}));

const mockToast = jest.fn();
jest.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mockToast }) }));

const mockCalendar = createKrBusinessDayCalendar(["2026-10-05"], { version: "kr-test-stale", supportedYears: [2026, 2027] });
const mockRefreshForSave = jest.fn();
jest.mock("@/hooks/useBusinessDayCalendar", () => {
  const retry = jest.fn();
  return {
    useBusinessDayCalendar: () => ({
      calendar: mockCalendar,
      ready: true,
      error: null,
      retry,
      refreshForSave: () => mockRefreshForSave(),
      version: mockCalendar.version,
    }),
  };
});
jest.mock("@/hooks/useEformsignAuth", () => ({
  useEformsignAuth: () => ({ isAuthenticated: false, isLoading: false, error: null }),
}));
jest.mock("@/hooks/useEformsignDocsLiveStream", () => ({
  useEformsignDocsLiveStream: () => undefined,
}));
jest.mock("@/hooks/useInfiniteContracts", () => ({
  useInfiniteContracts: () => ({
    documents: [],
    isLoading: false,
    isFetching: false,
    hasNextPage: false,
    fetchNextPage: jest.fn(),
    error: null,
  }),
}));
const mockEnqueue = jest.fn();
jest.mock("@/hooks/useEformsignDocumentJobs", () => ({
  useEnqueueEformsignDocumentFinalization: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useEnqueueEformsignDocumentCreation: () => ({ mutateAsync: (...args: unknown[]) => mockEnqueue(...args), isPending: false }),
}));
jest.mock("@/hooks/useEformsignDocuments", () => ({
  useContractClientCandidate: () => ({ data: undefined, isSuccess: false, isError: false }),
  useDeleteEformsignDocument: () => ({ mutateAsync: jest.fn(), isPending: false }),
}));
jest.mock("@/hooks/useVoucherData", () => ({
  useAllVoucherPriceInfos: () => ({ data: [] }),
}));
jest.mock("@/features/system-templates/branch-context", () => ({
  isBranchContextAligned: () => true,
  useActiveBranchId: () => "branch-1",
}));
jest.mock("@/features/service-records/hooks/use-service-records", () => ({
  useClientServiceRecords: () => ({ data: undefined }),
}));
jest.mock("@/services/api", () => ({
  eformsignApi: {
    getLinkConfirmations: jest.fn().mockResolvedValue([]),
    getDocumentClientNames: jest.fn().mockResolvedValue([]),
    getDocumentStatusCounts: jest.fn().mockResolvedValue({ documents: [] }),
    getDocumentJobs: jest.fn(),
    claimDocumentJobRecovery: jest.fn(),
    resolveDocumentJob: jest.fn(),
    getDocument: jest.fn(),
  },
  withEformsignReauth: jest.fn(),
}));
// Read while the contract payload is built, which is the one place a test can make a submission fail
// between registering the client and enqueuing the contract.
let mockIssuerPhoneError: Error | null = null;
jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({
    data: {
      get phone() {
        if (mockIssuerPhoneError) throw mockIssuerPhoneError;
        return "010-1234-5678";
      },
    },
  }),
}));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));

const mockCreateClient = jest.fn();
const mockUpdateClient = jest.fn();
const mockDeleteClient = jest.fn();
let mockClients: Client[] = [];
jest.mock("@/hooks/useClients", () => ({
  useCreateClient: () => ({ mutateAsync: (...args: unknown[]) => mockCreateClient(...args), isPending: false }),
  useUpdateClient: () => ({ mutateAsync: (...args: unknown[]) => mockUpdateClient(...args), isPending: false }),
  useDeleteClient: () => ({ mutateAsync: (...args: unknown[]) => mockDeleteClient(...args), isPending: false }),
  useAllClients: () => ({ data: mockClients, isLoading: false }),
}));
jest.mock("@/components/app/clients/ClientAutocomplete", () => ({
  ClientAutocomplete: ({ onChange }: { onChange: (id: number | null, client: unknown) => void }) => (
    <div>
      {mockClients.map((client) => (
        <button key={client.id} type="button" onClick={() => onChange(client.id, client)}>
          {`고객 선택 ${client.id}`}
        </button>
      ))}
    </div>
  ),
}));
jest.mock("@/hooks/useEmployees", () => ({
  ...jest.requireActual("@/hooks/useEmployees"),
  useEmployees: () => ({ data: [{ id: 7, name: "최가나", phone: "010-0000-5787", workArea: [] }], isLoading: false }),
  useCreateEmployee: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useUpdateEmployee: () => ({ mutateAsync: jest.fn(), isPending: false }),
}));
jest.mock("@/hooks", () => ({
  useVoucherPriceInfos: () => ({
    data: [
      { duration: "10", fullPrice: 700000, grant: 500000, actualPrice: 200000 },
      { duration: "15", fullPrice: 1000000, grant: 800000, actualPrice: 200000 },
    ],
    isLoading: false,
  }),
  useVoucherYears: () => ({ data: [2026], isLoading: false }),
  useAreaTemplates: () => ({
    data: [{ id: "at-1", areaId: "Namdonggu", templateId: "t-1", templateName: "남동구 산모 계약서" }],
    isLoading: false,
  }),
}));
jest.mock("@/lib/sse/reconnecting-event-source", () => ({
  createReconnectingEventSource: () => ({ close: jest.fn() }),
}));

const CLIENT_A: Client = {
  id: 501,
  name: "김민지",
  birthday: null,
  dueDate: null,
  birthDate: null,
  address: "인천시 남동구",
  phone: "010-1111-2222",
  primaryEmployee: { id: 7, name: "최가나", phone: "010-0000-5787" },
  secondaryEmployee: null,
  type: "A가1형",
  duration: 15,
  fullPrice: "1000000",
  grant: "800000",
  actualPrice: "200000",
  startDate: "2026-09-07",
  endDate: "2026-09-29",
  careCenter: false,
  voucherClient: true,
  breastPump: false,
  serviceStatus: null,
  bookingConfirmedAt: null,
  eDocId: null,
  areaId: "Namdonggu",
  hasSigned: false,
  documentStatus: null,
};
const CLIENT_B: Client = {
  ...CLIENT_A,
  id: 502,
  name: "이서연",
  phone: "010-3333-4444",
  type: "A가2형",
  duration: 10,
  fullPrice: "700000",
  grant: "500000",
  actualPrice: "200000",
  startDate: "2026-10-12",
  endDate: "2026-10-23",
};

const FORM_SELECTOR = '[data-component="desktop_contracts_creation_form"]';
const FORM_ERROR_SELECTOR = '[data-component="desktop_messages_sections_contract-form-error"]';
const GENERIC_FAILURE = "계약서 생성 중 오류가 발생했어요.";
const UNCERTAIN_FAILURE = "전송 여부를 확인하지 못했어요. 처리중 목록에서 이 고객의 작업을 확인해 주세요.";
const STARTED = "전자문서 생성을 시작했어요";
// A submission dropped for any reason but a staff discard says so, once.
const DROPPED_TOASTS = [[{ variant: "destructive", description: GENERIC_FAILURE }]];

function deferred<T = unknown>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const httpError = (status: number, data: Record<string, unknown> = {}) =>
  Object.assign(new Error(`HTTP ${status}`), { isAxiosError: true, response: { status, data } });

const accepted = { jobId: "job-1", status: "queued", existing: false };
const calendarFresh = { ok: true, calendar: mockCalendar, changed: false };

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      <ContractsPage />
    </QueryClientProvider>
  );
  const view = render(tree());
  // The router would re-render the page with the new URL; do the same by hand.
  return { ...view, followLink: (search: string) => { mockParams = new URLSearchParams(search); view.rerender(tree()); } };
}
type Page = ReturnType<typeof renderPage>;

const headerSendButton = () =>
  document.querySelector<HTMLButtonElement>('[data-component$="_list-panel_header_send-contract"]')!;
const form = () => document.querySelector(FORM_SELECTOR);
// Lives as long as one form instance: the form renders it, and a keyed remount replaces it.
const formInstance = () => document.querySelector('[data-component$="_creation-session_detail-panel"]');
const draft = () => useFormStore.getState();

/** Which wizard step is on screen, told from what that step renders. */
function currentStep(): number | null {
  if (document.getElementById("contract-creation-due-date")) return 0;
  if (document.getElementById("add-employee2")) return 1;
  if (document.querySelector('[data-component="desktop_contracts_creation_price-fields"]')) return 2;
  if (screen.queryByTestId("contract-creation-submit")) return 3;
  if (form()) return 4;
  return null;
}

async function goToStep(step: number) {
  while ((currentStep() ?? step) < step) {
    const from = currentStep();
    fireEvent.click(screen.getByTestId("contract-creation-next"));
    await waitFor(() => expect(currentStep()).not.toBe(from));
  }
  expect(currentStep()).toBe(step);
}

const selectClient = (client: Client) => fireEvent.click(screen.getByRole("button", { name: `고객 선택 ${client.id}` }));

/** Opens the form (or returns it to step 1) and selects a registered client. */
function openDraftFor(client: Client) {
  fireEvent.click(headerSendButton());
  selectClient(client);
  act(() => draft().setArea("Namdonggu"));
}

/** A draft typed by hand, so the submission registers the client first. */
function openNewClientDraft() {
  fireEvent.click(headerSendButton());
  act(() => {
    draft().setName("정다라");
    draft().setPhone("010-5555-6666");
    draft().setArea("Namdonggu");
    draft().setEmployeeSelection(7, "최가나", "010-0000-5787");
    draft().setVoucherType("A가1형");
    draft().setVoucherDuration("15");
    draft().setFullPrice("1000000");
    draft().setGrant("800000");
    draft().setActualPrice("200000");
    draft().setStartDate("2026-09-07");
    draft().setPaymentDate("2026-09-07");
  });
}

async function pressSubmit() {
  await goToStep(3);
  await act(async () => {
    fireEvent.click(screen.getByTestId("contract-creation-submit"));
  });
}

/** Submits and leaves the enqueue pending. */
async function submitPendingEnqueue() {
  const enqueue = deferred();
  mockEnqueue.mockImplementationOnce(() => enqueue.promise);
  await pressSubmit();
  await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(1));
  return enqueue;
}

/** The staff's next draft, filled by hand on the voucher step. */
async function fillNewerDraft() {
  openDraftFor(CLIENT_B);
  await goToStep(2);
  act(() => {
    draft().setVoucherType("A통합1형");
    draft().setVoucherDuration("15");
    draft().setFullPrice("1234000");
    draft().setGrant("1000000");
    draft().setActualPrice("234000");
  });
}

async function discardThroughRecovery(page: Page) {
  const before = formInstance();
  page.followLink("recoverJobId=legacy-create");
  fireEvent.click(await screen.findByRole("button", { name: "새로 작성" }));
  fireEvent.click(await screen.findByRole("button", { name: "버리고 새로 작성" }));
  await waitFor(() => expect(formInstance()).not.toBe(before));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await waitFor(() => expect(currentStep()).toBe(0));
}

async function settle(action: () => void) {
  await act(async () => {
    action();
  });
}

function expectDraftUntouched(snapshot: ReturnType<typeof draft>, step: number) {
  expect(draft()).toEqual(snapshot);
  expect(form()).toBeInTheDocument();
  expect(currentStep()).toBe(step);
  expect(document.querySelector(FORM_ERROR_SELECTOR)).not.toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.queryByTestId("contract-creation-retry")).not.toBeInTheDocument();
}

describe("ContractsPage: a late answer of an earlier contract draft", () => {
  beforeAll(() => {
    class ResizeObserverMock {
      observe = jest.fn();
      unobserve = jest.fn();
      disconnect = jest.fn();
    }
    global.ResizeObserver = ResizeObserverMock;
    Element.prototype.scrollIntoView = jest.fn();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    mockParams = new URLSearchParams();
    mockClients = [CLIENT_A, CLIENT_B];
    mockIssuerPhoneError = null;
    mockEnqueue.mockReset().mockResolvedValue(accepted);
    mockCreateClient.mockReset().mockResolvedValue({ id: 999 });
    mockUpdateClient.mockReset().mockResolvedValue({});
    mockDeleteClient.mockReset().mockResolvedValue({});
    mockRefreshForSave.mockReset().mockResolvedValue(calendarFresh);
    useFormStore.getState().resetAll();
    const job = makeJob({ jobId: "legacy-create", recoveryPresentation: "legacy" });
    (eformsignApi.getDocumentJobs as jest.Mock).mockResolvedValue(makeJobList({ requiresAttention: [job] }));
    (eformsignApi.claimDocumentJobRecovery as jest.Mock).mockResolvedValue({
      job, recoveryKind: "manual_send", claimExpiresAt: null,
      payload: { clientId: 7, contractData: { customerName: "QA-복구 고객", customerContact: "010-1234-5678", caretaker1Name: "QA-관리사", type: "A-가1", days: "10", area: "인천", contractDuration: "2026-11-01 ~ 2026-11-14", startDate: "2026-11-01", endDate: "2026-11-14", fullPrice: "1500000", grant: "1000000", actualPrice: "500000" } },
    });
    (eformsignApi.resolveDocumentJob as jest.Mock).mockResolvedValue({ job, alreadyResolved: false });
  });

  it("leaves the next draft in the same form alone when the first request succeeds late", async () => {
    renderPage();
    openDraftFor(CLIENT_A);
    const enqueue = await submitPendingEnqueue();
    const sameInstance = formInstance();
    expect(sameInstance).not.toBeNull();

    await fillNewerDraft();
    expect(formInstance()).toBe(sameInstance);
    const snapshot = draft();
    await settle(() => enqueue.resolve(accepted));

    expectDraftUntouched(snapshot, 2);
    expect(draft()).toMatchObject({
      voucherType: "A통합1형", voucherDuration: "15", fullPrice: "1234000", grant: "1000000", actualPrice: "234000",
    });
    expect(mockToast).toHaveBeenCalledTimes(1);
    expect(mockToast).toHaveBeenCalledWith({ description: STARTED });
  });

  it.each([
    { kind: "rejection", error: () => httpError(503), copy: GENERIC_FAILURE, path: "in the same form" },
    { kind: "rejection", error: () => httpError(503), copy: GENERIC_FAILURE, path: "after a remount" },
    { kind: "unknown outcome", error: () => new Error("network"), copy: UNCERTAIN_FAILURE, path: "in the same form" },
    { kind: "unknown outcome", error: () => new Error("network"), copy: UNCERTAIN_FAILURE, path: "after a remount" },
  ])("shows a late $kind only as a toast $path", async ({ error, copy, path }) => {
    const page = renderPage();
    openDraftFor(CLIENT_A);
    const enqueue = await submitPendingEnqueue();

    if (path === "after a remount") await discardThroughRecovery(page);
    await fillNewerDraft();
    const snapshot = draft();
    await settle(() => enqueue.reject(error()));

    expectDraftUntouched(snapshot, 2);
    expect(mockToast).toHaveBeenCalledTimes(1);
    expect(mockToast).toHaveBeenCalledWith({ variant: "destructive", description: copy });

    // The newer draft can be submitted, and its own rejection is not read as the earlier uncertainty.
    mockEnqueue.mockRejectedValueOnce(httpError(503));
    await goToStep(3);
    expect(screen.getByTestId("contract-creation-submit")).toBeEnabled();
    await act(async () => {
      fireEvent.click(screen.getByTestId("contract-creation-submit"));
    });
    const dialog = await screen.findByRole("dialog");
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "계약서에만 반영" }));
    });
    await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(2));
    expect(mockEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({ clientId: CLIENT_B.id }));
    expect(await screen.findByText(GENERIC_FAILURE)).toBeInTheDocument();
    expect(screen.queryByText(UNCERTAIN_FAILURE)).not.toBeInTheDocument();
  });

  it("changes nothing when the discarded draft's request succeeds after the recovery dialog remounted the form", async () => {
    const page = renderPage();
    openDraftFor(CLIENT_A);
    const enqueue = await submitPendingEnqueue();

    await discardThroughRecovery(page);
    await fillNewerDraft();
    const snapshot = draft();
    await settle(() => enqueue.resolve(accepted));

    expectDraftUntouched(snapshot, 2);
  });

  it("changes nothing when the request succeeds after staff left the page and started another draft", async () => {
    const page = renderPage();
    openDraftFor(CLIENT_A);
    const enqueue = await submitPendingEnqueue();

    page.unmount();
    renderPage();
    await fillNewerDraft();
    const snapshot = draft();
    await settle(() => enqueue.resolve(accepted));

    expectDraftUntouched(snapshot, 2);
  });

  describe.each([
    { kind: "a registered client", open: () => openDraftFor(CLIENT_A) },
    { kind: "a new client", open: openNewClientDraft },
  ])("while the calendar check for $kind is pending", ({ kind, open }) => {
    async function submitPendingCalendarCheck() {
      const check = deferred();
      mockRefreshForSave.mockImplementationOnce(() => check.promise);
      await pressSubmit();
      expect(mockRefreshForSave).toHaveBeenCalledTimes(1);
      return check;
    }

    function expectNothingSent() {
      expect(mockCreateClient).not.toHaveBeenCalled();
      expect(mockUpdateClient).not.toHaveBeenCalled();
      expect(mockEnqueue).not.toHaveBeenCalled();
    }

    it("sends nothing once the draft is discarded through the recovery dialog", async () => {
      const page = renderPage();
      open();
      const check = await submitPendingCalendarCheck();

      await discardThroughRecovery(page);
      const snapshot = draft();
      await settle(() => check.resolve(calendarFresh));

      expectNothingSent();
      expectDraftUntouched(snapshot, 0);
      expect(mockToast).not.toHaveBeenCalled();
    });

    it("sends nothing once staff go back to the first step and cancel", async () => {
      renderPage();
      open();
      const check = await submitPendingCalendarCheck();

      for (const step of [2, 1, 0]) {
        fireEvent.click(screen.getByTestId("contract-creation-back"));
        await waitFor(() => expect(currentStep()).toBe(step));
      }
      fireEvent.click(screen.getByRole("button", { name: "취소" }));
      await waitFor(() => expect(form()).not.toBeInTheDocument());

      openDraftFor(CLIENT_B);
      await goToStep(1);
      const snapshot = draft();
      await settle(() => check.resolve(calendarFresh));

      expectNothingSent();
      expectDraftUntouched(snapshot, 1);
      expect(mockToast).not.toHaveBeenCalled();
    });

    // Acceptance 2: another screen resets the shared store after the form is gone.
    it("says once that nothing was sent when the messages screen resets the draft after the form is left", async () => {
      const page = renderPage();
      open();
      const check = await submitPendingCalendarCheck();

      page.unmount();
      // A branch the scope has not seen, so it resets.
      act(() => syncMessageDraftScope(`branch-dropped-submission for ${kind}`));
      expect(draft().name).toBe("");
      const snapshot = draft();
      await settle(() => check.resolve(calendarFresh));

      expectNothingSent();
      expect(draft()).toEqual(snapshot);
      expect(mockToast.mock.calls).toEqual(DROPPED_TOASTS);
    });

    // Acceptance 3: a reset from outside while the form stays on screen.
    it("says once that nothing was sent when the draft is reset from outside under the form", async () => {
      renderPage();
      open();
      const check = await submitPendingCalendarCheck();

      act(() => draft().resetAll());
      const snapshot = draft();
      await settle(() => check.resolve(calendarFresh));

      expectNothingSent();
      expectDraftUntouched(snapshot, 3);
      expect(mockToast.mock.calls).toEqual(DROPPED_TOASTS);
    });
  });

  it("sends the contract once, as usual, when staff reselect the same client during the calendar check", async () => {
    renderPage();
    openDraftFor(CLIENT_A);
    const check = deferred();
    mockRefreshForSave.mockImplementationOnce(() => check.promise);
    await pressSubmit();

    openDraftFor(CLIENT_A);
    expect(currentStep()).toBe(0);
    await settle(() => check.resolve(calendarFresh));

    await waitFor(() => expect(form()).not.toBeInTheDocument());
    expect(mockEnqueue).toHaveBeenCalledTimes(1);
    expect(mockEnqueue).toHaveBeenCalledWith(expect.objectContaining({ clientId: CLIENT_A.id }));
    expect(draft().voucherType).toBe("");
    expect(mockToast.mock.calls).toEqual([[{ description: STARTED }]]);
  });

  it.each([
    { answer: "a clean answer", result: calendarFresh },
    { answer: "a changed calendar", result: { ...calendarFresh, changed: true } },
    { answer: "a failed check", result: { ok: false, calendar: mockCalendar, changed: false } },
  ])("drops the submission with one failure toast when $answer arrives for a replaced draft in the same form", async ({ result }) => {
    renderPage();
    openDraftFor(CLIENT_A);
    const check = deferred();
    mockRefreshForSave.mockImplementationOnce(() => check.promise);
    await pressSubmit();

    await fillNewerDraft();
    const snapshot = draft();
    await settle(() => check.resolve(result));

    expect(mockEnqueue).not.toHaveBeenCalled();
    expectDraftUntouched(snapshot, 2);
    expect(mockToast.mock.calls).toEqual(DROPPED_TOASTS);
    await goToStep(3);
    expect(document.querySelector(FORM_ERROR_SELECTOR)).not.toBeInTheDocument();
    expect(screen.queryByText(/공휴일/)).not.toBeInTheDocument();
    expect(screen.getByTestId("contract-creation-submit")).toBeEnabled();
  });

  it("still sends the earlier contract after a late client registration, without writing into the newer draft", async () => {
    renderPage();
    openNewClientDraft();
    const registration = deferred();
    mockCreateClient.mockImplementationOnce(() => registration.promise);
    await pressSubmit();
    expect(mockCreateClient).toHaveBeenCalledTimes(1);

    await fillNewerDraft();
    const snapshot = draft();
    await settle(() => registration.resolve({ id: 999 }));

    await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(1));
    expect(mockEnqueue).toHaveBeenCalledWith(expect.objectContaining({
      clientId: 999,
      contractData: expect.objectContaining({ customerName: "정다라", type: "A가1형", fullPrice: "1000000" }),
    }));
    expectDraftUntouched(snapshot, 2);
  });

  it("asks nothing on the newer draft when the earlier registration finds a duplicate phone late", async () => {
    renderPage();
    openNewClientDraft();
    const registration = deferred();
    mockCreateClient.mockImplementationOnce(() => registration.promise);
    await pressSubmit();

    await fillNewerDraft();
    const snapshot = draft();
    await settle(() => registration.reject(httpError(409, { code: "CLIENT_PHONE_ALREADY_REGISTERED" })));

    expect(mockCreateClient).toHaveBeenCalledTimes(1);
    expect(mockEnqueue).not.toHaveBeenCalled();
    expectDraftUntouched(snapshot, 2);
    expect(mockToast).toHaveBeenCalledTimes(1);
    expect(mockToast).toHaveBeenCalledWith({ variant: "destructive", description: "고객 자동 등록에 실패했어요." });
  });

  it("names a client the replaced draft registered in the toast and asks nothing about deleting it", async () => {
    renderPage();
    openNewClientDraft();
    const registration = deferred();
    mockCreateClient.mockImplementationOnce(() => registration.promise);
    await pressSubmit();

    await fillNewerDraft();
    const snapshot = draft();
    mockIssuerPhoneError = new Error("payload");
    await settle(() => registration.resolve({ id: 999 }));

    expectDraftUntouched(snapshot, 2);
    expect(mockDeleteClient).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledTimes(1);
    expect(mockToast).toHaveBeenCalledWith({
      variant: "destructive",
      description: `${GENERIC_FAILURE} 방금 자동 등록된 고객이 남아 있어요.`,
    });
  });

  it.each([
    { outcome: "succeeds", answer: (deletion: ReturnType<typeof deferred>) => deletion.resolve({}), toasts: [] },
    {
      outcome: "fails",
      answer: (deletion: ReturnType<typeof deferred>) => deletion.reject(httpError(500)),
      toasts: [[{ variant: "destructive", description: "고객 삭제에 실패했어요." }]],
    },
  ])("leaves the newer draft alone when the earlier client's deletion $outcome late", async ({ answer, toasts }) => {
    renderPage();
    openNewClientDraft();
    mockIssuerPhoneError = new Error("payload");
    const deletion = deferred();
    mockDeleteClient.mockImplementationOnce(() => deletion.promise);
    await pressSubmit();
    const dialog = await screen.findByRole("dialog");
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "확인" }));
    });
    expect(mockDeleteClient).toHaveBeenCalledWith(999);
    mockIssuerPhoneError = null;

    await fillNewerDraft();
    const snapshot = draft();
    await settle(() => answer(deletion));

    expect(draft()).toEqual(snapshot);
    expect(currentStep()).toBe(2);
    expect(mockToast.mock.calls).toEqual(toasts);
  });

  it("sends the earlier contract after a late client update without replacing the newer client's registered values", async () => {
    renderPage();
    openDraftFor(CLIENT_A);
    act(() => draft().setPhone("010-9999-8888"));
    const update = deferred();
    mockUpdateClient.mockImplementationOnce(() => update.promise);
    await pressSubmit();
    await act(async () => {
      fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "고객 정보도 수정" }));
    });
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);

    openDraftFor(CLIENT_B);
    act(() => draft().setPhone("010-7777-6666"));
    const snapshot = draft();
    expect(screen.getByText("등록된 정보와 달라요.")).toBeInTheDocument();
    await settle(() => update.resolve({}));

    await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(1));
    expect(mockEnqueue).toHaveBeenCalledWith(expect.objectContaining({
      clientId: CLIENT_A.id,
      contractData: expect.objectContaining({ customerContact: "010-9999-8888" }),
    }));
    expectDraftUntouched(snapshot, 0);
    expect(screen.getByText("등록된 정보와 달라요.")).toBeInTheDocument();
  });

  // The questions are modal, so only a whole-draft reset (branch or session change) can replace
  // the draft underneath one.
  it.each([
    { answer: "approved", button: "고객 정보도 수정", toasts: DROPPED_TOASTS },
    { answer: "cancelled", button: "Close", toasts: [] },
  ])("sends nothing when the client-difference question is $answer after the draft was reset", async ({ button, toasts }) => {
    renderPage();
    openDraftFor(CLIENT_A);
    act(() => draft().setPhone("010-9999-8888"));
    await pressSubmit();
    const dialog = await screen.findByRole("dialog");

    act(() => draft().resetAll());
    const snapshot = draft();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: button }));
    });

    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(draft()).toEqual(snapshot);
    expect(mockToast.mock.calls).toEqual(toasts);
  });

  it.each([
    { answer: "approved", button: "확인", toasts: DROPPED_TOASTS },
    { answer: "declined", button: "취소", toasts: [] },
  ])("does not reuse the client when the duplicate-phone question is $answer after the draft was reset", async ({ button, toasts }) => {
    renderPage();
    openNewClientDraft();
    mockCreateClient.mockRejectedValueOnce(httpError(409, { code: "CLIENT_PHONE_ALREADY_REGISTERED" }));
    await pressSubmit();
    const dialog = await screen.findByRole("dialog");

    act(() => draft().resetAll());
    const snapshot = draft();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: button }));
    });

    expect(mockCreateClient).toHaveBeenCalledTimes(1);
    expect(mockEnqueue).not.toHaveBeenCalled();
    expect(draft()).toEqual(snapshot);
    expect(mockToast.mock.calls).toEqual(toasts);
  });

  it("protects the newer draft from a retried request too", async () => {
    renderPage();
    openDraftFor(CLIENT_A);
    mockEnqueue.mockRejectedValueOnce(httpError(503));
    await pressSubmit();
    const retry = deferred();
    mockEnqueue.mockImplementationOnce(() => retry.promise);
    await goToStep(3);
    // A failed run lands on 계약 정보; its retry button lives on the processing step.
    act(() => draft().setPaymentDate("2026-09-07"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("contract-creation-submit"));
    });
    await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(2));

    await fillNewerDraft();
    const snapshot = draft();
    await settle(() => retry.resolve(accepted));

    expectDraftUntouched(snapshot, 2);
  });
});
