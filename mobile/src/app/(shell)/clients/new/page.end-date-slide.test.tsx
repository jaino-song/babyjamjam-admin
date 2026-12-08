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
let mockSearchParams = new URLSearchParams();
let mockEditingClient: Client | undefined;

jest.mock("@/hooks/useBusinessDayCalendar");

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
}));

jest.mock("@/hooks/useEmployees", () => ({
  useEmployees: () => ({ data: [], isLoading: false, refetch: jest.fn() }),
}));

jest.mock("@/hooks/useVoucherData", () => ({
  useAllVoucherPrices: () => ({ data: mockEmptyPrices, isLoading: false, isFetching: false }),
  useOutOfPocketPriceInfos: () => ({ data: mockOutOfPocketPrices, isLoading: false, isError: false }),
  useVoucherPriceInfos: () => ({ data: mockEmptyPrices, isLoading: false, isError: false }),
  useVoucherYears: () => ({ data: mockEmptyPrices }),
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
const moveStart = async (expected = "2026-11-18") => {
  editDate("startDate", "2026-11-03");
  await waitFor(() => expect(endDate()).toHaveValue(expected));
};

describe("mobile client page end-date slide", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUpdateClient.mockReset().mockResolvedValue({ id: 7 });
    mockSearchParams = new URLSearchParams();
    mockEditingClient = undefined;
    act(() => useClientWizardStore.getState().reset());
    ready = true;
    const calendar = KR_BUILTIN_CALENDAR;
    refreshForSave.mockReset().mockResolvedValue({ ok: true, calendar, changed: false });
    mockedCalendarHook.mockReset().mockImplementation(() => ({
      ready, calendar, error: null, retry: jest.fn(), refreshForSave, version: calendar.version,
    }));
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
});
