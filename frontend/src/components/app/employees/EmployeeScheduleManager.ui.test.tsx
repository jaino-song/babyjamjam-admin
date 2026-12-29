import { fireEvent, render, screen } from "@testing-library/react";
import type { Client } from "@/lib/client/types";
import { useAllClients } from "@/hooks/useClients";
import {
    buildMonthCalendarDays,
    EmployeeScheduleManager,
    getScheduleMonthRange,
} from "./EmployeeScheduleManager";

jest.mock("@/hooks/useClients", () => ({
    useAllClients: jest.fn(),
}));

jest.mock("@/components/app/clients/ClientDetailPanel", () => ({
    ClientDetailPanel: ({ client }: { client: Client }) => <section aria-label="고객 상세" data-testid="client-detail">{client.id} · {client.name}</section>,
}));

const mockedUseClients = jest.mocked(useAllClients);

function makeClient(overrides: Partial<Client>): Client {
    return {
        id: 1,
        name: "박서연",
        birthday: null,
        dueDate: null,
        birthDate: null,
        address: null,
        phone: null,
        primaryEmployee: { id: 7, name: "김하늘" },
        secondaryEmployee: null,
        type: null,
        duration: null,
        fullPrice: null,
        grant: null,
        actualPrice: null,
        startDate: null,
        endDate: null,
        careCenter: null,
        voucherClient: true,
        breastPump: false,
        serviceStatus: "active",
        bookingConfirmedAt: null,
        eDocId: null,
        hasSigned: false,
        documentStatus: null,
        ...overrides,
    };
}

function localDateKey(value: Date) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
}

function mockClients(clients: Client[] = [], overrides: Record<string, unknown> = {}) {
    const refetch = jest.fn();
    mockedUseClients.mockReturnValue({
        data: clients,
        isLoading: false,
        isError: false,
        refetch,
        ...overrides,
    } as unknown as ReturnType<typeof useAllClients>);
    return refetch;
}

function renderManager() {
    return render(<EmployeeScheduleManager data-component="test_schedule_manager" />);
}

describe("EmployeeScheduleManager calendar grid", () => {
    it("starts every month on Sunday and aligns a Thursday-start month", () => {
        const horizonStart = new Date(2026, 8, 1);
        const horizonEnd = new Date(2026, 10, 30);
        const sundayStart = buildMonthCalendarDays(new Date(2026, 10, 1), horizonStart, horizonEnd);
        const thursdayStart = buildMonthCalendarDays(new Date(2026, 9, 1), horizonStart, horizonEnd);

        expect(sundayStart[0]).toEqual(expect.objectContaining({ dateKey: "2026-11-01" }));
        expect(sundayStart[0]?.date.getDay()).toBe(0);
        expect(thursdayStart[0]?.dateKey).toBe("2026-09-27");
        expect(thursdayStart[0]?.date.getDay()).toBe(0);
        expect(thursdayStart[4]?.dateKey).toBe("2026-10-01");
    });

    it("allows 12 months and disables dates after the inclusive end date", () => {
        const range = getScheduleMonthRange(new Date("2026-09-29T09:00:00+09:00"));
        const october = buildMonthCalendarDays(new Date(2027, 8, 1), range.horizonStart, range.horizonEnd);

        expect(range.minMonthKey).toBe("2026-01");
        expect(range.maxMonthKey).toBe("2027-09");
        expect(october.find((day) => day.dateKey === "2027-09-29")?.isInHorizon).toBe(true);
        expect(october.find((day) => day.dateKey === "2027-09-30")?.isInHorizon).toBe(false);
    });
    it("enables January 2026 and disables the preceding year", () => {
        const range = getScheduleMonthRange(new Date(2026, 8, 17));
        const days = buildMonthCalendarDays(new Date(2026, 0, 1), range.horizonStart, range.horizonEnd);
        expect(days.find((day) => day.dateKey === "2026-01-01")?.isInHorizon).toBe(true);
        expect(days.find((day) => day.dateKey === "2025-12-31")?.isInHorizon).toBe(false);
    });

    it("clamps a leap-day horizon to February 28 next year", () => {
        const range = getScheduleMonthRange(new Date(2028, 1, 29));
        expect(localDateKey(range.horizonEnd)).toBe("2029-02-28");
    });

});

