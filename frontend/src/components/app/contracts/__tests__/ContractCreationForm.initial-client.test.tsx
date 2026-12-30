/**
 * Coverage for the wizard's `initialClient` mode (clients-page "산모 계약서
 * 생성" menu → MaternityContractDialog): the one-time prefill effect at
 * ContractCreationForm.tsx:669-682, the disabled client selector at :1236,
 * and that the pre-existing default (no `initialClient`) client-select path
 * is unaffected.
 *
 * Rendering-based coverage also checks queue acceptance, retry identity and
 * that no rejection offers a manual (iframe) send, rather than source-string assertions.
 */
import { StrictMode, type ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { UNSUPPORTED_YEAR_NOTICE_TEXT } from "@/components/app/holidays/CalendarLoadNotice";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import type { Client } from "@/lib/client/types";
import { createKrBusinessDayCalendar } from "@/lib/date/business-days";

let useFormStore: typeof import("@/stores/form-store").useFormStore;
let ContractCreationForm: typeof import("../ContractCreationForm").ContractCreationForm;
const pricingClock = new Date("2027-01-10T12:00:00Z");

beforeAll(async () => {
  jest.useFakeTimers({ now: pricingClock });
  try {
    ({ useFormStore } = await import("@/stores/form-store"));
    ({ ContractCreationForm } = await import("../ContractCreationForm"));
  } finally {
    jest.useRealTimers();
  }
  class ResizeObserverMock {
    observe = jest.fn();
    unobserve = jest.fn();
    disconnect = jest.fn();
  }

  global.ResizeObserver = ResizeObserverMock;
  Element.prototype.scrollIntoView = jest.fn();
});

const mockOpenDocument = jest.fn();
const mockToast = jest.fn();
jest.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mockToast }) }));
const mockDispatchHeadless = jest.fn();
const mockEnqueueDocumentCreation = jest.fn().mockResolvedValue({ jobId: "job-1", status: "queued", existing: false });
const mockGenerateDocument = jest.fn();
const mockAuthenticate = jest.fn();
const mockCreateClientMutateAsync = jest.fn().mockResolvedValue({ id: 999 });
const mockUpdateClientMutateAsync = jest.fn().mockResolvedValue({});
const mockDeleteClientMutateAsync = jest.fn().mockResolvedValue({});

let mockClients: Client[] = [];
let mockClientsLoading = false;
let mockVoucherPrices: Array<{ duration: string; fullPrice: number; grant: number; actualPrice: number }> = [];
let mockVoucherYears = [2026];
let mockVoucherYearsLoading = false;
type MockVoucherPriceQuery = {
  data?: Array<{ duration: string; fullPrice: string | number; grant: string | number; actualPrice: string | number }>;
  isLoading: boolean;
  isPending?: boolean;
  isError?: boolean;
};
const mockUseVoucherPriceInfos = jest.fn<MockVoucherPriceQuery, [type: string, year: number]>();
const mockAreaTemplates = [
  {
    id: "area-template-namdonggu",
    areaId: "Namdonggu",
    templateId: "template-namdonggu",
    templateName: "남동구 산모 계약서",
  },
  {
    id: "area-template-seogu",
    areaId: "Seogu",
    templateId: "template-seogu",
    templateName: "서구 산모 계약서",
  },
  {
    id: "area-template-incheon",
    areaId: "인천",
    templateId: "template-incheon",
    templateName: "인천 산모 계약서",
  },
];

jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }),
}));

jest.mock("@/providers/LocaleProvider", () => ({
  useLocale: () => "ko",
}));

// Read while the contract payload is built, which is where a test can make a submission fail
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

jest.mock("@/hooks/useEformsign", () => ({
  useEformsign: () => ({
    isLoaded: true,
    isLoading: false,
    error: null,
    openDocument: mockOpenDocument,
  }),
}));

jest.mock("@/services/api", () => ({
  eformsignApi: {
    enqueueDocumentCreation: (...args: unknown[]) => mockEnqueueDocumentCreation(...args),
    authenticate: (...args: unknown[]) => mockAuthenticate(...args),
    dispatchHeadless: (...args: unknown[]) => mockDispatchHeadless(...args),
    generateDocument: (...args: unknown[]) => mockGenerateDocument(...args),
    createDocRecord: jest.fn().mockResolvedValue({}),
    adoptDocument: jest.fn().mockResolvedValue({}),
  },
}));

jest.mock("@/hooks/useClients", () => ({
  useCreateClient: () => ({ mutateAsync: mockCreateClientMutateAsync, isPending: false }),
  useUpdateClient: () => ({ mutateAsync: mockUpdateClientMutateAsync, isPending: false }),
  useDeleteClient: () => ({ mutateAsync: mockDeleteClientMutateAsync, isPending: false }),
  useAllClients: () => ({ data: mockClientsLoading ? undefined : mockClients, isLoading: mockClientsLoading }),
}));

jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({ data: [], isLoading: false }),
}));

jest.mock("@/hooks", () => ({
  useVoucherPriceInfos: (type: string, year: number) => mockUseVoucherPriceInfos(type, year),
  useVoucherYears: () => ({ data: mockVoucherYears, isLoading: mockVoucherYearsLoading }),
  useAreaTemplates: () => ({ data: mockAreaTemplates, isLoading: false }),
}));

// The SSE channel is orthogonal here; a no-op source keeps the headless
// dispatch path from touching EventSource, which jsdom does not implement.
jest.mock("@/lib/sse/reconnecting-event-source", () => ({
  createReconnectingEventSource: () => ({ close: jest.fn() }),
}));

const CONTRACT_INFO_STEP_INDEX = 3;

const BASE_CLIENT: Client = {
  id: 0,
  name: "",
  birthday: null,
  dueDate: null,
  birthDate: null,
  address: null,
  phone: null,
  primaryEmployee: null,
  secondaryEmployee: null,
  type: null,
  duration: null,
  fullPrice: null,
  grant: null,
  actualPrice: null,
  startDate: null,
  endDate: null,
  careCenter: false,
  voucherClient: false,
  breastPump: false,
  serviceStatus: null,
  bookingConfirmedAt: null,
  eDocId: null,
  areaId: null,
  hasSigned: false,
  documentStatus: null,
};

function makeClient(overrides: Partial<Client>): Client {
  return { ...BASE_CLIENT, ...overrides };
}

// Full fixture for the prefill assertions: every field the plan asks for.
const clientA = makeClient({
  id: 101,
  name: "김민지",
  phone: "010-1111-2222",
  birthday: "950101",
  address: "인천시 남동구 123",
  dueDate: "2026-09-01",
  birthDate: "2026-08-20",
  type: "일반",
  duration: 15,
  fullPrice: "1000000",
  grant: "800000",
  actualPrice: "200000",
  startDate: "2026-08-05",
  endDate: "2026-08-26",
  areaId: "Namdonggu",
});

// A second, mostly-empty client for the idempotent-remount case — no
// birthDate/voucher/pricing fields, so any residue from clientA would show.
const clientB = makeClient({
  id: 202,
  name: "이서연",
  phone: "010-3333-4444",
  birthday: "970202",
  address: "인천시 서구 456",
  dueDate: "2026-10-10",
  areaId: "Seogu",
});

// Used only for the default-mode (no initialClient) regression case.
const clientC = makeClient({
  id: 303,
  name: "박지영",
  phone: "010-5555-6666",
  startDate: "2026-08-10",
});

