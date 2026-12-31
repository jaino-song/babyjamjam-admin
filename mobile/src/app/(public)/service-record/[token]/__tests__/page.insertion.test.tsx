import type { ReactElement } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";

import type { MobileServiceRecordWizardProps } from "@/components/app/service-record/ServiceRecordWizard";
import { OverviewStep } from "@/components/app/service-record/screen/OverviewStep";
import ServiceRecordPage from "../page";

let mockToken = "test-token";
jest.mock("next/navigation", () => ({ useParams: () => ({ token: mockToken }) }));
jest.mock("@/hooks/useTokenBusinessDayCalendar", () => ({
    useTokenBusinessDayCalendar: () => ({
        calendar: { withServiceDays: () => ({}), isBusinessDay: (date: string) => !["2026-12-13", "2026-12-27"].includes(date) },
        ready: true,
        error: null,
        retry: jest.fn(),
    }),
}));
let mockWizardProps: MobileServiceRecordWizardProps;
jest.mock("@/components/app/service-record/ServiceRecordWizard", () => ({
    MobileServiceRecordWizard: (props: MobileServiceRecordWizardProps) => {
        mockWizardProps = props;
        return (
            <>
                <span data-testid="screen">{props.screen}</span>
                {props.screen === "overview" && props.context ? <OverviewStep {...props} context={props.context} /> : null}
                {props.screen === "phone" ? (
                    <>
                        <button onClick={() => props.onPhoneChange("01012345678")}>enter phone</button>
                        <button onClick={() => void props.onSubmitPhone()}>verify</button>
                    </>
                ) : null}
                {props.screen === "day" ? (
                    <>
                        <span data-testid="editing">{String(props.editing)}</span>
                        <span data-testid="date">{String(props.draft._date)}</span>
                        <span data-testid="needs-review">{String(props.sessionNeedsReview)}</span>
                        <input aria-label="notes" value={String(props.draft.notes ?? "")}
                            onChange={(event) => props.onFieldChange("notes", event.target.value)} />
                        <input aria-label="other services" value={String(props.draft.etcService ?? "")}
                            onChange={(event) => props.onFieldChange("etcService", event.target.value)} />
                        <button onClick={() => props.onSignatureChange("data:image/png;base64,AAAA")}>sign</button>
                        <button onClick={props.onOpenSubmitModal}>confirm submit</button>
                        <button onClick={props.onDeleteSession}>confirm delete</button>
                    </>
                ) : null}
                {props.slots?.serviceDateSheet}
                {props.slots?.submitModal}
                {props.slots?.deleteModal}
                {props.slots?.errorNotification}
            </>
        );
    },
}));

const PATH = "/service-record/test-token";
const LEGACY_STORAGE = "daily-service-record-draft:test-token";
const draftKey = (marker: string) => `${LEGACY_STORAGE}:${marker}`;
const SIGNED_DRAFT_KEY = "daily-service-record-signed-draft:test-token:case-one:record-7";
const ORIGINAL_VERSION = "a".repeat(64);
const MOVED_VERSION = "b".repeat(64);
const REVIEW_NOTICE = "기록이 바뀌었어요. 입력한 내용을 확인하고 최신 기록을 다시 열어 주세요.";
const SIGNATURE = "data:image/png;base64,AAAA";
const SUBMITTED_DATES = [
    "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-14",
    "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23",
];
const INSERTED_DAY = {
    id: "inserted-record",
    serviceRecordCaseId: "case-one",
    sessionIndex: 7,
    serviceDate: "2026-12-15",
    locked: false,
    clientSignature: null,
};

function serviceContext(marker: string | null) {
    const submitted = SUBMITTED_DATES.map((serviceDate, index) => ({
        id: `record-${index + 1}`,
        serviceRecordCaseId: "case-one",
        sessionIndex: index + 1 + (marker !== null && index >= 6 ? 1 : 0),
        serviceDate,
        locked: true,
        clientSignature: SIGNATURE,
    }));
    return {
        insertionMarker: marker,
        client: { id: 100, name: "synthetic" },
        babyId: "baby-one",
        totalSessions: 40,
        startDate: "2026-12-07",
        endDate: "2027-01-25",
        header: { name: "synthetic" },
        sessions: marker === null ? submitted : [...submitted, INSERTED_DAY],
    };
}

function json(data: unknown, status = 200): Response {
    return { ok: status >= 200 && status < 300, status, json: async () => data } as Response;
}

function installFetch(initialMarker: string | null) {
    let context = serviceContext(initialMarker);
    const mutate = jest.fn((url: string, request?: RequestInit): Response | Promise<Response> => {
        const index = Number(url.match(/\/sessions\/(\d+)\/submit$/)?.[1]);
        const row = context.sessions.find((item) => item.sessionIndex === index);
        if (!row) return json({ method: request?.method });
        const saved = { ...row, locked: true, clientSignature: SIGNATURE, caseSessionIndex: index };
        context = { ...context, sessions: context.sessions.map((item) => item === row ? saved : item) };
        return json(saved);
    });
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/link")) return json({ valid: true });
        if (url.endsWith("/context")) return json(context);
        if (url.endsWith("/verify")) return json({ ok: true });
        return mutate(url, init);
    });
    return {
        mutate,
        setMarker: (marker: string) => { context = serviceContext(marker); },
        setContext: (next: ReturnType<typeof serviceContext>) => { context = next; },
    };
}

