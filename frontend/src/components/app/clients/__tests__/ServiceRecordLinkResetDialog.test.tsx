import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { AxiosHeaders } from "axios";
import type { AdminServiceRecordCaseSummary } from "@babyjamjam/shared/types/service-record";

import { serviceRecordsApi } from "@/features/service-records/api/service-records.api";
import { ServiceRecordLinkResetDialog } from "../ServiceRecordLinkResetDialog";

jest.mock("@/features/service-records/api/service-records.api", () => ({
    serviceRecordsApi: { getClientOverview: jest.fn(), resetLink: jest.fn() },
}));
jest.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: jest.fn() }) }));

const clientId = 20;
const first: AdminServiceRecordCaseSummary = {
    caseId: "first", babyId: "baby-1", rank: 1, babyCount: 2, babyName: "이아기", legacyName: null,
    retired: false, status: "IN_PROGRESS", assignees: [], totalSessions: 5, submittedSessions: 0,
    linkAssignments: [{ scheduleId: 11, employeeId: 31, assignmentVersion: 3 }],
};
const second: AdminServiceRecordCaseSummary = {
    ...first, caseId: "second", babyId: "baby-2", rank: 2, babyName: " 이애기 ",
    linkAssignments: [{ scheduleId: 11, employeeId: 31, assignmentVersion: 7 }],
};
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
                target={open ? { clientId, caseId: second.caseId, scheduleId: 11, employeeId: 31, babyLabel: "둘째(이전 이름)" } : null}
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

it.each([
    [second.babyName, "둘째(이애기)"],
    [null, "둘째 아기"],
])("uses the selected case's saved name %s from the reset overview", async (babyName, label) => {
    const copy = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: copy } });
    getOverview.mockResolvedValue({ ...response, data: { assignments: [], cases: [{ ...second, babyName }, first] } });
    resetLink.mockResolvedValue({
        ...response,
        data: { kind: "group", employeeId: 31, members: [{
            caseId: second.caseId, babyId: "baby-2", activeRank: 2, assignmentVersion: 7, serviceRecordUrl: url, expiresAt: "",
        }] },
    });
    const invalidate = renderDialog();

    const confirmation = screen.getByRole("dialog", { name: "둘째(이전 이름) 제공기록지 링크를 재설정하시겠습니까?" });
    fireEvent.click(within(confirmation).getByRole("button", { name: "링크 재설정" }));
    const result = await screen.findByRole("dialog", { name: `${label} 제공기록지 링크가 재설정되었습니다` });
    expect(within(result).getByRole("textbox", { name: "제공기록지 링크" })).toHaveValue(url);
    expect(getOverview.mock.calls).toEqual([[clientId, second.caseId]]);
    expect(resetLink.mock.calls).toEqual([[11, { employeeId: 31, members: [{ caseId: second.caseId, assignmentVersion: 7 }] }]]);
    expect(invalidate.mock.calls).toEqual([[{ queryKey: ["service-records", "client-overview", clientId] }]]);

    fireEvent.click(within(result).getByRole("button", { name: "링크 복사" }));
    expect(copy.mock.calls).toEqual([[url]]);
    fireEvent.click(within(result).getByRole("button", { name: "닫기" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});