function renderWithProviders(ui: ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

function seedValidContract(overrides: Partial<ReturnType<typeof useFormStore.getState>> = {}) {
  useFormStore.setState({
    clientId: 42,
    name: "정다라",
    phone: "010-0000-6621",
    birthday: "960414",
    dueDate: "",
    birthDate: "",
    address: "인천시 강다",
    employeeId: 7,
    employeeName: "최가나",
    employeePhone: "01000005787",
    showEmployee2: false,
    employee2Id: null,
    startDate: "2026-08-05",
    endDate: "2026-08-25",
    paymentDate: "2026-08-05",
    fullPrice: "1000000",
    grant: "800000",
    actualPrice: "200000",
    voucherType: "일반",
    voucherDuration: "15",
    area: "인천",
    ...overrides,
  });
}

describe("ContractCreationForm — initialClient mode", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockEnqueueDocumentCreation.mockReset().mockResolvedValue({ jobId: "job-1", status: "queued", existing: false });
    mockAuthenticate.mockResolvedValue({ success: true });
    mockGenerateDocument.mockResolvedValue({ document: { id: "tpl-1" }, user_data: {} });
    mockClients = [];
    mockVoucherPrices = [];
    mockUseVoucherPriceInfos.mockImplementation((type) => ({
      data: type === "A가1형" ? mockVoucherPrices : [],
      isLoading: false,
    }));
    useFormStore.getState().resetAll();
  });

  it.each([
    { duration: 18, options: ["5", "10", "15", "20", "18"] },
    { duration: 10, options: ["5", "10", "15", "20"] },
  ])("selects the stored $duration days and renders each duration once", async ({ duration, options }) => {
    mockVoucherPrices = ["5", "10", "15", "20"].map((days) => ({
      duration: days, fullPrice: 1000000, grant: 800000, actualPrice: 200000,
    }));
    const initialClient = { ...clientA, voucherClient: true, type: "A가1형", duration };
    renderWithProviders(<ContractCreationForm initialClient={initialClient} activeStep={2} onClose={jest.fn()} />);

    const select = (await screen.findByRole("option", { name: "5일" })).closest("select")!;
    expect(select).toHaveValue(String(duration));
    expect(select.selectedOptions[0]).toHaveTextContent(`${duration}일`);
    expect(Array.from(select.options, (option) => option.value).filter(Boolean)).toEqual(options);
  });

  function renderQueueForm(supersedeDocumentId?: string) {
    seedValidContract();
    const onSuccess = jest.fn();
    const onClose = jest.fn();
    renderWithProviders(<ContractCreationForm activeStep={3} onActiveStepChange={jest.fn()} onSuccess={onSuccess} onClose={onClose} supersedeDocumentId={supersedeDocumentId} />);
    return { onSuccess, onClose };
  }

  async function submitQueue(outcome: "accepted" | "retryable" = "retryable") {
    const previousCalls = mockEnqueueDocumentCreation.mock.calls.length;
    const submit = screen.getByTestId("contract-creation-submit");
    fireEvent.click(submit);
    await waitFor(() => expect(mockEnqueueDocumentCreation).toHaveBeenCalledTimes(previousCalls + 1));
    if (outcome === "accepted") {
      await waitFor(() => expect(useFormStore.getState().voucherType).toBe(""));
      expect(submit).toBeDisabled();
    } else {
      await waitFor(() => expect(submit).toBeEnabled());
    }
  }

  function expectNoDirectSend() {
    expect(mockGenerateDocument).not.toHaveBeenCalled();
    expect(mockOpenDocument).not.toHaveBeenCalled();
    expect(mockDispatchHeadless).not.toHaveBeenCalled();
  }

  it.each([
    [undefined, "전자문서 생성을 시작했어요"],
    ["old-contract", "계약서 재발행을 시작했어요"],
  ])("accepts queued creation/re-issue %s before closing", async (supersedeDocumentId, description) => {
    let accept!: (value: { jobId: string; status: string; existing: boolean }) => void;
    mockEnqueueDocumentCreation.mockImplementationOnce(() => new Promise((resolve) => { accept = resolve; }));
    const { onSuccess, onClose } = renderQueueForm(supersedeDocumentId);
    fireEvent.click(screen.getByTestId("contract-creation-submit"));
    await waitFor(() => expect(mockEnqueueDocumentCreation).toHaveBeenCalledTimes(1));
    expect(onSuccess).not.toHaveBeenCalled();
    expect(mockEnqueueDocumentCreation.mock.calls[0][0]).toEqual(expect.objectContaining({
      clientId: 42,
      ...(supersedeDocumentId ? { supersedeDocumentId } : {}),
    }));
    if (!supersedeDocumentId) {
      expect(mockEnqueueDocumentCreation.mock.calls[0][0]).not.toHaveProperty("supersedeDocumentId");
    }
    await act(async () => accept({ jobId: "job-1", status: "queued", existing: false }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith({ description });
    expectNoDirectSend();
  });

  it.each([503, 400, 409, 500, 502, 504, undefined])("retains inputs after rejection %s and never offers a manual send", async (status) => {
    mockEnqueueDocumentCreation.mockRejectedValueOnce({ isAxiosError: true, ...(status ? { response: { status, data: {} } } : {}) });
    const { onSuccess, onClose } = renderQueueForm();
    await submitQueue();
    expect(screen.getByRole("alert")).toHaveTextContent(/.+/);
    expect(screen.getByLabelText("계약 시작일")).toHaveValue("2026-08-05");
    expect(useFormStore.getState()).toEqual(expect.objectContaining({ name: "정다라", phone: "010-0000-6621", address: "인천시 강다", actualPrice: "200000" }));
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByTestId("contract-creation-manual")).not.toBeInTheDocument();
    expect(screen.queryByText("수동 입력")).not.toBeInTheDocument();
    expect(screen.queryByText("직접 작성 전에 처리중 목록에 같은 고객의 작업이 없는지 확인해 주세요.")).not.toBeInTheDocument();
    // The form stays open on the contract-info step for another attempt.
    expect(screen.getByTestId("contract-creation-submit")).toBeVisible();
    expectNoDirectSend();
  });

  it("shows the rejection as an error and keeps the form open when intake is off (503)", async () => {
    mockEnqueueDocumentCreation.mockRejectedValueOnce({ isAxiosError: true, response: { status: 503, data: {} } });
    const { onSuccess, onClose } = renderQueueForm();
    await submitQueue();
    expect(screen.getByRole("alert")).toHaveTextContent(/.+/);
    expect(screen.getByRole("alert")).not.toHaveTextContent("전송 여부를 확인하지 못했어요");
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId("contract-creation-submit")).toBeVisible();
    expect(mockEnqueueDocumentCreation).toHaveBeenCalledTimes(1);
    expectNoDirectSend();
  });

  it.each([
    ["network error with unchanged input", new Error("Network Error"), false],
    ["504 with changed input", { isAxiosError: true, response: { status: 504, data: {} } }, true],
  ])("keeps the uncertain-send copy after %s then 503", async (_scenario, uncertainError, changeInput) => {
    mockEnqueueDocumentCreation.mockRejectedValueOnce(uncertainError)
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 503, data: {} } });
    const { onSuccess, onClose } = renderQueueForm();
    const uncertainCopy = "전송 여부를 확인하지 못했어요. 처리중 목록에서 이 고객의 작업을 확인해 주세요.";
    await submitQueue();
    expect(screen.getByRole("alert")).toHaveTextContent(uncertainCopy);
    expect(screen.queryByTestId("contract-creation-manual")).not.toBeInTheDocument();
    if (changeInput) {
      fireEvent.change(screen.getByLabelText("계약 시작일"), { target: { value: "2026-08-06" } });
    }
    await submitQueue();
    expect(screen.getByRole("alert")).toHaveTextContent(uncertainCopy);
    expect(screen.queryByTestId("contract-creation-manual")).not.toBeInTheDocument();
    const firstKey = mockEnqueueDocumentCreation.mock.calls[0][0].requestKey;
    const secondKey = mockEnqueueDocumentCreation.mock.calls[1][0].requestKey;
    if (changeInput) expect(secondKey).not.toBe(firstKey);
    else expect(secondKey).toBe(firstKey);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expectNoDirectSend();
  });

  it("reuses a rejected request key only while submission content is unchanged", async () => {
    mockEnqueueDocumentCreation.mockRejectedValue(new Error("Network Error"));
    renderQueueForm();
    await submitQueue();
    await submitQueue();
    const first = mockEnqueueDocumentCreation.mock.calls[0][0].requestKey;
    expect(mockEnqueueDocumentCreation.mock.calls[1][0].requestKey).toBe(first);
    fireEvent.change(screen.getByLabelText("계약 시작일"), { target: { value: "2026-08-06" } });
    await submitQueue();
    expect(mockEnqueueDocumentCreation.mock.calls[2][0].requestKey).not.toBe(first);
    expectNoDirectSend();
  });

  it("never retries a fresh-key collision or treats dropped request data as accepted", async () => {
    mockEnqueueDocumentCreation.mockResolvedValue({ jobId: "other-job", status: "queued", existing: true });
    const { onSuccess } = renderQueueForm();
    await submitQueue();
    const message = "이 고객의 전자문서 작업이 이미 진행 중이에요. 처리중 목록에서 확인해 주세요.";
    expect(screen.getByText(message)).toBeVisible();
    await submitQueue();
    expect(screen.getByText(message)).toBeVisible();
    expect(mockEnqueueDocumentCreation.mock.calls[1][0].requestKey).not.toBe(mockEnqueueDocumentCreation.mock.calls[0][0].requestKey);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(screen.queryByTestId("contract-creation-manual")).not.toBeInTheDocument();
    expectNoDirectSend();
  });

  it.each(["failed", "requires_attention"])("shows a fresh-key %s job as failed and resubmits edited data with a fresh key", async status => {
    mockEnqueueDocumentCreation.mockResolvedValueOnce({ jobId: "stopped-job", status, existing: true })
      .mockResolvedValueOnce({ jobId: "replacement-job", status: "queued", existing: false });
    const { onSuccess } = renderQueueForm();
    await submitQueue();
    expect(screen.getByText("전자문서 작업을 완료하지 못했어요. 처리중 목록에서 확인해 주세요.")).toBeVisible();
    expect(screen.queryByText(/이미 진행 중/)).not.toBeInTheDocument();
    expect(onSuccess).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("계약 시작일"), { target: { value: "2026-08-06" } });
    await submitQueue("accepted");
    const [first, replacement] = mockEnqueueDocumentCreation.mock.calls.map(call => call[0]);
    expect(replacement.requestKey).not.toBe(first.requestKey);
    expect(replacement.contractData.startDate).toBe("2026-08-06");
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expectNoDirectSend();
  });

  it("clears the request key after confirmed acceptance", async () => {
    const { onSuccess } = renderQueueForm();
    await submitQueue("accepted");
    act(() => seedValidContract());
    await submitQueue("accepted");
    expect(onSuccess).toHaveBeenCalledTimes(2);
    expect(mockEnqueueDocumentCreation.mock.calls[1][0].contractData)
      .toEqual(mockEnqueueDocumentCreation.mock.calls[0][0].contractData);
    expect(mockEnqueueDocumentCreation.mock.calls[1][0].requestKey).not.toBe(mockEnqueueDocumentCreation.mock.calls[0][0].requestKey);
  });

  it.each(["failed", "requires_attention", "queued", "completed"])("handles same-key existing retry with status %s", async (status) => {
    mockEnqueueDocumentCreation.mockRejectedValueOnce(new Error("Network Error"))
      .mockResolvedValueOnce({ jobId: "job-1", status, existing: true });
    const { onSuccess } = renderQueueForm();
    await submitQueue();
    const wasRejected = status === "failed" || status === "requires_attention";
    await submitQueue(wasRejected ? "retryable" : "accepted");
    expect(mockEnqueueDocumentCreation.mock.calls[1][0].requestKey).toBe(mockEnqueueDocumentCreation.mock.calls[0][0].requestKey);
    if (wasRejected) {
      expect(screen.getByText("전자문서 작업을 완료하지 못했어요. 처리중 목록에서 확인해 주세요.")).toBeVisible();
      expect(onSuccess).not.toHaveBeenCalled();
    } else {
      expect(onSuccess).toHaveBeenCalledTimes(1);
    }
    expectNoDirectSend();
  });

  it("prefills step-1 fields and area in the store, leaving paymentDate empty despite startDate", () => {
    renderWithProviders(<ContractCreationForm initialClient={clientA} />);

    const state = useFormStore.getState();
    expect(state.name).toBe(clientA.name);
    expect(state.phone).toBe(clientA.phone);
    expect(state.birthday).toBe("1995-01-01");
    expect(state.address).toBe(clientA.address);
    expect(state.dueDate).toBe(clientA.dueDate);
    expect(state.birthDate).toBe(clientA.birthDate);
    expect(state.area).toBe(clientA.areaId);

    // Rest of the fixture also lands in the store via the normal
    // handleClientSelect path the effect delegates to.
    expect(state.voucherType).toBe(clientA.type);
    expect(state.voucherDuration).toBe(String(clientA.duration));
    expect(state.fullPrice).toBe(clientA.fullPrice);
    expect(state.grant).toBe(clientA.grant);
    expect(state.actualPrice).toBe(clientA.actualPrice);
    expect(state.startDate).toBe(clientA.startDate);
    // endDate is then recomputed by the separate business-day auto-calc
    // effect (unrelated to initialClient), so we only assert it's populated
    // rather than pin its exact value to the fixture's raw endDate.
    expect(state.endDate).not.toBe("");

    // The one behavior this feature must guarantee even though startDate is set.
    expect(state.paymentDate).toBe("");

    // Spot-check the rendered DOM reflects the same values.
    expect(screen.getByRole("combobox", { name: "산모님 성함" })).toHaveTextContent(clientA.name);
    expect(screen.getByLabelText("출산일")).toHaveValue("2026-08-20");
  });

  it("disables the client selector trigger when initialClient is provided", () => {
    renderWithProviders(<ContractCreationForm initialClient={clientA} />);

    const trigger = screen.getByRole("combobox", { name: "산모님 성함" });
    expect(trigger).toBeDisabled();
  });

  it("loads a saved date and enqueues the edited date even after an older client result arrives", async () => {
    seedValidContract({ paymentDate: "" });
    const queryClient = new QueryClient();
    const form = () => (
      <QueryClientProvider client={queryClient}>
        <ContractCreationForm activeStep={3} onActiveStepChange={jest.fn()} />
      </QueryClientProvider>
    );
    const { rerender } = render(form());
    const payment = screen.getByLabelText("본인부담금 결제일");
    expect(payment).toHaveValue("");
    mockClients = [{ ...clientA, id: 42, copaymentReceivedDate: "2026-11-20" }];
    rerender(form());
    expect(payment).toHaveValue("2026-11-20");

    fireEvent.change(payment, { target: { value: "2026-11-21" } });
    mockClients = [{ ...mockClients[0], copaymentReceivedDate: "2026-11-19" }];
    rerender(form());
    expect(payment).toHaveValue("2026-11-21");
    // The draft's client is in the list with other values, so staff are asked before anything is sent.
    const submit = screen.getByTestId("contract-creation-submit");
    fireEvent.click(submit);
    fireEvent.click(await screen.findByRole("button", { name: "계약서에만 반영" }));
    await waitFor(() => expect(mockEnqueueDocumentCreation).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(useFormStore.getState().voucherType).toBe(""));
    expect(submit).toBeDisabled();
    expect(mockEnqueueDocumentCreation).toHaveBeenCalledWith(expect.objectContaining({
      clientId: 42,
      contractData: expect.objectContaining({
        copaymentReceivedDate: "2026-11-21", paymentYear: "26", paymentMonth: "11", paymentDay: "21",
      }),
    }));
  });

  it("uses an explicit historical date and clears the prior client's date on switch and cancel", () => {
    const queryClient = new QueryClient();
    const onClose = jest.fn();
    const form = (client: Client, historical?: string) => (
      <QueryClientProvider client={queryClient}>
        <ContractCreationForm initialClient={client} initialPaymentDate={historical} onClose={onClose} />
      </QueryClientProvider>
    );
    const saved = { ...clientA, copaymentReceivedDate: "2026-11-20" };
    const { rerender } = render(form(saved, "2026-11-21"));
    expect(useFormStore.getState().paymentDate).toBe("2026-11-21");
    rerender(form(clientB));
    expect(useFormStore.getState().paymentDate).toBe("");
    rerender(form(saved));
    expect(useFormStore.getState().paymentDate).toBe("2026-11-20");
    fireEvent.click(screen.getByRole("button", { name: "취소" }));
    expect(useFormStore.getState().paymentDate).toBe("");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockEnqueueDocumentCreation).not.toHaveBeenCalled();
    expect(mockUpdateClientMutateAsync).not.toHaveBeenCalled();
  });

  it("still auto-sets paymentDate to the selected client's startDate without initialClient (contracts-page regression guard)", () => {
    mockClients = [clientC];
    renderWithProviders(<ContractCreationForm />);

    const trigger = screen.getByRole("combobox", { name: "산모님 성함" });
    expect(trigger).not.toBeDisabled();

    fireEvent.click(trigger);
    fireEvent.change(screen.getByPlaceholderText("새로 입력 또는 기존 고객 선택"), {
      target: { value: clientC.name },
    });
    // The client's name now also matches in the trigger button itself (the
    // inline manual-value mirrors the typed query), so scope to the option row.
    fireEvent.click(screen.getByText(clientC.name, { selector: "span.font-medium" }));

    expect(useFormStore.getState().paymentDate).toBe(clientC.startDate);
  });

  it("clears or loads the payment date on client switches and preserves an edit on reselection", () => {
    // Same-name options allow direct switches without clearing the selection to search.
    const name = "테스트 고객";
    const savedA = makeClient({
      id: 101, name, phone: "010-1111-2222", copaymentReceivedDate: "2026-11-20",
    });
    const noDate = makeClient({
      id: 303, name, phone: "010-5555-6666", copaymentReceivedDate: null, startDate: null,
    });
    const savedB = makeClient({
      id: 202, name, phone: "010-3333-4444", copaymentReceivedDate: "2026-11-21",
    });
    mockClients = [savedA, noDate, savedB];

    const queryClient = new QueryClient();
    const form = (activeStep: number) => (
      <QueryClientProvider client={queryClient}>
        <ContractCreationForm activeStep={activeStep} />
      </QueryClientProvider>
    );
    const { rerender } = render(form(0));

    function openSelector() {
      fireEvent.click(screen.getByRole("combobox", { name: "산모님 성함" }));
    }

    function selectClient(client: Client) {
      fireEvent.click(screen.getByRole("option", { name: `${client.name} ${client.phone}` }));
      expect(useFormStore.getState().clientId).toBe(client.id);
      rerender(form(CONTRACT_INFO_STEP_INDEX));
      return screen.getByLabelText("본인부담금 결제일");
    }

    openSelector();
    fireEvent.change(screen.getByRole("combobox", { name: "산모님 성함 검색" }), {
      target: { value: name },
    });
    expect(selectClient(savedA)).toHaveValue("2026-11-20");

    rerender(form(0));
    openSelector();
    expect(selectClient(noDate)).toHaveValue("");
    rerender(form(0));
    openSelector();
    const payment = selectClient(savedB);
    expect(payment).toHaveValue("2026-11-21");

    fireEvent.change(payment, { target: { value: "2026-11-22" } });
    rerender(form(0));
    openSelector();
    expect(selectClient(savedB)).toHaveValue("2026-11-22");
  });

  // A development server runs the opening effects twice, the second time with the values of the first render.
  it.each([
    ["an empty draft", {}],
    ["an unfinished draft that starts the same day", { startDate: "2026-08-05", voucherDuration: "10" }],
  ])("keeps the stored end date of the client the form was opened from under StrictMode over %s", (_draft, left) => {
    const stored = { ...clientA, endDate: "2026-09-04" };
    useFormStore.setState(left);

    render(
      <QueryClientProvider client={new QueryClient()}>
        <ContractCreationForm initialClient={stored} activeStep={CONTRACT_INFO_STEP_INDEX} />
      </QueryClientProvider>,
      { wrapper: StrictMode },
    );

    expect(screen.getByLabelText("계약 종료일")).toHaveValue("2026-09-04");
    expect(useFormStore.getState().endDate).toBe("2026-09-04");
  });

  it("re-applies cleanly for a different initialClient after unmount+remount, with no residue from the previous client", () => {
    const { unmount } = renderWithProviders(<ContractCreationForm initialClient={clientA} />);
    expect(useFormStore.getState().birthDate).toBe(clientA.birthDate);
    expect(useFormStore.getState().area).toBe(clientA.areaId);
    unmount();

    renderWithProviders(<ContractCreationForm initialClient={clientB} />);

    const state = useFormStore.getState();
    expect(state.name).toBe(clientB.name);
    expect(state.area).toBe(clientB.areaId);
    // clientB has no birthDate — a leftover from clientA would fail this.
    expect(state.birthDate).toBe("");
    expect(state.voucherType).toBe("");
    expect(state.fullPrice).toBe("");
    expect(state.paymentDate).toBe("");
  });

  it("carries a typed YYYYMMDD 출산일 through to the update-client mutation as an ISO birthDate", async () => {
    seedValidContract({ birthDate: "" });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const onActiveStepChange = jest.fn();
    function Wrapper({ activeStep }: { activeStep: number }) {
      return (
        <QueryClientProvider client={queryClient}>
          <ContractCreationForm activeStep={activeStep} onActiveStepChange={onActiveStepChange} />
        </QueryClientProvider>
      );
    }

    const { rerender } = render(<Wrapper activeStep={0} />);

    // 출산일 (delivery date) is typed as digits and shown as YYYY-MM-DD.
    fireEvent.change(screen.getByLabelText("출산일"), { target: { value: "20260805" } });
    expect(screen.getByLabelText("출산일")).toHaveValue("2026-08-05");

    // Same component instance (same key/position) — local birthDateInput
    // state survives the step jump, exactly like the wizard's own stepper.
    rerender(<Wrapper activeStep={CONTRACT_INFO_STEP_INDEX} />);

    mockDispatchHeadless.mockResolvedValue({ ok: true });
    fireEvent.click(screen.getByTestId("contract-creation-submit"));

    await waitFor(() => expect(mockUpdateClientMutateAsync).toHaveBeenCalled());
    expect(mockUpdateClientMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 42,
        dto: expect.objectContaining({ birthDate: "2026-08-05" }),
      }),
    );
  });

  it("sends null when an existing client's 출산일 is explicitly cleared", async () => {
    seedValidContract({ birthDate: "2026-08-05" });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <ContractCreationForm activeStep={0} onActiveStepChange={jest.fn()} />
      </QueryClientProvider>,
    );

    fireEvent.change(screen.getByLabelText("출산일"), { target: { value: "" } });
    rerender(
      <QueryClientProvider client={queryClient}>
        <ContractCreationForm activeStep={CONTRACT_INFO_STEP_INDEX} onActiveStepChange={jest.fn()} />
      </QueryClientProvider>,
    );
    mockDispatchHeadless.mockResolvedValue({ ok: true });
    fireEvent.click(screen.getByTestId("contract-creation-submit"));

    await waitFor(() => expect(mockUpdateClientMutateAsync).toHaveBeenCalled());
    expect(mockUpdateClientMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ dto: expect.objectContaining({ birthDate: null }) }),
    );
  });

  it("signals onSubmissionStateChange(true) then (false) around a contract-creation run", async () => {
    seedValidContract();
    mockDispatchHeadless.mockResolvedValue({ ok: true });
    const onSubmissionStateChange = jest.fn();

    renderWithProviders(
      <ContractCreationForm
        activeStep={CONTRACT_INFO_STEP_INDEX}
        onActiveStepChange={jest.fn()}
        onSubmissionStateChange={onSubmissionStateChange}
      />,
    );

    fireEvent.click(screen.getByTestId("contract-creation-submit"));

    expect(onSubmissionStateChange).toHaveBeenCalledWith(true);
    await waitFor(() => expect(onSubmissionStateChange).toHaveBeenLastCalledWith(false));
    expect(onSubmissionStateChange.mock.calls[0]).toEqual([true]);
  });

  it("says that nothing was sent when another initialClient replaces the draft during the calendar check", async () => {
    let answer!: () => void;
    const calendar = useBusinessDayCalendar();
    const pendingCheck = {
      ...calendar,
      refreshForSave: () => new Promise<Awaited<ReturnType<typeof calendar.refreshForSave>>>((resolve) => {
        answer = () => resolve({ ok: true, calendar: calendar.calendar, changed: false });
      }),
    };
    jest.mocked(useBusinessDayCalendar).mockImplementation(() => pendingCheck);
    try {
      const queryClient = new QueryClient();
      const form = (initialClient: Client) => (
        <QueryClientProvider client={queryClient}>
          <ContractCreationForm initialClient={initialClient} activeStep={3} />
        </QueryClientProvider>
      );
      const view = render(form(clientA));
      act(() => useFormStore.setState({ employeeId: 7, employeeName: "최가나", employeePhone: "01000005787" }));
      fireEvent.change(document.getElementById("contract-creation-payment-date")!, { target: { value: "2026-08-05" } });
      await act(async () => {
        fireEvent.click(screen.getByTestId("contract-creation-submit"));
      });

      view.rerender(form(clientB));
      await act(async () => answer());

      expect(mockEnqueueDocumentCreation).not.toHaveBeenCalled();
      expect(mockToast.mock.calls).toEqual([
        [{ variant: "destructive", description: "계약서 생성 중 오류가 발생했어요." }],
      ]);
    } finally {
      jest.mocked(useBusinessDayCalendar).mockImplementation(() => calendar);
    }
  });

  it("signals onSubmissionStateChange(false) even when enqueue rejects", async () => {
    seedValidContract();
    mockEnqueueDocumentCreation.mockRejectedValue(new Error("Network Error"));
    const onSubmissionStateChange = jest.fn();

    renderWithProviders(
      <ContractCreationForm
        activeStep={CONTRACT_INFO_STEP_INDEX}
        onActiveStepChange={jest.fn()}
        onSubmissionStateChange={onSubmissionStateChange}
      />,
    );

    fireEvent.click(screen.getByTestId("contract-creation-submit"));

    expect(onSubmissionStateChange).toHaveBeenCalledWith(true);
    await waitFor(() => expect(onSubmissionStateChange).toHaveBeenLastCalledWith(false));
  });
});

