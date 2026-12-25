import type { ReactElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";

import type { MobileServiceRecordWizardProps } from "@/components/app/service-record/ServiceRecordWizard";
import { OverviewStep } from "@/components/app/service-record/screen/OverviewStep";
import ServiceRecordPage from "../page";

jest.mock("next/navigation", () => ({ useParams: () => ({ token: "test-token" }) }));
jest.mock("@/hooks/useTokenBusinessDayCalendar", () => ({
    useTokenBusinessDayCalendar: () => ({
        calendar: { withServiceDays: () => ({}), isBusinessDay: () => true },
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
                        <input aria-label="notes" value={String(props.draft.notes ?? "")}
                            onChange={(event) => props.onFieldChange("notes", event.target.value)} />
                        <button onClick={() => props.onSignatureChange("data:image/png;base64,AAAA")}>sign</button>
                        <button onClick={props.onOpenSubmitModal}>confirm submit</button>
                        <button onClick={props.onDeleteSession}>confirm delete</button>
                    </>
                ) : null}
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
const SIGNATURE = "data:image/png;base64,AAAA";
const SUBMITTED_DATES = [
    "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-14",
    "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23",
];
const INSERTED_DAY = { sessionIndex: 7, serviceDate: "2026-12-15", locked: false, clientSignature: null };

function serviceContext(marker: string | null) {
    const submitted = SUBMITTED_DATES.map((serviceDate, index) => ({
        sessionIndex: index + 1 + (marker !== null && index >= 6 ? 1 : 0),
        serviceDate,
        locked: true,
        clientSignature: SIGNATURE,
    }));
    return {
        insertionMarker: marker,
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
    const mutate = jest.fn((url: string, request?: RequestInit) => {
        if (url.endsWith("/7/submit")) {
            context = {
                ...context,
                sessions: context.sessions.map((item) => item.sessionIndex === 7
                    ? { ...item, locked: true, clientSignature: SIGNATURE } : item),
            };
        }
        return json({ method: request?.method });
    });
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/link")) return json({ valid: true });
        if (url.endsWith("/context")) return json(context);
        if (url.endsWith("/verify")) return json({ ok: true });
        return mutate(url, init);
    });
    return { mutate, setMarker: (marker: string) => { context = serviceContext(marker); } };
}

async function openPage() {
    const result = render(<ServiceRecordPage />);
    await screen.findByText("overview");
    return result;
}

function dayCard(day: number, status: string) {
    return screen.getByRole("button", { name: new RegExp(`(?:^| )${day} ${status}$`) });
}

beforeEach(() => {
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
