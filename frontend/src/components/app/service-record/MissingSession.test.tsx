import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { adminServiceRecordEditApi } from "@/features/service-records/api/admin-service-record-edit.api";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import { KR_BUILTIN_CALENDAR } from "@/lib/date/business-days";
import { subscribeServiceRecordCaseChanges } from "@/features/service-records/case-events";

import { ServiceRecordAdminWizard, type AdminServiceRecordEditorOverview } from "./ServiceRecordAdminWizard";

jest.mock("@/hooks/useBusinessDayCalendar");
jest.mock("@/features/service-records/case-events", () => ({
    subscribeServiceRecordCaseChanges: jest.fn(() => () => undefined),
}));

const CLIENT = "42";
const CASE = "eae25b1f-5f44-4aa2-95d8-827847ee95df";
const API = `/api/admin/service-records/client/${CLIENT}/cases/${CASE}/missing-session`;
const EDITOR = `/api/admin/service-records/client/${CLIENT}/editor?caseId=${CASE}`;
const INSERTED_DATE = "2026-12-15";
const originalDates = [7, 8, 9, 10, 11, 14, 16, 17, 18, 21, 22, 23].map((day) => `2026-12-${String(day).padStart(2, "0")}`);
const sessions = originalDates.map((serviceDate, index) => ({
    serviceDate, sessionIndex: index + 1, locked: true,
    submittedAt: "2026-12-24T00:02:00Z", clientSignedAt: "2026-12-23T09:00:00Z",
    answers: {}, updatedAt: "2026-12-24T00:02:00Z", etcService: null, notes: null, paymentConfirmed: true, hasMomApproval: true,
}));
const draftState = { sourceChanged: false, sourceCaseVersion: 5, sourceFingerprint: "original-source", draft: null };
const overview: AdminServiceRecordEditorOverview = {
    record: {
        id: CASE, status: "IN_PROGRESS", startDate: originalDates[0], endDate: "2027-01-25",
        totalSessions: 40, completedAt: null, finalizationDueAt: null, finalizedAt: null,
        documentsCompletedAt: null, lastError: null, sessions, signatureDocs: [],
        header: {
            momName: "QA-산모", momBirth: "1990-01-01", babyName: "QA-아기", babyBirth: "2026-12-01",
            deliveryType: "자연분만", babyWeight: "3.2", createdAt: "2026-12-07T00:00:00Z", updatedAt: "2026-12-07T00:00:00Z",
        },
    },
    assignments: [],
    adminEditConfirmedAtBySession: [{ sessionIndex: 7, confirmedAt: "2026-12-23T10:00:00Z" }],
};
const eligibility = {
    caseId: CASE, expectedVersion: 5, eligibleDates: [INSERTED_DATE], totalSessions: 40,
    sessions: sessions.map(({ serviceDate, sessionIndex, locked }) => ({ serviceDate, sessionIndex, locked })), history: [],
};
const preview = {
    caseId: CASE, serviceDate: INSERTED_DATE, sessionIndex: 7, fingerprint: "fixture-preview",
    moves: eligibility.sessions.slice(6).map(({ serviceDate, sessionIndex }) => ({ serviceDate, from: sessionIndex, to: sessionIndex + 1 })),
};
const refreshed: AdminServiceRecordEditorOverview = {
    ...overview,
    record: {
        ...overview.record!,
        sessions: [
            ...sessions.slice(0, 6),
            { ...sessions[6], serviceDate: INSERTED_DATE, locked: false, submittedAt: null, clientSignedAt: null, paymentConfirmed: false, hasMomApproval: false },
            ...sessions.slice(6).map((day) => ({ ...day, sessionIndex: day.sessionIndex + 1 })),
        ],
    },
    adminEditConfirmedAtBySession: [{ sessionIndex: 8, confirmedAt: "2026-12-23T10:00:00Z" }],
};

function response(body: unknown, status = 200) {
    return { ok: status >= 200 && status < 300, status, json: async () => body };
}

const originalFetch = global.fetch;
let fetchMock: jest.Mock;
beforeEach(() => {
    jest.mocked(useBusinessDayCalendar).mockReturnValue({
        calendar: KR_BUILTIN_CALENDAR, ready: true, error: null, retry: jest.fn(),
        refreshForSave: jest.fn(), version: KR_BUILTIN_CALENDAR.version,
    });
    fetchMock = jest.fn();
    global.fetch = fetchMock;
    jest.spyOn(adminServiceRecordEditApi, "getDraft").mockResolvedValue(draftState);
});
afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
});

function openWizard(initial = overview, initialDraftState = draftState) {
    return render(<ServiceRecordAdminWizard clientId={CLIENT} selectedCaseId={CASE}
        overview={initial} initialDraftState={initialDraftState} />);
}

function openInsertion() {
    fireEvent.click(screen.getByRole("button", { name: "누락 회차 삽입" }));
    return screen.getByRole("dialog", { name: "누락 회차 삽입" });
}