async function openPage() {
    const result = render(<ServiceRecordPage />);
    await screen.findByText("overview");
    return result;
}

function dayCard(day: number, status: string) {
    return screen.getByRole("button", { name: new RegExp(`(?:^| )${day} ${status}$`) });
}

function backToOverview() {
    window.history.pushState(null, "", `${PATH}?step=overview`);
    fireEvent.popState(window);
}

function recoveryDialog() {
    return within(screen.getByRole("dialog", { name: "이어서 작성할까요?" }));
}

function versionedContext(marker: string | null, notes: string) {
    const context = serviceContext(marker);
    return {
        ...context,
        sessionWriteVersion: 1,
        sessions: context.sessions.map((row) => row.id === "record-7" ? {
            ...row, notes,
            rowVersion: marker === null ? ORIGINAL_VERSION : MOVED_VERSION,
            serviceDate: marker === null ? "2026-12-15" : "2026-12-16",
            etcService: marker === null ? "original service" : "fresh server service",
            paymentConfirmed: marker !== null,
        } : row),
    };
}

beforeEach(() => {
    mockToken = "test-token";
    window.history.replaceState(null, "", PATH);
    window.sessionStorage.clear();
});

it("opens the unsigned dated row and the next session, and submits day 7 as a first signature", async () => {
    const { mutate } = installFetch("1");
    await openPage();

    const seventh = dayCard(7, "입력 가능");
    expect(seventh).toHaveTextContent("2026.12.15");
    expect(dayCard(14, "입력 가능")).toBeEnabled();
    fireEvent.click(seventh);
    expect(screen.getByTestId("editing")).toHaveTextContent("false");
    expect(screen.getByTestId("date")).toHaveTextContent("2026-12-15");
    expect(mockWizardProps.clientSignature).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "sign" }));
    fireEvent.click(screen.getByRole("button", { name: "confirm submit" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "확인" })); });

    expect(mutate).toHaveBeenCalledWith(expect.stringContaining("/sessions/7/submit"), expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "x-service-record-insertion": "1" }),
    }));
    expect(JSON.parse(String(mutate.mock.calls[0]?.[1]?.body))).toMatchObject({
        serviceDate: "2026-12-15",
        momApproval: "approved",
        clientSignature: SIGNATURE,
    });
    expect(dayCard(14, "입력 가능")).toBeEnabled();
});

it("blocks late first-submit notes and recovers a later signed edit", async () => {
    const { mutate, setContext } = installFetch("1");
    let finishSubmit!: (response: Response) => void;
    mutate.mockReturnValueOnce(new Promise<Response>((resolve) => { finishSubmit = resolve; }));
    const view = await openPage();
    fireEvent.click(dayCard(7, "입력 가능"));
    fireEvent.change(screen.getByRole("textbox", { name: "notes" }), { target: { value: "Submitted notes" } });
    fireEvent.click(screen.getByRole("button", { name: "sign" }));
    fireEvent.click(screen.getByRole("button", { name: "confirm submit" }));
    fireEvent.click(screen.getByRole("button", { name: "확인" }));
    expect(mutate).toHaveBeenCalledTimes(1);
    window.history.pushState(window.history.state, "", `${PATH}?step=day&day=7&page=2`);
    fireEvent.popState(window);
    fireEvent.change(screen.getByRole("textbox", { name: "notes" }), { target: { value: "Rejected late notes" } });
    expect(screen.getByRole("textbox", { name: "notes" })).toHaveValue("Submitted notes");
    const submitted = serviceContext("1");
    submitted.sessions = submitted.sessions.map((row) => row.sessionIndex === 7
        ? { ...row, locked: true, clientSignature: SIGNATURE, notes: "Submitted notes" } : row);
    setContext(submitted);
    await act(async () => { finishSubmit(json(submitted.sessions.find((row) => row.sessionIndex === 7))); });

    fireEvent.click(dayCard(7, "제출완료"));
    const recovery = () => screen.getByRole("dialog", { name: "이어서 작성할까요?" });
    expect(screen.queryByRole("dialog", { name: "이어서 작성할까요?" })).not.toBeInTheDocument();
    const notes = "Notes from a later signed edit";
    fireEvent.change(screen.getByRole("textbox", { name: "notes" }), { target: { value: notes } });
    const etcService = "A different field edited after recovering the notes";
    fireEvent.change(screen.getByRole("textbox", { name: "other services" }), { target: { value: etcService } });
    view.unmount();
    await openPage();
    fireEvent.click(dayCard(7, "제출완료"));
    fireEvent.click(within(recovery()).getByRole("button", { name: "취소" }));
    expect(screen.getByRole("textbox", { name: "notes" })).toHaveValue("Submitted notes");
    expect(screen.getByRole("textbox", { name: "other services" })).toHaveValue("");
    window.history.pushState(null, "", `${PATH}?step=overview`);
    fireEvent.popState(window);
    fireEvent.click(dayCard(7, "제출완료"));
    fireEvent.click(within(recovery()).getByRole("button", { name: "이어서 작성" }));
    expect(screen.getByRole("textbox", { name: "notes" })).toHaveValue(notes);
    expect(screen.getByRole("textbox", { name: "other services" })).toHaveValue(etcService);

    fireEvent.click(screen.getByRole("button", { name: "confirm submit" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "확인" })); });
    expect(mutate).toHaveBeenCalledTimes(2);
    const body = JSON.parse(String(mutate.mock.calls[1]?.[1]?.body));
    expect(body).toMatchObject({ notes, etcService });
    expect(body).not.toHaveProperty("clientSignature");
    fireEvent.click(dayCard(7, "제출완료"));
    expect(screen.queryByRole("dialog", { name: "이어서 작성할까요?" })).not.toBeInTheDocument();
});

