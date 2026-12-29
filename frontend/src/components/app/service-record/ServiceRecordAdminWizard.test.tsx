import { adminServiceRecordEditApi } from "@/features/service-records/api/admin-service-record-edit.api";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import { createKrBusinessDayCalendar, KR_BUILTIN_CALENDAR as KR_BUILTIN_CALENDAR_FOR_TEST, KR_BUILTIN_HOLIDAYS } from "@/lib/date/business-days";
import { subscribeServiceRecordCaseChanges } from "@/features/service-records/case-events";
import { publishServiceRecordRevisionSync } from "@/features/service-records/revision-sync";
import { AdminServiceRecordEditApiError } from "@/features/service-records/types";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import {
    DEFAULT_DAILY_ANSWERS,
    ServiceRecordWizard,
    getServiceRecordHeaderFieldError,
    type ServiceRecordWizardProps,
} from "@babyjamjam/service-record-ui";
import {
    buildAdminServiceRecordContext,
    buildAdminServiceRecordView,
    ServiceRecordAdminViewer,
    ServiceRecordAdminWizard,
    type AdminServiceRecordEditorOverview,
} from "./ServiceRecordAdminWizard";
import type { AdminServiceRecordEditChanges, AdminServiceRecordEditState } from "@/features/service-records/types";

jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("@/features/service-records/case-events", () => ({
    subscribeServiceRecordCaseChanges: jest.fn(() => () => undefined),
}));
jest.mock("@/features/service-records/revision-sync", () => ({
    ...jest.requireActual("@/features/service-records/revision-sync"),
    publishServiceRecordRevisionSync: jest.fn(),
}));
jest.mock("@babyjamjam/shared/utils/service-record-schedule", () => {
    const actual = jest.requireActual("@babyjamjam/shared/utils/service-record-schedule");
    return { ...actual, moveServiceRecordSessionDate: jest.fn(actual.moveServiceRecordSessionDate) };
});

function makeSession(
    sessionIndex: number,
    overrides: Record<string, unknown> = {},
): Record<string, unknown> {
    return {
        sessionIndex,
        serviceDate: `2026-07-${String(10 + sessionIndex).padStart(2, "0")}`,
        locked: false,
        submittedAt: null,
        updatedAt: "2026-07-01T00:00:00.000Z",
        answers: {
            perineum: ["이상없음"],
            breast: ["이상없음"],
            excretion: ["이상없음"],
            sitzBath: "실시",
            meals_meal: "3",
            meals_snack: "1",
            temperature_temp: "36.5",
            sleep: "잘 잠",
            breastFeeding_count: "3",
            formulaFeeding_count: "2",
            formulaFeeding_ml: "90",
            stool: "정상변",
            bath: "실시",
            etcService: "",
            notes: "",
            paymentConfirmed: true,
        },
        etcService: null,
        notes: null,
        paymentConfirmed: true,
        hasMomApproval: false,
        employeeId: null,
        employeeName: null,
        formVersion: 1,
        ...overrides,
    };
}

const header = {
    momName: "김산모",
    momBirth: "900101",
    babyName: "김아기",
    babyBirth: "260714",
    deliveryType: "자연분만",
    babyWeight: "3.2",
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
};

const assignment = (scheduleId: number, sessions: Record<string, unknown>[]) => ({
    scheduleId,
    startDate: "2026-07-10",
    endDate: "2026-07-14",
    replaced: false,
    employee: { id: scheduleId, name: `제공${scheduleId}`, phone: "010-0000-0000" },
    link: { status: "sent", scheduledFor: null, sentCount: 1, lastSentAt: null, token: null },
    header,
    totalSessions: 3,
    sessions,
    signatureDoc: null,
});

const overview = {
    record: {
        id: "case-1",
        status: "COMPLETED",
        startDate: "2026-07-10",
        endDate: "2026-07-14",
        totalSessions: 3,
        completedAt: "2026-07-14T00:00:00.000Z",
        finalizationDueAt: null,
        finalizedAt: "2026-07-15T00:00:00.000Z",
        documentsCompletedAt: null,
        lastError: null,
        header,
        sessions: [
            makeSession(1, {
                locked: true,
                submittedAt: "2026-07-11T01:00:00.000Z",
                hasMomApproval: true,
                clientSignature: "data:image/png;base64,stored-signature",
                clientSignedAt: "2026-07-11T01:00:00.000Z",
            }),
            makeSession(2, { serviceDate: "2025-01-15", locked: false }),
        ],
        signatureDocs: [],
    },
    assignments: [
        assignment(7, [
            makeSession(1, {
                serviceDate: "2026-07-12",
                employeeId: 7,
                employeeName: "대체 제공",
                clientSignature: "data:image/png;base64,supplemental-signature",
                clientSignedAt: "2026-07-12T01:00:00.000Z",
            }),
            makeSession(3, { serviceDate: "2026-07-13" }),
        ]),
    ],
} as unknown as AdminServiceRecordEditorOverview;

const windowOverview = (sessions: Record<string, unknown>[]) => ({
    ...overview,
    record: { ...overview.record, totalSessions: 5, sessions },
    assignments: [],
}) as unknown as AdminServiceRecordEditorOverview;

const plannedDates = [
    "2026-07-01",
    "2026-07-02",
    "2026-07-03",
    "2026-07-06",
    "2026-07-07",
    "2026-07-08",
    "2026-07-09",
    "2026-07-10",
    "2026-07-13",
    "2026-07-14",
    "2026-07-15",
    "2026-07-16",
    "2026-07-20",
];

const plannedOverview = {
    ...overview,
    scheduleProjection: {
        entries: plannedDates.map((serviceDate, index) => ({
            sessionIndex: index + 1,
            serviceDate,
            originalDate: serviceDate,
            assignmentId: "assignment-7",
            scheduleId: 7,
            employeeId: 7,
            provenanceVersion: "projection-1",
        })),
        blockingReasons: [],
    },
    record: {
        ...overview.record,
        totalSessions: 13,
    },
    assignments: overview.assignments.map((item) => ({ ...item, totalSessions: 13 })),
} as unknown as AdminServiceRecordEditorOverview;

function makeDraftState(
    changes: Record<string, unknown> = {},
    draftVersion = 1,
): AdminServiceRecordEditState {
    return {
        draft: {
            id: "draft-1",
            branchId: "branch-1",
            serviceRecordCaseId: "case-1",
            sourceCaseVersion: 1,
            sourceFingerprint: "source-1",
            sourceSnapshot: {},
            changes,
            draftVersion,
            status: "ACTIVE",
            createdByUserId: "admin-1",
            updatedByUserId: "admin-1",
            discardedByUserId: null,
            createdAt: "2026-07-01T00:00:00.000Z",
            updatedAt: "2026-07-01T00:00:00.000Z",
            discardedAt: null,
        },
        sourceChanged: false,
        sourceCaseVersion: 1,
        sourceFingerprint: "source-1",
    };
}

const confirmPreviewResponse = {
    previewId: "preview-confirm-1",
    draftId: "draft-1",
    draftVersion: 1,
    sourceCaseVersion: 1,
    sourceFingerprint: "source-1",
    requiredSessionCount: 3,
    calendarVersion: "kr-2026",
    before: {
        startDate: "2026-07-10",
        endDate: "2026-07-14",
        sessions: [1, 2, 3].map((sessionIndex) => ({
            sessionIndex,
            serviceDate: `2026-07-${String(9 + sessionIndex).padStart(2, "0")}`,
            originalDate: `2026-07-${String(9 + sessionIndex).padStart(2, "0")}`,
            assignmentId: "assignment-7",
            scheduleId: 7,
            employeeId: 7,
            provenanceVersion: "projection-1",
        })),
    },
    after: {
        startDate: "2026-07-10",
        endDate: "2026-07-14",
        sessions: [1, 2, 3].map((sessionIndex) => ({
            sessionIndex,
            serviceDate: `2026-07-${String(9 + sessionIndex).padStart(2, "0")}`,
            originalDate: `2026-07-${String(9 + sessionIndex).padStart(2, "0")}`,
            assignmentId: "assignment-7",
            scheduleId: 7,
            employeeId: 7,
            provenanceVersion: "projection-1",
        })),
    },
    provenance: [{
        assignmentId: "assignment-7",
        scheduleId: 7,
        employeeId: 7,
        startDate: "2026-07-10",
        endDate: "2026-07-14",
        provenanceVersion: "projection-1",
    }],
    contentChanges: { headerChanged: false, changedSessionIndexes: [1] },
    impactedAssignments: [],
    blockingReasons: [],
    signatureMetadata: { treatment: "preserve_existing", evidence: "observed", sessions: [] },
    documentScope: {
        evidence: "observed",
        serviceRecordSnapshot: { documentIds: ["doc-1"], snapshotVersion: 1, chunks: [] },
        currentRevision: { id: null, revisionNumber: null, formVersion: null },
        form: { version: 1 },
        contract: { currentDocumentId: "contract-1", stage: "in_progress" },
    },
};

const confirmResult = {
    status: "confirmed",
    caseId: "case-1",
    clientId: 42,
    draftId: "draft-1",
    draftVersion: 1,
    caseVersion: 2,
    revisionId: "revision-1",
    revisionNumber: 1,
    documentStatus: "waiting_for_completion",
    confirmedAt: "2026-09-08T01:02:03.000Z",
};

describe("service-record header validation", () => {
    const now = new Date("2026-09-18T00:00:00.000Z");

    it.each([
        ["momBirth", "2024-02-29", false],
        ["babyBirth", "2026-09-17", false],
        ["momBirth", "2026-02-30", true],
        ["babyBirth", "2024-02-290", true],
        ["babyBirth", "2026-09-19", true],
        ["momBirth", "240229", true],
    ] as const)("validates %s=%s with the strict ISO calendar contract", (key, value, invalid) => {
        const error = getServiceRecordHeaderFieldError(key, value, now);
        expect(Boolean(error)).toBe(invalid);
    });

    it.each([
        ["3.2", false],
        [".5", false],
        ["-1", true],
        ["0", true],
        ["0.0", true],
        ["NaN", true],
        ["Infinity", true],
        ["0x10", true],
        ["1e2", true],
    ] as const)("validates babyWeight=%s as a finite positive decimal", (value, invalid) => {
        const error = getServiceRecordHeaderFieldError("babyWeight", value, now);
        expect(Boolean(error)).toBe(invalid);
    });

    it("allows omitted partial values but rejects whitespace as a supplied birthday", () => {
        expect(getServiceRecordHeaderFieldError("momBirth", "", now)).toBeNull();
        expect(getServiceRecordHeaderFieldError("babyBirth", "   ", now)).not.toBeNull();
        expect(getServiceRecordHeaderFieldError("babyWeight", undefined, now)).toBeNull();
    });
});

describe("ServiceRecordAdminWizard", () => {
    it("keeps an assignment collision as a selectable supplemental record", () => {
        const view = buildAdminServiceRecordView(overview);
        expect(view.context.sessions.map((session) => session.sessionIndex)).toEqual([1, 3]);
        expect(view.supplementalSessions).toHaveLength(2);
        expect(view.supplementalSessions).toEqual(expect.arrayContaining([
            expect.objectContaining({
                sourceLabel: expect.stringContaining("배정 #7"),
                sessionIndex: 1,
            }),
            expect.objectContaining({
                sourceLabel: expect.stringContaining("기간 밖 보관회차"),
                sessionIndex: 2,
            }),
        ]));
        expect(view.supplementalSessions.find((item) => item.sessionIndex === 1)).toEqual(expect.objectContaining({
            sourceLabel: "배정 #7",
            sessionIndex: 1,
        }));
        expect(buildAdminServiceRecordContext(overview).sessions).toHaveLength(2);
    });

    it("keeps a legacy session beyond the canonical count as a labeled supplemental record", () => {
        const overviewWithLegacyRow = {
            ...overview,
            assignments: overview.assignments.map((item) => ({
                ...item,
                totalSessions: 15,
                sessions: [...item.sessions, makeSession(5, { serviceDate: "2026-07-20" })],
            })),
        } as AdminServiceRecordEditorOverview;

        const view = buildAdminServiceRecordView(overviewWithLegacyRow);

        expect(view.context.totalSessions).toBe(3);
        expect(view.context.sessions.map((session) => session.sessionIndex)).toEqual([1, 3]);
        expect(view.supplementalSessions).toEqual(expect.arrayContaining([
            expect.objectContaining({
                sessionIndex: 5,
                sourceLabel: expect.stringContaining("기간 밖 보관회차"),
            }),
        ]));

        const { container } = render(<ServiceRecordAdminWizard clientId="42" overview={overviewWithLegacyRow} />);
        fireEvent.click(screen.getByRole("button", { name: /5회차/ }));
        expect(container).toHaveTextContent("5회차 ·");
        expect(container).toHaveTextContent("2026.07.20");
    });

    it("keeps a submitted case session at end + 7 in the lifecycle window", () => {
        const view = buildAdminServiceRecordView(windowOverview([
            makeSession(4, {
                serviceDate: "2026-07-21",
                locked: true,
                submittedAt: "2026-07-21T01:00:00.000Z",
            }),
        ]));

        expect(view.context.sessions).toEqual(expect.arrayContaining([
            expect.objectContaining({ sessionIndex: 4, serviceDate: "2026-07-21" }),
        ]));
        expect(view.supplementalSessions.some((item) => item.sessionIndex === 4)).toBe(false);
    });

    it("archives a case session at end + 8 outside the lifecycle window", () => {
        const view = buildAdminServiceRecordView(windowOverview([
            makeSession(4, {
                serviceDate: "2026-07-22",
                locked: true,
                submittedAt: "2026-07-22T01:00:00.000Z",
            }),
        ]));

        expect(view.context.sessions.some((session) => session.sessionIndex === 4)).toBe(false);
        expect(view.supplementalSessions).toEqual(expect.arrayContaining([
            expect.objectContaining({
                sessionIndex: 4,
                session: expect.objectContaining({ serviceDate: "2026-07-22" }),
                sourceLabel: expect.stringContaining("기간 밖 보관회차"),
            }),
        ]));
    });

    it("keeps a case session at start - 7 in the lifecycle window", () => {
        const view = buildAdminServiceRecordView(windowOverview([
            makeSession(1, { serviceDate: "2026-07-03" }),
        ]));

        expect(view.context.sessions).toEqual(expect.arrayContaining([
            expect.objectContaining({ sessionIndex: 1, serviceDate: "2026-07-03" }),
        ]));
        expect(view.supplementalSessions.some((item) => item.sessionIndex === 1)).toBe(false);
    });

    it("archives a case session at start - 8 outside the lifecycle window", () => {
        const view = buildAdminServiceRecordView(windowOverview([
            makeSession(1, { serviceDate: "2026-07-02" }),
        ]));

        expect(view.context.sessions.some((session) => session.sessionIndex === 1)).toBe(false);
        expect(view.supplementalSessions).toEqual(expect.arrayContaining([
            expect.objectContaining({
                sessionIndex: 1,
                session: expect.objectContaining({ serviceDate: "2026-07-02" }),
                sourceLabel: expect.stringContaining("기간 밖 보관회차"),
            }),
        ]));
    });

    it("keeps an assignment-only session inside the lifecycle window", () => {
        const view = buildAdminServiceRecordView({
            ...overview,
            record: null,
            assignments: [assignment(7, [makeSession(2, { serviceDate: "2026-07-16" })])],
        } as unknown as AdminServiceRecordEditorOverview);

        expect(view.context.sessions).toEqual(expect.arrayContaining([
            expect.objectContaining({ sessionIndex: 2, serviceDate: "2026-07-16" }),
        ]));
        expect(view.supplementalSessions).toEqual([]);
    });

    it("renders a submitted lifecycle window session with its signature in editing mode", () => {
        const { container } = render(
            <ServiceRecordAdminWizard clientId="42" initialDraftState={makeDraftState()} overview={windowOverview([
                makeSession(4, {
                    serviceDate: "2026-07-21",
                    locked: true,
                    submittedAt: "2026-07-21T01:00:00.000Z",
                    clientSignature: "data:image/png;base64,window-signature",
                    clientSignedAt: "2026-07-21T01:00:00.000Z",
                }),
            ])} />,
        );

        const dayCard = container.querySelectorAll('[data-slot="day"]')[3];
        expect(dayCard).toHaveTextContent("제출완료");
        expect(dayCard).not.toHaveTextContent("편집 가능");
        expect([...container.querySelectorAll('[data-slot="supplemental"] button')]
            .some((button) => /4회차/.test(button.textContent ?? ""))).toBe(false);
        fireEvent.click(dayCard);
        expect(screen.getByRole("img", { name: "산모 서명" }))
            .toHaveAttribute("src", "data:image/png;base64,window-signature");
    });

    it("renders all sessions as navigable read-only days and preserves out-of-period dates", () => {
        const { container } = render(<ServiceRecordAdminWizard clientId="42" overview={overview} />);

        const dayButtons = container.querySelectorAll('[data-slot="day"]');
        expect(dayButtons).toHaveLength(3);
        expect([...dayButtons].every((button) => !(button as HTMLButtonElement).disabled)).toBe(true);
        expect(container.querySelector('[data-slot="provider"]')).toBeInTheDocument();
        expect(container.querySelector('[data-slot="provider"]')).toHaveTextContent("관리자 편집");
        expect(container).toHaveTextContent("2025.01.15");
        expect(container).toHaveTextContent("같은 회차의 추가 기록");
    });

    it("shows an existing signature and allows a supplemental assignment to be selected", () => {
        const cases = [{
            caseId: "case-1", babyId: "baby-1", rank: 1, babyCount: 2,
            babyName: header.babyName, legacyName: null, retired: false, status: "COMPLETED",
            assignees: [], totalSessions: 3, submittedSessions: 1,
        }];
        const { container } = render(<ServiceRecordAdminWizard clientId="42" overview={{ ...overview, cases }} />);
        const supplemental = screen.getByRole("button", { name: /1회차 · 배정 #7/ });
        fireEvent.click(supplemental);
        expect(container).toHaveTextContent("2026.07.12");
        expect(container.querySelector('[data-slot="old-value"]')).toBeNull();
        expect(container.querySelector('[data-component$="_body_submitted-badge"]')).not.toHaveTextContent("수정중");
        expect(screen.getByRole("img", { name: "산모 서명" })).toHaveAttribute("src", "data:image/png;base64,supplemental-signature");
        expect(screen.getByRole("region", { name: "신생아" })).toBeVisible();
        expect(container).not.toHaveTextContent("첫째(김아기)");

        fireEvent.click(container.querySelector('[data-component="desktop_service-record-admin_wizard_body_day-back"]')!);
        fireEvent.click(container.querySelectorAll('[data-slot="day"]')[0]);
        expect(screen.getByRole("img", { name: "산모 서명" })).toHaveAttribute("src", "data:image/png;base64,stored-signature");
        expect(screen.getByRole("region", { name: "첫째(김아기)" })).toBeVisible();
    });

    it("uses the authoritative 1..N schedule projection for unwritten future days without creating rows", () => {
        const view = buildAdminServiceRecordView(plannedOverview);

        expect(view.context.totalSessions).toBe(13);
        expect(view.plannedSessions).toHaveLength(13);
        expect(view.context.sessions.map((session) => session.sessionIndex)).toEqual([1, 3]);

        const { container } = render(
            <ServiceRecordAdminWizard clientId="42" overview={plannedOverview} initialDraftState={makeDraftState()} />,
        );
        expect(container.querySelectorAll('[data-slot="day"]')).toHaveLength(13);
        expect(container).toHaveTextContent("2026.07.20");

        fireEvent.click(container.querySelectorAll('[data-slot="day"]')[12]);
        expect(container).toHaveTextContent("2026.07.20");
        expect(container.querySelectorAll('[data-component$="_body_date-edit"]')).toHaveLength(1);
        const dateEdit = container.querySelector('[data-component$="_body_date-edit"]');
        const dateChip = container.querySelector('[data-component$="_body_date-chip"]');
        expect(dateChip).toBeNull();
        expect(screen.getByRole("region", { name: "서비스 제공일" })).toContainElement(dateEdit as HTMLElement);
        expect(container.querySelector('[data-slot="review"]')).not.toContainElement(dateEdit as HTMLElement);
        expect(dateEdit).toHaveAttribute("data-slot", "sec-edit");
        expect(dateEdit).toHaveAttribute("type", "button");
        expect(dateEdit).toHaveClass("h-[calc(32px*var(--glint-ui-scale,1))]", "text-v3-primary");
    });
});

describe("ServiceRecordAdminViewer", () => {
    const originalFetch = global.fetch;

    afterEach(() => {
        global.fetch = originalFetch;
        jest.restoreAllMocks();
    });

    it("renders an indeterminate header and an accessible six-skeleton loading body", () => {
        global.fetch = jest.fn(() => new Promise(() => undefined));
        const { container } = render(<ServiceRecordAdminViewer clientId="42" />);
        const loading = screen.getByRole("status", { name: "불러오는 중…" });
        expect(loading).toHaveAttribute("data-component", "desktop_service-record-admin_loading_state-loading");
        expect(loading.parentElement).toHaveAttribute("data-component", "desktop_service-record-admin_loading");
        expect(loading.parentElement).toHaveAttribute("data-slot", "loading-shell");
        expect(loading).toHaveTextContent("불러오는 중…");
        expect(loading.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(6);
        expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("산모·신생아 건강관리 서비스 제공기록지");
        expect(screen.getByText("관리자 편집")).toBeInTheDocument();
        expect(screen.getByRole("progressbar")).toHaveAttribute("aria-busy", "true");
        expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
        expect(container.querySelector('[data-indeterminate="true"]')).toHaveClass("w-2/5", "animate-indeterminate-bar");
    });

    it("does not render customer data for denied responses", async () => {
        global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 403 });
        render(<ServiceRecordAdminViewer clientId="42" />);

        await waitFor(() => expect(screen.getByText("이 기록을 조회할 권한이 없습니다.")).toBeInTheDocument());
        expect(screen.queryByText("김산모")).not.toBeInTheDocument();
        expect(global.fetch).toHaveBeenCalledWith(
            "/api/admin/service-records/client/42/editor",
            expect.objectContaining({ cache: "no-store" }),
        );
    });

    it("does not enable editing when the source changes during the overview load", async () => {
        jest.spyOn(adminServiceRecordEditApi, "getDraft")
            .mockResolvedValueOnce({ ...makeDraftState(), draft: null })
            .mockResolvedValueOnce({ ...makeDraftState(), draft: null, sourceFingerprint: "new-source", sourceCaseVersion: 2 });
        global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => overview });
        const { container } = render(<ServiceRecordAdminViewer clientId="42" />);
        await waitFor(() => expect(screen.getByRole("button", { name: "최신 기록 불러오기" })).toBeInTheDocument());
        fireEvent.click(container.querySelectorAll('[data-slot="day"]')[0]);
        expect(container.querySelector('[data-slot="review"] [data-slot="sec-edit"]')).toBeNull();
        expect(container.querySelector('[data-component$="_body_date-edit"]')).toBeDisabled();
    });
});


