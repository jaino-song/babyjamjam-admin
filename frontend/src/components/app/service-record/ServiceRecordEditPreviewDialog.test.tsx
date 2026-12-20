import "@testing-library/jest-dom";
import { fireEvent, render, screen, within } from "@testing-library/react";

import type { ServiceRecordEditPreviewResponse } from "@/features/service-records/types";

import { ServiceRecordEditPreviewDialog } from "./ServiceRecordEditPreviewDialog";

const DATA_COMPONENT = "desktop_service-record-admin_edit-preview-dialog";

const preview: ServiceRecordEditPreviewResponse = {
    previewId: "preview-1",
    draftId: "draft-1",
    draftVersion: 4,
    sourceCaseVersion: 7,
    sourceFingerprint: "source-7",
    requiredSessionCount: 3,
    calendarVersion: "kr-2026",
    before: {
        startDate: "2026-07-10",
        endDate: "2026-07-14",
        sessions: [
            {
                sessionIndex: 1,
                serviceDate: "2026-07-10",
                originalDate: "2026-07-10",
                assignmentId: "assignment-1",
                scheduleId: 7,
                employeeId: 12,
                provenanceVersion: "case-7",
            },
        ],
    },
    after: {
        startDate: "2026-07-13",
        endDate: "2026-07-17",
        sessions: [
            {
                sessionIndex: 1,
                serviceDate: "2026-07-13",
                originalDate: "2026-07-10",
                assignmentId: "assignment-1",
                scheduleId: 7,
                employeeId: 12,
                provenanceVersion: "case-8",
            },
        ],
    },
    provenance: [
        {
            assignmentId: "assignment-1",
            scheduleId: 7,
            employeeId: 12,
            startDate: "2026-07-10",
            endDate: "2026-07-14",
            provenanceVersion: "case-7",
        },
    ],
    contentChanges: {
        headerChanged: true,
        changedSessionIndexes: [1, 2],
    },
    impactedAssignments: ["assignment-1"],
    impactedAssignmentDetails: [
        { assignmentId: "assignment-1", employeeName: "임선녀", startDate: "2026-10-14", endDate: "2026-10-23" },
    ],
    blockingReasons: [
        { code: "SOURCE_CHANGED", message: "원본 기록이 변경되어 확인이 필요합니다." },
    ],
    signatureMetadata: {
        treatment: "preserve_existing",
        evidence: "observed",
        sessions: [{
            sessionIndex: 1,
            hasSignature: true,
            signedAt: "2026-07-11T01:00:00.000Z",
            submittedAt: "2026-07-11T02:00:00.000Z",
        }],
    },
    documentScope: {
        evidence: "observed",
        serviceRecordSnapshot: {
            documentIds: ["doc-1"],
            snapshotVersion: 2,
            chunks: [{ documentId: "doc-1", snapshotVersion: 2, snapshotChunkIndex: 1 }],
        },
        currentRevision: { id: null, revisionNumber: null, formVersion: null },
        form: { version: 3 },
        contract: { currentDocumentId: "contract-1", stage: "completed" },
    },
};

const HOUSEHOLD_TITLE = "같은 가정에 함께 바뀌는 내용";
const householdPeriod = {
    before: { startDate: "2026-07-10", endDate: "2026-07-14" },
    after: { startDate: "2026-07-10", endDate: "2026-07-16" },
};
const unchangedPeriod = { before: householdPeriod.before, after: householdPeriod.before };
const editedHouseholdRecord = {
    record: { caseId: "case-1", babyName: null },
    edited: true,
    fingerprint: "case-1-fingerprint",
    period: householdPeriod,
    assignmentPeriods: [{ assignmentId: "assignment-1", employeeName: "새로운 관리사", ...householdPeriod }],
    storesPlan: false,
};
const otherHouseholdRecord = {
    record: { caseId: "case-2", babyName: " 하늘 " },
    edited: false,
    fingerprint: "case-2-fingerprint",
    period: householdPeriod,
    assignmentPeriods: [{ assignmentId: "assignment-2", employeeName: null, ...householdPeriod }],
    storesPlan: false,
};
const household: NonNullable<ServiceRecordEditPreviewResponse["household"]> = {
    client: householdPeriod,
    schedules: [
        { scheduleId: 7, employeeName: "임선녀", ...householdPeriod },
        { scheduleId: 8, employeeName: null, ...householdPeriod },
    ],
    records: [editedHouseholdRecord, otherHouseholdRecord],
};
const middleMoveHousehold: NonNullable<ServiceRecordEditPreviewResponse["household"]> = {
    client: unchangedPeriod,
    schedules: [],
    records: [
        { ...editedHouseholdRecord, period: unchangedPeriod, assignmentPeriods: [] },
        { ...otherHouseholdRecord, period: unchangedPeriod, assignmentPeriods: [] },
    ],
};
const sameMove = { sessionIndex: 1, before: "2026-07-10", after: "2026-07-13" };
const differingMove = { ...sameMove, before: "2026-07-09" };
const signedSession = { sessionIndex: 1, hasSignature: true, signedAt: "2026-07-10T01:00:00Z", submittedAt: null };
const siblingMoveRecord = { ...otherHouseholdRecord, period: unchangedPeriod, assignmentPeriods: [] };

function renderSiblingSessionRows(...records: NonNullable<ServiceRecordEditPreviewResponse["household"]>["records"]) {
    render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} caseLabels={{ "case-2": "둘째" }}
        data-component={DATA_COMPONENT} preview={{ ...preview, household: {
            ...middleMoveHousehold, records: [middleMoveHousehold.records[0], ...records],
        } }} />);
    const section = screen.getByRole("heading", { name: HOUSEHOLD_TITLE }).closest("section")!;
    return within(section).getAllByRole("listitem");
}