const FIRST_SAVE = {
    id: "first-save",
    serviceRecordCaseId: "case-one",
    sessionIndex: 13,
    caseSessionIndex: 13,
    serviceDate: "2026-12-24",
    locked: true,
    clientSignature: SIGNATURE,
    notes: "Saved notes",
};
const LATE_NOTES = "Notes written after submitting the previously empty session";

async function startDelayedFirstSave() {
    const { mutate, setContext } = installFetch(null);
    let finishSubmit!: (response: Response) => void;
    mutate.mockReturnValueOnce(new Promise<Response>((resolve) => { finishSubmit = resolve; }));
    const view = await openPage();
    fireEvent.click(dayCard(13, "입력 가능"));
    fireEvent.change(screen.getByRole("textbox", { name: "notes" }), { target: { value: FIRST_SAVE.notes } });
    fireEvent.click(screen.getByRole("button", { name: "sign" }));
    fireEvent.click(screen.getByRole("button", { name: "confirm submit" }));
    fireEvent.click(screen.getByRole("button", { name: "확인" }));
    expect(mutate).toHaveBeenCalledTimes(1);
    window.history.pushState(window.history.state, "", `${PATH}?step=day&day=13&page=2`);
    fireEvent.popState(window);
    fireEvent.change(screen.getByRole("textbox", { name: "notes" }), { target: { value: LATE_NOTES } });
    expect(screen.getByRole("textbox", { name: "notes" })).toHaveValue(FIRST_SAVE.notes);
    return { finishSubmit, setContext, view };
}

it.each([
    ["a replacement row", FIRST_SAVE, { ...FIRST_SAVE, id: "replacement" }],
    ["a different case", FIRST_SAVE, { ...FIRST_SAVE, serviceRecordCaseId: "case-two" }],
    ["a submit response missing the row ID", { ...FIRST_SAVE, id: undefined }, FIRST_SAVE],
    ["a submit response missing the case ID", { ...FIRST_SAVE, serviceRecordCaseId: undefined }, FIRST_SAVE],
])("keeps late notes out of recovery with %s before and after insertion", async (_scenario, response, row) => {
    const { finishSubmit, setContext, view } = await startDelayedFirstSave();
    const visibleRow = { ...row, notes: "Current server notes" };
    const unchangedMarker = serviceContext(null);
    unchangedMarker.sessions.push(visibleRow);
    setContext(unchangedMarker);
    await act(async () => { finishSubmit(json(response)); });

    fireEvent.click(dayCard(13, "제출완료"));
    expect(screen.getByRole("textbox", { name: "notes" })).toHaveValue(visibleRow.notes);
    expect(screen.queryByRole("dialog", { name: "이어서 작성할까요?" })).not.toBeInTheDocument();

    const inserted = serviceContext("1");
    inserted.sessions.push({ ...visibleRow, sessionIndex: 14 });
    setContext(inserted);
    view.unmount();
    await openPage();
    fireEvent.click(dayCard(14, "제출완료"));
    expect(screen.getByRole("textbox", { name: "notes" })).toHaveValue(visibleRow.notes);
    expect(screen.queryByRole("dialog", { name: "이어서 작성할까요?" })).not.toBeInTheDocument();
});

it("shows only saved notes when the first reload already renumbered the submitted row", async () => {
    const { finishSubmit, setContext } = await startDelayedFirstSave();
    const inserted = serviceContext("1");
    inserted.sessions.push({ ...FIRST_SAVE, sessionIndex: 14 });
    setContext(inserted);
    await act(async () => { finishSubmit(json(FIRST_SAVE, 201)); });
    fireEvent.click(screen.getByRole("button", { name: "확인" }));

    fireEvent.click(dayCard(14, "제출완료"));
    expect(screen.getByLabelText("notes")).toHaveValue(FIRST_SAVE.notes);
    expect(screen.queryByRole("dialog", { name: "이어서 작성할까요?" })).not.toBeInTheDocument();
});

