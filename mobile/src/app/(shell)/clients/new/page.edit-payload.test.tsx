import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createProblemDetails } from "@babyjamjam/shared";
import { createKrBusinessDayCalendar, KR_BUILTIN_HOLIDAYS } from "@babyjamjam/shared/utils/business-days";
import type { ClientEndDateChangePreview } from "@babyjamjam/shared/types/service-record";
import type { AxiosResponse } from "axios";
import { flushSync } from "react-dom";

import { TRIM_PRICING_CHANGE_MESSAGE } from "@/components/app/clients/end-date-change";
import { CALENDAR_CHANGED_FOR_SAVE_MESSAGE } from "@/hooks/calendar-save-message";
import { useBusinessDayCalendar, type RefreshForSaveResult } from "@/hooks/useBusinessDayCalendar";
import type { VoucherPriceInfo } from "@/hooks/useVoucherData";
import { useClientDialogStore } from "@/stores/client-dialog-store";
import { useClientWizardStore } from "@/stores/client-wizard-store";

import type { Client } from "@/lib/client/types";

import { clientsApi } from "@/features/clients/api/clients.api";

import NewClientPage from "./page";

const mockCreateClient = jest.fn();
const mockUpdateClient = jest.fn();
const mockPush = jest.fn();
const mockEmptyPrices: never[] = [];
let mockOutOfPocketPrices: Array<{ id: number; duration: number; fullPrice: string }> = [];
let mockOutOfPocketPriceError = false;
let mockOutOfPocketPricePending: { data?: undefined; isLoading?: boolean; isPaused?: boolean } | undefined;
let mockVoucherYears: number[] = [];
let mockVoucherPricesByYear: Record<number, VoucherPriceInfo[]> = {};
let mockVoucherLookupByYear: Record<number, { data?: VoucherPriceInfo[]; isLoading?: boolean; isPaused?: boolean; isError?: boolean }> = {};
const mockVoucherPriceRequest = jest.fn();
// A failed lookup, with no rows or with older ones: the lookup without a year or one type can be set on its own.
type MockLookup = { data?: VoucherPriceInfo[]; isError?: boolean; isLoading?: boolean };
let mockAllYearsOverride: MockLookup | undefined;
let mockLookupByType: Record<string, MockLookup> = {};
// A lookup without a year returns every mocked year's rows, and is not ready while one of them is not.
function mockAllYearsLookup() {
  const years = new Set([...Object.keys(mockVoucherPricesByYear), ...Object.keys(mockVoucherLookupByYear)].map(Number));
  const lookups = [...years].map((year) => ({
    year, ...(mockVoucherLookupByYear[year] ?? { data: mockVoucherPricesByYear[year] }),
  }));
  const isLoading = lookups.some((lookup) => lookup.isLoading);
  const isPaused = lookups.some((lookup) => lookup.isPaused);
  return {
    data: isLoading || isPaused
      ? undefined
      : lookups.flatMap(({ year, data }) => (data ?? []).map((row) => ({ ...row, year }))),
    isLoading,
    isPaused,
    isError: lookups.some((lookup) => lookup.isError),
  };
}
let mockSearchParams = new URLSearchParams();
let mockEditingClient: Client | undefined;

jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({
    data: { id: "staff", branchId: "branch-1", role: "staff", branchRole: "staff" },
    status: "success",
    fetchStatus: "idle",
    refetch: jest.fn(),
  }),
}));
jest.mock("@/hooks/useBusinessDayCalendar");

jest.mock("@/features/clients/api/clients.api", () => {
  const a = jest.requireActual("@/features/clients/api/clients.api");
  return { ...a, clientsApi: { ...a.clientsApi, previewEndDateChange: jest.fn() } };
});

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
  useSearchParams: () => mockSearchParams,
}));

jest.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: undefined }),
}));

jest.mock("@/hooks/useClients", () => ({
  useClient: () => ({ data: mockEditingClient }),
  useCreateClient: () => ({ isPending: false, mutateAsync: mockCreateClient }),
  useUpdateClient: () => ({ isPending: false, mutateAsync: mockUpdateClient }),
  useTerminateClient: () => ({ mutateAsync: jest.fn(), isPending: false, refreshAfterStale: jest.fn() }),
}));

jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({ data: [], isLoading: false, refetch: jest.fn() }),
}));

jest.mock("@/hooks/useVoucherData", () => ({
  useAllVoucherPrices: () => ({ data: mockEmptyPrices, isLoading: false, isFetching: false }),
  useOutOfPocketPriceInfos: () => ({
    data: mockOutOfPocketPrices, isLoading: false, isError: mockOutOfPocketPriceError, ...mockOutOfPocketPricePending,
  }),
  useVoucherPriceInfos: (type: string, year?: number) => {
    mockVoucherPriceRequest(type, year);
    if (mockLookupByType[type]) return mockLookupByType[type];
    if (year === undefined) return mockAllYearsOverride ?? mockAllYearsLookup();
    if (mockVoucherLookupByYear[year]) return mockVoucherLookupByYear[year];
    return { data: mockVoucherPricesByYear[year] ?? mockEmptyPrices, isLoading: false, isError: false };
  },
  useVoucherYears: () => ({ data: mockVoucherYears }),
}));

jest.mock("@/components/app/clients/EmployeeAutocomplete", () => ({
  EmployeeAutocomplete: () => null,
}));

jest.mock("@/components/app/employees/EmployeeFormDialog", () => ({
  EmployeeFormDialog: () => null,
}));

jest.mock("@/providers/LocaleProvider", () => ({
  useLocale: () => "ko",
}));

jest.mock("@/hooks/use-toast", () => ({
  toast: jest.fn(),
}));

jest.mock("@/hooks/use-navigation-pending", () => ({
  useNavigationPending: () => ({ isNavigationPending: false, startNavigation: jest.fn() }),
}));

jest.mock("@/lib/api/client", () => ({
  api: { get: jest.fn().mockResolvedValue({ data: { exists: false } }) },
}));

jest.mock("@/services/api", () => ({
  eformsignApi: { getDocument: jest.fn() },
}));

jest.mock("@/lib/eformsign/client-prefill", () => ({
  buildClientEditPrefillFromEformsignDocument: () => ({}),
}));

const END_DATE_CHANGED_MESSAGE =
  "그동안 서비스 종료일이 바뀌어 저장하지 않았어요. 창을 닫고 다시 열어 최신 정보로 수정해 주세요.";

const field = (id: string) => document.getElementById(id) as HTMLInputElement;

// 2026-11-02 (Mon) .. 2026-11-13 (Fri) is 10 business days.
function makeClient(overrides: Partial<Client> = {}): Client {
  return {
    id: 7,
    name: "홍길동",
    birthday: "1990-01-01",
    dueDate: "2026-10-20",
    birthDate: null,
    address: "인천시 남동구",
    phone: "010-1234-5678",
    areaId: null,
    primaryEmployee: null,
    secondaryEmployee: null,
    type: null,
    duration: 10,
    fullPrice: "900000",
    grant: "0",
    actualPrice: "900000",
    startDate: "2026-11-02",
    endDate: "2026-11-13",
    careCenter: false,
    voucherClient: false,
    breastPump: false,
    serviceStatus: "pre_booking",
    eDocId: null,
    hasSigned: false,
    documentStatus: null,
    ...overrides,
  } as unknown as Client;
}

async function openEdit(client: Client) {
  mockSearchParams = new URLSearchParams("clientId=7");
  mockEditingClient = client;
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(<NewClientPage />);
  });
  await waitFor(() => expect(useClientWizardStore.getState().name).toBe(client.name));
  return view;
}

const goToStep = (step: number) => act(() => useClientWizardStore.getState().setCurrentStep(step));
const save = () => fireEvent.click(screen.getByRole("button", { name: "저장" }));
const calledDto = () => mockUpdateClient.mock.calls[0]?.[0]?.dto;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  mockOutOfPocketPriceError = false;
  mockOutOfPocketPricePending = undefined;
  mockVoucherYears = [];
  mockVoucherPricesByYear = {};
  mockVoucherLookupByYear = {};
  mockAllYearsOverride = undefined;
  mockLookupByType = {};
  mockVoucherPriceRequest.mockClear();
});

