import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SERVICE_RECORD_CASE_ID_HEADER, type ServiceRecordLinkCaseSummary } from "@babyjamjam/shared/types/service-record";
import { DEFAULT_DAILY_ANSWERS, type ServiceRecordContext } from "@babyjamjam/service-record-ui";

import { ServiceRecordTokenFlow } from "@/components/app/service-record/ServiceRecordTokenFlow";
import type { MobileServiceRecordWizardProps } from "@/components/app/service-record/ServiceRecordWizard";
import type { TokenSession } from "@/components/app/service-record/token-session-write";

jest.mock("@/hooks/useTokenBusinessDayCalendar", () => ({
    useTokenBusinessDayCalendar: () => ({ calendar: {}, ready: true, error: null, retry: jest.fn() }),
}));

jest.mock("@/components/app/service-record/ServiceRecordWizard", () => ({
    MobileServiceRecordWizard: (props: MobileServiceRecordWizardProps) => (
        <>
            <span data-testid="view">{props.screen}</span>
            <span data-testid="label">{props.bundle?.label}</span>
            <span data-testid="day">{props.day}</span>
            <span data-testid="signature">{props.clientSignature}</span>
            <span data-testid="phone-notice">{props.phoneNotice}</span>
            {props.bundle?.picker}
            {props.bundle?.draftWarning}
            <input aria-label="초안" value={String(props.draft.notes ?? "")}
                onChange={(event) => props.onFieldChange("notes", event.target.value)} />
            <button onClick={() => props.onOpenDay(props.nextOpenDay())}>회차 열기</button>
            <button onClick={() => props.onOpenDay(1)}>1회차 열기</button>
            <button onClick={() => props.onFieldChange("_date", "2026-07-21")}>날짜 입력</button>
            <button onClick={() => props.onSignatureChange("data:image/png;base64,dGVzdA==")}>서명 입력</button>
            <button onClick={props.onOpenSubmitModal}>제출 열기</button>
            {props.slots?.submitModal}
            {props.slots?.errorNotification}
        </>
    ),
}));

const token = "efl_bundle__" + "x".repeat(35);
const scope = "fixture-scope";
const firstId = "10000000-0000-4000-8000-000000000000";
const secondId = "20000000-0000-4000-8000-000000000000";
const firstCase: ServiceRecordLinkCaseSummary = {
    caseId: firstId, assignmentVersion: 1, rank: 2, displayName: "동명이름", status: "writable",
    progress: { submittedSessions: 0, totalSessions: 5 },
    sameDateContinuations: [{ serviceDate: "2026-07-21", next: { kind: "session", sessionIndex: 1 } }],
};
const secondCase: ServiceRecordLinkCaseSummary = {
    ...firstCase, caseId: secondId, rank: 3, displayName: "",
};
const detail: ServiceRecordContext = { header: {}, totalSessions: 5, sessions: [], startDate: "2026-07-20" };
const ok = (data: unknown, status = 200) => ({ ok: status < 400, status, json: async () => data }) as Response;

function serve({
    cases = () => [firstCase, secondCase],
    context = () => ok(detail),
    submit = () => Promise.resolve(ok({}, 500)),
}: {
    cases?: () => ServiceRecordLinkCaseSummary[];
    context?: (id: string, signal: AbortSignal | null | undefined) => Promise<Response> | Response;
    submit?: (id: string) => Promise<Response>;
} = {}) {
    const requests: Array<{ path: string; caseId: string }> = [];
    const mock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async (input, init) => {
        const path = String(input).split(token)[1];
        const caseId = (init?.headers as Record<string, string> | undefined)?.[SERVICE_RECORD_CASE_ID_HEADER] ?? "";
        requests.push({ path, caseId });
        if (path === "/link") return ok({ valid: true });
        if (path === "/cases") return ok({ draftScopeId: scope, cases: cases() });
        if (path === "/context") return context(caseId, init?.signal);
        if (path === "/sessions/1/submit") return submit(caseId);
        return ok({}, 404);
    });
    global.fetch = mock;
    render(<ServiceRecordTokenFlow rawToken={token} token={token} />);
    return { requests, mock };
}

beforeEach(() => {
    window.history.replaceState(null, "", `/service-record/${token}`);
    sessionStorage.clear();
    localStorage.clear();
});

