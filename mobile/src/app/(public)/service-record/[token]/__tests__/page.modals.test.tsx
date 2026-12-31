import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { MobileServiceRecordWizardProps } from "@/components/app/service-record/ServiceRecordWizard";
import { ReviewStep } from "@/components/app/service-record/screen/ReviewStep";
import { toast } from "@/hooks/use-toast";
import { captureServiceRecordResponseError } from "@/lib/observability/capture-service-record-error";
import ServiceRecordPage from "../page";

jest.mock("next/navigation", () => ({ useParams: () => ({ token: "test-token" }) }));
jest.mock("@/hooks/use-toast", () => ({ toast: jest.fn() }));
jest.mock("@/lib/observability/capture-service-record-error", () => ({
    ...jest.requireActual("@/lib/observability/capture-service-record-error"),
    captureServiceRecordError: jest.fn(),
    captureServiceRecordResponseError: jest.fn(),
}));
jest.mock("@/components/app/service-record/SignaturePad", () => ({ SignaturePad: () => null }));
jest.mock("@/hooks/useTokenBusinessDayCalendar", () => ({
    useTokenBusinessDayCalendar: () => ({ calendar: { isBusinessDay: () => true }, ready: true, error: null, retry: jest.fn() }),
}));
jest.mock("@/components/app/service-record/ServiceRecordWizard", () => ({
    MobileServiceRecordWizard: (props: MobileServiceRecordWizardProps) => <div>
        <span data-testid="screen">{props.screen}</span>
        <span data-testid="load-failed-after-write">{String(props.loadFailedAfterWrite)}</span>
        <span data-testid="page-index">{props.pageIdx}</span>
        <span data-testid="date-error">{props.serviceDateError}</span>
        <button onClick={() => props.onOpenDay(1, true)}>edit 1</button>
        <button onClick={() => props.onOpenDay(3, true)}>edit 3</button>
        <button onClick={() => props.onOpenDay(2)}>new 2</button>
        <button onClick={props.onNextPage}>next</button>
        <button onClick={props.onOpenDateSheet}>date</button>
        <button onClick={props.onDeleteSession}>delete</button>
        <button onClick={props.onOpenSubmitModal}>submit</button>
        {props.screen === "day" && props.editing && <ReviewStep {...props} />}
        {props.slots?.serviceDateSheet}{props.slots?.deleteModal}{props.slots?.submitModal}{props.slots?.errorNotification}
    </div>,
}));
const json = (data: unknown, status = 200) => ({ ok: status < 400, status, json: async () => data }) as Response;
const original = { sessionIndex: 1, serviceDate: "2026-11-02", locked: true, clientSignature: "saved" };
const mockFetch = jest.fn();
let sessions = [original];
let contextResponse: Response | undefined;
let submitResponse: Response;
let deleteResponse: Response;

beforeEach(() => {
    jest.clearAllMocks();
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/service-record/test-token");
    sessions = [original];
    contextResponse = undefined;
    submitResponse = json({});
    deleteResponse = json({ deleted: true, sessionIndex: 1 });
    mockFetch.mockImplementation(async (input: string, init?: RequestInit) => {
        if (input.endsWith("/link")) return json({ valid: true });
        if (input.endsWith("/context")) return contextResponse ?? json({ totalSessions: 3, startDate: "2026-11-02", endDate: "2026-11-17", header: {}, sessions });
        if (input.endsWith("/submit")) return submitResponse;
        if (init?.method === "DELETE") { if (deleteResponse.ok) sessions = []; return deleteResponse; }
        return json({}, 404);
    });
    global.fetch = mockFetch;
});

afterEach(() => {
    jest.useRealTimers();
});

async function openEdit() {
    render(<ServiceRecordPage />);
    await waitFor(() => expect(screen.getByTestId("screen")).toHaveTextContent("overview"));
    fireEvent.click(screen.getByText("edit 1"));
    expect(screen.getByTestId("screen")).toHaveTextContent("day");
}

