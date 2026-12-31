import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createProblemDetails } from "@babyjamjam/shared";
import type { ServiceRecordOverview } from "@babyjamjam/shared/types/service-record";

import { isClientAllocationBodyTooLarge } from "@/components/app/clients/client-baby-allocation";
import { clientQueryKeys } from "@/hooks/useClients";
import { voucherQueryKeys } from "@/hooks/useVoucherData";
import { api } from "@/lib/api/client";
import type { Client } from "@/lib/client/types";
import type { EformsignDocument } from "@/lib/eformsign/types";
import { eformsignApi } from "@/services/api";
import { useClientWizardStore as store } from "@/stores/client-wizard-store";

import NewClientPage from "./page";

const mockUpdateClient = jest.fn();
const mockServiceRecordOverview = jest.fn<{ data?: ServiceRecordOverview }, [number | null]>();
const mockPush = jest.fn();
const mockSearchParams = new URLSearchParams("clientId=7");
const mockEmployees = [
  { id: 11, name: "박주", phone: "01000000011", workArea: [] },
  { id: 12, name: "김보조", phone: "01000000012", workArea: [] },
  { id: 13, name: "이보조", phone: "01000000013", workArea: [] },
  { id: 14, name: "최보조", phone: "01000000014", workArea: [] },
  { id: 15, name: "새담당", phone: "01000000015", workArea: [] },
];
const mockYears = [2026];
const mockPrices = Object.fromEntries(["A가1형", "B가1형", "B가2형", "D가2형"].map((type) => [
  type, [{ type, duration: "10", fullPrice: "100", grant: "75", actualPrice: "25" }],
]));
const mockEmpty: never[] = [];
let mockUseVoucherPriceQuery: boolean;
let mockUseRealProviderPicker: boolean;

jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({
    data: { id: "staff", branchId: "branch-1", role: "staff", branchRole: "staff" },
    status: "success",
    fetchStatus: "idle",
    refetch: jest.fn(),
  }),
}));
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
    data: mockEmployees,
    isLoading: false,
    refetch: jest.fn(),
  }),
}));
jest.mock("@/hooks/useVoucherData", () => {
  const actual = jest.requireActual<typeof import("@/hooks/useVoucherData")>("@/hooks/useVoucherData");
  return {
    ...actual,
    useAllVoucherPrices: () => ({ data: mockPrices["B가2형"] }),
    useOutOfPocketPriceInfos: () => ({ data: mockEmpty }),
    useVoucherPriceInfos(type: string, year: number) {
      const query = actual.useVoucherPriceInfos(mockUseVoucherPriceQuery ? type : "", year);
      if (mockUseVoucherPriceQuery) return query;
      return { data: mockPrices[type] };
    },
  };
});
jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("@/hooks/useServiceRecords", () => ({
  useClientServiceRecords: (clientId: number | null) => mockServiceRecordOverview(clientId),
}));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: () => "ko" }));
jest.mock("@/hooks/use-toast", () => ({ toast: jest.fn() }));
jest.mock("@/hooks/use-navigation-pending", () => ({
  useNavigationPending: () => ({ isNavigationPending: false, startNavigation: jest.fn() }),
}));
jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn() } }));
jest.mock("@/services/api", () => ({ eformsignApi: { getDocument: jest.fn() } }));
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

function rejectAllocation(pointer: string) {
  const data = createProblemDetails({
    code: "REQUEST_CONFLICT",
    requestId: "req-allocation",
    errors: [{ pointer, code: "INVALID_VALUE", detail: "현재 아기 및 담당자 배정을 확인해 주세요.", location: "body" }],
  });
  mockUpdateClient.mockRejectedValueOnce({ response: { status: 409, data } });
}

