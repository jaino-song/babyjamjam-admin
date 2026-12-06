import { Profiler, StrictMode, type ProfilerOnRenderCallback } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { focusManager, onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createProblemDetails, type OutOfPocketPriceInfo } from "@babyjamjam/shared";

import { isClientAllocationBodyTooLarge } from "@/components/app/clients/client-baby-allocation";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import { clientQueryKeys } from "@/hooks/useClients";
import { voucherQueryKeys, type VoucherPriceInfo } from "@/hooks/useVoucherData";
import { api } from "@/lib/api/client";
import type { Client, UpdateClientDto } from "@/lib/client/types";
import { getQueryRetryDelay, shouldRetryQuery } from "@/lib/queryClient";
import { eformsignApi } from "@/services/api";
import { useClientDialogStore } from "@/stores/client-dialog-store";
import { useClientWizardStore as store } from "@/stores/client-wizard-store";

import NewClientPage from "./page";

const mockUpdateClient = jest.fn();
const mockCreateClient = jest.fn();
const mockPush = jest.fn();
const mockSearchParams = new URLSearchParams("clientId=7");
const mockEmployees = [
  { id: 11, name: "박주", workArea: [], phone: "01000000011" },
  { id: 12, name: "김보조", workArea: [], phone: "01000000012" },
  { id: 13, name: "이보조", workArea: [], phone: "01000000013" },
  { id: 14, name: "최보조", workArea: [], phone: "01000000014" },
  { id: 15, name: "새담당", workArea: [], phone: "01000000015" },
];
const mockYears = [2026];
const mockPrices = Object.fromEntries(["A가1형", "B가1형", "B가2형", "D가2형"].map((type, index) => [
  type, [{ id: index + 1, type, duration: "10", fullPrice: "100", grant: "75", actualPrice: "25" }],
]));
const mockEmpty: never[] = [];
let mockContractPrefill: Record<string, unknown>;
let mockEmployeeList: typeof mockEmployees;
let mockEmployeesLoading: boolean;
let mockEmployeesFetching: boolean;
let mockEmployeesError: boolean;
let mockEmployeesPaused: boolean;
type PriceLookup = { data: VoucherPriceInfo[]; isLoading?: boolean; isFetching?: boolean; isError?: boolean };
let mockAllPrices: PriceLookup;
let mockAllPricesByYear: Record<number, PriceLookup>;
const mockObserveCatalog = jest.fn<void, [number | undefined]>();
let mockTypePricesByYear: Record<number, Record<string, PriceLookup>>;
let mockTypeDisabledPending: boolean;
let mockMissingCatalogYear: number | undefined;
let mockUseVoucherPriceQuery: boolean;
let mockUseRealProviderPicker: boolean;
let mockSelfPayPrices: OutOfPocketPriceInfo[];
const mockBuildClientEditPrefill = jest.fn(() => mockContractPrefill);

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
  useSearchParams: () => mockSearchParams,
}));
jest.mock("@/hooks/useClients", () => ({
  ...jest.requireActual("@/hooks/useClients"),
  useCreateClient: () => ({ isPending: false, mutateAsync: mockCreateClient }),
  useUpdateClient: () => ({ isPending: false, mutateAsync: mockUpdateClient }),
}));
jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({
    data: mockEmployeesLoading ? undefined : mockEmployeeList,
    isLoading: mockEmployeesLoading,
    isFetching: mockEmployeesFetching,
    isError: mockEmployeesError,
    isPaused: mockEmployeesPaused,
    refetch: jest.fn(),
  }),
}));
jest.mock("@/hooks/useVoucherData", () => {
  const actual = jest.requireActual<typeof import("@/hooks/useVoucherData")>("@/hooks/useVoucherData");
  return {
    ...actual,
    useAllVoucherPrices: (year?: number) => {
      mockObserveCatalog(year);
      return year === undefined
        ? { data: mockEmpty, isDataComplete: false }
        : { isDataComplete: true, ...(mockAllPricesByYear[year] ?? mockAllPrices) };
    },
    useOutOfPocketPriceInfos: () => ({ data: mockSelfPayPrices }),
    useVoucherPriceInfos(type: string, year: number) {
      const query = actual.useVoucherPriceInfos(mockUseVoucherPriceQuery ? type : "", year);
      if (mockUseVoucherPriceQuery) return query;
      if (mockTypeDisabledPending && !type) return { isPending: true, isLoading: false, isFetching: false };
      return mockTypePricesByYear[year]?.[type] ?? { data: year === mockMissingCatalogYear ? mockEmpty : mockPrices[type] };
    },
  };
});
jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("@/hooks/useServiceRecords", () => ({}));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/hooks/use-toast", () => ({ toast: jest.fn() }));
jest.mock("@/hooks/use-navigation-pending", () => ({
  useNavigationPending: () => ({ isNavigationPending: false, startNavigation: jest.fn() }),
}));
jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn() } }));
jest.mock("@/services/api", () => ({ eformsignApi: { getDocument: jest.fn() } }));
jest.mock("@/lib/eformsign/client-prefill", () => {
  const actual = jest.requireActual<typeof import("@/lib/eformsign/client-prefill")>("@/lib/eformsign/client-prefill");
  return {
    buildClientEditPrefillFromEformsignDocument: (document: Parameters<typeof actual.buildClientEditPrefillFromEformsignDocument>[0]) =>
      document.fields ? actual.buildClientEditPrefillFromEformsignDocument(document) : mockBuildClientEditPrefill(),
  };
});
jest.mock("@/components/app/clients/client-baby-allocation", () => {
  const actual = jest.requireActual<typeof import("@/components/app/clients/client-baby-allocation")>(
    "@/components/app/clients/client-baby-allocation",
  );
  return { ...actual, isClientAllocationBodyTooLarge: jest.fn(actual.isClientAllocationBodyTooLarge) };
});
jest.mock("@/components/app/employees/EmployeeFormDialog", () => ({ EmployeeFormDialog: () => null }));
jest.mock("@/components/app/clients/EmployeeAutocomplete", () => {
  const { EmployeeAutocomplete } = jest.requireActual<typeof import("@/components/app/clients/EmployeeAutocomplete")>(
    "@/components/app/clients/EmployeeAutocomplete",
  );
  return {
    EmployeeAutocomplete: (props: Parameters<typeof EmployeeAutocomplete>[0]) => {
      if (mockUseRealProviderPicker) return <EmployeeAutocomplete {...props} />;
      const { value, onChange, inputId, ariaDescribedBy, error, disabled, "aria-busy": ariaBusy } = props;
      return (
        <select id={inputId} aria-describedby={ariaDescribedBy} aria-invalid={error || undefined} aria-busy={ariaBusy} disabled={disabled} value={value ?? ""} onChange={(event) => { if (!disabled) onChange(Number(event.target.value) || null, null); }}>
          <option value="">미배정</option>
          {mockEmployees.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
      );
    },
  };
});

const get = jest.fn<ReturnType<typeof api.get>, Parameters<typeof api.get>>();
const getYears = jest.fn<ReturnType<typeof api.get>, []>();
const getPrice = jest.fn<ReturnType<typeof api.get>, Parameters<typeof api.get>>();
const getContract = jest.mocked(eformsignApi.getDocument);
const allocationBodySizeCheck = jest.mocked(isClientAllocationBodyTooLarge);
const { isClientAllocationBodyTooLarge: realAllocationBodySizeCheck } = jest.requireActual<
  typeof import("@/components/app/clients/client-baby-allocation")
>("@/components/app/clients/client-baby-allocation");
const key = clientQueryKeys.detail(7);

const household = (count: number) => Array.from({ length: count }, (_, i) => ({ babyId: `saved-${i + 1}`, ordinal: i + 1 }));
const providers = [{ slot: 0, employeeId: 11 }, { slot: 1, employeeId: 12 }] as const;
const twins = household(2);
function confirmed(overrides: Partial<Client> = {}): Client {
  return {
    id: 7,
    name: "테스트 고객",
    birthday: "1990-01-01",
    dueDate: null,
    birthDate: null,
    address: "인천시 남동구",
    phone: "010-1234-5678",
    primaryEmployee: mockEmployees[0],
    secondaryEmployee: mockEmployees[1],
    voucherClient: true,
    type: "B가2형",
    duration: 10,
    fullPrice: "100",
    grant: "75",
    actualPrice: "25",
    startDate: "2026-11-02",
    endDate: "2026-11-13",
    careCenter: false,
    breastPump: false,
    serviceStatus: "pre_booking",
    bookingConfirmedAt: null,
    eDocId: null,
    hasSigned: false,
    documentStatus: null,
    fetalType: "TWINS",
    fetalConfirmation: "CONFIRMED",
    babyCount: 2,
    babies: twins,
    providers,
    historicalMaxOrdinal: 2,
    babyAssignments: [{ ...twins[0], providerSlot: 0 }, { ...twins[1], providerSlot: 1 }],
    allocationVersion: "opening-version",
    ...overrides,
  };
}

function legacy(overrides: Partial<Client> = {}): Client {
  return confirmed({
    secondaryEmployee: null,
    fetalType: undefined,
    fetalConfirmation: undefined,
    babyCount: undefined,
    babies: undefined,
    providers: undefined,
    historicalMaxOrdinal: undefined,
    babyAssignments: undefined,
    allocationVersion: undefined,
    ...overrides,
  });
}

function unconfirmed(overrides: Partial<Client> = {}): Client {
  return confirmed({
    fetalType: null, fetalConfirmation: "UNCONFIRMED", babyCount: 0, babies: [], babyAssignments: [], historicalMaxOrdinal: 0,
    ...overrides,
  });
}

function quadruplets(): Client {
  const babies = household(5);
  return confirmed({
    type: "D가2형", fetalType: "QUADRUPLETS_PLUS", babyCount: 5, babies, historicalMaxOrdinal: 5,
    providers: [...providers, { slot: 2, employeeId: 13 }, { slot: 3, employeeId: 14 }],
    babyAssignments: babies.map((baby, index) => ({ ...baby, providerSlot: index === 0 ? 0 : index === 1 ? 3 : 2 })),
  });
}

const terminated = () => confirmed({
  serviceStatus: "terminated",
  bookingConfirmedAt: "2026-10-01",
  providers: [],
  babyAssignments: twins.map((baby) => ({ ...baby, providerSlot: null })),
});
const provider = (slot: number) => screen.getByRole("combobox", {
  name: slot === 0 ? "주 제공인력" : `보조 제공인력 ${slot}`,
});
const field = (id: string) => document.getElementById(id) as HTMLInputElement;
const formatPrice = (amount: string) => amount === "" ? "" : Number(amount).toLocaleString("ko-KR");
const expectDisplayedFullPrice = () => expect(field("fullPrice")).toHaveValue(formatPrice(store.getState().fullPrice));
const go = (step: number) => act(() => store.getState().setCurrentStep(step));
const choose = (element: HTMLElement, value: string) => fireEvent.change(element, { target: { value } });
const fetalType = () => screen.getByRole("combobox", { name: "태아 유형" });
const saveButton = () => screen.getByRole("button", { name: "저장" });
const save = () => fireEvent.click(saveButton());
const retirement = () => screen.getByRole("dialog", { name: "아기 수 변경 확인" });
const dto = () => mockUpdateClient.mock.calls[0]?.[0]?.dto;
const staleMessage = "담당 배정 정보가 바뀌었어요. 이전 화면으로 돌아갔다가 다시 열어 주세요.";
const sizeRefusalMessage = "실제 아기 수를 확인해 주세요.";

const newWizardQueryClient = () => new QueryClient({
  defaultOptions: { queries: { staleTime: 30 * 60 * 1000, retry: false } },
});

function renderWizard(queryClient = newWizardQueryClient(), strict = false, onRender?: ProfilerOnRenderCallback) {
  const wizard = () => {
    const page = <QueryClientProvider client={queryClient}>
      {onRender ? <Profiler id="wizard" onRender={onRender}><NewClientPage /></Profiler> : <NewClientPage />}
    </QueryClientProvider>;
    return strict ? <StrictMode>{page}</StrictMode> : page;
  };
  const view = render(wizard());
  return { ...view, queryClient, refresh: () => view.rerender(wizard()) };
}

async function open(client: Client, queryClient?: QueryClient, strict?: boolean, onRender?: ProfilerOnRenderCallback) {
  get.mockResolvedValue({ data: client });
  const result = renderWizard(queryClient, strict, onRender);
  await waitFor(() => expect(field("name")).toHaveValue(client.name));
  return result;
}

async function saved() {
  await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
  return dto();
}

function signedContract(prefill: Record<string, unknown>) {
  mockContractPrefill = prefill;
  getContract.mockResolvedValue({} as Awaited<ReturnType<typeof eformsignApi.getDocument>>);
  return { eDocId: "contract", hasSigned: true };
}

function rejectAllocation(pointer: string) {
  const data = createProblemDetails({
    code: "REQUEST_CONFLICT",
    requestId: "req-allocation",
    errors: [{ pointer, code: "INVALID_VALUE", detail: "현재 아기 및 담당자 배정을 확인해 주세요.", location: "body" }],
  });
  mockUpdateClient.mockRejectedValueOnce({ response: { status: 409, data } });
}

beforeEach(() => {
  store.getState().reset();
  get.mockReset();
  getYears.mockReset().mockResolvedValue({ data: mockYears });
  getPrice.mockReset();
  jest.mocked(api.get).mockReset().mockImplementation((...args) => {
    if (args[0] === "/voucher-price-infos/years") return getYears();
    if (args[0] === "/voucher-price-infos/type") return getPrice(...args);
    return get(...args);
  });
  getContract.mockReset();
  mockContractPrefill = {};
  mockEmployeeList = mockEmployees;
  mockEmployeesLoading = false;
  mockEmployeesFetching = false;
  mockEmployeesError = false;
  mockEmployeesPaused = false;
  mockAllPrices = { data: mockEmpty };
  mockAllPricesByYear = {};
  mockObserveCatalog.mockClear();
  mockTypePricesByYear = {};
  mockTypeDisabledPending = false;
  mockMissingCatalogYear = undefined;
  mockUseVoucherPriceQuery = false;
  mockUseRealProviderPicker = false;
  mockSelfPayPrices = mockEmpty;
  mockBuildClientEditPrefill.mockClear();
  allocationBodySizeCheck.mockReset().mockImplementation(realAllocationBodySizeCheck);
  mockUpdateClient.mockReset().mockResolvedValue({ id: 7 });
  mockCreateClient.mockReset().mockResolvedValue({ id: 8 });
  mockPush.mockClear();
});

afterEach(() => {
  jest.useRealTimers();
});

it("hydrates fetal type, extra providers and owners from a confirmed client", async () => {
  const client = quadruplets();
  await open({ ...client, primaryEmployee: mockEmployees[4], secondaryEmployee: null });
  go(1);
  expect(fetalType()).toHaveValue("QUADRUPLETS_PLUS");
  expect(screen.getByRole("spinbutton", { name: "실제 아기 수" })).toHaveValue(5);
  expect([0, 1, 2, 3].map((slot) => (provider(slot) as HTMLSelectElement).value)).toEqual(["11", "12", "13", "14"]);
  expect(screen.getByLabelText("첫째 기록지")).toHaveValue("주 제공인력 · 박주");
  expect(screen.getByLabelText("둘째 기록지")).toHaveValue("3");
  expect(screen.getByLabelText("다섯째 기록지")).toHaveValue("2");
});

it("hydrates only from data fetched after mount", async () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30 * 60 * 1000, retry: false } } });
  queryClient.setQueryData(key, confirmed({ name: "캐시 고객", allocationVersion: "cached" }));
  let finish!: (value: { data: Client }) => void;
  get.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  renderWizard(queryClient);
  expect(screen.getByRole("status", { name: "불러오는 중" })).toBeVisible();
  expect(field("name")).not.toBeInTheDocument();
  expect(get).toHaveBeenCalledWith("/clients/7");
  await act(async () => finish({ data: confirmed({ name: "최신 고객", allocationVersion: "fetched" }) }));
  await waitFor(() => expect(field("name")).toHaveValue("최신 고객"));
  go(1);
  choose(provider(0), "15");
  go(2);
  save();
  expect(await saved()).toHaveProperty("expectedAllocationVersion", "fetched");
});

it("keeps the opening version after a background refetch", async () => {
  const openingClient = confirmed();
  const { queryClient } = await open(openingClient);
  go(1);
  const refetchedClient = confirmed({
    allocationVersion: "later-version",
    secondaryEmployee: mockEmployees[2],
    providers: [providers[0], { slot: 1, employeeId: 13 }],
  });
  get.mockResolvedValue({ data: refetchedClient });

  await act(async () => queryClient.refetchQueries({ queryKey: key, exact: true }));
  await waitFor(() => expect(queryClient.getQueryData<Client>(key)?.allocationVersion).toBe("later-version"));
  expect(provider(1)).toHaveValue("12");

  choose(provider(1), "15");
  go(2);
  save();
  expect(await saved()).toHaveProperty("expectedAllocationVersion", openingClient.allocationVersion);
});

it("sends `{}` for an untouched confirmed client", async () => {
  await open(confirmed());
  go(2);
  save();
  expect(await saved()).toEqual({});
});

it("sends only the address as a legacy diff for a confirmed twin client", async () => {
  await open(confirmed());
  choose(field("address"), "인천시 연수구");
  go(2);
  save();
  expect(await saved()).toEqual({ address: "인천시 연수구" });
});

it("sends the allocation with expectedAllocationVersion and no legacy ids when a provider changes", async () => {
  await open(confirmed());
  choose(field("address"), "인천시 연수구");
  go(1);
  choose(provider(1), "15");
  fireEvent.click(screen.getByRole("button", { name: "다음" }));
  save();
  const body = await saved();
  expect(body).toEqual({
    address: "인천시 연수구",
    fetalType: "TWINS", babyCount: 2, voucherIssuanceYear: 2026,
    providers: [{ slot: 0, employeeId: 11 }, { slot: 1, employeeId: 15 }],
    babyAssignments: [{ babyId: "saved-1", providerSlot: 0 }, { babyId: "saved-2", providerSlot: 1 }],
    expectedAllocationVersion: "opening-version",
  });
  expect(body).not.toHaveProperty("primaryEmployeeId");
  expect(body).not.toHaveProperty("secondaryEmployeeId");
  expect(body).not.toHaveProperty("legacyRecordBinding");
});

it("keeps an unconfirmed B client on the legacy diff until a fetal type is picked", async () => {
  await open(unconfirmed());
  go(1);
  expect(fetalType()).toHaveValue("");
  choose(provider(1), "15");
  go(2);
  save();
  expect(await saved()).toEqual({ secondaryEmployeeId: 15 });
  mockUpdateClient.mockClear();

  go(1);
  choose(fetalType(), "TWINS");
  go(2);
  save();
  expect(await saved()).toMatchObject({ fetalType: "TWINS", expectedAllocationVersion: "opening-version" });
  expect(dto()).not.toHaveProperty("secondaryEmployeeId");
});

it("does not resurrect historical staff of a terminated client", async () => {
  await open(terminated());
  go(1);
  expect(screen.getByLabelText("주 제공인력")).toBeDisabled();
  expect(screen.getByLabelText("주 제공인력")).toHaveValue("박주");
  expect(screen.getByLabelText("보조 제공인력 1")).toBeDisabled();
  expect(screen.getByLabelText("보조 제공인력 1")).toHaveValue("김보조");
  expect(screen.getByLabelText("둘째 기록지")).toHaveDisplayValue("미배정");
  go(2);
  save();
  expect(await saved()).toEqual({});
});

it("a contract prefill does not fill staff for a terminated client", async () => {
  mockContractPrefill = { primaryEmployeeName: "새담당", secondaryEmployeeName: "이보조", address: "계약서 주소" };
  getContract.mockResolvedValue({} as Awaited<ReturnType<typeof eformsignApi.getDocument>>);
  await open({ ...terminated(), eDocId: "contract", address: null });
  await waitFor(() => expect(field("address")).toHaveValue("계약서 주소"));
  go(1);
  expect(screen.getByLabelText("주 제공인력")).toHaveValue("박주");
  expect(screen.getByLabelText("보조 제공인력 1")).toHaveValue("김보조");
  go(2);
  save();
  expect(await saved()).toEqual({ address: "계약서 주소" });
});

it("saves the contract type and a manually picked secondary as a version-guarded allocation", async () => {
  await open(confirmed({
    ...signedContract({ type: "B가2형" }),
    type: null,
    providers: [providers[0]],
    babyAssignments: twins.map((baby) => ({ ...baby, providerSlot: 0 })),
  }));
  go(1);
  await waitFor(() => expect(screen.getByRole("combobox", { name: "바우처 유형" })).toHaveValue("B가2형"));
  expect(provider(1)).toHaveDisplayValue("미배정");
  choose(provider(1), "15");
  go(2);
  save();
  expect(await saved()).toEqual({
    type: "B가2형",
    fetalType: "TWINS",
    babyCount: 2,
    providers: [providers[0], { slot: 1, employeeId: 15 }],
    voucherIssuanceYear: 2026,
    babyAssignments: [{ babyId: "saved-1", providerSlot: 0 }, { babyId: "saved-2", providerSlot: 0 }],
    expectedAllocationVersion: "opening-version",
  });
  expect(dto()).not.toHaveProperty("secondaryEmployeeId");
});

