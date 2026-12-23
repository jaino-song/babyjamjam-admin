import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type {
    AdminServiceRecordCaseSummary, ResetServiceRecordLinkResponse, ServiceRecordAssignment, ServiceRecordCase,
    ServiceRecordOverview,
} from "@babyjamjam/shared/types/service-record";

import { api } from "@/lib/api/client";
import type { Client } from "@/lib/client/types";
import { ClientDetailContent } from "../client-detail";

jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn(), post: jest.fn() } }));
jest.mock("next/navigation", () => ({
    usePathname: () => "/clients",
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
}));
jest.mock("@/hooks/useGetAuthUser", () => ({
    useGetAuthUser: () => ({
        data: { role: "admin", branchRole: "admin" },
        isPending: false, isLoading: false, isFetching: false, isError: false,
    }),
}));
jest.mock("@/hooks/use-send-client-receipt", () => ({ useSendClientReceipt: () => ({ dialog: null }) }));
jest.mock("@/features/clients", () => ({ useConfirmBooking: () => ({ isPending: false, mutateAsync: jest.fn() }) }));
jest.mock("@/features/message-triggers/hooks/use-message-triggers", () => ({
    useResendMessageTriggerJob: () => ({ isPending: false }),
    useRetryMessageHistory: () => ({ isPending: false }),
}));

const caseIds = [
    "10000000-0000-4000-8000-000000000001",
    "10000000-0000-4000-8000-000000000002",
];
const employee = { id: 31, name: "테스트 관리사", phone: "01011112222" };
const cases = caseIds.map((caseId, index) => ({
    caseId, babyId: `20000000-0000-4000-8000-00000000000${index + 1}`, rank: index + 1, babyCount: 2,
    legacyName: null, retired: false, status: "IN_PROGRESS", assignees: [employee],
    totalSessions: 5, submittedSessions: 0,
    linkAssignments: [{ scheduleId: 11, employeeId: 31, assignmentVersion: index === 0 ? 3 : 7 }],
} satisfies AdminServiceRecordCaseSummary));
const dates = { startDate: "2026-12-01", endDate: "2026-12-07" };
const assignment = {
    scheduleId: 11, ...dates, replaced: false, employee, link: { status: "sent", sentCount: 1, scheduledFor: null, lastSentAt: null, token: null },
    header: null, totalSessions: 5, sessions: [], signatureDoc: null,
} as ServiceRecordAssignment;
const secondRecord = {
    id: caseIds[1], status: "IN_PROGRESS", ...dates, totalSessions: 5, sessions: [], header: null, signatureDocs: [],
} as unknown as ServiceRecordCase;
const summary: ServiceRecordOverview = { record: null, assignments: [], legacyLinkAssignment: null, cases };
const second: ServiceRecordOverview = { ...summary, record: secondRecord, assignments: [assignment] };
const client = { id: 20, name: "테스트 산모", serviceStatus: "active" } as Client;

beforeEach(() => {
    jest.clearAllMocks();
});

function renderServiceRecords() {
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
        <QueryClientProvider client={query}>
            <ClientDetailContent data-component="mobile_clients_detail-sheet_content"
                client={client} activeTab="serviceRecords" onTabChange={jest.fn()} onMessage={jest.fn()}
                onIssueContract={jest.fn()} onEdit={jest.fn()} onDelete={jest.fn()} onClientUpdated={jest.fn()}
            />
        </QueryClientProvider>,
    );
}

it.each([
    { scenario: "matching unnamed baby", babyName: null, babyId: cases[1].babyId, activeRank: 2, resultLabel: "둘째 아기" },
    { scenario: "matching saved name", babyName: "  이애기  ", babyId: cases[1].babyId, activeRank: 2, resultLabel: "둘째(이애기)" },
    { scenario: "changed rank", babyName: "이애기", babyId: cases[1].babyId, activeRank: 1, resultLabel: null },
    { scenario: "changed baby ID", babyName: "이애기", babyId: cases[0].babyId, activeRank: 2, resultLabel: null },
    { scenario: "missing rank", babyName: "이애기", babyId: cases[1].babyId, activeRank: undefined, resultLabel: null },
])("resets only the selected case and shows a usable link for $scenario", async ({ babyName, babyId, activeRank, resultLabel }) => {
    const user = userEvent.setup();
    const writeText = jest.spyOn(navigator.clipboard, "writeText");
    const url = "https://example.test/service-record/reset-second";
    const pickerLabel = babyName ? "둘째(이애기)" : "둘째";
    const dialogLabel = babyName ? "둘째(이애기)" : "둘째 아기";
    const namedCases = cases.map((record, index) => ({
        ...record, babyName: index === 0 ? "이아기" : babyName,
    }));
    const header = {
        momName: null, momBirth: null, babyName, babyBirth: null, deliveryType: null, babyWeight: null,
        createdAt: dates.startDate, updatedAt: dates.startDate,
    };
    const summaryWithNames = { ...summary, cases: namedCases };
    const selected = { ...second, cases: namedCases, record: { ...secondRecord, header } };
    jest.mocked(api.get).mockImplementation(async (path) => ({
        data: path.endsWith(`?caseId=${caseIds[1]}`) ? selected : summaryWithNames,
    }));
    jest.mocked(api.post).mockResolvedValue({
        data: { kind: "group", employeeId: 31, members: [{
            caseId: caseIds[1], babyId, activeRank, assignmentVersion: 7, serviceRecordUrl: url, expiresAt: "",
        }] },
    });
    renderServiceRecords();

    fireEvent.click(await screen.findByRole("button", { name: `${pickerLabel} · 테스트 관리사 · 0/5회차` }));
    const reset = await screen.findByRole("button", { name: "제공기록지 링크 재설정" });
    fireEvent.click(reset);
    const question = `${dialogLabel} 제공기록지 링크를 재설정하시겠습니까?`;
    const modal = await screen.findByRole("dialog", { name: question });
    const copy = `기존 링크는 만료되고 새 링크가 생성돼요. 메시지는 발송되지 않아요. ${question}`;
    expect(modal).toHaveAccessibleDescription(copy);
    expect(within(modal).getByText(copy)).toHaveClass("text-balance");
    expect(within(modal).getByText(copy)).not.toHaveClass("sr-only");
    expect(api.post).not.toHaveBeenCalled();
    fireEvent.click(within(modal).getByRole("button", { name: "링크 재설정" }));
    await waitFor(() => expect(jest.mocked(api.post).mock.calls).toEqual([[
        "/admin/service-records/schedules/11/reset-link",
        { employeeId: 31, members: [{ caseId: caseIds[1], assignmentVersion: 7 }] },
    ]]));
    const resultTitle = [resultLabel, "제공기록지 링크가 재설정되었습니다"].filter(Boolean).join(" ");
    const result = await screen.findByRole("dialog", { name: resultTitle });
    const resultCopy = `${resultTitle}. 메시지는 발송되지 않았습니다. 아래 링크를 복사해 직접 전달해 주세요.`;
    expect(within(result).getByRole("heading", { name: resultTitle })).toHaveClass("sr-only");
    expect(result).toHaveAccessibleDescription(resultCopy);
    const visibleResult = within(result).getByText(resultCopy);
    expect(visibleResult).toHaveClass("text-balance");
    expect(visibleResult).not.toHaveClass("sr-only");
    expect(within(result).getByRole("textbox", { name: "제공기록지 링크" })).toHaveValue(url);
    await user.click(within(result).getByRole("button", { name: "링크 복사" }));
    expect(writeText.mock.calls).toEqual([[url]]);
    expect(api.get).toHaveBeenCalledWith(`/admin/service-records/client/20?caseId=${caseIds[1]}`);
});

