import { cloneElement, useState } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { createProblemDetails } from "@babyjamjam/shared";

import { ClientServiceRecordsTab } from "../ClientServiceRecordsTab";
import { ServiceRecordMissingStatMini } from "../ServiceRecordMissingStatMini";
import { STATUS_SURFACE } from "@/components/app/ui/status-surface";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import { createKrBusinessDayCalendar, KR_BUILTIN_HOLIDAYS } from "@/lib/date/business-days";
import type {
    ServiceRecordAssignment,
    ServiceRecordCase,
    ServiceRecordOverview,
    ServiceRecordPlannedSession,
    ServiceRecordSession,
} from "@/features/service-records/types";

const mutateAsync = jest.fn();
const toast = jest.fn();
const mockKeepPeriod = jest.fn();
const mockFitPeriod = jest.fn();
const mockUseServiceRecordMissingClients = jest.fn();
let mockPeriodPending = false;
const mockUseGetAuthUser = jest.fn();
const TEST_COMPONENT = "desktop_clients-detail_panel_service-records";

jest.mock("@/features/service-records/hooks/use-service-records", () => ({
    useKeepPeriodMismatch: () => ({ isPending: mockPeriodPending, mutateAsync: mockKeepPeriod }),
    useFitPeriodMismatch: () => ({ isPending: mockPeriodPending, mutateAsync: mockFitPeriod }),
    useSendServiceRecordLink: () => ({
        isPending: false,
        mutateAsync,
    }),
}));

jest.mock("@/features/clients/hooks/use-clients", () => ({
    useServiceRecordMissingClients: () => mockUseServiceRecordMissingClients(),
}));

// Records every render's modal props so a test can call a handler captured from an
// older render, the way a click handler that outlived a refresh would.
const mockResendModalRenders: Array<{ onApprove: () => void }> = [];
jest.mock("@/components/app/ui/TwoButtonModal", () => {
    const actual = jest.requireActual("@/components/app/ui/TwoButtonModal");
    const React = jest.requireActual("react");
    return {
        ...actual,
        TwoButtonModal: (props: { onApprove: () => void }) => {
            mockResendModalRenders.push(props);
            return React.createElement(actual.TwoButtonModal, props);
        },
    };
});

jest.mock("@/hooks/use-toast", () => ({
    useToast: () => ({ toast }),
}));

jest.mock("@/hooks/useBusinessDayCalendar");

jest.mock("@/hooks/useGetAuthUser", () => ({
    useGetAuthUser: () => mockUseGetAuthUser(),
}));

function createAssignment(
    scheduleId: number,
    status: ServiceRecordAssignment["link"]["status"],
): ServiceRecordAssignment {
    return {
        scheduleId,
        startDate: "2026-07-01T00:00:00.000Z",
        endDate: "2026-07-05T00:00:00.000Z",
        replaced: false,
        employee: {
            id: scheduleId,
            name: `제공${scheduleId}`,
            phone: "821012345678",
        },
        link: {
            status,
            scheduledFor: status === "scheduled" ? "2026-07-01T15:00:00+09:00" : null,
            sentCount: status === "sent" ? 1 : 0,
            lastSentAt: status === "sent" ? "2026-07-01T15:02:00+09:00" : null,
            token: {
                issuedAt: "2026-07-01T14:00:00+09:00",
                verifiedAt: status === "sent" ? "2026-07-01T15:10:00+09:00" : null,
                expiresAt: "2026-07-05T20:00:00+09:00",
                state: "active",
            },
        },
        header: null,
        totalSessions: 1,
        sessions: [],
        signatureDoc: null,
    };
}

function createSession(sessionIndex: number): ServiceRecordSession {
    const serviceDate = sessionIndex === 1 ? "2026-07-01" : "2026-07-02";
    return {
        sessionIndex,
        serviceDate: `${serviceDate}T00:00:00.000Z`,
        locked: false,
        submittedAt: null,
        updatedAt: `${serviceDate}T10:00:00.000Z`,
        answers: {},
        etcService: null,
        notes: null,
        paymentConfirmed: false,
        hasMomApproval: false,
    };
}

function createCaseRecord(id: string, sessions: ServiceRecordSession[] = []): ServiceRecordCase {
    return {
        id, status: "IN_PROGRESS", startDate: "2026-08-10", endDate: "2026-08-20",
        totalSessions: 6, completedAt: null, finalizationDueAt: null, finalizedAt: null,
        documentsCompletedAt: null, lastError: null, header: null, sessions, signatureDocs: [],
    };
}

function createPlannedSession(
    sessionIndex: number,
    serviceDate: string,
    originalDate = serviceDate,
    scheduleId = 1,
): ServiceRecordPlannedSession {
    return {
        sessionIndex,
        serviceDate,
        originalDate,
        assignmentId: `assignment-${scheduleId}`,
        scheduleId,
        employeeId: scheduleId,
        provenanceVersion: "case-1",
    };
}

function createSourceUnavailableOverview(
    blockerCode = "SERVICE_RECORD_SOURCE_UNAVAILABLE",
): ServiceRecordOverview {
    return {
        record: null,
        assignments: [],
        scheduleProjection: {
            entries: [],
            blockingReasons: [{
                code: blockerCode,
                message: "서비스 예정 회차 근거를 확인할 수 없습니다.",
            }],
        },
    };
}

