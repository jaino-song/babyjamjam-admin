import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
    AdminServiceRecordCaseSummary,
    ClientEndDateChangePreview,
    ServiceRecordEditPreviewHouseholdRecord,
    ServiceRecordEditPreviewView,
    ServiceRecordPlannedSession,
} from "@babyjamjam/shared/types/service-record";

import { ClientEndDateChangeModal } from "../ClientEndDateChangeModal";

const dc = "mobile_clients_end-date-change_modal";
const before = { startDate: "2026-04-03", endDate: "2026-04-30" };
const after = { startDate: "2026-04-03", endDate: "2026-04-28" };
const period = { before, after };
const sessionCount = { before: 20, after: 18 };

function session(sessionIndex: number, serviceDate: string): ServiceRecordPlannedSession {
    return { sessionIndex, serviceDate, originalDate: serviceDate, assignmentId: "assignment", scheduleId: 1, employeeId: 2, provenanceVersion: "1" };
}

const basePreview: ServiceRecordEditPreviewView = {
    requiredSessionCount: 20,
    before: { ...before, sessions: [session(19, "2026-04-29"), session(20, "2026-04-30")] },
    after: { ...after, sessions: [] },
    contentChanges: { headerChanged: false, changedSessionIndexes: [] },
    impactedAssignments: [],
    blockingReasons: [],
    signatureMetadata: { treatment: "preserve_existing", evidence: "observed", sessions: [] },
    documentScope: {
        evidence: "observed",
        serviceRecordSnapshot: { documentIds: [], snapshotVersion: null, chunks: [] },
        currentRevision: { id: null, revisionNumber: null, formVersion: null },
        form: { version: null },
        contract: { currentDocumentId: null, stage: null },
    },
};

const trim: ClientEndDateChangePreview = {
    kind: "TRIM", period, sessionCount: 20, decisionKey: "key", refusal: null,
    preview: { ...basePreview, removedSessionIndexes: [20, 19], sessionCount },
};
const slide: ClientEndDateChangePreview = {
    ...trim,
    kind: "SLIDE",
    period: { before, after: { ...after, startDate: "2026-04-01" } },
    preview: null,
};

function record(caseId: string, babyName: string | null, edited: boolean, removedSessionIndexes: number[]): ServiceRecordEditPreviewHouseholdRecord {
    return { record: { caseId, babyName }, edited, removedSessionIndexes, sessionCount, period, fingerprint: caseId, assignmentPeriods: [], storesPlan: true };
}

function show(answer: ClientEndDateChangePreview | null, loading = false, cases?: AdminServiceRecordCaseSummary[]) {
    const onConfirm = jest.fn();
    const onDismiss = jest.fn();
    const { unmount } = render(<ClientEndDateChangeModal
        data-component={dc}
        pending={answer ? { endDate: answer.period.after.endDate ?? after.endDate, answer } : null}
        cases={cases}
        loading={loading}
        onConfirm={onConfirm}
        onDismiss={onDismiss}
    />);
    return { onConfirm, onDismiss, unmount };
}

function rows() {
    return [...screen.getByRole("dialog").querySelectorAll(`[data-component^="${dc}_rows_"][data-slot]`)]
        .filter((row) => row.getAttribute("data-component") === `${dc}_rows_${row.getAttribute("data-slot")}`);
}

function expectChange(slot: string, label: string, beforeText: string, afterText: string) {
    const row = screen.getByRole("dialog").querySelector<HTMLElement>(`[data-component="${dc}_rows_${slot}"]`)!;
    expect(row).toHaveAttribute("data-slot", slot);
    expect(within(row).getByText(label, { exact: true })).toBeInTheDocument();
    expect(row.querySelector('[data-slot="before"]')).toHaveTextContent(beforeText);
    expect(row.querySelector('[data-slot="after"]')).toHaveTextContent(afterText);
    expect(row).toHaveTextContent(`${beforeText} → ${afterText}`);
    return row;
}