it("prefills and saves both providers for an UNCONFIRMED two-provider voucher client", async () => {
  mockUseRealProviderPicker = true;
  await open(unconfirmed({
    ...signedContract({ primaryEmployeeName: "새담당", secondaryEmployeeName: "이보조" }),
    providers: [],
  }));
  go(1);
  await waitFor(() => expect(provider(0)).toHaveDisplayValue("새담당"));
  expect(provider(1)).toBeEnabled();
  expect(provider(1)).toHaveValue("이보조");
  go(2);
  save();
  expect(await saved()).toEqual({ primaryEmployeeId: 15, secondaryEmployeeId: 13 });
});

it("prefills and saves both providers for a CONFIRMED twin client", async () => {
  await open(confirmed({
    ...signedContract({ primaryEmployeeName: "새담당", secondaryEmployeeName: "이보조" }),
    providers: [],
    babyAssignments: twins.map((baby) => ({ ...baby, providerSlot: null })),
  }));
  go(1);
  await waitFor(() => expect(provider(0)).toHaveDisplayValue("새담당"));
  expect(provider(1)).toBeEnabled();
  expect(provider(1)).toHaveDisplayValue("이보조");
  go(2);
  save();
  const body = await saved();
  expect(body).toMatchObject({
    fetalType: "TWINS",
    babyCount: 2,
    voucherIssuanceYear: 2026,
    expectedAllocationVersion: "opening-version",
  });
  expect(body.providers).toEqual([{ slot: 0, employeeId: 15 }, { slot: 1, employeeId: 13 }]);
  expect(body).not.toHaveProperty("secondaryEmployeeId");
});

it.each([
  { scenario: "no contract primary", primary: undefined },
  { scenario: "an unmatched contract primary", primary: "미등록 담당" },
])("drops a legacy contract secondary without a primary ($scenario)", async ({ primary }) => {
  await open(legacy({
    ...signedContract({ primaryEmployeeName: primary, secondaryEmployeeName: "이보조" }),
    primaryEmployee: null,
  }));
  await waitFor(() => expect(mockBuildClientEditPrefill).toHaveBeenCalled());
  go(1);
  expect(provider(0)).toHaveDisplayValue("미배정");
  expect(provider(1)).toHaveDisplayValue("미배정");
  go(2);
  save();
  expect(await saved()).toEqual({});
});

it("does not prefill a legacy contract secondary for a terminated client", async () => {
  await open(legacy({
    ...signedContract({ secondaryEmployeeName: "이보조", dueDate: "2026-10-01" }),
    serviceStatus: "terminated",
  }));
  await waitFor(() => expect(mockBuildClientEditPrefill).toHaveBeenCalled());
  go(1);
  expect(provider(0)).toHaveDisplayValue("박주");
  expect(provider(1)).toHaveDisplayValue("미배정");
  go(2);
  save();
  expect(await saved()).toEqual({ dueDate: "2026-10-01" });
});

it("keeps an occupied legacy secondary slot when the contract names another person", async () => {
  await open(legacy({
    ...signedContract({ secondaryEmployeeName: "이보조", dueDate: "2026-10-01" }),
    secondaryEmployee: mockEmployees[1],
  }));
  await waitFor(() => expect(mockBuildClientEditPrefill).toHaveBeenCalled());
  go(1);
  expect(provider(1)).toHaveDisplayValue("김보조");
  go(2);
  save();
  expect(await saved()).toEqual({ dueDate: "2026-10-01" });
});

it("does not prefill a legacy secondary who is already the primary", async () => {
  await open(legacy(signedContract({ secondaryEmployeeName: "박주" })));
  await waitFor(() => expect(mockBuildClientEditPrefill).toHaveBeenCalled());
  go(1);
  expect(provider(0)).toHaveDisplayValue("박주");
  expect(provider(1)).toHaveDisplayValue("미배정");
  go(2);
  save();
  expect(await saved()).toEqual({});
});

function deferVoucherYears() {
  let resolveYears: (years: number[]) => void = () => { throw new Error("Voucher years were not requested"); };
  getYears.mockImplementationOnce(() => new Promise((resolve) => {
    resolveYears = (years) => resolve({ data: years });
  }));
  return (years: number[]) => resolveYears(years);
}

async function openWithContractSecondary(type: string) {
  const view = await open(unconfirmed({
    ...signedContract({ secondaryEmployeeName: "이보조" }),
    type,
    providers: [providers[0]],
  }));
  await waitFor(() => expect(mockBuildClientEditPrefill).toHaveBeenCalled());
  return view;
}

it("opens and saves an out-of-pocket address edit while voucher years are pending", async () => {
  deferVoucherYears();
  const client = unconfirmed({ voucherClient: false, type: null });
  get.mockResolvedValue({ data: client });
  const { queryClient } = renderWizard();
  await waitFor(() => expect(store.getState().name).toBe(client.name));
  expect(queryClient.getQueryState(voucherQueryKeys.voucherYears)?.status).toBe("pending");
  expect(field("name")).toBeVisible();
  expect(field("name")).toHaveValue(client.name);
  expect(field("address")).toBeVisible();
  expect(screen.getByRole("button", { name: "다음" })).toBeEnabled();
  choose(field("address"), "인천시 연수구");
  fireEvent.click(screen.getByRole("button", { name: "다음" }));
  fireEvent.click(screen.getByRole("button", { name: "다음" }));
  save();
  expect(await saved()).toEqual({ address: "인천시 연수구" });
});