it.each([
    ["submit", "제출하시겠어요?", "확인", "확인하면 1회차 기록이 수정 제출됩니다. 제출하시겠어요?"],
    ["delete", "1회차 기록을 삭제할까요?", "삭제", "기록과 고객 서명이 모두 삭제됩니다. 1회차 기록을 삭제할까요?"],
])("keeps one paragraph and equal-width actions in the public %s modal", async (trigger, title, approvalLabel, copy) => {
    await openEdit();
    fireEvent.click(screen.getByText(trigger));

    const dialog = screen.getByRole("dialog", { name: title });
    expect(dialog).toHaveAccessibleDescription(copy);
    expect(within(dialog).getByText(copy)).toHaveClass("text-balance");
    expect(within(dialog).getByRole("heading", { name: title })).toHaveClass("sr-only");
    const cancel = within(dialog).getByRole("button", { name: "취소" });
    const approve = within(dialog).getByRole("button", { name: approvalLabel });
    expect(within(dialog).getAllByRole("button")).toEqual([cancel, approve]);
    expect(cancel.parentElement).toHaveClass("grid-cols-2");
    for (const button of [cancel, approve]) {
        expect(button).toHaveClass("h-10", "text-sm", "min-w-0");
        expect(button).not.toHaveClass("flex-1");
        expect(button).not.toHaveClass("flex-[2_1_0]");
    }
});

it("shows the exact submit question for a new service record", async () => {
    render(<ServiceRecordPage />);
    await waitFor(() => expect(screen.getByTestId("screen")).toHaveTextContent("overview"));
    fireEvent.click(screen.getByText("new 2"));
    expect(screen.getByTestId("screen")).toHaveTextContent("day");
    fireEvent.click(screen.getByText("submit"));

    const dialog = screen.getByRole("dialog", { name: "제출하시겠어요?" });
    const copy = "확인하면 2회차 기록이 제출됩니다. 제출하시겠어요?";
    expect(dialog).toHaveAccessibleDescription(copy);
    expect(within(dialog).getByText(copy)).toHaveClass("text-balance");
});

it("keeps the date sheet's button sizes and close-button shape", async () => {
    await openEdit();
    fireEvent.click(screen.getByText("date"));

    const sheet = within(screen.getByRole("dialog"));
    const close = sheet.getByRole("button", { name: "닫기" });
    expect(close).toHaveClass("h-11", "w-11", "rounded-2xl", "after:content-none");
    for (const label of ["취소", "선택"]) {
        expect(sheet.getByRole("button", { name: label })).toHaveClass("h-[46px]");
    }
    for (const label of [/이전 달/, /다음 달/]) {
        expect(sheet.getByRole("button", { name: label })).toHaveClass("h-11", "rounded-xl");
    }
});

it("resubmits the newly picked date rather than the stored date", async () => {
    await openEdit();
    fireEvent.click(screen.getByText("date"));
    const sheet = screen.getByRole("dialog");
    fireEvent.click(within(sheet).getByRole("button", { name: "2026.11.05(목)" }));
    fireEvent.click(within(sheet).getByRole("button", { name: "선택" }));
    fireEvent.click(screen.getByText("submit"));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "확인" }));
    await waitFor(() => expect(mockFetch.mock.calls.some(([url]) => url.endsWith("/submit"))).toBe(true));
    const [, init] = mockFetch.mock.calls.find(([url]) => url.endsWith("/submit"))!;
    expect(JSON.parse(init.body).serviceDate).toBe("2026-11-05");
});

it("reopens with the unsaved date selected and clears the review change by returning to 현재", async () => {
    await openEdit();
    fireEvent.click(screen.getByRole("button", { name: "서비스 제공일 수정" }));
    fireEvent.click(screen.getByRole("button", { name: "2026.11.05(목)" }));
    fireEvent.click(screen.getByRole("button", { name: "선택" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    const reviewDate = screen.getByRole("group", { name: "서비스 제공일" });
    expect(reviewDate.querySelector("del")).toHaveTextContent("11.02");
    expect(reviewDate).toHaveTextContent("2026.11.05(목)");

    fireEvent.click(screen.getByRole("button", { name: "서비스 제공일 수정" }));
    expect(screen.getByRole("button", { name: "2026.11.05(목)" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "2026.11.02(월) 현재" }));
    fireEvent.click(screen.getByRole("button", { name: "선택" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(reviewDate.querySelector("del")).toBeNull();
    expect(reviewDate).toHaveTextContent("2026.11.02(월)");
    expect(mockFetch.mock.calls.some(([url]) => url.endsWith("/submit"))).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "서비스 제공일 수정" }));
    const current = screen.getByRole("button", { name: "2026.11.02(월) 현재" });
    expect(current).toHaveAttribute("aria-disabled", "true");
    expect(current).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "선택" })).toBeDisabled();
});