beforeEach(() => {
  mockServiceRecordOverview.mockReset().mockReturnValue({});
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
  mockUseVoucherPriceQuery = false;
  mockUseRealProviderPicker = false;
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

it("labels current owners from the matching client and baby IDs", async () => {
  const [first, second] = twins;
  mockServiceRecordOverview.mockImplementation((clientId) => ({
    data: clientId === 7 ? { assignments: [], cases: [
      { caseId: "case-2", babyId: second.babyId, rank: 2, babyName: "이애기", retired: false },
      { caseId: "case-retired", babyId: first.babyId, rank: null, babyName: "이전 이름", retired: true },
      { caseId: "case-1", babyId: first.babyId, rank: 1, babyName: " 이아기 ", retired: false },
    ].map((entry) => ({ ...entry, babyCount: 2, legacyName: null, status: "IN_PROGRESS", assignees: [], totalSessions: 10, submittedSessions: 0 })) } : undefined,
  }));
  await open(confirmed());
  go(1);

  expect(mockServiceRecordOverview).toHaveBeenCalledWith(7);
  expect(screen.getByLabelText("첫째(이아기) 기록지")).toHaveValue("주 제공인력 · 박주");
  expect(screen.getByRole("combobox", { name: "둘째(이애기) 기록지 담당자" })).toHaveValue("1");
  expect(screen.queryByText(/이전 이름/)).not.toBeInTheDocument();
});

it("hydrates only from data fetched after mount", async () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30 * 60 * 1000, retry: false } } });
  queryClient.setQueryData(key, confirmed({ name: "캐시 고객", allocationVersion: "cached" }));
  let finish!: (value: { data: Client }) => void;
  get.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  renderWizard(queryClient);
  // The step keeps its fields, locked and empty: the cached record's values are not shown as the opening ones.
  expect(screen.queryByRole("status", { name: "불러오는 중" })).not.toBeInTheDocument();
  expect(field("name")).toBeDisabled();
  expect(field("name")).toHaveValue("");
  expect(screen.queryByDisplayValue("캐시 고객")).not.toBeInTheDocument();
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