it("keeps an open out-of-pocket draft when failed voucher years are refetched", async () => {
  getYears.mockRejectedValueOnce(new Error("Voucher years request failed"));
  const { queryClient } = await open(unconfirmed({ voucherClient: false, type: null }));
  await waitFor(() => expect(queryClient.getQueryState(voucherQueryKeys.voucherYears)?.status).toBe("error"));
  const address = field("address");
  choose(address, "인천시 연수구");

  deferVoucherYears();
  await act(async () => {
    void queryClient.refetchQueries({ queryKey: voucherQueryKeys.voucherYears });
    // Flush the query observer notification without settling the deferred request.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(queryClient.getQueryState(voucherQueryKeys.voucherYears)?.status).toBe("pending");
  expect(address).toBeInTheDocument();
  expect(address).toHaveValue("인천시 연수구");
});

const catalogRefusal = "해당 연도에 등록된 바우처 유형을 선택해 주세요.";
const editedAddress = "인천시 연수구";
const next = () => fireEvent.click(screen.getByRole("button", { name: "다음" }));

const waitingAction = () => screen.getByRole("button", { name: "처리 중" });
const namedPeople = { primaryEmployeeName: "새담당", secondaryEmployeeName: "이보조" };
const noProviders = { primaryEmployee: null, secondaryEmployee: null, providers: [], babyAssignments: [] };
const addressOnlySave = { address: editedAddress };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function deferContract(prefill: Record<string, unknown>) {
  const metadata = signedContract(prefill);
  const request = deferred<Awaited<ReturnType<typeof eformsignApi.getDocument>>>();
  getContract.mockImplementationOnce(() => request.promise);
  return {
    metadata,
    finish: async () => { await act(async () => request.resolve({} as Awaited<typeof request.promise>)); },
    fail: async () => { await act(async () => request.reject(new Error("document failed"))); },
  };
}

function expectWaiting(element: HTMLElement) {
  expect(element).toBeDisabled();
  expect(element).toHaveAttribute("aria-busy", "true");
}

const primaryButton = () => screen.getByText(/^(다음|저장)$/).closest("button") as HTMLButtonElement;
const tick = async (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });

describe("contract settlement on provider and calendar failures", () => {
  const address = "계약 주소";
  const staff = { primaryEmployeeName: "새담당" };
  const opening = legacy({ ...noProviders, address: null, dueDate: "2026-10-30" });

  async function editAddressAndSave() {
    choose(field("address"), editedAddress);
    next();
    next();
    save();
    return saved();
  }

  it("N1 a settled employee error cannot prefill a retained employee, but still publishes the address", async () => {
    mockEmployeesError = true;
    const control = await open(opening);
    const expected = await editAddressAndSave();
    expect(expected).toEqual(addressOnlySave);
    control.unmount();
    control.queryClient.clear();
    mockUpdateClient.mockClear();

    await open({ ...opening, ...signedContract({ address, ...staff }) });
    await waitFor(() => expect(field("address")).toHaveValue(address));
    expect(store.getState().primaryEmployeeId).toBeNull();
    expect(await editAddressAndSave()).toEqual(expected);
  });

  it("N2 an errored employee lookup remains busy while refetching, then supplies the successful match", async () => {
    jest.useFakeTimers();
    mockEmployeesError = true;
    mockEmployeesFetching = true;
    const request = deferContract({ address, ...staff });
    const view = await open({ ...opening, ...request.metadata });
    await request.finish();
    await tick(20);
    expectWaiting(field("address"));
    expect(store.getState()).toMatchObject({ address: "", primaryEmployeeId: null });

    mockEmployeesFetching = false;
    mockEmployeesError = false;
    view.refresh();
    await waitFor(() => expect(field("address")).toHaveValue(address));
    next();
    expect(provider(0)).toHaveValue("15");
    expect(store.getState().primaryEmployeeId).toBe(15);
  });

  it("N2b a paused employee refetch remains busy until the deadline and its late result is ignored", async () => {
    jest.useFakeTimers();
    mockEmployeesPaused = true;
    const request = deferContract({ address, ...staff });
    const view = await open({ ...opening, ...request.metadata });
    await request.finish();
    await tick(20);
    expectWaiting(field("address"));
    await tick(9800);
    expectWaiting(field("address"));
    await tick(200);
    expect(field("address")).toBeEnabled();
    expect(store.getState()).toMatchObject({ address: "", primaryEmployeeId: null });

    mockEmployeesPaused = false;
    view.refresh();
    expect(store.getState()).toMatchObject({ address: "", primaryEmployeeId: null });
  });

  it("N3 the real picker and record-owner label still use the retained people after an employee error", async () => {
    mockEmployeesError = true;
    mockUseRealProviderPicker = true;
    await open(confirmed({
      address: null, primaryEmployee: null, secondaryEmployee: null, providers: [providers[0]],
      ...signedContract({ address, secondaryEmployeeName: staff.primaryEmployeeName }),
    }));
    await waitFor(() => expect(field("address")).toHaveValue(address));
    next();
    expect(screen.getByLabelText("첫째 기록지 담당자")).toHaveDisplayValue("주 제공인력 · 박주");
    expect(provider(0)).toHaveValue("박주");
    expect(provider(1)).toHaveValue("");
    fireEvent.focus(provider(1));
    expect(await screen.findByRole("option", { name: /새담당/ })).toBeVisible();
  });

  it.each(["recovers", "times out"] as const)("N4 waits on a failed calendar with retained period data until it %s", async (outcome) => {
    jest.useFakeTimers({ now: new Date("2026-12-06T12:00:00Z") });
    const calendarHook = jest.mocked(useBusinessDayCalendar);
    const ready = calendarHook();
    const cached = { ...ready.calendar, countBusinessDays: () => 10 };
    calendarHook.mockReturnValue({
      ...ready, ready: false, error: "load-failed", calendar: { ...cached, withServiceDays: () => cached },
    });
    const dates = { startDate: "2026-11-02", endDate: "2026-11-06" };
    try {
      const request = deferContract({ address, ...dates, type: "B가2형" });
      const view = await open(confirmed({
        ...noProviders, address: null, type: null, duration: null, startDate: null, endDate: null,
        ...request.metadata,
      }));
      await request.finish();
      await tick(20);
      expectWaiting(field("address"));
      const unfilled = { address: "", startDate: "", endDate: "", type: "", duration: null };
      expect(store.getState()).toMatchObject(unfilled);

      if (outcome === "times out") {
        await tick(9800);
        expectWaiting(field("address"));
        await tick(200);
        expect(field("address")).toBeEnabled();
        expect(store.getState()).toMatchObject(unfilled);
      }
      calendarHook.mockReturnValue(ready);
      view.refresh();
      expect(field("address")).toBeEnabled();
      expect(store.getState()).toMatchObject(outcome === "times out" ? unfilled : { address, ...dates, type: "", duration: null });
    } finally {
      calendarHook.mockReturnValue(ready);
    }
  });

  it("N4b a failed calendar does not hold an address-and-staff proposal with no contract period", async () => {
    jest.useFakeTimers();
    const calendarHook = jest.mocked(useBusinessDayCalendar);
    const ready = calendarHook();
    calendarHook.mockReturnValue({ ...ready, ready: false, error: "load-failed" });
    try {
      const request = deferContract({ address, ...staff });
      await open({ ...opening, ...request.metadata });
      await request.finish();
      await tick(20);
      expect(field("address")).toBeEnabled();
      expect(store.getState()).toMatchObject({ address, primaryEmployeeId: 15 });
    } finally {
      calendarHook.mockReturnValue(ready);
    }
  });
});

describe("opening contract query settlement", () => {
  type ContractDocument = Awaited<ReturnType<typeof eformsignApi.getDocument>>;
  const contractKey = ["eformsign-docs", "document", "contract"] as const;
  const client = confirmed({ ...noProviders, dueDate: "2026-10-30" });
  const signedClient = { ...client, eDocId: "contract", hasSigned: true };
  const cachedDocument = { id: "contract", fields: [{ id: "providerName", value: "새담당" }] } as ContractDocument;
  const newDocument = { id: "contract", fields: [{ id: "providerName", value: "이보조" }] } as ContractDocument;
  const requestError = new Error("Contract request failed");

  beforeEach(() => {
    jest.useFakeTimers();
    mockUseRealProviderPicker = true;
    focusManager.setFocused(true);
    onlineManager.setOnline(true);
  });

  afterEach(() => {
    focusManager.setFocused(undefined);
    onlineManager.setOnline(true);
  });

  function seedContract(fresh = false) {
    const queryClient = newWizardQueryClient();
    queryClient.setQueryDefaults(contractKey, { retry: shouldRetryQuery, retryDelay: getQueryRetryDelay });
    queryClient.setQueryData(contractKey, cachedDocument, { updatedAt: Date.now() - (fresh ? 1_000 : 61_000) });
    return queryClient;
  }

  function openingRequest() {
    const request = deferred<ContractDocument>();
    getContract.mockReturnValueOnce(request.promise);
    return request;
  }

  function expectEmptyWait() {
    expectWaiting(provider(0));
    expectWaiting(waitingAction());
    expect(provider(0)).toHaveValue("");
  }

  function expectUnlockedWithoutStaff() {
    expect(provider(0)).toBeEnabled();
    expect(provider(0)).toHaveValue("");
    expect(primaryButton()).toBeEnabled();
    expect(store.getState().primaryEmployeeId).toBeNull();
  }

  async function saveEditedAddress() {
    go(0);
    choose(field("address"), editedAddress);
    go(2);
    save();
    return saved();
  }

  it("C1 waits through retries, discards retained data on failure, and saves the same PATCH as the control", async () => {
    const control = await open(client);
    const controlPatch = await saveEditedAddress();
    expect(controlPatch).toEqual(addressOnlySave);
    control.unmount();
    mockUpdateClient.mockClear();

    const queryClient = seedContract();
    const request = openingRequest();
    getContract.mockRejectedValue(requestError);
    await open(signedClient, queryClient);
    go(1);
    expect(queryClient.getQueryState(contractKey)).toMatchObject({ status: "success", fetchStatus: "fetching", data: cachedDocument });
    expectEmptyWait();

    await act(async () => request.reject(requestError));
    await tick(6_999);
    expect(getContract).toHaveBeenCalledTimes(3);
    expect(queryClient.getQueryState(contractKey)).toMatchObject({ status: "success", fetchStatus: "fetching", data: cachedDocument });
    expectEmptyWait();

    await tick(10);
    expect(getContract).toHaveBeenCalledTimes(4);
    expect(queryClient.getQueryState(contractKey)).toMatchObject({ status: "error", fetchStatus: "idle", data: cachedDocument });
    expectUnlockedWithoutStaff();
    expect(await saveEditedAddress()).toEqual(controlPatch);
  });

  it("C2 publishes the refreshed employee without publishing the cached employee in any commit", async () => {
    const queryClient = seedContract();
    const request = openingRequest();
    const commits: Array<number | null> = [];
    await open(signedClient, queryClient, false, () => commits.push(store.getState().primaryEmployeeId));
    go(1);
    expectEmptyWait();

    await act(async () => request.resolve(newDocument));
    await waitFor(() => expect(provider(0)).toHaveValue("이보조"));
    expect(provider(0)).toBeEnabled();
    expect(commits[0]).toBeNull();
    const published = commits.indexOf(13);
    expect(published).toBeGreaterThan(0);
    expect(commits.slice(0, published).every((id) => id === null)).toBe(true);
    expect(commits.slice(published).every((id) => id === 13)).toBe(true);
  });

  it("C3 uses a fresh cached document immediately without an opening request", async () => {
    const queryClient = seedContract(true);
    await open(signedClient, queryClient);
    go(1);
    expect(queryClient.getQueryState(contractKey)).toMatchObject({ status: "success", fetchStatus: "idle" });
    expect(getContract).not.toHaveBeenCalled();
    expect(provider(0)).toBeEnabled();
    expect(provider(0)).toHaveValue("새담당");
  });

  async function expectEmptyAtDeadline() {
    await tick(9_800);
    expectEmptyWait();
    await tick(200);
    expectUnlockedWithoutStaff();
  }

  it("C4 discards cached data at the 10 s limit even if the opening request is still fetching", async () => {
    const queryClient = seedContract();
    const request = openingRequest();
    await open(signedClient, queryClient);
    go(1);
    expectEmptyWait();
    await expectEmptyAtDeadline();
    expect(queryClient.getQueryState(contractKey)?.fetchStatus).toBe("fetching");

    await act(async () => request.resolve(newDocument));
    await tick(10);
    expectUnlockedWithoutStaff();
  });

  it("C5 stays empty and waiting with stale data when an offline opening pauses the query", async () => {
    const queryClient = seedContract();
    // The mocked client lookup still hydrates the form while only the contract is paused.
    queryClient.setQueryDefaults(key, { networkMode: "always" });
    queryClient.setQueryData(voucherQueryKeys.voucherYears, mockYears);
    onlineManager.setOnline(false);
    await open(signedClient, queryClient);
    go(1);
    expect(queryClient.getQueryState(contractKey)).toMatchObject({ status: "success", fetchStatus: "paused", data: cachedDocument });
    expect(getContract).not.toHaveBeenCalled();
    expectEmptyWait();
    await expectEmptyAtDeadline();
  });

  it("C5 stays empty and waiting with stale data when loss of focus pauses a retry", async () => {
    const queryClient = seedContract();
    const request = openingRequest();
    await open(signedClient, queryClient);
    go(1);
    expectEmptyWait();

    await act(async () => request.reject(requestError));
    act(() => focusManager.setFocused(false));
    await tick(1_010);
    expect(queryClient.getQueryState(contractKey)).toMatchObject({ status: "success", fetchStatus: "paused", data: cachedDocument });
    expect(getContract).toHaveBeenCalledTimes(1);
    expectEmptyWait();
    await tick(8_800);
    expectEmptyWait();
    await tick(200);
    expectUnlockedWithoutStaff();
  });

  it("C6 waits for an opening refetch despite an earlier error, then publishes the new employee", async () => {
    const queryClient = seedContract();
    await expect(queryClient.fetchQuery({
      queryKey: contractKey, queryFn: () => Promise.reject(requestError), retry: false, staleTime: 0,
    })).rejects.toThrow(requestError.message);
    expect(queryClient.getQueryState(contractKey)).toMatchObject({ status: "error", fetchStatus: "idle", data: cachedDocument });

    const request = openingRequest();
    await open(signedClient, queryClient);
    go(1);
    expect(queryClient.getQueryState(contractKey)).toMatchObject({ status: "error", fetchStatus: "fetching", data: cachedDocument });
    expectEmptyWait();

    await act(async () => request.resolve(newDocument));
    await waitFor(() => expect(provider(0)).toHaveValue("이보조"));
    expect(provider(0)).toBeEnabled();
  });
});

it("shows waiting in both provider pickers and stops forward movement until the legacy staff are visible", async () => {
  mockUseRealProviderPicker = true;
  const { metadata, finish } = deferContract(namedPeople);
  await open(legacy({ ...metadata, primaryEmployee: null, dueDate: "2026-10-30" }));
  expect(primaryButton()).toBeEnabled();
  choose(field("address"), editedAddress);
  next();

  expectWaiting(provider(0));
  expectWaiting(provider(1));
  expectWaiting(waitingAction());
  expect(field("fullPrice")).toBeEnabled();
  expect(field("voucherYear")).toBeDisabled();
  expect(field("type")).toBeDisabled();
  expect(screen.getByRole("tab", { name: "바우처 고객" })).toBeDisabled();
  expect(screen.getByRole("tab", { name: "자부담 고객" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "이전" })).toBeEnabled();
  fireEvent.click(waitingAction());
  expect(field("type")).toBeVisible();
  expect(mockUpdateClient).not.toHaveBeenCalled();

  await finish();
  await waitFor(() => expect(provider(0)).toHaveValue("새담당"));
  expect(provider(1)).toHaveValue("이보조");
  expect(primaryButton()).toBeEnabled();
  next();
  save();
  expect(await saved()).toEqual({ ...addressOnlySave, primaryEmployeeId: 15, secondaryEmployeeId: 13 });
});

it.each(["automatic", "hand-picked"])("omits a locked %s secondary and sends it when its picker is active again", async (mode) => {
  mockUseRealProviderPicker = true;
  const client = unconfirmed({
    providers: [providers[0]], dueDate: "2026-10-30",
    ...(mode === "automatic" ? signedContract({ secondaryEmployeeName: "이보조" }) : {}),
  });
  await open(client);
  next();
  if (mode === "hand-picked") {
    fireEvent.focus(provider(1));
    fireEvent.click(await screen.findByRole("option", { name: /이보조/ }));
  }
  await waitFor(() => expect(provider(1)).toHaveValue("이보조"));
  choose(field("type"), "B가1형");
  expect(screen.getByLabelText("보조 제공인력 1")).toBeDisabled();
  expect(screen.getByLabelText("보조 제공인력 1")).toHaveValue("");
  expect(store.getState().secondaryEmployeeId).toBe(13);
  next();
  save();
  expect(await saved()).not.toHaveProperty("secondaryEmployeeId");
  mockUpdateClient.mockClear();

  fireEvent.click(screen.getByRole("button", { name: "이전" }));
  choose(field("type"), "B가2형");
  expect(provider(1)).toHaveValue("이보조");
  next();
  save();
  expect(await saved()).toHaveProperty("secondaryEmployeeId", 13);
});

it("after self-pay prefill drops a locked slot in allocations and carries it when visible again", async () => {
  mockUseRealProviderPicker = true;
  await open(confirmed({ ...noProviders, ...signedContract(namedPeople), voucherClient: false, type: null }));
  go(1);
  await waitFor(() => expect(provider(1)).toHaveValue("이보조"));
  fireEvent.click(screen.getByRole("tab", { name: "바우처 고객" }));
  choose(field("type"), "B가1형");
  expect(screen.getByLabelText("보조 제공인력 1")).toBeDisabled();
  expect(screen.getByLabelText("보조 제공인력 1")).toHaveValue("");
  next();
  save();
  expect(await saved()).toMatchObject({ expectedAllocationVersion: "opening-version", providers: [{ slot: 0, employeeId: 15 }] });
  expect(dto()).not.toHaveProperty("secondaryEmployeeId");
  mockUpdateClient.mockClear();

  fireEvent.click(screen.getByRole("button", { name: "이전" }));
  choose(field("type"), "B가2형");
  expect(provider(1)).toHaveValue("이보조");
  next();
  save();
  expect(await saved()).toMatchObject({
    expectedAllocationVersion: "opening-version",
    providers: [{ slot: 0, employeeId: 15 }, { slot: 1, employeeId: 13 }],
  });
});

it.each(["admitting", "empty"] as const)("waits for the final %s catalog before deciding confirmed staff", async (final) => {
  mockUseVoucherPriceQuery = true;
  mockUseRealProviderPicker = true;
  const type = "B가2형";
  const queryClient = newWizardQueryClient();
  const request = deferred<Awaited<ReturnType<typeof getPrice>>>();
  mockAllPrices = { data: mockPrices[type], isFetching: true };
  queryClient.setQueryData(voucherQueryKeys.voucherPriceInfos(type, 2026), mockPrices[type]);
  getPrice.mockReturnValueOnce(request.promise);
  const { refresh } = await open(confirmed({ ...noProviders, ...signedContract(namedPeople), dueDate: "2026-10-30" }), queryClient);
  act(() => { void queryClient.refetchQueries({ queryKey: voucherQueryKeys.voucherPriceInfos(type, 2026) }); });
  choose(field("address"), editedAddress);
  next();
  expectWaiting(provider(0));
  expect(provider(0)).toHaveValue("");
  expectWaiting(waitingAction());
  const catalog = final === "admitting" ? mockPrices[type] : [];
  await act(async () => request.resolve({ data: catalog }));
  mockAllPrices = { data: catalog, isFetching: false };
  refresh();
  await waitFor(() => expect(provider(0)).toBeEnabled());
  expect(provider(0)).toHaveValue(final === "admitting" ? "새담당" : "");
  expect(provider(1)).toHaveValue(final === "admitting" ? "이보조" : "");
  next();
  save();
  expect(await saved()).toEqual(final === "empty" ? addressOnlySave : {
    ...addressOnlySave,
    fetalType: "TWINS", babyCount: 2, voucherIssuanceYear: 2026, expectedAllocationVersion: "opening-version",
    providers: [{ slot: 0, employeeId: 15 }, { slot: 1, employeeId: 13 }],
    babyAssignments: twins.map(({ babyId }, providerSlot) => ({ babyId, providerSlot })),
  });
});

it.each(["A가1형", "D가2형", "missing allocationVersion"])("keeps an address-only save available for confirmed %s", async (scenario) => {
  mockUseRealProviderPicker = true;
  await open(confirmed({
    ...noProviders, ...signedContract(namedPeople), dueDate: "2026-10-30",
    ...(scenario === "missing allocationVersion" ? { allocationVersion: undefined } : { type: scenario }),
  }));
  choose(field("address"), editedAddress);
  next();
  await waitFor(() => expect(provider(0)).toBeEnabled());
  expect(provider(0)).toHaveValue("");
  expect(screen.getByLabelText("보조 제공인력 1")).toHaveValue("");
  next();
  save();
  expect(await saved()).toEqual(addressOnlySave);
  expect(screen.queryByRole("dialog", { name: "아기 수 변경 확인" })).not.toBeInTheDocument();
  expect(screen.queryByText(catalogRefusal)).not.toBeInTheDocument();
});

it("locks the last-step save for all of the contract wait", async () => {
  const { metadata, finish } = deferContract({ endDate: "2026-11-13" });
  await open(legacy({ ...metadata, dueDate: "2026-10-30", secondaryEmployee: mockEmployees[1], startDate: null, endDate: null }));
  next();
  next();
  expectWaiting(field("startDate"));
  expectWaiting(field("endDate"));
  expectWaiting(waitingAction());
  fireEvent.click(waitingAction());
  expect(mockUpdateClient).not.toHaveBeenCalled();
  await finish();
  await waitFor(() => expect(saveButton()).toBeEnabled());
  expect(field("endDate")).toHaveValue("2026-11-13");
});

it("ends immediately on contract failure and saves an address without staff", async () => {
  mockUseRealProviderPicker = true;
  const fail = jest.fn();
  const response = new Promise<never>((_resolve, reject) => fail.mockImplementation(() => reject(new Error("document failed"))));
  getContract.mockReturnValueOnce(response);
  await open(legacy({ eDocId: "contract", primaryEmployee: null, dueDate: "2026-10-30" }));
  choose(field("address"), editedAddress);
  next();
  expectWaiting(provider(0));
  await act(async () => { fail(); });
  await waitFor(() => expect(provider(0)).toBeEnabled());
  expect(provider(0)).toHaveValue("");
  expect(provider(1)).toHaveValue("");
  next();
  save();
  expect(await saved()).toEqual(addressOnlySave);
});

it("waits ten seconds in StrictMode and ignores the contract that arrives at eleven", async () => {
  jest.useFakeTimers();
  mockUseRealProviderPicker = true;
  const { metadata, finish } = deferContract(namedPeople);
  await open(legacy({ ...metadata, primaryEmployee: null, dueDate: "2026-10-30" }), undefined, true);
  choose(field("address"), editedAddress);
  next();
  expectWaiting(provider(0));
  await tick(9800);
  expectWaiting(provider(0));
  await tick(200);
  await waitFor(() => expect(provider(0)).toBeEnabled(), { timeout: 300 });
  await tick(1000);
  await finish();
  expect(provider(0)).toHaveValue("");
  expect(provider(1)).toHaveValue("");
  next();
  save();
  expect(await saved()).toEqual(addressOnlySave);
});

it.each(["years", "all-prices", "employees", "calendar"] as const)(
  "times out while %s is still unsettled and ignores its late answer", async (lookup) => {
    jest.useFakeTimers();
    mockUseRealProviderPicker = true;
    const finishYears = lookup === "years" ? deferVoucherYears() : undefined;
    if (lookup === "all-prices") mockAllPrices = { data: mockPrices.B가2형, isFetching: true };
    if (lookup === "employees") mockEmployeesFetching = true;
    const calendar = useBusinessDayCalendar();
    const calendarHook = jest.mocked(useBusinessDayCalendar);
    if (lookup === "calendar") calendarHook.mockReturnValue({ ...calendar, ready: false });
    try {
      const { refresh } = await open(legacy({
        ...signedContract(namedPeople), primaryEmployee: null, dueDate: "2026-10-30",
      }));
      next();
      expectWaiting(provider(0));
      expect(provider(0)).toHaveValue("");
      await tick(10_000);
      expect(provider(0)).toBeEnabled();
      await tick(2000);
      if (finishYears) await act(async () => finishYears([2026]));
      mockAllPrices = { data: mockPrices.B가2형 };
      mockEmployeesFetching = false;
      calendarHook.mockReturnValue(calendar);
      refresh();
      await tick(20);
      expect(provider(0)).toHaveValue("");
      expect(provider(1)).toHaveValue("");
      next();
      save();
      expect(await saved()).toEqual({});
    } finally {
      calendarHook.mockReturnValue(calendar);
    }
  },
);

it.each([false, true])("ignores prices and other candidates when the settled all-prices catalog is empty or failed (%s)", async (isError) => {
  mockUseRealProviderPicker = true;
  mockAllPrices = { data: isError ? mockPrices.B가2형 : [], isError };
  const { metadata, finish } = deferContract({ ...namedPeople, address: "계약 주소", fullPrice: "100" });
  await open(legacy({ ...metadata, address: null, fullPrice: null, primaryEmployee: null }));
  expectWaiting(field("address"));
  await finish();
  await waitFor(() => expect(field("address")).toBeEnabled());
  expect(field("address")).toHaveValue("");
  go(1);
  expect(provider(0)).toBeEnabled();
  expect(provider(0)).toHaveValue("");
  expect(provider(1)).toHaveValue("");
});

it("does not reapply an ordinary cleared provider after an employee refetch", async () => {
  mockUseRealProviderPicker = true;
  const view = await open(legacy({ ...signedContract(namedPeople), primaryEmployee: null }));
  go(1);
  await waitFor(() => expect(provider(1)).toHaveValue("이보조"));
  const control = provider(1).closest('[data-slot="autocomplete"]') as HTMLElement;
  fireEvent.click(within(control).getByRole("button", { name: "선택 해제" }));
  expect(provider(1)).toHaveValue("");
  mockEmployeesFetching = true;
  view.refresh();
  mockEmployeesFetching = false;
  view.refresh();
  expect(provider(1)).toHaveValue("");
  go(2);
  save();
  expect(await saved()).toEqual({ primaryEmployeeId: 15 });
});

it("unlocks a document with no candidate even if years and prices never arrive", async () => {
  deferVoucherYears();
  mockAllPrices = { data: [], isLoading: true };
  const { metadata, finish } = deferContract({ address: "다른 주소" });
  await open(legacy({ ...metadata, dueDate: "2026-10-30" }));
  next();
  expectWaiting(provider(1));
  await finish();
  await waitFor(() => expect(provider(1)).toBeEnabled());
  expect(field("type")).toBeEnabled();
  expect(field("voucherYear")).toBeEnabled();
  expect(primaryButton()).toBeEnabled();
});

it.each([
  { name: "no contract", client: legacy({ dueDate: "2026-10-30" }), hasDocument: false },
  { name: "no empty fields", client: confirmed({ dueDate: "2026-10-30" }), hasDocument: true },
  { name: "terminated, only staff empty", client: { ...terminated(), dueDate: "2026-10-30" }, hasDocument: true },
  { name: "self-pay, only hidden values empty", client: confirmed({ dueDate: "2026-10-30", voucherClient: false, type: null, grant: null, actualPrice: null }), hasDocument: true },
])("opens with no busy fields for $name", async ({ client, hasDocument }) => {
  const { metadata, finish } = deferContract({ ...namedPeople, fullPrice: "400", grant: "300", actualPrice: "100", type: "B가1형" });
  await open(hasDocument ? { ...client, ...metadata } : client);
  expect(primaryButton()).toBeEnabled();
  expect(document.querySelector('[aria-busy="true"]')).toBeNull();
  next();
  expect(primaryButton()).toBeEnabled();
  expect(document.querySelector('[aria-busy="true"]')).toBeNull();
  await finish();
  expect(store.getState().type).toBe(client.type ?? "");
  expect(store.getState().grant).toBe(client.grant ?? "");
  expect(store.getState().fullPrice).toBe(client.fullPrice);
  expect(document.querySelector('[aria-busy="true"]')).toBeNull();
});

it("never fills a field outside the opening set even after the user empties it", async () => {
  const { metadata, finish } = deferContract({ address: "계약서 주소", secondaryEmployeeName: "이보조" });
  await open(legacy({ ...metadata, dueDate: "2026-10-30" }));
  expect(field("address")).toBeEnabled();
  choose(field("address"), "");
  await finish();
  await waitFor(() => expect(store.getState().secondaryEmployeeId).toBe(13));
  expect(field("address")).toHaveValue("");
  expect(store.getState().address).toBe("");
});

it("keeps the stored duration and refuses a contract end date from a different voucher year", async () => {
  const { metadata, finish } = deferContract({ endDate: "2027-01-05" });
  await open(legacy({ ...metadata, dueDate: "2026-10-30", secondaryEmployee: mockEmployees[1], startDate: null, endDate: null }));
  next();
  next();
  expectWaiting(field("endDate"));
  await finish();
  await waitFor(() => expect(field("endDate")).toBeEnabled());
  expect(field("endDate")).toHaveValue("");
  expect(store.getState().duration).toBe(10);
});

it("shows basic, voucher-price and period inputs waiting before filling them from the contract", async () => {
  const dates = { startDate: "2026-11-02", endDate: "2026-11-13" };
  const prices = { fullPrice: "400", grant: "300", actualPrice: "100" };
  mockAllPrices = { data: mockPrices.B가2형 };
  const groups = [
    { step: 0, missing: { address: null, phone: null, birthday: null }, incoming: { address: "계약 주소", phone: "010-2222-3333", birthday: "1991-01-01" } },
    { step: 1, missing: { type: null, fullPrice: null, grant: null, actualPrice: null }, incoming: { type: "B가2형", ...prices } },
    { step: 2, missing: { startDate: null, endDate: null }, incoming: dates },
  ];
  for (const { step, missing, incoming } of groups) {
    const { metadata, finish } = deferContract(incoming);
    const { unmount } = await open(legacy({ ...metadata, secondaryEmployee: mockEmployees[1], dueDate: "2026-10-30", ...missing }));
    try {
      for (let index = 0; index < step; index++) next();
      for (const key of Object.keys(incoming)) expectWaiting(field(key));
      expectWaiting(waitingAction());
      await finish();
      for (const [key, value] of Object.entries(incoming)) {
        await waitFor(() => expect(field(key)).toHaveValue(value));
        expect(field(key)).not.toHaveAttribute("aria-busy");
      }
      if (step === 1) {
        expect(store.getState().pricesManuallyEdited).toBe(true);
        expect(screen.queryByText("자동입력")).not.toBeInTheDocument();
      }
    } finally {
      unmount();
    }
  }
});

describe("contract prefill final-state publication", () => {
  const address = "계약 주소";
  const startDate = "2026-12-28";
  const endDate = "2027-01-11";
  const dates = { startDate, endDate };
  const savedDates = { ...dates, duration: 10, expectedEndDate: null };
  const prices = { fullPrice: "400", grant: "300", actualPrice: "100" };
  const type = "B가2형";
  const row = { id: 71, type, duration: "10", ...prices };
  const admitted = { data: [row] };
  const yearPair = [2026, 2027];
  const emptyClient = legacy({
    address: null, startDate: null, endDate: null, type: null, duration: null,
    fullPrice: null, grant: null, actualPrice: null, primaryEmployee: null, secondaryEmployee: null,
  });
  const emptyFields = {
    birthday: "1990-01-01", phone: "010-1234-5678",
    address: "", startDate: "", endDate: "", type: "", duration: null,
    fullPrice: "", grant: "", actualPrice: "", dueDate: "", primaryEmployeeId: null, secondaryEmployeeId: null,
  };
  const lateContract = { address, startDate, duration: 10, ...prices, ...namedPeople };
  const readFields = () => {
    const current = store.getState();
    return Object.fromEntries(Object.keys(emptyFields).map((key) => [key, current[key as keyof typeof emptyFields]]));
  };

  function recordCommits(lockField = "address") {
    const commits: Array<{ values: ReturnType<typeof readFields>; waiting: boolean }> = [];
    return {
      commits,
      onRender: () => commits.push({
        values: readFields(), waiting: field(lockField)?.getAttribute("aria-busy") === "true",
      }),
    };
  }

  function years2026And2027() {
    getYears.mockResolvedValue({ data: yearPair });
    mockAllPricesByYear = { 2026: admitted, 2027: admitted };
    mockTypePricesByYear = { 2026: { [type]: admitted }, 2027: { [type]: admitted } };
  }

  function expectOnePublish(
    commits: ReturnType<typeof recordCommits>["commits"],
    before: ReturnType<typeof readFields>,
    after: ReturnType<typeof readFields>,
  ) {
    const index = commits.findIndex(({ values }) => Object.keys(after).some((key) => values[key] !== before[key]));
    expect(index).toBeGreaterThan(0);
    expect(commits.slice(0, index)).toEqual(commits.slice(0, index).map(() => ({ values: before, waiting: true })));
    expect(commits[index]).toEqual({ values: after, waiting: false });
    expect(commits.slice(index + 1)).toEqual(commits.slice(index + 1).map(() => ({ values: after, waiting: false })));
    return index;
  }

  async function saveAddressOnly() {
    choose(field("address"), editedAddress);
    go(2);
    save();
    return saved();
  }

  it.each([
    ["A1", "pending"],
    ["A2", "empty"],
  ])("%s discards the entire proposal when the final year's catalog is %s", async (id) => {
    jest.useFakeTimers();
    years2026And2027();
    mockAllPricesByYear[2027] = { ...admitted, isFetching: true };
    mockTypePricesByYear[2027] = { [type]: { ...admitted, isLoading: true } };
    const control = await open(emptyClient);
    const expected = await saveAddressOnly();
    expect(expected).toEqual(addressOnlySave);
    control.unmount();
    mockUpdateClient.mockClear();

    const { metadata, finish } = deferContract(lateContract);
    const { commits, onRender } = recordCommits();
    const view = await open({ ...emptyClient, ...metadata }, undefined, false, onRender);
    commits.length = 0;
    await finish();
    await tick(20);
    expectWaiting(field("address"));
    expect(readFields()).toEqual(emptyFields);
    if (id === "A1") {
      await tick(9_800);
      expectWaiting(field("address"));
      await tick(200);
    } else {
      mockAllPricesByYear[2027] = { data: [] };
      mockTypePricesByYear[2027] = { [type]: { data: [] } };
      view.refresh();
    }
    expect(field("address")).toBeEnabled();
    expect(readFields()).toEqual(emptyFields);
    expect(commits.every(({ values }) => Object.keys(emptyFields).every((key) =>
      values[key] === emptyFields[key as keyof typeof emptyFields]))).toBe(true);
    if (id === "A1") {
      mockAllPricesByYear[2027] = admitted;
      mockTypePricesByYear[2027] = { [type]: admitted };
      view.refresh();
      await tick(20);
      expect(readFields()).toEqual(emptyFields);
    }
    expect(await saveAddressOnly()).toEqual(expected);
  });

  it("A3 publishes address, dates, type, prices and staff in the same commit after the next year settles", async () => {
    jest.useFakeTimers();
    years2026And2027();
    mockAllPricesByYear[2027] = { ...admitted, isFetching: true };
    mockTypePricesByYear[2027] = { [type]: { ...admitted, isFetching: true } };
    const { metadata, finish } = deferContract(lateContract);
    const { commits, onRender } = recordCommits();
    const { refresh } = await open({ ...emptyClient, ...metadata }, undefined, false, onRender);
    commits.length = 0;
    refresh();
    await finish();
    await tick(20);
    expectWaiting(field("address"));
    mockAllPricesByYear[2027] = admitted;
    refresh();
    expectWaiting(field("address"));
    expect(readFields()).toEqual(emptyFields);

    mockTypePricesByYear[2027] = { [type]: admitted };
    refresh();
    const after = { ...emptyFields, ...dates, ...prices, address, type, duration: 10, primaryEmployeeId: 15, secondaryEmployeeId: 13 };
    const publishedStore = store.getState();
    for (let i = 0; i < 5; i++) refresh();
    const index = expectOnePublish(commits, emptyFields, after);
    expect(commits.length - index - 1).toBeGreaterThanOrEqual(5);
    expect(store.getState()).toBe(publishedStore);
    expect(field("address")).toHaveValue(address);
    next();
    expect(field("type")).toHaveValue(type);
    expectDisplayedFullPrice();
    expect(provider(0)).toHaveValue("15");
    expect(provider(1)).toHaveValue("13");
    next();
    expect(field("startDate")).toHaveValue(startDate);
    expect(field("endDate")).toHaveValue(endDate);
    save();
    expect(await saved()).toEqual({
      address, ...savedDates, ...prices, type, primaryEmployeeId: 15, secondaryEmployeeId: 13,
    });
  });

  it("A4 keeps the same-year contract values and publishes them together", async () => {
    mockAllPrices = admitted;
    const sameYear = { startDate: "2026-11-02", endDate: "2026-11-13" };
    const basics = { address, phone: "010-2222-3333", birthday: "1991-01-01" };
    const { metadata, finish } = deferContract({ ...basics, ...sameYear, type, ...prices });
    const { commits, onRender } = recordCommits();
    await open({ ...emptyClient, ...metadata, phone: "", birthday: "" }, undefined, false, onRender);
    commits.length = 0;
    await finish();
    await waitFor(() => expect(field("address")).toHaveValue(address));
    expectOnePublish(
      commits,
      { ...emptyFields, phone: "", birthday: "" },
      { ...emptyFields, ...sameYear, ...prices, ...basics, type, duration: 10 },
    );
    expect(field("phone")).toHaveValue(basics.phone);
    expect(field("birthday")).toHaveValue(basics.birthday);
    expect(store.getState().pricesManuallyEdited).toBe(true);
    next();
    expectDisplayedFullPrice();
  });

  it("A5 refuses confirmed staff using the final year but saves the rest exactly like the staff-free contract", async () => {
    years2026And2027();
    mockAllPricesByYear[2027] = { data: [] };
    mockTypePricesByYear[2027] = { [type]: { data: [] } };
    const client = confirmed({ ...noProviders, address: null, startDate: null, endDate: null });
    const incoming = { startDate, address };

    // Same confirmed client and staff, without the year-changing date: the 2026 gate admits them.
    const admitting = await open({ ...client, ...signedContract({ address, ...namedPeople }) });
    await waitFor(() => expect(field("address")).toBeEnabled());
    expect(store.getState()).toMatchObject({ primaryEmployeeId: 15, secondaryEmployeeId: 13 });
    admitting.unmount();

    async function saveContract(withStaff: boolean) {
      mockUpdateClient.mockClear();
      const view = await open({ ...client, ...signedContract(withStaff ? { ...incoming, ...namedPeople } : incoming) });
      try {
        await waitFor(() => expect(field("address")).toBeEnabled());
        next();
        expect(provider(0)).toHaveValue("");
        expect(provider(1)).toHaveValue("");
        next();
        expect(field("endDate")).toHaveValue(endDate);
        save();
        return await saved();
      } finally {
        view.unmount();
      }
    }
    const control = await saveContract(false);
    expect(control).toEqual({ address, ...savedDates });
    expect(await saveContract(true)).toEqual(control);
  });

  describe("confirmed allocation and contract type prefill", () => {
    const emptyService = { ...noProviders, type: null, fullPrice: null, grant: null, actualPrice: null };
    const contractClient = confirmed({ ...emptyService, address: null });

    async function savePublishedContract(client: Client, contract: Record<string, unknown>, onRender?: ProfilerOnRenderCallback) {
      mockUpdateClient.mockClear();
      const { unmount } = await open({ ...client, ...signedContract(contract) }, undefined, false, onRender);
      try {
        await waitFor(() => expect(field("address")).toHaveValue(address));
        next();
        const typeSelect = field("type");
        expect(typeSelect).toBeEnabled();
        next();
        expect(screen.queryByText(catalogRefusal)).not.toBeInTheDocument();
        expect(saveButton()).toBeEnabled();
        save();
        expect(screen.queryByRole("dialog", { name: "아기 수 변경 확인" })).not.toBeInTheDocument();
        expect(screen.queryByText(catalogRefusal)).not.toBeInTheDocument();
        expect(screen.queryByText(staleMessage)).not.toBeInTheDocument();
        expect(typeSelect).toHaveValue("");
        return await saved();
      } finally {
        unmount();
      }
    }

    it.each(["A가1형", "C가1형"])("D1 saves only the address when the contract supplies %s", async (contractType) => {
      const control = await savePublishedContract(contractClient, { address });
      expect(control).toEqual({ address });
      expect(await savePublishedContract(contractClient, { address, type: contractType })).toEqual(control);
    });

    it("D2 uses the final year's catalog and saves the period without any of the refused service group", async () => {
      years2026And2027();
      mockAllPricesByYear[2027] = { data: mockPrices.B가1형 };
      mockTypePricesByYear[2027] = { [type]: { data: [] } };
      const client = { ...contractClient, startDate: null, endDate: null };
      const control = await savePublishedContract(client, { address, startDate });
      expect(control).toEqual({ address, ...savedDates });
      const { commits, onRender } = recordCommits();
      expect(await savePublishedContract(client, { ...lateContract, type, duration: 15 }, onRender)).toEqual(control);
      const firstWaiting = commits.findIndex(({ waiting }) => waiting);
      expect(firstWaiting).toBeGreaterThanOrEqual(0);
      const before = { ...emptyFields, duration: 10 };
      expectOnePublish(commits.slice(firstWaiting), before, { ...before, address, ...dates });
      expect(store.getState()).toMatchObject({
        ...dates, duration: 10, type: "", fullPrice: "", grant: "", actualPrice: "",
        primaryEmployeeId: null, secondaryEmployeeId: null, pricesManuallyEdited: false,
      });
    });

    it("D3 publishes and saves the admitted type, prices and staff", async () => {
      mockAllPrices = admitted;
      await open({ ...contractClient, ...signedContract({ address, type, ...prices, ...namedPeople }) });
      await waitFor(() => expect(field("address")).toHaveValue(address));
      expect(store.getState()).toMatchObject({ type, ...prices, primaryEmployeeId: 15, secondaryEmployeeId: 13 });
      next();
      expectDisplayedFullPrice();
      next();
      save();
      expect(await saved()).toMatchObject({
        address, type, ...prices, expectedAllocationVersion: "opening-version",
        providers: [{ slot: 0, employeeId: 15 }, { slot: 1, employeeId: 13 }],
      });
    });

    it.each(["A가1형", "C가1형"])("D4 still publishes %s for an unconfirmed client", async (contractType) => {
      const client = unconfirmed({ ...emptyService, address: null });
      await open({ ...client, ...signedContract({ address, type: contractType }) });
      await waitFor(() => expect(field("address")).toHaveValue(address));
      next();
      expect(field("type")).toHaveValue(contractType);
      next();
      save();
      expect(await saved()).toEqual({ address, type: contractType });
    });

    it("D4 still publishes the priced contract on a year move for an unconfirmed client", async () => {
      years2026And2027();
      mockAllPricesByYear[2027] = { data: mockPrices.B가1형 };
      mockTypePricesByYear[2027] = { [type]: { data: [] } };
      const client = unconfirmed({ ...emptyService, address: null, startDate: null, endDate: null });
      await open({ ...client, ...signedContract({ ...lateContract, type, duration: 15 }) });
      await waitFor(() => expect(field("address")).toHaveValue(address));
      expect(store.getState()).toMatchObject({ type, ...dates, ...prices, duration: 10, primaryEmployeeId: 15, secondaryEmployeeId: 13 });
      next();
      next();
      save();
      expect(await saved()).toMatchObject({ address, ...savedDates, ...prices, type, primaryEmployeeId: 15, secondaryEmployeeId: 13 });
      expect(dto()).not.toHaveProperty("expectedAllocationVersion");
    });

    it("D5 drops only staff when the staff gate refuses a person but admits the type", async () => {
      mockAllPrices = admitted;
      // Exercise a staff-gate refusal with a matched but invalid employee ID.
      mockEmployeeList = [...mockEmployees, { id: -1, name: "계약보조", workArea: [], phone: "01000000016" }];
      await open({ ...contractClient, ...signedContract({ address, type, ...prices,
        ...namedPeople, secondaryEmployeeName: "계약보조",
      }) });
      await waitFor(() => expect(field("address")).toHaveValue(address));
      expect(store.getState()).toMatchObject({ type, ...prices, primaryEmployeeId: null, secondaryEmployeeId: null });
      next();
      next();
      save();
      expect(await saved()).toMatchObject({ address, type, ...prices, providers: [] });
    });

    it("D6 keeps contract prices when staff are refused and there is no type candidate", async () => {
      mockAllPrices = admitted;
      mockTypePricesByYear = { 2026: { [type]: { data: [] } } };
      await open({ ...contractClient, type, ...signedContract({ address, ...prices, ...namedPeople }) });
      await waitFor(() => expect(field("address")).toHaveValue(address));
      expect(store.getState()).toMatchObject({ type, ...prices, primaryEmployeeId: null, secondaryEmployeeId: null });
      next();
      next();
      save();
      expect(await saved()).toEqual({ address, ...prices });
    });

    it("D7 removes a price-inferred type and recomputes dates without the contract duration", async () => {
      const singleton = { ...row, type: "A가1형" };
      mockAllPrices = { data: [singleton] };
      mockTypePricesByYear = { 2026: { [singleton.type]: { data: [singleton] } } };
      const client = { ...contractClient, duration: null, startDate: null, endDate: null };
      const earlyStart = "2026-11-02";
      const control = await savePublishedContract(client, { address, startDate: earlyStart });
      expect(control).toEqual({ address, startDate: earlyStart, endDate: null, duration: null, expectedEndDate: null });
      expect(await savePublishedContract(client, { address, startDate: earlyStart, ...prices })).toEqual(control);
    });

    it("D8 aborts a priced contract with an empty catalog before considering reduction", async () => {
      const { metadata, finish } = deferContract({ address, type: "A가1형", ...prices });
      await open({ ...contractClient, ...metadata });
      expectWaiting(field("address"));
      await finish();
      await waitFor(() => expect(field("address")).toBeEnabled());
      expect(field("address")).toHaveValue("");
      expect(await saveAddressOnly()).toEqual(addressOnlySave);
    });
  });

  describe("contract-induced period confirmation", () => {
    const fiveDays = { startDate: "2026-11-02", endDate: "2026-11-06" };
    const tenDays = { ...fiveDays, endDate: "2026-11-13" };
    const missingPeriod = { ...noProviders, type: null, duration: null, address: null, startDate: null, endDate: null };
    const periodDialog = () => screen.queryByRole("dialog", { name: "서비스 기간 확인" });

    it.each([
      ["L1", confirmed(missingPeriod)],
      ["L2", unconfirmed(missingPeriod)],
    ])("%s saves the address and five-day period without the conflicting type inference", async (_id, client) => {
      await open({ ...client, ...signedContract({ address, ...fiveDays, type }) });
      await waitFor(() => expect(field("address")).toHaveValue(address));
      next();
      expect(field("type")).toBeEnabled();
      expect(field("type")).toHaveValue("");
      next();
      save();
      await waitFor(() => expect(Boolean(periodDialog()) || mockUpdateClient.mock.calls.length > 0).toBe(true));
      expect(periodDialog()).not.toBeInTheDocument();
      expect(mockUpdateClient).toHaveBeenCalledTimes(1);
      expect(dto()).toEqual({ address, ...fiveDays, duration: null, expectedEndDate: null });
    });

    it("L3 keeps the full proposal when the saved duration requires confirmation even without it", async () => {
      const client = confirmed({ ...missingPeriod, duration: 10, fullPrice: null, grant: null, actualPrice: null });
      const control = await open(client);
      go(2);
      choose(field("startDate"), fiveDays.startDate);
      choose(field("endDate"), fiveDays.endDate);
      save();
      const manualConfirmation = (await screen.findByRole("dialog", { name: "서비스 기간 확인" })).textContent;
      expect(mockUpdateClient).not.toHaveBeenCalled();
      control.unmount();

      mockAllPrices = admitted;
      await open({ ...client, ...signedContract({ address, ...fiveDays, type, ...prices }) });
      await waitFor(() => expect(field("address")).toHaveValue(address));
      expect(store.getState()).toMatchObject({ address, ...fiveDays, type, ...prices, duration: 10 });
      go(2);
      save();
      expect((await screen.findByRole("dialog", { name: "서비스 기간 확인" })).textContent).toBe(manualConfirmation);
      expect(mockUpdateClient).not.toHaveBeenCalled();
    });

    it("L4 saves the admitted type, duration and prices for a matching period", async () => {
      mockAllPrices = admitted;
      await open({
        ...confirmed({ ...missingPeriod, fullPrice: null, grant: null, actualPrice: null }),
        ...signedContract({ address, ...tenDays, type, ...prices }),
      });
      await waitFor(() => expect(field("address")).toHaveValue(address));
      expect(store.getState()).toMatchObject({ address, ...tenDays, type, ...prices, duration: 10 });
      go(1);
      expectDisplayedFullPrice();
      go(2);
      save();
      expect(await saved()).toMatchObject({ address, ...tenDays, type, ...prices, duration: 10, expectedEndDate: null });
      expect(periodDialog()).not.toBeInTheDocument();
    });

    it.each([
      ["L5(i) unconfirmed", unconfirmed(missingPeriod), { type }, true],
      ["L5(ii) confirmed with saved type", confirmed({ ...missingPeriod, type, fullPrice: null, grant: null, actualPrice: null }), prices, true],
      ["L5(iii) confirmed without saved type", confirmed(missingPeriod), { type }, false],
    ] as const)("%s reruns the staff gate on the reduced proposal", async (_id, client, service, keepsStaff) => {
      mockAllPrices = admitted;
      const people = client.type ? namedPeople : { primaryEmployeeName: namedPeople.primaryEmployeeName };
      await open({ ...client, ...signedContract({ address, ...fiveDays, ...service, ...people }) });
      await waitFor(() => expect(field("address")).toHaveValue(address));
      expect(store.getState()).toMatchObject({
        duration: null, type: client.type ?? "",
        primaryEmployeeId: keepsStaff ? 15 : null,
        secondaryEmployeeId: client.type ? 13 : null,
      });
      go(2);
      save();
      const payload = await saved();
      expect(payload).toMatchObject({ address, ...fiveDays, duration: null, expectedEndDate: null });
      if (client.type) {
        expect(payload).toMatchObject({
          expectedAllocationVersion: "opening-version", providers: [{ slot: 0, employeeId: 15 }, { slot: 1, employeeId: 13 }],
        });
        expect(payload).not.toHaveProperty("fullPrice");
      } else if (keepsStaff) {
        expect(payload).toHaveProperty("primaryEmployeeId", 15);
      } else {
        expect(payload).not.toHaveProperty("primaryEmployeeId");
        expect(payload).not.toHaveProperty("providers");
      }
      expect(periodDialog()).not.toBeInTheDocument();
    });

    it("L5(iv) publishes when only an admissible person remains after reduction", async () => {
      await open({
        ...unconfirmed({ ...missingPeriod, ...fiveDays, address: "기존 주소" }),
        ...signedContract({ type, primaryEmployeeName: namedPeople.primaryEmployeeName }),
      });
      await waitFor(() => expect(store.getState().primaryEmployeeId).toBe(15));
      expect(store.getState()).toMatchObject({ type: "", duration: null });
      go(2);
      save();
      expect(await saved()).toEqual({ primaryEmployeeId: 15 });
      expect(periodDialog()).not.toBeInTheDocument();
    });
  });

  describe("three observed proposal years", () => {
    it("K1 publishes the settled third year reached through the fallback", async () => {
      jest.useFakeTimers();
      getYears.mockResolvedValue({ data: [2024, 2025, 2026] });
      const finalRow = { ...row, type: "A가1형" };
      mockAllPricesByYear = { 2024: { data: [] }, 2025: { data: [finalRow] }, 2026: admitted };
      mockTypePricesByYear = { 2025: { [finalRow.type]: { data: [finalRow] } }, 2026: { [type]: admitted } };
      const contractStart = "2024-12-26";
      const { metadata, finish } = deferContract({ address, startDate: contractStart, ...prices });
      await open({ ...emptyClient, ...metadata });
      expectWaiting(field("address"));
      await finish();
      await tick(20);
      expect(field("address")).toBeEnabled();
      expect(readFields()).toMatchObject({
        address, startDate: contractStart, endDate: "2025-01-09", type: finalRow.type, duration: 10, ...prices,
      });
    });

    it("K2 observes one catalog when all three years resolve to the same key", async () => {
      mockAllPrices = { ...admitted, isFetching: true };
      const { metadata, finish } = deferContract({ address, startDate, ...prices });
      const { refresh } = await open({ ...emptyClient, ...metadata });
      await finish();
      await waitFor(() => expect(mockObserveCatalog).toHaveBeenCalledWith(2026));
      expect(mockObserveCatalog.mock.calls.slice(-3).flat().filter((year) => year !== undefined)).toEqual([2026]);
      expectWaiting(field("address"));
      mockAllPrices = admitted;
      refresh();
      await waitFor(() => expect(field("address")).toHaveValue(address));
      expect(readFields()).toMatchObject({ address, ...dates, ...prices, duration: 10, type });
    });

    it("K3 observes the contract end year even with no start date", async () => {
      jest.useFakeTimers();
      years2026And2027();
      const contractEnd = "2027-01-08";
      const { metadata, finish } = deferContract({ address, endDate: contractEnd });
      await open({ ...emptyClient, ...metadata });
      await finish();
      await tick(20);
      expect(field("address")).toBeEnabled();
      expect(readFields()).toMatchObject({ address, startDate: "", endDate: contractEnd });
    });

    it.each([
      ["K4", { isFetching: true }],
      ["K5", { isError: true }],
    ])("%s ignores an unvisited catalog with status %j", async (_id, status) => {
      jest.useFakeTimers();
      years2026And2027();
      mockAllPricesByYear[2027] = { data: [], ...status };
      const sameYear = { startDate: "2026-11-02", endDate: "2026-11-13" };
      const { metadata, finish } = deferContract({ address, ...sameYear, ...prices });
      await open({ ...emptyClient, ...metadata });
      await finish();
      await tick(20);
      expect(mockObserveCatalog).toHaveBeenCalledWith(2027);
      expect(field("address")).toBeEnabled();
      expect(readFields()).toMatchObject({ address, ...sameYear, ...prices, duration: 10, type });
    });

    it("K6 aborts immediately when the derived year falls outside the observed keys", async () => {
      jest.useFakeTimers();
      years2026And2027();
      getYears.mockResolvedValue({ data: [2026, 2027, 2028] });
      const hook = jest.mocked(useBusinessDayCalendar);
      const result = hook();
      const calendar = { ...result.calendar, calcEndDateBusinessDays: () => "2028-01-03" };
      hook.mockReturnValue({ ...result, calendar: { ...calendar, withServiceDays: () => calendar } });
      try {
        const { metadata, finish } = deferContract({ address, startDate, ...prices });
        await open({ ...emptyClient, ...metadata });
        expectWaiting(field("address"));
        await finish();
        await tick(20);
        expect(field("address")).toBeEnabled();
        expect(readFields()).toEqual(emptyFields);
        expect(mockObserveCatalog).not.toHaveBeenCalledWith(2028);
      } finally {
        hook.mockReturnValue(result);
      }
    });
  });

  it("A6 aborts a 2026–2027 duration cycle immediately", async () => {
    jest.useFakeTimers();
    years2026And2027();
    const short = { data: [{ ...row, duration: "5" }] };
    mockAllPricesByYear[2027] = short;
    mockTypePricesByYear[2027] = { [type]: short };
    const { metadata, finish } = deferContract({ ...lateContract, startDate: "2026-12-21" });
    await open({ ...emptyClient, ...metadata });
    expectWaiting(field("address"));
    await finish();
    await tick(20);
    const unlockedImmediately = !field("address").disabled;
    if (!unlockedImmediately) {
      await tick(9_800);
      expectWaiting(field("address"));
      await tick(200);
      expect(field("address")).toBeEnabled();
    }
    expect(unlockedImmediately).toBe(true);
    expect(readFields()).toEqual(emptyFields);
  });

  it.each([["with a start date", true], ["with just an address", false]])(
    "A7 handles a failed calendar %s", async (_scenario, withStart) => {
      jest.useFakeTimers();
      years2026And2027();
      const calendar = useBusinessDayCalendar();
      const calendarHook = jest.mocked(useBusinessDayCalendar);
      calendarHook.mockReturnValue({ ...calendar, ready: false, error: "load-failed" });
      try {
        const { metadata, finish } = deferContract(withStart ? { address, startDate } : { address });
        const { refresh } = await open({ ...emptyClient, ...metadata, duration: 10 });
        await finish();
        await tick(20);
        if (withStart) {
          expectWaiting(field("address"));
          expect(field("address")).toHaveValue("");
          await tick(9_800);
          expectWaiting(field("address"));
          await tick(200);
          expect(field("address")).toHaveValue("");
          calendarHook.mockReturnValue(calendar);
          refresh();
          expect(store.getState()).toMatchObject({ startDate: "", endDate: "" });
        } else {
          expect(field("address")).toHaveValue(address);
        }
        expect(field("address")).toBeEnabled();
      } finally {
        calendarHook.mockReturnValue(calendar);
      }
    },
  );

  it("uses the service-day switch during the wait to derive the end date instead of publishing the contract end", async () => {
    jest.useFakeTimers();
    years2026And2027();
    const { metadata, finish } = deferContract({ startDate, endDate: "2026-12-31" });
    await open(legacy({
      ...metadata, startDate: null, endDate: null, dueDate: "2026-10-30",
      secondaryEmployee: mockEmployees[1],
    }));
    next();
    fireEvent.click(screen.getByRole("button", { name: "토요일 서비스" }));
    next();
    expectWaiting(field("endDate"));
    await finish();
    await tick(20);
    expect(field("endDate")).toHaveValue("2027-01-08");
    expect(store.getState().allowSaturdayService).toBe(true);
  });

  it("waits for the final year of a stored D type even when its row is missing from all prices", async () => {
    jest.useFakeTimers();
    years2026And2027();
    const dType = "D가2형";
    mockTypePricesByYear[2027] = { [dType]: { data: mockPrices[dType], isFetching: true } };
    const { metadata, finish } = deferContract({ address, startDate });
    const { refresh } = await open(legacy({ ...metadata, address: null, startDate: null, endDate: null, type: dType }));
    await finish();
    await tick(20);
    expectWaiting(field("address"));
    mockTypePricesByYear[2027] = { [dType]: { data: mockPrices[dType] } };
    refresh();
    expect(field("address")).toHaveValue(address);
    expect(field("address")).toBeEnabled();
  });

  it("A8 waits for a known catalog key instead of aborting on the disabled empty lookup", async () => {
    jest.useFakeTimers();
    years2026And2027();
    const finishYears = deferVoucherYears();
    const { metadata, finish } = deferContract(lateContract);
    await open({ ...emptyClient, ...metadata });
    await finish();
    await tick(20);
    expectWaiting(field("address"));
    expect(readFields()).toEqual(emptyFields);
    await act(async () => finishYears(yearPair));
    await tick(20);
    expect(field("address")).toBeEnabled();
    expect(readFields()).toMatchObject({ ...dates, ...prices, type, duration: 10, address });
  });
  it("B1 keeps the displayed and submitted saved duration when a derived end date moves to a table without it", async () => {
    years2026And2027();
    const savedPriceRow = mockPrices[type][0];
    const laterTable = { data: [{ ...savedPriceRow, duration: "15" }] };
    mockAllPricesByYear[2026] = { data: [savedPriceRow] };
    mockTypePricesByYear[2026] = { [type]: { data: [savedPriceRow] } };
    mockAllPricesByYear[2027] = laterTable;
    mockTypePricesByYear[2027] = { [type]: laterTable };
    const { metadata, finish } = deferContract({ startDate });
    await open(legacy({
      ...metadata, startDate: null, endDate: null, dueDate: "2026-10-30", secondaryEmployee: mockEmployees[1],
    }));
    next();
    expect(field("duration")).toHaveValue("10");
    next();
    expectWaiting(field("startDate"));
    await finish();
    await waitFor(() => expect(field("endDate")).toHaveValue(endDate));
    fireEvent.click(screen.getByRole("button", { name: "이전" }));
    expect(field("voucherYear")).toHaveValue("2027");
    expect(field("duration")).toHaveValue("10");
    expect(store.getState().duration).toBe(10);
    next();
    save();
    expect(await saved()).toEqual(savedDates);
  });

  it("B2 keeps a legacy duration of 12 when the contract fills a missing type and prices", async () => {
    mockAllPrices = admitted;
    mockTypePricesByYear[2026] = { [type]: admitted };
    const { metadata, finish } = deferContract({ type, ...prices });
    await open(legacy({
      ...metadata, type: null, duration: 12, fullPrice: null, grant: null, actualPrice: null,
      dueDate: "2026-10-30",
    }));
    next();
    expectWaiting(field("type"));
    await finish();
    await waitFor(() => expect(field("type")).toHaveValue(type));
    expect(field("duration")).toHaveValue("12");
    expect(store.getState()).toMatchObject({ duration: 12, ...prices });
    expectDisplayedFullPrice();
  });

  it("B3 does not fill from a typed legacy client's table while contract prices are pending", async () => {
    const { metadata, finish } = deferContract(prices);
    mockAllPrices = { data: mockPrices[type] };
    await open(legacy({
      ...metadata, fullPrice: null, grant: null, actualPrice: null, dueDate: "2026-10-30",
    }));
    next();
    for (const key of Object.keys(prices)) {
      expectWaiting(field(key));
      expect(field(key)).toHaveValue("");
    }
    await finish();
    await waitFor(() => expect(field("fullPrice")).toHaveValue(prices.fullPrice));
    for (const [key, value] of Object.entries(prices)) expect(field(key)).toHaveValue(value);
    expectDisplayedFullPrice();
    expect(store.getState().pricesManuallyEdited).toBe(true);
  });

  it("B3 publishes table prices in the same commit as a contract type and duration without prices", async () => {
    mockAllPrices = admitted;
    mockTypePricesByYear[2026] = { [type]: admitted };
    const { metadata, finish } = deferContract({ type, duration: 10 });
    const { commits, onRender } = recordCommits("type");
    await open({
      ...emptyClient, ...metadata, address: "인천시 남동구", dueDate: "2026-10-30",
    }, undefined, false, onRender);
    next();
    expectWaiting(field("type"));
    const before = readFields();
    commits.length = 0;
    await finish();
    await waitFor(() => expect(field("type")).toHaveValue(type));
    expectOnePublish(commits, before, { ...before, type, duration: 10, ...prices });
    for (const [key, value] of Object.entries(prices)) expect(field(key)).toHaveValue(value);
    expectDisplayedFullPrice();
    expect(store.getState().pricesManuallyEdited).toBe(false);
  });

  it("fills the saved price at the duration edit and does not replay it after the wait", async () => {
    years2026And2027();
    const laterRow = { ...row, duration: "15", fullPrice: "500" };
    mockTypePricesByYear[2026] = { [type]: { data: [row, laterRow] } };
    mockTypePricesByYear[2027] = { [type]: { data: [row, laterRow] } };
    const { metadata, finish } = deferContract({ startDate });
    const { refresh } = await open(legacy({
      ...metadata, startDate: null, endDate: null, dueDate: "2026-10-30", fullPrice: "100", grant: null, actualPrice: null,
    }));
    next();
    choose(field("duration"), "15");
    expect(field("fullPrice")).toHaveValue("500");
    await finish();
    await waitFor(() => expect(field("grant")).toHaveValue("300"));
    refresh();
    expect(field("fullPrice")).toHaveValue("500");
    expect(store.getState()).toMatchObject({ duration: 15, fullPrice: "500", grant: "300", actualPrice: "100" });
    choose(field("duration"), "10");
    expect(field("fullPrice")).toHaveValue("400");
  });

});

describe("contract proposal lookup failures and late duration inference", () => {
  const type = "B가2형";
  const tableRow = mockPrices[type][0];
  const contractAddress = "계약 주소";
  const startDate = "2026-11-02";
  const opening = legacy({
    address: null, type: null, duration: null, startDate: null, endDate: null,
    fullPrice: null, grant: null, actualPrice: null,
  });
  const emptyService = { address: "", type: "", duration: null, startDate: "", endDate: "" };

  async function readAndSaveAddress(address: string) {
    expect(field("address")).toHaveValue("");
    choose(field("address"), address);
    go(1);
    expect(field("type")).toHaveValue("");
    expect(field("duration")).toHaveValue("");
    go(2);
    expect(field("startDate")).toHaveValue("");
    expect(field("endDate")).toHaveValue("");
    save();
    return saved();
  }

  it("H1 aborts on a settled typed error and a later success matches the no-contract PATCH", async () => {
    mockUseVoucherPriceQuery = true;
    const typeKey = voucherQueryKeys.voucherPriceInfos(type, 2026);
    const fetchLaterTable = (queryClient: QueryClient) => act(async () => {
      await queryClient.fetchQuery({ queryKey: typeKey, queryFn: async () => [tableRow] });
    });
    const control = await open(opening);
    await fetchLaterTable(control.queryClient);
    expect(store.getState()).toMatchObject(emptyService);
    const expected = await readAndSaveAddress(editedAddress);
    expect(expected).toEqual(addressOnlySave);
    control.unmount();
    control.queryClient.clear();
    mockUpdateClient.mockClear();

    getPrice.mockRejectedValueOnce(new Error("typed lookup failed"));
    const view = await open({
      ...opening, ...signedContract({ address: contractAddress, type, startDate }),
    });
    await waitFor(() => expect(view.queryClient.getQueryState(typeKey)?.status).toBe("error"));
    expect(field("address")).toBeEnabled();
    expect(store.getState()).toMatchObject(emptyService);
    await fetchLaterTable(view.queryClient);
    expect(store.getState()).toMatchObject(emptyService);
    expect(await readAndSaveAddress(editedAddress)).toEqual(expected);
  });

  it("H2 keeps an errored typed lookup waiting while it is fetching and aborts at 10 s", async () => {
    jest.useFakeTimers();
    const contract = deferContract({ address: contractAddress, type, startDate });
    mockTypePricesByYear[2026] = { [type]: { data: [], isError: true, isFetching: true } };
    const view = await open({ ...opening, ...contract.metadata });
    await contract.finish();
    await tick(20);
    expectWaiting(field("address"));
    await tick(9_800);
    expectWaiting(field("address"));
    expect(store.getState()).toMatchObject(emptyService);
    await tick(200);
    expect(field("address")).toBeEnabled();
    mockTypePricesByYear[2026][type] = { data: [tableRow] };
    view.refresh();
    expect(store.getState()).toMatchObject(emptyService);
    expect(await readAndSaveAddress(editedAddress)).toEqual(addressOnlySave);
  });

  it("H3 keeps an empty published duration out of the store, select and PATCH until the user picks", async () => {
    const prices = { fullPrice: "400", grant: "300", actualPrice: "100" };
    const matchingRow = { ...tableRow, duration: "15", ...prices };
    const client = { ...opening, ...prices, startDate };
    const chosen = { duration: 10, endDate: "2026-11-13", pricesManuallyEdited: false };
    const tableAmounts = { fullPrice: "100", grant: "75", actualPrice: "25" };
    const period = { startDate, endDate: chosen.endDate, duration: 10, expectedEndDate: null };
    const table = { data: [tableRow] };
    mockTypePricesByYear[2026] = { [type]: table };
    const view = await open({
      ...client, ...signedContract({ address: contractAddress, type }),
    });
    await waitFor(() => expect(field("address")).toHaveValue(contractAddress));
    mockTypePricesByYear[2026][type] = { data: [tableRow, matchingRow] };
    view.refresh();
    expect(store.getState()).toMatchObject({ address: contractAddress, type, duration: null, endDate: "", ...prices });
    next();
    expect(field("duration")).toHaveValue("");
    // Total is hidden by the ordinary price control while no duration is chosen.
    expect(field("fullPrice")).toHaveValue("");
    expect(field("grant")).toHaveValue(prices.grant);
    expect(field("actualPrice")).toHaveValue(prices.actualPrice);
    next();
    expect(field("endDate")).toHaveValue("");
    save();
    expect(await saved()).toEqual({ address: contractAddress, type });
    mockUpdateClient.mockClear();

    async function chooseAndSave() {
      go(1);
      choose(field("duration"), "10");
      expect(field("duration")).toHaveValue("10");
      for (const [name, value] of Object.entries(tableAmounts)) expect(field(name)).toHaveValue(value);
      expect(store.getState()).toMatchObject({ ...chosen, ...tableAmounts });
      next();
      expect(field("endDate")).toHaveValue(chosen.endDate);
      save();
      return saved();
    }
    expect(await chooseAndSave()).toEqual({ address: contractAddress, type, ...period, ...tableAmounts });
    view.unmount();
    view.queryClient.clear();
    mockUpdateClient.mockClear();

    await open({ ...client, address: contractAddress, type });
    expect(await chooseAndSave()).toEqual({ ...period, ...tableAmounts });
  });

  it.each(["years", "visited catalog"] as const)("H4 aborts on a settled %s error", async (failed) => {
    if (failed === "years") getYears.mockRejectedValueOnce(new Error("years failed"));
    else mockAllPricesByYear[2026] = { data: [], isError: true };
    await open({ ...opening, ...signedContract({ address: contractAddress }) });
    await waitFor(() => expect(getContract).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(field("address")).toBeEnabled());
    expect(store.getState()).toMatchObject(emptyService);
    expect(await readAndSaveAddress(editedAddress)).toEqual(addressOnlySave);
  });

  it("H4 publishes an address despite an error in the unvisited next year's catalog", async () => {
    getYears.mockResolvedValue({ data: [2026, 2027] });
    mockAllPricesByYear[2027] = { data: [], isError: true };
    await open(legacy({
      address: null, startDate, endDate: null, ...signedContract({ address: contractAddress }),
    }));
    await waitFor(() => expect(field("address")).toHaveValue(contractAddress));
    expect(store.getState()).toMatchObject({ address: contractAddress, endDate: "2026-11-13", duration: 10 });
    next();
    expect(field("duration")).toHaveValue("10");
    next();
    expect(field("endDate")).toHaveValue("2026-11-13");
    save();
    expect(await saved()).toEqual({
      address: contractAddress, startDate, endDate: "2026-11-13", duration: 10, expectedEndDate: null,
    });
  });

  it("H4 treats a failed employee list as settled empty and publishes the address", async () => {
    mockEmployeeList = [];
    mockEmployeesError = true;
    await open(legacy({
      address: null, primaryEmployee: null, ...signedContract({ address: contractAddress, ...namedPeople }),
    }));
    await waitFor(() => expect(field("address")).toHaveValue(contractAddress));
    expect(store.getState()).toMatchObject({ address: contractAddress, primaryEmployeeId: null });
    next();
    expect(provider(0)).toHaveValue("");
    next();
    save();
    expect(await saved()).toEqual({ address: contractAddress });
  });
});

describe("service values after a contract decision", () => {
  const type = "B가2형";
  const row = mockPrices[type][0];
  const amounts10 = { fullPrice: "100", grant: "75", actualPrice: "25" };
  const amounts15 = { fullPrice: "600", grant: "450", actualPrice: "150" };
  const revised15 = { fullPrice: "920", grant: "690", actualPrice: "230" };
  const row15 = { ...row, id: 82, duration: "15", ...amounts15 };
  const changedRow15 = { ...row15, ...revised15 };
  const startDate = "2026-11-02";
  const endDate15 = "2026-11-20";
  const address = "계약 주소";
  const client = legacy({ dueDate: "2026-10-30", secondaryEmployee: mockEmployees[1] });
  const emptyPrices = { fullPrice: null, grant: null, actualPrice: null };
  const setTable = (...data: VoucherPriceInfo[]) => {
    mockTypePricesByYear[2026] = { [type]: { data } };
  };
  const expectPriceForm = (duration: number, prices: typeof amounts10) => {
    expect(store.getState()).toMatchObject({ type, duration, ...prices });
    expect(field("type")).toHaveValue(type);
    expect(field("duration")).toHaveValue(String(duration));
    for (const [name, value] of Object.entries(prices)) expect(field(name)).toHaveValue(value);
  };
  const newPeriod = { startDate, endDate: endDate15, duration: 15, expectedEndDate: client.endDate };

  beforeEach(() => {
    mockAllPrices = { data: [row, row15] };
    setTable(row, row15);
  });

  it.each(["contract", "table"] as const)("J1 keeps prices published from the %s when the typed lookup refetches", async (source) => {
    const fromContract = { fullPrice: "400", grant: "300", actualPrice: "100" };
    const prices = source === "contract" ? fromContract : amounts15;
    const contract = deferContract(source === "contract" ? prices : { endDate: "2026-11-13" });
    const view = await open({ ...client, ...(source === "contract" ? { duration: 15, endDate: endDate15 } : { endDate: null }),
      ...emptyPrices, ...contract.metadata });
    if (source === "table") {
      // A duration edit makes the table amounts part of the save, not the opening baseline.
      next();
      choose(field("duration"), "15");
      expect(store.getState().pricesManuallyEdited).toBe(false);
    } else next();
    expectWaiting(field("fullPrice"));
    await contract.finish();
    await waitFor(() => expectPriceForm(15, prices));
    expectDisplayedFullPrice();

    mockTypePricesByYear[2026][type] = { data: [], isLoading: true };
    view.refresh();
    expectPriceForm(15, prices);
    expectDisplayedFullPrice();
    setTable(row, changedRow15);
    view.refresh();
    expectPriceForm(15, prices);
    expect(store.getState().pricesManuallyEdited).toBe(source === "contract");
    next();
    expect(field("endDate")).toHaveValue(endDate15);
    save();
    expect(await saved()).toEqual(source === "contract" ? prices : { ...newPeriod, expectedEndDate: null, ...prices });
  });

  it("J2 keeps edited table prices outside F when the publish decides the missing end date", async () => {
    const contract = deferContract({ endDate: "2026-11-13" });
    const view = await open({ ...client, endDate: null, ...contract.metadata });
    next();
    choose(field("duration"), "15");
    expectPriceForm(15, amounts15);
    expect(store.getState().pricesManuallyEdited).toBe(false);
    next();
    expectWaiting(field("endDate"));
    await contract.finish();
    await waitFor(() => expect(field("endDate")).toHaveValue(endDate15));

    setTable(row, changedRow15);
    view.refresh();
    go(1);
    expectPriceForm(15, amounts15);
    expect(store.getState().pricesManuallyEdited).toBe(false);
    next();
    expect(field("endDate")).toHaveValue(endDate15);
    save();
    expect(await saved()).toEqual({ ...newPeriod, expectedEndDate: null, ...amounts15 });
  });

  it("J3 a duration edit restores table fill, including subsequent refetches", async () => {
    const opening = { ...client, ...emptyPrices };
    async function editAndSave(view: Awaited<ReturnType<typeof open>>) {
      choose(field("duration"), "15");
      expectPriceForm(15, amounts15);
      setTable(row, changedRow15);
      view.refresh();
      expectPriceForm(15, revised15);
      next();
      expect(field("endDate")).toHaveValue(endDate15);
      save();
      return saved();
    }
    const control = await open(opening);
    next();
    expectPriceForm(10, amounts10);
    const expected = await editAndSave(control);
    expect(expected).toEqual({ ...newPeriod, ...revised15 });
    control.unmount();
    control.queryClient.clear();
    mockUpdateClient.mockClear();

    setTable(row, row15);
    const published = { fullPrice: "400", grant: "300", actualPrice: "100" };
    const view = await open({ ...opening, ...signedContract(published) });
    next();
    await waitFor(() => expectPriceForm(10, published));
    expect(await editAndSave(view)).toEqual(expected);
  });

  it.each([false, true])("J4 calendar readiness alone does not change the published form's end date (saved end: %s)", async (hasSavedEnd) => {
    getYears.mockResolvedValue({ data: [2026, 2027] });
    const calendarHook = jest.mocked(useBusinessDayCalendar);
    const calendar = useBusinessDayCalendar();
    calendarHook.mockReturnValue({ ...calendar, ready: false, error: "load-failed" });
    const expectedEnd = hasSavedEnd ? "2026-12-30" : "";
    const contract = deferContract(hasSavedEnd ? { secondaryEmployeeName: "이보조" } : { address, type });
    try {
      const view = await open({
        ...client, ...contract.metadata, startDate: "2026-12-28", endDate: expectedEnd || null,
        ...(hasSavedEnd ? { grant: null, secondaryEmployee: null } : { address: null, type: null, duration: null, ...emptyPrices }),
      });
      if (hasSavedEnd) {
        next();
        choose(field("duration"), "15");
      }
      await contract.finish();
      await waitFor(() => expect(field(hasSavedEnd ? "grant" : "address")).toBeEnabled());
      if (hasSavedEnd) {
        // Grant in F makes this a service decision; the saved period remains outside it.
        expectPriceForm(15, amounts15);
      }
      calendarHook.mockReturnValue(calendar);
      if (hasSavedEnd) setTable(row); // The saved duration is no longer on the live table.
      view.refresh();
      expect(store.getState()).toMatchObject({ address: hasSavedEnd ? client.address : address, type, endDate: expectedEnd, duration: hasSavedEnd ? 15 : null });
      go(1);
      expect(field("voucherYear")).toHaveValue("2026");
      expect(field("duration")).toHaveValue(hasSavedEnd ? "15" : "");
      go(2);
      expect(field("endDate")).toHaveValue(expectedEnd);
      save();
      if (hasSavedEnd) {
        const confirmation = await screen.findByRole("dialog", { name: "서비스 기간 확인" });
        expect(mockUpdateClient).not.toHaveBeenCalled();
        fireEvent.click(within(confirmation).getByRole("button", { name: "확인" }));
      }
      expect(await saved()).toEqual(hasSavedEnd ? {
        secondaryEmployeeId: 13, ...amounts15, startDate: "2026-12-28", endDate: expectedEnd, expectedEndDate: expectedEnd,
        duration: 15, allowBusinessDayMismatch: true,
      } : { address, type });
    } finally {
      calendarHook.mockReturnValue(calendar);
    }
  });

  it("J5 a start-date edit releases the period, not duration inference or prices", async () => {
    const savedEnd = "2026-11-17";
    const contract = { address, type };
    const view = await open({
      ...client, address: null, ...signedContract(contract), type: null, duration: 12, endDate: savedEnd,
      ...amounts15,
    });
    await waitFor(() => expect(field("address")).toHaveValue(address));
    setTable({ ...row, ...amounts15 });
    view.refresh();
    next();
    expectPriceForm(12, amounts15);
    next();
    choose(field("startDate"), "2026-11-03");
    expect(field("startDate")).toHaveValue("2026-11-03");
    expect(field("endDate")).toHaveValue("2026-11-18");
    expect(store.getState()).toMatchObject({ startDate: "2026-11-03", endDate: "2026-11-18" });
    go(1);
    expectPriceForm(12, amounts15);
    next();
    save();
    expect(await saved()).toEqual({
      address, type, startDate: "2026-11-03", endDate: "2026-11-18", duration: 12, expectedEndDate: savedEnd,
    });
  });

  it.each(["abort", "staff only"] as const)("J6 %s leaves prices responsive like the no-contract control", async (outcome) => {
    async function run(withContract: boolean) {
      setTable(row, row15);
      mockUpdateClient.mockClear();
      const contract = withContract ? deferContract(namedPeople) : undefined;
      const view = await open({ ...client, primaryEmployee: null, ...contract?.metadata });
      next();
      choose(field("duration"), "15");
      expectPriceForm(15, amounts15);
      if (contract) {
        expectWaiting(provider(0));
        if (outcome === "abort") await contract.fail();
        else await contract.finish();
        await waitFor(() => expect(provider(0)).toBeEnabled());
        expect(provider(0)).toHaveValue(outcome === "abort" ? "" : "15");
      }
      setTable(row, changedRow15);
      view.refresh();
      expectPriceForm(15, revised15);
      next();
      expect(field("endDate")).toHaveValue(endDate15);
      save();
      const patch = await saved();
      view.unmount();
      view.queryClient.clear();
      return patch;
    }
    const control = await run(false);
    expect(control).toEqual({ ...newPeriod, ...revised15 });
    expect(await run(true)).toEqual(outcome === "abort" ? control : { ...control, primaryEmployeeId: 15 });
  });

  it("J6 an address-only publish leaves duration inference identical to the control", async () => {
    const opening = { ...client, address: null, duration: 12, endDate: "2026-11-17" };
    async function run(withContract: boolean) {
      mockUpdateClient.mockClear();
      setTable({ ...row, duration: "12" }, row15);
      const view = await open({ ...opening, ...(withContract && signedContract({ address })) });
      if (withContract) await waitFor(() => expect(field("address")).toHaveValue(address));
      else choose(field("address"), address);
      next();
      expectPriceForm(12, amounts10);
      setTable(row, row15);
      view.refresh();
      expectPriceForm(10, amounts10);
      next();
      expect(field("endDate")).toHaveValue(opening.endDate);
      save();
      const confirmation = await screen.findByRole("dialog", { name: "서비스 기간 확인" });
      expect(mockUpdateClient).not.toHaveBeenCalled();
      fireEvent.click(within(confirmation).getByRole("button", { name: "확인" }));
      const patch = await saved();
      view.unmount();
      view.queryClient.clear();
      return patch;
    }
    const expected = await run(false);
    expect(expected).toEqual({
      address, startDate, endDate: opening.endDate, expectedEndDate: opening.endDate, duration: 10,
      allowBusinessDayMismatch: true,
    });
    expect(await run(true)).toEqual(expected);
  });

  it("J6 a different client follows refetches after the first client's service publish", async () => {
    const second = { ...client, id: 8, name: "다음 고객", ...emptyPrices, duration: 15, endDate: endDate15 };
    async function readAndSaveRefetchedPrices(view: Awaited<ReturnType<typeof open>>) {
      next();
      expectPriceForm(15, amounts15);
      setTable(row, changedRow15);
      view.refresh();
      expectPriceForm(15, revised15);
      next();
      expect(field("endDate")).toHaveValue(endDate15);
      save();
      return saved();
    }
    mockSearchParams.set("clientId", "8");
    try {
      const control = await open(second);
      const expected = await readAndSaveRefetchedPrices(control);
      expect(expected).toEqual({});
      control.unmount();
      control.queryClient.clear();
      mockUpdateClient.mockClear();

      setTable(row, row15);
      mockSearchParams.set("clientId", "7");
      const first = await open({ ...client, ...emptyPrices, ...signedContract({ ...amounts10 }) });
      next();
      await waitFor(() => expectPriceForm(10, amounts10));
      expect(store.getState().pricesManuallyEdited).toBe(true);
      get.mockResolvedValue({ data: second });
      mockSearchParams.set("clientId", "8");
      first.refresh();
      await waitFor(() => expect(field("name")).toHaveValue(second.name));
      expect(await readAndSaveRefetchedPrices(first)).toEqual(expected);
    } finally {
      mockSearchParams.set("clientId", "7");
    }
  });

  it("J6 create with prefillClient follows self-pay table refetches and posts the displayed price", async () => {
    const initial = { duration: 10, fullPrice: "310" };
    const refreshed = { ...initial, fullPrice: "390" };
    const prefill = { name: client.name, phone: client.phone ?? "", birthday: client.birthday ?? "",
      voucherClient: false, duration: 10 };
    mockSearchParams.delete("clientId");
    get.mockResolvedValue({ data: { exists: false } });
    try {
      async function run(withPrefill: boolean) {
        mockCreateClient.mockClear();
        jest.mocked(api.get).mockClear();
        store.getState().reset();
        mockSelfPayPrices = [initial];
        if (withPrefill) useClientDialogStore.getState().setPrefillClient(prefill);
        const view = renderWizard();
        if (!withPrefill) {
          choose(field("name"), prefill.name);
          choose(field("phone"), prefill.phone);
          choose(field("birthday"), prefill.birthday);
        }
        await act(async () => {
          await waitFor(() => expect(api.get).toHaveBeenCalledWith("/clients/check-phone", expect.anything()));
        });
        next();
        if (!withPrefill) choose(field("duration"), "10");
        expect(field("duration")).toHaveValue("10");
        expect(field("fullPrice")).toHaveValue("310");
        mockSelfPayPrices = [refreshed];
        view.refresh();
        expect(field("duration")).toHaveValue("10");
        expect(field("fullPrice")).toHaveValue("390");
        expect(store.getState()).toMatchObject({ ...refreshed, grant: "0", actualPrice: "390" });
        next();
        fireEvent.click(screen.getByRole("button", { name: "등록" }));
        await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(1));
        expect(mockUpdateClient).not.toHaveBeenCalled();
        const post = mockCreateClient.mock.calls[0][0];
        view.unmount();
        view.queryClient.clear();
        return post;
      }
      const control = await run(false);
      expect(control).toMatchObject({ ...refreshed, grant: "0", actualPrice: "390" });
      expect(await run(true)).toEqual(control);
    } finally {
      mockSearchParams.set("clientId", "7");
      useClientDialogStore.getState().reset();
    }
  });
});