describe("ServiceRecordEditPreviewDialog", () => {
    it("uses the secondary text colour on the left button", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} data-component={DATA_COMPONENT}
            preview={{ ...preview, blockingReasons: [] }} onConfirm={jest.fn()} />);
        const confirm = screen.getByRole("button", { name: "수정 확정" });
        const close = within(confirm.parentElement!).getByRole("button", { name: "닫기" });
        expect(close.nextElementSibling).toBe(confirm);
        expect(close).toHaveClass("text-v3-text-secondary");
        expect(close).not.toHaveClass("text-v3-primary");
    });

    it("lists the client period, the caregiver schedule and the other record's period", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} data-component={DATA_COMPONENT}
            preview={{
                ...preview, household, after: preview.before,
                contentChanges: { headerChanged: false, changedSessionIndexes: [] },
                impactedAssignments: [], blockingReasons: [],
            }} />);
        const title = screen.getByRole("heading", { name: HOUSEHOLD_TITLE });
        const section = title.closest("section")!;
        const base = `${DATA_COMPONENT}_content_household`;
        expect(section).toHaveAttribute("data-component", base);
        expect(section).toHaveAttribute("data-slot", "household");
        expect(title).toHaveAttribute("data-component", `${base}_title`);
        expect(title).toHaveAttribute("data-slot", "title");
        const list = within(section).getByRole("list");
        expect(list).toHaveAttribute("data-component", `${base}_list`);
        expect(list).toHaveAttribute("data-slot", "household-list");
        const rows = within(list).getAllByRole("listitem");
        const range = "2026.07.10 ~ 2026.07.14 → 2026.07.10 ~ 2026.07.16";
        expect(rows).toHaveLength(5);
        [
            "고객 정보의 서비스 기간",
            "임선녀 일정",
            "이름 없는 관리사 일정",
            "하늘 기록지 기간",
            "하늘 기록지 · 이름 없는 관리사 배정 기간",
        ].forEach((label, index) => {
            expect(rows[index]).toHaveTextContent(`${label} · ${range}`);
            expect(rows[index]).toHaveAttribute("data-component", `${base}_item`);
            expect(rows[index]).toHaveAttribute("data-slot", "household-item");
            expect(rows[index].querySelector('[data-slot="after"]')).toHaveAttribute("data-component", `${base}_item_after`);
        });
        expect(section.previousElementSibling).toHaveAttribute("data-slot", "assignments");
        expect(screen.queryByText("변경된 내용이 없어요.")).not.toBeInTheDocument();
    });

    it("labels the other record by caseLabels, then the baby name, then the fallback", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} caseLabels={{ "case-2": "둘째" }}
            preview={{ ...preview, household: { ...household, records: [
                editedHouseholdRecord,
                otherHouseholdRecord,
                { ...otherHouseholdRecord, record: { caseId: "case-3", babyName: " 별 " } },
                { ...otherHouseholdRecord, record: { caseId: "case-4", babyName: " " } },
            ] } }} />);
        const section = screen.getByRole("heading", { name: HOUSEHOLD_TITLE }).closest("section")!;
        expect(section).toHaveTextContent("둘째 기록지 기간");
        expect(section).toHaveTextContent("별 기록지 기간");
        expect(section).toHaveTextContent("다른 아기 기록지 기간");
        expect(section).not.toHaveTextContent("하늘");
    });

    it("shows the stored-plan line", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} caseLabels={{ "case-2": "둘째" }}
            preview={{ ...preview, household: { ...middleMoveHousehold, records: [
                middleMoveHousehold.records[0], { ...middleMoveHousehold.records[1], storesPlan: true },
            ] } }} />);
        const section = screen.getByRole("heading", { name: HOUSEHOLD_TITLE }).closest("section")!;
        const rows = within(section).getAllByRole("listitem");
        expect(rows).toHaveLength(1);
        expect(rows[0]).toHaveTextContent("둘째 기록지 · 지금 회차 날짜가 그대로 저장돼요.");
    });

    it("summarises the other record's sessions that move the same way", () => {
        const rows = renderSiblingSessionRows({ ...siblingMoveRecord, sessions: [sameMove] });
        expect(rows.map((row) => row.textContent)).toEqual([
            "둘째 기록지 · 1회차 서비스 제공일이 똑같이 바뀌어요.",
        ]);
    });

    it("lists the other record's session whose earlier date differed, before and after", () => {
        const rows = renderSiblingSessionRows({ ...siblingMoveRecord, sessions: [differingMove] });
        expect(rows.map((row) => row.textContent)).toEqual([
            "둘째 기록지 · 1회차 서비스 제공일 · 07.09(목) → 07.13(월)",
        ]);
        const base = `${DATA_COMPONENT}_content_household_item`;
        expect(rows[0]).toHaveAttribute("data-component", base);
        expect(rows[0]).toHaveAttribute("data-slot", "household-item");
        const before = rows[0].querySelector('span[data-slot="before"]');
        const after = rows[0].querySelector('span[data-slot="after"]');
        expect(before).toHaveAttribute("data-component", `${base}_before`);
        expect(before).toHaveTextContent(/^07\.09\(목\)$/);
        expect(after).toHaveAttribute("data-component", `${base}_after`);
        expect(after).toHaveTextContent(/^07\.13\(월\)$/);
    });

    it("says the other record's submitted or signed session keeps its signature", () => {
        const rows = renderSiblingSessionRows({ ...siblingMoveRecord, sessions: [sameMove], signedSessions: [signedSession] });
        expect(rows[1]?.textContent).toBe("둘째 기록지 · 1회차는 이미 제출되었거나 서명된 기록이에요. 날짜만 바뀌고 서명은 그대로 유지돼요.");
    });

    it("shows session rows instead of the stored-plan line", () => {
        const rows = renderSiblingSessionRows({ ...siblingMoveRecord, storesPlan: true, sessions: [sameMove] });
        expect(rows.map((row) => row.textContent)).toEqual([
            "둘째 기록지 · 1회차 서비스 제공일이 똑같이 바뀌어요.",
        ]);
    });

    it("orders the summary, differing dates and signed sessions separately for each sibling", () => {
        const rows = renderSiblingSessionRows({
            ...siblingMoveRecord,
            sessions: [
                { sessionIndex: 3, before: "2026-07-14", after: "2026-07-15" },
                sameMove,
                { sessionIndex: 2, before: "2026-07-13", after: "2026-07-14" },
            ],
            signedSessions: [signedSession],
        }, {
            ...siblingMoveRecord,
            record: { caseId: "case-3", babyName: "셋째" },
            sessions: [differingMove],
        });
        expect(rows.map((row) => row.textContent)).toEqual([
            "둘째 기록지 · 1회차 서비스 제공일이 똑같이 바뀌어요.",
            "둘째 기록지 · 2회차 서비스 제공일 · 07.13(월) → 07.14(화)",
            "둘째 기록지 · 3회차 서비스 제공일 · 07.14(화) → 07.15(수)",
            "둘째 기록지 · 1회차는 이미 제출되었거나 서명된 기록이에요. 날짜만 바뀌고 서명은 그대로 유지돼요.",
            "셋째 기록지 · 1회차 서비스 제공일 · 07.09(목) → 07.13(월)",
        ]);
    });

    it("omits the household section when nothing outside the edited record changes", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()}
            preview={{ ...preview, household: middleMoveHousehold }} />);
        expect(screen.queryByRole("heading", { name: HOUSEHOLD_TITLE })).not.toBeInTheDocument();
    });

    it("hides the document section for a household block in which nothing outside the edited record changes", () => {
        const linkedContractPreview = { ...preview, documentScope: { ...preview.documentScope, receipt: {
            evidence: "observed" as const, eformsignDocId: null, tokenIds: [], sourceDocumentId: null,
        } } };
        const { rerender } = render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={linkedContractPreview} />);
        expect(screen.getByRole("heading", { name: "전자문서" })).toBeVisible();
        rerender(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()}
            preview={{ ...linkedContractPreview, household: middleMoveHousehold }} />);
        expect(screen.queryByRole("heading", { name: "전자문서" })).not.toBeInTheDocument();
    });

    it("hides 서비스 기간 when preview.period changes but the edited household record's period does not", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()}
            preview={{ ...preview, period: householdPeriod, household: middleMoveHousehold }} />);
        expect(screen.queryByRole("heading", { name: "서비스 기간" })).not.toBeInTheDocument();
    });

    it("takes the edited record's period and assignment rows from the household block", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()}
            preview={{
                ...preview,
                period: { before: householdPeriod.before, after: { startDate: "2026-07-10", endDate: "2026-07-18" } },
                assignmentPeriods: [{ assignmentId: "assignment-1", employeeName: "기존 관리사", ...householdPeriod }],
                household,
            }} />);
        const servicePeriod = screen.getByRole("heading", { name: "서비스 기간" }).closest("section");
        expect(servicePeriod).toHaveTextContent("2026.07.10 ~ 2026.07.14 → 2026.07.10 ~ 2026.07.16");
        expect(servicePeriod).not.toHaveTextContent("2026.07.18");
        const assignments = screen.getByRole("heading", { name: "배정 영향" }).closest("section")!;
        expect(within(assignments).getAllByRole("listitem")).toHaveLength(1);
        expect(assignments).toHaveTextContent("새로운 관리사 · 2026.07.10 ~ 2026.07.14 → 2026.07.10 ~ 2026.07.16");
        expect(assignments).not.toHaveTextContent("기존 관리사");
    });

    it("hides the document section when a household block is present", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={{ ...preview, household,
            documentScope: { ...preview.documentScope, receipt: {
                evidence: "observed", eformsignDocId: null, tokenIds: [], sourceDocumentId: null,
            } },
        }} />);
        expect(screen.getByRole("heading", { name: HOUSEHOLD_TITLE })).toBeVisible();
        expect(screen.queryByRole("heading", { name: "전자문서" })).not.toBeInTheDocument();
    });

    it("names the blocking record", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} onConfirm={jest.fn()} caseLabels={{ "case-2": "둘째" }}
            preview={{ ...preview, blockingReasons: [{
                code: "HOUSEHOLD_SIBLING_BLOCKED", message: "Sibling blocked", record: otherHouseholdRecord.record,
            }] }} />);
        expect(screen.getByText("같은 가정의 기록지에 이 변경을 함께 적용할 수 없어요 (둘째)")).toBeVisible();
        expect(screen.queryByRole("button", { name: "수정 확정" })).not.toBeInTheDocument();
    });

    it("groups changed dates and content into ascending primary-bordered session boxes", () => {
        const onOpenChange = jest.fn();
        render(<ServiceRecordEditPreviewDialog open onOpenChange={onOpenChange} onConfirm={jest.fn()} preview={preview}
            sessionChanges={[
                { sessionIndex: 2, rows: [{ key: "notes", label: "특이사항", before: "입력 없음", after: "간식 시간 변경" }] },
                { sessionIndex: 1, rows: [{ key: "breast", label: "② 유방상태", before: "이상없음", after: "울혈" }] },
            ]}
            headerChanges={[{ key: "momName", label: "산모 성명", before: "기존", after: "변경" }]}
            data-component={DATA_COMPONENT} />);
        expect(screen.getByRole("dialog", { name: "수정 내용 확인" })).toHaveAttribute("data-side", "bottom");
        expect(screen.getByText("지금은 확정할 수 없어요. 아래 사유를 확인해 주세요.")).toBeVisible();
        expect(screen.queryByText("확인 후 수정 확정을 눌러주세요.")).not.toBeInTheDocument();
        expect(screen.queryByRole("status")).not.toBeInTheDocument();
        const boxes = document.querySelectorAll('[data-slot="session-change"]');
        expect(boxes).toHaveLength(2);
        expect(within(boxes[0] as HTMLElement).getByText("1회차")).toBeInTheDocument();
        expect(within(boxes[1] as HTMLElement).getByText("2회차")).toBeInTheDocument();
        for (const box of boxes) expect(box).toHaveClass("border-[1.5px]", "border-v3-primary!", "bg-white");
        const firstRows = within(boxes[0] as HTMLElement).getAllByRole("group");
        expect(firstRows[0]).toHaveTextContent("07.10(금) → 07.13(월)");
        expect(firstRows[1]).toHaveTextContent("② 유방상태이상없음 → 울혈");
        expect(screen.getByText("이상없음")).toHaveClass("text-v3-text-muted", "font-medium");
        expect(screen.getByText("울혈")).toHaveClass("text-v3-burgundy");
        expect(screen.getByText("입력 없음")).toHaveClass("text-v3-text-muted");
        expect(screen.queryByText(/초안 버전/)).not.toBeInTheDocument();
        expect(screen.getByText("기본정보")).toBeInTheDocument();
        expect(screen.getByText("산모 성명").parentElement).toHaveTextContent("기존 → 변경");
        expect(screen.getByText("임선녀 · 2026.10.14 ~ 2026.10.23")).toBeInTheDocument();
        expect(screen.queryByText(/assignment-1/)).not.toBeInTheDocument();
        expect(screen.getByText("원본 기록이 변경되어 확인이 필요합니다.")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /확정|완료|저장/ })).not.toBeInTheDocument();
        expect(screen.queryByText("서명")).not.toBeInTheDocument();
        expect(screen.getByText("전자문서")).toBeInTheDocument();
        expect(screen.getByText(/완료 계약 · 새 계약과 새 이용자 서명이 필요합니다/)).toBeInTheDocument();
        fireEvent.click(document.querySelector(`[data-component="${DATA_COMPONENT}_actions_close"]`)!);
        expect(onOpenChange).toHaveBeenCalledWith(false);
    });

    it("shows a server-reported content change without a local display diff", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={{ ...preview,
            after: preview.before, blockingReasons: [], impactedAssignments: [],
            contentChanges: { headerChanged: false, changedSessionIndexes: [1] },
        }} sessionChanges={[]} data-component={DATA_COMPONENT} />);
        const groups = document.querySelectorAll('[data-slot="session-change"]');
        expect(groups).toHaveLength(1);
        expect(groups[0]).toHaveTextContent("1회차");
        expect(groups[0]).toHaveTextContent("기록 내용");
        expect(groups[0]).toHaveTextContent("변경됨");
        const row = within(groups[0] as HTMLElement).getByRole("group");
        expect(row).toHaveAttribute("data-component", `${DATA_COMPONENT}_content_dates_session-1_rows_record-content`);
        expect(row.querySelector('[data-slot="before"]')).toBeNull();
        expect(row.querySelector('[data-slot="after"]')).toHaveTextContent(/^변경됨$/);
        expect(row).not.toHaveTextContent(/입력 없음|→/);
        expect(screen.queryByText("변경된 내용이 없어요.")).not.toBeInTheDocument();
    });

    it("omits all unaffected sections even with stored signatures and documents", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={{ ...preview,
            after: preview.before, contentChanges: { headerChanged: false, changedSessionIndexes: [] },
            impactedAssignments: [],
        }} />);
        for (const slot of ["content-changes", "assignments", "signature-metadata", "document-scope", "session-change"]) {
            expect(document.querySelector(`[data-slot="${slot}"]`)).not.toBeInTheDocument();
        }
        expect(screen.getByText("원본 기록이 변경되어 확인이 필요합니다.")).toBeInTheDocument();
        expect(screen.queryByText("변경된 내용이 없어요.")).not.toBeInTheDocument();
    });

    it("omits assignment impact for a note-only edit despite non-empty impacted assignments", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={{ ...preview,
            after: preview.before, blockingReasons: [],
            contentChanges: { headerChanged: false, changedSessionIndexes: [1] },
        }} sessionChanges={[
            { sessionIndex: 1, rows: [{ key: "notes", label: "특이사항", before: "입력 없음", after: "간식 시간 변경" }] },
        ]} />);
        expect(screen.getByText("간식 시간 변경")).toBeVisible();
        expect(screen.queryByText("배정 영향")).not.toBeInTheDocument();
        expect(document.querySelector('[data-slot="assignments"]')).not.toBeInTheDocument();
    });

    it("shows assignment impact for the owner of a date-moved session", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={{ ...preview,
            contentChanges: { headerChanged: false, changedSessionIndexes: [] }, blockingReasons: [],
        }} />);
        const section = document.querySelector('[data-slot="assignments"]')!;
        expect(section).toHaveTextContent("배정 영향");
        const items = within(section as HTMLElement).getAllByRole("listitem");
        expect(items).toHaveLength(1);
        expect(items[0]).toHaveTextContent(/^임선녀 · 2026\.10\.14 ~ 2026\.10\.23$/);
        expect(screen.queryByRole("heading", { name: "서비스 기간" })).not.toBeInTheDocument();
    });

    it("shows stored and new periods when the last session is unchanged", () => {
        const dates = [
            "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-16",
            "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-23",
            "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-12-01",
        ];
        const sessions = dates.map((serviceDate, index) => ({
            ...preview.before.sessions[0]!,
            sessionIndex: index + 1,
            originalDate: serviceDate,
            serviceDate,
            assignmentId: index < 6 ? "assignment-2" : "assignment-1",
        }));
        const before = { startDate: dates[0]!, endDate: dates.at(-1)!, sessions };
        const after = { ...before, sessions: sessions.map((session) => session.sessionIndex === 14
            ? { ...session, serviceDate: "2026-11-30" } : session) };
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} data-component={DATA_COMPONENT} preview={{
            ...preview, before, after, blockingReasons: [], requiredSessionCount: 15,
            contentChanges: { headerChanged: false, changedSessionIndexes: [14] },
            impactedAssignmentDetails: [
                { assignmentId: "assignment-1", employeeName: "관리사 B", startDate: "2026-11-17", endDate: "2026-11-30" },
            ],
            period: {
                before: { startDate: "2026-11-10", endDate: "2026-11-30" },
                after: { startDate: "2026-11-10", endDate: "2026-12-01" },
            },
            assignmentPeriods: [
                {
                    assignmentId: "assignment-1", employeeName: "관리사 B",
                    before: { startDate: "2026-11-17", endDate: "2026-11-30" },
                    after: { startDate: "2026-11-17", endDate: "2026-12-01" },
                },
            ],
        }} />);
        const periodSection = screen.getByRole("heading", { name: "서비스 기간" }).closest("section")!;
        const assignmentSection = screen.getByRole("heading", { name: "배정 영향" }).closest("section")!;
        expect(periodSection.nextElementSibling).toBe(assignmentSection);
        expect(periodSection.querySelector('[data-slot="period-value"]')).toHaveTextContent(
            "2026.11.10 ~ 2026.11.30 → 2026.11.10 ~ 2026.12.01",
        );
        const [item] = within(assignmentSection).getAllByRole("listitem");
        expect(item).toHaveTextContent("관리사 B · 2026.11.17 ~ 2026.11.30 → 2026.11.17 ~ 2026.12.01");
        expect(item?.querySelector('[data-slot="before"]')).toHaveTextContent("2026.11.17 ~ 2026.11.30");
        expect(item?.querySelector('[data-slot="after"]')).toHaveTextContent("2026.11.17 ~ 2026.12.01");
    });

    it("appends assignments that only have a period change after the moved assignments", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={{
            ...preview, blockingReasons: [],
            contentChanges: { headerChanged: false, changedSessionIndexes: [1] },
            period: {
                before: { startDate: null, endDate: "2026-11-30" },
                after: { startDate: "2026-11-10", endDate: "2026-12-01" },
            },
            assignmentPeriods: [{
                assignmentId: "assignment-2", employeeName: null,
                before: { startDate: "2026-11-17", endDate: "2026-11-30" },
                after: { startDate: "2026-11-17", endDate: "2026-12-01" },
            }],
        }} />);
        const section = screen.getByRole("heading", { name: "배정 영향" }).closest("section")!;
        const items = within(section).getAllByRole("listitem");
        expect(items.map((item) => item.textContent)).toEqual([
            "임선녀 · 2026.10.14 ~ 2026.10.23",
            "이름 없는 관리사 · 2026.11.17 ~ 2026.11.30 → 2026.11.17 ~ 2026.12.01",
        ]);
        const periodSection = screen.getByRole("heading", { name: "서비스 기간" }).closest("section")!;
        expect(periodSection.querySelector('[data-slot="before"]')).toHaveTextContent("없음 ~ 2026.11.30");
    });

    it("lists only the moved session's owner when another caregiver's session has a note edit", () => {
        const unchangedSession = { ...preview.before.sessions[0], sessionIndex: 2,
            assignmentId: "assignment-2", employeeId: 13, scheduleId: 8 };
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={{ ...preview,
            before: { ...preview.before, sessions: [...preview.before.sessions, unchangedSession] },
            after: { ...preview.after, sessions: [unchangedSession, ...preview.after.sessions] },
            contentChanges: { headerChanged: false, changedSessionIndexes: [2] }, blockingReasons: [],
            impactedAssignments: ["assignment-1", "assignment-2"],
            impactedAssignmentDetails: [...preview.impactedAssignmentDetails!, {
                assignmentId: "assignment-2", employeeName: "내용 수정 관리사", startDate: null, endDate: null,
            }],
        }} sessionChanges={[
            { sessionIndex: 2, rows: [{ key: "notes", label: "특이사항", before: "입력 없음", after: "간식 시간 변경" }] },
        ]} />);
        const section = document.querySelector('[data-slot="assignments"]')!;
        expect(within(section as HTMLElement).getAllByRole("listitem")).toHaveLength(1);
        expect(section).toHaveTextContent("임선녀 · 2026.10.14 ~ 2026.10.23");
        expect(screen.queryByText("내용 수정 관리사")).not.toBeInTheDocument();
        expect(screen.getByText("간식 시간 변경")).toBeVisible();
    });

    it("shows the empty message when unchanged dates leave no assignment impact", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={{ ...preview,
            after: preview.before, contentChanges: { headerChanged: false, changedSessionIndexes: [] },
            blockingReasons: [],
        }} />);
        expect(screen.getByText("변경된 내용이 없어요.")).toBeVisible();
        expect(document.querySelector('[data-slot="assignments"]')).not.toBeInTheDocument();
    });

    it("omits assignment impact when no impacted id belongs to the moved session", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={{ ...preview,
            impactedAssignments: ["assignment-other"],
        }} />);
        expect(screen.getByText("서비스 제공일")).toBeVisible();
        expect(document.querySelector('[data-slot="assignments"]')).not.toBeInTheDocument();
    });

    it("shows only changed signed sessions when manual review is required", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={{ ...preview,
            signatureMetadata: { ...preview.signatureMetadata, treatment: "manual_review", sessions: [
                ...preview.signatureMetadata.sessions,
                { sessionIndex: 2, hasSignature: false, signedAt: null, submittedAt: null },
                { sessionIndex: 3, hasSignature: true, signedAt: null, submittedAt: null },
            ] },
        }} />);
        const section = document.querySelector('[data-slot="signature-metadata"]')!;
        expect(section).toHaveTextContent("서명");
        expect(section).toHaveTextContent("1회차 · 서명 보존 근거가 없어 수동 검토 필요");
        expect(section).not.toHaveTextContent("2회차");
        expect(section).not.toHaveTextContent("3회차");
    });

    it("omits signature review when only unsigned sessions changed", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={{ ...preview,
            after: preview.before,
            contentChanges: { headerChanged: false, changedSessionIndexes: [2] },
            signatureMetadata: { ...preview.signatureMetadata, treatment: "manual_review", sessions: [
                ...preview.signatureMetadata.sessions,
                { sessionIndex: 2, hasSignature: false, signedAt: null, submittedAt: null },
            ] },
        }} />);
        expect(screen.queryByText("서명")).not.toBeInTheDocument();
        expect(document.querySelector('[data-slot="signature-metadata"]')).not.toBeInTheDocument();
    });

    it.each(["header", "content"])("omits document work for %s-only edits", (kind) => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={{ ...preview,
            after: preview.before,
            contentChanges: { headerChanged: kind === "header", changedSessionIndexes: kind === "content" ? [1] : [] },
        }} />);
        expect(screen.queryByText("전자문서")).not.toBeInTheDocument();
    });

    it("shows contract work for a period change with a linked contract", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={{ ...preview,
            documentScope: { ...preview.documentScope, receipt: {
                evidence: "observed", eformsignDocId: null, tokenIds: [], sourceDocumentId: null,
            } },
        }} />);
        const section = document.querySelector('[data-slot="document-scope"]')!;
        expect(section).toHaveTextContent("전자문서");
        expect(section).toHaveTextContent("완료 계약 · 새 계약과 새 이용자 서명이 필요합니다.");
        expect(within(section as HTMLElement).queryByText(/영수증/)).not.toBeInTheDocument();
    });

    it("shows contract and receipt review for a period change with unverified scope", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={{ ...preview,
            documentScope: { ...preview.documentScope, evidence: "unverified",
                contract: { currentDocumentId: null, stage: null },
                receipt: { evidence: "unverified", eformsignDocId: null, tokenIds: [], sourceDocumentId: null },
            },
        }} />);
        const section = document.querySelector('[data-slot="document-scope"]')!;
        expect(section).toHaveTextContent("계약 상태 확인 필요");
        expect(section).toHaveTextContent("영수증");
    });

    it("omits document work for a period change with observed empty contract and receipt scopes", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={{ ...preview,
            documentScope: { ...preview.documentScope,
                contract: { currentDocumentId: null, stage: null },
                receipt: { evidence: "observed", eformsignDocId: null, tokenIds: [], sourceDocumentId: null },
            },
        }} />);
        expect(screen.queryByText("전자문서")).not.toBeInTheDocument();
    });

    it.each(["linked", "missing"])("shows only receipt work for a period change with %s receipt evidence", (kind) => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={{ ...preview,
            documentScope: { ...preview.documentScope,
                contract: { currentDocumentId: null, stage: null },
                receipt: kind === "missing" ? undefined : {
                    evidence: "observed", eformsignDocId: null, tokenIds: ["receipt-token"], sourceDocumentId: null,
                },
            },
        }} />);
        const section = document.querySelector('[data-slot="document-scope"]')!;
        expect(section).toHaveTextContent("영수증");
        expect(within(section as HTMLElement).queryByText(/계약/)).not.toBeInTheDocument();
    });

    it("shows a muted empty message for a loaded preview with all edits reverted and keeps confirmation available", () => {
        const onConfirm = jest.fn();
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} onConfirm={onConfirm} preview={{ ...preview,
            after: preview.before, contentChanges: { headerChanged: false, changedSessionIndexes: [] },
            impactedAssignments: [], blockingReasons: [],
        }} />);
        expect(document.querySelector('[data-slot="content"]')).toHaveTextContent(/^변경된 내용이 없어요\.$/);
        expect(screen.getByText("변경된 내용이 없어요.")).toHaveClass("text-v3-text-muted");
        expect(screen.getByText("확인 후 수정 확정을 눌러주세요.")).toBeVisible();
        fireEvent.click(screen.getByRole("button", { name: "수정 확정" }));
        expect(onConfirm).toHaveBeenCalledTimes(1);
    });

    it("shows Korean blocking reasons once per code with the affected session", () => {
        render(
            <ServiceRecordEditPreviewDialog
                open
                onOpenChange={jest.fn()}
                preview={{ ...preview, blockingReasons: [
                    { code: "SERVICE_DATE_OUT_OF_RANGE", message: "고를 수 있는 기간이 아니에요.", sessionIndex: 3 },
                    { code: "MISSING_START_DATE", message: "Session 2 has no source start date", sessionIndex: 2 },
                ] }}
                data-component={DATA_COMPONENT}
            />,
        );
        expect(screen.getByText("고를 수 있는 기간이 아니에요 (3회차)")).toBeInTheDocument();
        expect(screen.getByText("서비스 시작일을 확인할 수 없는 회차가 있어요 (2회차)")).toBeInTheDocument();
        expect(screen.queryByText(/Session 2/)).not.toBeInTheDocument();
    });

    it("falls back to a generic caregiver name when details are missing or unnamed", () => {
        const legacyPreview: ServiceRecordEditPreviewResponse = { ...preview, impactedAssignmentDetails: undefined };
        const { unmount } = render(
            <ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={legacyPreview} data-component={DATA_COMPONENT} />,
        );
        expect(screen.getByText("이름 없는 관리사")).toBeInTheDocument();
        expect(screen.queryByText(/assignment-1/)).not.toBeInTheDocument();
        unmount();

        render(
            <ServiceRecordEditPreviewDialog
                open
                onOpenChange={jest.fn()}
                preview={{
                    ...preview,
                    impactedAssignmentDetails: [{ assignmentId: "assignment-1", employeeName: null, startDate: "2026-10-14", endDate: null }],
                }}
                data-component={DATA_COMPONENT}
            />,
        );
        expect(screen.getByText("이름 없는 관리사 · 2026.10.14 ~ 없음")).toBeInTheDocument();
    });

    it("keeps the moved owner visible when details are empty", () => {
        render(
            <ServiceRecordEditPreviewDialog
                open
                onOpenChange={jest.fn()}
                preview={{ ...preview, impactedAssignmentDetails: [] }}
                data-component={DATA_COMPONENT}
            />,
        );
        expect(screen.getByText("이름 없는 관리사")).toBeInTheDocument();
    });

    it("retains a visible error and does not expose preview controls while loading", () => {
        const onOpenChange = jest.fn();
        const { rerender } = render(
            <ServiceRecordEditPreviewDialog
                open
                onOpenChange={onOpenChange}
                preview={null}
                busy
                data-component={DATA_COMPONENT}
            />,
        );

        expect(screen.getByRole("status")).toHaveTextContent("수정사항 정리하는 중...");
        expect(document.querySelector(`[data-component="${DATA_COMPONENT}_actions_close"]`)).toBeDisabled();
        expect(screen.getAllByRole("button", { name: "닫기" })[0]).toBeDisabled();
        expect(screen.getByRole("button", { name: "확인 중…" })).toBeDisabled();
        expect(document.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(6);
        expect(screen.getByText("바뀌는 내용을 확인하고 있어요. 창을 닫거나 새로고침하지 마세요.")).toBeVisible();
        fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
        expect(onOpenChange).not.toHaveBeenCalled();

        rerender(
            <ServiceRecordEditPreviewDialog
                open
                onOpenChange={onOpenChange}
                preview={null}
                error="초안 미리보기를 불러오지 못했습니다."
                data-component={DATA_COMPONENT}
            />,
        );
        expect(screen.getByRole("alert")).toHaveTextContent("초안 미리보기를 불러오지 못했습니다.");
    });

    it("offers the stale-preview retry affordance from the registered 409 status, not message text", () => {
        const onOpenChange = jest.fn();
        const onRefresh = jest.fn();
        const staleMessage = "미리보기가 오래되어 수정 확정에 실패했습니다. 최신 미리보기를 다시 확인해 주세요.";
        const { rerender } = render(
            <ServiceRecordEditPreviewDialog
                open
                onOpenChange={onOpenChange}
                preview={preview}
                confirmBusy={false}
                confirmError={staleMessage}
                confirmErrorStatus={409}
                onRefresh={onRefresh}
                data-component={DATA_COMPONENT}
            />,
        );

        expect(screen.getByText(staleMessage)).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "최신 미리보기" }));
        expect(onRefresh).toHaveBeenCalledTimes(1);

        // A non-stale confirm failure keeps the copy but never the retry affordance —
        // even if a message accidentally contained the legacy marker text.
        rerender(
            <ServiceRecordEditPreviewDialog
                open
                onOpenChange={onOpenChange}
                preview={preview}
                confirmBusy={false}
                confirmError="미리보기가 오래되어 표시된 문구와 무관하게 상태 불일치가 해소되지 않았습니다."
                confirmErrorStatus={500}
                onRefresh={onRefresh}
                data-component={DATA_COMPONENT}
            />,
        );
        expect(screen.getByText("미리보기가 오래되어 표시된 문구와 무관하게 상태 불일치가 해소되지 않았습니다.")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "최신 미리보기" })).not.toBeInTheDocument();
    });
});

