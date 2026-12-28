/**
 * A submission keeps running after staff move on to another draft. Its late answer must not
 * write into, move or close the draft on screen, and a submission that has not written anything
 * yet is dropped. Real page + real ContractCreationForm, with the calendar check and every
 * server call under the test's control.
 */
import { makeJob, makeJobList } from "@/features/document-jobs/testing/jobs-test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import type { Client } from "@/lib/client/types";
import { createKrBusinessDayCalendar } from "@/lib/date/business-days";
import { eformsignApi } from "@/services/api";
import { useFormStore } from "@/stores/form-store";
import { useMessageFormStore } from "@/stores/message-form-store";
import { MaternityContractDialog } from "@/components/app/clients/MaternityContractDialog";
import { ContractCreationForm, type ContractCreationFormProps } from "@/components/app/contracts/ContractCreationForm";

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
// Read again when the window is focused, as the real hook does.
let mockBranchId = "branch-1";
jest.mock("@/features/system-templates/branch-context", () => {
  const { useSyncExternalStore } = jest.requireActual<typeof import("react")>("react");
  const subscribe = (onChange: () => void) => {
    window.addEventListener("focus", onChange);
    return () => window.removeEventListener("focus", onChange);
  };
  return {
    isBranchContextAligned: () => true,
    useActiveBranchId: () => useSyncExternalStore(subscribe, () => mockBranchId),
  };
});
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
  typeNewClient();
}

function typeNewClient() {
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

const REGISTRATION_FAILURE = "고객 자동 등록에 실패했어요.";
const REMAINING_CLIENT_FAILURE = `${GENERIC_FAILURE} 방금 자동 등록된 고객이 남아 있어요.`;
const DUPLICATE_PHONE = { code: "CLIENT_PHONE_ALREADY_REGISTERED" };
const CUSTOMER_B = { name: "박하늘", phone: "010-7777-8888" };
const CALENDAR_FAILURE_NOTICE = "공휴일 정보를 불러오지 못했어요.";

/** Submits the hand-typed draft of 정다라 and leaves the client registration pending. */
async function submitPendingRegistration() {
  openNewClientDraft();
  const registration = deferred();
  mockCreateClient.mockImplementationOnce(() => registration.promise);
  await pressSubmit();
  await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(1));
  return registration;
}

/** Staff press the header button and type over the fields without selecting a client. */
function retypeCustomer(change: { name?: string; phone?: string; address?: string }) {
  fireEvent.click(headerSendButton());
  act(() => {
    if (change.name !== undefined) draft().setName(change.name);
    if (change.phone !== undefined) draft().setPhone(change.phone);
    if (change.address !== undefined) draft().setAddress(change.address);
  });
  expect(currentStep()).toBe(0);
}

// The retyped draft counts as a new one; everything staff see in it stays.
function expectRetypedDraftUntouched(snapshot: ReturnType<typeof draft>, step: number) {
  expectDraftUntouched({ ...snapshot, draftToken: draft().draftToken }, step);
}

async function expectAlert(copy: string) {
  await waitFor(() => expect(document.querySelector(FORM_ERROR_SELECTOR)).toHaveTextContent(copy));
}

async function answerDialog(button: string) {
  const dialog = await screen.findByRole("dialog");
  await act(async () => {
    fireEvent.click(within(dialog).getByRole("button", { name: button }));
  });
}