it("cancel leaves the record and DELETE untouched; confirm deletes then reloads and toasts", async () => {
    await openEdit();
    fireEvent.click(screen.getByText("delete"));
    expect(screen.getByText("기록과 고객 서명이 모두 삭제됩니다. 1회차 기록을 삭제할까요?")).toBeVisible();
    expect(screen.getByRole("heading", { name: "1회차 기록을 삭제할까요?" })).toHaveClass("sr-only");
    expect(screen.getByRole("button", { name: "삭제" })).toHaveAttribute("data-variant", "destructive");
    fireEvent.click(screen.getByRole("button", { name: "취소" }));
    expect(mockFetch.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
    fireEvent.click(screen.getByText("delete"));
    fireEvent.click(screen.getByRole("button", { name: "삭제" }));
    await waitFor(() => expect(screen.getByTestId("screen")).toHaveTextContent("overview"));
    expect(mockFetch).toHaveBeenCalledWith("/api/service-record/test-token/sessions/1", expect.objectContaining({ method: "DELETE" }));
    expect(toast).toHaveBeenCalledWith({ variant: "success", title: "1회차 기록을 삭제했어요" });
});

it.each([
    [1, " 이아기 ", "첫째(이아기)"],
    [2, "이애기", "둘째(이애기)"],
])("identifies child %i in the visible and accessible delete question", async (rank, babyName, label) => {
    contextResponse = json({
        babyId: `baby-${rank}`, babyRank: rank, babyCount: 2, header: { babyName },
        totalSessions: 3, startDate: "2026-11-02", endDate: "2026-11-17", sessions,
    });
    await openEdit();
    fireEvent.click(screen.getByText("delete"));

    const question = `${label} 1회차 기록을 삭제할까요?`;
    const description = `기록과 고객 서명이 모두 삭제됩니다. ${question}`;
    const dialog = screen.getByRole("dialog", { name: question });
    expect(dialog).toHaveAccessibleDescription(description);
    const body = within(dialog).getByText(description);
    expect(body).toBeVisible();
    expect(body).not.toHaveClass("sr-only");
});

it("shows an after-write load failure without a success toast when the delete reload exhausts its retries", async () => {
    await openEdit();
    contextResponse = json({}, 503);
    jest.useFakeTimers();

    fireEvent.click(screen.getByText("delete"));
    fireEvent.click(screen.getByRole("button", { name: "삭제" }));
    for (const wait of [0, 1000, 2000, 4000]) {
        await act(async () => { await jest.advanceTimersByTimeAsync(wait); });
    }

    expect(screen.getByTestId("screen")).toHaveTextContent(/^load-failed$/);
    expect(screen.getByTestId("load-failed-after-write")).toHaveTextContent(/^true$/);
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "1회차 기록을 삭제했어요" }));

    const calls = mockFetch.mock.calls;
    const isDelete = ([, init]: typeof calls[number]) => init?.method === "DELETE";
    expect(calls.filter(isDelete)).toHaveLength(1);
    const deleteIndex = calls.findIndex(isDelete);
    expect(calls.slice(deleteIndex + 1).filter(([url, init]) =>
        url.endsWith("/context") && (init?.method ?? "GET") === "GET",
    )).toHaveLength(4);
});

it("captures a failed DELETE as a delete-session response error", async () => {
    deleteResponse = json({}, 500);
    await openEdit();
    fireEvent.click(screen.getByText("delete"));
    fireEvent.click(screen.getByRole("button", { name: "삭제" }));
    await waitFor(() => expect(captureServiceRecordResponseError).toHaveBeenCalledWith(
        expect.objectContaining({ status: 500 }),
        expect.objectContaining({ operation: "delete-session", method: "DELETE" }),
    ));
});