it("loads the minimal list, renders raw names with actual ordinals, and aborts a stale case response", async () => {
    let staleSignal: AbortSignal | undefined;
    let release!: (response: Response) => void;
    let hold = true;
    const pending = new Promise<Response>((resolve) => { release = resolve; });
    const { requests } = serve({
        context: (id, signal) => {
            if (id === secondId && hold) {
                staleSignal = signal ?? undefined;
                return pending;
            }
            return ok(detail);
        },
    });
    const user = userEvent.setup();
    const first = await screen.findByRole("tab", { name: /둘째\(동명이름\)/ });
    const second = screen.getByRole("tab", { name: /셋째 아기/ });
    expect(first).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(screen.getByTestId("view")).toHaveTextContent("overview"));
    expect(requests.slice(0, 3)).toEqual([
        { path: "/link", caseId: "" }, { path: "/cases", caseId: "" }, { path: "/context", caseId: firstId },
    ]);
    await user.click(second);
    expect(staleSignal?.aborted).toBe(false);
    await user.click(first);
    await waitFor(() => expect(screen.getByTestId("view")).toHaveTextContent("overview"));
    expect(staleSignal?.aborted).toBe(true);
    hold = false;
    await act(async () => { release(ok({ ...detail, header: null })); });
    expect(screen.getByTestId("view")).toHaveTextContent("overview");
    expect(first).toHaveAttribute("aria-selected", "true");
});

it("keeps drafts separate and drops signatures when switching, then removes drafts after membership changes", async () => {
    let allowed = [firstCase, secondCase];
    const { requests } = serve({ cases: () => allowed });
    const user = userEvent.setup();
    const second = await screen.findByRole("tab", { name: /셋째 아기/ });
    await waitFor(() => expect(screen.getByTestId("view")).toHaveTextContent("overview"));
    await user.click(screen.getByRole("button", { name: "회차 열기" }));
    await user.type(screen.getByLabelText("초안"), "둘째초안");
    await user.click(screen.getByRole("button", { name: "서명 입력" }));
    await user.click(second);
    const warning = screen.getByRole("dialog", { name: "작성 화면을 이동할까요?" });
    await user.click(within(warning).getByRole("button", { name: "이동하기" }));
    await waitFor(() => expect(screen.getByTestId("view")).toHaveTextContent("overview"));
    await user.click(screen.getByRole("button", { name: "회차 열기" }));
    expect(screen.getByLabelText("초안")).toHaveValue("");
    expect(screen.getByTestId("signature")).toBeEmptyDOMElement();
    expect(JSON.stringify(sessionStorage)).not.toMatch(/data:image|efl_bundle__/);
    expect(JSON.stringify(sessionStorage)).toContain("둘째초안");
    allowed = [secondCase];
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(screen.queryByRole("tab")).not.toBeInTheDocument());
    expect(JSON.stringify(sessionStorage)).not.toContain("둘째초안");
    expect(requests.filter(({ path }) => path === "/context").at(-1)?.caseId).toBe(secondId);
});

it("reconciles a lost submit response before offering only the server-confirmed same-date session", async () => {
    let committed = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { requests } = serve({
        cases: () => [
            { ...firstCase, progress: { ...firstCase.progress, submittedSessions: Number(committed) } },
            { ...secondCase, progress: { submittedSessions: 1, totalSessions: 5 },
                sameDateContinuations: [{ serviceDate: "2026-07-21", next: { kind: "session", sessionIndex: 2 } }] },
        ],
        context: (id) => {
            if (id === secondId) return ok({ ...detail, sessions: [{ sessionIndex: 1, locked: true, serviceDate: "2026-07-20" }] });
            return ok(committed ? { ...detail, sessions: [{
                sessionIndex: 1, serviceDate: "2026-07-21", locked: true, clientSignature: "data:image/png;base64,dGVzdA==",
            }] } : detail);
        },
        submit: async () => {
            await gate;
            committed = true;
            throw new TypeError("Failed to fetch");
        },
    });
    const user = userEvent.setup();
    await waitFor(() => expect(screen.getByTestId("view")).toHaveTextContent("overview"));
    await user.click(screen.getByRole("button", { name: "회차 열기" }));
    await user.click(screen.getByRole("button", { name: "날짜 입력" }));
    await user.click(screen.getByRole("button", { name: "서명 입력" }));
    await user.click(screen.getByRole("button", { name: "제출 열기" }));
    const confirm = screen.getByRole("dialog", { name: "제출하시겠어요?" });
    const approval = within(confirm).getByRole("button", { name: "확인" });
    fireEvent.click(approval);
    fireEvent.click(approval);
    expect(screen.getAllByRole("tab", { hidden: true }).every((element) => element.hasAttribute("disabled"))).toBe(true);
    expect(screen.queryByText("둘째(동명이름) 1회차 제출 완료")).not.toBeInTheDocument();
    await act(async () => { release(); });
    const next = await screen.findByRole("dialog", { name: "둘째(동명이름) 1회차 제출 완료" });
    await user.click(within(next).getByRole("button", { name: "셋째 아기 2회차 작성하기" }));
    await waitFor(() => expect(screen.getByTestId("day")).toHaveTextContent("2"));
    expect(screen.getByTestId("signature")).toBeEmptyDOMElement();
    expect(requests.filter(({ path }) => path === "/sessions/1/submit")).toEqual([
        { path: "/sessions/1/submit", caseId: firstId },
    ]);
});

