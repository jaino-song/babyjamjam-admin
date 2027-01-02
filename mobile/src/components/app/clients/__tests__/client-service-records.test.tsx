import type { ReactElement } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ClientServiceRecords } from "../client-service-records";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import { useBackClosesLayer } from "@/hooks/use-back-closes-layer";
import { prepareServiceRecordGroupLink, type useClientServiceRecords } from "@/hooks/useServiceRecords";
import { toast } from "@/hooks/use-toast";
import type { Client } from "@/lib/client/types";
import type {
    ServiceRecordAssignment,
    ServiceRecordCase,
    ServiceRecordOverview,
} from "@babyjamjam/shared/types/service-record";
import { createKrBusinessDayCalendar, KR_BUILTIN_HOLIDAYS } from "@babyjamjam/shared/utils/business-days";

const mockMutateAsync = jest.fn();
const mockKeep = jest.fn();
const mockFit = jest.fn();
let mockPeriodPending = false;
const mockUseGetAuthUser = jest.fn();
const mockUseClientServiceRecords = jest.fn<ServiceRecordOverview | undefined, Parameters<typeof useClientServiceRecords>>();
const TEST_COMPONENT =
    "mobile_clients_detail-sheet_stack_detail-page_content_tab-panel_service-records_content";
const TEST_START_DATE = "2026-07-16T00:00:00+09:00";
const TEST_END_DATE = "2026-07-30T00:00:00+09:00";
const TEST_SCHEDULED_FOR = "2026-07-16T15:00:00+09:00";
const TEST_LAST_SENT_AT = "2026-07-16T15:02:00+09:00";
const TEST_VERIFIED_AT = "2026-07-16T15:10:00+09:00";
const TEST_EXPIRY = "2026-07-30T20:00:00+09:00";

jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("@/hooks/use-back-closes-layer");
jest.mock("@/hooks/useServiceRecords", () => ({
    prepareServiceRecordGroupLink: jest.fn(),
    useClientServiceRecords: (...args: Parameters<typeof useClientServiceRecords>) => ({
        data: mockUseClientServiceRecords(...args), isLoading: false, isError: false,
    }),
    useKeepPeriodMismatch: () => ({ isPending: mockPeriodPending, mutateAsync: mockKeep }),
    useFitPeriodMismatch: () => ({ isPending: mockPeriodPending, mutateAsync: mockFit }),
    useSendServiceRecordLink: () => ({
        isPending: false,
        mutateAsync: mockMutateAsync,
    }),
}));

// Records every render's modal props so a test can call a handler captured from an
// older render, the way a click handler that outlived a refresh would.
const mockResendModalRenders: Array<{ onApprove: () => void | Promise<void> }> = [];
jest.mock("@/components/app/ui/ApprovalTwoButtonModal", () => {
    const actual = jest.requireActual("@/components/app/ui/ApprovalTwoButtonModal");
    const React = jest.requireActual("react");
    return {
        ...actual,
        ApprovalTwoButtonModal: (props: { onApprove: () => void | Promise<void> }) => {
            mockResendModalRenders.push(props);
            return React.createElement(actual.ApprovalTwoButtonModal, props);
        },
    };
});

jest.mock("@/hooks/use-toast", () => ({
    toast: jest.fn(),
}));

jest.mock("@/hooks/useGetAuthUser", () => ({
    useGetAuthUser: () => mockUseGetAuthUser(),
}));

const client = {
    id: 100,
    name: "고명순",
} as Client;

function createAssignment(
    scheduleId: number,
    status: ServiceRecordAssignment["link"]["status"],
    sessions: ServiceRecordAssignment["sessions"] = [],
): ServiceRecordAssignment {
    return {
        scheduleId,
        startDate: TEST_START_DATE,
        endDate: TEST_END_DATE,
        replaced: false,
        employee: {
            id: scheduleId,
            name: `제공${scheduleId}`,
            phone: "01012345678",
        },
        link: {
            status,
            scheduledFor: status === "scheduled" ? TEST_SCHEDULED_FOR : null,
            sentCount: status === "none" ? 0 : 1,
            lastSentAt: status === "sent" ? TEST_LAST_SENT_AT : null,
            token: status === "none" ? null : {
                issuedAt: TEST_SCHEDULED_FOR,
                verifiedAt: status === "sent" ? TEST_VERIFIED_AT : null,
                expiresAt: TEST_EXPIRY,
                state: "active",
            },
        },
        header: null,
        totalSessions: Math.max(1, sessions.length),
        sessions,
        signatureDoc: null,
    };
}

const decemberWrittenDates = [
    "2026-12-11", "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17",
    "2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23",
];
const decemberPlannedDates = ["2026-12-24", "2026-12-28", "2026-12-29"];
const decemberSessions: ServiceRecordAssignment["sessions"] = decemberWrittenDates.map((serviceDate, index) => ({
    sessionIndex: index + 1,
    serviceDate,
    locked: true,
    submittedAt: `${serviceDate}T18:00:00+09:00`,
    updatedAt: `${serviceDate}T18:00:00+09:00`,
    answers: {},
    etcService: null,
    notes: null,
    paymentConfirmed: true,
    hasMomApproval: true,
}));

function createDecemberAssignment(scheduleId: number, sessions = decemberSessions): ServiceRecordAssignment {
    return {
        ...createAssignment(scheduleId, "sent", sessions),
        startDate: "2026-12-11",
        endDate: "2026-12-29",
        totalSessions: 12,
    };
}

function createDecemberProjection(replaced = false): NonNullable<ServiceRecordOverview["scheduleProjection"]> {
    return {
        blockingReasons: [],
        entries: [...decemberWrittenDates, ...decemberPlannedDates].map((serviceDate, index) => {
            const scheduleId = replaced && index >= 6 ? 2 : 1;
            return {
                sessionIndex: index + 1,
                serviceDate,
                originalDate: serviceDate,
                scheduleId,
                assignmentId: `assignment-${scheduleId}`,
                employeeId: scheduleId,
                provenanceVersion: "1",
            };
        }),
    };
}

function createRecord(status: string): ServiceRecordCase {
    return {
        id: "record-1",
        status,
        startDate: TEST_START_DATE,
        endDate: TEST_END_DATE,
        totalSessions: 1,
        completedAt: "2026-07-30T18:00:00+09:00",
        finalizationDueAt: null,
        finalizedAt: "2026-07-30T18:30:00+09:00",
        documentsCompletedAt: "2026-07-30T19:00:00+09:00",
        lastError: null,
        header: null,
        sessions: [],
        signatureDocs: [],
    };
}

function renderComponent(
    overview: ServiceRecordOverview,
    options: { client?: Client; isRefreshing?: boolean; onRefresh?: () => void; onPeriodFitted?: () => Promise<void> } = {},
) {
    return render(
        <ClientServiceRecords
            data-component={TEST_COMPONENT}
            client={options.client ?? client}
            activeTab="serviceRecords"
            overview={overview}
            isLoading={false}
            isError={false}
            isRefreshing={options.isRefreshing}
            onRefresh={options.onRefresh}
            onPeriodFitted={options.onPeriodFitted}
        />,
    );
}

