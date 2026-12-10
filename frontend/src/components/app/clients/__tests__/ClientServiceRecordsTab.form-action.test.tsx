import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { fetchServiceRecordFormPages } from "@/features/service-records/form/form-pages.api";
import type { ServiceRecordAssignment, ServiceRecordCase } from "@/features/service-records/types";

import { ClientServiceRecordsTab } from "../ClientServiceRecordsTab";

const mockUseGetAuthUser = jest.fn();
jest.mock("@/hooks/useGetAuthUser", () => ({ useGetAuthUser: () => mockUseGetAuthUser() }));
jest.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: jest.fn() }) }));
jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("@/features/service-records/hooks/use-service-records", () => ({
    useKeepPeriodMismatch: () => ({ isPending: false, mutateAsync: jest.fn() }),
    useFitPeriodMismatch: () => ({ isPending: false, mutateAsync: jest.fn() }),
    useSendServiceRecordLink: () => ({ isPending: false, mutateAsync: jest.fn() }),
}));
jest.mock("@/features/service-records/form/form-pages.api", () => ({
    fetchServiceRecordFormPages: jest.fn(),
}));

const BASE = "desktop_clients-detail_panel_service-records";
const CLIENT_ID = 42;
const RECORD: ServiceRecordCase = {
    id: "8e4327df-7ec0-4623-ad03-76a047322948", status: "IN_PROGRESS",
    startDate: "2026-07-01", endDate: "2026-07-31", totalSessions: 3,
    completedAt: null, finalizationDueAt: null, finalizedAt: null, documentsCompletedAt: null,
    lastError: null, header: null, sessions: [], signatureDocs: [],
};
const ASSIGNMENT: ServiceRecordAssignment = {
    scheduleId: 51, startDate: "2026-07-01", endDate: "2026-07-31", replaced: false,
    employee: { id: 30, name: "QA-제공인력", phone: "01000000000" },
    link: { status: "none", scheduledFor: null, sentCount: 0, lastSentAt: null, token: null },
    header: null, totalSessions: 0, sessions: [], signatureDoc: null,
};

function tab({ layout = "desktop", record = RECORD }: { layout?: "desktop" | "mobile"; record?: ServiceRecordCase | null } = {}) {
    return <ClientServiceRecordsTab
        data-component={BASE}
        clientId={CLIENT_ID}
        layout={layout}
        overview={{ record, assignments: [ASSIGNMENT] }}
        isLoading={false}
        isError={false}
    />;
}

beforeEach(() => {
    mockUseGetAuthUser.mockReturnValue({ data: { role: "user", branchRole: "manager" } });
    jest.mocked(fetchServiceRecordFormPages).mockReset().mockImplementation(() => new Promise(() => {}));
});

it("opens the form with record.id even without a selected case", () => {
    render(tab());
    expect(screen.getByRole("link", { name: "제공기록지 보기" })).toBeInTheDocument();
    const action = screen.getByRole("button", { name: "문서로 보기" });
    expect(action).toHaveAttribute("data-component", `${BASE}_overview-grid_status-card_actions_form`);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(fetchServiceRecordFormPages).not.toHaveBeenCalled();

    fireEvent.click(action);
    expect(screen.getByRole("dialog", { name: "제공기록지 양식" })).toHaveAttribute(
        "data-component", `${BASE}_overview-grid_status-card_form-dialog`,
    );
    expect(fetchServiceRecordFormPages).toHaveBeenCalledTimes(1);
    expect(fetchServiceRecordFormPages).toHaveBeenCalledWith(CLIENT_ID, RECORD.id, expect.any(AbortSignal));
});

it.each(["Escape", "the close control"] as const)("returns focus to the form action after closing with %s", async (dismissal) => {
    render(tab());
    const action = screen.getByRole("button", { name: "문서로 보기" });
    action.focus();
    expect(document.activeElement).toBe(action);
    fireEvent.click(action);
    const dialog = screen.getByRole("dialog", { name: "제공기록지 양식" });
    const closeControl = screen.getByRole("button", { name: "Close" });
    expect(dialog.contains(document.activeElement)).toBe(true);

    if (dismissal === "Escape") {
        fireEvent.keyDown(closeControl, { key: "Escape" });
    } else {
        fireEvent.click(closeControl);
    }

    expect(dialog).not.toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(action));
});

it.each(["non-manager", "mobile", "assignment only"] as const)("matches the existing action gate for %s", (condition) => {
    const { rerender } = render(tab());
    expect(screen.getByRole("link", { name: "제공기록지 보기" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "문서로 보기" })).toBeInTheDocument();

    if (condition === "non-manager") {
        mockUseGetAuthUser.mockReturnValue({ data: { role: "user", branchRole: "staff" } });
    }
    rerender(tab({
        layout: condition === "mobile" ? "mobile" : "desktop",
        record: condition === "assignment only" ? null : RECORD,
    }));
    expect(screen.queryByRole("link", { name: "제공기록지 보기" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "문서로 보기" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});