describe("mobile client wizard voucher lookup before save", () => {
  const type = "A가1형";
  const prices2026 = { fullPrice: "100000", grant: "50000", actualPrice: "50000" };
  const prices2027 = { fullPrice: "120000", grant: "60000", actualPrice: "60000" };
  const emptyPrices = { fullPrice: "", grant: "", actualPrice: "" };
  const row2026 = { id: 1, type, duration: "5", ...prices2026 };
  const row2027 = { id: 2, type, duration: "5", ...prices2027 };
  const draft = {
    name: "홍길동", phone: "010-1234-5678", address: "인천시 남동구",
    birthday: "1990-01-01", voucherClient: true, type, duration: 5,
    startDate: "2026-12-28", endDate: "2027-01-05", currentStep: 2,
  };
  const registerButton = () => screen.getByRole("button", { name: "등록" });
  const moveStart = () => fireEvent.change(field("startDate"), { target: { value: "2027-01-04" } });
  const state = useClientWizardStore.getState;
  const calendarHook = jest.mocked(useBusinessDayCalendar);
  const preview = jest.mocked(clientsApi.previewEndDateChange);
  const originalCalendar = calendarHook();
  const noDecision = {
    data: {
      kind: "NONE",
      decisionKey: null,
      period: {
        before: { startDate: draft.startDate, endDate: draft.endDate },
        after: { startDate: draft.startDate, endDate: "2027-01-06" },
      },
      sessionCount: null,
      refusal: null,
      preview: null,
    },
  } as AxiosResponse<ClientEndDateChangePreview>;

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date("2026-12-22T12:00:00.000Z") });
    mockSearchParams = new URLSearchParams();
    mockEditingClient = undefined;
    mockCreateClient.mockReset().mockResolvedValue({ id: 7 });
    mockUpdateClient.mockReset().mockResolvedValue({ id: 7 });
    mockVoucherYears = [2027, 2026];
    mockVoucherPricesByYear = { 2026: [row2026], 2027: [row2027] };
    mockVoucherLookupByYear[2027] = { isLoading: true };
    preview.mockReset().mockResolvedValue(noDecision);
  });

  afterEach(() => {
    calendarHook.mockReturnValue(originalCalendar);
    useClientDialogStore.getState().reset();
    jest.useRealTimers();
  });

  function deferCalendarRefresh() {
    const refresh = deferred<RefreshForSaveResult>();
    const refreshForSave = jest.fn(() => refresh.promise);
    calendarHook.mockReturnValue({ ...originalCalendar, refreshForSave });
    return {
      refreshForSave,
      finish: () => act(async () => refresh.resolve({ ok: true, calendar: originalCalendar.calendar, changed: false })),
    };
  }

  async function openCreate() {
    const view = render(<NewClientPage />);
    await act(async () => { useClientWizardStore.setState(draft); });
    expect(state()).toMatchObject(prices2026);
    return view;
  }

  it("registers a new client without service details from the previous cached draft", async () => {
    const previous = await openCreate();
    previous.unmount();
    render(<NewClientPage />);

    expect(state()).toMatchObject({
      type: "", duration: null, startDate: "", endDate: "", voucherClient: false, ...emptyPrices,
    });
    await act(async () => {
      useClientWizardStore.setState({
        name: draft.name, birthday: draft.birthday, phone: draft.phone, address: draft.address, currentStep: 2,
      });
    });
    fireEvent.click(registerButton());
    await waitFor(() => expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining({
      type: null, duration: null, startDate: null, endDate: null, fullPrice: null, grant: "0", actualPrice: null,
    })));
  });

  it("discards an inferred duration from a previous draft when its price row becomes cached", async () => {
    mockVoucherLookupByYear[2026] = { isLoading: true };
    const previous = render(<NewClientPage />);
    act(() => useClientWizardStore.setState({ ...draft, ...prices2026, duration: null, pricesManuallyEdited: true }));
    expect(state().duration).toBeNull();
    previous.unmount();
    delete mockVoucherLookupByYear[2026];

    render(<NewClientPage />);

    expect(state()).toMatchObject({ type: "", duration: null, ...emptyPrices });
  });

  it("discards an automatic end date from a previous draft that was waiting for the calendar", async () => {
    calendarHook.mockReturnValue({ ...originalCalendar, ready: false });
    const previous = render(<NewClientPage />);
    act(() => useClientWizardStore.setState({ ...draft, endDate: "" }));
    expect(state().endDate).toBe("");
    previous.unmount();
    calendarHook.mockReturnValue(originalCalendar);

    render(<NewClientPage />);

    expect(state()).toMatchObject({ startDate: "", endDate: "", duration: null });
  });

  it("keeps matching prefilled price drivers and the supplied amounts and end date", () => {
    const previous = render(<NewClientPage />);
    act(() => useClientWizardStore.setState(draft));
    previous.unmount();
    useClientDialogStore.getState().setPrefillClient({ ...draft, ...prices2027 });

    render(<NewClientPage />);

    expect(state()).toMatchObject({
      type, duration: draft.duration, startDate: draft.startDate, endDate: draft.endDate, ...prices2027,
    });
  });

  it("fills a prefilled client with a cached row shared by the previous draft", async () => {
    const previous = await openCreate();
    previous.unmount();
    useClientDialogStore.getState().setPrefillClient({ ...draft, startDate: "2026-12-29" });

    render(<NewClientPage />);

    expect(state()).toMatchObject({
      type, duration: draft.duration, startDate: "2026-12-29", endDate: draft.endDate, ...prices2026,
    });
  });

  it("keeps missing prices empty when hydrating a cut client with the previous draft's service selection", async () => {
    const previous = await openCreate();
    previous.unmount();

    await openEdit(makeClient({
      ...draft, name: "수정 고객", originalDuration: 10, fullPrice: null, grant: null, actualPrice: null,
    }));

    expect(state()).toMatchObject({ type, duration: draft.duration, ...emptyPrices });
  });

  it("keeps a prefilled duration when the same prices inferred a duration for the previous draft", () => {
    mockVoucherLookupByYear[2026] = { isLoading: true };
    const previous = render(<NewClientPage />);
    act(() => useClientWizardStore.setState({ ...draft, ...prices2026, duration: null, pricesManuallyEdited: true }));
    expect(state().duration).toBeNull();
    previous.unmount();
    delete mockVoucherLookupByYear[2026];
    mockVoucherPricesByYear[2026] = [row2026, { ...row2026, id: 3, duration: "10", ...prices2027 }];
    useClientDialogStore.getState().setPrefillClient({ ...draft, ...prices2026, duration: 10 });

    render(<NewClientPage />);

    expect(state()).toMatchObject({ type, duration: 10, ...prices2026 });
  });

  it("calculates a prefilled end date with its own service days", () => {
    calendarHook.mockReturnValue({ ...originalCalendar, ready: false });
    const previous = render(<NewClientPage />);
    const period = { startDate: "2026-12-15", endDate: "" };
    act(() => useClientWizardStore.setState({ ...draft, ...period, allowSaturdayService: false }));
    expect(state().endDate).toBe("");
    previous.unmount();
    calendarHook.mockReturnValue(originalCalendar);
    useClientDialogStore.getState().setPrefillClient({ ...draft, ...period, allowSaturdayService: true });

    render(<NewClientPage />);

    expect(state()).toMatchObject({ allowSaturdayService: true, endDate: "2026-12-19" });
  });

  it("locks all three price inputs while the 2027 lookup is paused and unlocks them when rows arrive", async () => {
    const view = await openCreate();
    mockVoucherLookupByYear[2027] = { isPaused: true };
    moveStart();
    expect(registerButton()).toBeDisabled();
    fireEvent.click(registerButton());
    expect(mockCreateClient).not.toHaveBeenCalled();

    goToStep(1);
    const amountFields = ["fullPrice", "grant", "actualPrice"];
    for (const id of amountFields) {
      expect(field(id)).toBeDisabled();
      expect(field(id)).toHaveValue("");
    }

    delete mockVoucherLookupByYear[2027];
    view.rerender(<NewClientPage />);
    for (const [index, id] of amountFields.entries()) {
      expect(field(id)).toBeEnabled();
      expect(field(id)).toHaveValue(["120,000", "60,000", "60,000"][index]);
    }
    goToStep(2);
    expect(registerButton()).toBeEnabled();
  });

  it.each([false, true])("locks the support and copay while 2027 prices load (lookup fails: %s)", async (fails) => {
    const view = await openCreate();
    moveStart();
    goToStep(1);

    for (const id of ["grant", "actualPrice"]) {
      expect(field(id)).toBeDisabled();
      expect(field(id)).toHaveValue("");
    }

    if (fails) mockVoucherLookupByYear[2027] = { isError: true };
    else delete mockVoucherLookupByYear[2027];
    view.rerender(<NewClientPage />);
    for (const id of ["grant", "actualPrice"]) {
      expect(field(id)).toBeEnabled();
      expect(field(id)).toHaveValue(fails ? "" : "60,000");
    }
  });

  it.each([
    ["loading", { isLoading: true }],
    ["paused", { isPaused: true }],
  ])("waits for a %s 2027 lookup before registering the 2027 prices", async (_lookup, result) => {
    const view = await openCreate();
    mockVoucherLookupByYear[2027] = result;
    moveStart();
    expect(registerButton()).toBeDisabled();
    fireEvent.click(registerButton());
    expect(mockCreateClient).not.toHaveBeenCalled();

    delete mockVoucherLookupByYear[2027];
    view.rerender(<NewClientPage />);
    fireEvent.click(registerButton());
    await waitFor(() => expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining(prices2027)));
  });

  it.each(["failed", "missing duration"])("clears 2026 prices after a %s 2027 lookup in create mode", async (result) => {
    const view = await openCreate();
    moveStart();
    if (result === "failed") mockVoucherLookupByYear[2027] = { isError: true };
    else {
      delete mockVoucherLookupByYear[2027];
      mockVoucherPricesByYear[2027] = [{ ...row2027, ...prices2026, duration: "10" }];
    }
    view.rerender(<NewClientPage />);
    expect(state()).toMatchObject(emptyPrices);
    expect(state().duration).toBe(5);
    expect(registerButton()).toBeEnabled();
    fireEvent.click(registerButton());

    if (result === "failed") {
      expect(state().currentStep).toBe(1);
      expect(mockCreateClient).not.toHaveBeenCalled();
    } else {
      await waitFor(() => expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining({
        fullPrice: null, grant: null, actualPrice: null,
      })));
    }
  });

  it("keeps hand-edited prices through loading and failure and sends them after the type is confirmed", async () => {
    const view = await openCreate();
    goToStep(1);
    fireEvent.change(field("fullPrice"), { target: { value: "130000" } });
    goToStep(2);
    moveStart();
    expect(registerButton()).toBeEnabled();
    expect(state().fullPrice).toBe("130000");

    mockVoucherLookupByYear[2027] = { isError: true };
    view.rerender(<NewClientPage />);
    expect(state().fullPrice).toBe("130000");

    delete mockVoucherLookupByYear[2027];
    view.rerender(<NewClientPage />);
    fireEvent.click(registerButton());
    await waitFor(() => expect(mockCreateClient).toHaveBeenCalledWith(expect.objectContaining({
      ...prices2026, fullPrice: "130000",
    })));
  });

  it("clears 2026 prices from a pending draft restored after remount with a failed lookup", async () => {
    const view = await openCreate();
    moveStart();
    const pendingDraft = state();
    expect(pendingDraft).toMatchObject(prices2026);
    view.unmount();

    mockVoucherLookupByYear[2027] = { isError: true };
    render(<NewClientPage />);
    // Restore the draft after the wizard's normal initialization reset.
    await act(async () => { useClientWizardStore.setState(pendingDraft); });
    expect(state()).toMatchObject(emptyPrices);
    fireEvent.click(registerButton());
    expect(mockCreateClient).not.toHaveBeenCalled();
  });

  function voucherEdit(amounts: Partial<Client> = { fullPrice: null, grant: null, actualPrice: null }) {
    return openEdit(makeClient({
      voucherClient: true, type, duration: 5, startDate: "2026-12-28", endDate: "2027-01-05", ...amounts,
    }));
  }


  describe("repricing stored voucher amounts", () => {
    const keys = ["fullPrice", "grant", "actualPrice"] as const;
    const button = () => screen.getByRole("button", { name: "저장" });
    const editStart = async (date: string) => {
      goToStep(2);
      await act(async () => { fireEvent.change(field("startDate"), { target: { value: date } }); });
    };
    const checkAmounts = (amounts: typeof prices2026) => {
      goToStep(1);
      for (const key of keys) {
        const amount = amounts[key].replace(/,/g, "");
        expect(field(key)).toHaveValue(amount ? Number(amount).toLocaleString("ko-KR") : "");
      }
    };
    const submitEdit = async () => {
      goToStep(2);
      save();
      await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    };
    const expectNoPrices = () => {
      for (const key of keys) expect(calledDto()).not.toHaveProperty(key);
    };

    beforeEach(() => {
      jest.setSystemTime(new Date("2026-12-23T12:00:00.000Z"));
      delete mockVoucherLookupByYear[2027];
      mockPush.mockClear();
    });

    const opening2027 = { ...prices2027, startDate: "2027-01-04", endDate: "2027-01-08" };

    it("keeps stored amounts editable and omits prices when the start date is cleared", async () => {
      await voucherEdit(opening2027);
      await editStart("");
      expect(field("endDate")).toHaveValue(opening2027.endDate);
      checkAmounts(prices2027);
      for (const key of keys) expect(field(key)).toBeEnabled();
      await submitEdit();
      expect(calledDto()).toMatchObject({ startDate: null });
      expectNoPrices();
    });

    it("keeps stored amounts when the start year has no price table", async () => {
      await voucherEdit(opening2027);
      await editStart("2028-01-03");
      expect(field("startDate")).toHaveValue("2028-01-03");
      checkAmounts(prices2027);
    });

    it("reprices and saves the amounts after clearing the start and picking a priced year", async () => {
      await voucherEdit(opening2027);
      await editStart("");
      await editStart("2026-12-28");
      checkAmounts(prices2026);
      await submitEdit();
      expect(calledDto()).toMatchObject({ startDate: "2026-12-28", ...prices2026 });
    });

    it.each([prices2026, { fullPrice: "100,000", grant: "50,000", actualPrice: "50,000" }])(
      "reprices a new start year and saves its date and amounts together (%j)", async (stored) => {
        await voucherEdit(stored);
        await editStart("2027-01-04");
        checkAmounts(prices2027);
        expect(screen.getByText("자동입력")).toBeInTheDocument();
        await submitEdit();
        expect(calledDto()).toMatchObject({ startDate: "2027-01-04", ...prices2027 });
      },
    );

    it("sends all three amounts even when one is equal in the two years", async () => {
      const next = { ...row2027, grant: prices2026.grant };
      mockVoucherPricesByYear[2027] = [next];
      await voucherEdit(prices2026);
      await editStart("2027-01-04");
      await submitEdit();
      expect(calledDto()).toMatchObject({ startDate: "2027-01-04", ...prices2027, grant: next.grant });
    });

    it("keeps all three stored amounts when one differs from the opening table", async () => {
      const custom = { ...prices2026, grant: "42000" };
      await voucherEdit(custom);
      await editStart("2027-01-04");
      checkAmounts(custom);
      expect(screen.queryByText("자동입력")).not.toBeInTheDocument();
      await submitEdit();
      expectNoPrices();
    });

    it.each(["fullPrice", "actualPrice"] as const)("keeps all stored amounts when only %s differs", async (key) => {
      const custom = { ...prices2026, [key]: "42000" };
      await voucherEdit(custom);
      await editStart("2027-01-04");
      checkAmounts(custom);
      await submitEdit();
      expect(calledDto()).toMatchObject({ startDate: "2027-01-04" });
      expectNoPrices();
    });

    it("shows and saves the picked duration and its prices after repricing", async () => {
      const tenDayPrices = { fullPrice: "240000", grant: "110000", actualPrice: "130000" };
      mockVoucherPricesByYear[2027] = [row2027, { id: 3, type, duration: "10", ...tenDayPrices }];
      await voucherEdit(prices2026);
      await editStart("2027-01-04");
      checkAmounts(prices2027);
      fireEvent.change(field("duration"), { target: { value: "10" } });
      expect(field("duration")).toHaveValue("10");
      checkAmounts(tenDayPrices);
      await submitEdit();
      expect(calledDto()).toMatchObject({ startDate: "2027-01-04", duration: 10, ...tenDayPrices });
    });

    it.each([false, true])("keeps the displayed amounts at the first manual edit (repriced: %s)", async (repriced) => {
      await voucherEdit(prices2026);
      if (repriced) await editStart("2027-01-04");
      checkAmounts(repriced ? prices2027 : prices2026);
      fireEvent.change(field("fullPrice"), { target: { value: "140000" } });
      await editStart(repriced ? "2026-12-28" : "2027-01-04");
      const custom = { ...(repriced ? prices2027 : prices2026), fullPrice: "140000" };
      checkAmounts(custom);
      await submitEdit();
      expect(calledDto()).toMatchObject(repriced ? custom : { fullPrice: custom.fullPrice });
      if (!repriced) {
        expect(calledDto()).not.toHaveProperty("grant");
        expect(calledDto()).not.toHaveProperty("actualPrice");
      }
    });

    it("restores opening amounts when the start moves back to its opening year", async () => {
      await voucherEdit(prices2026);
      await editStart("2027-01-04");
      checkAmounts(prices2027);
      await editStart("2026-12-28");
      checkAmounts(prices2026);
      await submitEdit();
      expectNoPrices();
    });

    it("waits for the new lookup without losing the stored amounts", async () => {
      mockVoucherLookupByYear[2027] = { isLoading: true };
      const view = await voucherEdit(prices2026);
      await editStart("2027-01-04");
      checkAmounts({ fullPrice: "", grant: "", actualPrice: "" });
      for (const key of keys) expect(field(key)).toBeDisabled();
      goToStep(2);
      expect(button()).toBeDisabled();
      save();
      expect(mockUpdateClient).not.toHaveBeenCalled();

      delete mockVoucherLookupByYear[2027];
      view.rerender(<NewClientPage />);
      await submitEdit();
      expect(calledDto()).toMatchObject({ startDate: "2027-01-04", ...prices2027 });
    });

    it.each(["failed", "missing duration"])("saves the date without price after a %s new lookup", async (lookup) => {
      const otherDuration = { ...row2027, ...prices2026, duration: "10" };
      if (lookup === "failed") mockVoucherLookupByYear[2027] = { isError: true, data: [row2027] };
      else mockVoucherPricesByYear[2027] = [otherDuration];
      await voucherEdit(prices2026);
      await editStart("2027-01-04");
      checkAmounts(prices2026);
      await submitEdit();
      expect(calledDto()).toMatchObject({ startDate: "2027-01-04", duration: 5 });
      expectNoPrices();
    });

    it.each([false, true])("waits for the opening lookup before saving (fails: %s)", async (fails) => {
      mockVoucherLookupByYear[2026] = { isPaused: true };
      const view = await voucherEdit(prices2026);
      await editStart("2027-01-04");
      checkAmounts({ fullPrice: "", grant: "", actualPrice: "" });
      for (const key of keys) expect(field(key)).toBeDisabled();
      goToStep(2);
      expect(button()).toBeDisabled();
      save();
      expect(mockUpdateClient).not.toHaveBeenCalled();

      if (fails) mockVoucherLookupByYear[2026] = { isError: true, data: [row2026] };
      else delete mockVoucherLookupByYear[2026];
      view.rerender(<NewClientPage />);
      checkAmounts(fails ? prices2026 : prices2027);
      await submitEdit();
      expect(calledDto()).toMatchObject({ startDate: "2027-01-04" });
      if (fails) expectNoPrices();
      else expect(calledDto()).toMatchObject(prices2027);
    });

    it("keeps the new year amounts through the server start-date confirmation", async () => {
      mockUpdateClient.mockRejectedValueOnce({
        response: { status: 409, data: {
          ...createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: "repricing-start-date-lock" }),
          startDateLock: { serviceStarted: false, recordedSessionCount: 3 },
        } },
      });
      await voucherEdit(prices2026);
      await editStart("2027-01-04");
      await submitEdit();
      const modal = await screen.findByRole("dialog", { name: "제공기록지 회차 처리" });
      expect(calledDto()).toMatchObject({ startDate: "2027-01-04", ...prices2027 });
      fireEvent.click(within(modal).getByRole("button", { name: "모두 옮기기" }));
      await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(2));
      expect(mockUpdateClient.mock.calls[1][0].dto).toEqual({ ...calledDto(), startDateChangeMode: "MOVE" });
    });

    it("invalidates a repriced save if the table amounts change during the calendar check", async () => {
      const calendarRefresh = deferCalendarRefresh();
      const view = await voucherEdit(prices2026);
      await editStart("2027-01-04");
      save();
      expect(calendarRefresh.refreshForSave).toHaveBeenCalledTimes(1);
      mockVoucherPricesByYear[2027] = [{ ...row2027, fullPrice: "130000" }];
      view.rerender(<NewClientPage />);
      await calendarRefresh.finish();
      expect(mockUpdateClient).not.toHaveBeenCalled();
    });

    it("invalidates a repriced save if the year changes during the calendar check", async () => {
      const refresh = deferCalendarRefresh();
      await voucherEdit(prices2026);
      await editStart("2027-01-04");
      save();
      expect(refresh.refreshForSave).toHaveBeenCalledTimes(1);
      await editStart("2026-12-29");
      await refresh.finish();
      expect(mockUpdateClient).not.toHaveBeenCalled();
    });

    it("does not send the old start date when the draft changes within the same repricing year", async () => {
      const refresh = deferCalendarRefresh();
      await voucherEdit(prices2026);
      await editStart("2027-01-04");
      save();
      expect(refresh.refreshForSave).toHaveBeenCalledTimes(1);

      await editStart("2027-01-05");
      await refresh.finish();

      expect(mockUpdateClient).not.toHaveBeenCalled();
      expect(field("startDate")).toHaveValue("2027-01-05");
    });

    async function reopenFirstClient(view: ReturnType<typeof render>) {
      const first = mockEditingClient;
      mockSearchParams = new URLSearchParams("clientId=8");
      mockEditingClient = makeClient({ id: 8, name: "두 번째 고객" });
      view.rerender(<NewClientPage />);
      await waitFor(() => expect(field("name")).toHaveValue("두 번째 고객"));

      mockSearchParams = new URLSearchParams("clientId=7");
      mockEditingClient = first;
      view.rerender(<NewClientPage />);
      await waitFor(() => expect(field("name")).toHaveValue(first?.name));
      fireEvent.change(field("address"), { target: { value: "새 세션 주소" } });
      goToStep(2);
    }

    it("does not send the first save after its calendar check returns to a reopened client", async () => {
      const refresh = deferCalendarRefresh();
      const view = await voucherEdit(prices2026);
      fireEvent.change(field("address"), { target: { value: "이전 세션 주소" } });
      goToStep(2);
      save();
      expect(refresh.refreshForSave).toHaveBeenCalledTimes(1);

      await reopenFirstClient(view);
      await refresh.finish();

      expect(mockUpdateClient).not.toHaveBeenCalled();
      expect(mockPush).not.toHaveBeenCalled();
      expect(state()).toMatchObject({ address: "새 세션 주소", currentStep: 2 });
    });

    it("does not navigate away from a reopened client when its first save succeeds", async () => {
      const answer = deferred<{ id: number }>();
      mockUpdateClient.mockReturnValueOnce(answer.promise);
      const view = await voucherEdit(prices2026);
      await editStart("2027-01-04");
      await submitEdit();
      expect(calledDto()).toMatchObject({ startDate: "2027-01-04", ...prices2027 });

      await reopenFirstClient(view);
      await act(async () => answer.resolve({ id: 7 }));

      expect(mockUpdateClient).toHaveBeenCalledTimes(1);
      expect(mockPush).not.toHaveBeenCalled();
      expect(state()).toMatchObject({ address: "새 세션 주소", startDate: draft.startDate, currentStep: 2 });
    });

    it("does not navigate away from a reopened client when its first start-date retry succeeds", async () => {
      const answer = deferred<{ id: number }>();
      mockUpdateClient.mockRejectedValueOnce({
        response: { status: 409, data: {
          ...createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: "reopened-start-date-retry" }),
          startDateLock: { serviceStarted: false, recordedSessionCount: 3 },
        } },
      }).mockReturnValueOnce(answer.promise);
      const view = await voucherEdit(prices2026);
      await editStart("2027-01-04");
      await submitEdit();
      const modal = within(await screen.findByRole("dialog", { name: "제공기록지 회차 처리" }));
      fireEvent.click(modal.getByRole("button", { name: "모두 옮기기" }));
      await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(2));
      expect(mockUpdateClient.mock.calls[1][0].dto).toMatchObject({
        startDate: "2027-01-04", startDateChangeMode: "MOVE", ...prices2027,
      });

      await reopenFirstClient(view);
      await act(async () => answer.resolve({ id: 7 }));

      expect(mockUpdateClient).toHaveBeenCalledTimes(2);
      expect(mockPush).not.toHaveBeenCalled();
      expect(state()).toMatchObject({ address: "새 세션 주소", startDate: draft.startDate, currentStep: 2 });
    });

    it("shows repriced amounts in the contract and record confirmation and sends them on approval", async () => {
      await voucherEdit({ ...prices2026, documentStatus: "completed", serviceRecordCompleted: true });
      await editStart("2027-01-04");
      save();
      const modal = within(await screen.findByRole("dialog", { name: "확인이 필요해요" }));
      expect(modal.getByText("계약서와 달라지는 수정 사항")).toBeInTheDocument();
      expect(modal.getByText("제공기록지와 달라지는 수정 사항")).toBeInTheDocument();
      expect(modal.getByText("120,000원")).toBeInTheDocument();
      expect(mockUpdateClient).not.toHaveBeenCalled();
      fireEvent.click(modal.getByRole("button", { name: "수정" }));
      await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
      expect(calledDto()).toMatchObject({ startDate: "2027-01-04", ...prices2027 });
    });

    it("will not retry remembered amounts after the new lookup fails", async () => {
      mockUpdateClient.mockRejectedValueOnce({
        response: { status: 409, data: {
          ...createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: "repricing-stale-retry" }),
          startDateLock: { serviceStarted: false, recordedSessionCount: 3 },
        } },
      });
      const view = await voucherEdit(prices2026);
      await editStart("2027-01-04");
      await submitEdit();
      const modal = await screen.findByRole("dialog", { name: "제공기록지 회차 처리" });
      mockVoucherLookupByYear[2027] = { isError: true };
      view.rerender(<NewClientPage />);
      await act(async () => { fireEvent.click(within(modal).getByRole("button", { name: "모두 옮기기" })); });
      expect(mockUpdateClient).toHaveBeenCalledTimes(1);
      checkAmounts(prices2026);
      goToStep(2);
      save();
      await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(2));
      const second = mockUpdateClient.mock.calls[1][0].dto;
      expect(second).toMatchObject({ startDate: "2027-01-04" });
      for (const key of keys) expect(second).not.toHaveProperty(key);
    });

    describe("across price years", () => {
      const tenDays2025 = { fullPrice: "1,800,000", grant: "1,000,000", actualPrice: "800,000" };
      const tenDays2026 = { fullPrice: "2000000", grant: "1100000", actualPrice: "900000" };
      const tenDays2027 = { fullPrice: "2200000", grant: "1200000", actualPrice: "1000000" };
      const table = (year: number, amounts: typeof tenDays2026) => [{ id: year, type, duration: "10", ...amounts }];
      // The old rule filled amounts by the END date's year: a 2025 start holding the 2026 amounts.
      const lateStart = { duration: 10, startDate: "2025-12-20", endDate: "2026-01-06" };

      beforeEach(() => {
        mockVoucherYears = [2027, 2026, 2025];
        mockVoucherPricesByYear = {
          2025: table(2025, tenDays2025), 2026: table(2026, tenDays2026), 2027: table(2027, tenDays2027),
        };
      });

      it("re-prices next year's table amounts when the start date moves to another year", async () => {
        await voucherEdit({ ...lateStart, ...tenDays2026 });
        await editStart("2027-01-04");
        checkAmounts(tenDays2027);
        await submitEdit();
        expect(calledDto()).toMatchObject({ startDate: "2027-01-04", ...tenDays2027 });
      });

      it("keeps all three amounts that match no year's row", async () => {
        const custom = { ...tenDays2026, grant: "42000" };
        await voucherEdit({ ...lateStart, ...custom });
        await editStart("2027-01-04");
        checkAmounts(custom);
        await submitEdit();
        expect(calledDto()).toMatchObject({ startDate: "2027-01-04" });
        expectNoPrices();
      });

      it("keeps another year's table amounts when the start date moves within its year", async () => {
        await voucherEdit({ ...lateStart, ...tenDays2026 });
        await editStart("2025-12-27");
        checkAmounts(tenDays2026);
        await submitEdit();
        expect(calledDto()).toMatchObject({ startDate: "2025-12-27" });
        expectNoPrices();
      });

      it("restores the other year's table amounts when the start date moves back", async () => {
        await voucherEdit({ ...lateStart, ...tenDays2026 });
        await editStart("2027-01-04");
        checkAmounts(tenDays2027);
        await editStart("2025-12-20");
        checkAmounts(tenDays2026);
        await submitEdit();
        expectNoPrices();
      });

      const savedByEndYear = { duration: 10, startDate: "2026-12-24", endDate: "2027-01-08", ...tenDays2027 };

      it("keeps a later year's table amounts when the start date moves within its year", async () => {
        await voucherEdit(savedByEndYear);
        await editStart("2026-12-28");
        checkAmounts(tenDays2027);
        await submitEdit();
        expect(calledDto()).toMatchObject({ startDate: "2026-12-28" });
        expectNoPrices();
      });

      it("shows and sends the new year's row for a client already holding it under the old year", async () => {
        await voucherEdit(savedByEndYear);
        await editStart("2027-01-04");
        checkAmounts(tenDays2027);
        await submitEdit();
        expect(calledDto()).toMatchObject({ startDate: "2027-01-04", ...tenDays2027 });
      });

      it("locks the amounts and holds the save while the comparison rows load", async () => {
        mockVoucherLookupByYear[2026] = { isLoading: true };
        const view = await voucherEdit({ ...lateStart, ...tenDays2026 });
        await editStart("2027-01-04");
        checkAmounts({ fullPrice: "", grant: "", actualPrice: "" });
        for (const key of keys) expect(field(key)).toBeDisabled();
        goToStep(2);
        expect(button()).toBeDisabled();
        save();
        expect(mockUpdateClient).not.toHaveBeenCalled();

        delete mockVoucherLookupByYear[2026];
        view.rerender(<NewClientPage />);
        checkAmounts(tenDays2027);
        await submitEdit();
        expect(calledDto()).toMatchObject({ startDate: "2027-01-04", ...tenDays2027 });
      });

      const noDates = { duration: 10, startDate: null, endDate: null, ...tenDays2026 };

      it("re-prices a client without stored dates when the new start year's row differs", async () => {
        jest.setSystemTime(new Date("2027-01-05T12:00:00.000Z"));
        await voucherEdit(noDates);
        await editStart("2027-01-11");
        checkAmounts(tenDays2027);
        await submitEdit();
        expect(calledDto()).toMatchObject({ startDate: "2027-01-11", ...tenDays2027 });
      });

      it("keeps the amounts of a client without stored dates that are the new start year's own", async () => {
        jest.setSystemTime(new Date("2027-01-05T12:00:00.000Z"));
        await voucherEdit(noDates);
        await editStart("2026-12-28");
        checkAmounts(tenDays2026);
        await submitEdit();
        expect(calledDto()).toMatchObject({ startDate: "2026-12-28" });
        expectNoPrices();
      });
    });

    it.each([
      ["a cut client", { ...prices2026, originalDuration: 10 }],
      ["a self-pay client", { ...prices2026, voucherClient: false }],
    ])("does not reprice %s", async (kind, opening) => {
      await voucherEdit(opening);
      await editStart("2027-01-04");
      if (kind === "a cut client") checkAmounts(prices2026);
      await submitEdit();
      expect(calledDto()).toMatchObject({ startDate: "2027-01-04" });
      expectNoPrices();
    });

    it("keeps the existing table fill for an opening with no stored amounts", async () => {
      await voucherEdit();
      await editStart("2027-01-04");
      checkAmounts(prices2027);
      await submitEdit();
      expect(calledDto()).toMatchObject({ startDate: "2027-01-04", ...prices2027 });
    });

    it("saves an unrelated edit without sending any of the stored amounts", async () => {
      await voucherEdit(prices2026);
      fireEvent.change(field("address"), { target: { value: "인천시 연수구" } });
      await submitEdit();
      expect(calledDto()).toEqual({ address: "인천시 연수구" });
    });

    it("does not send amounts for a date change in the same lookup year", async () => {
      await voucherEdit(prices2026);
      await editStart("2026-12-29");
      checkAmounts(prices2026);
      await submitEdit();
      expect(calledDto()).toMatchObject({ startDate: "2026-12-29" });
      expectNoPrices();
    });

    it("clears repricing and manual price state when the route opens another client", async () => {
      const view = await voucherEdit(prices2026);
      await editStart("2027-01-04");
      checkAmounts(prices2027);
      fireEvent.change(field("fullPrice"), { target: { value: "140000" } });
      mockSearchParams = new URLSearchParams("clientId=8");
      mockEditingClient = makeClient({ ...draft, ...prices2026, id: 8, name: "이산모" });
      view.rerender(<NewClientPage />);
      await waitFor(() => expect(state()).toMatchObject({ name: "이산모", ...prices2026 }));
      checkAmounts(prices2026);
      await editStart("2027-01-04");
      checkAmounts(prices2027);
      await submitEdit();
      expect(mockUpdateClient).toHaveBeenCalledWith({ id: 8, dto: expect.objectContaining(prices2027) });
    });

    describe("says why a save did not go through and when prices could not be loaded", () => {
      const PRICE_CHANGED = "요금 정보가 바뀌었어요. 금액을 확인한 뒤 다시 저장해 주세요.";
      const LOAD_FAILED = "요금 정보를 불러오지 못했어요";
      const newRow2027 = { ...row2027, fullPrice: "130000" };
      const emptyAmounts = { fullPrice: null, grant: null, actualPrice: null };
      const slide = {
        ...noDecision,
        data: { ...noDecision.data, kind: "SLIDE", decisionKey: "preview-slide", sessionCount: 5 },
      } as AxiosResponse<ClientEndDateChangePreview>;
      const startDateLock = () => ({
        response: { status: 409, data: {
          ...createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: "price-changed-retry" }),
          startDateLock: { serviceStarted: false, recordedSessionCount: 3 },
        } },
      });
      const priceMessage = () => screen.queryByText(PRICE_CHANGED);
      const startDateNotice = () => {
        goToStep(2);
        return expect(field("startDate"));
      };
      const rerenderWith = async (view: ReturnType<typeof render>, rows: () => void) => {
        rows();
        await act(async () => { view.rerender(<NewClientPage />); });
      };
      const changeRows = (view: ReturnType<typeof render>) => rerenderWith(view, () => {
        mockVoucherPricesByYear[2027] = [newRow2027];
      });
      const editEndDate = async (date: string) => {
        goToStep(2);
        await act(async () => { fireEvent.change(field("endDate"), { target: { value: date } }); });
      };
      const expectDropped = () => {
        expect(mockUpdateClient).not.toHaveBeenCalled();
        expect(state().currentStep).toBe(2);
        expect(priceMessage()).toBeInTheDocument();
      };
      const expectSavedOnNextPress = async () => {
        expect(button()).toBeEnabled();
        await act(async () => { save(); });
        expect(mockUpdateClient).toHaveBeenCalledTimes(1);
        expect(priceMessage()).not.toBeInTheDocument();
      };
      const dialogGone = (name: string) => waitFor(
        () => expect(screen.queryByRole("dialog", { name })).not.toBeInTheDocument(),
      );

      it("says why when the price rows change during the calendar check and saves on the next press", async () => {
        const refresh = deferCalendarRefresh();
        const view = await voucherEdit(prices2026);
        await editStart("2027-01-04");
        save();
        await changeRows(view);
        await refresh.finish();

        expectDropped();
        await expectSavedOnNextPress();
        expect(calledDto()).toMatchObject({ startDate: "2027-01-04", fullPrice: "130000" });
      });

      it("does not leave an earlier calendar failure in the place of the price message", async () => {
        const answer = deferred<RefreshForSaveResult>();
        const refreshForSave = jest.fn<Promise<RefreshForSaveResult>, []>()
          .mockResolvedValueOnce({ ok: false })
          .mockReturnValueOnce(answer.promise);
        calendarHook.mockReturnValue({ ...originalCalendar, refreshForSave });
        const view = await voucherEdit(prices2026);
        await editStart("2027-01-04");
        await act(async () => { save(); });
        expect(screen.getByText("공휴일 정보를 불러오지 못했어요.")).toBeInTheDocument();

        save();
        await changeRows(view);
        await act(async () => answer.resolve({ ok: true, calendar: originalCalendar.calendar, changed: false }));

        expectDropped();
      });

      it("closes the service-period confirmation so that the message shows", async () => {
        const view = await voucherEdit(prices2026);
        await editStart("2027-01-04");
        // The stored period holds six business days, so seven differ from it and from the duration.
        await editEndDate("2027-01-12");
        save();
        const modal = await screen.findByRole("dialog", { name: "서비스 기간 확인" });
        const refresh = deferCalendarRefresh();
        view.rerender(<NewClientPage />);
        fireEvent.click(within(modal).getByRole("button", { name: "확인" }));
        expect(refresh.refreshForSave).toHaveBeenCalledTimes(1);
        await changeRows(view);
        await refresh.finish();

        await dialogGone("서비스 기간 확인");
        expectDropped();
      });

      it("says why when staff move the start date to another year during the calendar check", async () => {
        const refresh = deferCalendarRefresh();
        await voucherEdit(prices2026);
        await editStart("2027-01-04");
        save();
        await editStart("2026-12-29");
        await refresh.finish();

        expectDropped();
        await expectSavedOnNextPress();
        expect(calledDto()).toMatchObject({ startDate: "2026-12-29" });
      });

      it("says why when the list of price years arrives during the calendar check", async () => {
        mockVoucherYears = [];
        const refresh = deferCalendarRefresh();
        const view = await voucherEdit({ ...prices2026, startDate: "2025-12-29", endDate: "2026-01-06" });
        await editStart("2027-01-04");
        checkAmounts(prices2027);
        goToStep(2);
        save();
        await rerenderWith(view, () => { mockVoucherYears = [2027, 2026]; });
        await refresh.finish();

        expectDropped();
        await expectSavedOnNextPress();
        expect(calledDto()).toMatchObject({ startDate: "2027-01-04", ...prices2027 });
      });

      it.each(["address", "endDate"])("shows no price message when the %s is edited during the calendar check", async (id) => {
        const refresh = deferCalendarRefresh();
        await voucherEdit(prices2026);
        await editStart("2027-01-04");
        save();
        if (id === "address") {
          goToStep(0);
          fireEvent.change(field("address"), { target: { value: "인천시 연수구" } });
          goToStep(2);
        } else {
          await editEndDate("2027-01-12");
        }
        await refresh.finish();

        expect(mockUpdateClient).not.toHaveBeenCalled();
        expect(priceMessage()).not.toBeInTheDocument();
      });

      it("shows no price message when the form was left for another client during the calendar check", async () => {
        const refresh = deferCalendarRefresh();
        const view = await voucherEdit(prices2026);
        await editStart("2027-01-04");
        save();
        mockSearchParams = new URLSearchParams("clientId=8");
        mockEditingClient = makeClient({ id: 8, name: "두 번째 고객" });
        await changeRows(view);
        await waitFor(() => expect(state().name).toBe("두 번째 고객"));
        goToStep(2);
        await refresh.finish();

        expect(mockUpdateClient).not.toHaveBeenCalled();
        expect(priceMessage()).not.toBeInTheDocument();
      });

      it.each([false, true])("chooses between the calendar and price messages (prices changed too: %s)", async (both) => {
        const answer = deferred<RefreshForSaveResult>();
        calendarHook.mockReturnValue({ ...originalCalendar, refreshForSave: () => answer.promise });
        const view = await voucherEdit(prices2026);
        await editStart("2027-01-04");
        save();
        if (both) await changeRows(view);
        await act(async () => answer.resolve({ ok: true, calendar: originalCalendar.calendar, changed: true }));

        expect(mockUpdateClient).not.toHaveBeenCalled();
        expect(screen.queryByText(CALENDAR_CHANGED_FOR_SAVE_MESSAGE) !== null).toBe(!both);
        expect(priceMessage() !== null).toBe(both);
      });

      const LOAD_CALENDAR_FAILED = "공휴일 정보를 불러오지 못했어요.";
      const newAmounts = { fullPrice: "130000", grant: "60000", actualPrice: "60000" };

      it("moves the end date only on the press after the price one when both changed", async () => {
        const holiday = createKrBusinessDayCalendar([...KR_BUILTIN_HOLIDAYS, "2027-01-06"]);
        const answer = deferred<RefreshForSaveResult>();
        const refreshForSave = jest.fn<Promise<RefreshForSaveResult>, []>()
          .mockReturnValueOnce(answer.promise)
          .mockResolvedValue({ ok: true, calendar: holiday, changed: false });
        calendarHook.mockReturnValue({ ...originalCalendar, refreshForSave });
        const view = await voucherEdit(prices2026);
        await editStart("2027-01-04");
        const endDate = field("endDate").value;

        save();
        await changeRows(view);
        await act(async () => answer.resolve({ ok: true, calendar: holiday, changed: true }));

        expect(field("endDate")).toHaveValue(endDate);
        expect(screen.queryByText(CALENDAR_CHANGED_FOR_SAVE_MESSAGE)).not.toBeInTheDocument();
        expectDropped();

        await act(async () => { save(); });
        const movedEndDate = field("endDate").value;
        expect(movedEndDate > endDate).toBe(true);
        expect(screen.getByText(CALENDAR_CHANGED_FOR_SAVE_MESSAGE)).toBeInTheDocument();
        expect(priceMessage()).not.toBeInTheDocument();
        expect(mockUpdateClient).not.toHaveBeenCalled();

        await submitEdit();
        expect(calledDto()).toMatchObject({ startDate: "2027-01-04", endDate: movedEndDate, ...newAmounts });
      });

      it("shows the price message when the calendar check failed and the rows changed during it", async () => {
        const answer = deferred<RefreshForSaveResult>();
        const refreshForSave = jest.fn<Promise<RefreshForSaveResult>, []>()
          .mockReturnValueOnce(answer.promise)
          .mockResolvedValue({ ok: true, calendar: originalCalendar.calendar, changed: false });
        calendarHook.mockReturnValue({ ...originalCalendar, refreshForSave });
        const view = await voucherEdit(prices2026);
        await editStart("2027-01-04");
        goToStep(2);

        save();
        await changeRows(view);
        await act(async () => answer.resolve({ ok: false }));

        expect(screen.getByText(PRICE_CHANGED)).toBeVisible();
        expect(screen.queryByText(LOAD_CALENDAR_FAILED)).not.toBeInTheDocument();
        checkAmounts(newAmounts);
        expect(mockUpdateClient).not.toHaveBeenCalled();

        // Staff have seen the sentence over the new amounts, so this press saves them.
        await submitEdit();
        expect(calledDto()).toMatchObject({ startDate: "2027-01-04", ...newAmounts });
      });

      // The end-date question stays open while the price rows reload: only a row id moves, so the draft is the same.
      const reloadOpeningRow = (view: ReturnType<typeof render>) => rerenderWith(view, () => {
        mockVoucherPricesByYear[2026] = [{ ...row2026, id: 3 }];
      });
      const answerRefreshWith = (view: ReturnType<typeof render>, result: RefreshForSaveResult) => {
        calendarHook.mockReturnValue({ ...originalCalendar, refreshForSave: async () => result });
        view.rerender(<NewClientPage />);
      };

      it("says why after the end-date confirmation when the calendar check fails and the rows were reloaded under it", async () => {
        const { view, modal } = await openEndDateConfirmation();
        await reloadOpeningRow(view);
        answerRefreshWith(view, { ok: false });
        await confirmEndDate(modal);
        expect(screen.getByText(LOAD_CALENDAR_FAILED)).toBeInTheDocument();
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: "다시 시도" })); });

        expectDropped();
      });

      it("says why after the end-date confirmation when the calendar changed and the rows were reloaded under it", async () => {
        const { view, modal } = await openEndDateConfirmation();
        await reloadOpeningRow(view);
        answerRefreshWith(view, { ok: true, calendar: originalCalendar.calendar, changed: true });
        await confirmEndDate(modal);

        expectDropped();
      });

      it("says why after the end-date confirmation when the fresh calendar cannot reach the period and the rows were reloaded under it", async () => {
        preview.mockResolvedValue(slide);
        mockVoucherPricesByYear[2026] = [row2026, { ...row2026, id: 5, duration: "10" }];
        const view = await voucherEdit(emptyAmounts);
        // Changing the duration and back makes the end date the automatic one.
        goToStep(1);
        await act(async () => { fireEvent.change(field("duration"), { target: { value: "10" } }); });
        await act(async () => { fireEvent.change(field("duration"), { target: { value: "5" } }); });
        goToStep(2);
        save();
        const modal = await screen.findByRole("dialog", { name: "서비스 기간 변경" });
        await reloadOpeningRow(view);
        answerRefreshWith(view, {
          ok: true, calendar: createKrBusinessDayCalendar([], { supportedYears: [2025] }), changed: false,
        });
        await confirmEndDate(modal);
        expect(mockUpdateClient).not.toHaveBeenCalled();
        // The unsupported-year notice takes the same place; an end date typed by hand lifts it.
        await editEndDate("2027-01-06");

        expectDropped();
      });

      it("says why when the rows are reloaded between the end-date preview answer and the save", async () => {
        const answer = deferred<AxiosResponse<ClientEndDateChangePreview>>();
        preview.mockReturnValueOnce(answer.promise);
        const view = await voucherEdit(emptyAmounts);
        await editEndDate("2027-01-06");
        save();
        await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
        await act(async () => {
          answer.resolve(noDecision);
          // Commit the new lookup between the preview hook's check and save's continuation.
          await Promise.resolve();
          mockVoucherPricesByYear[2026] = [{ ...row2026, id: 3 }];
          flushSync(() => view.rerender(<NewClientPage />));
        });

        expectDropped();
      });

      it("shows the price message when the calendar check failed twice and the rows changed during the second", async () => {
        const answer = deferred<RefreshForSaveResult>();
        const refreshForSave = jest.fn<Promise<RefreshForSaveResult>, []>()
          .mockResolvedValueOnce({ ok: false })
          .mockReturnValueOnce(answer.promise);
        calendarHook.mockReturnValue({ ...originalCalendar, refreshForSave });
        const view = await voucherEdit(prices2026);
        await editStart("2027-01-04");
        await act(async () => { save(); });
        expect(screen.getByText(LOAD_CALENDAR_FAILED)).toBeInTheDocument();

        save();
        await changeRows(view);
        await act(async () => answer.resolve({ ok: false }));

        expectDropped();
      });

      // The automatic end date is asked about, and the price rows reload with the same amounts under the question.
      async function openAutoEndDateConfirmation() {
        preview.mockResolvedValue(slide);
        mockVoucherPricesByYear[2026] = [row2026, { ...row2026, id: 5, duration: "10" }];
        const view = await voucherEdit(emptyAmounts);
        goToStep(1);
        await act(async () => { fireEvent.change(field("duration"), { target: { value: "10" } }); });
        await act(async () => { fireEvent.change(field("duration"), { target: { value: "5" } }); });
        goToStep(2);
        save();
        const modal = await screen.findByRole("dialog", { name: "서비스 기간 변경" });
        await reloadOpeningRow(view);
        expect(field("endDate")).toHaveValue("2027-01-04");
        return { view, modal };
      }

      it("gives the calendar sentence when the confirmed end date moved under reloaded price rows", async () => {
        const { view, modal } = await openAutoEndDateConfirmation();
        const calendar = createKrBusinessDayCalendar([...KR_BUILTIN_HOLIDAYS, "2026-12-30", "2026-12-31"]);
        answerRefreshWith(view, { ok: true, calendar, changed: true });
        await confirmEndDate(modal);

        expect(field("endDate")).toHaveValue("2027-01-06");
        expect(screen.getByText(CALENDAR_CHANGED_FOR_SAVE_MESSAGE)).toBeInTheDocument();
        expect(priceMessage()).not.toBeInTheDocument();
        expect(mockUpdateClient).not.toHaveBeenCalled();

        answerRefreshWith(view, { ok: true, calendar, changed: false });
        save();
        expect(await screen.findByRole("dialog", { name: "서비스 기간 변경" })).toBeInTheDocument();
        expect(mockUpdateClient).not.toHaveBeenCalled();
      });

      it("gives the price sentence when the confirmed automatic end date did not move", async () => {
        const { view, modal } = await openAutoEndDateConfirmation();
        answerRefreshWith(view, { ok: true, calendar: originalCalendar.calendar, changed: true });
        await confirmEndDate(modal);

        expect(field("endDate")).toHaveValue("2027-01-04");
        expectDropped();
      });

      it("closes the start-date confirmation and says why when the prices changed under it", async () => {
        mockUpdateClient.mockRejectedValueOnce(startDateLock());
        const view = await voucherEdit(prices2026);
        await editStart("2027-01-04");
        await submitEdit();
        const modal = await screen.findByRole("dialog", { name: "제공기록지 회차 처리" });
        await changeRows(view);
        await act(async () => { fireEvent.click(within(modal).getByRole("button", { name: "모두 옮기기" })); });

        expect(mockUpdateClient).toHaveBeenCalledTimes(1);
        await dialogGone("제공기록지 회차 처리");
        expect(priceMessage()).toBeInTheDocument();
      });

      async function openEndDateConfirmation(client: Partial<Client> = emptyAmounts) {
        preview.mockResolvedValue(slide);
        const view = await voucherEdit(client);
        await editEndDate("2027-01-06");
        save();
        const modal = await screen.findByRole("dialog", { name: "서비스 기간 변경" });
        return { view, modal };
      }
      const changeOpeningRows = (view: ReturnType<typeof render>) => rerenderWith(view, () => {
        mockVoucherPricesByYear[2026] = [{ ...row2026, fullPrice: "110000" }];
      });
      const confirmEndDate = (modal: HTMLElement) => act(async () => {
        fireEvent.click(within(modal).getByRole("button", { name: "수정" }));
      });

      it("says why when the prices changed under the end-date change confirmation", async () => {
        const { view, modal } = await openEndDateConfirmation();
        await changeOpeningRows(view);
        await confirmEndDate(modal);

        expectDropped();
      });

      it("says why when the prices changed under the document confirmation of an end-date change", async () => {
        const { view, modal } = await openEndDateConfirmation({
          ...emptyAmounts, documentStatus: "completed", serviceRecordCompleted: true,
        });
        await confirmEndDate(modal);
        const documents = await screen.findByRole("dialog", { name: "확인이 필요해요" });
        await changeOpeningRows(view);
        await act(async () => { fireEvent.click(within(documents).getByRole("button", { name: "수정" })); });

        await dialogGone("확인이 필요해요");
        expectDropped();
      });

      it("says why when the price lookup went back to loading under that document confirmation", async () => {
        const { view, modal } = await openEndDateConfirmation({
          ...emptyAmounts, documentStatus: "completed", serviceRecordCompleted: true,
        });
        await confirmEndDate(modal);
        const documents = await screen.findByRole("dialog", { name: "확인이 필요해요" });
        await rerenderWith(view, () => { mockVoucherLookupByYear[2026] = { isLoading: true }; });
        await act(async () => { fireEvent.click(within(documents).getByRole("button", { name: "수정" })); });

        await dialogGone("확인이 필요해요");
        expectDropped();
      });

      it("says why when the prices change during the end-date preview", async () => {
        const answer = deferred<AxiosResponse<ClientEndDateChangePreview>>();
        preview.mockReturnValueOnce(answer.promise);
        const view = await voucherEdit(emptyAmounts);
        await editEndDate("2027-01-06");
        save();
        await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
        await changeOpeningRows(view);
        await act(async () => answer.resolve(noDecision));

        expectDropped();
      });

      it("says why when the prices change while a stale end-date decision is previewed again", async () => {
        const { view, modal } = await openEndDateConfirmation();
        const answer = deferred<AxiosResponse<ClientEndDateChangePreview>>();
        preview.mockReturnValueOnce(answer.promise);
        mockUpdateClient.mockRejectedValueOnce({ response: { status: 409, data: createProblemDetails({
          code: "CLIENT_END_DATE_CHANGE_STALE", requestId: "price-changed-stale",
        }) } });
        await confirmEndDate(modal);
        await waitFor(() => expect(preview).toHaveBeenCalledTimes(2));
        await changeOpeningRows(view);
        await act(async () => answer.resolve(slide));

        expect(mockUpdateClient).toHaveBeenCalledTimes(1);
        expect(priceMessage()).toBeInTheDocument();
      });

      it.each([
        ["no rows", undefined],
        ["older rows", [{ ...row2026, year: 2026 }, { ...row2027, year: 2027 }]],
      ])("shows the load failure at the start date when the comparison lookup fails with %s", async (_rows, data) => {
        mockAllYearsOverride = { isError: true, data };
        await voucherEdit(prices2026);
        await editStart("2027-01-04");

        startDateNotice().toHaveAccessibleDescription(LOAD_FAILED);
        expect(field("startDate")).toHaveAttribute("aria-invalid", "false");
        checkAmounts(prices2026);
        await submitEdit();
        expect(calledDto()).toMatchObject({ startDate: "2027-01-04" });
        expectNoPrices();
      });

      it.each([
        ["no rows", undefined],
        ["older rows", [row2027]],
      ])("shows the load failure at the start date when the new year's lookup fails with %s", async (_rows, data) => {
        mockAllYearsOverride = { data: [{ ...row2026, year: 2026 }, { ...row2027, year: 2027 }] };
        mockVoucherLookupByYear[2027] = { isError: true, data };
        await voucherEdit(prices2026);
        await editStart("2027-01-04");

        startDateNotice().toHaveAccessibleDescription(LOAD_FAILED);
        checkAmounts(prices2026);
        await submitEdit();
        expect(calledDto()).toMatchObject({ startDate: "2027-01-04" });
        expectNoPrices();
      });

      it("shows no notice for hand-changed stored amounts when only the new year's lookup failed", async () => {
        const custom = { fullPrice: "1234000", grant: "900000", actualPrice: "334000" };
        mockAllYearsOverride = { data: [{ ...row2026, year: 2026 }, { ...row2027, year: 2027 }] };
        mockVoucherLookupByYear[2027] = { isError: true };
        await voucherEdit(custom);
        await editStart("2027-01-04");

        startDateNotice().toHaveAccessibleDescription("");
        expect(screen.queryByText(LOAD_FAILED)).not.toBeInTheDocument();
        checkAmounts(custom);
        await submitEdit();
        expect(calledDto()).toMatchObject({ startDate: "2027-01-04" });
        expectNoPrices();
      });

      it.each([
        ["hand-changed", { fullPrice: "1234000", grant: "900000", actualPrice: "334000" }, ""],
        ["table-equal", prices2026, LOAD_FAILED],
      ])("shows the notice while the comparison lookup is pending, then by its answer, for %s stored amounts", async (_kind, stored, answeredNotice) => {
        mockAllYearsOverride = { isLoading: true };
        mockVoucherLookupByYear[2027] = { isError: true };
        const view = await voucherEdit(stored);
        await editStart("2027-01-04");

        startDateNotice().toHaveAccessibleDescription(LOAD_FAILED);
        checkAmounts(stored);

        await rerenderWith(view, () => {
          mockAllYearsOverride = { data: [{ ...row2026, year: 2026 }, { ...row2027, year: 2027 }] };
        });
        startDateNotice().toHaveAccessibleDescription(answeredNotice);
        checkAmounts(stored);
      });

      it("sends no prices for a save pressed while the comparison lookup is pending, with the notice shown", async () => {
        mockAllYearsOverride = { isLoading: true };
        mockVoucherLookupByYear[2027] = { isError: true };
        await voucherEdit(prices2026);
        await editStart("2027-01-04");

        startDateNotice().toHaveAccessibleDescription(LOAD_FAILED);
        await submitEdit();
        expect(calledDto()).toMatchObject({ startDate: "2027-01-04", endDate: "2027-01-11", duration: 5 });
        expectNoPrices();
      });

      it.each([5, null])("shows at the start date that the chosen type did not load (duration %s)", async (duration) => {
        mockVoucherLookupByYear[2026] = { isError: true };
        await voucherEdit({ ...emptyAmounts, duration });

        startDateNotice().toHaveAccessibleDescription(LOAD_FAILED);
        expect(screen.getByText(LOAD_FAILED)).toBeInTheDocument();
        expect(state()).toMatchObject(emptyPrices);
      });

      it("keeps a date validation message ahead of the load failure", async () => {
        mockVoucherLookupByYear[2026] = { isError: true };
        mockVoucherLookupByYear[2027] = { isError: true };
        await voucherEdit(emptyAmounts);
        startDateNotice().toHaveAccessibleDescription(LOAD_FAILED);
        await editStart("2026-13-40");

        startDateNotice().toHaveAccessibleDescription("존재하지 않는 날짜예요");
        expect(screen.queryByText(LOAD_FAILED)).not.toBeInTheDocument();
      });

      it("shows no notice for stored amounts when no start-year change is in play", async () => {
        mockVoucherLookupByYear[2026] = { isError: true };
        await voucherEdit(prices2026);

        startDateNotice().toHaveAccessibleDescription("");
      });

      it("shows the notice when staff change the type of stored amounts to one that did not load", async () => {
        mockLookupByType["A통합1형"] = { isError: true };
        await voucherEdit(prices2026);
        startDateNotice().toHaveAccessibleDescription("");
        goToStep(1);
        await act(async () => { fireEvent.change(field("type"), { target: { value: "A통합1형" } }); });

        startDateNotice().toHaveAccessibleDescription(LOAD_FAILED);
      });

      it("shows the notice when staff pick a price year that did not load for stored amounts", async () => {
        mockVoucherLookupByYear[2027] = { isError: true };
        await voucherEdit(prices2026);
        goToStep(1);
        await act(async () => { fireEvent.change(field("voucherYear"), { target: { value: "2027" } }); });

        startDateNotice().toHaveAccessibleDescription(LOAD_FAILED);
      });

      it("shows no notice for hand-typed amounts until they are thrown away", async () => {
        mockVoucherLookupByYear[2026] = { isError: true };
        await voucherEdit(emptyAmounts);
        goToStep(1);
        fireEvent.change(field("fullPrice"), { target: { value: "130000" } });
        startDateNotice().toHaveAccessibleDescription("");

        goToStep(1);
        fireEvent.click(screen.getByText("자부담 고객"));
        fireEvent.click(screen.getByText("바우처 고객"));
        await act(async () => { fireEvent.change(field("type"), { target: { value: type } }); });
        startDateNotice().toHaveAccessibleDescription(LOAD_FAILED);
      });

      it("shows the notice when staff empty stored amounts and pick the same type again", async () => {
        mockVoucherLookupByYear[2026] = { isError: true };
        await voucherEdit(prices2026);
        goToStep(1);
        fireEvent.click(screen.getByText("자부담 고객"));
        fireEvent.click(screen.getByText("바우처 고객"));
        await act(async () => { fireEvent.change(field("type"), { target: { value: type } }); });

        startDateNotice().toHaveAccessibleDescription(LOAD_FAILED);
      });

      it("shows the notice when only some of the stored amounts are gone", async () => {
        mockVoucherLookupByYear[2026] = { isError: true };
        await voucherEdit({ ...emptyAmounts, fullPrice: "100000" });
        goToStep(1);
        fireEvent.click(screen.getByText("자부담 고객"));
        fireEvent.click(screen.getByText("바우처 고객"));
        await act(async () => { fireEvent.change(field("type"), { target: { value: type } }); });

        // The empty grant and co-payment still match what is stored; the full price no longer does.
        startDateNotice().toHaveAccessibleDescription(LOAD_FAILED);
      });

      it("forgets hand-typed amounts when staff change the duration", async () => {
        mockVoucherPricesByYear[2026] = [row2026, { ...row2026, id: 5, duration: "10" }];
        mockLookupByType["A통합1형"] = { isError: true };
        await voucherEdit(emptyAmounts);
        goToStep(1);
        fireEvent.change(field("fullPrice"), { target: { value: "130000" } });
        await act(async () => { fireEvent.change(field("duration"), { target: { value: "10" } }); });
        await act(async () => { fireEvent.change(field("type"), { target: { value: "A통합1형" } }); });

        startDateNotice().toHaveAccessibleDescription(LOAD_FAILED);
      });

      it("forgets hand-typed amounts when the route opens another client", async () => {
        mockVoucherLookupByYear[2026] = { isError: true };
        const view = await voucherEdit(emptyAmounts);
        goToStep(1);
        fireEvent.change(field("fullPrice"), { target: { value: "130000" } });
        startDateNotice().toHaveAccessibleDescription("");

        mockSearchParams = new URLSearchParams("clientId=8");
        mockEditingClient = makeClient({
          id: 8, name: "두 번째 고객", voucherClient: true, type, duration: 5,
          startDate: "2026-12-28", endDate: "2027-01-05", ...emptyAmounts,
        });
        await act(async () => { view.rerender(<NewClientPage />); });
        await waitFor(() => expect(state().name).toBe("두 번째 고객"));

        startDateNotice().toHaveAccessibleDescription(LOAD_FAILED);
      });

      it.each([
        ["a cut client", { originalDuration: 10 }],
        ["a self-pay client", { voucherClient: false }],
      ])("shows no notice for %s", async (_kind, overrides) => {
        mockVoucherLookupByYear[2026] = { isError: true };
        await voucherEdit({ ...emptyAmounts, ...overrides });

        startDateNotice().toHaveAccessibleDescription("");
      });

      it("shows no notice for a failed refresh over loaded rows without a start-year change", async () => {
        mockVoucherLookupByYear[2026] = { isError: true, data: [row2026] };
        await voucherEdit(emptyAmounts);

        startDateNotice().toHaveAccessibleDescription("");
      });

      it("shows no notice when every lookup succeeds", async () => {
        await voucherEdit(prices2026);
        startDateNotice().toHaveAccessibleDescription("");
        await editStart("2027-01-04");

        startDateNotice().toHaveAccessibleDescription("");
        expect(screen.queryByText(LOAD_FAILED)).not.toBeInTheDocument();
      });
    });
  });

  describe("an emptied duration and the amounts shown without one", () => {
    const keys = ["fullPrice", "grant", "actualPrice"] as const;
    const noAmounts = { fullPrice: null, grant: null, actualPrice: null };
    // Amounts no row of any table holds, so no duration can be inferred from them.
    const offTable = { fullPrice: "111000", grant: "51000", actualPrice: "60000" };
    const tenDays = { fullPrice: "200000", grant: "90000", actualPrice: "110000" };
    const selfPayPrice = { id: 1, duration: 10, fullPrice: "900000" };
    const selfPayClient = (duration: number | null) => makeClient({
      voucherClient: false, type: null, duration, fullPrice: "900000", grant: "0", actualPrice: "900000",
    });
    const expectShown = (fullPrice: string, grant: string, actualPrice: string) => {
      goToStep(1);
      expect(field("fullPrice")).toHaveValue(fullPrice);
      expect(field("grant")).toHaveValue(grant);
      expect(field("actualPrice")).toHaveValue(actualPrice);
    };
    const pickDuration = async (value: string) => {
      goToStep(1);
      await act(async () => { fireEvent.change(field("duration"), { target: { value } }); });
    };
    const register = async () => {
      goToStep(2);
      await act(async () => { fireEvent.click(registerButton()); });
      await waitFor(() => expect(mockCreateClient).toHaveBeenCalledTimes(1));
      return mockCreateClient.mock.calls[0][0];
    };
    const submit = async () => {
      goToStep(2);
      await act(async () => { save(); });
      await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
      return calledDto();
    };
    const changeAddress = () => {
      goToStep(0);
      fireEvent.change(field("address"), { target: { value: "인천시 연수구" } });
    };
    async function openSelfPayCreate() {
      mockOutOfPocketPrices = [selfPayPrice];
      const view = render(<NewClientPage />);
      await act(async () => {
        useClientWizardStore.setState({ ...draft, voucherClient: false, type: "", duration: null });
      });
      await pickDuration("10");
      expect(field("fullPrice")).toHaveValue("900,000");
      return view;
    }

    afterEach(() => {
      mockOutOfPocketPrices = [];
    });

    it("empties all three amounts when staff empty the duration of a new voucher client", async () => {
      await openCreate();
      await pickDuration("");

      expect(field("duration")).toHaveValue("");
      expectShown("", "", "");
      expect(await register()).toMatchObject({ duration: null, ...noAmounts });
    });

    it("empties a hand-typed amount with the others when staff empty the duration", async () => {
      await openCreate();
      goToStep(1);
      fireEvent.change(field("grant"), { target: { value: "40000" } });
      await pickDuration("");

      expect(field("duration")).toHaveValue("");
      expectShown("", "", "");
      expect(await register()).toMatchObject({ duration: null, ...noAmounts });
    });

    it("keeps the duration of a stored client empty and saves no amounts", async () => {
      await voucherEdit({ ...prices2026, startDate: null, endDate: null });
      await pickDuration("");

      expect(field("duration")).toHaveValue("");
      expectShown("", "", "");
      // The period builder sends the empty dates of this client along with the emptied duration.
      expect(await submit()).toEqual({
        duration: null, ...noAmounts, startDate: null, endDate: null, expectedEndDate: null,
      });
    });

    it("sends the emptied duration and amounts with the dates of the period", async () => {
      await voucherEdit(prices2026);
      await pickDuration("");

      expectShown("", "", "");
      expect(await submit()).toEqual({
        duration: null, ...noAmounts, startDate: "2026-12-28", endDate: "2027-01-05", expectedEndDate: "2027-01-05",
      });
    });

    it("fills the table amounts of the duration staff choose after emptying it", async () => {
      mockVoucherPricesByYear[2026] = [row2026, { ...row2026, id: 5, duration: "10", ...tenDays }];
      await openCreate();
      await pickDuration("");
      expectShown("", "", "");
      await pickDuration("10");

      expectShown("200,000", "90,000", "110,000");
      expect(await register()).toMatchObject({ duration: 10, ...tenDays });
    });

    it("empties the full price when staff empty a self-pay client's duration", async () => {
      await openSelfPayCreate();
      await pickDuration("");

      expect(field("fullPrice")).toHaveValue("");
      expect(await register()).toMatchObject({ duration: null, fullPrice: null, actualPrice: null, grant: "0" });
    });

    it("saves no amounts when staff empty the duration of a re-priced client", async () => {
      jest.setSystemTime(new Date("2026-12-23T12:00:00.000Z"));
      delete mockVoucherLookupByYear[2027];
      await voucherEdit(prices2026);
      goToStep(2);
      await act(async () => { fireEvent.change(field("startDate"), { target: { value: "2027-01-04" } }); });
      expectShown("120,000", "60,000", "60,000");
      await pickDuration("");

      expectShown("", "", "");
      const dto = await submit();
      expect(dto).toMatchObject({ startDate: "2027-01-04", duration: null, ...noAmounts });
    });

    it("shows the stored amounts of a client opened without a duration", async () => {
      await voucherEdit({ duration: null, ...offTable });

      expectShown("111,000", "51,000", "60,000");
      changeAddress();
      expect(await submit()).toEqual({ address: "인천시 연수구" });
    });

    it("shows prefilled amounts that came without a duration and registers them", async () => {
      useClientDialogStore.getState().setPrefillClient({ ...draft, duration: undefined, ...offTable });
      await act(async () => { render(<NewClientPage />); });

      expectShown("111,000", "51,000", "60,000");
      expect(await register()).toMatchObject({ duration: null, ...offTable });
    });

    it("shows the full price of a prefill that has a duration and no type, and registers it", async () => {
      // A contract whose document has no voucher type prefills like this.
      useClientDialogStore.getState().setPrefillClient({ ...draft, type: "", endDate: "2027-01-04", ...offTable });
      await act(async () => { render(<NewClientPage />); });

      expectShown("111,000", "51,000", "60,000");
      expect(field("fullPrice")).toBeDisabled();
      expect(await register()).toMatchObject({ duration: 5, ...offTable });
    });

    it("shows the amounts a type change kept while no duration is chosen", async () => {
      mockLookupByType["A통합1형"] = { data: [{ ...row2026, id: 9, type: "A통합1형", ...offTable }] };
      await voucherEdit(prices2026);
      goToStep(1);
      await act(async () => { fireEvent.change(field("type"), { target: { value: "A통합1형" } }); });

      expect(field("duration")).toHaveValue("");
      expectShown("100,000", "50,000", "50,000");
      const dto = await submit();
      expect(dto).toMatchObject({ type: "A통합1형", duration: null });
      for (const key of keys) expect(dto).not.toHaveProperty(key);
    });

    it("shows the held full price when the self-pay lookup failed", async () => {
      mockOutOfPocketPriceError = true;
      await openEdit(selfPayClient(10));
      goToStep(1);

      expect(field("fullPrice")).toBeDisabled();
      expect(field("fullPrice")).toHaveValue("900,000");
      changeAddress();
      expect(await submit()).toEqual({ address: "인천시 연수구" });
    });

    it("registers the full price it shows after the self-pay lookup failed", async () => {
      const view = await openSelfPayCreate();
      mockOutOfPocketPriceError = true;
      await act(async () => { view.rerender(<NewClientPage />); });

      expect(field("fullPrice")).toHaveValue("900,000");
      expect(await register()).toMatchObject({ duration: 10, fullPrice: "900000", actualPrice: "900000", grant: "0" });
    });

    it.each([
      ["loading", 10, { isLoading: true }, ""],
      ["loading", null, { isLoading: true }, ""],
      ["paused", null, { data: undefined, isPaused: true }, ""],
      ["paused", 10, { data: undefined, isPaused: true }, "900,000"],
    ])("leaves the self-pay full price as it was while the lookup is %s (duration %s)", async (_state, duration, lookup, shown) => {
      mockOutOfPocketPricePending = lookup;
      await openEdit(selfPayClient(duration));
      goToStep(1);

      expect(field("fullPrice")).toHaveValue(shown);
    });

    it.each([
      ["loading", { isLoading: true }],
      ["paused", { isPaused: true }],
    ])("leaves the voucher full price blank while the lookup is %s without a duration", async (_state, lookup) => {
      mockVoucherLookupByYear[2026] = lookup;
      await voucherEdit({ duration: null, ...offTable });

      expectShown("", "51,000", "60,000");
    });

    it("shows a cut client's stored full price while the voucher lookup is loading", async () => {
      mockVoucherLookupByYear[2026] = { isLoading: true };
      await voucherEdit({ ...offTable, originalDuration: 10 });
      goToStep(1);

      expect(field("fullPrice")).toBeDisabled();
      expectShown("111,000", "51,000", "60,000");
    });

    it("still says the prices did not load after an emptied hand-typed amount", async () => {
      await openCreate();
      goToStep(1);
      fireEvent.change(field("fullPrice"), { target: { value: "130000" } });
      await pickDuration("");
      mockVoucherLookupByYear[2027] = { isError: true };
      goToStep(2);
      await act(async () => { moveStart(); });

      expect(field("startDate")).toHaveAccessibleDescription("요금 정보를 불러오지 못했어요");
    });
  });

  it("opens a stored-price client after a cached draft and saves only the address", async () => {
    const previous = await openCreate();
    previous.unmount();
    await voucherEdit(prices2027);
    expect(state()).toMatchObject(prices2027);

    fireEvent.change(field("address"), { target: { value: "인천시 연수구" } });
    goToStep(2);
    save();
    await waitFor(() => expect(calledDto()).toEqual({ address: "인천시 연수구" }));
  });

  it("clears the opening table baseline when stored prices arrive with the edit client", async () => {
    mockSearchParams = new URLSearchParams("clientId=7");
    const view = render(<NewClientPage />);
    act(() => useClientWizardStore.setState(draft));
    expect(state()).toMatchObject(prices2026);

    mockEditingClient = makeClient({ ...draft, ...prices2027 });
    view.rerender(<NewClientPage />);
    expect(state()).toMatchObject(prices2027);
    goToStep(0);
    fireEvent.change(field("address"), { target: { value: "인천시 연수구" } });
    goToStep(2);
    save();
    await waitFor(() => expect(calledDto()).toEqual({ address: "인천시 연수구" }));
  });

  it("saves only the address when opening prices arrive during the calendar refresh", async () => {
    const refresh = deferCalendarRefresh();
    mockVoucherLookupByYear[2026] = { isLoading: true };
    const view = await voucherEdit();
    fireEvent.change(field("address"), { target: { value: "인천시 연수구" } });
    goToStep(2);
    save();
    expect(refresh.refreshForSave).toHaveBeenCalledTimes(1);

    delete mockVoucherLookupByYear[2026];
    view.rerender(<NewClientPage />);
    expect(state()).toMatchObject(prices2026);
    await refresh.finish();

    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expect(calledDto()).toEqual({ address: "인천시 연수구" });
  });

  it("keeps a save with an automatic end date when opening prices arrive during its preview", async () => {
    state().reset();
    const answer = deferred<AxiosResponse<ClientEndDateChangePreview>>();
    preview.mockReturnValueOnce(answer.promise);
    mockVoucherLookupByYear[2026] = { isLoading: true };
    const view = await voucherEdit({ fullPrice: null, grant: null, actualPrice: null, endDate: null });
    const endDate = state().endDate;
    expect(endDate).not.toBe("");
    fireEvent.change(field("address"), { target: { value: "인천시 연수구" } });
    goToStep(2);
    save();
    await waitFor(() => expect(preview).toHaveBeenCalledWith(7, { endDate, expectedEndDate: null }));

    delete mockVoucherLookupByYear[2026];
    view.rerender(<NewClientPage />);
    expect(state()).toMatchObject(prices2026);
    await act(async () => answer.resolve(noDecision));

    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expect(calledDto()).toEqual({
      address: "인천시 연수구", startDate: draft.startDate, endDate, duration: draft.duration, expectedEndDate: null,
    });
  });

  it("stops a save when the selected price row changes during the calendar refresh", async () => {
    const refresh = deferCalendarRefresh();
    delete mockVoucherLookupByYear[2027];
    const view = await voucherEdit();
    goToStep(2);
    moveStart();
    save();
    expect(refresh.refreshForSave).toHaveBeenCalledTimes(1);

    mockVoucherPricesByYear[2027] = [{ ...row2027, id: 3 }];
    view.rerender(<NewClientPage />);
    expect(state()).toMatchObject(prices2027);
    await refresh.finish();

    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("drops an end-date preview answer when the selected price row changes during the preview", async () => {
    const answer = deferred<AxiosResponse<ClientEndDateChangePreview>>();
    preview.mockReturnValueOnce(answer.promise);
    const view = await voucherEdit();
    goToStep(2);
    fireEvent.change(field("endDate"), { target: { value: "2027-01-06" } });
    save();
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));

    mockVoucherPricesByYear[2026] = [{ ...row2026, id: 3 }];
    view.rerender(<NewClientPage />);
    expect(state()).toMatchObject(prices2026);
    await act(async () => answer.resolve({
      ...noDecision,
      data: { ...noDecision.data, kind: "SLIDE", decisionKey: "preview-slide", sessionCount: 5 },
    }));

    expect(screen.queryByRole("dialog", { name: "서비스 기간 변경" })).not.toBeInTheDocument();
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("shows a deferred start-date conflict after the selected price row changes", async () => {
    delete mockVoucherLookupByYear[2027];
    const pendingUpdate = deferred<never>();
    mockUpdateClient.mockReturnValueOnce(pendingUpdate.promise);
    const view = await voucherEdit();
    goToStep(2);
    moveStart();
    save();
    await waitFor(() => expect(calledDto()).toMatchObject(prices2027));

    mockVoucherPricesByYear[2027] = [{ ...row2027, id: 3 }];
    view.rerender(<NewClientPage />);
    const problem = createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: "late-start-date-lock" });
    await act(async () => pendingUpdate.reject({
      response: { status: 409, data: { ...problem, startDateLock: { serviceStarted: false, recordedSessionCount: 3 } } },
    }));

    expect(screen.getByText(problem.detail)).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "제공기록지 회차 처리" })).not.toBeInTheDocument();
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
  });

  it("saves an unrelated edit during the opening lookup without writing prices", async () => {
    mockVoucherLookupByYear[2026] = { isLoading: true };
    await voucherEdit();
    fireEvent.change(field("address"), { target: { value: "인천시 연수구" } });
    goToStep(2);
    expect(screen.getByRole("button", { name: "저장" })).toBeEnabled();
    save();
    await waitFor(() => expect(calledDto()).toEqual({ address: "인천시 연수구" }));
  });

  it("saves a co-payment received date edit during the wizard's opening price lookup", async () => {
    mockVoucherLookupByYear[2026] = { isLoading: true };
    await voucherEdit();
    goToStep(2);

    fireEvent.change(field("copaymentReceivedDate"), { target: { value: "2026-12-29" } });
    expect(screen.getByRole("button", { name: "저장" })).toBeEnabled();
    save();

    await waitFor(() => expect(calledDto()).toEqual({ copaymentReceivedDate: "2026-12-29" }));
  });

  it("saves only the co-payment received date after the wizard price table fills the amounts", async () => {
    await voucherEdit();
    expect(state()).toMatchObject(prices2026);
    goToStep(2);

    fireEvent.change(field("copaymentReceivedDate"), { target: { value: "2026-12-29" } });
    save();

    await waitFor(() => expect(calledDto()).toEqual({ copaymentReceivedDate: "2026-12-29" }));
  });

  it("waits after a price driver edit and omits stale prices when the lookup fails", async () => {
    const view = await voucherEdit();
    expect(state()).toMatchObject(prices2026);
    goToStep(2);
    moveStart();
    const button = screen.getByRole("button", { name: "저장" });
    expect(button).toBeDisabled();
    const propsKey = Object.keys(button).find((key) => key.startsWith("__reactProps$"));
    const props = (button as unknown as Record<string, { onClick: () => void }>)[propsKey ?? ""];
    await act(async () => props.onClick());
    expect(mockUpdateClient).not.toHaveBeenCalled();

    mockVoucherLookupByYear[2027] = { isError: true };
    view.rerender(<NewClientPage />);
    expect(state()).toMatchObject(emptyPrices);
    save();
    await waitFor(() => expect(calledDto()).toMatchObject({ startDate: "2027-01-04" }));
    expect(calledDto()).not.toHaveProperty("fullPrice");
    expect(calledDto()).not.toHaveProperty("grant");
    expect(calledDto()).not.toHaveProperty("actualPrice");
  });

  it("keeps stored prices off an unrelated edit after a failed lookup", async () => {
    mockVoucherLookupByYear[2026] = { isError: true };
    await voucherEdit(prices2026);
    expect(state()).toMatchObject(prices2026);
    fireEvent.change(field("address"), { target: { value: "인천시 연수구" } });
    goToStep(2);
    save();
    await waitFor(() => expect(calledDto()).toEqual({ address: "인천시 연수구" }));
  });

  it("does not retry a start-date update with prices from a lookup that has since failed", async () => {
    delete mockVoucherLookupByYear[2027];
    mockUpdateClient.mockRejectedValueOnce({
      response: { status: 409, data: {
        ...createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: "test-start-date-lock" }),
        startDateLock: { serviceStarted: false, recordedSessionCount: 3 },
      } },
    });
    const view = await voucherEdit();
    goToStep(2);
    moveStart();
    save();
    const confirmation = await screen.findByRole("dialog", { name: "제공기록지 회차 처리" });
    expect(calledDto()).toMatchObject(prices2027);

    mockVoucherLookupByYear[2027] = { isError: true };
    view.rerender(<NewClientPage />);
    await act(async () => { fireEvent.click(within(confirmation).getByRole("button", { name: "모두 옮기기" })); });
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    save();
    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(2));
    expect(mockUpdateClient.mock.calls[1][0].dto).not.toHaveProperty("fullPrice");
  });
});