describe("contract wait follows the no-contract control", () => {
  type LegacyPatch = Extract<UpdateClientDto, { providers?: never }>;
  const type = "B가2형";
  const price10 = { fullPrice: "100", grant: "75", actualPrice: "25" };
  const price15 = { fullPrice: "150", grant: "110", actualPrice: "40" };
  const emptyPrices = { fullPrice: null, grant: null, actualPrice: null };
  const row10 = mockPrices[type][0];
  const row15 = { ...row10, id: 82, duration: "15", ...price15 };
  const staff = { primaryEmployeeName: "새담당" };
  const signedStaff = { primaryEmployeeId: 15 };
  const addStaff = (patch: LegacyPatch): LegacyPatch => ({ ...patch, ...signedStaff });
  const client = legacy({ dueDate: "2026-10-30", secondaryEmployee: mockEmployees[1] });
  const missingPrimary = { ...client, primaryEmployee: null };
  const period = (endDate: string, duration: number | null = 10, expectedEndDate: string | null = client.endDate) => ({
    startDate: client.startDate, duration, endDate, expectedEndDate,
  });
  const durationEdit = { duration: 15, ...price15, endDate: "2026-11-20", pricesManuallyEdited: false };
  const periodDialog = () => screen.queryByRole("dialog", { name: "서비스 기간 확인" });
  const readForm = () => store.getState();
  const select15 = () => choose(field("duration"), "15");
  const saturday = () => fireEvent.click(screen.getByRole("button", { name: "토요일 서비스" }));
  const waitingStaff = () => provider(0);

  function advanceTo(step: number) {
    while (store.getState().currentStep < step) {
      const previous = store.getState().currentStep;
      next();
      expect(store.getState().currentStep).toBe(previous + 1);
    }
  }

  async function compareWithControl(opening: Client, {
    prefill = {},
    outcome,
    step = 1,
    waitingControl,
    interact,
    during,
    controlValues,
    controlPatch,
    signedValues,
    signedPatch,
    confirmPeriod = () => false,
    afterSettlement,
    openBeforeSigned,
  }: {
    prefill?: Record<string, unknown>;
    outcome: "publish" | "failure" | "no candidate" | "limit";
    step?: number;
    waitingControl: () => HTMLElement;
    interact?: () => void;
    during?: (control: ReturnType<typeof readForm>) => void;
    controlValues?: Partial<ReturnType<typeof readForm>>;
    controlPatch: LegacyPatch;
    signedValues?: Partial<ReturnType<typeof readForm>>;
    signedPatch?: (control: LegacyPatch) => LegacyPatch;
    confirmPeriod?: (withContract: boolean) => boolean;
    afterSettlement?: (withContract: boolean, view: ReturnType<typeof renderWizard>) => void;
    openBeforeSigned?: () => Promise<ReturnType<typeof renderWizard>>;
  }) {
    const run = async (control: ReturnType<typeof readForm> | null) => {
      getContract.mockClear();
      mockUpdateClient.mockClear();
      store.getState().reset();
      const previousClientId = mockSearchParams.get("clientId")!;
      const earlierView = control ? await openBeforeSigned?.() : undefined;
      const contract = control ? deferContract(prefill) : null;
      const client = contract ? { ...opening, ...contract.metadata } : { ...opening, eDocId: null };
      const view = earlierView ?? await open(client);
      try {
        if (earlierView) {
          getContract.mockClear();
          get.mockResolvedValue({ data: client });
          mockSearchParams.set("clientId", String(client.id));
          earlierView.refresh();
          await waitFor(() => expect(field("name")).toHaveValue(client.name));
        }
        advanceTo(step);
        interact?.();
        if (control && contract) {
          expect(getContract).toHaveBeenCalledTimes(1);
          expectWaiting(waitingControl());
          during?.(control);
          if (outcome === "limit") {
            await tick(9800);
            expectWaiting(waitingControl());
            await tick(200);
          } else if (outcome === "failure") await contract.fail();
          else await contract.finish();
          await waitFor(() => expect(waitingControl()).not.toHaveAttribute("aria-busy", "true"));
        } else {
          expect(getContract).not.toHaveBeenCalled();
        }
        afterSettlement?.(contract !== null, view);
        const values = readForm();
        if (values.currentStep === 1) expectDisplayedFullPrice();
        advanceTo(2);
        save();
        if (confirmPeriod(control !== null)) {
          const dialog = await screen.findByRole("dialog", { name: "서비스 기간 확인" });
          expect(mockUpdateClient).not.toHaveBeenCalled();
          fireEvent.click(within(dialog).getByRole("button", { name: "확인" }));
        }
        const patch = await saved();
        expect(periodDialog()).not.toBeInTheDocument();
        return { values, patch };
      } finally {
        view.unmount();
        view.queryClient.clear();
        mockSearchParams.set("clientId", previousClientId);
      }
    };
    const control = await run(null);
    if (controlValues) expect(control.values).toMatchObject(controlValues);
    expect(control.patch).toStrictEqual(controlPatch);
    const signed = await run(control.values);
    expect(signed.values).toEqual({ ...control.values, ...signedValues });
    expect(signed.patch).toStrictEqual(signedPatch?.(control.patch) ?? control.patch);
  }

  beforeEach(() => {
    mockAllPrices = { data: [row10, row15] };
    mockTypePricesByYear = { 2026: { [type]: mockAllPrices } };
  });

  describe("published total visibility", () => {
    const contractPrices = { fullPrice: "400", grant: "300", actualPrice: "100" };
    const savedTotalWithoutDuration = { ...client, ...contractPrices, duration: null };

    it("P1 shows and saves unmatched contract amounts without making the total editable", async () => {
      await compareWithControl({ ...client, ...emptyPrices, duration: null }, {
        outcome: "publish", prefill: contractPrices, waitingControl: () => field("fullPrice"),
        afterSettlement: (withContract) => {
          const amounts = withContract ? contractPrices : { fullPrice: "", grant: "", actualPrice: "" };
          expect(field("fullPrice")).toBeDisabled();
          for (const [id, amount] of Object.entries(amounts)) expect(field(id)).toHaveValue(formatPrice(amount));
        },
        controlValues: { duration: null, fullPrice: "", grant: "", actualPrice: "" },
        controlPatch: {},
        signedValues: { ...contractPrices, pricesManuallyEdited: true },
        signedPatch: () => contractPrices,
      });
    });

    it("P2 keeps a no-contract total hidden without a duration or while the lookup locks editing", async () => {
      const view = await open(savedTotalWithoutDuration);
      next();
      expect(getContract).not.toHaveBeenCalled();
      expect(field("duration")).toHaveValue("");
      expect(readForm().fullPrice).toBe(contractPrices.fullPrice);
      expect(field("fullPrice")).toHaveValue("");
      expect(field("fullPrice")).toBeDisabled();

      choose(field("duration"), "10");
      expectDisplayedFullPrice();
      mockTypePricesByYear[2026][type] = { data: [row10], isLoading: true };
      view.refresh();
      expect(field("duration")).toHaveValue("10");
      expect(readForm().fullPrice).toBe(price10.fullPrice);
      expect(field("fullPrice")).toBeDisabled();
      expect(field("fullPrice")).toHaveValue("");
    });

    it("P4 keeps the unchanged saved total hidden after a dates-only publish", async () => {
      const publishedEnd = "2026-11-13";
      const contract = deferContract({ endDate: publishedEnd });
      await open({ ...savedTotalWithoutDuration, endDate: null, ...contract.metadata });
      next();
      expectWaiting(field("duration"));
      await contract.finish();
      await waitFor(() => expect(field("duration")).not.toHaveAttribute("aria-busy", "true"));
      expect(field("duration")).toHaveValue("");
      expect(readForm().fullPrice).toBe(contractPrices.fullPrice);
      expect(field("fullPrice")).toHaveValue("");
      expect(field("fullPrice")).toBeDisabled();
      advanceTo(2);
      expect(field("endDate")).toHaveValue(publishedEnd);
      save();
      expect(await saved()).toEqual(period(publishedEnd, null, null));
    });
  });

  describe("edits after a service decision", () => {
    const weekdayEnd = "2026-11-13";
    const noSavedEnd = { ...client, endDate: null };
    const dateContract = { endDate: weekdayEnd };
    const backToService = () => {
      expect(field("endDate")).toHaveValue(weekdayEnd);
      fireEvent.click(screen.getByRole("button", { name: "이전" }));
    };
    const expectDuration = (expected: number | null) => {
      expect(readForm().duration).toBe(expected);
      expect(field("duration")).toHaveValue(expected === null ? "" : String(expected));
    };

    it("Q1 recalculates a published end date when Saturday service is turned on", async () => {
      const saturdayEnd = "2026-11-12";
      await compareWithControl(noSavedEnd, {
        outcome: "publish", prefill: dateContract, step: 2, waitingControl: () => field("endDate"),
        afterSettlement: () => {
          backToService();
          saturday();
          advanceTo(2);
          expect(field("endDate")).toHaveValue(saturdayEnd);
        },
        controlValues: { endDate: saturdayEnd, allowSaturdayService: true },
        controlPatch: { ...period(saturdayEnd, 10, null), allowSaturdayService: true },
      });
    });

    it("Q2 infers and saves 10 days when the user edits the published total", async () => {
      await compareWithControl({ ...client, type: null, duration: 12, ...emptyPrices }, {
        outcome: "publish", prefill: { type, ...price10 }, waitingControl: () => field("type"),
        afterSettlement: (withContract) => {
          expectDuration(12);
          if (withContract) {
            expect(field("type")).toHaveValue(type);
            expect(field("fullPrice")).toBeEnabled();
            expectDisplayedFullPrice();
            choose(field("fullPrice"), "1000");
            expect(field("fullPrice")).toHaveValue(formatPrice("1000"));
            choose(field("fullPrice"), price10.fullPrice);
          } else {
            // Without the published type the same total input cannot be edited.
            expect(field("type")).toHaveValue("");
            expect(field("fullPrice")).toBeDisabled();
          }
          expectDuration(withContract ? 10 : 12);
        },
        controlValues: { type: "", duration: 12, fullPrice: "", grant: "", actualPrice: "" },
        controlPatch: {},
        signedValues: { type, duration: 10, ...price10, pricesManuallyEdited: true },
        signedPatch: () => ({ ...period(weekdayEnd), type, ...price10 }),
      });
    });

    it.each([
      { id: "Q3", fieldId: "type", value: "B가1형", lookupYear: 2026, lookupType: "B가1형" },
      { id: "Q4", fieldId: "voucherYear", value: "2027", lookupYear: 2027, lookupType: type },
    ])("$id re-enables duration inference after a $fieldId edit", async ({ fieldId, value, lookupYear, lookupType }) => {
      getYears.mockResolvedValue({ data: [2026, 2027] });
      await compareWithControl(noSavedEnd, {
        outcome: "publish", prefill: dateContract, step: 2, waitingControl: () => field("endDate"),
        afterSettlement: (_withContract, view) => {
          backToService();
          expectDuration(10);
          const lookups = mockTypePricesByYear[lookupYear] ??= {};
          lookups[lookupType] = { data: [], isFetching: true };
          choose(field(fieldId), value);
          expect(field(fieldId)).toHaveValue(value);
          expectDuration(null);
          lookups[lookupType] = { data: [{ ...row10, type: lookupType }] };
          view.refresh();
          expectDuration(10);
        },
        controlValues: { duration: 10, ...price10 },
        controlPatch: { ...period(weekdayEnd, 10, null), ...(fieldId === "type" && { type: lookupType }) },
      });
    });

    it("Q5 changes customer type and infers a duration once voucher type and amounts are picked again", async () => {
      await compareWithControl(noSavedEnd, {
        outcome: "publish", prefill: dateContract, step: 2, waitingControl: () => field("endDate"),
        afterSettlement: (_withContract, view) => {
          backToService();
          expectDuration(10);
          fireEvent.click(screen.getByRole("tab", { name: "자부담 고객" }));
          expect(readForm()).toMatchObject({
            voucherClient: false, type: "", fullPrice: "", grant: "", actualPrice: "", pricesManuallyEdited: false,
          });
          mockSelfPayPrices = [{ duration: 10, fullPrice: price10.fullPrice }];
          view.refresh();
          expectDuration(null);
          expect(field("fullPrice")).toHaveValue("");

          fireEvent.click(screen.getByRole("tab", { name: "바우처 고객" }));
          expect(field("type")).toHaveValue("");
          mockTypePricesByYear[2026][type] = { data: [], isFetching: true };
          choose(field("type"), type);
          choose(field("grant"), price10.grant);
          choose(field("actualPrice"), price10.actualPrice);
          expectDuration(null);
          mockTypePricesByYear[2026][type] = { data: [row10] };
          view.refresh();
          expectDuration(10);
          expect(field("grant")).toHaveValue(formatPrice(price10.grant));
          expect(field("actualPrice")).toHaveValue(formatPrice(price10.actualPrice));
        },
        controlValues: { voucherClient: true, type, duration: 10, fullPrice: "", grant: price10.grant, actualPrice: price10.actualPrice },
        controlPatch: { ...period(weekdayEnd, 10, null), fullPrice: null },
      });
    });

    it("Q6 applies the next client's contract prices after a duration edit in the first client's wait", async () => {
      const nextClientPrices = { fullPrice: "400", grant: "300", actualPrice: "100" };
      await compareWithControl({ ...client, ...emptyPrices }, {
        outcome: "publish", prefill: nextClientPrices, waitingControl: () => field("fullPrice"),
        openBeforeSigned: async () => {
          mockSearchParams.set("clientId", "8");
          getContract.mockImplementationOnce(() => new Promise(() => {}));
          const view = await open({
            ...client, ...emptyPrices, id: 8, name: "다른 고객", eDocId: "other-contract",
          });
          advanceTo(1);
          expectWaiting(field("fullPrice"));
          select15();
          expectDuration(15);
          expect(readForm()).toMatchObject({ fullPrice: "", grant: "", actualPrice: "" });
          return view;
        },
        afterSettlement: (withContract) => {
          expectDuration(10);
          const amounts = withContract ? nextClientPrices : price10;
          for (const [id, amount] of Object.entries(amounts)) expect(field(id)).toHaveValue(formatPrice(amount));
        },
        controlValues: { ...price10, duration: 10, pricesManuallyEdited: false },
        controlPatch: {},
        signedValues: { ...nextClientPrices, pricesManuallyEdited: true },
        signedPatch: () => nextClientPrices,
      });
    });
  });

  it.each([
    ["E1", "publish"],
    ["E2", "failure"],
  ] as const)("%s keeps a duration edit's prices and end date during the staff wait and after %s", async (_id, outcome) => {
    await compareWithControl(missingPrimary, {
      outcome, prefill: staff, waitingControl: waitingStaff, interact: select15,
      during: (control) => {
        expect(readForm()).toEqual(control);
        expect(field("fullPrice")).toHaveValue("150");
        expect(field("grant")).toHaveValue("110");
        expect(field("actualPrice")).toHaveValue("40");
      },
      controlValues: durationEdit, controlPatch: { ...period(durationEdit.endDate, 15), ...price15 },
      ...(outcome === "publish" && { signedValues: signedStaff, signedPatch: addStaff }),
    });
  });

  it("E3 keeps an edit made on the previous step during the staff wait", async () => {
    await compareWithControl(missingPrimary, {
      outcome: "publish", prefill: staff, waitingControl: waitingStaff,
      interact: () => {
        fireEvent.click(screen.getByRole("button", { name: "이전" }));
        choose(field("address"), editedAddress);
        advanceTo(1);
      },
      during: (control) => expect(readForm()).toEqual(control),
      controlValues: addressOnlySave, controlPatch: addressOnlySave,
      signedValues: signedStaff, signedPatch: addStaff,
    });
  });

  it.each(["saved", "waiting"] as const)("E4 publishes the user's chosen duration prices with a %s end date", async (endDateState) => {
    const endDate = endDateState === "saved" ? client.endDate : null;
    await compareWithControl({ ...client, ...emptyPrices, endDate }, {
      outcome: "publish", prefill: { ...price10, endDate: client.endDate },
      waitingControl: () => field("fullPrice"), interact: select15,
      during: (control) => expect(readForm()).toEqual({
        ...control, fullPrice: "", grant: "", actualPrice: "", endDate: endDate ? control.endDate : "",
      }),
      controlValues: durationEdit, controlPatch: { ...period(durationEdit.endDate, 15, endDate), ...price15 },
    });
  });

  it("E5 a manual price edit does not drop the other contract prices", async () => {
    await compareWithControl({ ...client, grant: null, actualPrice: null }, {
      outcome: "publish", prefill: price10, waitingControl: () => field("grant"),
      interact: () => choose(field("fullPrice"), "125"),
      during: (control) => expect(readForm()).toEqual(control),
      controlValues: { fullPrice: "125", pricesManuallyEdited: true }, controlPatch: { fullPrice: "125" },
      signedValues: { grant: "75", actualPrice: "25" },
      signedPatch: (patch) => ({ ...patch, grant: "75", actualPrice: "25" }),
    });
  });

  it("F1 recalculates Saturday service's end date before the staff publish", async () => {
    await compareWithControl(missingPrimary, {
      outcome: "publish", prefill: staff, waitingControl: waitingStaff, interact: saturday,
      during: (control) => expect(readForm()).toEqual(control),
      controlValues: { endDate: "2026-11-12", allowSaturdayService: true },
      controlPatch: { ...period("2026-11-12"), allowSaturdayService: true },
      signedValues: signedStaff, signedPatch: addStaff,
    });
  });

  it.each(["publish", "failure"] as const)("F2 holds the waiting end date until %s, then writes the Saturday calculation", async (outcome) => {
    await compareWithControl({ ...client, endDate: null }, {
      outcome, prefill: { endDate: "2026-11-13" }, waitingControl: () => field("endDate"),
      interact: () => { saturday(); advanceTo(2); },
      during: (control) => {
        expect(field("endDate")).toHaveValue("");
        expect(readForm()).toEqual({ ...control, endDate: "" });
      },
      controlValues: { endDate: "2026-11-12", allowSaturdayService: true },
      controlPatch: { ...period("2026-11-12", 10, null), allowSaturdayService: true },
    });
  });

  describe.each(["failure", "no candidate"] as const)("contract abort by %s", (outcome) => {
    it("G1 releases the opening table prices", async () => {
      await compareWithControl({ ...client, ...emptyPrices }, {
        outcome, waitingControl: () => field("fullPrice"),
        during: (control) => expect(readForm()).toEqual({ ...control, fullPrice: "", grant: "", actualPrice: "" }),
        controlValues: price10, controlPatch: {},
      });
    });

    it("G2 releases the opening end date calculation", async () => {
      await compareWithControl({ ...client, endDate: null }, {
        outcome, step: 2, waitingControl: () => field("endDate"),
        during: (control) => expect(readForm()).toEqual({ ...control, endDate: "" }),
        controlValues: { endDate: "2026-11-13" }, controlPatch: period("2026-11-13", 10, null),
      });
    });

    it("G3 releases the opening duration inference", async () => {
      await compareWithControl({ ...client, duration: null }, {
        outcome, waitingControl: () => field("duration"),
        during: (control) => expect(readForm()).toEqual({ ...control, duration: null }),
        controlValues: { duration: 10 }, controlPatch: period("2026-11-13"),
      });
    });
  });

  it("G4 releases the opening table prices at the 10 second limit", async () => {
    jest.useFakeTimers();
    await compareWithControl({ ...client, ...emptyPrices }, {
      outcome: "limit", prefill: price15, waitingControl: () => field("fullPrice"),
      during: (control) => expect(readForm()).toEqual({ ...control, fullPrice: "", grant: "", actualPrice: "" }),
      controlValues: price10, controlPatch: {},
    });
  });

  it("G5 after the year move an abort infers 15 and asks for confirmation, but a publish keeps 10 (B1)", async () => {
    jest.useFakeTimers({ now: new Date("2026-12-06T12:00:00Z") });
    getYears.mockResolvedValue({ data: [2026, 2027] });
    mockTypePricesByYear[2027] = { [type]: { data: [{ ...row10, duration: "15" }] } };
    const yearMove = { ...client, startDate: "2026-12-28", endDate: null };
    const dates = { startDate: yearMove.startDate, endDate: "2027-01-11" };
    const patch = { ...dates, duration: 15, expectedEndDate: null };
    for (const outcome of ["failure", "publish"] as const) {
      await compareWithControl(yearMove, {
        outcome, prefill: { endDate: dates.endDate }, step: 2, waitingControl: () => field("endDate"),
        during: () => expect(readForm()).toMatchObject({ endDate: "", duration: 10 }),
        controlValues: { ...dates, duration: 15 }, controlPatch: { ...patch, allowBusinessDayMismatch: true },
        confirmPeriod: (signed) => !signed || outcome === "failure",
        ...(outcome === "publish" && {
          signedValues: { duration: 10 },
          signedPatch: () => ({ ...patch, duration: 10 }),
        }),
      });
    }
  });

  it("G6 infers a duration outside the waiting set from the saved prices during the wait", async () => {
    mockTypePricesByYear[2026][type] = { data: [{ ...row10, duration: "15" }] };
    await compareWithControl({ ...missingPrimary, endDate: "2026-11-20" }, {
      outcome: "failure", prefill: staff, waitingControl: waitingStaff,
      during: (control) => {
        expect(readForm()).toEqual(control);
        expect(field("duration")).toHaveValue("15");
      },
      controlValues: { duration: 15 }, controlPatch: period("2026-11-20", 15, "2026-11-20"),
    });
  });

  describe("kept derivations", () => {
    const crossYear = { startDate: "2026-12-14", endDate: "2026-12-28" };
    const crossedEnd = "2027-01-05";
    const nextYearPrices = { fullPrice: "160", grant: "120", actualPrice: "40" };
    const price20 = { fullPrice: "200", grant: "140", actualPrice: "60" };
    const waitingPrices = { fullPrice: "", grant: "", actualPrice: "" };
    const prefill = { ...price10, endDate: client.endDate };

    const expectVisiblePrices = (prices: typeof price15) => () => {
      for (const [key, price] of Object.entries(prices)) expect(field(key)).toHaveValue(price);
    };
    const useYearTables = (withRow: boolean) => {
      const nextYear = { data: withRow ? [{ ...row15, ...nextYearPrices }] : [row10] };
      getYears.mockResolvedValue({ data: [2026, 2027] });
      mockTypePricesByYear[2027] = { [type]: nextYear };
      mockAllPricesByYear = { 2026: mockAllPrices, 2027: nextYear };
    };

    beforeEach(() => {
      jest.useFakeTimers({ now: new Date("2026-12-06T12:00:00Z") });
    });

    it.each([["M1", "publish"], ["M2", "failure"]] as const)(
      "%s keeps the picked prices when the new end year has no row on %s",
      async (_id, outcome) => {
        useYearTables(false);
        await compareWithControl({ ...client, ...crossYear, ...emptyPrices }, {
          outcome, prefill, waitingControl: () => field("fullPrice"), interact: select15,
          during: (control) => expect(readForm()).toEqual({ ...control, ...waitingPrices }),
          afterSettlement: expectVisiblePrices(price15),
          controlValues: { ...price15, duration: 15, endDate: crossedEnd },
          controlPatch: { ...price15, ...period(crossedEnd, 15, crossYear.endDate), startDate: crossYear.startDate },
        });
      },
    );

    it.each(["publish", "failure"] as const)("M3 keeps the companions after a manual total edit on %s", async (outcome) => {
      const edited = { ...price15, fullPrice: "160" };
      await compareWithControl({ ...client, grant: null, actualPrice: null }, {
        outcome, prefill, waitingControl: () => field("grant"),
        interact: () => {
          select15();
          expect(field("fullPrice")).toHaveValue("150");
          choose(field("fullPrice"), "160");
        },
        during: (control) => expect(readForm()).toEqual({ ...control, grant: "", actualPrice: "" }),
        afterSettlement: expectVisiblePrices(edited),
        controlValues: { ...edited, duration: 15, pricesManuallyEdited: true },
        controlPatch: { ...period(durationEdit.endDate, 15), ...edited },
      });
    });

    it.each(["publish", "failure"] as const)("M4 keeps the second duration's prices on %s", async (outcome) => {
      mockAllPrices.data.push({ ...row15, id: 83, duration: "20", ...price20 });
      const endDate = "2026-11-27";
      await compareWithControl({ ...client, ...emptyPrices }, {
        outcome, prefill, waitingControl: () => field("fullPrice"),
        interact: () => { select15(); choose(field("duration"), "20"); },
        during: (control) => expect(readForm()).toEqual({ ...control, ...waitingPrices }),
        afterSettlement: expectVisiblePrices(price20),
        controlValues: { ...price20, duration: 20, endDate },
        controlPatch: { ...period(endDate, 20), ...price20 },
      });
    });

    it.each(["publish", "failure"] as const)("M5 keeps the end date calculated from a start edit on %s", async (outcome) => {
      const dates = { startDate: "2026-11-03", endDate: "2026-11-16" };
      await compareWithControl({ ...client, endDate: null }, {
        outcome, prefill, step: 2, waitingControl: () => field("endDate"),
        interact: () => choose(field("startDate"), dates.startDate),
        during: (control) => expect(readForm()).toEqual({ ...control, endDate: "" }),
        afterSettlement: () => expect(field("endDate")).toHaveValue(dates.endDate),
        controlValues: dates, controlPatch: { ...dates, duration: 10, expectedEndDate: null },
      });
    });

    it.each([
      ["M6-i", "publish", true],
      ["M6-i", "failure", true],
      ["M6-ii", "publish", false],
      ["M6-ii", "failure", false],
    ] as const)("%s settles kept prices and end date against the final year on %s", async (_id, outcome, withRow) => {
      useYearTables(withRow);
      const prices = withRow ? nextYearPrices : price15;
      await compareWithControl({ ...client, ...emptyPrices, startDate: crossYear.startDate, endDate: null }, {
        outcome, prefill, waitingControl: () => field("fullPrice"), interact: select15,
        during: (control) => {
          expect(field("voucherYear")).toHaveValue("2026");
          expect(readForm()).toEqual({ ...control, ...waitingPrices, endDate: "" });
        },
        afterSettlement: expectVisiblePrices(prices),
        controlValues: { ...prices, duration: 15, endDate: crossedEnd },
        controlPatch: { ...prices, ...period(crossedEnd, 15, null), startDate: crossYear.startDate },
      });
    });

    it("M6b abort applies the year step even after the total is manually edited", async () => {
      useYearTables(true);
      const prices = { ...nextYearPrices, fullPrice: "175" };
      await compareWithControl({ ...client, grant: null, actualPrice: null, startDate: crossYear.startDate, endDate: null }, {
        outcome: "failure", prefill, waitingControl: () => field("grant"),
        interact: () => { select15(); choose(field("fullPrice"), prices.fullPrice); },
        during: (control) => expect(readForm()).toEqual({ ...control, grant: "", actualPrice: "", endDate: "" }),
        afterSettlement: expectVisiblePrices(prices),
        controlValues: { ...prices, duration: 15, endDate: crossedEnd, pricesManuallyEdited: true },
        controlPatch: { ...prices, ...period(crossedEnd, 15, null), startDate: crossYear.startDate },
      });
    });

    it("M7 a type change handler clears the kept prices without unlocking the type control", async () => {
      await compareWithControl({ ...client, ...emptyPrices }, {
        outcome: "publish", prefill, waitingControl: () => field("fullPrice"),
        interact: () => {
          select15();
          // Exercise the handler with a synthetic event. The native control remains locked during W.
          if (field("fullPrice").getAttribute("aria-busy") === "true") expect(field("type")).toBeDisabled();
          choose(field("type"), "B가1형");
          expect(readForm()).toMatchObject({ type: "B가1형", duration: null });
        },
        controlValues: { type: "B가1형", duration: null, ...waitingPrices, endDate: durationEdit.endDate },
        controlPatch: { ...period(durationEdit.endDate), type: "B가1형", duration: null },
      });
    });

    it("M8 switching clients discards the first client's kept prices before the second aborts", async () => {
      await compareWithControl({ ...client, ...emptyPrices, duration: null }, {
        outcome: "failure", prefill, waitingControl: () => field("fullPrice"),
        openBeforeSigned: async () => {
          mockSearchParams.set("clientId", "8");
          getContract.mockImplementationOnce(() => new Promise(() => {}));
          const view = await open({ ...client, ...emptyPrices, id: 8, name: "다른 고객", eDocId: "other-contract" });
          advanceTo(1);
          select15();
          expectWaiting(field("fullPrice"));
          expect(readForm()).toMatchObject({ ...waitingPrices, duration: 15, endDate: durationEdit.endDate });
          return view;
        },
        controlValues: { ...waitingPrices, duration: null },
        controlPatch: {},
      });
    });

    it("M9 derives the end date when the user's duration wins but the start comes from the contract", async () => {
      const dates = { startDate: "2026-11-02", endDate: durationEdit.endDate };
      await compareWithControl({ ...client, startDate: null, endDate: null }, {
        outcome: "publish", prefill: { ...dates, endDate: client.endDate }, waitingControl: () => field("startDate"),
        interact: () => { select15(); advanceTo(2); },
        during: (control) => expect(readForm()).toEqual(control),
        controlValues: { ...price15, startDate: "", endDate: "", duration: 15 },
        controlPatch: { ...price15, startDate: null, endDate: null, duration: 15, expectedEndDate: null },
        signedValues: dates,
        signedPatch: (patch) => ({ ...patch, ...dates }),
      });
    });
  });
});