const localNotes = "이 탭에서 입력한 메모";
const savedRow = {
    id: "inserted-row", serviceRecordCaseId: firstId, sessionIndex: 1, serviceDate: "2026-07-21",
    rowVersion: "b".repeat(64), locked: true, clientSignature: "data:image/png;base64,dGVzdA==",
    momApproval: "approved", answers: DEFAULT_DAILY_ANSWERS, notes: "서버의 최신 메모",
};

async function loseInsertedRowSubmission(freshRow: TokenSession, freshMarker = "1") {
    let sent = false;
    const { requests } = serve({
        context: (id) => ok({
            ...detail,
            insertionMarker: sent && id === firstId ? freshMarker : "1",
            sessionWriteVersion: 1,
            sessions: id === secondId
                ? [{ ...savedRow, serviceRecordCaseId: secondId, notes: "셋째 아기의 메모" }]
                : [sent ? freshRow : {
                    id: savedRow.id, serviceRecordCaseId: firstId, sessionIndex: 1, serviceDate: savedRow.serviceDate,
                    rowVersion: "a".repeat(64), locked: false,
                }],
        }),
        submit: async () => {
            sent = true;
            throw new TypeError("Failed to fetch");
        },
    });
    const user = userEvent.setup();
    await waitFor(() => expect(screen.getByTestId("view")).toHaveTextContent("overview"));
    await user.click(screen.getByRole("button", { name: "1회차 열기" }));
    await user.type(screen.getByLabelText("초안"), localNotes);
    await user.click(screen.getByRole("button", { name: "서명 입력" }));
    await user.click(screen.getByRole("button", { name: "제출 열기" }));
    const confirm = screen.getByRole("dialog", { name: "제출하시겠어요?" });
    await user.click(within(confirm).getByRole("button", { name: "확인" }));
    const notice = await screen.findByRole("dialog", { name: "요청을 완료하지 못했습니다." });
    await user.click(within(notice).getByRole("button", { name: "확인" }));
    expect(screen.getByTestId("view")).toHaveTextContent("overview");
    expect(requests.slice(-2)).toEqual([
        { path: "/sessions/1/submit", caseId: firstId },
        { path: "/context", caseId: firstId },
    ]);
    return { user, requests };
}