describe("mobile client wizard edit saves do not write back a stale snapshot", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUpdateClient.mockReset().mockResolvedValue({ id: 7 });
    mockOutOfPocketPrices = [];
    mockSearchParams = new URLSearchParams();
    mockEditingClient = undefined;
    act(() => useClientWizardStore.getState().reset());
  });

  it("sends an empty update when nothing changed", async () => {
    await openEdit(makeClient());
    goToStep(2);

    save();

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(mockUpdateClient).toHaveBeenCalledWith({ id: 7, dto: {} });
    expect(mockPush).toHaveBeenCalledWith("/clients?id=7");
  });

  it("prefills and sends only the changed co-payment received date from the mobile wizard", async () => {
    await openEdit(makeClient({ copaymentReceivedDate: "2026-11-10", originalDuration: 12 }));
    goToStep(2);
    const receivedDate = screen.getByLabelText("본인부담금 수령일");
    expect(receivedDate).toHaveValue("2026-11-10");
    expect(receivedDate).toBeEnabled();

    fireEvent.change(receivedDate, { target: { value: "20261101" } });
    save();

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledWith({ id: 7, dto: { copaymentReceivedDate: "2026-11-01" } }));
  });

  it("omits the mobile wizard's unchanged co-payment received date", async () => {
    await openEdit(makeClient({ copaymentReceivedDate: "2026-11-10" }));
    goToStep(2);
    save();

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledWith({ id: 7, dto: {} }));
  });

  it("sends only the address for an address-only edit, with no period fields", async () => {
    await openEdit(makeClient());
    fireEvent.change(field("address"), { target: { value: "인천시 연수구" } });
    goToStep(2);

    save();

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(mockUpdateClient).toHaveBeenCalledWith({ id: 7, dto: { address: "인천시 연수구" } });
  });

  it("does not ask about a delayed client's period when only the address is edited", async () => {
    // Delayed: 10 sessions, end date pushed to 2026-11-17 (12 business days).
    await openEdit(makeClient({ endDate: "2026-11-17" }));
    fireEvent.change(field("address"), { target: { value: "인천시 연수구" } });
    goToStep(2);

    save();

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog", { name: "서비스 기간 확인" })).not.toBeInTheDocument();
    expect(mockUpdateClient).toHaveBeenCalledWith({ id: 7, dto: { address: "인천시 연수구" } });
  });

  it("sends the whole period and the opening end date when the start date changes", async () => {
    mockOutOfPocketPrices = [{ id: 1, duration: 10, fullPrice: "900000" }];
    await openEdit(makeClient());
    goToStep(2);

    fireEvent.change(field("startDate"), { target: { value: "2026-11-03" } });
    fireEvent.change(field("endDate"), { target: { value: "2026-11-16" } });
    save();

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(mockUpdateClient).toHaveBeenCalledWith({
      id: 7,
      dto: {
        startDate: "2026-11-03",
        endDate: "2026-11-16",
        duration: 10,
        expectedEndDate: "2026-11-13",
      },
    });
  });

  it("tells staff to reopen the form when the backend reports the end date moved", async () => {
    mockOutOfPocketPrices = [{ id: 1, duration: 10, fullPrice: "900000" }];
    mockUpdateClient.mockRejectedValue({
      response: {
        status: 409,
        data: createProblemDetails({
          code: "SERVICE_RECORD_WRITE_TARGET_CHANGED",
          requestId: "req-end-date-moved",
          status: 409,
        }),
      },
    });
    await openEdit(makeClient());
    goToStep(2);

    fireEvent.change(field("startDate"), { target: { value: "2026-11-03" } });
    fireEvent.change(field("endDate"), { target: { value: "2026-11-16" } });
    save();

    expect(await screen.findByText(END_DATE_CHANGED_MESSAGE)).toBeInTheDocument();
    // The edit stays in the form and the user is not navigated away.
    expect(field("startDate")).toHaveValue("2026-11-03");
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("does not claim the end date moved when the rejected save carried no end-date guard", async () => {
    mockUpdateClient.mockRejectedValue({
      response: {
        status: 409,
        data: createProblemDetails({
          code: "SERVICE_RECORD_WRITE_TARGET_CHANGED",
          requestId: "req-other-conflict",
          status: 409,
        }),
      },
    });
    await openEdit(makeClient());
    fireEvent.change(field("address"), { target: { value: "인천시 연수구" } });
    goToStep(2);

    save();

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    expect(screen.queryByText(END_DATE_CHANGED_MESSAGE)).not.toBeInTheDocument();
  });

  describe("employees", () => {
    const withEmployees = () => makeClient({
      primaryEmployee: { id: 3, name: "가" },
      secondaryEmployee: { id: 4, name: "나" },
    } as unknown as Partial<Client>);

    it("removes the secondary employee with an explicit null", async () => {
      await openEdit(withEmployees());
      goToStep(2);
      act(() => useClientWizardStore.getState().setField("secondaryEmployeeId", null));

      save();

      await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
      expect(mockUpdateClient).toHaveBeenCalledWith({ id: 7, dto: { secondaryEmployeeId: null } });
    });

    it("does not send an employee that was left alone", async () => {
      await openEdit(withEmployees());
      goToStep(2);

      save();

      await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
      expect(mockUpdateClient).toHaveBeenCalledWith({ id: 7, dto: {} });
    });
  });

  describe("prices", () => {
    // A client with no stored prices: opening the form fills them from the price table.
    const unpricedClient = () => makeClient({ fullPrice: null, grant: null, actualPrice: null });

    beforeEach(() => {
      mockOutOfPocketPrices = [{ id: 1, duration: 10, fullPrice: "1,000,000" }];
    });

    it("requests the start year across New Year and honors the year staff pick", async () => {
      jest.useFakeTimers({ now: new Date("2027-01-12T12:00:00.000Z") });
      try {
        mockVoucherYears = [2027, 2026, 2025];
        const type = "A통합1형";
        await openEdit(makeClient({
          voucherClient: true, type, startDate: "2026-12-14", endDate: "2027-01-05",
        }));
        goToStep(1);
        expect(mockVoucherPriceRequest).toHaveBeenLastCalledWith(type, 2026);
        expect(field("voucherYear")).toHaveDisplayValue("2026년");

        fireEvent.change(field("voucherYear"), { target: { value: "2027" } });
        expect(mockVoucherPriceRequest).toHaveBeenLastCalledWith(type, 2027);
      } finally {
        jest.useRealTimers();
      }
    });

    it("does not send the prices the form filled in from the price table on open", async () => {
      await openEdit(unpricedClient());
      await waitFor(() => expect(useClientWizardStore.getState().fullPrice).toBe("1000000"));
      fireEvent.change(field("address"), { target: { value: "인천시 연수구" } });
      goToStep(2);

      save();

      await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
      expect(calledDto()).toEqual({ address: "인천시 연수구" });
    });

    it("sends the table's prices when staff change the dates after the form already filled them in", async () => {
      // Stored prices are null, so the filled-in 1000000 differs from what is stored: it is a re-pricing
      // the moment staff touch a date, even though the fill itself happened before the touch.
      await openEdit(unpricedClient());
      await waitFor(() => expect(useClientWizardStore.getState().fullPrice).toBe("1000000"));
      goToStep(2);
      fireEvent.change(field("startDate"), { target: { value: "2026-11-03" } });
      fireEvent.change(field("endDate"), { target: { value: "2026-11-16" } });

      save();

      await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
      expect(calledDto()).toEqual(expect.objectContaining({
        startDate: "2026-11-03",
        endDate: "2026-11-16",
        expectedEndDate: "2026-11-13",
        fullPrice: "1000000",
        actualPrice: "1000000",
      }));
    });

    it("sends the prices once staff re-price the client", async () => {
      await openEdit(unpricedClient());
      await waitFor(() => expect(useClientWizardStore.getState().fullPrice).toBe("1000000"));
      goToStep(1);
      fireEvent.change(field("fullPrice"), { target: { value: "1,200,000" } });
      goToStep(2);

      save();

      await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
      // A self-pay client's actual price is its full price, so both move together.
      expect(calledDto()).toEqual({ fullPrice: "1200000", actualPrice: "1200000" });
    });

    it("sends a price the table fills in after staff touched a price driver", async () => {
      (clientsApi.previewEndDateChange as jest.Mock).mockResolvedValue({
        data: {
          kind: "NONE",
          decisionKey: null,
          period: {
            before: { startDate: "2026-11-02", endDate: "2026-11-13" },
            after: { startDate: "2026-11-02", endDate: "2026-11-16" },
          },
          sessionCount: null,
          refusal: null,
          preview: null,
        },
      });
      // The table is not loaded yet when staff change the end date, so the later fill is a re-pricing.
      mockOutOfPocketPrices = [];
      mockSearchParams = new URLSearchParams("clientId=7");
      mockEditingClient = unpricedClient();
      let view!: ReturnType<typeof render>;
      await act(async () => {
        view = render(<NewClientPage />);
      });
      await waitFor(() => expect(useClientWizardStore.getState().name).toBe("홍길동"));
      goToStep(2);
      fireEvent.change(field("endDate"), { target: { value: "2026-11-16" } });

      mockOutOfPocketPrices = [{ id: 1, duration: 10, fullPrice: "1,000,000" }];
      await act(async () => {
        view.rerender(<NewClientPage />);
      });
      await waitFor(() => expect(useClientWizardStore.getState().fullPrice).toBe("1000000"));

      save();
      await screen.findByRole("dialog", { name: "서비스 기간 확인" });
      fireEvent.click(screen.getByRole("button", { name: "확인" }));

      await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
      expect(calledDto()).toEqual(expect.objectContaining({ fullPrice: "1000000", actualPrice: "1000000" }));
      expect(calledDto()).toHaveProperty("endDate", "2026-11-16");
    });

    it("sends a stored client's changed price without touching the period", async () => {
      await openEdit(makeClient());
      goToStep(1);
      fireEvent.change(field("fullPrice"), { target: { value: "950,000" } });
      goToStep(2);

      save();

      await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
      expect(calledDto()).toEqual({ fullPrice: "950000", actualPrice: "950000" });
    });
  });
});