describe("ClientServiceRecords", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockResendModalRenders.length = 0;
        mockMutateAsync.mockResolvedValue(undefined);
        mockUseGetAuthUser.mockReturnValue({
            data: { role: "user", branchRole: "manager" },
            isPending: false,
            isLoading: false,
            isFetching: false,
            isError: false,
        });
    });

    afterEach(() => {
        mockUseClientServiceRecords.mockReset();
    });

    it("sends only the second case link after its sibling is left out", async () => {
        const assignment = createAssignment(1, "none");
        const secondCaseId = "case-second";
        const cases: NonNullable<ServiceRecordOverview["cases"]> = [
            { caseId: "case-first", babyId: "baby-first", rank: 1 },
            { caseId: secondCaseId, babyId: "baby-second", rank: 2 },
        ].map((item, index) => ({
            ...item,
            babyCount: 2,
            babyName: index === 0 ? " 이아기 " : "이애기",
            legacyName: null,
            retired: false,
            status: "IN_PROGRESS",
            assignees: [assignment.employee],
            linkAssignments: [{
                scheduleId: assignment.scheduleId, employeeId: assignment.employee.id, assignmentVersion: index + 6,
            }],
            totalSessions: 1,
            submittedSessions: 0,
        }));
        mockUseClientServiceRecords.mockImplementation((clientId, options) => {
            const selectedCase = cases.find(({ caseId }) => caseId === options?.caseId);
            return clientId === client.id && selectedCase ? {
                cases,
                legacyLinkAssignment: null,
                record: { ...createRecord("IN_PROGRESS"), id: selectedCase.caseId, header: {
                    momName: "테스트 산모", momBirth: null, babyName: selectedCase.babyName ?? null,
                    babyBirth: "2026-07-16", deliveryType: null, babyWeight: "3.2", createdAt: TEST_START_DATE, updatedAt: TEST_START_DATE,
                } },
                assignments: [{ ...assignment, sessions: decemberSessions.slice(0, 1) }],
            } : undefined;
        });
        mockMutateAsync.mockResolvedValue({ ok: true, status: "sent" });
        renderComponent({ cases, record: null, assignments: [], legacyLinkAssignment: null });

        fireEvent.click(screen.getByRole("button", { name: /^첫째\(이아기\) ·/ }));
        expect(screen.getByText("첫째(이아기) 성명")).toBeInTheDocument();
        expect(screen.getByText("첫째(이아기) 출생일자")).toBeInTheDocument();
        expect(screen.getByText("첫째(이아기) 몸무게")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: /^둘째\(이애기\) ·/ }));
        expect(screen.queryByText("첫째(이아기) 성명")).not.toBeInTheDocument();
        expect(screen.getByText("둘째(이애기) 성명")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "첫째(이아기)" }));
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "제공기록지 링크 발송" }));
        });

        expect(mockUseClientServiceRecords).toHaveBeenCalledWith(client.id, { caseId: secondCaseId, enabled: true });
        expect(mockMutateAsync.mock.calls).toEqual([[
            {
                clientId: client.id, scheduleId: assignment.scheduleId,
                target: { employeeId: assignment.employee.id, members: [{ caseId: secondCaseId, assignmentVersion: 7 }] },
            },
        ]]);
        fireEvent.click(screen.getByRole("button", { name: /제출완료/ }));
        expect(screen.getByText("둘째(이애기) 기록", { exact: true })).toBeInTheDocument();
    });

    it("shows just the latest case header, not stale assignment headers", () => {
        const record = createRecord("COMPLETED");
        record.header = { momName: "최신 산모" } as NonNullable<ServiceRecordCase["header"]>;
        const assignment = createAssignment(1, "sent");
        assignment.header = { momName: "이전 산모" } as NonNullable<ServiceRecordAssignment["header"]>;
        renderComponent({ record, assignments: [assignment, { ...assignment, scheduleId: 2 }] });
        expect(screen.getByText("최신 산모")).toBeInTheDocument();
        expect(screen.queryByText("이전 산모")).not.toBeInTheDocument();
        expect(screen.getAllByText("서비스 기본정보")).toHaveLength(1);
    });

    it("keeps a null case header empty rather than falling back to assignments", () => {
        const assignment = createAssignment(1, "sent");
        assignment.header = { momName: "이전 산모" } as NonNullable<ServiceRecordAssignment["header"]>;
        renderComponent({ record: createRecord("COMPLETED"), assignments: [assignment] });
        expect(screen.queryByText("이전 산모")).not.toBeInTheDocument();
        expect(screen.getByText(/아직 작성된 기본정보가 없습니다/)).toBeInTheDocument();
        expect(screen.getAllByText("서비스 기본정보")).toHaveLength(1);
    });

    it("shows a case header even without assignments", () => {
        const record = createRecord("COMPLETED");
        record.header = { momName: "최신 산모" } as NonNullable<ServiceRecordCase["header"]>;
        renderComponent({ record, assignments: [] });
        expect(screen.getByText("최신 산모")).toBeInTheDocument();
    });

    it("keeps per-assignment headers when there is no case", () => {
        const first = createAssignment(1, "sent");
        first.header = { momName: "첫 배정" } as NonNullable<ServiceRecordAssignment["header"]>;
        const second = createAssignment(2, "sent");
        second.header = { momName: "다음 배정" } as NonNullable<ServiceRecordAssignment["header"]>;
        renderComponent({ record: null, assignments: [first, second] });
        expect(screen.getByText("첫 배정")).toBeInTheDocument();
        expect(screen.getByText("다음 배정")).toBeInTheDocument();
        expect(screen.getAllByText("서비스 기본정보")).toHaveLength(2);
    });

    it("renders the main link states", () => {
        renderComponent({
            assignments: [
                createAssignment(1, "none"),
                createAssignment(2, "sent"),
                createAssignment(3, "failed"),
            ],
        });

        expect(screen.getByText("발송 전")).toBeInTheDocument();
        expect(screen.getByText("발송됨")).toBeInTheDocument();
        expect(screen.getByText("발송 실패")).toBeInTheDocument();
        expect(screen.getAllByRole("button", { name: "제공기록지 링크 발송" })).toHaveLength(3);
        expect(screen.queryAllByText(/메시지 재전송 시/)).toHaveLength(0);
    });

    it("places the authenticated service-record edit link below the send action", () => {
        renderComponent({ assignments: [createAssignment(1, "none")] });

        const sendButton = screen.getByRole("button", { name: "제공기록지 링크 발송" });
        const editLink = screen.getByRole("link", { name: "제공기록지 수정" });

        expect(sendButton.compareDocumentPosition(editLink) & Node.DOCUMENT_POSITION_FOLLOWING)
            .toBeTruthy();
        expect(editLink).toHaveAttribute(
            "href",
            "https://admin.babyjamjam.com/service-record-admin/100",
        );
        expect(editLink).toHaveAttribute("target", "_blank");
        expect(editLink).toHaveAttribute("rel", "noopener noreferrer");
    });

    it("hides the service-record edit link for a branch user while keeping send available", () => {
        mockUseGetAuthUser.mockReturnValue({
            data: { role: "admin", branchRole: "user" },
            isPending: false,
            isLoading: false,
            isFetching: false,
            isError: false,
        });

        renderComponent({ assignments: [createAssignment(1, "none")] });

        expect(screen.queryByRole("link", { name: "제공기록지 수정" })).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: "제공기록지 링크 발송" })).toBeEnabled();
    });

    it("shows midnight after the seven-day window as fallback expiry before a link is issued", () => {
        // Assignment 1 has status "none" (link.token is null), so the
        // displayed expiry falls back to endDateExpiry(assignment.endDate).
        // Mirrors getServiceRecordTokenExpiresAt: 2026-08-07 00:00 KST.
        renderComponent({
            assignments: [createAssignment(1, "none")],
        });

        expect(screen.getByText("링크 만료").closest("div")).toHaveTextContent("2026.08.07 00:00");
    });

    describe("link validity row", () => {
        function assignmentWithToken(validUntilRecordComplete: boolean | undefined) {
            const assignment = createAssignment(1, "sent");
            assignment.link.token = {
                ...assignment.link.token!,
                state: validUntilRecordComplete ? "active" : "expired",
                ...(validUntilRecordComplete === undefined ? {} : { validUntilRecordComplete }),
            };
            return assignment;
        }

        it("says the link stays valid until the record is complete, with no expiry date or 만료됨 badge", () => {
            renderComponent({ assignments: [assignmentWithToken(true)] });

            const row = screen.getByText("링크 유효").closest("div");
            expect(row).toHaveTextContent("기록지가 완성될 때까지 유효");
            expect(screen.queryByText("링크 만료")).not.toBeInTheDocument();
            expect(screen.queryByText("만료됨")).not.toBeInTheDocument();
        });

        it.each([false, undefined])("keeps the 링크 만료 date and 만료됨 badge when validUntilRecordComplete is %s", (value) => {
            renderComponent({ assignments: [assignmentWithToken(value)] });

            const row = screen.getByText("링크 만료").closest("div");
            expect(row).toHaveTextContent("2026.07.30 20:00");
            expect(row).toHaveTextContent("만료됨");
            expect(screen.queryByText("링크 유효")).not.toBeInTheDocument();
        });
    });

    it("formats the newborn birth date instead of exposing raw YYMMDD", () => {
        const assignment = createAssignment(1, "sent");
        assignment.header = {
            momName: "고명순",
            momBirth: "900101",
            babyName: "아가",
            babyBirth: "260703",
            deliveryType: "자연분만",
            babyWeight: "3.2",
            createdAt: "2026-07-03T00:00:00.000Z",
            updatedAt: "2026-07-03T00:00:00.000Z",
        };

        renderComponent({ assignments: [assignment] });

        expect(screen.getByText("신생아 출생일자").closest("div"))
            .toHaveTextContent("2026.07.03");
        expect(screen.queryByText("260703")).not.toBeInTheDocument();
    });

    it("uses the document lifecycle as the visible status once a record exists", () => {
        const { container } = renderComponent({
            record: createRecord("COMPLETED"),
            assignments: [createAssignment(1, "sent")],
        });

        const statusCard = container.querySelector(
            `[data-component="${TEST_COMPONENT}_status-card"]`,
        );

        expect(statusCard).toHaveTextContent("제공기록지 진행 상태");
        expect(statusCard).toHaveTextContent("완료");
        expect(statusCard).toHaveTextContent("전자문서 생성");
        expect(screen.queryByText("발송됨")).not.toBeInTheDocument();
    });

    it("maps completed signature status text to desktop-equivalent label", () => {
        const record = createRecord("COMPLETED");
        record.signatureDocs = [{
            documentId: "service-record-document-1",
            statusType: "050",
            statusDetail: "완료",
            stepName: "완료",
            createdDate: "2026-07-30T18:30:00+09:00",
            updatedDate: "2026-07-30T19:00:00+09:00",
            snapshotChunkIndex: 1,
        }];

        const { container } = renderComponent({
            record,
            assignments: [createAssignment(1, "sent")],
        });

        const documentCard = container.querySelector(
            `[data-component="${TEST_COMPONENT}_signature-card"]`,
        );

        expect(documentCard).toHaveTextContent("제공기록지 전자문서 1");
        expect(documentCard).toHaveTextContent("서명 완료");
        expect(documentCard).toHaveTextContent("service-record-document-1");
    });

    it("tones a rejected document from its status code, not from English keywords in the Korean detail", () => {
        const record = createRecord("DOCUMENTS_CREATED");
        record.signatureDocs = [{
            documentId: "service-record-document-rejected",
            statusType: "071",
            statusDetail: "검토 반려",
            stepName: "제공기관 검토",
            createdDate: "2026-07-30T18:30:00+09:00",
            updatedDate: "2026-07-30T19:00:00+09:00",
            snapshotChunkIndex: 1,
        }];

        renderComponent({ record, assignments: [createAssignment(1, "sent")] });

        const label = screen.getByText("검토 반려");
        expect(label).toHaveClass("info-row-value-burgundy");
        expect(screen.queryByText("서명 완료")).not.toBeInTheDocument();
    });

    it("shows an in-progress document with its Korean detail and a primary tone", () => {
        const record = createRecord("DOCUMENTS_CREATED");
        record.signatureDocs = [{
            documentId: "service-record-document-review",
            statusType: "070",
            statusDetail: "검토 요청",
            stepName: "제공기관 검토",
            createdDate: "2026-07-30T18:30:00+09:00",
            updatedDate: "2026-07-30T19:00:00+09:00",
            snapshotChunkIndex: 1,
        }];

        renderComponent({ record, assignments: [createAssignment(1, "sent")] });

        expect(screen.getByText("검토 요청")).toHaveClass("info-row-value-primary");
    });

    it("shows the document lifecycle even when no assignment remains", () => {
        renderComponent({
            record: createRecord("DOCUMENTS_CREATED"),
            assignments: [],
        });

        expect(screen.getByText("기관 검토 중")).toBeInTheDocument();
        expect(screen.queryByText("제공기록지 배정 정보가 없습니다.")).not.toBeInTheDocument();
    });

    it("places the refresh action before the submission progress and refreshes the data", async () => {
        const user = userEvent.setup();
        const onRefresh = jest.fn();
        renderComponent({
            assignments: [createAssignment(1, "sent")],
        }, { onRefresh });

        const refreshButton = screen.getByRole("button", { name: "제공기록 새로고침" });
        const progress = screen.getByText("0/1 제출완료");

        expect(
            refreshButton.compareDocumentPosition(progress) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();

        await user.click(refreshButton);

        expect(onRefresh).toHaveBeenCalledTimes(1);
    });

    it("opens a confirmation modal before resending a link", async () => {
        const user = userEvent.setup();
        renderComponent({
            assignments: [
                createAssignment(2, "sent"),
            ],
        });

        await user.click(screen.getByRole("button", { name: "제공기록지 링크 발송" }));

        expect(screen.getByRole("dialog", { name: "제공기록지 메시지를 재전송하시겠습니까?" })).toBeInTheDocument();
        const description = "제공기록지 작성 링크가 포함된 메시지를 다시 전송합니다. 제공기록지 메시지를 재전송하시겠습니까?";
        expect(screen.getByText(description)).toHaveClass("text-balance");
        expect(mockResendModalRenders.at(-1)).toMatchObject({ description, isDescriptionVisuallyHidden: false });
        expect(mockMutateAsync).not.toHaveBeenCalled();

        await user.click(screen.getByRole("button", { name: "메시지 재전송" }));

        await waitFor(() => {
            expect(mockMutateAsync).toHaveBeenCalledWith({
                scheduleId: 2,
                clientId: 100,
            });
        });
    });

    it("closes only the resend approval and protects it from Back while sending", async () => {
        const approvalBack = () => jest.mocked(useBackClosesLayer).mock.calls.at(-1)!;
        const send = () => screen.getByRole("button", { name: "제공기록지 링크 발송" });
        const dialog = () => screen.queryByRole("dialog", { name: "제공기록지 메시지를 재전송하시겠습니까?" });
        const user = userEvent.setup();
        renderComponent({ assignments: [createAssignment(2, "sent")] });
        expect(approvalBack()).toEqual([false, expect.any(Function), { closeDisabled: false }]);
        await user.click(send());
        expect(approvalBack()).toEqual([true, expect.any(Function), { closeDisabled: false }]);
        act(() => approvalBack()[1]());
        expect(approvalBack()[0]).toBe(false);
        expect(dialog()).not.toBeInTheDocument();
        expect(send()).toBeVisible();

        let finish!: (value: unknown) => void;
        mockMutateAsync.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        await user.click(send());
        await user.click(screen.getByRole("button", { name: "메시지 재전송" }));
        expect(approvalBack()).toEqual([true, expect.any(Function), { closeDisabled: true }]);
        act(() => approvalBack()[1]());
        expect(dialog()).toBeVisible();
        await act(async () => finish({}));
        expect(dialog()).not.toBeInTheDocument();
        expect(send()).toBeVisible();
    });

    function renderTwoBabyRecords(assignment: ServiceRecordAssignment) {
        const cases = [" 이아기 ", "이애기"].map((babyName, index) => ({
            caseId: `case-${index + 1}`,
            babyId: `baby-${index + 1}`,
            rank: index + 1,
            babyCount: 2,
            babyName,
            legacyName: null,
            retired: false,
            status: "IN_PROGRESS",
            assignees: [assignment.employee],
            linkAssignments: [{
                scheduleId: assignment.scheduleId, employeeId: assignment.employee.id, assignmentVersion: index + 1,
            }],
            totalSessions: 1,
            submittedSessions: 0,
        } satisfies NonNullable<ServiceRecordOverview["cases"]>[number]));
        mockUseClientServiceRecords.mockImplementation((_clientId, options) => {
            const selectedCase = cases.find(({ caseId }) => caseId === options?.caseId);
            if (!selectedCase) return undefined;
            return {
                cases,
                legacyLinkAssignment: null,
                record: {
                    ...createRecord("IN_PROGRESS"),
                    id: selectedCase.caseId,
                    header: {
                        momName: null, momBirth: null, babyName: selectedCase.babyName ?? null, babyBirth: null,
                        deliveryType: null, babyWeight: null, createdAt: TEST_START_DATE, updatedAt: TEST_START_DATE,
                    },
                },
                assignments: [assignment],
            };
        });
        renderComponent({ cases, record: null, assignments: [], legacyLinkAssignment: null });
        return cases;
    }

    it("registers the first-send bundle approval and closes it on Back", async () => {
        const approvalBack = () => jest.mocked(useBackClosesLayer).mock.calls.at(-1)!;
        const assignment = createAssignment(1, "none");
        const cases = renderTwoBabyRecords(assignment);
        const serviceRecordUrl = "https://example.test/service-record/bundle";
        jest.mocked(prepareServiceRecordGroupLink).mockResolvedValueOnce({
            kind: "group",
            version: 2,
            employeeId: assignment.employee.id,
            bundleId: "bundle-1",
            householdBabyCount: 2,
            serviceRecordUrl,
            buttonUrl: serviceRecordUrl,
            previewContent: "첫째와 둘째의 제공기록지를 작성해 주세요.",
            members: cases.map(({ caseId, babyId, rank }, index) => ({
                caseId, babyId, activeRank: rank, assignmentVersion: index + 1,
                serviceRecordUrl, preparedLinkToken: "bundle-fixture", expiresAt: TEST_EXPIRY,
            })),
        });

        const user = userEvent.setup();
        await user.click(screen.getByRole("button", { name: /^첫째\(이아기\) ·/ }));
        expect(approvalBack()).toEqual([false, expect.any(Function), { closeDisabled: false }]);
        await user.click(screen.getByRole("button", { name: "제공기록지 링크 발송" }));

        const approval = await screen.findByRole("dialog", { name: "제공기록지 메시지를 발송하시겠습니까?" });
        expect(within(approval).getByRole("textbox", { name: "메시지 미리보기" })).toHaveValue("첫째와 둘째의 제공기록지를 작성해 주세요.");
        expect(approvalBack()).toEqual([true, expect.any(Function), { closeDisabled: false }]);
        act(() => approvalBack()[1]());
        expect(approvalBack()[0]).toBe(false);
        expect(approval).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: "제공기록지 링크 발송" })).toBeVisible();
        expect(mockMutateAsync).not.toHaveBeenCalled();
    });

    it("identifies each selected child in the visible and accessible resend question", async () => {
        const user = userEvent.setup();
        const assignment = createAssignment(1, "sent");
        renderTwoBabyRecords(assignment);
        const labels = ["첫째(이아기)", "둘째(이애기)"];
        await user.click(screen.getByRole("button", { name: `${labels[0]} · ${assignment.employee.name} · 0/1회차` }));
        await user.click(screen.getByRole("button", { name: "제공기록지 링크 발송" }));
        const combined = screen.getByRole("dialog", { name: `${labels.join(", ")} 제공기록지 메시지를 재전송하시겠습니까?` });
        expect(within(combined).getByText(/제공기록지를 함께 작성하는 통합 링크를 다시 전송합니다/)).toBeVisible();
        await user.click(within(combined).getByRole("button", { name: "취소" }));

        for (const [index, label] of labels.entries()) {
            await user.click(screen.getByRole("button", { name: `${label} · ${assignment.employee.name} · 0/1회차` }));
            await user.click(screen.getByRole("button", { name: labels[1 - index] }));
            await user.click(screen.getByRole("button", { name: "제공기록지 링크 발송" }));

            const question = `${label} 제공기록지 메시지를 재전송하시겠습니까?`;
            const description = `제공기록지 작성 링크가 포함된 메시지를 다시 전송합니다. ${question}`;
            const dialog = screen.getByRole("dialog", { name: question });
            expect(dialog).toHaveAccessibleDescription(description);
            const body = within(dialog).getByText(description);
            expect(body).toBeVisible();
            expect(body).not.toHaveClass("sr-only");
            await user.click(within(dialog).getByRole("button", { name: "취소" }));
        }
        expect(mockMutateAsync).not.toHaveBeenCalled();
    });

    describe("resend confirmation while the link starts sending", () => {
        const RESEND_DIALOG = "제공기록지 메시지를 재전송하시겠습니까?";
        const rerenderWith = (
            rerender: (ui: ReactElement) => void,
            status: ServiceRecordAssignment["link"]["status"],
        ) => rerender(
            <ClientServiceRecords
                data-component={TEST_COMPONENT}
                client={client}
                activeTab="serviceRecords"
                overview={{ assignments: [createAssignment(1, status)] }}
                isLoading={false}
                isError={false}
            />,
        );

        it("disables the approve button with the sending reason and never sends", async () => {
            const user = userEvent.setup();
            mockMutateAsync.mockResolvedValue({ status: "sent", ok: true });
            const { rerender } = renderComponent({ assignments: [createAssignment(1, "sent")] });
            await user.click(screen.getByRole("button", { name: "제공기록지 링크 발송" }));
            expect(screen.getByRole("dialog", { name: RESEND_DIALOG })).toBeInTheDocument();

            rerenderWith(rerender, "sending");

            const dialog = screen.getByRole("dialog", { name: RESEND_DIALOG });
            const approve = within(dialog).getByRole("button", { name: "메시지 재전송" });
            expect(approve).toBeDisabled();
            const description = "발송 처리 중이에요. 끝난 뒤에 다시 보낼 수 있어요.";
            expect(dialog).toHaveAccessibleDescription(description);
            expect(within(dialog).getByText(description)).toHaveClass("text-balance");
            expect(mockResendModalRenders.at(-1)).toMatchObject({ description, isDescriptionVisuallyHidden: false });
            await user.click(approve);
            expect(mockMutateAsync).not.toHaveBeenCalled();
        });

        it("does not send from an approve handler captured before the refresh", async () => {
            const user = userEvent.setup();
            mockMutateAsync.mockResolvedValue({ status: "sent", ok: true });
            const { rerender } = renderComponent({ assignments: [createAssignment(1, "failed")] });
            await user.click(screen.getByRole("button", { name: "제공기록지 링크 발송" }));
            const staleApprove = mockResendModalRenders[mockResendModalRenders.length - 1].onApprove;

            rerenderWith(rerender, "sending");
            await act(async () => {
                await staleApprove();
            });

            expect(mockMutateAsync).not.toHaveBeenCalled();
        });
    });

    describe("send-now result", () => {
        const sendFirstLink = async (result: { ok: boolean; status: string }) => {
            const user = userEvent.setup();
            mockMutateAsync.mockResolvedValue({
                jobId: "job-manual",
                scheduledFor: TEST_SCHEDULED_FOR,
                ...result,
            });
            renderComponent({ assignments: [createAssignment(1, "none")] });

            await user.click(screen.getByRole("button", { name: "제공기록지 링크 발송" }));
            await waitFor(() => expect(toast).toHaveBeenCalled());
        };

        it.each(["failed", "canceled"])("shows the failure toast, not the success one, when the job ended %s", async (status) => {
            await sendFirstLink({ ok: false, status });

            expect(toast).toHaveBeenCalledTimes(1);
            expect(toast).toHaveBeenCalledWith({
                variant: "destructive",
                description: "제공기록지 링크 발송에 실패했어요",
            });
            expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ description: "제공기록지 링크를 보냈어요" }));
        });

        it.each(["processing", "dispatching"])("shows a neutral in-progress toast while the job is %s", async (status) => {
            await sendFirstLink({ ok: false, status });

            expect(toast).toHaveBeenCalledTimes(1);
            expect(toast).toHaveBeenCalledWith({ description: "발송 처리 중이에요" });
        });

        it("shows a neutral deferred toast when the job went back to pending", async () => {
            await sendFirstLink({ ok: false, status: "pending" });

            expect(toast).toHaveBeenCalledTimes(1);
            expect(toast).toHaveBeenCalledWith({ description: "잠시 후 다시 발송돼요" });
        });

        it("shows the success toast only when the job was sent", async () => {
            await sendFirstLink({ ok: true, status: "sent" });

            expect(toast).toHaveBeenCalledTimes(1);
            expect(toast).toHaveBeenCalledWith({
                variant: "success",
                description: "제공기록지 링크를 보냈어요",
            });
        });
    });

    it("labels an in-flight link as sending without switching to the resend flow", async () => {
        const user = userEvent.setup();
        renderComponent({ assignments: [createAssignment(1, "sending")] });

        expect(screen.getByText("발송 중")).toBeInTheDocument();

        await user.click(screen.getByRole("button", { name: "제공기록지 링크 발송" }));

        expect(screen.queryByRole("dialog", { name: "제공기록지 메시지를 재전송하시겠습니까?" })).not.toBeInTheDocument();
    });

    it("disables the send button with a reason while a link is sending, so staff cannot double-send", async () => {
        const user = userEvent.setup();
        renderComponent({ assignments: [createAssignment(1, "sending")] });

        const sendButton = screen.getByRole("button", { name: "제공기록지 링크 발송" });
        expect(sendButton).toBeDisabled();
        expect(screen.getByText(/발송 처리 중이에요/)).toBeInTheDocument();

        await user.click(sendButton);
        expect(mockMutateAsync).not.toHaveBeenCalled();
    });

    it("keeps send-now available for a scheduled link", () => {
        renderComponent({ assignments: [createAssignment(1, "scheduled")] });

        expect(screen.getByRole("button", { name: "제공기록지 링크 발송" })).toBeEnabled();
        expect(screen.queryByText(/발송 처리 중이에요/)).not.toBeInTheDocument();
    });

    it("opens a submitted session detail from the session list", async () => {
        const user = userEvent.setup();
        renderComponent({
            assignments: [
                createAssignment(1, "sent", [
                    {
                        sessionIndex: 1,
                        serviceDate: TEST_START_DATE,
                        locked: true,
                        submittedAt: "2026-07-16T18:42:00+09:00",
                        updatedAt: "2026-07-16T18:42:00+09:00",
                        answers: {
                            perineum: ["열상"],
                            breast: ["이상없음"],
                            meals_meal: 3,
                            meals_snack: 1,
                        },
                        etcService: "피부 트러블 없음",
                        notes: "산모 회복 양호",
                        paymentConfirmed: true,
                        hasMomApproval: true,
                    },
                ]),
            ],
        });

        expect(screen.getByText(/1회차 ·/)).toHaveTextContent("1회차 · 2026.07.16");
        await user.click(screen.getByText(/1회차 ·/));
        expect(screen.getByText(/제공일 2026.07.16/)).toBeInTheDocument();

        expect(screen.getByText("1회차 제공기록")).toBeInTheDocument();
        const backButton = screen.getByRole("button", { name: "목록으로" });
        expect(backButton).toBeInTheDocument();
        expect(backButton.querySelector("span")).toHaveTextContent("‹");
        expect(screen.getByText("완료")).toBeInTheDocument();
        expect(screen.queryByText("✓ 완료")).not.toBeInTheDocument();
    });

    it("closes the session detail on Back and keeps the session list", async () => {
        const back = jest.mocked(useBackClosesLayer);
        back.mockClear();
        renderComponent({ assignments: [createAssignment(1, "sent")] });
        expect(back.mock.calls[0]).toEqual([false, expect.any(Function)]);

        back.mockClear();
        await userEvent.setup().click(screen.getByRole("button", { name: /1회차/ }));
        const sessionBack = back.mock.calls[0];
        expect(sessionBack).toEqual([true, expect.any(Function)]);
        expect(screen.getByText("1회차 제공기록")).toBeVisible();
        act(() => sessionBack[1]());
        expect(screen.queryByText("1회차 제공기록")).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: /1회차/ })).toBeVisible();
    });

    it.each([
        { rank: 2, babyCount: 2, babyName: " 이애기 ", heading: "둘째(이애기) 기록" },
        { rank: 2, babyCount: 2, babyName: null, heading: "둘째 아기 기록" },
        { rank: 1, babyCount: 1, babyName: "이아기", heading: "신생아 기록" },
    ])("renders the $heading section in session detail", ({ rank, babyCount, babyName, heading }) => {
        const record = createRecord("IN_PROGRESS");
        renderComponent({
            record: {
                ...record,
                header: {
                    momName: null, momBirth: null, babyName, babyBirth: null,
                    deliveryType: null, babyWeight: null, createdAt: TEST_START_DATE, updatedAt: TEST_START_DATE,
                },
            },
            cases: [{
                caseId: record.id, babyId: "baby-1", rank, babyCount, babyName,
                legacyName: null, retired: false, status: record.status,
                assignees: [], totalSessions: 1, submittedSessions: 1,
            }],
            assignments: [createAssignment(1, "sent", decemberSessions.slice(0, 1))],
        });

        fireEvent.click(screen.getByRole("button", { name: /제출완료/ }));

        expect(screen.getByText(heading, { exact: true })).toHaveAttribute(
            "data-component", `${TEST_COMPONENT}_sessions-card_row_detail_section-baby_title`,
        );
    });

    it("opens an empty detail for an unsubmitted session", async () => {
        const user = userEvent.setup();
        renderComponent({
            assignments: [
                createAssignment(1, "sent"),
            ],
        });

        expect(screen.getByRole("button", { name: /1회차/ })).toHaveTextContent("예정 2026.07.16");
        await user.click(screen.getByRole("button", { name: /1회차/ }));

        expect(screen.getByText("1회차 제공기록")).toBeInTheDocument();
        expect(screen.getByText("예정 2026.07.16")).toBeInTheDocument();
        expect(screen.getAllByText("-").length).toBeGreaterThan(0);
        expect(screen.getByRole("button", { name: "목록으로" })).toBeInTheDocument();
    });

    it("resets the mobile detail scroll before opening a session", async () => {
        const user = userEvent.setup();
        const animationFrame = jest.spyOn(window, "requestAnimationFrame")
            .mockImplementation((callback) => {
                callback(0);
                return 1;
            });

        const { container } = render(
            <div className="detail-body">
                <ClientServiceRecords
                    data-component={TEST_COMPONENT}
                    client={client}
                    activeTab="serviceRecords"
                    overview={{ assignments: [createAssignment(1, "sent")] }}
                    isLoading={false}
                    isError={false}
                />
            </div>,
        );
        const scrollContainer = container.querySelector(".detail-body") as HTMLDivElement;
        scrollContainer.scrollTop = 480;

        await user.click(screen.getByRole("button", { name: /1회차/ }));

        expect(scrollContainer.scrollTop).toBe(0);
        expect(screen.getByText("1회차 제공기록")).toBeInTheDocument();
        animationFrame.mockRestore();
    });

    it("shows expected dates from the assignment start when no sessions are written", () => {
        const assignment = { ...createAssignment(1, "none"), totalSessions: 3 };
        renderComponent({ assignments: [assignment] });
        expect(screen.getAllByText(/^예정 /).map((node) => node.textContent)).toEqual([
            "예정 2026.07.16", "예정 2026.07.20", "예정 2026.07.21",
        ]);
    });

    it("shows projected dates in unwritten rows and session detail", async () => {
        const user = userEvent.setup();
        renderComponent({
            assignments: [createDecemberAssignment(1)],
            scheduleProjection: createDecemberProjection(),
        }, { client: { ...client, allowHolidayService: true } });

        expect(screen.getByRole("button", { name: /10회차/ })).toHaveTextContent("예정 2026.12.24");
        expect(screen.getByRole("button", { name: /11회차/ })).toHaveTextContent("예정 2026.12.28");
        expect(screen.getByRole("button", { name: /12회차/ })).toHaveTextContent("예정 2026.12.29");
        expect(screen.getByRole("button", { name: /10회차/ })).toHaveTextContent("미작성");
        expect(screen.getByRole("button", { name: /9회차/ })).toHaveTextContent("9회차 · 2026.12.23");

        await user.click(screen.getByRole("button", { name: /10회차/ }));

        expect(screen.getByText("10회차 제공기록")).toBeInTheDocument();
        expect(screen.getByText("예정 2026.12.24")).toBeInTheDocument();
        expect(screen.getByText("미작성")).toBeInTheDocument();
        expect(useBusinessDayCalendar).not.toHaveBeenCalled();
    });

    it("shows undetermined dates for a blocked projection", async () => {
        const user = userEvent.setup();
        renderComponent({
            assignments: [createDecemberAssignment(1)],
            scheduleProjection: {
                entries: [],
                blockingReasons: [{ code: "SERVICE_RECORD_SOURCE_UNAVAILABLE", message: "일정을 확인할 수 없습니다." }],
            },
        });

        for (const sessionIndex of [10, 11, 12]) {
            expect(screen.getByRole("button", { name: new RegExp(`${sessionIndex}회차`) })).toHaveTextContent("날짜 미정");
        }
        await user.click(screen.getByRole("button", { name: /10회차/ }));
        expect(screen.getByText("날짜 미정")).toBeInTheDocument();
        expect(useBusinessDayCalendar).not.toHaveBeenCalled();
    });

    it("keeps projected dates on the matching caregiver schedule after replacement", () => {
        const replaced = { ...createDecemberAssignment(1, decemberSessions.slice(0, 6)), replaced: true, endDate: "2026-12-18" };
        const active = { ...createDecemberAssignment(2, decemberSessions.slice(6)), startDate: "2026-12-21" };
        renderComponent({ assignments: [replaced, active], scheduleProjection: createDecemberProjection(true) });

        const replacedCard = screen.getByText(/^제공1 ·/).closest<HTMLElement>('[data-slot="client-service-records-assignment"]');
        const activeCard = screen.getByText(/^제공2 ·/).closest<HTMLElement>('[data-slot="client-service-records-assignment"]');
        if (!replacedCard || !activeCard) throw new Error("Expected both caregiver assignments");

        for (const [sessionIndex, date] of [[10, "2026.12.24"], [11, "2026.12.28"], [12, "2026.12.29"]]) {
            const name = new RegExp(`${sessionIndex}회차`);
            expect(within(replacedCard).getByRole("button", { name })).toHaveTextContent("날짜 미정");
            expect(within(activeCard).getByRole("button", { name })).toHaveTextContent(`예정 ${date}`);
        }
    });

    it.each([
        { days: "weekdays only", flags: {}, dates: ["2026.12.24", "2026.12.28", "2026.12.29"] },
        { days: "Saturdays", flags: { allowSaturdayService: true }, dates: ["2026.12.24", "2026.12.26", "2026.12.28"] },
        { days: "Sundays", flags: { allowSundayService: true }, dates: ["2026.12.24", "2026.12.27", "2026.12.28"] },
        { days: "holidays", flags: { allowHolidayService: true }, dates: ["2026.12.24", "2026.12.25", "2026.12.28"] },
    ])("calculates dates with $days when the projection is absent", ({ flags, dates }) => {
        renderComponent({ assignments: [createDecemberAssignment(1)] }, { client: { ...client, ...flags } });

        dates.forEach((date, index) => {
            expect(screen.getByRole("button", { name: new RegExp(`${index + 10}회차`) })).toHaveTextContent(`예정 ${date}`);
        });
    });

    it("skips branch holidays when the projection is absent", () => {
        const calendar = createKrBusinessDayCalendar([...KR_BUILTIN_HOLIDAYS, "2026-12-24"], {
            supportedYears: [2026],
        });
        jest.mocked(useBusinessDayCalendar).mockReturnValueOnce({
            calendar,
            ready: true,
            error: null,
            retry: jest.fn(),
            refreshForSave: async () => ({ ok: true, calendar, changed: false }),
            version: calendar.version,
        });

        renderComponent({ assignments: [createDecemberAssignment(1)] });

        expect(screen.getByRole("button", { name: /10회차/ })).toHaveTextContent("예정 2026.12.28");
    });

    it("shows an undetermined date when the fallback crosses into an unsupported year", () => {
        const assignment = {
            ...createAssignment(1, "sent"),
            startDate: "2027-12-31",
            endDate: "2028-01-03",
            totalSessions: 2,
        };

        renderComponent({ assignments: [assignment] });

        expect(screen.getByRole("button", { name: /2회차/ })).toHaveTextContent("날짜 미정");
    });
});

