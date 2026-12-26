import type { ComponentProps } from "react";
import { flushSync } from "react-dom";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createProblemDetails } from "@babyjamjam/shared";
import { createKrBusinessDayCalendar, KR_BUILTIN_HOLIDAYS } from "@babyjamjam/shared/utils/business-days";

import { clientsApi } from "@/features/clients/api/clients.api";
import { useBusinessDayCalendar, type RefreshForSaveResult } from "@/hooks/useBusinessDayCalendar";
import { CALENDAR_CHANGED_FOR_SAVE_MESSAGE } from "@/hooks/calendar-save-message";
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

type PriceLookup = Partial<Pick<ReturnType<typeof useVoucherPriceInfos>, "data" | "isLoading" | "isPaused" | "isError">>;

// A lookup without a year returns every mocked year's rows, and is not ready while one of them is not.
function allYearsLookup(byYear: Record<number, PriceLookup>): PriceLookup {
    const lookups = Object.entries(byYear);
    const isLoading = lookups.some(([, lookup]) => lookup.isLoading);
    const isPaused = lookups.some(([, lookup]) => lookup.isPaused);
    return {
        data: isLoading || isPaused
            ? undefined
            : lookups.flatMap(([year, lookup]) => (lookup.data ?? []).map((row) => ({ ...row, year: Number(year) }))),
        isLoading,
        isPaused,
        isError: lookups.some(([, lookup]) => lookup.isError),
    };
}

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
                year === undefined ? allYearsLookup({ 2027: januaryLookup, 2026: decemberLookup })
                    : year === 2027 ? januaryLookup : decemberLookup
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


        describe("repricing stored voucher amounts", () => {
          const keys = ["fullPrice", "grant", "actualPrice"] as const;
          const button = () => screen.getByRole("button", { name: "저장" });
          const editStart = async (date: string) => {
            await act(async () => { change("startDate", date); });
          };
          const checkAmounts = (amounts: typeof prices2026) => {
            for (const key of keys) {
              const amount = amounts[key].replace(/,/g, "");
              expect(input(key)).toHaveValue(amount ? Number(amount).toLocaleString("ko-KR") : "");
            }
          };
          const submitEdit = async () => {
            save();
            await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
          };
          const expectNoPrices = () => {
            for (const key of keys) expect(calledDto()).not.toHaveProperty(key);
          };

          beforeEach(() => {
            jest.setSystemTime(new Date("2026-12-23T12:00:00.000Z"));
            januaryLookup = { data: [row2027] };
          });

          const opening2027 = { ...prices2027, startDate: "2027-01-04", endDate: "2027-01-08" };

          it("keeps stored amounts editable and omits prices when the start date is cleared", async () => {
            await openVoucherEdit(opening2027);
            await editStart("");
            expect(input("endDate")).toHaveValue("");
            checkAmounts(prices2027);
            for (const key of keys) expect(input(key)).toBeEnabled();
            await submitEdit();
            expect(calledDto()).toMatchObject({ startDate: null });
            expectNoPrices();
          });

          it("keeps stored amounts when the start year has no price table", async () => {
            await openVoucherEdit(opening2027);
            await editStart("2028-01-03");
            expect(input("startDate")).toHaveValue("2028-01-03");
            checkAmounts(prices2027);
          });

          it("reprices and saves the amounts after clearing the start and picking a priced year", async () => {
            await openVoucherEdit(opening2027);
            await editStart("");
            await editStart("2026-12-28");
            checkAmounts(prices2026);
            await submitEdit();
            expect(calledDto()).toMatchObject({ startDate: "2026-12-28", ...prices2026 });
          });

          it.each([prices2026, { fullPrice: "100,000", grant: "50,000", actualPrice: "50,000" }])(
            "reprices a new start year and saves its date and amounts together (%j)", async (stored) => {
              await openVoucherEdit(stored);
              await editStart("2027-01-04");
              checkAmounts(prices2027);
              expect(screen.getByText("자동 반영")).toBeInTheDocument();
              await submitEdit();
              expect(calledDto()).toMatchObject({ startDate: "2027-01-04", ...prices2027 });
            },
          );

          it("sends all three amounts even when one is equal in the two years", async () => {
            const next = { ...row2027, grant: prices2026.grant };
            januaryLookup = { data: [next] };
            await openVoucherEdit(prices2026);
            await editStart("2027-01-04");
            await submitEdit();
            expect(calledDto()).toMatchObject({ startDate: "2027-01-04", ...prices2027, grant: next.grant });
          });

          it("keeps all three stored amounts when one differs from the opening table", async () => {
            const custom = { ...prices2026, grant: "42000" };
            await openVoucherEdit(custom);
            await editStart("2027-01-04");
            checkAmounts(custom);
            expect(screen.queryByText("자동 반영")).not.toBeInTheDocument();
            await submitEdit();
            expectNoPrices();
          });

          describe("across price years", () => {
            const tenDays2025 = { fullPrice: "1,800,000", grant: "1,000,000", actualPrice: "800,000" };
            const tenDays2026 = { fullPrice: "2000000", grant: "1100000", actualPrice: "900000" };
            const tenDays2027 = { fullPrice: "2200000", grant: "1200000", actualPrice: "1000000" };
            const table = (year: number, amounts: typeof tenDays2026) => (
              { data: [{ id: year, type, duration: "10", ...amounts }] }
            );
            // The old rule filled amounts by the END date's year: a 2025 start holding the 2026 amounts.
            const lateStart = { duration: 10, startDate: "2025-12-20", endDate: "2026-01-06" };
            let byYear: Record<number, PriceLookup>;

            beforeEach(() => {
              (useVoucherYears as jest.Mock).mockReturnValue({ data: [2027, 2026, 2025] });
              byYear = {
                2025: table(2025, tenDays2025), 2026: table(2026, tenDays2026), 2027: table(2027, tenDays2027),
              };
              priceLookup.mockImplementation((_type, year) => (
                year === undefined ? allYearsLookup(byYear) : byYear[year] ?? { data: [] }
              ) as ReturnType<typeof useVoucherPriceInfos>);
            });

            it("re-prices next year's table amounts when the start date moves to another year", async () => {
              await openVoucherEdit({ ...lateStart, ...tenDays2026 });
              await editStart("2027-01-04");
              checkAmounts(tenDays2027);
              await submitEdit();
              expect(calledDto()).toMatchObject({ startDate: "2027-01-04", ...tenDays2027 });
            });

            it("keeps all three amounts that match no year's row", async () => {
              const custom = { ...tenDays2026, grant: "42000" };
              await openVoucherEdit({ ...lateStart, ...custom });
              await editStart("2027-01-04");
              checkAmounts(custom);
              await submitEdit();
              expect(calledDto()).toMatchObject({ startDate: "2027-01-04" });
              expectNoPrices();
            });

            it("keeps another year's table amounts when the start date moves within its year", async () => {
              await openVoucherEdit({ ...lateStart, ...tenDays2026 });
              await editStart("2025-12-27");
              checkAmounts(tenDays2026);
              await submitEdit();
              expect(calledDto()).toMatchObject({ startDate: "2025-12-27" });
              expectNoPrices();
            });

            it("restores the other year's table amounts when the start date moves back", async () => {
              await openVoucherEdit({ ...lateStart, ...tenDays2026 });
              await editStart("2027-01-04");
              checkAmounts(tenDays2027);
              await editStart("2025-12-20");
              checkAmounts(tenDays2026);
              await submitEdit();
              expectNoPrices();
            });

            const savedByEndYear = { duration: 10, startDate: "2026-12-24", endDate: "2027-01-08", ...tenDays2027 };

            it("keeps a later year's table amounts when the start date moves within its year", async () => {
              await openVoucherEdit(savedByEndYear);
              await editStart("2026-12-28");
              checkAmounts(tenDays2027);
              await submitEdit();
              expect(calledDto()).toMatchObject({ startDate: "2026-12-28" });
              expectNoPrices();
            });

            it("shows and sends the new year's row for a client already holding it under the old year", async () => {
              await openVoucherEdit(savedByEndYear);
              await editStart("2027-01-04");
              checkAmounts(tenDays2027);
              await submitEdit();
              expect(calledDto()).toMatchObject({ startDate: "2027-01-04", ...tenDays2027 });
            });

            it("locks the amounts and holds the save while the comparison rows load", async () => {
              byYear[2026] = { isLoading: true };
              const rerender = await openVoucherEdit({ ...lateStart, ...tenDays2026 });
              await editStart("2027-01-04");
              for (const key of keys) {
                expect(input(key)).toHaveValue("");
                expect(input(key)).toBeDisabled();
              }
              expect(button()).toBeDisabled();
              save();
              expect(updateMutateAsync).not.toHaveBeenCalled();

              byYear[2026] = table(2026, tenDays2026);
              await act(async () => { rerender(); });
              checkAmounts(tenDays2027);
              await submitEdit();
              expect(calledDto()).toMatchObject({ startDate: "2027-01-04", ...tenDays2027 });
            });

            const noDates = { duration: 10, startDate: null, endDate: null, ...tenDays2026 };

            it("re-prices a client without stored dates when the new start year's row differs", async () => {
              jest.setSystemTime(new Date("2027-01-05T12:00:00.000Z"));
              await openVoucherEdit(noDates);
              await editStart("2027-01-11");
              checkAmounts(tenDays2027);
              await submitEdit();
              expect(calledDto()).toMatchObject({ startDate: "2027-01-11", ...tenDays2027 });
            });

            it("keeps the amounts of a client without stored dates that are the new start year's own", async () => {
              jest.setSystemTime(new Date("2027-01-05T12:00:00.000Z"));
              await openVoucherEdit(noDates);
              await editStart("2026-12-28");
              checkAmounts(tenDays2026);
              await submitEdit();
              expect(calledDto()).toMatchObject({ startDate: "2026-12-28" });
              expectNoPrices();
            });
          });

          it.each(["fullPrice", "actualPrice"] as const)("keeps all stored amounts when only %s differs", async (key) => {
            const custom = { ...prices2026, [key]: "42000" };
            await openVoucherEdit(custom);
            await editStart("2027-01-04");
            checkAmounts(custom);
            await submitEdit();
            expect(calledDto()).toMatchObject({ startDate: "2027-01-04" });
            expectNoPrices();
          });

          it("shows and saves the picked duration and its prices after repricing", async () => {
            const tenDayPrices = { fullPrice: "240000", grant: "110000", actualPrice: "130000" };
            januaryLookup = { data: [row2027, { id: 3, type, duration: "10", ...tenDayPrices }] };
            await openVoucherEdit(prices2026);
            await editStart("2027-01-04");
            checkAmounts(prices2027);
            await choose("duration", "10일");
            checkAmounts(tenDayPrices);
            await submitEdit();
            expect(calledDto()).toMatchObject({ startDate: "2027-01-04", duration: 10, ...tenDayPrices });
          });

          it("reprices a second client in the mounted dialog after editing the first client's price", async () => {
            const first = storedClient({
              voucherClient: true, type, duration: 5, startDate: "2026-12-28", endDate: "2027-01-05", ...prices2026,
            });
            const second = { ...first, id: 78, name: "이산모" };
            const view = render(<ClientFormDialog {...props} client={first} />);
            await waitFor(() => expect(input("name")).toHaveValue(first.name));
            change("fullPrice", "140000");
            expect(input("fullPrice")).toHaveValue("140,000");
            view.rerender(<ClientFormDialog {...props} client={second} />);
            await waitFor(() => expect(input("name")).toHaveValue(second.name));
            await editStart("2027-01-04");
            checkAmounts(prices2027);
            await submitEdit();
            expect(updateMutateAsync).toHaveBeenCalledWith({
              id: second.id, dto: expect.objectContaining({ startDate: "2027-01-04", ...prices2027 }),
            });
          });

          it.each([false, true])("keeps the displayed amounts at the first manual edit (repriced: %s)", async (repriced) => {
            await openVoucherEdit(prices2026);
            if (repriced) await editStart("2027-01-04");
            checkAmounts(repriced ? prices2027 : prices2026);
            change("fullPrice", "140000");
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
            await openVoucherEdit(prices2026);
            await editStart("2027-01-04");
            checkAmounts(prices2027);
            await editStart("2026-12-28");
            checkAmounts(prices2026);
            await submitEdit();
            expectNoPrices();
          });

          it("waits for the new lookup without losing the stored amounts", async () => {
            januaryLookup = { isLoading: true };
            const refresh = await openVoucherEdit(prices2026);
            await editStart("2027-01-04");
            checkAmounts({ fullPrice: "", grant: "", actualPrice: "" });
            for (const key of keys) expect(input(key)).toBeDisabled();
            expect(button()).toBeDisabled();
            save();
            expect(updateMutateAsync).not.toHaveBeenCalled();

            januaryLookup = { data: [row2027] };
            refresh();
            await submitEdit();
            expect(calledDto()).toMatchObject({ startDate: "2027-01-04", ...prices2027 });
          });

          it.each(["failed", "missing duration"])("saves the date without price after a %s new lookup", async (lookup) => {
            const otherDuration = { ...row2027, ...prices2026, duration: "10" };
            januaryLookup = lookup === "failed" ? { isError: true, data: [row2027] } : { data: [otherDuration] };
            await openVoucherEdit(prices2026);
            await editStart("2027-01-04");
            checkAmounts(prices2026);
            await submitEdit();
            expect(calledDto()).toMatchObject({ startDate: "2027-01-04", duration: 5 });
            expectNoPrices();
          });

          it.each([false, true])("waits for the opening lookup before saving (fails: %s)", async (fails) => {
            decemberLookup = { isPaused: true };
            const refresh = await openVoucherEdit(prices2026);
            await editStart("2027-01-04");
            checkAmounts({ fullPrice: "", grant: "", actualPrice: "" });
            for (const key of keys) expect(input(key)).toBeDisabled();
            expect(button()).toBeDisabled();
            save();
            expect(updateMutateAsync).not.toHaveBeenCalled();

            decemberLookup = fails ? { isError: true, data: [row2026] } : { data: [row2026] };
            refresh();
            checkAmounts(fails ? prices2026 : prices2027);
            await submitEdit();
            expect(calledDto()).toMatchObject({ startDate: "2027-01-04" });
            if (fails) expectNoPrices();
            else expect(calledDto()).toMatchObject(prices2027);
          });

          it("keeps the new year amounts through the server start-date confirmation", async () => {
            updateMutateAsync.mockRejectedValueOnce({
              response: { status: 409, data: {
                ...createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: "repricing-start-date-lock" }),
                startDateLock: { serviceStarted: false, recordedSessionCount: 3 },
              } },
            });
            await openVoucherEdit(prices2026);
            await editStart("2027-01-04");
            await submitEdit();
            const modal = await screen.findByRole("dialog", { name: "제공기록지 회차 처리" });
            expect(calledDto()).toMatchObject({ startDate: "2027-01-04", ...prices2027 });
            fireEvent.click(within(modal).getByRole("button", { name: "모두 옮기기" }));
            await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(2));
            expect(updateMutateAsync.mock.calls[1][0].dto).toEqual({ ...calledDto(), startDateChangeMode: "MOVE" });
          });

          it("invalidates a repriced save if the table amounts change during the calendar check", async () => {
            const calendarRefresh = deferCalendarRefresh();
            const refresh = await openVoucherEdit(prices2026);
            await editStart("2027-01-04");
            save();
            expect(calendarRefresh.refreshForSave).toHaveBeenCalledTimes(1);
            januaryLookup = { data: [{ ...row2027, fullPrice: "130000" }] };
            refresh();
            await calendarRefresh.finish();
            expect(updateMutateAsync).not.toHaveBeenCalled();
          });

          it("invalidates a repriced save if the year changes during the calendar check", async () => {
            const refresh = deferCalendarRefresh();
            await openVoucherEdit(prices2026);
            await editStart("2027-01-04");
            save();
            expect(refresh.refreshForSave).toHaveBeenCalledTimes(1);
            await editStart("2026-12-29");
            await refresh.finish();
            expect(updateMutateAsync).not.toHaveBeenCalled();
          });


          it("shows repriced amounts in the contract and record confirmation and sends them on approval", async () => {
            await openVoucherEdit({ ...prices2026, documentStatus: "completed", serviceRecordCompleted: true });
            await editStart("2027-01-04");
            save();
            const modal = within(await screen.findByRole("dialog", { name: "확인이 필요해요" }));
            expect(modal.getByText("계약서와 달라지는 수정 사항")).toBeInTheDocument();
            expect(modal.getByText("제공기록지와 달라지는 수정 사항")).toBeInTheDocument();
            expect(modal.getByText("120,000원")).toBeInTheDocument();
            expect(updateMutateAsync).not.toHaveBeenCalled();
            fireEvent.click(modal.getByRole("button", { name: "수정" }));
            await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
            expect(calledDto()).toMatchObject({ startDate: "2027-01-04", ...prices2027 });
          });

          it("will not retry remembered amounts after the new lookup fails", async () => {
            updateMutateAsync.mockRejectedValueOnce({
              response: { status: 409, data: {
                ...createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: "repricing-stale-retry" }),
                startDateLock: { serviceStarted: false, recordedSessionCount: 3 },
              } },
            });
            const refresh = await openVoucherEdit(prices2026);
            await editStart("2027-01-04");
            await submitEdit();
            const modal = await screen.findByRole("dialog", { name: "제공기록지 회차 처리" });
            januaryLookup = { isError: true };
            refresh();
            await act(async () => { fireEvent.click(within(modal).getByRole("button", { name: "모두 옮기기" })); });
            expect(updateMutateAsync).toHaveBeenCalledTimes(1);
            checkAmounts(prices2026);

            save();
            await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(2));
            const second = updateMutateAsync.mock.calls[1][0].dto;
            expect(second).toMatchObject({ startDate: "2027-01-04" });
            for (const key of keys) expect(second).not.toHaveProperty(key);
          });

          it.each([
            ["a cut client", { ...prices2026, originalDuration: 10 }],
            ["a self-pay client", { ...prices2026, voucherClient: false }],
          ])("does not reprice %s", async (kind, opening) => {
            await openVoucherEdit(opening);
            await editStart("2027-01-04");
            if (kind === "a cut client") checkAmounts(prices2026);
            await submitEdit();
            expect(calledDto()).toMatchObject({ startDate: "2027-01-04" });
            expectNoPrices();
          });

          it("keeps the existing table fill for an opening with no stored amounts", async () => {
            await openVoucherEdit();
            await editStart("2027-01-04");
            checkAmounts(prices2027);
            await submitEdit();
            expect(calledDto()).toMatchObject({ startDate: "2027-01-04", ...prices2027 });
          });

          it("saves an unrelated edit without sending any of the stored amounts", async () => {
            await openVoucherEdit(prices2026);
            change("address", "인천시 연수구");
            await submitEdit();
            expect(calledDto()).toEqual({ address: "인천시 연수구" });
          });

          it("does not send amounts for a date change in the same lookup year", async () => {
            await openVoucherEdit(prices2026);
            await editStart("2026-12-29");
            checkAmounts(prices2026);
            await submitEdit();
            expect(calledDto()).toMatchObject({ startDate: "2026-12-29" });
            expectNoPrices();
          });

          describe("shows the amounts a save will send", () => {
            const offTable = { fullPrice: "111000", grant: "51000", actualPrice: "60000" };
            const selfPayPrice = { id: 1, duration: 10, fullPrice: "900000" };
            const selfPayClient = (duration: number | null) => storedClient({
              voucherClient: false, type: null, duration, fullPrice: "900000", grant: "0", actualPrice: "900000",
            });
            const outOfPocket = (lookup: object) => (useOutOfPocketPriceInfos as jest.Mock).mockReturnValue({
              data: [selfPayPrice], isLoading: false, isError: false, ...lookup,
            });
            const changeAddress = () => act(async () => { change("address", "인천시 연수구"); });

            it("shows the stored amounts of a client opened without a duration", async () => {
              await openVoucherEdit({ duration: null, ...offTable });

              checkAmounts(offTable);
              await changeAddress();
              await submitEdit();
              expect(calledDto()).toEqual({ address: "인천시 연수구" });
            });

            it("shows the full price of a client stored with a duration and no type", async () => {
              await openVoucherEdit({ type: null, ...offTable });

              expect(input("fullPrice")).toBeDisabled();
              checkAmounts(offTable);
              await changeAddress();
              await submitEdit();
              expect(calledDto()).toEqual({ address: "인천시 연수구" });
            });

            it("shows the amounts a type change kept while no duration is chosen", async () => {
              await openVoucherEdit(prices2026);
              await choose("type", "A통합-1형");

              checkAmounts(prices2026);
              await submitEdit();
              expect(calledDto()).toMatchObject({ type: "A통합1형", duration: null });
              expectNoPrices();
            });

            it("shows the held full price when the self-pay lookup failed", async () => {
              outOfPocket({ data: undefined, isError: true });
              await renderDialog(selfPayClient(10));

              expect(input("fullPrice")).toBeDisabled();
              expect(input("fullPrice")).toHaveValue("900,000");
              await changeAddress();
              await submitEdit();
              expect(calledDto()).toEqual({ address: "인천시 연수구" });
            });

            it("registers the full price it shows after the self-pay lookup failed", async () => {
              outOfPocket({});
              let view!: ReturnType<typeof render>;
              await act(async () => { view = render(<ClientFormDialog {...props} />); });
              const [, selfPayTab] = within(input("voucherClient")).getAllByRole("tab");
              await act(async () => { fireEvent.click(selfPayTab); });
              await choose("duration", "2주 (10일)");
              await waitFor(() => expect(input("fullPrice")).toHaveValue("900,000"));
              fireEvent.change(screen.getByLabelText(/이름/), { target: { value: "홍길동" } });
              fireEvent.change(screen.getByLabelText(/생년월일/), { target: { value: "19900101" } });
              fireEvent.change(screen.getByLabelText(/연락처/), { target: { value: "01012345678" } });
              fireEvent.change(screen.getByLabelText(/주소/), { target: { value: "인천시 남동구" } });
              outOfPocket({ isError: true });
              await act(async () => { view.rerender(<ClientFormDialog {...props} />); });

              expect(input("fullPrice")).toHaveValue("900,000");
              await act(async () => { fireEvent.click(register()); });
              await waitFor(() => expect(createMutateAsync).toHaveBeenCalledTimes(1));
              expect(createMutateAsync.mock.calls[0][0]).toMatchObject({
                duration: 10, fullPrice: "900000", actualPrice: "900000", grant: "0",
              });
            });

            it.each([
              ["loading", 10, { isLoading: true }, ""],
              ["loading", null, { isLoading: true }, ""],
              ["paused", null, { data: undefined, isPaused: true }, ""],
              ["paused", 10, { data: undefined, isPaused: true }, "900,000"],
            ])("leaves the self-pay full price as it was while the lookup is %s (duration %s)", async (_state, duration, lookup, shown) => {
              outOfPocket(lookup);
              await renderDialog(selfPayClient(duration));

              expect(input("fullPrice")).toHaveValue(shown);
            });

            it.each([
              ["loading", { isLoading: true }],
              ["paused", { isPaused: true }],
            ])("leaves the voucher full price blank while the lookup is %s without a duration", async (_state, lookup) => {
              decemberLookup = lookup;
              await openVoucherEdit({ duration: null, ...offTable });

              checkAmounts({ ...offTable, fullPrice: "" });
            });

            it("shows a cut client's stored full price while the voucher lookup is loading", async () => {
              decemberLookup = { isLoading: true };
              await openVoucherEdit({ originalDuration: 10, ...offTable });

              expect(input("fullPrice")).toBeDisabled();
              checkAmounts(offTable);
            });
          });

          describe("says why a save did not go through and when prices could not be loaded", () => {
            const PRICE_CHANGED = "요금 정보가 바뀌었어요. 금액을 확인한 뒤 다시 저장해 주세요.";
            const LOAD_FAILED = "요금 정보를 불러오지 못했어요";
            const newRow2027 = { ...row2027, fullPrice: "130000" };
            const emptyAmounts = { fullPrice: null, grant: null, actualPrice: null };
            const answerFor = (kind: "NONE" | "SLIDE") => ({
              data: {
                kind,
                decisionKey: kind === "NONE" ? null : "preview-slide",
                period: {
                  before: { startDate: "2026-12-28", endDate: "2027-01-05" },
                  after: { startDate: "2026-12-28", endDate: "2027-01-06" },
                },
                sessionCount: kind === "NONE" ? null : 5,
                refusal: null,
                preview: null,
              },
            } as Awaited<ReturnType<typeof clientsApi.previewEndDateChange>>);
            const startDateLock = () => ({
              response: { status: 409, data: {
                ...createProblemDetails({ code: "SERVICE_RECORD_START_DATE_LOCKED", requestId: "price-changed-retry" }),
                startDateLock: { serviceStarted: false, recordedSessionCount: 3 },
              } },
            });
            let allYearsOverride: PriceLookup | undefined;
            let lookupByType: Record<string, PriceLookup>;

            beforeEach(() => {
              allYearsOverride = undefined;
              lookupByType = {};
              // A failed lookup, with no rows or with older ones: the lookup without a year or one type on its own.
              priceLookup.mockImplementation((lookupType, year) => (
                lookupByType[lookupType] ?? (year === undefined
                  ? allYearsOverride ?? allYearsLookup({ 2027: januaryLookup, 2026: decemberLookup })
                  : year === 2027 ? januaryLookup : decemberLookup)
              ) as ReturnType<typeof useVoucherPriceInfos>);
            });

            const priceMessage = () => screen.queryByText(PRICE_CHANGED);
            const startDate = () => input("startDate");
            const rerenderWith = async (rerender: () => void, rows: () => void) => {
              rows();
              await act(async () => { rerender(); });
            };
            const changeRows = (rerender: () => void) => rerenderWith(rerender, () => {
              januaryLookup = { data: [newRow2027] };
            });
            const changeOpeningRows = (rerender: () => void) => rerenderWith(rerender, () => {
              decemberLookup = { data: [{ ...row2026, fullPrice: "110000" }] };
            });
            const editEndDate = (date: string) => act(async () => { change("endDate", date); });
            const expectDropped = () => {
              expect(updateMutateAsync).not.toHaveBeenCalled();
              expect(priceMessage()).toBeInTheDocument();
            };
            const expectSavedOnNextPress = async () => {
              expect(button()).toBeEnabled();
              await act(async () => { save(); });
              await waitFor(() => expect(updateMutateAsync).toHaveBeenCalledTimes(1));
              expect(priceMessage()).not.toBeInTheDocument();
            };
            const dialogGone = (name: string) => waitFor(
              () => expect(screen.queryByRole("dialog", { name })).not.toBeInTheDocument(),
            );

            it("says why when the price rows change during the calendar check and saves on the next press", async () => {
              const calendar = deferCalendarRefresh();
              const rerender = await openVoucherEdit(prices2026);
              await editStart("2027-01-04");
              save();
              await changeRows(rerender);
              await calendar.finish();

              expectDropped();
              await expectSavedOnNextPress();
              expect(calledDto()).toMatchObject({ startDate: "2027-01-04", fullPrice: "130000" });
            });

            it("closes the service-period confirmation so that the message shows", async () => {
              const rerender = await openVoucherEdit(prices2026);
              await editStart("2027-01-04");
              // The stored period holds six business days, so seven differ from it and from the duration.
              await editEndDate("2027-01-12");
              save();
              const modal = await screen.findByRole("dialog", { name: "서비스 기간 확인" });
              const calendar = deferCalendarRefresh();
              rerender();
              fireEvent.click(within(modal).getByRole("button", { name: "확인" }));
              expect(calendar.refreshForSave).toHaveBeenCalledTimes(1);
              await changeRows(rerender);
              await calendar.finish();

              await dialogGone("서비스 기간 확인");
              expectDropped();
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
              const rerender = await openVoucherEdit(prices2026);
              await editStart("2027-01-04");
              const endDate = input("endDate").value;

              save();
              await changeRows(rerender);
              await act(async () => answer.resolve({ ok: true, calendar: holiday, changed: true }));

              expect(input("endDate")).toHaveValue(endDate);
              expect(screen.queryByText(CALENDAR_CHANGED_FOR_SAVE_MESSAGE)).not.toBeInTheDocument();
              expectDropped();

              await act(async () => { save(); });
              const movedEndDate = input("endDate").value;
              expect(movedEndDate > endDate).toBe(true);
              expect(screen.getByText(CALENDAR_CHANGED_FOR_SAVE_MESSAGE)).toBeInTheDocument();
              expect(priceMessage()).not.toBeInTheDocument();
              expect(updateMutateAsync).not.toHaveBeenCalled();

              await submitEdit();
              expect(calledDto()).toMatchObject({ startDate: "2027-01-04", endDate: movedEndDate, ...newAmounts });
            });

            it("shows the price message when the calendar check failed and the rows changed during it", async () => {
              const answer = deferred<RefreshForSaveResult>();
              const refreshForSave = jest.fn<Promise<RefreshForSaveResult>, []>()
                .mockReturnValueOnce(answer.promise)
                .mockResolvedValue({ ok: true, calendar: originalCalendar.calendar, changed: false });
              calendarHook.mockReturnValue({ ...originalCalendar, refreshForSave });
              const rerender = await openVoucherEdit(prices2026);
              await editStart("2027-01-04");

              save();
              await changeRows(rerender);
              await act(async () => answer.resolve({ ok: false }));

              expect(screen.getByText(PRICE_CHANGED)).toBeVisible();
              expect(screen.queryByText(LOAD_CALENDAR_FAILED)).not.toBeInTheDocument();
              checkAmounts(newAmounts);
              expect(updateMutateAsync).not.toHaveBeenCalled();

              // Staff have seen the sentence over the new amounts, so this press saves them.
              await submitEdit();
              expect(priceMessage()).not.toBeInTheDocument();
              expect(calledDto()).toMatchObject({ startDate: "2027-01-04", ...newAmounts });
            });

            // The real hook also reports the failed fetch itself: its notice comes first and saving is closed.
            it("keeps the price message until the failed calendar loads again, before anything can be saved", async () => {
              const answer = deferred<RefreshForSaveResult>();
              const refreshForSave = jest.fn<Promise<RefreshForSaveResult>, []>()
                .mockReturnValueOnce(answer.promise)
                .mockResolvedValue({ ok: true, calendar: originalCalendar.calendar, changed: false });
              const loaded = { ...originalCalendar, refreshForSave };
              calendarHook.mockReturnValue(loaded);
              const rerender = await openVoucherEdit(prices2026);
              await editStart("2027-01-04");

              save();
              await changeRows(rerender);
              calendarHook.mockReturnValue({ ...loaded, ready: false, error: "load-failed" });
              await rerenderWith(rerender, () => {});
              await act(async () => answer.resolve({ ok: false }));
              expect(screen.getByText(LOAD_CALENDAR_FAILED)).toBeVisible();
              await act(async () => { save(); });
              expect(refreshForSave).toHaveBeenCalledTimes(1);
              expect(updateMutateAsync).not.toHaveBeenCalled();

              calendarHook.mockReturnValue(loaded);
              await rerenderWith(rerender, () => {});
              expect(screen.getByText(PRICE_CHANGED)).toBeVisible();
              expect(updateMutateAsync).not.toHaveBeenCalled();
            });

            it("says why when staff move the start date to another year during the calendar check", async () => {
              const calendar = deferCalendarRefresh();
              await openVoucherEdit(prices2026);
              await editStart("2027-01-04");
              save();
              await editStart("2026-12-29");
              await calendar.finish();

              expectDropped();
              await expectSavedOnNextPress();
              expect(calledDto()).toMatchObject({ startDate: "2026-12-29" });
            });

            it("says why when the list of price years arrives during the calendar check", async () => {
              (useVoucherYears as jest.Mock).mockReturnValue({ data: [] });
              const calendar = deferCalendarRefresh();
              const rerender = await openVoucherEdit({ ...prices2026, startDate: "2025-12-29", endDate: "2026-01-06" });
              await editStart("2027-01-04");
              checkAmounts(prices2027);
              save();
              await rerenderWith(rerender, () => {
                (useVoucherYears as jest.Mock).mockReturnValue({ data: [2027, 2026] });
              });
              await calendar.finish();

              expectDropped();
              await expectSavedOnNextPress();
              expect(calledDto()).toMatchObject({ startDate: "2027-01-04", ...prices2027 });
            });

            it.each(["address", "endDate"])("shows no price message when the %s is edited during the calendar check", async (id) => {
              const calendar = deferCalendarRefresh();
              await openVoucherEdit(prices2026);
              await editStart("2027-01-04");
              save();
              await act(async () => { change(id, id === "address" ? "인천시 연수구" : "2027-01-12"); });
              await calendar.finish();

              expect(updateMutateAsync).not.toHaveBeenCalled();
              expect(priceMessage()).not.toBeInTheDocument();
            });

            it("shows no price message when the form was left for another client during the calendar check", async () => {
              const calendar = deferCalendarRefresh();
              const client = storedClient({
                voucherClient: true, type, duration: 5, startDate: "2026-12-28", endDate: "2027-01-05", ...prices2026,
              });
              const view = render(<ClientFormDialog {...props} client={client} />);
              await waitFor(() => expect(input("name")).toHaveValue(client.name));
              await editStart("2027-01-04");
              save();
              januaryLookup = { data: [newRow2027] };
              await act(async () => {
                view.rerender(<ClientFormDialog {...props} client={{ ...client, id: 78, name: "이산모" }} />);
              });
              await waitFor(() => expect(input("name")).toHaveValue("이산모"));
              await calendar.finish();

              expect(updateMutateAsync).not.toHaveBeenCalled();
              expect(priceMessage()).not.toBeInTheDocument();
            });

            it.each([false, true])("chooses between the calendar and price messages (prices changed too: %s)", async (both) => {
              const answer = deferred<RefreshForSaveResult>();
              calendarHook.mockReturnValue({ ...originalCalendar, refreshForSave: () => answer.promise });
              const rerender = await openVoucherEdit(prices2026);
              await editStart("2027-01-04");
              save();
              if (both) await changeRows(rerender);
              await act(async () => answer.resolve({ ok: true, calendar: originalCalendar.calendar, changed: true }));

              expect(updateMutateAsync).not.toHaveBeenCalled();
              expect(screen.queryByText(CALENDAR_CHANGED_FOR_SAVE_MESSAGE) !== null).toBe(!both);
              expect(priceMessage() !== null).toBe(both);
            });

            // The end-date question stays open while the price rows reload: only a row id moves, so the draft is the same.
            const tenDayRow = { ...row2026, id: 5, duration: "10" };
            const reloadOpeningRow = (rerender: () => void) => rerenderWith(rerender, () => {
                decemberLookup = { data: [{ ...row2026, id: 3 }, tenDayRow] };
            });
            const deferConfirmedRefresh = (rerender: () => void) => {
                const answer = deferred<RefreshForSaveResult>();
                calendarHook.mockReturnValue({ ...originalCalendar, refreshForSave: () => answer.promise });
                rerender();
                return (result: RefreshForSaveResult) => act(async () => answer.resolve(result));
            };

            it("says why after the end-date confirmation when the calendar check fails and the rows were reloaded under it", async () => {
                const { rerender, modal } = await openEndDateConfirmation();
                await reloadOpeningRow(rerender);
                const answer = deferConfirmedRefresh(rerender);
                await confirmEndDate(modal);
                await answer({ ok: false });
                expect(screen.getByText(LOAD_CALENDAR_FAILED)).toBeInTheDocument();
                await act(async () => { fireEvent.click(screen.getByRole("button", { name: "다시 시도" })); });

                expectDropped();
            });

            it("says why after the end-date confirmation when the calendar changed and the rows were reloaded under it", async () => {
                const { rerender, modal } = await openEndDateConfirmation();
                await reloadOpeningRow(rerender);
                const answer = deferConfirmedRefresh(rerender);
                await confirmEndDate(modal);
                await answer({ ok: true, calendar: originalCalendar.calendar, changed: true });

                expectDropped();
            });

            it("says why when staff edit after the end-date confirmation and the rows were reloaded under it", async () => {
                const { rerender, modal } = await openEndDateConfirmation();
                await reloadOpeningRow(rerender);
                const answer = deferConfirmedRefresh(rerender);
                await confirmEndDate(modal);
                await act(async () => { change("address", "인천시 연수구"); });
                await answer({ ok: true, calendar: originalCalendar.calendar, changed: false });

                expectDropped();
            });

            it("says why when the automatic end date is asked for again after the end-date confirmation", async () => {
                preview.mockResolvedValue(answerFor("SLIDE"));
                decemberLookup = { data: [row2026, tenDayRow] };
                const rerender = await openVoucherEdit(emptyAmounts);
                await waitFor(() => expect(input("fullPrice")).toHaveValue("100,000"));
                // Changing the duration and back makes the end date the automatic one.
                await choose("duration", "10일");
                await choose("duration", "5일");
                save();
                const modal = await screen.findByRole("dialog", { name: "서비스 기간 변경" });
                await reloadOpeningRow(rerender);
                const answer = deferConfirmedRefresh(rerender);
                await confirmEndDate(modal);
                await editStart("2026-12-29");
                await answer({ ok: true, calendar: originalCalendar.calendar, changed: false });

                expectDropped();
            });

            it("says why when the rows are reloaded between the end-date preview answer and the save", async () => {
                const answer = deferred<Awaited<ReturnType<typeof clientsApi.previewEndDateChange>>>();
                preview.mockReturnValueOnce(answer.promise);
                const rerender = await openVoucherEdit(emptyAmounts);
                await waitFor(() => expect(input("fullPrice")).toHaveValue("100,000"));
                await editEndDate("2027-01-06");
                save();
                await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
                await act(async () => {
                    answer.resolve(answerFor("NONE"));
                    // Commit the new lookup between the preview hook's check and save's continuation.
                    await Promise.resolve();
                    decemberLookup = { data: [{ ...row2026, id: 3 }] };
                    flushSync(rerender);
                });

                expectDropped();
            });

            it("shows no price message on the client opened while the end-date preview was out", async () => {
                const answer = deferred<Awaited<ReturnType<typeof clientsApi.previewEndDateChange>>>();
                preview.mockReturnValueOnce(answer.promise);
                const client = storedClient({
                    voucherClient: true, type, duration: 5, startDate: "2026-12-28", endDate: "2027-01-05", ...emptyAmounts,
                });
                const view = render(<ClientFormDialog {...props} client={client} />);
                await waitFor(() => expect(input("fullPrice")).toHaveValue("100,000"));
                await editEndDate("2027-01-06");
                save();
                await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
                decemberLookup = { data: [{ ...row2026, id: 3 }] };
                await act(async () => {
                    view.rerender(<ClientFormDialog {...props} client={{ ...client, id: 78, name: "이산모" }} />);
                });
                await waitFor(() => expect(input("name")).toHaveValue("이산모"));
                await act(async () => answer.resolve(answerFor("NONE")));

                expect(updateMutateAsync).not.toHaveBeenCalled();
                expect(priceMessage()).not.toBeInTheDocument();
            });

            it.each([
                ["does not leave an earlier calendar failure in the place of the price message", true],
                ["shows the price message when the calendar check failed twice and the rows changed during the second", false],
            ])("%s", async (_title, refreshed) => {
                const answer = deferred<RefreshForSaveResult>();
                const refreshForSave = jest.fn<Promise<RefreshForSaveResult>, []>()
                    .mockResolvedValueOnce({ ok: false })
                    .mockReturnValueOnce(answer.promise);
                calendarHook.mockReturnValue({ ...originalCalendar, refreshForSave });
                const rerender = await openVoucherEdit(prices2026);
                await editStart("2027-01-04");
                await act(async () => { save(); });
                expect(screen.getByText(LOAD_CALENDAR_FAILED)).toBeInTheDocument();

                save();
                await changeRows(rerender);
                await act(async () => answer.resolve(refreshed
                    ? { ok: true, calendar: originalCalendar.calendar, changed: false }
                    : { ok: false }));

                expectDropped();
            });

            // The automatic end date is asked about, and the price rows reload with the same amounts under the question.
            async function openAutoEndDateConfirmation() {
                preview.mockResolvedValue(answerFor("SLIDE"));
                decemberLookup = { data: [row2026, tenDayRow] };
                const rerender = await openVoucherEdit(emptyAmounts);
                await waitFor(() => expect(input("fullPrice")).toHaveValue("100,000"));
                await choose("duration", "10일");
                await choose("duration", "5일");
                save();
                const modal = await screen.findByRole("dialog", { name: "서비스 기간 변경" });
                await reloadOpeningRow(rerender);
                expect(input("endDate")).toHaveValue("2027-01-04");
                return { rerender, modal };
            }
            const answerRefreshWith = (rerender: () => void, result: RefreshForSaveResult) => {
                calendarHook.mockReturnValue({ ...originalCalendar, refreshForSave: async () => result });
                rerender();
            };

            it("gives the calendar sentence when the confirmed end date moved under reloaded price rows", async () => {
                const { rerender, modal } = await openAutoEndDateConfirmation();
                const calendar = createKrBusinessDayCalendar([...KR_BUILTIN_HOLIDAYS, "2026-12-30", "2026-12-31"]);
                answerRefreshWith(rerender, { ok: true, calendar, changed: true });
                await confirmEndDate(modal);

                expect(input("endDate")).toHaveValue("2027-01-06");
                expect(screen.getByText(CALENDAR_CHANGED_FOR_SAVE_MESSAGE)).toBeInTheDocument();
                expect(priceMessage()).not.toBeInTheDocument();
                expect(updateMutateAsync).not.toHaveBeenCalled();

                answerRefreshWith(rerender, { ok: true, calendar, changed: false });
                save();
                expect(await screen.findByRole("dialog", { name: "서비스 기간 변경" })).toBeInTheDocument();
                expect(updateMutateAsync).not.toHaveBeenCalled();
            });

            it("keeps the price sentence when the fresh calendar cannot reach the confirmed period", async () => {
                const { rerender, modal } = await openAutoEndDateConfirmation();
                const calendar = createKrBusinessDayCalendar([], { supportedYears: [2025] });
                answerRefreshWith(rerender, { ok: true, calendar, changed: false });
                await confirmEndDate(modal);
                expect(updateMutateAsync).not.toHaveBeenCalled();
                // The unsupported-year notice takes the same place; an end date typed by hand lifts it.
                await editEndDate("2027-01-06");

                expectDropped();
            });

            it("gives the price sentence when the confirmed automatic end date did not move", async () => {
                const { rerender, modal } = await openAutoEndDateConfirmation();
                answerRefreshWith(rerender, { ok: true, calendar: originalCalendar.calendar, changed: true });
                await confirmEndDate(modal);

                expect(input("endDate")).toHaveValue("2027-01-04");
                expectDropped();
            });

            it("closes the start-date confirmation and says why when the prices changed under it", async () => {
              updateMutateAsync.mockRejectedValueOnce(startDateLock());
              const rerender = await openVoucherEdit(prices2026);
              await editStart("2027-01-04");
              await submitEdit();
              const modal = await screen.findByRole("dialog", { name: "제공기록지 회차 처리" });
              await changeRows(rerender);
              await act(async () => { fireEvent.click(within(modal).getByRole("button", { name: "모두 옮기기" })); });

              expect(updateMutateAsync).toHaveBeenCalledTimes(1);
              await dialogGone("제공기록지 회차 처리");
              expect(priceMessage()).toBeInTheDocument();
            });

            async function openEndDateConfirmation(client: Partial<DialogClient> = emptyAmounts) {
              preview.mockResolvedValue(answerFor("SLIDE"));
              const rerender = await openVoucherEdit(client);
              await waitFor(() => expect(input("fullPrice")).toHaveValue("100,000"));
              await editEndDate("2027-01-06");
              save();
              const modal = await screen.findByRole("dialog", { name: "서비스 기간 변경" });
              return { rerender, modal };
            }
            const confirmEndDate = (modal: HTMLElement) => act(async () => {
              fireEvent.click(within(modal).getByRole("button", { name: "수정" }));
            });

            it("says why when the prices changed under the end-date change confirmation", async () => {
              const { rerender, modal } = await openEndDateConfirmation();
              await changeOpeningRows(rerender);
              await waitFor(() => expect(input("fullPrice")).toHaveValue("110,000"));
              await confirmEndDate(modal);

              expectDropped();
            });

            it("says why when the prices changed under the document confirmation of an end-date change", async () => {
              const { rerender, modal } = await openEndDateConfirmation({
                ...emptyAmounts, documentStatus: "completed", serviceRecordCompleted: true,
              });
              await confirmEndDate(modal);
              const documents = await screen.findByRole("dialog", { name: "확인이 필요해요" });
              await changeOpeningRows(rerender);
              await waitFor(() => expect(input("fullPrice")).toHaveValue("110,000"));
              await act(async () => { fireEvent.click(within(documents).getByRole("button", { name: "수정" })); });

              await dialogGone("확인이 필요해요");
              expectDropped();
            });

            it("says why when the price lookup went back to loading under that document confirmation", async () => {
              const { rerender, modal } = await openEndDateConfirmation({
                ...emptyAmounts, documentStatus: "completed", serviceRecordCompleted: true,
              });
              await confirmEndDate(modal);
              const documents = await screen.findByRole("dialog", { name: "확인이 필요해요" });
              await rerenderWith(rerender, () => { decemberLookup = { isLoading: true }; });
              await act(async () => { fireEvent.click(within(documents).getByRole("button", { name: "수정" })); });

              await dialogGone("확인이 필요해요");
              expectDropped();
            });

            it("says why when the prices change during the end-date preview", async () => {
              const answer = deferred<Awaited<ReturnType<typeof clientsApi.previewEndDateChange>>>();
              preview.mockReturnValueOnce(answer.promise);
              const rerender = await openVoucherEdit(emptyAmounts);
              await waitFor(() => expect(input("fullPrice")).toHaveValue("100,000"));
              await editEndDate("2027-01-06");
              save();
              await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
              await changeOpeningRows(rerender);
              await act(async () => answer.resolve(answerFor("NONE")));

              expectDropped();
            });

            it("says why when the prices change while a stale end-date decision is previewed again", async () => {
              const { rerender, modal } = await openEndDateConfirmation();
              const answer = deferred<Awaited<ReturnType<typeof clientsApi.previewEndDateChange>>>();
              preview.mockReturnValueOnce(answer.promise);
              updateMutateAsync.mockRejectedValueOnce({ response: { status: 409, data: createProblemDetails({
                code: "CLIENT_END_DATE_CHANGE_STALE", requestId: "price-changed-stale",
              }) } });
              await confirmEndDate(modal);
              await waitFor(() => expect(preview).toHaveBeenCalledTimes(2));
              await changeOpeningRows(rerender);
              await act(async () => answer.resolve(answerFor("SLIDE")));

              expect(updateMutateAsync).toHaveBeenCalledTimes(1);
              expect(priceMessage()).toBeInTheDocument();
            });

            it.each([
              ["no rows", undefined],
              ["older rows", [{ ...row2026, year: 2026 }, { ...row2027, year: 2027 }]],
            ])("shows the load failure at the start date when the comparison lookup fails with %s", async (_rows, data) => {
              allYearsOverride = { isError: true, data };
              await openVoucherEdit(prices2026);
              await editStart("2027-01-04");

              expect(startDate()).toHaveAccessibleDescription(LOAD_FAILED);
              expect(startDate()).toHaveAttribute("aria-invalid", "false");
              checkAmounts(prices2026);
              await submitEdit();
              expect(calledDto()).toMatchObject({ startDate: "2027-01-04" });
              expectNoPrices();
            });

            it.each([
              ["no rows", undefined],
              ["older rows", [row2027]],
            ])("shows the load failure at the start date when the new year's lookup fails with %s", async (_rows, data) => {
              allYearsOverride = { data: [{ ...row2026, year: 2026 }, { ...row2027, year: 2027 }] };
              januaryLookup = { isError: true, data };
              await openVoucherEdit(prices2026);
              await editStart("2027-01-04");

              expect(startDate()).toHaveAccessibleDescription(LOAD_FAILED);
              checkAmounts(prices2026);
              await submitEdit();
              expect(calledDto()).toMatchObject({ startDate: "2027-01-04" });
              expectNoPrices();
            });

            it("shows no notice for hand-changed stored amounts when only the new year's lookup failed", async () => {
              const custom = { fullPrice: "1234000", grant: "900000", actualPrice: "334000" };
              allYearsOverride = { data: [{ ...row2026, year: 2026 }, { ...row2027, year: 2027 }] };
              januaryLookup = { isError: true };
              await openVoucherEdit(custom);
              await editStart("2027-01-04");

              checkAmounts(custom);
              expect(screen.queryByText(LOAD_FAILED)).not.toBeInTheDocument();
              await submitEdit();
              expect(calledDto()).toMatchObject({ startDate: "2027-01-04" });
              expectNoPrices();
            });

            it.each([
              ["hand-changed", { fullPrice: "1234000", grant: "900000", actualPrice: "334000" }, false],
              ["table-equal", prices2026, true],
            ])("shows the notice while the comparison lookup is pending, then by its answer, for %s stored amounts", async (_kind, stored, keptByAnswer) => {
              allYearsOverride = { isLoading: true };
              januaryLookup = { isError: true };
              const rerender = await openVoucherEdit(stored);
              await editStart("2027-01-04");

              checkAmounts(stored);
              expect(startDate()).toHaveAccessibleDescription(LOAD_FAILED);

              await rerenderWith(rerender, () => {
                allYearsOverride = { data: [{ ...row2026, year: 2026 }, { ...row2027, year: 2027 }] };
              });
              checkAmounts(stored);
              expect(screen.queryByText(LOAD_FAILED) !== null).toBe(keptByAnswer);
            });

            it("sends no prices for a save pressed while the comparison lookup is pending, with the notice shown", async () => {
              allYearsOverride = { isLoading: true };
              januaryLookup = { isError: true };
              await openVoucherEdit(prices2026);
              await editStart("2027-01-04");

              expect(startDate()).toHaveAccessibleDescription(LOAD_FAILED);
              await submitEdit();
              expect(calledDto()).toMatchObject({ startDate: "2027-01-04", endDate: "2027-01-11", duration: 5 });
              expectNoPrices();
            });

            it.each([5, null])("shows at the start date that the chosen type did not load (duration %s)", async (duration) => {
              decemberLookup = { isError: true };
              await openVoucherEdit({ ...emptyAmounts, duration });

              expect(startDate()).toHaveAccessibleDescription(LOAD_FAILED);
              checkAmounts({ fullPrice: "", grant: "", actualPrice: "" });
            });

            it("keeps a date validation message ahead of the load failure", async () => {
              decemberLookup = { isError: true };
              januaryLookup = { isError: true };
              await openVoucherEdit(emptyAmounts);
              expect(startDate()).toHaveAccessibleDescription(LOAD_FAILED);
              await editStart("2026-13-40");

              expect(startDate()).toHaveAccessibleDescription("존재하지 않는 날짜예요");
              expect(screen.queryByText(LOAD_FAILED)).not.toBeInTheDocument();
            });

            it("shows no notice for stored amounts when no start-year change is in play", async () => {
              decemberLookup = { isError: true };
              await openVoucherEdit(prices2026);

              expect(screen.queryByText(LOAD_FAILED)).not.toBeInTheDocument();
            });

            it("shows the notice when staff change the type of stored amounts to one that did not load", async () => {
              lookupByType["A통합1형"] = { isError: true };
              await openVoucherEdit(prices2026);
              expect(screen.queryByText(LOAD_FAILED)).not.toBeInTheDocument();
              await choose("type", "A통합-1형");

              // Without a duration the full price box is locked and shows the stored amount, like the other two.
              expect(input("grant")).toHaveValue("50,000");
              expect(startDate()).toHaveAccessibleDescription(LOAD_FAILED);
            });

            it("shows the notice for stored amounts when the price year moved and its lookup did not load", async () => {
              januaryLookup = { isError: true };
              await openVoucherEdit({ ...prices2026, duration: null });
              expect(screen.queryByText(LOAD_FAILED)).not.toBeInTheDocument();
              await editStart("2027-01-04");

              // Without a duration the full price box is locked and shows the stored amount, like the other two.
              expect(input("grant")).toHaveValue("50,000");
              expect(startDate()).toHaveAccessibleDescription(LOAD_FAILED);
            });

            it("shows no notice for hand-typed amounts until they are thrown away", async () => {
              decemberLookup = { isError: true };
              await openVoucherEdit(emptyAmounts);
              change("fullPrice", "130000");
              expect(screen.queryByText(LOAD_FAILED)).not.toBeInTheDocument();

              const [voucherTab, selfPayTab] = within(input("voucherClient")).getAllByRole("tab");
              await act(async () => { fireEvent.click(selfPayTab); });
              await act(async () => { fireEvent.click(voucherTab); });
              await choose("type", "A가-1형");
              expect(startDate()).toHaveAccessibleDescription(LOAD_FAILED);
            });

            it("shows the notice when staff empty stored amounts and pick the same type again", async () => {
              decemberLookup = { isError: true };
              await openVoucherEdit(prices2026);
              const [voucherTab, selfPayTab] = within(input("voucherClient")).getAllByRole("tab");
              await act(async () => { fireEvent.click(selfPayTab); });
              await act(async () => { fireEvent.click(voucherTab); });
              await choose("type", "A가-1형");

              expect(startDate()).toHaveAccessibleDescription(LOAD_FAILED);
            });

            it("shows the notice when only some of the stored amounts are gone", async () => {
                decemberLookup = { isError: true };
                await openVoucherEdit({ ...emptyAmounts, fullPrice: "100000" });
                const [voucherTab, selfPayTab] = within(input("voucherClient")).getAllByRole("tab");
                await act(async () => { fireEvent.click(selfPayTab); });
                await act(async () => { fireEvent.click(voucherTab); });
                await choose("type", "A가-1형");

                // The empty grant and co-payment still match what is stored; the full price no longer does.
                expect(startDate()).toHaveAccessibleDescription(LOAD_FAILED);
            });

            it("forgets hand-typed amounts when staff change the duration", async () => {
                decemberLookup = { data: [row2026, { ...row2026, id: 5, duration: "10" }] };
                lookupByType["A통합1형"] = { isError: true };
                await openVoucherEdit(emptyAmounts);
                change("fullPrice", "130000");
                await choose("duration", "10일");
                await choose("type", "A통합-1형");

                expect(startDate()).toHaveAccessibleDescription(LOAD_FAILED);
            });

            it("forgets hand-typed amounts when the dialog opens another client", async () => {
              decemberLookup = { isError: true };
              const client = storedClient({
                voucherClient: true, type, duration: 5, startDate: "2026-12-28", endDate: "2027-01-05", ...emptyAmounts,
              });
              const view = render(<ClientFormDialog {...props} client={client} />);
              await waitFor(() => expect(input("name")).toHaveValue(client.name));
              change("fullPrice", "130000");
              expect(screen.queryByText(LOAD_FAILED)).not.toBeInTheDocument();

              await act(async () => {
                view.rerender(<ClientFormDialog {...props} client={{ ...client, id: 78, name: "이산모" }} />);
              });
              await waitFor(() => expect(input("name")).toHaveValue("이산모"));

              expect(startDate()).toHaveAccessibleDescription(LOAD_FAILED);
            });

            it.each([
              ["a cut client", { originalDuration: 10 }],
              ["a self-pay client", { voucherClient: false }],
            ])("shows no notice for %s", async (_kind, overrides) => {
              decemberLookup = { isError: true };
              await openVoucherEdit({ ...emptyAmounts, ...overrides });

              expect(screen.queryByText(LOAD_FAILED)).not.toBeInTheDocument();
            });

            it("shows no notice for a failed refresh over loaded rows without a start-year change", async () => {
              decemberLookup = { isError: true, data: [row2026] };
              await openVoucherEdit(emptyAmounts);

              expect(screen.queryByText(LOAD_FAILED)).not.toBeInTheDocument();
            });

            it("shows no notice when every lookup succeeds", async () => {
              await openVoucherEdit(prices2026);
              await editStart("2027-01-04");

              checkAmounts(prices2027);
              expect(screen.queryByText(LOAD_FAILED)).not.toBeInTheDocument();
            });
          });
        });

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
