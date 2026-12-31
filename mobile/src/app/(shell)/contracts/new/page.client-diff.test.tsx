import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import type { ChangeEvent, ComponentProps } from "react";

import { createProblemDetails } from "@babyjamjam/shared";

import type { Client } from "@/lib/client/types";
import type { ClientAutocomplete } from "@/components/app/clients/ClientAutocomplete";
import type { HeadlessProgressModal } from "@/components/app/eformsign/HeadlessProgressModal";
import { useBusinessDayCalendar, type UseBusinessDayCalendarResult } from "@/hooks/useBusinessDayCalendar";
import { openAuthenticatedEventSource } from "@/lib/api/authenticated-fetch";
import {
  calcEndDateBusinessDays,
  createKrBusinessDayCalendar,
  getKoreanHolidays,
  KR_BUILTIN_CALENDAR,
} from "@/lib/date/business-days";
import { CALENDAR_CHANGED_FOR_SAVE_MESSAGE } from "@/hooks/calendar-save-message";
import { todayIsoDate } from "@/lib/contracts/date-input";
import {
  buildContractSubmissionAlert,
  buildHeadlessProviderFailureAlert,
  CONTRACT_OUTCOME_COPY,
} from "./page.helpers";
let useFormStore: typeof import("@/stores/form-store").useFormStore;
const JANUARY_2027 = new Date("2027-01-12T12:00:00.000Z");

const mockPush = jest.fn();
const mockStartNavigation = jest.fn();
const mockDispatchHeadless = jest.fn();
const mockOpenDocument = jest.fn();
const mockGenerateDocument = jest.fn();
const mockAdoptDocument = jest.fn();
const mockCreateClient = jest.fn();
const mockUpdateClient = jest.fn();
const mockFetchClient = jest.fn();
const mockToast = jest.fn();
const mockInvalidateQueries = jest.fn();
let mockClients: Client[] | undefined = [];
let mockUseRealContractComponents = false;
// react-query hands back a stable reference; a fresh array per render would loop the price auto-fill effect.
const mockPriceInfos = [{ duration: 5, fullPrice: "100000", grant: "50000", actualPrice: "50000" }];
const mockAreaTemplates = [
  { areaId: "Namdonggu", templateName: "남동구 계약서" },
  { areaId: "Seogu", templateName: "서구 계약서" },
];
const mockVoucherYears = [2026];
const mockUseVoucherYears = jest.fn();
const mockUseVoucherPriceInfos = jest.fn();
const mockNoVoucherPrices: unknown[] = [];
let mockAllVoucherPrices: unknown[] = mockNoVoucherPrices;

const STORED_START = "2026-09-10";
const STORED_END = calcEndDateBusinessDays(STORED_START, 5) ?? "";
const EMPLOYEE = { id: 11, name: "테스트 제공인력", phone: "01099998888", workArea: [] };
const mockEmployees = [EMPLOYEE];

function makeClient(overrides: Partial<Client> = {}): Client {
  return {
    id: 7,
    name: "테스트 고객",
    phone: "01055556666",
    birthday: "1958-03-03",
    address: "인천시 남동구",
    areaId: "Namdonggu",
    primaryEmployee: { id: EMPLOYEE.id, name: EMPLOYEE.name },
    secondaryEmployee: null,
    type: "A가1형",
    duration: 5,
    fullPrice: "100000",
    grant: "50000",
    actualPrice: "50000",
    startDate: STORED_START,
    endDate: STORED_END,
    dueDate: null,
    birthDate: null,
    eDocId: null,
    ...overrides,
  } as Client;
}

jest.mock("@/hooks/useBusinessDayCalendar");

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
}));

jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({
    invalidateQueries: mockInvalidateQueries,
    // The cache behind useAllClients: the newest list, also for a render or a page that is gone.
    getQueryData: (queryKey: string[]) => (queryKey[0] === "clients" ? mockClients : undefined),
  }),
}));

jest.mock("@/hooks", () => ({
  useVoucherYears: () => mockUseVoucherYears(),
  useVoucherPriceInfos: (type: string, year: number) => mockUseVoucherPriceInfos(type, year),
  useAreaTemplates: () => ({ data: mockAreaTemplates }),
  useAllVoucherPrices: () => ({ data: mockAllVoucherPrices }),
}));

jest.mock("@/hooks/useClients", () => ({
  clientQueryKeys: { all: ["clients"] },
  fetchClient: (id: number) => mockFetchClient(id),
  useAllClients: () => ({ data: mockClients, isError: false, error: null, refetch: jest.fn(), isFetching: false }),
  useCreateClient: () => ({ mutateAsync: mockCreateClient }),
  useUpdateClient: () => ({ mutateAsync: mockUpdateClient }),
}));

jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({ data: mockEmployees }),
}));

jest.mock("@/hooks/useEformsign", () => ({
  useEformsign: () => ({ isLoaded: true, openDocument: mockOpenDocument }),
}));

jest.mock("@/hooks/use-navigation-pending", () => ({
  useNavigationPending: () => ({ isNavigationPending: false, startNavigation: mockStartNavigation }),
}));

jest.mock("@/hooks/use-toast", () => ({ toast: mockToast }));

jest.mock("@/hooks/useEformsignDocuments", () => ({
  eformsignQueryKeys: { documents: () => ["eformsign-documents"] },
}));

jest.mock("@/services/api", () => ({
  eformsignApi: {
    dispatchHeadless: mockDispatchHeadless,
    generateDocument: mockGenerateDocument,
    createDocRecord: jest.fn(),
    adoptDocument: mockAdoptDocument,
  },
}));

jest.mock("@/components/app/clients/ClientAutocomplete", () => ({
  ClientAutocomplete: (props: ComponentProps<typeof ClientAutocomplete>) => {
    const React = jest.requireActual("react") as typeof import("react");
    if (mockUseRealContractComponents) {
      const actual = jest.requireActual<typeof import("@/components/app/clients/ClientAutocomplete")>(
        "@/components/app/clients/ClientAutocomplete",
      );
      return React.createElement(actual.ClientAutocomplete, props);
    }
    const { onChange, onInputValueChange, onManualEntry } = props;
    return React.createElement(
      "div",
      null,
      React.createElement("input", {
        id: props.inputId,
        value: props.inputValue ?? "",
        onChange: (event: ChangeEvent<HTMLInputElement>) => onInputValueChange?.(event.target.value),
      }),
      React.createElement(
        "button",
        { type: "button", onClick: () => onChange(mockClients?.[0]?.id ?? null, mockClients?.[0] ?? null) },
        "기존 고객 선택",
      ),
      React.createElement("button", { type: "button", onClick: () => onChange(null, null) }, "고객 선택 해제"),
      React.createElement(
        "button",
        { type: "button", onClick: () => onManualEntry?.(String(props.inputValue ?? "")) },
        "직접 입력",
      ),
    );
  },
}));

jest.mock("@/components/app/clients/EmployeeAutocomplete", () => ({
  EmployeeAutocomplete: (props: Record<string, unknown>) => {
    const React = jest.requireActual("react") as typeof import("react");
    const onChange = props.onChange as (id: number | null, employee: unknown) => void;
    return React.createElement(
      "button",
      {
        type: "button",
        "data-testid": "employee-autocomplete",
        "data-placeholder": props.placeholder as string | undefined,
        onClick: () => onChange(EMPLOYEE.id, EMPLOYEE),
      },
      "제공인력 선택",
    );
  },
}));

jest.mock("@/components/app/eformsign/HeadlessProgressModal", () => ({
  HeadlessProgressModal: (props: ComponentProps<typeof HeadlessProgressModal>) => {
    if (!mockUseRealContractComponents) return null;
    const actual = jest.requireActual<typeof import("@/components/app/eformsign/HeadlessProgressModal")>(
      "@/components/app/eformsign/HeadlessProgressModal",
    );
    return <actual.HeadlessProgressModal {...props} />;
  },
}));

jest.mock("@/lib/api/authenticated-fetch", () => {
  const actual = jest.requireActual<typeof import("@/lib/api/authenticated-fetch")>(
    "@/lib/api/authenticated-fetch",
  );
  return {
    ...actual,
    openAuthenticatedEventSource: jest.fn((url: string | URL) =>
      Promise.resolve(new globalThis.EventSource(url))),
  };
});

const DIFF_HINT = "등록된 정보와 달라요.";
const DIFF_TITLE = "고객 정보와 다른 내용이 있어요";
const CONTRACT_ONLY = "계약서에만 반영";
const UPDATE_CLIENT = "고객 정보도 수정";
const PERIOD_LOCKED_NOTE = "서비스 기록이 확정된 고객이라 계약 기간은 계약서에만 반영돼요.";

function installEventSourceStub() {
  class EventSourceStub {
    addEventListener = jest.fn();
    close = jest.fn();
  }
  Object.defineProperty(globalThis, "EventSource", {
    configurable: true,
    writable: true,
    value: EventSourceStub,
  });
}