it("offers explicit recovery against the latest signed version of the same row after a lost response", async () => {
    const { user, requests } = await loseInsertedRowSubmission(savedRow);
    await user.click(screen.getByRole("tab", { name: /셋째 아기/ }));
    await waitFor(() => expect(requests.at(-1)).toEqual({ path: "/context", caseId: secondId }));
    await user.click(screen.getByRole("button", { name: "1회차 열기" }));
    expect(screen.getByLabelText("초안")).toHaveValue("셋째 아기의 메모");
    expect(screen.queryByRole("dialog", { name: "이어서 작성할까요?" })).not.toBeInTheDocument();
    expect(screen.getByTestId("signature")).toBeEmptyDOMElement();

    await user.click(screen.getByRole("tab", { name: /둘째\(동명이름\)/ }));
    await waitFor(() => expect(screen.getByTestId("view")).toHaveTextContent("overview"));
    await user.click(screen.getByRole("button", { name: "1회차 열기" }));
    expect(screen.getByLabelText("초안")).toHaveValue(savedRow.notes);
    const reopenNotice = screen.getByRole("dialog", { name: "요청을 완료하지 못했습니다." });
    await user.click(within(reopenNotice).getByRole("button", { name: "확인" }));
    const recovery = screen.getByRole("dialog", { name: "이어서 작성할까요?" });
    await user.click(within(recovery).getByRole("button", { name: "이어서 작성" }));
    expect(screen.getByLabelText("초안")).toHaveValue(localNotes);
    expect(screen.getByTestId("signature")).toBeEmptyDOMElement();
    expect(JSON.stringify(sessionStorage) + JSON.stringify(localStorage)).not.toMatch(/data:image|efl_bundle__/);

    const notice = screen.getByRole("dialog", { name: "요청을 완료하지 못했습니다." });
    await user.click(within(notice).getByRole("button", { name: "확인" }));
    await user.click(screen.getByRole("button", { name: "제출 열기" }));
    const review = screen.getByRole("dialog", { name: "최신 기록을 확인할까요?" });
    await user.click(within(review).getByRole("button", { name: "최신 값 확인" }));
    expect(screen.getByLabelText("초안")).toHaveValue(savedRow.notes);
    expect(requests.filter(({ path }) => path === "/sessions/1/submit")).toEqual([
        { path: "/sessions/1/submit", caseId: firstId },
    ]);
});

it.each([
    { reason: "a replacement row", row: { ...savedRow, id: "replacement-row" }, marker: "1" },
    { reason: "a row without a signature", row: { ...savedRow, clientSignature: null }, marker: "1" },
    { reason: "a changed insertion marker", row: savedRow, marker: "2" },
])("keeps an uncertain draft isolated from $reason", async ({ row, marker }) => {
    const { user, requests } = await loseInsertedRowSubmission(row, marker);
    await user.click(screen.getByRole("button", { name: "1회차 열기" }));
    expect(screen.getByLabelText("초안")).toHaveValue(row.notes);
    const notice = screen.queryByRole("dialog", { name: "요청을 완료하지 못했습니다." });
    if (notice) await user.click(within(notice).getByRole("button", { name: "확인" }));
    expect(screen.queryByRole("dialog", { name: "이어서 작성할까요?" })).not.toBeInTheDocument();
    expect(screen.getByTestId("signature")).toBeEmptyDOMElement();
    expect(JSON.stringify(sessionStorage)).toContain(localNotes);
    expect(JSON.stringify(sessionStorage) + JSON.stringify(localStorage)).not.toMatch(/data:image|efl_bundle__/);
    expect(requests.filter(({ path }) => path === "/sessions/1/submit")).toEqual([
        { path: "/sessions/1/submit", caseId: firstId },
    ]);
});

it("rejects an ambiguous case list before loading any detail", async () => {
    const { requests } = serve({ cases: () => [firstCase, { ...secondCase, caseId: firstId }] });
    await waitFor(() => expect(screen.getByTestId("view")).toHaveTextContent("load-failed"));
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    expect(requests.map(({ path }) => path)).toEqual(["/link", "/cases"]);
});