it("restores matching drafts after reload and ignores both legacy and older-numbered drafts and history", async () => {
    const { setMarker } = installFetch("1");
    const old = JSON.stringify({ drafts: { 7: { pageIdx: 0, draft: { notes: "legacy notes" } } } });
    window.sessionStorage.setItem(LEGACY_STORAGE, old);
    const view = await openPage();
    fireEvent.click(dayCard(7, "입력 가능"));
    expect(screen.getByRole("textbox", { name: "notes" })).toHaveValue("");
    fireEvent.change(screen.getByRole("textbox", { name: "notes" }), { target: { value: "marker one notes" } });
    const oldDayUrl = window.location.href;
    const oldHistory = window.history.state;
    view.unmount();

    const sameMarker = await openPage();
    fireEvent.click(dayCard(7, "입력 가능"));
    expect(screen.getByRole("textbox", { name: "notes" })).toHaveValue("marker one notes");
    sameMarker.unmount();

    setMarker("2");
    await openPage();
    window.history.pushState(oldHistory, "", oldDayUrl);
    fireEvent.popState(window, { state: oldHistory });
    expect(screen.getByTestId("screen")).toHaveTextContent("overview");
    fireEvent.click(dayCard(7, "입력 가능"));
    expect(screen.getByRole("textbox", { name: "notes" })).toHaveValue("");
    expect(window.sessionStorage.getItem(LEGACY_STORAGE)).toBe(old);
    expect(window.sessionStorage.getItem(draftKey("1"))).toContain("marker one notes");
});

it.each([["submit", "submitModal"], ["delete", "deleteModal"]] as const)(
    "invalidates a queued %s confirmation when a refresh changes the marker",
    async (action, slot) => {
        const { setMarker, mutate } = installFetch("1");
        await openPage();
        fireEvent.click(dayCard(7, "입력 가능"));
        fireEvent.click(screen.getByRole("button", { name: `confirm ${action}` }));
        const queued = (mockWizardProps.slots?.[slot] as ReactElement<{ onApprove: () => Promise<void> }>).props.onApprove;
        setMarker("2");
        await act(async () => { fireEvent.focus(window); });
        expect(screen.getByTestId("screen")).toHaveTextContent("overview");
        fireEvent.click(screen.getByRole("button", { name: "확인" }));
        fireEvent.click(dayCard(7, "입력 가능"));
        await act(async () => { await queued(); });
        expect(mutate).not.toHaveBeenCalled();
    },
);

it("retires field, date and confirmation callbacks when the submitting form is reopened", async () => {
    const { mutate } = installFetch("1");
    let resolve!: (response: Response) => void;
    mutate.mockReturnValueOnce(new Promise<Response>((settle) => { resolve = settle; }));
    await openPage();
    fireEvent.click(dayCard(7, "입력 가능"));
    fireEvent.change(screen.getByRole("textbox", { name: "notes" }), { target: { value: "original" } });
    fireEvent.click(screen.getByRole("button", { name: "confirm submit" }));
    const preWrite = mockWizardProps;
    const approval = () => (mockWizardProps.slots?.submitModal as ReactElement<{ onApprove: () => Promise<void> }>).props.onApprove;
    const stale = approval();
    fireEvent.click(screen.getByRole("button", { name: "확인" }));
    window.history.pushState(null, "", `${PATH}?step=overview`);
    fireEvent.popState(window);
    fireEvent.click(dayCard(7, "입력 가능"));
    const reopened = mockWizardProps;
    act(() => {
        preWrite.onFieldChange("notes", "stale note");
        preWrite.onServiceDateChange?.("2026-12-16");
        reopened.onFieldChange("notes", "locked note");
        reopened.onServiceDateChange?.("2026-12-16");
    });
    expect(screen.getByRole("textbox", { name: "notes" })).toHaveValue("original");
    expect(screen.getByTestId("date")).toHaveTextContent("2026-12-15");
    await act(async () => { resolve(json({ code: "VALIDATION_FAILED" }, 400)); });
    fireEvent.click(within(screen.getByRole("dialog", { name: "요청을 완료하지 못했습니다." })).getByRole("button", { name: "확인" }));
    fireEvent.change(screen.getByRole("textbox", { name: "notes" }), { target: { value: "explicit retry" } });
    fireEvent.click(screen.getByRole("button", { name: "confirm submit" }));
    await act(async () => { await stale(); });
    expect(mutate).toHaveBeenCalledTimes(1);
    await act(async () => { await approval()(); });
    expect(mutate).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(mutate.mock.calls[1][1]?.body))).toMatchObject({ notes: "explicit retry", serviceDate: "2026-12-15" });
});

it.each([7, 14])("fails closed for a versioned slot with a missing digest (%s)", async (day) => {
    const { mutate, setContext } = installFetch("1");
    const context = { ...serviceContext("1"), sessionWriteVersion: 1, emptyRowVersions: {} };
    setContext(context);
    await openPage();
    fireEvent.click(dayCard(day, "입력 가능"));
    fireEvent.click(screen.getByRole("button", { name: "confirm submit" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "확인" })); });
    expect(screen.getByRole("dialog", { name: "요청을 완료하지 못했습니다." })).toBeInTheDocument();
    expect(mutate).not.toHaveBeenCalled();
});

