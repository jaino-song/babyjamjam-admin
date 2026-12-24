import { useBusinessDayCalendar, type RefreshForSaveResult } from "@/hooks/useBusinessDayCalendar";
import type { ComponentProps } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createProblemDetails } from "@babyjamjam/shared";
import { AxiosHeaders } from "axios";

import { clientsApi } from "@/features/clients/api/clients.api";
import { useCreateClient, useUpdateClient } from "@/hooks/useClients";
import { useOutOfPocketPriceInfos, useVoucherPriceInfos } from "@/hooks/useVoucherData";
import { useLocale } from "@/providers/LocaleProvider";
import { useClientDialogStore } from "@/stores/client-dialog-store";

import { createKrBusinessDayCalendar, KR_BUILTIN_CALENDAR } from "@/lib/date/business-days";
import { CALENDAR_CHANGED_FOR_SAVE_MESSAGE } from "@/hooks/calendar-save-message";
import { UNSUPPORTED_YEAR_NOTICE_TEXT } from "@/components/app/holidays/calendar-load-notice";
import { ClientFormDialog } from "../ClientFormDialog";
import { testClientSaveConfirmations } from "../save-confirmation.test-support";

jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("@/features/clients/api/clients.api", () => ({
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
const updateMutateAsync = jest.fn();
const clearPrefillName = jest.fn();
const base = "mobile_clients_form-dialog";
const startedTitle = "서비스 시작 후 변경";
const recordsTitle = "제공기록지 회차 처리";
const calendarLoadError = "공휴일 정보를 불러오지 못했어요.";
// "서비스 시작 후 변경" is asked only while the saved service runs (2026-11-02 to 2026-11-13),
// so the clock is pinned inside it. Only Date is faked; timers stay real.
const DURING_SERVICE = new Date("2026-11-05T12:00:00+09:00");
const AFTER_SERVICE = new Date("2026-11-14T12:00:00+09:00");
const FAKE_DATE_ONLY = [
    "nextTick", "setImmediate", "clearImmediate", "setInterval", "clearInterval", "setTimeout", "clearTimeout",
    "queueMicrotask", "requestAnimationFrame", "cancelAnimationFrame", "requestIdleCallback", "cancelIdleCallback",
    "hrtime", "performance",
] as const;
const client = {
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
const twoDayPeriod = { startDate: "2026-12-04", endDate: "2026-12-07", duration: 2 };

const lockedError = (startDateLock?: unknown, status = 409) => ({
    response: {
        status,
        data: {
            ...createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: "req-start-date-lock" }),
            status,
            ...(startDateLock !== undefined && { startDateLock }),
        },
    },
});
const input = (id: string) => document.getElementById(id) as HTMLInputElement;
const button = (name: string) => screen.getByRole("button", { name });
const modal = (title: string) => screen.getByRole("dialog", { name: title });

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

const deferCalendarRefresh = () => {
    let finishRefresh!: (result: RefreshForSaveResult) => void;
    const refresh = new Promise<RefreshForSaveResult>((resolve) => { finishRefresh = resolve; });
    return { refreshForSave: jest.fn(() => refresh), finishRefresh };
};

const renderDialog = async (overrides: Partial<typeof client> = {}) => {
    const props = { open: true, client: { ...client, ...overrides }, onClose: jest.fn(), onSuccess: jest.fn() };
    const view = render(<ClientFormDialog {...props} />);
    await waitFor(() => expect(input("name")).toHaveValue(client.name));
    return { ...view, props };
};

const submitChangedDate = async () => {
    fireEvent.change(input("startDate"), { target: { value: "2026-11-03" } });
    fireEvent.change(input("endDate"), { target: { value: "2026-11-16" } });
    fireEvent.click(button("저장"));
    await waitFor(() => expect(updateMutateAsync).toHaveBeenCalled());
};

const expectKeptForm = (props: Awaited<ReturnType<typeof renderDialog>>["props"]) => {
    expect(updateMutateAsync).toHaveBeenCalledTimes(1);
    expect(props.onClose).not.toHaveBeenCalled();
    expect(props.onSuccess).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(input("startDate")).toHaveValue("2026-11-03");
    expect(screen.getByTestId("client-form-dialog")).toBeInTheDocument();
};

describe("ClientFormDialog start-date confirmation", () => {
    afterEach(() => {
        jest.useRealTimers();
    });

    beforeEach(() => {
        jest.useFakeTimers({ now: DURING_SERVICE, doNotFake: [...FAKE_DATE_ONLY] });
        jest.resetAllMocks();
        mockedCalendarHook.mockImplementation(defaultCalendarHook);
        jest.mocked(clientsApi.previewEndDateChange).mockImplementation(async (_id, { endDate, expectedEndDate }) => ({
            status: 200,
            statusText: "OK",
            headers: {},
            config: { headers: new AxiosHeaders() },
            data: {
                kind: "NONE",
                period: {
                    before: { startDate: client.startDate, endDate: expectedEndDate ?? null },
                    after: { startDate: client.startDate, endDate },
                },
                decisionKey: null,
                sessionCount: null,
                refusal: null,
                preview: null,
            },
        }));
        (useLocale as jest.Mock).mockReturnValue("ko");
        (useClientDialogStore as unknown as jest.Mock).mockImplementation(
            (selector: (state: { prefillName: string; clearPrefillName: jest.Mock }) => unknown) =>
                selector({ prefillName: "", clearPrefillName }),
        );
        (useOutOfPocketPriceInfos as jest.Mock).mockReturnValue({ data: [], isLoading: false, isError: false });
        (useVoucherPriceInfos as jest.Mock).mockReturnValue({ data: [], isLoading: false });
        (useCreateClient as jest.Mock).mockReturnValue({ mutateAsync: jest.fn(), isPending: false });
        (useUpdateClient as jest.Mock).mockReturnValue({ mutateAsync: updateMutateAsync, isPending: false });
        updateMutateAsync.mockResolvedValue(client);
    });

    testClientSaveConfirmations({
        async open(overrides) {
            const { props, rerender } = await renderDialog(overrides);
            return {
                async reopen() {
                    await act(async () => rerender(<ClientFormDialog {...props} open={false} />));
                    await act(async () => rerender(<ClientFormDialog {...props} />));
                },
            };
        },
        edit(id, value) {
            fireEvent.change(input(id), { target: { value } });
        },
        update: updateMutateAsync,
    });

    const documentTitle = "확인이 필요해요";
    const contractList = "계약서와 달라지는 수정 사항";
    const recordList = "제공기록지와 달라지는 수정 사항";
    const completedDocuments = { documentStatus: "completed", serviceRecordCompleted: true } as const;

    const openDocumentConfirmation = async (endDate: string) => {
        fireEvent.change(input("endDate"), { target: { value: endDate } });
        fireEvent.click(button("저장"));
        return screen.findByRole("dialog", { name: documentTitle });
    };

    it("keeps the document question and both change lists while the edit dialog exits", async () => {
        const original = window.getComputedStyle.bind(window);
        const style = jest.spyOn(window, "getComputedStyle").mockImplementation((element) => {
            const computed = original(element);
            if (element.getAttribute("data-component") === `${base}_document-change-confirmation`) {
                // Radix expects a live computed style, unlike the snapshot in JSDOM.
                Object.defineProperty(computed, "animationName", {
                    get: () => element.getAttribute("data-state") === "closed" ? "test-exit" : "none",
                });
            }
            return computed;
        });
        try {
            await renderDialog(completedDocuments);
            const dialog = await openDocumentConfirmation("2026-11-15");
            const copy = "계약서와 제공기록지 전자문서가 완료된 상태여서 전자문서는 변경할 수 없어요. 그래도 수정할까요?";
            expect(dialog).toHaveAccessibleDescription(copy);
            fireEvent.click(within(dialog).getByRole("button", { name: "취소" }));

            expect(dialog).toBeInTheDocument();
            expect(dialog).toHaveAttribute("data-state", "closed");
            expect(within(dialog).getByText(copy)).toBeInTheDocument();
            expect(within(dialog).getByText(contractList)).toBeInTheDocument();
            expect(within(dialog).getByText(recordList)).toBeInTheDocument();
            expect(within(dialog).getAllByText("2026.11.15", { selector: "strong" })).toHaveLength(2);
        } finally {
            style.mockRestore();
        }
    });

    it("uses the next document question and change lists after reopening the edit confirmation", async () => {
        await renderDialog(completedDocuments);
        const first = await openDocumentConfirmation("2026-11-15");
        expect(within(first).getByText(recordList)).toBeInTheDocument();
        fireEvent.click(within(first).getByRole("button", { name: "취소" }));

        fireEvent.change(input("phone"), { target: { value: "010-1234-9876" } });
        const second = await openDocumentConfirmation("2026-11-13");
        expect(second).toHaveAccessibleDescription("계약서 전자문서가 완료된 상태여서 전자문서는 변경할 수 없어요. 그래도 수정할까요?");
        expect(within(second).getByText(contractList)).toBeInTheDocument();
        expect(within(second).getByText("010-1234-9876", { selector: "strong" })).toBeInTheDocument();
        expect(within(second).queryByText(recordList)).not.toBeInTheDocument();
        expect(updateMutateAsync).not.toHaveBeenCalled();
    });

    it("disables saving a changed service period while the calendar is loading", async () => {
        const calendar = defaultCalendarHook();
        const refreshForSave = jest.fn(calendar.refreshForSave);
        mockedCalendarHook.mockReturnValue({ ...calendar, ready: false, error: null, refreshForSave });
        await renderDialog();
        fireEvent.change(input("endDate"), { target: { value: "2026-11-12" } });

        expect(screen.getByRole("status")).toHaveTextContent("공휴일 정보를 불러오는 중이에요…");
        const save = button("저장");
        expect(save).toBeDisabled();
        fireEvent.click(save);
        expect(refreshForSave).not.toHaveBeenCalled();
        expect(updateMutateAsync).not.toHaveBeenCalled();
    });

    it("shows the calendar load error and retries without saving the changed period", async () => {
        const calendar = defaultCalendarHook();
        const refreshForSave = jest.fn(calendar.refreshForSave);
        const retry = jest.fn();
        mockedCalendarHook.mockReturnValue({ ...calendar, ready: false, error: "load-failed", refreshForSave, retry });
        await renderDialog();
        fireEvent.change(input("endDate"), { target: { value: "2026-11-12" } });

        const notice = screen.getByRole("alert");
        expect(notice).toHaveTextContent(calendarLoadError);
        await userEvent.setup().click(within(notice).getByRole("button", { name: "다시 시도" }));
        expect(retry).toHaveBeenCalledTimes(1);
        expect(refreshForSave).not.toHaveBeenCalled();
        expect(updateMutateAsync).not.toHaveBeenCalled();
    });

    it("refuses to save from an open period confirmation when the calendar becomes unready", async () => {
        const calendar = defaultCalendarHook();
        const refreshForSave = jest.fn(calendar.refreshForSave);
        mockedCalendarHook.mockReturnValue({ ...calendar, refreshForSave });
        const { rerender, props } = await renderDialog();
        fireEvent.change(input("endDate"), { target: { value: "2026-11-12" } });
        fireEvent.click(button("저장"));
        const question = await screen.findByRole("dialog", { name: "서비스 기간 확인" });
        expect(refreshForSave).toHaveBeenCalledTimes(1);

        mockedCalendarHook.mockReturnValue({ ...calendar, ready: false, error: null, refreshForSave });
        rerender(<ClientFormDialog {...props} />);
        await userEvent.setup().click(within(question).getByRole("button", { name: "확인" }));

        expect(refreshForSave).toHaveBeenCalledTimes(1);
        expect(updateMutateAsync).not.toHaveBeenCalled();
        expect(question).not.toBeInTheDocument();
    });

    it("asks before saving a hand-typed end date with fewer service days than the duration", async () => {
        await renderDialog();
        fireEvent.change(input("endDate"), { target: { value: "2026-11-12" } });
        fireEvent.click(button("저장"));

        const question = await screen.findByRole("dialog", { name: "서비스 기간 확인" });
        expect(question).toHaveTextContent("서비스 제공 일수 기준으로 서비스 기간이 맞지 않아요. 그래도 저장할까요?");
        expect(updateMutateAsync).not.toHaveBeenCalled();
        fireEvent.click(within(question).getByRole("button", { name: "확인" }));
        await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
        expect(updateMutateAsync).toHaveBeenCalledWith({
            id: client.id,
            dto: {
                startDate: "2026-11-02", endDate: "2026-11-12", duration: 10,
                expectedEndDate: "2026-11-13", allowBusinessDayMismatch: true,
            },
        });
    });

    it("keeps an existing duration mismatch out of an address-only save", async () => {
        await renderDialog({ endDate: "2026-11-12" });
        expect(input("endDate")).toHaveValue("2026-11-12");
        fireEvent.change(input("address"), { target: { value: "수정 주소" } });
        fireEvent.click(button("저장"));
        await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
        expect(updateMutateAsync).toHaveBeenCalledWith({ id: client.id, dto: { address: "수정 주소" } });
        expect(screen.queryByRole("dialog", { name: "서비스 기간 확인" })).not.toBeInTheDocument();
    });

    it("moves the end date with the start date and saves without a period confirmation", async () => {
        await renderDialog(twoDayPeriod);
        fireEvent.change(input("startDate"), { target: { value: "2026-12-07" } });
        await waitFor(() => expect(input("endDate")).toHaveValue("2026-12-08"));
        fireEvent.click(button("저장"));

        await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
        expect(updateMutateAsync).toHaveBeenCalledWith({
            id: client.id,
            dto: { startDate: "2026-12-07", endDate: "2026-12-08", duration: 2, expectedEndDate: "2026-12-07" },
        });
        expect(screen.queryByRole("dialog", { name: "서비스 기간 확인" })).not.toBeInTheDocument();
    });

    it("recomputes the end date from the existing start date when duration changes", async () => {
        jest.mocked(useOutOfPocketPriceInfos).mockReturnValue({
            data: [{ id: 1, duration: 2, fullPrice: "900000" }, { id: 2, duration: 3, fullPrice: "950000" }],
            isLoading: false,
        } as ReturnType<typeof useOutOfPocketPriceInfos>);
        await renderDialog(twoDayPeriod);
        await selectOption("서비스 기간", "3일");

        await waitFor(() => expect(input("endDate")).toHaveValue("2026-12-08"));
        expect(input("startDate")).toHaveValue("2026-12-04");
    });

    it("clears the end date when the start date is emptied", async () => {
        await renderDialog(twoDayPeriod);
        fireEvent.change(input("startDate"), { target: { value: "" } });
        await waitFor(() => expect(input("endDate")).toHaveValue(""));
    });

    it("clears the end date when changing customer type resets the duration", async () => {
        await renderDialog(twoDayPeriod);
        fireEvent.click(screen.getByRole("tab", { name: "바우처 고객" }));
        await waitFor(() => expect(input("endDate")).toHaveValue(""));
        expect(input("startDate")).toHaveValue("2026-12-04");
    });

    it("clears the end date when selecting a different voucher type resets the duration", async () => {
        await renderDialog({ voucherClient: true, type: "A가1형" });
        expect(input("endDate")).toHaveValue(client.endDate);

        await selectOption("바우처 유형", "A통합-1형");

        expect(screen.getByRole("combobox", { name: "바우처 유형" })).toHaveTextContent("A통합-1형");
        expect(input("endDate")).toHaveValue("");
        expect(input("startDate")).toHaveValue(client.startDate);
    });

    it("keeps a hand-typed end date after a service-day switch and sends that value", async () => {
        await renderDialog(twoDayPeriod);
        fireEvent.change(input("startDate"), { target: { value: "2026-12-11" } });
        await waitFor(() => expect(input("endDate")).toHaveValue("2026-12-14"));
        fireEvent.change(input("endDate"), { target: { value: "2026-12-15" } });
        await act(async () => fireEvent.click(screen.getByRole("switch", { name: "토요일" })));
        expect(input("endDate")).toHaveValue("2026-12-15");
        fireEvent.click(button("저장"));

        const question = await screen.findByRole("dialog", { name: "서비스 기간 확인" });
        fireEvent.click(within(question).getByRole("button", { name: "확인" }));
        await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
        expect(updateMutateAsync).toHaveBeenCalledWith({
            id: client.id,
            dto: {
                startDate: "2026-12-11", endDate: "2026-12-15", duration: 2, expectedEndDate: "2026-12-07",
                allowSaturdayService: true, allowBusinessDayMismatch: true,
            },
        });
    });

    it("slides a hand-typed end date on the next start-date edit", async () => {
        await renderDialog(twoDayPeriod);
        fireEvent.change(input("endDate"), { target: { value: "2026-12-10" } });
        fireEvent.change(input("startDate"), { target: { value: "2026-12-07" } });
        await waitFor(() => expect(input("endDate")).toHaveValue("2026-12-11"));
    });

    it("recomputes an auto end date when Saturday service is enabled", async () => {
        await renderDialog(twoDayPeriod);
        fireEvent.change(input("startDate"), { target: { value: "2026-12-11" } });
        await waitFor(() => expect(input("endDate")).toHaveValue("2026-12-14"));
        fireEvent.click(screen.getByRole("switch", { name: "토요일" }));
        await waitFor(() => expect(input("endDate")).toHaveValue("2026-12-12"));
        fireEvent.click(button("저장"));

        await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
        expect(updateMutateAsync.mock.calls[0][0].dto).toMatchObject({ endDate: "2026-12-12", allowSaturdayService: true });
        expect(updateMutateAsync.mock.calls[0][0].dto).not.toHaveProperty("allowBusinessDayMismatch");
    });

    it("calculates a cross-year end date once both requested years are ready", async () => {
        const initialCalendar = createKrBusinessDayCalendar([], { supportedYears: [2026, 2027] });
        const loadedCalendar = createKrBusinessDayCalendar([], { supportedYears: [2032, 2033] });
        const calculateBeforeLoad = jest.spyOn(initialCalendar, "calcEndDateBusinessDays");
        const calculateAfterLoad = jest.spyOn(loadedCalendar, "calcEndDateBusinessDays");
        let ready = false;
        mockedCalendarHook.mockImplementation((options) => {
            const loadingNewYears = options?.extraYears?.includes(2032);
            return {
                ...defaultCalendarHook(),
                ready: !loadingNewYears || ready,
                calendar: loadingNewYears && ready ? loadedCalendar : initialCalendar,
            };
        });
        const { props, rerender } = await renderDialog(twoDayPeriod);
        await act(async () => fireEvent.change(input("startDate"), { target: { value: "2032-12-31" } }));
        expect(mockedCalendarHook).toHaveBeenLastCalledWith({ extraYears: [2032, 2033, 2026] });
        expect(input("endDate")).toHaveValue("2026-12-07");
        expect(calculateBeforeLoad).not.toHaveBeenCalled();

        ready = true;
        rerender(<ClientFormDialog {...props} />);
        await waitFor(() => expect(input("endDate")).toHaveValue("2033-01-03"));
        expect(mockedCalendarHook).toHaveBeenLastCalledWith({ extraYears: [2032, 2033] });
        expect(calculateAfterLoad).toHaveBeenCalledTimes(1);
        expect(calculateAfterLoad).toHaveBeenCalledWith("2032-12-31", 2);
    });

    it("refuses to start saving when the calendar is ready but the end date is still pending", async () => {
        const loadedCalendar = createKrBusinessDayCalendar([], { supportedYears: [2024, 2025, 2026, 2027] });
        const refreshForSave = jest.fn().mockResolvedValue({ ok: true, calendar: loadedCalendar, changed: false });
        const calendarResult = { ...defaultCalendarHook(), refreshForSave };
        mockedCalendarHook.mockImplementation((options) => ({
            ...calendarResult,
            ready: !options?.extraYears?.includes(2024),
        }));
        const { props, rerender } = await renderDialog(twoDayPeriod);
        fireEvent.change(input("startDate"), { target: { value: "2024-12-31" } });
        expect(button("저장")).toBeDisabled();

        mockedCalendarHook.mockReturnValue({ ...calendarResult, calendar: loadedCalendar });
        rerender(<ClientFormDialog {...props} />);
        // A save click can arrive after the ready render enables the button, before the queued calculation.
        expect(input("endDate")).toHaveValue(twoDayPeriod.endDate);
        expect(button("저장")).toBeEnabled();
        await act(async () => fireEvent.click(button("저장")));

        expect(input("endDate")).toHaveValue("2025-01-01");
        expect(refreshForSave).not.toHaveBeenCalled();
        expect(updateMutateAsync).not.toHaveBeenCalled();
    });

    it("clears the end date and blocks saving when the calendar cannot cover the period", async () => {
        const calendar = createKrBusinessDayCalendar([], { supportedYears: [2026] });
        const refreshForSave = jest.fn();
        mockedCalendarHook.mockReturnValue({ ...defaultCalendarHook(), calendar, refreshForSave });
        await renderDialog(twoDayPeriod);
        fireEvent.change(input("startDate"), { target: { value: "2026-12-31" } });

        expect(await screen.findByText(UNSUPPORTED_YEAR_NOTICE_TEXT)).toBeInTheDocument();
        expect(input("endDate")).toHaveValue("");
        expect(button("저장")).toBeDisabled();
        fireEvent.click(button("저장"));
        expect(refreshForSave).not.toHaveBeenCalled();
        expect(updateMutateAsync).not.toHaveBeenCalled();
    });

    it("does not open a stale period confirmation when the edited end year becomes unsupported during refresh", async () => {
        const calendar = createKrBusinessDayCalendar([], { supportedYears: [2032] });
        const { refreshForSave, finishRefresh } = deferCalendarRefresh();
        mockedCalendarHook.mockReturnValue({ ...defaultCalendarHook(), calendar, refreshForSave });
        await renderDialog({ startDate: "2032-12-06", endDate: "2032-12-07", duration: 2 });
        fireEvent.change(input("endDate"), { target: { value: "2032-12-08" } });
        fireEvent.click(button("저장"));
        expect(refreshForSave).toHaveBeenCalledTimes(1);

        // The dates still request the same calendar years while the first save refreshes.
        await act(async () => fireEvent.change(input("startDate"), { target: { value: "2032-12-31" } }));
        expect(input("endDate")).toHaveValue("");
        expect(screen.getByText(UNSUPPORTED_YEAR_NOTICE_TEXT)).toBeInTheDocument();
        await act(async () => finishRefresh({ ok: true, calendar, changed: false }));

        expect(updateMutateAsync).not.toHaveBeenCalled();
        expect(clientsApi.previewEndDateChange).not.toHaveBeenCalled();
        expect(refreshForSave).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole("dialog", { name: "서비스 기간 확인" })).not.toBeInTheDocument();
        expect(button("저장")).toBeDisabled();
    });

    it("clears an auto end date and blocks saving when the fresh calendar cannot cover its year", async () => {
        const loadedCalendar = createKrBusinessDayCalendar([], { supportedYears: [2026, 2027] });
        const freshCalendar = createKrBusinessDayCalendar([], { supportedYears: [2026] });
        const refreshForSave = jest.fn().mockResolvedValue({ ok: true, calendar: freshCalendar, changed: true });
        mockedCalendarHook.mockReturnValue({ ...defaultCalendarHook(), calendar: loadedCalendar, refreshForSave });
        await renderDialog(twoDayPeriod);
        await act(async () => fireEvent.change(input("startDate"), { target: { value: "2026-12-31" } }));
        expect(input("endDate")).toHaveValue("2027-01-01");

        await act(async () => fireEvent.click(button("저장")));

        expect(refreshForSave).toHaveBeenCalledTimes(1);
        expect(updateMutateAsync).not.toHaveBeenCalled();
        expect(input("endDate")).toHaveValue("");
        expect(screen.getByText(UNSUPPORTED_YEAR_NOTICE_TEXT)).toBeInTheDocument();
        expect(button("저장")).toBeDisabled();
    });

    it.each([false, true])("updates an auto end date and stops the save when the fresh calendar differs (changed: %s)", async (changed) => {
        const calendar = createKrBusinessDayCalendar(["2026-12-08"], { supportedYears: [2026, 2027] });
        const refreshForSave = jest.fn().mockResolvedValue({ ok: true, calendar, changed });
        mockedCalendarHook.mockReturnValue({ ...defaultCalendarHook(), refreshForSave });
        await renderDialog(twoDayPeriod);
        fireEvent.change(input("startDate"), { target: { value: "2026-12-07" } });
        await waitFor(() => expect(input("endDate")).toHaveValue("2026-12-08"));
        fireEvent.click(button("저장"));

        expect(await screen.findByText(CALENDAR_CHANGED_FOR_SAVE_MESSAGE)).toBeInTheDocument();
        expect(input("endDate")).toHaveValue("2026-12-09");
        expect(refreshForSave).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole("dialog", { name: "서비스 기간 확인" })).not.toBeInTheDocument();
        expect(updateMutateAsync).not.toHaveBeenCalled();
    });

    it("keeps a hand-typed end date when the fresh calendar would recalculate it", async () => {
        const calendar = createKrBusinessDayCalendar(["2026-12-08"], { supportedYears: [2026, 2027] });
        const refreshForSave = jest.fn().mockResolvedValue({ ok: true, calendar, changed: false });
        mockedCalendarHook.mockReturnValue({ ...defaultCalendarHook(), refreshForSave });
        await renderDialog(twoDayPeriod);
        fireEvent.change(input("startDate"), { target: { value: "2026-12-07" } });
        await waitFor(() => expect(input("endDate")).toHaveValue("2026-12-08"));
        fireEvent.change(input("endDate"), { target: { value: "2026-12-10" } });
        fireEvent.click(button("저장"));

        const question = await screen.findByRole("dialog", { name: "서비스 기간 확인" });
        fireEvent.click(within(question).getByRole("button", { name: "확인" }));
        await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
        expect(updateMutateAsync.mock.calls[0][0].dto).toMatchObject({ endDate: "2026-12-10", allowBusinessDayMismatch: true });
        expect(screen.queryByText(CALENDAR_CHANGED_FOR_SAVE_MESSAGE)).not.toBeInTheDocument();
    });

    it("discards a save when the auto end date is overwritten during calendar refresh", async () => {
        const { refreshForSave, finishRefresh } = deferCalendarRefresh();
        mockedCalendarHook.mockReturnValue({ ...defaultCalendarHook(), refreshForSave });
        const { props } = await renderDialog(twoDayPeriod);
        await act(async () => fireEvent.change(input("startDate"), { target: { value: "2026-12-07" } }));
        expect(input("endDate")).toHaveValue("2026-12-08");

        fireEvent.click(button("저장"));
        expect(refreshForSave).toHaveBeenCalledTimes(1);
        fireEvent.change(input("endDate"), { target: { value: "2026-12-10" } });
        await act(async () => finishRefresh({ ok: true, calendar: KR_BUILTIN_CALENDAR, changed: false }));

        expect(updateMutateAsync).not.toHaveBeenCalled();
        expect(input("endDate")).toHaveValue("2026-12-10");
        expect(props.onClose).not.toHaveBeenCalled();
        expect(button("저장")).toBeEnabled();
    });

    it("requests the future period's calendar year and uses the refreshed calendar for the check", async () => {
        const calendar = createKrBusinessDayCalendar(["2032-11-02"], { supportedYears: [2032, 2033] });
        const cachedCalendar = createKrBusinessDayCalendar([], { supportedYears: [2032, 2033] });
        const refreshForSave = jest.fn().mockResolvedValue({ ok: true, calendar, changed: false });
        mockedCalendarHook.mockImplementation((options) => options?.extraYears?.includes(2032)
            ? { ...defaultCalendarHook(), calendar: cachedCalendar, refreshForSave }
            : defaultCalendarHook());

        await renderDialog({ startDate: "2032-11-01", endDate: "2032-11-15" });
        // Nov 1–12 has ten weekdays, but Nov 2 is closed on the branch's refreshed calendar.
        fireEvent.change(input("endDate"), { target: { value: "2032-11-12" } });
        fireEvent.click(button("저장"));

        expect(await screen.findByRole("dialog", { name: "서비스 기간 확인" })).toBeInTheDocument();
        expect(mockedCalendarHook).toHaveBeenLastCalledWith({ extraYears: [2032, 2033] });
        expect(refreshForSave).toHaveBeenCalledTimes(1);
        expect(updateMutateAsync).not.toHaveBeenCalled();
    });

    it.each([
        [{ ok: false }, calendarLoadError],
        [{ ok: true, calendar: KR_BUILTIN_CALENDAR, changed: true }, CALENDAR_CHANGED_FOR_SAVE_MESSAGE],
    ])("blocks a confirmed period when the save-time refresh returns %j", async (result, message) => {
        const refreshForSave = jest.fn()
            .mockResolvedValueOnce({ ok: true, calendar: KR_BUILTIN_CALENDAR, changed: false })
            .mockResolvedValue(result);
        mockedCalendarHook.mockReturnValue({ ...defaultCalendarHook(), refreshForSave });
        await renderDialog();
        fireEvent.change(input("endDate"), { target: { value: "2026-11-12" } });
        fireEvent.click(button("저장"));
        const question = await screen.findByRole("dialog", { name: "서비스 기간 확인" });
        fireEvent.click(within(question).getByRole("button", { name: "확인" }));

        expect(await screen.findByText(message)).toBeInTheDocument();
        expect(screen.queryByRole("dialog", { name: "서비스 기간 확인" })).not.toBeInTheDocument();
        expect(updateMutateAsync).not.toHaveBeenCalled();
    });

    it("silently retries an unstarted service with no records using the exact rejected dto", async () => {
        let rejectSave!: (cause: unknown) => void;
        let finishRetry!: (value: typeof client) => void;
        updateMutateAsync
            .mockImplementationOnce(() => new Promise((_, reject) => { rejectSave = reject; }))
            .mockImplementationOnce(() => new Promise((resolve) => { finishRetry = resolve; }));
        const selector = `[data-component="${base}_start-date-started-confirmation"], `
            + `[data-component="${base}_start-date-records-confirmation"]`;
        const renderedConfirmations: Element[] = [];
        const observer = new MutationObserver((mutations) => {
            for (const mutation of mutations) for (const node of mutation.addedNodes) {
                if (!(node instanceof Element)) continue;
                if (node.matches(selector)) renderedConfirmations.push(node);
                renderedConfirmations.push(...node.querySelectorAll(selector));
            }
        });
        observer.observe(document.body, { childList: true, subtree: true });
        try {
            const { props } = await renderDialog();
            await submitChangedDate();
            const firstRequest = updateMutateAsync.mock.calls[0][0];
            const saveButton = button("저장");
            await act(async () => { rejectSave(lockedError({ serviceStarted: false, recordedSessionCount: 0 })); });
            expect(updateMutateAsync).toHaveBeenCalledTimes(2);
            expect(updateMutateAsync.mock.calls[1][0]).toEqual({
                id: client.id, dto: { ...firstRequest.dto, startDateChangeMode: "CONFIRM_STARTED" },
            });
            expect(firstRequest.dto).not.toHaveProperty("startDateChangeMode");
            expect(document.querySelector(selector)).not.toBeInTheDocument();
            fireEvent.click(saveButton);
            expect(updateMutateAsync).toHaveBeenCalledTimes(2);
            await act(async () => { finishRetry(client); });
            expect(props.onSuccess).toHaveBeenCalledTimes(1);
            expect(props.onSuccess).toHaveBeenCalledWith(client);
            expect(props.onClose).toHaveBeenCalledTimes(1);
            expect(screen.queryByRole("alert")).not.toBeInTheDocument();
            expect(document.querySelector(selector)).not.toBeInTheDocument();
            expect(renderedConfirmations).toEqual([]);
            expect(updateMutateAsync).toHaveBeenCalledTimes(2);
        } finally {
            observer.disconnect();
        }
    });

    it("confirms a started service with the exact rejected dto, then follows the normal success path", async () => {
        updateMutateAsync.mockRejectedValueOnce(lockedError({ serviceStarted: true, recordedSessionCount: 0 }));
        const { props } = await renderDialog();
        await submitChangedDate();
        const confirmation = await screen.findByRole("dialog", { name: startedTitle });
        expect(confirmation).toHaveAttribute("data-component", `${base}_start-date-started-confirmation`);
        expect(confirmation).toHaveTextContent("서비스가 이미 시작되었어요. 그래도 변경할까요?");
        expect(within(confirmation).getAllByRole("button").map((item) => item.textContent)).toEqual(["취소", "진행"]);
        expectKeptForm(props);
        const firstRequest = updateMutateAsync.mock.calls[0][0];
        expect(firstRequest.dto).not.toHaveProperty("startDateChangeMode");
        // A later form change must never rebuild the rejected request during confirmation.
        fireEvent.change(input("address"), { target: { value: "다른 주소" } });
        await userEvent.setup().click(button("진행"));
        await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1));
        expect(updateMutateAsync).toHaveBeenCalledTimes(2);
        expect(updateMutateAsync.mock.calls[1][0]).toEqual({
            id: client.id, dto: { ...firstRequest.dto, startDateChangeMode: "CONFIRM_STARTED" },
        });
        expect(firstRequest.dto).not.toHaveProperty("startDateChangeMode");
        expect(props.onSuccess).toHaveBeenCalledTimes(1);
        expect(props.onSuccess).toHaveBeenCalledWith(client);
        expect(props.onSuccess.mock.invocationCallOrder[0]).toBeLessThan(props.onClose.mock.invocationCallOrder[0]);
    });

    it.each([["처음부터 시작", "RESTART"], ["모두 옮기기", "MOVE"]])(
        "opens records directly and sends %s exactly once",
        async (label, mode) => {
            updateMutateAsync.mockRejectedValueOnce(lockedError({ serviceStarted: true, recordedSessionCount: 3 }));
            const { props } = await renderDialog();
            await submitChangedDate();
            const confirmation = await screen.findByRole("dialog", { name: recordsTitle });
            expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
            expect(confirmation).toHaveAttribute("data-component", `${base}_start-date-records-confirmation`);
            expect(confirmation).toHaveTextContent("이미 제출된 제공기록지 기록이 있어요. 새로운 시작일을 기준으로 1회차부터 작성된 회차까지 모두 옮길까요?");
            expect(within(confirmation).getAllByRole("button").map((item) => item.textContent)).toEqual(["처음부터 시작", "모두 옮기기"]);
            expect(updateMutateAsync).toHaveBeenCalledTimes(1);
            await userEvent.setup().click(button(label));
            await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1));
            expect(updateMutateAsync).toHaveBeenCalledTimes(2);
            expect(updateMutateAsync.mock.calls[1][0]).toEqual({
                id: client.id,
                dto: { ...updateMutateAsync.mock.calls[0][0].dto, startDateChangeMode: mode },
            });
            expect(props.onSuccess).toHaveBeenCalledWith(client);
        },
    );

    it.each(["cancel", "escape", "backdrop"])("%s cancels the started confirmation and keeps edits without an error", async (action) => {
        updateMutateAsync.mockRejectedValueOnce(lockedError({ serviceStarted: true, recordedSessionCount: 0 }));
        const { props } = await renderDialog();
        await submitChangedDate();
        await screen.findByRole("dialog", { name: startedTitle });
        const user = userEvent.setup();
        if (action === "cancel") await user.click(button("취소"));
        else if (action === "escape") await user.keyboard("{Escape}");
        else await user.click(document.querySelector(`[data-component="${base}_start-date-started-confirmation_overlay"]`)!);
        await waitFor(() => expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument());
        expectKeptForm(props);
    });

    it("opens records directly for an unstarted service with records", async () => {
        updateMutateAsync.mockRejectedValueOnce(lockedError({ serviceStarted: false, recordedSessionCount: 2 }));
        const { props } = await renderDialog();
        await submitChangedDate();
        await screen.findByRole("dialog", { name: recordsTitle });
        expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
        expectKeptForm(props);
    });

    it("still asks the started question on the saved end date itself", async () => {
        jest.setSystemTime(new Date("2026-11-13T23:30:00+09:00"));
        updateMutateAsync.mockRejectedValueOnce(lockedError({ serviceStarted: true, recordedSessionCount: 0 }));
        const { props } = await renderDialog();
        await submitChangedDate();
        await screen.findByRole("dialog", { name: startedTitle });
        expectKeptForm(props);
    });

    it("opens records directly once the service has ended", async () => {
        jest.setSystemTime(AFTER_SERVICE);
        updateMutateAsync.mockRejectedValueOnce(lockedError({ serviceStarted: true, recordedSessionCount: 3 }));
        const { props } = await renderDialog();
        await submitChangedDate();
        const confirmation = await screen.findByRole("dialog", { name: recordsTitle });
        expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
        expect(within(confirmation).getByRole("button", { name: "처음부터 시작" })).toBeEnabled();
        expectKeptForm(props);
        await userEvent.setup().click(button("모두 옮기기"));
        await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1));
        expect(updateMutateAsync.mock.calls[1][0]).toEqual({
            id: client.id, dto: { ...updateMutateAsync.mock.calls[0][0].dto, startDateChangeMode: "MOVE" },
        });
    });

    it("saves an ended service with no records without asking", async () => {
        jest.setSystemTime(AFTER_SERVICE);
        updateMutateAsync.mockRejectedValueOnce(lockedError({ serviceStarted: true, recordedSessionCount: 0 }));
        const { props } = await renderDialog();
        await submitChangedDate();
        await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1));
        expect(updateMutateAsync).toHaveBeenCalledTimes(2);
        expect(updateMutateAsync.mock.calls[1][0]).toEqual({
            id: client.id, dto: { ...updateMutateAsync.mock.calls[0][0].dto, startDateChangeMode: "CONFIRM_STARTED" },
        });
        expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
        expect(screen.queryByRole("dialog", { name: recordsTitle })).not.toBeInTheDocument();
        expect(props.onSuccess).toHaveBeenCalledWith(client);
    });

    it("asks a finalized household the records question with 처음부터 시작 disabled, and 모두 옮기기 sends MOVE once", async () => {
        updateMutateAsync.mockRejectedValueOnce(lockedError({ serviceStarted: true, recordedSessionCount: 3, finalized: true }));
        const { props } = await renderDialog();
        await submitChangedDate();
        const confirmation = await screen.findByRole("dialog", { name: recordsTitle });
        expect(confirmation).toHaveAttribute("data-component", `${base}_start-date-records-confirmation`);
        expect(confirmation).toHaveTextContent("이미 제출된 제공기록지 기록이 있어요. 새로운 시작일을 기준으로 1회차부터 작성된 회차까지 모두 옮길까요?");
        expect(within(confirmation).getAllByRole("button").map((item) => item.textContent)).toEqual(["처음부터 시작", "모두 옮기기"]);
        expect(button("처음부터 시작")).toBeDisabled();
        expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
        expectKeptForm(props);
        await userEvent.setup().click(button("모두 옮기기"));
        await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1));
        expect(updateMutateAsync).toHaveBeenCalledTimes(2);
        expect(updateMutateAsync.mock.calls[1][0]).toEqual({
            id: client.id,
            dto: { ...updateMutateAsync.mock.calls[0][0].dto, startDateChangeMode: "MOVE" },
        });
    });

    it("asks a finalized household before service starts instead of retrying silently", async () => {
        updateMutateAsync.mockRejectedValueOnce(lockedError({ serviceStarted: false, recordedSessionCount: 0, finalized: true }));
        const { props } = await renderDialog();
        await submitChangedDate();
        await screen.findByRole("dialog", { name: recordsTitle });
        expect(button("처음부터 시작")).toBeDisabled();
        expectKeptForm(props);
    });

    it.each(["escape", "backdrop"])("%s on the finalized records question sends nothing more and keeps edits", async (action) => {
        updateMutateAsync.mockRejectedValueOnce(lockedError({ serviceStarted: true, recordedSessionCount: 3, finalized: true }));
        const { props } = await renderDialog();
        await submitChangedDate();
        await screen.findByRole("dialog", { name: recordsTitle });
        const user = userEvent.setup();
        if (action === "escape") await user.keyboard("{Escape}");
        else await user.click(document.querySelector(`[data-component="${base}_start-date-records-confirmation_overlay"]`)!);
        await waitFor(() => expect(screen.queryByRole("dialog", { name: recordsTitle })).not.toBeInTheDocument());
        expectKeptForm(props);
    });

    it.each(["escape", "backdrop"])("dismissing records via %s sends no RESTART request", async (action) => {
        updateMutateAsync.mockRejectedValueOnce(lockedError({ serviceStarted: false, recordedSessionCount: 2 }));
        const { props } = await renderDialog();
        await submitChangedDate();
        await screen.findByRole("dialog", { name: recordsTitle });
        const user = userEvent.setup();
        if (action === "escape") await user.keyboard("{Escape}");
        else await user.click(document.querySelector(`[data-component="${base}_start-date-records-confirmation_overlay"]`)!);
        await waitFor(() => expect(screen.queryByRole("dialog", { name: recordsTitle })).not.toBeInTheDocument());
        expectKeptForm(props);
    });

    it.each([undefined, { serviceStarted: true, recordedSessionCount: -1 }])(
        "keeps the existing error UI when the lock is unusable: %j", async (lock) => {
            updateMutateAsync.mockRejectedValueOnce(lockedError(lock));
            const { props } = await renderDialog();
            await submitChangedDate();
            expect(await screen.findByRole("alert")).toHaveTextContent("요청 ID: req-start-date-lock");
            expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
            expect(screen.queryByRole("dialog", { name: recordsTitle })).not.toBeInTheDocument();
            expect(props.onClose).not.toHaveBeenCalled();
            expect(updateMutateAsync).toHaveBeenCalledTimes(1);
        },
    );

    it("does not open confirmation for a status other than 409", async () => {
        updateMutateAsync.mockRejectedValueOnce(lockedError({ serviceStarted: true, recordedSessionCount: 0 }, 400));
        await renderDialog();
        await submitChangedDate();
        await screen.findByRole("alert");
        expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
    });

    it("uses existing error handling for a failed retry, even if it is another lock", async () => {
        updateMutateAsync.mockRejectedValue(lockedError({ serviceStarted: true, recordedSessionCount: 0 }));
        const { props } = await renderDialog();
        await submitChangedDate();
        await screen.findByRole("dialog", { name: startedTitle });
        await userEvent.setup().click(button("진행"));
        expect(await screen.findByRole("alert")).toHaveTextContent("요청 ID: req-start-date-lock");
        expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
        expect(updateMutateAsync).toHaveBeenCalledTimes(2);
        expect(props.onSuccess).not.toHaveBeenCalled();
        expect(props.onClose).not.toHaveBeenCalled();
        expect(input("startDate")).toHaveValue("2026-11-03");
    });

    it("preserves the end-date guard error behavior on retry", async () => {
        updateMutateAsync
            .mockRejectedValueOnce(lockedError({ serviceStarted: false, recordedSessionCount: 2 }))
            .mockRejectedValueOnce({ response: { status: 409, data: createProblemDetails({
                code: "SERVICE_RECORD_WRITE_TARGET_CHANGED", requestId: "req-end-date-changed", status: 409,
            }) } });
        await renderDialog();
        await submitChangedDate();
        await screen.findByRole("dialog", { name: recordsTitle });
        await userEvent.setup().click(button("모두 옮기기"));
        expect(await screen.findByRole("alert")).toHaveTextContent("그동안 서비스 종료일이 바뀌어 저장하지 않았어요.");
        expect(button("저장")).not.toBeDisabled();
    });

    it("disables both records actions while a retry is pending and prevents duplicate sends", async () => {
        let resolveRetry!: (value: typeof client) => void;
        updateMutateAsync
            .mockRejectedValueOnce(lockedError({ serviceStarted: false, recordedSessionCount: 2 }))
            .mockImplementationOnce(() => new Promise((resolve) => { resolveRetry = resolve; }));
        const { props } = await renderDialog();
        await submitChangedDate();
        await screen.findByRole("dialog", { name: recordsTitle });
        await userEvent.setup().click(button("처음부터 시작"));
        expect(button("처음부터 시작")).toBeDisabled();
        expect(button("처리 중")).toBeDisabled();
        expect(button("처리 중").querySelector('[data-slot="button-idle"]')).toHaveTextContent("모두 옮기기");
        expect(modal(recordsTitle)).toHaveAttribute("aria-busy", "true");
        fireEvent.click(button("처음부터 시작"));
        fireEvent.click(button("처리 중"));
        expect(updateMutateAsync).toHaveBeenCalledTimes(2);
        await act(async () => resolveRetry(client));
        expect(props.onClose).toHaveBeenCalledTimes(1);
    });

    it("discards the remembered request on close/reopen and sends the next attempt without a mode", async () => {
        updateMutateAsync.mockRejectedValueOnce(lockedError({ serviceStarted: true, recordedSessionCount: 3 }));
        const { props, rerender } = await renderDialog();
        await submitChangedDate();
        await screen.findByRole("dialog", { name: recordsTitle });
        await act(async () => rerender(<ClientFormDialog {...props} open={false} />));
        await act(async () => rerender(<ClientFormDialog {...props} />));
        expect(screen.queryByRole("dialog", { name: startedTitle })).not.toBeInTheDocument();
        expect(screen.queryByRole("dialog", { name: recordsTitle })).not.toBeInTheDocument();
        expect(input("startDate")).toHaveValue("2026-11-02");
        fireEvent.change(input("address"), { target: { value: "새 주소" } });
        fireEvent.click(button("저장"));
        await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(2));
        expect(updateMutateAsync.mock.calls[1][0]).toEqual({ id: client.id, dto: { address: "새 주소" } });
    });
});
