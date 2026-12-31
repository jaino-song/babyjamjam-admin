import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { AxiosHeaders } from "axios";
import type { AdminServiceRecordCaseSummary } from "@babyjamjam/shared/types/service-record";

import { serviceRecordsApi } from "@/features/service-records/api/service-records.api";
import { ServiceRecordLinkResetDialog } from "../ServiceRecordLinkResetDialog";

const mockToast = jest.fn();
jest.mock("@/features/service-records/api/service-records.api", () => ({
    serviceRecordsApi: { getClientOverview: jest.fn(), resetLink: jest.fn() },
}));
jest.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mockToast }) }));

const clientId = 20;
const first = {
    caseId: "first", babyId: "baby-1", rank: 1, babyCount: 2, babyName: "이아기", legacyName: null,
    retired: false, status: "IN_PROGRESS", assignees: [], totalSessions: 5, submittedSessions: 0,
    linkAssignments: [{ scheduleId: 11, employeeId: 31, assignmentVersion: 3 }],
} satisfies AdminServiceRecordCaseSummary;
const second = {
    ...first, caseId: "second", babyId: "baby-2", rank: 2, babyName: " 이애기 ",
    linkAssignments: [{ scheduleId: 11, employeeId: 31, assignmentVersion: 7 }],
} satisfies AdminServiceRecordCaseSummary;
const url = "https://example.test/service-record/second";
const resetLink = jest.mocked(serviceRecordsApi.resetLink);
const getOverview = jest.mocked(serviceRecordsApi.getClientOverview);
const response = { status: 200, statusText: "OK", headers: {}, config: { headers: new AxiosHeaders() } };
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");

function renderDialog() {
    const queryClient = new QueryClient();
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");

    function Dialog() {
        const [open, setOpen] = useState(true);
        return (
            <ServiceRecordLinkResetDialog
                target={open ? {
                    clientId, caseId: second.caseId, scheduleId: 11, employeeId: 31,
                    assignmentVersion: second.linkAssignments[0].assignmentVersion, babyLabel: "둘째(이전 이름)",
                } : null}
                onClose={() => setOpen(false)}
                dataComponent="desktop_clients_detail-panel_reset-service-record-link"
            />
        );
    }

    render(<QueryClientProvider client={queryClient}><Dialog /></QueryClientProvider>);
    return invalidate;
}

beforeEach(() => jest.clearAllMocks());
afterEach(() => {
    if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
});

it("refuses to reset when the latest overview has a newer version for the same caregiver", async () => {
    const invalidate = renderDialog();
    const confirmation = screen.getByRole("dialog", { name: "둘째(이전 이름) 제공기록지 링크를 재설정하시겠습니까?" });
    const approve = within(confirmation).getByRole("button", { name: "링크 재설정" });
    expect(approve).toBeEnabled();

    getOverview.mockResolvedValue({
        ...response,
        data: {
            assignments: [],
            cases: [first, {
                ...second,
                linkAssignments: [{ ...second.linkAssignments[0], assignmentVersion: 9 }],
            }],
        },
    });
    await act(async () => {
        fireEvent.click(approve);
    });

    expect(getOverview.mock.calls).toEqual([[clientId, second.caseId]]);
    expect(resetLink).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith({
        description: "배정이 변경되었어요. 제공기록지를 다시 선택해 주세요",
        variant: "destructive",
    });
});

it.each([
    { scenario: "matching saved name", babyName: second.babyName, babyId: second.babyId, activeRank: 2, label: "둘째(이애기)" },
    { scenario: "matching unnamed baby", babyName: null, babyId: second.babyId, activeRank: 2, label: "둘째 아기" },
    { scenario: "changed rank", babyName: second.babyName, babyId: second.babyId, activeRank: 1, label: null },
    { scenario: "changed baby ID", babyName: second.babyName, babyId: first.babyId, activeRank: 2, label: null },
    { scenario: "empty baby ID", babyName: second.babyName, babyId: "", activeRank: 2, label: null },
])("shows a usable reset link for $scenario", async ({ babyName, babyId, activeRank, label }) => {
    const copy = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } });
    getOverview.mockResolvedValue({ ...response, data: { assignments: [], cases: [{ ...second, babyName }, first] } });
    resetLink.mockResolvedValue({
        ...response,
        data: { kind: "group", employeeId: 31, members: [{
            caseId: second.caseId, babyId, activeRank, assignmentVersion: 7, serviceRecordUrl: url, expiresAt: "",
        }] },
    });
    const invalidate = renderDialog();

    const confirmation = screen.getByRole("dialog", { name: "둘째(이전 이름) 제공기록지 링크를 재설정하시겠습니까?" });
    fireEvent.click(within(confirmation).getByRole("button", { name: "링크 재설정" }));
    const resultTitle = [label, "제공기록지 링크가 재설정되었습니다"].filter(Boolean).join(" ");
    const result = await screen.findByRole("dialog", { name: resultTitle });
    expect(within(result).getByRole("textbox", { name: "제공기록지 링크" })).toHaveValue(url);
    expect(getOverview.mock.calls).toEqual([[clientId, second.caseId]]);
    expect(resetLink.mock.calls).toEqual([[11, { employeeId: 31, members: [{ caseId: second.caseId, assignmentVersion: 7 }] }]]);
    expect(invalidate.mock.calls).toEqual([[{ queryKey: ["service-records", "client-overview", clientId] }]]);

    fireEvent.click(within(result).getByRole("button", { name: "링크 복사" }));
    expect(copy.mock.calls).toEqual([[url]]);
    fireEvent.click(within(result).getByRole("button", { name: "닫기" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});