it("keeps a replaced unsigned row's draft isolated when the new row is edited", async () => {
    const { setContext, mutate } = installFetch("1");
    const rowVersion = "a".repeat(64);
    const old = {
        ...serviceContext("1"), sessionWriteVersion: 1,
        sessions: serviceContext("1").sessions.map((row) => ({ ...row, rowVersion })),
    };
    setContext(old);
    const view = await openPage();
    fireEvent.click(dayCard(7, "입력 가능"));
    fireEvent.change(screen.getByRole("textbox", { name: "notes" }), { target: { value: "original row only" } });
    view.unmount();

    setContext({
        ...old, sessions: old.sessions.map((row) => row.sessionIndex === 7
            ? { ...row, id: "replacement", rowVersion: "b".repeat(64) } : row),
    });
    await openPage();
    fireEvent.click(dayCard(7, "입력 가능"));
    const notes = screen.getByRole("textbox", { name: "notes" });
    expect(notes).toHaveValue("");
    fireEvent.change(notes, { target: { value: "replacement only" } });
    expect(window.sessionStorage.getItem(draftKey("1"))).not.toContain("original row only");
    expect(window.sessionStorage.getItem(`${draftKey("1")}:review:7:${rowVersion}`)).toContain("original row only");
    expect(mutate).not.toHaveBeenCalled();
});

it("keeps the previous draft isolated when verification returns a new insertion marker", async () => {
    const { setMarker, mutate } = installFetch("1");
    mutate.mockReturnValueOnce(json({ code: "AUTH_REQUIRED" }, 401));
    await openPage();
    fireEvent.click(dayCard(7, "입력 가능"));
    fireEvent.change(screen.getByRole("textbox", { name: "notes" }), { target: { value: "before verification" } });
    fireEvent.click(screen.getByRole("button", { name: "confirm submit" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "확인" })); });
    expect(screen.getByTestId("screen")).toHaveTextContent("phone");

    setMarker("2");
    fireEvent.click(screen.getByRole("button", { name: "enter phone" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "verify" })); });
    fireEvent.click(dayCard(7, "입력 가능"));
    expect(screen.getByRole("textbox", { name: "notes" })).toHaveValue("");
    expect(window.sessionStorage.getItem(draftKey("1"))).toContain("before verification");
});

it.each(["already pinned", "legacy"])("recovers the %s signed draft on its moved record only after confirmation", async (shape) => {
    const { setContext, mutate } = installFetch(null);
    setContext(versionedContext(null, "original server notes"));
    const view = await openPage();
    fireEvent.click(dayCard(7, "제출완료"));
    const originalHistory = window.history.state;
    const originalUrl = window.location.href;
    const notes = "서명된 일곱 번째 기록에 쓴 메모";
    fireEvent.change(screen.getByRole("textbox", { name: "notes" }), { target: { value: notes } });
    fireEvent.click(screen.getByRole("button", { name: "confirm submit" }));
    const queuedSubmit = (mockWizardProps.slots?.submitModal as ReactElement<{ onApprove: () => Promise<void> }>).props.onApprove;

    backToOverview();
    if (shape === "legacy") {
        // Exercise the old storage shape on a fresh mount before the row moves.
        view.unmount();
        window.sessionStorage.setItem(SIGNED_DRAFT_KEY, JSON.stringify({ marker: null, revision: 1, draft: { notes } }));
    }
    const pinnedView = shape === "legacy" ? await openPage() : view;
    fireEvent.click(dayCard(7, "제출완료"));
    expect(recoveryDialog().getByRole("button", { name: "이어서 작성" })).toBeEnabled();
    const originalSnapshot = {
        draft: { notes }, baseline: { notes: "original server notes", _date: "2026-12-15" },
        target: { day: 7, marker: null, rowVersion: ORIGINAL_VERSION },
    };
    expect(JSON.parse(window.sessionStorage.getItem(SIGNED_DRAFT_KEY) ?? "null")).toMatchObject(originalSnapshot);
    const oldResume = recoveryDialog().getByRole("button", { name: "이어서 작성" });
    const refreshed = versionedContext("1", "original server notes");
    setContext(refreshed);
    await act(async () => { fireEvent.focus(window); });
    expect(screen.getByTestId("screen")).toHaveTextContent("overview");
    expect(oldResume).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "확인" }));
    window.history.pushState(originalHistory, "", originalUrl);
    fireEvent.popState(window, { state: originalHistory });
    expect(screen.getByTestId("screen")).toHaveTextContent("overview");
    fireEvent.click(dayCard(7, "입력 가능"));
    expect(screen.getByRole("textbox", { name: "notes" })).toHaveValue("");
    expect(screen.queryByRole("dialog", { name: "이어서 작성할까요?" })).not.toBeInTheDocument();
    await act(async () => { await queuedSubmit(); });
    expect(mutate).not.toHaveBeenCalled();
    pinnedView.unmount();

    await openPage();
    fireEvent.click(dayCard(8, "제출완료"));
    expect(screen.getByTestId("date")).toHaveTextContent("2026-12-16");
    expect(screen.getByLabelText("notes")).toHaveValue("original server notes");
    fireEvent.click(recoveryDialog().getByRole("button", { name: "취소" }));
    expect(screen.getByRole("textbox", { name: "notes" })).toHaveValue("original server notes");
    expect(JSON.parse(window.sessionStorage.getItem(SIGNED_DRAFT_KEY) ?? "null")).toMatchObject(originalSnapshot);

    backToOverview();
    fireEvent.click(dayCard(8, "제출완료"));
    fireEvent.click(recoveryDialog().getByRole("button", { name: "이어서 작성" }));
    expect(screen.getByRole("textbox", { name: "notes" })).toHaveValue(notes);
    expect(screen.getByRole("textbox", { name: "other services" })).toHaveValue("fresh server service");
    expect(JSON.parse(window.sessionStorage.getItem(SIGNED_DRAFT_KEY) ?? "null")).toMatchObject(originalSnapshot);
    expect(mockWizardProps.clientSignature).toBeNull();
    expect(mutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "confirm submit" }));
    await act(async () => { await queuedSubmit(); });
    expect(mutate).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "확인" })); });
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate).toHaveBeenCalledWith(expect.stringContaining("/sessions/8/submit"), expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ "x-service-record-insertion": "1", "x-service-record-row-version": MOVED_VERSION }),
    }));
    const body = JSON.parse(String(mutate.mock.calls[0]?.[1]?.body));
    expect(body).toMatchObject({ notes, serviceDate: "2026-12-16", paymentConfirmed: true, etcService: "fresh server service" });
    expect(body).not.toHaveProperty("clientSignature");
    expect(window.sessionStorage.getItem(SIGNED_DRAFT_KEY)).toBeNull();
    fireEvent.click(dayCard(8, "제출완료"));
    expect(screen.queryByRole("dialog", { name: "이어서 작성할까요?" })).not.toBeInTheDocument();
});