const shortenedPeriod = {
    before: { startDate: "2026-04-01", endDate: "2026-04-30" },
    after: { startDate: "2026-04-01", endDate: "2026-04-28" },
};
const originalSessions = ["2026-04-28", "2026-04-29", "2026-04-30"].map((serviceDate, index) => ({
    ...preview.before.sessions[0],
    sessionIndex: 18 + index,
    serviceDate,
    originalDate: serviceDate,
}));
const removalPreview = {
    ...preview,
    before: { ...shortenedPeriod.before, sessions: originalSessions },
    after: { ...shortenedPeriod.after, sessions: originalSessions.slice(0, 1) },
    removedSessionIndexes: [19, 20],
    sessionCount: { before: 20, after: 18 },
    period: shortenedPeriod,
    blockingReasons: [],
    impactedAssignments: [],
    contentChanges: { headerChanged: false, changedSessionIndexes: [] },
};
const unchangedPreview = {
    ...preview,
    after: preview.before,
    blockingReasons: [],
    impactedAssignments: [],
    contentChanges: { headerChanged: false, changedSessionIndexes: [] },
};

const sessionCut = {
    duration: { before: 20, after: 18 },
    fullPrice: { before: "1000000", after: "900000" },
    grant: { before: "0", after: "0" },
    actualPrice: { before: "1000000", after: "900000" },
};