describe("ContractCreationForm voucher year", () => {
  const previousAmounts = { fullPrice: "1000000", grant: "800000", actualPrice: "200000" };
  const nextAmounts = { fullPrice: "1,200,000", grant: "900,000", actualPrice: "300,000" };
  const previousRowAmounts = { fullPrice: "1,000,000", grant: "800,000", actualPrice: "200,000" };
  const pickedYearAmounts = { fullPrice: "950000", grant: "760000", actualPrice: "190000" };
  const emptyAmounts = { fullPrice: "", grant: "", actualPrice: "" };
  const spanningClient = makeClient({
    ...clientA,
    type: "A가1형",
    startDate: "2026-12-14",
    endDate: "2027-01-05",
  });
  let nextYearPrices: MockVoucherPriceQuery;
  let currentYearPrices: MockVoucherPriceQuery;

  beforeEach(() => {
    jest.useFakeTimers({ now: pricingClock });
    mockClients = [spanningClient];
    mockVoucherYears = [2027, 2026, 2025];
    mockUseVoucherPriceInfos.mockClear();
    mockEnqueueDocumentCreation.mockClear();
    nextYearPrices = { data: [{ duration: "15", ...nextAmounts }], isLoading: false };
    currentYearPrices = { data: [{ duration: "15", ...previousRowAmounts }], isLoading: false };
    mockUseVoucherPriceInfos.mockImplementation((type, year) => {
      if (type !== "A가1형") return { data: [], isLoading: false };
      if (year === 2027) return nextYearPrices;
      if (year === 2026) return currentYearPrices;
      return { data: [{ duration: "15", ...pickedYearAmounts }], isLoading: false };
    });
    useFormStore.getState().resetAll();
  });

  afterEach(() => {
    jest.useRealTimers();
    mockClients = [];
    mockVoucherYears = [2026];
    mockVoucherYearsLoading = false;
    mockClientsLoading = false;
  });

  it("requests 2026 rows for a client who started 2026-12-14 and keeps the saved prices", () => {
    const client = { ...spanningClient, fullPrice: "999000", grant: "799000", actualPrice: "200000" };
    mockClients = [client];
    renderWithProviders(<ContractCreationForm />);
    expect(useFormStore.getState().voucherYear).toBe(2027);

    fireEvent.click(screen.getByRole("combobox", { name: "산모님 성함" }));
    fireEvent.change(screen.getByPlaceholderText("새로 입력 또는 기존 고객 선택"), {
      target: { value: client.name },
    });
    fireEvent.click(screen.getByText(client.name, { selector: "span.font-medium" }));

    expect(mockUseVoucherPriceInfos).toHaveBeenLastCalledWith("A가1형", 2026);
    expect(useFormStore.getState()).toMatchObject({
      voucherYear: 2026,
      fullPrice: client.fullPrice,
      grant: client.grant,
      actualPrice: client.actualPrice,
    });
  });

  function renderPricingForm(step = 3) {
    seedValidContract({
      voucherType: "A가1형",
      voucherYear: 2026,
      startDate: "2026-12-28",
      endDate: "2027-01-18",
      paymentDate: "2026-12-28",
      ...previousAmounts,
    });
    const queryClient = new QueryClient();
    const form = (activeStep: number) => (
      <QueryClientProvider client={queryClient}>
        <ContractCreationForm activeStep={activeStep} />
      </QueryClientProvider>
    );
    const result = render(form(step));
    expect(useFormStore.getState().voucherYear).toBe(2026);
    return (activeStep: number) => result.rerender(form(activeStep));
  }

  function editStartDate(date: string) {
    fireEvent.change(screen.getByLabelText("계약 시작일"), { target: { value: date } });
  }

  function amountInputs() {
    const fields = document.querySelector('[data-component="desktop_contracts_creation_price-fields"]');
    if (!fields) throw new Error("Missing voucher price fields");
    return Array.from(fields.querySelectorAll("input"));
  }

  it("opens the next desktop contract without the accepted contract's hand-edited voucher amounts", async () => {
    seedValidContract({ voucherType: "A가1형", ...previousAmounts });
    mockEnqueueDocumentCreation.mockResolvedValueOnce({ jobId: "job-next", status: "queued", existing: false });
    const onClose = jest.fn();
    const queryClient = new QueryClient();
    const form = (activeStep: number) => (
      <QueryClientProvider client={queryClient}>
        <ContractCreationForm activeStep={activeStep} onClose={onClose} />
      </QueryClientProvider>
    );
    const sentView = render(form(2));
    fireEvent.change(amountInputs()[0], { target: { value: "999000" } });
    sentView.rerender(form(3));
    fireEvent.click(screen.getByTestId("contract-creation-submit"));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mockEnqueueDocumentCreation).toHaveBeenCalledWith(expect.objectContaining({
      contractData: expect.objectContaining({ ...previousAmounts, fullPrice: "999000" }),
    }));
    sentView.unmount();

    // The previous customer may be absent from the available choices when the form reopens.
    mockClients = [];
    const nextView = render(form(0));
    fireEvent.click(screen.getByRole("combobox", { name: "산모님 성함" }));
    fireEvent.change(screen.getByPlaceholderText("새로 입력 또는 기존 고객 선택"), {
      target: { value: "새로운 고객" },
    });
    expect(useFormStore.getState().name).toBe("새로운 고객");
    nextView.rerender(form(3));
    editStartDate("2027-01-04");

    expect(useFormStore.getState()).toMatchObject({
      voucherYear: 2027, voucherType: "", voucherDuration: "", ...emptyAmounts,
    });
    const submit = screen.getByTestId("contract-creation-submit");
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(mockEnqueueDocumentCreation).toHaveBeenCalledTimes(1);
  });

  it("keeps the voucher selection and hand-edited amounts after desktop intake rejects the submission", async () => {
    mockEnqueueDocumentCreation.mockRejectedValueOnce({ isAxiosError: true, response: { status: 503, data: {} } });
    const showStep = renderPricingForm(2);
    fireEvent.change(amountInputs()[0], { target: { value: "999000" } });
    showStep(3);

    fireEvent.click(screen.getByTestId("contract-creation-submit"));

    expect(await screen.findByRole("alert")).toBeVisible();
    expect(mockEnqueueDocumentCreation).toHaveBeenCalledTimes(1);
    expect(useFormStore.getState()).toMatchObject({
      voucherType: "A가1형", voucherDuration: "15", ...previousAmounts, fullPrice: "999000",
    });
  });

  function renderVoucherForm(step: number) {
    const queryClient = new QueryClient();
    const form = (activeStep: number) => (
      <QueryClientProvider client={queryClient}>
        <ContractCreationForm activeStep={activeStep} />
      </QueryClientProvider>
    );
    const { rerender } = render(form(step));
    return (activeStep: number) => rerender(form(activeStep));
  }

  function chooseOption(label: string, value: string) {
    const select = screen.getByRole("option", { name: label }).closest("select");
    if (!select) throw new Error(`Missing select for ${label}`);
    fireEvent.change(select, { target: { value } });
  }

  function chooseVoucherTypeAndDuration() {
    chooseOption("A가-1형", "A가1형");
    chooseOption("15일", "15");
  }

  function selectClient(client: Client) {
    fireEvent.click(screen.getByRole("combobox", { name: "산모님 성함" }));
    if (useFormStore.getState().clientId === null) {
      fireEvent.change(screen.getByPlaceholderText("새로 입력 또는 기존 고객 선택"), {
        target: { value: client.name },
      });
    }
    fireEvent.click(screen.getByRole("option", { name: (name) => name.startsWith(`${client.name} ${client.phone}`) }));
    expect(useFormStore.getState().clientId).toBe(client.id);
  }

  it("keeps the year picked by staff after a start date edit", () => {
    const showStep = renderPricingForm(2);
    const yearSelect = screen.getByRole("option", { name: "2025년" }).closest("select")!;
    fireEvent.change(yearSelect, { target: { value: "2025" } });
    showStep(3);
    editStartDate("2027-01-04");
    expect(useFormStore.getState().voucherYear).toBe(2025);
  });

  it("re-prices amounts that match the previous table when the start date changes years", () => {
    renderPricingForm();
    editStartDate("2027-01-04");
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2027, ...nextAmounts });
  });

  it("preserves amounts entered by staff when the start date changes years", () => {
    const showStep = renderPricingForm(2);
    fireEvent.change(screen.getByDisplayValue("1,000,000"), { target: { value: "999000" } });
    showStep(3);
    editStartDate("2027-01-04");
    expect(useFormStore.getState()).toMatchObject({
      ...previousAmounts,
      voucherYear: 2027,
      fullPrice: "999000",
    });
  });

  it.each(["success", "error", "missing row"] as const)(
    "blocks submission while re-pricing and handles a new-year lookup with %s",
    (result) => {
      nextYearPrices = { isLoading: true };
      const showStep = renderPricingForm();
      const submit = screen.getByTestId("contract-creation-submit");
      expect(submit).toBeEnabled();
      editStartDate("2027-01-04");
      expect(useFormStore.getState()).toMatchObject({ voucherYear: 2027, ...previousAmounts });
      expect(submit).toBeDisabled();
      fireEvent.click(submit);
      expect(mockEnqueueDocumentCreation).not.toHaveBeenCalled();

      nextYearPrices = {
        isLoading: false,
        isError: result === "error",
        data: result === "success" ? [{ duration: "15", ...nextAmounts }] : [],
      };
      showStep(3);
      if (result === "success") {
        expect(useFormStore.getState()).toMatchObject(nextAmounts);
        expect(submit).toBeEnabled();
      } else {
        expect(useFormStore.getState()).toMatchObject({ fullPrice: "", grant: "", actualPrice: "" });
        expect(submit).toBeDisabled();
        fireEvent.click(submit);
        expect(mockEnqueueDocumentCreation).not.toHaveBeenCalled();
      }
    },
  );

  it("locks and blanks voucher amounts while re-pricing, then submits the new year's amounts", async () => {
    nextYearPrices = { isLoading: true };
    const showStep = renderPricingForm();
    editStartDate("2027-01-04");
    const submit = screen.getByTestId("contract-creation-submit");
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(mockEnqueueDocumentCreation).not.toHaveBeenCalled();

    showStep(2);
    expect(amountInputs()).toHaveLength(3);
    for (const input of amountInputs()) {
      expect(input).toBeDisabled();
      expect(input).toHaveValue("");
      expect(input).not.toHaveAttribute("placeholder");
    }

    nextYearPrices = { data: [{ duration: "15", ...nextAmounts }], isLoading: false };
    showStep(2);
    amountInputs().forEach((input, index) => {
      expect(input).toBeEnabled();
      expect(input).toHaveValue(Object.values(nextAmounts)[index]);
    });
    showStep(3);
    fireEvent.click(screen.getByTestId("contract-creation-submit"));
    await waitFor(() => expect(mockEnqueueDocumentCreation).toHaveBeenCalledWith(expect.objectContaining({
      contractData: expect.objectContaining({ startDate: "2027-01-04", ...nextAmounts }),
    })));
  });

  it("allows an amount to be entered after a failed re-price without keeping old amounts", () => {
    nextYearPrices = { isLoading: true };
    const showStep = renderPricingForm();
    editStartDate("2027-01-04");
    nextYearPrices = { isLoading: false, isError: true };
    showStep(2);
    expect(amountInputs()).toHaveLength(3);
    for (const input of amountInputs()) {
      expect(input).toBeEnabled();
      expect(input).toHaveValue("");
    }
    fireEvent.change(amountInputs()[0], { target: { value: "999000" } });
    expect(useFormStore.getState()).toMatchObject({ fullPrice: "999000", grant: "", actualPrice: "" });
    showStep(3);
    expect(screen.getByTestId("contract-creation-submit")).toBeDisabled();
    expect(mockEnqueueDocumentCreation).not.toHaveBeenCalled();
  });

  it("submits hand-entered voucher amounts while the new year's rows are pending", async () => {
    nextYearPrices = { isLoading: true };
    const showStep = renderPricingForm(2);
    fireEvent.change(amountInputs()[0], { target: { value: "999000" } });
    fireEvent.change(amountInputs()[0], { target: { value: previousAmounts.fullPrice } });
    showStep(3);
    editStartDate("2027-01-04");
    showStep(2);
    expect(amountInputs()).toHaveLength(3);
    amountInputs().forEach((input, index) => {
      expect(input).toBeEnabled();
      expect(input).toHaveValue(Object.values(previousRowAmounts)[index]);
    });
    showStep(3);
    const submit = screen.getByTestId("contract-creation-submit");
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    await waitFor(() => expect(mockEnqueueDocumentCreation).toHaveBeenCalledWith(expect.objectContaining({
      contractData: expect.objectContaining({ ...previousAmounts, startDate: "2027-01-04" }),
    })));
  });

  it("cancels pending re-pricing when the start date returns to the original year", () => {
    nextYearPrices = { isLoading: true };
    const showStep = renderPricingForm();
    editStartDate("2027-01-04");
    expect(screen.getByTestId("contract-creation-submit")).toBeDisabled();
    editStartDate("2026-12-28");
    nextYearPrices = { data: [{ duration: "15", ...nextAmounts }], isLoading: false };
    showStep(3);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2026, ...previousAmounts });
    expect(screen.getByTestId("contract-creation-submit")).toBeEnabled();
  });

  it.each([true, false])("clears amounts on unmount only for a pending re-price (pending: %s)", (pending) => {
    seedValidContract({ voucherType: "A가1형", voucherYear: 2026, startDate: "2026-12-28", paymentDate: "2026-12-28" });
    nextYearPrices = { isLoading: true };
    const form = (
      <StrictMode>
        <ContractCreationForm activeStep={CONTRACT_INFO_STEP_INDEX} />
      </StrictMode>
    );
    const { unmount } = renderWithProviders(form);
    const submit = screen.getByTestId("contract-creation-submit");
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2026, ...previousAmounts });
    expect(submit).toBeEnabled();
    if (pending) {
      editStartDate("2027-01-04");
      expect(useFormStore.getState()).toMatchObject({ voucherYear: 2027, ...previousAmounts });
      expect(submit).toBeDisabled();
    }

    unmount();
    expect(useFormStore.getState()).toMatchObject(pending ? emptyAmounts : previousAmounts);
    renderWithProviders(form);
    const remountedSubmit = screen.getByTestId("contract-creation-submit");
    if (pending) {
      expect(remountedSubmit).toBeDisabled();
      fireEvent.click(remountedSubmit);
      expect(mockEnqueueDocumentCreation).not.toHaveBeenCalled();
    } else {
      expect(remountedSubmit).toBeEnabled();
    }
  });

  it.each([
    { source: "table", typedAmount: null, expectedAmounts: nextAmounts },
    { source: "manual", typedAmount: "999000", expectedAmounts: { ...previousRowAmounts, fullPrice: "999000" } },
  ])("handles $source amounts when staff enter the next year's end date first", ({ typedAmount, expectedAmounts }) => {
    // An undated form defaults to the current year, so select the old table in 2026.
    jest.setSystemTime(new Date("2026-12-22T12:00:00Z"));
    const showStep = renderVoucherForm(2);
    chooseVoucherTypeAndDuration();
    expect(useFormStore.getState()).toMatchObject({ startDate: "", endDate: "", voucherYear: 2026, ...previousRowAmounts });
    if (typedAmount) {
      fireEvent.change(screen.getByDisplayValue("1,000,000"), { target: { value: typedAmount } });
    }

    showStep(3);
    fireEvent.change(screen.getByLabelText("계약 종료일"), { target: { value: "2027-01-22" } });
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2027, ...expectedAmounts });
    editStartDate("2027-01-04");
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2027, ...expectedAmounts });
  });

  it.each([false, true])("recalculates a missing end date on both client selections (inputs already entered: %s)", (prefilled) => {
    const client = { ...spanningClient, endDate: null };
    mockClients = [client];
    const showStep = renderVoucherForm(prefilled ? 2 : 0);
    if (prefilled) {
      chooseVoucherTypeAndDuration();
      showStep(3);
      editStartDate("2026-12-14");
      expect(screen.getByLabelText("계약 종료일")).toHaveValue("2027-01-05");
      showStep(0);
    }

    selectClient(client);
    showStep(3);
    expect(screen.getByLabelText("계약 종료일")).toHaveValue("2027-01-05");
    showStep(0);
    selectClient(client);
    showStep(3);
    expect(screen.getByLabelText("계약 종료일")).toHaveValue("2027-01-05");
  });

  it("waits for the calendar on a selection with unchanged start date and duration", () => {
    const client = { ...spanningClient, endDate: null };
    mockClients = [client];
    const calendar = useBusinessDayCalendar();
    let calendarReady = true;
    jest.mocked(useBusinessDayCalendar).withImplementation(() => ({ ...calendar, ready: calendarReady }), () => {
      const showStep = renderVoucherForm(0);
      selectClient(client);
      expect(useFormStore.getState().endDate).toBe("2027-01-05");

      calendarReady = false;
      showStep(0);
      selectClient(client);
      showStep(3);
      expect(screen.getByLabelText("계약 종료일")).toHaveValue("");

      calendarReady = true;
      showStep(3);
      expect(screen.getByLabelText("계약 종료일")).toHaveValue("2027-01-05");
    });
  });

  it("keeps the selected client's stored end date when the calendar becomes ready", () => {
    const client = { ...spanningClient, endDate: "2027-01-06" };
    mockClients = [client];
    const calendar = useBusinessDayCalendar();
    let calendarReady = false;
    jest.mocked(useBusinessDayCalendar).withImplementation(() => ({ ...calendar, ready: calendarReady }), () => {
      const showStep = renderVoucherForm(2);
      chooseVoucherTypeAndDuration();
      showStep(CONTRACT_INFO_STEP_INDEX);
      editStartDate("2026-12-14");
      expect(screen.getByLabelText("계약 종료일")).toHaveValue("");

      showStep(0);
      selectClient(client);
      showStep(CONTRACT_INFO_STEP_INDEX);
      expect(screen.getByLabelText("계약 종료일")).toHaveValue(client.endDate);

      calendarReady = true;
      showStep(CONTRACT_INFO_STEP_INDEX);
      expect(screen.getByLabelText("계약 종료일")).toHaveValue(client.endDate);
    });
  });

  it("clears the unsupported-year notice when staff select a client with a stored end date", () => {
    const calendar = createKrBusinessDayCalendar([], { supportedYears: [2026] });
    const calendarResult = { ...useBusinessDayCalendar(), calendar };
    jest.mocked(useBusinessDayCalendar).withImplementation(() => calendarResult, () => {
      const showStep = renderVoucherForm(2);
      chooseVoucherTypeAndDuration();
      showStep(CONTRACT_INFO_STEP_INDEX);
      editStartDate("2026-12-14");
      expect(screen.getByText(UNSUPPORTED_YEAR_NOTICE_TEXT)).toBeVisible();

      showStep(0);
      selectClient(spanningClient);
      showStep(CONTRACT_INFO_STEP_INDEX);
      expect(screen.queryByText(UNSUPPORTED_YEAR_NOTICE_TEXT)).not.toBeInTheDocument();
    });
  });

  it("restores the stored end date after a partial edit and reselection of the same client", () => {
    const showStep = renderVoucherForm(0);
    selectClient(spanningClient);
    showStep(CONTRACT_INFO_STEP_INDEX);
    const endDateInput = screen.getByLabelText("계약 종료일");
    const partialEndDate = "2027-01";
    fireEvent.change(endDateInput, { target: { value: partialEndDate } });
    expect(endDateInput).toHaveValue(partialEndDate);

    showStep(0);
    selectClient(spanningClient);
    showStep(CONTRACT_INFO_STEP_INDEX);
    expect(screen.getByLabelText("계약 종료일")).toHaveValue(spanningClient.endDate);
  });

  it.each([
    { scenario: "a stored end date", date: "2027-01-06", clientDates: { endDate: "2027-01-06" } },
    { scenario: "no start date", date: "", clientDates: { startDate: null, endDate: null } },
    { scenario: "no duration", date: "", clientDates: { duration: null, startDate: "2026-12-15", endDate: null } },
  ])("shows the expected end date when the selected client has $scenario", ({ date, clientDates }) => {
    const client = {
      ...spanningClient, id: 404, phone: "010-1111-3333", ...clientDates,
    };
    mockClients = [spanningClient, client];
    const showStep = renderVoucherForm(0);
    selectClient(spanningClient);
    selectClient(client);
    showStep(3);
    expect(screen.getByLabelText("계약 종료일")).toHaveValue(date);
  });

  it("preserves stored amounts that match no table row after a start date edit", () => {
    const storedAmounts = { fullPrice: "991000", grant: "798000", actualPrice: "193000" };
    const client = { ...spanningClient, ...storedAmounts };
    mockClients = [client];
    const showStep = renderVoucherForm(0);
    selectClient(client);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2026, ...storedAmounts });

    showStep(3);
    editStartDate("2027-01-04");
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2027, ...storedAmounts });
  });

  it("follows the next client's start year after staff pick a year", () => {
    const nextClient = { ...spanningClient, id: 404, phone: "010-1111-3333", startDate: "2027-01-04" };
    mockClients = [spanningClient, nextClient];
    mockVoucherYears = [2026, 2025];
    const showStep = renderVoucherForm(0);
    selectClient(spanningClient);
    showStep(2);
    chooseOption("2025년", "2025");
    expect(useFormStore.getState().voucherYear).toBe(2025);

    showStep(0);
    selectClient(nextClient);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2026, ...previousAmounts });
    mockVoucherYears = [2027, 2026, 2025];
    showStep(2);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2027, ...previousAmounts });
  });

  it("cancels pending re-pricing when staff pick a year and can submit the reselected price", () => {
    nextYearPrices = { isLoading: true };
    const showStep = renderPricingForm();
    editStartDate("2027-01-04");
    expect(screen.getByTestId("contract-creation-submit")).toBeDisabled();

    showStep(2);
    chooseOption("2025년", "2025");
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2025, ...emptyAmounts });

    // Restore a completed draft to isolate the year handler from the type and duration handlers.
    act(() => useFormStore.setState({ voucherType: "A가1형", voucherDuration: "15", ...pickedYearAmounts }));
    showStep(3);
    expect(screen.getByTestId("contract-creation-submit")).toBeEnabled();
    act(() => useFormStore.setState({ voucherType: "", voucherDuration: "", ...emptyAmounts }));

    showStep(2);
    chooseVoucherTypeAndDuration();
    nextYearPrices = { data: [{ duration: "15", ...nextAmounts }], isLoading: false };
    showStep(3);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2025, ...pickedYearAmounts });
    expect(screen.getByTestId("contract-creation-submit")).toBeEnabled();
  });

  it("keeps the next client's stored amounts when pending rows arrive after selection", () => {
    const storedAmounts = { fullPrice: "991000", grant: "798000", actualPrice: "193000" };
    const nextClient = {
      ...spanningClient, id: 404, phone: "010-1111-3333", startDate: "2027-01-04", ...storedAmounts,
    };
    mockClients = [spanningClient, nextClient];
    nextYearPrices = { isLoading: true };
    const showStep = renderVoucherForm(0);
    selectClient(spanningClient);
    showStep(3);
    editStartDate("2027-01-04");

    showStep(0);
    selectClient(nextClient);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2027, ...storedAmounts });
    nextYearPrices = { data: [{ duration: "15", ...nextAmounts }], isLoading: false };
    showStep(3);
    expect(useFormStore.getState()).toMatchObject(storedAmounts);
  });

  it("requests the client's stored issuance year instead of the start year", () => {
    const client = { ...spanningClient, voucherIssuanceYear: 2025 };
    mockClients = [client];
    renderVoucherForm(0);
    selectClient(client);
    expect(mockUseVoucherPriceInfos).toHaveBeenLastCalledWith("A가1형", 2025);
    expect(useFormStore.getState().voucherYear).toBe(2025);
  });

  it("replaces all three amounts with the table row when the next client has no stored prices", () => {
    const nextClient = {
      ...spanningClient, id: 404, phone: "010-1111-3333", fullPrice: null, grant: null, actualPrice: null,
    };
    mockClients = [spanningClient, nextClient];
    renderVoucherForm(0);
    selectClient(spanningClient);
    expect(useFormStore.getState()).toMatchObject(previousAmounts);
    selectClient(nextClient);
    expect(useFormStore.getState()).toMatchObject(previousRowAmounts);
  });

  const PRICE_LOAD_FAILED_TEXT = "요금 정보를 불러오지 못했어요";

  // A draft that was on screen in 2026 and has no contract dates yet.
  function seedUndatedDraft(overrides: Parameters<typeof seedValidContract>[0] = {}) {
    seedValidContract({
      voucherType: "A가1형",
      voucherYear: 2026,
      startDate: "",
      endDate: "",
      paymentDate: "",
      ...previousAmounts,
      ...overrides,
    });
  }

  function expectWaitingToSubmit() {
    const submit = screen.getByTestId("contract-creation-submit");
    expect(submit).toBeDisabled();
    fireEvent.click(submit);
    expect(mockEnqueueDocumentCreation).not.toHaveBeenCalled();
  }

  it("re-prices table amounts when a newly listed year replaces the year on an undated form", async () => {
    mockVoucherYears = [2026, 2025];
    seedUndatedDraft();
    const showStep = renderVoucherForm(2);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2026, ...previousAmounts });

    mockVoucherYears = [2027, 2026, 2025];
    showStep(2);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2027, ...nextAmounts });

    showStep(3);
    editStartDate("2027-01-04");
    fireEvent.change(document.getElementById("contract-creation-payment-date")!, { target: { value: "2027-01-04" } });
    fireEvent.click(screen.getByTestId("contract-creation-submit"));
    await waitFor(() => expect(mockEnqueueDocumentCreation).toHaveBeenCalledWith(expect.objectContaining({
      contractData: expect.objectContaining({ startDate: "2027-01-04", ...nextAmounts }),
    })));
  });

  it("keeps all three amounts when a newly listed year replaces the year after a hand edit", () => {
    mockVoucherYears = [2026, 2025];
    seedUndatedDraft();
    const showStep = renderVoucherForm(2);
    fireEvent.change(amountInputs()[0], { target: { value: "999000" } });

    mockVoucherYears = [2027, 2026, 2025];
    showStep(2);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2027, ...previousAmounts, fullPrice: "999000" });
  });

  it("re-prices a remounted draft whose year was picked earlier to the automatic year", () => {
    seedValidContract({
      voucherType: "A가1형", voucherYear: 2027, startDate: "2026-12-14", endDate: "2027-01-05", ...nextAmounts,
    });
    renderVoucherForm(2);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2026, ...previousRowAmounts });
  });

  it.each([
    { outcome: "match", rowAmounts: previousRowAmounts, expectedAmounts: nextAmounts },
    { outcome: "do not match", rowAmounts: pickedYearAmounts, expectedAmounts: previousAmounts },
  ])("waits for the old year's rows before switching years, then handles amounts that $outcome", ({ rowAmounts, expectedAmounts }) => {
    currentYearPrices = { isLoading: true };
    const showStep = renderPricingForm();
    editStartDate("2027-01-04");
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2026, ...previousAmounts });
    expectWaitingToSubmit();
    showStep(2);
    amountInputs().forEach((input, index) => {
      expect(input).toBeEnabled();
      expect(input).toHaveValue(Object.values(previousRowAmounts)[index]);
    });
    showStep(3);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2026, ...previousAmounts });
    expectWaitingToSubmit();

    currentYearPrices = { data: [{ duration: "15", ...rowAmounts }], isLoading: false };
    showStep(3);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2027, ...expectedAmounts });
    expect(screen.getByTestId("contract-creation-submit")).toBeEnabled();
  });

  it("ends the wait for the old year's rows on a hand edit and keeps the edited amounts", () => {
    currentYearPrices = { isLoading: true };
    const showStep = renderPricingForm();
    editStartDate("2027-01-04");
    expectWaitingToSubmit();

    showStep(2);
    fireEvent.change(amountInputs()[0], { target: { value: "999000" } });
    showStep(3);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2027, ...previousAmounts, fullPrice: "999000" });
    expect(screen.getByTestId("contract-creation-submit")).toBeEnabled();

    currentYearPrices = { data: [{ duration: "15", ...previousRowAmounts }], isLoading: false };
    showStep(3);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2027, ...previousAmounts, fullPrice: "999000" });
  });

  it("remembers the typed date for a client's amounts while the old year's rows are loading", () => {
    currentYearPrices = { isLoading: true };
    const showStep = renderVoucherForm(0);
    selectClient(spanningClient);
    showStep(3);
    editStartDate("2027-01-04");
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2026, ...previousAmounts });
    expectWaitingToSubmit();

    currentYearPrices = { data: [{ duration: "15", ...previousRowAmounts }], isLoading: false };
    showStep(3);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2027, ...nextAmounts });
  });

  it("switches the year at once on a form without a voucher type", () => {
    mockUseVoucherPriceInfos.mockImplementation(() => ({ data: undefined, isLoading: false, isPending: true }));
    mockVoucherYears = [2026, 2025];
    seedUndatedDraft({ voucherType: "" });
    const showStep = renderVoucherForm(2);
    expect(useFormStore.getState().voucherYear).toBe(2026);

    mockVoucherYears = [2027, 2026, 2025];
    showStep(2);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2027, ...previousAmounts });
  });

  it("decides nothing from an automatic year computed while the year list is loading", () => {
    mockVoucherYears = [];
    mockVoucherYearsLoading = true;
    seedUndatedDraft();
    const showStep = renderVoucherForm(2);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2026, ...previousAmounts });

    mockVoucherYears = [2026, 2025];
    mockVoucherYearsLoading = false;
    showStep(2);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2026, ...previousAmounts });
  });

  it("applies a typed date after the year list has loaded and blocks submission until then", () => {
    mockVoucherYears = [];
    mockVoucherYearsLoading = true;
    const showStep = renderPricingForm();
    editStartDate("2027-01-04");
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2026, ...previousAmounts });
    expectWaitingToSubmit();

    mockVoucherYears = [2027, 2026, 2025];
    mockVoucherYearsLoading = false;
    showStep(3);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2027, ...nextAmounts });
    expect(screen.getByTestId("contract-creation-submit")).toBeEnabled();
  });

  it("remembers the typed date for a client's amounts while the year list is loading", () => {
    mockVoucherYears = [];
    mockVoucherYearsLoading = true;
    const showStep = renderVoucherForm(0);
    selectClient(spanningClient);
    showStep(3);
    editStartDate("2027-01-04");
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2026, ...previousAmounts });
    expectWaitingToSubmit();

    mockVoucherYears = [2027, 2026, 2025];
    mockVoucherYearsLoading = false;
    showStep(3);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2027, ...nextAmounts });
  });

  it("re-prices a client's table amounts after a typed date in the next year", () => {
    const showStep = renderVoucherForm(0);
    selectClient(spanningClient);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2026, ...previousAmounts });

    showStep(3);
    editStartDate("2027-01-04");
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2027, ...nextAmounts });
  });

  function priceNotice(slot: "voucher-duration-field_message" | "form_start-date-input_helper") {
    return document.querySelector(`[data-component="desktop_contracts_creation_${slot}"]`);
  }

  it("says that prices could not be loaded on the voucher and contract-info steps", () => {
    nextYearPrices = { isLoading: false, isError: true };
    const showStep = renderVoucherForm(2);
    chooseOption("A가-1형", "A가1형");

    expect(priceNotice("voucher-duration-field_message")).toHaveTextContent(PRICE_LOAD_FAILED_TEXT);
    expect(screen.getByText(PRICE_LOAD_FAILED_TEXT)).toBeVisible();
    expect(screen.getByTestId("contract-creation-next")).toBeDisabled();

    showStep(3);
    expect(priceNotice("form_start-date-input_helper")).toHaveTextContent(PRICE_LOAD_FAILED_TEXT);
    expect(screen.getByText(PRICE_LOAD_FAILED_TEXT)).toBeVisible();
    expect(screen.getByLabelText("계약 시작일")).toHaveAccessibleDescription(PRICE_LOAD_FAILED_TEXT);
    expect(screen.getByLabelText("계약 시작일")).not.toHaveAttribute("aria-invalid");
    expect(screen.getByTestId("contract-creation-submit")).toBeDisabled();
  });

  it("shows no start date notice when a failed lookup leaves the stored amounts", () => {
    currentYearPrices = { isLoading: false, isError: true };
    const showStep = renderVoucherForm(0);
    selectClient(spanningClient);
    showStep(2);
    expect(priceNotice("voucher-duration-field_message")).toHaveTextContent(PRICE_LOAD_FAILED_TEXT);

    showStep(3);
    expect(screen.queryByText(PRICE_LOAD_FAILED_TEXT)).not.toBeInTheDocument();
    expect(useFormStore.getState()).toMatchObject(previousAmounts);
  });

  it("shows no price notice when a refresh fails over loaded rows", () => {
    currentYearPrices = { data: [{ duration: "15", ...previousRowAmounts }], isLoading: false, isError: true };
    const showStep = renderPricingForm(2);
    expect(screen.queryByText(PRICE_LOAD_FAILED_TEXT)).not.toBeInTheDocument();
    act(() => useFormStore.setState(emptyAmounts));
    showStep(3);
    expect(screen.queryByText(PRICE_LOAD_FAILED_TEXT)).not.toBeInTheDocument();
  });

  // A draft for a registered client whose stored price year is not known until the client list arrives.
  function mountDraftWhileClientListLoads(overrides: Parameters<typeof seedValidContract>[0] = {}) {
    seedValidContract({
      clientId: spanningClient.id,
      voucherType: "A가1형",
      voucherYear: 2026,
      startDate: "2027-01-04",
      endDate: "2027-01-22",
      paymentDate: "2027-01-04",
      ...previousAmounts,
      ...overrides,
    });
    mockClientsLoading = true;
    return renderVoucherForm(3);
  }

  function loadClientList(voucherIssuanceYear: number) {
    mockClients = [{ ...spanningClient, voucherIssuanceYear }];
    mockClientsLoading = false;
  }

  it("keeps a remounted draft's amounts until the client list gives the stored price year", () => {
    const showStep = mountDraftWhileClientListLoads();
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2026, ...previousAmounts });
    expectWaitingToSubmit();

    loadClientList(2026);
    showStep(3);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2026, ...previousAmounts });
    expect(screen.getByTestId("contract-creation-submit")).toBeEnabled();
  });

  it("never blanks the draft's amounts when the next year's lookup fails while the client list loads", () => {
    nextYearPrices = { isLoading: false, isError: true };
    const showStep = mountDraftWhileClientListLoads();
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2026, ...previousAmounts });

    loadClientList(2026);
    showStep(3);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2026, ...previousAmounts });
  });

  it("blocks submission while the client list loads even when the date's year matches the form", () => {
    const showStep = mountDraftWhileClientListLoads({ startDate: "2026-12-14", endDate: "2027-01-05" });
    expectWaitingToSubmit();

    loadClientList(2025);
    showStep(3);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2025, ...pickedYearAmounts });
    expect(screen.getByTestId("contract-creation-submit")).toBeEnabled();
  });

  it("does not wait for the client list when the client came from the initialClient prop", () => {
    mockClientsLoading = true;
    renderWithProviders(<ContractCreationForm initialClient={spanningClient} activeStep={3} />);
    act(() => useFormStore.setState({ employeeId: 7, employeeName: "최가나", employeePhone: "01000005787" }));
    fireEvent.change(document.getElementById("contract-creation-payment-date")!, { target: { value: "2026-12-14" } });
    expect(screen.getByTestId("contract-creation-submit")).toBeEnabled();

    editStartDate("2027-01-04");
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2027, ...nextAmounts });
    expect(screen.getByTestId("contract-creation-submit")).toBeEnabled();
  });

  it("submits a draft without a client while the client list loads", async () => {
    seedValidContract({
      clientId: null,
      voucherType: "A가1형",
      voucherYear: 2026,
      startDate: "2026-12-14",
      endDate: "2027-01-05",
      paymentDate: "2026-12-14",
      ...previousAmounts,
    });
    mockClientsLoading = true;
    renderVoucherForm(3);

    const submit = screen.getByTestId("contract-creation-submit");
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    await waitFor(() => expect(mockEnqueueDocumentCreation).toHaveBeenCalledWith(expect.objectContaining({
      contractData: expect.objectContaining({ startDate: "2026-12-14", ...previousAmounts }),
    })));
  });

  it("submits a year picked by staff for a selected client while the client list loads", async () => {
    const showStep = mountDraftWhileClientListLoads();
    showStep(2);
    const yearSelect = screen.getByRole("option", { name: "2025년" }).closest("select")!;
    fireEvent.change(yearSelect, { target: { value: "2025" } });
    chooseOption("A가-1형", "A가1형");
    chooseOption("15일", "15");
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2025, ...pickedYearAmounts });

    showStep(3);
    const submit = screen.getByTestId("contract-creation-submit");
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    await waitFor(() => expect(mockEnqueueDocumentCreation).toHaveBeenCalledWith(expect.objectContaining({
      clientId: spanningClient.id,
      contractData: expect.objectContaining(pickedYearAmounts),
    })));
  });

  const undatedClient = makeClient({ ...spanningClient, startDate: null, endDate: null });

  it("re-prices amounts staff reselected after loading a client when the year list gains a year", () => {
    mockClients = [undatedClient];
    mockVoucherYears = [2026, 2025];
    const showStep = renderVoucherForm(0);
    selectClient(undatedClient);
    showStep(2);
    const typeSelect = screen.getByRole("option", { name: "A가-2형" }).closest("select")!;
    fireEvent.change(typeSelect, { target: { value: "A가2형" } });
    fireEvent.change(typeSelect, { target: { value: "A가1형" } });
    expect(useFormStore.getState()).toMatchObject({ voucherType: "A가1형", voucherDuration: "", ...emptyAmounts });
    // Completing the draft in the store leaves the reset to the type handler alone;
    // choosing the duration on screen would reset the mark a second time.
    act(() => useFormStore.setState({ voucherDuration: "15", ...previousAmounts }));
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2026, ...previousAmounts });

    mockVoucherYears = [2027, 2026, 2025];
    showStep(2);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2027, ...nextAmounts });
  });

  it("treats re-priced amounts as table amounts when the year changes again", () => {
    const showStep = renderVoucherForm(0);
    selectClient(spanningClient);
    showStep(3);
    editStartDate("2027-01-04");
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2027, ...nextAmounts });

    mockVoucherYears = [2026, 2025];
    showStep(3);
    expect(useFormStore.getState()).toMatchObject({ voucherYear: 2026, ...previousRowAmounts });
  });
});