it("keeps a renumbered baby's stale draft isolated and submits the sibling with its own preconditions", async () => {
    const firstVersion = "a".repeat(64);
    const secondVersion = "b".repeat(64);
    const insertedVersion = "c".repeat(64);
    let firstInserted = false;
    let secondSubmitted = false;
    const { mock } = serve({
        context: (id) => {
            if (id === secondId) {
                return ok({
                    ...detail, insertionMarker: "2", sessionWriteVersion: 1, emptyRowVersions: { 1: secondVersion },
                    sessions: secondSubmitted ? [{
                        id: "second-row", serviceRecordCaseId: secondId, sessionIndex: 1, locked: true,
                        serviceDate: "2026-07-21", clientSignature: "data:image/png;base64,dGVzdA==",
                    }] : [],
                });
            }
            return ok({
                ...detail, insertionMarker: firstInserted ? "2" : "1", sessionWriteVersion: 1,
                emptyRowVersions: { 1: firstInserted ? insertedVersion : firstVersion },
                sessions: firstInserted ? [{
                    id: "shifted-first-row", serviceRecordCaseId: firstId, sessionIndex: 2, locked: true,
                    serviceDate: "2026-07-22",
                }] : [],
            });
        },
        submit: async (id) => {
            expect(id).toBe(secondId);
            secondSubmitted = true;
            return ok({}, 201);
        },
    });
    const user = userEvent.setup();
    const first = await screen.findByRole("tab", { name: /둘째\(동명이름\)/ });
    const second = screen.getByRole("tab", { name: /셋째 아기/ });
    await waitFor(() => expect(screen.getByTestId("view")).toHaveTextContent("overview"));
    await user.click(screen.getByRole("button", { name: "회차 열기" }));
    await user.type(screen.getByLabelText("초안"), "밀리기 전 초안");

    await user.click(second);
    await waitFor(() => expect(screen.getByTestId("view")).toHaveTextContent("overview"));
    await user.click(screen.getByRole("button", { name: "회차 열기" }));
    expect(screen.getByLabelText("초안")).toHaveValue("");
    await user.type(screen.getByLabelText("초안"), "셋째만의 내용");

    firstInserted = true;
    await user.click(first);
    await waitFor(() => expect(screen.getByTestId("view")).toHaveTextContent("overview"));
    await user.click(screen.getByRole("button", { name: "회차 열기" }));
    expect(screen.getByTestId("day")).toHaveTextContent("1");
    expect(screen.getByLabelText("초안")).toHaveValue("");
    expect(screen.getByTestId("signature")).toBeEmptyDOMElement();

    await user.click(second);
    await waitFor(() => expect(screen.getByTestId("view")).toHaveTextContent("overview"));
    await user.click(screen.getByRole("button", { name: "회차 열기" }));
    expect(screen.getByLabelText("초안")).toHaveValue("셋째만의 내용");
    await user.click(screen.getByRole("button", { name: "날짜 입력" }));
    await user.click(screen.getByRole("button", { name: "서명 입력" }));
    await user.click(screen.getByRole("button", { name: "제출 열기" }));
    const confirm = screen.getByRole("dialog", { name: "제출하시겠어요?" });
    await user.click(within(confirm).getByRole("button", { name: "확인" }));
    await waitFor(() => expect(screen.getByTestId("view")).toHaveTextContent("overview"));

    const writes = mock.mock.calls.filter(([url]) => String(url).endsWith("/sessions/1/submit"));
    expect(writes).toHaveLength(1);
    expect(writes[0]?.[1]?.headers).toMatchObject({
        [SERVICE_RECORD_CASE_ID_HEADER]: secondId,
        "x-service-record-insertion": "2",
        "x-service-record-row-version": secondVersion,
    });
    expect(JSON.parse(String(writes[0]?.[1]?.body))).toMatchObject({ notes: "셋째만의 내용" });
    expect(JSON.stringify(sessionStorage)).not.toMatch(/data:image|efl_bundle__/);
});

it("keeps a versioned bundle draft in memory when the tab's storage is full", async () => {
    const nativeSetItem = Storage.prototype.setItem;
    const write = jest.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
        if (this === sessionStorage) throw new DOMException("Storage is full", "QuotaExceededError");
        nativeSetItem.call(this, key, value);
    });
    try {
        serve({ context: () => ok({ ...detail, insertionMarker: "2", sessionWriteVersion: 1, emptyRowVersions: { 1: "a".repeat(64) } }) });
        const user = userEvent.setup();
        const first = await screen.findByRole("tab", { name: /둘째\(동명이름\)/ });
        const second = screen.getByRole("tab", { name: /셋째 아기/ });
        await waitFor(() => expect(screen.getByTestId("view")).toHaveTextContent("overview"));
        await user.click(screen.getByRole("button", { name: "회차 열기" }));
        await user.type(screen.getByLabelText("초안"), "브라우저 메모리에 남긴 초안");
        expect(screen.getByRole("alert")).toHaveTextContent("임시저장 공간을 사용할 수 없어요");
        await user.click(second);
        await waitFor(() => expect(screen.getByTestId("view")).toHaveTextContent("overview"));
        await user.click(screen.getByRole("button", { name: "회차 열기" }));
        expect(screen.getByLabelText("초안")).toHaveValue("");
        await user.click(first);
        await waitFor(() => expect(screen.getByTestId("view")).toHaveTextContent("overview"));
        await user.click(screen.getByRole("button", { name: "회차 열기" }));
        expect(screen.getByLabelText("초안")).toHaveValue("브라우저 메모리에 남긴 초안");
    } finally {
        write.mockRestore();
    }
});