describe("ServiceRecordEditPreviewDialog session cuts", () => {
    it("lists only changed days and prices in the session count box, in order", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={removalPreview} sessionCut={sessionCut} />);

        const box = screen.getByRole("dialog").querySelector('[data-slot="session-count"]')!;
        const rows = within(box as HTMLElement).getAllByRole("group");
        expect(rows.map((row) => row.querySelector('[data-slot="change-label"]')?.textContent)).toEqual([
            "회차 수", "서비스 일수", "총 서비스 금액", "본인부담금",
        ]);
        expect(rows[1]).toHaveTextContent("20일 → 18일");
        expect(rows[2]).toHaveTextContent("1,000,000원 → 900,000원");
        expect(rows[3]).toHaveTextContent("1,000,000원 → 900,000원");
        expect(screen.queryByText("정부지원금")).not.toBeInTheDocument();
    });

    it("keeps only the session count when there is no session cut", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={removalPreview} />);

        const box = screen.getByRole("dialog").querySelector('[data-slot="session-count"]')!;
        expect(box.querySelectorAll('[data-slot="change-row"]')).toHaveLength(1);
        expect(box).toHaveTextContent("회차 수");
        for (const label of ["서비스 일수", "총 서비스 금액", "정부지원금", "본인부담금"]) {
            expect(screen.queryByText(label)).not.toBeInTheDocument();
        }
    });

    it("uses a dash for a changed amount with a missing value", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={removalPreview}
            sessionCut={{ ...sessionCut, grant: { before: null, after: "0" }, actualPrice: { before: "1000000", after: null } }} />);

        expect(screen.getByText("정부지원금").closest('[data-slot="change-row"]')).toHaveTextContent("- → 0원");
        expect(screen.getByText("본인부담금").closest('[data-slot="change-row"]')).toHaveTextContent("1,000,000원 → -");
    });
});