describe("ClientEndDateChangeModal", () => {
    it("asks whether to move the start for a slide", () => {
        const { onConfirm, onDismiss } = show(slide);

        const dialog = screen.getByRole("dialog", { name: "서비스 기간 변경" });
        expect(dialog).toHaveAttribute("data-source-component", "MobileTwoButtonModal");
        expect(dialog).toHaveAccessibleDescription("20일 제공일을 유지한 채 시작일도 변경할까요?");
        expectChange("start-date", "시작일", "2026.04.03", "2026.04.01");
        expectChange("end-date", "종료일", "2026.04.30", "2026.04.28");
        expect(rows()).toHaveLength(2);

        const buttons = within(dialog).getAllByRole("button");
        expect(buttons.map((button) => button.textContent)).toEqual(["취소", "수정"]);
        fireEvent.click(buttons[1]);
        fireEvent.click(buttons[0]);
        expect(onConfirm).toHaveBeenCalledTimes(1);
        expect(onDismiss).toHaveBeenCalledTimes(1);
    });

    it("uses 없음 when a date is missing", () => {
        show({ ...slide, period: { ...slide.period, before: { ...before, startDate: null } } });

        expectChange("start-date", "시작일", "없음", "2026.04.01");
    });

    it("lists removed sessions for a trim", () => {
        show(trim);

        expect(screen.getByRole("dialog", { name: "수정 내용 확인" })).toHaveAccessibleDescription("");
        expectChange("period", "서비스 기간", "2026.04.03 ~ 2026.04.30", "2026.04.03 ~ 2026.04.28");
        expectChange("session-count", "회차 수", "20회", "18회");
        const [, , nineteenth, twentieth] = rows();
        expect(nineteenth).toHaveAttribute("data-slot", "removed-session-19");
        expect(nineteenth).toHaveTextContent("19회차 04.29(수) 삭제");
        expect(twentieth).toHaveAttribute("data-slot", "removed-session-20");
        expect(twentieth).toHaveTextContent("20회차 04.30(목) 삭제");
        expect(screen.getByRole("button", { name: "수정 확정" })).toBeEnabled();
    });

    it("lists a sibling record's removed sessions", () => {
        show({ ...trim, preview: {
            ...basePreview,
            household: {
                client: period,
                schedules: [],
                records: [
                    record("edited", "첫째", true, [19, 20]),
                    record("second", " 둘째 ", false, [20, 19]),
                    record("third", null, false, [15, 19, 20]),
                    record("fourth", "넷째", false, []),
                ],
            },
        } });

        expectChange("sibling-second-session-count", "둘째 기록지 · 회차 수", "20회", "18회");
        expect(screen.getByText("둘째 기록지 · 19–20회차 삭제")).toHaveAttribute("data-slot", "sibling-second-removed");
        expectChange("sibling-third-session-count", "다른 아기 기록지 · 회차 수", "20회", "18회");
        expect(screen.getByText("다른 아기 기록지 · 15회차, 19–20회차 삭제")).toHaveAttribute("data-slot", "sibling-third-removed");
        expect(screen.queryByText(/첫째 기록지|넷째 기록지/)).not.toBeInTheDocument();
    });

    it("labels changed sessions by the preview's case IDs", () => {
        const cases = [
            { caseId: "other", rank: 2, babyName: "이애기" },
            { caseId: "edited", rank: 1, babyName: "이아기" },
        ].map((item) => ({
            ...item, babyId: `baby-${item.rank}`, babyCount: 2, legacyName: null, retired: false,
            status: "IN_PROGRESS", assignees: [], totalSessions: 20, submittedSessions: 0,
        }));
        show({ ...trim, preview: { ...trim.preview!, household: {
            client: period, schedules: [], records: [record("edited", null, true, [19, 20]), record("other", null, false, [19, 20])],
        } } }, false, cases);

        expect(screen.getByText("첫째(이아기) 기록지 · 19회차 04.29(수) 삭제")).toBeInTheDocument();
        expect(screen.getByText("둘째(이애기) 기록지 · 19–20회차 삭제")).toBeInTheDocument();
    });

    it("lists changed service days and amounts after the session count", () => {
        show({ ...trim, sessionCut: {
            duration: { before: 20, after: 18 },
            fullPrice: { before: "1000000", after: "900000" },
            grant: { before: "0", after: "0" },
            actualPrice: { before: "1000000", after: "900000" },
        } });

        expectChange("service-days", "서비스 일수", "20일", "18일");
        expectChange("full-price", "총 서비스 금액", "1,000,000원", "900,000원");
        expectChange("actual-price", "본인부담금", "1,000,000원", "900,000원");
        expect(screen.queryByText("정부지원금")).not.toBeInTheDocument();
        expect(rows().map((row) => row.getAttribute("data-slot"))).toEqual([
            "period", "session-count", "service-days", "full-price", "actual-price", "removed-session-19", "removed-session-20",
        ]);
    });

    it("does not add service days or price rows to a legacy trim answer", () => {
        show(trim);

        expect(screen.queryByText(/서비스 일수|총 서비스 금액|정부지원금|본인부담금/)).not.toBeInTheDocument();
    });

    it("uses a dash for either missing side of a changed amount", () => {
        show({ ...trim, sessionCut: {
            duration: { before: 20, after: 18 },
            fullPrice: { before: "1000000", after: null },
            grant: { before: null, after: "100000" },
            actualPrice: { before: null, after: null },
        } });

        expectChange("full-price", "총 서비스 금액", "1,000,000원", "-");
        expectChange("grant", "정부지원금", "-", "100,000원");
        expect(screen.queryByText("본인부담금")).not.toBeInTheDocument();
    });

    it("shows only the period when a trim removes nothing", () => {
        show({ ...trim, preview: basePreview });

        expectChange("period", "서비스 기간", "2026.04.03 ~ 2026.04.30", "2026.04.03 ~ 2026.04.28");
        expect(rows()).toHaveLength(1);
        expect(screen.queryByText(/회차 수|삭제/)).not.toBeInTheDocument();
    });

    it("shows only the period for an extend", () => {
        const extension = { ...after, endDate: "2026-05-04" };
        show({ ...trim, kind: "EXTEND", period: { before, after: extension }, preview: {
            ...basePreview, after: { ...extension, sessions: [] },
        } });

        expectChange("period", "서비스 기간", "2026.04.03 ~ 2026.04.30", "2026.04.03 ~ 2026.05.04");
        expect(rows()).toHaveLength(1);
        expect(screen.queryByText(/회차 수|삭제/)).not.toBeInTheDocument();
    });

    it("lays out a change row so that the label is not squeezed", () => {
        const expectWrappedChange = (slot: string, label: string, beforeText: string, afterText: string) => {
            const row = expectChange(slot, label, beforeText, afterText);
            expect(within(row).getByText(label, { exact: true })).toHaveClass("shrink-0");
            expect(row.querySelector('[data-slot="before"]')).toHaveClass("whitespace-nowrap");
            expect(row.querySelector('[data-slot="after"]')).toHaveClass("whitespace-nowrap");
        };

        const extension = { ...after, endDate: "2026-05-04" };
        const { unmount } = show({ ...trim, kind: "EXTEND", period: { before, after: extension }, preview: {
            ...basePreview, after: { ...extension, sessions: [] },
        } });
        expectWrappedChange("period", "서비스 기간", "2026.04.03 ~ 2026.04.30", "2026.04.03 ~ 2026.05.04");
        unmount();

        show(slide);
        expectWrappedChange("start-date", "시작일", "2026.04.03", "2026.04.01");
        expectWrappedChange("end-date", "종료일", "2026.04.30", "2026.04.28");
    });

    it("renders nothing without a pending answer", () => {
        show(null);

        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it.each(["REFUSED", "NONE"] as const)("renders nothing for %s", (kind) => {
        show({ ...trim, kind, decisionKey: null, sessionCount: null, preview: null,
            refusal: kind === "REFUSED" ? { code: "SUBMITTED_SESSION", title: "변경 불가", detail: "제출된 회차가 있어요." } : null });

        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it.each(["Escape", "overlay"])("dismisses via %s when not loading", async (action) => {
        const { onDismiss, onConfirm } = show(trim);
        const user = userEvent.setup();

        if (action === "Escape") {
            await user.keyboard("{Escape}");
        } else {
            const overlay = document.querySelector<HTMLElement>(`[data-component="${dc}_overlay"]`);
            if (!overlay) throw new Error("Expected the modal overlay");
            await user.click(overlay);
        }

        expect(onDismiss).toHaveBeenCalledTimes(1);
        expect(onConfirm).not.toHaveBeenCalled();
    });

    it("disables the buttons while loading", () => {
        const { onDismiss } = show(trim, true);

        expect(screen.getByRole("button", { name: "취소" })).toBeDisabled();
        const confirm = screen.getByRole("button", { name: "처리 중" });
        expect(confirm).toHaveAttribute("data-component", `${dc}_confirm-button`);
        expect(confirm).toBeDisabled();
        expect(confirm).toHaveAttribute("aria-busy", "true");
        fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
        expect(onDismiss).not.toHaveBeenCalled();
    });

    it("uses the secondary text colour on the left button", () => {
        show(trim);

        const cancel = screen.getByRole("button", { name: "취소" });
        expect(cancel.nextElementSibling).toBe(screen.getByRole("button", { name: "수정 확정" }));
        expect(cancel).toHaveClass("text-v3-text-secondary");
    });

    it("uses the default confirm style", () => {
        show(trim);

        const confirm = screen.getByRole("button", { name: "수정 확정" });
        expect(confirm).toHaveAttribute("data-component", `${dc}_confirm-button`);
        expect(confirm).toHaveClass("bg-primary");
        expect(confirm).not.toHaveClass("bg-destructive");
    });
});