describe("EmployeeScheduleManager query load failures", () => {
    afterEach(() => { jest.clearAllMocks(); });

    it("treats a paused first load as loading, never an empty schedule or zero count", () => {
        mockClients([], {
            data: undefined, isPending: true, isLoading: false, isError: false,
            isFetching: false, isPaused: true, status: "pending", fetchStatus: "paused",
        });
        renderManager();
        expect(screen.getByRole("status", { name: "일정 로딩 중" })).toBeInTheDocument();
        expect(screen.queryByText("조회 기간의 일정이 없습니다.")).not.toBeInTheDocument();
        expect(screen.queryByText(/0건/)).not.toBeInTheDocument();
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it.each([true, false])("keeps cached %s schedule data and one inline retry notice", (hasEntries) => {
        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);
        const rows = hasEntries ? [makeClient({ startDate: localDateKey(tomorrow) })] : [];
        const refetch = mockClients(rows, { isError: true, isFetching: false });
        const { container, rerender } = renderManager();
        fireEvent.click(screen.getByRole("tab", { name: "목록" }));
        expect(container.querySelector('[data-slot="schedule-workspace"]')).toBeInTheDocument();
        expect(screen.getAllByRole("alert")).toHaveLength(1);
        expect(screen.getByRole("alert")).toHaveAttribute("data-size", "inline");
        expect(screen.getByRole("alert")).toHaveTextContent("최신 정보를 불러오지 못했습니다");
        if (hasEntries) {
            expect(container.querySelector('[data-component="test_schedule_manager_list_row"]')).toHaveTextContent("박서연");
        } else {
            expect(screen.getByText("조회 기간의 일정이 없습니다.")).toBeInTheDocument();
            expect(document.querySelector('[data-slot="schedule-list-count"]')).toHaveTextContent("· 0건");
        }
        fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
        expect(refetch).toHaveBeenCalledTimes(1);
        mockClients(rows, { isError: true, isFetching: true });
        rerender(<EmployeeScheduleManager data-component="test_schedule_manager" />);
        expect(screen.getByRole("button", { name: /다시 시도/ })).toBeDisabled();
        expect(container.querySelector('[data-slot="schedule-workspace"]')).toBeInTheDocument();
    });

    it("shows successful empty data as real zero without an alert", () => {
        mockClients([]);
        renderManager();
        fireEvent.click(screen.getByRole("tab", { name: "목록" }));
        expect(screen.getByText("조회 기간의 일정이 없습니다.")).toBeInTheDocument();
        expect(document.querySelector('[data-slot="schedule-list-count"]')).toHaveTextContent("· 0건");
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("leaves cached data on screen during a paused refetch", () => {
        mockClients([], { isPaused: true, isFetching: false });
        const { container } = renderManager();
        expect(container.querySelector('[data-slot="schedule-workspace"]')).toBeInTheDocument();
        expect(screen.queryByRole("status", { name: "일정 로딩 중" })).not.toBeInTheDocument();
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("keeps no-data idle/disabled behavior unchanged", () => {
        mockClients([], { data: undefined, isPending: true, isPaused: false, status: "pending", fetchStatus: "idle" });
        renderManager();
        fireEvent.click(screen.getByRole("tab", { name: "목록" }));
        expect(screen.getByText("조회 기간의 일정이 없습니다.")).toBeInTheDocument();
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
});

describe("EmployeeScheduleManager interactions", () => {
    it("keeps the calendar and list flush inside the clipping viewport", () => {
        mockClients([]);
        const { container } = renderManager();
        const calendar = container.querySelector('section[data-panel="calendar"]');
        const list = container.querySelector('section[data-panel="list"]');
        expect(calendar).toHaveClass("w-full", "min-w-0", "shrink-0");
        expect(list).toHaveClass("w-full", "min-w-0", "shrink-0");
        expect(calendar).not.toHaveClass("px-px");
        expect(list).not.toHaveClass("px-px");
        expect(calendar?.parentElement?.parentElement).toHaveClass("overflow-hidden");
        fireEvent.click(screen.getByRole("tab", { name: "목록" }));
        expect(list).toHaveAttribute("aria-hidden", "false");
        expect(list).not.toHaveClass("px-px");
    });

    afterEach(() => {
        jest.clearAllMocks();
    });

    it("selects a date without opening entry detail, then reveals detail only after an entry click", () => {
        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);
        // The calendar shows the current month only; on its last day use yesterday instead.
        if (tomorrow.getDate() === 1) tomorrow.setDate(tomorrow.getDate() - 2);
        const tomorrowKey = localDateKey(tomorrow);
        mockClients([makeClient({ startDate: tomorrowKey })]);

        const { container } = renderManager();
        const dayButton = container.querySelector(`[data-slot="calendar-day"][data-date="${tomorrowKey}"]`);

        expect(dayButton).toBeInTheDocument();
        fireEvent.click(dayButton!);
        expect(document.querySelector('[data-slot="agenda-count"]')).toHaveTextContent("1건");
        expect(screen.queryByText("일정 유형")).not.toBeInTheDocument();

        const agendaRow = container.querySelector('[data-component="test_schedule_manager_agenda_row"]');
        expect(agendaRow).toBeInTheDocument();
        fireEvent.click(agendaRow!);

        expect(screen.getByRole("region", { name: "고객 상세" })).toHaveTextContent("1 · 박서연");
        const back = screen.getByRole("button", { name: "서비스 일정으로 돌아가기" });
        expect(back).toHaveFocus();
        const slide = container.querySelector('[data-slot="sliding-detail-panel"]');
        expect(slide?.parentElement).toHaveAttribute("data-slot", "schedule-workspace");
        expect(slide?.contains(container.querySelector('[data-slot="calendar-grid"]'))).toBe(false);
        expect(screen.getByRole("tab", { name: "달력" })).toBeInTheDocument();
        expect(container.querySelector('[data-slot="sliding-detail-list"]')).toHaveAttribute("inert");
        fireEvent.click(back);
        expect(container.querySelector('[data-slot="sliding-detail-panel"]')).toHaveAttribute("data-open", "false");
        expect(dayButton).toHaveAttribute("aria-pressed", "true");
        expect(container.querySelector('[data-slot="sliding-detail-content"]')).toHaveAttribute("inert");
    });

    it("switches between calendar and list views while keeping the same entry selection", () => {
        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);
        const tomorrowKey = localDateKey(tomorrow);
        mockClients([makeClient({ startDate: tomorrowKey })]);

        const { container } = renderManager();
        expect(screen.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", "test_schedule_manager-view-tab-calendar");
        expect(screen.getByRole("tabpanel")).toContainElement(container.querySelector('[data-component="test_schedule_manager_calendar-panel"]'));
        fireEvent.click(screen.getByRole("tab", { name: "목록" }));
        expect(screen.getByRole("tabpanel")).toContainElement(container.querySelector('[data-component="test_schedule_manager_list-panel"]'));
        expect(screen.getByRole("tabpanel")).toHaveAttribute("id", "test_schedule_manager-view-panel-list");

        expect(container.querySelector('[data-panel="calendar"]')).toHaveAttribute("aria-hidden", "true");
        expect(container.querySelector('[data-slot="schedule-entry-list"]')).toBeInTheDocument();

        const listRow = container.querySelector('[data-component="test_schedule_manager_list_row"]');
        expect(listRow).toBeInTheDocument();
        fireEvent.click(listRow!);
        expect(screen.getByRole("region", { name: "고객 상세" })).toHaveTextContent("1 · 박서연");
    });

    it("includes events beyond the first 50 clients", () => {
        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);
        const clients = Array.from({ length: 50 }, (_, index) => makeClient({ id: index + 1 }));
        clients.push(makeClient({ id: 51, name: "추가 일정 고객", startDate: localDateKey(tomorrow) }));
        mockClients(clients);
        const { container } = renderManager();
        fireEvent.click(screen.getByRole("tab", { name: "목록" }));
        expect(container.querySelector('[data-component="test_schedule_manager_list_row"]')).toHaveTextContent("추가 일정 고객");
    });

    it("renders empty, loading, and retryable error states", () => {
        mockClients([]);
        const { container, rerender } = renderManager();
        fireEvent.click(screen.getByRole("tab", { name: "목록" }));
        expect(screen.getByText("조회 기간의 일정이 없습니다.")).toBeInTheDocument();

        mockedUseClients.mockReturnValue({
            data: undefined,
            isLoading: true,
            isError: false,
            refetch: jest.fn(),
        } as unknown as ReturnType<typeof useAllClients>);
        rerender(<EmployeeScheduleManager data-component="test_schedule_manager" />);
        expect(screen.getByRole("status", { name: "일정 로딩 중" })).toBeInTheDocument();

        const refetch = mockClients([], { data: undefined, isError: true });
        rerender(<EmployeeScheduleManager data-component="test_schedule_manager" />);
        expect(screen.getByRole("alert")).toHaveTextContent("일정을 불러오지 못했습니다");
        fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
        expect(refetch).toHaveBeenCalledTimes(1);
        expect(container.querySelector('[data-component="test_schedule_manager_error"]')).toBeInTheDocument();
        expect(container.querySelector('[data-slot="schedule-workspace"]')).toBeInTheDocument();
    });
});