describe("ClientServiceRecords: loading, failed and empty are different states", () => {
    const ERROR_TITLE = "제공기록지 정보를 불러오지 못했습니다";
    const EMPTY_TEXT = "제공기록지 배정 정보가 없습니다.";

    beforeEach(() => {
        jest.clearAllMocks();
        mockResendModalRenders.length = 0;
        mockMutateAsync.mockResolvedValue(undefined);
        mockUseGetAuthUser.mockReturnValue({
            data: { role: "user", branchRole: "manager" },
            isPending: false,
            isLoading: false,
            isFetching: false,
            isError: false,
        });
    });

    function renderState(props: {
        overview?: ServiceRecordOverview;
        isLoading?: boolean;
        isError?: boolean;
        isRefreshing?: boolean;
        onRefresh?: () => void;
    }) {
        return render(
            <ClientServiceRecords
                data-component={TEST_COMPONENT}
                client={client}
                activeTab="serviceRecords"
                overview={props.overview}
                isLoading={props.isLoading ?? false}
                isError={props.isError ?? false}
                isRefreshing={props.isRefreshing}
                onRefresh={props.onRefresh}
            />,
        );
    }

    it("shows the skeleton while loading, and neither the error panel nor the empty state", () => {
        renderState({ isLoading: true });

        expect(document.querySelector(`[data-component="${TEST_COMPONENT}_skeleton"]`)).not.toBeNull();
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        expect(screen.queryByText(ERROR_TITLE)).not.toBeInTheDocument();
        expect(screen.queryByText(EMPTY_TEXT)).not.toBeInTheDocument();
    });

    it("shows the error panel with a retry button when the load failed with no data, and retry calls onRefresh", async () => {
        const onRefresh = jest.fn();
        renderState({ isError: true, onRefresh });

        const alert = screen.getByRole("alert");
        expect(alert).toHaveTextContent(ERROR_TITLE);
        expect(alert).toHaveAttribute("data-component", `${TEST_COMPONENT}_error`);
        // The error must not wear the empty state's class or text.
        expect(alert).not.toHaveClass("detail-empty-state");
        expect(screen.queryByText(EMPTY_TEXT)).not.toBeInTheDocument();

        await userEvent.click(screen.getByRole("button", { name: "다시 시도" }));
        expect(onRefresh).toHaveBeenCalledTimes(1);
    });

    it("disables the retry button while a refresh is in flight", () => {
        renderState({ isError: true, isRefreshing: true, onRefresh: jest.fn() });

        expect(screen.getByRole("button", { name: "다시 시도 중" })).toBeDisabled();
    });

    it("keeps the cached data visible and shows a notice with retry when a refetch failed", async () => {
        const onRefresh = jest.fn();
        renderState({ overview: { assignments: [createAssignment(1, "sent")] }, isError: true, onRefresh });

        expect(screen.getByText("발송됨")).toBeInTheDocument();
        const alert = screen.getByRole("alert");
        expect(alert).toHaveTextContent("최신 정보를 불러오지 못했습니다");
        expect(alert).toHaveAttribute("data-size", "inline");
        // The notice sits above the cached rows.
        expect(
            alert.compareDocumentPosition(screen.getByText("발송됨")) & Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
        expect(screen.queryByText(ERROR_TITLE)).not.toBeInTheDocument();

        await userEvent.click(screen.getByRole("button", { name: "다시 시도" }));
        expect(onRefresh).toHaveBeenCalledTimes(1);
    });

    it("shows the notice, not only the empty text, when a refetch failed over a cached empty result", () => {
        renderState({ overview: { assignments: [] }, isError: true, onRefresh: jest.fn() });

        expect(screen.getByRole("alert")).toHaveTextContent("최신 정보를 불러오지 못했습니다");
        expect(screen.getByRole("button", { name: "다시 시도" })).toBeInTheDocument();
    });

    it("shows the existing empty state, and no retry button, for a successful empty result", () => {
        renderState({ overview: { assignments: [] } });

        expect(screen.getByText(EMPTY_TEXT)).toBeInTheDocument();
        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "다시 시도" })).not.toBeInTheDocument();
    });
});