it.each([false, true])("retains overlapping moved-draft review across reopening (quota pressure: %s)", async (quotaPressure) => {
    const { setContext, mutate } = installFetch(null);
    setContext(versionedContext(null, "original note"));
    window.sessionStorage.setItem(SIGNED_DRAFT_KEY, JSON.stringify({ marker: null, revision: 1, draft: { notes: "unsent note" } }));
    const view = await openPage();
    const quota = quotaPressure ? jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new DOMException("Storage quota exceeded", "QuotaExceededError");
    }) : undefined;
    try {
        fireEvent.click(dayCard(7, "제출완료"));
        expect(recoveryDialog().getByRole("button", { name: "이어서 작성" })).toBeEnabled();
        setContext(versionedContext("1", "overlapping server note"));
        await act(async () => { fireEvent.focus(window); });
        fireEvent.click(screen.getByRole("button", { name: "확인" }));

        const recoverConflictingDraft = () => {
            fireEvent.click(dayCard(8, "제출완료"));
            expect(screen.getByLabelText("notes")).toHaveValue("overlapping server note");
            fireEvent.click(recoveryDialog().getByRole("button", { name: "이어서 작성" }));
            expect(screen.getByText(REVIEW_NOTICE)).toBeInTheDocument();
            fireEvent.click(screen.getByRole("button", { name: "확인" }));
            expect(screen.getByRole("textbox", { name: "notes" })).toHaveValue("unsent note");
            expect(screen.getByTestId("needs-review")).toHaveTextContent("true");
            fireEvent.click(screen.getByRole("button", { name: "confirm submit" }));
            expect(screen.getByRole("dialog", { name: "최신 기록을 확인할까요?" })).toBeInTheDocument();
            expect(mutate).not.toHaveBeenCalled();
        };
        recoverConflictingDraft();
        backToOverview();
        recoverConflictingDraft();
        if (!quota) {
            expect(JSON.parse(window.sessionStorage.getItem(SIGNED_DRAFT_KEY) ?? "null")).toMatchObject({
                baseline: { notes: "original note" }, target: { rowVersion: ORIGINAL_VERSION },
                review: { baseline: { notes: "original note" }, target: { rowVersion: ORIGINAL_VERSION } },
            });
            view.unmount();
            await openPage();
            recoverConflictingDraft();
        }
    } finally {
        quota?.mockRestore();
    }
});

