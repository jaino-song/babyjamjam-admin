import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { clientsApi } from "@/features/clients/api/clients.api";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import { CALENDAR_CHANGED_FOR_SAVE_MESSAGE } from "@/hooks/calendar-save-message";
import { createKrBusinessDayCalendar, KR_BUILTIN_CALENDAR } from "@/lib/date/business-days";

import { useClientWizardStore } from "@/stores/client-wizard-store";

import type { Client } from "@/lib/client/types";

import NewClientPage from "./page";

const mockCreateClient = jest.fn();
const mockUpdateClient = jest.fn();
const mockPush = jest.fn();
const mockEmptyPrices: never[] = [];
const mockOutOfPocketPrices = [{ id: 1, duration: 10, fullPrice: "900000" }, { id: 2, duration: 5, fullPrice: "500000" }];
const mockVoucherPricesForYear = jest.fn();
const mockVoucherYears = [2026, 2027];
let mockSearchParams = new URLSearchParams();
let mockEditingClient: Client | undefined;

jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("@/hooks/useGetAuthUser", () => ({
  useGetAuthUser: () => ({
    data: { id: "staff", branchId: "branch-1", role: "staff", branchRole: "staff" },
    status: "success",
    fetchStatus: "idle",
    refetch: jest.fn(),
  }),
}));
jest.mock("@/features/clients/api/clients.api", () => ({
  ...jest.requireActual("@/features/clients/api/clients.api"),
  clientsApi: { previewEndDateChange: jest.fn() },
}));

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
  usePathname: () => "/clients/new",
  useSearchParams: () => mockSearchParams,
}));

jest.mock("@/hooks/useClients", () => ({
  useClient: () => ({ data: mockEditingClient }),
  useCreateClient: () => ({ isPending: false, mutateAsync: mockCreateClient }),
  useUpdateClient: () => ({ isPending: false, mutateAsync: mockUpdateClient }),
  useTerminateClient: () => ({ mutateAsync: jest.fn(), isPending: false, refreshAfterStale: jest.fn() }),
}));

jest.mock("@/hooks/useServiceRecords", () => ({
  useClientServiceRecords: () => ({ data: undefined, isPlaceholderData: false }),
}));

jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({ data: [], isLoading: false, refetch: jest.fn() }),
}));