async function chooseDate() {
    const date = await screen.findByRole("button", { name: /^12\/15.*삽입 가능/ });
    fireEvent.click(date);
    return date;
}

async function review() {
    await chooseDate();
    fireEvent.click(screen.getByRole("button", { name: "변경 내용 확인" }));
    return screen.findByRole("dialog", { name: "누락된 회차를 삽입할까요?" });
}

it("inserts December 15 after a six-move preview, refetches the selected case and keeps the prior badge with its moved record", async () => {
    let finishConfirm: (value: unknown) => void = () => undefined;
    fetchMock
        .mockResolvedValueOnce(response(eligibility))
        .mockResolvedValueOnce(response(preview))
        .mockResolvedValueOnce(response(preview))
        .mockImplementationOnce(() => new Promise((resolve) => { finishConfirm = resolve; }))
        .mockResolvedValueOnce(response(refreshed));
    const { container } = openWizard();
    const cards = () => Array.from(container.querySelectorAll('[data-slot="day"]'));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(cards()[6]).toHaveTextContent("수정 완료");
    const actions = container.querySelector<HTMLElement>('[data-slot="edit-actions"]')!;
    expect(Array.from(actions.children).map((button) => button.textContent)).toEqual([
        "기본정보 수정", "누락 회차 삽입", "수정 이력 보기",
    ]);
    const trigger = within(actions).getByRole("button", { name: "누락 회차 삽입" });
    expect(trigger).toBeEnabled();
    const bar = actions.closest('[data-source-component="StickyActionBar"]')!;
    const barComponent = bar.getAttribute("data-component");
    expect(actions.parentElement?.parentElement).toHaveAttribute("data-component", `${barComponent}_leading`);
    expect(actions.parentElement).toHaveAttribute("data-component", `${barComponent}_leading_overview-actions`);
    expect(actions).toHaveAttribute("data-component", `${barComponent}_leading_overview-actions_edit-actions`);
    expect(trigger).toHaveAttribute("data-component", `${barComponent}_leading_overview-actions_edit-actions_insert`);

    const picker = openInsertion();
    expect(within(picker).getByRole("button", { name: "변경 내용 확인" })).toBeDisabled();
    expect(await within(picker).findByRole("button", { name: /^12\/16.*#7 제출완료/ })).toBeDisabled();
    expect(within(picker).getByRole("button", { name: /^12\/19.*선택 불가/ })).toBeDisabled();
    let confirmation = await review();
    const rows = within(confirmation).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(7);
    expect(rows[0]).toHaveTextContent("미제출");
    expect(rows[0]).toHaveTextContent("7회차");
    for (const [index, row] of rows.slice(1).entries()) {
        expect(within(row).getByRole("cell", { name: `${7 + index}회차` })).toBeInTheDocument();
        expect(within(row).getByRole("cell", { name: `${8 + index}회차` })).toBeInTheDocument();
    }
    expect(confirmation).toHaveTextContent("계약 회차는 총 40회로 동일합니다.");
    fireEvent.click(within(confirmation).getByRole("button", { name: "이전" }));
    expect(within(picker).getByRole("button", { name: /^12\/15.*삽입 가능/ })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(picker).getByRole("button", { name: "변경 내용 확인" }));
    confirmation = await screen.findByRole("dialog", { name: "누락된 회차를 삽입할까요?" });

    const insert = within(confirmation).getByRole("button", { name: "삽입하기" });
    fireEvent.click(insert);
    fireEvent.click(insert);
    expect(insert).toBeDisabled();
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([API, API, API, API]);
    expect(fetchMock.mock.calls.slice(1).map(([, init]) => JSON.parse(init.body))).toEqual([
        { serviceDate: INSERTED_DATE, expectedVersion: 5, confirm: false },
        { serviceDate: INSERTED_DATE, expectedVersion: 5, confirm: false },
        { serviceDate: INSERTED_DATE, expectedVersion: 5, confirm: true, fingerprint: preview.fingerprint },
    ]);

    jest.mocked(adminServiceRecordEditApi.getDraft).mockResolvedValue({
        ...draftState, sourceCaseVersion: 6, sourceFingerprint: "inserted-source",
    });
    await act(async () => finishConfirm(response(preview)));
    expect(await screen.findByText(/7회차를 삽입했어요/)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenLastCalledWith(EDITOR, expect.objectContaining({ cache: "no-store" }));
    expect(cards()).toHaveLength(40);
    expect(cards()[6]).toHaveTextContent("2026.12.15");
    expect(cards()[6]).toHaveTextContent("미제출");
    expect(cards()[6]).not.toHaveTextContent("수정 완료");
    expect(cards()[7]).toHaveTextContent("2026.12.16");
    expect(cards()[7]).toHaveTextContent("수정 완료");
    expect(cards()[13]).toHaveTextContent("편집 가능");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("cancels without a POST and isolates an abandoned read from the next opening", async () => {
    let answerOld: (value: unknown) => void = () => undefined;
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => { answerOld = resolve; }))
        .mockResolvedValueOnce(response({ ...eligibility, eligibleDates: [] }));
    openWizard();
    const first = openInsertion();
    fireEvent.click(within(first).getByRole("button", { name: "취소" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
    await waitFor(() => expect(screen.getByRole("button", { name: "누락 회차 삽입" })).toHaveFocus());
    openInsertion();
    await act(async () => answerOld(response(eligibility)));
    expect(await screen.findByText("삽입할 수 있는 누락 회차가 없어요.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "변경 내용 확인" })).toBeDisabled();
    expect(fetchMock.mock.calls.map(([, init]) => init.method)).toEqual(["GET", "GET"]);
});

it.each(["preview", "confirmation"])("requires reload on a stale %s and never retries the request", async (step) => {
    fetchMock.mockResolvedValueOnce(response(eligibility));
    if (step === "confirmation") fetchMock.mockResolvedValueOnce(response(preview));
    fetchMock.mockResolvedValueOnce(response({ code: "REQUEST_CONFLICT" }, 409));
    openWizard();
    openInsertion();
    if (step === "confirmation") {
        const confirmation = await review();
        fireEvent.click(within(confirmation).getByRole("button", { name: "삽입하기" }));
    } else {
        await chooseDate();
        fireEvent.click(screen.getByRole("button", { name: "변경 내용 확인" }));
    }

    const reload = await screen.findByRole("button", { name: "최신 기록 불러오기" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "누락 회차 삽입" })).toBeDisabled();
    await waitFor(() => expect(reload).toHaveFocus());
    expect(fetchMock).toHaveBeenCalledTimes(step === "confirmation" ? 3 : 2);
}, 15_000);

it("refuses a different-case preview and does not reuse the response fingerprint", async () => {
    fetchMock.mockResolvedValueOnce(response(eligibility)).mockResolvedValueOnce(response({ ...preview, caseId: "other-case" }));
    openWizard();
    openInsertion();
    await chooseDate();
    fireEvent.click(screen.getByRole("button", { name: "변경 내용 확인" }));

    expect(await screen.findByText("변경 내용을 확인하지 못했어요. 다시 시도해 주세요.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "삽입하기" })).not.toBeInTheDocument();
});

it("rejects an eligibility version newer than the editor and never sends a preview", async () => {
    fetchMock.mockResolvedValueOnce(response({ ...eligibility, expectedVersion: 6 }));
    openWizard();
    openInsertion();

    expect(await screen.findByRole("button", { name: "최신 기록 불러오기" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "변경 내용 확인" })).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("does not offer insertion for closed records and leaves history available", () => {
    openWizard({ ...overview, record: { ...overview.record!, status: "COMPLETED" } });
    expect(screen.queryByRole("button", { name: "누락 회차 삽입" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "수정 이력 보기" })).toBeEnabled();
    expect(fetchMock).not.toHaveBeenCalled();
});

it.each([
    ["awaiting migration review", { status: "MIGRATION_REVIEW_REQUIRED" }],
    ["completed without finalization", { completedAt: "2026-12-24T00:00:00Z" }],
] as const)("disables insertion for a case %s and leaves history available", (_, recordPatch) => {
    openWizard({ ...overview, record: { ...overview.record!, ...recordPatch } });
    const trigger = screen.getByRole("button", { name: "누락 회차 삽입" });
    expect(trigger).toBeDisabled();
    fireEvent.click(trigger);
    expect(screen.queryByRole("dialog", { name: "누락 회차 삽입" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "수정 이력 보기" })).toBeEnabled();
    expect(fetchMock).not.toHaveBeenCalled();
});

it("closes the dialog when the selected case changes concurrently", async () => {
    fetchMock.mockResolvedValueOnce(response(eligibility));
    openWizard();
    openInsertion();
    await chooseDate();
    const listener = jest.mocked(subscribeServiceRecordCaseChanges).mock.lastCall![0];
    act(() => listener({ caseId: CASE, caseVersion: 6 }));

    expect(await screen.findByRole("dialog", { name: "새로운 수정 사항이 있어서 새로고침이 필요해요" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "변경 내용 확인" })).not.toBeInTheDocument();
});

it("disables insertion when the editor source is read-only", () => {
    openWizard(overview, { ...draftState, sourceFingerprint: "" });
    expect(screen.getByRole("button", { name: "누락 회차 삽입" })).toBeDisabled();
    expect(fetchMock).not.toHaveBeenCalled();
});


it("hides insertion while local edits are pending", async () => {
    openWizard();
    fireEvent.click(screen.getByRole("button", { name: "기본정보 수정" }));
    fireEvent.change(screen.getByDisplayValue("QA-산모"), { target: { value: "이예지" } });
    fireEvent.click(screen.getByRole("button", { name: "수정 확인" }));

    expect(await screen.findByRole("button", { name: "수정 확정" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "누락 회차 삽입" })).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
});