it.each(["first opened after insertion", "pin failed before insertion"])(
    "requires review for a moved legacy signed draft with no baseline (%s)",
    async (scenario) => {
        const { setContext, mutate } = installFetch(null);
        const legacy = JSON.stringify({ marker: null, revision: 1, draft: { notes: "unsent note" } });
        window.sessionStorage.setItem(SIGNED_DRAFT_KEY, legacy);
        const quota = scenario === "pin failed before insertion" ? jest.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw new DOMException("Storage quota exceeded", "QuotaExceededError");
        }) : undefined;
        try {
            if (quota) {
                setContext(versionedContext(null, "original note"));
                const originalView = await openPage();
                fireEvent.click(dayCard(7, "제출완료"));
                expect(recoveryDialog().getByRole("button", { name: "이어서 작성" })).toBeEnabled();
                expect(quota).toHaveBeenCalledWith(SIGNED_DRAFT_KEY, expect.stringContaining("original note"));
                expect(window.sessionStorage.getItem(SIGNED_DRAFT_KEY)).toBe(legacy);
                originalView.unmount();
            }
            setContext(versionedContext("1", "overlapping server note"));
            const movedView = await openPage();
            fireEvent.click(dayCard(8, "제출완료"));
            expect(screen.getByLabelText("notes")).toHaveValue("overlapping server note");
            fireEvent.click(recoveryDialog().getByRole("button", { name: "취소" }));
            expect(screen.getByLabelText("notes")).toHaveValue("overlapping server note");
            backToOverview();

            const recoverAndTrySubmit = async () => {
                fireEvent.click(dayCard(8, "제출완료"));
                expect(screen.getByLabelText("notes")).toHaveValue("overlapping server note");
                fireEvent.click(recoveryDialog().getByRole("button", { name: "이어서 작성" }));
                const notice = screen.queryByText(REVIEW_NOTICE);
                if (notice) fireEvent.click(screen.getByRole("button", { name: "확인" }));
                expect(screen.getByLabelText("notes")).toHaveValue("unsent note");
                expect(screen.getByLabelText("other services")).toHaveValue("fresh server service");
                expect(mockWizardProps.clientSignature).toBeNull();
                fireEvent.click(screen.getByRole("button", { name: "confirm submit" }));
                const submit = screen.queryByRole("dialog", { name: "제출하시겠어요?" });
                if (submit) {
                    await act(async () => { fireEvent.click(within(submit).getByRole("button", { name: "확인" })); });
                }
                expect(mutate).not.toHaveBeenCalled();
                expect(notice).not.toBeNull();
                expect(screen.getByTestId("needs-review")).toHaveTextContent("true");
                const review = screen.getByRole("dialog", { name: "최신 기록을 확인할까요?" });
                fireEvent.click(within(review).getByRole("button", { name: "내 입력 보기" }));
                expect(screen.getByLabelText("notes")).toHaveValue("unsent note");
            };

            await recoverAndTrySubmit();
            backToOverview();
            await recoverAndTrySubmit();
            movedView.unmount();
            await openPage();
            await recoverAndTrySubmit();

            fireEvent.click(screen.getByRole("button", { name: "confirm submit" }));
            const review = screen.getByRole("dialog", { name: "최신 기록을 확인할까요?" });
            fireEvent.click(within(review).getByRole("button", { name: "최신 값 확인" }));
            expect(screen.getByLabelText("notes")).toHaveValue("overlapping server note");
            expect(screen.getByTestId("needs-review")).toHaveTextContent("false");
            expect(mutate).not.toHaveBeenCalled();
        } finally {
            quota?.mockRestore();
        }
    },
);

it.each(["token", "case", "record", "client", "baby", "signature", "locked status"])("keeps signed drafts isolated when the %s changes", async (identity) => {
    const { setContext } = installFetch(null);
    const view = await openPage();
    fireEvent.click(dayCard(7, "제출완료"));
    fireEvent.change(screen.getByRole("textbox", { name: "notes" }), { target: { value: "private signed draft" } });

    const refreshed = {
        ...serviceContext("1"),
        ...(identity === "baby" ? { babyId: "baby-two" } : {}),
        ...(identity === "client" ? { client: { id: 101, name: "synthetic" } } : {}),
    };
    refreshed.sessions = refreshed.sessions.map((session) => session.sessionIndex === 8 ? {
        ...session,
        ...(identity === "case" ? { serviceRecordCaseId: "another-case" } : {}),
        ...(identity === "record" ? { id: "another-record" } : {}),
        ...(identity === "locked status" ? { locked: false } : {}),
        ...(identity === "signature" ? { clientSignature: null } : {}),
    } : session);
    setContext(refreshed);
    view.unmount();
    if (identity === "token") {
        mockToken = "another-test-token";
        window.history.replaceState(null, "", `/service-record/${mockToken}`);
    }
    await openPage();
    fireEvent.click(dayCard(8, identity === "locked status" ? "입력 가능" : "제출완료"));
    expect(screen.getByRole("textbox", { name: "notes" })).toHaveValue("");
    expect(screen.queryByRole("dialog", { name: "이어서 작성할까요?" })).not.toBeInTheDocument();
});

it.each([["submit", "확인"], ["delete", "삭제"]])(
    "refreshes a stale %s using the original request marker and keeps the old draft",
    async (action, approval) => {
        const { mutate, setMarker } = installFetch("1");
        mutate.mockImplementationOnce(() => {
            setMarker("2");
            return json({ code: "REQUEST_CONFLICT", errors: [{ pointer: "/insertionMarker" }] }, 409);
        });
        await openPage();
        fireEvent.click(dayCard(7, "입력 가능"));
        fireEvent.change(screen.getByRole("textbox", { name: "notes" }), { target: { value: "keep old notes" } });
        fireEvent.click(screen.getByRole("button", { name: `confirm ${action}` }));
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: approval })); });

        expect(await screen.findByText(/회차 순서가 바뀌었어요/)).toBeInTheDocument();
        expect(screen.getByTestId("screen")).toHaveTextContent("overview");
        expect(mutate).toHaveBeenCalledTimes(1);
        expect(mutate.mock.calls[0]?.[1]?.headers).toMatchObject({ "x-service-record-insertion": "1" });
        expect(window.sessionStorage.getItem(draftKey("1"))).toContain("keep old notes");
        expect(window.sessionStorage.getItem(draftKey("2"))).toBeNull();
    },
);