function deferVoucherYears() {
  let resolveYears: (years: number[]) => void = () => { throw new Error("Voucher years were not requested"); };
  getYears.mockImplementationOnce(() => new Promise((resolve) => {
    resolveYears = (years) => resolve({ data: years });
  }));
  return (years: number[]) => resolveYears(years);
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

async function openConfirmedWithCatalog(initialCatalog: "admitting" | "empty" | "loading", finallyAdmitted: boolean) {
  mockUseVoucherPriceQuery = true;
  mockUseRealProviderPicker = true;
  const finishVoucherYears = deferVoucherYears();
  const queryClient = newWizardQueryClient();
  const type = "B가2형";
  const initialPriceKey = voucherQueryKeys.voucherPriceInfos(type, 2026);
  let finishInitialPriceLookup: () => void = () => { throw new Error("Initial voucher prices were not requested"); };
  if (initialCatalog === "loading") {
    getPrice.mockImplementationOnce(() => new Promise((resolve) => {
      finishInitialPriceLookup = () => resolve({ data: mockPrices[type] });
    }));
  } else {
    queryClient.setQueryData(initialPriceKey, initialCatalog === "admitting" ? mockPrices[type] : []);
  }
  let finishPriceLookup: () => void = () => { throw new Error("Final voucher prices were not requested"); };
  getPrice.mockImplementationOnce(() => new Promise((resolve) => {
    finishPriceLookup = () => resolve({ data: finallyAdmitted ? mockPrices[type] : [] });
  }));
  await open(confirmed({
    secondaryEmployee: null,
    providers: [providers[0]],
    babyAssignments: twins.map((baby) => ({ ...baby, providerSlot: 0 })),
  }), queryClient);
  expect(queryClient.getQueryState(voucherQueryKeys.voucherYears)?.status).toBe("pending");
  expect(queryClient.getQueryState(initialPriceKey)?.status).toBe(initialCatalog === "loading" ? "pending" : "success");
  return async () => {
    if (initialCatalog === "loading") {
      await act(async () => finishInitialPriceLookup());
      await waitFor(() => expect(queryClient.getQueryState(initialPriceKey)?.status).toBe("success"));
      return;
    }
    await act(async () => finishVoucherYears([2025]));
    await waitFor(() => expect(getPrice).toHaveBeenCalledWith(
      "/voucher-price-infos/type", { params: { type, year: 2025 } },
    ));
    await act(async () => finishPriceLookup());
    await waitFor(() => expect(queryClient.getQueryState(voucherQueryKeys.voucherPriceInfos(type, 2025))?.status).toBe("success"));
  };
}

async function submitAddressEdit() {
  await act(async () => {
    const button = screen.queryByRole("button", { name: "저장" });
    if (button) fireEvent.click(button);
  });
  return {
    refusal: screen.queryByText(catalogRefusal)?.textContent ?? null,
    patches: mockUpdateClient.mock.calls.length,
    body: dto(),
  };
}

const addressOnlySave = { refusal: null, patches: 1, body: { address: editedAddress } };
const noProviders = { primaryEmployee: null, secondaryEmployee: null, providers: [], babyAssignments: [] };

it.each(["A가1형", "D가2형", "missing allocationVersion"])(
  "keeps an address-only save available for confirmed %s",
  async (scenario) => {
    mockUseRealProviderPicker = true;
    await open(confirmed({
      ...noProviders,
      dueDate: "2026-10-30",
      ...(scenario === "missing allocationVersion" ? { allocationVersion: undefined } : { type: scenario }),
    }));
    choose(field("address"), editedAddress);
    next();
    await waitFor(() => expect(provider(0)).toBeEnabled());
    expect(provider(0)).toHaveValue("");
    expect(screen.getByLabelText("보조 제공인력 1")).toHaveValue("");
    next();
    expect(await submitAddressEdit()).toEqual(addressOnlySave);
    expect(screen.queryByRole("dialog", { name: "아기 수 변경 확인" })).not.toBeInTheDocument();
  },
);

it("leaves the confirmed two-provider picker empty and saves only the address with an admitting catalog", async () => {
  await openConfirmedWithCatalog("admitting", true);
  choose(field("address"), editedAddress);
  next();
  expect(provider(1)).toBeEnabled();
  expect(provider(1)).toHaveValue("");
  next();
  expect(await submitAddressEdit()).toEqual(addressOnlySave);
});

it("saves only the address when the confirmed client's catalog loses admission", async () => {
  const finishLookups = await openConfirmedWithCatalog("admitting", false);
  choose(field("address"), editedAddress);
  next();
  expect(provider(1)).toBeEnabled();
  const shownSecondary = (provider(1) as HTMLInputElement).value;
  await finishLookups();
  expect(field("voucherYear")).toHaveValue("2025");
  next();

  expect({ shownSecondary, ...await submitAddressEdit() }).toEqual({
    shownSecondary: "",
    ...addressOnlySave,
  });
});

it("saves only the address while the confirmed client's provisional catalog is empty", async () => {
  await openConfirmedWithCatalog("empty", true);
  choose(field("address"), editedAddress);
  next();
  expect(provider(1)).toBeEnabled();
  expect(provider(1)).toHaveValue("");
  next();
  expect(await submitAddressEdit()).toEqual(addressOnlySave);
});

it.each(["empty", "loading"] as const)(
  "never writes the confirmed secondary when an initially %s catalog admits the type after leaving the provider step",
  async (initialCatalog) => {
    const finishLookups = await openConfirmedWithCatalog(initialCatalog, true);
    choose(field("address"), editedAddress);
    next();
    expect(provider(1)).toBeEnabled();
    const shownSecondary = (provider(1) as HTMLInputElement).value;
    next();
    expect(saveButton()).toBeEnabled();
    expect(screen.queryByLabelText("보조 제공인력 1")).not.toBeInTheDocument();

    await finishLookups();
    expect({
      shownSecondary,
      secondaryAfterLeaving: store.getState().secondaryEmployeeId,
      ...await submitAddressEdit(),
    }).toEqual({ shownSecondary: "", secondaryAfterLeaving: null, ...addressOnlySave });
  },
);

function documentWithFields(fields: unknown[]): EformsignDocument {
  return {
    id: "contract",
    document_number: "C-0001",
    template: { id: "template-1", name: "계약서" },
    document_name: "계약서",
    creator: { recipient_type: "01", id: "creator", name: "creator" },
    created_date: 0,
    last_editor: { recipient_type: "01", id: "editor", name: "editor" },
    updated_date: 0,
    current_status: {
      status_type: "003",
      status_doc_type: "",
      status_doc_detail: "",
      step_type: "01",
      step_index: "3",
      step_name: "완료",
      step_recipients: [],
      step_group: 0,
      expired_date: 0,
      _expired: false,
    },
    fields,
    next_status: [],
    previous_status: [],
    histories: [],
    recipients: [],
    detail_template_info: [],
  };
}

function mockSavedClientContract() {
  getContract.mockResolvedValue(documentWithFields([
    { id: "이용자 주소", value: "계약서 주소" },
    { id: "바우처 유형", value: "B가2형" },
    { id: "총 서비스 금액", value: "100" },
    { id: "정부지원금", value: "75" },
    { id: "본인부담금", value: "25" },
    { id: "제공인력 1 성명", value: "새담당" },
    { id: "제공인력 2 성명", value: "이보조" },
  ]));
}

function emptyVoucherClient() {
  return unconfirmed({
    address: null, type: null, fullPrice: null, grant: null, actualPrice: null,
    primaryEmployee: null, secondaryEmployee: null, providers: [],
  });
}

async function openSettled(client: Client) {
  const view = await open(client);
  await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));
  // Let React Query deliver the settled responses to the form's observers.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  return view;
}

