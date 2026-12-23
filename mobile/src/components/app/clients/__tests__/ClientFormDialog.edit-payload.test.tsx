import type { ComponentProps } from "react";
import { flushSync } from "react-dom";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createProblemDetails } from "@babyjamjam/shared";

import { clientsApi } from "@/features/clients/api/clients.api";
import { useBusinessDayCalendar, type RefreshForSaveResult } from "@/hooks/useBusinessDayCalendar";
import { useCreateClient, useUpdateClient } from "@/hooks/useClients";
import { useOutOfPocketPriceInfos, useVoucherPriceInfos, useVoucherYears } from "@/hooks/useVoucherData";
import { useLocale } from "@/providers/LocaleProvider";
import { useClientDialogStore } from "@/stores/client-dialog-store";

import { ClientFormDialog } from "../ClientFormDialog";

jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("@/features/clients/api/clients.api", () => {
    const a = jest.requireActual("@/features/clients/api/clients.api");
    return { ...a, clientsApi: { ...a.clientsApi, previewEndDateChange: jest.fn() } };
});

jest.mock("@/hooks/useClients", () => ({
    useCreateClient: jest.fn(),
    useUpdateClient: jest.fn(),
    useTerminateClient: () => ({ mutateAsync: jest.fn(), isPending: false, refreshAfterStale: jest.fn() }),
}));

jest.mock("@/hooks/useVoucherData", () => ({
    useVoucherYears: jest.fn(),
    useOutOfPocketPriceInfos: jest.fn(),
    useVoucherPriceInfos: jest.fn(),
}));

jest.mock("@/providers/LocaleProvider", () => ({
    useLocale: jest.fn(),
}));

jest.mock("@/stores/client-dialog-store", () => ({
    useClientDialogStore: jest.fn(),
}));

// A button per autocomplete, so a test can clear the employee it holds the way staff do.
jest.mock("../EmployeeAutocomplete", () => ({
    EmployeeAutocomplete: (props: { "data-component": string; onChange: (id: number | null) => void }) => (
        <button type="button" onClick={() => props.onChange(null)}>
            {props["data-component"].includes("secondary") ? "clear secondary" : "clear primary"}
        </button>
    ),
}));

jest.mock("../../employees/EmployeeFormDialog", () => ({
    EmployeeFormDialog: () => null,
}));

type DialogClient = NonNullable<ComponentProps<typeof ClientFormDialog>["client"]>;

const END_DATE_CHANGED_MESSAGE =
    "그동안 서비스 종료일이 바뀌어 저장하지 않았어요. 창을 닫고 다시 열어 최신 정보로 수정해 주세요.";

const updateMutateAsync = jest.fn();
const createMutateAsync = jest.fn();

// 2026-11-02 (Mon) .. 2026-11-13 (Fri) is 10 business days.
const storedClient = (overrides: Partial<DialogClient> = {}): DialogClient => ({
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
    ...overrides,
} as unknown as DialogClient);

const input = (id: string) => document.getElementById(id) as HTMLInputElement;
const save = () => fireEvent.click(screen.getByRole("button", { name: "저장" }));

const renderDialog = async (client?: DialogClient) => {
    await act(async () => {
        render(<ClientFormDialog open onClose={jest.fn()} client={client} />);
    });
};

async function confirmMismatchedPeriod() {
    const modal = await screen.findByRole("dialog", { name: "서비스 기간 확인" });
    fireEvent.click(within(modal).getByRole("button", { name: "확인" }));
}

const calledDto = () => updateMutateAsync.mock.calls[0]?.[0]?.dto;

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