/** The existing client the duplicate-phone retry returns: another name, and no employee fields. */
function reusedClientAnswer() {
  // The end date is what this calendar computes for the typed draft, so only the name differs.
  const answer: Partial<Client> = {
    ...CLIENT_A, id: 73, name: "정하늘", phone: "010-5555-6666", address: null, endDate: "2026-09-25",
  };
  delete answer.primaryEmployee;
  delete answer.secondaryEmployee;
  return answer;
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
  ])("while the calendar check for $kind is pending", ({ open }) => {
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

    // Acceptance 2: the draft is reset from outside after the form is gone.
    it("says once that nothing was sent when the draft is reset after the form is left", async () => {
      const page = renderPage();
      open();
      const check = await submitPendingCalendarCheck();

      page.unmount();
      act(() => draft().resetAll());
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

  describe("the customer a registration was sent for", () => {
    it.each([
      { changed: "the name and the phone", change: CUSTOMER_B },
      { changed: "the name only", change: { name: CUSTOMER_B.name } },
      { changed: "the phone only", change: { phone: CUSTOMER_B.phone } },
    ])("keeps a late registration's id off a draft where staff changed $changed", async ({ change }) => {
      renderPage();
      const registration = await submitPendingRegistration();
      retypeCustomer(change);
      const snapshot = draft();
      await settle(() => registration.resolve({ id: 999 }));

      await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(1));
      expectRetypedDraftUntouched(snapshot, 0);
      expect(draft()).toMatchObject({
        ...change, clientId: null, voucherType: "A가1형", voucherDuration: "15",
        fullPrice: "1000000", grant: "800000", actualPrice: "200000",
      });
      expect(mockEnqueue).toHaveBeenCalledWith(expect.objectContaining({
        clientId: 999,
        contractData: expect.objectContaining({ customerName: "정다라", customerContact: "010-5555-6666" }),
      }));
      expect(mockToast.mock.calls).toEqual([[{ description: STARTED }]]);

      mockCreateClient.mockResolvedValueOnce({ id: 1000 });
      await pressSubmit();
      await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(2));
      expect(mockCreateClient).toHaveBeenCalledTimes(2);
      expect(mockCreateClient).toHaveBeenLastCalledWith(
        expect.objectContaining({ name: snapshot.name, phone: snapshot.phone }),
      );
      expect(mockEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({ clientId: 1000 }));
      expect(mockUpdateClient).not.toHaveBeenCalled();
    });

    async function expectRunFinishedOnTheDraft() {
      await waitFor(() => expect(form()).not.toBeInTheDocument());
      expect(mockEnqueue).toHaveBeenCalledTimes(1);
      expect(draft()).toMatchObject({
        clientId: 999, voucherType: "", voucherDuration: "", fullPrice: "", grant: "", actualPrice: "",
      });
      expect(mockToast.mock.calls).toEqual([[{ description: STARTED }]]);
    }

    it("counts a phone that was only formatted since it was sent as the same customer", async () => {
      renderPage();
      openNewClientDraft();
      // No customer phone input is mounted past the first step, so the number stays as set.
      await goToStep(3);
      act(() => draft().setPhone("01055556666"));
      const registration = deferred();
      mockCreateClient.mockImplementationOnce(() => registration.promise);
      await pressSubmit();
      expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining({ phone: "01055556666" }));

      fireEvent.click(headerSendButton());
      await waitFor(() => expect(draft().phone).toBe("010-5555-6666"));
      await settle(() => registration.resolve({ id: 999 }));

      await expectRunFinishedOnTheDraft();
    });

    it("counts a changed address as the same customer", async () => {
      renderPage();
      const registration = await submitPendingRegistration();
      retypeCustomer({ address: "인천시 서구" });
      await settle(() => registration.resolve({ id: 999 }));

      await expectRunFinishedOnTheDraft();
    });

    it("counts a name that only gained a trailing space as the same customer", async () => {
      renderPage();
      const registration = await submitPendingRegistration();
      retypeCustomer({ name: "정다라 " });
      await settle(() => registration.resolve({ id: 999 }));

      await expectRunFinishedOnTheDraft();
    });

    it.each([
      { failure: "a failed registration", copy: GENERIC_FAILURE, sent: 0, answer: (r: ReturnType<typeof deferred>) => r.reject(httpError(500)) },
      {
        failure: "a duplicate-phone conflict", copy: REGISTRATION_FAILURE, sent: 0,
        answer: (r: ReturnType<typeof deferred>) => r.reject(httpError(409, DUPLICATE_PHONE)),
      },
      {
        failure: "a failure while building the contract", copy: REMAINING_CLIENT_FAILURE, sent: 0,
        answer: (r: ReturnType<typeof deferred>) => {
          mockIssuerPhoneError = new Error("payload");
          r.resolve({ id: 999 });
        },
      },
      {
        failure: "a rejected contract request", copy: GENERIC_FAILURE, sent: 1,
        answer: (r: ReturnType<typeof deferred>) => {
          mockEnqueue.mockRejectedValueOnce(httpError(503));
          r.resolve({ id: 999 });
        },
      },
      {
        failure: "an unknown outcome", copy: UNCERTAIN_FAILURE, sent: 1,
        answer: (r: ReturnType<typeof deferred>) => {
          mockEnqueue.mockRejectedValueOnce(new Error("network"));
          r.resolve({ id: 999 });
        },
      },
    ])("shows $failure only as a toast over the retyped customer", async ({ copy, sent, answer }) => {
      renderPage();
      const registration = await submitPendingRegistration();
      retypeCustomer(CUSTOMER_B);
      const snapshot = draft();
      await settle(() => answer(registration));

      expectRetypedDraftUntouched(snapshot, 0);
      expect(mockToast.mock.calls).toEqual([[{ variant: "destructive", description: copy }]]);
      expect(mockCreateClient).toHaveBeenCalledTimes(1);
      expect(mockEnqueue).toHaveBeenCalledTimes(sent);
      expect(mockDeleteClient).not.toHaveBeenCalled();
    });

    it("does not carry the earlier customer's unknown outcome into the retyped draft's wording", async () => {
      renderPage();
      const registration = await submitPendingRegistration();
      retypeCustomer(CUSTOMER_B);
      mockEnqueue.mockRejectedValueOnce(new Error("network"));
      await settle(() => registration.resolve({ id: 999 }));

      mockCreateClient.mockResolvedValueOnce({ id: 1000 });
      mockEnqueue.mockRejectedValueOnce(httpError(503));
      await pressSubmit();
      await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(2));
      await expectAlert(GENERIC_FAILURE);
    });

    it("sends nothing when staff retype the customer during the calendar check", async () => {
      renderPage();
      openNewClientDraft();
      const check = deferred();
      mockRefreshForSave.mockImplementationOnce(() => check.promise);
      await pressSubmit();

      retypeCustomer(CUSTOMER_B);
      const snapshot = draft();
      await settle(() => check.resolve(calendarFresh));

      expect(mockCreateClient).not.toHaveBeenCalled();
      expect(mockUpdateClient).not.toHaveBeenCalled();
      expect(mockEnqueue).not.toHaveBeenCalled();
      expectDraftUntouched(snapshot, 0);
      expect(mockToast.mock.calls).toEqual(DROPPED_TOASTS);
    });

    it("goes on after the calendar check when a selected client's phone was edited meanwhile", async () => {
      renderPage();
      openDraftFor(CLIENT_A);
      const check = deferred();
      mockRefreshForSave.mockImplementationOnce(() => check.promise);
      await pressSubmit();

      fireEvent.click(headerSendButton());
      act(() => draft().setPhone("010-9999-8888"));
      await settle(() => check.resolve(calendarFresh));

      await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(1));
      expect(mockEnqueue).toHaveBeenCalledWith(expect.objectContaining({ clientId: CLIENT_A.id }));
    });
  });

  describe("a second submission from a form mounted again", () => {
    /** Staff leave while 정다라's registration is pending, come back and type 박하늘 over the draft. */
    async function leaveAndTypeSecondCustomer() {
      const page = renderPage();
      const first = await submitPendingRegistration();
      page.unmount();
      renderPage();
      openNewClientDraft();
      act(() => {
        draft().setName(CUSTOMER_B.name);
        draft().setPhone(CUSTOMER_B.phone);
      });
      const heldIds: Array<number | null> = [];
      const stopRecording = useFormStore.subscribe((state) => heldIds.push(state.clientId));
      return { first, heldIds, stopRecording };
    }

    async function expectSecondContractSent(heldIds: Array<number | null>) {
      await waitFor(() => expect(form()).not.toBeInTheDocument());
      expect(mockEnqueue).toHaveBeenCalledTimes(2);
      expect(mockEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({
        clientId: 1000,
        contractData: expect.objectContaining({ customerName: CUSTOMER_B.name }),
      }));
      expect(heldIds).not.toContain(999);
      expect(draft().clientId).toBe(1000);
      expect(mockToast.mock.calls).toEqual([[{ description: STARTED }], [{ description: STARTED }]]);
    }

    it("sends the second customer and closes the form when the first answer arrives during its registration", async () => {
      const { first, heldIds, stopRecording } = await leaveAndTypeSecondCustomer();
      const second = deferred();
      mockCreateClient.mockImplementationOnce(() => second.promise);
      await pressSubmit();
      await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(2));

      await settle(() => first.resolve({ id: 999 }));
      await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(1));
      await settle(() => second.resolve({ id: 1000 }));

      await expectSecondContractSent(heldIds);
      stopRecording();
    });

    it("sends the second customer and closes the form when the first answer arrives during its calendar check", async () => {
      const { first, heldIds, stopRecording } = await leaveAndTypeSecondCustomer();
      const check = deferred();
      mockRefreshForSave.mockImplementationOnce(() => check.promise);
      await pressSubmit();

      await settle(() => first.resolve({ id: 999 }));
      await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(1));
      mockCreateClient.mockResolvedValueOnce({ id: 1000 });
      await settle(() => check.resolve(calendarFresh));

      await expectSecondContractSent(heldIds);
      stopRecording();
    });
  });

  describe("a registered customer whose contract request failed", () => {
    async function registerThenFail() {
      openNewClientDraft();
      mockEnqueue.mockRejectedValueOnce(httpError(503));
      await pressSubmit();
      await expectAlert(GENERIC_FAILURE);
      expect(draft().clientId).toBe(999);
      expect(currentStep()).toBe(3);
    }

    async function resubmit() {
      await pressSubmit();
      await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(2));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(mockCreateClient).toHaveBeenCalledTimes(1);
      expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    }

    it("is retried unchanged with the same request key and no question", async () => {
      renderPage();
      await registerThenFail();
      await resubmit();

      expect(mockUpdateClient).toHaveBeenCalledWith(expect.objectContaining({ id: 999 }));
      expect(mockEnqueue.mock.calls[1][0].requestKey).toBe(mockEnqueue.mock.calls[0][0].requestKey);
    });

    it.each([
      { field: "phone", edit: () => draft().setPhone("010-7777-8888"), sent: { phone: "010-7777-8888" } },
      { field: "address", edit: () => draft().setAddress("인천시 서구"), sent: { address: "인천시 서구" } },
    ])("saves a corrected $field without a question", async ({ edit, sent }) => {
      renderPage();
      await registerThenFail();
      act(edit);
      await resubmit();

      expect(mockUpdateClient).toHaveBeenCalledWith({ id: 999, dto: expect.objectContaining(sent) });
    });
  });

  describe("a customer reused through the duplicate-phone question", () => {
    const DIFF_TITLE = "고객 정보와 다른 내용이 있어요";

    async function reuseThenFail() {
      renderPage();
      openNewClientDraft();
      mockCreateClient
        .mockRejectedValueOnce(httpError(409, DUPLICATE_PHONE))
        .mockResolvedValueOnce(reusedClientAnswer());
      mockEnqueue.mockRejectedValueOnce(httpError(503));
      await pressSubmit();
      await answerDialog("확인");
      await expectAlert(GENERIC_FAILURE);
      expect(draft().clientId).toBe(73);
      expect(mockUpdateClient).not.toHaveBeenCalled();
    }

    async function submitAgainIntoQuestion() {
      await pressSubmit();
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByText(DIFF_TITLE)).toBeInTheDocument();
      const rows = within(dialog).getAllByRole("listitem").map((row) => row.textContent);
      expect(rows).toEqual(["산모님 성함정하늘 → 정다라"]);
    }

    it.each([
      { button: "계약서에만 반영", updates: 0, sends: 2 },
      { button: "고객 정보도 수정", updates: 1, sends: 2 },
      { button: "Close", updates: 0, sends: 1 },
    ])("asks about the stored name, and $button keeps its usual outcome", async ({ button, updates, sends }) => {
      await reuseThenFail();
      await submitAgainIntoQuestion();
      await answerDialog(button);

      await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(sends));
      expect(mockUpdateClient).toHaveBeenCalledTimes(updates);
      if (updates) {
        expect(mockUpdateClient).toHaveBeenCalledWith({
          id: 73,
          dto: expect.objectContaining({ name: "정다라", duration: 15, startDate: "2026-09-07", endDate: "2026-09-25" }),
        });
      }
    });

    it("shows the usual difference hint once a field no longer matches the stored customer", async () => {
      await reuseThenFail();
      fireEvent.click(headerSendButton());
      expect(screen.queryByText("등록된 정보와 달라요.")).not.toBeInTheDocument();
      act(() => draft().setPhone("010-7777-8888"));

      expect(screen.getByText("등록된 정보와 달라요.")).toBeInTheDocument();
    });

    it("leaves the period out of the update when the client list says it is locked", async () => {
      mockClients = [CLIENT_A, CLIENT_B, { ...CLIENT_A, id: 73, name: "정하늘", serviceRecordPeriodLocked: true }];
      await reuseThenFail();
      await submitAgainIntoQuestion();
      await answerDialog("고객 정보도 수정");

      await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
      const { dto } = mockUpdateClient.mock.calls[0][0];
      expect(dto).toMatchObject({ name: "정다라" });
      expect(dto).not.toHaveProperty("duration");
      expect(dto).not.toHaveProperty("startDate");
      expect(dto).not.toHaveProperty("endDate");
    });
  });

  it("keeps the reused customer's id off a draft retyped while the reuse request is pending", async () => {
    renderPage();
    openNewClientDraft();
    const reuse = deferred();
    mockCreateClient
      .mockRejectedValueOnce(httpError(409, DUPLICATE_PHONE))
      .mockImplementationOnce(() => reuse.promise);
    await pressSubmit();
    await answerDialog("확인");
    expect(mockCreateClient).toHaveBeenCalledTimes(2);
    expect(mockCreateClient).toHaveBeenLastCalledWith(expect.objectContaining({ reuseExistingClient: true }));

    retypeCustomer(CUSTOMER_B);
    const snapshot = draft();
    await settle(() => reuse.resolve(reusedClientAnswer()));

    await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(1));
    expect(mockEnqueue).toHaveBeenCalledWith(expect.objectContaining({ clientId: 73 }));
    expectDraftUntouched(snapshot, 0);
    expect(draft().clientId).toBeNull();
  });

  describe("the feedback of a failed draft", () => {
    it("drops the alert when another client is selected, and keeps it on the same one", async () => {
      renderPage();
      openDraftFor(CLIENT_A);
      mockEnqueue.mockRejectedValueOnce(httpError(503));
      await pressSubmit();
      await expectAlert(GENERIC_FAILURE);

      openDraftFor(CLIENT_A);
      expect(document.querySelector(FORM_ERROR_SELECTOR)).toHaveTextContent(GENERIC_FAILURE);
      openDraftFor(CLIENT_B);
      expect(document.querySelector(FORM_ERROR_SELECTOR)).not.toBeInTheDocument();
    });

    it("drops the failed calendar check when another client is selected, and keeps it on the same one", async () => {
      renderPage();
      openDraftFor(CLIENT_A);
      mockRefreshForSave.mockResolvedValueOnce({ ok: false, calendar: mockCalendar, changed: false });
      await pressSubmit();
      expect(screen.getByText(CALENDAR_FAILURE_NOTICE)).toBeInTheDocument();

      openDraftFor(CLIENT_A);
      await goToStep(3);
      expect(screen.getByText(CALENDAR_FAILURE_NOTICE)).toBeInTheDocument();
      openDraftFor(CLIENT_B);
      await goToStep(3);
      expect(screen.queryByText(CALENDAR_FAILURE_NOTICE)).not.toBeInTheDocument();
    });

    it.each([
      { next: "another client", client: CLIENT_B, copy: GENERIC_FAILURE },
      { next: "the same client", client: CLIENT_A, copy: UNCERTAIN_FAILURE },
    ])("words a rejected request of $next after an uncertain one accordingly", async ({ client, copy }) => {
      renderPage();
      openDraftFor(CLIENT_A);
      mockEnqueue.mockRejectedValueOnce(new Error("network"));
      await pressSubmit();
      await expectAlert(UNCERTAIN_FAILURE);

      openDraftFor(client);
      mockEnqueue.mockRejectedValueOnce(httpError(503));
      await pressSubmit();
      await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(2));
      await expectAlert(copy);
    });
  });

  describe("a form opened again for the client the draft holds", () => {
    const DIFF_TITLE = "고객 정보와 다른 내용이 있어요";
    const NEW_ADDRESS = "인천시 서구";
    // The end date this calendar computes, so a reopened form differs only where staff edit it.
    const LISTED_A: Client = { ...CLIENT_A, endDate: "2026-09-25" };
    /** The record of the customer openNewClientDraft registers, as the refetched list shows it. */
    const REGISTERED: Client = { ...LISTED_A, id: 999, name: "정다라", phone: "010-5555-6666", address: null };

    // A success empties the type, the duration and the amounts.
    function enterVoucher(grant = "800000") {
      act(() => {
        draft().setVoucherType("A가1형");
        draft().setVoucherDuration("15");
        draft().setFullPrice("1000000");
        draft().setGrant(grant);
        draft().setActualPrice("200000");
      });
    }

    async function submitAndClose() {
      await pressSubmit();
      await waitFor(() => expect(form()).not.toBeInTheDocument());
    }

    function reopenForm(grant?: string) {
      fireEvent.click(headerSendButton());
      enterVoucher(grant);
    }

    async function submitSelectedClientOnce(record: Client = LISTED_A) {
      mockClients = [record, CLIENT_B];
      renderPage();
      openDraftFor(record);
      await submitAndClose();
      expect(mockUpdateClient).not.toHaveBeenCalled();
    }

    async function questionRows() {
      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByText(DIFF_TITLE)).toBeInTheDocument();
      return within(dialog).getAllByRole("listitem").map((row) => row.textContent);
    }

    async function expectNoQuestionAndOneUpdate(id: number) {
      await pressSubmit();
      await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(2));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(mockUpdateClient).toHaveBeenCalledTimes(1);
      expect(mockUpdateClient).toHaveBeenCalledWith({ id, dto: expect.objectContaining({ address: NEW_ADDRESS }) });
    }

    it.each([
      { button: "고객 정보도 수정", updates: 1, sends: 2 },
      { button: "계약서에만 반영", updates: 0, sends: 2 },
      { button: "Close", updates: 0, sends: 1 },
    ])("asks about a changed address, and $button keeps its usual outcome", async ({ button, updates, sends }) => {
      await submitSelectedClientOnce();
      reopenForm();
      act(() => draft().setAddress(NEW_ADDRESS));
      await pressSubmit();

      expect(await questionRows()).toEqual([expect.stringContaining(`인천시 남동구 → ${NEW_ADDRESS}`)]);
      expect(mockUpdateClient).not.toHaveBeenCalled();
      expect(mockEnqueue).toHaveBeenCalledTimes(1);
      await answerDialog(button);

      await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(sends));
      expect(mockUpdateClient).toHaveBeenCalledTimes(updates);
      if (updates) {
        expect(mockUpdateClient).toHaveBeenCalledWith({
          id: CLIENT_A.id, dto: expect.objectContaining({ address: NEW_ADDRESS }),
        });
      }
    });

    it("shows the difference hints again once the stored record is read", async () => {
      await submitSelectedClientOnce();
      reopenForm();
      act(() => draft().setAddress(NEW_ADDRESS));
      await pressSubmit();
      await answerDialog("Close");

      fireEvent.click(headerSendButton());
      expect(screen.getByText("등록된 정보와 달라요.")).toBeInTheDocument();
    });

    it("keeps a locked service period out of the update", async () => {
      await submitSelectedClientOnce({ ...LISTED_A, serviceRecordPeriodLocked: true });
      reopenForm();
      act(() => {
        draft().setAddress(NEW_ADDRESS);
        draft().setStartDate("2026-09-08");
      });
      await pressSubmit();
      expect(await screen.findByRole("dialog")).toHaveTextContent("계약 기간은 계약서에만 반영돼요.");
      await answerDialog("고객 정보도 수정");

      await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
      const { dto } = mockUpdateClient.mock.calls[0][0];
      expect(dto).toMatchObject({ address: NEW_ADDRESS });
      expect(dto).not.toHaveProperty("duration");
      expect(dto).not.toHaveProperty("startDate");
      expect(dto).not.toHaveProperty("endDate");
    });

    it.each([
      { saved: "a corrected address", grant: "800000", record: REGISTERED },
      {
        saved: "a grant of 0 the server normalised",
        grant: "0",
        record: { ...REGISTERED, type: "자부담", grant: "0", actualPrice: "1000000" },
      },
    ])("asks nothing about a customer the form registered: $saved", async ({ grant, record }) => {
      renderPage();
      openNewClientDraft();
      act(() => draft().setGrant(grant));
      await submitAndClose();
      mockClients = [CLIENT_A, record];

      reopenForm(grant);
      act(() => draft().setAddress(NEW_ADDRESS));
      await expectNoQuestionAndOneUpdate(999);
    });

    it("asks about a registered customer that staff then picked from the list", async () => {
      renderPage();
      openNewClientDraft();
      await submitAndClose();
      mockClients = [CLIENT_A, REGISTERED];

      openDraftFor(REGISTERED);
      await submitAndClose();
      reopenForm();
      act(() => draft().setAddress(NEW_ADDRESS));
      await pressSubmit();

      expect(await questionRows()).toEqual([expect.stringContaining(`→ ${NEW_ADDRESS}`)]);
      expect(mockUpdateClient).not.toHaveBeenCalled();
    });

    it("asks about a customer reused through the duplicate-phone question", async () => {
      renderPage();
      openNewClientDraft();
      mockCreateClient
        .mockRejectedValueOnce(httpError(409, DUPLICATE_PHONE))
        .mockResolvedValueOnce(reusedClientAnswer());
      await pressSubmit();
      await answerDialog("확인");
      await waitFor(() => expect(form()).not.toBeInTheDocument());
      mockClients = [CLIENT_A, { ...LISTED_A, id: 73, name: "정하늘", phone: "010-5555-6666", address: null }];

      reopenForm();
      await pressSubmit();

      expect(await questionRows()).toEqual(["산모님 성함정하늘 → 정다라"]);
    });

    it("asks nothing about a client that is not in the loaded list", async () => {
      await submitSelectedClientOnce();
      mockClients = [CLIENT_B];
      reopenForm();
      act(() => draft().setAddress(NEW_ADDRESS));

      await expectNoQuestionAndOneUpdate(CLIENT_A.id);
    });

    it.each(["in the form that selected the client", "in a form opened again"])(
      "does not ask again after the client update was saved and only the contract failed %s",
      async (where) => {
        if (where === "in a form opened again") {
          await submitSelectedClientOnce();
          reopenForm();
        } else {
          mockClients = [LISTED_A, CLIENT_B];
          renderPage();
          openDraftFor(LISTED_A);
        }
        const sentBefore = mockEnqueue.mock.calls.length;
        act(() => draft().setAddress(NEW_ADDRESS));
        mockEnqueue.mockRejectedValueOnce(httpError(503));
        await pressSubmit();
        await answerDialog("고객 정보도 수정");
        await expectAlert(GENERIC_FAILURE);

        await pressSubmit();
        await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(sentBefore + 2));
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        expect(mockUpdateClient).toHaveBeenCalledTimes(1);
      },
    );
  });

  // The message screens keep their own fields, so what staff pick there is not the contract's customer.
  describe("which customer the draft holds while a submission runs", () => {
    it("sends the contract when another customer is picked on a message screen during the calendar check", async () => {
      const page = renderPage();
      openDraftFor(CLIENT_A);
      const check = deferred();
      mockRefreshForSave.mockImplementationOnce(() => check.promise);
      await pressSubmit();
      page.unmount();
      useMessageFormStore.getState().setClientId(CLIENT_B.id);
      useMessageFormStore.getState().setName(CLIENT_B.name);
      renderPage();
      fireEvent.click(headerSendButton());

      await settle(() => check.resolve(calendarFresh));

      await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(1));
      expect(mockEnqueue).toHaveBeenCalledWith(expect.objectContaining({
        clientId: CLIENT_A.id, contractData: expect.objectContaining({ customerName: CLIENT_A.name }),
      }));
    });

    // The customer the first press attached, picked again: the draft holds the stored values, not the form's attach.
    it.each([
      { attached: "reused", id: 73 },
      { attached: "registered", id: 999 },
    ])("keeps the end date of the $attached customer picked again by hand", async ({ attached, id }) => {
      // Ten days of service where the typed draft had fifteen.
      const stored: Client = {
        ...CLIENT_A, id, name: "정다라", phone: "010-5555-6666", duration: 10, startDate: "2026-09-07", endDate: "2026-09-17",
      };
      const page = renderPage();
      openNewClientDraft();
      if (attached === "reused") mockCreateClient.mockRejectedValueOnce(httpError(409, DUPLICATE_PHONE));
      const firstRequest = deferred();
      mockCreateClient.mockImplementationOnce(() => firstRequest.promise);
      await pressSubmit();
      if (attached === "reused") await answerDialog("확인");
      page.unmount();
      const second = renderPage();
      fireEvent.click(headerSendButton());
      const check = deferred();
      mockRefreshForSave.mockImplementationOnce(() => check.promise);
      await pressSubmit();
      // The first press attaches its customer and is still sending, so it has not emptied the voucher fields.
      mockEnqueue.mockImplementationOnce(() => deferred().promise);
      await settle(() => firstRequest.resolve(stored));
      await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(1));
      expect(draft()).toMatchObject({ clientId: id, formAttachedClientId: id });

      second.unmount();
      mockClients = [CLIENT_A, CLIENT_B, stored];
      renderPage();
      fireEvent.click(headerSendButton());
      selectClient(stored);
      expect(draft()).toMatchObject({ clientId: id, voucherDuration: "10", endDate: "2026-09-17" });
      const changed = createKrBusinessDayCalendar(["2026-09-08", "2026-10-05"], {
        version: "kr-test-changed", supportedYears: [2026, 2027],
      });

      await settle(() => check.resolve({ ok: true, calendar: changed, changed: true }));

      expect(draft().endDate).toBe("2026-09-17");
      expect(mockEnqueue).toHaveBeenCalledTimes(1);
      expect(mockToast.mock.calls).toEqual(DROPPED_TOASTS);
    });

    it("does not count attaching the customer the run registered as another customer", async () => {
      renderPage();
      openNewClientDraft();
      await pressSubmit();

      await waitFor(() => expect(form()).not.toBeInTheDocument());
      expect(mockEnqueue).toHaveBeenCalledWith(expect.objectContaining({ clientId: 999 }));
      expect(draft()).toMatchObject({ clientId: 999, voucherType: "", voucherDuration: "", fullPrice: "" });
      expect(mockToast.mock.calls).toEqual([[{ description: STARTED }]]);
    });

    it("does not count removing the customer the run registered as another customer", async () => {
      renderPage();
      openNewClientDraft();
      mockIssuerPhoneError = new Error("issuer");
      await pressSubmit();
      await answerDialog("확인");

      await waitFor(() => expect(draft().clientId).toBeNull());
      expect(mockDeleteClient).toHaveBeenCalledWith(999);
      await expectAlert(REMAINING_CLIENT_FAILURE);
      expect(currentStep()).toBe(3);
      expect(mockToast).not.toHaveBeenCalled();
    });
  });

  describe("a second press of the same draft after the first registered its customer", () => {
    const DUPLICATE_QUESTION = "이미 같은 전화번호의 고객이 있습니다. 기존 고객으로 계약을 진행할까요?";
    // What the server returns for the customer the first press registered.
    const registeredAnswer = { ...CLIENT_A, id: 999, name: "정다라", phone: "010-5555-6666" };

    /** Staff press, leave, come back and press again; the first press registers its customer meanwhile. */
    async function pressTwice(stage: "registration" | "calendar check") {
      const page = renderPage();
      const first = await submitPendingRegistration();
      page.unmount();
      renderPage();
      fireEvent.click(headerSendButton());
      const second = deferred();
      if (stage === "registration") mockCreateClient.mockImplementationOnce(() => second.promise);
      else mockRefreshForSave.mockImplementationOnce(() => second.promise);
      await pressSubmit();

      await settle(() => first.resolve({ id: 999 }));
      await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(1));
      expect(draft()).toMatchObject({ clientId: 999, registeredClientId: 999 });

      if (stage === "registration") {
        await settle(() => second.reject(httpError(409, DUPLICATE_PHONE)));
      } else {
        mockCreateClient.mockRejectedValueOnce(httpError(409, DUPLICATE_PHONE));
        await settle(() => second.resolve(calendarFresh));
      }
    }

    describe.each(["registration", "calendar check"] as const)("with the second press in its %s", (stage) => {
      it("sends the second contract when staff reuse the customer", async () => {
        await pressTwice(stage);
        expect(await screen.findByRole("dialog")).toHaveTextContent(DUPLICATE_QUESTION);
        expect(mockToast.mock.calls).toEqual([[{ description: STARTED }]]);

        mockCreateClient.mockResolvedValueOnce(registeredAnswer);
        await answerDialog("확인");

        await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(2));
        expect(mockEnqueue).toHaveBeenLastCalledWith(expect.objectContaining({ clientId: 999 }));
        expect(mockCreateClient).toHaveBeenLastCalledWith(expect.objectContaining({ reuseExistingClient: true }));
      });

      it("sends nothing more when staff do not reuse the customer", async () => {
        await pressTwice(stage);
        expect(await screen.findByRole("dialog")).toHaveTextContent(DUPLICATE_QUESTION);

        await answerDialog("취소");

        expect(mockEnqueue).toHaveBeenCalledTimes(1);
        expect(mockCreateClient).toHaveBeenCalledTimes(2);
        expect(mockToast.mock.calls).toEqual([[{ description: STARTED }]]);
      });
    });

    /**
     * The first press finds the phone taken and staff answer yes. Staff leave while the reuse request is pending,
     * come back and press again; the first press attaches the reused customer meanwhile.
     */
    async function pressAgainAfterReuse(stage: "registration" | "calendar check") {
      const page = renderPage();
      openNewClientDraft();
      mockCreateClient.mockRejectedValueOnce(httpError(409, DUPLICATE_PHONE));
      await pressSubmit();
      const reuse = deferred();
      mockCreateClient.mockImplementationOnce(() => reuse.promise);
      await answerDialog("확인");
      page.unmount();
      const again = renderPage();
      fireEvent.click(headerSendButton());
      const second = deferred();
      if (stage === "registration") mockCreateClient.mockImplementationOnce(() => second.promise);
      else mockRefreshForSave.mockImplementationOnce(() => second.promise);
      await pressSubmit();

      await settle(() => reuse.resolve(reusedClientAnswer()));
      await waitFor(() => expect(mockEnqueue).toHaveBeenCalledTimes(1));
      expect(draft()).toMatchObject({ clientId: 73, registeredClientId: null });

      /** The second press finds the phone taken too. */
      const answerSecondPress = async () => {
        if (stage === "registration") {
          await settle(() => second.reject(httpError(409, DUPLICATE_PHONE)));
        } else {
          mockCreateClient.mockRejectedValueOnce(httpError(409, DUPLICATE_PHONE));
          await settle(() => second.resolve(calendarFresh));
        }
      };
      return { page: again, answerSecondPress };
    }

    describe.each(["registration", "calendar check"] as const)("after a reused customer, with the second press in its %s", (stage) => {
      it("asks the duplicate phone question again", async () => {
        const { answerSecondPress } = await pressAgainAfterReuse(stage);

        await answerSecondPress();

        expect(await screen.findByRole("dialog")).toHaveTextContent(DUPLICATE_QUESTION);
        expect(mockToast.mock.calls).toEqual([[{ description: STARTED }]]);
      });
    });
  });

  // Another tab selects a branch; this tab learns it when it is focused again.
  describe("when the branch changes while the contract form is in use", () => {
    async function changeBranch() {
      await act(async () => {
        mockBranchId = "branch-2";
        window.dispatchEvent(new Event("focus"));
      });
    }

    function forgetBranch() {
      mockBranchId = "branch-1";
      useFormStore.setState({ draftBranchId: null });
    }
    beforeEach(forgetBranch);
    afterEach(forgetBranch);

    function expectNewDraftOnFirstStep() {
      expect(currentStep()).toBe(0);
      expect(draft()).toMatchObject({ clientId: null, name: "", phone: "", employeeName: "", area: "" });
      expect(screen.queryByText("고객 정보와 다른 내용이 있어요")).not.toBeInTheDocument();
      expect(screen.queryByText(/고객으로 계약을 진행할까요|고객을 삭제할까요/)).not.toBeInTheDocument();
    }

    const openQuestions = [
      {
        question: "the client difference question",
        open: async () => {
          openDraftFor(CLIENT_A);
          act(() => draft().setAddress("인천시 서구"));
          await pressSubmit();
        },
        registered: 0,
      },
      {
        question: "the duplicate phone question",
        open: async () => {
          openNewClientDraft();
          mockCreateClient.mockRejectedValueOnce(httpError(409, DUPLICATE_PHONE));
          await pressSubmit();
        },
        registered: 1,
      },
      {
        question: "the question about deleting the registered client",
        open: async () => {
          openNewClientDraft();
          mockIssuerPhoneError = new Error("issuer");
          await pressSubmit();
        },
        registered: 1,
      },
    ];

    it.each(openQuestions)("returns the page to a usable first step with $question open", async ({ open, registered }) => {
      renderPage();
      await open();
      expect(await screen.findByRole("dialog")).toBeInTheDocument();

      await changeBranch();

      expectNewDraftOnFirstStep();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(mockCreateClient).toHaveBeenCalledTimes(registered);
      expect(mockUpdateClient).not.toHaveBeenCalled();
      expect(mockDeleteClient).not.toHaveBeenCalled();
      expect(mockEnqueue).not.toHaveBeenCalled();
      expect(mockToast).not.toHaveBeenCalled();
      selectClient(CLIENT_B);
      expect(draft().name).toBe(CLIENT_B.name);
    });

    it("returns the page to the first step when nothing is running", async () => {
      renderPage();
      openDraftFor(CLIENT_A);
      await goToStep(3);

      await changeBranch();

      expectNewDraftOnFirstStep();
    });

    const pendingRequests = [
      {
        request: "the calendar check",
        start: async () => {
          openDraftFor(CLIENT_A);
          const check = deferred();
          mockRefreshForSave.mockImplementationOnce(() => check.promise);
          await pressSubmit();
          return () => check.resolve(calendarFresh);
        },
        sent: 0,
        toasts: DROPPED_TOASTS,
      },
      {
        request: "the client registration",
        start: async () => {
          const registration = await submitPendingRegistration();
          return () => registration.resolve({ id: 999 });
        },
        // The old contract goes out as it would have without the change.
        sent: 1,
        toasts: [[{ description: STARTED }]],
      },
      {
        request: "the contract request",
        start: async () => {
          openDraftFor(CLIENT_A);
          const enqueue = await submitPendingEnqueue();
          return () => enqueue.resolve(accepted);
        },
        sent: 1,
        toasts: [[{ description: STARTED }]],
      },
    ];

    it.each(pendingRequests)("returns the page to a new draft while $request is pending", async ({ start, sent, toasts }) => {
      renderPage();
      const answer = await start();

      await changeBranch();

      expectNewDraftOnFirstStep();
      const snapshot = draft();
      await settle(answer);
      expectDraftUntouched(snapshot, 0);
      expect(mockEnqueue).toHaveBeenCalledTimes(sent);
      expect(mockToast.mock.calls).toEqual(toasts);
    });

    // The draft token, not the name and phone, tells the old run that this is another draft.
    it.each([
      {
        request: "the calendar check",
        start: async () => {
          openNewClientDraft();
          const check = deferred();
          mockRefreshForSave.mockImplementationOnce(() => check.promise);
          await pressSubmit();
          return () => check.resolve(calendarFresh);
        },
        sent: 0,
      },
      {
        request: "the client registration",
        start: async () => {
          const registration = await submitPendingRegistration();
          return () => registration.resolve({ id: 999 });
        },
        sent: 1,
      },
    ])("does not take the same customer typed again for its own after $request", async ({ start, sent }) => {
      renderPage();
      const answer = await start();
      await changeBranch();
      openNewClientDraft();
      const snapshot = draft();

      await settle(answer);

      expect(draft()).toEqual(snapshot);
      expect(currentStep()).toBe(0);
      expect(mockEnqueue).toHaveBeenCalledTimes(sent);
    });

    async function openClientDialog() {
      const onClose = jest.fn();
      render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}>
          <MaternityContractDialog data-component="client-dialog" open client={CLIENT_A} onClose={onClose} />
        </QueryClientProvider>,
      );
      act(() => draft().setPaymentDate("2026-09-07"));
      return onClose;
    }
    // The dialog's own close button, not that of a question on top of it.
    const closeButton = () => document.querySelector<HTMLButtonElement>('[data-component="client-dialog_close"]')!;

    it.each([
      {
        moment: "the client difference question is open",
        start: async () => {
          act(() => draft().setAddress("인천시 서구"));
          await pressSubmit();
          expect(screen.getByText("고객 정보와 다른 내용이 있어요")).toBeInTheDocument();
          return () => undefined;
        },
        sent: 0,
      },
      {
        moment: "the calendar check is pending",
        start: async () => {
          const check = deferred();
          mockRefreshForSave.mockImplementationOnce(() => check.promise);
          await pressSubmit();
          return () => check.resolve(calendarFresh);
        },
        sent: 0,
      },
      {
        moment: "the contract request is pending",
        start: async () => {
          const enqueue = await submitPendingEnqueue();
          return () => enqueue.resolve(accepted);
        },
        sent: 1,
      },
    ])("leaves the client contract dialog closable on its first step when $moment", async ({ start, sent }) => {
      const onClose = await openClientDialog();
      const answer = await start();
      expect(closeButton()).toBeDisabled();

      await changeBranch();

      expectNewDraftOnFirstStep();
      expect(closeButton()).toBeEnabled();
      await settle(answer);
      expect(currentStep()).toBe(0);
      expect(closeButton()).toBeEnabled();
      expect(mockEnqueue).toHaveBeenCalledTimes(sent);
      expect(onClose).not.toHaveBeenCalled();
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("keeps the dialog marked as running for a new submission when the old one ends", async () => {
      await openClientDialog();
      const enqueue = await submitPendingEnqueue();
      await changeBranch();
      selectClient(CLIENT_B);
      act(() => draft().setArea("Namdonggu"));
      mockRefreshForSave.mockImplementationOnce(() => deferred().promise);
      await pressSubmit();
      expect(closeButton()).toBeDisabled();

      await settle(() => enqueue.resolve(accepted));

      expect(closeButton()).toBeDisabled();
    });

    it.each([null, "branch-1"])("leaves its host's step alone when it opens in the draft of branch %s", async (draftBranchId) => {
      useFormStore.setState({ draftBranchId });
      const host = { onSubmissionStateChange: jest.fn(), onActiveStepChange: jest.fn() } satisfies ContractCreationFormProps;

      render(
        <QueryClientProvider client={new QueryClient()}>
          <ContractCreationForm {...host} />
        </QueryClientProvider>,
      );
      await act(async () => {});

      expect(host.onSubmissionStateChange).not.toHaveBeenCalled();
      expect(host.onActiveStepChange).not.toHaveBeenCalled();
    });

    async function submitFromBareForm(wrapper?: typeof StrictMode) {
      const host = { onSubmissionStateChange: jest.fn() } satisfies ContractCreationFormProps;
      const view = render(
        <QueryClientProvider client={new QueryClient()}>
          <ContractCreationForm {...host} />
        </QueryClientProvider>,
        { wrapper },
      );
      selectClient(CLIENT_A);
      act(() => draft().setArea("Namdonggu"));
      const enqueue = await submitPendingEnqueue();
      host.onSubmissionStateChange.mockClear();
      return { view, host, answer: () => settle(() => enqueue.resolve(accepted)) };
    }

    it("tells its host that a submission ended in StrictMode, which runs its effects twice", async () => {
      const { host, answer } = await submitFromBareForm(StrictMode);

      await answer();

      expect(host.onSubmissionStateChange).toHaveBeenLastCalledWith(false);
    });

    it("still tells its host that a submission ended after it goes away for another reason", async () => {
      const { view, host, answer } = await submitFromBareForm();

      view.unmount();
      await answer();

      expect(host.onSubmissionStateChange).toHaveBeenLastCalledWith(false);
    });
  });
});
