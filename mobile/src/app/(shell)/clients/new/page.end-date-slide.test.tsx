import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
let mockEditingContractDocument: { id: string } | undefined;
let mockLatePrefill: Partial<Client>;

jest.mock("@/hooks/useBusinessDayCalendar");

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
  useSearchParams: () => mockSearchParams,
}));

jest.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: mockEditingContractDocument }),
}));

jest.mock("@/hooks/useClients", () => ({
  useClient: () => ({ data: mockEditingClient }),
  useCreateClient: () => ({ isPending: false, mutateAsync: mockCreateClient }),
  useUpdateClient: () => ({ isPending: false, mutateAsync: mockUpdateClient }),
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

jest.mock("@/services/api", () => ({
  eformsignApi: { getDocument: jest.fn() },
}));

jest.mock("@/lib/eformsign/client-prefill", () => ({
  buildClientEditPrefillFromEformsignDocument: () => mockLatePrefill,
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
    mockUpdateClient.mockReset().mockResolvedValue({ id: 7 });
    mockSearchParams = new URLSearchParams();
    mockEditingClient = undefined;
    mockEditingContractDocument = undefined;
    mockLatePrefill = {};
    mockVoucherPricesForYear.mockReset().mockReturnValue({ data: mockEmptyPrices, isLoading: false, isError: false });
    act(() => useClientWizardStore.getState().reset());
    ready = true;
    mockTestCalendar();
  });

  it("T1 slides a delayed client's end date when the start moves", async () => {
    await openEdit(delayed);
    await moveStart();
  });

  it("T2 confirms the slid period and submits it exactly once", async () => {
    await openEdit(delayed);
    await moveStart();
    save();

    const question = await screen.findByRole("dialog", { name: "서비스 기간 확인" });
    expect(update).not.toHaveBeenCalled();
    fireEvent.click(within(question).getByRole("button", { name: "확인" }));

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0][0].dto).toEqual(expect.objectContaining({
      startDate: "2026-11-03",
      endDate: "2026-11-18",
      duration: 10,
      expectedEndDate: "2026-11-17",
      allowBusinessDayMismatch: true,
    }));
    expect(screen.queryByText(calendarChangedMessage)).not.toBeInTheDocument();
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
    editDate("startDate", "2026-12-21");
    const endWhileLoading = endDate().value;
    finishPriceReload();

    expect(endDate()).toHaveValue("2027-01-05");
    expect(endWhileLoading).toBe("2027-01-05");
  });

  it("F1-b keeps a typed end date when cross-year voucher prices arrive", async () => {
    const finishPriceReload = await openVoucherEdit();
    editDate("endDate", "2027-01-08");
    expect(endDate()).toHaveValue("2027-01-08");

    finishPriceReload();

    expect(endDate()).toHaveValue("2027-01-08");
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

  it("F4 slides the service period written by the edit-mode contract prefill", async () => {
    const eDocId = "pending-contract-document";
    const refreshView = await openEdit(makeClient({ startDate: "", endDate: "", eDocId }));
    mockLatePrefill = { startDate: delayed.startDate, endDate: delayed.endDate };
    mockEditingContractDocument = { id: eDocId };
    refreshView();

    await waitFor(() => expect(endDate()).toHaveValue("2026-11-17"));
    await moveStart();
  });
});
