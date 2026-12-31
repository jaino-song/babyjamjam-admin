import { clientsApi } from "@/features/clients/api/clients.api";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import type { ComponentProps } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createProblemDetails } from "@babyjamjam/shared";

import { useCreateClient, useUpdateClient } from "@/hooks/useClients";
import { useOutOfPocketPriceInfos, useVoucherPriceInfos } from "@/hooks/useVoucherData";
import { useLocale } from "@/providers/LocaleProvider";
import { useClientDialogStore } from "@/stores/client-dialog-store";

import { createKrBusinessDayCalendar, KR_BUILTIN_CALENDAR } from "@/lib/date/business-days";
import { CALENDAR_CHANGED_FOR_SAVE_MESSAGE } from "@/hooks/calendar-save-message";
import { ClientFormDialog } from "../ClientFormDialog";

jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("@/features/clients/api/clients.api", () => ({
  ...jest.requireActual("@/features/clients/api/clients.api"),
  clientsApi: { previewEndDateChange: jest.fn() },
}));
jest.mock("@/hooks/useClients", () => ({
    useCreateClient: jest.fn(),
    useUpdateClient: jest.fn(),
    useTerminateClient: () => ({ mutateAsync: jest.fn(), isPending: false, refreshAfterStale: jest.fn() }),
}));
jest.mock("@/hooks/useVoucherData", () => ({ useVoucherYears: () => ({ data: [] }), useOutOfPocketPriceInfos: jest.fn(), useVoucherPriceInfos: jest.fn() }));
jest.mock("@/providers/LocaleProvider", () => ({ useLocale: jest.fn() }));
jest.mock("@/stores/client-dialog-store", () => ({ useClientDialogStore: jest.fn() }));
jest.mock("../EmployeeAutocomplete", () => ({ EmployeeAutocomplete: () => null }));
jest.mock("../../employees/EmployeeFormDialog", () => ({ EmployeeFormDialog: () => null }));

const mockedCalendarHook = jest.mocked(useBusinessDayCalendar);
const defaultCalendarHook = mockedCalendarHook.getMockImplementation()!;
const update = jest.fn();
const clearPrefillName = jest.fn();
const normal = {
    id: 77,
    name: "홍길동",
    birthday: "1990-01-01",
    dueDate: "2026-10-20",
    address: "인천시 남동구",
    phone: "010-1234-5678",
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
} as NonNullable<ComponentProps<typeof ClientFormDialog>["client"]>;
const delayed = { ...normal, endDate: "2026-11-17" };
const input = (id: string) => document.getElementById(id) as HTMLInputElement;
const endDate = () => input("endDate");
const editDate = (id: "startDate" | "endDate", value: string) => fireEvent.change(input(id), { target: { value } });
const save = () => fireEvent.click(screen.getByRole("button", { name: "저장" }));
const toggleSaturday = () => act(async () => fireEvent.click(screen.getByRole("switch", { name: "토요일" })));
const calendarChangedMessage = CALENDAR_CHANGED_FOR_SAVE_MESSAGE;

const selectOption = async (label: string, option: string) => {
    // Radix scrolls the selected item into view, which JSDOM does not implement.
    const originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: jest.fn() });
    try {
        fireEvent.keyDown(screen.getByRole("combobox", { name: label }), { key: "Enter" });
        await act(async () => fireEvent.click(await screen.findByRole("option", { name: option })));
    } finally {
        if (originalScrollIntoView) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", originalScrollIntoView);
        else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
};

const chooseFiveDays = () => selectOption("서비스 기간", "1주 (5일)");

async function openEdit(client: typeof normal) {
  const props = { open: true, client, onClose: jest.fn(), onSuccess: jest.fn() };
  const view = render(<ClientFormDialog {...props} />);
  await waitFor(() => expect(input("name")).toHaveValue(client.name));
  return () => view.rerender(<ClientFormDialog {...props} />);
}

async function openCreate() {
  await act(async () => { render(<ClientFormDialog open onClose={jest.fn()} />); });
  await selectOption("서비스 기간", "2주 (10일)");
  editDate("startDate", "2026-11-02");
}

let ready: boolean;
const refreshForSave = jest.fn();
const moveStart = async (expected = "2026-11-18") => {
  editDate("startDate", "2026-11-03");
  await waitFor(() => expect(endDate()).toHaveValue(expected));
};