it("shows that deletion is unconfirmed when DELETE gets no answer", async () => {
    const storageKey = "daily-service-record-draft:test-token";
    const storedDraft = JSON.stringify({ drafts: { 1: { pageIdx: 0, draft: { notes: "keep draft" } } } });
    window.sessionStorage.setItem(storageKey, storedDraft);
    await openEdit();
    mockFetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const requestsBeforeDelete = mockFetch.mock.calls.length;
    const historyBeforeDelete = window.location.search;
    fireEvent.click(screen.getByText("delete"));
    fireEvent.click(screen.getByRole("button", { name: "삭제" }));

    const notification = await screen.findByRole("dialog", { name: "요청을 완료하지 못했습니다." });
    expect(within(notification).getByText("삭제됐는지 확인하지 못했어요. 연결을 확인한 뒤 다시 시도해 주세요.")).toBeVisible();
    expect(document.querySelector('[data-component="mobile_service-record_wizard_delete-modal"]'))
        .not.toBeInTheDocument();
    expect(mockFetch.mock.calls.slice(requestsBeforeDelete)).toEqual([
        ["/api/service-record/test-token/sessions/1", expect.objectContaining({ method: "DELETE", headers: { "Content-Type": "application/json" } })],
    ]);
    expect(toast).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(storageKey)).toBe(storedDraft);
    expect(window.location.search).toBe(historyBeforeDelete);
    fireEvent.click(within(notification).getByRole("button", { name: "확인" }));
    fireEvent.click(screen.getByText("delete"));
    expect(screen.getByRole("button", { name: "삭제" })).toBeEnabled();
});

it("keeps the existing fallback for a DELETE answered 500 with an empty body", async () => {
    deleteResponse = { ...json({}, 500), json: async () => { throw new SyntaxError("Empty body"); } };
    await openEdit();
    fireEvent.click(screen.getByText("delete"));
    fireEvent.click(screen.getByRole("button", { name: "삭제" }));

    const notification = await screen.findByRole("dialog", { name: "요청을 완료하지 못했습니다." });
    expect(within(notification).getByText("기록을 삭제하지 못했어요.")).toBeVisible();
});

it.each([1, 3])("deleting day %s clears only that day's stored draft", async (deletedDay) => {
    const storageKey = "daily-service-record-draft:test-token";
    const storedDraft = JSON.stringify({ day: 3, draft: { notes: "typed but unsaved" } });
    window.sessionStorage.setItem(storageKey, storedDraft);
    sessions = [{ ...original, sessionIndex: deletedDay }];
    deleteResponse = json({ deleted: true, sessionIndex: deletedDay });
    render(<ServiceRecordPage />);
    await waitFor(() => expect(screen.getByTestId("screen")).toHaveTextContent("overview"));
    fireEvent.click(screen.getByText(`edit ${deletedDay}`));
    fireEvent.click(screen.getByText("delete"));
    fireEvent.click(screen.getByRole("button", { name: "삭제" }));
    await waitFor(() => expect(screen.getByTestId("screen")).toHaveTextContent("overview"));
    expect(mockFetch).toHaveBeenCalledWith(`/api/service-record/test-token/sessions/${deletedDay}`, expect.objectContaining({ method: "DELETE" }));
    expect(window.sessionStorage.getItem(storageKey)).toBe(deletedDay === 3 ? null : storedDraft);
});