describe("contract staff prefill state matrix", () => {
  // Last two columns are the expected displayed and submitted employee IDs
  // with pending and resolved years, respectively (slot order).
  const table = [
    ["none",        "B가1형", "pending",  [], []],
    ["none",        "B가1형", "empty",    [], [15, 13]],
    ["none",        "B가1형", "admitting", [], [15, 13]],
    ["none",        "B가2형", "pending",  [], []],
    ["none",        "B가2형", "empty",    [], [15, 13]],
    ["none",        "B가2형", "admitting", [], [15, 13]],
    ["unconfirmed", "B가1형", "pending",  [], []],
    ["unconfirmed", "B가1형", "empty",    [], [15, 13]],
    ["unconfirmed", "B가1형", "admitting", [], [15]],
    ["unconfirmed", "B가2형", "pending",  [], []],
    ["unconfirmed", "B가2형", "empty",    [], [15, 13]],
    ["unconfirmed", "B가2형", "admitting", [], [15, 13]],
    ["confirmed",   "B가1형", "pending",  [], []],
    ["confirmed",   "B가1형", "empty",    [], []],
    ["confirmed",   "B가1형", "admitting", [], [15]],
    ["confirmed",   "B가2형", "pending",  [], []],
    ["confirmed",   "B가2형", "empty",    [], []],
    ["confirmed",   "B가2형", "admitting", [], [15, 13]],
  ] as const;
  const rows = table.flatMap(([projection, type, price, pending, resolved]) => [
    { projection, type, price, years: "pending", expected: pending },
    { projection, type, price, years: "resolved", expected: resolved },
  ] as const);

  function refusalMessages() {
    const describedErrors = [...document.querySelectorAll('[aria-invalid="true"][aria-describedby]')]
      .flatMap((control) => (control.getAttribute("aria-describedby") ?? "").split(/\s+/))
      .map((id) => document.getElementById(id)?.textContent?.trim());
    const alerts = screen.queryAllByRole("alert").map((alert) => alert.textContent?.trim());
    return [...new Set([...describedErrors, ...alerts].filter(Boolean))];
  }

  async function addressEdit({ projection, type, price, years }: (typeof rows)[number], withStaff: boolean) {
    mockUpdateClient.mockClear();
    mockUseVoucherPriceQuery = true;
    mockUseRealProviderPicker = true;
    const common = {
      ...noProviders, ...signedContract(withStaff ? namedPeople : {}),
      type, dueDate: "2026-10-30",
    };
    const client = projection === "none" ? legacy({ ...common, providers: undefined, babyAssignments: undefined })
      : projection === "unconfirmed" ? unconfirmed(common) : confirmed(common);
    const queryClient = newWizardQueryClient();
    const priceKey = voucherQueryKeys.voucherPriceInfos(type, 2026);
    const finishYears = years === "pending" ? deferVoucherYears() : undefined;
    if (!finishYears) queryClient.setQueryData(voucherQueryKeys.voucherYears, mockYears);

    // A pending catalog has visible provisional admission. Its eventual
    // settled response is empty, which must not be replaced by the first data.
    const initialPrices = price === "empty" ? [] : mockPrices[type];
    mockAllPrices = { data: initialPrices, isFetching: price === "pending" };
    queryClient.setQueryData(priceKey, initialPrices);
    const pendingPrices = price === "pending" ? deferred<VoucherPriceInfo[]>() : undefined;
    const priceFetch = pendingPrices
      ? queryClient.fetchQuery({ queryKey: priceKey, queryFn: () => pendingPrices.promise, staleTime: 0 })
      : undefined;

    const { unmount, refresh } = await open(client, queryClient);
    try {
      const pending = Boolean(finishYears || pendingPrices);
      // An address-only control with no staff candidates can leave immediately.
      choose(field("address"), editedAddress);
      next();
      expect(field("type")).toBeVisible();
      if (withStaff && pending) {
        expectWaiting(waitingAction());
        fireEvent.click(waitingAction());
        expect(mockUpdateClient).not.toHaveBeenCalled();
        expect(screen.queryByRole("button", { name: "저장" })).not.toBeInTheDocument();
        await tick(9500);
        expectWaiting(waitingAction());
        await tick(500);
        await waitFor(() => expect(primaryButton()).toBeEnabled(), { timeout: 300 });
        await tick(2000);
        await act(async () => {
          finishYears?.([2026]);
          pendingPrices?.resolve([]);
        });
        if (pendingPrices) mockAllPrices = { data: [], isFetching: false };
        refresh();
        await tick(20);
      } else {
        await waitFor(() => expect(primaryButton()).toBeEnabled());
      }
      const shown = ["주 제공인력", "보조 제공인력 1"].flatMap((label, slot) => {
        const input = screen.getByLabelText<HTMLInputElement>(label);
        const employee = mockEmployees.find(({ name }) => name === input.value);
        if (!input.matches(":enabled")) expect(input).toHaveValue("");
        return employee && input.matches(":enabled") ? [{ slot, employeeId: employee.id }] : [];
      });
      next();
      await act(async () => { save(); });
      const body: UpdateClientDto | undefined = dto();
      const submitted = body?.providers ?? [body?.primaryEmployeeId, body?.secondaryEmployeeId].flatMap((employeeId, slot) =>
        employeeId == null ? [] : [{ slot, employeeId }],
      );
      return { body, patches: mockUpdateClient.mock.calls.length, refusals: refusalMessages(), shown, submitted };
    } finally {
      unmount();
      pendingPrices?.resolve([]);
      await priceFetch;
      queryClient.clear();
    }
  }

  it.each(rows)("$projection / $type / price $price / years $years", async (row) => {
    jest.useFakeTimers();
    const control = await addressEdit(row, false);
    const prefilled = await addressEdit(row, true);

    // I1: a staff-bearing contract does not introduce a refusal.
    expect(control.body).toEqual(addressOnlySave);
    expect(control.patches).toBe(1);
    expect(prefilled.patches).toBe(control.patches);
    expect(prefilled.refusals).toEqual(control.refusals);
    expect(prefilled.body?.address).toBe(editedAddress);

    // I2: both slots are compared, whether the PATCH uses allocation or legacy fields.
    expect(prefilled.submitted).toEqual(prefilled.shown);

    // I3: the displayed team matches the settled expectation, or remains
    // empty after a pending row's deadline (even after its late lookups settle).
    expect(prefilled.shown.map(({ employeeId }) => employeeId)).toEqual(row.expected);
  });
});

