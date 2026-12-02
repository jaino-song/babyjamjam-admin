import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createProblemDetails } from "@babyjamjam/shared";

import { isClientAllocationBodyTooLarge } from "@/components/app/clients/client-baby-allocation";
import { clientQueryKeys } from "@/hooks/useClients";
import { voucherQueryKeys } from "@/hooks/useVoucherData";
import { api } from "@/lib/api/client";
import type { Client, UpdateClientDto } from "@/lib/client/types";
import { eformsignApi } from "@/services/api";
import { useClientWizardStore as store } from "@/stores/client-wizard-store";

import NewClientPage from "./page";

const mockUpdateClient = jest.fn();
const mockPush = jest.fn();
const mockSearchParams = new URLSearchParams("clientId=7");
const mockEmployees = [
  { id: 11, name: "박주", phone: "01000000011" },
  { id: 12, name: "김보조", phone: "01000000012" },
  { id: 13, name: "이보조", phone: "01000000013" },
  { id: 14, name: "최보조", phone: "01000000014" },
  { id: 15, name: "새담당", phone: "01000000015" },
];
const mockYears = [2026];
const mockPrices = Object.fromEntries(["A가1형", "B가1형", "B가2형", "D가2형"].map((type) => [
  type, [{ type, duration: "10", fullPrice: "100", grant: "75", actualPrice: "25" }],
]));
const mockEmpty: never[] = [];
let mockContractPrefill: Record<string, unknown>;
let mockEmployeesLoading: boolean;
let mockLoadingPriceType: string | undefined;
let mockMissingCatalogYear: number | undefined;
let mockUseVoucherPriceQuery: boolean;
let mockUseRealProviderPicker: boolean;
const mockBuildClientEditPrefill = jest.fn(() => mockContractPrefill);

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
  useSearchParams: () => mockSearchParams,
}));
jest.mock("@/hooks/useClients", () => ({
  ...jest.requireActual("@/hooks/useClients"),
  useCreateClient: () => ({ isPending: false }),
  useUpdateClient: () => ({ isPending: false, mutateAsync: mockUpdateClient }),
}));
jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({
    data: mockEmployeesLoading ? undefined : mockEmployees,
    isLoading: mockEmployeesLoading,
    refetch: jest.fn(),
  }),
}));
jest.mock("@/hooks/useVoucherData", () => {
  const actual = jest.requireActual<typeof import("@/hooks/useVoucherData")>("@/hooks/useVoucherData");
  return {
    ...actual,
    useAllVoucherPrices: () => ({ data: mockEmpty }),
    useOutOfPocketPriceInfos: () => ({ data: mockEmpty }),
    useVoucherPriceInfos(type: string, year: number) {
      const query = actual.useVoucherPriceInfos(mockUseVoucherPriceQuery ? type : "", year);
      if (mockUseVoucherPriceQuery) return query;
      return type === mockLoadingPriceType
        ? { isLoading: true }
        : { data: year === mockMissingCatalogYear ? mockEmpty : mockPrices[type] };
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
jest.mock("@/lib/eformsign/client-prefill", () => ({
  buildClientEditPrefillFromEformsignDocument: () => mockBuildClientEditPrefill(),
}));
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
      const { value, onChange, inputId, ariaDescribedBy, error } = props;
      return (
        <select id={inputId} aria-describedby={ariaDescribedBy} aria-invalid={error || undefined} value={value ?? ""} onChange={(event) => onChange(Number(event.target.value) || null, null)}>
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

function renderWizard(queryClient = newWizardQueryClient()) {
  const view = render(<QueryClientProvider client={queryClient}><NewClientPage /></QueryClientProvider>);
  return { ...view, queryClient };
}

async function open(client: Client, queryClient?: QueryClient) {
  get.mockResolvedValue({ data: client });
  const result = renderWizard(queryClient);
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
  mockEmployeesLoading = false;
  mockLoadingPriceType = undefined;
  mockMissingCatalogYear = undefined;
  mockUseVoucherPriceQuery = false;
  mockUseRealProviderPicker = false;
  mockBuildClientEditPrefill.mockClear();
  allocationBodySizeCheck.mockReset().mockImplementation(realAllocationBodySizeCheck);
  mockUpdateClient.mockReset().mockResolvedValue({ id: 7 });
  mockPush.mockClear();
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

it("a contract prefill on a confirmed client saves as a version-guarded allocation", async () => {
  // Keep the projected primary and fill the secondary using the contract's type.
  await open(confirmed({
    ...signedContract({ type: "B가2형", secondaryEmployeeName: "새담당" }),
    type: null,
    providers: [providers[0]],
    babyAssignments: twins.map((baby) => ({ ...baby, providerSlot: 0 })),
  }));
  go(1);
  await waitFor(() => expect(screen.getByRole("combobox", { name: "바우처 유형" })).toHaveValue("B가2형"));
  await waitFor(() => expect(provider(1)).toHaveDisplayValue("새담당"));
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

it("prefills and saves both empty projected pickers for an UNCONFIRMED voucher client", async () => {
  await open(unconfirmed({
    ...signedContract({ primaryEmployeeName: "새담당", secondaryEmployeeName: "이보조" }),
    providers: [],
  }));
  go(1);
  await waitFor(() => expect(provider(0)).toHaveDisplayValue("새담당"));
  expect(provider(1)).toHaveDisplayValue("이보조");
  go(2);
  save();
  expect(await saved()).toEqual({ primaryEmployeeId: 15, secondaryEmployeeId: 13 });
});

it("prefills and saves both empty projected pickers for a CONFIRMED twin client", async () => {
  await open(confirmed({
    ...signedContract({ primaryEmployeeName: "새담당", secondaryEmployeeName: "이보조" }),
    providers: [],
    babyAssignments: twins.map((baby) => ({ ...baby, providerSlot: null })),
  }));
  go(1);
  await waitFor(() => expect(provider(0)).toHaveDisplayValue("새담당"));
  expect(provider(1)).toHaveDisplayValue("이보조");
  go(2);
  save();
  expect(await saved()).toEqual({
    fetalType: "TWINS",
    babyCount: 2,
    providers: [{ slot: 0, employeeId: 15 }, { slot: 1, employeeId: 13 }],
    voucherIssuanceYear: 2026,
    babyAssignments: [{ babyId: "saved-1", providerSlot: 0 }, { babyId: "saved-2", providerSlot: 1 }],
    expectedAllocationVersion: "opening-version",
  });
});

it.each([
  { scenario: "CONFIRMED with no contract primary", makeClient: confirmed, primary: undefined, changeAddress: true },
  { scenario: "UNCONFIRMED with no contract primary", makeClient: unconfirmed, primary: undefined, changeAddress: false },
  { scenario: "CONFIRMED with an unmatched contract primary", makeClient: confirmed, primary: "미등록 담당", changeAddress: true },
])("drops a pending contract secondary for $scenario", async ({ makeClient, primary, changeAddress }) => {
  mockLoadingPriceType = "B가2형";
  const { queryClient, rerender } = await open(makeClient({
    ...signedContract({ primaryEmployeeName: primary, secondaryEmployeeName: "이보조" }),
    providers: [],
    ...(changeAddress ? { babyAssignments: twins.map((baby) => ({ ...baby, providerSlot: null })) } : {}),
  }));
  await waitFor(() => expect(mockBuildClientEditPrefill).toHaveBeenCalled());
  go(1);
  expect(provider(0)).toHaveDisplayValue("미배정");
  expect(provider(1)).toHaveDisplayValue("미배정");

  mockLoadingPriceType = undefined;
  rerender(<QueryClientProvider client={queryClient}><NewClientPage /></QueryClientProvider>);
  expect(provider(0)).toHaveDisplayValue("미배정");
  expect(provider(1)).toHaveDisplayValue("미배정");

  if (changeAddress) {
    go(0);
    choose(field("address"), "인천시 연수구");
  }
  go(2);
  save();
  expect(await saved()).toEqual(changeAddress ? { address: "인천시 연수구" } : {});
});

it("prefills a pending contract secondary when the user picks a primary during the price lookup", async () => {
  mockLoadingPriceType = "B가2형";
  const { queryClient, rerender } = await open(unconfirmed({
    ...signedContract({ secondaryEmployeeName: "이보조" }),
    providers: [],
  }));
  await waitFor(() => expect(mockBuildClientEditPrefill).toHaveBeenCalled());
  go(1);
  expect(provider(0)).toHaveDisplayValue("미배정");
  expect(provider(1)).toHaveDisplayValue("미배정");
  choose(provider(0), "15");
  expect(provider(1)).toHaveDisplayValue("미배정");

  mockLoadingPriceType = undefined;
  rerender(<QueryClientProvider client={queryClient}><NewClientPage /></QueryClientProvider>);
  expect(provider(0)).toHaveDisplayValue("새담당");
  expect(provider(1)).toHaveDisplayValue("이보조");
});

it.each([
  { type: "B가2형", secondary: "이보조", body: { secondaryEmployeeId: 13 } },
  { type: "B가1형", secondary: null, body: {} },
])("prefills a secondary only in an editable slot for $type", async ({ type, secondary, body }) => {
  const contract = signedContract({ primaryEmployeeName: "새담당", secondaryEmployeeName: "이보조" });
  await open(unconfirmed({ ...contract, type, providers: [providers[0]] }));
  await waitFor(() => expect(mockBuildClientEditPrefill).toHaveBeenCalled());
  go(1);
  expect(provider(0)).toHaveDisplayValue("박주");
  if (secondary) {
    expect(provider(1)).toHaveDisplayValue(secondary);
  } else {
    expect(screen.getByLabelText("보조 제공인력 1")).toBeDisabled();
    expect(screen.getByLabelText("보조 제공인력 1")).toHaveValue("");
  }
  go(2);
  save();
  expect(await saved()).toEqual(body);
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

it("saves the contract secondary with an address-only edit while voucher years are pending", async () => {
  deferVoucherYears();
  const { queryClient } = await openWithContractSecondary("B가2형");
  expect(queryClient.getQueryState(voucherQueryKeys.voucherYears)?.status).toBe("pending");
  choose(field("address"), "인천시 연수구");
  fireEvent.click(screen.getByRole("button", { name: "다음" }));
  const secondaryPicker = provider(1);
  if (!(secondaryPicker instanceof HTMLSelectElement)) {
    throw new Error("Expected the mocked secondary provider picker to be a select");
  }
  const secondaryBeforeSave = secondaryPicker.value;
  fireEvent.click(screen.getByRole("button", { name: "다음" }));
  save();
  expect(await saved()).toEqual({ address: "인천시 연수구", secondaryEmployeeId: 13 });
  expect(secondaryBeforeSave).toBe("13");
});

const catalogRefusal = "해당 연도에 등록된 바우처 유형을 선택해 주세요.";
const editedAddress = "인천시 연수구";
const next = () => fireEvent.click(screen.getByRole("button", { name: "다음" }));

async function openConfirmedWithMissingProvisionalCatalog() {
  mockUseVoucherPriceQuery = true;
  const finishVoucherYears = deferVoucherYears();
  getPrice.mockImplementation(async (_path, config) => {
    const params = config?.params;
    const admitsType = typeof params === "object" && params !== null && "year" in params && params.year === 2025;
    return { data: admitsType ? mockPrices["B가2형"] : [] };
  });
  const { queryClient } = await open(confirmed({
    ...signedContract({ secondaryEmployeeName: "이보조" }),
    secondaryEmployee: null,
    providers: [providers[0]],
    babyAssignments: twins.map((baby) => ({ ...baby, providerSlot: 0 })),
  }));
  await waitFor(() => {
    expect(mockBuildClientEditPrefill).toHaveBeenCalled();
    expect(queryClient.getQueryData(voucherQueryKeys.voucherPriceInfos("B가2형", 2026))).toEqual([]);
  });
  expect(queryClient.getQueryState(voucherQueryKeys.voucherYears)?.status).toBe("pending");
  return finishVoucherYears;
}

it("saves only the address while the confirmed client's provisional catalog is empty", async () => {
  await openConfirmedWithMissingProvisionalCatalog();
  choose(field("address"), editedAddress);
  next();
  expect(provider(1)).toBeEnabled();
  const secondaryBeforeSave = store.getState().secondaryEmployeeId;
  next();
  await act(async () => {
    const button = screen.queryByRole("button", { name: "저장" });
    if (button) fireEvent.click(button);
  });

  expect({
    refusal: screen.queryByText(catalogRefusal)?.textContent ?? null,
    patches: mockUpdateClient.mock.calls.length,
  }).toEqual({ refusal: null, patches: 1 });
  expect(secondaryBeforeSave).toBeNull();
  expect(dto()).toEqual({ address: editedAddress });
});

it("applies and saves the pending confirmed contract secondary once the final catalog admits the type", async () => {
  const finishVoucherYears = await openConfirmedWithMissingProvisionalCatalog();
  choose(field("address"), editedAddress);
  next();
  expect(provider(1)).toHaveDisplayValue("미배정");

  finishVoucherYears([2025]);
  await waitFor(() => expect(provider(1)).toHaveDisplayValue("이보조"));
  expect(provider(1)).toBeEnabled();
  next();
  save();
  expect(await saved()).toMatchObject({
    address: editedAddress,
    providers: [providers[0], { slot: 1, employeeId: 13 }],
    voucherIssuanceYear: 2025,
    expectedAllocationVersion: "opening-version",
  });
  expect(dto()).not.toHaveProperty("secondaryEmployeeId");
});

describe("contract secondary prefill state matrix", () => {
  const rows = (["none", "unconfirmed", "confirmed"] as const).flatMap((projection) =>
    (["B가1형", "B가2형"] as const).flatMap((type) =>
      (["pending", "empty", "admitting"] as const).flatMap((price) =>
        (["pending", "resolved"] as const).map((years) => ({ projection, type, price, years })),
      ),
    ),
  );

  function refusalMessages() {
    // A refusal can be a field message on the provider step or a save-summary alert.
    const describedErrors = [...document.querySelectorAll('[aria-invalid="true"][aria-describedby]')]
      .flatMap((control) => (control.getAttribute("aria-describedby") ?? "").split(/\s+/))
      .map((id) => document.getElementById(id)?.textContent?.trim());
    const alerts = screen.queryAllByRole("alert").map((alert) => alert.textContent?.trim());
    return [...new Set([...describedErrors, ...alerts].filter(Boolean))];
  }

  async function addressEdit(
    { projection, type, price, years }: (typeof rows)[number],
    contractPrefill: Record<string, unknown>,
  ) {
    store.getState().reset();
    mockUpdateClient.mockClear();
    mockBuildClientEditPrefill.mockClear();
    mockUseVoucherPriceQuery = true;
    mockUseRealProviderPicker = true;
    const contract = signedContract(contractPrefill);
    const common = { ...contract, type, secondaryEmployee: null, providers: [providers[0]] };
    const client = projection === "unconfirmed" ? unconfirmed(common) : confirmed({
      ...common,
      babyAssignments: twins.map((baby) => ({ ...baby, providerSlot: 0 })),
      ...(projection === "none" ? {
        fetalType: undefined, fetalConfirmation: undefined, babyCount: undefined,
        babies: undefined, providers: undefined, historicalMaxOrdinal: undefined,
        babyAssignments: undefined, allocationVersion: undefined,
      } : {}),
    });

    // Seed settled query results before opening the form. The pending queries
    // stay in flight through save, so neither response changes the row mid-test.
    const queryClient = newWizardQueryClient();
    const effectiveYear = years === "pending" ? 2026 : 2025;
    const priceKey = voucherQueryKeys.voucherPriceInfos(type, effectiveYear);
    if (years === "pending") getYears.mockImplementation(() => new Promise(() => {}));
    else queryClient.setQueryData(voucherQueryKeys.voucherYears, [effectiveYear]);
    if (price === "pending") getPrice.mockImplementation(() => new Promise(() => {}));
    else queryClient.setQueryData(priceKey, price === "empty" ? [] : mockPrices[type]);

    const { unmount } = await open(client, queryClient);
    try {
      await waitFor(() => expect(mockBuildClientEditPrefill).toHaveBeenCalled());
      expect(queryClient.getQueryState(voucherQueryKeys.voucherYears)?.status)
        .toBe(years === "pending" ? "pending" : "success");
      expect(queryClient.getQueryState(priceKey)?.status).toBe(price === "pending" ? "pending" : "success");
      choose(field("address"), editedAddress);
      next();
      expect(provider(0)).toHaveDisplayValue("박주");
      // The picker unmounts on the save step. Observe it just before leaving this step.
      const picker = screen.queryByRole<HTMLInputElement>("combobox", { name: "보조 제공인력 1" });
      const shownSecondary = picker?.matches(":enabled") ? picker.value : undefined;
      next();
      await act(async () => {
        const button = screen.queryByRole("button", { name: "저장" });
        if (button) fireEvent.click(button);
      });
      const body: UpdateClientDto | undefined = dto();
      if (body) expect(body.address).toBe(editedAddress);
      return { body, patched: mockUpdateClient.mock.calls.length > 0, refusals: refusalMessages(), shownSecondary };
    } finally {
      unmount();
      queryClient.clear();
    }
  }

  it.each(rows)("$projection / $type / price $price / years $years", async (row) => {
    const control = await addressEdit(row, {});
    const prefilled = await addressEdit(row, { secondaryEmployeeName: "이보조" });

    // I1: prefill cannot turn an address-only save into a refusal.
    expect(prefilled.patched).toBe(control.patched);
    expect(control.refusals).toEqual(expect.arrayContaining(prefilled.refusals));

    // I2: check both the legacy key and slot 1 of a version-guarded allocation.
    const secondarySlot = prefilled.body?.providers?.find(({ slot }) => slot === 1);
    const secondaryId = prefilled.body?.secondaryEmployeeId ?? secondarySlot?.employeeId;
    if (secondaryId != null) {
      const employee = mockEmployees.find(({ id }) => id === secondaryId);
      expect(employee).toBeDefined();
      expect(prefilled.shownSecondary).toBe(employee?.name);
    }
    if (row.type === "B가1형" && row.projection !== "none") {
      expect(prefilled.body ?? {}).not.toHaveProperty("secondaryEmployeeId");
      expect(secondarySlot).toBeUndefined();
    }
  });
});

it("prefills and saves a legacy contract secondary without waiting for voucher prices", async () => {
  mockLoadingPriceType = "B가1형";
  await open(confirmed({
    ...signedContract({ secondaryEmployeeName: "이보조" }),
    type: "B가1형",
    secondaryEmployee: null,
    fetalType: undefined,
    fetalConfirmation: undefined,
    babyCount: undefined,
    babies: undefined,
    providers: undefined,
    historicalMaxOrdinal: undefined,
    babyAssignments: undefined,
    allocationVersion: undefined,
  }));
  await waitFor(() => expect(mockBuildClientEditPrefill).toHaveBeenCalled());
  go(1);
  expect(provider(1)).toHaveDisplayValue("이보조");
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
  expect(provider(1)).toBeEnabled();

  finishVoucherYears([2025]);
  await waitFor(() => expect(screen.getByLabelText("보조 제공인력 1")).toBeDisabled());
  expect(screen.getByLabelText("보조 제공인력 1")).toHaveValue("");

  go(2);
  save();
  // Check the PATCH first so a regression exposes the hidden write even if it also filled the picker early.
  expect(await saved()).not.toHaveProperty("secondaryEmployeeId");
  expect(secondaryWhileYearsPending).toBeNull();
  expect(store.getState().secondaryEmployeeId).toBeNull();
});

it("does not revive a refused contract secondary after switching to a two-provider type", async () => {
  deferVoucherYears();
  await openWithContractSecondary("B가1형");
  go(1);
  expect(screen.getByLabelText("보조 제공인력 1")).toBeDisabled();

  choose(screen.getByRole("combobox", { name: "바우처 유형" }), "B가2형");
  expect(provider(1)).toHaveDisplayValue("미배정");
});

it("prefills a contract secondary when prices load while voucher years are still pending", async () => {
  deferVoucherYears();
  mockLoadingPriceType = "B가2형";
  const { queryClient, rerender } = await openWithContractSecondary("B가2형");
  expect(store.getState().secondaryEmployeeId).toBeNull();
  go(1);
  expect(provider(1)).toHaveValue("");

  mockLoadingPriceType = undefined;
  rerender(<QueryClientProvider client={queryClient}><NewClientPage /></QueryClientProvider>);
  expect(queryClient.getQueryState(voucherQueryKeys.voucherYears)?.status).toBe("pending");
  expect(provider(1)).toHaveDisplayValue("이보조");
  go(2);
  save();
  expect(await saved()).toEqual({ secondaryEmployeeId: 13 });
});

it.each([
  { type: "B가2형", secondary: "이보조", body: { secondaryEmployeeId: 13 } },
  { type: "B가1형", secondary: "미배정", body: {} },
])("uses the capacity of $type for contract prefill when voucher years fail", async ({ type, secondary, body }) => {
  mockMissingCatalogYear = 2026;
  getYears.mockRejectedValueOnce(new Error("Voucher years request failed"));
  const { queryClient } = await openWithContractSecondary(type);
  await waitFor(() => expect(queryClient.getQueryState(voucherQueryKeys.voucherYears)?.status).toBe("error"));
  go(1);
  expect(provider(1)).toBeEnabled();
  expect(provider(1)).toHaveDisplayValue(secondary);
  go(2);
  save();
  expect(await saved()).toEqual(body);
});

it("waits for the picker capacity of the voucher type supplied by the contract", async () => {
  mockLoadingPriceType = "B가1형";
  const { queryClient, rerender } = await open(unconfirmed({
    ...signedContract({ type: "B가1형", secondaryEmployeeName: "이보조" }),
    type: null,
    providers: [providers[0]],
  }));
  go(1);
  await waitFor(() => expect(screen.getByRole("combobox", { name: "바우처 유형" })).toHaveValue("B가1형"));
  expect(provider(1)).toHaveValue("");

  mockLoadingPriceType = undefined;
  rerender(<QueryClientProvider client={queryClient}><NewClientPage /></QueryClientProvider>);
  expect(screen.getByLabelText("보조 제공인력 1")).toBeDisabled();
  expect(screen.getByLabelText("보조 제공인력 1")).toHaveValue("");
  go(2);
  save();
  expect(await saved()).toEqual({ type: "B가1형" });
});

async function openWithPendingContractSecondary() {
  mockLoadingPriceType = "B가2형";
  const { queryClient, rerender } = await open(unconfirmed({
    ...signedContract({ type: "B가2형", secondaryEmployeeName: "이보조" }),
    type: null,
    providers: [providers[0]],
  }));
  go(1);
  await waitFor(() => expect(screen.getByRole("combobox", { name: "바우처 유형" })).toHaveValue("B가2형"));
  expect(provider(1)).toHaveDisplayValue("미배정");

  return () => {
    mockLoadingPriceType = undefined;
    rerender(<QueryClientProvider client={queryClient}><NewClientPage /></QueryClientProvider>);
  };
}

it("keeps the secondary picked while the contract voucher price is loading", async () => {
  const finishPriceLookup = await openWithPendingContractSecondary();
  choose(provider(1), "15");
  expect(provider(1)).toHaveDisplayValue("새담당");

  finishPriceLookup();
  expect(provider(1)).toHaveDisplayValue("새담당");
});

it("keeps the secondary empty after a pick and clear while the contract voucher price is loading", async () => {
  const finishPriceLookup = await openWithPendingContractSecondary();
  choose(provider(1), "15");
  expect(provider(1)).toHaveDisplayValue("새담당");
  choose(provider(1), "");
  expect(provider(1)).toHaveDisplayValue("미배정");

  finishPriceLookup();
  expect(provider(1)).toHaveDisplayValue("미배정");
  go(2);
  save();
  expect(await saved()).toEqual({ type: "B가2형" });
});

it("discards a pending contract secondary when switching to another client", async () => {
  mockLoadingPriceType = "B가2형";
  const { queryClient, rerender } = await open(unconfirmed({
    ...signedContract({ type: "B가2형", secondaryEmployeeName: "이보조" }),
    type: null,
    providers: [providers[0]],
  }));
  const rerenderWizard = () => rerender(
    <QueryClientProvider client={queryClient}><NewClientPage /></QueryClientProvider>,
  );
  go(1);
  await waitFor(() => expect(screen.getByRole("combobox", { name: "바우처 유형" })).toHaveValue("B가2형"));
  expect(provider(1)).toHaveDisplayValue("미배정");

  const nextClient = unconfirmed({
    ...signedContract({ address: "다음 고객 계약서 주소" }),
    id: 8,
    name: "다음 고객",
    eDocId: "next-contract",
    address: null,
    providers: [providers[0]],
  });
  get.mockResolvedValue({ data: nextClient });
  mockSearchParams.set("clientId", String(nextClient.id));
  try {
    rerenderWizard();
    await waitFor(() => expect(field("name")).toHaveValue(nextClient.name));
    await waitFor(() => expect(field("address")).toHaveValue("다음 고객 계약서 주소"));
    go(1);
    expect(provider(1)).toHaveDisplayValue("미배정");

    mockLoadingPriceType = undefined;
    rerenderWizard();
    expect(provider(1)).toHaveDisplayValue("미배정");
  } finally {
    mockSearchParams.set("clientId", "7");
  }
});

it.each([
  { state: "out-of-pocket", voucherClient: false },
  { state: "voucher without a type", voucherClient: true },
])("keeps both staff pickers available for $state clients", async ({ voucherClient }) => {
  await open(unconfirmed({
    ...signedContract({ primaryEmployeeName: "새담당", secondaryEmployeeName: "이보조" }),
    voucherClient,
    type: null,
    providers: [],
  }));
  go(1);
  await waitFor(() => expect(provider(0)).toHaveDisplayValue("새담당"));
  expect(provider(1)).toHaveDisplayValue("이보조");
  go(2);
  save();
  expect(await saved()).toEqual({ primaryEmployeeId: 15, secondaryEmployeeId: 13 });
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

it("does not prefill a secondary who already occupies another projected slot", async () => {
  await open(confirmed({
    ...signedContract({ secondaryEmployeeName: "최보조", address: "계약서 주소" }),
    type: "D가2형",
    fetalType: "QUADRUPLETS_PLUS",
    babyCount: 4,
    babies: household(4),
    historicalMaxOrdinal: 4,
    babyAssignments: household(4).map((baby) => ({ ...baby, providerSlot: null })),
    address: null,
    providers: [providers[0], { slot: 3, employeeId: 14 }],
  }));
  await waitFor(() => expect(field("address")).toHaveValue("계약서 주소"));
  go(1);
  expect(provider(3)).toHaveDisplayValue("최보조");
  expect(provider(1)).toHaveValue("");
  go(2);
  save();
  expect(await saved()).toEqual({ address: "계약서 주소" });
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