describe("ServiceRecordEditPreviewDialog for a shortened record", () => {
    it("shows a removed session as 삭제", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={removalPreview} />);

        const groups = screen.getByRole("dialog").querySelectorAll('[data-slot="session-change"]');
        expect(groups).toHaveLength(2);
        expect(groups[0]).toHaveTextContent("19회차");
        expect(groups[1]).toHaveTextContent("20회차");
        expect(groups[0]).toHaveTextContent("04.29(수) → 삭제");
        expect(groups[1]).toHaveTextContent("04.30(목) → 삭제");
        expect(groups[0]).not.toHaveTextContent("입력 없음");
        expect(groups[1]).not.toHaveTextContent("입력 없음");
        const row = groups[0]?.querySelector('[data-slot="change-row"]');
        expect(row).toHaveAttribute("data-component", `${DATA_COMPONENT}_content_dates_session-19_rows_service-date`);
    });

    it("shows the session count change after the session groups", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={removalPreview} />);

        const dialog = screen.getByRole("dialog");
        const box = dialog.querySelector('[data-slot="session-count"]');
        expect(box).toHaveTextContent("회차 수");
        expect(box).toHaveTextContent("20회 → 18회");
        expect(box).toHaveAttribute("data-component", `${DATA_COMPONENT}_content_dates_session-count`);
        const lastGroup = dialog.querySelector('[data-component$="_content_dates_session-20"]');
        expect(lastGroup?.nextElementSibling).toBe(box);
        expect(box?.nextElementSibling).toBe(screen.getByRole("heading", { name: "서비스 기간" }).closest("section"));
        expect(screen.queryByText("변경된 내용이 없어요.")).not.toBeInTheDocument();
    });

    it("does not list a removed session as a signature change", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={{
            ...removalPreview,
            signatureMetadata: {
                ...preview.signatureMetadata,
                treatment: "manual_review",
                sessions: [{ ...signedSession, sessionIndex: 19 }],
            },
        }} />);

        expect(screen.queryByRole("heading", { name: "서명" })).not.toBeInTheDocument();
        expect(document.querySelector('[data-slot="signature-metadata"]')).not.toBeInTheDocument();
    });

    it("shows a period-only change without session rows", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} onConfirm={jest.fn()} preview={{
            ...unchangedPreview,
            period: shortenedPeriod,
        }} />);

        const dialog = screen.getByRole("dialog");
        expect(dialog.querySelector('[data-slot="session-change"]')).not.toBeInTheDocument();
        expect(dialog.querySelector('[data-slot="session-count"]')).not.toBeInTheDocument();
        expect(screen.getByRole("heading", { name: "서비스 기간" })).toBeVisible();
        expect(screen.queryByText("변경된 내용이 없어요.")).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: "수정 확정" })).toBeEnabled();
    });

    it("says nothing changed when the period is present but unchanged", () => {
        const onOpenChange = jest.fn();
        const { rerender } = render(<ServiceRecordEditPreviewDialog open onOpenChange={onOpenChange}
            preview={{ ...unchangedPreview, period: unchangedPeriod }} />);

        expect(screen.getByText("변경된 내용이 없어요.")).toBeVisible();
        expect(screen.queryByRole("heading", { name: "서비스 기간" })).not.toBeInTheDocument();

        rerender(<ServiceRecordEditPreviewDialog open onOpenChange={onOpenChange}
            preview={{ ...unchangedPreview, period: householdPeriod }} />);

        expect(screen.queryByText("변경된 내용이 없어요.")).not.toBeInTheDocument();
    });

    it("shows a sibling record's removed sessions and session count", () => {
        const rows = renderSiblingSessionRows({
            ...siblingMoveRecord,
            period: shortenedPeriod,
            removedSessionIndexes: [19, 20],
            sessionCount: { before: 20, after: 18 },
        });

        expect(rows).toHaveLength(3);
        expect(rows[0]).toHaveTextContent("둘째 기록지 기간");
        expect(rows[1]).toHaveTextContent(/^둘째 기록지 · 19–20회차 삭제$/);
        expect(rows[1]?.querySelector('[data-slot="before"], [data-slot="after"]')).toBeNull();
        expect(rows[2]).toHaveTextContent("둘째 기록지 · 회차 수");
        expect(rows[2]?.querySelector('[data-slot="before"]')).toHaveTextContent(/^20회$/);
        expect(rows[2]?.querySelector('[data-slot="after"]')).toHaveTextContent(/^18회$/);
    });

    it("renders no removal rows without the new fields", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={preview} />);

        expect(document.querySelector('[data-slot="session-count"]')).not.toBeInTheDocument();
        expect(screen.queryByText("삭제")).not.toBeInTheDocument();
    });

    it("treats a changed session count alone as a preview change", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={{
            ...unchangedPreview,
            sessionCount: removalPreview.sessionCount,
        }} />);

        expect(screen.getByText("회차 수")).toBeVisible();
        expect(screen.queryByText("변경된 내용이 없어요.")).not.toBeInTheDocument();
    });

    it("treats an assignment period alone as a preview change", () => {
        render(<ServiceRecordEditPreviewDialog open onOpenChange={jest.fn()} preview={{
            ...unchangedPreview,
            assignmentPeriods: [{ assignmentId: "assignment-1", employeeName: "임선녀", ...shortenedPeriod }],
        }} />);

        expect(screen.getByRole("heading", { name: "배정 영향" })).toBeVisible();
        expect(screen.queryByText("변경된 내용이 없어요.")).not.toBeInTheDocument();
    });
});