it("refreshes the selected second baby's verification after a more-menu reset", async () => {
    const user = userEvent.setup();
    const writeText = jest.spyOn(navigator.clipboard, "writeText");
    const namedCases = cases.map((record, index) => ({ ...record, babyName: index === 0 ? " 이아기 " : "이애기" }));
    const secondPath = `/admin/service-records/client/20?caseId=${caseIds[1]}`;
    const token = {
        state: "active" as const,
        issuedAt: "2026-12-01T00:00:00Z",
        verifiedAt: "2026-12-02T00:00:00Z",
        expiresAt: "2026-12-15T00:00:00Z",
    };
    let resetCompleted = false;
    let finishRefresh!: () => void;
    const refresh = new Promise<void>((resolve) => { finishRefresh = resolve; });
    const get = jest.mocked(api.get);
    get.mockImplementation(async (path) => {
        if (path !== secondPath) return { data: { ...summary, cases: namedCases } };
        const verifiedAt = resetCompleted ? null : token.verifiedAt;
        if (resetCompleted) await refresh;
        return {
            data: {
                ...second,
                cases: namedCases,
                assignments: [{ ...assignment, link: { ...assignment.link, token: { ...token, verifiedAt } } }],
            },
        };
    });
    jest.mocked(api.post).mockImplementation(async () => {
        resetCompleted = true;
        const data: ResetServiceRecordLinkResponse = {
            kind: "group",
            employeeId: 31,
            members: cases.map(({ caseId, babyId }, index) => ({
                caseId,
                babyId,
                activeRank: index + 1,
                assignmentVersion: index === 0 ? 3 : 7,
                serviceRecordUrl: `https://example.test/service-record/${caseId}`,
                expiresAt: token.expiresAt,
            })),
        };
        return { data };
    });
    renderServiceRecords();

    await user.click(await screen.findByRole("button", { name: /둘째\(이애기\) · 테스트 관리사/ }));
    expect(await screen.findByText("전화번호 인증 완료")).toBeVisible();
    get.mockClear();
    await user.click(screen.getByRole("button", { name: "고객 옵션" }));
    await user.click(screen.getByRole("menuitem", { name: "제공기록지 링크 재설정" }));
    await user.click(screen.getByRole("button", { name: "링크 재설정" }));

    const result = await screen.findByRole("dialog", { name: "제공기록지 링크가 재설정되었습니다" });
    const firstUrl = `https://example.test/service-record/${caseIds[0]}`;
    const secondUrl = `https://example.test/service-record/${caseIds[1]}`;
    expect(within(result).getByRole("textbox", { name: "첫째(이아기)" })).toHaveValue(firstUrl);
    expect(within(result).getByRole("textbox", { name: "둘째(이애기)" })).toHaveValue(secondUrl);
    expect(jest.mocked(api.post).mock.calls).toEqual([[
        "/admin/service-records/schedules/11/reset-link",
        { employeeId: 31, members: [{ caseId: caseIds[0], assignmentVersion: 3 }, { caseId: caseIds[1], assignmentVersion: 7 }] },
    ]]);
    await user.click(within(result).getByRole("button", { name: "링크 복사" }));
    expect(writeText.mock.calls).toEqual([[`첫째: ${firstUrl}\n둘째: ${secondUrl}`]]);
    await user.click(within(result).getByRole("button", { name: "닫기" }));
    finishRefresh();

    expect(await screen.findByText("미인증")).toBeVisible();
    expect(screen.queryByText("전화번호 인증 완료")).not.toBeInTheDocument();
    expect(get).toHaveBeenCalledWith(secondPath);
});