// A pressed submission goes on after staff leave the form, and nobody sees what the form would show.
describe("ContractCreationForm — a failure that arrives after staff left the form", () => {
  const GENERIC_FAILURE = "계약서 생성 중 오류가 발생했어요.";
  const UNCERTAIN_FAILURE = "전송 여부를 확인하지 못했어요. 처리중 목록에서 이 고객의 작업을 확인해 주세요.";
  const REMAINING_CLIENT_FAILURE = `${GENERIC_FAILURE} 방금 자동 등록된 고객이 남아 있어요.`;
  const destructive = (description: string) => [[{ variant: "destructive", description }]];
  const httpError = (status: number) =>
    Object.assign(new Error(`HTTP ${status}`), { isAxiosError: true, response: { status, data: {} } });

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    mockEnqueueDocumentCreation.mockReset().mockResolvedValue({ jobId: "job-1", status: "queued", existing: false });
    mockCreateClientMutateAsync.mockReset().mockResolvedValue({ id: 999 });
    mockDeleteClientMutateAsync.mockReset().mockResolvedValue({});
    mockClients = [];
    mockIssuerPhoneError = null;
    mockUseVoucherPriceInfos.mockImplementation(() => ({ data: [], isLoading: false }));
    useFormStore.getState().resetAll();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function deferred<T = unknown>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  function submitForm(draft: Parameters<typeof seedValidContract>[0] = {}) {
    seedValidContract(draft);
    const onSubmissionStateChange = jest.fn();
    const view = renderWithProviders(
      <ContractCreationForm
        activeStep={CONTRACT_INFO_STEP_INDEX}
        onActiveStepChange={jest.fn()}
        onSubmissionStateChange={onSubmissionStateChange}
      />,
    );
    fireEvent.click(screen.getByTestId("contract-creation-submit"));
    return { view, onSubmissionStateChange };
  }

  it.each([
    { kind: "rejection", error: () => httpError(503), copy: GENERIC_FAILURE },
    { kind: "unknown outcome", error: () => new Error("Network Error"), copy: UNCERTAIN_FAILURE },
  ])("shows a $kind as one toast", async ({ error, copy }) => {
    const enqueue = deferred();
    mockEnqueueDocumentCreation.mockImplementationOnce(() => enqueue.promise);
    const { view, onSubmissionStateChange } = submitForm();
    await waitFor(() => expect(mockEnqueueDocumentCreation).toHaveBeenCalledTimes(1));
    view.unmount();

    await act(async () => enqueue.reject(error()));

    expect(mockToast.mock.calls).toEqual(destructive(copy));
    expect(onSubmissionStateChange).toHaveBeenLastCalledWith(false);
  });

  it("says that the registered client remains, without asking to delete it", async () => {
    const registration = deferred();
    mockCreateClientMutateAsync.mockImplementationOnce(() => registration.promise);
    const { view, onSubmissionStateChange } = submitForm({ clientId: null });
    await waitFor(() => expect(mockCreateClientMutateAsync).toHaveBeenCalledTimes(1));
    view.unmount();
    mockIssuerPhoneError = new Error("issuer");

    await act(async () => registration.resolve({ id: 999 }));

    expect(mockToast.mock.calls).toEqual(destructive(REMAINING_CLIENT_FAILURE));
    // A question nobody can answer would leave the run waiting.
    expect(onSubmissionStateChange).toHaveBeenLastCalledWith(false);
    expect(mockDeleteClientMutateAsync).not.toHaveBeenCalled();
    expect(useFormStore.getState().clientId).toBe(999);
  });

  it("shows a failed removal of the registered client as a toast", async () => {
    const removal = deferred();
    mockDeleteClientMutateAsync.mockImplementationOnce(() => removal.promise);
    mockIssuerPhoneError = new Error("issuer");
    const { view } = submitForm({ clientId: null });
    fireEvent.click(await screen.findByRole("button", { name: "확인" }));
    await waitFor(() => expect(mockDeleteClientMutateAsync).toHaveBeenCalledWith(999));
    view.unmount();

    await act(async () => removal.reject(httpError(500)));

    expect(mockToast.mock.calls).toEqual(destructive("고객 삭제에 실패했어요."));
  });

  it("shows the error in the form, with no toast, while the form is open", async () => {
    mockEnqueueDocumentCreation.mockRejectedValueOnce(httpError(503));
    submitForm();

    expect(await screen.findByText(GENERIC_FAILURE)).toBeInTheDocument();
    expect(mockToast).not.toHaveBeenCalled();
  });

  describe.each([
    {
      outcome: "fails",
      answer: { ok: false as const },
      copy: "공휴일 정보를 불러오지 못했어요.",
    },
    {
      outcome: "brings changed holidays",
      answer: { ok: true as const, changed: true },
      copy: "공휴일 정보가 바뀌어 날짜를 다시 계산했어요. 확인 후 다시 저장해 주세요.",
    },
    {
      outcome: "cannot calculate the end date",
      answer: { ok: true as const, changed: false, unsupported: true },
      copy: UNSUPPORTED_YEAR_NOTICE_TEXT,
    },
  ])("when the calendar check before saving $outcome", ({ answer, copy }) => {
    it.each(["after staff left the form", "while the form is open"])("says so %s", async (when) => {
      const calendar = useBusinessDayCalendar();
      const check = deferred<Awaited<ReturnType<typeof calendar.refreshForSave>>>();
      const pendingCheck = { ...calendar, refreshForSave: () => check.promise };
      jest.mocked(useBusinessDayCalendar).mockImplementation(() => pendingCheck);
      try {
        const { view } = submitForm();
        if (when === "after staff left the form") view.unmount();
        const unsupported = "unsupported" in answer;
        await act(async () => check.resolve((answer.ok
          ? {
            ok: true,
            changed: answer.changed,
            calendar: unsupported
              ? { ...calendar.calendar, calcEndDateBusinessDays: () => { throw new Error("unsupported year"); } }
              : calendar.calendar,
          }
          : { ok: false }) as Awaited<ReturnType<typeof calendar.refreshForSave>>));

        expect(mockEnqueueDocumentCreation).not.toHaveBeenCalled();
        if (when === "after staff left the form") {
          expect(mockToast.mock.calls).toEqual(destructive(copy));
        } else {
          expect(screen.getByText(copy)).toBeInTheDocument();
          expect(mockToast).not.toHaveBeenCalled();
        }
      } finally {
        jest.mocked(useBusinessDayCalendar).mockImplementation(() => calendar);
      }
    });
  });

  // Every question a run asks has its own answer, so none of them is assumed once nobody can see it.
  describe("a question of the run", () => {
    // Differs from the seeded draft only in the address.
    const storedClient = makeClient({
      id: 42, name: "정다라", phone: "010-0000-6621", address: "인천시 서구", areaId: "인천",
    });
    const duplicatePhone = () => Object.assign(httpError(409), {
      response: { status: 409, data: { code: "CLIENT_PHONE_ALREADY_REGISTERED" } },
    });

    function expectNothingWritten() {
      expect(mockUpdateClientMutateAsync).not.toHaveBeenCalled();
      expect(mockDeleteClientMutateAsync).not.toHaveBeenCalled();
      expect(mockEnqueueDocumentCreation).not.toHaveBeenCalled();
    }

    it("is not asked about a customer difference once the form is gone", async () => {
      mockClients = [storedClient];
      const calendar = useBusinessDayCalendar();
      const check = deferred<Awaited<ReturnType<typeof calendar.refreshForSave>>>();
      const pendingCheck = { ...calendar, refreshForSave: () => check.promise };
      jest.mocked(useBusinessDayCalendar).mockImplementation(() => pendingCheck);
      try {
        const { view, onSubmissionStateChange } = submitForm();
        view.unmount();

        await act(async () => check.resolve({ ok: true, calendar: calendar.calendar, changed: false }));

        expect(mockToast.mock.calls).toEqual(destructive(GENERIC_FAILURE));
        expect(onSubmissionStateChange).toHaveBeenLastCalledWith(false);
        expectNothingWritten();
      } finally {
        jest.mocked(useBusinessDayCalendar).mockImplementation(() => calendar);
      }
    });

    it("is not asked about a duplicate phone once the form is gone", async () => {
      const registration = deferred();
      mockCreateClientMutateAsync.mockImplementationOnce(() => registration.promise);
      const { view, onSubmissionStateChange } = submitForm({ clientId: null });
      await waitFor(() => expect(mockCreateClientMutateAsync).toHaveBeenCalledTimes(1));
      view.unmount();

      await act(async () => registration.reject(duplicatePhone()));

      expect(mockToast.mock.calls).toEqual(destructive(GENERIC_FAILURE));
      expect(onSubmissionStateChange).toHaveBeenLastCalledWith(false);
      expect(mockCreateClientMutateAsync).toHaveBeenCalledTimes(1);
      expectNothingWritten();
    });

    it.each([
      {
        question: "the customer difference",
        draft: {},
        arrange: () => { mockClients = [storedClient]; },
      },
      {
        question: "the duplicate phone",
        draft: { clientId: null },
        arrange: () => { mockCreateClientMutateAsync.mockRejectedValueOnce(duplicatePhone()); },
      },
      {
        question: "the removal of the registered customer",
        draft: { clientId: null },
        arrange: () => { mockIssuerPhoneError = new Error("issuer"); },
      },
    ])("stays unanswered, with nothing written and no toast, when staff leave while $question is asked", async ({ draft, arrange }) => {
      arrange();
      const { view, onSubmissionStateChange } = submitForm(draft);
      await screen.findByRole("dialog");
      const registrations = mockCreateClientMutateAsync.mock.calls.length;

      view.unmount();
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(mockToast).not.toHaveBeenCalled();
      // The run never settles, so it can reach no later write.
      expect(onSubmissionStateChange).toHaveBeenLastCalledWith(true);
      expect(mockCreateClientMutateAsync).toHaveBeenCalledTimes(registrations);
      expectNothingWritten();
    });
  });
});