it("prefills and saves a legacy contract secondary after voucher lookups settle", async () => {
  mockUseRealProviderPicker = true;
  const finishVoucherYears = deferVoucherYears();
  const { queryClient } = await open(legacy({
    ...signedContract({ secondaryEmployeeName: "이보조" }),
    type: "B가1형",
  }));
  go(1);
  expectWaiting(provider(1));
  await act(async () => finishVoucherYears([2026]));
  await waitFor(() => expect(provider(1)).toHaveValue("이보조"));
  expect(queryClient.getQueryState(voucherQueryKeys.voucherYears)?.status).toBe("success");
  go(2);
  save();
  expect(await saved()).toEqual({ secondaryEmployeeId: 13 });
});

it("does not save a hidden contract secondary after voucher years reveal a one-provider type", async () => {
  mockMissingCatalogYear = 2026;
  const finishVoucherYears = deferVoucherYears();
  const { queryClient } = await openWithContractSecondary("B가1형");
  expect(queryClient.getQueryState(voucherQueryKeys.voucherYears)?.status).toBe("pending");
  const secondaryWhileYearsPending = store.getState().secondaryEmployeeId;
  go(1);
  expectWaiting(provider(1));

  finishVoucherYears([2025]);
  await waitFor(() => expect(screen.getByLabelText("보조 제공인력 1")).not.toHaveAttribute("aria-busy"));
  expect(screen.getByLabelText("보조 제공인력 1")).toBeDisabled();
  expect(screen.getByLabelText("보조 제공인력 1")).toHaveValue("");

  go(2);
  save();
  // Check the PATCH first so a regression exposes the hidden write even if it also filled the picker early.
  expect(await saved()).not.toHaveProperty("secondaryEmployeeId");
  expect(secondaryWhileYearsPending).toBeNull();
  expect(store.getState().secondaryEmployeeId).toBeNull();
});