it.each<[string | undefined, string]>([
    ["OUT_OF_RANGE", "고를 수 있는 기간이 아니에요."],
    ["NOT_SERVICE_DAY", "서비스를 하지 않는 날이에요."],
    ["NO_ROOM_FOR_GAP", "사이에 아직 안 쓴 회차가 있어요. 그 회차의 날짜를 남겨 주세요."],
    ["TAKEN", "다른 회차가 이미 고른 날이에요."],
    ["BEFORE_PREVIOUS", "앞 회차보다 이르게 바꿀 수 없어요. 앞 회차를 먼저 변경해 주세요."],
    ["AFTER_NEXT", "뒷 회차보다 늦게 바꿀 수 없어요. 뒷 회차를 먼저 변경해 주세요."],
    [undefined, "고를 수 있는 날이 아니에요. 다른 날을 골라 주세요."],
    ["UNKNOWN", "고를 수 있는 날이 아니에요. 다른 날을 골라 주세요."],
])("shows the %s date refusal reason as a field error and closes the submit dialog", async (serviceDateReason, message) => {
    submitResponse = json({ code: "VALIDATION_FAILED", detail: "입력 내용을 확인해 주세요.", errors: [{ pointer: "/serviceDate" }], serviceDateReason }, 400);
    await openEdit();
    fireEvent.click(screen.getByText("submit"));
    fireEvent.click(screen.getByRole("button", { name: "확인" }));
    await waitFor(() => expect(screen.getByTestId("date-error")).toHaveTextContent(message));
    expect(screen.queryByRole("dialog")).toBeNull();
});

it("shows a notes validation error in the notification without a date error or navigation", async () => {
    submitResponse = json({ code: "VALIDATION_FAILED", detail: "입력 내용을 확인해 주세요.", errors: [{ pointer: "/notes" }] }, 400);
    render(<ServiceRecordPage />);
    await waitFor(() => expect(screen.getByTestId("screen")).toHaveTextContent("overview"));
    fireEvent.click(screen.getByText("new 2"));
    fireEvent.click(screen.getByText("next"));
    expect(screen.getByTestId("page-index")).toHaveTextContent("1");
    const historyState = window.history.state;
    fireEvent.click(screen.getByText("submit"));
    fireEvent.click(screen.getByRole("button", { name: "확인" }));
    const notification = await screen.findByRole("dialog", { name: "요청을 완료하지 못했습니다." });
    expect(within(notification).getByText("제출에 실패했어요.")).toBeVisible();
    expect(screen.getByTestId("date-error")).toBeEmptyDOMElement();
    expect(screen.getByTestId("screen")).toHaveTextContent("day");
    expect(screen.getByTestId("page-index")).toHaveTextContent("1");
    expect(window.history.state).toEqual(historyState);
});

it("returns a refused DELETE to phone verification and closes the modal", async () => {
    deleteResponse = json({ code: "AUTH_REQUIRED" }, 401);
    await openEdit();
    fireEvent.click(screen.getByText("delete"));
    fireEvent.click(screen.getByRole("button", { name: "삭제" }));
    await waitFor(() => expect(screen.getByTestId("screen")).toHaveTextContent("phone"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(toast).not.toHaveBeenCalled();
});


it("uses a destructive toast when the date sheet rejects an order-blocked day", async () => {
    sessions = [original, { ...original, sessionIndex: 2, serviceDate: "2026-11-04" }];
    await openEdit();
    fireEvent.click(screen.getByText("date"));
    fireEvent.click(screen.getByRole("button", { name: "2026.11.05(목)" }));
    expect(toast).toHaveBeenCalledWith({ variant: "destructive", title: "뒷 회차보다 늦게 바꿀 수 없어요. 뒷 회차를 먼저 변경해 주세요." });
    expect(screen.getByRole("button", { name: "선택" })).toBeDisabled();
});

it("deleting one day's draft preserves other sessions' drafts", async () => {
    const storageKey = "daily-service-record-draft:test-token";
    const otherDraft = { pageIdx: 1, draft: { notes: "keep fourth" } };
    window.sessionStorage.setItem(storageKey, JSON.stringify({ drafts: {
        1: { pageIdx: 0, draft: { notes: "remove first" } }, 4: otherDraft,
    } }));
    await openEdit();
    fireEvent.click(screen.getByText("delete"));
    fireEvent.click(screen.getByRole("button", { name: "삭제" }));
    await waitFor(() => expect(screen.getByTestId("screen")).toHaveTextContent("overview"));
    const stored = JSON.parse(window.sessionStorage.getItem(storageKey) ?? "null");
    expect(stored.drafts[1]).toBeUndefined();
    expect(stored.drafts[4]).toEqual(otherDraft);
});