describe("mobile client dialog end-date slide", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    ready = true;
    refreshForSave.mockResolvedValue({ ok: true, calendar: KR_BUILTIN_CALENDAR, changed: false });
    mockedCalendarHook.mockImplementation(() => ({ ...defaultCalendarHook(), ready, refreshForSave }));
    (useLocale as jest.Mock).mockReturnValue("ko");
    (useClientDialogStore as unknown as jest.Mock).mockImplementation(
      (selector: (state: { prefillName: string; clearPrefillName: jest.Mock }) => unknown) =>
        selector({ prefillName: "", clearPrefillName }),
    );
    (useOutOfPocketPriceInfos as jest.Mock).mockReturnValue({
      data: [{ id: 1, duration: 10, fullPrice: "900000" }, { id: 2, duration: 5, fullPrice: "500000" }],
      isLoading: false,
      isError: false,
    });
    (useVoucherPriceInfos as jest.Mock).mockReturnValue({ data: [], isLoading: false });
    (useCreateClient as jest.Mock).mockReturnValue({ mutateAsync: jest.fn(), isPending: false });
    (useUpdateClient as jest.Mock).mockReturnValue({ mutateAsync: update, isPending: false });
    update.mockResolvedValue(normal);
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

  it("asks about a running service when the period question was skipped", async () => {
    jest.useFakeTimers({
      now: new Date("2026-11-05T12:00:00+09:00"),
      doNotFake: [
        "nextTick", "setImmediate", "clearImmediate", "setInterval", "clearInterval", "setTimeout", "clearTimeout",
        "queueMicrotask", "requestAnimationFrame", "cancelAnimationFrame", "requestIdleCallback", "cancelIdleCallback",
        "hrtime", "performance",
      ],
    });
    try {
      update.mockRejectedValueOnce({
        response: {
          status: 409,
          data: {
            ...createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: "req-start-date-lock" }),
            startDateLock: { serviceStarted: true, recordedSessionCount: 0 },
          },
        },
      });
      await openEdit(delayed);
      await moveStart();
      save();

      await waitFor(() => expect(update).toHaveBeenCalled());
      const firstRequest = update.mock.calls[0][0];
      expect(firstRequest.dto).toMatchObject({
        startDate: "2026-11-03", endDate: "2026-11-18", allowBusinessDayMismatch: true,
      });
      expect(firstRequest.dto).not.toHaveProperty("startDateChangeMode");
      expect(screen.queryByRole("dialog", { name: "서비스 기간 확인" })).not.toBeInTheDocument();
      const started = await screen.findByRole("dialog", { name: "서비스 시작 후 변경" });
      expect(update).toHaveBeenCalledTimes(1);
      fireEvent.click(within(started).getByRole("button", { name: "진행" }));

      await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
      expect(update).toHaveBeenLastCalledWith({
        id: delayed.id, dto: { ...firstRequest.dto, startDateChangeMode: "CONFIRM_STARTED" },
      });
    } finally {
      jest.useRealTimers();
    }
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
    await toggleSaturday();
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
    expect(endDate()).toHaveValue("");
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

  it("T10 counts the held period with the choices it was set with", async () => {
    await openEdit(delayed);
    await toggleSaturday();
    expect(endDate()).toHaveValue("2026-11-17");
    await moveStart("2026-11-16");
  });

  it("F2 keeps a pending duration change when the start changes before the calendar is ready", async () => {
    ready = false;
    const refreshView = await openEdit(delayed);
    await chooseFiveDays();
    editDate("startDate", "2026-11-03");
    expect(endDate()).toHaveValue("2026-11-17");

    ready = true;
    refreshView();
    await waitFor(() => expect(endDate()).toHaveValue("2026-11-09"));
  });

  it("G1 uses the new duration after clearing the start while the calendar is not ready", async () => {
    ready = false;
    const refreshView = await openEdit(delayed);
    await chooseFiveDays();
    await act(async () => editDate("startDate", ""));
    expect(endDate()).toHaveValue("");
    editDate("startDate", "2026-11-03");
    expect(endDate()).toHaveValue("");

    ready = true;
    refreshView();
    await waitFor(() => expect(endDate()).toHaveValue("2026-11-09"));
  });

  it("G2 uses the new duration chosen while the start is empty and the calendar is ready", async () => {
    await openEdit(delayed);
    await act(async () => editDate("startDate", ""));
    await chooseFiveDays();
    await moveStart("2026-11-09");
  });

  it("F3 keeps a typed end date when Saturday service is enabled after a slide", async () => {
    await openEdit(delayed);
    await moveStart();
    editDate("endDate", "2026-11-16");
    await toggleSaturday();
    expect(endDate()).toHaveValue("2026-11-16");
  });
});