describe("ClientServiceRecordsTab", () => {
    beforeEach(() => {
        mutateAsync.mockReset();
        toast.mockReset();
        mockKeepPeriod.mockReset();
        mockFitPeriod.mockReset();
        mockPeriodPending = false;
        mockResendModalRenders.length = 0;
        mockUseGetAuthUser.mockReturnValue({
            data: { role: "user", branchRole: "manager" },
            isPending: false,
            isLoading: false,
            isFetching: false,
            isError: false,
        });
    });

    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    it("uses the selected record's saved name in both the picker and basic information", () => {
        const cases = ["이아기", "이전이름"].map((babyName, index) => ({
            caseId: `case-${index + 1}`, babyId: `baby-${index + 1}`, rank: index + 1, babyCount: 2,
            babyName, legacyName: null, retired: false, status: "IN_PROGRESS",
            assignees: [], totalSessions: 6, submittedSessions: 0,
        }));
        const header = {
            momName: null, momBirth: null, babyName: " 이애기 ", babyBirth: null,
            deliveryType: null, babyWeight: "3.2", createdAt: "2026-08-10", updatedAt: "2026-08-10",
        };
        const props = {
            "data-component": TEST_COMPONENT, clientId: 42, selectedCaseId: "case-2", isLoading: false, isError: false,
            householdOverview: { cases, assignments: [] }, onSelectCase: jest.fn(),
        };
        const overview = { cases, assignments: [], record: { ...createCaseRecord("case-2"), header } };
        const { rerender } = render(<ClientServiceRecordsTab {...props} isLoading />);
        expect(screen.getByText("둘째(이전이름) 성명")).toBeVisible();
        expect(screen.queryByText("첫째(이아기) 성명")).not.toBeInTheDocument();

        rerender(<ClientServiceRecordsTab {...props} overview={overview} />);
        expect(screen.getByRole("button", { name: /둘째\(이애기\)/, pressed: true })).toBeVisible();
        expect(screen.getByText("둘째(이애기) 성명")).toBeVisible();
        expect(screen.getByText("둘째(이애기) 출생일자")).toBeVisible();
        expect(screen.getByText("둘째(이애기) 몸무게")).toBeVisible();
        expect(screen.queryByText("첫째(이아기) 성명")).not.toBeInTheDocument();

        rerender(<ClientServiceRecordsTab {...props} overview={{
            ...overview, record: { ...overview.record, header: { ...header, babyName: null } },
        }} />);
        expect(screen.getByRole("button", { name: /^둘째 ·/, pressed: true })).toBeVisible();
        expect(screen.getByText("둘째 아기 성명")).toBeVisible();
        expect(screen.queryByText(/이전이름/)).not.toBeInTheDocument();

        rerender(<ClientServiceRecordsTab {...props} overview={{
            ...overview, record: { ...overview.record, id: "case-1", header: { ...header, babyName: "이아기" } },
        }} />);
        expect(screen.queryByText("첫째(이아기) 성명")).not.toBeInTheDocument();
        expect(screen.queryByText("이아기", { exact: true })).not.toBeInTheDocument();
    });

    it.each([
        { rank: 2, babyCount: 2, babyName: " 이애기 ", title: "둘째(이애기) 기록" },
        { rank: 2, babyCount: 2, babyName: null, title: "둘째 아기 기록" },
        { rank: 1, babyCount: 1, babyName: "이애기", title: "신생아 기록" },
    ])("renders $title in both recorded and unwritten session details", ({ rank, babyCount, babyName, title }) => {
        const record = {
            ...createCaseRecord("case-2", [createSession(1)]),
            startDate: "2026-07-01", endDate: "2026-07-02", totalSessions: 2,
            header: {
                momName: null, momBirth: null, babyName, babyBirth: null,
                deliveryType: null, babyWeight: null, createdAt: "2026-07-01", updatedAt: "2026-07-01",
            },
        };
        const cases = [{
            caseId: record.id, babyId: "baby-2", rank, babyCount,
            babyName, legacyName: null, retired: false, status: "IN_PROGRESS",
            assignees: [], totalSessions: 2, submittedSessions: 0,
        }];
        render(<ClientServiceRecordsTab data-component={TEST_COMPONENT} clientId={42}
            selectedCaseId={record.id} overview={{ cases, assignments: [], record }} isLoading={false} isError={false} />);

        expect(screen.getByText(title)).toBeVisible();
        fireEvent.click(screen.getByRole("button", { name: /2회차/ }));
        const sectionTitles = screen.getAllByText(title);
        expect(sectionTitles).toHaveLength(2);
        sectionTitles.forEach((sectionTitle) => expect(sectionTitle).toBeVisible());
    });

    describe("sibling case actions", () => {
        const clientId = 100;
        const secondCaseId = "case-second";
        const assignment = createAssignment(1, "none");
        const cases: NonNullable<ServiceRecordOverview["cases"]> = [
            { caseId: "case-first", babyId: "baby-first", rank: 1 },
            { caseId: secondCaseId, babyId: "baby-second", rank: 2 },
        ].map((item, index) => ({
            ...item,
            babyCount: 2,
            legacyName: null,
            retired: false,
            status: "IN_PROGRESS",
            assignees: [assignment.employee],
            linkAssignments: [{
                scheduleId: assignment.scheduleId, employeeId: assignment.employee.id, assignmentVersion: index + 6,
            }],
            totalSessions: 6,
            submittedSessions: 0,
        }));

        function CasesTab({ sessions }: { sessions?: ServiceRecordSession[] }) {
            const [selection, setSelection] = useState<{ clientId: number; caseId?: string }>({ clientId });
            const selectedCase = cases.find(({ caseId }) => caseId === selection.caseId);

            return <>
                <ServiceRecordMissingStatMini name="desktop_clients_page" onSelectClient={(id, caseId) => {
                    setSelection({ clientId: id, caseId });
                    return true;
                }} />
                <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                    clientId={selection.clientId} isLoading={false} isError={false}
                    overview={{
                        cases,
                        legacyLinkAssignment: null,
                        record: selectedCase ? createCaseRecord(selectedCase.caseId, sessions) : null,
                        assignments: selectedCase ? [assignment] : [],
                    }}
                    selectedCaseId={selection.caseId}
                    onSelectCase={(caseId) => setSelection({ clientId, caseId })}
                />
            </>;
        }

        const secondCaseButton = () => screen.getByRole("button", { name: /^둘째 ·/ });

        beforeEach(() => {
            mockUseServiceRecordMissingClients.mockReturnValue({
                data: {
                    count: 1,
                    items: cases.map(({ caseId, rank, babyCount }) => ({
                        clientId, caseId, rank, babyCount,
                        clientName: "테스트 고객",
                        primaryEmployeeName: assignment.employee.name,
                        unwrittenThroughSessionIndex: 2,
                    })),
                },
            });
        });

        afterEach(() => {
            mockUseServiceRecordMissingClients.mockReset();
        });

        it.each([
            { source: "case picker", select: () => fireEvent.click(secondCaseButton()) },
            { source: "missing-record list", select: () => {
                fireEvent.click(screen.getByRole("button", { name: "제공기록지 미작성 고객 보기" }));
                const dialog = screen.getByRole("dialog", { name: "제공기록지 미작성" });
                fireEvent.click(within(dialog).getByRole("button", { name: "테스트 고객 · 둘째 제공기록지 보기" }));
            } },
        ])("sends one combined link for both babies after selection from the $source", async ({ select }) => {
            mutateAsync.mockResolvedValue({ ok: true, status: "sent" });
            render(<CasesTab />);
            fireEvent.click(screen.getByRole("button", { name: /^첫째 ·/ }));

            select();
            expect(secondCaseButton()).toHaveAttribute("aria-pressed", "true");
            await act(async () => {
                fireEvent.click(screen.getByRole("button", { name: "링크 수동 전송" }));
            });

            expect(mutateAsync.mock.calls).toEqual([[
                {
                    clientId, scheduleId: assignment.scheduleId,
                    target: { employeeId: assignment.employee.id, members: [{ caseId: cases[0].caseId, assignmentVersion: 6 }, { caseId: secondCaseId, assignmentVersion: 7 }] },
                },
            ]]);
        });

        describe("combined resend confirmation", () => {
            const sentAssignment = createAssignment(assignment.scheduleId, "sent");
            const firstCaseId = cases[0].caseId;
            const resendLabel = "메시지 재전송";

            function resendTab(caseId: string, assignmentVersion: number, currentAssignment = sentAssignment) {
                return <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                    clientId={clientId} isLoading={false} isError={false}
                    selectedCaseId={caseId}
                    overview={{
                        assignments: [currentAssignment],
                        cases: cases.map((item) => ({
                            ...item,
                            linkAssignments: [{
                                scheduleId: assignment.scheduleId, employeeId: assignment.employee.id, assignmentVersion,
                            }],
                        })),
                        legacyLinkAssignment: null,
                        record: createCaseRecord(caseId),
                    }}
                />;
            }

            function approveResendButton() {
                const dialog = screen.getByRole("dialog", { name: "제공기록지 메시지를 재전송하시겠습니까?" });
                return within(dialog).getByRole("button", { name: resendLabel });
            }

            beforeEach(() => {
                mutateAsync.mockResolvedValue({ ok: true, status: "sent" });
            });

            it.each([
                { changed: "assignment version", caseId: secondCaseId, assignmentVersion: 9 },
                { changed: "selected case", caseId: firstCaseId, assignmentVersion: 7 },
            ])("blocks approval when the $changed changes after opening", ({ caseId, assignmentVersion }) => {
                const { rerender } = render(resendTab(secondCaseId, 7));
                fireEvent.click(screen.getByRole("button", { name: resendLabel }));
                expect(approveResendButton()).toBeEnabled();

                rerender(resendTab(caseId, assignmentVersion));

                const approve = approveResendButton();
                expect(approve).toBeDisabled();
                fireEvent.click(approve);
                expect(mutateAsync).not.toHaveBeenCalled();
            });

            it.each([
                { changed: "assignment version", caseId: secondCaseId, assignmentVersion: 9 },
                { changed: "selected case", caseId: firstCaseId, assignmentVersion: 7 },
            ])("blocks an approve handler captured before the $changed changed", async ({ caseId, assignmentVersion }) => {
                const { rerender } = render(resendTab(secondCaseId, 7));
                fireEvent.click(screen.getByRole("button", { name: resendLabel }));
                expect(approveResendButton()).toBeEnabled();
                const staleApprove = mockResendModalRenders[mockResendModalRenders.length - 1].onApprove;

                rerender(resendTab(caseId, assignmentVersion));

                await act(async () => {
                    staleApprove();
                });
                expect(mutateAsync).not.toHaveBeenCalled();
            });

            it("blocks an approve handler captured before the caregiver was replaced", async () => {
                const { rerender } = render(resendTab(secondCaseId, 7));
                fireEvent.click(screen.getByRole("button", { name: resendLabel }));
                expect(approveResendButton()).toBeEnabled();
                const staleApprove = mockResendModalRenders[mockResendModalRenders.length - 1].onApprove;

                rerender(resendTab(secondCaseId, 7, { ...sentAssignment, replaced: true }));

                expect(approveResendButton()).toBeDisabled();
                await act(async () => {
                    staleApprove();
                });
                expect(mutateAsync).not.toHaveBeenCalled();
            });

            it("names every baby in the confirmation", () => {
                render(resendTab(secondCaseId, 7));
                fireEvent.click(screen.getByRole("button", { name: resendLabel }));
                expect(screen.getByRole("dialog", { name: "제공기록지 메시지를 재전송하시겠습니까?" }))
                    .toHaveTextContent("첫째 아기, 둘째 아기 제공기록지를 함께 작성하는 통합 링크를 다시 전송합니다.");
            });

            it.each([
                { sibling: "another caregiver's", override: { linkAssignments: [{
                    scheduleId: assignment.scheduleId, employeeId: assignment.employee.id + 1, assignmentVersion: 7,
                }] } },
                { sibling: "a closed", override: { linkAssignments: [] } },
            ])("leaves out $sibling record", async ({ override }) => {
                const tab = resendTab(secondCaseId, 7);
                const overview = tab.props.overview;
                render(cloneElement(tab, { overview: { ...overview, cases: [{ ...overview.cases[0], ...override }, overview.cases[1]] } }));
                fireEvent.click(screen.getByRole("button", { name: resendLabel }));
                expect(screen.getByRole("dialog", { name: "제공기록지 메시지를 재전송하시겠습니까?" }))
                    .toHaveTextContent("제공기록지 작성 링크가 포함된 메시지를 다시 전송합니다.");
                await act(async () => {
                    fireEvent.click(approveResendButton());
                });
                expect(mutateAsync).toHaveBeenCalledWith(expect.objectContaining({
                    target: { employeeId: assignment.employee.id, members: [{ caseId: secondCaseId, assignmentVersion: 7 }] },
                }));
            });

            it("blocks approval when a sibling is reassigned after opening", () => {
                const tab = resendTab(secondCaseId, 7);
                const overview = tab.props.overview;
                const { rerender } = render(tab);
                fireEvent.click(screen.getByRole("button", { name: resendLabel }));
                rerender(cloneElement(tab, { overview: { ...overview, cases: [{ ...overview.cases[0], linkAssignments: [] }, overview.cases[1]] } }));
                expect(approveResendButton()).toBeDisabled();
            });

            it("resends both babies when a refresh keeps the same assignment version", async () => {
                const { rerender } = render(resendTab(secondCaseId, 7));
                fireEvent.click(screen.getByRole("button", { name: resendLabel }));

                rerender(resendTab(secondCaseId, 7));

                const approve = approveResendButton();
                expect(approve).toBeEnabled();
                await act(async () => {
                    fireEvent.click(approve);
                });
                expect(mutateAsync.mock.calls).toEqual([[
                    {
                        clientId, scheduleId: assignment.scheduleId,
                        target: { employeeId: assignment.employee.id, members: [{ caseId: firstCaseId, assignmentVersion: 7 }, { caseId: secondCaseId, assignmentVersion: 7 }] },
                    },
                ]]);
            });
        });

        it.each([
            { action: "유지", mutate: mockKeepPeriod, result: { keptSessionIndexes: [2] }, extra: { sessionIndexes: [2] } },
            { action: "변경", mutate: mockFitPeriod, result: { startDate: "2026-08-07", endDate: "2026-08-20" }, extra: {} },
        ])("targets the selected second case for period mismatch action $action", async ({ action, mutate, result, extra }) => {
            mutate.mockResolvedValue(result);
            render(<CasesTab sessions={[{
                ...createSession(2), serviceDate: "2026-08-07T00:00:00.000Z", locked: true,
            }]} />);

            fireEvent.click(secondCaseButton());
            await act(async () => {
                fireEvent.click(screen.getByRole("button", { name: action }));
            });

            expect(mutate.mock.calls).toEqual([[{ clientId, caseId: secondCaseId, ...extra }]]);
        });
    });

    it.each([
        ["2026-07-05T00:00:00.000Z", "2026.07.13 00:00"],
        ["2026-12-31", "2027.01.08 00:00"],
    ])("shows midnight KST after the seven-day window for a tokenless schedule ending %s", (endDate, expected) => {
        const assignment = createAssignment(1, "none");
        assignment.endDate = endDate;
        assignment.link.token = null;
        render(<ClientServiceRecordsTab data-component={TEST_COMPONENT}
            layout="mobile" clientId={100} isLoading={false} isError={false}
            overview={{ assignments: [assignment] }} />);
        expect(screen.getByText(expected)).toBeInTheDocument();
    });

    it("shows midnight after the seven-day window as fallback expiry in mobile layout", () => {
        const assignment = createAssignment(1, "none");
        assignment.link.token = null;
        render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                layout="mobile"
                overview={{ assignments: [assignment] }}
                clientId={100}
                isLoading={false}
                isError={false}
            />,
        );

        expect(screen.getByText("링크 만료").closest("div")).toHaveTextContent("2026.07.13 00:00");
    });

    it("uses the issued token expiry instead of the end-date fallback", () => {
        render(<ClientServiceRecordsTab data-component={TEST_COMPONENT}
            layout="mobile" clientId={100} isLoading={false} isError={false}
            overview={{ assignments: [createAssignment(1, "sent")] }} />);
        expect(screen.getByText("2026.07.05 20:00")).toBeInTheDocument();
    });

    it("presents mobile link controls before basic information and sessions without sending on render", () => {
        render(<ClientServiceRecordsTab data-component={TEST_COMPONENT}
            layout="mobile" clientId={100} isLoading={false} isError={false}
            overview={{ assignments: [createAssignment(1, "none")] }} />);
        const headings = screen.getAllByRole("heading").map((heading) => heading.textContent);
        expect(headings.slice(0, 3)).toEqual(["제공기록지 작성 링크", "서비스 기본정보", "회차별 제공기록"]);
        expect(screen.getByRole("link", { name: "제공기록지 수정" })).toHaveAttribute("href", "/service-record-admin/100");
        expect(screen.getByRole("button", { name: "제공기록지 링크 발송" })).toBeEnabled();
        expect(screen.queryByText("수정 이력")).not.toBeInTheDocument();
        expect(mutateAsync).not.toHaveBeenCalled();
    });

    it("hides the service-record edit link for a branch user", () => {
        mockUseGetAuthUser.mockReturnValue({
            data: { role: "admin", branchRole: "user" },
            isPending: false,
            isLoading: false,
            isFetching: false,
            isError: false,
        });

        render(
            <ClientServiceRecordsTab
                data-component={TEST_COMPONENT}
                layout="mobile"
                clientId={100}
                isLoading={false}
                isError={false}
                overview={{ assignments: [createAssignment(1, "none")] }}
            />,
        );

        expect(screen.queryByRole("link", { name: "제공기록지 수정" })).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: "제공기록지 링크 발송" })).toBeEnabled();
    });

    it("keeps the service-record card containers mounted while loading", () => {
        const { container } = render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                clientId={100}
                isLoading
                isError={false}
            />,
        );

        expect(
            container.querySelector(`[data-component="${TEST_COMPONENT}"]`),
        ).toBeInTheDocument();
        expect(
            container.querySelector(`[data-component="${TEST_COMPONENT}_overview-grid"]`),
        ).toBeInTheDocument();
        expect(
            container.querySelector(`[data-component="${TEST_COMPONENT}_overview-grid_status-card"]`),
        ).toHaveTextContent("제공기록지 진행 상태");
        expect(
            container.querySelector(`[data-component="${TEST_COMPONENT}_overview-grid_header-card"]`),
        ).toHaveTextContent("서비스 기본정보");
        expect(
            container.querySelector(`[data-component="${TEST_COMPONENT}_overview-grid_link-card"]`),
        ).toHaveTextContent("제공기록지 작성 링크");
        expect(
            container.querySelector(`[data-component="${TEST_COMPONENT}_sessions"]`),
        ).toHaveTextContent("회차별 제공기록");
        expect(container.querySelectorAll('[data-slot="skeleton"].animate-pulse').length).toBeGreaterThan(0);
        expect(
            container.querySelector(`[data-component="${TEST_COMPONENT}_skeleton-card"]`),
        ).not.toBeInTheDocument();
    });

    it("refreshes the session records and exposes the loading state", () => {
        const onRefresh = jest.fn();
        const assignment = createAssignment(1, "none");
        const { rerender } = render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={{ assignments: [assignment] }}
                clientId={100}
                isLoading={false}
                isError={false}
                isRefreshing={false}
                onRefresh={onRefresh}
            />,
        );

        const refreshButton = screen.getByRole("button", { name: "제공기록 새로고침" });
        expect(refreshButton.nextElementSibling).toHaveTextContent("0/1 제출완료");

        fireEvent.click(refreshButton);

        expect(onRefresh).toHaveBeenCalledTimes(1);

        rerender(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={{ assignments: [assignment] }}
                clientId={100}
                isLoading={false}
                isError={false}
                isRefreshing
                onRefresh={onRefresh}
            />,
        );

        const refreshingButton = screen.getByRole("button", { name: "제공기록 새로고침 중" });
        expect(refreshingButton).toBeDisabled();
        expect(refreshingButton).toHaveAttribute("aria-busy", "true");
        expect(refreshingButton.querySelector("svg")).toHaveClass(
            "service-record-refresh-icon--spinning",
        );
    });

    it("keeps card containers mounted while replacing only text values during refresh", () => {
        const assignment = createAssignment(1, "none");
        const { container, rerender } = render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={{ assignments: [assignment] }}
                clientId={100}
                isLoading={false}
                isError={false}
                isRefreshing={false}
                isTextRefreshing={false}
            />,
        );

        const linkCard = container.querySelector<HTMLElement>(
            `[data-component="${TEST_COMPONENT}_overview-grid_link-card"]`,
        );
        const sessionsCard = container.querySelector<HTMLElement>(
            `[data-component="${TEST_COMPONENT}_sessions"]`,
        );

        expect(linkCard).toHaveTextContent("제공1");
        expect(sessionsCard).toBeInTheDocument();

        rerender(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={{ assignments: [assignment] }}
                clientId={100}
                isLoading={false}
                isError={false}
                isRefreshing={false}
                isTextRefreshing
            />,
        );

        expect(linkCard).toBeInTheDocument();
        expect(sessionsCard).toBeInTheDocument();
        expect(linkCard).not.toHaveTextContent("제공1");
        expect(linkCard).toHaveTextContent("제공인력 이름");
        expect(linkCard).toHaveTextContent("링크 수동 전송");
        expect(container.querySelectorAll('[data-slot="skeleton"].animate-pulse').length)
            .toBeGreaterThan(0);
    });

    it("renders the main link states", () => {
        const overview: ServiceRecordOverview = {
            assignments: [
                createAssignment(1, "none"),
                createAssignment(2, "scheduled"),
                createAssignment(3, "sent"),
            ],
        };

        render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={overview}
                clientId={100}
                isLoading={false}
                isError={false}
            />,
        );

        expect(screen.getByText("발송 전")).toBeInTheDocument();
        expect(screen.getByText("발송 예약")).toBeInTheDocument();
        expect(screen.getByText("발송됨")).toBeInTheDocument();
        expect(screen.getAllByText("제공기록지 작성 링크")).toHaveLength(3);
    });

    it("shows cancellation guidance for a canceled link when the record card hides its status badge", () => {
        const assignment = createAssignment(1, "canceled");
        assignment.link.scheduledFor = "2026-07-01T15:00:00+09:00";
        const overview: ServiceRecordOverview = {
            record: {
                id: "case-canceled-link",
                status: "IN_PROGRESS",
                startDate: "2026-07-01T00:00:00.000Z",
                endDate: "2026-07-05T00:00:00.000Z",
                totalSessions: 1,
                completedAt: null,
                finalizationDueAt: "2026-07-05T20:00:00+09:00",
                finalizedAt: null,
                documentsCompletedAt: null,
                lastError: null,
                header: null,
                sessions: [],
                signatureDocs: [],
            },
            assignments: [assignment],
        };

        const { container } = render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={overview}
                clientId={100}
                isLoading={false}
                isError={false}
            />,
        );

        const linkCard = container.querySelector<HTMLElement>(
            `[data-component="${TEST_COMPONENT}_overview-grid_link-card"]`,
        );
        expect(linkCard).toHaveTextContent(
            "자동 발송 예약이 취소되었습니다. 다시 보내려면 수동 전송하세요.",
        );
        expect(linkCard).not.toHaveTextContent(
            "서비스 시작 전날 정오\(한국 시간\)에 자동 발송됩니다. 지금 바로 보내려면 수동 전송하세요.",
        );
        expect(linkCard).not.toHaveTextContent("발송 취소");
        expect(screen.getByRole("button", { name: "링크 수동 전송" })).toBeEnabled();
    });

    it("renders server-owned revision statuses and retries the pinned generation", async () => {
        const onRetry = jest.fn().mockResolvedValue(undefined);
        render(
            <ClientServiceRecordsTab
                data-component={TEST_COMPONENT}
                overview={{ assignments: [createAssignment(1, "none")] }}
                clientId={100}
                isLoading={false}
                isError={false}
                revisionHistory={{
                    caseId: "case-1",
                    caseVersion: 4,
                    currentRevisionId: "revision-1",
                    currentUsableRevisionId: null,
                    caregiverEdits: [],
                    revisions: [{
                        id: "revision-1",
                        revisionNumber: 1,
                        confirmedAt: "2026-09-08T01:02:03.000Z",
                        isCurrent: true,
                        documents: [{
                            id: "state-1",
                            operation: "record_snapshot",
                            generation: "generation-1",
                            status: "failed",
                            documentVersion: 2,
                            canRetry: true,
                            reasonCode: "PROVIDER_TIMEOUT",
                        }, {
                            id: "state-2",
                            operation: "record_snapshot",
                            generation: "generation-2",
                            status: "waiting_for_completion",
                            documentVersion: null,
                            canRetry: false,
                            reasonCode: "SERVICE_RECORD_REVISION_WAITING_FOR_COMPLETION",
                        }, {
                            id: "state-3",
                            operation: "record_snapshot",
                            generation: "generation-3",
                            status: "pending",
                            documentVersion: 3,
                            canRetry: true,
                            reasonCode: "UNRECOGNIZED_REASON",
                        }],
                    }],
                }}
                onRetryRevisionDocument={onRetry}
            />,
        );

        expect(screen.queryByText("문서 이력을 불러오지 못했습니다")).not.toBeInTheDocument();
        expect(screen.queryByText("최신 정보를 불러오지 못했습니다")).not.toBeInTheDocument();
        expect(screen.getByText("기록 완료 대기")).toBeInTheDocument();
        expect(screen.getByText("실패")).toBeInTheDocument();
        expect(screen.getByText("문서 처리 응답을 확인하지 못했습니다.")).toBeInTheDocument();
        expect(screen.queryByText("PROVIDER_TIMEOUT")).not.toBeInTheDocument();
        expect(screen.getByText("모든 회차의 기록이 완료되면 문서를 생성합니다.")).toBeInTheDocument();
        expect(screen.queryByText("SERVICE_RECORD_REVISION_WAITING_FOR_COMPLETION")).not.toBeInTheDocument();
        expect(screen.getByText("처리 대기")).toBeInTheDocument();
        expect(screen.queryByText("UNRECOGNIZED_REASON")).not.toBeInTheDocument();
        expect(screen.getAllByRole("button", { name: "다시 시도" })).toHaveLength(2);

        fireEvent.click(screen.getAllByRole("button", { name: "다시 시도" })[0]);
        await waitFor(() => expect(onRetry).toHaveBeenCalledWith("revision-1", "state-1", "generation-1"));
    });

    it("renders a truthful empty state for an intentional no-case revision 404", () => {
        render(
            <ClientServiceRecordsTab
                data-component={TEST_COMPONENT}
                overview={createSourceUnavailableOverview()}
                clientId={100}
                isLoading={false}
                isError={false}
                isRevisionHistoryError
                revisionHistoryErrorStatus={404}
            />,
        );

        expect(screen.getByText("아직 제공기록지 이력이 없습니다.")).toBeInTheDocument();
        expect(screen.queryByText("문서 이력을 불러오지 못했습니다")).not.toBeInTheDocument();
        expect(screen.queryByText("최신 정보를 불러오지 못했습니다")).not.toBeInTheDocument();
    });

    it.each([
        ["500", 500],
        ["network", undefined],
    ] as const)("keeps the cached overview and flags the stale data when the overview request failed (%s)", (_label, status) => {
        render(
            <ClientServiceRecordsTab
                data-component={TEST_COMPONENT}
                overview={createSourceUnavailableOverview()}
                clientId={100}
                isLoading={false}
                isError
                isRevisionHistoryError
                revisionHistoryErrorStatus={status}
            />,
        );

        // The overview (its schedule projection) is cached, so it stays on screen with
        // the inline notice rather than being replaced by the panel error.
        expect(screen.getByText("최신 정보를 불러오지 못했습니다")).toBeInTheDocument();
        expect(screen.getByText("서비스 제공기록 원본을 확인할 수 없어요.")).toBeInTheDocument();
        expect(screen.queryByText("제공기록지 정보를 불러오지 못했습니다")).not.toBeInTheDocument();
        // A failed overview never turns the revision 404 into a "no history" claim.
        expect(screen.queryByText("아직 제공기록지 이력이 없습니다.")).not.toBeInTheDocument();
    });

    it.each([
        ["500", 500],
        ["network", undefined],
        ["401", 401],
        ["403", 403],
    ] as const)("keeps the revision error for a successful no-case overview (%s)", (_label, status) => {
        render(
            <ClientServiceRecordsTab
                data-component={TEST_COMPONENT}
                overview={createSourceUnavailableOverview()}
                clientId={100}
                isLoading={false}
                isError={false}
                isRevisionHistoryError
                revisionHistoryErrorStatus={status}
            />,
        );

        expect(screen.getByText("문서 이력을 불러오지 못했습니다")).toBeInTheDocument();
        expect(screen.queryByText("아직 제공기록지 이력이 없습니다.")).not.toBeInTheDocument();
    });

    it("keeps the revision error for a different 404 state", () => {
        render(
            <ClientServiceRecordsTab
                data-component={TEST_COMPONENT}
                overview={createSourceUnavailableOverview("OTHER_SOURCE_BLOCKER")}
                clientId={100}
                isLoading={false}
                isError={false}
                isRevisionHistoryError
                revisionHistoryErrorStatus={404}
            />,
        );

        expect(screen.getByText("문서 이력을 불러오지 못했습니다")).toBeInTheDocument();
        expect(screen.queryByText("아직 제공기록지 이력이 없습니다.")).not.toBeInTheDocument();
    });

    describe("failed loads", () => {
        const revisionHistory = {
            caseId: "case-1",
            caseVersion: 4,
            currentRevisionId: "revision-1",
            currentUsableRevisionId: null,
            caregiverEdits: [],
            revisions: [{
                id: "revision-1",
                revisionNumber: 1,
                confirmedAt: "2026-09-08T01:02:03.000Z",
                isCurrent: true,
                documents: [],
            }],
        };

        it("shows the failed-load state with a retry that refreshes when the overview failed and nothing is cached", () => {
            const onRefresh = jest.fn();
            render(
                <ClientServiceRecordsTab
                    data-component={TEST_COMPONENT}
                    layout="mobile"
                    clientId={100}
                    isLoading={false}
                    isError
                    onRefresh={onRefresh}
                />,
            );

            const alert = screen.getByRole("alert");
            expect(alert).toHaveTextContent("제공기록지 정보를 불러오지 못했습니다");
            expect(screen.queryByText("제공기록지 배정 정보가 없습니다")).not.toBeInTheDocument();

            fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
            expect(onRefresh).toHaveBeenCalledTimes(1);
        });

        it("disables the retry while the refresh is in flight", () => {
            render(
                <ClientServiceRecordsTab
                    data-component={TEST_COMPONENT}
                    layout="mobile"
                    clientId={100}
                    isLoading={false}
                    isError
                    isRefreshing
                    onRefresh={jest.fn()}
                />,
            );

            expect(within(screen.getByRole("alert")).getByRole("button", { name: "다시 시도 중" })).toBeDisabled();
        });

        it("keeps the cached overview and adds a notice whose retry refreshes when a refresh failed", () => {
            const onRefresh = jest.fn();
            render(
                <ClientServiceRecordsTab
                    data-component={TEST_COMPONENT}
                    layout="mobile"
                    clientId={100}
                    isLoading={false}
                    isError
                    overview={{ assignments: [createAssignment(1, "none")] }}
                    onRefresh={onRefresh}
                />,
            );

            expect(screen.getByText("제공기록지 작성 링크")).toBeInTheDocument();
            const alert = screen.getByRole("alert");
            expect(alert).toHaveTextContent("최신 정보를 불러오지 못했습니다");
            expect(screen.queryByText("제공기록지 정보를 불러오지 못했습니다")).not.toBeInTheDocument();

            fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
            expect(onRefresh).toHaveBeenCalledTimes(1);
        });

        it("keeps the cached schedule projection and revision history when the overview refresh fails", () => {
            const onRefresh = jest.fn();
            const props = {
                "data-component": TEST_COMPONENT,
                overview: createSourceUnavailableOverview("OTHER_SOURCE_BLOCKER"),
                clientId: 100,
                isLoading: false,
                revisionHistory,
                onRefresh,
            };
            const { rerender } = render(<ClientServiceRecordsTab {...props} isError={false} />);

            expect(screen.getByText("서비스 예정 회차 근거를 확인할 수 없습니다.")).toBeInTheDocument();
            expect(screen.getByText("수정본 #1")).toBeInTheDocument();

            rerender(<ClientServiceRecordsTab {...props} isError />);

            expect(screen.getByText("서비스 예정 회차 근거를 확인할 수 없습니다.")).toBeInTheDocument();
            expect(screen.getByText("수정본 #1")).toBeInTheDocument();
            expect(screen.queryByText("제공기록지 정보를 불러오지 못했습니다")).not.toBeInTheDocument();
            expect(screen.queryByText("제공기록지 배정 정보가 없습니다")).not.toBeInTheDocument();
            const notice = screen.getByText("최신 정보를 불러오지 못했습니다").closest('[role="alert"]');
            expect(notice).not.toBeNull();

            fireEvent.click(within(notice as HTMLElement).getByRole("button", { name: "다시 시도" }));
            expect(onRefresh).toHaveBeenCalledTimes(1);
        });

        it("keeps cached revision rows on desktop when the overview failed and there is nothing else cached", () => {
            render(
                <ClientServiceRecordsTab
                    data-component={TEST_COMPONENT}
                    clientId={100}
                    isLoading={false}
                    isError
                    revisionHistory={revisionHistory}
                />,
            );

            expect(screen.getByText("수정본 #1")).toBeInTheDocument();
            expect(screen.getByText("최신 정보를 불러오지 못했습니다")).toBeInTheDocument();
            expect(screen.queryByText("제공기록지 정보를 불러오지 못했습니다")).not.toBeInTheDocument();
        });

        it("shows the panel error on mobile, which renders no revision history, even with revision rows cached", () => {
            render(
                <ClientServiceRecordsTab
                    data-component={TEST_COMPONENT}
                    layout="mobile"
                    clientId={100}
                    isLoading={false}
                    isError
                    revisionHistory={revisionHistory}
                />,
            );

            expect(screen.getByText("제공기록지 정보를 불러오지 못했습니다")).toBeInTheDocument();
            expect(screen.queryByText("수정본 #1")).not.toBeInTheDocument();
        });

        it("shows the panel error, not an empty shell, when only a revision-history flag is set", () => {
            render(
                <ClientServiceRecordsTab
                    data-component={TEST_COMPONENT}
                    clientId={100}
                    isLoading={false}
                    isError
                    isRevisionHistoryError
                    revisionHistoryErrorStatus={500}
                />,
            );

            expect(screen.getByText("제공기록지 정보를 불러오지 못했습니다")).toBeInTheDocument();
            expect(screen.queryByText("문서 이력을 불러오지 못했습니다")).not.toBeInTheDocument();
            expect(screen.queryByText("제공기록지 배정 정보가 없습니다")).not.toBeInTheDocument();
        });

        it.each(["desktop", "mobile"] as const)(
            "shows the panel error on %s when the only cached content is a projection that renders nothing",
            (layout) => {
                const onRefresh = jest.fn();
                render(
                    <ClientServiceRecordsTab
                        data-component={TEST_COMPONENT}
                        layout={layout}
                        overview={{
                            record: null,
                            assignments: [],
                            scheduleProjection: {
                                entries: [createPlannedSession(1, "2026-07-01")],
                                blockingReasons: [],
                            },
                        }}
                        clientId={100}
                        isLoading={false}
                        isError
                        onRefresh={onRefresh}
                    />,
                );

                const alert = screen.getByRole("alert");
                expect(alert).toHaveTextContent("제공기록지 정보를 불러오지 못했습니다");
                expect(screen.queryByText("최신 정보를 불러오지 못했습니다")).not.toBeInTheDocument();
                expect(screen.queryByText("제공기록지 배정 정보가 없습니다")).not.toBeInTheDocument();

                fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
                expect(onRefresh).toHaveBeenCalledTimes(1);
            },
        );

        it("shows the empty text and no alert for a successful load with no assignments", () => {
            render(
                <ClientServiceRecordsTab
                    data-component={TEST_COMPONENT}
                    layout="mobile"
                    clientId={100}
                    isLoading={false}
                    isError={false}
                />,
            );

            expect(screen.getByText("제공기록지 배정 정보가 없습니다")).toBeInTheDocument();
            expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        });

        // The panel reports a query that is paused offline with no data as loading
        // (BJJ-434): the tab must then show skeletons, never the empty texts.
        it("shows the loading skeleton, not the empty text, while the overview has not loaded", () => {
            render(
                <ClientServiceRecordsTab
                    data-component={TEST_COMPONENT}
                    clientId={100}
                    isLoading
                    isError={false}
                    isRevisionHistoryLoading
                />,
            );

            expect(screen.queryByText("제공기록지 배정 정보가 없습니다")).not.toBeInTheDocument();
            expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        });

        it("shows the revision-history skeleton, not the 'none' pointers or empty text, while the history has not loaded", () => {
            const { container } = render(
                <ClientServiceRecordsTab
                    data-component={TEST_COMPONENT}
                    layout="desktop"
                    clientId={100}
                    isLoading={false}
                    isError={false}
                    overview={{ assignments: [createAssignment(1, "none")] }}
                    isRevisionHistoryLoading
                />,
            );

            expect(
                container.querySelector(`[data-component="${TEST_COMPONENT}_revision-history"] [data-slot="skeleton"]`),
            ).not.toBeNull();
            expect(screen.queryByText("확정된 수정본이 없습니다.")).not.toBeInTheDocument();
            expect(screen.queryByText("아직 제공기록지 이력이 없습니다.")).not.toBeInTheDocument();
            expect(screen.queryByText("없음")).not.toBeInTheDocument();
            expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        });

        it("offers a retry on the revision history when it failed and nothing is cached", () => {
            const onRefreshRevisionHistory = jest.fn();
            render(
                <ClientServiceRecordsTab
                    data-component={TEST_COMPONENT}
                    overview={{ assignments: [createAssignment(1, "none")] }}
                    clientId={100}
                    isLoading={false}
                    isError={false}
                    isRevisionHistoryError
                    revisionHistoryErrorStatus={500}
                    onRefreshRevisionHistory={onRefreshRevisionHistory}
                />,
            );

            const alert = screen.getByRole("alert");
            expect(alert).toHaveTextContent("문서 이력을 불러오지 못했습니다");
            expect(screen.queryByText("아직 제공기록지 이력이 없습니다.")).not.toBeInTheDocument();

            fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
            expect(onRefreshRevisionHistory).toHaveBeenCalledTimes(1);
        });

        it("keeps the cached revision history and adds a notice whose retry refreshes when a refresh failed", () => {
            const onRefreshRevisionHistory = jest.fn();
            render(
                <ClientServiceRecordsTab
                    data-component={TEST_COMPONENT}
                    overview={{ assignments: [createAssignment(1, "none")] }}
                    clientId={100}
                    isLoading={false}
                    isError={false}
                    revisionHistory={revisionHistory}
                    isRevisionHistoryError
                    revisionHistoryErrorStatus={500}
                    onRefreshRevisionHistory={onRefreshRevisionHistory}
                />,
            );

            expect(screen.getByText("수정본 #1")).toBeInTheDocument();
            const alert = screen.getByRole("alert");
            expect(alert).toHaveTextContent("최신 정보를 불러오지 못했습니다");

            fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
            expect(onRefreshRevisionHistory).toHaveBeenCalledTimes(1);
        });
    });

    describe("manual send result", () => {
        const renderAndSend = async (result: { ok: boolean; status: string }) => {
            mutateAsync.mockResolvedValue({
                jobId: "job-manual",
                scheduledFor: "2026-07-01T15:00:00+09:00",
                ...result,
            });

            render(
                <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                    overview={{ assignments: [createAssignment(1, "none")] }}
                    clientId={100}
                    isLoading={false}
                    isError={false}
                />,
            );

            fireEvent.click(screen.getByRole("button", { name: "링크 수동 전송" }));
            await waitFor(() => expect(toast).toHaveBeenCalled());
        };

        it.each(["failed", "canceled"])("shows the failure toast when the job ended %s", async (status) => {
            await renderAndSend({ ok: false, status });

            expect(toast).toHaveBeenCalledWith({
                variant: "destructive",
                description: "제공기록지 링크 발송에 실패했어요",
            });
            expect(toast).not.toHaveBeenCalledWith({
                variant: "success",
                description: "제공기록지 링크를 보냈어요",
            });
        });

        it.each(["processing", "dispatching"])(
            "shows a neutral in-progress toast when the scheduler already claimed the job (%s)",
            async (status) => {
                await renderAndSend({ ok: false, status });

                expect(toast).toHaveBeenCalledTimes(1);
                expect(toast).toHaveBeenCalledWith({ description: "발송 처리 중이에요" });
            },
        );

        it("shows a neutral deferred toast when the job went back to pending", async () => {
            await renderAndSend({ ok: false, status: "pending" });

            expect(toast).toHaveBeenCalledTimes(1);
            expect(toast).toHaveBeenCalledWith({ description: "잠시 후 다시 발송돼요" });
        });

        it("shows the success toast when the job was sent", async () => {
            await renderAndSend({ ok: true, status: "sent" });

            expect(toast).toHaveBeenCalledWith({
                variant: "success",
                description: "제공기록지 링크를 보냈어요",
            });
        });

        it("decides by status, not by the ok flag", async () => {
            await renderAndSend({ ok: false, status: "sent" });

            expect(toast).toHaveBeenCalledWith({
                variant: "success",
                description: "제공기록지 링크를 보냈어요",
            });
        });
    });

    it("disables the manual send with a reason while a link is sending, on both layouts", () => {
        for (const layout of ["desktop", "mobile"] as const) {
            const { unmount } = render(
                <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                    layout={layout}
                    overview={{ assignments: [createAssignment(1, "sending")] }}
                    clientId={100}
                    isLoading={false}
                    isError={false}
                />,
            );

            const button = screen.getByRole("button", { name: layout === "mobile" ? "제공기록지 링크 발송" : "링크 수동 전송" });
            expect(button).toBeDisabled();
            const reason = screen.getByText(/발송 처리 중이에요\. 끝난 뒤에/);
            expect(reason.parentElement).not.toHaveAttribute("aria-hidden", "true");
            fireEvent.click(button);
            expect(mutateAsync).not.toHaveBeenCalled();
            unmount();
        }
    });

    it("keeps the manual send enabled for a scheduled link", () => {
        render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={{ assignments: [createAssignment(1, "scheduled")] }}
                clientId={100}
                isLoading={false}
                isError={false}
            />,
        );

        expect(screen.getByRole("button", { name: "링크 수동 전송" })).toBeEnabled();
        expect(screen.queryByText(/발송 처리 중이에요\. 끝난 뒤에/)).not.toBeInTheDocument();
    });

    it("labels an in-flight link as sending and keeps it on the first-send layout", () => {
        render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={{ assignments: [createAssignment(1, "sending")] }}
                clientId={100}
                isLoading={false}
                isError={false}
            />,
        );

        expect(screen.getByText("발송 중")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "링크 수동 전송" })).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "메시지 재전송" })).not.toBeInTheDocument();
    });

    describe("resend confirmation while the link starts sending", () => {
        const baseProps = {
            "data-component": TEST_COMPONENT,
            clientId: 100,
            isLoading: false,
            isError: false,
        };
        const RESEND_DIALOG = "제공기록지 메시지를 재전송하시겠습니까?";

        it("disables the approve button with the sending reason and never sends", async () => {
            mutateAsync.mockResolvedValue({ status: "sent", ok: true });
            const { rerender } = render(
                <ClientServiceRecordsTab {...baseProps}
                    overview={{ assignments: [createAssignment(1, "sent")] }} />,
            );
            fireEvent.click(screen.getByRole("button", { name: "메시지 재전송" }));
            expect(screen.getByRole("dialog", { name: RESEND_DIALOG })).toBeInTheDocument();

            rerender(
                <ClientServiceRecordsTab {...baseProps}
                    overview={{ assignments: [createAssignment(1, "sending")] }} />,
            );

            const dialog = screen.getByRole("dialog", { name: RESEND_DIALOG });
            const approve = within(dialog).getByRole("button", { name: "메시지 재전송" });
            expect(approve).toBeDisabled();
            expect(within(dialog).getByText(/발송 처리 중이에요/)).toBeInTheDocument();
            fireEvent.click(approve);
            expect(mutateAsync).not.toHaveBeenCalled();
        });

        it("does not send from an approve handler captured before the refresh", async () => {
            mutateAsync.mockResolvedValue({ status: "sent", ok: true });
            const { rerender } = render(
                <ClientServiceRecordsTab {...baseProps}
                    overview={{ assignments: [createAssignment(1, "failed")] }} />,
            );
            fireEvent.click(screen.getByRole("button", { name: "메시지 재전송" }));
            const staleApprove = mockResendModalRenders[mockResendModalRenders.length - 1].onApprove;

            rerender(
                <ClientServiceRecordsTab {...baseProps}
                    overview={{ assignments: [createAssignment(1, "sending")] }} />,
            );
            await act(async () => {
                staleApprove();
            });

            expect(mutateAsync).not.toHaveBeenCalled();
        });

        it("sends again once the link is no longer sending", async () => {
            mutateAsync.mockResolvedValue({ status: "sent", ok: true });
            const { rerender } = render(
                <ClientServiceRecordsTab {...baseProps}
                    overview={{ assignments: [createAssignment(1, "sent")] }} />,
            );
            fireEvent.click(screen.getByRole("button", { name: "메시지 재전송" }));
            rerender(
                <ClientServiceRecordsTab {...baseProps}
                    overview={{ assignments: [createAssignment(1, "sending")] }} />,
            );
            rerender(
                <ClientServiceRecordsTab {...baseProps}
                    overview={{ assignments: [createAssignment(1, "sent")] }} />,
            );

            const dialog = screen.getByRole("dialog", { name: RESEND_DIALOG });
            fireEvent.click(within(dialog).getByRole("button", { name: "메시지 재전송" }));

            await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
            expect(mutateAsync).toHaveBeenCalledWith({ scheduleId: 1, clientId: 100 });
        });
    });

    it("presends the manual-send layout while sending, then switches to resend after refresh", async () => {
        let resolveSend!: (value: {
            ok: boolean;
            jobId: string;
            status: "sent";
            scheduledFor: string;
        }) => void;
        mutateAsync.mockImplementation(() => new Promise((resolve) => {
            resolveSend = resolve;
        }));

        const assignment = createAssignment(1, "none");
        const { rerender } = render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={{ assignments: [assignment] }}
                clientId={100}
                isLoading={false}
                isError={false}
            />,
        );

        fireEvent.click(screen.getByRole("button", { name: "링크 수동 전송" }));

        // The idle content preserves the width while the accessible name announces sending.
        const sendingButton = screen.getByRole("button", { name: "링크 발송 중" });
        expect(sendingButton).toBeDisabled();
        expect(sendingButton).toHaveAttribute("aria-busy", "true");
        expect(sendingButton).not.toHaveAttribute("data-width", "lg");
        const hint = screen.getByText(/서비스 시작 전날 정오\(한국 시간\)에 자동 발송됩니다/);
        expect(hint.parentElement).not.toHaveAttribute("aria-hidden", "true");

        resolveSend({
            ok: true,
            jobId: "job-manual",
            status: "sent",
            scheduledFor: "2026-07-01T15:00:00+09:00",
        });

        await waitFor(() => {
            expect(toast).toHaveBeenCalledWith({
                variant: "success",
                description: "제공기록지 링크를 보냈어요",
            });
        });

        rerender(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={{ assignments: [createAssignment(1, "sent")] }}
                clientId={100}
                isLoading={false}
                isError={false}
            />,
        );

        const resendButton = screen.getByRole("button", { name: "메시지 재전송" });
        expect(resendButton).toHaveAttribute("data-width", "lg");
        expect(resendButton).not.toHaveAttribute("aria-busy", "true");
        // The hint stays mounted so its collapse can animate; it is hidden, not removed.
        const collapsedHint = screen.getByText(/서비스 시작 전날 정오\(한국 시간\)에 자동 발송됩니다/);
        expect(collapsedHint.parentElement).toHaveAttribute("aria-hidden", "true");
    });

    it("labels rejected manual sends as failures without forwarding the server detail", async () => {
        mutateAsync.mockRejectedValue({
            response: {
                data: { message: "수신자 전화번호가 없어요" },
            },
        });

        render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={{ assignments: [createAssignment(1, "none")] }}
                clientId={100}
                isLoading={false}
                isError={false}
            />,
        );

        fireEvent.click(screen.getByRole("button", { name: "링크 수동 전송" }));

        await waitFor(() => {
            expect(toast).toHaveBeenCalledWith({
                variant: "destructive",
                description: "제공기록지 링크 발송에 실패했어요",
            });
        });
        // EM v1.0: the raw upstream body message is never rendered.
        expect(toast).not.toHaveBeenCalledWith(
            expect.objectContaining({
                description: expect.stringContaining("수신자 전화번호가 없어요"),
            }),
        );
    });

    it("shows a rejected document as danger from its status code, with the Korean detail as text", () => {
        const assignment = createAssignment(1, "sent");
        assignment.signatureDoc = {
            documentId: "service-record-document-rejected",
            statusType: "071",
            statusDetail: "검토 반려",
            stepName: "제공기관 검토",
            createdDate: "2026-07-05T18:30:00+09:00",
            updatedDate: "2026-07-05T19:00:00+09:00",
            snapshotChunkIndex: 1,
        };

        render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={{ assignments: [assignment] }}
                clientId={100}
                isLoading={false}
                isError={false}
            />,
        );

        const pill = screen.getByText("검토 반려");
        expect(pill).toHaveClass(...STATUS_SURFACE.danger.split(" "));
        expect(screen.queryByText("서명 완료")).not.toBeInTheDocument();
    });

    it("labels a completed document from its status code", () => {
        const assignment = createAssignment(1, "sent");
        assignment.signatureDoc = {
            documentId: "service-record-document-complete",
            statusType: "050",
            statusDetail: "완료",
            stepName: "완료",
            createdDate: "2026-07-05T18:30:00+09:00",
            updatedDate: "2026-07-05T19:00:00+09:00",
            snapshotChunkIndex: 1,
        };

        render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={{ assignments: [assignment] }}
                clientId={100}
                isLoading={false}
                isError={false}
            />,
        );

        expect(screen.getByText("서명 완료")).toBeInTheDocument();
    });

    it("shows planned business-day dates for unwritten sessions", () => {
        const assignment = {
            ...createAssignment(1, "none"),
            startDate: "2026-09-23T00:00:00.000Z",
            endDate: "2026-09-29T00:00:00.000Z",
            totalSessions: 2,
        };

        render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={{ assignments: [assignment] }}
                clientId={100}
                isLoading={false}
                isError={false}
            />,
        );

        expect(screen.getAllByText(/^예정 /).map((label) => label.textContent)).toEqual([
            "예정 2026.09.23", "예정 2026.09.28",
        ]);
    });

    it("skips a branch holiday when showing planned dates for unwritten sessions", () => {
        const branchCalendar = createKrBusinessDayCalendar(
            [...KR_BUILTIN_HOLIDAYS, "2026-09-28"],
            { version: "kr-db-test", supportedYears: [2025, 2026, 2027] },
        );
        const defaultImplementation = jest.mocked(useBusinessDayCalendar).getMockImplementation();
        jest.mocked(useBusinessDayCalendar).mockReturnValue({
            calendar: branchCalendar,
            ready: true,
            error: null,
            retry: jest.fn(),
            refreshForSave: async () => ({ ok: true, calendar: branchCalendar, changed: false }),
            version: branchCalendar.version,
        });
        try {
            const assignment = {
                ...createAssignment(1, "none"),
                startDate: "2026-09-23T00:00:00.000Z",
                endDate: "2026-09-30T00:00:00.000Z",
                totalSessions: 2,
            };

            render(
                <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                    overview={{ assignments: [assignment] }}
                    clientId={100}
                    isLoading={false}
                    isError={false}
                />,
            );

            expect(screen.getAllByText(/^예정 /).map((label) => label.textContent)).toEqual([
                "예정 2026.09.23", "예정 2026.09.29",
            ]);
        } finally {
            jest.mocked(useBusinessDayCalendar).mockImplementation(defaultImplementation!);
        }
    });

    it.each([
        ["without Saturday service", undefined, "예정 2026.12.21"],
        ["with Saturday service", { saturday: true, sunday: false, holiday: false }, "예정 2026.12.19"],
    ] as const)("shows planned dates %s", (_label, serviceDays, thirdDate) => {
        const assignment = {
            ...createAssignment(1, "none"),
            startDate: "2026-12-17T00:00:00.000Z",
            endDate: "2026-12-21T00:00:00.000Z",
            totalSessions: 3,
        };

        render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={{ assignments: [assignment] }}
                clientId={100}
                isLoading={false}
                isError={false}
                serviceDays={serviceDays}
            />,
        );

        expect(screen.getAllByText(/^예정 /).map((label) => label.textContent)).toEqual([
            "예정 2026.12.17", "예정 2026.12.18", thirdDate,
        ]);
    });

    it("shows planned dates alongside postponed written sessions", () => {
        function writtenSession(sessionIndex: number, serviceDate: string): ServiceRecordSession {
            return {
                sessionIndex,
                serviceDate: `${serviceDate}T00:00:00.000Z`,
                locked: true,
                submittedAt: `${serviceDate}T10:00:00.000Z`,
                updatedAt: `${serviceDate}T10:00:00.000Z`,
                answers: {},
                etcService: null,
                notes: null,
                paymentConfirmed: true,
                hasMomApproval: true,
            };
        }

        const assignment = {
            ...createAssignment(1, "sent"),
            startDate: "2026-08-01T00:00:00.000Z",
            endDate: "2026-09-30T00:00:00.000Z",
            totalSessions: 15,
            // Sessions 12 and 13 were postponed and written on 8/28 and
            // 8/31 instead of following the start-date formula.
            sessions: [writtenSession(12, "2026-08-28"), writtenSession(13, "2026-08-31")],
        };

        render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={{ assignments: [assignment] }}
                clientId={100}
                isLoading={false}
                isError={false}
            />,
        );

        expect(screen.getAllByText(/^예정 /).map((label) => label.textContent)).toEqual([
            "예정 2026.08.03", "예정 2026.08.04", "예정 2026.08.05", "예정 2026.08.06", "예정 2026.08.07",
            "예정 2026.08.10", "예정 2026.08.11", "예정 2026.08.12", "예정 2026.08.13", "예정 2026.08.14",
            "예정 2026.08.18", "예정 2026.09.01", "예정 2026.09.02",
        ]);
    });

    it("shows projected dates for unwritten slots and keeps their original dates visible", () => {
        const assignment = {
            ...createAssignment(7, "sent"),
            startDate: "2026-09-01T00:00:00.000Z",
            endDate: "2026-09-09T00:00:00.000Z",
            totalSessions: 2,
        };
        const overview: ServiceRecordOverview = {
            assignments: [assignment],
            scheduleProjection: {
                entries: [
                    createPlannedSession(1, "2026-09-08", "2026-09-01", 7),
                    createPlannedSession(2, "2026-09-09", "2026-09-02", 7),
                ],
                blockingReasons: [],
            },
        };

        render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={overview}
                clientId={100}
                isLoading={false}
                isError={false}
            />,
        );

        expect(screen.getByText("예정 2026.09.08")).toBeInTheDocument();
        expect(screen.getByText("예정 2026.09.09")).toBeInTheDocument();
        expect(screen.getByText("원본 2026.09.01")).toBeInTheDocument();
        expect(screen.getByText("원본 2026.09.02")).toBeInTheDocument();
    });

    it.each([
        ["on weekdays", false, false, ["예정 2026.12.24", "예정 2026.12.28", "예정 2026.12.29"]],
        ["with Saturday service", true, false, ["예정 2026.12.24", "예정 2026.12.26", "예정 2026.12.28"]],
        ["with a blocked projection", false, true, ["날짜 미정", "날짜 미정", "날짜 미정"]],
    ] as const)("shows December dates for sessions 10–12 %s", (_label, saturday, blocked, expected) => {
        const writtenDates = ["10", "11", "14", "15", "17", "18", "21", "22", "23"].map((day) => `2026-12-${day}`);
        const assignment = {
            ...createAssignment(1, "sent"),
            startDate: "2026-12-10",
            endDate: "2026-12-29",
            totalSessions: 12,
            sessions: writtenDates.map((serviceDate, index) => ({
                ...createSession(index + 1),
                serviceDate,
                locked: true,
                submittedAt: `${serviceDate}T10:00:00Z`,
                updatedAt: `${serviceDate}T10:00:00Z`,
            })),
        };
        const scheduleProjection = blocked ? {
            entries: [...writtenDates, "2026-12-24", "2026-12-28", "2026-12-29"].map((date, index) =>
                createPlannedSession(index + 1, date)),
            blockingReasons: [{ code: "INVALID_SCHEDULE_VECTOR", message: "Invalid schedule" }],
        } : undefined;

        render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={{ assignments: [assignment], scheduleProjection }}
                clientId={100}
                isLoading={false}
                isError={false}
                serviceDays={{ saturday, sunday: false, holiday: false }}
            />,
        );

        for (const [index, label] of expected.entries()) {
            const row = screen.getByRole("button", { name: new RegExp(`\\b${index + 10}회차`) });
            expect(row.querySelector('[data-slot="revised-date"]')?.textContent).toBe(label);
        }
    });

    it("uses revised projected dates for the missing-record threshold", () => {
        jest.spyOn(Date, "now").mockReturnValue(new Date("2026-09-08T17:59:59+09:00").getTime());
        const assignment = {
            ...createAssignment(7, "sent"),
            startDate: "2026-09-01T00:00:00.000Z",
            endDate: "2026-09-09T00:00:00.000Z",
            totalSessions: 2,
        };

        render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={{
                    assignments: [assignment],
                    scheduleProjection: {
                        entries: [
                            createPlannedSession(1, "2026-09-07", "2026-09-01", 7),
                            createPlannedSession(2, "2026-09-08", "2026-09-02", 7),
                        ],
                        blockingReasons: [],
                    },
                }}
                clientId={100}
                isLoading={false}
                isError={false}
            />,
        );

        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("does not infer legacy dates when the authoritative projection is blocked", () => {
        jest.spyOn(Date, "now").mockReturnValue(new Date("2026-07-04T18:00:00+09:00").getTime());
        const assignment = {
            ...createAssignment(1, "sent"),
            endDate: "2026-07-02T00:00:00.000Z",
            totalSessions: 2,
        };

        render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={{
                    assignments: [assignment],
                    scheduleProjection: {
                        // A stale response must remain fail-closed even if it
                        // includes entries alongside its blocker.
                        entries: [createPlannedSession(1, "2026-07-01")],
                        blockingReasons: [{
                            code: "INVALID_SCHEDULE_VECTOR",
                            message: "서비스 예정 회차 근거를 확인할 수 없습니다.",
                        }],
                    },
                }}
                clientId={100}
                isLoading={false}
                isError={false}
            />,
        );

        expect(screen.getByText("예정 회차를 확인할 수 없습니다.")).toBeInTheDocument();
        expect(screen.getAllByText("날짜 미정")).toHaveLength(2);
        expect(screen.queryByText("예정일 2026.07.02")).not.toBeInTheDocument();
        expect(screen.queryByText("제공기록지 작성 확인이 필요해요")).not.toBeInTheDocument();
    });

    it("shows grouped Korean reasons instead of the backend's per-session English messages", () => {
        const assignment = { ...createAssignment(1, "sent"), totalSessions: 15 };

        render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={{
                    assignments: [assignment],
                    scheduleProjection: {
                        entries: [],
                        blockingReasons: Array.from({ length: 15 }, (_, index) => ({
                            code: "MISSING_ASSIGNMENT_PROVENANCE",
                            message: `Session ${index + 1} has no uniquely-owned service-record assignment`,
                            sessionIndex: index + 1,
                        })),
                    },
                }}
                clientId={100}
                isLoading={false}
                isError={false}
            />,
        );

        expect(screen.getByText("예정 회차를 확인할 수 없습니다.")).toBeInTheDocument();
        expect(screen.getByText("담당 제공인력 배정 정보를 찾을 수 없어요 (1–15회차)")).toBeInTheDocument();
        expect(screen.queryByText(/uniquely-owned/)).not.toBeInTheDocument();
    });

    it("shows an alert from 18:00 KST on the second service date when sessions one and two are unwritten", () => {
        jest.spyOn(Date, "now").mockReturnValue(new Date("2026-07-02T18:00:00+09:00").getTime());
        const assignment = {
            ...createAssignment(1, "sent"),
            endDate: "2026-07-02T00:00:00.000Z",
            totalSessions: 2,
        };

        const { container } = render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={{ assignments: [assignment] }}
                clientId={100}
                isLoading={false}
                isError={false}
            />,
        );

        expect(screen.getByRole("alert")).toHaveTextContent("제공기록지 작성 확인이 필요해요");
        expect(screen.getByRole("alert")).toHaveTextContent(
            "2회차 서비스 제공일 오후 6시가 지났지만 1·2회차 제공기록이 작성되지 않았어요",
        );
        expect(
            container.querySelector(`[data-component="${TEST_COMPONENT}_sessions_missing-record-alert"]`),
        ).toBeInTheDocument();
    });

    it("reveals the missing-record alert at 18:00 KST while the service-record tab stays open", () => {
        jest.useFakeTimers();
        jest.setSystemTime(new Date("2026-07-02T17:59:59+09:00"));
        const assignment = {
            ...createAssignment(1, "sent"),
            endDate: "2026-07-02T00:00:00.000Z",
            totalSessions: 2,
        };

        render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={{ assignments: [assignment] }}
                clientId={100}
                isLoading={false}
                isError={false}
            />,
        );

        expect(screen.queryByRole("alert")).not.toBeInTheDocument();

        act(() => {
            jest.advanceTimersByTime(1_000);
        });

        expect(screen.getByRole("alert")).toHaveTextContent("제공기록지 작성 확인이 필요해요");
    });

    it.each([1, 2])(
        "keeps the missing-record alert hidden when session %s already has a record",
        (sessionIndex) => {
            jest.spyOn(Date, "now").mockReturnValue(new Date("2026-07-02T18:00:00+09:00").getTime());
            const assignment = {
                ...createAssignment(1, "sent"),
                endDate: "2026-07-02T00:00:00.000Z",
                totalSessions: 2,
                sessions: [createSession(sessionIndex)],
            };

            render(
                <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                    overview={{ assignments: [assignment] }}
                    clientId={100}
                    isLoading={false}
                    isError={false}
                />,
            );

            expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        },
    );

    it("keeps the missing-record alert hidden for replaced assignments when the active assignment is written", () => {
        jest.spyOn(Date, "now").mockReturnValue(new Date("2026-07-02T18:00:00+09:00").getTime());
        const replacedAssignment = {
            ...createAssignment(1, "sent"),
            endDate: "2026-07-02T00:00:00.000Z",
            totalSessions: 2,
            replaced: true,
        };
        const activeAssignment = {
            ...createAssignment(2, "sent"),
            endDate: "2026-07-02T00:00:00.000Z",
            totalSessions: 2,
            sessions: [createSession(1)],
        };

        render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={{ assignments: [replacedAssignment, activeAssignment] }}
                clientId={100}
                isLoading={false}
                isError={false}
            />,
        );

        expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });

    it("shows one missing-record alert for the active assignment when replaced and active assignments are unwritten", () => {
        jest.spyOn(Date, "now").mockReturnValue(new Date("2026-07-02T18:00:00+09:00").getTime());
        const replacedAssignment = {
            ...createAssignment(1, "sent"),
            endDate: "2026-07-02T00:00:00.000Z",
            totalSessions: 2,
            replaced: true,
        };
        const activeAssignment = {
            ...createAssignment(2, "sent"),
            endDate: "2026-07-02T00:00:00.000Z",
            totalSessions: 2,
        };

        render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={{ assignments: [replacedAssignment, activeAssignment] }}
                clientId={100}
                isLoading={false}
                isError={false}
            />,
        );

        expect(screen.getAllByRole("alert")).toHaveLength(1);
    });

    describe("period mismatch", () => {
        function overviewFor(sessions: ServiceRecordSession[]): ServiceRecordOverview {
            return {
                assignments: [createAssignment(1, "none")],
                record: createCaseRecord("case-1", sessions),
            };
        }
        function session(index: number, date: string, keptAt: string | null = null): ServiceRecordSession {
            return { ...createSession(index), serviceDate: `${date}T00:00:00.000Z`, locked: true, periodMismatchKeptAt: keptAt };
        }
        function tab(overview: ServiceRecordOverview) {
            return <ClientServiceRecordsTab data-component={TEST_COMPONENT} overview={overview} clientId={100} isLoading={false} isError={false} />;
        }
        const title = "서비스 기간 밖에 기록된 회차가 있어요";

        it.each([
            ["2026-08-10", 1, false, false],
            ["2026-08-20", 1, false, false],
            ["2026-08-03", 1, true, false],
            ["2026-08-27", 1, true, false],
            ["2026-08-02", 1, false, true],
            ["2026-08-28", 1, false, true],
            ["2026-07-01", 1, false, true],
            ["2026-08-15", 7, false, true],
        ])("partitions %s index %s (badge=%s legacy=%s)", (date, index, badge, legacy) => {
            const { container } = render(tab(overviewFor([session(index, date)])));
            const main = container.querySelector(`[data-component="${TEST_COMPONENT}_sessions"]`)!;
            const outside = container.querySelector(`[data-component="${TEST_COMPONENT}_out-of-period-sessions"]`);
            expect(Boolean(outside)).toBe(legacy);
            expect(within(main as HTMLElement).queryByText("기간 밖") !== null).toBe(badge);
            expect(screen.queryByText(title) !== null).toBe(badge);
            expect(legacy ? outside : main).toHaveTextContent(`${index}회차 · ${date.replaceAll("-", ".")}`);
        });

        it("does not flag a session 8 days outside the period in the client records view", () => {
            render(tab(overviewFor([session(1, "2026-08-28")])));
            expect(screen.queryByText(title)).not.toBeInTheDocument();
            expect(screen.queryByText("기간 밖")).not.toBeInTheDocument();
            expect(screen.getByText(/1회차 · 2026.08.28/)).toBeInTheDocument();
        });

        it.each([
            [[session(1, "2026-08-07")], "고객 정보의 서비스 시작일을 2026.08.07로 바꿀까요?"],
            [[session(1, "2026-08-23")], "고객 정보의 서비스 종료일을 2026.08.23으로 바꿀까요?"],
            [[session(3, "2026-08-23"), session(1, "2026-08-07"), session(2, "2026-08-05")], "고객 정보의 서비스 시작일을 2026.08.05로, 종료일을 2026.08.23으로 바꿀까요?"],
        ])("describes only the unkept dates and proposes their extremes", (sessions, question) => {
            render(tab(overviewFor(sessions)));
            const alert = screen.getByText(title).closest('[role="alert"]')!;
            expect(within(alert as HTMLElement).getByText(question)).toBeInTheDocument();
            const lines = [...alert.querySelectorAll("p")].map((line) => line.textContent);
            expect(lines[0]).toContain("1회차 서비스 제공일");
            for (const item of sessions) {
                expect(lines).toContain(`${item.sessionIndex}회차 서비스 제공일(${item.serviceDate.slice(0, 10).replaceAll("-", ".")})이 고객의 서비스 기간(2026.08.10 ~ 2026.08.20)보다 ${item.serviceDate.slice(0, 10) < "2026-08-10" ? "앞이에요." : "뒤예요."}`);
            }
        });

        function decemberOverview(sessions: ServiceRecordSession[], plan: { plannedEndDate?: string | null } = {}): ServiceRecordOverview {
            return {
                assignments: [createAssignment(1, "none")],
                record: { ...createCaseRecord("case-1", sessions), startDate: "2026-12-01", endDate: "2026-12-07", ...plan },
            };
        }

        it("proposes the later planned end without changing the submitted session line", () => {
            render(tab(decemberOverview([session(1, "2026-12-08")], { plannedEndDate: "2026-12-16" })));
            const alert = within(screen.getByText(title).closest<HTMLElement>('[role="alert"]')!);
            expect(alert.getByText("고객 정보의 서비스 종료일을 2026.12.16으로 바꿀까요?")).toBeInTheDocument();
            expect(alert.queryByText("고객 정보의 서비스 종료일을 2026.12.08로 바꿀까요?")).not.toBeInTheDocument();
            expect(alert.getByText("1회차 서비스 제공일(2026.12.08)이 고객의 서비스 기간(2026.12.01 ~ 2026.12.07)보다 뒤예요.")).toBeInTheDocument();
        });

        it.each([
            { plan: { plannedEndDate: "2026-12-09" }, state: "earlier than the latest session" },
            { plan: { plannedEndDate: null }, state: "null" },
            { plan: {}, state: "absent" },
        ])("uses the latest submitted date when the planned end is $state", ({ plan }) => {
            render(tab(decemberOverview([session(1, "2026-12-10"), session(2, "2026-12-08")], plan)));
            expect(screen.getByText("고객 정보의 서비스 종료일을 2026.12.10으로 바꿀까요?")).toBeInTheDocument();
        });

        it.each([
            ["2026-12-16", "고객 정보의 서비스 시작일을 2026.11.30으로, 종료일을 2026.12.16으로 바꿀까요?"],
            ["2026-12-07", "고객 정보의 서비스 시작일을 2026.11.30으로 바꿀까요?"],
            ["2026-12-04", "고객 정보의 서비스 시작일을 2026.11.30으로 바꿀까요?"],
        ])("uses the planned end %s only if it extends the period when all mismatches are early", (plannedEndDate, question) => {
            render(tab(decemberOverview([session(1, "2026-11-30")], { plannedEndDate })));
            expect(screen.getByText(question)).toBeInTheDocument();
        });

        it("does not show the notice for a planned end with only in-period or kept sessions", () => {
            render(tab(decemberOverview([
                session(1, "2026-12-04"),
                session(2, "2026-12-08", "2026-12-09T00:00:00Z"),
            ], { plannedEndDate: "2026-12-16" })));
            expect(screen.queryByText(title)).not.toBeInTheDocument();
            expect(screen.queryByRole("button", { name: "유지" })).not.toBeInTheDocument();
            expect(screen.queryByRole("button", { name: "변경" })).not.toBeInTheDocument();
        });

        it.each(["FINALIZATION_FAILED", "DOCUMENTS_CREATED", "COMPLETED"])(
            "shows mismatch actions for a finalized %s case",
            (status) => {
                const overview = overviewFor([session(1, "2026-08-07")]);
                overview.record!.status = status;
                render(tab(overview));

                expect(screen.getByText(title)).toBeInTheDocument();
                expect(screen.getByRole("button", { name: "유지" })).toBeInTheDocument();
                expect(screen.getByRole("button", { name: "변경" })).toBeInTheDocument();
            },
        );

        it.each(["FINALIZING"])(
            "hides mismatch actions for %s while keeping the out-of-period mark",
            (status) => {
                const overview = overviewFor([session(1, "2026-08-07")]);
                overview.record!.status = status;
                render(tab(overview));

                expect(screen.queryByText(title)).not.toBeInTheDocument();
                expect(screen.queryByText(/1회차 서비스 제공일/)).not.toBeInTheDocument();
                expect(screen.queryByText(/고객 정보의 서비스 시작일을/)).not.toBeInTheDocument();
                expect(screen.queryByRole("button", { name: "유지" })).not.toBeInTheDocument();
                expect(screen.queryByRole("button", { name: "변경" })).not.toBeInTheDocument();
                expect(screen.getByText("기간 밖")).toBeInTheDocument();
            },
        );

        it("shows mismatch actions for an IN_PROGRESS case", () => {
            render(tab(overviewFor([session(1, "2026-08-07")])));

            expect(screen.getByText(title)).toBeInTheDocument();
            expect(screen.getByRole("button", { name: "유지" })).toBeInTheDocument();
            expect(screen.getByRole("button", { name: "변경" })).toBeInTheDocument();
        });

        it("keeps the badge but hides the alert for kept sessions", () => {
            render(tab(overviewFor([session(1, "2026-08-07", "2026-08-08T00:00:00Z")])));
            expect(screen.getByText("기간 밖")).toBeInTheDocument();
            expect(screen.queryByText(title)).not.toBeInTheDocument();
            expect(screen.queryByRole("button", { name: "유지" })).not.toBeInTheDocument();
        });

        it("ignores drafts, missing periods, and assignment-only records for mismatch UI", () => {
            const overview = overviewFor([{ ...session(1, "2026-08-07"), locked: false }]);
            const { rerender } = render(tab(overview));
            expect(screen.queryByText("기간 밖")).not.toBeInTheDocument();
            overview.record!.sessions = [session(1, "2026-08-07")];
            overview.record!.startDate = null;
            rerender(tab(overview));
            expect(screen.queryByText(title)).not.toBeInTheDocument();
            overview.record!.startDate = "2026-08-10";
            overview.record!.endDate = null;
            rerender(tab(overview));
            expect(screen.queryByText(title)).not.toBeInTheDocument();
            rerender(tab({ assignments: [{ ...createAssignment(1, "none"), sessions: [session(1, "2026-06-30")] }] }));
            expect(screen.queryByText("기간 밖")).not.toBeInTheDocument();
            expect(screen.queryByText(title)).not.toBeInTheDocument();
        });

        it("keeps all and only unkept mismatch indexes, then retains badges after refresh", async () => {
            mockKeepPeriod.mockResolvedValue({ keptSessionIndexes: [1, 3] });
            const overview = overviewFor([session(3, "2026-08-23"), session(2, "2026-08-05", "kept"), session(1, "2026-08-07")]);
            const { rerender } = render(tab(overview));
            expect(screen.getByText("고객 정보의 서비스 시작일을 2026.08.07로, 종료일을 2026.08.23으로 바꿀까요?")).toBeInTheDocument();
            fireEvent.click(screen.getByRole("button", { name: "유지" }));
            await waitFor(() => expect(mockKeepPeriod).toHaveBeenCalledWith({ clientId: 100, sessionIndexes: [1, 3] }));
            await waitFor(() => expect(screen.getByRole("button", { name: "유지" })).toBeEnabled());
            rerender(tab(overviewFor(overview.record!.sessions.map((item) => ({ ...item, periodMismatchKeptAt: "2026-08-08T00:00:00Z" })))));
            expect(screen.queryByText(title)).not.toBeInTheDocument();
            expect(screen.getAllByText("기간 밖")).toHaveLength(3);
        });

        it.each([
            ["2026-08-07", "2026-08-20", "서비스 시작일을 2026.08.07로 바꿨어요"],
            ["2026-08-10", "2026-08-23", "서비스 종료일을 2026.08.23으로 바꿨어요"],
            ["2026-08-07", "2026-08-23", "서비스 시작일과 종료일을 바꿨어요"],
        ])("uses the fit response for toast (%s – %s)", async (startDate, endDate, description) => {
            mockFitPeriod.mockResolvedValue({ startDate, endDate });
            const overview = overviewFor([session(1, "2026-08-07")]);
            const { rerender } = render(tab(overview));
            fireEvent.click(screen.getByRole("button", { name: "변경" }));
            await waitFor(() => expect(toast).toHaveBeenCalledWith({ variant: "success", description }));
            expect(mockFitPeriod).toHaveBeenCalledWith({ clientId: 100 });
            // A refetched case whose period covers the date has neither warning nor badge.
            rerender(tab({ ...overview, record: { ...overview.record!, startDate: "2026-08-07" } }));
            expect(screen.queryByText(title)).not.toBeInTheDocument();
            expect(screen.queryByText("기간 밖")).not.toBeInTheDocument();
        });

        it.each([
            { startDate: null, endDate: null },
            { startDate: null, endDate: "2026-08-23" },
            { startDate: "2026-08-07", endDate: null },
        ])("does not toast for an open fit period %j", async (result) => {
            mockFitPeriod.mockResolvedValue(result);
            render(tab(overviewFor([session(1, "2026-08-07")])));
            fireEvent.click(screen.getByRole("button", { name: "변경" }));
            await waitFor(() => expect(mockFitPeriod).toHaveBeenCalledWith({ clientId: 100 }));
            await waitFor(() => expect(screen.getByRole("button", { name: "변경" })).toBeEnabled());
            expect(toast).not.toHaveBeenCalled();
        });

        it("does not claim a period change when fit returns unchanged dates", async () => {
            mockFitPeriod.mockResolvedValue({ startDate: "2026-08-10", endDate: "2026-08-20" });
            render(tab(overviewFor([session(1, "2026-08-07")])));
            fireEvent.click(screen.getByRole("button", { name: "변경" }));
            await waitFor(() => expect(screen.getByRole("button", { name: "변경" })).toBeEnabled());
            expect(toast).not.toHaveBeenCalled();
        });

        it.each(["유지", "변경"])("disables both actions during %s and preserves the alert on failure", async (label) => {
            let reject!: (error: Error) => void;
            const mutation = label === "유지" ? mockKeepPeriod : mockFitPeriod;
            mutation.mockImplementation(() => new Promise((_, fail) => { reject = fail; }));
            render(tab(overviewFor([session(1, "2026-08-07")])));
            fireEvent.click(screen.getByRole("button", { name: label }));
            expect(screen.getByRole("button", { name: "유지" })).toBeDisabled();
            expect(screen.getByRole("button", { name: "변경" })).toBeDisabled();
            await act(async () => reject(new Error("private transport detail")));
            expect(toast).toHaveBeenCalledWith({ variant: "destructive", description: "서비스 기간 처리에 실패했어요" });
            expect(screen.getByText(title)).toBeInTheDocument();
            expect(screen.getByRole("button", { name: label })).toBeEnabled();
        });

        it("shows a registered conflict message and leaves the warning available", async () => {
            const problem = createProblemDetails({ code: "EMPLOYEE_SCHEDULE_OVERLAP", requestId: "req-period", outcome: "NOT_APPLIED" });
            mockFitPeriod.mockRejectedValue({ response: { status: 409, data: problem } });
            render(tab(overviewFor([session(1, "2026-08-07")])));
            fireEvent.click(screen.getByRole("button", { name: "변경" }));
            await waitFor(() => expect(toast).toHaveBeenCalledWith({ variant: "destructive", description: "같은 고객의 활성 일정과 기간이 겹쳐요." }));
            expect(screen.getByText(title)).toBeInTheDocument();
        });

        it("disables both actions while a mutation hook remains pending during refetch", () => {
            mockPeriodPending = true;
            render(tab(overviewFor([session(1, "2026-08-07")])));
            expect(screen.getByRole("button", { name: "유지" })).toBeDisabled();
            expect(screen.getByRole("button", { name: "변경" })).toBeDisabled();
        });

        it("hides mutation controls for lower branch roles while leaving the warning visible", () => {
            mockUseGetAuthUser.mockReturnValue({ data: { role: "admin", branchRole: "user" } });
            render(tab(overviewFor([session(1, "2026-08-07")])));
            expect(screen.getByText(title)).toBeInTheDocument();
            expect(screen.queryByRole("button", { name: "유지" })).not.toBeInTheDocument();
            expect(screen.queryByRole("button", { name: "변경" })).not.toBeInTheDocument();
        });
    });

    it("shows actual-period slots separately from preserved outside-period records", () => {
        const assignment = createAssignment(1, "none");
        const outsideSession: ServiceRecordSession = {
            sessionIndex: 7,
            serviceDate: "2026-08-11T00:00:00.000Z",
            locked: false,
            submittedAt: null,
            updatedAt: "2026-08-10T10:00:00.000Z",
            answers: {},
            etcService: null,
            notes: null,
            paymentConfirmed: false,
            hasMomApproval: false,
        };
        const overview: ServiceRecordOverview = {
            record: {
                id: "case-1",
                status: "IN_PROGRESS",
                startDate: "2026-08-03T00:00:00.000Z",
                endDate: "2026-08-10T00:00:00.000Z",
                totalSessions: 6,
                completedAt: null,
                finalizationDueAt: "2026-08-10T20:00:00+09:00",
                finalizedAt: null,
                documentsCompletedAt: null,
                lastError: null,
                header: null,
                sessions: [outsideSession, {
                    ...createSession(1),
                    locked: true,
                    serviceDate: "2026-08-02T00:00:00.000Z",
                }],
                signatureDocs: [],
            },
            assignments: [assignment],
        };

        const { container } = render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={overview}
                clientId={100}
                isLoading={false}
                isError={false}
            />,
        );

        expect(
            container.querySelector(`[data-component="${TEST_COMPONENT}_sessions"]`),
        ).toHaveTextContent("1/6 제출완료");
        expect(screen.getByText("기간 밖")).toBeInTheDocument();
        expect(screen.getAllByText("기간 외 기록")).toHaveLength(2);
        expect(screen.getByText(/7회차 · 2026.08.11/)).toBeInTheDocument();
        expect(screen.getAllByText(/^예정 /).map((label) => label.textContent)).toEqual([
            "예정 2026.08.03", "예정 2026.08.04", "예정 2026.08.05", "예정 2026.08.06", "예정 2026.08.07",
        ]);
        expect(
            container.querySelector(`[data-component="${TEST_COMPONENT}_out-of-period-sessions"]`),
        ).toBeInTheDocument();
    });

    it("keeps saved overflow records visible when legacy period dates are missing", () => {
        const overflowSession: ServiceRecordSession = {
            sessionIndex: 2,
            serviceDate: "2026-08-04T00:00:00.000Z",
            locked: false,
            submittedAt: null,
            updatedAt: "2026-08-04T10:00:00.000Z",
            answers: {},
            etcService: null,
            notes: null,
            paymentConfirmed: false,
            hasMomApproval: false,
        };
        const overview: ServiceRecordOverview = {
            record: {
                id: "case-without-dates",
                status: "IN_PROGRESS",
                startDate: null,
                endDate: null,
                totalSessions: 1,
                completedAt: null,
                finalizationDueAt: null,
                finalizedAt: null,
                documentsCompletedAt: null,
                lastError: null,
                header: null,
                sessions: [overflowSession],
                signatureDocs: [],
            },
            assignments: [createAssignment(1, "none")],
        };

        render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={overview}
                clientId={100}
                isLoading={false}
                isError={false}
            />,
        );

        expect(screen.getAllByText("기간 외 기록")).toHaveLength(2);
        expect(screen.getByText(/2회차 · 2026.08.04/)).toBeInTheDocument();
    });

    it("opens unsubmitted sessions with empty detail values", () => {
        const assignment = createAssignment(1, "none");
        const { container } = render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={{ assignments: [assignment] }}
                clientId={100}
                isLoading={false}
                isError={false}
            />,
        );

        const trigger = screen.getByRole("button", { name: /1회차/ });
        expect(trigger).toHaveAttribute("aria-expanded", "false");

        fireEvent.click(trigger);

        expect(trigger).toHaveAttribute("aria-expanded", "true");
        expect(screen.getByText("산모 기록")).toBeInTheDocument();
        expect(screen.getByText("신생아 기록")).toBeInTheDocument();
        expect(screen.getByText("서비스 기록")).toBeInTheDocument();
        expect(screen.getByText("산모 서명")).toBeInTheDocument();
        const detail = container.querySelector(
            `[data-component="${TEST_COMPONENT}_sessions_list_row_detail"]`,
        );
        expect(detail).toBeInTheDocument();
        const motherSectionMarker = screen.getByText("산모 기록").querySelector("span");
        expect(motherSectionMarker).toHaveClass("bg-v3-purple");
        expect(motherSectionMarker).not.toHaveClass("bg-v3-burgundy");
        const emptyValues = detail!.querySelectorAll(
            `[data-component="${TEST_COMPONENT}_sessions_list_row_detail_field_empty-value"]`,
        );
        expect(emptyValues.length).toBeGreaterThan(0);
        expect(Array.from(emptyValues).every((value) => value.textContent === "-")).toBe(true);
    });

    it("renders one continuous client record across provider replacements", () => {
        const first = { ...createAssignment(1, "sent"), replaced: true };
        const second = createAssignment(2, "sent");
        const overview: ServiceRecordOverview = {
            record: {
                id: "case-1",
                status: "IN_PROGRESS",
                startDate: "2026-07-01T00:00:00.000Z",
                endDate: "2026-07-10T00:00:00.000Z",
                totalSessions: 2,
                completedAt: null,
                finalizationDueAt: "2026-07-10T20:00:00+09:00",
                finalizedAt: null,
                documentsCompletedAt: null,
                lastError: null,
                header: {
                    momName: "산모",
                    momBirth: "960414",
                    babyName: "신생아",
                    babyBirth: "260626",
                    deliveryType: "자연분만",
                    babyWeight: "2.6",
                    createdAt: "2026-07-01T09:00:00.000Z",
                    updatedAt: "2026-07-01T09:00:00.000Z",
                },
                sessions: [
                    {
                        sessionIndex: 1,
                        serviceDate: "2026-07-01T00:00:00.000Z",
                        locked: true,
                        submittedAt: "2026-07-01T10:00:00.000Z",
                        updatedAt: "2026-07-01T10:00:00.000Z",
                        answers: {
                            perineum: ["이상없음"],
                            sitzBath: "실시",
                        },
                        etcService: null,
                        notes: null,
                        paymentConfirmed: true,
                        hasMomApproval: true,
                        employeeName: "제공1",
                        formVersion: 1,
                    },
                    {
                        sessionIndex: 2,
                        serviceDate: "2026-07-02T00:00:00.000Z",
                        locked: false,
                        submittedAt: null,
                        updatedAt: "2026-07-02T10:00:00.000Z",
                        answers: {},
                        etcService: null,
                        notes: null,
                        paymentConfirmed: false,
                        hasMomApproval: false,
                        employeeName: "제공2",
                        formVersion: 1,
                    },
                ],
                signatureDocs: [],
            },
            assignments: [first, second],
        };

        const { container } = render(
            <ClientServiceRecordsTab data-component={TEST_COMPONENT}
                overview={overview}
                clientId={100}
                isLoading={false}
                isError={false}
            />,
        );

        expect(screen.getAllByText("제공기록지 작성 링크")).toHaveLength(1);
        expect(screen.getAllByText("서비스 기본정보")).toHaveLength(1);
        expect(screen.getAllByText("회차별 제공기록")).toHaveLength(1);
        expect(screen.getByText("제공인력 배정 이력")).toBeInTheDocument();
        expect(screen.getByText(/1회차 ·/)).toBeInTheDocument();
        expect(screen.getByText(/2회차 ·/)).toBeInTheDocument();
        expect(screen.queryByText("계약 회차를 누르면 기록 상세가 열립니다")).not.toBeInTheDocument();
        expect(
            container.querySelector(`[data-component="${TEST_COMPONENT}_progress"]`),
        ).not.toBeInTheDocument();

        const overviewGrid = container.querySelector<HTMLElement>(
            `[data-component="${TEST_COMPONENT}_overview-grid"]`,
        );
        expect(overviewGrid).toHaveClass(
            "grid",
            "grid-cols-1",
            "items-stretch",
            "lg:grid-cols-3",
            "[&>*]:content-start",
        );

        const overviewCards = Array.from(overviewGrid!.children) as HTMLElement[];
        expect(overviewCards).toHaveLength(3);
        expect(overviewCards[0]).toHaveTextContent("제공기록지 진행 상태");
        expect(overviewCards[0]).toHaveTextContent("전자문서 생성-");
        expect(overviewCards[1]).toHaveTextContent("서비스 기본정보");
        expect(overviewCards[1]).toHaveTextContent("1996.04.14");
        expect(overviewCards[2]).toHaveTextContent("제공기록지 작성 링크");
        expect(container).not.toHaveTextContent("양식 v1");
        expect(container).not.toHaveTextContent("제출 시점의 양식 스냅샷");
        expect(
            overviewCards[2].querySelector(
                `[data-component="${TEST_COMPONENT}_overview-grid_link-card_head_caption"]`,
            ),
        ).not.toBeInTheDocument();
        expect(overviewCards[2].querySelectorAll(`[data-component="${TEST_COMPONENT}_overview-grid_link-card_row"]`)).toHaveLength(4);
        expect(overviewCards[2]).toHaveTextContent("제공인력 이름");
        expect(overviewCards[2]).toHaveTextContent("제공인력 연락처");
        // The stored value is a country-code prefixed raw string; the row must show the canonical form.
        expect(overviewCards[2]).toHaveTextContent("010-1234-5678");
        expect(overviewCards[2]).toHaveTextContent("메시지 최근 발송");
        expect(overviewCards[2]).toHaveTextContent("제공기록지 본인 인증");
        expect(overviewCards[2]).toHaveTextContent("완료");
        expect(overviewCards[2]).not.toHaveTextContent("링크 만료");
        const resendButton = screen.getByRole("button", { name: "메시지 재전송" });
        expect(resendButton).toHaveClass("w-full");
        expect(resendButton).toHaveAttribute("data-variant", "positive");
        expect(overviewCards[2]).not.toHaveTextContent("기존 링크가 그대로 전송됩니다.");
        expect(overviewCards[0].querySelector(`[data-component="${TEST_COMPONENT}_overview-grid_status-card_row"] > span`)).toHaveClass(
            "text-[calc(12px*var(--glint-ui-scale,1))]",
        );
        expect(overviewCards[0].querySelector('[data-slot="status-badge"]')).not.toBeInTheDocument();
        expect(
            overviewCards[1].querySelector(
                `[data-component="${TEST_COMPONENT}_overview-grid_header-card_head_title-row"] [data-slot="status-badge"]`,
            ),
        ).not.toBeInTheDocument();
        expect(
            overviewCards[2].querySelector(
                `[data-component="${TEST_COMPONENT}_overview-grid_link-card_head_title-row"] [data-slot="status-badge"]`,
            ),
        ).not.toBeInTheDocument();
        const sessionDetail = container.querySelector<HTMLElement>(
            `[data-component="${TEST_COMPONENT}_sessions_list_row_detail"]`,
        );
        expect(sessionDetail).toBeInTheDocument();
        const sessionValues = sessionDetail!.querySelectorAll(
            `[data-component="${TEST_COMPONENT}_sessions_list_row_detail_field_value"]`,
        );
        expect(sessionValues.length).toBeGreaterThan(0);
        sessionValues.forEach((value) => {
            expect(value).toHaveClass(
                "text-[calc(12px*var(--glint-ui-scale,1))]",
                "font-medium",
                "text-v3-dark",
            );
        });
        expect(within(sessionDetail!).getByText("이상없음")).not.toHaveClass("rounded-[8px]");
        expect(within(sessionDetail!).getByText("이상없음")).not.toHaveClass("bg-v3-dim-white");
        expect(within(sessionDetail!).getByText("실시")).not.toHaveClass("rounded-[8px]");
        expect(within(sessionDetail!).getByText("실시")).not.toHaveClass("bg-v3-primary-light");
        expect(sessionDetail).not.toHaveTextContent("✓");
        expect(within(sessionDetail!).getByText("완료")).not.toHaveClass("text-v3-green");
        expect(within(sessionDetail!).getByText("서명함")).not.toHaveClass("text-v3-green");
        const headerCaption = overviewCards[1].querySelector<HTMLElement>(
            `[data-component="${TEST_COMPONENT}_overview-grid_header-card_body_caption"]`,
        );
        expect(headerCaption).toHaveClass("mt-auto", "text-right");
        expect(
            overviewCards[1].querySelector(
                `[data-component="${TEST_COMPONENT}_overview-grid_header-card_head"] [data-component="${TEST_COMPONENT}_overview-grid_header-card_body_caption"]`,
            ),
        ).not.toBeInTheDocument();
    });

    describe("link validity until the record is complete", () => {
        function assignmentWithToken(validUntilRecordComplete?: boolean) {
            const assignment = createAssignment(1, "sent");
            assignment.link.token = {
                ...assignment.link.token!,
                // The link's date has passed, but the server keeps it active until the record is complete.
                expiresAt: "2026-06-01T20:00:00+09:00",
                ...(validUntilRecordComplete === undefined ? {} : { validUntilRecordComplete }),
            };
            return assignment;
        }
        function renderCard(layout: "desktop" | "mobile", assignment: ServiceRecordAssignment) {
            return render(<ClientServiceRecordsTab data-component={TEST_COMPONENT}
                layout={layout} clientId={100} isLoading={false} isError={false}
                overview={{ assignments: [assignment] }} />);
        }
        const linkRowSelector = `[data-component="${TEST_COMPONENT}_overview-grid_link-card_row"]`;

        it("adds the 링크 유효 row to the desktop link card only when validUntilRecordComplete is true", () => {
            const { container } = renderCard("desktop", assignmentWithToken(true));

            const rows = container.querySelectorAll(linkRowSelector);
            expect(rows).toHaveLength(5);
            const validRow = screen.getByText("링크 유효").closest(linkRowSelector);
            expect(validRow).toHaveTextContent("기록지가 완성될 때까지 유효");
            expect(rows[4]).toBe(validRow);
            // The buttons stay.
            expect(screen.getByRole("button", { name: "메시지 재전송" })).toBeInTheDocument();
        });

        it.each([
            ["false", false],
            ["absent", undefined],
        ])("keeps the desktop link card unchanged when the value is %s", (_name, value) => {
            const { container } = renderCard("desktop", assignmentWithToken(value));

            expect(container.querySelectorAll(linkRowSelector)).toHaveLength(4);
            expect(screen.queryByText("링크 유효")).not.toBeInTheDocument();
            expect(screen.queryByText("기록지가 완성될 때까지 유효")).not.toBeInTheDocument();
        });

        it("replaces the past expiry date with 링크 유효 in the mobile layout and keeps 링크 만료 otherwise", () => {
            const { unmount } = renderCard("mobile", assignmentWithToken(true));
            expect(screen.getByText("링크 유효").closest("div")).toHaveTextContent("기록지가 완성될 때까지 유효");
            expect(screen.queryByText("링크 만료")).not.toBeInTheDocument();
            unmount();

            renderCard("mobile", assignmentWithToken(false));
            expect(screen.getByText("링크 만료").closest("div")).toHaveTextContent("2026.06.01 20:00");
            expect(screen.queryByText("링크 유효")).not.toBeInTheDocument();
        });
    });
});