function field(dataComponent: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-component="${dataComponent}"]`);
  if (!element) throw new Error(`missing ${dataComponent}`);
  return element;
}

function labelRow(fieldName: string): HTMLElement {
  return field(`${fieldName}_label-row`);
}

function hintIn(fieldName: string): HTMLElement | null {
  return labelRow(fieldName).querySelector('[data-slot="registered-value-diff-hint"]');
}

function errorIn(fieldName: string): HTMLElement | null {
  return labelRow(fieldName).querySelector('[data-slot="field-error-message"]');
}

function formatHintIn(fieldName: string): HTMLElement | null {
  return labelRow(fieldName).querySelector('[data-slot="field-hint-message"]');
}

const PHONE_FIELD = "mobile_contracts-new_client_phone-field";
const BIRTHDAY_FIELD = "mobile_contracts-new_client_birthday-field";
const ADDRESS_FIELD = "mobile_contracts-new_client_address-field";
const AREA_FIELD = "mobile_contracts-new_client_area-field";
const START_FIELD = "mobile_contracts-new_review_start-date-field";
const END_FIELD = "mobile_contracts-new_review_end-date-field";

function input(name: string): HTMLInputElement {
  return field(`mobile_contracts-new_screen_root_page_root_form-scroll_${name}`) as HTMLInputElement;
}

const phoneInput = () => input("card_phone-input");
const addressInput = () => input("card_address-input");
const areaSelect = () => input("area-card_area-select") as unknown as HTMLSelectElement;

function next() {
  fireEvent.click(screen.getByRole("button", { name: "다음" }));
}

function selectStoredClient() {
  fireEvent.click(screen.getByRole("button", { name: "기존 고객 선택" }));
  fireEvent.change(areaSelect(), { target: { value: "Namdonggu" } });
}

async function renderPage() {
  const { default: ContractCreationPage } = await import("./page");
  render(<ContractCreationPage />);
}

async function renderOnStep(step: 0 | 3, options: { pickClient?: boolean } = {}) {
  await renderPage();
  if (options.pickClient !== false) selectStoredClient();
  for (let i = 0; i < step; i += 1) next();
}

// Calls the element's React onClick directly, so the test reaches the handler even though the
// (disabled) button would swallow a real click.
function invokeReactClick(element: HTMLElement): void {
  const propsKey = Object.keys(element).find((key) => key.startsWith("__reactProps$"));
  const onClick = (element as unknown as Record<string, { onClick?: () => void }>)[propsKey ?? ""]?.onClick;
  if (!onClick) throw new Error("element has no React onClick");
  act(() => onClick());
}

function submit() {
  fireEvent.click(screen.getByRole("button", { name: "계약서 생성" }));
}

function getUpdateDto(): Record<string, unknown> {
  const call = mockUpdateClient.mock.calls[0]?.[0] as { dto: Record<string, unknown> } | undefined;
  if (!call) throw new Error("client was not updated");
  return call.dto;
}

beforeAll(async () => {
  jest.useFakeTimers({ now: JANUARY_2027 });
  try {
    ({ useFormStore } = await import("@/stores/form-store"));
  } finally {
    jest.useRealTimers();
  }
});

beforeEach(() => {
  jest.clearAllMocks();
  mockUseRealContractComponents = false;
  mockAllVoucherPrices = mockNoVoucherPrices;
  mockUseVoucherYears.mockReset().mockReturnValue({ data: mockVoucherYears });
  mockUseVoucherPriceInfos.mockReset().mockReturnValue({ data: mockPriceInfos });
  installEventSourceStub();
  mockClients = [makeClient()];
  useFormStore.getState().resetAll();
  mockCreateClient.mockResolvedValue({ id: 8 });
  mockUpdateClient.mockResolvedValue({ id: 7 });
  mockFetchClient.mockReset();
  mockFetchClient.mockResolvedValue(makeClient());
  mockInvalidateQueries.mockReset();
  mockInvalidateQueries.mockResolvedValue(undefined);
  mockDispatchHeadless.mockResolvedValue({ ok: true, documentId: "doc-1", durationMs: 1 });
});

describe("mobile contract form - voucher lookup year", () => {
  const prices2027 = [{ duration: 5, fullPrice: "110000", grant: "55000", actualPrice: "55000" }];
  const yearSelect = () => input("selection-card_year-select");
  const reviewStartDate = () => input("period-card_start-date-input");
  const priceInputs = () => [
    input("price-card_full-price-input"), input("price-card_grant-input"), input("price-card_actual-price-input"),
  ];

  beforeEach(() => {
    jest.useFakeTimers({ now: JANUARY_2027 });
    mockUseVoucherYears.mockReturnValue({ data: [2027, 2026, 2025] });
    mockUseVoucherPriceInfos.mockImplementation((_type: string, year: number) => ({
      data: year === 2026 ? mockPriceInfos : prices2027,
    }));
    mockClients = [makeClient({
      startDate: "2026-12-14",
      endDate: "2027-01-05",
      fullPrice: null,
      grant: null,
      actualPrice: null,
    })];
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("requests and fills 2026 prices after selecting a client who started 2026-12-14", async () => {
    await renderPage();
    expect(useFormStore.getState().voucherYear).toBe(2027);
    mockUseVoucherPriceInfos.mockClear();

    selectStoredClient();

    expect(mockUseVoucherPriceInfos).toHaveBeenLastCalledWith("A가1형", 2026);
    expect(useFormStore.getState()).toMatchObject({
      voucherYear: 2026, fullPrice: "100000", grant: "50000", actualPrice: "50000",
    });
  });

  it("keeps a picked year after a start date edit and resolves again when staff clear the choice", async () => {
    await renderPage();
    selectStoredClient();
    next();
    next();

    fireEvent.change(yearSelect(), { target: { value: "2025" } });
    next();
    fireEvent.change(reviewStartDate(), { target: { value: "2027-01-04" } });
    expect(mockUseVoucherPriceInfos).toHaveBeenLastCalledWith("A가1형", 2025);

    fireEvent.click(screen.getByRole("button", { name: "이전" }));
    fireEvent.change(yearSelect(), { target: { value: "" } });
    expect(yearSelect()).toHaveValue("2027");
    expect(mockUseVoucherPriceInfos).toHaveBeenLastCalledWith("A가1형", 2027);
  });

  it.each([false, true])("resolves a January start after a December start (manually edited: %s)", async (manuallyEdited) => {
    mockClients = [makeClient({ startDate: "2026-12-28", endDate: "2027-01-05" })];
    await renderPage();
    selectStoredClient();
    next();
    next();
    if (manuallyEdited) {
      fireEvent.change(input("price-card_full-price-input"), { target: { value: "120000" } });
    }
    next();

    fireEvent.change(reviewStartDate(), { target: { value: "2027-01-04" } });
    expect(mockUseVoucherPriceInfos).toHaveBeenLastCalledWith("A가1형", 2027);
    expect(useFormStore.getState()).toMatchObject(manuallyEdited
      ? { fullPrice: "120000", grant: "50000", actualPrice: "50000" }
      : { fullPrice: "110000", grant: "55000", actualPrice: "55000" });
  });

  it("resolves January prices with no client and a stale 2026 store year on mount", async () => {
    useFormStore.setState({ voucherYear: 2026, voucherType: "A가1형", voucherDuration: "5" });
    await renderPage();
    expect(useFormStore.getState().clientId).toBeNull();
    mockUseVoucherPriceInfos.mockClear();

    fireEvent.change(input("card_start-date-input"), { target: { value: "2027-01-04" } });

    expect(mockUseVoucherPriceInfos).toHaveBeenLastCalledWith("A가1형", 2027);
    expect(useFormStore.getState().voucherYear).toBe(2027);
  });

  it.each([
    ["picking a different client", () => {
      mockClients = [makeClient({ id: 8, startDate: "2027-01-04", endDate: "2027-01-08" })];
      selectStoredClient();
    }, 2027],
    ["clearing the client", () => fireEvent.click(screen.getByRole("button", { name: "고객 선택 해제" })), 2027],
    ["typing a different name", () => {
      const nameInput = document.getElementById("contract-create-client-name") as HTMLInputElement;
      fireEvent.change(nameInput, { target: { value: "다른 고객" } });
    }, 2026],
    ["switching to manual entry", () => fireEvent.click(screen.getByRole("button", { name: "직접 입력" })), 2026],
  ])("resolves the year again after %s", async (_caseName, changeClient, expected) => {
    await renderPage();
    selectStoredClient();
    next();
    next();
    fireEvent.change(yearSelect(), { target: { value: "2025" } });
    const previousButton = screen.getByRole("button", { name: "이전" });
    fireEvent.click(previousButton);
    fireEvent.click(previousButton);

    changeClient();

    expect(useFormStore.getState().voucherYear).toBe(expected);
  });

  it.each([
    ["fail", { isError: true }],
    ["have no matching duration", { data: [{ ...prices2027[0], duration: 10 }] }],
  ])("blocks submission while new prices load and clears table amounts when they %s", async (_caseName, result) => {
    const { default: ContractCreationPage } = await import("./page");
    const view = render(<ContractCreationPage />);
    selectStoredClient();
    next();
    next();
    next();

    const submitButton = screen.getByRole("button", { name: "계약서 생성" });
    expect(submitButton).toBeEnabled();
    expect(useFormStore.getState().fullPrice).toBe("100000");

    mockUseVoucherPriceInfos.mockReturnValue({ isLoading: true, isPending: true });
    fireEvent.change(reviewStartDate(), { target: { value: "2027-01-04" } });
    expect(mockUseVoucherPriceInfos).toHaveBeenLastCalledWith("A가1형", 2027);
    expect(submitButton).toBeDisabled();
    submit();
    expect(mockDispatchHeadless).not.toHaveBeenCalled();
    expect(useFormStore.getState().fullPrice).toBe("100000");

    mockUseVoucherPriceInfos.mockReturnValue(result);
    view.rerender(<ContractCreationPage />);
    expect(useFormStore.getState()).toMatchObject({ fullPrice: "", grant: "", actualPrice: "" });
  });

  it.each(["success", "failure"])("locks and blanks voucher amounts until the new-year lookup settles with %s", async (result) => {
    mockClients = [makeClient({ startDate: "2026-12-28", endDate: "2027-01-05" })];
    const { default: ContractCreationPage } = await import("./page");
    const view = render(<ContractCreationPage />);
    selectStoredClient();
    next(); next(); next();
    expect(useFormStore.getState().fullPrice).toBe("100000");

    mockUseVoucherPriceInfos.mockReturnValue({ isLoading: true, isPending: true });
    fireEvent.change(reviewStartDate(), { target: { value: "2027-01-04" } });
    const submitButton = screen.getByRole("button", { name: "계약서 생성" });
    expect(submitButton).toBeDisabled();
    invokeReactClick(submitButton);
    expect(mockDispatchHeadless).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "이전" }));
    for (const input of priceInputs()) {
      expect(input).toBeDisabled();
      expect(input).toHaveValue("");
      expect(input).not.toHaveAttribute("placeholder");
    }

    mockUseVoucherPriceInfos.mockReturnValue(result === "success" ? { data: prices2027 } : { isError: true });
    view.rerender(<ContractCreationPage />);
    priceInputs().forEach((input, index) => {
      expect(input).toBeEnabled();
      expect(input).toHaveValue(result === "success" ? ["110,000", "55,000", "55,000"][index] : "");
    });
    if (result === "failure") {
      fireEvent.change(priceInputs()[0], { target: { value: "120000" } });
      expect(useFormStore.getState()).toMatchObject({ fullPrice: "120000", grant: "", actualPrice: "" });
      next();
      expect(screen.queryByRole("button", { name: "계약서 생성" })).not.toBeInTheDocument();
      expect(mockDispatchHeadless).not.toHaveBeenCalled();
      return;
    }

    next();
    submit();
    const dialog = await screen.findByRole("dialog", { name: DIFF_TITLE });
    fireEvent.click(within(dialog).getByRole("button", { name: CONTRACT_ONLY }));
    await waitFor(() => expect(mockDispatchHeadless.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
      startDate: "2027-01-04", fullPrice: "110000", grant: "55000", actualPrice: "55000",
    })));
  });

  it("keeps the selected client's stored amounts when its price lookup fails", async () => {
    mockUseVoucherPriceInfos.mockReturnValue({ isError: true });
    mockClients = [makeClient({ fullPrice: "90000", grant: "60000", actualPrice: "30000" })];
    await renderPage();
    selectStoredClient();

    expect(useFormStore.getState()).toMatchObject({ fullPrice: "90000", grant: "60000", actualPrice: "30000" });
  });

  it("clears table prices on unmount and reprices the resumed contract only when the new rows arrive", async () => {
    const { default: ContractCreationPage } = await import("./page");
    const view = render(<ContractCreationPage />);
    selectStoredClient();
    next();
    next();
    next();
    expect(useFormStore.getState().fullPrice).toBe("100000");
    mockUseVoucherPriceInfos.mockReturnValue({ isLoading: true, isPending: true });
    fireEvent.change(reviewStartDate(), { target: { value: "2027-01-04" } });
    expect(screen.getByRole("button", { name: "계약서 생성" })).toBeDisabled();
    view.unmount();

    mockUseVoucherPriceInfos.mockReturnValue({ isError: true });
    const resumed = render(<ContractCreationPage />);
    expect(useFormStore.getState()).toMatchObject({ fullPrice: "", grant: "", actualPrice: "" });
    // The wizard reopens at step one and refuses to advance past the empty prices.
    next();
    next();
    fireEvent.click(screen.getByRole("button", { name: "다음" }));
    expect(mockDispatchHeadless).not.toHaveBeenCalled();
    expect(mockCreateClient).not.toHaveBeenCalled();
    expect(mockUpdateClient).not.toHaveBeenCalled();

    mockUseVoucherPriceInfos.mockReturnValue({ data: prices2027 });
    resumed.rerender(<ContractCreationPage />);
    expect(useFormStore.getState()).toMatchObject({
      fullPrice: "110000", grant: "55000", actualPrice: "55000",
    });
    next();
    mockUseVoucherPriceInfos.mockReturnValue({ isError: true });
    resumed.rerender(<ContractCreationPage />);
    submit();
    expect(mockDispatchHeadless).not.toHaveBeenCalled();
    expect(mockCreateClient).not.toHaveBeenCalled();
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("refills an already-selected contract in StrictMode and clears its table prices on unmount", async () => {
    useFormStore.setState({ voucherType: "A가1형", voucherDuration: "5", startDate: "2026-12-28" });
    const { default: ContractCreationPage } = await import("./page");
    const view = render(<StrictMode><ContractCreationPage /></StrictMode>);
    expect(useFormStore.getState()).toMatchObject({ fullPrice: "100000", grant: "50000", actualPrice: "50000" });
    view.unmount();
    expect(useFormStore.getState()).toMatchObject({ fullPrice: "", grant: "", actualPrice: "" });
  });

  it.each(["stored", "hand-edited", "prefilled"])("keeps %s contract prices through unmount and remount", async (origin) => {
    const amounts = { fullPrice: "90000", grant: "60000", actualPrice: "30000" };
    const { default: ContractCreationPage } = await import("./page");
    if (origin === "prefilled") {
      useFormStore.getState().prefillFromContract({ voucherType: "A가1형", voucherDuration: "5", ...amounts });
    }
    mockUseVoucherPriceInfos.mockReturnValue(origin === "hand-edited"
      ? { data: [{ duration: 5, ...amounts, fullPrice: "100000" }] }
      : { isError: true });
    const view = render(<ContractCreationPage />);
    if (origin === "stored") {
      mockClients = [makeClient(amounts)];
      selectStoredClient();
    }
    if (origin === "hand-edited") {
      selectStoredClient();
      next();
      next();
      fireEvent.change(input("price-card_full-price-input"), { target: { value: amounts.fullPrice } });
      mockUseVoucherPriceInfos.mockReturnValue({ isError: true });
    }
    expect(useFormStore.getState()).toMatchObject(amounts);
    view.unmount();
    expect(useFormStore.getState()).toMatchObject(amounts);
    render(<ContractCreationPage />);
    expect(useFormStore.getState()).toMatchObject(amounts);
  });

  it.each(["cached", "pending", "failed"])("reopens hand-entered amounts with a %s lookup", async (lookup) => {
    const { default: ContractCreationPage } = await import("./page");
    const otherDuration = { duration: 10, fullPrice: "200000", grant: "100000", actualPrice: "100000" };
    const cachedRows = [...mockPriceInfos, otherDuration];
    mockUseVoucherPriceInfos.mockReturnValue({ data: cachedRows });
    const view = render(<ContractCreationPage />);
    selectStoredClient();
    next(); next();
    fireEvent.change(priceInputs()[0], { target: { value: "120000" } });
    fireEvent.change(priceInputs()[1], { target: { value: "65000" } });
    fireEvent.change(priceInputs()[2], { target: { value: "55000" } });
    view.unmount();

    if (lookup === "pending") mockUseVoucherPriceInfos.mockReturnValue({ isLoading: true, isPending: true });
    if (lookup === "failed") mockUseVoucherPriceInfos.mockReturnValue({ isError: true });
    render(<ContractCreationPage />);
    expect(useFormStore.getState()).toMatchObject({
      fullPrice: "120000", grant: "65000", actualPrice: "55000", pricesManuallyEdited: true,
    });
    next(); next();
    priceInputs().forEach((input, index) => {
      expect(input).toBeEnabled();
      expect(input).toHaveValue(["120,000", "65,000", "55,000"][index]);
    });

    if (lookup === "cached") {
      fireEvent.change(input("selection-card_duration-select"), { target: { value: "10" } });
      expect(useFormStore.getState()).toMatchObject({
        voucherDuration: "10", fullPrice: "200000", grant: "100000", actualPrice: "100000",
      });
    }
  });

  it.each(["reset", "client prefill", "contract prefill"])("uses table prices for the next contract after %s", async (entry) => {
    const { default: ContractCreationPage } = await import("./page");
    const view = render(<ContractCreationPage />);
    selectStoredClient();
    next(); next();
    fireEvent.change(priceInputs()[0], { target: { value: "120000" } });
    view.unmount();
    const store = useFormStore.getState();
    expect(store.pricesManuallyEdited).toBe(true);

    if (entry === "client prefill") {
      store.prefillFromClient({ id: 8, name: "이산모", type: "A가1형", duration: 5, startDate: "2026-12-28" });
    } else if (entry === "contract prefill") {
      store.prefillFromContract({ clientId: 8, voucherType: "A가1형", voucherDuration: "5", startDate: "2026-12-28" });
    } else {
      store.resetAll();
      store.setStartDate("2026-12-28");
      store.setVoucherType("A가1형");
      store.setVoucherDuration("5");
    }
    expect(useFormStore.getState().pricesManuallyEdited).toBe(false);
    render(<ContractCreationPage />);
    expect(useFormStore.getState()).toMatchObject({ fullPrice: "100000", grant: "50000", actualPrice: "50000" });
  });

  it("keeps prefilled amounts when a start date edit changes the table year", async () => {
    useFormStore.getState().prefillFromContract({
      startDate: "261228", endDate: "270105", voucherType: "A가1형", voucherDuration: "5",
      fullPrice: "90000", grant: "60000", actualPrice: "30000",
    });
    await renderPage();
    expect(mockUseVoucherPriceInfos).toHaveBeenLastCalledWith("A가1형", 2026);

    fireEvent.change(input("card_start-date-input"), { target: { value: "2027-01-04" } });

    expect(mockUseVoucherPriceInfos).toHaveBeenLastCalledWith("A가1형", 2027);
    expect(useFormStore.getState()).toMatchObject({ fullPrice: "90000", grant: "60000", actualPrice: "30000" });
  });

  it("refills the voucher amounts when the same client is selected again", async () => {
    await renderPage();
    selectStoredClient();
    const amounts = { fullPrice: "100000", grant: "50000", actualPrice: "50000" };
    expect(useFormStore.getState()).toMatchObject(amounts);

    selectStoredClient();

    expect(useFormStore.getState()).toMatchObject(amounts);
  });

  it("refills the voucher amounts when two clients use the same price row", async () => {
    const firstClient = mockClients![0]!;
    await renderPage();
    selectStoredClient();
    const amounts = { fullPrice: "100000", grant: "50000", actualPrice: "50000" };
    expect(useFormStore.getState()).toMatchObject(amounts);

    mockClients = [{ ...firstClient, id: 8, name: "두 번째 고객" }];
    selectStoredClient();

    expect(useFormStore.getState()).toMatchObject({ clientId: 8, ...amounts });
  });

  it.each(["stored", "hand-edited"])("clears the previous client's %s amounts when the next lookup fails", async (origin) => {
    const storedAmounts = { fullPrice: "90000", grant: "60000", actualPrice: "30000" };
    mockClients = [makeClient(storedAmounts)];
    mockUseVoucherPriceInfos.mockReturnValue({ isError: true });
    await renderPage();
    selectStoredClient();
    expect(useFormStore.getState()).toMatchObject(storedAmounts);

    if (origin === "hand-edited") {
      next(); next();
      fireEvent.change(input("price-card_full-price-input"), { target: { value: "120000" } });
      fireEvent.change(input("price-card_grant-input"), { target: { value: "80000" } });
      fireEvent.change(input("price-card_actual-price-input"), { target: { value: "40000" } });
      expect(useFormStore.getState()).toMatchObject({ fullPrice: "120000", grant: "80000", actualPrice: "40000" });
      fireEvent.click(screen.getByRole("button", { name: "이전" }));
      fireEvent.click(screen.getByRole("button", { name: "이전" }));
    }

    mockClients = [makeClient({ id: 8, fullPrice: null, grant: null, actualPrice: null })];
    selectStoredClient();

    expect(useFormStore.getState()).toMatchObject({ clientId: 8, fullPrice: "", grant: "", actualPrice: "" });
  });

  it("clears the old auto-filled grant when the new year's row has a null grant", async () => {
    const pricesWithoutGrant = [{ ...prices2027[0], grant: null }];
    mockUseVoucherPriceInfos.mockImplementation((_type: string, year: number) => ({
      data: year === 2026 ? mockPriceInfos : pricesWithoutGrant,
    }));
    await renderOnStep(3);
    expect(useFormStore.getState().grant).toBe("50000");

    fireEvent.change(reviewStartDate(), { target: { value: "2027-01-04" } });

    expect(mockUseVoucherPriceInfos).toHaveBeenLastCalledWith("A가1형", 2027);
    expect(useFormStore.getState()).toMatchObject({ fullPrice: "110000", grant: "", actualPrice: "55000" });
  });

  it("returns from submit to the voucher step without sending anything after a failed lookup", async () => {
    const { default: ContractCreationPage } = await import("./page");
    const view = render(<ContractCreationPage />);
    selectStoredClient();
    next(); next(); next();
    expect(useFormStore.getState().fullPrice).toBe("100000");

    mockUseVoucherPriceInfos.mockReturnValue({ isError: true });
    view.rerender(<ContractCreationPage />);
    expect(screen.getByRole("button", { name: "계약서 생성" })).toBeEnabled();
    await act(async () => submit());

    expect(mockCreateClient).not.toHaveBeenCalled();
    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(mockDispatchHeadless).not.toHaveBeenCalled();
    expect(yearSelect()).toBeVisible();
  });

  it("requests January's current-year rows for an undated client after a 2026 client", async () => {
    await renderPage();
    selectStoredClient();
    expect(mockUseVoucherPriceInfos).toHaveBeenLastCalledWith("A가1형", 2026);

    mockClients = [makeClient({ id: 8, startDate: null, endDate: null })];
    selectStoredClient();

    expect(mockUseVoucherPriceInfos).toHaveBeenLastCalledWith("A가1형", 2027);
    expect(useFormStore.getState()).toMatchObject({ clientId: 8, startDate: "", endDate: "" });
  });

  it("keeps submit enabled while the new year's rows are pending after a manual amount edit", async () => {
    await renderPage();
    selectStoredClient();
    next(); next();
    fireEvent.change(input("price-card_full-price-input"), { target: { value: "120000" } });
    next();

    mockUseVoucherPriceInfos.mockReturnValue({ isLoading: true, isPending: true });
    fireEvent.change(reviewStartDate(), { target: { value: "2027-01-04" } });

    expect(mockUseVoucherPriceInfos).toHaveBeenLastCalledWith("A가1형", 2027);
    expect(useFormStore.getState().fullPrice).toBe("120000");
    expect(screen.getByRole("button", { name: "계약서 생성" })).toBeEnabled();
  });

  it("submits hand-entered voucher amounts while the new year's rows are pending", async () => {
    await renderOnStep(0);
    next(); next();
    fireEvent.change(priceInputs()[0], { target: { value: "120000" } });
    next();
    mockUseVoucherPriceInfos.mockReturnValue({ isLoading: true, isPending: true });
    fireEvent.change(reviewStartDate(), { target: { value: "2027-01-04" } });
    fireEvent.click(screen.getByRole("button", { name: "이전" }));
    priceInputs().forEach((input, index) => {
      expect(input).toBeEnabled();
      expect(input).toHaveValue(["120,000", "50,000", "50,000"][index]);
    });

    next();
    expect(screen.getByRole("button", { name: "계약서 생성" })).toBeEnabled();
    submit();
    const dialog = await screen.findByRole("dialog", { name: DIFF_TITLE });
    fireEvent.click(within(dialog).getByRole("button", { name: CONTRACT_ONLY }));
    await waitFor(() => expect(mockDispatchHeadless.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
      startDate: "2027-01-04", fullPrice: "120000", grant: "50000", actualPrice: "50000",
    })));
  });

  it.each(["2025", "2027"])("resolves the year again after an external form reset with %s picked", async (pickedYear) => {
    await renderPage();
    selectStoredClient();
    next(); next();
    fireEvent.change(yearSelect(), { target: { value: pickedYear } });
    expect(yearSelect()).toHaveValue(pickedYear);

    act(() => {
      useFormStore.getState().resetAll();
      useFormStore.getState().setStartDate("2026-12-14");
    });

    expect(yearSelect()).toHaveValue("2026");
    act(() => {
      useFormStore.getState().setVoucherType("A가1형");
      useFormStore.getState().setStartDate("2027-01-04");
    });
    expect(yearSelect()).toHaveValue("2027");
  });
});

describe("mobile contract form - prices belong to the current contract and client", () => {
  const storedAmounts = { fullPrice: "100,000", grant: "50,000", actualPrice: "50,000" };
  const handEditedAmounts = { ...storedAmounts, fullPrice: "120000" };
  const nextYearAmounts = { fullPrice: "110000", grant: "60000", actualPrice: "50000" };
  const currentRows = [{ duration: 5, ...nextYearAmounts }];

  const clientNameInput = () => within(field("mobile_contracts-new_client_name-field")).getByRole("combobox");

  function prefillStoredClient() {
    const client = makeClient(storedAmounts);
    mockClients = [client];
    useFormStore.getState().prefillFromContract({
      clientId: client.id,
      name: client.name,
      phone: client.phone ?? "",
      birthday: client.birthday ?? "",
      address: client.address ?? "",
      startDate: STORED_START,
      endDate: STORED_END,
      area: "Namdonggu",
      employeeId: EMPLOYEE.id,
      employeeName: EMPLOYEE.name,
      employeePhone: EMPLOYEE.phone,
      voucherType: "A가1형",
      voucherDuration: "5",
      ...storedAmounts,
    });
  }

  async function openStoredContract(editAmount: boolean) {
    prefillStoredClient();
    const { default: ContractCreationPage } = await import("./page");
    const view = render(<ContractCreationPage />);
    next();
    next();
    if (editAmount) {
      fireEvent.change(input("price-card_full-price-input"), { target: { value: "120000" } });
    }
    next();
    return view;
  }

  async function submitStoredContract(editAmount: boolean) {
    submit();
    if (editAmount) {
      fireEvent.click(await screen.findByRole("button", { name: CONTRACT_ONLY }));
    }
    await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
  }

  function mockIframeFallback() {
    mockDispatchHeadless.mockResolvedValueOnce({
      ok: false, reason: "template_navigation_failed", fallbackHint: "iframe",
    });
    mockGenerateDocument.mockResolvedValueOnce({ mode: { type: "01" } });
  }

  function holdHeadlessDispatch() {
    let resolveDispatch: (result: { ok: true; documentId: string; durationMs: number }) => void = () => {
      throw new Error("dispatch was not initialized");
    };
    const pendingDispatch = new Promise<Parameters<typeof resolveDispatch>[0]>((resolve) => {
      resolveDispatch = resolve;
    });
    mockDispatchHeadless.mockReturnValueOnce(pendingDispatch);
    return () => act(async () => resolveDispatch({ ok: true, documentId: "doc-late", durationMs: 1 }));
  }

  async function openNextYearDraft() {
    await renderPage();
    fireEvent.change(clientNameInput(), { target: { value: "새로운 고객" } });
    fireEvent.change(phoneInput(), { target: { value: "01012341234" } });
    fireEvent.change(areaSelect(), { target: { value: "Namdonggu" } });
    fireEvent.change(input("card_start-date-input"), { target: { value: "2027-01-18" } });
    next();
    next();
  }

  beforeEach(() => {
    jest.useFakeTimers({ now: JANUARY_2027 });
    mockUseRealContractComponents = true;
    mockUseVoucherYears.mockReturnValue({ data: [2027, 2026] });
    mockUseVoucherPriceInfos.mockImplementation((_type: string, year: number) => ({
      data: year === 2026 ? mockPriceInfos : currentRows,
    }));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([
    ["stored amounts and the automatic redirect", false, "redirect"],
    ["hand-edited amounts and the automatic redirect", true, "redirect"],
    ["hand-edited amounts and leaving before the redirect", true, "unmount"],
    ["an unknown dispatch outcome and leaving the page", true, "unknown-unmount"],
    ["an unconfirmed signing result and the status button", true, "status"],
  ] as const)("uses 2027 amounts for the next client after %s", async (_scenario, editAmount, exit) => {
    const closesSigningModal = exit === "status";
    if (closesSigningModal) {
      mockIframeFallback();
    } else if (exit === "unknown-unmount") {
      mockDispatchHeadless.mockResolvedValueOnce({ ok: false, outcome: "UNKNOWN" });
    }
    const view = await openStoredContract(editAmount);
    const sentAmounts = editAmount ? handEditedAmounts : storedAmounts;
    await submitStoredContract(editAmount);
    expect(mockDispatchHeadless.mock.calls[0][0]).toMatchObject(sentAmounts);
    expect(useFormStore.getState()).toMatchObject(sentAmounts);
    expect(mockPush).not.toHaveBeenCalled();

    if (closesSigningModal) {
      expect(document.querySelector('[data-component="mobile_contracts-new_progress_modal"]')).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "닫기" }));
      expect(screen.getByRole("button", { name: "계약서 생성" })).toBeDisabled();
    } else if (exit === "unknown-unmount") {
      await waitFor(() => expect(field("mobile_contracts-new_screen_root_submission-alert")).toBeVisible());
      expect(document.querySelector('[data-component="mobile_contracts-new_progress_modal"]')).toBeNull();
    } else {
      expect(field("mobile_contracts-new_progress_modal")).toBeVisible();
    }

    if (exit === "status") {
      fireEvent.click(screen.getByRole("button", { name: "계약 목록에서 상태 확인" }));
      expect(mockPush).toHaveBeenCalledWith("/contracts");
    } else if (exit === "redirect") {
      act(() => jest.advanceTimersByTime(3000));
      expect(mockPush).toHaveBeenCalledWith("/contracts");
    }
    view.unmount();
    expect(useFormStore.getState()).toMatchObject({
      pricesManuallyEdited: false,
      name: "테스트 고객",
      employeeId: EMPLOYEE.id,
      voucherType: "A가1형",
      voucherDuration: "5",
      startDate: STORED_START,
    });

    await renderPage();
    fireEvent.change(clientNameInput(), { target: { value: "새로운 고객" } });
    expect(useFormStore.getState().clientId).toBeNull();
    fireEvent.change(phoneInput(), { target: { value: "01012341234" } });
    fireEvent.change(areaSelect(), { target: { value: "Namdonggu" } });
    fireEvent.change(input("card_start-date-input"), { target: { value: "2027-01-18" } });
    next();
    next();
    next();
    submit();

    await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(2));
    expect(mockDispatchHeadless.mock.calls[1]).toEqual([
      expect.objectContaining({ ...nextYearAmounts, customerName: "새로운 고객", startDate: "2027-01-18" }),
      8,
      expect.any(String),
    ]);
    expect(mockCreateClient).toHaveBeenCalledTimes(1);
    expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining({
      ...nextYearAmounts, name: "새로운 고객", startDate: "2027-01-18",
    }));
  });

  it.each(["adoption", "iframe"])("releases the manual price mark after a successful %s", async (route) => {
    if (route === "adoption") {
      mockDispatchHeadless.mockResolvedValueOnce({
        ok: false, reason: "local_persist_failed", remoteDocumentId: "doc-remote",
      });
      mockAdoptDocument.mockResolvedValueOnce({ documentId: "doc-adopted" });
    } else {
      mockIframeFallback();
    }
    const view = await openStoredContract(true);
    await submitStoredContract(true);
    if (route === "iframe") {
      act(() => jest.advanceTimersByTime(500));
      expect(mockOpenDocument).toHaveBeenCalledTimes(1);
      const { onSuccess } = mockOpenDocument.mock.calls[0][2];
      await act(async () => onSuccess({ code: "-1", document_id: "doc-iframe" }));
    }
    expect(mockStartNavigation).toHaveBeenCalledTimes(1);
    expect(mockPush).not.toHaveBeenCalled();
    expect(useFormStore.getState()).toMatchObject(handEditedAmounts);
    view.unmount();
    await renderPage();
    expect(useFormStore.getState().pricesManuallyEdited).toBe(false);
  });

  it("keeps hand-entered amounts on reopening after a correctable submission failure", async () => {
    mockDispatchHeadless.mockResolvedValueOnce({ ok: false, reason: "template_workflow_config_invalid" });
    const view = await openStoredContract(true);
    await submitStoredContract(true);
    expect(screen.getByRole("alert")).toHaveTextContent("이번 요청에서 계약서를 발송하지 않았어요.");
    expect(screen.getByRole("button", { name: "계약서 생성" })).toBeEnabled();

    view.unmount();
    await renderPage();
    next();
    next();
    expect(input("price-card_full-price-input")).toHaveValue("120,000");
    expect(input("price-card_grant-input")).toHaveValue("50,000");
    expect(input("price-card_actual-price-input")).toHaveValue("50,000");
    expect(useFormStore.getState().pricesManuallyEdited).toBe(true);
  });

  it("uses 2027 amounts after leaving while a hand-edited contract is still being sent", async () => {
    const finishDispatch = holdHeadlessDispatch();
    const view = await openStoredContract(true);
    await submitStoredContract(true);
    expect(mockDispatchHeadless.mock.calls[0][0]).toMatchObject(handEditedAmounts);
    expect(useFormStore.getState().pricesManuallyEdited).toBe(true);

    view.unmount();
    await finishDispatch();
    await openNextYearDraft();
    next();
    submit();

    await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(2));
    expect(mockDispatchHeadless.mock.calls[1][0]).toMatchObject({
      ...nextYearAmounts, customerName: "새로운 고객", startDate: "2027-01-18",
    });
    expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining({
      ...nextYearAmounts, name: "새로운 고객", startDate: "2027-01-18",
    }));
  });

  it("keeps the next draft's manual price and mark when the previous dispatch succeeds late", async () => {
    const finishDispatch = holdHeadlessDispatch();
    const view = await openStoredContract(true);
    await submitStoredContract(true);
    view.unmount();

    await openNextYearDraft();
    fireEvent.change(input("price-card_full-price-input"), { target: { value: "130000" } });
    const newAmounts = { fullPrice: "130000", pricesManuallyEdited: true };
    expect(useFormStore.getState()).toMatchObject(newAmounts);
    const onDraftChange = jest.fn();
    const unsubscribe = useFormStore.subscribe(onDraftChange);
    try {
      await finishDispatch();
      act(() => jest.advanceTimersByTime(3000));

      expect(useFormStore.getState()).toMatchObject(newAmounts);
      expect(input("price-card_full-price-input")).toHaveValue("130,000");
      expect(onDraftChange).not.toHaveBeenCalled();
      expect(mockPush).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  it.each([
    ["sent", "failed lookup"],
    ["sent", "missing row"],
    ["locked", "failed lookup"],
    ["locked", "missing row"],
    ["running", "failed lookup"],
    ["running", "missing row"],
  ] as const)(
    "blocks the next contract after a %s submission and a 2027 %s",
    async (outcome, lookup) => {
      if (outcome === "locked") {
        mockDispatchHeadless.mockResolvedValueOnce({ ok: false, outcome: "UNKNOWN" });
      }
      const finishDispatch = outcome === "running" ? holdHeadlessDispatch() : null;
      const view = await openStoredContract(true);
      await submitStoredContract(true);
      expect(useFormStore.getState()).toMatchObject(handEditedAmounts);
      if (outcome === "sent") {
        act(() => jest.advanceTimersByTime(3000));
        expect(mockPush).toHaveBeenCalledWith("/contracts");
      } else if (outcome === "locked") {
        expect(screen.getByRole("button", { name: "계약서 생성" })).toBeDisabled();
        fireEvent.click(screen.getByRole("button", { name: "계약 목록에서 상태 확인" }));
        expect(mockPush).toHaveBeenCalledWith("/contracts");
      }
      view.unmount();
      await finishDispatch?.();

      const nextYearLookup = lookup === "failed lookup" ? { isError: true } : {
        data: [{ ...currentRows[0], duration: 10 }, { ...currentRows[0], duration: 15 }],
      };
      // The old year's rows have not loaded on reopen, so they cannot replace stale amounts.
      mockUseVoucherPriceInfos.mockImplementation((_type: string, year: number) =>
        year === 2026 ? { isPending: true } : nextYearLookup,
      );
      await openNextYearDraft();
      expect(mockUseVoucherPriceInfos).toHaveBeenLastCalledWith("A가1형", 2027);
      expect(useFormStore.getState().clientId).toBeNull();

      expect(input("price-card_full-price-input")).toHaveValue("");
      expect(input("price-card_grant-input")).toHaveValue("");
      expect(input("price-card_actual-price-input")).toHaveValue("");
      next();
      expect(screen.queryByRole("button", { name: "계약서 생성" })).toBeNull();
      expect(mockDispatchHeadless).toHaveBeenCalledTimes(1);
      expect(mockCreateClient).not.toHaveBeenCalled();
    },
  );

  describe("a failed submission and the progress window", () => {
    const STATUS_BUTTON = "계약 목록에서 상태 확인";
    const UNKNOWN = CONTRACT_OUTCOME_COPY.UNKNOWN;
    const PARTIAL = CONTRACT_OUTCOME_COPY.PARTIALLY_APPLIED;
    const progressWindow = () => document.querySelector('[data-component="mobile_contracts-new_progress_modal"]');
    const submissionAlert = () => field("mobile_contracts-new_screen_root_submission-alert");
    const alertHint = () => document.querySelector(
      '[data-component="mobile_contracts-new_screen_root_submission-alert_hint"]',
    );
    const primaryButton = () => screen.getByRole("button", { name: "계약서 생성" });
    const nothingApplied = () => ({
      isAxiosError: true,
      response: {
        status: 400,
        data: createProblemDetails({
          code: "VALIDATION_FAILED", outcome: "NOT_APPLIED", requestId: "req-not-applied", status: 400,
        }),
      },
    });
    const answer = (result: Record<string, unknown>) => () => {
      mockDispatchHeadless.mockResolvedValueOnce({ ok: false, ...result });
    };
    const adoption = (arrange: () => void) => () => {
      answer({ reason: "local_persist_failed", remoteDocumentId: "doc-remote" })();
      arrange();
    };

    beforeEach(() => {
      mockDispatchHeadless.mockReset().mockResolvedValue({ ok: true, documentId: "doc-1", durationMs: 1 });
      mockAdoptDocument.mockReset();
    });

    async function failSubmission() {
      submit();
      await waitFor(() => expect(submissionAlert()).toBeVisible());
      await waitFor(() => expect(screen.getByRole("button", { name: "이전" })).toBeEnabled());
    }

    it.each([
      ["an UNKNOWN answer", answer({ outcome: "UNKNOWN" }), UNKNOWN, null],
      ["a thrown dispatch", () => {
        mockDispatchHeadless.mockRejectedValueOnce(new Error("socket hang up"));
      }, UNKNOWN, null],
      [
        "a duplicate pending document",
        answer({ reason: "duplicate_pending_document" }),
        UNKNOWN,
        "최근 생성된 진행 중 문서가 있어 계약 목록에서 상태를 확인해 주세요.",
      ],
      [
        "the final fallback",
        answer({ reason: "CLIENT_ASSIGNMENT_REQUIRED" }),
        UNKNOWN,
        null,
      ],
      [
        "an answer that asks for the iframe after an unsafe reason",
        answer({ reason: "provider_timeout", fallbackHint: "iframe" }),
        UNKNOWN,
        "백엔드 자동 처리 시간이 초과됐어요",
      ],
      [
        "an incomplete mirror",
        adoption(() => mockAdoptDocument.mockResolvedValueOnce({
          documentId: "doc-adopted", warnings: ["mirror_sync_failed"],
        })),
        UNKNOWN,
        "전자문서와 PDF 동기화가 완료되지 않았습니다. 계약 목록에서 상태를 확인해 주세요.",
      ],
      [
        "an adopt call that throws a plain error",
        adoption(() => mockAdoptDocument.mockRejectedValueOnce(new Error("socket hang up"))),
        UNKNOWN,
        "전자문서 등록 상태를 확인할 수 없어 계약 목록에서 확인해 주세요.",
      ],
      [
        "an adopt call refused as nothing applied",
        adoption(() => mockAdoptDocument.mockRejectedValueOnce(nothingApplied())),
        UNKNOWN,
        "전자문서 등록 상태를 확인할 수 없어 계약 목록에서 확인해 주세요.",
      ],
      [
        "a partly applied outcome without a remote id",
        answer({ outcome: "PARTIALLY_APPLIED" }),
        PARTIAL,
        null,
      ],
    ])("closes the window and leaves the locked alert reachable after %s", async (_case, arrange, copy, hint) => {
      arrange();
      await openStoredContract(false);
      await failSubmission();

      expect(progressWindow()).toBeNull();
      expect(mockGenerateDocument).not.toHaveBeenCalled();
      const alert = within(submissionAlert());
      expect(alert.getByText(copy.title)).toBeVisible();
      const message = alert.getByText(copy.message, { selector: "p" });
      if (hint === null) {
        expect(alertHint()).toBeNull();
      } else {
        expect(alertHint()).toHaveTextContent(hint);
        expect(message.nextElementSibling).toBe(alertHint());
      }
      expect(primaryButton()).toBeDisabled();
      invokeReactClick(primaryButton());
      expect(mockDispatchHeadless).toHaveBeenCalledTimes(1);
      fireEvent.click(alert.getByRole("button", { name: STATUS_BUTTON }));
      expect(mockPush).toHaveBeenCalledWith("/contracts");
    });

    it("closes the window and allows a retry after a thrown problem that says nothing was applied", async () => {
      const problem = nothingApplied();
      const expected = buildContractSubmissionAlert(problem);
      expect(expected).toMatchObject({ verified: true, locked: false });
      mockDispatchHeadless.mockRejectedValueOnce(problem);
      await openStoredContract(false);
      await failSubmission();

      expect(progressWindow()).toBeNull();
      expect(within(submissionAlert()).getByText(expected.title)).toBeVisible();
      expect(within(submissionAlert()).getByText(expected.message, { selector: "p" })).toBeVisible();
      expect(alertHint()).toBeNull();
      expect(primaryButton()).toBeEnabled();
    });

    it("shows the reason of a failed progress event in the window while the dispatch is pending", async () => {
      const source = { addEventListener: jest.fn(), close: jest.fn() };
      jest.mocked(openAuthenticatedEventSource).mockResolvedValueOnce(source as unknown as EventSource);
      const release = holdHeadlessDispatch();
      await openStoredContract(false);
      submit();
      await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));

      const listener = source.addEventListener.mock.calls.find(([type]) => type === "progress")![1];
      act(() => listener({ data: JSON.stringify({ step: "failed", reason: "CLIENT_ASSIGNMENT_REQUIRED" }) }));

      expect(progressWindow()).toHaveTextContent("고객의 제공인력 배정을 먼저 저장한 뒤 다시 시도해 주세요.");
      await release();
    });

    it("keeps the window until the redirect after a success", async () => {
      await openStoredContract(false);
      submit();
      await waitFor(() => expect(mockStartNavigation).toHaveBeenCalledTimes(1));
      expect(progressWindow()).toBeVisible();
      act(() => jest.advanceTimersByTime(3000));
      expect(progressWindow()).toBeNull();
      expect(mockPush).toHaveBeenCalledWith("/contracts");
    });

    it("shows no hint in the alert after a known template failure", async () => {
      answer({ reason: "template_workflow_config_invalid" })();
      await openStoredContract(false);
      await failSubmission();

      expect(progressWindow()).toBeNull();
      expect(alertHint()).toBeNull();
    });

    it("shows no hint in the alert after the iframe fallback reports an error", async () => {
      mockIframeFallback();
      await openStoredContract(false);
      submit();
      await waitFor(() => expect(mockGenerateDocument).toHaveBeenCalledTimes(1));
      await act(async () => { jest.advanceTimersByTime(500); });
      expect(mockOpenDocument).toHaveBeenCalledTimes(1);
      act(() => mockOpenDocument.mock.calls[0][2].onError({}));

      expect(submissionAlert()).toBeVisible();
      expect(progressWindow()).toBeNull();
      expect(alertHint()).toBeNull();
    });
  });

  it("keeps the manual draft when leaving with the client difference question open", async () => {
    const view = await openStoredContract(true);
    submit();
    expect(await screen.findByRole("dialog", { name: DIFF_TITLE })).toBeVisible();
    expect(mockCreateClient).not.toHaveBeenCalled();
    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(mockDispatchHeadless).not.toHaveBeenCalled();

    view.unmount();
    expect(mockToast).not.toHaveBeenCalled();
    await renderPage();

    expect(useFormStore.getState()).toMatchObject({ ...handEditedAmounts, pricesManuallyEdited: true });
  });

  async function openManualContract() {
    const view = await openStoredContract(true);
    for (let step = 0; step < 3; step += 1) {
      fireEvent.click(screen.getByRole("button", { name: "이전" }));
    }
    fireEvent.change(clientNameInput(), { target: { value: "새로운 고객" } });
    fireEvent.change(phoneInput(), { target: { value: "01012341234" } });
    fireEvent.change(areaSelect(), { target: { value: "Namdonggu" } });
    next();
    next();
    next();
    return view;
  }

  it("keeps the manual draft when leaving with the duplicate phone question open", async () => {
    mockCreateClient.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 409, data: { code: "CLIENT_PHONE_ALREADY_REGISTERED" } },
    });
    const view = await openManualContract();
    submit();
    expect(await screen.findByText("이미 같은 전화번호의 고객이 있습니다. 기존 고객으로 계약을 진행할까요?")).toBeVisible();
    expect(mockCreateClient).toHaveBeenCalledTimes(1);
    expect(mockDispatchHeadless).not.toHaveBeenCalled();

    view.unmount();
    expect(mockToast).not.toHaveBeenCalled();
    await renderPage();

    expect(useFormStore.getState()).toMatchObject({ ...handEditedAmounts, pricesManuallyEdited: true });
  });

  it("keeps the reopened draft unselected when the previous client creation resolves late", async () => {
    let resolveClient!: (client: { id: number }) => void;
    mockCreateClient.mockReturnValueOnce(new Promise<{ id: number }>((resolve) => {
      resolveClient = resolve;
    }));
    const view = await openManualContract();
    submit();
    await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(1));
    view.unmount();

    await openNextYearDraft();
    expect(useFormStore.getState().clientId).toBeNull();
    await act(async () => resolveClient({ id: 99 }));

    expect(useFormStore.getState().clientId).toBeNull();
  });

  it("does not redirect from the next screen after leaving during the success delay", async () => {
    const view = await openStoredContract(true);
    await submitStoredContract(true);
    expect(mockStartNavigation).toHaveBeenCalledTimes(1);
    expect(mockPush).not.toHaveBeenCalled();

    view.unmount();
    act(() => jest.advanceTimersByTime(3000));

    expect(mockPush).not.toHaveBeenCalled();
  });

  it("keeps manually typed zeros when typing over a client with no registered amounts", async () => {
    mockClients = [makeClient({ fullPrice: null, grant: null, actualPrice: null })];
    mockUseVoucherPriceInfos.mockReturnValue({ isError: true });
    await renderPage();
    fireEvent.change(clientNameInput(), { target: { value: mockClients[0].name } });
    fireEvent.click(screen.getByRole("option", { name: /테스트 고객/ }));
    expect(useFormStore.getState().clientId).toBe(mockClients[0].id);
    next();
    next();
    for (const fieldName of ["full-price", "grant", "actual-price"]) {
      fireEvent.change(input(`price-card_${fieldName}-input`), { target: { value: "0" } });
    }
    fireEvent.click(screen.getByRole("button", { name: "이전" }));
    fireEvent.click(screen.getByRole("button", { name: "이전" }));

    fireEvent.change(clientNameInput(), { target: { value: "새로운 고객" } });

    expect(useFormStore.getState()).toMatchObject({
      clientId: null, fullPrice: "0", grant: "0", actualPrice: "0", pricesManuallyEdited: true,
    });
  });

  it.each(["계약 목록으로 돌아가기", "계약서 생성 닫기"])("clears a locked contract draft when staff press %s", async (button) => {
    mockIframeFallback();
    await openStoredContract(true);
    await submitStoredContract(true);
    fireEvent.click(screen.getByRole("button", { name: "닫기" }));
    expect(screen.getByRole("button", { name: "계약서 생성" })).toBeDisabled();
    expect(useFormStore.getState()).toMatchObject(handEditedAmounts);

    fireEvent.click(screen.getByRole("button", { name: button }));

    expect(mockPush).toHaveBeenCalledWith("/contracts");
    expect(useFormStore.getState()).toMatchObject({
      clientId: null,
      name: "",
      phone: "",
      employeeId: null,
      voucherType: "",
      voucherDuration: "",
      fullPrice: "",
      grant: "",
      actualPrice: "",
      startDate: "",
      endDate: "",
      pricesManuallyEdited: false,
    });
  });

  it.each(["typing", "manual entry"])("replaces the selected client's registered prices after %s", async (action) => {
    prefillStoredClient();
    mockUseVoucherPriceInfos.mockReturnValue({ data: currentRows });
    await renderPage();
    expect(useFormStore.getState()).toMatchObject(storedAmounts);
    act(() => useFormStore.getState().setFullPrice("0100000"));
    if (action === "manual entry") {
      fireEvent.focus(clientNameInput());
      fireEvent.click(screen.getByRole("option", { name: /직접 입력으로 진행/ }));
      act(() => jest.advanceTimersByTime(100));
    } else {
      fireEvent.change(clientNameInput(), { target: { value: "새로운 고객" } });
    }
    expect(useFormStore.getState()).toMatchObject({
      ...nextYearAmounts, clientId: null, pricesManuallyEdited: false,
      voucherType: "A가1형", voucherDuration: "5", startDate: STORED_START, endDate: STORED_END,
    });
  });

  it("refills the current cached row when clearing registered prices without a manual mark", async () => {
    const client = makeClient(storedAmounts);
    mockClients = [client];
    useFormStore.getState().prefillFromClient(client);
    await renderPage();
    expect(useFormStore.getState()).toMatchObject({
      fullPrice: "100000", grant: "50000", actualPrice: "50000", pricesManuallyEdited: false,
    });

    fireEvent.change(clientNameInput(), { target: { value: "새로운 고객" } });
    expect(useFormStore.getState()).toMatchObject({
      fullPrice: "100000", grant: "50000", actualPrice: "50000", clientId: null, pricesManuallyEdited: false,
    });
  });

  it.each(["failed lookup", "missing row"])("leaves the prices empty and blocks creation after clearing the client with a %s", async (lookup) => {
    prefillStoredClient();
    mockUseVoucherPriceInfos.mockReturnValue(lookup === "failed lookup" ? { isError: true } : { data: [] });
    await renderPage();
    expect(useFormStore.getState()).toMatchObject(storedAmounts);
    fireEvent.change(clientNameInput(), { target: { value: "새로운 고객" } });
    fireEvent.change(phoneInput(), { target: { value: "01012341234" } });
    fireEvent.change(areaSelect(), { target: { value: "Namdonggu" } });
    next();
    next();

    expect(input("price-card_full-price-input")).toHaveValue("");
    expect(input("price-card_grant-input")).toHaveValue("");
    expect(input("price-card_actual-price-input")).toHaveValue("");
    expect(useFormStore.getState().pricesManuallyEdited).toBe(false);
    next();
    expect(screen.queryByRole("button", { name: "계약서 생성" })).toBeNull();
    expect(mockDispatchHeadless).not.toHaveBeenCalled();
    expect(mockCreateClient).not.toHaveBeenCalled();
  });

  it("keeps all amounts when typing over the selected client after editing one amount", async () => {
    await openStoredContract(true);
    for (let step = 0; step < 3; step += 1) {
      fireEvent.click(screen.getByRole("button", { name: "이전" }));
    }
    fireEvent.change(clientNameInput(), { target: { value: "새로운 고객" } });
    expect(useFormStore.getState()).toMatchObject({
      ...handEditedAmounts, clientId: null, pricesManuallyEdited: true,
    });
  });
});

describe("mobile contract form - registered-value hints and stored placeholders", () => {
  it("shows the hint at the right of the phone label row only while it differs from the stored number", async () => {
    await renderOnStep(0);

    expect(phoneInput()).toHaveValue("010-5555-6666");
    expect(hintIn(PHONE_FIELD)).toBeNull();

    fireEvent.change(phoneInput(), { target: { value: "01099990000" } });
    const hint = hintIn(PHONE_FIELD);
    expect(hint).toHaveTextContent(DIFF_HINT);
    expect(hint).toHaveClass("tone_ok");
    expect(phoneInput()).toHaveAttribute("aria-describedby", hint?.id);

    fireEvent.change(phoneInput(), { target: { value: "01055556666" } });
    expect(hintIn(PHONE_FIELD)).toBeNull();
    expect(phoneInput()).not.toHaveAttribute("aria-describedby");
  });

  it("shows the stored value as the placeholder, with no hint, when a prefilled input is cleared", async () => {
    await renderOnStep(0);

    fireEvent.change(phoneInput(), { target: { value: "" } });
    fireEvent.change(addressInput(), { target: { value: "" } });

    expect(phoneInput()).toHaveAttribute("placeholder", "010-5555-6666");
    expect(addressInput()).toHaveAttribute("placeholder", "인천시 남동구");
    expect(hintIn(PHONE_FIELD)).toBeNull();
    expect(hintIn(ADDRESS_FIELD)).toBeNull();
  });

  it("selects the stored area for real, keeps the empty option as 선택하세요, and hints once a different area is picked", async () => {
    await renderPage();
    fireEvent.click(screen.getByRole("button", { name: "기존 고객 선택" }));

    expect(areaSelect()).toHaveValue("Namdonggu");
    expect(within(areaSelect()).getAllByRole("option")[0]).toHaveTextContent("선택하세요");
    expect(hintIn(AREA_FIELD)).toBeNull();

    fireEvent.change(areaSelect(), { target: { value: "Seogu" } });
    expect(hintIn(AREA_FIELD)).toHaveTextContent(DIFF_HINT);
  });

  it("does not hint on a field the stored client left empty", async () => {
    mockClients = [makeClient({ address: null })];
    await renderOnStep(0);

    fireEvent.change(addressInput(), { target: { value: "서울시 강남구" } });

    expect(hintIn(ADDRESS_FIELD)).toBeNull();
    expect(addressInput()).toHaveAttribute("placeholder", "서울시 강남구...");
  });

  it("shows no hints and the original placeholders for a new client and after the client is cleared", async () => {
    await renderPage();
    expect(phoneInput()).toHaveAttribute("placeholder", "010-1234-5678");

    fireEvent.click(screen.getByRole("button", { name: "기존 고객 선택" }));
    fireEvent.change(phoneInput(), { target: { value: "01099990000" } });
    expect(hintIn(PHONE_FIELD)).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "고객 선택 해제" }));
    fireEvent.change(phoneInput(), { target: { value: "" } });
    expect(phoneInput()).toHaveAttribute("placeholder", "010-1234-5678");
    fireEvent.change(phoneInput(), { target: { value: "01099990000" } });
    expect(hintIn(PHONE_FIELD)).toBeNull();
  });

  it("hints on staff only when the stored client had one and shows the stored name as the placeholder", async () => {
    await renderOnStep(0);
    next();

    expect(screen.getByTestId("employee-autocomplete")).toHaveAttribute("data-placeholder", EMPLOYEE.name);
    expect(document.querySelector('[data-slot="registered-value-diff-hint"]')).toBeNull();
  });

  it("hints on the contract dates and keeps the stored date as placeholder on the period step", async () => {
    await renderOnStep(3);

    expect(hintIn(START_FIELD)).toBeNull();
    fireEvent.change(screen.getByLabelText(/시작일/), { target: { value: "20260911" } });
    expect(hintIn(START_FIELD)).toHaveTextContent(DIFF_HINT);
    expect(hintIn(END_FIELD)).not.toBeNull();

    fireEvent.change(screen.getByLabelText(/종료일/), { target: { value: "" } });
    expect(hintIn(END_FIELD)).toBeNull();
    expect(screen.getByLabelText(/종료일/)).toHaveAttribute("placeholder", STORED_END);
  });
});

describe("mobile contract form - validation messages share the label-row slot", () => {
  it("swaps the green end-date hint for the grey format hint, then the red error after leaving, without role=alert", async () => {
    await renderOnStep(3);
    const endInput = screen.getByLabelText(/종료일/);

    fireEvent.change(endInput, { target: { value: "20260930" } });
    expect(endInput).toHaveValue("2026-09-30");
    expect(hintIn(END_FIELD)).not.toBeNull();
    expect(errorIn(END_FIELD)).toBeNull();

    fireEvent.focus(endInput);
    fireEvent.change(endInput, { target: { value: "2609" } });
    expect(formatHintIn(END_FIELD)).toHaveTextContent("YYYY-MM-DD 형식");
    expect(errorIn(END_FIELD)).toBeNull();
    expect(endInput).not.toHaveAttribute("aria-invalid");

    fireEvent.blur(endInput);
    const error = errorIn(END_FIELD);
    expect(error).toHaveTextContent("YYYY-MM-DD로 입력해 주세요");
    expect(error).toHaveClass("tone_error");
    expect(error).toHaveAttribute("data-testid", "contract-creation-date-range-error");
    expect(error).not.toHaveAttribute("role");
    expect(error).toHaveAttribute("aria-live", "polite");
    expect(hintIn(END_FIELD)).toBeNull();
    expect(formatHintIn(END_FIELD)).toBeNull();
    expect(endInput).toHaveAttribute("aria-invalid", "true");
    expect(endInput).toHaveAttribute("aria-describedby", error?.id);
    expect(screen.queryByRole("alert")).toBeNull();

    fireEvent.change(endInput, { target: { value: "20260930" } });
    expect(errorIn(END_FIELD)).toBeNull();
    expect(hintIn(END_FIELD)).not.toBeNull();
    expect(endInput).not.toHaveAttribute("aria-invalid");
  });

  it("shows a grey format hint while the birthday is being typed and the red error once it is left", async () => {
    await renderOnStep(0);
    const birthday = input("card_birthday-input");

    fireEvent.change(birthday, { target: { value: "19580404" } });
    expect(birthday).toHaveValue("1958-04-04");
    expect(hintIn(BIRTHDAY_FIELD)).not.toBeNull();

    fireEvent.focus(birthday);
    fireEvent.change(birthday, { target: { value: "195813" } });
    expect(birthday).toHaveValue("1958-13");
    expect(formatHintIn(BIRTHDAY_FIELD)).toHaveTextContent("YYYY-MM-DD 형식");
    expect(errorIn(BIRTHDAY_FIELD)).toBeNull();

    fireEvent.blur(birthday);
    const error = errorIn(BIRTHDAY_FIELD);
    expect(error).toHaveTextContent("YYYY-MM-DD로 입력해 주세요");
    expect(hintIn(BIRTHDAY_FIELD)).toBeNull();
    expect(birthday).toHaveAttribute("aria-invalid", "true");
    expect(birthday).toHaveAttribute("aria-describedby", error?.id);

    fireEvent.change(birthday, { target: { value: "19580404" } });
    expect(errorIn(BIRTHDAY_FIELD)).toBeNull();
    expect(hintIn(BIRTHDAY_FIELD)).not.toBeNull();
  });

  it("rejects a birthday that does not exist or lies in the future with a short message", async () => {
    await renderOnStep(0);
    const birthday = input("card_birthday-input");

    fireEvent.change(birthday, { target: { value: "19580231" } });
    expect(errorIn(BIRTHDAY_FIELD)).toHaveTextContent("존재하지 않는 날짜예요");

    fireEvent.change(birthday, { target: { value: "29990101" } });
    expect(errorIn(BIRTHDAY_FIELD)).toHaveTextContent("미래 날짜는 입력할 수 없어요");
  });
});

describe("mobile contract form - confirm before writing form edits back to the client", () => {
  it("lists the changed phone and, for 계약서에만 반영, dispatches with the new phone without updating the client", async () => {
    await renderOnStep(0);
    fireEvent.change(phoneInput(), { target: { value: "01099990000" } });
    next(); next(); next();
    submit();

    const dialog = await screen.findByRole("dialog", { name: DIFF_TITLE });
    expect(dialog).toHaveTextContent("계약서에 입력한 내용이 저장된 고객 정보와 달라요. 고객 정보도 함께 수정할까요?");
    const row = within(dialog).getByText("연락처").parentElement as HTMLElement;
    expect(row.querySelector("del")).toHaveTextContent("010-5555-6666");
    expect(row.querySelector("strong")).toHaveTextContent("010-9999-0000");
    expect(within(dialog).queryByText("주소")).toBeNull();
    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(mockDispatchHeadless).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: CONTRACT_ONLY }));
    await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(mockDispatchHeadless.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ customerContact: "010-9999-0000" }));
    expect(mockDispatchHeadless.mock.calls[0]?.[1]).toBe(7);
  });

  it("updates the client with the new phone and then dispatches for 고객 정보도 수정", async () => {
    await renderOnStep(0);
    fireEvent.change(phoneInput(), { target: { value: "01099990000" } });
    next(); next(); next();
    submit();

    fireEvent.click(within(await screen.findByRole("dialog", { name: DIFF_TITLE })).getByRole("button", { name: UPDATE_CLIENT }));

    await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expect(mockUpdateClient.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
      id: 7,
      dto: expect.objectContaining({ phone: "010-9999-0000", startDate: STORED_START, endDate: STORED_END }),
    }));
    expect(mockUpdateClient.mock.invocationCallOrder[0]).toBeLessThan(mockDispatchHeadless.mock.invocationCallOrder[0] ?? 0);
    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["dashboard", "due"] });
  });

  it("sends the end date the client was loaded with as expectedEndDate so a moved end date is refused, not overwritten", async () => {
    mockClients = [makeClient({ startDate: `${STORED_START}T00:00:00.000Z`, endDate: `${STORED_END}T00:00:00.000Z` })];
    await renderOnStep(0);
    fireEvent.change(phoneInput(), { target: { value: "01099990000" } });
    next(); next(); next();
    submit();

    fireEvent.click(within(await screen.findByRole("dialog", { name: DIFF_TITLE })).getByRole("button", { name: UPDATE_CLIENT }));

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(getUpdateDto()).toEqual(expect.objectContaining({ endDate: STORED_END, expectedEndDate: STORED_END }));
  });

  it("does not send expectedEndDate when a finalized client's update leaves the period out", async () => {
    mockClients = [makeClient({ serviceRecordPeriodLocked: true })];
    await renderOnStep(0);
    fireEvent.change(phoneInput(), { target: { value: "01099990000" } });
    next(); next(); next();
    submit();

    fireEvent.click(within(await screen.findByRole("dialog", { name: DIFF_TITLE })).getByRole("button", { name: UPDATE_CLIENT }));

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(getUpdateDto()).not.toHaveProperty("expectedEndDate");
  });

  it("does not ask, and skips the no-op client update, when nothing differs", async () => {
    await renderOnStep(3);
    submit();

    await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("persists only the staff assignment for 계약서에만 반영 when the stored client has no primary employee", async () => {
    mockClients = [makeClient({ primaryEmployee: null })];
    await renderOnStep(0);
    next();
    fireEvent.click(screen.getByTestId("employee-autocomplete"));
    next(); next();
    submit();

    const dialog = await screen.findByRole("dialog", { name: DIFF_TITLE });
    expect(within(dialog).getByText("제공인력 1")).toBeInTheDocument();
    expect(within(dialog).getByText("(없음)")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: CONTRACT_ONLY }));

    await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expect(mockUpdateClient).toHaveBeenCalledWith({
      id: 7,
      dto: { primaryEmployeeId: EMPLOYEE.id, secondaryEmployeeId: null },
    });
  });

  it("leaves the period out of the client update for a finalized client and says so in the dialog", async () => {
    mockClients = [makeClient({ serviceRecordPeriodLocked: true })];
    await renderOnStep(0);
    fireEvent.change(phoneInput(), { target: { value: "01099990000" } });
    next(); next(); next();
    fireEvent.change(screen.getByLabelText(/시작일/), { target: { value: "20260911" } });
    submit();

    const dialog = await screen.findByRole("dialog", { name: DIFF_TITLE });
    expect(within(dialog).getByText("시작일")).toBeInTheDocument();
    expect(within(dialog).getByText(PERIOD_LOCKED_NOTE)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: UPDATE_CLIENT }));

    await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
    const dto = getUpdateDto();
    expect(dto).toEqual(expect.objectContaining({ phone: "010-9999-0000" }));
    expect(dto).not.toHaveProperty("startDate");
    expect(dto).not.toHaveProperty("endDate");
    expect(dto).not.toHaveProperty("duration");
    expect(mockDispatchHeadless.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ startDate: "2026-09-11" }));
  });

  it("omits the period note when a finalized client's period is unchanged", async () => {
    mockClients = [makeClient({ serviceRecordPeriodLocked: true })];
    await renderOnStep(0);
    fireEvent.change(phoneInput(), { target: { value: "01099990000" } });
    next(); next(); next();
    submit();

    const dialog = await screen.findByRole("dialog", { name: DIFF_TITLE });
    expect(within(dialog).queryByText(PERIOD_LOCKED_NOTE)).toBeNull();
  });

  it("sends nothing when the dialog is dismissed and lets the user submit again", async () => {
    await renderOnStep(0);
    fireEvent.change(phoneInput(), { target: { value: "01099990000" } });
    next(); next(); next();
    submit();

    const dialog = await screen.findByRole("dialog", { name: DIFF_TITLE });
    fireEvent.keyDown(dialog, { key: "Escape" });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(mockCreateClient).not.toHaveBeenCalled();
    expect(mockDispatchHeadless).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name: "계약서 생성" })).not.toBeDisabled());
  });

  it("asks after the existing-contract confirmation and never shows both modals at once", async () => {
    mockClients = [makeClient({ eDocId: "doc-existing" })];
    await renderOnStep(0);
    fireEvent.change(phoneInput(), { target: { value: "01099990000" } });
    next(); next(); next();
    submit();

    const existing = await screen.findByRole("dialog", { name: "계약서 재생성 확인" });
    expect(screen.queryByRole("dialog", { name: DIFF_TITLE })).toBeNull();
    expect(mockUpdateClient).not.toHaveBeenCalled();

    fireEvent.click(within(existing).getByRole("button", { name: "생성" }));
    await screen.findByRole("dialog", { name: DIFF_TITLE });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "계약서 재생성 확인" })).toBeNull());
    expect(mockDispatchHeadless).not.toHaveBeenCalled();
  });

  it("does not ask again when the same values are resubmitted after 계약서에만 반영", async () => {
    mockDispatchHeadless
      .mockResolvedValueOnce({ ok: false, reason: "template_workflow_config_unavailable", failedStep: "client-started", durationMs: 1 })
      .mockResolvedValueOnce({ ok: true, documentId: "doc-retried", durationMs: 1 });
    await renderOnStep(0);
    fireEvent.change(phoneInput(), { target: { value: "01099990000" } });
    next(); next(); next();
    submit();
    fireEvent.click(within(await screen.findByRole("dialog", { name: DIFF_TITLE })).getByRole("button", { name: CONTRACT_ONLY }));

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("이번 요청에서 계약서를 발송하지 않았어요."));
    await waitFor(() => expect(screen.getByRole("button", { name: "계약서 생성" })).not.toBeDisabled());
    submit();

    await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("never asks for a new client that is auto-registered in the same submit", async () => {
    await renderPage();
    fireEvent.change(document.getElementById("contract-create-client-name") as HTMLInputElement, {
      target: { value: "새로운 고객" },
    });
    fireEvent.click(screen.getByRole("button", { name: "직접 입력" }));
    fireEvent.change(phoneInput(), { target: { value: "01012341234" } });
    fireEvent.change(areaSelect(), { target: { value: "Namdonggu" } });
    expect(document.querySelector('[data-slot="registered-value-diff-hint"]')).toBeNull();
    expect(phoneInput()).toHaveAttribute("placeholder", "010-1234-5678");
    next();
    fireEvent.click(screen.getByTestId("employee-autocomplete"));
    next();
    fireEvent.change(field("mobile_contracts-new_screen_root_page_root_form-scroll_selection-card_type-select"), {
      target: { value: "A가1형" },
    });
    fireEvent.change(field("mobile_contracts-new_screen_root_page_root_form-scroll_selection-card_duration-select"), {
      target: { value: "5" },
    });
    next();
    fireEvent.change(screen.getByLabelText(/시작일/), { target: { value: "20260910" } });
    submit();

    await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mockCreateClient).toHaveBeenCalledTimes(1);
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });
});

// 고객 상세의 "계약서 생성"은 client-detail-controller가 prefillFromContract로 스토어를 채운 뒤 이 페이지로 와요.
// 고객 선택 핸들러를 거치지 않으니 저장값은 /clients 목록의 고객 레코드에서 읽어야 해요.
describe("mobile contract form - entering with a prefilled store (client detail)", () => {
  function prefillLikeClientDetail(client: Client) {
    useFormStore.getState().prefillFromContract({
      clientId: client.id,
      name: client.name,
      phone: client.phone ?? "",
      birthday: client.birthday ?? "",
      address: client.address ?? "",
      employeeId: EMPLOYEE.id,
      employeeName: EMPLOYEE.name,
      employeePhone: EMPLOYEE.phone,
      employee2Id: client.secondaryEmployee?.id ?? null,
      employee2Name: client.secondaryEmployee?.name ?? "",
      employee2Phone: client.secondaryEmployee?.phone ?? "",
      startDate: (client.startDate ?? "").slice(0, 10),
      endDate: (client.endDate ?? "").slice(0, 10),
      fullPrice: client.fullPrice ?? "",
      grant: client.grant ?? "",
      actualPrice: client.actualPrice ?? "",
      voucherType: client.type ?? "",
      voucherDuration: client.duration != null ? String(client.duration) : "",
      area: "",
    });
  }

  it("keeps the prefilled client's stored end date when a cached row fills in the missing duration", async () => {
    mockUseVoucherYears.mockReturnValue({ data: [2027, 2026] });
    const client = makeClient({ startDate: "2027-01-04", endDate: "2027-01-11", duration: null });
    mockClients = [client];
    prefillLikeClientDetail(client);
    expect(useFormStore.getState().voucherDuration).toBe("");

    await renderOnStep(3, { pickClient: false });

    expect(useFormStore.getState()).toMatchObject({ voucherDuration: "5", endDate: "2027-01-11" });
    expect(input("period-card_end-date-input")).toHaveValue("2027-01-11");
  });

  it("shows no hint until a value really differs, even though the prefill reformatted the dates", async () => {
    // 저장값은 타임스탬프 형식이고, 프리필은 날짜만 남겨요. 계약서 유형은 저장된 값이 그대로 선택돼요.
    mockClients = [makeClient({ startDate: `${STORED_START}T00:00:00.000Z`, endDate: `${STORED_END}T00:00:00.000Z` })];
    prefillLikeClientDetail(mockClients[0] as Client);
    await renderPage();

    expect(phoneInput()).toHaveValue("010-5555-6666");
    expect(document.querySelector('[data-slot="registered-value-diff-hint"]')).toBeNull();
    expect(areaSelect()).toHaveValue("Namdonggu");
    expect(within(areaSelect()).getAllByRole("option")[0]).toHaveTextContent("선택하세요");

    expect(document.querySelector('[data-slot="registered-value-diff-hint"]')).toBeNull();
    next(); next(); next();
    expect(document.querySelector('[data-slot="registered-value-diff-hint"]')).toBeNull();

    submit();
    await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("keeps the stored secondary staff, so an unchanged client is neither asked about nor updated", async () => {
    const secondEmployee = { id: 12, name: "두번째 제공인력", phone: "01077776666", workArea: [] };
    mockEmployees.push(secondEmployee);
    try {
      mockClients = [makeClient({ secondaryEmployee: { id: secondEmployee.id, name: secondEmployee.name, phone: secondEmployee.phone } })];
      prefillLikeClientDetail(mockClients[0] as Client);
      await renderPage();

      expect(useFormStore.getState().employee2Id).toBe(secondEmployee.id);
      expect(useFormStore.getState().showEmployee2).toBe(true);
      fireEvent.change(areaSelect(), { target: { value: "Namdonggu" } });
      next(); next(); next();
      expect(document.querySelector('[data-slot="registered-value-diff-hint"]')).toBeNull();

      submit();
      await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(mockUpdateClient).not.toHaveBeenCalled();
    } finally {
      mockEmployees.pop();
    }
  });

  it("hints on a changed phone, asks on submit, and 계약서에만 반영 skips the client update", async () => {
    prefillLikeClientDetail(makeClient());
    await renderPage();
    fireEvent.change(areaSelect(), { target: { value: "Namdonggu" } });
    fireEvent.change(phoneInput(), { target: { value: "01099990000" } });
    expect(hintIn(PHONE_FIELD)).toHaveTextContent(DIFF_HINT);
    next(); next(); next();
    submit();

    const dialog = await screen.findByRole("dialog", { name: DIFF_TITLE });
    expect(within(dialog).getByText("연락처")).toBeInTheDocument();
    expect(within(dialog).queryByText("제공인력 1")).toBeNull();
    expect(mockUpdateClient).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: CONTRACT_ONLY }));

    await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(mockDispatchHeadless.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ customerContact: "010-9999-0000" }));
  });

  it("takes the finalized flag from the client record, not from the prefilled form values", async () => {
    mockClients = [makeClient({ serviceRecordPeriodLocked: true })];
    prefillLikeClientDetail(mockClients[0] as Client);
    await renderPage();
    fireEvent.change(areaSelect(), { target: { value: "Namdonggu" } });
    fireEvent.change(phoneInput(), { target: { value: "01099990000" } });
    next(); next(); next();
    fireEvent.change(screen.getByLabelText(/시작일/), { target: { value: "20260911" } });
    submit();

    fireEvent.click(within(await screen.findByRole("dialog", { name: DIFF_TITLE })).getByRole("button", { name: UPDATE_CLIENT }));
    await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
    const dto = getUpdateDto();
    expect(dto).toEqual(expect.objectContaining({ phone: "010-9999-0000" }));
    expect(dto).not.toHaveProperty("startDate");
    expect(dto).not.toHaveProperty("duration");
  });

  it("waits for the client list, then hints once the record arrives", async () => {
    mockClients = undefined;
    prefillLikeClientDetail(makeClient());
    const { default: ContractCreationPage } = await import("./page");
    const view = render(<ContractCreationPage />);
    fireEvent.change(phoneInput(), { target: { value: "01099990000" } });
    expect(hintIn(PHONE_FIELD)).toBeNull();

    mockClients = [makeClient()];
    view.rerender(<ContractCreationPage />);
    expect(hintIn(PHONE_FIELD)).toHaveTextContent(DIFF_HINT);
  });

  it("falls back to the plain update when the client is not in the list at all", async () => {
    mockClients = [];
    prefillLikeClientDetail(makeClient());
    await renderPage();
    fireEvent.change(areaSelect(), { target: { value: "Namdonggu" } });
    fireEvent.change(phoneInput(), { target: { value: "01099990000" } });
    expect(hintIn(PHONE_FIELD)).toBeNull();
    next(); next(); next();
    submit();

    await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  });
});

describe("mobile contract form - branch holiday calendar", () => {
  const mockedCalendarHook = jest.mocked(useBusinessDayCalendar);
  // The branch closes Friday 2026-09-11, inside the stored client's 5-business-day period.
  const branchCalendar = (version: string) =>
    createKrBusinessDayCalendar([...getKoreanHolidays(2026), "2026-09-11"], {
      version,
      supportedYears: [2026],
    });
  const BRANCH_CALENDAR = branchCalendar("kr-db-branch");
  const BRANCH_END = BRANCH_CALENDAR.calcEndDateBusinessDays(STORED_START, 5);

  const calendarResult = (overrides: Partial<UseBusinessDayCalendarResult> = {}): UseBusinessDayCalendarResult => {
    const calendar = overrides.calendar ?? BRANCH_CALENDAR;
    return { calendar, ready: true, error: null, retry: jest.fn(), refreshForSave: async () => ({ ok: true, calendar, changed: false }), version: calendar.version, ...overrides };
  };
  const endDateInput = () => input("period-card_end-date-input");

  async function renderOnPeriodStep() {
    const { default: ContractCreationPage } = await import("./page");
    const view = render(<ContractCreationPage />);
    const rerender = () => view.rerender(<ContractCreationPage />);
    selectStoredClient();
    for (let i = 0; i < 3; i += 1) next();
    return { rerender };
  }

  beforeEach(() => {
    mockedCalendarHook.mockReturnValue(calendarResult());
  });

  afterEach(() => {
    mockedCalendarHook.mockReturnValue(calendarResult({ calendar: KR_BUILTIN_CALENDAR }));
  });

  // A start date inside the branch-closed week, so the branch result differs from the built-in one.
  const EDITED_START = "2026-09-09";
  const BRANCH_EDITED_END = BRANCH_CALENDAR.calcEndDateBusinessDays(EDITED_START, 5);
  const startDateInput = () => input("period-card_start-date-input");

  it("rechecks the auto date after the rendered calendar was already refreshed", async () => {
    const { rerender } = await renderOnPeriodStep();
    fireEvent.change(startDateInput(), { target: { value: EDITED_START } });
    await waitFor(() => expect(endDateInput()).toHaveValue(BRANCH_EDITED_END));
    mockedCalendarHook.mockReturnValue(calendarResult({ calendar: KR_BUILTIN_CALENDAR }));
    rerender();
    submit();
    await screen.findByText("공휴일 정보가 바뀌어 날짜를 다시 계산했어요. 확인 후 다시 저장해 주세요.");
    expect(endDateInput()).toHaveValue(KR_BUILTIN_CALENDAR.calcEndDateBusinessDays(EDITED_START, 5));
    expect(mockDispatchHeadless).not.toHaveBeenCalled();
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("does not overwrite a kept end date or submit when the refresh reports a change", async () => {
    mockedCalendarHook.mockReturnValue(calendarResult({
      refreshForSave: async () => ({ ok: true, calendar: KR_BUILTIN_CALENDAR, changed: true }),
    }));
    await renderOnPeriodStep();
    submit();
    await screen.findByText("공휴일 정보가 바뀌어 날짜를 다시 계산했어요. 확인 후 다시 저장해 주세요.");
    expect(endDateInput()).toHaveValue(STORED_END);
    expect(mockDispatchHeadless).not.toHaveBeenCalled();
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("blocks before client persistence on a failed refresh", async () => {
    mockedCalendarHook.mockReturnValue(calendarResult({ refreshForSave: async () => ({ ok: false }) }));
    await renderOnPeriodStep();
    submit();
    await screen.findByText("공휴일 정보를 불러오지 못했어요.");
    expect(mockDispatchHeadless).not.toHaveBeenCalled();
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("moves the calculated end date by the branch-added holiday once the start date is edited", async () => {
    expect(BRANCH_EDITED_END).not.toBe(KR_BUILTIN_CALENDAR.calcEndDateBusinessDays(EDITED_START, 5));

    await renderOnPeriodStep();
    fireEvent.change(startDateInput(), { target: { value: EDITED_START } });

    await waitFor(() => expect(endDateInput()).toHaveValue(BRANCH_EDITED_END));
  });

  it("calculates an edit made while the calendar loads once when it becomes ready, not while it loads", async () => {
    mockedCalendarHook.mockReturnValue(calendarResult({ ready: false, calendar: KR_BUILTIN_CALENDAR }));
    const { rerender } = await renderOnPeriodStep();
    fireEvent.change(startDateInput(), { target: { value: EDITED_START } });

    expect(endDateInput()).toHaveValue(STORED_END);
    expect(screen.getByText("공휴일 정보를 불러오는 중이에요…")).toBeInTheDocument();
    const loadingLabel = screen.getByText("공휴일 정보를 불러오는 중이에요…");
    const loadingNotice = loadingLabel.closest('[role="status"]');
    expect(loadingNotice).toHaveAttribute("data-source-component", "CalendarLoadNotice");
    expect(loadingNotice?.querySelector('[data-slot="spinner"]')).toHaveAttribute("aria-hidden", "true");
    expect(loadingLabel).toHaveClass("sr-only");

    mockedCalendarHook.mockReturnValue(calendarResult());
    rerender();

    await waitFor(() => expect(endDateInput()).toHaveValue(BRANCH_EDITED_END));
  });

  it("keeps a manual end date when the calendar reloads without the dates changing", async () => {
    const { rerender } = await renderOnPeriodStep();
    expect(endDateInput()).toHaveValue(STORED_END);

    fireEvent.change(endDateInput(), { target: { value: "2026-10-30" } });
    expect(endDateInput()).toHaveValue("2026-10-30");

    mockedCalendarHook.mockReturnValue(calendarResult({ ready: false }));
    rerender();
    mockedCalendarHook.mockReturnValue(calendarResult({ calendar: branchCalendar("kr-db-branch-2") }));
    rerender();

    expect(endDateInput()).toHaveValue("2026-10-30");
  });

  it("disables 계약서 생성 and does not submit until the calendar is ready", async () => {
    mockedCalendarHook.mockReturnValue(calendarResult({ ready: false, calendar: KR_BUILTIN_CALENDAR }));
    const { rerender } = await renderOnPeriodStep();

    const submitButton = screen.getByRole("button", { name: "계약서 생성" });
    expect(submitButton).toBeDisabled();
    fireEvent.click(submitButton);
    expect(mockDispatchHeadless).not.toHaveBeenCalled();
    expect(mockUpdateClient).not.toHaveBeenCalled();

    mockedCalendarHook.mockReturnValue(calendarResult());
    rerender();
    expect(screen.getByRole("button", { name: "계약서 생성" })).toBeEnabled();
  });

  it("shows the no-branch notice next to the period and blocks submitting", async () => {
    mockedCalendarHook.mockReturnValue(
      calendarResult({ ready: false, error: "no-branch", calendar: KR_BUILTIN_CALENDAR }),
    );
    await renderOnPeriodStep();

    expect(screen.getByText("지점을 선택한 뒤 다시 시도해 주세요.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "계약서 생성" })).toBeDisabled();
  });

  it("asks the calendar hook for the years of the form dates", async () => {
    await renderOnPeriodStep();

    const lastCall = mockedCalendarHook.mock.calls.at(-1)?.[0];
    expect(lastCall?.extraYears).toEqual(expect.arrayContaining([2026, 2027]));
  });

  describe("a period that reaches a year the calendar does not support", () => {
    const UNSUPPORTED_YEAR_NOTICE = "이 기간의 공휴일 정보가 아직 없어요. 종료일을 계산할 수 없어요.";
    // 2028 has not been synced for the branch yet: any calculation reaching it throws.
    const UNSUPPORTED_2028_CALENDAR = createKrBusinessDayCalendar(
      [...getKoreanHolidays(2026), ...getKoreanHolidays(2027)],
      { version: "kr-db-unsupported-2028", supportedYears: [2026, 2027] },
    );

    beforeEach(() => {
      mockedCalendarHook.mockReturnValue(calendarResult({ calendar: UNSUPPORTED_2028_CALENDAR }));
    });

    it("clears the stale end date, shows the notice and blocks submit, then recovers on a supported start date", async () => {
      await renderOnPeriodStep();
      await waitFor(() => expect(endDateInput()).toHaveValue(STORED_END));
      expect(screen.queryByText(UNSUPPORTED_YEAR_NOTICE)).not.toBeInTheDocument();

      // 5 business days from 2027-12-30 reach 2028.
      fireEvent.change(startDateInput(), { target: { value: "2027-12-30" } });

      await waitFor(() => expect(endDateInput()).toHaveValue(""));
      expect(screen.getByText(UNSUPPORTED_YEAR_NOTICE)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "다시 시도" })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "계약서 생성" })).toBeDisabled();
      submit();
      expect(mockDispatchHeadless).not.toHaveBeenCalled();
      expect(mockUpdateClient).not.toHaveBeenCalled();

      fireEvent.change(startDateInput(), { target: { value: STORED_START } });

      await waitFor(() => expect(endDateInput()).toHaveValue(STORED_END));
      expect(screen.queryByText(UNSUPPORTED_YEAR_NOTICE)).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "계약서 생성" })).toBeEnabled();
    });

    it("keeps the submit handler itself closed for an unsupported year, even with an end date present", async () => {
      await renderOnPeriodStep();
      fireEvent.change(startDateInput(), { target: { value: "2027-12-30" } });
      await screen.findByText(UNSUPPORTED_YEAR_NOTICE);
      // A complete end date that did not come from the end-date input keeps the unsupported flag set.
      act(() => {
        useFormStore.getState().setEndDate("2028-01-07");
      });
      const submitButton = screen.getByRole("button", { name: "계약서 생성" });
      expect(submitButton).toBeDisabled();

      // The button is disabled, so a real click never reaches the handler; call it directly.
      invokeReactClick(submitButton);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      // Past the guard the form would open the "고객 정보와 다른 내용이 있어요" confirmation (or dispatch).
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(mockDispatchHeadless).not.toHaveBeenCalled();
      expect(mockUpdateClient).not.toHaveBeenCalled();
    });

    it("drops the notice once the user types an end date", async () => {
      await renderOnPeriodStep();
      fireEvent.change(startDateInput(), { target: { value: "2027-12-30" } });
      await screen.findByText(UNSUPPORTED_YEAR_NOTICE);

      fireEvent.change(endDateInput(), { target: { value: "2028-01-07" } });

      expect(endDateInput()).toHaveValue("2028-01-07");
      expect(screen.queryByText(UNSUPPORTED_YEAR_NOTICE)).not.toBeInTheDocument();
    });
  });
});

describe("mobile contract form - a picked client keeps its stored end date", () => {
  const mockedCalendarHook = jest.mocked(useBusinessDayCalendar);
  // The branch closes Monday 2026-09-14, so 2026-09-07 + 15 business days is 2026-09-30 here
  // while the stored client says 2026-09-29.
  const BRANCH_CALENDAR = createKrBusinessDayCalendar([...getKoreanHolidays(2026), "2026-09-14"], {
    version: "kr-db-keep-end",
    supportedYears: [2026, 2027],
  });
  const KEEP_START = "2026-09-07";
  const KEEP_END = "2026-09-29";
  const calendarResult = (overrides: Partial<UseBusinessDayCalendarResult> = {}): UseBusinessDayCalendarResult => {
    const calendar = overrides.calendar ?? BRANCH_CALENDAR;
    return { calendar, ready: true, error: null, retry: jest.fn(), refreshForSave: async () => ({ ok: true, calendar, changed: false }), version: calendar.version, ...overrides };
  };
  const endDateInput = () => input("period-card_end-date-input");
  const setDuration = (value: string) => act(() => useFormStore.getState().setVoucherDuration(value));
  const startDateInput = () => input("period-card_start-date-input");
  const keepClient = (overrides: Partial<Client> = {}) =>
    makeClient({ duration: 15, startDate: KEEP_START, endDate: KEEP_END, ...overrides });

  beforeEach(() => {
    mockedCalendarHook.mockReturnValue(calendarResult());
  });

  afterEach(() => {
    mockedCalendarHook.mockReturnValue(calendarResult({ calendar: KR_BUILTIN_CALENDAR }));
  });

  it("guards the fixture: the branch calendar would calculate a different end date than the stored one", () => {
    expect(BRANCH_CALENDAR.calcEndDateBusinessDays(KEEP_START, 15)).toBe("2026-09-30");
  });

  it("shows the stored end date, submits it, and raises no end-date diff", async () => {
    mockClients = [keepClient()];
    await renderOnStep(3);

    expect(endDateInput()).toHaveValue(KEEP_END);
    submit();

    await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mockDispatchHeadless.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ endDate: KEEP_END }));
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("recalculates on the branch calendar once the duration is edited, and shows the end-date diff", async () => {
    mockClients = [keepClient()];
    await renderOnStep(3);
    expect(endDateInput()).toHaveValue(KEEP_END);

    setDuration("16");

    const recalculated = BRANCH_CALENDAR.calcEndDateBusinessDays(KEEP_START, 16);
    expect(recalculated).not.toBe(KEEP_END);
    await waitFor(() => expect(endDateInput()).toHaveValue(recalculated));
    submit();
    const dialog = await screen.findByRole("dialog", { name: DIFF_TITLE });
    expect(within(dialog).getByText("종료일")).toBeInTheDocument();
  });

  it("recalculates when the start date is edited, and does not restore the stored end date on returning to it", async () => {
    mockClients = [keepClient()];
    await renderOnStep(3);

    fireEvent.change(startDateInput(), { target: { value: "2026-09-08" } });
    await waitFor(() => expect(endDateInput()).toHaveValue(BRANCH_CALENDAR.calcEndDateBusinessDays("2026-09-08", 15)));

    fireEvent.change(startDateInput(), { target: { value: KEEP_START } });
    await waitFor(() => expect(endDateInput()).toHaveValue("2026-09-30"));
  });

  it("keeps the stored end date when the client is picked while the calendar loads and it becomes ready", async () => {
    mockedCalendarHook.mockReturnValue(calendarResult({ ready: false, calendar: KR_BUILTIN_CALENDAR }));
    mockClients = [keepClient()];
    const { default: ContractCreationPage } = await import("./page");
    const view = render(<ContractCreationPage />);
    selectStoredClient();
    next(); next(); next();
    expect(endDateInput()).toHaveValue(KEEP_END);

    mockedCalendarHook.mockReturnValue(calendarResult());
    view.rerender(<ContractCreationPage />);

    expect(endDateInput()).toHaveValue(KEEP_END);
  });

  it("keeps a stored end date in a year the calendar does not cover, with no notice and submit allowed", async () => {
    mockClients = [keepClient({ duration: 40, startDate: "2027-12-01", endDate: "2028-01-26" })];
    await renderOnStep(3);

    expect(endDateInput()).toHaveValue("2028-01-26");
    expect(screen.queryByText("이 기간의 공휴일 정보가 아직 없어요. 종료일을 계산할 수 없어요.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "계약서 생성" })).toBeEnabled();
  });

  it("still clears the end date and blocks submit when an edit makes the calculation reach an unsupported year", async () => {
    mockClients = [keepClient({ duration: 40, startDate: "2027-12-01", endDate: "2028-01-26" })];
    await renderOnStep(3);

    setDuration("41");

    await waitFor(() => expect(endDateInput()).toHaveValue(""));
    expect(screen.getByText("이 기간의 공휴일 정보가 아직 없어요. 종료일을 계산할 수 없어요.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "계약서 생성" })).toBeDisabled();
  });

  it("auto-calculates for a client with no stored end date", async () => {
    mockClients = [keepClient({ endDate: null })];
    await renderOnStep(3);

    await waitFor(() => expect(endDateInput()).toHaveValue("2026-09-30"));
  });

  it("recalculates an unstored end date on each selection with the same start and duration", async () => {
    const client = keepClient({ startDate: "2027-01-04", duration: 5, endDate: null });
    mockClients = [client];
    await renderPage();
    selectStoredClient();
    expect(useFormStore.getState().endDate).toBe("2027-01-08");

    mockClients = [{ ...client, id: 8, name: "두 번째 고객" }];
    selectStoredClient();
    expect(useFormStore.getState()).toMatchObject({ clientId: 8, endDate: "2027-01-08" });

    mockClients = [client];
    selectStoredClient();
    expect(useFormStore.getState()).toMatchObject({ clientId: client.id, endDate: "2027-01-08" });
  });

  it("calculates a missing end date once the calendar is ready after switching clients", async () => {
    const { default: ContractCreationPage } = await import("./page");
    const client = keepClient({ startDate: "2027-01-04", duration: 5, endDate: "2027-01-11" });
    mockClients = [client];
    const view = render(<ContractCreationPage />);
    selectStoredClient();
    expect(useFormStore.getState().endDate).toBe("2027-01-11");

    mockedCalendarHook.mockReturnValue(calendarResult({ ready: false }));
    mockClients = [{ ...client, id: 8, endDate: null }];
    selectStoredClient();
    expect(useFormStore.getState().endDate).toBe("");

    mockedCalendarHook.mockReturnValue(calendarResult());
    view.rerender(<ContractCreationPage />);
    expect(useFormStore.getState().endDate).toBe("2027-01-08");
  });

  it("keeps the next client's stored end date when that client has no stored duration", async () => {
    mockClients = [keepClient({ duration: 5 })];
    await renderPage();
    selectStoredClient();

    mockClients = [keepClient({ id: 8, startDate: "2027-01-04", endDate: "2027-01-11", duration: null })];
    selectStoredClient();

    expect(useFormStore.getState()).toMatchObject({ clientId: 8, endDate: "2027-01-11" });
  });

  it("keeps a stored end date when the only available duration is filled automatically", async () => {
    mockUseVoucherPriceInfos.mockReturnValue({ isPending: true });
    mockClients = [keepClient({ duration: null })];
    const { default: ContractCreationPage } = await import("./page");
    const view = render(<ContractCreationPage />);
    selectStoredClient();
    expect(useFormStore.getState()).toMatchObject({ voucherDuration: "", endDate: KEEP_END });

    mockUseVoucherPriceInfos.mockReturnValue({ data: mockPriceInfos });
    view.rerender(<ContractCreationPage />);
    expect(useFormStore.getState()).toMatchObject({ voucherDuration: "5", endDate: KEEP_END });
  });

  it("keeps a stored end date when a cached row fills the duration, then recalculates on a staff edit", async () => {
    mockUseVoucherYears.mockReturnValue({ data: [2027, 2026] });
    mockClients = [keepClient({ startDate: "2027-01-04", endDate: "2027-01-11", duration: null })];
    await renderOnStep(3);

    expect(useFormStore.getState()).toMatchObject({ voucherDuration: "5", endDate: "2027-01-11" });
    expect(endDateInput()).toHaveValue("2027-01-11");
    fireEvent.change(startDateInput(), { target: { value: "2027-01-06" } });
    expect(endDateInput()).toHaveValue("2027-01-12");
  });

  it("shows the next client's stored end date after switching to another client", async () => {
    mockClients = [keepClient()];
    await renderOnStep(3);
    expect(endDateInput()).toHaveValue(KEEP_END);

    for (let i = 0; i < 3; i += 1) fireEvent.click(screen.getByRole("button", { name: "이전" }));
    mockClients = [keepClient({ id: 8, duration: 10, startDate: "2026-10-05", endDate: "2026-10-16" })];
    selectStoredClient();
    next(); next(); next();

    expect(endDateInput()).toHaveValue("2026-10-16");
  });

  describe("after the page is left and opened again", () => {
    // Also closes Tuesday 2026-09-08, so it moves every period that starts on 2026-09-07.
    const OTHER_CALENDAR = createKrBusinessDayCalendar([...getKoreanHolidays(2026), "2026-09-08", "2026-09-14"], {
      version: "kr-db-other",
      supportedYears: [2026, 2027],
    });
    const TYPED_END = "2026-10-23";
    const calculated = (startDate: string, duration: number, calendar = BRANCH_CALENDAR) =>
      calendar.calcEndDateBusinessDays(startDate, duration);
    const typeEndDate = (value: string) => fireEvent.change(endDateInput(), { target: { value } });
    const useCalendar = (overrides: Partial<UseBusinessDayCalendarResult> = {}) =>
      mockedCalendarHook.mockReturnValue(calendarResult(overrides));

    async function openPage() {
      const { default: ContractCreationPage } = await import("./page");
      return render(<ContractCreationPage />);
    }

    // The area is cleared on every visit, and only a picked customer's comes back by itself.
    function goToPeriodStep() {
      if (!areaSelect().value) fireEvent.change(areaSelect(), { target: { value: "Namdonggu" } });
      next(); next(); next();
    }

    async function openPickedClient(overrides: Partial<Client> = {}) {
      mockClients = [keepClient(overrides)];
      const view = await openPage();
      selectStoredClient();
      goToPeriodStep();
      return view;
    }

    // A picked customer's draft turned into a hand-typed one: the review step needs filled earlier steps.
    async function openHandTypedClient(overrides: Partial<Client> = {}) {
      mockClients = [keepClient({ duration: 5, ...overrides })];
      const view = await openPage();
      selectStoredClient();
      fireEvent.click(screen.getByRole("button", { name: "직접 입력" }));
      goToPeriodStep();
      expect(useFormStore.getState().clientId).toBeNull();
      return view;
    }

    async function openAgain(view: { unmount: () => void }, whileClosed: () => void = () => {}) {
      view.unmount();
      whileClosed();
      const reopened = await openPage();
      goToPeriodStep();
      return reopened;
    }

    function expectEndDate(value: string | null) {
      expect(endDateInput()).toHaveValue(value);
      expect(useFormStore.getState().endDate).toBe(value);
    }

    it("keeps the end date typed for a hand-typed customer", async () => {
      const view = await openHandTypedClient({ endDate: "2026-09-11" });
      typeEndDate(TYPED_END);

      await openAgain(view);

      expectEndDate(TYPED_END);
    });

    it("keeps an end date that staff emptied", async () => {
      const view = await openPickedClient();
      typeEndDate("");

      await openAgain(view);

      expectEndDate("");
    });

    it("keeps an untouched stored end date and submits it", async () => {
      const view = await openPickedClient();

      await openAgain(view);

      expectEndDate(KEEP_END);
      submit();
      await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
      expect(mockDispatchHeadless.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ endDate: KEEP_END }));
    });

    it("keeps an end date typed over a calculated one until the duration changes", async () => {
      const view = await openPickedClient();
      fireEvent.change(startDateInput(), { target: { value: "2026-09-08" } });
      expectEndDate(calculated("2026-09-08", 15));
      typeEndDate(TYPED_END);

      await openAgain(view);

      expectEndDate(TYPED_END);
      setDuration("16");
      expectEndDate(calculated("2026-09-08", 16));
    });

    it("calculates a calculated end date again on the calendar of the next visit", async () => {
      const view = await openPickedClient({ endDate: null });
      expectEndDate(calculated(KEEP_START, 15));
      const moved = calculated(KEEP_START, 15, OTHER_CALENDAR);
      expect(moved).not.toBe(calculated(KEEP_START, 15));

      await openAgain(view, () => useCalendar({ calendar: OTHER_CALENDAR }));

      expectEndDate(moved);
    });

    it("calculates for a duration changed while the calendar was loading", async () => {
      const view = await openPickedClient();
      useCalendar({ ready: false });
      setDuration("16");
      expectEndDate(KEEP_END);

      await openAgain(view, () => useCalendar());

      expectEndDate(calculated(KEEP_START, 16));
    });

    it.each([
      ["a stored end date", {}, null],
      ["an end date typed for a customer without one", { endDate: null }, TYPED_END],
    ])("calculates %s after the duration was changed and changed back while loading", async (_case, stored, typed) => {
      const view = await openPickedClient(stored);
      if (typed) typeEndDate(typed);
      useCalendar({ ready: false });
      setDuration("16");
      setDuration("15");

      await openAgain(view, () => useCalendar());

      expectEndDate(calculated(KEEP_START, 15));
    });

    it("keeps a stored end date after the only available duration filled itself", async () => {
      mockUseVoucherPriceInfos.mockReturnValue({ isPending: true });
      mockClients = [keepClient({ duration: null })];
      const view = await openPage();
      selectStoredClient();
      mockUseVoucherPriceInfos.mockReturnValue({ data: mockPriceInfos });
      const { default: ContractCreationPage } = await import("./page");
      view.rerender(<ContractCreationPage />);
      expect(useFormStore.getState()).toMatchObject({ voucherDuration: "5", endDate: KEEP_END });

      await openAgain(view);

      expectEndDate(KEEP_END);
    });

    function prefill(overrides: Record<string, unknown> = {}) {
      useFormStore.getState().prefillFromContract({
        clientId: 7,
        name: "테스트 고객",
        phone: "01055556666",
        employeeId: EMPLOYEE.id,
        employeeName: EMPLOYEE.name,
        employeePhone: EMPLOYEE.phone,
        startDate: KEEP_START,
        endDate: TYPED_END,
        voucherType: "A가1형",
        voucherDuration: "15",
        fullPrice: "100000",
        grant: "50000",
        actualPrice: "50000",
        ...overrides,
      });
    }

    it("keeps the end date of a prefilled contract with a customer", async () => {
      mockClients = [keepClient()];
      prefill();

      await openPage();
      goToPeriodStep();

      expectEndDate(TYPED_END);
    });

    it.each([
      ["without a client id", { clientId: null }],
      ["without an end date", { endDate: undefined }],
    ])("calculates the end date of a prefill %s", async (_case, missing) => {
      mockClients = [keepClient()];
      prefill(missing);

      await openPage();
      goToPeriodStep();

      expectEndDate(calculated(KEEP_START, 15));
    });

    it("calculates a prefill without an end date over a kept draft of the same period", async () => {
      const view = await openPickedClient();
      view.unmount();
      prefill({ endDate: undefined });

      await openPage();
      goToPeriodStep();

      expectEndDate(calculated(KEEP_START, 15));
    });

    it.each([
      ["duration", () => useFormStore.getState().setVoucherDuration("16"), KEEP_START, 16],
      ["start date", () => useFormStore.getState().setStartDate("2026-09-08"), "2026-09-08", 15],
    ])("calculates when the %s was written while the page was closed", async (_case, write, startDate, duration) => {
      const view = await openPickedClient();

      await openAgain(view, write);

      expectEndDate(calculated(startDate, duration));
    });

    it("keeps a calculated end date whose last digit staff typed again", async () => {
      const view = await openHandTypedClient({ endDate: null });
      const shown = calculated(KEEP_START, 5) ?? "";
      expectEndDate(shown);
      typeEndDate(shown.slice(0, -1));
      typeEndDate(shown);
      expect(calculated(KEEP_START, 5, OTHER_CALENDAR)).not.toBe(shown);

      await openAgain(view, () => useCalendar({ calendar: OTHER_CALENDAR }));

      expectEndDate(shown);
    });

    describe("after a contract was sent", () => {
      const SENT_PAYMENT = "2026-09-01";
      const CALCULATED = "2026-09-11";
      const paymentInput = () => input("payment-card_payment-date-input");
      const typeInto = (element: HTMLInputElement, value: string) => fireEvent.change(element, { target: { value } });
      const typeCustomer = (name: string, phone: string) => {
        typeInto(document.getElementById("contract-create-client-name") as HTMLInputElement, name);
        typeInto(phoneInput(), phone);
      };
      const typeDates = (endDate: string, paymentDate: string) => {
        typeEndDate(endDate);
        typeInto(paymentInput(), paymentDate);
      };
      const toFirstStep = () => {
        for (let i = 0; i < 3; i += 1) fireEvent.click(screen.getByRole("button", { name: "이전" }));
      };
      const sent = (call: number) => mockDispatchHeadless.mock.calls[call]?.[0] as Record<string, unknown>;
      const draft = () => useFormStore.getState();

      async function send(times: number) {
        await waitFor(() => expect(screen.getByRole("button", { name: "계약서 생성" })).toBeEnabled());
        submit();
        await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(times));
      }

      // The picked customer's draft, turned into the hand-typed customer X.
      async function openCustomerX(stored: Client[] = []) {
        mockClients = [keepClient({ duration: 5 }), ...stored];
        const view = await openPage();
        selectStoredClient();
        typeCustomer("고객 X", "01012341234");
        goToPeriodStep();
        typeDates(TYPED_END, SENT_PAYMENT);
        return view;
      }

      async function sendReusedCustomer() {
        mockCreateClient
          .mockRejectedValueOnce({
            isAxiosError: true,
            response: { status: 409, data: { code: "CLIENT_PHONE_ALREADY_REGISTERED" } },
          })
          .mockResolvedValueOnce({ id: 7 });
        const view = await openCustomerX();
        submit();
        const question = await screen.findByRole("dialog", { name: "계약서 생성 확인" });
        fireEvent.click(within(question).getByRole("button", { name: "확인" }));
        await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
        return view;
      }

      async function sendPhoneMatchedCustomer() {
        const view = await openCustomerX([
          makeClient({ id: 21, name: "저장된 다른 이름", phone: "01012341234" }),
        ]);
        await send(1);
        expect(mockCreateClient).not.toHaveBeenCalled();
        return view;
      }

      describe.each([
        ["a customer reused through the question", sendReusedCustomer],
        ["a customer matched by phone", sendPhoneMatchedCustomer],
      ])("to %s", (_case, sendFirst) => {
        it.each(["on the same page", "on the next visit"])(
          "gives the next hand-typed customer today's payment date and a calculated end date %s",
          async (where) => {
            const view = await sendFirst();
            expect(sent(0)).toMatchObject({ endDate: TYPED_END, copaymentReceivedDate: SENT_PAYMENT });
            mockCreateClient.mockReset().mockResolvedValue({ id: 9 });
            if (where === "on the next visit") {
              view.unmount();
              await openPage();
            } else {
              toFirstStep();
            }

            typeCustomer("고객 Y", "01099990000");
            goToPeriodStep();
            await send(2);

            expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining({
              name: "고객 Y", endDate: CALCULATED,
            }));
            expect(sent(1)).toMatchObject({ endDate: CALCULATED, copaymentReceivedDate: todayIsoDate() });
          },
        );
      });

      async function openWithTypedDates() {
        const view = await openPickedClient({ duration: 5 });
        typeDates(TYPED_END, SENT_PAYMENT);
        return view;
      }

      async function sendTypedDates() {
        submit();
        fireEvent.click(await screen.findByRole("button", { name: CONTRACT_ONLY }));
        await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
      }

      function expectDatesEnded() {
        expect(draft()).toMatchObject({
          endDate: CALCULATED, keptEndDateInputs: null, paymentDate: todayIsoDate(),
        });
      }

      function expectDatesKept() {
        expect(draft()).toMatchObject({ endDate: TYPED_END, paymentDate: SENT_PAYMENT });
        expect(draft().keptEndDateInputs).not.toBeNull();
      }

      it.each([
        ["the dispatch succeeds", () => {}, async () => {}],
        [
          "the document is adopted",
          () => {
            mockDispatchHeadless.mockResolvedValueOnce({
              ok: false, reason: "local_persist_failed", remoteDocumentId: "doc-remote",
            });
            mockAdoptDocument.mockReset().mockResolvedValueOnce({ documentId: "doc-adopted" });
          },
          async () => { await waitFor(() => expect(mockStartNavigation).toHaveBeenCalledTimes(1)); },
        ],
        [
          "the signing window reports success",
          () => {
            mockDispatchHeadless.mockResolvedValueOnce({
              ok: false, reason: "template_navigation_failed", fallbackHint: "iframe",
            });
            mockGenerateDocument.mockReset().mockResolvedValueOnce({ mode: { type: "01" } });
            mockOpenDocument.mockReset();
          },
          async () => {
            await waitFor(() => expect(mockOpenDocument).toHaveBeenCalledTimes(1), { timeout: 5000 });
            expectDatesKept();
            const { onSuccess } = mockOpenDocument.mock.calls[0][2];
            await act(async () => onSuccess({ code: "-1", document_id: "doc-iframe" }));
          },
        ],
      ])("ends the typed dates once %s", async (_case, arrange, finish) => {
        arrange();
        await openWithTypedDates();

        await sendTypedDates();
        await finish();

        await waitFor(expectDatesEnded);
      });

      function holdDispatch() {
        let settle!: (result: unknown) => void;
        mockDispatchHeadless.mockReturnValueOnce(new Promise((resolve) => {
          settle = resolve;
        }));
        return () => act(async () => settle({ ok: true, documentId: "doc-late", durationMs: 1 }));
      }

      it("ends them too when the send succeeds after staff left", async () => {
        const finishSend = holdDispatch();
        const view = await openWithTypedDates();
        await sendTypedDates();
        view.unmount();

        await finishSend();

        expect(draft()).toMatchObject({ keptEndDateInputs: null, paymentDate: todayIsoDate() });
        await openPage();
        goToPeriodStep();
        expectEndDate(CALCULATED);
        expect(paymentInput()).toHaveValue(todayIsoDate());
      });

      it("leaves another draft's typed dates alone when an earlier send succeeds late", async () => {
        const finishSend = holdDispatch();
        const view = await openWithTypedDates();
        await sendTypedDates();
        view.unmount();
        await openPage();
        typeCustomer("고객 Y", "01099990000");
        goToPeriodStep();
        typeDates("2026-11-20", "2026-09-02");

        await finishSend();

        expect(draft()).toMatchObject({ endDate: "2026-11-20", paymentDate: "2026-09-02" });
        expect(draft().keptEndDateInputs).not.toBeNull();
      });

      async function sendTypedDatesOfPickedCustomer() {
        const view = await openWithTypedDates();
        await sendTypedDates();
        return view;
      }

      async function sendTypedCustomerThenNext() {
        typeCustomer("고객 Y", "01099990000");
        mockCreateClient.mockReset().mockResolvedValue({ id: 9 });
        goToPeriodStep();
        await send(2);

        expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining({
          name: "고객 Y", endDate: CALCULATED,
        }));
        expect(sent(1)).toMatchObject({ endDate: CALCULATED, copaymentReceivedDate: todayIsoDate() });
      }

      it.each([
        ["a customer matched by phone", sendPhoneMatchedCustomer],
        ["a picked customer", sendTypedDatesOfPickedCustomer],
      ])(
        "calculates the end date on the page opened again when the send to %s succeeds late",
        async (_case, sendFirst) => {
          const finishSend = holdDispatch();
          const view = await sendFirst();
          view.unmount();
          await openPage();
          goToPeriodStep();
          expectEndDate(TYPED_END);

          await finishSend();

          expectEndDate(CALCULATED);
          toFirstStep();
          await sendTypedCustomerThenNext();
        },
      );

      it.each([
        ["a customer matched by phone", sendPhoneMatchedCustomer],
        ["a picked customer", sendTypedDatesOfPickedCustomer],
      ])(
        "ends the sent dates although another customer was typed over %s before the late success",
        async (_case, sendFirst) => {
          const finishSend = holdDispatch();
          const view = await sendFirst();
          view.unmount();
          await openPage();
          typeCustomer("고객 Y", "01099990000");

          await finishSend();

          expect(draft()).toMatchObject({ endDate: CALCULATED, paymentDate: todayIsoDate() });
          await sendTypedCustomerThenNext();
        },
      );

      it.each([
        [
          "end date",
          () => typeEndDate("2026-11-20"),
          () => ({ endDate: "2026-11-20", paymentDate: todayIsoDate() }),
        ],
        [
          "payment date",
          () => typeInto(paymentInput(), "2026-09-02"),
          () => ({ endDate: CALCULATED, paymentDate: "2026-09-02" }),
        ],
      ])(
        "keeps the %s that staff changed while the send was still running",
        async (_field, change, expected) => {
          const finishSend = holdDispatch();
          const view = await openWithTypedDates();
          await sendTypedDates();
          view.unmount();
          await openPage();
          goToPeriodStep();
          change();

          await finishSend();

          expect(draft()).toMatchObject(expected());
          expectEndDate(expected().endDate);
          expect(paymentInput()).toHaveValue(expected().paymentDate);
        },
      );

      // Five days from 2026-09-07 end on 2026-09-11, so this stored end date is the customer's own.
      const STORED_END = "2026-09-10";

      function expectStoredEndKept() {
        expectEndDate(STORED_END);
        expect(draft().keptEndDateInputs).not.toBeNull();
      }

      async function openPickedClientWithStoredEnd() {
        const view = await openPickedClient({ duration: 5, endDate: STORED_END });
        typeInto(paymentInput(), SENT_PAYMENT);
        return view;
      }

      it("sends a picked customer's own stored end date again after a success", async () => {
        await openPickedClientWithStoredEnd();
        await send(1);
        expect(sent(0)).toMatchObject({ endDate: STORED_END });

        await waitFor(expectStoredEndKept);
        await send(2);

        expect(screen.queryByRole("button", { name: CONTRACT_ONLY })).not.toBeInTheDocument();
        expect(sent(1)).toMatchObject({ endDate: STORED_END });

        toFirstStep();
        typeCustomer("고객 Y", "01099990000");
        expect(draft()).toMatchObject({ endDate: CALCULATED, keptEndDateInputs: null });
      });

      it("resets the payment date although the picked customer's stored end date stays", async () => {
        await openPickedClientWithStoredEnd();
        await send(1);

        await waitFor(() => expect(draft().paymentDate).toBe(todayIsoDate()));
        expect(paymentInput()).toHaveValue(todayIsoDate());
        expectStoredEndKept();
      });

      it("keeps a picked customer's own stored end date after a late success", async () => {
        const finishSend = holdDispatch();
        const view = await openPickedClientWithStoredEnd();
        await send(1);
        view.unmount();
        await openPage();
        goToPeriodStep();

        await finishSend();

        expectStoredEndKept();
        toFirstStep();
        typeCustomer("고객 Y", "01099990000");
        expect(draft()).toMatchObject({ endDate: CALCULATED, keptEndDateInputs: null });
      });

      it("keeps a typed end date that staff saved to the picked customer's record", async () => {
        await openWithTypedDates();
        submit();
        fireEvent.click(await screen.findByRole("button", { name: UPDATE_CLIENT }));
        await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));

        await waitFor(() => expect(draft().paymentDate).toBe(todayIsoDate()));
        expect(mockUpdateClient).toHaveBeenCalledWith(expect.objectContaining({
          id: 7, dto: expect.objectContaining({ endDate: TYPED_END }),
        }));
        expectEndDate(TYPED_END);
        expect(draft().keptEndDateInputs).not.toBeNull();
      });

      it("writes nothing on a late success when the draft has no date to end", async () => {
        const finishSend = holdDispatch();
        const view = await openPickedClient({ duration: 5, endDate: "" });
        await sendTypedDates();
        view.unmount();
        await openPage();
        goToPeriodStep();
        expectEndDate(CALCULATED);
        expect(draft()).toMatchObject({ keptEndDateInputs: null, paymentDate: todayIsoDate() });
        const onDraftChange = jest.fn();
        const unsubscribe = useFormStore.subscribe(onDraftChange);

        await finishSend();

        unsubscribe();
        expect(onDraftChange).not.toHaveBeenCalled();
      });

      it.each([
        [
          "payment date",
          { copaymentReceivedDate: SENT_PAYMENT },
          { endDate: KEEP_END, copaymentReceivedDate: SENT_PAYMENT },
        ],
        ["end date", { endDate: TYPED_END }, { endDate: TYPED_END, copaymentReceivedDate: todayIsoDate() }],
      ])(
        "leaves the %s of a customer picked before the late success alone",
        async (_field, stored, expected) => {
          const finishSend = holdDispatch();
          const view = await openWithTypedDates();
          await sendTypedDates();
          view.unmount();
          const other = { id: 8, name: "고객 B", phone: "01077778888", duration: 5, ...stored };
          mockClients = [keepClient(other), keepClient({ duration: 5 })];
          await openPage();
          selectStoredClient();

          await finishSend();

          expect(draft()).toMatchObject({
            clientId: 8, endDate: expected.endDate, paymentDate: expected.copaymentReceivedDate,
          });
          goToPeriodStep();
          await send(2);
          expect(screen.queryByRole("button", { name: CONTRACT_ONLY })).not.toBeInTheDocument();
          expect(sent(1)).toMatchObject(expected);
        },
      );

      it.each(["still holds the old record", "has been refreshed"])(
        "keeps a typed end date being saved to the record when the client list %s",
        async (list) => {
          let finishSave!: () => void;
          mockUpdateClient.mockReturnValueOnce(new Promise((resolve) => {
            finishSave = () => resolve({ id: 7 });
          }));
          const view = await openWithTypedDates();
          submit();
          fireEvent.click(await screen.findByRole("button", { name: UPDATE_CLIENT }));
          await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
          view.unmount();
          await openPage();
          goToPeriodStep();

          await act(async () => finishSave());

          await waitFor(() => expect(draft().paymentDate).toBe(todayIsoDate()));
          expect(sent(0)).toMatchObject({ endDate: TYPED_END });
          expectEndDate(TYPED_END);
          expect(draft().keptEndDateInputs).not.toBeNull();

          // The page opened during the save read the old record, so it still asks about the end date.
          if (list === "has been refreshed") mockClients = [keepClient({ duration: 5, endDate: TYPED_END })];
          submit();
          const dialog = await screen.findByRole("dialog", { name: DIFF_TITLE });
          expect(within(dialog).getByText("종료일").parentElement).toHaveTextContent(
            new RegExp(`${KEEP_END}.*${TYPED_END}`),
          );
          expect(mockDispatchHeadless).toHaveBeenCalledTimes(1);
          fireEvent.click(within(dialog).getByRole("button", { name: CONTRACT_ONLY }));
          await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(2));
          expect(sent(1)).toMatchObject({ endDate: TYPED_END });
        },
      );

      it("ends the sent end date although another customer's loaded record has the same one", async () => {
        // The page's loaded record stays customer 7's, while the draft's customer becomes another one.
        await openPickedClient({ duration: 5 });
        act(() => useFormStore.getState().setClientId(99));

        await send(1);

        expect(sent(0)).toMatchObject({ endDate: KEEP_END });
        await waitFor(() => expectEndDate(CALCULATED));
      });

      // The typed end date is saved to the picked customer's record, and staff leave while that save
      // runs. The page opened again has read the record from before the save. Then the send succeeds.
      async function sendSavedEndDateAndReopen(storedEnd: string) {
        let finishSave!: () => void;
        mockUpdateClient.mockReturnValueOnce(new Promise((resolve) => {
          finishSave = () => resolve({ id: 7 });
        }));
        const view = await openPickedClient({ duration: 5, endDate: storedEnd });
        typeDates(TYPED_END, SENT_PAYMENT);
        submit();
        fireEvent.click(await screen.findByRole("button", { name: UPDATE_CLIENT }));
        await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
        view.unmount();
        await openPage();
        goToPeriodStep();
        await act(async () => finishSave());
        await waitFor(() => expect(draft().paymentDate).toBe(todayIsoDate()));
        expectEndDate(TYPED_END);
      }

      // Another customer comes first, with a different end date: only the draft's own row may count.
      const refreshClientList = () => {
        const other = keepClient({ id: 8, name: "다른 고객", phone: "01077778888", duration: 5 });
        mockClients = [other, keepClient({ duration: 5, endDate: TYPED_END })];
      };

      async function sendSecondTime(storedBeforeSave: string) {
        submit();
        const dialog = await screen.findByRole("dialog", { name: DIFF_TITLE });
        expect(within(dialog).getByText("종료일").parentElement).toHaveTextContent(
          new RegExp(`${storedBeforeSave}.*${TYPED_END}`),
        );
        fireEvent.click(within(dialog).getByRole("button", { name: CONTRACT_ONLY }));
        await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(2));
      }

      it.each([
        ["has been refreshed", true, CALCULATED],
        ["is still the old one", false, TYPED_END],
      ])(
        "gives a customer typed over the saved one their end date while the client list %s",
        async (_list, refreshed, endDate) => {
          await sendSavedEndDateAndReopen(KEEP_END);
          if (refreshed) refreshClientList();
          toFirstStep();
          typeCustomer("고객 Y", "01099990000");
          mockCreateClient.mockReset().mockResolvedValue({ id: 9 });
          goToPeriodStep();

          await send(2);

          expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining({ name: "고객 Y", endDate }));
          expect(sent(1)).toMatchObject({ endDate });
          expect(screen.queryByRole("button", { name: CONTRACT_ONLY })).not.toBeInTheDocument();
        },
      );

      it.each([
        ["has been refreshed", true, TYPED_END],
        ["is still the old one", false, CALCULATED],
      ])(
        "sends the saved customer's contract a third time while the client list %s",
        async (_list, refreshed, thirdEnd) => {
          await sendSavedEndDateAndReopen(CALCULATED);
          if (refreshed) refreshClientList();

          await sendSecondTime(CALCULATED);

          expect(sent(1)).toMatchObject({ endDate: TYPED_END });
          await waitFor(() => expect(mockStartNavigation).toHaveBeenCalledTimes(1));
          expectEndDate(thirdEnd);
          await send(3);
          expect(screen.queryByRole("button", { name: CONTRACT_ONLY })).not.toBeInTheDocument();
          expect(sent(2)).toMatchObject({ endDate: thirdEnd });
        },
      );

      it("keeps the saved end date when the client list is refreshed while the second send runs", async () => {
        await sendSavedEndDateAndReopen(CALCULATED);
        const finishSend = holdDispatch();
        await sendSecondTime(CALCULATED);
        refreshClientList();

        await finishSend();

        await waitFor(() => expect(mockStartNavigation).toHaveBeenCalledTimes(1));
        expectEndDate(TYPED_END);
        expect(draft().keptEndDateInputs).not.toBeNull();
      });

      it("leaves an emptied end date empty when the customer's record has none", async () => {
        await openPickedClient({ duration: 5, endDate: "" });
        typeEndDate("");
        toFirstStep();

        typeCustomer("고객 Y", "01099990000");

        expect(draft()).toMatchObject({ endDate: "" });
        expect(draft().keptEndDateInputs).not.toBeNull();
      });

      it("keeps them after a failed send, and the retry sends them", async () => {
        mockDispatchHeadless.mockResolvedValueOnce({ ok: false, reason: "template_workflow_config_invalid" });
        await openWithTypedDates();
        await sendTypedDates();

        expectDatesKept();
        await send(2);
        expect(sent(1)).toMatchObject({ endDate: TYPED_END, copaymentReceivedDate: SENT_PAYMENT });
      });

      it("keeps them after a send that ends uncertain", async () => {
        mockDispatchHeadless.mockResolvedValueOnce({ ok: false, outcome: "UNKNOWN" });
        const view = await openWithTypedDates();
        await sendTypedDates();
        await waitFor(() => expect(screen.getByRole("button", { name: "계약서 생성" })).toBeDisabled());

        expectDatesKept();
        view.unmount();
        expectDatesKept();
      });

      it("keeps them after a submission that was stopped by leaving", async () => {
        let finishCheck!: () => void;
        const unchanged = { ok: true, calendar: BRANCH_CALENDAR, changed: false } as const;
        const view = await openWithTypedDates();
        useCalendar({
          refreshForSave: () => new Promise((resolve) => {
            finishCheck = () => resolve(unchanged);
          }),
        });
        typeInto(paymentInput(), SENT_PAYMENT.replace("-01", "-03"));
        typeInto(paymentInput(), SENT_PAYMENT);
        submit();
        view.unmount();

        await act(async () => finishCheck());

        expect(mockDispatchHeadless).not.toHaveBeenCalled();
        expectDatesKept();
      });
    });

    // Five days from 2026-09-07 end on 2026-09-11, so this stored end date is the customer's own.
    const OWN_END = "2026-09-10";
    const NEW_NAME = "새로운 고객";
    const ownEnd = { duration: 5, endDate: OWN_END };
    const typeName = () => fireEvent.change(
      document.getElementById("contract-create-client-name") as HTMLInputElement,
      { target: { value: NEW_NAME } },
    );
    const replacements: [string, () => void][] = [
      ["another name is typed over the picked customer's", typeName],
      ['"직접 입력" replaces the picked customer', () => {
        fireEvent.click(screen.getByRole("button", { name: "직접 입력" }));
        typeName();
      }],
    ];

    describe.each(replacements)("once %s", (_case, replace) => {
      const calculatedEnd = () => calculated(KEEP_START, 5) ?? "";
      const back = (steps = 3) => {
        for (let i = 0; i < steps; i += 1) fireEvent.click(screen.getByRole("button", { name: "이전" }));
      };

      // The picked customer's phone stays in the draft, and submit would match them by it.
      const typeNewPhone = () => fireEvent.change(phoneInput(), { target: { value: "01012341234" } });

      async function submitNewCustomer() {
        submit();
        await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
        const endDate = calculatedEnd();
        expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining({ name: NEW_NAME, endDate }));
        expect(mockDispatchHeadless.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ endDate }));
      }

      it("calculates the end date at once and sends it", async () => {
        expect(calculatedEnd()).toBe("2026-09-11");
        await openPickedClient(ownEnd);
        expectEndDate(OWN_END);
        back();

        replace();

        expect(useFormStore.getState()).toMatchObject({
          clientId: null, endDate: calculatedEnd(), keptEndDateInputs: null,
        });
        typeNewPhone();
        goToPeriodStep();
        expectEndDate(calculatedEnd());
        await submitNewCustomer();
      });

      it("calculates it when staff had changed one of that customer's amounts", async () => {
        await openPickedClient(ownEnd);
        back(1);
        fireEvent.change(input("price-card_full-price-input"), { target: { value: "120000" } });
        back(2);

        replace();

        expect(useFormStore.getState()).toMatchObject({ endDate: calculatedEnd(), fullPrice: "120000" });
      });

      it("sends the calculated end date after the page is left and opened again", async () => {
        const view = await openPickedClient(ownEnd);
        back();
        replace();
        typeNewPhone();

        await openAgain(view);

        expectEndDate(calculatedEnd());
        await submitNewCustomer();
      });

      it("calculates the end date when it happens on the next visit", async () => {
        const view = await openPickedClient(ownEnd);
        view.unmount();
        await openPage();

        replace();
        typeNewPhone();

        goToPeriodStep();
        expectEndDate(calculatedEnd());
        await submitNewCustomer();
      });

      it.each([
        ["typed", TYPED_END],
        ["emptied", ""],
      ])("keeps an end date that staff %s", async (_how, staffEnd) => {
        const view = await openPickedClient(ownEnd);
        typeEndDate(staffEnd);
        back();

        replace();

        goToPeriodStep();
        expectEndDate(staffEnd);
        await openAgain(view);
        expectEndDate(staffEnd);
      });

      it("calculates once a loading calendar is ready", async () => {
        const view = await openPickedClient(ownEnd);
        back();
        useCalendar({ ready: false });

        replace();

        expect(useFormStore.getState().endDate).toBe(OWN_END);
        useCalendar();
        const { default: ContractCreationPage } = await import("./page");
        view.rerender(<ContractCreationPage />);
        expect(useFormStore.getState().endDate).toBe(calculatedEnd());
      });

      it("changes nothing about the end date without the customer's stored values", async () => {
        mockClients = [];
        prefill({ endDate: OWN_END, voucherDuration: "5" });
        await openPage();

        replace();

        expect(useFormStore.getState()).toMatchObject({
          clientId: null,
          endDate: OWN_END,
          keptEndDateInputs: { startDate: KEEP_START, voucherDuration: "5" },
        });
      });
    });
  });
});

// 기간을 쓰는 저장의 expectedEndDate는 폼을 열 때 불러온 저장값이어야 해요. 제출 직전에 다시 불러온 값을
// 기준으로 삼으면 항상 일치해서, 그사이 다른 곳에서 늘린 종료일을 오래된 폼이 덮어쓰게 돼요.
describe("mobile contract form - period save is guarded by the end date the form was loaded with", () => {
  const NEWER_STORED_END = "2026-10-30";

  function prefillFromDetail(client: Client) {
    useFormStore.getState().prefillFromContract({
      clientId: client.id,
      name: client.name,
      phone: client.phone ?? "",
      birthday: client.birthday ?? "",
      address: client.address ?? "",
      employeeId: EMPLOYEE.id,
      employeeName: EMPLOYEE.name,
      employeePhone: EMPLOYEE.phone,
      employee2Id: null,
      employee2Name: "",
      employee2Phone: "",
      startDate: STORED_START,
      endDate: STORED_END,
      fullPrice: client.fullPrice ?? "",
      grant: client.grant ?? "",
      actualPrice: client.actualPrice ?? "",
      voucherType: client.type ?? "",
      voucherDuration: client.duration != null ? String(client.duration) : "",
      area: "",
    });
  }

  async function submitFromDetail() {
    prefillFromDetail(makeClient());
    await renderPage();
    fireEvent.change(areaSelect(), { target: { value: "Namdonggu" } });
    next(); next(); next();
    submit();
  }

  it("sends the originally loaded end date, never a value read at submit time, when the period is left unedited", async () => {
    // The server moved to NEWER_STORED_END after the form loaded; the page only knows the loaded value.
    mockFetchClient.mockResolvedValue(makeClient({ endDate: `${NEWER_STORED_END}T00:00:00.000Z` }));
    mockClients = [makeClient({ startDate: `${STORED_START}T00:00:00.000Z`, endDate: `${STORED_END}T00:00:00.000Z` })];
    await renderOnStep(0);
    fireEvent.change(phoneInput(), { target: { value: "01099990000" } });
    next(); next(); next();
    submit();
    fireEvent.click(within(await screen.findByRole("dialog", { name: DIFF_TITLE })).getByRole("button", { name: UPDATE_CLIENT }));

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(mockFetchClient).not.toHaveBeenCalled();
    const dto = getUpdateDto();
    expect(dto).toEqual(expect.objectContaining({ endDate: STORED_END, expectedEndDate: STORED_END }));
    expect(dto.expectedEndDate).not.toBe(NEWER_STORED_END);
  });

  it("surfaces the backend's stale-period refusal, writes nothing further, and stays retryable", async () => {
    mockUpdateClient.mockRejectedValueOnce({
      response: {
        status: 409,
        data: createProblemDetails({
          code: "SERVICE_RECORD_WRITE_TARGET_CHANGED",
          requestId: "req-end-date-moved",
          status: 409,
        }),
      },
    });
    mockClients = [makeClient({ startDate: `${STORED_START}T00:00:00.000Z`, endDate: `${STORED_END}T00:00:00.000Z` })];
    await renderOnStep(0);
    fireEvent.change(phoneInput(), { target: { value: "01099990000" } });
    next(); next(); next();
    submit();
    fireEvent.click(within(await screen.findByRole("dialog", { name: DIFF_TITLE })).getByRole("button", { name: UPDATE_CLIENT }));

    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    expect(mockDispatchHeadless).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name: "계약서 생성" })).not.toBeDisabled());
  });

  it("keeps the period write out of the PATCH when the form never loaded a persisted end date (list missing)", async () => {
    mockFetchClient.mockResolvedValue(makeClient({ endDate: `${NEWER_STORED_END}T00:00:00.000Z` }));
    mockClients = [];

    await submitFromDetail();

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(mockFetchClient).not.toHaveBeenCalled();
    const dto = getUpdateDto();
    expect(dto).not.toHaveProperty("endDate");
    expect(dto).not.toHaveProperty("startDate");
    expect(dto).not.toHaveProperty("duration");
    expect(dto).not.toHaveProperty("expectedEndDate");
  });

  it("keeps the period write out of the PATCH while the client list is still loading", async () => {
    mockFetchClient.mockResolvedValue(makeClient({ endDate: `${NEWER_STORED_END}T00:00:00.000Z` }));
    mockClients = undefined;

    await submitFromDetail();

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(mockFetchClient).not.toHaveBeenCalled();
    expect(getUpdateDto()).not.toHaveProperty("expectedEndDate");
    expect(getUpdateDto()).not.toHaveProperty("endDate");
  });

  it("sends the user's edited end date together with the originally loaded one as expectedEndDate", async () => {
    mockClients = [makeClient({ startDate: `${STORED_START}T00:00:00.000Z`, endDate: `${STORED_END}T00:00:00.000Z` })];
    await renderOnStep(3);
    const edited = "2026-10-02";
    fireEvent.change(input("period-card_end-date-input"), { target: { value: edited } });
    submit();
    fireEvent.click(within(await screen.findByRole("dialog", { name: DIFF_TITLE })).getByRole("button", { name: UPDATE_CLIENT }));

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(getUpdateDto()).toEqual(expect.objectContaining({ endDate: edited, expectedEndDate: STORED_END }));
  });
});

// 이름과 전화번호를 직접 입력해 기존 고객과 일치한 경우(고객을 고르지 않음)에도, 고른 고객과 같은 확인 창을 거쳐요.
// 저장값은 고객 목록의 레코드에서 만들고 제출 단계에서 따로 불러오지 않아요.
describe("mobile contract form - an identity-matched client goes through the same period confirmation", () => {
  const TYPED_END = "2026-10-30";
  const SERVER_MOVED_END = "2026-11-15";

  // 고객을 고르지 않고 이름·전화번호만 입력해요. 입력한 종료일이 있으면 마지막 단계에서 바꿔 넣어요.
  async function fillIdentityForm(overrides: { name?: string; phone?: string; endDate?: string } = {}) {
    await renderPage();
    fireEvent.change(document.getElementById("contract-create-client-name") as HTMLInputElement, {
      target: { value: overrides.name ?? "테스트 고객" },
    });
    fireEvent.change(phoneInput(), { target: { value: overrides.phone ?? "01055556666" } });
    fireEvent.change(addressInput(), { target: { value: "인천시 남동구" } });
    fireEvent.change(areaSelect(), { target: { value: "Namdonggu" } });
    next();
    fireEvent.click(screen.getByTestId("employee-autocomplete"));
    next();
    fireEvent.change(field("mobile_contracts-new_screen_root_page_root_form-scroll_selection-card_type-select"), {
      target: { value: "A가1형" },
    });
    fireEvent.change(field("mobile_contracts-new_screen_root_page_root_form-scroll_selection-card_duration-select"), {
      target: { value: "5" },
    });
    next();
    fireEvent.change(screen.getByLabelText(/시작일/), { target: { value: "20260910" } });
    if (overrides.endDate) {
      fireEvent.change(input("period-card_end-date-input"), { target: { value: overrides.endDate } });
    }
  }

  function endDateRow(dialog: HTMLElement): HTMLElement {
    return within(dialog).getByText("종료일").parentElement as HTMLElement;
  }

  it("shows the stored and typed end date, and sends the typed one guarded by the stored one once approved", async () => {
    await fillIdentityForm({ endDate: TYPED_END });
    submit();

    const dialog = await screen.findByRole("dialog", { name: DIFF_TITLE });
    expect(endDateRow(dialog).querySelector("del")).toHaveTextContent(STORED_END);
    expect(endDateRow(dialog).querySelector("strong")).toHaveTextContent(TYPED_END);
    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(mockDispatchHeadless).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: UPDATE_CLIENT }));

    await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
    expect(mockFetchClient).not.toHaveBeenCalled();
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expect(mockUpdateClient.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ id: 7 }));
    expect(getUpdateDto()).toEqual(expect.objectContaining({ endDate: TYPED_END, expectedEndDate: STORED_END }));
    expect(mockDispatchHeadless.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ endDate: TYPED_END }));
    expect(mockDispatchHeadless.mock.calls[0]?.[1]).toBe(7);
  });

  it("leaves the client record untouched when the user picks 계약서에만 반영", async () => {
    await fillIdentityForm({ endDate: TYPED_END });
    submit();

    fireEvent.click(within(await screen.findByRole("dialog", { name: DIFF_TITLE })).getByRole("button", { name: CONTRACT_ONLY }));

    await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(mockDispatchHeadless.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ endDate: TYPED_END }));
  });

  it("persists only the staff assignment, no period keys, for 계약서에만 반영 when the stored client has no primary employee", async () => {
    mockClients = [makeClient({ primaryEmployee: null })];
    await fillIdentityForm({ endDate: TYPED_END });
    submit();

    fireEvent.click(within(await screen.findByRole("dialog", { name: DIFF_TITLE })).getByRole("button", { name: CONTRACT_ONLY }));

    await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expect(mockUpdateClient).toHaveBeenCalledWith({
      id: 7,
      dto: { primaryEmployeeId: EMPLOYEE.id, secondaryEmployeeId: null },
    });
  });

  it("sends nothing and stays submittable when the dialog is dismissed", async () => {
    await fillIdentityForm({ endDate: TYPED_END });
    submit();

    fireEvent.keyDown(await screen.findByRole("dialog", { name: DIFF_TITLE }), { key: "Escape" });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(mockDispatchHeadless).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name: "계약서 생성" })).not.toBeDisabled());
  });

  it("keeps the period out of the update and says so for a finalized client", async () => {
    mockClients = [makeClient({ serviceRecordPeriodLocked: true })];
    await fillIdentityForm({ endDate: TYPED_END });
    submit();

    const dialog = await screen.findByRole("dialog", { name: DIFF_TITLE });
    expect(within(dialog).getByText(PERIOD_LOCKED_NOTE)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: UPDATE_CLIENT }));

    await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
    const dto = getUpdateDto();
    expect(dto).not.toHaveProperty("startDate");
    expect(dto).not.toHaveProperty("endDate");
    expect(dto).not.toHaveProperty("duration");
    expect(dto).not.toHaveProperty("expectedEndDate");
    expect(mockDispatchHeadless.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ endDate: TYPED_END }));
  });

  it("does not ask, and skips the client update, when the typed values equal the stored client", async () => {
    await fillIdentityForm({ endDate: STORED_END });
    submit();

    await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("still omits the period keys, without a dialog, when only the phone number matches", async () => {
    await fillIdentityForm({ name: "다른 이름", endDate: TYPED_END });
    submit();

    await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mockFetchClient).not.toHaveBeenCalled();
    const dto = getUpdateDto();
    expect(dto).not.toHaveProperty("startDate");
    expect(dto).not.toHaveProperty("endDate");
    expect(dto).not.toHaveProperty("duration");
    expect(dto).not.toHaveProperty("expectedEndDate");
  });

  it("refreshes the client list on a stale-period refusal, then re-asks with the server's end date and sends it as expectedEndDate", async () => {
    mockUpdateClient.mockRejectedValueOnce({
      response: {
        status: 409,
        data: createProblemDetails({
          code: "SERVICE_RECORD_WRITE_TARGET_CHANGED",
          requestId: "req-end-date-moved",
          status: 409,
        }),
      },
    });
    // 다시 받아 온 목록에는 그사이 늘어난 종료일이 들어 있어요.
    mockInvalidateQueries.mockImplementation(async () => {
      mockClients = [makeClient({ endDate: SERVER_MOVED_END })];
    });
    await fillIdentityForm({ endDate: TYPED_END });
    submit();
    fireEvent.click(within(await screen.findByRole("dialog", { name: DIFF_TITLE })).getByRole("button", { name: UPDATE_CLIENT }));

    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expect(getUpdateDto()).toEqual(expect.objectContaining({ expectedEndDate: STORED_END }));
    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["clients"] });
    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ["dashboard", "due"] });
    expect(mockDispatchHeadless).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name: "계약서 생성" })).not.toBeDisabled());

    submit();
    const dialog = await screen.findByRole("dialog", { name: DIFF_TITLE });
    expect(endDateRow(dialog).querySelector("del")).toHaveTextContent(SERVER_MOVED_END);
    expect(mockDispatchHeadless).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: UPDATE_CLIENT }));

    await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
    expect(mockUpdateClient).toHaveBeenCalledTimes(2);
    expect(mockUpdateClient.mock.calls[1]?.[0]).toEqual(expect.objectContaining({
      id: 7,
      dto: expect.objectContaining({ endDate: TYPED_END, expectedEndDate: SERVER_MOVED_END }),
    }));
    expect(mockFetchClient).not.toHaveBeenCalled();
  });
});

describe("mobile contract form - leaving before the first write keeps the draft", () => {
  type RefreshResult = Awaited<ReturnType<UseBusinessDayCalendarResult["refreshForSave"]>>;
  type WriteTarget = "a new client" | "a phone-matched client" | "an unchanged client";

  const mockedCalendarHook = jest.mocked(useBusinessDayCalendar);
  const mockedOpenStream = jest.mocked(openAuthenticatedEventSource);
  const unchanged: RefreshResult = { ok: true, calendar: KR_BUILTIN_CALENDAR, changed: false };
  const calendarResult = (
    refreshForSave: UseBusinessDayCalendarResult["refreshForSave"] = async () => unchanged,
  ): UseBusinessDayCalendarResult => ({
    calendar: KR_BUILTIN_CALENDAR,
    ready: true,
    error: null,
    retry: jest.fn(),
    refreshForSave,
    version: KR_BUILTIN_CALENDAR.version,
  });

  const typedAmounts = { fullPrice: "120000", grant: "65000", actualPrice: "55000" };
  // The stored client's own amounts, typed by hand: nothing differs, so the client update is skipped.
  const retypedAmounts = { fullPrice: "100000", grant: "50000", actualPrice: "50000" };
  const noAmounts = { fullPrice: "", grant: "", actualPrice: "" };
  // Title only: the whole call, so a description or a second toast would fail.
  const NOT_CREATED = { variant: "destructive", title: "계약서를 생성하지 못했어요" };

  const priceInputs = () => [
    input("price-card_full-price-input"), input("price-card_grant-input"), input("price-card_actual-price-input"),
  ];
  const clientNameInput = () => within(field("mobile_contracts-new_client_name-field")).getByRole("textbox");

  beforeEach(() => {
    mockedCalendarHook.mockReturnValue(calendarResult());
  });

  afterEach(() => {
    mockedCalendarHook.mockReturnValue(calendarResult());
  });

  function holdCalendarCheck() {
    let resolve!: (result: RefreshResult) => void;
    let reject!: (error: Error) => void;
    const pending = new Promise<RefreshResult>((onResolve, onReject) => {
      resolve = onResolve;
      reject = onReject;
    });
    const refreshForSave = jest.fn(() => pending);
    mockedCalendarHook.mockReturnValue(calendarResult(refreshForSave));
    return {
      refreshForSave,
      resolve: (result: RefreshResult) => act(async () => resolve(result)),
      reject: () => act(async () => reject(new Error("calendar unavailable"))),
    };
  }

  async function openDraft(target: WriteTarget, amounts: typeof typedAmounts | null) {
    const { default: ContractCreationPage } = await import("./page");
    const view = render(<ContractCreationPage />);
    selectStoredClient();
    if (target !== "an unchanged client") {
      fireEvent.change(clientNameInput(), { target: { value: "새로운 고객" } });
      if (target === "a new client") fireEvent.change(phoneInput(), { target: { value: "01012341234" } });
      fireEvent.change(areaSelect(), { target: { value: "Namdonggu" } });
    }
    next();
    next();
    if (amounts) {
      const [fullPrice, grant, actualPrice] = priceInputs();
      // A change event needs a new value, so clear the table amount before typing it again.
      for (const priceInput of [fullPrice, grant, actualPrice]) {
        fireEvent.change(priceInput, { target: { value: "" } });
      }
      fireEvent.change(fullPrice, { target: { value: amounts.fullPrice } });
      fireEvent.change(grant, { target: { value: amounts.grant } });
      fireEvent.change(actualPrice, { target: { value: amounts.actualPrice } });
    }
    next();
    return view;
  }

  function expectNothingWrittenOrSent() {
    expect(mockCreateClient).not.toHaveBeenCalled();
    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(mockedOpenStream).not.toHaveBeenCalled();
    expect(mockDispatchHeadless).not.toHaveBeenCalled();
  }

  it.each(["a new client", "a phone-matched client", "an unchanged client"] as const)(
    "keeps hand-typed amounts and writes nothing after leaving during the calendar check (%s)",
    async (target) => {
      const amounts = target === "an unchanged client" ? retypedAmounts : typedAmounts;
      const check = holdCalendarCheck();
      const view = await openDraft(target, amounts);
      submit();
      expect(check.refreshForSave).toHaveBeenCalledTimes(1);

      view.unmount();
      expect(useFormStore.getState()).toMatchObject({ ...amounts, pricesManuallyEdited: true });

      await check.resolve(unchanged);
      expectNothingWrittenOrSent();
      expect(useFormStore.getState()).toMatchObject({ ...amounts, pricesManuallyEdited: true });
      expect(mockToast.mock.calls).toEqual([[NOT_CREATED]]);
    },
  );

  it.each(["calendar changed", "check failed", "check rejected"] as const)(
    "keeps hand-typed amounts after leaving during a calendar check that ends as %s",
    async (ending) => {
      const check = holdCalendarCheck();
      const view = await openDraft("a new client", typedAmounts);
      submit();
      view.unmount();
      expect(useFormStore.getState()).toMatchObject({ ...typedAmounts, pricesManuallyEdited: true });

      if (ending === "check rejected") await check.reject();
      else await check.resolve(ending === "check failed" ? { ok: false } : { ...unchanged, changed: true });
      expectNothingWrittenOrSent();
      expect(useFormStore.getState()).toMatchObject({ ...typedAmounts, pricesManuallyEdited: true });
      // A rejected check is a failure the page would have shown in its alert, so its title is used.
      expect(mockToast.mock.calls).toEqual([[ending === "check rejected"
        ? { variant: "destructive", title: buildContractSubmissionAlert(new Error("calendar unavailable")).title }
        : NOT_CREATED]]);
    },
  );

  it("shows the kept amounts again and sends them once on a new submit", async () => {
    const check = holdCalendarCheck();
    const view = await openDraft("a new client", typedAmounts);
    submit();
    view.unmount();
    await check.resolve(unchanged);

    mockedCalendarHook.mockReturnValue(calendarResult());
    await renderPage();
    fireEvent.change(areaSelect(), { target: { value: "Namdonggu" } });
    next();
    next();
    priceInputs().forEach((priceInput, index) => {
      expect(priceInput).toHaveValue(["120,000", "65,000", "55,000"][index]);
    });
    next();
    submit();

    await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
    expect(mockDispatchHeadless.mock.calls[0][0]).toMatchObject({ ...typedAmounts, customerName: "새로운 고객" });
    expect(mockCreateClient).toHaveBeenCalledTimes(1);
    expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining(typedAmounts));
  });

  it.each(["without pressing submit", "during the calendar check"])(
    "treats table-filled amounts the same when staff leave %s",
    async (leave) => {
      const check = holdCalendarCheck();
      const view = await openDraft("a new client", null);
      expect(useFormStore.getState()).toMatchObject({ ...retypedAmounts, pricesManuallyEdited: false });
      if (leave === "during the calendar check") submit();

      view.unmount();
      expect(useFormStore.getState()).toMatchObject({ ...noAmounts, pricesManuallyEdited: false });
      await check.resolve(unchanged);
      expectNothingWrittenOrSent();
      expect(mockToast.mock.calls).toEqual(leave === "during the calendar check" ? [[NOT_CREATED]] : []);

      await renderPage();
      expect(useFormStore.getState()).toMatchObject({ ...retypedAmounts, pricesManuallyEdited: false });
    },
  );

  it("keeps the amounts and closes the progress stream after leaving while it opens", async () => {
    const close = jest.fn();
    let openStream!: (source: EventSource) => void;
    mockedOpenStream.mockImplementationOnce(() => new Promise<EventSource>((resolve) => {
      openStream = resolve;
    }));
    const view = await openDraft("an unchanged client", retypedAmounts);
    submit();
    await waitFor(() => expect(mockedOpenStream).toHaveBeenCalledTimes(1));

    view.unmount();
    expect(useFormStore.getState()).toMatchObject({ ...retypedAmounts, pricesManuallyEdited: true });

    await act(async () => openStream({ addEventListener: jest.fn(), close } as unknown as EventSource));
    expect(close).toHaveBeenCalled();
    expect(mockToast.mock.calls).toEqual([[NOT_CREATED]]);
    expect(mockDispatchHeadless).not.toHaveBeenCalled();
    expect(mockCreateClient).not.toHaveBeenCalled();
    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(useFormStore.getState()).toMatchObject({ ...retypedAmounts, pricesManuallyEdited: true });
  });

  it("keeps the draft when the back button is pressed during the calendar check", async () => {
    const check = holdCalendarCheck();
    const view = await openDraft("a new client", typedAmounts);
    submit();

    fireEvent.click(screen.getByRole("button", { name: "계약 목록으로 돌아가기" }));
    expect(mockPush).toHaveBeenCalledWith("/contracts");
    const draft = { ...typedAmounts, pricesManuallyEdited: true, name: "새로운 고객", voucherType: "A가1형" };
    expect(useFormStore.getState()).toMatchObject(draft);
    view.unmount();
    expect(useFormStore.getState()).toMatchObject(draft);

    await check.resolve(unchanged);
    expectNothingWrittenOrSent();
    expect(useFormStore.getState()).toMatchObject(draft);
    expect(mockToast.mock.calls).toEqual([[NOT_CREATED]]);
  });

  it("writes nothing when the client difference question is answered after the page is gone", async () => {
    const view = await openDraft("an unchanged client", typedAmounts);
    submit();
    const dialog = await screen.findByRole("dialog", { name: DIFF_TITLE });
    const answer = within(dialog).getByRole("button", { name: UPDATE_CLIENT });
    const propsKey = Object.keys(answer).find((key) => key.startsWith("__reactProps$")) ?? "";
    const { onClick } = (answer as unknown as Record<string, { onClick: (event: unknown) => void }>)[propsKey];

    view.unmount();
    await act(async () => onClick({ preventDefault: jest.fn(), defaultPrevented: false }));

    expectNothingWrittenOrSent();
    expect(mockToast).not.toHaveBeenCalled();
    expect(useFormStore.getState()).toMatchObject({ ...typedAmounts, pricesManuallyEdited: true });
  });

  it("keeps the amounts after leaving a submission that was locked before anything was written", async () => {
    mockedOpenStream.mockImplementationOnce(() => Promise.reject(new Error("stream unavailable")));
    const view = await openDraft("an unchanged client", typedAmounts);
    submit();
    fireEvent.click(await screen.findByRole("button", { name: CONTRACT_ONLY }));
    await waitFor(() => expect(screen.getByRole("button", { name: "계약서 생성" })).toBeDisabled());
    expect(screen.getByRole("button", { name: "계약 목록에서 상태 확인" })).toBeVisible();
    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(mockDispatchHeadless).not.toHaveBeenCalled();

    view.unmount();
    expect(useFormStore.getState()).toMatchObject({ ...typedAmounts, pricesManuallyEdited: true });

    await renderPage();
    fireEvent.change(areaSelect(), { target: { value: "Namdonggu" } });
    next();
    next();
    next();
    submit();
    fireEvent.click(await screen.findByRole("button", { name: CONTRACT_ONLY }));
    await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));
    expect(mockDispatchHeadless.mock.calls[0][0]).toMatchObject(typedAmounts);
  });

  it("keeps the amounts after leaving a retry that has not written yet, although the first try did", async () => {
    const refreshForSave = jest.fn<Promise<RefreshResult>, []>(async () => unchanged);
    mockedCalendarHook.mockReturnValue(calendarResult(refreshForSave));
    mockDispatchHeadless.mockResolvedValueOnce({ ok: false, reason: "template_workflow_config_invalid" });
    const view = await openDraft("a new client", typedAmounts);
    submit();
    await waitFor(() => expect(screen.getByRole("button", { name: "계약서 생성" })).toBeEnabled());
    expect(mockCreateClient).toHaveBeenCalledTimes(1);
    expect(mockDispatchHeadless).toHaveBeenCalledTimes(1);

    let finishCheck!: (result: RefreshResult) => void;
    refreshForSave.mockImplementationOnce(() => new Promise<RefreshResult>((resolve) => {
      finishCheck = resolve;
    }));
    submit();
    expect(refreshForSave).toHaveBeenCalledTimes(2);

    view.unmount();
    expect(useFormStore.getState()).toMatchObject({ ...typedAmounts, pricesManuallyEdited: true });

    await act(async () => finishCheck(unchanged));
    expect(mockDispatchHeadless).toHaveBeenCalledTimes(1);
    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(mockToast.mock.calls).toEqual([[NOT_CREATED]]);
    expect(useFormStore.getState()).toMatchObject({ ...typedAmounts, pricesManuallyEdited: true });
  });

  it.each(["a new client", "a phone-matched client"] as const)(
    "still clears the amounts and sends after leaving while %s is being written",
    async (target) => {
      let finishWrite!: (client: { id: number }) => void;
      const write = target === "a new client" ? mockCreateClient : mockUpdateClient;
      write.mockReturnValueOnce(new Promise<{ id: number }>((resolve) => {
        finishWrite = resolve;
      }));
      const view = await openDraft(target, typedAmounts);
      submit();
      await waitFor(() => expect(write).toHaveBeenCalledTimes(1));

      view.unmount();
      expect(useFormStore.getState()).toMatchObject({ ...noAmounts, pricesManuallyEdited: false });

      await act(async () => finishWrite({ id: 8 }));
      expect(mockDispatchHeadless).toHaveBeenCalledTimes(1);
      expect(mockDispatchHeadless.mock.calls[0][0]).toMatchObject(typedAmounts);
      expect(mockToast).not.toHaveBeenCalled();
    },
  );

  const duplicatePhone = () => ({
    isAxiosError: true,
    response: { status: 409, data: { code: "CLIENT_PHONE_ALREADY_REGISTERED" } },
  });

  it("says so when staff leave before the duplicate-phone question could be asked", async () => {
    let refuse!: (error: unknown) => void;
    mockCreateClient.mockReturnValueOnce(new Promise((_resolve, reject) => {
      refuse = reject;
    }));
    const view = await openDraft("a new client", typedAmounts);
    submit();
    await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(1));

    view.unmount();
    await act(async () => refuse(duplicatePhone()));

    expect(mockCreateClient).toHaveBeenCalledTimes(1);
    expect(mockDispatchHeadless).not.toHaveBeenCalled();
    expect(mockToast.mock.calls).toEqual([[NOT_CREATED]]);
  });

  const nothingApplied = () => ({
    isAxiosError: true,
    response: {
      status: 400,
      data: createProblemDetails({
        code: "VALIDATION_FAILED", outcome: "NOT_APPLIED", requestId: "req-not-applied", status: 400,
      }),
    },
  });
  type Gate = { settle: () => Promise<void>; reached: () => Promise<void> };
  function failLater(mock: jest.Mock, outcome: { resolve: unknown } | { reject: unknown }): Gate {
    let settle!: () => void;
    mock.mockReturnValueOnce(new Promise((resolve, reject) => {
      settle = () => ("resolve" in outcome ? resolve(outcome.resolve) : reject(outcome.reject));
    }));
    return {
      settle: () => act(async () => settle()),
      reached: () => waitFor(() => expect(mock).toHaveBeenCalledTimes(1)),
    };
  }
  const lateFailures: [string, () => Gate, () => string][] = [
    [
      "the send answers with a failure",
      () => failLater(mockDispatchHeadless, { resolve: { ok: false, reason: "provider_timeout" } }),
      () => CONTRACT_OUTCOME_COPY.UNKNOWN.title,
    ],
    [
      "the send throws",
      () => failLater(mockDispatchHeadless, { reject: new Error("socket hang up") }),
      () => CONTRACT_OUTCOME_COPY.UNKNOWN.title,
    ],
    [
      "the send reports a template failure",
      () => failLater(mockDispatchHeadless, {
        resolve: { ok: false, reason: "template_workflow_config_invalid" },
      }),
      () => buildHeadlessProviderFailureAlert("template_workflow_config_invalid")?.title ?? "",
    ],
    [
      "the registration is refused",
      () => failLater(mockCreateClient, { reject: nothingApplied() }),
      () => buildContractSubmissionAlert(nothingApplied()).title,
    ],
  ];

  it.each(lateFailures)("shows one toast when %s after staff left", async (_case, arrange, title) => {
    const gate = arrange();
    const view = await openDraft("a new client", typedAmounts);
    submit();
    await gate.reached();

    view.unmount();
    expect(mockToast).not.toHaveBeenCalled();
    await gate.settle();

    expect(title()).not.toBe("");
    expect(mockToast.mock.calls).toEqual([[{ variant: "destructive", title: title() }]]);
  });

  it.each(lateFailures)("shows the alert and no toast when %s while staff stay", async (_case, arrange, title) => {
    const gate = arrange();
    await openDraft("a new client", typedAmounts);
    submit();
    await gate.reached();

    await gate.settle();

    expect(field("mobile_contracts-new_screen_root_submission-alert")).toHaveTextContent(title());
    expect(mockToast).not.toHaveBeenCalled();
  });

  describe("a signing window that can no longer open because staff left", () => {
    const UNCONFIRMED = { variant: "destructive", title: CONTRACT_OUTCOME_COPY.UNKNOWN.title };
    // Past the delay the page waits before it opens the window.
    const pastWindowDelay = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 700)));
    const refusedBeforeSend = { ok: false, reason: "template_navigation_failed", fallbackHint: "iframe" };

    const leavingPoints: [string, (answer: object) => Promise<void>][] = [
      [
        "while the contract is being sent",
        async (answer) => {
          const send = failLater(mockDispatchHeadless, { resolve: answer });
          mockGenerateDocument.mockResolvedValueOnce({ mode: { type: "01" } });
          const view = await openDraft("a new client", typedAmounts);
          submit();
          await send.reached();
          view.unmount();
          await send.settle();
        },
      ],
      [
        "while the signing document is being prepared",
        async (answer) => {
          mockDispatchHeadless.mockResolvedValueOnce(answer);
          const prepare = failLater(mockGenerateDocument, { resolve: { mode: { type: "01" } } });
          const view = await openDraft("a new client", typedAmounts);
          submit();
          await prepare.reached();
          view.unmount();
          await prepare.settle();
        },
      ],
      [
        "just before the window opens",
        async (answer) => {
          mockDispatchHeadless.mockResolvedValueOnce(answer);
          mockGenerateDocument.mockResolvedValueOnce({ mode: { type: "01" } });
          const view = await openDraft("a new client", typedAmounts);
          submit();
          await waitFor(() => expect(mockGenerateDocument).toHaveBeenCalledTimes(1));
          await act(async () => {});
          expect(mockOpenDocument).not.toHaveBeenCalled();
          view.unmount();
        },
      ],
    ];

    it.each(leavingPoints)("shows one toast after leaving %s", async (_case, leave) => {
      await leave(refusedBeforeSend);
      await pastWindowDelay();

      expect(mockOpenDocument).not.toHaveBeenCalled();
      expect(mockDispatchHeadless).toHaveBeenCalledTimes(1);
      expect(mockToast.mock.calls).toEqual([[NOT_CREATED]]);
    });

    it.each(leavingPoints.flatMap(([point, leave]) => ["creating", "sent"].map(
      (failedStep) => [point, failedStep, leave] as const,
    )))(
      "does not claim nothing was created after leaving %s when the send failed at %s",
      async (_case, failedStep, leave) => {
        await leave({ ...refusedBeforeSend, failedStep });
        await pastWindowDelay();

        expect(mockOpenDocument).not.toHaveBeenCalled();
        expect(mockToast.mock.calls).toEqual([[UNCONFIRMED]]);
      },
    );

    it("shows one toast when the signing document cannot be prepared after staff left", async () => {
      mockDispatchHeadless.mockResolvedValueOnce(refusedBeforeSend);
      const prepare = failLater(mockGenerateDocument, { reject: new Error("socket hang up") });
      const view = await openDraft("a new client", typedAmounts);
      submit();
      await prepare.reached();

      view.unmount();
      await prepare.settle();
      await pastWindowDelay();

      expect(mockOpenDocument).not.toHaveBeenCalled();
      expect(mockToast.mock.calls).toEqual([[UNCONFIRMED]]);
    });

    it("opens the window and shows no toast while staff stay", async () => {
      mockDispatchHeadless.mockResolvedValueOnce(refusedBeforeSend);
      mockGenerateDocument.mockResolvedValueOnce({ mode: { type: "01" } });
      await openDraft("a new client", typedAmounts);
      submit();

      await waitFor(() => expect(mockOpenDocument).toHaveBeenCalledTimes(1), { timeout: 5000 });
      expect(mockToast).not.toHaveBeenCalled();
    });
  });

  describe("a draft that now describes someone else, and the feedback of a failed draft", () => {
    const KNOWN_FAILURE = { ok: false, reason: "template_workflow_config_invalid" };
    const OTHER_PHONE = "010-7777-8888";
    const otherClient = () => makeClient({ id: 9, name: "다른 고객", phone: "01077778888" });

    const previousButton = () => screen.getByRole("button", { name: "이전" });
    const submissionAlert = () => document.querySelector(
      '[data-component="mobile_contracts-new_screen_root_submission-alert"]',
    );
    const dispatchedClientId = (call: number): unknown => mockDispatchHeadless.mock.calls[call]?.[1];

    beforeEach(() => {
      // clearAllMocks keeps queued one-time answers, so a failed test would hand its own to the next one.
      mockCreateClient.mockReset().mockResolvedValue({ id: 8 });
      mockDispatchHeadless.mockReset().mockResolvedValue({ ok: true, documentId: "doc-1", durationMs: 1 });
    });

    function backToFirstStep() {
      for (let step = 0; step < 3; step += 1) fireEvent.click(previousButton());
    }

    function forwardToLastStep() {
      next();
      next();
      next();
    }

    async function waitForSubmissionToEnd() {
      await waitFor(() => expect(previousButton()).toBeEnabled());
      await waitFor(() => expect(screen.getByRole("button", { name: "계약서 생성" })).toBeInTheDocument());
    }

    async function submitAndFail() {
      submit();
      await waitFor(() => expect(submissionAlert()).not.toBeNull());
      await waitForSubmissionToEnd();
    }

    it.each(["the calendar check", "the registration", "the dispatch"] as const)(
      "locks the previous-step button while %s is pending and frees it after a known failure",
      async (pending) => {
        let finish!: () => Promise<unknown>;
        const hold = (mock: jest.Mock, value: unknown) => {
          mock.mockReturnValueOnce(new Promise((resolve) => {
            finish = () => act(async () => resolve(value));
          }));
        };
        if (pending === "the calendar check") {
          const check = holdCalendarCheck();
          finish = () => check.resolve(unchanged);
        }
        if (pending === "the registration") hold(mockCreateClient, { id: 8 });
        if (pending === "the dispatch") hold(mockDispatchHeadless, KNOWN_FAILURE);
        else mockDispatchHeadless.mockResolvedValueOnce(KNOWN_FAILURE);

        await openDraft("a new client", typedAmounts);
        submit();
        if (pending === "the registration") await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(1));
        if (pending === "the dispatch") await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(1));

        expect(previousButton()).toBeDisabled();
        invokeReactClick(previousButton());
        expect(input("period-card_start-date-input")).toBeInTheDocument();

        await finish();
        await waitFor(() => expect(submissionAlert()).not.toBeNull());
        await waitFor(() => expect(previousButton()).toBeEnabled());
        fireEvent.click(previousButton());
        expect(priceInputs()[0]).toBeInTheDocument();
      },
    );

    async function answerRegistrationAfterTheDraftChanged(change: { name?: string; phone?: string }) {
      let finishCreate!: (client: { id: number }) => void;
      mockCreateClient.mockReturnValueOnce(new Promise<{ id: number }>((resolve) => {
        finishCreate = resolve;
      }));
      mockDispatchHeadless.mockResolvedValueOnce(KNOWN_FAILURE);
      const view = await openDraft("a new client", typedAmounts);
      submit();
      await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(1));
      const sent = mockCreateClient.mock.calls[0][0] as { name: string; phone: string };

      // The screen offers no way here during a submission, so the draft is changed in the store.
      act(() => {
        if (change.name) useFormStore.getState().setName(change.name);
        if (change.phone) useFormStore.getState().setPhone(change.phone);
      });
      await act(async () => finishCreate({ id: 8 }));
      await waitFor(() => expect(submissionAlert()).not.toBeNull());
      await waitForSubmissionToEnd();
      // The run itself goes on with what it sent.
      expect(dispatchedClientId(0)).toBe(8);
      return { view, sent };
    }

    it.each([
      ["the name and phone", { name: "다른 고객", phone: OTHER_PHONE }],
      ["only the phone", { phone: OTHER_PHONE }],
    ])("does not attach a late registration answer to a draft whose %s changed", async (_case, change) => {
      const { view, sent } = await answerRegistrationAfterTheDraftChanged(change);
      expect(useFormStore.getState().clientId).toBeNull();

      mockClients = [makeClient(), makeClient({ id: 8, name: sent.name, phone: sent.phone })];
      const { default: ContractCreationPage } = await import("./page");
      view.rerender(<ContractCreationPage />);
      mockCreateClient.mockResolvedValueOnce({ id: 12 });
      submit();

      await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(2));
      expect(mockUpdateClient).not.toHaveBeenCalled();
      expect(dispatchedClientId(1)).toBe(12);
    });

    it("does not attach a late registration answer to a draft whose name changed", async () => {
      await answerRegistrationAfterTheDraftChanged({ name: "다른 고객" });

      expect(useFormStore.getState().clientId).toBeNull();
    });

    it("does not keep an unattached registration for a retry, even after the draft is changed back", async () => {
      const { sent } = await answerRegistrationAfterTheDraftChanged({ phone: OTHER_PHONE });
      act(() => useFormStore.getState().setPhone(sent.phone));
      mockCreateClient.mockResolvedValueOnce({ id: 12 });
      submit();

      await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(2));
      expect(mockCreateClient).toHaveBeenCalledTimes(2);
      expect(dispatchedClientId(1)).toBe(12);
    });

    it.each([
      ["picking another client", () => {
        mockClients = [otherClient()];
        fireEvent.click(screen.getByRole("button", { name: "기존 고객 선택" }));
      }],
      ["picking the same client again", () => fireEvent.click(screen.getByRole("button", { name: "기존 고객 선택" }))],
      ["the clear button", () => fireEvent.click(screen.getByRole("button", { name: "고객 선택 해제" }))],
      ["typing over the picked client's name", () => {
        fireEvent.change(clientNameInput(), { target: { value: "다른 이름" } });
      }],
      ["choosing manual entry", () => fireEvent.click(screen.getByRole("button", { name: "직접 입력" }))],
    ])("clears a failed submission's alert after %s", async (_case, changeClient) => {
      mockDispatchHeadless.mockResolvedValueOnce(KNOWN_FAILURE);
      await openDraft("an unchanged client", null);
      await submitAndFail();
      backToFirstStep();
      expect(submissionAlert()).not.toBeNull();

      changeClient();

      expect(submissionAlert()).toBeNull();
    });

    it("clears the changed-calendar message when another client is picked", async () => {
      mockedCalendarHook.mockReturnValue(calendarResult(async () => ({ ...unchanged, changed: true })));
      await openDraft("an unchanged client", null);
      submit();
      expect(await screen.findByText(CALENDAR_CHANGED_FOR_SAVE_MESSAGE)).toBeInTheDocument();
      await waitForSubmissionToEnd();
      backToFirstStep();

      mockClients = [otherClient()];
      selectStoredClient();
      forwardToLastStep();

      expect(screen.queryByText(CALENDAR_CHANGED_FOR_SAVE_MESSAGE)).toBeNull();
    });

    it("keeps the alert while the name of a hand-typed draft is edited", async () => {
      mockDispatchHeadless.mockResolvedValueOnce(KNOWN_FAILURE);
      await openDraft("a phone-matched client", null);
      await submitAndFail();
      backToFirstStep();

      fireEvent.change(clientNameInput(), { target: { value: "새로운 고객님" } });

      expect(submissionAlert()).not.toBeNull();
    });

    it("keeps the changed-calendar message while the name of a hand-typed draft is edited", async () => {
      mockedCalendarHook.mockReturnValue(calendarResult(async () => ({ ...unchanged, changed: true })));
      await openDraft("a new client", null);
      submit();
      expect(await screen.findByText(CALENDAR_CHANGED_FOR_SAVE_MESSAGE)).toBeInTheDocument();
      await waitForSubmissionToEnd();
      backToFirstStep();

      fireEvent.change(clientNameInput(), { target: { value: "새로운 고객님" } });
      fireEvent.change(areaSelect(), { target: { value: "Namdonggu" } });
      forwardToLastStep();

      expect(screen.getByText(CALENDAR_CHANGED_FOR_SAVE_MESSAGE)).toBeInTheDocument();
    });

    it("keeps the alert and the disabled button after another pick while the submission is locked", async () => {
      mockDispatchHeadless.mockResolvedValueOnce({ ok: false, outcome: "UNKNOWN" });
      await openDraft("an unchanged client", null);
      await submitAndFail();
      backToFirstStep();

      mockClients = [otherClient()];
      selectStoredClient();

      expect(submissionAlert()).not.toBeNull();
      expect(screen.getByRole("button", { name: "다음" })).toBeDisabled();
    });

    async function failWithHandTypedStoredClient(match: "name and phone" | "phone only") {
      mockDispatchHeadless.mockResolvedValueOnce(KNOWN_FAILURE);
      await openDraft("a phone-matched client", retypedAmounts);
      if (match === "name and phone") {
        backToFirstStep();
        fireEvent.change(clientNameInput(), { target: { value: "테스트 고객" } });
        fireEvent.change(areaSelect(), { target: { value: "Namdonggu" } });
        forwardToLastStep();
      }
      await submitAndFail();
      expect(dispatchedClientId(0)).toBe(7);
    }

    it.each(["name and phone", "phone only"] as const)(
      "does not reuse a client matched by %s after only the phone was changed",
      async (match) => {
        await failWithHandTypedStoredClient(match);
        const updates = mockUpdateClient.mock.calls.length;
        backToFirstStep();
        fireEvent.change(phoneInput(), { target: { value: "01099990000" } });
        forwardToLastStep();
        submit();

        await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(2));
        expect(mockUpdateClient).toHaveBeenCalledTimes(updates);
        expect(mockCreateClient).toHaveBeenCalledTimes(1);
        expect(dispatchedClientId(1)).toBe(8);
      },
    );

    it.each(["name and phone", "phone only"] as const)(
      "reuses a client matched by %s on a retry with nothing changed",
      async (match) => {
        await failWithHandTypedStoredClient(match);
        const updates = mockUpdateClient.mock.calls.length;
        submit();

        await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(2));
        expect(mockUpdateClient).toHaveBeenCalledTimes(updates);
        expect(mockCreateClient).not.toHaveBeenCalled();
        expect(dispatchedClientId(1)).toBe(7);
      },
    );

    it("does not reuse a matched client after the draft's name was changed outside the client field", async () => {
      await failWithHandTypedStoredClient("phone only");
      mockClients = [makeClient(), makeClient({ id: 9, name: "다른 고객" })];
      act(() => useFormStore.getState().setName("다른 고객"));
      submit();

      await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(2));
      expect(dispatchedClientId(1)).toBe(9);
    });

    it("updates the client it registered, without a question, after only the address was changed", async () => {
      mockDispatchHeadless.mockResolvedValueOnce(KNOWN_FAILURE);
      mockCreateClient.mockImplementationOnce(async (payload: { name: string; phone: string }) => {
        mockClients = [makeClient(), makeClient({ id: 8, name: payload.name, phone: payload.phone })];
        return { id: 8 };
      });
      await openDraft("a new client", typedAmounts);
      await submitAndFail();
      backToFirstStep();
      fireEvent.change(addressInput(), { target: { value: "인천시 서구" } });
      forwardToLastStep();
      submit();

      await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(2));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(mockCreateClient).toHaveBeenCalledTimes(1);
      expect(mockUpdateClient).toHaveBeenCalledTimes(1);
      expect(mockUpdateClient.mock.calls[0][0]).toMatchObject({ id: 8, dto: { address: "인천시 서구" } });
    });

    it.each([
      [
        "a duplicate pending document",
        { reason: "duplicate_pending_document" },
        "최근 생성된 진행 중 문서가 있어 계약 목록에서 상태를 확인해 주세요.",
      ],
      [
        "the final fallback",
        { reason: "provider_timeout", fallbackHint: "iframe" },
        "백엔드 자동 처리 시간이 초과됐어요",
      ],
      [
        "an incomplete mirror",
        { reason: "local_persist_failed", remoteDocumentId: "doc-remote", adopted: true },
        "전자문서와 PDF 동기화가 완료되지 않았습니다. 계약 목록에서 상태를 확인해 주세요.",
      ],
      [
        "an adopt call that throws",
        { reason: "local_persist_failed", remoteDocumentId: "doc-remote", adopted: false },
        "전자문서 등록 상태를 확인할 수 없어 계약 목록에서 확인해 주세요.",
      ],
    ])("keeps the hint with the locked alert after another pick following %s", async (_case, result, hint) => {
      const { adopted, ...dispatch } = result as { adopted?: boolean };
      mockAdoptDocument.mockReset();
      if (adopted === true) mockAdoptDocument.mockResolvedValueOnce({ warnings: ["mirror_sync_failed"] });
      if (adopted === false) mockAdoptDocument.mockRejectedValueOnce(new Error("socket hang up"));
      mockDispatchHeadless.mockResolvedValueOnce({ ok: false, ...dispatch });
      await openDraft("an unchanged client", null);
      await submitAndFail();
      backToFirstStep();

      mockClients = [otherClient()];
      selectStoredClient();

      expect(document.querySelector(
        '[data-component="mobile_contracts-new_screen_root_submission-alert_hint"]',
      )).toHaveTextContent(hint);
    });

    describe("a customer reused through the duplicate-phone question", () => {
      const REUSE_DIALOG = "계약서 생성 확인";
      const TYPED_NAME = "새로운 고객";
      const OTHER_STORED_NAME = "저장된 고객";
      const otherStoredClient = () => makeClient({ id: 3, name: "다른 저장 고객", phone: "01000000003" });
      // Stores a contract type and a payment date that differ from the draft's.
      const reusedClient = (name: string) => makeClient({
        id: 7, name, phone: "01012341234", areaId: "Seogu", copaymentReceivedDate: "2027-01-05",
      });
      const sentContract = (call: number) => mockDispatchHeadless.mock.calls[call]?.[0] as Record<string, unknown>;

      async function failWithReusedClient(storedName: string) {
        mockClients = [otherStoredClient()];
        mockCreateClient
          .mockRejectedValueOnce({
            isAxiosError: true,
            response: { status: 409, data: { code: "CLIENT_PHONE_ALREADY_REGISTERED" } },
          })
          .mockImplementationOnce(async () => {
            mockClients = [otherStoredClient(), reusedClient(storedName)];
            return { id: 7 };
          });
        mockDispatchHeadless.mockResolvedValueOnce(KNOWN_FAILURE);
        await openDraft("a new client", null);
        submit();
        const question = await screen.findByRole("dialog", { name: REUSE_DIALOG });
        fireEvent.click(within(question).getByRole("button", { name: "확인" }));
        await waitFor(() => expect(submissionAlert()).not.toBeNull());
        await waitForSubmissionToEnd();
        expect(mockCreateClient).toHaveBeenLastCalledWith(expect.objectContaining({ reuseExistingClient: true }));
        expect(dispatchedClientId(0)).toBe(7);
        expect(sentContract(0).area).toBe("Namdonggu");
      }

      function changeOnFirstStep(change: () => void) {
        backToFirstStep();
        change();
        forwardToLastStep();
      }

      async function retry() {
        submit();
        await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(2));
      }

      it("contracts the reused customer without writing its id to the form store", async () => {
        await failWithReusedClient(OTHER_STORED_NAME);

        expect(useFormStore.getState().clientId).toBeNull();
      });

      it("neither updates nor contracts the reused customer after only the phone was changed", async () => {
        await failWithReusedClient(OTHER_STORED_NAME);
        changeOnFirstStep(() => fireEvent.change(phoneInput(), { target: { value: "01099990000" } }));
        mockCreateClient.mockResolvedValueOnce({ id: 12 });
        await retry();

        expect(mockUpdateClient).not.toHaveBeenCalled();
        expect(dispatchedClientId(1)).toBe(12);
        expect(mockCreateClient).toHaveBeenCalledTimes(3);
        const registration = mockCreateClient.mock.calls[2][0] as Record<string, unknown>;
        expect(registration).toMatchObject({ name: TYPED_NAME, phone: "010-9999-0000" });
        expect(registration).not.toHaveProperty("reuseExistingClient");
      });

      it.each([
        ["another name", OTHER_STORED_NAME],
        ["the typed name", TYPED_NAME],
      ])("sends the same contract again on an unchanged retry (stored under %s)", async (_case, storedName) => {
        await failWithReusedClient(storedName);
        await retry();

        expect(screen.queryByRole("dialog")).toBeNull();
        expect(mockCreateClient).toHaveBeenCalledTimes(2);
        expect(mockUpdateClient).not.toHaveBeenCalled();
        expect(dispatchedClientId(1)).toBe(7);
        expect(sentContract(1).area).toBe(sentContract(0).area);
        expect(sentContract(1).copaymentReceivedDate).toBe(sentContract(0).copaymentReceivedDate);
      });

      it("updates the reused customer without a question when its stored name differs", async () => {
        await failWithReusedClient(OTHER_STORED_NAME);
        changeOnFirstStep(() => fireEvent.change(addressInput(), { target: { value: "인천시 서구" } }));
        await retry();

        expect(screen.queryByRole("dialog")).toBeNull();
        expect(mockUpdateClient).toHaveBeenCalledTimes(1);
        expect(mockUpdateClient.mock.calls[0][0]).toMatchObject({
          id: 7, dto: { address: "인천시 서구", areaId: "Namdonggu" },
        });
        expect(mockCreateClient).toHaveBeenCalledTimes(2);
        expect(dispatchedClientId(1)).toBe(7);
      });

      it.each([
        [UPDATE_CLIENT, 1],
        [CONTRACT_ONLY, 0],
      ])("asks about the matching customer's differences and follows %s", async (choice, updates) => {
        await failWithReusedClient(TYPED_NAME);
        changeOnFirstStep(() => fireEvent.change(addressInput(), { target: { value: "인천시 서구" } }));
        submit();
        const question = await screen.findByRole("dialog", { name: DIFF_TITLE });
        fireEvent.click(within(question).getByRole("button", { name: choice }));
        await waitFor(() => expect(mockDispatchHeadless).toHaveBeenCalledTimes(2));

        expect(mockUpdateClient).toHaveBeenCalledTimes(updates);
        expect(mockCreateClient).toHaveBeenCalledTimes(2);
        expect(dispatchedClientId(1)).toBe(7);
      });
    });
  });
});

describe("mobile contract form - type and duration come from the selected client", () => {
  const rows = (type: string) => [5, 10].map((duration) => ({
    type, duration, fullPrice: `${duration}00000`, grant: `${duration}0000`, actualPrice: `${duration}0000`,
  }));
  const rowsByType = new Map(["A가1형", "A통합1형"].map((type) => [type, rows(type)]));
  const noAmounts = { fullPrice: "", grant: "", actualPrice: "" };
  const nextClient = (overrides: Partial<Client>) => makeClient({
    id: 8, name: "이산모", phone: "01077778888", ...noAmounts, ...overrides,
  });

  beforeEach(() => {
    // The real hook is disabled, and so stays pending, while no type is chosen.
    mockUseVoucherPriceInfos.mockImplementation((type: string) => (
      type ? { data: rowsByType.get(type) } : { isPending: true }
    ));
  });

  async function selectClientAThenB(overrides: Partial<Client>) {
    await renderPage();
    selectStoredClient();
    expect(useFormStore.getState()).toMatchObject({ voucherType: "A가1형", voucherDuration: "5", fullPrice: "500000" });
    mockClients = [nextClient(overrides)];
    selectStoredClient();
  }

  it("leaves type, duration and amounts empty for a client with neither, after a client who had both", async () => {
    await selectClientAThenB({ type: null, duration: null });

    expect(useFormStore.getState()).toMatchObject({ clientId: 8, voucherType: "", voucherDuration: "", ...noAmounts });
    next();
    next();
    expect(input("selection-card_type-select")).toHaveValue("");
    expect(input("selection-card_duration-select")).toHaveValue("");
    // Nothing of the previous client can be submitted or offered as a change to this one.
    next();
    expect(screen.queryByRole("button", { name: "계약서 생성" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mockCreateClient).not.toHaveBeenCalled();
    expect(mockUpdateClient).not.toHaveBeenCalled();
    expect(mockDispatchHeadless).not.toHaveBeenCalled();
  });

  it.each([
    ["only a type", { type: "A통합1형", duration: null }, { voucherType: "A통합1형", voucherDuration: "" }],
    ["only a duration", { type: null, duration: 10 }, { voucherType: "", voucherDuration: "10" }],
  ])("takes nothing from the previous client for a client with %s", async (_case, stored, expected) => {
    await selectClientAThenB(stored);

    expect(useFormStore.getState()).toMatchObject({ clientId: 8, ...expected, ...noAmounts });
  });

  it("takes the next client's own type and duration", async () => {
    await selectClientAThenB({ type: "A통합1형", duration: 10 });

    expect(useFormStore.getState()).toMatchObject({
      clientId: 8, voucherType: "A통합1형", voucherDuration: "10",
      fullPrice: "1000000", grant: "100000", actualPrice: "100000",
    });
  });
});

describe("mobile contract form - a type looked up from the client's own amounts keeps its stored end date", () => {
  const STORED_PERIOD_START = "2026-10-12";
  // Deliberately not what ten business days from the start date calculate to.
  const STORED_PERIOD_END = "2026-10-30";
  const tableRow = { type: "A통합1형", duration: 10, fullPrice: "200000", grant: "100000", actualPrice: "100000" };
  const tableRows = [{ ...tableRow, duration: 5, fullPrice: "100000", grant: "50000", actualPrice: "50000" }, tableRow];
  // Stable references: a fresh array per render would loop the price auto-fill effect.
  const rowsByType = new Map(["A가1형", "A통합1형"].map((type) => [type, tableRows.map((row) => ({ ...row, type }))]));
  const lookedUp = { voucherType: "A통합1형", voucherDuration: "10", endDate: STORED_PERIOD_END };
  const untypedClient = () => makeClient({
    id: 8, name: "이산모", phone: "01077778888", type: null, duration: null,
    fullPrice: tableRow.fullPrice, grant: tableRow.grant, actualPrice: tableRow.actualPrice,
    startDate: STORED_PERIOD_START, endDate: STORED_PERIOD_END,
  });
  const endDateInput = () => input("period-card_end-date-input");

  beforeEach(() => {
    mockAllVoucherPrices = tableRows;
    mockUseVoucherPriceInfos.mockImplementation((type: string) => (
      type ? { data: rowsByType.get(type) } : { isPending: true }
    ));
  });

  async function selectUntypedClient(form: "after a client with a type" | "on an empty form") {
    const { default: ContractCreationPage } = await import("./page");
    const view = render(<ContractCreationPage />);
    if (form === "after a client with a type") {
      selectStoredClient();
      expect(useFormStore.getState()).toMatchObject({ voucherType: "A가1형", voucherDuration: "5" });
    }
    mockClients = [untypedClient()];
    selectStoredClient();
    return { rerender: () => view.rerender(<ContractCreationPage />) };
  }

  it.each(["after a client with a type", "on an empty form"] as const)(
    "takes type and duration from the amounts and keeps the stored end date %s",
    async (form) => {
      expect(calcEndDateBusinessDays(STORED_PERIOD_START, 10)).not.toBe(STORED_PERIOD_END);

      await selectUntypedClient(form);

      expect(useFormStore.getState()).toMatchObject({ clientId: 8, ...lookedUp });
      next();
      next();
      next();
      expect(endDateInput()).toHaveValue(STORED_PERIOD_END);
    },
  );

  it("keeps the stored end date when the price table arrives after the client is picked", async () => {
    mockAllVoucherPrices = mockNoVoucherPrices;
    const { rerender } = await selectUntypedClient("on an empty form");
    expect(useFormStore.getState()).toMatchObject({ voucherType: "", voucherDuration: "", endDate: STORED_PERIOD_END });

    mockAllVoucherPrices = tableRows;
    rerender();

    expect(useFormStore.getState()).toMatchObject(lookedUp);
  });

  it("keeps the stored end date when the page is opened again after the type was looked up", async () => {
    const { default: ContractCreationPage } = await import("./page");
    mockClients = [untypedClient()];
    const view = render(<ContractCreationPage />);
    selectStoredClient();
    expect(useFormStore.getState()).toMatchObject(lookedUp);
    view.unmount();

    render(<ContractCreationPage />);
    next();
    next();
    next();

    expect(endDateInput()).toHaveValue(STORED_PERIOD_END);
    expect(useFormStore.getState().endDate).toBe(STORED_PERIOD_END);
  });

  it.each([
    ["after a client with a type", "start date"],
    ["after a client with a type", "duration"],
    ["on an empty form", "start date"],
    ["on an empty form", "duration"],
  ] as const)("recalculates on a later staff edit %s (%s edit)", async (form, edit) => {
    await selectUntypedClient(form);
    next();
    next();
    if (edit === "duration") {
      fireEvent.change(input("selection-card_duration-select"), { target: { value: "5" } });
    }
    next();
    if (edit === "start date") {
      expect(endDateInput()).toHaveValue(STORED_PERIOD_END);
      fireEvent.change(input("period-card_start-date-input"), { target: { value: "2026-10-14" } });
    }

    const expected = edit === "duration"
      ? calcEndDateBusinessDays(STORED_PERIOD_START, 5)
      : calcEndDateBusinessDays("2026-10-14", 10);
    expect(endDateInput()).toHaveValue(expected);
  });
});

describe("mobile contract form - a failed price load is shown at the duration field", () => {
  const NOTICE = "요금 정보를 불러오지 못했어요";
  const durationField = () => field("mobile_contracts-new_voucher_duration-field");
  const durationSelect = () => input("selection-card_duration-select");
  const answered = { data: mockPriceInfos };
  const failed = { isError: true };

  async function openVoucherStep() {
    const { default: ContractCreationPage } = await import("./page");
    const view = render(<ContractCreationPage />);
    selectStoredClient();
    next();
    next();
    return { rerender: () => view.rerender(<ContractCreationPage />) };
  }

  function expectNotice() {
    const notice = within(durationField()).getByText(NOTICE);
    expect(notice).toHaveAttribute(
      "data-component", "mobile_contracts-new_voucher_duration-field_field-error-message",
    );
    expect(durationSelect()).toHaveAttribute("aria-describedby", notice.id);
  }

  it("says at the duration field that the lookup failed", async () => {
    mockUseVoucherPriceInfos.mockReturnValue(failed);
    await openVoucherStep();

    expectNotice();
  });

  it.each([
    ["the lookup is pending", { isPending: true }],
    ["the lookup answered with rows", answered],
  ])("says nothing while %s", async (_case, lookup) => {
    mockUseVoucherPriceInfos.mockReturnValue(lookup);
    await openVoucherStep();

    expect(durationField()).toBeVisible();
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it("says nothing once no voucher type is chosen", async () => {
    mockUseVoucherPriceInfos.mockReturnValue(failed);
    await openVoucherStep();
    expectNotice();

    act(() => useFormStore.getState().setVoucherType(""));

    expect(useFormStore.getState().voucherType).toBe("");
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it("drops the notice once a retry answers", async () => {
    mockUseVoucherPriceInfos.mockReturnValue(failed);
    const view = await openVoucherStep();
    expectNotice();

    mockUseVoucherPriceInfos.mockReturnValue(answered);
    view.rerender();

    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(durationSelect()).not.toHaveAttribute("aria-describedby");
  });

  it("drops the notice after the year is changed to one whose lookup answers", async () => {
    mockUseVoucherYears.mockReturnValue({ data: [2027, 2026] });
    mockUseVoucherPriceInfos.mockImplementation((_type: string, year: number) => (
      year === 2026 ? answered : failed
    ));
    await openVoucherStep();
    fireEvent.change(input("selection-card_year-select"), { target: { value: "2027" } });
    expectNotice();

    fireEvent.change(input("selection-card_year-select"), { target: { value: "2026" } });

    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it("shows the notice before the differs-from-registered hint of the same field", async () => {
    mockUseVoucherPriceInfos.mockReturnValue(failed);
    const view = await openVoucherStep();
    act(() => useFormStore.getState().setVoucherDuration("10"));
    expectNotice();
    expect(within(durationField()).queryByText(DIFF_HINT)).toBeNull();

    mockUseVoucherPriceInfos.mockReturnValue(answered);
    view.rerender();

    expect(within(durationField()).getByText(DIFF_HINT)).toBeVisible();
  });
});