describe("mobile ClientFormDialog edit saves do not write back a stale snapshot", () => {
    beforeEach(() => {
        jest.clearAllMocks();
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
        (useLocale as jest.Mock).mockReturnValue("ko");
        (useClientDialogStore as unknown as jest.Mock).mockImplementation(
            (selector: (state: { prefillName: string; clearPrefillName: jest.Mock }) => unknown) =>
                selector({ prefillName: "", clearPrefillName: jest.fn() }),
        );
        (useOutOfPocketPriceInfos as jest.Mock).mockReturnValue({ data: [], isLoading: false, isError: false });
        (useVoucherYears as jest.Mock).mockReturnValue({ data: [] });
        (useVoucherPriceInfos as jest.Mock).mockReturnValue({ data: [], isLoading: false });
        (useCreateClient as jest.Mock).mockReturnValue({ mutateAsync: createMutateAsync, isPending: false });
        (useUpdateClient as jest.Mock).mockReturnValue({ mutateAsync: updateMutateAsync, isPending: false });
        updateMutateAsync.mockResolvedValue({ id: 77 });
        createMutateAsync.mockResolvedValue({ id: 78 });
    });

    it("sends an empty update when nothing changed", async () => {
        await renderDialog(storedClient());

        save();

        await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
        expect(updateMutateAsync).toHaveBeenCalledWith({ id: 77, dto: {} });
    });

    it.each([false, true])("creates with a co-payment received date only when entered (entered=%s)", async (entered) => {
        await renderDialog();
        fireEvent.change(screen.getByLabelText(/이름/), { target: { value: "홍길동" } });
        fireEvent.change(screen.getByLabelText(/생년월일/), { target: { value: "19900101" } });
        fireEvent.change(screen.getByLabelText(/연락처/), { target: { value: "01012345678" } });
        fireEvent.change(screen.getByLabelText(/주소/), { target: { value: "인천시 남동구" } });
        const receivedDate = screen.getByLabelText("본인부담금 수령일");
        expect(receivedDate).toHaveValue("");
        if (entered) fireEvent.change(receivedDate, { target: { value: "20261109" } });

        fireEvent.click(screen.getByRole("button", { name: "생성" }));

        await waitFor(() => expect(createMutateAsync).toHaveBeenCalledTimes(1));
        const [body] = createMutateAsync.mock.calls[0];
        if (entered) expect(body).toHaveProperty("copaymentReceivedDate", "2026-11-09");
        else expect(body).not.toHaveProperty("copaymentReceivedDate");
    });

    it("renders the stored 본인부담금 수령일 directly after 종료일 and saves only its change in the mobile dialog", async () => {
        await renderDialog(storedClient({ copaymentReceivedDate: "2026-11-10", originalDuration: 12 }));
        const endDate = screen.getByLabelText("종료일");
        const receivedDate = screen.getByLabelText("본인부담금 수령일");
        expect(endDate.parentElement?.nextElementSibling).toContainElement(receivedDate);
        expect(receivedDate).toHaveValue("2026-11-10");
        expect(receivedDate).toBeEnabled();

        fireEvent.change(receivedDate, { target: { value: "20261101" } });
        save();

        await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledWith({ id: 77, dto: { copaymentReceivedDate: "2026-11-01" } }));
        expect(clientsApi.previewEndDateChange).not.toHaveBeenCalled();
    });

    it("omits the mobile dialog's unchanged co-payment received date", async () => {
        await renderDialog(storedClient({ copaymentReceivedDate: "2026-11-10" }));
        save();

        await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledWith({ id: 77, dto: {} }));
    });

    it("blocks a malformed co-payment received date in the mobile dialog", async () => {
        await renderDialog(storedClient());
        const receivedDate = screen.getByLabelText("본인부담금 수령일");
        fireEvent.change(receivedDate, { target: { value: "2026-13-40" } });
        await act(async () => { save(); });

        expect(receivedDate).toHaveFocus();
        fireEvent.blur(receivedDate);
        expect(receivedDate).toHaveAccessibleDescription("존재하지 않는 날짜예요");
        expect(updateMutateAsync).not.toHaveBeenCalled();
    });

    it("shows the malformed co-payment received date message underneath its input in the mobile dialog", async () => {
        await renderDialog(storedClient());
        const receivedDate = screen.getByLabelText("본인부담금 수령일");
        const endDate = screen.getByLabelText("종료일");

        fireEvent.change(receivedDate, { target: { value: "2026-13-40" } });
        fireEvent.change(endDate, { target: { value: "2026-13-40" } });
        await act(async () => { save(); });
        fireEvent.blur(endDate);

        expect(receivedDate).toHaveAccessibleDescription("존재하지 않는 날짜예요");
        const receivedDateMessage = document.getElementById(receivedDate.getAttribute("aria-describedby") ?? "");
        expect(receivedDateMessage).toHaveAttribute("data-placement", "underneath");

        expect(endDate).toHaveAccessibleDescription("존재하지 않는 날짜예요");
        const endDateMessage = document.getElementById(endDate.getAttribute("aria-describedby") ?? "");
        expect(endDateMessage?.closest('[data-component$="_label-row"]')).toContainElement(
            screen.getByText("종료일", { selector: "label" }),
        );
        expect(updateMutateAsync).not.toHaveBeenCalled();
    });

    describe("voucher lookup before save", () => {
        const type = "A가1형";
        const prices2026 = { fullPrice: "100000", grant: "50000", actualPrice: "50000" };
        const prices2027 = { fullPrice: "120000", grant: "60000", actualPrice: "60000" };
        const row2026 = { id: 1, type, duration: "5", ...prices2026 };
        const row2027 = { id: 2, type, duration: "5", ...prices2027 };
        const amountFields = ["fullPrice", "grant", "actualPrice"] as const;
        const priceLookup = jest.mocked(useVoucherPriceInfos);
        const calendarHook = jest.mocked(useBusinessDayCalendar);
        const preview = jest.mocked(clientsApi.previewEndDateChange);
        const props = { open: true, onClose: jest.fn() };
        type Lookup = Partial<Pick<ReturnType<typeof useVoucherPriceInfos>, "data" | "isLoading" | "isPaused" | "isError">>;
        let januaryLookup: Lookup;
        let decemberLookup: Lookup;
        let originalCalendar: ReturnType<typeof useBusinessDayCalendar>;
        const originalScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
        const change = (id: string, value: string) => fireEvent.change(input(id), { target: { value } });
        const moveStart = async () => {
            await act(async () => { change("startDate", "2027-01-04"); });
        };
        const register = () => screen.getByRole("button", { name: "생성" });

        beforeEach(() => {
            jest.useFakeTimers({ now: new Date("2026-12-22T12:00:00.000Z"), doNotFake: ["queueMicrotask"] });
            Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: jest.fn() });
            (useVoucherYears as jest.Mock).mockReturnValue({ data: [2027, 2026] });
            originalCalendar = calendarHook();
            decemberLookup = { data: [row2026] };
            januaryLookup = { isLoading: true };
            priceLookup.mockImplementation((_type, year) => (
                year === 2027 ? januaryLookup : decemberLookup
            ) as ReturnType<typeof useVoucherPriceInfos>);
        });

        afterEach(() => {
            calendarHook.mockReturnValue(originalCalendar);
            jest.useRealTimers();
            if (originalScrollIntoView) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", originalScrollIntoView);
            else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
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

        async function choose(id: string, option: string) {
            fireEvent.keyDown(input(id), { key: "Enter" });
            const item = await screen.findByRole("option", { name: option });
            await act(async () => { fireEvent.keyDown(item, { key: "Enter" }); });
            expect(input(id)).toHaveTextContent(option);
        }

        async function openCreate() {
            let view!: ReturnType<typeof render>;
            await act(async () => { view = render(<ClientFormDialog {...props} />); });
            change("name", "홍길동");
            change("birthday", "1990-01-01");
            change("phone", "010-1234-5678");
            change("address", "인천시 남동구");
            await act(async () => { change("startDate", "2026-12-28"); });
            fireEvent.click(within(input("voucherClient")).getAllByRole("tab")[0]);
            await choose("type", "A가-1형");
            await choose("duration", "5일");
            await waitFor(() => expect(input("fullPrice")).toHaveValue("100,000"));
            return view;
        }

        it.each([
            ["loading", { isLoading: true }],
            ["paused", { isPaused: true }],
        ])("waits for a %s 2027 lookup before creating with the new prices", async (_lookup, result) => {
            const view = await openCreate();
            januaryLookup = result;
            await moveStart();
            expect(register()).toBeDisabled();
            const button = register();
            const propsKey = Object.keys(button).find((key) => key.startsWith("__reactProps$"));
            const buttonProps = (button as unknown as Record<string, { onClick: () => void }>)[propsKey ?? ""];
            await act(async () => buttonProps.onClick());
            expect(createMutateAsync).not.toHaveBeenCalled();

            januaryLookup = { data: [row2027] };
            view.rerender(<ClientFormDialog {...props} />);
            await waitFor(() => expect(input("fullPrice")).toHaveValue("120,000"));
            fireEvent.click(register());
            await waitFor(() => expect(createMutateAsync).toHaveBeenCalledWith(expect.objectContaining(prices2027)));
        });

        it("locks all three price inputs while the 2027 lookup is paused and unlocks them when rows arrive", async () => {
            const view = await openCreate();
            januaryLookup = { isPaused: true };
            await moveStart();
            expect(register()).toBeDisabled();
            fireEvent.click(register());
            expect(createMutateAsync).not.toHaveBeenCalled();
            for (const id of amountFields) {
                expect(input(id)).toBeDisabled();
                expect(input(id)).toHaveValue("");
            }

            januaryLookup = { data: [row2027] };
            view.rerender(<ClientFormDialog {...props} />);
            await waitFor(() => {
                for (const [index, id] of amountFields.entries()) {
                    expect(input(id)).toBeEnabled();
                    expect(input(id)).toHaveValue(["120,000", "60,000", "60,000"][index]);
                }
            });
            expect(register()).toBeEnabled();
        });

        it.each(["failed", "missing duration"])("creates without stale prices after a %s 2027 lookup", async (result) => {
            const view = await openCreate();
            await moveStart();
            januaryLookup = result === "failed"
                ? { isError: true }
                : { data: [{ ...row2027, duration: "10" }] };
            view.rerender(<ClientFormDialog {...props} />);
            await waitFor(() => {
                for (const field of amountFields) expect(input(field)).toHaveValue("");
            });
            expect(register()).toBeEnabled();
            fireEvent.click(register());
            await waitFor(() => expect(createMutateAsync).toHaveBeenCalledWith(expect.objectContaining({
                fullPrice: null, grant: null, actualPrice: null,
            })));
        });

        it("creates with hand-edited prices while the 2027 lookup is pending", async () => {
            await openCreate();
            change("fullPrice", "130000");
            await moveStart();
            expect(register()).toBeEnabled();
            fireEvent.click(register());
            await waitFor(() => expect(createMutateAsync).toHaveBeenCalledWith(expect.objectContaining({
                ...prices2026, fullPrice: "130000",
            })));
        });

        it.each([false, true])("locks the support and copay while 2027 prices load (lookup fails: %s)", async (fails) => {
            const view = await openCreate();
            await moveStart();

            for (const id of ["grant", "actualPrice"]) {
                expect(input(id)).toBeDisabled();
                expect(input(id)).toHaveValue("");
            }

            januaryLookup = fails ? { isError: true } : { data: [row2027] };
            view.rerender(<ClientFormDialog {...props} />);
            await waitFor(() => {
                for (const id of ["grant", "actualPrice"]) {
                    expect(input(id)).toBeEnabled();
                    expect(input(id)).toHaveValue(fails ? "" : "60,000");
                }
            });
        });

        async function openVoucherEdit(amounts: Partial<DialogClient> = { fullPrice: null, grant: null, actualPrice: null }) {
            const client = storedClient({
                voucherClient: true, type, duration: 5, startDate: "2026-12-28", endDate: "2027-01-05", ...amounts,
            });
            const view = render(<ClientFormDialog {...props} client={client} />);
            await waitFor(() => expect(input("name")).toHaveValue(client.name));
            return () => view.rerender(<ClientFormDialog {...props} client={client} />);
        }

        it.each(["after closing", "without closing"])("fills cached prices for a second client %s and only saves the address", async (transition) => {
            const firstClient = storedClient({
                voucherClient: true, type, duration: 5, startDate: "2026-12-28", endDate: "2027-01-05",
                fullPrice: null, grant: null, actualPrice: null,
            });
            const secondClient = { ...firstClient, id: 78, name: "이산모", phone: "01012345679" };
            const expectPrices = () => {
                expect(input("fullPrice")).toHaveValue("100,000");
                expect(input("grant")).toHaveValue("50,000");
                expect(input("actualPrice")).toHaveValue("50,000");
            };
            const view = render(<ClientFormDialog {...props} client={firstClient} />);
            await waitFor(expectPrices);

            if (transition === "after closing") {
                view.rerender(<ClientFormDialog {...props} open={false} />);
            }
            view.rerender(<ClientFormDialog {...props} client={secondClient} />);
            await waitFor(() => expect(input("name")).toHaveValue(secondClient.name));
            await waitFor(expectPrices);

            change("address", "인천시 연수구");
            save();
            await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledWith({
                id: secondClient.id,
                dto: { address: "인천시 연수구" },
            }));
        });

        it("saves only the address when opening prices arrive during the calendar refresh", async () => {
            const calendar = deferCalendarRefresh();
            decemberLookup = { isLoading: true };
            const refresh = await openVoucherEdit();
            change("address", "인천시 연수구");
            save();
            expect(calendar.refreshForSave).toHaveBeenCalledTimes(1);

            decemberLookup = { data: [row2026] };
            refresh();
            await waitFor(() => expect(input("fullPrice")).toHaveValue("100,000"));
            await calendar.finish();

            expect(updateMutateAsync).toHaveBeenCalledTimes(1);
            expect(calledDto()).toEqual({ address: "인천시 연수구" });
        });

        it.each([
            ["grant", "55000"],
            ["startDate", "2027-01-04"],
        ])("stops the address save when staff edit %s during the opening lookup", async (id, value) => {
            const calendar = deferCalendarRefresh();
            decemberLookup = { isLoading: true };
            const refresh = await openVoucherEdit();
            change("address", "인천시 연수구");
            save();
            expect(calendar.refreshForSave).toHaveBeenCalledTimes(1);

            decemberLookup = { data: [row2026] };
            refresh();
            await waitFor(() => expect(input("fullPrice")).toHaveValue("100,000"));
            await act(async () => change(id, value));
            await calendar.finish();

            expect(updateMutateAsync).not.toHaveBeenCalled();
        });

        it("stops a save when the selected price row changes during the calendar refresh", async () => {
            const calendar = deferCalendarRefresh();
            januaryLookup = { data: [row2027] };
            const refresh = await openVoucherEdit();
            await moveStart();
            await waitFor(() => expect(input("fullPrice")).toHaveValue("120,000"));
            save();
            expect(calendar.refreshForSave).toHaveBeenCalledTimes(1);

            januaryLookup = { data: [{ ...row2027, id: 3 }] };
            refresh();
            await calendar.finish();

            expect(updateMutateAsync).not.toHaveBeenCalled();
        });

        it("rechecks the price row before saving after an end-date preview", async () => {
            const answer = deferred<Awaited<ReturnType<typeof clientsApi.previewEndDateChange>>>();
            preview.mockReturnValueOnce(answer.promise);
            const refresh = await openVoucherEdit();
            await waitFor(() => expect(input("fullPrice")).toHaveValue("100,000"));
            change("endDate", "2027-01-06");
            save();
            await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));

            await act(async () => {
                answer.resolve({
                    data: {
                        kind: "NONE",
                        decisionKey: null,
                        period: {
                            before: { startDate: "2026-12-28", endDate: "2027-01-05" },
                            after: { startDate: "2026-12-28", endDate: "2027-01-06" },
                        },
                        sessionCount: null,
                        refusal: null,
                        preview: null,
                    },
                } as Awaited<ReturnType<typeof clientsApi.previewEndDateChange>>);
                // Commit the new lookup between the preview hook's check and save's continuation.
                await Promise.resolve();
                decemberLookup = { data: [{ ...row2026, id: 3 }] };
                flushSync(refresh);
            });

            expect(updateMutateAsync).not.toHaveBeenCalled();
            expect(screen.queryByRole("dialog", { name: "서비스 기간 확인" })).not.toBeInTheDocument();
        });

        it("shows a deferred start-date conflict after the selected price row changes", async () => {
            januaryLookup = { data: [row2027] };
            const pendingUpdate = deferred<never>();
            updateMutateAsync.mockReturnValueOnce(pendingUpdate.promise);
            const refresh = await openVoucherEdit();
            await moveStart();
            save();
            await waitFor(() => expect(calledDto()).toMatchObject(prices2027));

            januaryLookup = { data: [{ ...row2027, id: 3 }] };
            refresh();
            const problem = createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: "late-start-date-lock" });
            await act(async () => pendingUpdate.reject({
                response: { status: 409, data: { ...problem, startDateLock: { serviceStarted: false, recordedSessionCount: 3 } } },
            }));

            expect(screen.getByText(problem.detail)).toBeInTheDocument();
            expect(screen.queryByRole("dialog", { name: "제공기록지 회차 처리" })).not.toBeInTheDocument();
            expect(updateMutateAsync).toHaveBeenCalledTimes(1);
        });

        it("saves an unrelated voucher edit during the opening lookup without writing prices", async () => {
            decemberLookup = { isLoading: true };
            await openVoucherEdit();
            change("address", "인천시 연수구");
            expect(screen.getByRole("button", { name: "저장" })).toBeEnabled();
            save();
            await waitFor(() => expect(calledDto()).toEqual({ address: "인천시 연수구" }));
        });

        it("saves a co-payment received date edit during the mobile dialog's opening price lookup", async () => {
            decemberLookup = { isLoading: true };
            await openVoucherEdit();

            change("copaymentReceivedDate", "2026-12-29");
            expect(screen.getByRole("button", { name: "저장" })).toBeEnabled();
            save();

            await waitFor(() => expect(calledDto()).toEqual({ copaymentReceivedDate: "2026-12-29" }));
        });

        it("saves only the co-payment received date after the mobile dialog price table fills the amounts", async () => {
            await openVoucherEdit();
            await waitFor(() => {
                expect(input("fullPrice")).toHaveValue("100,000");
                expect(input("grant")).toHaveValue("50,000");
                expect(input("actualPrice")).toHaveValue("50,000");
            });

            change("copaymentReceivedDate", "2026-12-29");
            save();

            await waitFor(() => expect(calledDto()).toEqual({ copaymentReceivedDate: "2026-12-29" }));
        });

        it("waits after a price driver edit and omits stale prices when the lookup fails", async () => {
            const refresh = await openVoucherEdit();
            await waitFor(() => expect(input("fullPrice")).toHaveValue("100,000"));
            await moveStart();
            expect(screen.getByRole("button", { name: "저장" })).toBeDisabled();
            save();
            expect(updateMutateAsync).not.toHaveBeenCalled();
            januaryLookup = { isError: true };
            refresh();
            await waitFor(() => {
                for (const field of amountFields) expect(input(field)).toHaveValue("");
            });
            save();
            await waitFor(() => expect(calledDto()).toMatchObject({ startDate: "2027-01-04" }));
            for (const field of amountFields) expect(calledDto()).not.toHaveProperty(field);
        });

        it("keeps stored voucher prices off an unrelated edit after a failed lookup", async () => {
            decemberLookup = { isError: true };
            await openVoucherEdit(prices2026);
            expect(input("fullPrice")).toHaveValue("100,000");
            expect(input("grant")).toHaveValue("50,000");
            expect(input("actualPrice")).toHaveValue("50,000");
            change("address", "인천시 연수구");
            save();
            await waitFor(() => expect(calledDto()).toEqual({ address: "인천시 연수구" }));
        });

        it("does not retry a start-date update with prices from a lookup that has since failed", async () => {
            januaryLookup = { data: [row2027] };
            updateMutateAsync.mockRejectedValueOnce({
                response: { status: 409, data: {
                    ...createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: "test-start-date-lock" }),
                    startDateLock: { serviceStarted: false, recordedSessionCount: 3 },
                } },
            });
            const refresh = await openVoucherEdit();
            await moveStart();
            save();
            const confirmation = await screen.findByRole("dialog", { name: "제공기록지 회차 처리" });
            expect(calledDto()).toMatchObject(prices2027);

            januaryLookup = { isError: true };
            refresh();
            await act(async () => { fireEvent.click(within(confirmation).getByRole("button", { name: "모두 옮기기" })); });
            expect(updateMutateAsync).toHaveBeenCalledTimes(1);
            save();
            await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(2));
            expect(updateMutateAsync.mock.calls[1][0].dto).not.toHaveProperty("fullPrice");
        });
    });

    it("saves a cleared due date as null without a field message", async () => {
        await renderDialog(storedClient());

        fireEvent.change(input("dueDate"), { target: { value: "" } });
        save();

        expect(document.getElementById("dueDate-message")).toBeEmptyDOMElement();
        await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledWith({ id: 77, dto: { dueDate: null } }));
    });

    it("blocks saving an incomplete due date with the date message", async () => {
        await renderDialog(storedClient());

        fireEvent.change(input("dueDate"), { target: { value: "202610" } });
        await act(async () => { save(); });

        const dueDate = input("dueDate");
        expect(dueDate).toHaveFocus();
        // The focused field shows a format hint, then the existing error on blur.
        expect(document.getElementById("dueDate-message")).toHaveTextContent("YYYY-MM-DD 형식");
        fireEvent.blur(dueDate);
        expect(document.getElementById("dueDate-message")).toHaveTextContent("YYYY-MM-DD로 입력해 주세요");
        expect(updateMutateAsync).not.toHaveBeenCalled();

        fireEvent.change(dueDate, { target: { value: "" } });
        expect(document.getElementById("dueDate-message")).toBeEmptyDOMElement();
    });

    it("sends only the address for an address-only edit, with no period fields", async () => {
        await renderDialog(storedClient());

        fireEvent.change(input("address"), { target: { value: "인천시 연수구" } });
        save();

        await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
        expect(updateMutateAsync).toHaveBeenCalledWith({ id: 77, dto: { address: "인천시 연수구" } });
    });

    it("sends the recalculated period and guards it with the opening end date when the start date changes", async () => {
        await renderDialog(storedClient());

        fireEvent.change(input("startDate"), { target: { value: "2026-11-03" } });
        await waitFor(() => expect(input("endDate")).toHaveValue("2026-11-16"));
        save();

        await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
        expect(updateMutateAsync).toHaveBeenCalledWith({
            id: 77,
            dto: {
                startDate: "2026-11-03",
                endDate: "2026-11-16",
                duration: 10,
                expectedEndDate: "2026-11-13",
            },
        });
    });

    it("tells staff to reopen the form when the backend reports the end date moved", async () => {
        updateMutateAsync.mockRejectedValue({
            response: {
                status: 409,
                data: createProblemDetails({
                    code: "SERVICE_RECORD_WRITE_TARGET_CHANGED",
                    requestId: "req-end-date-moved",
                    status: 409,
                }),
            },
        });
        await renderDialog(storedClient());

        fireEvent.change(input("endDate"), { target: { value: "2026-11-16" } });
        save();
        await confirmMismatchedPeriod();

        expect(await screen.findByText(END_DATE_CHANGED_MESSAGE)).toBeInTheDocument();
        // The edit stays in the form; nothing was applied and the form is not closed under the user.
        expect(input("endDate")).toHaveValue("2026-11-16");
    });

    it("does not claim the end date moved when the rejected save carried no end-date guard", async () => {
        updateMutateAsync.mockRejectedValue({
            response: {
                status: 409,
                data: createProblemDetails({
                    code: "SERVICE_RECORD_WRITE_TARGET_CHANGED",
                    requestId: "req-other-conflict",
                    status: 409,
                }),
            },
        });
        await renderDialog(storedClient());

        fireEvent.change(input("address"), { target: { value: "인천시 연수구" } });
        save();

        await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
        expect(screen.queryByText(END_DATE_CHANGED_MESSAGE)).not.toBeInTheDocument();
    });

    describe("employees", () => {
        const withEmployees = () => storedClient({
            primaryEmployee: { id: 3, name: "가" },
            secondaryEmployee: { id: 4, name: "나" },
        } as unknown as Partial<DialogClient>);

        it("removes the secondary employee with an explicit null", async () => {
            await renderDialog(withEmployees());

            fireEvent.click(screen.getByRole("button", { name: "clear secondary" }));
            save();

            await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
            expect(updateMutateAsync).toHaveBeenCalledWith({ id: 77, dto: { secondaryEmployeeId: null } });
        });

        it("does not send an employee that was left alone", async () => {
            await renderDialog(withEmployees());

            save();

            await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
            expect(updateMutateAsync).toHaveBeenCalledWith({ id: 77, dto: {} });
        });
    });

    describe("session cut fields", () => {
        const helper = "회차 조정으로 바뀐 값이에요";
        const nonVoucherCut = {
            duration: 18, originalDuration: 20, originalFullPrice: "1000000", originalGrant: "0", originalActualPrice: "1000000",
        };
        const unpricedCut = {
            duration: 10, originalDuration: 15, fullPrice: null, grant: null, actualPrice: null,
            originalFullPrice: null, originalGrant: null, originalActualPrice: null,
        };

        function mockPriceTable() {
            (useOutOfPocketPriceInfos as jest.Mock).mockReturnValue({
                data: [
                    { id: 1, duration: 5, fullPrice: "500000" },
                    { id: 2, duration: 10, fullPrice: "1000000" },
                    { id: 3, duration: 15, fullPrice: "1500000" },
                ],
                isLoading: false,
                isError: false,
            });
        }

        it("disables all six cut voucher fields, showing stored days and amounts", async () => {
            (useVoucherPriceInfos as jest.Mock).mockReturnValue({ data: [{ duration: 15 }], isLoading: false });
            await renderDialog(storedClient({
                voucherClient: true, type: "A통합1형", duration: 14, fullPrice: "2049600", grant: "1216133", actualPrice: "833467",
                originalDuration: 15, originalFullPrice: "2196000", originalGrant: "1303000", originalActualPrice: "893000",
            }));

            for (const tab of within(screen.getByRole("tablist")).getAllByRole("tab")) expect(tab).toBeDisabled();
            expect(input("type")).toBeDisabled();
            expect(input("duration")).toBeDisabled();
            expect(input("duration")).toHaveTextContent(/^14일$/);
            expect(input("duration")).toHaveAccessibleDescription(helper);
            expect(input("fullPrice")).toBeDisabled();
            expect(input("fullPrice")).toHaveValue("2,049,600");
            expect(input("grant")).toBeDisabled();
            expect(input("grant")).toHaveValue("1,216,133");
            expect(input("actualPrice")).toBeDisabled();
            expect(input("actualPrice")).toHaveValue("833,467");
            expect(screen.getAllByText(helper)).toHaveLength(1);
            expect(input("startDate")).toBeEnabled();
            expect(input("endDate")).toBeEnabled();
        });

        it("requests the cut client's stored start year even after the start date is edited", async () => {
            jest.useFakeTimers({ now: new Date("2027-01-12T12:00:00.000Z"), doNotFake: ["queueMicrotask"] });
            try {
                (useVoucherYears as jest.Mock).mockReturnValue({ data: [2027, 2026, 2025] });
                await renderDialog(storedClient({
                    voucherClient: true, type: "A통합1형", duration: 14, originalDuration: 15,
                    startDate: "2026-12-14", endDate: "2027-01-05",
                }));
                expect(useVoucherPriceInfos).toHaveBeenLastCalledWith("A통합1형", 2026);

                await act(async () => {
                    fireEvent.change(input("startDate"), { target: { value: "2027-01-04" } });
                });

                expect(input("startDate")).toHaveValue("2027-01-04");
                expect(useVoucherPriceInfos).toHaveBeenLastCalledWith("A통합1형", 2026);
            } finally {
                jest.useRealTimers();
            }
        });

        it("shows the disabled cut non-voucher fields even when the price lookup fails", async () => {
            (useOutOfPocketPriceInfos as jest.Mock).mockReturnValue({ isLoading: false, isError: true });
            await renderDialog(storedClient(nonVoucherCut));

            for (const tab of within(screen.getByRole("tablist")).getAllByRole("tab")) expect(tab).toBeDisabled();
            expect(input("duration")).toBeDisabled();
            expect(input("duration")).toHaveTextContent(/^18일$/);
            expect(input("fullPrice")).toBeDisabled();
            expect(input("fullPrice")).toHaveValue("900,000");
        });

        it("keeps a missing cut price empty even with a matching table row", async () => {
            mockPriceTable();
            await renderDialog(storedClient(unpricedCut));

            expect(input("fullPrice")).toBeDisabled();
            expect(input("fullPrice")).toHaveValue("");
        });

        it.each([
            ["omitted", {}],
            ["null", { originalDuration: null, originalFullPrice: null, originalGrant: null, originalActualPrice: null }],
        ])("leaves all six never-cut voucher fields editable with %s originals", async (_label, originals) => {
            (useVoucherPriceInfos as jest.Mock).mockReturnValue({ data: [{ duration: 15 }], isLoading: false });
            await renderDialog(storedClient({ voucherClient: true, type: "A통합1형", duration: 15, ...originals }));

            for (const tab of within(screen.getByRole("tablist")).getAllByRole("tab")) expect(tab).toBeEnabled();
            for (const field of ["type", "duration", "fullPrice", "grant", "actualPrice"]) expect(input(field)).toBeEnabled();
            expect(screen.queryByText(helper)).not.toBeInTheDocument();
        });

        it("omits all locked values when saving only a cut client's address", async () => {
            await renderDialog(storedClient(nonVoucherCut));

            fireEvent.change(input("address"), { target: { value: "인천시 연수구" } });
            save();

            await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
            expect(calledDto()).toEqual({ address: "인천시 연수구" });
        });

        it("omits null cut prices when moving the start date after the price table has loaded", async () => {
            mockPriceTable();
            await renderDialog(storedClient(unpricedCut));

            fireEvent.change(input("startDate"), { target: { value: "2026-11-03" } });
            await waitFor(() => expect(input("endDate")).toHaveValue("2026-11-16"));
            save();

            await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
            expect(calledDto()).toEqual({
                startDate: "2026-11-03", endDate: "2026-11-16", expectedEndDate: "2026-11-13", duration: 10,
            });
        });
    });

    describe("prices", () => {
        const PRICE_TABLE = [{ id: 1, duration: 10, fullPrice: "1,000,000" }];

        // A client with no stored prices: opening the form fills them from the price table.
        const unpricedClient = () => storedClient({ fullPrice: null, grant: null, actualPrice: null });

        beforeEach(() => {
            (useOutOfPocketPriceInfos as jest.Mock).mockReturnValue({
                data: PRICE_TABLE,
                isLoading: false,
                isError: false,
            });
        });

        it("requests year-scoped prices from the service start and omits the displayed prices on an unrelated save", async () => {
            jest.useFakeTimers({ now: new Date("2027-01-12T12:00:00.000Z"), doNotFake: ["queueMicrotask"] });
            try {
                (useVoucherYears as jest.Mock).mockReturnValue({ data: [2027, 2026, 2025] });
                const prices2026 = { id: 1, type: "A통합1형", duration: "10", fullPrice: "1000000", grant: "600000", actualPrice: "400000" };
                const prices2027 = { ...prices2026, id: 2, fullPrice: "1100000" };
                const prices = jest.mocked(useVoucherPriceInfos);
                prices.mockImplementation((_type, year) => ({
                    data: year === 2026 ? [prices2026] : [prices2027],
                    isLoading: false,
                }) as ReturnType<typeof useVoucherPriceInfos>);

                await renderDialog(storedClient({
                    voucherClient: true, type: prices2026.type,
                    startDate: "2026-12-14", endDate: "2027-01-05",
                    fullPrice: null, grant: null, actualPrice: null,
                }));
                await waitFor(() => expect(input("fullPrice")).toHaveValue("1,000,000"));
                expect(input("grant")).toHaveValue("600,000");
                expect(input("actualPrice")).toHaveValue("400,000");
                expect(prices).toHaveBeenLastCalledWith(prices2026.type, 2026);
                expect(prices.mock.calls.every(([, year]) => Number.isInteger(year))).toBe(true);

                fireEvent.change(input("address"), { target: { value: "인천시 연수구" } });
                save();
                await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
                expect(calledDto()).toEqual({ address: "인천시 연수구" });
            } finally {
                jest.useRealTimers();
            }
        });

        it("requests the current year when the valid start year is absent from the price table", async () => {
            jest.useFakeTimers({ now: new Date("2027-01-12T12:00:00.000Z"), doNotFake: ["queueMicrotask"] });
            try {
                (useVoucherYears as jest.Mock).mockReturnValue({ data: [2028, 2027, 2026] });
                await renderDialog(storedClient({
                    voucherClient: true, type: "A통합1형",
                    startDate: "2025-12-29", endDate: "2026-01-09",
                }));

                expect(useVoucherPriceInfos).toHaveBeenLastCalledWith("A통합1형", 2027);
            } finally {
                jest.useRealTimers();
            }
        });

        it("does not send the prices the form filled in from the price table on open", async () => {
            await renderDialog(unpricedClient());
            await waitFor(() => expect(input("fullPrice")).toHaveValue("1,000,000"));

            fireEvent.change(input("address"), { target: { value: "인천시 연수구" } });
            save();

            await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
            expect(calledDto()).toEqual({ address: "인천시 연수구" });
        });

        it("sends the table's prices when staff change the dates after the form already filled them in", async () => {
            await renderDialog(unpricedClient());
            await waitFor(() => expect(input("fullPrice")).toHaveValue("1,000,000"));

            fireEvent.change(input("endDate"), { target: { value: "2026-11-16" } });
            save();
            await confirmMismatchedPeriod();

            await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
            expect(calledDto()).toEqual(expect.objectContaining({
                endDate: "2026-11-16",
                expectedEndDate: "2026-11-13",
                fullPrice: "1000000",
                actualPrice: "1000000",
            }));
        });

        it("sends the prices once staff re-price the client", async () => {
            await renderDialog(unpricedClient());
            await waitFor(() => expect(input("fullPrice")).toHaveValue("1,000,000"));

            fireEvent.change(input("fullPrice"), { target: { value: "1,200,000" } });
            save();

            await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
            expect(calledDto()).toEqual({
                fullPrice: "1200000",
                actualPrice: "1200000",
            });
        });

        it("sends a price the table fills in after staff touched a price driver", async () => {
            // The table is not loaded yet when staff change the end date, so the later fill is a re-pricing.
            (useOutOfPocketPriceInfos as jest.Mock).mockReturnValue({ data: [], isLoading: false, isError: false });
            let view!: ReturnType<typeof render>;
            await act(async () => {
                view = render(<ClientFormDialog open onClose={jest.fn()} client={unpricedClient()} />);
            });
            fireEvent.change(input("endDate"), { target: { value: "2026-11-16" } });

            (useOutOfPocketPriceInfos as jest.Mock).mockReturnValue({
                data: PRICE_TABLE,
                isLoading: false,
                isError: false,
            });
            await act(async () => {
                view.rerender(<ClientFormDialog open onClose={jest.fn()} client={unpricedClient()} />);
            });
            await waitFor(() => expect(input("fullPrice")).toHaveValue("1,000,000"));

            save();
            await confirmMismatchedPeriod();

            await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
            expect(calledDto()).toEqual(expect.objectContaining({ fullPrice: "1000000", actualPrice: "1000000" }));
        });

        it("sends a stored client's changed price without touching the period", async () => {
            await renderDialog(storedClient());

            fireEvent.change(input("fullPrice"), { target: { value: "950,000" } });
            save();

            await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
            expect(calledDto()).toEqual({ fullPrice: "950000", actualPrice: "950000" });
        });
    });
});