describe("mobile client wizard session cuts", () => {
  const help = "회차 조정으로 바뀐 값이에요";
  const preview = jest.mocked(clientsApi.previewEndDateChange);
  const voucherType = "A통합1형";
  const neverCut = {
    originalDuration: null, originalFullPrice: null, originalGrant: null, originalActualPrice: null,
  };
  const cutSelfPay = {
    duration: 18, fullPrice: "900000", grant: "0", actualPrice: "900000",
    startDate: "2026-04-03", endDate: "2026-04-28",
    originalDuration: 20, originalFullPrice: "1000000", originalGrant: "0", originalActualPrice: "1000000",
  };
  const cutVoucher = {
    voucherClient: true, type: voucherType, duration: 14,
    fullPrice: "2049600", grant: "1216133", actualPrice: "833467",
    originalDuration: 15, originalFullPrice: "2196000", originalGrant: "1303000", originalActualPrice: "893000",
    endDate: "2026-11-19T00:00:00.000Z",
  };
  const nullPrices = { fullPrice: null, grant: null, actualPrice: null };
  const cutWithoutPrices = { ...neverCut, ...nullPrices, originalDuration: 15 };
  const pricedClient = {
    ...neverCut, duration: 20, startDate: "2026-04-03", endDate: "2026-04-30",
    fullPrice: "1000000", grant: "0", actualPrice: "1000000",
  };
  const sessionCut = {
    duration: { before: 20, after: 18 },
    fullPrice: { before: "1000000", after: "900000" },
    grant: { before: "0", after: "0" },
    actualPrice: { before: "1000000", after: "900000" },
  };

  function setVoucherTables() {
    mockVoucherYears = [2026, 2027];
    mockVoucherPricesByYear = {
      2026: [{
        id: 1, type: voucherType, duration: "15",
        fullPrice: "2196000", grant: "1303000", actualPrice: "893000",
      }],
      2027: [{
        id: 2, type: voucherType, duration: "20",
        fullPrice: "3000000", grant: "1800000", actualPrice: "1200000",
      }],
    };
  }

  function setSelfPayTable(...durations: number[]) {
    mockOutOfPocketPrices = durations.map((duration) => ({ id: duration, duration, fullPrice: "1000000" }));
  }

  const voucherControl = () => screen.getByRole("tab", { name: "바우처 고객" });
  const selfPayControl = () => screen.getByRole("tab", { name: "자부담 고객" });
  const voucherFields = () => ["voucherYear", "type", "duration", "fullPrice", "grant", "actualPrice"].map(field);
  const submit = () => act(async () => { save(); });
  const moveEndDate = (value: string) => fireEvent.change(field("endDate"), { target: { value } });

  function previewAnswer(
    kind: "TRIM" | "SLIDE" | "EXTEND",
    endDate: string,
    beforeEndDate = pricedClient.endDate,
    cut?: ClientEndDateChangePreview["sessionCut"],
  ): AxiosResponse<ClientEndDateChangePreview> {
    return {
      data: {
        kind,
        decisionKey: `${kind}-key`,
        period: {
          before: { startDate: pricedClient.startDate, endDate: beforeEndDate },
          after: { startDate: pricedClient.startDate, endDate },
        },
        sessionCount: 20,
        refusal: null,
        preview: null,
        ...(cut && { sessionCut: cut }),
      },
    } as AxiosResponse<ClientEndDateChangePreview>;
  }

  async function confirmPreview(kind: "TRIM" | "SLIDE" | "EXTEND") {
    const isSlide = kind === "SLIDE";
    const modal = await screen.findByRole("dialog", { name: isSlide ? "서비스 기간 변경" : "수정 내용 확인" });
    await act(async () => {
      fireEvent.click(within(modal).getByRole("button", { name: isSlide ? "수정" : "수정 확정" }));
    });
  }

  function expectNoPricing(dto: object) {
    for (const key of ["voucherClient", "type", "fullPrice", "grant", "actualPrice"]) {
      expect(dto).not.toHaveProperty(key);
    }
  }

  beforeEach(() => {
    jest.clearAllMocks();
    preview.mockReset();
    mockUpdateClient.mockReset().mockResolvedValue({ id: 7 });
    mockOutOfPocketPrices = mockEmptyPrices;
    mockSearchParams = new URLSearchParams();
    mockEditingClient = undefined;
    act(() => useClientWizardStore.getState().reset());
  });

  it("locks every cut voucher field and displays its stored values", async () => {
    setVoucherTables();
    await openEdit(makeClient(cutVoucher));
    goToStep(1);

    for (const control of [voucherControl(), selfPayControl(), ...voucherFields()]) {
      expect(control).toBeDisabled();
    }
    expect(field("duration")).toHaveDisplayValue("14일");
    expect(field("fullPrice")).toHaveValue("2,049,600");
    expect(field("grant")).toHaveValue("1,216,133");
    expect(field("actualPrice")).toHaveValue("833,467");
    expect(screen.getAllByText(help)).toHaveLength(1);
  });

  it.each([false, true])("shows cut self-pay values and guidance (price query error=%s)", async (isError) => {
    mockOutOfPocketPriceError = isError;
    if (!isError) setSelfPayTable(20);
    await openEdit(makeClient(cutSelfPay));
    goToStep(1);

    expect(voucherControl()).toBeDisabled();
    expect(selfPayControl()).toBeDisabled();
    expect(field("duration")).toBeDisabled();
    expect(field("duration")).toHaveDisplayValue("18일");
    expect(field("fullPrice")).toBeDisabled();
    expect(field("fullPrice")).toHaveValue("900,000");
    expect(screen.getAllByText(help)).toHaveLength(1);
  });

  it("leaves a cut client's missing price empty even when the table has a matching duration", async () => {
    setSelfPayTable(5, 10, 15);
    await openEdit(makeClient(cutWithoutPrices));
    goToStep(1);

    expect(field("fullPrice")).toBeDisabled();
    expect(field("fullPrice")).toHaveValue("");
    expect(field("duration")).toHaveDisplayValue("2주 (10일)");
  });

  it("leaves all pricing controls enabled when the server sends null originals", async () => {
    setVoucherTables();
    await openEdit(makeClient({ ...cutVoucher, ...neverCut, duration: 15 }));
    goToStep(1);

    for (const control of [voucherControl(), selfPayControl(), ...voucherFields()]) {
      expect(control).toBeEnabled();
    }
    expect(screen.queryByText(help)).not.toBeInTheDocument();
  });

  it("keeps the voucher year and its table pinned to the stored start date", async () => {
    jest.useFakeTimers({ now: new Date("2027-01-01T12:00:00.000Z") });
    try {
      setVoucherTables();
      await openEdit(makeClient({
        ...cutVoucher, startDate: "2026-12-14T00:00:00.000Z", endDate: "2027-01-05T00:00:00.000Z",
      }));
      goToStep(1);

      expect(field("voucherYear")).toHaveDisplayValue("2026년");
      expect(field("duration")).toHaveDisplayValue("14일");
      expect(within(field("duration")).getByRole("option", { name: "15일" })).toBeInTheDocument();
      goToStep(2);
      expect(field("startDate")).toBeEnabled();
      expect(field("endDate")).toBeEnabled();
      fireEvent.change(field("startDate"), { target: { value: "2027-01-04" } });
      moveEndDate("2027-01-08");
      expect(field("endDate")).toHaveValue("2027-01-08");
      goToStep(1);

      expect(field("voucherYear")).toHaveDisplayValue("2026년");
      expect(within(field("duration")).getByRole("option", { name: "15일" })).toBeInTheDocument();
      expect(within(field("duration")).queryByRole("option", { name: "20일" })).not.toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it("sends only the address when a cut client's address changes", async () => {
    await openEdit(makeClient(cutSelfPay));
    fireEvent.change(field("address"), { target: { value: "인천시 연수구" } });
    goToStep(2);
    await submit();

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(calledDto()).toEqual({ address: "인천시 연수구" });
  });

  it("sends the stored duration when confirming a further cut", async () => {
    const cutAgain = {
      ...sessionCut,
      duration: { before: 18, after: 16 },
      fullPrice: { before: "900000", after: "800000" },
      actualPrice: { before: "900000", after: "800000" },
    };
    preview.mockResolvedValue(previewAnswer("TRIM", "2026-04-24", cutSelfPay.endDate, cutAgain));
    await openEdit(makeClient(cutSelfPay));
    goToStep(2);
    moveEndDate("2026-04-24");
    await submit();
    await confirmPreview("TRIM");

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(calledDto()).toMatchObject({
      startDate: cutSelfPay.startDate, endDate: "2026-04-24", expectedEndDate: cutSelfPay.endDate,
      duration: 18, endDateChange: { kind: "TRIM", decisionKey: "TRIM-key" },
    });
    expectNoPricing(calledDto());
  });

  it("sends the duration and omits price fields when moving the start of a cut client with null prices", async () => {
    setSelfPayTable(5, 10, 15);
    await openEdit(makeClient(cutWithoutPrices));
    goToStep(2);
    fireEvent.change(field("startDate"), { target: { value: "2026-11-03" } });
    await submit();

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(calledDto()).toMatchObject({ startDate: "2026-11-03", duration: 10 });
    expectNoPricing(calledDto());
  });

  it("keeps a cut voucher's stored duration when its amounts match a different duration", async () => {
    setVoucherTables();
    mockVoucherPricesByYear[2026] = [{
      id: 1, type: voucherType, duration: "15",
      fullPrice: cutVoucher.fullPrice, grant: cutVoucher.grant, actualPrice: cutVoucher.actualPrice,
    }];
    await openEdit(makeClient(cutVoucher));
    goToStep(1);
    expect(field("duration")).toHaveDisplayValue("14일");
    goToStep(2);
    fireEvent.change(field("startDate"), { target: { value: "2026-11-03" } });
    await submit();

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(calledDto()).toMatchObject({ startDate: "2026-11-03", duration: 14 });
    expectNoPricing(calledDto());
  });

  async function openPricedEdit(changePrice: boolean, overrides: Partial<Client> = {}) {
    await openEdit(makeClient({ ...pricedClient, ...overrides }));
    if (changePrice) {
      goToStep(1);
      fireEvent.change(field("fullPrice"), { target: { value: "1,100,000" } });
    }
    goToStep(2);
  }

  it("refuses a TRIM preview when staff typed a price", async () => {
    preview.mockResolvedValue(previewAnswer("TRIM", "2026-04-28"));
    await openPricedEdit(true);
    moveEndDate("2026-04-28");
    await submit();

    expect(await screen.findByText(TRIM_PRICING_CHANGE_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "수정 내용 확인" })).not.toBeInTheDocument();
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("opens a TRIM preview when staff leave the stored price alone", async () => {
    preview.mockResolvedValue(previewAnswer("TRIM", "2026-04-28"));
    await openPricedEdit(false);
    moveEndDate("2026-04-28");
    await submit();

    expect(await screen.findByRole("dialog", { name: "수정 내용 확인" })).toBeInTheDocument();
    expect(screen.queryByText(TRIM_PRICING_CHANGE_MESSAGE)).not.toBeInTheDocument();
    expect(mockUpdateClient).not.toHaveBeenCalled();
  });

  it("refuses a replacement TRIM preview after a stale SLIDE when staff typed a price", async () => {
    preview.mockResolvedValueOnce(previewAnswer("SLIDE", "2026-04-28"))
      .mockResolvedValueOnce(previewAnswer("TRIM", "2026-04-28"));
    mockUpdateClient.mockRejectedValueOnce({
      response: {
        status: 409,
        data: createProblemDetails({ code: "CLIENT_END_DATE_CHANGE_STALE", requestId: "req-stale", status: 409 }),
      },
    });
    await openPricedEdit(true);
    moveEndDate("2026-04-28");
    await submit();
    await confirmPreview("SLIDE");

    expect(await screen.findByText(TRIM_PRICING_CHANGE_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(preview).toHaveBeenCalledTimes(2);
    expect(mockUpdateClient).toHaveBeenCalledTimes(1);
    expect(calledDto()).toHaveProperty("fullPrice", "1100000");
  });

  async function openTableFilledEdit() {
    setSelfPayTable(20);
    await openPricedEdit(false, nullPrices);
    await waitFor(() => expect(useClientWizardStore.getState().fullPrice).toBe("1000000"));
  }

  it("omits prices filled from the table in a decided TRIM", async () => {
    preview.mockResolvedValue(previewAnswer("TRIM", "2026-04-28"));
    await openTableFilledEdit();
    moveEndDate("2026-04-28");
    await submit();
    await confirmPreview("TRIM");

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(calledDto()).toHaveProperty("endDateChange", { kind: "TRIM", decisionKey: "TRIM-key" });
    expectNoPricing(calledDto());
    expect(screen.queryByText(TRIM_PRICING_CHANGE_MESSAGE)).not.toBeInTheDocument();
  });

  it.each([
    ["SLIDE", "2026-04-28"], ["EXTEND", "2026-05-06"],
  ] as const)("keeps the table prices in a decided %s", async (kind, endDate) => {
    preview.mockResolvedValue(previewAnswer(kind, endDate));
    await openTableFilledEdit();
    moveEndDate(endDate);
    await submit();
    await confirmPreview(kind);

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(calledDto()).toEqual({
      startDate: pricedClient.startDate, endDate, duration: 20, expectedEndDate: pricedClient.endDate,
      endDateChange: { kind, decisionKey: `${kind}-key` }, fullPrice: "1000000", actualPrice: "1000000",
    });
  });

  it.each([
    { name: "with", cut: sessionCut }, { name: "without", cut: undefined },
  ])("shows the contract changes and keeps the TRIM decision $name proposed days and prices", async ({ cut }) => {
    preview.mockResolvedValue(previewAnswer("TRIM", "2026-04-28", pricedClient.endDate, cut));
    await openPricedEdit(false, { documentStatus: "completed" });
    moveEndDate("2026-04-28");
    await submit();
    await confirmPreview("TRIM");

    const confirmation = within(await screen.findByRole("dialog", { name: "확인이 필요해요" }));
    expect(confirmation.getByText("계약서와 달라지는 수정 사항")).toBeInTheDocument();
    expect(confirmation.getByText("종료일")).toBeInTheDocument();
    expect(confirmation.queryByText("정부지원금")).not.toBeInTheDocument();
    if (cut) {
      expect(confirmation.getByText("서비스 기간")).toBeInTheDocument();
      expect(confirmation.getByText("총 서비스 금액")).toBeInTheDocument();
      expect(confirmation.getByText("본인부담금")).toBeInTheDocument();
      expect(confirmation.getByText("18일")).toBeInTheDocument();
      expect(confirmation.getAllByText("900,000원")).toHaveLength(2);
    } else {
      expect(confirmation.queryByText("서비스 기간")).not.toBeInTheDocument();
      expect(confirmation.queryByText("총 서비스 금액")).not.toBeInTheDocument();
      expect(confirmation.queryByText("본인부담금")).not.toBeInTheDocument();
    }
    expect(mockUpdateClient).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(confirmation.getByRole("button", { name: "수정" }));
    });

    await waitFor(() => expect(mockUpdateClient).toHaveBeenCalledTimes(1));
    expect(calledDto()).toHaveProperty("endDateChange", { kind: "TRIM", decisionKey: "TRIM-key" });
    expect(preview).toHaveBeenCalledTimes(1);
  });

  it("keeps the voucher controls enabled when creating a client", async () => {
    setVoucherTables();
    render(<NewClientPage />);
    goToStep(1);
    fireEvent.click(voucherControl());
    fireEvent.change(field("type"), { target: { value: voucherType } });
    const duration = within(field("duration")).getAllByRole("option")[1];
    fireEvent.change(field("duration"), { target: { value: duration.getAttribute("value") } });

    for (const control of [voucherControl(), selfPayControl(), ...voucherFields()]) {
      expect(control).toBeEnabled();
    }
    expect(screen.queryByText(help)).not.toBeInTheDocument();
  });
});