it("does not revive a refused contract secondary after switching to a two-provider type", async () => {
  await openWithContractSecondary("B가1형");
  go(1);
  await waitFor(() => expect(field("type")).toBeEnabled());
  expect(screen.getByLabelText("보조 제공인력 1")).toBeDisabled();

  choose(screen.getByRole("combobox", { name: "바우처 유형" }), "B가2형");
  expect(provider(1)).toHaveDisplayValue("미배정");
});

it.each(["B가2형", "B가1형"])("leaves the active secondary empty for projected %s when voucher years fail", async (type) => {
  mockMissingCatalogYear = 2026;
  getYears.mockRejectedValueOnce(new Error("Voucher years request failed"));
  const { queryClient } = await openWithContractSecondary(type);
  await waitFor(() => expect(queryClient.getQueryState(voucherQueryKeys.voucherYears)?.status).toBe("error"));
  go(1);
  await waitFor(() => expect(provider(1)).toBeEnabled());
  expect(provider(1)).toHaveDisplayValue("미배정");
  expect(store.getState().secondaryEmployeeId).toBeNull();
  go(2);
  save();
  expect(await saved()).toEqual({});
});

it("keeps a projected one-provider secondary empty and locked after the contract's type is applied", async () => {
  mockUseRealProviderPicker = true;
  await open(unconfirmed({
    ...signedContract({ type: "B가1형", secondaryEmployeeName: "이보조" }),
    type: null,
    providers: [providers[0]],
  }));
  go(1);
  await waitFor(() => expect(screen.getByRole("combobox", { name: "바우처 유형" })).toHaveValue("B가1형"));
  expect(screen.getByLabelText("보조 제공인력 1")).toBeDisabled();
  expect(screen.getByLabelText("보조 제공인력 1")).toHaveValue("");
  expect(store.getState().secondaryEmployeeId).toBeNull();
  go(2);
  save();
  expect(await saved()).toEqual({ type: "B가1형" });
});