describe("per-session administrator editing", () => {
    const originalFetch = global.fetch;
    const dates = ["2026-09-07", "2026-09-08", "2026-09-09"];
    const sessionOverview = {
        ...overview,
        record: { ...overview.record, startDate: dates[0], endDate: dates[2], totalSessions: 3,
            sessions: dates.map((serviceDate, index) => makeSession(index + 1, { serviceDate, submittedAt: "2026-09-08T07:14:00Z", clientSignedAt: "2026-09-08T07:14:00Z", clientSignature: "data:image/png;base64,original" })) },
        assignments: [],
        scheduleProjection: { entries: dates.map((serviceDate, index) => ({
            sessionIndex: index + 1, serviceDate, originalDate: serviceDate,
            assignmentId: "assignment-7", scheduleId: 7, employeeId: 7, provenanceVersion: "projection-1",
        })), blockingReasons: [] },
    } as unknown as AdminServiceRecordEditorOverview;
    function open(overview = sessionOverview, sessionIndex = 1) {
        const result = render(<ServiceRecordAdminWizard clientId="42" overview={overview} initialDraftState={{ ...makeDraftState(), draft: null }} />);
        fireEvent.click(result.container.querySelectorAll('[data-slot="day"]')[sessionIndex - 1]);
        return result;
    }
    function editNote(container: HTMLElement) {
        fireEvent.click(container.querySelectorAll('[data-slot="review"] [data-slot="sec-edit"]')[2]);
        fireEvent.change(screen.getAllByRole("textbox")[0], { target: { value: "수정된 서비스" } });
        fireEvent.click(screen.getByRole("button", { name: "다음" }));
    }
    let sentChanges: AdminServiceRecordEditChanges = {};
    let movedDates: Record<number, string> = {};
    /** Same normalization the backend applies before storing a draft: trimmed header strings, etcService and notes. */
    function serverNormalized(changes: AdminServiceRecordEditChanges): AdminServiceRecordEditChanges {
        const trimmed = <T extends object>(value: T, keys: string[]): T => Object.fromEntries(
            Object.entries(value).map(([key, item]) => [key, keys.includes(key) && typeof item === "string" ? item.trim() : item]),
        ) as T;
        return {
            ...(changes.header ? { header: Object.fromEntries(Object.entries(changes.header).map(([key, item]) => [key, typeof item === "string" ? item.trim() : item])) } : {}),
            ...(changes.sessions ? { sessions: changes.sessions.map((session) => trimmed(session, ["etcService", "notes"])) } : {}),
        };
    }
    function echoedDraft(version: number, withMoves: boolean) {
        const stored = serverNormalized(sentChanges);
        const sessions = new Map((stored.sessions ?? []).map((session) => [session.sessionIndex, { ...session }]));
        if (withMoves) {
            for (const [index, serviceDate] of Object.entries(movedDates)) {
                sessions.set(Number(index), { ...sessions.get(Number(index)), sessionIndex: Number(index), serviceDate });
            }
        }
        return makeDraftState({
            ...(stored.header ? { header: stored.header } : {}),
            sessions: [...sessions.values()],
        }, version);
    }
    function editNoteOn(container: HTMLElement, text: string) {
        fireEvent.click(container.querySelectorAll('[data-slot="review"] [data-slot="sec-edit"]')[2]);
        fireEvent.change(screen.getAllByRole("textbox")[0], { target: { value: text } });
        fireEvent.click(screen.getByRole("button", { name: "다음" }));
    }
    function acceptEdit() {
        fireEvent.click(screen.getByRole("button", { name: "수정 확인" }));
    }
    /** Pick a day-of-month in the date dialog of the open session and apply it. */
    function pickDate(container: HTMLElement, sessionLabel: string, option: string, follow?: "변경하기" | "그대로 두기") {
        fireEvent.click(container.querySelector('[data-component$="_body_date-edit"]')!);
        fireEvent.click(screen.getByRole("button", { name: new RegExp(`^2026\\.09\\.${option.replace("일", "").padStart(2, "0")}\\(`) }));
        fireEvent.click(within(screen.getByRole("dialog", { name: `${sessionLabel} 서비스 제공일 수정` })).getByRole("button", { name: "선택" }));
        if (follow) fireEvent.click(within(screen.getByRole("dialog", { name: "뒷 회차들도 변경할까요?" })).getByRole("button", { name: follow }));
    }
    const previewDialog = () => screen.getByRole("dialog", { name: "수정 내용 확인" });
    /** 수정 확정 on the overview, waiting for the preview dialog. */
    async function startCommit() {
        fireEvent.click(screen.getByRole("button", { name: "수정 확정" }));
        await screen.findByRole("dialog", { name: "수정 내용 확인" });
        await waitFor(() => expect(within(previewDialog()).queryByRole("status")).not.toBeInTheDocument());
    }
    function confirmInPreview() {
        fireEvent.click(within(previewDialog()).getByRole("button", { name: "수정 확정" }));
    }
    const refreshModalTitle = "새로운 수정 사항이 있어서 새로고침이 필요해요";
    const emitCaseChanged = (event: { caseId: string; caseVersion: number }) => {
        const calls = jest.mocked(subscribeServiceRecordCaseChanges).mock.calls;
        const listener = calls[calls.length - 1][0];
        act(() => { listener(event); });
    };
    /** Simulates the EventSource opening or reconnecting; resolves once the catch-up settles. */
    const emitStreamOpen = async () => {
        const calls = jest.mocked(subscribeServiceRecordCaseChanges).mock.calls;
        const onOpen = calls[calls.length - 1][1]!;
        await act(async () => { onOpen(); });
    };
    beforeEach(() => {
        jest.mocked(subscribeServiceRecordCaseChanges).mockReset();
        jest.mocked(subscribeServiceRecordCaseChanges).mockImplementation(() => () => undefined);
        jest.mocked(publishServiceRecordRevisionSync).mockClear();
        // The server stores what was sent; date moves add a serviceDate override per moved session.
        sentChanges = {};
        movedDates = {};
        jest.spyOn(adminServiceRecordEditApi, "startDraft").mockImplementation(async (_clientId, changes) => {
            sentChanges = changes ?? {};
            return echoedDraft(1, false);
        });
        jest.spyOn(adminServiceRecordEditApi, "updateDraft").mockImplementation(async (_draftId, version) => echoedDraft(version + 1, true));
        jest.spyOn(adminServiceRecordEditApi, "discardDraft").mockResolvedValue({ ...makeDraftState(), draft: null });
        jest.spyOn(adminServiceRecordEditApi, "previewDraft").mockResolvedValue({
            ...confirmPreviewResponse,
            before: { startDate: dates[0], endDate: dates[2], sessions: sessionOverview.scheduleProjection!.entries },
            after: { startDate: dates[0], endDate: dates[2], sessions: sessionOverview.scheduleProjection!.entries },
        } as Awaited<ReturnType<typeof adminServiceRecordEditApi.previewDraft>>);
        jest.spyOn(adminServiceRecordEditApi, "confirmDraft").mockResolvedValue(confirmResult as Awaited<ReturnType<typeof adminServiceRecordEditApi.confirmDraft>>);
        jest.spyOn(adminServiceRecordEditApi, "getDraft").mockResolvedValue({ ...makeDraftState(), draft: null });
        global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => sessionOverview });
    });
    afterEach(() => { global.fetch = originalFetch; jest.restoreAllMocks(); });

    it("opens the review immediately without a draft toolbar or any write", () => {
        const { container } = open();
        expect(screen.getByText("1회차 기록")).toBeInTheDocument();
        expect(container.querySelector('[data-slot="admin-toolbar"]')).toBeNull();
        expect(screen.queryByText("초안 저장")).not.toBeInTheDocument();
        expect(container.querySelector('[data-component$="_body_date-edit"]')).toBeEnabled();
        fireEvent.click(screen.getByRole("button", { name: "확인" }));
        expect(container.querySelectorAll('[data-slot="day"]')).toHaveLength(3);
        expect(adminServiceRecordEditApi.startDraft).not.toHaveBeenCalled();
        expect(adminServiceRecordEditApi.confirmDraft).not.toHaveBeenCalled();
    });

    it("compares unsaved and staged review answers with the confirmed base", async () => {
        const { container } = open();
        const badge = () => container.querySelector('[data-component$="_body_submitted-badge"]');
        expect(badge()).toHaveTextContent("제출완료");
        expect(container.querySelector('[data-slot="old-value"]')).toBeNull();
        editNote(container);
        const row = () => screen.getByRole("group", { name: /기타 서비스/ });
        expect(row().querySelector('[data-slot="old-value"]')).toHaveTextContent("입력 없음");
        expect(row().querySelector('[data-slot="new-value"]')).toHaveTextContent("수정된 서비스");
        expect(badge()).toHaveTextContent("수정중");
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });
        fireEvent.click(container.querySelectorAll('[data-slot="day"]')[0]);
        expect(row().querySelector('[data-slot="old-value"]')).toHaveTextContent("입력 없음");
        expect(row().querySelector('[data-slot="new-value"]')).toHaveTextContent("수정된 서비스");
        expect(badge()).toHaveTextContent("수정중");
    });

    it("shows an unrecorded planned day as editable with a single date and no differences", () => {
        const unrecorded = {
            ...sessionOverview,
            record: { ...sessionOverview.record!, sessions: sessionOverview.record!.sessions.filter((session) => session.sessionIndex !== 1) },
        };
        const { container } = render(<ServiceRecordAdminWizard clientId="42" overview={unrecorded} initialDraftState={{ ...makeDraftState(), draft: null }} />);
        fireEvent.click(container.querySelectorAll('[data-slot="day"]')[0]);

        expect(container.querySelector('[data-component$="_body_submitted-badge"]')).toHaveTextContent("편집 가능");
        expect(container.querySelector('[data-slot="old-value"]')).toBeNull();
        expect(within(screen.getByRole("group", { name: "서비스 제공일" })).getAllByText("2026.09.07(월)")).toHaveLength(1);
    });

    it("disables the date editor on an unrecorded day", () => {
        const unrecorded = {
            ...sessionOverview,
            record: { ...sessionOverview.record!, sessions: sessionOverview.record!.sessions.filter((session) => session.sessionIndex !== 1) },
        };
        open(unrecorded);
        expect(screen.getByRole("button", { name: "제공일 수정" })).toBeDisabled();
    });

    describe("December date moves", () => {
        const decemberDates = ["10", "11", "14", "15", "17", "18", "21", "22", "23", "24", "28", "29"]
            .map((day) => `2026-12-${day}`);
        const decemberEntries = decemberDates.map((serviceDate, index) => ({
            ...sessionOverview.scheduleProjection!.entries[0],
            sessionIndex: index + 1, serviceDate, originalDate: serviceDate,
        }));
        const decemberOverview = {
            ...sessionOverview,
            record: {
                ...sessionOverview.record!,
                startDate: decemberDates[0], endDate: decemberDates[11], totalSessions: 12,
                sessions: decemberDates.slice(0, 9).map((serviceDate, index) =>
                    makeSession(index + 1, { serviceDate, submittedAt: `${serviceDate}T10:00:00Z` })),
            },
            scheduleProjection: { entries: decemberEntries, blockingReasons: [] },
        } as unknown as AdminServiceRecordEditorOverview;

        function selectDecemberDate(sessionIndex: number, date: string) {
            fireEvent.click(screen.getByRole("button", { name: "제공일 수정" }));
            const dialog = screen.getByRole("dialog", { name: `${sessionIndex}회차 서비스 제공일 수정` });
            fireEvent.click(within(dialog).getByRole("button", { name: new RegExp(`^2026\\.12\\.${date}\\(`) }));
            fireEvent.click(within(dialog).getByRole("button", { name: "선택" }));
            return dialog;
        }

        function mockDecemberPreview(datesAfter: string[]) {
            const afterEntries = decemberEntries.map((entry, index) => ({ ...entry, serviceDate: datesAfter[index] }));
            movedDates = Object.fromEntries(afterEntries.filter((entry, index) => entry.serviceDate !== decemberDates[index])
                .map((entry) => [entry.sessionIndex, entry.serviceDate]));
            jest.mocked(adminServiceRecordEditApi.previewDraft).mockResolvedValue({
                ...confirmPreviewResponse, draftVersion: 2,
                before: { startDate: decemberDates[0], endDate: decemberDates[11], sessions: decemberEntries },
                after: { startDate: datesAfter[0], endDate: datesAfter[11], sessions: afterEntries },
            } as Awaited<ReturnType<typeof adminServiceRecordEditApi.previewDraft>>);
        }

        it("disables the date control for unwritten session 10 without a message or tooltip", () => {
            open(decemberOverview, 10);
            const trigger = screen.getByRole("button", { name: "제공일 수정" });
            expect(trigger).toBeDisabled();
            expect(trigger).not.toHaveAccessibleDescription();
            expect(trigger).not.toHaveAttribute("title");
            fireEvent.click(trigger);
            expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
            expect(screen.queryByRole("alert")).not.toBeInTheDocument();
            expect(screen.queryByText("작성되지 않은 회차의 날짜는 바꿀 수 없어요.")).not.toBeInTheDocument();
        });

        it("moves the last written session and its unwritten tail without prompting", async () => {
            mockDecemberPreview([...decemberDates.slice(0, 8), "2026-12-24", "2026-12-28", "2026-12-29", "2026-12-30"]);
            const { container } = open(decemberOverview, 9);
            expect(screen.getByRole("button", { name: "제공일 수정" })).toBeEnabled();
            selectDecemberDate(9, "24");
            expect(screen.queryByRole("dialog", { name: "뒷 회차들도 변경할까요?" })).not.toBeInTheDocument();
            acceptEdit();
            await screen.findByRole("button", { name: "수정 확정" });
            const days = container.querySelectorAll('[data-slot="day"]');
            expect(days[9]).toHaveTextContent("2026.12.28");
            expect(days[10]).toHaveTextContent("2026.12.29");
            expect(days[11]).toHaveTextContent("2026.12.30");
            await startCommit();
            expect(adminServiceRecordEditApi.updateDraft).toHaveBeenCalledWith("draft-1", 1, {}, undefined, undefined, [
                { sessionIndex: 9, toDate: "2026-12-24", shiftFollowing: true },
            ]);
        });

        it.each([
            ["그대로 두기", false, ["16", "18", "21", "22", "23", "24", "28", "29"]],
            ["변경하기", true, ["16", "17", "18", "21", "22", "23", "24", "28"]],
        ] as const)("prompts for session 5 and submits the choice %s", async (label, shiftFollowing, suffix) => {
            mockDecemberPreview([...decemberDates.slice(0, 4), ...suffix.map((day) => `2026-12-${day}`)]);
            open(decemberOverview, 5);
            selectDecemberDate(5, "16");
            const prompt = screen.getByRole("dialog", { name: "뒷 회차들도 변경할까요?" });
            fireEvent.click(within(prompt).getByRole("button", { name: label }));
            acceptEdit();
            await screen.findByRole("button", { name: "수정 확정" });
            await startCommit();
            expect(adminServiceRecordEditApi.updateDraft).toHaveBeenCalledWith("draft-1", 1, {}, undefined, undefined, [
                { sessionIndex: 5, toDate: "2026-12-16", shiftFollowing },
            ]);
        });

        it("shows a date error when the unwritten tail cannot shift into an unloaded year", () => {
            const calendar = createKrBusinessDayCalendar(KR_BUILTIN_HOLIDAYS, {
                version: "kr-2026-only", supportedYears: [2026],
            });
            const calendarMock = jest.mocked(useBusinessDayCalendar);
            const defaultImplementation = calendarMock.getMockImplementation()!;
            calendarMock.mockReturnValue({ ...defaultImplementation(), calendar });
            try {
                const yearEndDates = ["2026-12-29", "2026-12-30", "2026-12-31"];
                open({
                    ...decemberOverview,
                    record: { ...decemberOverview.record!, endDate: "2026-12-31" },
                    scheduleProjection: {
                        entries: decemberEntries.map((entry, index) => index < 9 ? entry : {
                            ...entry, serviceDate: yearEndDates[index - 9], originalDate: yearEndDates[index - 9],
                        }),
                        blockingReasons: [],
                    },
                }, 9);
                const dialog = selectDecemberDate(9, "24");
                expect(within(dialog).getByText("앞 회차보다 늦은 영업일을 선택해 주세요. 회차 순서와 예정일을 확인해 주세요.")).toBeVisible();
                expect(screen.queryByRole("dialog", { name: "뒷 회차들도 변경할까요?" })).not.toBeInTheDocument();
                fireEvent.click(within(dialog).getByRole("button", { name: "취소" }));
                expect(screen.queryByRole("button", { name: "수정 확인" })).not.toBeInTheDocument();
                expect(adminServiceRecordEditApi.startDraft).not.toHaveBeenCalled();
                expect(adminServiceRecordEditApi.updateDraft).not.toHaveBeenCalled();
            } finally {
                calendarMock.mockImplementation(defaultImplementation);
            }
        });
    });

    it("shows only the served date on the overview card and day-page date chip when the planned original date differs", () => {
        const shifted = {
            ...sessionOverview,
            scheduleProjection: { ...sessionOverview.scheduleProjection!, entries: sessionOverview.scheduleProjection!.entries.map((entry) =>
                entry.sessionIndex === 1 ? { ...entry, originalDate: "2026-09-03" } : entry) },
        };
        const { container } = render(<ServiceRecordAdminWizard clientId="42" overview={shifted} initialDraftState={{ ...makeDraftState(), draft: null }} />);
        const card = container.querySelectorAll('[data-slot="day"]')[0];
        expect(card).toHaveTextContent("2026.09.07");

        fireEvent.click(card);
        fireEvent.click(container.querySelectorAll('[data-slot="review"] [data-slot="sec-edit"]')[0]);
        const chip = container.querySelector('[data-component$="_body_date-chip"]')!;
        expect(chip).toHaveTextContent("2026.09.07");
        expect({
            card: card.querySelector('[data-slot="original-date"]'),
            chip: chip.querySelector('[data-slot="original-date"]'),
        }).toEqual({ card: null, chip: null });
        expect({ card: card.textContent, chip: chip.textContent }).toEqual({
            card: expect.not.stringContaining("원본"),
            chip: expect.not.stringContaining("원본"),
        });
    });

    it("compares a pending date move with the saved date instead of the planned original date", () => {
        const shifted = {
            ...sessionOverview,
            scheduleProjection: { ...sessionOverview.scheduleProjection!, entries: sessionOverview.scheduleProjection!.entries.map((entry) =>
                entry.sessionIndex === 1 ? { ...entry, originalDate: "2026-09-03" } : entry) },
        };
        const { container } = render(<ServiceRecordAdminWizard clientId="42" overview={shifted} initialDraftState={{ ...makeDraftState(), draft: null }} />);
        fireEvent.click(container.querySelectorAll('[data-slot="day"]')[0]);
        expect(container.querySelector('[data-component$="_body_service-date_row"]')).toHaveTextContent("2026.09.07(월)");
        pickDate(container, "1회차", "4일", "그대로 두기");
        const row = screen.getByRole("group", { name: "서비스 제공일" });
        expect(row.querySelector('[data-slot="old-value"]')).toHaveTextContent(/^2026.09.07\(월\)$/);
        expect(row.querySelector('[data-slot="new-value"]')).toHaveTextContent(/^2026.09.04\(금\)$/);
        expect(row).not.toHaveTextContent("2026.09.03");
        expect(container.querySelector('[data-component$="_body_submitted-badge"]')).toHaveTextContent("수정중");
    });

    it("disables the administrator final confirmation for invalid numeric answers without mutating the draft", () => {
        const invalidOverview = {
            ...sessionOverview,
            record: {
                ...sessionOverview.record,
                sessions: (sessionOverview.record?.sessions ?? []).map((session, index) => index === 0
                    ? { ...session, answers: { ...session.answers, meals_meal: "-1" } }
                    : session),
            },
        } as unknown as AdminServiceRecordEditorOverview;
        const { container } = render(
            <ServiceRecordAdminWizard
                clientId="42"
                overview={invalidOverview}
                initialDraftState={{ ...makeDraftState(), draft: null }}
            />,
        );
        fireEvent.click(container.querySelectorAll('[data-slot="day"]')[0]);

        const confirm = screen.getByRole("button", { name: "확인" });
        expect(confirm).toBeDisabled();
        fireEvent.click(confirm);
        expect(adminServiceRecordEditApi.startDraft).not.toHaveBeenCalled();
        expect(adminServiceRecordEditApi.updateDraft).not.toHaveBeenCalled();
        expect(adminServiceRecordEditApi.confirmDraft).not.toHaveBeenCalled();
        expect(container).toHaveTextContent("식사 -1회");
    });

    it.each(["정상변", "이상변"])("blocks a changed 81-character stool colour under %s until corrected to 80", async (stool) => {
        const { container } = open();
        fireEvent.click(container.querySelectorAll('[data-slot="review"] [data-slot="sec-edit"]')[1]);
        fireEvent.click(screen.getByRole("button", { name: "이상변" }));
        const color = screen.getByRole("textbox", { name: "이상변의 색깔과 상태" });
        fireEvent.change(color, { target: { value: "가".repeat(81) } });
        fireEvent.click(screen.getByRole("button", { name: stool }));
        expect(color).toHaveValue("가".repeat(81));
        expect(screen.getByText("80자 이내로 줄여 주세요")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "다음" }));
        const confirm = screen.getByRole("button", { name: "수정 확인" });
        expect(confirm).toBeDisabled();
        fireEvent.click(confirm);
        expect(adminServiceRecordEditApi.startDraft).not.toHaveBeenCalled();
        expect(adminServiceRecordEditApi.confirmDraft).not.toHaveBeenCalled();

        fireEvent.click(container.querySelectorAll('[data-slot="review"] [data-slot="sec-edit"]')[1]);
        fireEvent.change(screen.getByRole("textbox", { name: "이상변의 색깔과 상태" }), { target: { value: "가".repeat(80) } });
        expect(screen.queryByText("80자 이내로 줄여 주세요")).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "다음" }));
        expect(screen.getByRole("button", { name: "수정 확인" })).toBeEnabled();
        acceptEdit();
        await startCommit();
        expect(adminServiceRecordEditApi.startDraft).toHaveBeenCalledWith("42", {
            sessions: [{ sessionIndex: 1, answers: { ...(stool === "이상변" ? { stool } : {}), stool_color: "가".repeat(80) } }],
        }, undefined, 1);
    });

    it.each(["정상변", "이상변"])("allows other edits with an untouched historic 81-character colour under %s and omits it from answers", async (stool) => {
        const historicOverview = {
            ...sessionOverview,
            record: { ...sessionOverview.record, sessions: (sessionOverview.record?.sessions ?? []).map((session, index) => index === 0
                ? { ...session, answers: { ...session.answers, stool, stool_color: "가".repeat(81) } }
                : session) },
        } as unknown as AdminServiceRecordEditorOverview;
        const { container } = render(<ServiceRecordAdminWizard clientId="42" overview={historicOverview} initialDraftState={{ ...makeDraftState(), draft: null }} />);
        fireEvent.click(container.querySelectorAll('[data-slot="day"]')[0]);
        fireEvent.click(container.querySelectorAll('[data-slot="review"] [data-slot="sec-edit"]')[0]);
        fireEvent.change(screen.getAllByRole("spinbutton")[0], { target: { value: "4" } });
        fireEvent.click(screen.getByRole("button", { name: "다음" }));
        fireEvent.click(container.querySelectorAll('[data-slot="review"] [data-slot="sec-edit"]')[1]);
        const color = screen.getByRole("textbox", { name: "이상변의 색깔과 상태" });
        expect(color).toHaveValue("가".repeat(81));
        expect(color).toHaveAttribute("aria-invalid", "true");
        fireEvent.click(screen.getByRole("button", { name: "다음" }));
        expect(screen.getByRole("button", { name: "수정 확인" })).toBeEnabled();
        acceptEdit();
        await startCommit();
        expect(adminServiceRecordEditApi.startDraft).toHaveBeenCalledWith("42", {
            sessions: [{ sessionIndex: 1, answers: { meals_meal: "4" } }],
        }, undefined, 1);
    });

    it("uses the saved name of the selected twin for field errors and across day pages", () => {
        const record = { ...sessionOverview.record!, id: "case-2", header: { ...header, babyName: "이애기" } };
        const cases = ["이아기", "이전이름"].map((babyName, index) => ({
            caseId: `case-${index + 1}`, babyId: `baby-${index + 1}`, rank: index + 1, babyCount: 2,
            babyName, legacyName: null, retired: false, status: "IN_PROGRESS",
            assignees: [], totalSessions: 3, submittedSessions: 1,
        }));
        const { container } = render(<ServiceRecordAdminWizard
            clientId="42" selectedCaseId="case-2" overview={{ ...sessionOverview, record, cases }}
            initialDraftState={{ ...makeDraftState(), draft: null }}
        />);
        fireEvent.click(screen.getByRole("button", { name: "기본정보 수정" }));
        const input = screen.getByRole("textbox", { name: "둘째(이애기) 성명" });
        expect(input).toHaveValue("이애기");
        fireEvent.change(input, { target: { value: "새 이름" } });
        expect(input).toHaveAccessibleDescription("띄어쓰기 없이 입력해 주세요");
        expect(input).toHaveAttribute("aria-invalid", "true");
        fireEvent.change(input, { target: { value: "이애기" } });
        fireEvent.click(screen.getByRole("button", { name: "이전" }));
        fireEvent.click(container.querySelectorAll('[data-slot="day"]')[0]);

        const crumbs = () => container.querySelector('[data-component$="_top-bar_meta-row_crumbs"]');
        expect(screen.getByRole("region", { name: "둘째(이애기)" })).toBeVisible();
        expect(crumbs()).toHaveTextContent(/^1회차 · 기록 내용 확인 \(4\/4\)$/);
        for (const [editLabel, title] of [["산모 수정", "산모 기록"], ["서비스 기록 수정", "서비스 기록"]]) {
            fireEvent.click(screen.getByRole("button", { name: editLabel }));
            expect(crumbs()).toHaveTextContent(`둘째(이애기) 1회차 · ${title}`);
            fireEvent.click(screen.getByRole("button", { name: "다음" }));
        }
        fireEvent.click(screen.getByRole("button", { name: "둘째(이애기) 수정" }));
        expect(crumbs()).toHaveTextContent(/^1회차 · 둘째\(이애기\) 기록 \(2\/4\)$/);
        expect(container.querySelector('[data-component$="_body_day-title"]')).toHaveTextContent("둘째(이애기) 기록");
        expect(screen.queryByText(/첫째\(이아기\)|이전이름/)).not.toBeInTheDocument();
    });

    it("keeps 수정 확인 in this tab: no draft call, back on the overview, 수정 확정 and 수정 취소 appear, no ribbon", async () => {
        const { container } = open();
        editNote(container);
        expect(screen.queryByRole("button", { name: "수정 확정" })).not.toBeInTheDocument();
        acceptEdit();
        await waitFor(() => expect(container.querySelectorAll('[data-slot="day"]')).toHaveLength(3));
        for (const call of [adminServiceRecordEditApi.getDraft, adminServiceRecordEditApi.startDraft, adminServiceRecordEditApi.updateDraft,
            adminServiceRecordEditApi.previewDraft, adminServiceRecordEditApi.confirmDraft, adminServiceRecordEditApi.discardDraft]) {
            expect(call).not.toHaveBeenCalled();
        }
        const commit = screen.getByRole("button", { name: "수정 확정" });
        const cancel = screen.getByRole("button", { name: "수정 취소" });
        expect(screen.queryByRole("button", { name: "기본정보 수정" })).not.toBeInTheDocument();
        expect(commit).toBeEnabled();
        expect(cancel).toBeEnabled();
        expect(cancel).toHaveClass("text-v3-burgundy");
        // Pending edits replace the basic-information/history actions in the sticky bar.
        const wrapper = container.querySelector('[data-slot="overview-commit"]')!;
        expect(wrapper).toHaveAttribute("data-component", "desktop_service-record-admin_wizard_body_overview-commit");
        expect(wrapper).toContainElement(commit);
        expect(wrapper).toContainElement(cancel);
        expect(container.querySelector('[data-slot="overview-actions"]')).toBeNull();
        expect(screen.queryByRole("button", { name: "수정 이력 보기" })).not.toBeInTheDocument();
        expect(wrapper.closest('[data-source-component="StickyActionBar"]')).toBeInTheDocument();
        expect(container.querySelectorAll('[data-slot="day"]')[0]).toHaveTextContent("수정중");
        expect(container.querySelector('[data-component$="_save-error"]')).toBeNull();
        expect(container).not.toHaveTextContent("이전 수정사항이 있습니다");
    });

    it("keeps the date 수정 button and editing enabled while edits are pending", async () => {
        const { container } = open();
        editNote(container);
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });
        fireEvent.click(container.querySelectorAll('[data-slot="day"]')[1]);
        expect(container.querySelector('[data-component$="_body_date-edit"]')).toBeEnabled();
        expect(container.querySelectorAll('[data-slot="review"] [data-slot="sec-edit"]')[2]).toBeEnabled();
    });

    it("shows only basic-information and positive history actions without pending edits, and restores them after discard", async () => {
        const { container } = render(<ServiceRecordAdminWizard clientId="42" overview={sessionOverview} initialDraftState={{ ...makeDraftState(), draft: null }} />);
        const actions = () => container.querySelector('[data-slot="overview-actions"]') as HTMLElement;
        expect(within(actions()).getAllByRole("button").map((button) => button.textContent)).toEqual(["기본정보 수정", "수정 이력 보기"]);
        expect(screen.getByRole("button", { name: "기본정보 수정" })).toHaveAttribute("data-variant", "positive-outline");
        expect(screen.getByRole("button", { name: "기본정보 수정" })).toHaveClass("border-[hsl(214,100%,34%)]!");
        expect(screen.getByRole("button", { name: "수정 이력 보기" })).toHaveAttribute("data-variant", "positive");
        expect(container.querySelector('[data-slot="overview-commit"]')).toBeNull();
        fireEvent.click(container.querySelectorAll('[data-slot="day"]')[0]);
        editNote(container);
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });
        expect(screen.queryByRole("button", { name: "수정 이력 보기" })).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "기본정보 수정" })).not.toBeInTheDocument();
        const commit = container.querySelector('[data-slot="overview-commit"]') as HTMLElement;
        expect(within(commit).getAllByRole("button").map((button) => button.textContent)).toEqual(["수정 취소", "수정 확정"]);
        fireEvent.click(screen.getByRole("button", { name: "수정 취소" }));
        fireEvent.click(within(screen.getByRole("dialog", { name: "모든 수정사항을 취소할까요?" })).getByRole("button", { name: "수정 취소" }));
        await waitFor(() => expect(screen.getByRole("button", { name: "수정 이력 보기" })).toBeEnabled());
        expect(within(actions()).getAllByRole("button").map((button) => button.textContent)).toEqual(["기본정보 수정", "수정 이력 보기"]);
        expect(container.querySelector('[data-slot="overview-commit"]')).toBeNull();
    });

    it("sends three staged date moves in order with one PATCH and at most four API calls", async () => {
        movedDates = { 3: "2026-09-10", 1: "2026-09-04", 2: "2026-09-07" };
        jest.mocked(adminServiceRecordEditApi.previewDraft).mockResolvedValue({ ...confirmPreviewResponse, draftVersion: 2 } as Awaited<ReturnType<typeof adminServiceRecordEditApi.previewDraft>>);
        const { container } = render(<ServiceRecordAdminWizard clientId="42" overview={sessionOverview} initialDraftState={{ ...makeDraftState(), draft: null }} />);
        for (const [sessionIndex, dayOption] of [[3, "10일"], [1, "4일"], [2, "7일"]] as const) {
            fireEvent.click(container.querySelectorAll('[data-slot="day"]')[sessionIndex - 1]);
            pickDate(container, `${sessionIndex}회차`, dayOption, sessionIndex === 3 ? undefined : "그대로 두기");
            acceptEdit();
            await screen.findByRole("button", { name: "수정 확정" });
        }
        fireEvent.click(screen.getByRole("button", { name: "수정 확정" }));
        await waitFor(() => expect(adminServiceRecordEditApi.previewDraft).toHaveBeenCalledTimes(1));
        expect(adminServiceRecordEditApi.updateDraft).toHaveBeenCalledTimes(1);
        expect(adminServiceRecordEditApi.updateDraft).toHaveBeenCalledWith("draft-1", 1, {}, undefined, undefined, [
            { sessionIndex: 3, toDate: "2026-09-10", shiftFollowing: false },
            { sessionIndex: 1, toDate: "2026-09-04", shiftFollowing: false },
            { sessionIndex: 2, toDate: "2026-09-07", shiftFollowing: false },
        ]);
        const requestCount = [adminServiceRecordEditApi.getDraft, adminServiceRecordEditApi.startDraft,
            adminServiceRecordEditApi.updateDraft, adminServiceRecordEditApi.previewDraft,
            adminServiceRecordEditApi.discardDraft, adminServiceRecordEditApi.confirmDraft]
            .reduce((count, method) => count + jest.mocked(method).mock.calls.length, 0);
        expect(requestCount).toBeLessThanOrEqual(4);
        expect(adminServiceRecordEditApi.previewDraft).toHaveBeenCalledWith("draft-1", 2, { householdDisplay: true });
    });

    it("opens a loading preview immediately and marks only preparation as busy on the commit button", async () => {
        let resolvePreview!: (result: Awaited<ReturnType<typeof adminServiceRecordEditApi.previewDraft>>) => void;
        jest.mocked(adminServiceRecordEditApi.previewDraft).mockReturnValue(new Promise((resolve) => { resolvePreview = resolve; }));
        let resolveConfirm!: (result: Awaited<ReturnType<typeof adminServiceRecordEditApi.confirmDraft>>) => void;
        jest.mocked(adminServiceRecordEditApi.confirmDraft).mockReturnValue(new Promise((resolve) => { resolveConfirm = resolve; }));
        const { container } = open();
        editNote(container);
        acceptEdit();
        const button = await screen.findByRole("button", { name: "수정 확정" });
        fireEvent.click(button);
        expect(within(previewDialog()).getByRole("status")).toHaveTextContent("수정사항 정리하는 중...");
        expect(button).toHaveTextContent("확인 중…");
        expect(button).toHaveAttribute("aria-busy", "true");
        expect(button.querySelector('[data-slot="spinner"]')).toBeInTheDocument();
        await waitFor(() => expect(adminServiceRecordEditApi.previewDraft).toHaveBeenCalledTimes(1));
        await act(async () => { resolvePreview(confirmPreviewResponse as Awaited<ReturnType<typeof adminServiceRecordEditApi.previewDraft>>); });
        expect(button).toHaveTextContent("수정 확정");
        expect(button).not.toHaveAttribute("aria-busy", "true");
        expect(button.querySelector('[data-slot="spinner"]')).not.toBeInTheDocument();
        confirmInPreview();
        await waitFor(() => expect(adminServiceRecordEditApi.confirmDraft).toHaveBeenCalledTimes(1));
        expect(button).toHaveTextContent("수정 확정");
        expect(button).not.toHaveAttribute("aria-busy", "true");
        expect(within(previewDialog()).queryByText("수정사항 정리하는 중...")).not.toBeInTheDocument();
        await act(async () => { resolveConfirm(confirmResult as Awaited<ReturnType<typeof adminServiceRecordEditApi.confirmDraft>>); });
    });

    it("batches two sessions, a header edit and a date move into one 수정 확정 with one confirm", async () => {
        movedDates = { 3: "2026-09-10" };
        jest.mocked(adminServiceRecordEditApi.previewDraft).mockResolvedValue({
            ...confirmPreviewResponse, draftVersion: 2,
            contentChanges: { headerChanged: true, changedSessionIndexes: [1, 2, 3] },
        } as Awaited<ReturnType<typeof adminServiceRecordEditApi.previewDraft>>);
        const { container } = render(<ServiceRecordAdminWizard clientId="42" overview={sessionOverview} initialDraftState={{ ...makeDraftState(), draft: null }} />);
        fireEvent.click(screen.getByRole("button", { name: "기본정보 수정" }));
        fireEvent.change(screen.getByLabelText("산모 성명"), { target: { value: "이예지" } });
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });

        fireEvent.click(container.querySelectorAll('[data-slot="day"]')[0]);
        editNoteOn(container, "첫 회차 메모");
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });

        fireEvent.click(container.querySelectorAll('[data-slot="day"]')[1]);
        editNoteOn(container, "둘째 회차 메모");
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });

        fireEvent.click(container.querySelectorAll('[data-slot="day"]')[2]);
        pickDate(container, "3회차", "10일");
        acceptEdit();
        await waitFor(() => expect(container.querySelectorAll('[data-slot="day"]')[2]).toHaveTextContent("2026.09.10"));
        expect(adminServiceRecordEditApi.startDraft).not.toHaveBeenCalled();

        await startCommit();
        expect(adminServiceRecordEditApi.getDraft).toHaveBeenCalledWith("42");
        expect(adminServiceRecordEditApi.startDraft).toHaveBeenCalledTimes(1);
        expect(adminServiceRecordEditApi.startDraft).toHaveBeenCalledWith("42", {
            header: { momName: "이예지" },
            sessions: [
                { sessionIndex: 1, etcService: "첫 회차 메모" },
                { sessionIndex: 2, etcService: "둘째 회차 메모" },
            ],
        }, undefined, 1);
        expect(adminServiceRecordEditApi.updateDraft).toHaveBeenCalledTimes(1);
        expect(adminServiceRecordEditApi.updateDraft).toHaveBeenCalledWith("draft-1", 1, {}, undefined, undefined, [{ sessionIndex: 3, toDate: "2026-09-10", shiftFollowing: false }]);
        expect(adminServiceRecordEditApi.previewDraft).toHaveBeenCalledWith("draft-1", 2, { householdDisplay: true });
        expect(adminServiceRecordEditApi.confirmDraft).not.toHaveBeenCalled();

        confirmInPreview();
        await waitFor(() => expect(adminServiceRecordEditApi.confirmDraft).toHaveBeenCalledTimes(1));
        expect(adminServiceRecordEditApi.confirmDraft).toHaveBeenCalledWith("draft-1", 2, "preview-confirm-1", expect.any(String), { householdDisplay: true });
        await waitFor(() => expect(screen.queryByRole("button", { name: "수정 확정" })).not.toBeInTheDocument());
        expect(screen.queryByRole("button", { name: "수정 취소" })).not.toBeInTheDocument();
    });

    it("declares household display support on preview and confirm", async () => {
        const { container } = open();
        editNote(container);
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });

        await startCommit();
        confirmInPreview();
        await waitFor(() => expect(adminServiceRecordEditApi.confirmDraft).toHaveBeenCalledTimes(1));

        expect(adminServiceRecordEditApi.previewDraft).toHaveBeenCalledWith("draft-1", 1, { householdDisplay: true });
        expect(adminServiceRecordEditApi.confirmDraft).toHaveBeenCalledWith("draft-1", 1, "preview-confirm-1", expect.any(String), { householdDisplay: true });
    });

    it("discards the draft and keeps the local edits when the preview is closed", async () => {
        const { container } = open();
        editNote(container);
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });
        await startCommit();

        fireEvent.click(previewDialog().querySelector('[data-component$="_commit-preview_actions_close"]')!);

        await waitFor(() => expect(adminServiceRecordEditApi.discardDraft).toHaveBeenCalledWith("draft-1", 1));
        expect(adminServiceRecordEditApi.confirmDraft).not.toHaveBeenCalled();
        await waitFor(() => expect(screen.queryByRole("dialog", { name: "수정 내용 확인" })).not.toBeInTheDocument());
        expect(screen.getByRole("button", { name: "수정 확정" })).toBeEnabled();
        expect(container.querySelectorAll('[data-slot="day"]')[0]).toHaveTextContent("수정중");
    });

    it("reports a failed discard on preview close and lets it be retried, keeping the local edits", async () => {
        jest.mocked(adminServiceRecordEditApi.discardDraft).mockRejectedValueOnce(new AdminServiceRecordEditApiError(409, {}));
        const { container } = open();
        editNote(container);
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });
        await startCommit();

        fireEvent.click(previewDialog().querySelector('[data-component$="_commit-preview_actions_close"]')!);

        const alert = await screen.findByRole("alert");
        expect(alert).toHaveTextContent("수정 초안을 정리하지 못했어요");
        expect(screen.getByRole("button", { name: "다시 시도" })).toBeEnabled();
        expect(screen.getByRole("button", { name: "최신 기록 불러오기" })).toBeEnabled();
        expect(screen.getByRole("button", { name: "수정 확정" })).toBeEnabled();
        expect(container.querySelectorAll('[data-slot="day"]')[0]).toHaveTextContent("수정중");
        expect(adminServiceRecordEditApi.discardDraft).toHaveBeenCalledTimes(1);

        // The retry reads the draft's current version and discards only this tab's draft.
        jest.mocked(adminServiceRecordEditApi.getDraft).mockResolvedValue(makeDraftState({}, 3));
        fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));

        await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
        expect(adminServiceRecordEditApi.discardDraft).toHaveBeenCalledTimes(2);
        expect(adminServiceRecordEditApi.discardDraft).toHaveBeenLastCalledWith("draft-1", 3);
        expect(screen.getByRole("button", { name: "수정 확정" })).toBeEnabled();
    });

    describe("values the server normalizes before storing", () => {
        async function expectPreviewNotRefresh() {
            await startCommit();
            expect(screen.queryByRole("dialog", { name: refreshModalTitle })).not.toBeInTheDocument();
            expect(adminServiceRecordEditApi.previewDraft).toHaveBeenCalledTimes(1);
        }

        it("reaches the preview for etcService with trailing spaces and stages the trimmed value", async () => {
            const { container } = open();
            editNoteOn(container, "수정된 서비스  ");
            acceptEdit();
            await screen.findByRole("button", { name: "수정 확정" });

            await expectPreviewNotRefresh();
            expect(adminServiceRecordEditApi.startDraft).toHaveBeenCalledWith("42", { sessions: [{ sessionIndex: 1, etcService: "수정된 서비스" }] }, undefined, 1);
        });

        it("reaches the preview for notes with surrounding whitespace", async () => {
            const { container } = open();
            fireEvent.click(container.querySelectorAll('[data-slot="review"] [data-slot="sec-edit"]')[2]);
            fireEvent.change(screen.getAllByRole("textbox")[1], { target: { value: "  특이사항\n" } });
            fireEvent.click(screen.getByRole("button", { name: "다음" }));
            acceptEdit();
            await screen.findByRole("button", { name: "수정 확정" });

            await expectPreviewNotRefresh();
            expect(adminServiceRecordEditApi.startDraft).toHaveBeenCalledWith("42", { sessions: [{ sessionIndex: 1, notes: "특이사항" }] }, undefined, 1);
        });

        it("never stages a header value with surrounding spaces, so the server's header trim cannot diverge", () => {
            // The header validators reject any whitespace, which is why the header trim
            // is covered by the unit test of the normalization helper rather than here.
            render(<ServiceRecordAdminWizard clientId="42" overview={sessionOverview} initialDraftState={{ ...makeDraftState(), draft: null }} />);
            fireEvent.click(screen.getByRole("button", { name: "기본정보 수정" }));
            fireEvent.change(screen.getByLabelText("신생아 몸무게 (kg)"), { target: { value: " 3.5 " } });
            expect(screen.getByRole("button", { name: "수정 확인" })).toBeDisabled();
        });

        it("keeps a numeric answer exactly as typed, since the server does not coerce answers", async () => {
            const { container } = open();
            fireEvent.click(container.querySelectorAll('[data-slot="review"] [data-slot="sec-edit"]')[0]);
            const input = screen.getAllByRole("spinbutton")[0] as HTMLInputElement;
            fireEvent.change(input, { target: { value: "4" } });
            fireEvent.click(screen.getByRole("button", { name: "다음" }));
            acceptEdit();
            await screen.findByRole("button", { name: "수정 확정" });

            await expectPreviewNotRefresh();
            const sent = jest.mocked(adminServiceRecordEditApi.startDraft).mock.calls[0][1];
            expect(sent?.sessions?.[0].answers).toEqual({ [Object.keys(sent?.sessions?.[0].answers ?? {})[0]]: "4" });
        });
    });

    describe("the reload after this tab's own 수정 확정", () => {
        function stageNote() {
            const result = open();
            editNote(result.container);
            return result;
        }

        const movedDate = "2026-09-10";
        const serverDate = "2026-09-11";
        const originalDate = "2026.09.09";
        const lastSessionCard = (container: HTMLElement) => container.querySelectorAll('[data-slot="day"]')[2];

        function overviewWithMovedSession(serviceDate: string): AdminServiceRecordEditorOverview {
            const { record, scheduleProjection } = sessionOverview;
            if (!record || !scheduleProjection) throw new Error("Missing session fixture");
            return {
                ...sessionOverview,
                record: {
                    ...record,
                    endDate: serviceDate,
                    sessions: record.sessions.map((session) => session.sessionIndex === 3 ? { ...session, serviceDate } : session),
                },
                scheduleProjection: {
                    ...scheduleProjection,
                    entries: scheduleProjection.entries.map((entry) => entry.sessionIndex === 3 ? { ...entry, serviceDate } : entry),
                },
                adminEditConfirmedAtBySession: [{ sessionIndex: 3, confirmedAt: confirmResult.confirmedAt }],
            };
        }

        function stageDateMove() {
            movedDates = { 3: movedDate };
            jest.mocked(adminServiceRecordEditApi.previewDraft).mockResolvedValue({
                ...confirmPreviewResponse,
                draftVersion: 2,
                contentChanges: { headerChanged: false, changedSessionIndexes: [3] },
            } as Awaited<ReturnType<typeof adminServiceRecordEditApi.previewDraft>>);
            const result = render(<ServiceRecordAdminWizard clientId="42" overview={sessionOverview} initialDraftState={{ ...makeDraftState(), draft: null }} />);
            fireEvent.click(lastSessionCard(result.container));
            pickDate(result.container, "3회차", "10일");
            return result;
        }

        async function confirmWithHeldRefresh(
            refreshOutcome: "resolve" | "reject",
            stageEdit = stageNote,
            refreshedOverview: AdminServiceRecordEditorOverview = {
                ...sessionOverview,
                adminEditConfirmedAtBySession: [{ sessionIndex: 1, confirmedAt: "2026-11-11T00:00:00Z" }],
            },
        ) {
            let settleEditor!: () => void;
            const editorLoaded = new Promise<void>((resolve) => { settleEditor = resolve; });
            global.fetch = jest.fn().mockImplementation(async () => {
                await editorLoaded;
                if (refreshOutcome === "reject") throw new Error("network");
                return { ok: true, json: async () => ({ ...refreshedOverview }) };
            });
            const result = stageEdit();
            acceptEdit();
            await screen.findByRole("button", { name: "수정 확정" });
            await startCommit();
            confirmInPreview();
            await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));
            return { ...result, settleEditor };
        }

        it("shows no failure line or reload button while the refresh is still loading, and unlocks once it lands", async () => {
            const { container, settleEditor } = await confirmWithHeldRefresh("resolve");

            expect(adminServiceRecordEditApi.confirmDraft).toHaveBeenCalledTimes(1);
            expect(container.querySelector('[data-slot="commit-error"]')).toBeNull();
            expect(screen.queryByText(/수정 기준을 확인할 수 없습니다/)).not.toBeInTheDocument();
            expect(screen.queryByRole("button", { name: "최신 기록 불러오기" })).not.toBeInTheDocument();
            // Locked like 기본정보 수정 while the confirm / reload request is in flight.
            expect(screen.getByRole("button", { name: "기본정보 수정" })).toBeDisabled();
            expect(screen.getByRole("button", { name: "수정 이력 보기" })).toBeDisabled();

            await act(async () => { settleEditor(); });

            await waitFor(() => expect(screen.getByRole("button", { name: "기본정보 수정" })).toBeEnabled());
            expect(screen.getByRole("button", { name: "수정 이력 보기" })).toBeEnabled();
            expect(container.querySelector('[data-slot="commit-error"]')).toBeNull();
            expect(screen.queryByRole("button", { name: "최신 기록 불러오기" })).not.toBeInTheDocument();
            expect(container).not.toHaveTextContent("조회 가능");
            expect(container.querySelectorAll('[data-slot="day"]')[0]).toHaveTextContent("수정 완료");
        });

        it("tells the user the edit was saved and offers the reload when the refresh fails", async () => {
            const { settleEditor } = await confirmWithHeldRefresh("reject");
            expect(screen.queryByRole("button", { name: "최신 기록 불러오기" })).not.toBeInTheDocument();

            await act(async () => { settleEditor(); });

            expect(await screen.findByText("수정은 저장되었습니다. 최신 기록을 다시 불러와 주세요.")).toBeInTheDocument();
            expect(screen.getByRole("button", { name: "최신 기록 불러오기" })).toBeEnabled();
        });

        it("keeps the confirmed date on the card while the refresh is still loading", async () => {
            const { container, settleEditor } = await confirmWithHeldRefresh("resolve", stageDateMove, overviewWithMovedSession(movedDate));

            expect(lastSessionCard(container)).toHaveTextContent("2026.09.10");
            expect(lastSessionCard(container)).toHaveTextContent("수정 완료");
            expect(lastSessionCard(container)).not.toHaveTextContent(originalDate);

            await act(async () => { settleEditor(); });

            expect(screen.getByRole("button", { name: "기본정보 수정" })).toBeEnabled();
            expect(lastSessionCard(container)).toHaveTextContent("2026.09.10");
            expect(lastSessionCard(container)).toHaveTextContent("수정 완료");
        });

        it("shows the server's values once the refreshed overview lands", async () => {
            const { container, settleEditor } = await confirmWithHeldRefresh("resolve", stageDateMove, overviewWithMovedSession(serverDate));

            await act(async () => { settleEditor(); });

            expect(lastSessionCard(container)).toHaveTextContent("2026.09.11");
            expect(lastSessionCard(container)).not.toHaveTextContent("2026.09.10");
            expect(lastSessionCard(container)).toHaveTextContent("수정 완료");
        });

        it("keeps the confirmed date when the refresh fails, until the manual reload lands", async () => {
            const { container, settleEditor } = await confirmWithHeldRefresh("reject", stageDateMove);
            jest.mocked(global.fetch).mockResolvedValueOnce({ ok: true, json: async () => overviewWithMovedSession(serverDate) } as Response);

            await act(async () => { settleEditor(); });

            expect(screen.getByText("수정은 저장되었습니다. 최신 기록을 다시 불러와 주세요.")).toBeInTheDocument();
            expect(lastSessionCard(container)).toHaveTextContent("2026.09.10");
            expect(lastSessionCard(container)).toHaveTextContent("수정 완료");
            expect(lastSessionCard(container)).not.toHaveTextContent(originalDate);

            fireEvent.click(screen.getByRole("button", { name: "최신 기록 불러오기" }));
            await waitFor(() => expect(screen.queryByRole("button", { name: "최신 기록 불러오기" })).not.toBeInTheDocument());

            expect(lastSessionCard(container)).toHaveTextContent("2026.09.11");
            expect(lastSessionCard(container)).not.toHaveTextContent("2026.09.10");
            expect(lastSessionCard(container)).toHaveTextContent("수정 완료");
        });

        it("shows the confirmed session's day page as saved after a failed refresh", async () => {
            const { container, settleEditor } = await confirmWithHeldRefresh("reject");

            await act(async () => { settleEditor(); });
            fireEvent.click(container.querySelectorAll('[data-slot="day"]')[0]);

            expect(screen.getByRole("group", { name: /기타 서비스/ })).toHaveTextContent("수정된 서비스");
            expect(container.querySelector('[data-component$="_body_submitted-badge"]')).toHaveTextContent("수정 완료");
            expect(container.querySelector('[data-slot="old-value"]')).toBeNull();
            expect(container.querySelector('[data-slot="new-value"]')).toBeNull();
        });

        it("shows no confirmed overlay for a no_changes result", async () => {
            jest.mocked(adminServiceRecordEditApi.confirmDraft).mockResolvedValue({
                ...confirmResult, status: "no_changes",
            } as Awaited<ReturnType<typeof adminServiceRecordEditApi.confirmDraft>>);
            const { container, settleEditor } = await confirmWithHeldRefresh("resolve", stageDateMove, sessionOverview);

            expect(lastSessionCard(container)).toHaveTextContent(originalDate);
            expect(lastSessionCard(container)).not.toHaveTextContent("2026.09.10");

            await act(async () => { settleEditor(); });
        });

        it("does not treat the confirmed overlay as a pending edit", async () => {
            const { container, settleEditor } = await confirmWithHeldRefresh("resolve", stageDateMove, overviewWithMovedSession(movedDate));

            expect(container.querySelectorAll('[data-slot="day"]')).toHaveLength(3);
            for (const card of container.querySelectorAll('[data-slot="day"]')) {
                expect(card).not.toHaveTextContent("수정중");
            }
            expect(screen.queryByRole("button", { name: "수정 확정" })).not.toBeInTheDocument();
            expect(screen.queryByRole("button", { name: "수정 취소" })).not.toBeInTheDocument();

            await act(async () => { settleEditor(); });
        });
    });

    it("derives confirmed statuses from the server overview and lets a local edit take precedence", async () => {
        const { container } = render(<ServiceRecordAdminWizard clientId="42" overview={{
            ...sessionOverview,
            adminEditConfirmedAtBySession: [{ sessionIndex: 1, confirmedAt: "2026-11-11T00:00:00Z" }],
        }} initialDraftState={{ ...makeDraftState(), draft: null }} />);
        expect(container.querySelectorAll('[data-slot="day"]')[0]).toHaveTextContent("수정 완료");
        fireEvent.click(container.querySelectorAll('[data-slot="day"]')[0]);
        editNote(container);
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });
        expect(container.querySelectorAll('[data-slot="day"]')[0]).toHaveTextContent("수정중");
    });

    it.each(["confirmed", "no_changes"] as const)("marks only a confirmed batch as 수정 완료 after refresh failure (status=%s)", async (status) => {
        global.fetch = jest.fn().mockRejectedValue(new Error("refresh failed"));
        jest.mocked(adminServiceRecordEditApi.confirmDraft).mockResolvedValue({ ...confirmResult, status } as Awaited<ReturnType<typeof adminServiceRecordEditApi.confirmDraft>>);
        jest.mocked(adminServiceRecordEditApi.previewDraft).mockResolvedValue({
            ...confirmPreviewResponse,
            contentChanges: { headerChanged: false, changedSessionIndexes: [2] },
        } as Awaited<ReturnType<typeof adminServiceRecordEditApi.previewDraft>>);
        const { container } = open();
        editNote(container);
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });
        await startCommit();
        confirmInPreview();
        await screen.findByText("수정은 저장되었습니다. 최신 기록을 다시 불러와 주세요.");
        expect(global.fetch).toHaveBeenCalledTimes(1);
        const cards = container.querySelectorAll('[data-slot="day"]');
        expect(cards[0]).toHaveTextContent("제출완료");
        expect(cards[0]).not.toHaveTextContent("수정중");
        expect(cards[1]).toHaveTextContent(status === "confirmed" ? "수정 완료" : "제출완료");
        expect(cards[1]).not.toHaveTextContent("수정중");
        expect(cards[2]).toHaveTextContent("제출완료");
        expect(screen.queryByRole("button", { name: "수정 확정" })).not.toBeInTheDocument();
    });

    it("keeps a reverted session submitted when the post-confirm refresh fails", async () => {
        global.fetch = jest.fn().mockRejectedValue(new Error("refresh failed"));
        jest.mocked(adminServiceRecordEditApi.previewDraft).mockResolvedValue({
            ...confirmPreviewResponse,
            contentChanges: { headerChanged: false, changedSessionIndexes: [1] },
        } as Awaited<ReturnType<typeof adminServiceRecordEditApi.previewDraft>>);
        const { container } = open();
        editNote(container);
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });
        fireEvent.click(container.querySelectorAll('[data-slot="day"]')[1]);
        editNoteOn(container, "임시 수정");
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });
        fireEvent.click(container.querySelectorAll('[data-slot="day"]')[1]);
        editNoteOn(container, "");
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });
        expect(container.querySelectorAll('[data-slot="day"]')[1]).toHaveTextContent("수정중");
        await startCommit();
        expect(adminServiceRecordEditApi.startDraft).toHaveBeenCalledWith("42", {
            sessions: [{ sessionIndex: 1, etcService: "수정된 서비스" }, { sessionIndex: 2, etcService: "" }],
        }, undefined, 1);
        confirmInPreview();
        await screen.findByText("수정은 저장되었습니다. 최신 기록을 다시 불러와 주세요.");
        const cards = container.querySelectorAll('[data-slot="day"]');
        expect(cards[0]).toHaveTextContent("수정 완료");
        expect(cards[1]).toHaveTextContent("제출완료");
        expect(cards[1]).not.toHaveTextContent("수정중");
    });

    it("uses the refreshed server confirmation list instead of the preview list", async () => {
        global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ ...sessionOverview,
            adminEditConfirmedAtBySession: [{ sessionIndex: 1, confirmedAt: "2026-11-11T00:00:00Z" }],
        }) });
        jest.mocked(adminServiceRecordEditApi.previewDraft).mockResolvedValue({
            ...confirmPreviewResponse,
            contentChanges: { headerChanged: false, changedSessionIndexes: [1, 2] },
        } as Awaited<ReturnType<typeof adminServiceRecordEditApi.previewDraft>>);
        const { container } = open();
        editNote(container);
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });
        await startCommit();
        confirmInPreview();
        await waitFor(() => expect(screen.getByRole("button", { name: "기본정보 수정" })).toBeEnabled());
        expect(global.fetch).toHaveBeenCalledTimes(1);
        const cards = container.querySelectorAll('[data-slot="day"]');
        expect(cards[0]).toHaveTextContent("수정 완료");
        expect(cards[1]).toHaveTextContent("제출완료");
        expect(cards[1]).not.toHaveTextContent("수정 완료");
    });

    it("replaces interim confirmations after a failed refresh and successful manual reload", async () => {
        global.fetch = jest.fn().mockRejectedValueOnce(new Error("refresh failed"))
            .mockResolvedValue({ ok: true, json: async () => ({ ...sessionOverview,
                adminEditConfirmedAtBySession: [{ sessionIndex: 1, confirmedAt: "2026-11-11T00:00:00Z" }],
            }) });
        jest.mocked(adminServiceRecordEditApi.previewDraft).mockResolvedValue({
            ...confirmPreviewResponse,
            contentChanges: { headerChanged: false, changedSessionIndexes: [1, 2] },
        } as Awaited<ReturnType<typeof adminServiceRecordEditApi.previewDraft>>);
        const { container } = open();
        editNote(container);
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });
        await startCommit();
        confirmInPreview();
        await screen.findByText("수정은 저장되었습니다. 최신 기록을 다시 불러와 주세요.");
        expect(container.querySelectorAll('[data-slot="day"]')[1]).toHaveTextContent("수정 완료");
        fireEvent.click(screen.getByRole("button", { name: "최신 기록 불러오기" }));
        await waitFor(() => expect(screen.queryByRole("button", { name: "최신 기록 불러오기" })).not.toBeInTheDocument());
        const cards = container.querySelectorAll('[data-slot="day"]');
        expect(cards[0]).toHaveTextContent("수정 완료");
        expect(cards[1]).toHaveTextContent("제출완료");
    });

    it("asks before 수정 취소 and clears only the local edits without a server call", async () => {
        const { container } = open();
        editNote(container);
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });

        fireEvent.click(screen.getByRole("button", { name: "수정 취소" }));
        const dialog = screen.getByRole("dialog", { name: "모든 수정사항을 취소할까요?" });
        fireEvent.click(within(dialog).getByRole("button", { name: "닫기" }));
        await waitFor(() => expect(screen.queryByRole("dialog", { name: "모든 수정사항을 취소할까요?" })).not.toBeInTheDocument());
        expect(screen.getByRole("button", { name: "수정 확정" })).toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "수정 취소" }));
        fireEvent.click(within(screen.getByRole("dialog", { name: "모든 수정사항을 취소할까요?" })).getByRole("button", { name: "수정 취소" }));
        await waitFor(() => expect(screen.queryByRole("button", { name: "수정 확정" })).not.toBeInTheDocument());
        expect(container.querySelectorAll('[data-slot="day"]')[0]).not.toHaveTextContent("수정중");
        for (const call of [adminServiceRecordEditApi.getDraft, adminServiceRecordEditApi.startDraft, adminServiceRecordEditApi.updateDraft,
            adminServiceRecordEditApi.previewDraft, adminServiceRecordEditApi.confirmDraft, adminServiceRecordEditApi.discardDraft]) {
            expect(call).not.toHaveBeenCalled();
        }
    });

    it("opens the refresh modal instead of previewing when the source changed since load", async () => {
        const echo = jest.mocked(adminServiceRecordEditApi.startDraft).getMockImplementation()!;
        jest.mocked(adminServiceRecordEditApi.startDraft).mockImplementation(async (...args) => ({
            ...(await echo(...args)), sourceFingerprint: "source-2", sourceCaseVersion: 2,
        }));
        const { container } = open();
        editNote(container);
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });
        fireEvent.click(screen.getByRole("button", { name: "수정 확정" }));
        await screen.findByRole("dialog", { name: refreshModalTitle });
        expect(adminServiceRecordEditApi.updateDraft).not.toHaveBeenCalled();
        expect(adminServiceRecordEditApi.previewDraft).not.toHaveBeenCalled();
        expect(adminServiceRecordEditApi.confirmDraft).not.toHaveBeenCalled();
        expect(adminServiceRecordEditApi.discardDraft).toHaveBeenCalledWith("draft-1", 1);
        expect(container.querySelectorAll('[data-slot="day"]')[0]).toHaveTextContent("수정중");
    });

    it("fails closed when the displayed source has no verified identity", async () => {
        const { container } = render(<ServiceRecordAdminWizard clientId="42" overview={sessionOverview} />);
        fireEvent.click(container.querySelectorAll('[data-slot="day"]')[0]);
        expect(container.querySelectorAll('[data-slot="review"] [data-slot="sec-edit"]')[0]).toBeUndefined();
        expect(screen.getByRole("button", { name: "최신 기록 불러오기" })).toBeInTheDocument();
        expect(adminServiceRecordEditApi.updateDraft).not.toHaveBeenCalled();
    });

    it("ignores an ACTIVE server draft on load and discards it at the start of 수정 확정", async () => {
        const existing = makeDraftState({ header: { momName: "기존 수정 산모" }, sessions: [{ sessionIndex: 2, etcService: "이전 수정 내용" }] }, 2);
        jest.mocked(adminServiceRecordEditApi.getDraft).mockResolvedValue(existing);
        const { container } = render(<ServiceRecordAdminWizard clientId="42" overview={sessionOverview} initialDraftState={existing} />);

        expect(container.querySelector('[data-component$="_save-error"]')).toBeNull();
        expect(container).not.toHaveTextContent("이전 수정사항");
        expect(screen.queryByRole("button", { name: "이전 수정사항 검토" })).not.toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "수정 확정" })).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: "기본정보 수정" })).toBeEnabled();
        expect(screen.queryByRole("button", { name: "기본정보 확인" })).not.toBeInTheDocument();
        expect(container.querySelectorAll('[data-slot="day"]')[1]).not.toHaveTextContent("수정중");
        fireEvent.click(container.querySelectorAll('[data-slot="day"]')[1]);
        expect(container).not.toHaveTextContent("이전 수정 내용");
        expect(container.querySelector('[data-component$="_body_date-edit"]')).toBeEnabled();
        editNote(container);
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });
        expect(adminServiceRecordEditApi.discardDraft).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole("button", { name: "수정 확정" }));
        await screen.findByRole("dialog", { name: "수정 내용 확인" });

        expect(adminServiceRecordEditApi.discardDraft).toHaveBeenCalledWith("draft-1", 2);
        expect(jest.mocked(adminServiceRecordEditApi.discardDraft).mock.invocationCallOrder[0])
            .toBeLessThan(jest.mocked(adminServiceRecordEditApi.startDraft).mock.invocationCallOrder[0]);
        // Only this session's edit reaches the new draft, never the leftover one.
        expect(adminServiceRecordEditApi.startDraft).toHaveBeenCalledWith("42", { sessions: [{ sessionIndex: 2, etcService: "수정된 서비스" }] }, undefined, 1);
    });

    it("stages basic-information editing and saves it only after 수정 확정", async () => {
        jest.mocked(adminServiceRecordEditApi.previewDraft).mockResolvedValue({
            ...confirmPreviewResponse, contentChanges: { headerChanged: true, changedSessionIndexes: [] },
        } as Awaited<ReturnType<typeof adminServiceRecordEditApi.previewDraft>>);
        render(<ServiceRecordAdminWizard clientId="42" overview={sessionOverview} initialDraftState={{ ...makeDraftState(), draft: null }} />);
        fireEvent.click(screen.getByRole("button", { name: "기본정보 수정" }));
        fireEvent.change(screen.getByDisplayValue("김산모"), { target: { value: "이예지" } });
        expect(adminServiceRecordEditApi.startDraft).not.toHaveBeenCalled();
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });
        expect(screen.queryByRole("button", { name: "기본정보 수정" })).not.toBeInTheDocument();
        expect(adminServiceRecordEditApi.startDraft).not.toHaveBeenCalled();
        await startCommit();
        expect(adminServiceRecordEditApi.startDraft).toHaveBeenCalledWith("42", { header: { momName: "이예지" } }, undefined, 1);
        expect(adminServiceRecordEditApi.updateDraft).not.toHaveBeenCalled();
        confirmInPreview();
        await waitFor(() => expect(adminServiceRecordEditApi.confirmDraft).toHaveBeenCalledTimes(1));
    });

    it("shows no message in the basic-information editor until a field is edited", () => {
        const { container } = render(<ServiceRecordAdminWizard clientId="42" overview={sessionOverview} initialDraftState={{ ...makeDraftState(), draft: null }} />);
        fireEvent.click(screen.getByRole("button", { name: "기본정보 수정" }));

        const slots = Array.from(container.querySelectorAll('[data-slot="lab-msg"]'));
        expect(slots).toHaveLength(6);
        for (const slot of slots) expect(slot).toBeEmptyDOMElement();
        expect(container.querySelector(".field-helper")).toBeNull();

        const birth = screen.getByLabelText(/^산모 생년월일/);
        fireEvent.focus(birth);
        fireEvent.change(birth, { target: { value: "1999" } });
        expect(document.getElementById(birth.getAttribute("aria-describedby")!)).toHaveTextContent("예: 19940315");
        expect(document.getElementById(birth.getAttribute("aria-describedby")!)).toHaveAttribute("data-tone", "hint");
    });

    it("shows the date reason inline, preserves the formatted invalid value, and blocks confirmation", () => {
        render(<ServiceRecordAdminWizard clientId="42" overview={sessionOverview} initialDraftState={{ ...makeDraftState(), draft: null }} />);
        fireEvent.click(screen.getByRole("button", { name: "기본정보 수정" }));

        const input = screen.getByLabelText(/^신생아 출생일자/);
        fireEvent.change(input, { target: { value: "20260230" } });

        expect(input).toHaveValue("2026-02-30");
        expect(input).toHaveAttribute("aria-invalid", "true");
        expect(input).toHaveAttribute("aria-describedby");
        const errorId = input.getAttribute("aria-describedby");
        expect(errorId).toBeTruthy();
        expect(document.getElementById(errorId!)).toHaveTextContent("존재하지 않는 날짜예요");
        expect(document.getElementById(errorId!)).toHaveAttribute("data-component", expect.stringContaining("baby-birth"));

        const confirm = screen.getByRole("button", { name: "수정 확인" });
        expect(confirm).toBeDisabled();
        fireEvent.click(confirm);
        expect(adminServiceRecordEditApi.startDraft).not.toHaveBeenCalled();
        expect(adminServiceRecordEditApi.updateDraft).not.toHaveBeenCalled();
        expect(adminServiceRecordEditApi.confirmDraft).not.toHaveBeenCalled();
        expect(screen.getByDisplayValue("2026-02-30")).toBeInTheDocument();
    });

    it("shows the weight reason inline and keeps a nonpositive entry from confirmation", () => {
        render(<ServiceRecordAdminWizard clientId="42" overview={sessionOverview} initialDraftState={{ ...makeDraftState(), draft: null }} />);
        fireEvent.click(screen.getByRole("button", { name: "기본정보 수정" }));

        const input = screen.getByLabelText("신생아 몸무게 (kg)");
        fireEvent.change(input, { target: { value: "-1" } });

        expect(input).toHaveValue("-1");
        expect(input).toHaveAttribute("aria-invalid", "true");
        const errorId = input.getAttribute("aria-describedby");
        expect(errorId).toBeTruthy();
        expect(document.getElementById(errorId!)).toHaveTextContent("0보다 큰 숫자");
        expect(document.getElementById(errorId!)).toHaveAttribute("data-component", expect.stringContaining("baby-weight"));
        expect(screen.getByRole("button", { name: "수정 확인" })).toBeDisabled();
    });

    it("validates only changed header fields when legacy values remain untouched", async () => {
        const legacyOverview = {
            ...sessionOverview,
            record: {
                ...sessionOverview.record,
                header: { ...header, babyBirth: "2026-09-01", babyWeight: "Infinity" },
            },
        } as unknown as AdminServiceRecordEditorOverview;

        render(<ServiceRecordAdminWizard clientId="42" overview={legacyOverview} initialDraftState={{ ...makeDraftState(), draft: null }} />);
        fireEvent.click(screen.getByRole("button", { name: "기본정보 수정" }));
        expect(screen.getByLabelText(/^신생아 출생일자/)).toHaveValue("2026-09-01");
        expect(screen.getByLabelText("신생아 몸무게 (kg)")).toHaveValue("Infinity");
        fireEvent.change(screen.getByLabelText("산모 성명"), { target: { value: "이예지" } });

        const confirm = screen.getByRole("button", { name: "수정 확인" });
        expect(confirm).toBeEnabled();
        fireEvent.click(confirm);
        await screen.findByRole("button", { name: "수정 확정" });
        await startCommit();
        expect(adminServiceRecordEditApi.startDraft).toHaveBeenCalledWith("42", { header: { momName: "이예지" } }, undefined, 1);
    });

    it("rejects newly entered name whitespace even when untouched birthdays are legacy values", () => {
        render(<ServiceRecordAdminWizard clientId="42" overview={sessionOverview} initialDraftState={{ ...makeDraftState(), draft: null }} />);
        fireEvent.click(screen.getByRole("button", { name: "기본정보 수정" }));
        const name = screen.getByLabelText("산모 성명");
        fireEvent.change(name, { target: { value: "이 예지" } });
        expect(name).toHaveValue("이 예지");
        expect(name).toHaveAttribute("aria-invalid", "true");
        expect(document.getElementById(name.getAttribute("aria-describedby")!)).toHaveTextContent("띄어쓰기");
        const confirm = screen.getByRole("button", { name: "수정 확인" });
        expect(confirm).toBeDisabled();
        fireEvent.click(confirm);
        expect(adminServiceRecordEditApi.startDraft).not.toHaveBeenCalled();
        expect(adminServiceRecordEditApi.updateDraft).not.toHaveBeenCalled();
        expect(adminServiceRecordEditApi.confirmDraft).not.toHaveBeenCalled();
        fireEvent.change(name, { target: { value: "이예지" } });
        expect(name).not.toHaveAttribute("aria-invalid", "true");
        expect(confirm).toBeEnabled();
    });

    it("formats a changed birthday and stages only that ISO value", async () => {
        render(<ServiceRecordAdminWizard clientId="42" overview={sessionOverview} initialDraftState={{ ...makeDraftState(), draft: null }} />);
        fireEvent.click(screen.getByRole("button", { name: "기본정보 수정" }));
        const birth = screen.getByLabelText(/^산모 생년월일/);
        expect(birth).toHaveAttribute("placeholder", "1994-03-15");
        expect(screen.getByLabelText(/^신생아 출생일자/)).toHaveAttribute("placeholder", "2026-09-20");
        fireEvent.change(birth, { target: { value: "19990101" } });
        expect(birth).toHaveValue("1999-01-01");
        expect(birth).not.toHaveAttribute("aria-invalid", "true");
        expect(screen.getByLabelText(/^신생아 출생일자/)).toHaveValue("260714");
        expect(adminServiceRecordEditApi.startDraft).not.toHaveBeenCalled();
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });
        await startCommit();
        expect(adminServiceRecordEditApi.startDraft).toHaveBeenCalledWith("42", { header: { momBirth: "1999-01-01" } }, undefined, 1);
    });

    it.each(["김산모", "900101", "김아기", "260714", "3.2"])("does not save when a required header value (%s) is blank", (value) => {
        render(<ServiceRecordAdminWizard clientId="42" overview={sessionOverview} initialDraftState={{ ...makeDraftState(), draft: null }} />);
        fireEvent.click(screen.getByRole("button", { name: "기본정보 수정" }));
        fireEvent.change(screen.getByDisplayValue(value), { target: { value: " " } });
        const confirm = screen.getByRole("button", { name: "수정 확인" });
        expect(confirm).toBeDisabled();
        fireEvent.click(confirm);
        expect(adminServiceRecordEditApi.startDraft).not.toHaveBeenCalled();
        expect(adminServiceRecordEditApi.updateDraft).not.toHaveBeenCalled();
        expect(adminServiceRecordEditApi.confirmDraft).not.toHaveBeenCalled();
    });

    it("shows unchanged 확인 when an edit is reverted", () => {
        const { container } = open();
        fireEvent.click(container.querySelectorAll('[data-slot="review"] [data-slot="sec-edit"]')[2]);
        fireEvent.change(screen.getAllByRole("textbox")[0], { target: { value: "수정" } });
        fireEvent.change(screen.getAllByRole("textbox")[0], { target: { value: "" } });
        fireEvent.click(screen.getByRole("button", { name: "다음" }));
        expect(screen.getByRole("button", { name: "확인" })).toBeInTheDocument();
    });

    it("picking the next session date opens the follow prompt with only the suffix move enabled, then stages it", async () => {
        const { container } = open();
        fireEvent.click(container.querySelector('[data-component$="_body_date-edit"]')!);
        fireEvent.click(screen.getByRole("button", { name: /^2026\.09\.08\(/ }));
        fireEvent.click(within(screen.getByRole("dialog", { name: "1회차 서비스 제공일 수정" })).getByRole("button", { name: "선택" }));
        const modal = screen.getByRole("dialog", { name: "뒷 회차들도 변경할까요?" });
        expect(modal).toHaveTextContent("1회차의 서비스 제공일을 1영업일만큼 변경합니다. 뒷 회차들도 동일하게 변경할까요?");
        expect(modal).toHaveTextContent("다음 회차와 날짜가 겹쳐 뒷 회차들을 그대로 둘 수 없어요.");
        expect(within(modal).getByRole("button", { name: "그대로 두기" })).toBeDisabled();
        expect(within(modal).getByRole("button", { name: "변경하기" })).toBeEnabled();
        fireEvent.keyDown(modal, { key: "Escape" });
        expect(adminServiceRecordEditApi.updateDraft).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: /^2026\.09\.08\(/ }));
        fireEvent.click(within(screen.getByRole("dialog", { name: "1회차 서비스 제공일 수정" })).getByRole("button", { name: "선택" }));
        fireEvent.click(within(screen.getByRole("dialog", { name: "뒷 회차들도 변경할까요?" })).getByRole("button", { name: "변경하기" }));
        expect(container.querySelector('[data-component$="_body_service-date_row"]')).toHaveTextContent("2026.09.08");
        expect(screen.getByRole("button", { name: "수정 확인" })).toBeInTheDocument();
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });
        fireEvent.click(container.querySelectorAll('[data-slot="day"]')[0]);
        fireEvent.click(container.querySelector('[data-component$="_body_date-edit"]')!);
        expect(screen.getByRole("button", { name: "2026.09.09(수) 2회차" })).toBeEnabled();
        expect(screen.getByRole("button", { name: "2026.09.10(목) 3회차" })).toBeEnabled();
        fireEvent.click(screen.getByRole("button", { name: "취소" }));
        expect(adminServiceRecordEditApi.updateDraft).not.toHaveBeenCalled();
    });

    it("keeps an earlier session selectable and reports the existing session-order error on apply", () => {
        const { container } = render(<ServiceRecordAdminWizard clientId="42" overview={sessionOverview} initialDraftState={{ ...makeDraftState(), draft: null }} />);
        fireEvent.click(container.querySelectorAll('[data-slot="day"]')[1]);
        fireEvent.click(container.querySelector('[data-component$="_body_date-edit"]')!);
        const earlier = screen.getByRole("button", { name: "2026.09.07(월) 1회차" });
        expect(earlier).toBeEnabled();
        fireEvent.click(earlier);
        fireEvent.click(within(screen.getByRole("dialog", { name: "2회차 서비스 제공일 수정" })).getByRole("button", { name: "선택" }));
        expect(screen.getByRole("alert")).toHaveTextContent("회차 순서와 제공일을 확인해 주세요.");
        expect(screen.queryByRole("dialog", { name: "뒷 회차들도 변경할까요?" })).not.toBeInTheDocument();
        expect(adminServiceRecordEditApi.updateDraft).not.toHaveBeenCalled();
    });

    it("labels a planned session from the vector even when it has no stored row", () => {
        const plannedOverview = { ...sessionOverview, record: { ...sessionOverview.record!,
            sessions: sessionOverview.record!.sessions.filter((session) => session.sessionIndex !== 2),
        } };
        const { container } = render(<ServiceRecordAdminWizard clientId="42" overview={plannedOverview} initialDraftState={{ ...makeDraftState(), draft: null }} />);
        fireEvent.click(container.querySelectorAll('[data-slot="day"]')[0]);
        fireEvent.click(container.querySelector('[data-component$="_body_date-edit"]')!);
        expect(screen.getByRole("button", { name: "2026.09.08(화) 2회차" })).toBeEnabled();
        expect(screen.getByRole("button", { name: "2026.09.07(월) 현재" })).toBeInTheDocument();
        expect(screen.getByText("서비스 기간: 09.07(월) ~ 09.09(수)")).toBeVisible();
    });

    describe("branch calendar", () => {
        const defaultImplementation = jest.mocked(useBusinessDayCalendar).getMockImplementation();
        const branchCalendar = createKrBusinessDayCalendar([...KR_BUILTIN_HOLIDAYS, "2026-09-10"], {
            version: "kr-db-test",
            supportedYears: [2025, 2026, 2027],
        });
        const mockCalendarResult = (overrides: Partial<ReturnType<typeof useBusinessDayCalendar>>) => {
            jest.mocked(useBusinessDayCalendar).mockReturnValue({
                calendar: branchCalendar,
                ready: true,
                error: null,
                retry: jest.fn(),
                refreshForSave: async () => ({ ok: true, calendar: branchCalendar, changed: false }),
                version: branchCalendar.version,
                ...overrides,
            });
        };
        afterEach(() => {
            jest.mocked(useBusinessDayCalendar).mockImplementation(defaultImplementation!);
        });

        it.each([true, false])("blocks a freshly changed suffix before writing a draft (changed=%s)", async (changed) => {
            const refreshForSave = jest.fn().mockResolvedValue({ ok: true, calendar: branchCalendar, changed });
            mockCalendarResult({ calendar: KR_BUILTIN_CALENDAR_FOR_TEST, refreshForSave });
            const { container } = open();
            fireEvent.click(container.querySelector('[data-component$="_body_date-edit"]')!);
            fireEvent.click(screen.getByRole("button", { name: /^2026\.09\.08\(/ }));
            fireEvent.click(within(screen.getByRole("dialog", { name: "1회차 서비스 제공일 수정" })).getByRole("button", { name: "선택" }));
            fireEvent.click(within(screen.getByRole("dialog", { name: "뒷 회차들도 변경할까요?" })).getByRole("button", { name: "변경하기" }));
            fireEvent.click(screen.getByRole("button", { name: "수정 확인" }));
            await screen.findByText("공휴일 정보가 바뀌어 날짜를 다시 계산했어요. 수정 확인을 다시 눌러 주세요.");
            expect(adminServiceRecordEditApi.startDraft).not.toHaveBeenCalled();
            expect(adminServiceRecordEditApi.updateDraft).not.toHaveBeenCalled();
            expect(adminServiceRecordEditApi.confirmDraft).not.toHaveBeenCalled();
            expect(screen.getByRole("button", { name: "수정 확인" })).toBeEnabled();
        });

        it("blocks a date move when save refresh fails without locking the editor", async () => {
            mockCalendarResult({ refreshForSave: async () => ({ ok: false }) });
            const { container } = open();
            fireEvent.click(container.querySelector('[data-component$="_body_date-edit"]')!);
            fireEvent.click(screen.getByRole("button", { name: /^2026\.09\.08\(/ }));
            fireEvent.click(within(screen.getByRole("dialog", { name: "1회차 서비스 제공일 수정" })).getByRole("button", { name: "선택" }));
            fireEvent.click(within(screen.getByRole("dialog", { name: "뒷 회차들도 변경할까요?" })).getByRole("button", { name: "변경하기" }));
            fireEvent.click(screen.getByRole("button", { name: "수정 확인" }));
            await screen.findByText("공휴일 정보를 불러오지 못했어요.");
            expect(adminServiceRecordEditApi.updateDraft).not.toHaveBeenCalled();
            expect(adminServiceRecordEditApi.confirmDraft).not.toHaveBeenCalled();
            expect(screen.getByRole("button", { name: "수정 확인" })).toBeEnabled();
        });

        it("applies a branch-added holiday to the date choices and to the following-session shift", () => {
            mockCalendarResult({});
            const { container } = open();
            fireEvent.click(container.querySelector('[data-component$="_body_date-edit"]')!);
            expect(screen.getByRole("button", { name: /^2026\.09\.10\(/ })).toBeDisabled();
            fireEvent.click(screen.getByRole("button", { name: /^2026\.09\.11\(/ }));
            fireEvent.click(within(screen.getByRole("dialog", { name: "1회차 서비스 제공일 수정" })).getByRole("button", { name: "선택" }));
            // 09-07 -> 09-11 skips the 09-10 branch holiday: 3 business days (4 with the built-in list).
            expect(screen.getByRole("dialog", { name: "뒷 회차들도 변경할까요?" })).toHaveTextContent("1회차의 서비스 제공일을 3영업일만큼 변경합니다.");
        });

        it("keeps the confirm action disabled and explains why until the calendar is ready", () => {
            mockCalendarResult({ ready: false, calendar: KR_BUILTIN_CALENDAR_FOR_TEST });
            const result = open();
            expect(result.container.querySelector('[data-component$="_body_date-edit"]')).toBeDisabled();
            expect(screen.getByText("공휴일 정보를 불러오는 중이에요…")).toBeInTheDocument();
            editNote(result.container);
            expect(screen.getByRole("button", { name: "수정 확인" })).toBeDisabled();
            fireEvent.click(screen.getByRole("button", { name: "수정 확인" }));
            expect(adminServiceRecordEditApi.startDraft).not.toHaveBeenCalled();

            mockCalendarResult({});
            result.rerender(<ServiceRecordAdminWizard clientId="42" overview={sessionOverview} initialDraftState={{ ...makeDraftState(), draft: null }} />);
            expect(screen.getByRole("button", { name: "수정 확인" })).toBeEnabled();
        });

        it("offers a retry when the calendar failed to load", () => {
            const retry = jest.fn();
            mockCalendarResult({ ready: false, error: "load-failed", retry, calendar: KR_BUILTIN_CALENDAR_FOR_TEST });
            open();
            fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
            expect(retry).toHaveBeenCalledTimes(1);
        });
    });

    it.each([
        [new Error("network"), "저장 결과를 확인하지 못했습니다. 수정사항은 이 화면에 남아 있어요."],
        [new AdminServiceRecordEditApiError(500, {}), "저장 결과를 확인하지 못했습니다. 수정사항은 이 화면에 남아 있어요."],
        [new AdminServiceRecordEditApiError(503, {}), "서버 응답이 늦어 저장을 확인하지 못했어요. 잠시 후 다시 시도해 주세요. 수정사항은 이 화면에 남아 있어요."],
    ] as const)("retries an unknown confirmation result (%p) with exactly the same request", async (failure, message) => {
        jest.mocked(adminServiceRecordEditApi.confirmDraft).mockRejectedValueOnce(failure);
        const { container } = open();
        editNote(container);
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });
        await startCommit();
        confirmInPreview();
        await waitFor(() => expect(adminServiceRecordEditApi.confirmDraft).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(within(previewDialog()).getByRole("button", { name: "수정 확정" })).toBeEnabled());
        expect(within(previewDialog()).getByText(message)).toBeInTheDocument();
        confirmInPreview();
        await waitFor(() => expect(adminServiceRecordEditApi.confirmDraft).toHaveBeenCalledTimes(2));
        const calls = jest.mocked(adminServiceRecordEditApi.confirmDraft).mock.calls;
        expect(calls[1]).toEqual(calls[0]);
        expect(adminServiceRecordEditApi.startDraft).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["2026-09-07", /^2026\.09\.16\(/, /^2026\.09\.17\(/],
        ["2026-08-31", /^2026\.08\.31\(/, /^2026\.08\.28\(/],
    ] as const)("uses the case window's inclusive edges in the date dialog (current %s)", (firstDate, edge, outside) => {
        const record = sessionOverview.record!;
        const projection = sessionOverview.scheduleProjection!;
        const boundedOverview = {
            ...sessionOverview,
            record: { ...record, sessions: record.sessions.map((session) => session.sessionIndex === 1
                ? { ...session, serviceDate: firstDate } : session) },
            scheduleProjection: { ...projection, entries: projection.entries.map((entry) => entry.sessionIndex === 1
                ? { ...entry, serviceDate: firstDate, originalDate: firstDate } : entry) },
        };
        const { container } = render(<ServiceRecordAdminWizard clientId="42" overview={boundedOverview} initialDraftState={{ ...makeDraftState(), draft: null }} />);
        fireEvent.click(container.querySelectorAll('[data-slot="day"]')[0]);
        fireEvent.click(container.querySelector('[data-component$="_body_date-edit"]')!);
        // Case 09-07 .. 09-09 allows 08-31 .. 09-16, regardless of the current session date.
        expect(screen.getByRole("button", { name: edge })).toBeEnabled();
        expect(screen.getByRole("button", { name: outside })).toBeDisabled();
        fireEvent.click(screen.getByRole("button", { name: edge }));
    });

    it.each([
        [400, "SERVICE_DATE_OUT_OF_RANGE", "고를 수 있는 기간이 아니에요 (3회차)"],
        [400, "SCHEDULE_WITH_DATE_MOVE", "저장 결과를 확인하지 못했습니다. 수정사항은 이 화면에 남아 있어요."],
        [400, "REALIGNMENT_REQUIRES_MANUAL_SCHEDULE", "저장 결과를 확인하지 못했습니다. 수정사항은 이 화면에 남아 있어요."],
        [400, "UNKNOWN_SCHEDULE_CODE", "저장 결과를 확인하지 못했습니다. 수정사항은 이 화면에 남아 있어요."],
        [500, "SERVICE_DATE_OUT_OF_RANGE", "저장 결과를 확인하지 못했습니다. 수정사항은 이 화면에 남아 있어요."],
    ])("explains a refused date move safely (status %s, code %s)", async (status, scheduleCode, label) => {
        jest.mocked(adminServiceRecordEditApi.updateDraft).mockRejectedValueOnce(new AdminServiceRecordEditApiError(status, {
            code: "VALIDATION_FAILED", scheduleCode, sessionIndex: 3,
        }));
        const { container } = render(<ServiceRecordAdminWizard clientId="42" overview={sessionOverview} initialDraftState={{ ...makeDraftState(), draft: null }} />);
        fireEvent.click(container.querySelectorAll('[data-slot="day"]')[2]);
        pickDate(container, "3회차", "10일");
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });
        fireEvent.click(screen.getByRole("button", { name: "수정 확정" }));
        await screen.findByText(label);
        expect(adminServiceRecordEditApi.updateDraft).toHaveBeenCalledWith("draft-1", 1, {}, undefined, undefined, [{
            sessionIndex: 3, toDate: "2026-09-10", shiftFollowing: false,
        }]);
        expect(adminServiceRecordEditApi.previewDraft).not.toHaveBeenCalled();
        expect(container.querySelectorAll('[data-slot="day"]')[2]).toHaveTextContent("수정중");
    });

    it("shows the Korean out-of-window preview reason and prevents confirm", async () => {
        jest.mocked(adminServiceRecordEditApi.previewDraft).mockResolvedValue({
            ...confirmPreviewResponse,
            blockingReasons: [{ code: "SERVICE_DATE_OUT_OF_RANGE", message: "고를 수 있는 기간이 아니에요.", sessionIndex: 1 }],
        } as Awaited<ReturnType<typeof adminServiceRecordEditApi.previewDraft>>);
        const { container } = open();
        editNote(container);
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });
        await startCommit();
        expect(within(previewDialog()).getByText("고를 수 있는 기간이 아니에요 (1회차)")).toBeInTheDocument();
        expect(within(previewDialog()).queryByRole("button", { name: "수정 확정" })).not.toBeInTheDocument();
        expect(adminServiceRecordEditApi.confirmDraft).not.toHaveBeenCalled();
    });

    it("stages an approved collision shift and sends it with the explicit suffix flag on 수정 확정", async () => {
        const after = sessionOverview.scheduleProjection!.entries.map((entry, index) => ({ ...entry, serviceDate: ["2026-09-08", "2026-09-09", "2026-09-10"][index] }));
        movedDates = { 1: "2026-09-08", 2: "2026-09-09", 3: "2026-09-10" };
        jest.mocked(adminServiceRecordEditApi.previewDraft).mockResolvedValue({
            ...confirmPreviewResponse, draftVersion: 2,
            before: { startDate: dates[0], endDate: dates[2], sessions: sessionOverview.scheduleProjection!.entries },
            after: { startDate: "2026-09-08", endDate: "2026-09-10", sessions: after },
            contentChanges: { headerChanged: false, changedSessionIndexes: [1, 2, 3] },
        } as Awaited<ReturnType<typeof adminServiceRecordEditApi.previewDraft>>);
        const { container } = open();
        pickDate(container, "1회차", "8일", "변경하기");
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });
        const days = container.querySelectorAll('[data-slot="day"]');
        expect(days[0]).toHaveTextContent("2026.09.08");
        expect(days[2]).toHaveTextContent("2026.09.10");
        expect(adminServiceRecordEditApi.updateDraft).not.toHaveBeenCalled();
        await startCommit();
        expect(adminServiceRecordEditApi.startDraft).toHaveBeenCalledWith("42", undefined, undefined, 1);
        expect(adminServiceRecordEditApi.updateDraft).toHaveBeenCalledWith("draft-1", 1, {}, undefined, undefined, [{ sessionIndex: 1, toDate: "2026-09-08", shiftFollowing: true }]);
        confirmInPreview();
        await waitFor(() => expect(adminServiceRecordEditApi.confirmDraft).toHaveBeenCalledTimes(1));
    });

    it("keeps the original version on an empty start when the case changes after preflight", async () => {
        const freshState = { ...makeDraftState(), sourceFingerprint: "inserted-source", sourceCaseVersion: 2 };
        jest.mocked(adminServiceRecordEditApi.startDraft).mockImplementationOnce(async () => {
            jest.mocked(adminServiceRecordEditApi.getDraft).mockResolvedValue(freshState);
            throw new AdminServiceRecordEditApiError(409, { code: "REQUEST_CONFLICT" });
        });
        const { container } = open();
        pickDate(container, "1회차", "8일", "변경하기");
        acceptEdit();
        fireEvent.click(await screen.findByRole("button", { name: "수정 확정" }));

        await waitFor(() => expect(adminServiceRecordEditApi.startDraft).toHaveBeenCalledWith("42", undefined, undefined, 1));
        expect(await screen.findByRole("dialog", { name: "새로운 수정 사항이 있어서 새로고침이 필요해요" })).toBeInTheDocument();
        expect(adminServiceRecordEditApi.updateDraft).not.toHaveBeenCalled();
        expect(adminServiceRecordEditApi.previewDraft).not.toHaveBeenCalled();
        expect(adminServiceRecordEditApi.startDraft).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["변경하기", true, ["2026-09-04", "2026-09-07", "2026-09-08"]],
        ["그대로 두기", false, ["2026-09-04", "2026-09-08", "2026-09-09"]],
    ] as const)("asks whether to move later sessions when a date moves earlier (%s)", async (label, shiftFollowing, afterDates) => {
        const after = sessionOverview.scheduleProjection!.entries.map((entry, index) => ({ ...entry, serviceDate: afterDates[index] }));
        movedDates = Object.fromEntries(afterDates.map((date, index) => [index + 1, date]));
        jest.mocked(adminServiceRecordEditApi.previewDraft).mockResolvedValue({
            ...confirmPreviewResponse, draftVersion: 2,
            before: { startDate: dates[0], endDate: dates[2], sessions: sessionOverview.scheduleProjection!.entries },
            after: { startDate: afterDates[0], endDate: afterDates[2], sessions: after },
            contentChanges: { headerChanged: false, changedSessionIndexes: shiftFollowing ? [1, 2, 3] : [1] },
        } as Awaited<ReturnType<typeof adminServiceRecordEditApi.previewDraft>>);
        const { container } = open();
        fireEvent.click(container.querySelector('[data-component$="_body_date-edit"]')!);
        fireEvent.click(screen.getByRole("button", { name: /^2026\.09\.04\(/ }));
        fireEvent.click(within(screen.getByRole("dialog", { name: "1회차 서비스 제공일 수정" })).getByRole("button", { name: "선택" }));
        const modal = screen.getByRole("dialog", { name: "뒷 회차들도 변경할까요?" });
        expect(modal).toHaveTextContent("1회차의 서비스 제공일을 1영업일만큼 변경합니다. 뒷 회차들도 동일하게 변경할까요?");
        expect(within(modal).getByRole("button", { name: "그대로 두기" })).toBeEnabled();
        fireEvent.click(within(modal).getByRole("button", { name: label }));
        expect(container.querySelector('[data-component$="_body_service-date_row"]')).toHaveTextContent("2026.09.04");
        acceptEdit();
        await screen.findByRole("button", { name: "수정 확정" });
        expect(adminServiceRecordEditApi.updateDraft).not.toHaveBeenCalled();
        await startCommit();
        expect(adminServiceRecordEditApi.updateDraft).toHaveBeenCalledWith("draft-1", 1, {}, undefined, undefined, [{ sessionIndex: 1, toDate: "2026-09-04", shiftFollowing }]);
        confirmInPreview();
        await waitFor(() => expect(adminServiceRecordEditApi.confirmDraft).toHaveBeenCalledTimes(1));
    });

    it("still offers 그대로 두기 when shifting the later sessions cannot be computed", () => {
        const schedule = jest.requireMock("@babyjamjam/shared/utils/service-record-schedule");
        const actual = jest.requireActual("@babyjamjam/shared/utils/service-record-schedule");
        jest.mocked(schedule.moveServiceRecordSessionDate).mockImplementation((...args: Parameters<typeof actual.moveServiceRecordSessionDate>) => {
            if (args[3]) throw new Error("suffix crosses an unloaded calendar year");
            return actual.moveServiceRecordSessionDate(...args);
        });
        try {
            const { container } = open();
            fireEvent.click(container.querySelector('[data-component$="_body_date-edit"]')!);
            fireEvent.click(screen.getByRole("button", { name: /^2026\.09\.04\(/ }));
            fireEvent.click(within(screen.getByRole("dialog", { name: "1회차 서비스 제공일 수정" })).getByRole("button", { name: "선택" }));
            const modal = screen.getByRole("dialog", { name: "뒷 회차들도 변경할까요?" });
            expect(within(modal).getByRole("button", { name: "변경하기" })).toBeDisabled();
            expect(modal).toHaveTextContent("뒷 회차들의 제공일을 계산할 수 없어 함께 변경할 수 없어요.");
            fireEvent.click(within(modal).getByRole("button", { name: "그대로 두기" }));
            expect(container.querySelector('[data-component$="_body_service-date_row"]')).toHaveTextContent("2026.09.04");
        } finally {
            jest.mocked(schedule.moveServiceRecordSessionDate).mockImplementation(actual.moveServiceRecordSessionDate);
        }
    });

    it("closing the follow prompt returns to the date picker without moving anything", () => {
        const { container } = open();
        fireEvent.click(container.querySelector('[data-component$="_body_date-edit"]')!);
        fireEvent.click(screen.getByRole("button", { name: /^2026\.09\.04\(/ }));
        fireEvent.click(within(screen.getByRole("dialog", { name: "1회차 서비스 제공일 수정" })).getByRole("button", { name: "선택" }));
        fireEvent.keyDown(screen.getByRole("dialog", { name: "뒷 회차들도 변경할까요?" }), { key: "Escape" });
        expect(screen.queryByRole("dialog", { name: "뒷 회차들도 변경할까요?" })).not.toBeInTheDocument();
        expect(screen.getByRole("dialog", { name: "1회차 서비스 제공일 수정" })).toBeInTheDocument();
        const row = container.querySelector('[data-component$="_body_service-date_row"]')!;
        expect(row).toHaveTextContent("2026.09.07");
        expect(row.querySelector('[data-slot="old-value"]')).toBeNull();
        expect(row).not.toHaveTextContent("2026.09.04");
    });

    describe("client service days", () => {
        const decemberDates = ["2026-12-16", "2026-12-17", "2026-12-18"];
        const withServiceDays = (serviceDays?: { saturday: boolean; sunday: boolean; holiday: boolean }) => ({
            ...sessionOverview,
            record: {
                ...sessionOverview.record,
                startDate: decemberDates[0],
                endDate: decemberDates[2],
                sessions: decemberDates.map((serviceDate, index) => makeSession(index + 1, { serviceDate, submittedAt: "2026-12-16T07:14:00Z" })),
            },
            scheduleProjection: { entries: decemberDates.map((serviceDate, index) => ({
                sessionIndex: index + 1, serviceDate, originalDate: serviceDate,
                assignmentId: "assignment-7", scheduleId: 7, employeeId: 7, provenanceVersion: "projection-1",
            })), blockingReasons: [] },
            ...(serviceDays ? { serviceDays } : {}),
        }) as unknown as AdminServiceRecordEditorOverview;
        function openDayPicker(overviewProp: AdminServiceRecordEditorOverview) {
            const result = render(<ServiceRecordAdminWizard clientId="42" overview={overviewProp} initialDraftState={{ ...makeDraftState(), draft: null }} />);
            fireEvent.click(result.container.querySelectorAll('[data-slot="day"]')[0]);
            fireEvent.click(result.container.querySelector('[data-component$="_body_date-edit"]')!);
            return result;
        }
        const lastShiftedEntries = () => {
            const schedule = jest.requireMock("@babyjamjam/shared/utils/service-record-schedule");
            const results = jest.mocked(schedule.moveServiceRecordSessionDate).mock.results;
            return results.at(-1)!.value.entries.map((entry: { serviceDate: string }) => entry.serviceDate);
        };

        it("accepts a Saturday for a Saturday-enabled client and shifts the later sessions onto service days", () => {
            openDayPicker(withServiceDays({ saturday: true, sunday: false, holiday: false }));
            fireEvent.click(screen.getByRole("button", { name: /^2026\.12\.19\(/ }));
            fireEvent.click(within(screen.getByRole("dialog", { name: "1회차 서비스 제공일 수정" })).getByRole("button", { name: "선택" }));
            // 12-16 -> 12-19 is three service days (17, 18, 19) once Saturday counts.
            const modal = screen.getByRole("dialog", { name: "뒷 회차들도 변경할까요?" });
            expect(modal).toHaveTextContent("1회차의 서비스 제공일을 3영업일만큼 변경합니다.");
            fireEvent.click(within(modal).getByRole("button", { name: "변경하기" }));
            expect(lastShiftedEntries()).toEqual(["2026-12-19", "2026-12-21", "2026-12-22"]);
        });

        it("does not offer Saturday without the client's Saturday service", () => {
            openDayPicker(withServiceDays());
            expect(screen.getByRole("button", { name: /^2026\.12\.19\(/ })).toBeDisabled();
            expect(screen.getByRole("button", { name: /^2026\.12\.20\(/ })).toBeDisabled();
            expect(screen.getByRole("button", { name: /^2026\.12\.21\(/ })).toBeEnabled();
            fireEvent.click(screen.getByRole("button", { name: /^2026\.12\.21\(/ }));
        });

        it("validates the save-time calendar with the same service days", async () => {
            const refreshForSave = jest.fn().mockResolvedValue({ ok: true, calendar: KR_BUILTIN_CALENDAR_FOR_TEST, changed: false });
            jest.mocked(useBusinessDayCalendar).mockReturnValue({
                calendar: KR_BUILTIN_CALENDAR_FOR_TEST,
                ready: true,
                error: null,
                retry: jest.fn(),
                refreshForSave,
                version: KR_BUILTIN_CALENDAR_FOR_TEST.version,
            });
            try {
                const saturdayOverview = withServiceDays({ saturday: true, sunday: false, holiday: false });
                const afterDates = ["2026-12-19", "2026-12-21", "2026-12-22"];
                const before = saturdayOverview.scheduleProjection!.entries;
                movedDates = Object.fromEntries(afterDates.map((date, index) => [index + 1, date]));
                jest.mocked(adminServiceRecordEditApi.previewDraft).mockResolvedValue({
                    ...confirmPreviewResponse, draftVersion: 2,
                    before: { startDate: decemberDates[0], endDate: decemberDates[2], sessions: before },
                    after: { startDate: afterDates[0], endDate: afterDates[2], sessions: before.map((entry, index) => ({ ...entry, serviceDate: afterDates[index] })) },
                    contentChanges: { headerChanged: false, changedSessionIndexes: [1, 2, 3] },
                } as Awaited<ReturnType<typeof adminServiceRecordEditApi.previewDraft>>);
                const { container } = openDayPicker(saturdayOverview);
                fireEvent.click(screen.getByRole("button", { name: /^2026\.12\.19\(/ }));
                fireEvent.click(within(screen.getByRole("dialog", { name: "1회차 서비스 제공일 수정" })).getByRole("button", { name: "선택" }));
                fireEvent.click(within(screen.getByRole("dialog", { name: "뒷 회차들도 변경할까요?" })).getByRole("button", { name: "변경하기" }));
                expect(container.querySelector('[data-component$="_body_service-date_row"]')).toHaveTextContent("2026.12.19");
                acceptEdit();
                await screen.findByRole("button", { name: "수정 확정" });
                await startCommit();
                // A plain calendar would refuse Saturday 12-19 on the save-time refresh and block the commit.
                expect(refreshForSave).toHaveBeenCalled();
                expect(screen.queryByText("공휴일 정보를 불러오지 못했어요.")).not.toBeInTheDocument();
                expect(adminServiceRecordEditApi.updateDraft).toHaveBeenCalledWith("draft-1", 1, {}, undefined, undefined, [{ sessionIndex: 1, toDate: "2026-12-19", shiftFollowing: true }]);
            } finally {
                jest.mocked(useBusinessDayCalendar).mockImplementation(() => ({
                    calendar: KR_BUILTIN_CALENDAR_FOR_TEST,
                    ready: true,
                    error: null,
                    retry: jest.fn(),
                    refreshForSave: async () => ({ ok: true, calendar: KR_BUILTIN_CALENDAR_FOR_TEST, changed: false }),
                    version: KR_BUILTIN_CALENDAR_FOR_TEST.version,
                }));
            }
        });
    });

    describe("refresh modal", () => {
        async function openWithPending(overview?: AdminServiceRecordEditorOverview) {
            const result = open(overview);
            editNote(result.container);
            acceptEdit();
            await screen.findByRole("button", { name: "수정 확정" });
            return result;
        }

        async function confirmHouseholdPreview() {
            const period = {
                before: { startDate: "2026-07-10", endDate: "2026-07-14" },
                after: { startDate: "2026-07-10", endDate: "2026-07-15" },
            };
            jest.mocked(adminServiceRecordEditApi.previewDraft).mockResolvedValueOnce({
                ...confirmPreviewResponse,
                household: {
                    client: period,
                    schedules: [],
                    records: ["case-1", "case-2", "case-3"].map((caseId) => ({
                        record: { caseId, babyName: null }, edited: caseId === "case-1",
                        fingerprint: `${caseId}-fingerprint`, period, assignmentPeriods: [], storesPlan: false,
                    })),
                },
            } as Awaited<ReturnType<typeof adminServiceRecordEditApi.previewDraft>>);
            await openWithPending();
            await startCommit();
            confirmInPreview();
            await waitFor(() => expect(screen.getByRole("button", { name: "기본정보 수정" })).toBeEnabled());
        }

        it("labels the other record of a household by its rank in the confirmation dialog", async () => {
            const period = {
                before: { startDate: "2026-07-10", endDate: "2026-07-14" },
                after: { startDate: "2026-07-10", endDate: "2026-07-15" },
            };
            jest.mocked(adminServiceRecordEditApi.previewDraft).mockResolvedValueOnce({
                ...confirmPreviewResponse,
                household: {
                    client: period,
                    schedules: [],
                    records: ["case-1", "case-2"].map((caseId) => ({
                        record: { caseId, babyName: null }, edited: caseId === "case-1",
                        fingerprint: `${caseId}-fingerprint`, period, assignmentPeriods: [], storesPlan: false,
                    })),
                },
            } as Awaited<ReturnType<typeof adminServiceRecordEditApi.previewDraft>>);
            await openWithPending({
                ...sessionOverview,
                cases: [{
                    caseId: "case-2", babyId: "baby-2", rank: 2, babyCount: 2, legacyName: null,
                    retired: false, status: "IN_PROGRESS", assignees: [], totalSessions: 3, submittedSessions: 0,
                }],
            });
            await startCommit();

            const dialog = within(previewDialog());
            expect(dialog.getByText(/^둘째 기록지 기간/)).toBeInTheDocument();
            expect(dialog.queryByText(/^다른 아기 기록지 기간/)).not.toBeInTheDocument();
        });

        it("announces each sibling after a household confirm", async () => {
            jest.mocked(adminServiceRecordEditApi.confirmDraft).mockResolvedValueOnce({
                ...confirmResult,
                status: "confirmed",
                documentStatus: "waiting_for_completion",
                siblings: [
                    { caseId: "case-2", caseVersion: 4, revisionId: null, revisionNumber: null, documentStatus: "not_required" },
                    { caseId: "case-3", caseVersion: 7, revisionId: null, revisionNumber: null, documentStatus: "not_required" },
                ],
            });
            await confirmHouseholdPreview();

            expect(jest.mocked(publishServiceRecordRevisionSync).mock.calls).toEqual([
                [{ caseId: "case-1", caseVersion: 2 }],
                [{ caseId: "case-2", caseVersion: 4 }],
                [{ caseId: "case-3", caseVersion: 7 }],
            ]);
        });

        it("announces only the edited record when the confirm has no siblings", async () => {
            await confirmHouseholdPreview();

            expect(jest.mocked(publishServiceRecordRevisionSync).mock.calls).toEqual([
                [{ caseId: "case-1", caseVersion: 2 }],
            ]);
        });

        it("opens a blocking modal for a newer case version and 확인 reloads and clears the pending edits", async () => {
            const { container } = await openWithPending();

            emitCaseChanged({ caseId: "case-1", caseVersion: 2 });

            const modal = await screen.findByRole("dialog", { name: refreshModalTitle });
            expect(within(modal).getAllByRole("button")).toHaveLength(1);
            expect(within(modal).getByRole("button", { name: "확인" })).toBeEnabled();
            fireEvent.keyDown(modal, { key: "Escape" });
            expect(screen.getByRole("dialog", { name: refreshModalTitle })).toBeInTheDocument();
            fireEvent.pointerDown(document.body);
            fireEvent.click(document.body);
            expect(screen.getByRole("dialog", { name: refreshModalTitle })).toBeInTheDocument();

            jest.mocked(adminServiceRecordEditApi.getDraft).mockResolvedValue({ ...makeDraftState(), draft: null, sourceFingerprint: "source-2", sourceCaseVersion: 2 });
            fireEvent.click(within(modal).getByRole("button", { name: "확인" }));

            await waitFor(() => expect(screen.queryByRole("dialog", { name: refreshModalTitle })).not.toBeInTheDocument());
            expect(global.fetch).toHaveBeenCalledWith("/api/admin/service-records/client/42/editor", expect.objectContaining({ cache: "no-store" }));
            expect(screen.queryByRole("button", { name: "수정 확정" })).not.toBeInTheDocument();
            expect(container.querySelectorAll('[data-slot="day"]')[0]).not.toHaveTextContent("수정중");
        });

        it("stays blocked when a newer change is announced while an older refresh is loading", async () => {
            await openWithPending();
            emitCaseChanged({ caseId: "case-1", caseVersion: 2 });
            const modal = await screen.findByRole("dialog", { name: refreshModalTitle });

            let releaseEditor!: () => void;
            const editorLoaded = new Promise<void>((resolve) => { releaseEditor = resolve; });
            global.fetch = jest.fn().mockImplementation(async () => {
                await editorLoaded;
                return { ok: true, json: async () => sessionOverview };
            });
            jest.mocked(adminServiceRecordEditApi.getDraft).mockResolvedValue({ ...makeDraftState(), draft: null, sourceFingerprint: "source-2", sourceCaseVersion: 2 });
            fireEvent.click(within(modal).getByRole("button", { name: "확인" }));
            await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(1));

            emitCaseChanged({ caseId: "case-1", caseVersion: 3 });
            await act(async () => { releaseEditor(); });

            // The v2 response must not unlock editing or dismiss the notice about v3.
            await waitFor(() => expect(within(screen.getByRole("dialog", { name: refreshModalTitle })).getByRole("button", { name: "확인" })).toBeEnabled());
            expect(screen.getByRole("dialog", { name: refreshModalTitle })).toBeInTheDocument();
            expect(screen.getByRole("button", { name: "최신 기록 불러오기", hidden: true })).toBeInTheDocument();

            global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => sessionOverview });
            jest.mocked(adminServiceRecordEditApi.getDraft).mockResolvedValue({ ...makeDraftState(), draft: null, sourceFingerprint: "source-3", sourceCaseVersion: 3 });
            fireEvent.click(within(screen.getByRole("dialog", { name: refreshModalTitle })).getByRole("button", { name: "확인" }));
            await waitFor(() => expect(screen.queryByRole("dialog", { name: refreshModalTitle })).not.toBeInTheDocument());
            expect(screen.getByRole("button", { name: "기본정보 수정" })).toBeEnabled();
            expect(screen.queryByRole("button", { name: "최신 기록 불러오기" })).not.toBeInTheDocument();
        });

        it("keeps the modal open with a message when the refresh fails, and 확인 retries until the data catches up", async () => {
            await openWithPending();
            emitCaseChanged({ caseId: "case-1", caseVersion: 3 });
            const modal = await screen.findByRole("dialog", { name: refreshModalTitle });

            // A foreign commit lands between the two source reads: the bracketing check throws.
            jest.mocked(adminServiceRecordEditApi.getDraft)
                .mockResolvedValueOnce({ ...makeDraftState(), draft: null, sourceFingerprint: "source-2", sourceCaseVersion: 2 })
                .mockResolvedValueOnce({ ...makeDraftState(), draft: null, sourceFingerprint: "source-3", sourceCaseVersion: 3 });
            fireEvent.click(within(modal).getByRole("button", { name: "확인" }));

            const failure = await within(screen.getByRole("dialog", { name: refreshModalTitle })).findByText("최신 기록을 불러오지 못했어요. 다시 시도해 주세요.");
            expect(failure).toBeInTheDocument();
            expect(screen.getByRole("dialog", { name: refreshModalTitle })).toBeInTheDocument();
            await waitFor(() => expect(within(screen.getByRole("dialog", { name: refreshModalTitle })).getByRole("button", { name: "확인" })).toBeEnabled());

            jest.mocked(adminServiceRecordEditApi.getDraft).mockReset();
            jest.mocked(adminServiceRecordEditApi.getDraft).mockResolvedValue({ ...makeDraftState(), draft: null, sourceFingerprint: "source-3", sourceCaseVersion: 3 });
            fireEvent.click(within(screen.getByRole("dialog", { name: refreshModalTitle })).getByRole("button", { name: "확인" }));

            await waitFor(() => expect(screen.queryByRole("dialog", { name: refreshModalTitle })).not.toBeInTheDocument());
            expect(screen.queryByRole("button", { name: "최신 기록 불러오기" })).not.toBeInTheDocument();
            expect(screen.queryByRole("button", { name: "수정 확정" })).not.toBeInTheDocument();
        });

        it.each([
            ["an equal version", { caseId: "case-1", caseVersion: 1 }],
            ["a lower version", { caseId: "case-1", caseVersion: 0 }],
            ["another case", { caseId: "case-2", caseVersion: 9 }],
        ])("ignores %s", async (_label, event) => {
            await openWithPending();
            emitCaseChanged(event);
            expect(screen.queryByRole("dialog", { name: refreshModalTitle })).not.toBeInTheDocument();
        });

        it("does not treat this tab's own confirm as a foreign change", async () => {
            await openWithPending();
            await startCommit();
            confirmInPreview();
            await waitFor(() => expect(screen.queryByRole("button", { name: "수정 확정" })).not.toBeInTheDocument());

            emitCaseChanged({ caseId: "case-1", caseVersion: 2 });

            expect(screen.queryByRole("dialog", { name: refreshModalTitle })).not.toBeInTheDocument();
        });

        it("buffers an event that arrives before the confirm response and drops it once the confirm explains it", async () => {
            let resolveConfirm!: (value: Awaited<ReturnType<typeof adminServiceRecordEditApi.confirmDraft>>) => void;
            jest.mocked(adminServiceRecordEditApi.confirmDraft).mockReturnValue(new Promise((resolve) => { resolveConfirm = resolve; }));
            await openWithPending();
            await startCommit();
            confirmInPreview();
            await waitFor(() => expect(adminServiceRecordEditApi.confirmDraft).toHaveBeenCalledTimes(1));

            emitCaseChanged({ caseId: "case-1", caseVersion: 2 });
            expect(screen.queryByRole("dialog", { name: refreshModalTitle })).not.toBeInTheDocument();

            await act(async () => { resolveConfirm(confirmResult as Awaited<ReturnType<typeof adminServiceRecordEditApi.confirmDraft>>); });
            await waitFor(() => expect(screen.queryByRole("button", { name: "수정 확정" })).not.toBeInTheDocument());
            expect(screen.queryByRole("dialog", { name: refreshModalTitle })).not.toBeInTheDocument();
        });

        it("still opens the modal for a buffered event newer than the confirmed version", async () => {
            let resolveConfirm!: (value: Awaited<ReturnType<typeof adminServiceRecordEditApi.confirmDraft>>) => void;
            jest.mocked(adminServiceRecordEditApi.confirmDraft).mockReturnValue(new Promise((resolve) => { resolveConfirm = resolve; }));
            await openWithPending();
            await startCommit();
            confirmInPreview();
            await waitFor(() => expect(adminServiceRecordEditApi.confirmDraft).toHaveBeenCalledTimes(1));

            emitCaseChanged({ caseId: "case-1", caseVersion: 3 });
            await act(async () => { resolveConfirm(confirmResult as Awaited<ReturnType<typeof adminServiceRecordEditApi.confirmDraft>>); });

            await screen.findByRole("dialog", { name: refreshModalTitle });
        });

        it("processes buffered events normally when the confirm fails", async () => {
            let rejectConfirm!: (reason: unknown) => void;
            jest.mocked(adminServiceRecordEditApi.confirmDraft).mockReturnValue(new Promise((_resolve, reject) => { rejectConfirm = reject; }));
            await openWithPending();
            await startCommit();
            confirmInPreview();
            await waitFor(() => expect(adminServiceRecordEditApi.confirmDraft).toHaveBeenCalledTimes(1));

            emitCaseChanged({ caseId: "case-1", caseVersion: 2 });
            await act(async () => { rejectConfirm(new Error("network")); });

            await screen.findByRole("dialog", { name: refreshModalTitle });
        });

        describe("catch-up when the event stream (re)opens", () => {
            const newerSource = { ...makeDraftState(), draft: null, sourceFingerprint: "source-2", sourceCaseVersion: 2 };

            it("opens the modal for a newer case version missed during the gap and keeps the edits until 확인", async () => {
                await openWithPending();
                jest.mocked(adminServiceRecordEditApi.getDraft).mockResolvedValue(newerSource);

                await emitStreamOpen();

                const modal = await screen.findByRole("dialog", { name: refreshModalTitle });
                expect(screen.getByRole("button", { name: "수정 확정", hidden: true })).toBeInTheDocument();

                fireEvent.click(within(modal).getByRole("button", { name: "확인" }));
                await waitFor(() => expect(screen.queryByRole("dialog", { name: refreshModalTitle })).not.toBeInTheDocument());
                expect(screen.queryByRole("button", { name: "수정 확정" })).not.toBeInTheDocument();
            });

            it("opens no modal when the server version equals the loaded one", async () => {
                await openWithPending();
                jest.mocked(adminServiceRecordEditApi.getDraft).mockResolvedValue({ ...makeDraftState(), draft: null });

                await emitStreamOpen();

                expect(adminServiceRecordEditApi.getDraft).toHaveBeenCalled();
                expect(screen.queryByRole("dialog", { name: refreshModalTitle })).not.toBeInTheDocument();
            });

            it("ignores a failed check silently", async () => {
                await openWithPending();
                jest.mocked(adminServiceRecordEditApi.getDraft).mockRejectedValue(new Error("network"));

                await emitStreamOpen();

                expect(screen.queryByRole("dialog", { name: refreshModalTitle })).not.toBeInTheDocument();
                expect(screen.queryByRole("alert")).not.toBeInTheDocument();
                expect(screen.getByRole("button", { name: "수정 확정" })).toBeInTheDocument();
            });

            it("lets this tab's own in-flight confirm explain the version the open reports", async () => {
                let resolveConfirm!: (value: Awaited<ReturnType<typeof adminServiceRecordEditApi.confirmDraft>>) => void;
                jest.mocked(adminServiceRecordEditApi.confirmDraft).mockReturnValue(new Promise((resolve) => { resolveConfirm = resolve; }));
                await openWithPending();
                await startCommit();
                confirmInPreview();
                await waitFor(() => expect(adminServiceRecordEditApi.confirmDraft).toHaveBeenCalledTimes(1));
                jest.mocked(adminServiceRecordEditApi.getDraft).mockResolvedValue(newerSource);

                await emitStreamOpen();
                expect(screen.queryByRole("dialog", { name: refreshModalTitle })).not.toBeInTheDocument();

                await act(async () => { resolveConfirm(confirmResult as Awaited<ReturnType<typeof adminServiceRecordEditApi.confirmDraft>>); });
                await waitFor(() => expect(screen.queryByRole("button", { name: "수정 확정" })).not.toBeInTheDocument());
                expect(screen.queryByRole("dialog", { name: refreshModalTitle })).not.toBeInTheDocument();
            });
        });

        const closedDraftMessage = "다른 화면에서 수정 확정을 시작해서 이 확인이 취소되었어요. 수정 확정을 다시 눌러 주세요.";
        const changedSource = { ...makeDraftState(), draft: null, sourceFingerprint: "source-2", sourceCaseVersion: 2 };
        const unchangedSource = { ...makeDraftState(), draft: null };

        it("opens the modal for a draft conflict without a blockingOperation when the source changed, and keeps the edits", async () => {
            jest.mocked(adminServiceRecordEditApi.startDraft).mockRejectedValue(new AdminServiceRecordEditApiError(409, {}));
            jest.mocked(adminServiceRecordEditApi.getDraft)
                .mockResolvedValueOnce(unchangedSource)
                .mockResolvedValue(changedSource);
            const { container } = await openWithPending();
            fireEvent.click(screen.getByRole("button", { name: "수정 확정" }));
            await screen.findByRole("dialog", { name: refreshModalTitle });
            expect(adminServiceRecordEditApi.confirmDraft).not.toHaveBeenCalled();
            expect(container.querySelectorAll('[data-slot="day"]')[0]).toHaveTextContent("수정중");
        });

        it("opens the modal when the confirm itself conflicts without a blockingOperation and the source changed", async () => {
            jest.mocked(adminServiceRecordEditApi.confirmDraft).mockRejectedValue(new AdminServiceRecordEditApiError(409, { code: "DRAFT_VERSION_CONFLICT" }));
            await openWithPending();
            await startCommit();
            jest.mocked(adminServiceRecordEditApi.getDraft).mockResolvedValue(changedSource);
            confirmInPreview();
            await screen.findByRole("dialog", { name: refreshModalTitle });
        });

        it("opens the modal when the source cannot be re-read after a confirm conflict", async () => {
            jest.mocked(adminServiceRecordEditApi.confirmDraft).mockRejectedValue(new AdminServiceRecordEditApiError(409, { code: "DRAFT_VERSION_CONFLICT" }));
            await openWithPending();
            await startCommit();
            jest.mocked(adminServiceRecordEditApi.getDraft).mockRejectedValue(new Error("network"));
            confirmInPreview();
            await screen.findByRole("dialog", { name: refreshModalTitle });
        });

        it("keeps the pending edits and explains inline when another tab closed the draft before this confirm", async () => {
            jest.mocked(adminServiceRecordEditApi.confirmDraft).mockRejectedValue(new AdminServiceRecordEditApiError(409, { code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" }));
            const { container } = await openWithPending();
            await startCommit();
            confirmInPreview();

            await waitFor(() => expect(screen.queryByRole("dialog", { name: "수정 내용 확인" })).not.toBeInTheDocument());
            expect(screen.queryByRole("dialog", { name: refreshModalTitle })).not.toBeInTheDocument();
            expect(screen.getByRole("alert")).toHaveTextContent(closedDraftMessage);
            expect(container.querySelectorAll('[data-slot="day"]')[0]).toHaveTextContent("수정중");
            expect(screen.getByRole("button", { name: "수정 확정" })).toBeEnabled();
            expect(global.fetch).not.toHaveBeenCalled();
            expect(adminServiceRecordEditApi.discardDraft).not.toHaveBeenCalled();
        });

        it.each([
            ["startDraft"],
            ["previewDraft"],
        ] as const)("keeps the pending edits and explains inline when %s conflicts because another tab took over", async (method) => {
            jest.mocked(adminServiceRecordEditApi[method]).mockRejectedValue(new AdminServiceRecordEditApiError(409, { code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" }));
            const { container } = await openWithPending();
            fireEvent.click(screen.getByRole("button", { name: "수정 확정" }));

            await screen.findByText(closedDraftMessage);
            expect(screen.queryByRole("dialog", { name: refreshModalTitle })).not.toBeInTheDocument();
            expect(screen.queryByRole("dialog", { name: "수정 내용 확인" })).not.toBeInTheDocument();
            expect(container.querySelectorAll('[data-slot="day"]')[0]).toHaveTextContent("수정중");
            await waitFor(() => expect(screen.getByRole("button", { name: "수정 확정" })).toBeEnabled());
            expect(global.fetch).not.toHaveBeenCalled();
        });

        const siblingReason = { code: "HOUSEHOLD_SIBLING_BLOCKED", record: { caseId: "case-2", babyName: "둘째아기" } };
        const siblingRefusal = { code: "REQUEST_CONFLICT", blockingReasons: [siblingReason] };
        const siblingRefusalMessage = "같은 가정의 기록지에 이 변경을 함께 적용할 수 없어요 (둘째아기). 수정사항은 이 화면에 남아 있어요.";
        const staleMessage = "확인하는 사이에 관련 정보가 바뀌어 이 확인이 취소되었어요. 수정 확정을 다시 눌러 바뀐 내용을 확인해 주세요. 수정사항은 이 화면에 남아 있어요.";

        it("explains a stale confirm inline, discards the preview draft and keeps the edits", async () => {
            jest.mocked(adminServiceRecordEditApi.confirmDraft).mockRejectedValue(new AdminServiceRecordEditApiError(409, { code: "REQUEST_STALE" }));
            const { container } = await openWithPending();
            await startCommit();
            jest.mocked(adminServiceRecordEditApi.getDraft).mockResolvedValue(unchangedSource);
            confirmInPreview();

            const alert = await screen.findByRole("alert");
            expect(alert.textContent).toBe(staleMessage);
            expect(alert).not.toHaveTextContent(closedDraftMessage);
            expect(screen.queryByRole("dialog", { name: "수정 내용 확인" })).not.toBeInTheDocument();
            expect(screen.queryByRole("dialog", { name: refreshModalTitle })).not.toBeInTheDocument();
            expect(container.querySelectorAll('[data-slot="day"]')[0]).toHaveTextContent("수정중");
            expect(screen.getByRole("button", { name: "수정 확정" })).toBeEnabled();
            expect(adminServiceRecordEditApi.discardDraft).toHaveBeenCalledTimes(1);
            expect(adminServiceRecordEditApi.discardDraft).toHaveBeenCalledWith(confirmPreviewResponse.draftId, confirmPreviewResponse.draftVersion);
        });

        it("opens the refresh modal for a stale confirm when the record itself changed", async () => {
            jest.mocked(adminServiceRecordEditApi.confirmDraft).mockRejectedValue(new AdminServiceRecordEditApiError(409, { code: "REQUEST_STALE" }));
            await openWithPending();
            await startCommit();
            jest.mocked(adminServiceRecordEditApi.getDraft).mockResolvedValue(changedSource);
            confirmInPreview();

            await screen.findByRole("dialog", { name: refreshModalTitle });
        });

        it("shows the refusal lines when a stale body also carries blocking reasons", async () => {
            jest.mocked(adminServiceRecordEditApi.confirmDraft).mockRejectedValue(new AdminServiceRecordEditApiError(409, {
                code: "REQUEST_STALE",
                blockingReasons: [siblingReason],
            }));
            await openWithPending();
            await startCommit();
            confirmInPreview();

            const alert = await screen.findByRole("alert");
            expect(alert.textContent).toBe(siblingRefusalMessage);
            expect(alert).not.toHaveTextContent(staleMessage);
        });

        it("previews again on the next 수정 확정 after a stale confirm", async () => {
            jest.mocked(adminServiceRecordEditApi.confirmDraft).mockRejectedValue(new AdminServiceRecordEditApiError(409, { code: "REQUEST_STALE" }));
            await openWithPending();
            await startCommit();
            confirmInPreview();

            await screen.findByText(staleMessage);
            expect(adminServiceRecordEditApi.previewDraft).toHaveBeenCalledTimes(1);
            await startCommit();
            expect(adminServiceRecordEditApi.previewDraft).toHaveBeenCalledTimes(2);
        });

        it("explains a sibling refusal inline and discards the preview draft without losing the edits", async () => {
            jest.mocked(adminServiceRecordEditApi.confirmDraft).mockRejectedValue(new AdminServiceRecordEditApiError(409, siblingRefusal));
            const { container } = await openWithPending();
            await startCommit();
            confirmInPreview();

            const alert = await screen.findByRole("alert");
            expect(alert.textContent).toBe(siblingRefusalMessage);
            expect(alert).not.toHaveTextContent(closedDraftMessage);
            expect(screen.queryByRole("dialog", { name: "수정 내용 확인" })).not.toBeInTheDocument();
            expect(container.querySelectorAll('[data-slot="day"]')[0]).toHaveTextContent("수정중");
            expect(screen.getByRole("button", { name: "수정 확정" })).toBeEnabled();
            expect(adminServiceRecordEditApi.discardDraft).toHaveBeenCalledWith("draft-1", 1);
        });

        it("uses the sibling's case rank instead of its name when the overview lists it", async () => {
            jest.mocked(adminServiceRecordEditApi.confirmDraft).mockRejectedValue(new AdminServiceRecordEditApiError(409, siblingRefusal));
            await openWithPending({
                ...sessionOverview,
                cases: [{
                    caseId: "case-2", babyId: "baby-2", rank: 2, babyCount: 2, legacyName: null,
                    retired: false, status: "IN_PROGRESS", assignees: [], totalSessions: 3, submittedSessions: 0,
                }],
            });
            await startCommit();
            confirmInPreview();

            expect((await screen.findByRole("alert")).textContent).toBe(
                "같은 가정의 기록지에 이 변경을 함께 적용할 수 없어요 (둘째). 수정사항은 이 화면에 남아 있어요.",
            );
        });

        it.each([
            {
                name: "the overlap found during confirm",
                body: { code: "EMPLOYEE_SCHEDULE_OVERLAP" },
                message: "바뀌는 기간이 이 고객의 다른 제공인력 일정과 겹쳐요. 수정사항은 이 화면에 남아 있어요.",
            },
            {
                name: "a refusal with only an unknown reason",
                body: { code: "REQUEST_CONFLICT", blockingReasons: [{ code: "UNKNOWN_X" }] },
                message: "지금은 이 수정을 확정할 수 없어요. 수정사항은 이 화면에 남아 있어요.",
            },
            {
                name: "multiple reasons without the unknown reason",
                body: {
                    code: "REQUEST_CONFLICT",
                    blockingReasons: [siblingReason, { code: "LOCKED_SESSION_DATE_CHANGED", sessionIndex: 3 }, { code: "UNKNOWN_X" }],
                },
                message: "같은 가정의 기록지에 이 변경을 함께 적용할 수 없어요 (둘째아기). 작성이 끝났거나 제출된 회차는 제공일을 바꿀 수 없어요 (3회차). 수정사항은 이 화면에 남아 있어요.",
            },
        ])("explains $name inline", async ({ body, message }) => {
            jest.mocked(adminServiceRecordEditApi.confirmDraft).mockRejectedValue(new AdminServiceRecordEditApiError(409, body));
            await openWithPending();
            await startCommit();
            confirmInPreview();

            expect((await screen.findByRole("alert")).textContent).toBe(message);
        });

        it("waits for best-effort discard before showing the refusal and keeps the edits if discard rejects", async () => {
            jest.mocked(adminServiceRecordEditApi.confirmDraft).mockRejectedValue(new AdminServiceRecordEditApiError(409, siblingRefusal));
            let rejectDiscard!: (error: Error) => void;
            jest.mocked(adminServiceRecordEditApi.discardDraft).mockReturnValueOnce(new Promise((_resolve, reject) => {
                rejectDiscard = reject;
            }));
            const { container } = await openWithPending();
            await startCommit();
            confirmInPreview();

            await waitFor(() => expect(adminServiceRecordEditApi.discardDraft).toHaveBeenCalledWith("draft-1", 1));
            expect(screen.queryByRole("alert")).not.toBeInTheDocument();
            expect(screen.getByRole("button", { name: "수정 확정" })).toBeDisabled();
            await act(async () => { rejectDiscard(new Error("network")); });

            expect((await screen.findByRole("alert")).textContent).toBe(siblingRefusalMessage);
            expect(container.querySelectorAll('[data-slot="day"]')[0]).toHaveTextContent("수정중");
            expect(screen.getByRole("button", { name: "수정 확정" })).toBeEnabled();
        });

        it("opens the refresh modal instead of explaining a sibling refusal when the source changed", async () => {
            jest.mocked(adminServiceRecordEditApi.confirmDraft).mockRejectedValue(new AdminServiceRecordEditApiError(409, siblingRefusal));
            await openWithPending();
            await startCommit();
            jest.mocked(adminServiceRecordEditApi.getDraft).mockResolvedValue(changedSource);
            confirmInPreview();

            await screen.findByRole("dialog", { name: refreshModalTitle });
            expect(screen.queryByText(siblingRefusalMessage)).not.toBeInTheDocument();
            expect(adminServiceRecordEditApi.discardDraft).not.toHaveBeenCalled();
        });
    });

    describe("blocking follow-up operations", () => {
        it.each([
            ["contract_period", "이전 수정의 계약서 반영이 아직 진행 중이라 저장할 수 없어요. 잠시 후 다시 시도해 주세요."],
            ["receipt_refresh", "이전 수정의 영수증 반영이 아직 진행 중이라 저장할 수 없어요. 잠시 후 다시 시도해 주세요."],
        ])("explains a 409 blocked by %s without asking for a refresh", async (operation, message) => {
            jest.mocked(adminServiceRecordEditApi.confirmDraft).mockRejectedValue(new AdminServiceRecordEditApiError(409, {
                code: "DRAFT_VERSION_CONFLICT",
                blockingOperation: { operation, status: "RUNNING", lastErrorCode: null },
            }));
            const { container } = open();
            editNote(container);
            acceptEdit();
            await screen.findByRole("button", { name: "수정 확정" });
            await startCommit();
            confirmInPreview();

            await within(previewDialog()).findByText(message);
            expect(screen.queryByRole("dialog", { name: refreshModalTitle })).not.toBeInTheDocument();

            // Closing the preview leaves the line under 수정 취소, and the edits stay.
            fireEvent.click(previewDialog().querySelector('[data-component$="_commit-preview_actions_close"]')!);
            await waitFor(() => expect(screen.queryByRole("dialog", { name: "수정 내용 확인" })).not.toBeInTheDocument());
            expect(screen.getByRole("alert")).toHaveTextContent(message);
            expect(screen.getByRole("button", { name: "수정 확정" })).toBeEnabled();
        });
    });

    describe("a draft that another session created first", () => {
        async function stageNote() {
            const result = open();
            editNote(result.container);
            acceptEdit();
            await screen.findByRole("button", { name: "수정 확정" });
            return result;
        }
        function expectNothingPreviewedOrDiscarded() {
            expect(adminServiceRecordEditApi.previewDraft).not.toHaveBeenCalled();
            expect(adminServiceRecordEditApi.confirmDraft).not.toHaveBeenCalled();
            expect(adminServiceRecordEditApi.discardDraft).not.toHaveBeenCalled();
        }

        it.each([
            ["different content for the same session", { sessions: [{ sessionIndex: 1, etcService: "OTHER TAB" }] }],
            ["an extra session", { sessions: [{ sessionIndex: 1, etcService: "수정된 서비스" }, { sessionIndex: 2, notes: "OTHER TAB" }] }],
            ["a header edit", { header: { momName: "OTHER TAB" }, sessions: [{ sessionIndex: 1, etcService: "수정된 서비스" }] }],
            ["a date override", { sessions: [{ sessionIndex: 1, etcService: "수정된 서비스" }, { sessionIndex: 2, serviceDate: "2026-09-11" }] }],
        ])("does not preview, confirm or discard a resumed draft with %s, and keeps the local edits", async (_label, foreign) => {
            jest.mocked(adminServiceRecordEditApi.startDraft).mockResolvedValue(makeDraftState(foreign, 4));
            const { container } = await stageNote();

            fireEvent.click(screen.getByRole("button", { name: "수정 확정" }));

            await screen.findByRole("dialog", { name: refreshModalTitle });
            expectNothingPreviewedOrDiscarded();
            expect(screen.queryByRole("dialog", { name: "수정 내용 확인" })).not.toBeInTheDocument();
            expect(adminServiceRecordEditApi.updateDraft).not.toHaveBeenCalled();
            expect(container.querySelectorAll('[data-slot="day"]')[0]).toHaveTextContent("수정중");
        });

        it("rejects a draft whose date overrides do not match the applied moves", async () => {
            movedDates = { 3: "2026-09-10" };
            const echo = jest.mocked(adminServiceRecordEditApi.updateDraft).getMockImplementation()!;
            jest.mocked(adminServiceRecordEditApi.updateDraft).mockImplementation(async (...args) => {
                const state = await echo(...args);
                return { ...state, draft: { ...state.draft!, changes: { sessions: [{ sessionIndex: 3, serviceDate: "2026-09-11" }] } } };
            });
            const { container } = render(<ServiceRecordAdminWizard clientId="42" overview={sessionOverview} initialDraftState={{ ...makeDraftState(), draft: null }} />);
            fireEvent.click(container.querySelectorAll('[data-slot="day"]')[2]);
            pickDate(container, "3회차", "10일");
            acceptEdit();
            await screen.findByRole("button", { name: "수정 확정" });

            fireEvent.click(screen.getByRole("button", { name: "수정 확정" }));

            await screen.findByRole("dialog", { name: refreshModalTitle });
            expect(adminServiceRecordEditApi.updateDraft).toHaveBeenCalledTimes(1);
            expectNothingPreviewedOrDiscarded();
            expect(container.querySelectorAll('[data-slot="day"]')[2]).toHaveTextContent("2026.09.10");
        });

        it("still previews a draft that holds exactly this tab's batch", async () => {
            await stageNote();
            await startCommit();
            expect(adminServiceRecordEditApi.previewDraft).toHaveBeenCalledTimes(1);
            expect(screen.queryByRole("dialog", { name: refreshModalTitle })).not.toBeInTheDocument();
        });
    });

    describe("leave warning", () => {
        const beforeUnload = () => {
            const event = new Event("beforeunload", { cancelable: true });
            window.dispatchEvent(event);
            return event;
        };
        let link: HTMLAnchorElement;
        beforeEach(() => {
            link = document.createElement("a");
            link.href = "/service-record-admin/other";
            link.textContent = "다른 페이지";
            document.body.appendChild(link);
        });
        afterEach(() => { link.remove(); });

        it("prevents unloading while preparing and while the preview stays open", async () => {
            let resolvePreview!: (result: Awaited<ReturnType<typeof adminServiceRecordEditApi.previewDraft>>) => void;
            jest.mocked(adminServiceRecordEditApi.previewDraft).mockReturnValue(new Promise((resolve) => { resolvePreview = resolve; }));
            const { container } = open();
            editNote(container);
            acceptEdit();
            fireEvent.click(await screen.findByRole("button", { name: "수정 확정" }));
            expect(beforeUnload().defaultPrevented).toBe(true);
            await waitFor(() => expect(adminServiceRecordEditApi.previewDraft).toHaveBeenCalledTimes(1));
            expect(within(previewDialog()).getByRole("status")).toHaveTextContent("수정사항 정리하는 중...");
            expect(beforeUnload().defaultPrevented).toBe(true);
            await act(async () => { resolvePreview(confirmPreviewResponse as Awaited<ReturnType<typeof adminServiceRecordEditApi.previewDraft>>); });
            expect(within(previewDialog()).getByRole("button", { name: "수정 확정" })).toBeEnabled();
            expect(beforeUnload().defaultPrevented).toBe(true);
        });

        it("prevents unloading only while edits are pending", async () => {
            const { container } = open();
            expect(beforeUnload().defaultPrevented).toBe(false);
            editNote(container);
            expect(beforeUnload().defaultPrevented).toBe(false);
            acceptEdit();
            await screen.findByRole("button", { name: "수정 확정" });
            expect(beforeUnload().defaultPrevented).toBe(true);

            fireEvent.click(screen.getByRole("button", { name: "수정 취소" }));
            fireEvent.click(within(screen.getByRole("dialog", { name: "모든 수정사항을 취소할까요?" })).getByRole("button", { name: "수정 취소" }));
            await waitFor(() => expect(screen.queryByRole("button", { name: "수정 확정" })).not.toBeInTheDocument());
            expect(beforeUnload().defaultPrevented).toBe(false);
        });

        it("stops warning after 수정 확정 succeeds", async () => {
            const { container } = open();
            editNote(container);
            acceptEdit();
            await screen.findByRole("button", { name: "수정 확정" });
            await startCommit();
            confirmInPreview();
            await waitFor(() => expect(screen.queryByRole("button", { name: "수정 확정" })).not.toBeInTheDocument());
            expect(beforeUnload().defaultPrevented).toBe(false);
        });

        it("asks before an in-app link navigation: 머무르기 stays, 나가기 drops the edits and continues", async () => {
            const { container } = open();
            editNote(container);
            acceptEdit();
            await screen.findByRole("button", { name: "수정 확정" });

            const navigated = jest.fn((event: Event) => { event.preventDefault(); });
            fireEvent.click(link);
            const modal = await screen.findByRole("dialog", { name: "페이지를 나가시겠어요?" });
            expect(modal).toHaveTextContent("수정이 저장되지 않았어요.");

            document.addEventListener("click", navigated);
            fireEvent.click(within(modal).getByRole("button", { name: "머무르기" }));
            await waitFor(() => expect(screen.queryByRole("dialog", { name: "페이지를 나가시겠어요?" })).not.toBeInTheDocument());
            expect(navigated).not.toHaveBeenCalledWith(expect.objectContaining({ target: link }));
            expect(screen.getByRole("button", { name: "수정 확정" })).toBeInTheDocument();
            expect(container.querySelectorAll('[data-slot="day"]')[0]).toHaveTextContent("수정중");

            fireEvent.click(link);
            fireEvent.click(within(await screen.findByRole("dialog", { name: "페이지를 나가시겠어요?" })).getByRole("button", { name: "나가기" }));
            document.removeEventListener("click", navigated);

            expect(navigated.mock.calls.filter(([event]) => event.target === link)).toHaveLength(1);
            await waitFor(() => expect(screen.queryByRole("button", { name: "수정 확정" })).not.toBeInTheDocument());
            expect(beforeUnload().defaultPrevented).toBe(false);
        });

        it("lets links through when nothing is pending", () => {
            open();
            fireEvent.click(link);
            expect(screen.queryByRole("dialog", { name: "페이지를 나가시겠어요?" })).not.toBeInTheDocument();
        });
    });

});

describe("administrator mode never flags a cleared answer", () => {
    const wizardHeader = {
        momName: "이예지", momBirth: "1999-01-01", babyName: "이아기", babyBirth: "2026-06-15",
        deliveryType: "자연분만", babyWeight: "3.2",
    };
    const wizardProps = (overrides: Partial<ServiceRecordWizardProps> = {}): ServiceRecordWizardProps => ({
        "data-component": "admin_service-record_wizard", screen: "service", phone: "", phoneError: null,
        context: { totalSessions: 5, startDate: "2026-09-21", header: null, sessions: [] },
        header: wizardHeader, day: 1, pageIdx: 0, draft: {}, editing: true, clientSignature: null,
        busy: false, isRecordFinalized: false, lockedDays: new Set<number>(), nextOpenDay: () => 1,
        hasServiceDateMismatch: false, defaultDate: () => "2026-09-21",
        onPhoneChange: jest.fn(), onSubmitPhone: jest.fn(), onBack: jest.fn(), onHeaderChange: jest.fn(),
        onDeliveryTypeChange: jest.fn(), onSaveHeader: jest.fn(), onOpenDay: jest.fn(),
        onServiceDateChange: jest.fn(), onFieldChange: jest.fn(),
        onToggleMulti: jest.fn(), onSignatureChange: jest.fn(), onNextPage: jest.fn(),
        onOpenSubmitModal: jest.fn(), onEditSection: jest.fn(), ...overrides,
    });
    const messageSlots = (container: HTMLElement) => Array.from(container.querySelectorAll('[data-slot="lab-msg"]'));

    it("leaves the message slot empty when a prefilled header field is cleared", () => {
        const props = wizardProps({ adminMode: true });
        const { container, rerender, unmount } = render(<ServiceRecordWizard {...props} />);
        rerender(<ServiceRecordWizard {...props} header={{ ...wizardHeader, momName: "", babyWeight: "" }} />);

        const momName = screen.getByLabelText(/^산모 성명/);
        expect(momName).toHaveValue("");
        expect(messageSlots(container).length).toBeGreaterThan(0);
        for (const slot of messageSlots(container)) expect(slot).toBeEmptyDOMElement();
        expect(momName).not.toHaveAttribute("aria-invalid", "true");

        // Control: the same clearing is flagged for the public employee form.
        unmount();
        const employee = render(<ServiceRecordWizard {...wizardProps()} />);
        employee.rerender(<ServiceRecordWizard {...wizardProps({ header: { ...wizardHeader, momName: "" } })} />);
        expect(screen.getByLabelText(/^산모 성명/)).toHaveAttribute("aria-invalid", "true");
    });

    it("renders adminCommitActions in its own wrapper just before the overview actions, admin mode only", () => {
        const overviewProps = wizardProps({
            adminMode: true, screen: "overview",
            context: { totalSessions: 2, startDate: "2026-09-21", header: wizardHeader, sessions: [] },
            slots: {
                adminCommitActions: <button type="button">수정 확정</button>,
                adminConfirmAction: <button type="button">기본정보 수정</button>,
            },
        });
        const { container, rerender } = render(<ServiceRecordWizard {...overviewProps} />);

        const wrapper = container.querySelector('[data-slot="overview-commit"]')!;
        expect(wrapper).toHaveAttribute("data-component", "admin_service-record_wizard_body_overview-commit");
        expect(wrapper).toHaveTextContent("수정 확정");
        expect(wrapper.nextElementSibling).toBe(container.querySelector('[data-slot="overview-actions"]'));

        rerender(<ServiceRecordWizard {...overviewProps} slots={{ adminConfirmAction: <button type="button">기본정보 수정</button> }} />);
        expect(container.querySelector('[data-slot="overview-commit"]')).toBeNull();

        rerender(<ServiceRecordWizard {...overviewProps} adminMode={false} />);
        expect(container.querySelector('[data-slot="overview-commit"]')).toBeNull();
    });

    it.each(["정상변", "이상변"])("shares the 80/81 colour limit in compatibility inputs and provider gates with %s", (stool) => {
        const draft = { ...DEFAULT_DAILY_ANSWERS, temperature_temp: "36.5", breastFeeding_count: "3", formulaFeeding_count: "2", formulaFeeding_ml: "80", stool, stool_color: "가".repeat(81) };
        const props = wizardProps({ screen: "day", pageIdx: 1, editing: false, draft, clientSignature: "data:image/png;base64,signature" });
        const { rerender } = render(<ServiceRecordWizard {...props} />);
        const input = screen.getByRole("textbox", { name: "이상변의 색깔과 상태" });
        expect(input).toHaveValue("가".repeat(81));
        expect(input).toHaveAttribute("maxlength", "80");
        expect(input).toHaveAttribute("aria-required", String(stool === "이상변"));
        expect(input).toHaveAttribute("aria-invalid", "true");
        expect(screen.getByText("80자 이내로 줄여 주세요")).toBeInTheDocument();
        expect(props.onFieldChange).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "다음" }));
        expect(props.onNextPage).not.toHaveBeenCalled();
        expect(input).toHaveFocus();

        rerender(<ServiceRecordWizard {...props} pageIdx={3} />);
        const submit = screen.getByRole("button", { name: "확인" });
        expect(submit).toBeDisabled();
        fireEvent.click(submit);
        expect(props.onOpenSubmitModal).not.toHaveBeenCalled();

        const corrected = { ...draft, stool_color: "가".repeat(80) };
        rerender(<ServiceRecordWizard {...props} pageIdx={3} draft={corrected} />);
        expect(screen.getByRole("button", { name: "확인" })).toBeEnabled();
        fireEvent.click(screen.getByRole("button", { name: "확인" }));
        expect(props.onOpenSubmitModal).toHaveBeenCalledTimes(1);
        rerender(<ServiceRecordWizard {...props} draft={corrected} />);
        expect(screen.queryByText("80자 이내로 줄여 주세요")).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "다음" }));
        expect(props.onNextPage).toHaveBeenCalledTimes(1);
    });

    it("leaves the message slot empty when a radio answer is cleared", () => {
        const answered = { ...DEFAULT_DAILY_ANSWERS, sitzBath: "실시" };
        const cleared = { ...DEFAULT_DAILY_ANSWERS, sitzBath: "" };
        const dayProps = wizardProps({ adminMode: true, screen: "day", pageIdx: 0, draft: answered });
        const { container, rerender, unmount } = render(<ServiceRecordWizard {...dayProps} />);
        rerender(<ServiceRecordWizard {...dayProps} draft={cleared} />);

        expect(messageSlots(container).length).toBeGreaterThan(0);
        for (const slot of messageSlots(container)) expect(slot).toBeEmptyDOMElement();

        // Control: the same clearing is flagged for the public employee form.
        unmount();
        const employeeProps = wizardProps({ screen: "day", pageIdx: 0, draft: answered });
        const employee = render(<ServiceRecordWizard {...employeeProps} />);
        employee.rerender(<ServiceRecordWizard {...employeeProps} draft={cleared} />);
        expect(employee.container.textContent).toContain("좌욕을 선택해 주세요");
    });
});