it("R1 does not request or fill from the contract for a saved client", async () => {
  mockSavedClientContract();
  const client = { ...emptyVoucherClient(), hasSigned: true };

  async function openAndSaveUntouched(eDocId: string | null) {
    const view = await openSettled({ ...client, eDocId });
    const controls = () => {
      expect(view.container.querySelector("[aria-busy]")).toBeNull();
      return Array.from(view.container.querySelectorAll("button, input, select, textarea, [role='tab']"),
        (control) => ({
          key: control.id || control.getAttribute("data-component") || control.textContent,
          disabled: control.matches(":disabled, [aria-disabled='true']"),
        }),
      );
    };

    expect(getContract).not.toHaveBeenCalled();
    expect(field("address")).toHaveValue("");
    choose(field("address"), "인천시 남동구");
    const basics = controls();
    next();
    for (const id of ["type", "fullPrice", "grant", "actualPrice"]) {
      expect(field(id)).toHaveValue("");
    }
    for (const slot of [0, 1]) {
      expect(provider(slot)).toHaveDisplayValue("미배정");
    }
    const service = controls();
    next();
    const period = controls();
    save();
    return { view, controls: [basics, service, period], body: await saved() };
  }

  const withoutContract = await openAndSaveUntouched(null);
  withoutContract.view.unmount();
  mockUpdateClient.mockClear();

  const withContract = await openAndSaveUntouched("contract");
  expect(withContract.controls).toStrictEqual(withoutContract.controls);
  expect(withContract.body).toStrictEqual(withoutContract.body);
  mockUpdateClient.mockClear();

  go(0);
  choose(field("address"), editedAddress);
  next();
  next();
  save();
  expect(await saved()).toStrictEqual({ address: editedAddress });
  expect(getContract).not.toHaveBeenCalled();
});

it.each([
  ["unconfirmed voucher client", emptyVoucherClient(), false],
  ["confirmed twin client", confirmed({ address: null }), true],
  ["out-of-pocket client", unconfirmed({ voucherClient: false, type: null, address: null }), false],
] as const)("R2 opens and saves a %s the same with and without a contract", async (_label, client, changeProvider) => {
  mockSavedClientContract();

  async function openAndEdit(eDocId: string | null) {
    const view = await openSettled({ ...client, eDocId, hasSigned: true });
    const openedStore = store.getState();
    choose(field("address"), editedAddress);
    next();
    if (changeProvider) choose(provider(1), "15");
    next();
    save();
    const body = await saved();
    view.unmount();
    mockUpdateClient.mockClear();
    return { openedStore, body };
  }

  const withoutContract = await openAndEdit(null);
  const withContract = await openAndEdit("contract");
  expect(withContract.openedStore).toStrictEqual(withoutContract.openedStore);
  expect(withContract.body).toStrictEqual(withoutContract.body);
  expect(withContract.body).toMatchObject({
    address: editedAddress,
    ...(changeProvider ? {
      providers: [providers[0], { slot: 1, employeeId: 15 }],
      expectedAllocationVersion: "opening-version",
    } : {}),
  });
});