describe("ClientServiceRecords period mismatch", () => {
    const title = "서비스 기간 밖에 기록된 회차가 있어요";
    const session = (sessionIndex: number, serviceDate: string, keptAt: string | null = null) => ({
        sessionIndex, serviceDate, locked: true, submittedAt: null, updatedAt: TEST_LAST_SENT_AT,
        answers: {}, etcService: null, notes: null, paymentConfirmed: false, hasMomApproval: false,
        periodMismatchKeptAt: keptAt,
    });
    const overview = (sessions: ReturnType<typeof session>[]): ServiceRecordOverview => ({
        record: { ...createRecord("IN_PROGRESS"), startDate: "2026-11-02", endDate: "2026-11-17", totalSessions: 10 },
        assignments: [createAssignment(1, "sent", sessions)],
    });
    beforeEach(() => {
        jest.clearAllMocks();
        mockPeriodPending = false;
        mockKeep.mockResolvedValue({ keptSessionIndexes: [1] });
        mockFit.mockResolvedValue({ startDate: "2026-10-30", endDate: "2026-11-17" });
        mockUseGetAuthUser.mockReturnValue({ data: { role: "user", branchRole: "manager" }, isPending: false, isLoading: false, isFetching: false, isError: false });
    });

    it("shows the exact early copy once inside the first sessions card and badges the row", () => {
        const data = overview([session(1, "2026-10-30T23:00:00+09:00")]);
        data.assignments.push(createAssignment(2, "sent", data.assignments[0].sessions));
        renderComponent(data);
        expect(screen.getAllByText(title)).toHaveLength(1);
        expect(screen.getByText("1회차 서비스 제공일(2026.10.30)이 고객의 서비스 기간(2026.11.02 ~ 2026.11.17)보다 앞이에요. 고객 정보의 서비스 시작일을 2026.10.30으로 바꿀까요?")).toBeInTheDocument();
        expect(screen.getAllByText("기간 밖")).toHaveLength(2);
        const alert = screen.getByRole("alert");
        const card = document.querySelector(`[data-component="${TEST_COMPONENT}_sessions-card"]`)!;
        expect(card).toContainElement(alert);
        expect(card.firstElementChild?.nextElementSibling).toBe(alert);
        expect(alert).toHaveAttribute("data-component", `${TEST_COMPONENT}_sessions-card_out-of-period-alert`);
        expect(screen.getByRole("button", { name: "유지" })).toHaveClass("btn", "btn-secondary");
        expect(screen.getByRole("button", { name: "변경" })).toHaveClass("btn", "btn-primary");
    });

    it("does not badge empty or in-period rows in another assignment", () => {
        const data = overview([session(1, "2026-10-30")]);
        data.assignments.push(createAssignment(2, "sent", []));
        data.assignments.push(createAssignment(3, "sent", [session(1, "2026-11-02")]));
        // The newest assignment owns the authoritative case session at this index.
        data.assignments[0].startDate = "2026-12-01";
        renderComponent(data);
        expect(screen.getAllByText("기간 밖")).toHaveLength(1);
    });

    it.each(["2026-10-26", "2026-11-24"])("includes the seven-day boundary %s", (date) => {
        renderComponent(overview([session(1, date)]));
        expect(screen.getByText(title)).toBeInTheDocument();
        expect(screen.getByText("기간 밖")).toBeInTheDocument();
    });

    it("does not flag a session 8 days outside the period in the client records view", () => {
        renderComponent(overview([session(1, "2026-11-25")]));
        expect(screen.queryByText(title)).not.toBeInTheDocument();
        expect(screen.queryByText("기간 밖")).not.toBeInTheDocument();
    });

    it("asks about the latest late date and lists sessions in index order", () => {
        renderComponent(overview([session(2, "2026-11-19"), session(1, "2026-11-18")]));
        expect(screen.getByText(/1회차 서비스 제공일\(2026.11.18\)이 고객의 서비스 기간\(2026.11.02 ~ 2026.11.17\)보다 뒤예요\./)).toBeInTheDocument();
        expect(screen.getByText(/고객 정보의 서비스 종료일을 2026.11.19로 바꿀까요\?/)).toBeInTheDocument();
        const description = screen.getByText(/1회차 서비스 제공일/);
        expect(description.textContent!.indexOf("1회차")).toBeLessThan(description.textContent!.indexOf("2회차"));
    });

    it("asks for both boundaries using only unkept sessions", () => {
        renderComponent(overview([session(1, "2026-10-30"), session(2, "2026-11-19"), session(3, "2026-10-29", "kept")]));
        expect(screen.getByText(/고객 정보의 서비스 시작일을 2026.10.30으로, 종료일을 2026.11.19로 바꿀까요\?/)).toBeInTheDocument();
        expect(screen.queryByText(/3회차 서비스 제공일/)).not.toBeInTheDocument();
    });

    it("proposes the later planned end without changing the submitted session line", () => {
        const data = overview([session(1, "2026-12-08")]);
        data.record = { ...data.record!, startDate: "2026-12-01", endDate: "2026-12-07", plannedEndDate: "2026-12-16" };
        renderComponent(data);
        expect(screen.getByText("1회차 서비스 제공일(2026.12.08)이 고객의 서비스 기간(2026.12.01 ~ 2026.12.07)보다 뒤예요. 고객 정보의 서비스 종료일을 2026.12.16으로 바꿀까요?")).toBeInTheDocument();
    });

    it("does not show the notice for a planned end with only in-period or kept sessions", () => {
        const data = overview([session(1, "2026-11-10"), session(2, "2026-11-19", "2026-11-20T00:00:00Z")]);
        data.record = { ...data.record!, plannedEndDate: "2026-11-26" };
        renderComponent(data);
        expect(screen.queryByText(title)).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "유지" })).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "변경" })).not.toBeInTheDocument();
    });

    it.each(["FINALIZATION_FAILED", "DOCUMENTS_CREATED", "COMPLETED"])(
        "shows mismatch actions for a finalized %s case",
        (status) => {
            const data = overview([session(1, "2026-10-30")]);
            data.record = { ...createRecord(status), startDate: "2026-11-02", endDate: "2026-11-17", totalSessions: 10 };
            renderComponent(data);

            expect(screen.getByText(title)).toBeInTheDocument();
            expect(screen.getByRole("button", { name: "유지" })).toBeInTheDocument();
            expect(screen.getByRole("button", { name: "변경" })).toBeInTheDocument();
        },
    );

    it.each(["FINALIZING"])(
        "hides mismatch actions for %s while keeping the out-of-period mark",
        (status) => {
            const data = overview([session(1, "2026-10-30")]);
            data.record = { ...createRecord(status), startDate: "2026-11-02", endDate: "2026-11-17", totalSessions: 10 };
            renderComponent(data);

            expect(screen.queryByText(title)).not.toBeInTheDocument();
            expect(screen.queryByText(/1회차 서비스 제공일/)).not.toBeInTheDocument();
            expect(screen.queryByText(/고객 정보의 서비스 시작일을/)).not.toBeInTheDocument();
            expect(screen.queryByRole("button", { name: "유지" })).not.toBeInTheDocument();
            expect(screen.queryByRole("button", { name: "변경" })).not.toBeInTheDocument();
            expect(screen.getByText("기간 밖")).toBeInTheDocument();
        },
    );

    it("keeps the badge without alert or actions for a kept session", () => {
        renderComponent(overview([session(1, "2026-10-30", "2026-11-01T00:00:00Z")]));
        expect(screen.getByText("기간 밖")).toBeInTheDocument();
        expect(screen.queryByText(title)).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "유지" })).not.toBeInTheDocument();
    });

    it.each(["2026-11-02", "2026-11-10", "2026-11-17", "2026-10-25", "2026-11-25", "2026-12-31"])("has no alert or badge for %s", (date) => {
        renderComponent(overview([session(1, date)]));
        expect(screen.queryByText(title)).not.toBeInTheDocument();
        expect(screen.queryByText("기간 밖")).not.toBeInTheDocument();
    });

    it("excludes drafts and indexes beyond the required session count", () => {
        renderComponent(overview([{ ...session(1, "2026-10-30"), locked: false }, session(11, "2026-10-30")]));
        expect(screen.queryByText(title)).not.toBeInTheDocument();
        expect(screen.queryByText("기간 밖")).not.toBeInTheDocument();
    });

    it.each(["no case", "no start", "no end"])("has no mismatch UI with %s", (state) => {
        const data = overview([session(1, "2026-10-30")]);
        if (state === "no case") data.record = null;
        else if (state === "no start") data.record!.startDate = null;
        else data.record!.endDate = null;
        renderComponent(data);
        expect(screen.queryByText(title)).not.toBeInTheDocument();
        expect(screen.queryByText("기간 밖")).not.toBeInTheDocument();
    });

    it("keeps only the unkept indexes once and clears the alert after refreshed data", async () => {
        const data = overview([session(1, "2026-10-30"), session(2, "2026-11-19", "kept")]);
        data.assignments.push(createAssignment(2, "sent", data.assignments[0].sessions));
        const view = renderComponent(data);
        await userEvent.click(screen.getByRole("button", { name: "유지" }));
        expect(mockKeep).toHaveBeenCalledWith({ clientId: 100, sessionIndexes: [1] });
        view.rerender(<ClientServiceRecords data-component={TEST_COMPONENT} client={client} activeTab="serviceRecords" overview={overview([session(1, "2026-10-30", "kept"), session(2, "2026-11-19", "kept")])} isLoading={false} isError={false} />);
        expect(screen.queryByText(title)).not.toBeInTheDocument();
        expect(screen.getAllByText("기간 밖")).toHaveLength(2);
    });

    it.each([
        [{ startDate: "2026-10-30", endDate: "2026-11-17" }, "서비스 시작일을 2026.10.30으로 바꿨어요"],
        [{ startDate: "2026-11-02", endDate: "2026-11-19" }, "서비스 종료일을 2026.11.19로 바꿨어요"],
        [{ startDate: "2026-10-30", endDate: "2026-11-19" }, "서비스 시작일과 종료일을 바꿨어요"],
    ])("fits and derives the toast from the response %j", async (result, description) => {
        mockFit.mockResolvedValue(result);
        const onPeriodFitted = jest.fn().mockResolvedValue(undefined);
        renderComponent(overview([session(1, "2026-10-30")]), { onPeriodFitted });
        await userEvent.click(screen.getByRole("button", { name: "변경" }));
        expect(mockFit).toHaveBeenCalledWith({ clientId: 100 });
        expect(onPeriodFitted).toHaveBeenCalledTimes(1);
        expect(toast).toHaveBeenCalledWith({ variant: "success", description });
    });

    it("removes badges and alert after the fitted overview arrives", async () => {
        const data = overview([session(1, "2026-10-30")]);
        const view = renderComponent(data);
        await userEvent.click(screen.getByRole("button", { name: "변경" }));
        view.rerender(<ClientServiceRecords data-component={TEST_COMPONENT} client={client} activeTab="serviceRecords" overview={{ ...data, record: { ...data.record!, startDate: "2026-10-30" } }} isLoading={false} isError={false} />);
        expect(screen.queryByText(title)).not.toBeInTheDocument();
        expect(screen.queryByText("기간 밖")).not.toBeInTheDocument();
    });

    it.each(["유지", "변경"])("disables both actions until the %s request finishes", async (action) => {
        let resolve!: (value: unknown) => void;
        const pending = new Promise((done) => { resolve = done; });
        (action === "유지" ? mockKeep : mockFit).mockReturnValue(pending);
        renderComponent(overview([session(1, "2026-10-30")]));
        await userEvent.click(screen.getByRole("button", { name: action }));
        expect(screen.getByRole("button", { name: "유지" })).toBeDisabled();
        expect(screen.getByRole("button", { name: "변경" })).toBeDisabled();
        await act(async () => resolve({ startDate: "2026-10-30", endDate: "2026-11-17" }));
        expect(screen.getByRole("button", { name: "유지" })).toBeEnabled();
    });

    it("disables both actions when a mutation hook reports pending", () => {
        mockPeriodPending = true;
        renderComponent(overview([session(1, "2026-10-30")]));
        expect(screen.getByRole("button", { name: "유지" })).toBeDisabled();
        expect(screen.getByRole("button", { name: "변경" })).toBeDisabled();
    });

    it.each(["유지", "변경"])("keeps the alert and shows a safe mutation error on %s failure", async (action) => {
        (action === "유지" ? mockKeep : mockFit).mockRejectedValue(new Error("internal detail"));
        const onPeriodFitted = jest.fn().mockResolvedValue(undefined);
        renderComponent(overview([session(1, "2026-10-30")]), { onPeriodFitted });
        await userEvent.click(screen.getByRole("button", { name: action }));
        expect(screen.getByText(title)).toBeInTheDocument();
        expect(toast).toHaveBeenCalledWith({ variant: "destructive", description: "서비스 기간을 처리하지 못했어요" });
        expect(onPeriodFitted).not.toHaveBeenCalled();
    });

    it("follows the existing manager restriction for actions", () => {
        mockUseGetAuthUser.mockReturnValue({ data: { role: "user", branchRole: "member" }, isPending: false, isLoading: false, isFetching: false, isError: false });
        renderComponent(overview([session(1, "2026-10-30")]));
        expect(screen.getByText(title)).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "유지" })).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "변경" })).not.toBeInTheDocument();
    });
});