jest.mock("@/hooks/useVoucherData", () => ({
  useAllVoucherPrices: () => ({ data: mockEmptyPrices, isLoading: false, isFetching: false }),
  useOutOfPocketPriceInfos: () => ({ data: mockOutOfPocketPrices, isLoading: false, isError: false }),
  useVoucherPriceInfos: (_type: string, year: number) => mockVoucherPricesForYear(year),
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

const normal = makeClient();
const delayed = makeClient({ endDate: "2026-11-17" });
const mockedCalendarHook = jest.mocked(useBusinessDayCalendar);
const calendarChangedMessage = CALENDAR_CHANGED_FOR_SAVE_MESSAGE;
const update = mockUpdateClient;
const goToStep = (step: number) => act(() => useClientWizardStore.getState().setCurrentStep(step));
const endDate = () => field("endDate");
const editDate = (id: "startDate" | "endDate", value: string) => fireEvent.change(field(id), { target: { value } });
const save = () => fireEvent.click(screen.getByRole("button", { name: "저장" }));
const toggleSaturday = () => {
  goToStep(1);
  fireEvent.click(screen.getByRole("button", { name: "토요일 서비스" }));
  goToStep(2);
};
const chooseFiveDays = () => {
  goToStep(1);
  fireEvent.change(field("duration"), { target: { value: "5" } });
  goToStep(2);
};

async function openEdit(client: Client) {
  mockSearchParams = new URLSearchParams("clientId=7");
  mockEditingClient = client;
  const view = render(<NewClientPage />);
  await waitFor(() => expect(useClientWizardStore.getState().name).toBe(client.name));
  goToStep(2);
  expect(endDate()).toHaveValue(client.endDate);
  return () => view.rerender(<NewClientPage />);
}

function openCreate() {
  render(<NewClientPage />);
  act(() => {
    useClientWizardStore.setState({
      name: normal.name,
      duration: 10,
      startDate: "2026-11-02",
      currentStep: 2,
    });
  });
}

let ready: boolean;
const refreshForSave = jest.fn();
const mockTestCalendar = (calendar = KR_BUILTIN_CALENDAR) => {
  refreshForSave.mockReset().mockResolvedValue({ ok: true, calendar, changed: false });
  mockedCalendarHook.mockReset().mockImplementation(() => ({
    ready, calendar, error: null, retry: jest.fn(), refreshForSave, version: calendar.version,
  }));
};
const moveStart = async (expected = "2026-11-18") => {
  editDate("startDate", "2026-11-03");
  await waitFor(() => expect(endDate()).toHaveValue(expected));
};

async function openVoucherEdit() {
  mockTestCalendar(createKrBusinessDayCalendar([], { supportedYears: [2026, 2027] }));
  const prices2026 = [{ id: 1, duration: 10, fullPrice: "900000", grant: "0", actualPrice: "900000" }];
  const prices2027 = [{ ...prices2026[0], id: 2 }];
  const loaded2027 = { data: prices2027, isLoading: false, isError: false };
  const loading = { data: undefined, isLoading: true, isError: false };
  let nextYearReady = false;
  mockVoucherPricesForYear.mockImplementation((year: number) => (
    year === 2026 ? { data: prices2026, isLoading: false, isError: false }
      : nextYearReady ? loaded2027 : loading
  ));
  const refreshView = await openEdit(makeClient({
    type: "A통합1형", voucherClient: true, startDate: "2026-12-07", endDate: "2026-12-22",
  }));

  return () => {
    expect(mockVoucherPricesForYear).toHaveBeenCalledWith(2027);
    expect(mockVoucherPricesForYear).toHaveLastReturnedWith(loading);
    nextYearReady = true;
    refreshView();
    expect(mockVoucherPricesForYear).toHaveBeenLastCalledWith(2027);
    expect(mockVoucherPricesForYear).toHaveLastReturnedWith(loaded2027);
  };
}

describe("mobile client page end-date slide", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(clientsApi.previewEndDateChange).mockReset();
    mockUpdateClient.mockReset().mockResolvedValue({ id: 7 });
    mockSearchParams = new URLSearchParams();
    mockEditingClient = undefined;
    mockVoucherPricesForYear.mockReset().mockReturnValue({ data: mockEmptyPrices, isLoading: false, isError: false });
    act(() => useClientWizardStore.getState().reset());
    ready = true;
    mockTestCalendar();
  });

  it("T1 slides a delayed client's end date when the start moves", async () => {
    await openEdit(delayed);
    await moveStart();
  });

  it("saves a slid rest-day period without asking 서비스 기간 확인", async () => {
    await openEdit(delayed);
    await moveStart();
    save();

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog", { name: "서비스 기간 확인" })).not.toBeInTheDocument();
    expect(update.mock.calls[0][0].dto).toEqual(expect.objectContaining({
      startDate: "2026-11-03",
      endDate: "2026-11-18",
      duration: 10,
      expectedEndDate: "2026-11-17",
      allowBusinessDayMismatch: true,
    }));
    expect(jest.mocked(clientsApi.previewEndDateChange)).not.toHaveBeenCalled();
    expect(update.mock.calls[0][0].dto).not.toHaveProperty("endDateChange");
    expect(screen.queryByText(calendarChangedMessage)).not.toBeInTheDocument();
  });

  it("still asks 서비스 기간 확인 when a typed end date changes the service-day count", async () => {
    await openEdit(delayed);
    await moveStart();
    editDate("endDate", "2026-11-19");
    save();

    expect(await screen.findByRole("dialog", { name: "서비스 기간 확인" })).toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
  });

  it("still asks when the duration changed", async () => {
    await openEdit(delayed);
    await moveStart();
    await chooseFiveDays();
    await waitFor(() => expect(endDate()).toHaveValue("2026-11-09"));
    // Recreate the same 12 service days so only the duration guard can make this ask.
    editDate("endDate", "2026-11-18");
    save();

    expect(await screen.findByRole("dialog", { name: "서비스 기간 확인" })).toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
  });

  it("still asks when Saturday service changes the service-day count", async () => {
    await openEdit(delayed);
    await moveStart();
    toggleSaturday();
    // Keep the same dates even if the Saturday switch auto-recalculates the end.
    editDate("endDate", "2026-11-18");
    expect(endDate()).toHaveValue("2026-11-18");
    save();

    expect(await screen.findByRole("dialog", { name: "서비스 기간 확인" })).toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
  });

  it("asks as before when the calendar cannot count the period", async () => {
    // The save calendar can count the new period (12 days), but not the stored year.
    const calendar = createKrBusinessDayCalendar([], { supportedYears: [2027] });
    refreshForSave.mockResolvedValue({ ok: true, calendar, changed: false });
    await openEdit(delayed);
    editDate("startDate", "2027-11-01");
    editDate("endDate", "2027-11-16");
    expect(endDate()).toHaveValue("2027-11-16");
    save();

    expect(await screen.findByRole("dialog", { name: "서비스 기간 확인" })).toBeInTheDocument();
    expect(update).not.toHaveBeenCalled();
  });

  it("T3 slides a hand-typed end date on the next start edit", async () => {
    await openEdit(normal);
    editDate("endDate", "2026-11-17");
    expect(endDate()).toHaveValue("2026-11-17");
    await moveStart();
  });

  it("T4 preserves the held period while the start date is empty", async () => {
    await openEdit(delayed);
    await act(async () => editDate("startDate", ""));
    expect(endDate()).toHaveValue("2026-11-17");
    await moveStart();
  });

  it("T5 recalculates the slid period when Saturday service is enabled", async () => {
    await openEdit(delayed);
    await moveStart();
    await toggleSaturday();
    await waitFor(() => expect(endDate()).toHaveValue("2026-11-16"));
  });

  it("T6 blocks saving and recalculates the slid period for a new holiday", async () => {
    const calendar = createKrBusinessDayCalendar(["2026-11-18"], { supportedYears: [2026, 2027] });
    refreshForSave.mockResolvedValue({ ok: true, calendar, changed: false });
    await openEdit(delayed);
    await moveStart();
    save();

    expect(await screen.findByText(calendarChangedMessage)).toBeInTheDocument();
    expect(endDate()).toHaveValue("2026-11-19");
    expect(update).not.toHaveBeenCalled();
  });

  it("T7 still uses the duration on a create-mode start edit", async () => {
    await openCreate();
    await waitFor(() => expect(endDate()).toHaveValue("2026-11-13"));
    editDate("endDate", "2026-11-17");
    expect(endDate()).toHaveValue("2026-11-17");
    await moveStart("2026-11-16");
  });

  it("T8 uses the new duration after sliding a delayed period", async () => {
    await openEdit(delayed);
    await moveStart();
    await chooseFiveDays();
    await waitFor(() => expect(endDate()).toHaveValue("2026-11-09"));
  });

  it("T9 slides the held period once the calendar becomes ready", async () => {
    ready = false;
    const refreshView = await openEdit(delayed);
    await act(async () => editDate("startDate", "2026-11-03"));
    expect(endDate()).toHaveValue("2026-11-17");

    ready = true;
    refreshView();
    await waitFor(() => expect(endDate()).toHaveValue("2026-11-18"));
  });

  it("F1-a keeps the slid end date while cross-year voucher prices reload", async () => {
    const finishPriceReload = await openVoucherEdit();
    editDate("startDate", "2027-01-04");
    const endWhileLoading = endDate().value;
    finishPriceReload();

    expect(endDate()).toHaveValue("2027-01-19");
    expect(endWhileLoading).toBe("2027-01-19");
  });

  it("F1-b keeps a typed end date when cross-year voucher prices arrive", async () => {
    const finishPriceReload = await openVoucherEdit();
    editDate("endDate", "2027-01-08");
    expect(endDate()).toHaveValue("2027-01-08");
    expect(mockVoucherPricesForYear).toHaveBeenLastCalledWith(2026);

    editDate("startDate", "2027-01-04");
    editDate("endDate", "2027-01-22");
    finishPriceReload();

    expect(endDate()).toHaveValue("2027-01-22");
  });

  it("F2 keeps a pending duration change when the start changes before the calendar is ready", async () => {
    ready = false;
    const refreshView = await openEdit(delayed);
    chooseFiveDays();
    editDate("startDate", "2026-11-03");
    expect(endDate()).toHaveValue("2026-11-17");

    ready = true;
    refreshView();
    await waitFor(() => expect(endDate()).toHaveValue("2026-11-09"));
  });

  it("G1 uses the new duration after a partial start while the calendar is not ready", async () => {
    ready = false;
    const refreshView = await openEdit(delayed);
    chooseFiveDays();
    editDate("startDate", "2026-11-0");
    expect(field("startDate")).toHaveValue("2026-11-0");
    editDate("startDate", "2026-11-03");
    expect(endDate()).toHaveValue("2026-11-17");

    ready = true;
    refreshView();
    await waitFor(() => expect(endDate()).toHaveValue("2026-11-09"));
  });

  it("G2 uses the new duration chosen while the start is empty and the calendar is ready", async () => {
    await openEdit(delayed);
    editDate("startDate", "");
    chooseFiveDays();
    await moveStart("2026-11-09");
  });

  it("F3 uses the duration for Saturday service after typing over a slid end date", async () => {
    await openEdit(delayed);
    await moveStart();
    editDate("endDate", "2026-11-16");
    toggleSaturday();

    expect(endDate()).toHaveValue("2026-11-13");
  });
});