it("R4 omits a locked hand-picked secondary and sends it when its picker is active again", async () => {
  mockUseRealProviderPicker = true;
  await open(unconfirmed({ providers: [providers[0]], dueDate: "2026-10-30" }));
  next();
  fireEvent.focus(provider(1));
  fireEvent.click(await screen.findByRole("option", { name: /이보조/ }));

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

function expectLockedSecondary() {
  const secondary = screen.getByLabelText("보조 제공인력 1");
  expect(secondary).toBeDisabled();
  expect(secondary).toHaveValue("");
}

it.each([
  ["L1 promotes the locked secondary and removes the saved secondary", false],
  ["L1b leaves the secondary empty after promoting it and switching back", true],
] as const)("%s", async (_name, switchBack) => {
  mockUseRealProviderPicker = true;
  await open(unconfirmed({ providers: [providers[0], providers[1]], dueDate: "2026-10-30" }));
  choose(field("address"), editedAddress);
  next();
  choose(field("type"), "B가1형");
  await waitFor(expectLockedSecondary);
  fireEvent.focus(provider(0));
  fireEvent.click(await screen.findByRole("option", { name: /김보조/ }));
  expect(provider(0)).toHaveValue("김보조");

  if (switchBack) {
    choose(field("type"), "B가2형");
    expect(provider(1)).toBeEnabled();
    expect(provider(1)).toHaveValue("");
  }
  next();
  save();
  expect(await saved()).toEqual({
    address: editedAddress,
    ...(!switchBack ? { type: "B가1형" } : {}),
    primaryEmployeeId: 12,
    secondaryEmployeeId: null,
  });
});

it.each([
  ["L1c restores the saved secondary after picking a different primary and switching back", true],
  ["L1c clears the saved secondary when saving with one provider after picking a different primary", false],
] as const)("%s", async (_name, switchBack) => {
  mockUseRealProviderPicker = true;
  await open(unconfirmed({ providers: [providers[0], providers[1]], dueDate: "2026-10-30" }));
  next();
  expect(provider(1)).toHaveValue("김보조");
  choose(field("type"), "B가1형");
  await waitFor(expectLockedSecondary);
  fireEvent.focus(provider(0));
  fireEvent.click(await screen.findByRole("option", { name: /이보조/ }));
  expect(provider(0)).toHaveValue("이보조");

  if (switchBack) {
    choose(field("type"), "B가2형");
    expect(provider(1)).toBeEnabled();
    expect(provider(1)).toHaveValue("김보조");
  }
  next();
  save();
  expect(await saved()).toStrictEqual(switchBack
    ? { primaryEmployeeId: 13 }
    : { type: "B가1형", primaryEmployeeId: 13, secondaryEmployeeId: null });
});

it.each([
  ["L2 saves a secondary cleared before switching to one provider", true],
  ["L3 removes an untouched saved secondary when saving with one provider", false],
] as const)("%s", async (_name, clearSecondary) => {
  await open(unconfirmed({ providers: [providers[0], providers[1]] }));
  next();
  expect(provider(1)).toHaveValue("12");
  if (clearSecondary) choose(provider(1), "");
  choose(field("type"), "B가1형");
  expectLockedSecondary();
  next();
  save();
  expect(await saved()).toEqual({ type: "B가1형", secondaryEmployeeId: null });
});

it("L3 keeps the saved secondary when switching back before saving", async () => {
  await open(unconfirmed({ providers: [providers[0], providers[1]] }));
  choose(field("address"), editedAddress);
  next();
  choose(field("type"), "B가1형");
  expectLockedSecondary();
  choose(field("type"), "B가2형");
  expect(provider(1)).toHaveValue("12");
  next();
  save();
  expect(await saved()).toEqual({ address: editedAddress });
});

it("L5 does not send historical staff for a terminated one-provider client", async () => {
  await open(unconfirmed({ type: "B가1형", serviceStatus: "terminated", providers: [] }));
  choose(field("address"), editedAddress);
  next();
  expect(screen.getByLabelText("주 제공인력")).toBeDisabled();
  expect(screen.getByLabelText("주 제공인력")).toHaveValue("박주");
  expect(screen.getByLabelText("보조 제공인력 1")).toBeDisabled();
  expect(screen.getByLabelText("보조 제공인력 1")).toHaveValue("김보조");
  next();
  save();
  expect(await saved()).toEqual({ address: editedAddress });
});

it("L6 leaves the confirmed secondary and allocation out of an address-only save", async () => {
  await open(confirmed({ type: "B가1형", providers: [providers[0], providers[1]] }));
  choose(field("address"), editedAddress);
  next();
  expectLockedSecondary();
  next();
  save();
  expect(await saved()).toEqual({ address: editedAddress });
});

it.each([
  ["L7 removes the secondary if the catalog settles on the last step before saving", true],
  ["L7 keeps the secondary if the catalog is still pending at save", false],
] as const)("%s", async (_name, settlesBeforeSave) => {
  mockUseVoucherPriceQuery = true;
  mockUseRealProviderPicker = true;
  const queryClient = newWizardQueryClient();
  const oneProviderKey = voucherQueryKeys.voucherPriceInfos("B가1형", 2026);
  queryClient.setQueryData(voucherQueryKeys.voucherPriceInfos("B가2형", 2026), mockPrices["B가2형"]);
  let finishPriceLookup: () => void = () => { throw new Error("One-provider prices were not requested"); };
  getPrice.mockImplementationOnce(() => new Promise((resolve) => {
    finishPriceLookup = () => resolve({ data: mockPrices["B가1형"] });
  }));
  await open(unconfirmed(), queryClient);
  next();
  choose(field("type"), "B가1형");
  expect(getPrice).toHaveBeenCalledWith("/voucher-price-infos/type", { params: { type: "B가1형", year: 2026 } });
  expect(queryClient.getQueryState(oneProviderKey)?.status).toBe("pending");
  expect(provider(1)).toBeEnabled();
  expect(provider(1)).toHaveValue("김보조");
  next();
  expect(screen.queryByLabelText("보조 제공인력 1")).not.toBeInTheDocument();

  if (settlesBeforeSave) {
    await act(async () => finishPriceLookup());
    await waitFor(() => expect(store.getState().duration).toBe(10));
  }
  save();
  const body = await saved();
  if (settlesBeforeSave) {
    expect(body).toHaveProperty("secondaryEmployeeId", null);
  } else {
    expect(body).not.toHaveProperty("secondaryEmployeeId");
    await act(async () => finishPriceLookup());
  }
});

it("L8 keeps the secondary when a catalog refetch drops admission on the last step", async () => {
  mockUseVoucherPriceQuery = true;
  const queryClient = newWizardQueryClient();
  const oneProviderKey = voucherQueryKeys.voucherPriceInfos("B가1형", 2026);
  queryClient.setQueryData(voucherQueryKeys.voucherPriceInfos("B가2형", 2026), mockPrices["B가2형"]);
  queryClient.setQueryData(oneProviderKey, mockPrices["B가1형"]);
  getPrice.mockResolvedValueOnce({ data: [] });
  await open(unconfirmed(), queryClient);
  next();
  choose(field("type"), "B가1형");
  expectLockedSecondary();
  next();
  expect(screen.queryByLabelText("보조 제공인력 1")).not.toBeInTheDocument();
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: oneProviderKey, exact: true });
    // Deliver the refetch notification to the mounted form before saving.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(queryClient.getQueryData(oneProviderKey)).toEqual([]);
  save();
  expect(await saved()).not.toHaveProperty("secondaryEmployeeId");
});

it("a non-manager saves the first multi-baby allocation without a binding and without a record-check read", async () => {
  await open(unconfirmed({ serviceStatus: "active", bookingConfirmedAt: "2026-10-01" }));
  go(1);
  choose(fetalType(), "TWINS");
  choose(provider(1), "15");
  go(2);
  save();
  const body = await saved();
  expect(body).toMatchObject({ fetalType: "TWINS", babyCount: 2, expectedAllocationVersion: "opening-version" });
  expect(body).not.toHaveProperty("legacyRecordBinding");
  expect(screen.queryByText("이미 서비스 중인 고객의 아기별 기록지 배정은 PC 화면에서 해 주세요.")).not.toBeInTheDocument();
  expect(jest.mocked(api.get).mock.calls.some(([url]) => url.startsWith("/admin/service-records/client/"))).toBe(false);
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

describe("start-date retries with allocation", () => {
  beforeEach(() => {
    // The started question is shown only while the saved service is running.
    jest.useFakeTimers({
      now: new Date("2026-11-05T12:00:00+09:00"),
      doNotFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "queueMicrotask", "setImmediate", "clearImmediate", "nextTick"],
    });
  });
  afterEach(() => jest.useRealTimers());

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