describe("caregiver missing sessions", () => {
    beforeEach(() => {
        jest.useFakeTimers();
        jest.setSystemTime(new Date("2026-12-30T01:00:00Z"));
    });
    afterEach(() => jest.useRealTimers());

    function installChange(serviceDate: string, index: number, holiday: boolean) {
        const { setContext, mutate } = installFetch(null);
        const original = { ...serviceContext(null), missingSessionEnabled: true };
        const moves = original.sessions.filter((row) => row.sessionIndex >= index)
            .map((row) => ({ serviceDate: row.serviceDate, from: row.sessionIndex, to: row.sessionIndex + 1 }));
        const blank = { ...INSERTED_DAY, serviceDate, sessionIndex: index, insertedBlank: true, canRemoveBlank: true };
        const inserted = {
            ...original, insertionMarker: "1",
            sessions: [...original.sessions.map((row) => row.sessionIndex < index ? row : { ...row, sessionIndex: row.sessionIndex + 1 }), blank],
        };
        setContext(original);
        mutate.mockImplementation((url, request) => {
            expect(url).toBe("/api/service-record/test-token/missing-session");
            const { confirm, action } = JSON.parse(String(request?.body));
            const undo = action === "undo";
            if (confirm) setContext(undo ? { ...original, insertionMarker: "2" } : inserted);
            return json({
                serviceDate, sessionIndex: index, rowId: blank.id, insertionMarker: undo ? "2" : "1",
                fingerprint: "plan", requiresHolidayConfirmation: holiday && !undo,
                moves: undo ? moves.map(({ from, to, serviceDate }) => ({ from: to, to: from, serviceDate })) : moves,
            });
        });
        return mutate;
    }

    async function selectDate(name: string) {
        fireEvent.click(screen.getByRole("button", { name }));
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: "확인" })); });
    }

    it("adds a yellow blank on confirm, then reverses only that blank through the previewed undo", async () => {
        const mutate = installChange("2026-12-15", 7, false);
        await openPage();
        fireEvent.click(screen.getByRole("button", { name: "누락 회차 추가" }));
        await selectDate("2026.12.15(화) 추가");
        expect(screen.getByText("빠진 기록을 추가할까요?")).toBeVisible();
        expect(mutate).toHaveBeenCalledTimes(1);
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: "7회차로 추가하기" })); });
        const blank = dayCard(7, "입력 가능");
        expect(blank).toHaveAttribute("data-state", "inserted");
        expect(dayCard(8, "제출완료")).toHaveTextContent("2026.12.16");
        fireEvent.click(blank);
        await act(async () => { mockWizardProps.onRemoveBlank!(); });
        expect(screen.getByText("추가한 회차를 삭제할까요?")).toBeVisible();
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: "추가된 회차 삭제" })); });
        expect(JSON.parse(String(mutate.mock.calls[3][1]?.body))).toMatchObject({ action: "undo", confirm: true, fingerprint: "plan" });
        expect(dayCard(7, "제출완료")).toHaveTextContent("2026.12.16");
    });

    it("lets the caregiver reselect instead of committing a holiday, then opens the confirmed next date", async () => {
        const mutate = installChange("2026-12-27", 13, true);
        await openPage();
        fireEvent.click(screen.getByRole("button", { name: "누락 회차 추가" }));
        await selectDate("2026.12.27(일) 주말");
        fireEvent.click(screen.getByRole("button", { name: "날짜 다시 선택" }));
        expect(mutate).toHaveBeenCalledTimes(1);
        expect(JSON.parse(String(mutate.mock.calls[0][1]?.body))).toMatchObject({ confirm: false });
        await selectDate("2026.12.27(일) 주말");
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: "이 날짜에 작성하기" })); });
        expect(mockWizardProps.day).toBe(13);
        expect(mockWizardProps.draft._date).toBe("2026-12-27");
        expect(mockWizardProps.onRemoveBlank).toBeDefined();
    });

    it("keeps an untouched row removable when the date was chosen in the next session form", async () => {
        installChange("2026-12-27", 13, true);
        await openPage();
        fireEvent.click(dayCard(13, "입력 가능"));
        act(() => mockWizardProps.onOpenDateSheet!());
        await selectDate("2026.12.27(일) 주말");
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: "이 날짜에 작성하기" })); });
        expect(mockWizardProps.onRemoveBlank).toBeDefined();
        backToOverview();
        fireEvent.click(dayCard(13, "입력 가능"));
        expect(mockWizardProps.onRemoveBlank).toBeDefined();
    });

    it("requires holiday and order confirmation before carrying the active form to the new row", async () => {
        const mutate = installChange("2026-12-13", 6, true);
        await openPage();
        fireEvent.click(dayCard(13, "입력 가능"));
        fireEvent.change(screen.getByLabelText("notes"), { target: { value: "in progress" } });
        act(() => mockWizardProps.onOpenDateSheet!());
        await selectDate("2026.12.13(일) 주말");
        expect(screen.getByText("일요일은 기본 서비스 제공일이 아니에요. 정말 6회차 제공기록을 이 날짜에 기록할까요?")).toBeVisible();
        expect(screen.queryByRole("checkbox")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "계속하기" }));
        expect(screen.getByText("회차 순서가 바뀌어요")).toBeVisible();
        expect(mutate).toHaveBeenCalledTimes(1);
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: "6회차로 입력하기" })); });
        expect(JSON.parse(String(mutate.mock.calls[1][1]?.body))).toMatchObject({ action: "insert", confirm: true, holidayConfirmed: true, fingerprint: "plan" });
        expect(mockWizardProps.day).toBe(6);
        expect(mockWizardProps.draft).toMatchObject({ _date: "2026-12-13", notes: "in progress" });
        expect(mockWizardProps.onRemoveBlank).toBeUndefined();
    });
});