it("discards a late contract and gives a switched client its own full deadline", async () => {
  jest.useFakeTimers();
  mockUseRealProviderPicker = true;
  const first = deferContract(namedPeople);
  const view = await open(legacy({ ...first.metadata, primaryEmployee: null }));
  go(1);
  expectWaiting(provider(0));
  await tick(6000);

  const second = deferred<Awaited<ReturnType<typeof getContract>>>();
  const nextClient = legacy({ id: 8, name: "다음 고객", eDocId: "next-contract", primaryEmployee: null });
  getContract.mockImplementationOnce(() => second.promise);
  get.mockResolvedValue({ data: nextClient });
  mockSearchParams.set("clientId", "8");
  try {
    view.refresh();
    await waitFor(() => expect(field("name")).toHaveValue(nextClient.name));
    go(1);
    await tick(5000);
    await first.finish();
    expectWaiting(provider(0));
    expect(provider(0)).toHaveValue("");
    await tick(5100);
    expect(provider(0)).toBeEnabled();
    expect(provider(0)).toHaveValue("");
  } finally {
    mockSearchParams.set("clientId", "7");
  }
});

it.each([
  { state: "projected out-of-pocket", voucherClient: false, projection: true, prefillsSecondary: true },
  { state: "projected voucher", voucherClient: true, projection: true, prefillsSecondary: true },
  { state: "legacy voucher", voucherClient: true, projection: false, prefillsSecondary: true },
])("keeps both pickers available with no type for a $state client", async ({ voucherClient, projection, prefillsSecondary }) => {
  mockTypeDisabledPending = true;
  const contract = signedContract(namedPeople);
  const common = { ...contract, voucherClient, type: null };
  await open(projection ? unconfirmed({ ...common, providers: [] }) : legacy({ ...common, primaryEmployee: null }));
  go(1);
  await waitFor(() => expect(provider(0)).toHaveDisplayValue("새담당"));
  expect(provider(1)).toBeEnabled();
  expect(provider(1)).toHaveDisplayValue(prefillsSecondary ? "이보조" : "미배정");
  go(2);
  save();
  expect(await saved()).toEqual(prefillsSecondary ? { primaryEmployeeId: 15, secondaryEmployeeId: 13 } : { primaryEmployeeId: 15 });
});

it("does not prefill a primary who already occupies the projected secondary slot", async () => {
  await open(unconfirmed({
    ...signedContract({ primaryEmployeeName: "김보조" }),
    providers: [providers[1]],
  }));
  await waitFor(() => expect(mockBuildClientEditPrefill).toHaveBeenCalledTimes(1));
  go(1);
  expect(provider(1)).toHaveDisplayValue("김보조");
  expect(provider(0)).toHaveDisplayValue("미배정");
  go(2);
  save();
  expect(await saved()).toEqual({});
});

it("waits for employees before prefilling an empty projected staff slot", async () => {
  mockEmployeesLoading = true;
  const client = unconfirmed({
    ...signedContract({ primaryEmployeeName: "새담당", address: "계약서 주소" }),
    address: null,
    providers: [],
  });
  const { queryClient, rerender } = await open(client);
  await waitFor(() => expect(queryClient.getQueryData(["eformsign-docs", "document", client.eDocId])).toEqual({}));
  expect(field("address")).toHaveValue("");
  mockEmployeesLoading = false;
  rerender(<QueryClientProvider client={queryClient}><NewClientPage /></QueryClientProvider>);
  await waitFor(() => expect(field("address")).toHaveValue("계약서 주소"));
  go(1);
  expect(provider(0)).toHaveDisplayValue("새담당");
  go(2);
  save();
  expect(await saved()).toEqual({ address: "계약서 주소", primaryEmployeeId: 15 });
});

it("blocks the first multi-baby allocation on a booked active client and sends nothing", async () => {
  await open(unconfirmed({ serviceStatus: "active", bookingConfirmedAt: "2026-10-01" }));
  go(1);
  choose(fetalType(), "TWINS");
  go(2);
  save();
  expect(await screen.findByText("이미 서비스 중인 고객의 아기별 기록지 배정은 PC 화면에서 해 주세요.")).toBeVisible();
  expect(mockUpdateClient).not.toHaveBeenCalled();
});

it.each([
  ["one baby", unconfirmed({ serviceStatus: "active", bookingConfirmedAt: "2026-10-01" }), "SEVERE_SINGLETON", 1],
  ["a client not yet in service", unconfirmed(), "TWINS", 2],
  ["a client already confirmed", confirmed({ serviceStatus: "active", bookingConfirmedAt: "2026-10-01" }), "TWINS", 2],
] as const)("allows the allocation for %s", async (_label, client, fetal, count) => {
  await open(client);
  go(1);
  choose(fetalType(), fetal);
  choose(provider(1), "15");
  go(2);
  save();
  expect(await saved()).toMatchObject({ fetalType: fetal, babyCount: count, expectedAllocationVersion: "opening-version" });
});

async function expectSizeRefusal(patchCount: number) {
  await waitFor(() => {
    expect(mockUpdateClient).toHaveBeenCalledTimes(patchCount);
    expect(screen.getByRole("spinbutton", { name: "실제 아기 수" })).toHaveAccessibleDescription(sizeRefusalMessage);
  });
  expect(screen.getByText(sizeRefusalMessage)).toBeVisible();
}

it("refuses an oversized D allocation edit and focuses the baby count", async () => {
  allocationBodySizeCheck.mockReturnValueOnce(true);
  await open(quadruplets());
  go(1);
  choose(provider(1), "15");
  go(2);
  save();

  await expectSizeRefusal(0);
  expect(screen.getByRole("heading", { name: "서비스 설정" })).toBeVisible();
  await waitFor(() => expect(screen.getByRole("spinbutton", { name: "실제 아기 수" })).toHaveFocus());
  expect(allocationBodySizeCheck).toHaveBeenCalledWith(expect.objectContaining({
    babyCount: 5,
    providers: expect.arrayContaining([{ slot: 1, employeeId: 15 }]),
  }));
});

it("refuses an oversized D allocation edit after confirming a baby reduction", async () => {
  allocationBodySizeCheck.mockReturnValueOnce(true);
  await open(quadruplets());
  go(1);
  choose(screen.getByRole("spinbutton", { name: "실제 아기 수" }), "4");
  go(2);
  save();
  const dialog = await screen.findByRole("dialog", { name: "아기 수 변경 확인" });
  expect(allocationBodySizeCheck).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("button", { name: "확인" }));

  await expectSizeRefusal(0);
  expect(screen.queryByRole("dialog", { name: "아기 수 변경 확인" })).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("spinbutton", { name: "실제 아기 수" })).toHaveFocus());
  expect(allocationBodySizeCheck).toHaveBeenCalledWith(expect.objectContaining({ babyCount: 4 }));
});

it("asks before reducing saved babies and sends nothing on cancel", async () => {
  await open(quadruplets());
  go(1);
  choose(screen.getByRole("spinbutton", { name: "실제 아기 수" }), "4");
  go(2);
  save();
  expect(await screen.findByRole("dialog", { name: "아기 수 변경 확인" })).toBeVisible();
  expect(within(retirement()).getByRole("list")).toHaveTextContent("다섯째 기록지 · 이보조");
  expect(within(retirement()).getAllByRole("listitem")).toHaveLength(1);
  fireEvent.click(within(retirement()).getByRole("button", { name: "취소" }));
  expect(screen.queryByRole("dialog", { name: "아기 수 변경 확인" })).not.toBeInTheDocument();
  expect(mockUpdateClient).not.toHaveBeenCalled();
  save();
  expect(retirement()).toBeVisible();
});

it("shows a 409 on /babyCount during a reduction on 실제 아기 수", async () => {
  rejectAllocation("/babyCount");
  await open(quadruplets());
  go(1);
  choose(screen.getByRole("spinbutton", { name: "실제 아기 수" }), "4");
  go(2);
  save();
  fireEvent.click(within(await screen.findByRole("dialog", { name: "아기 수 변경 확인" })).getByRole("button", { name: "확인" }));
  expect(await saved()).toMatchObject({ babyCount: 4 });
  const count = await screen.findByRole("spinbutton", { name: "실제 아기 수" });
  expect(count).toHaveAccessibleDescription("허용되지 않는 값이에요.");
  choose(count, "5");
  expect(count).not.toHaveAttribute("aria-invalid", "true");
});

it("returns to 주 제공인력 when the server refuses to save an empty booked team", async () => {
  const formDetail = "배정을 만들려면 주 제공인력이 필요해요.";
  const data = {
    ...createProblemDetails({ code: "VALIDATION_FAILED", requestId: "req-required-team", outcome: "NOT_APPLIED" }),
    // Keep the server's wording in the fixture before the client normalizes it.
    errors: [{ pointer: "/providers", code: "REQUIRED", detail: "배정을 만들려면 주 담당 인력이 필요해요.", location: "body" }],
  };
  mockUpdateClient.mockRejectedValueOnce({ response: { status: 400, data } });
  await open(confirmed({
    type: "A가1형",
    fetalType: "SINGLETON",
    babyCount: 1,
    babies: [twins[0]],
    historicalMaxOrdinal: 1,
    babyAssignments: [{ ...twins[0], providerSlot: 0 }],
    providers: [providers[0]],
    secondaryEmployee: null,
    serviceStatus: "active",
    bookingConfirmedAt: "2026-10-01",
  }));
  go(1);
  choose(provider(0), "");
  fireEvent.click(screen.getByRole("button", { name: "다음" }));
  expect(screen.getByRole("heading", { name: "계약 정보" })).toBeVisible();
  save();
  expect(await saved()).toMatchObject({ providers: [] });

  expect(await screen.findByRole("heading", { name: "서비스 설정" })).toBeVisible();
  expect(provider(0)).toHaveAccessibleDescription(formDetail);
  fireEvent.click(screen.getByRole("link", { name: `주 제공인력: ${formDetail}` }));
  expect(provider(0)).toHaveFocus();
});

it("shows the stale message and refetches the client on a 409 for expectedAllocationVersion", async () => {
  rejectAllocation("/expectedAllocationVersion");
  const { queryClient } = await open(confirmed());
  get.mockResolvedValue({ data: confirmed({ allocationVersion: "later-version", name: "다시 가져온 고객" }) });
  go(1);
  choose(provider(1), "15");
  go(2);
  save();
  expect(await screen.findByText(staleMessage)).toBeVisible();
  expect(screen.queryByText(/허용되지 않는 값이에요/)).not.toBeInTheDocument();
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(queryClient.getQueryData<Client>(key)?.allocationVersion).toBe("later-version"));

  go(2);
  expect(saveButton()).toBeDisabled();
  save();
  expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  expect(store.getState().name).toBe("테스트 고객");
});

async function openStartDateRetryForAllocation(client = confirmed()) {
  mockUpdateClient.mockRejectedValueOnce({
    response: {
      status: 409,
      data: {
        ...createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: "req-allocation-lock" }),
        startDateLock: { serviceStarted: true, recordedSessionCount: 0 },
      },
    },
  });
  await open(client);
  go(1);
  choose(provider(1), "15");
  go(2);
  choose(field("startDate"), "2026-11-03");
  choose(field("endDate"), "2026-11-16");
  save();
  return screen.findByRole("dialog", { name: "서비스 시작 후 변경" });
}

it("retries a start-date lock with the providers body intact", async () => {
  const modal = await openStartDateRetryForAllocation();
  expect(dto()).toMatchObject({
    providers: [{ slot: 0, employeeId: 11 }, { slot: 1, employeeId: 15 }],
    expectedAllocationVersion: "opening-version",
    expectedEndDate: "2026-11-13",
    startDate: "2026-11-03",
  });
  fireEvent.click(within(modal).getByRole("button", { name: "진행" }));
  await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(2));
  expect(mockUpdateClient.mock.calls[1][0]).toEqual({ id: 7, dto: { ...dto(), startDateChangeMode: "CONFIRM_STARTED" } });
});

it("refuses an oversized start-date retry and closes the confirmation", async () => {
  allocationBodySizeCheck.mockReturnValueOnce(false).mockReturnValueOnce(true);
  const dialog = await openStartDateRetryForAllocation(quadruplets());
  expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  expect(allocationBodySizeCheck).toHaveBeenCalledTimes(1);
  expect(allocationBodySizeCheck).toHaveBeenNthCalledWith(1, dto());
  fireEvent.click(within(dialog).getByRole("button", { name: "진행" }));

  await expectSizeRefusal(1);
  expect(screen.queryByRole("dialog", { name: "서비스 시작 후 변경" })).not.toBeInTheDocument();
  expect(allocationBodySizeCheck).toHaveBeenCalledTimes(2);
  expect(allocationBodySizeCheck).toHaveBeenNthCalledWith(2, { ...dto(), startDateChangeMode: "CONFIRM_STARTED" });
});

it("maps a rejected start-date retry to the submitted secondary provider field", async () => {
  const modal = await openStartDateRetryForAllocation();
  const data = createProblemDetails({
    code: "VALIDATION_FAILED",
    requestId: "req-allocation-retry",
    outcome: "NOT_APPLIED",
    errors: [{
      pointer: "/providers/1/employeeId",
      code: "INVALID_VALUE",
      detail: "보조 제공인력 배정을 확인해 주세요.",
      location: "body",
    }],
  });
  mockUpdateClient.mockRejectedValueOnce({ response: { status: 400, data } });
  fireEvent.click(within(modal).getByRole("button", { name: "진행" }));
  await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(2));

  const secondary = await screen.findByRole("combobox", { name: "보조 제공인력 1" });
  expect(secondary).toHaveAccessibleDescription("허용되지 않는 값이에요.");
});

it("returns to the allocation field without sending a PATCH when a version is missing", async () => {
  await open(confirmed({ allocationVersion: undefined }));
  go(1);
  choose(provider(1), "15");
  go(2);
  save();
  expect(await screen.findByText(staleMessage)).toBeVisible();
  expect(fetalType()).toHaveAccessibleDescription(staleMessage);
  await waitFor(() => expect(fetalType()).toHaveFocus());
  expect(mockUpdateClient).not.toHaveBeenCalled();
});

it("shows a fixed-count retirement conflict on the fetal type when there is no count input", async () => {
  const detail = "허용되지 않는 값이에요.";
  rejectAllocation("/babyCount");
  await open(confirmed());
  go(1);
  choose(fetalType(), "SEVERE_SINGLETON");
  go(2);
  save();
  const modal = await screen.findByRole("dialog", { name: "아기 수 변경 확인" });
  expect(within(modal).getByRole("list")).toHaveTextContent("둘째 기록지 · 김보조");
  fireEvent.click(within(modal).getByRole("button", { name: "확인" }));
  expect(await saved()).toMatchObject({ babyCount: 1 });
  await waitFor(() => expect(fetalType()).toHaveAccessibleDescription(detail));
});
