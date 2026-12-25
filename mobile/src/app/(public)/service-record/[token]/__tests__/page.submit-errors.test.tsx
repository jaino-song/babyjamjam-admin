import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { MobileServiceRecordWizardProps } from "@/components/app/service-record/ServiceRecordWizard";
import ServiceRecordPage from "../page";

// The real ApprovalTwoButtonModal / NotificationOneButtonModal (Radix) are deliberately NOT mocked here.
jest.mock("next/navigation", () => ({ useParams: () => ({ token: "test-token" }) }));

jest.mock("@/hooks/useTokenBusinessDayCalendar", () => ({
    useTokenBusinessDayCalendar: () => ({
        calendar: { isBusinessDay: () => true, diffBusinessDays: () => 5 },
        ready: true,
        error: null,
        retry: jest.fn(),
    }),
}));
jest.mock("@/components/app/service-record/ServiceRecordWizard", () => ({
    MobileServiceRecordWizard: (props: MobileServiceRecordWizardProps) => (
        <div>
            <span data-testid="screen">{props.screen}</span>
            <span data-testid="phone-notice">{props.phoneNotice ?? ""}</span>
            <span data-testid="day-page">{props.day}:{props.pageIdx}</span>
            <span data-testid="busy">{String(props.busy)}</span>
            <span data-testid="editing">{String(props.editing)}</span>
            <span data-testid="signature">{props.clientSignature}</span>
            <span data-testid="draft">{JSON.stringify(props.draft)}</span>
            <button onClick={() => props.onOpenSubmitModal()}>open submit modal</button>
            <button onClick={() => void props.onSaveHeader()}>save header</button>
            <button onClick={() => props.onOpenDay(1)}>open day 1</button>
            <button onClick={() => props.onNextPage()}>next page</button>
            <button onClick={() => props.onFieldChange("notes", "테스트 수정 내용")}>change notes</button>
            <button onClick={() => props.onSignatureChange("data:image/png;base64,AAAA")}>draw signature</button>
            <button onClick={() => props.onPhoneChange("01012345678")}>type phone</button>
            <button onClick={() => void props.onSubmitPhone()}>verify phone</button>
            {props.slots?.submitModal}
            {props.slots?.errorNotification}
        </div>
    ),
}));

function jsonResponse(data: unknown, status = 200): Response {
    return { ok: status >= 200 && status < 300, status, json: async () => data } as Response;
}

const context = { totalSessions: 1, startDate: "2026-07-17", sessions: [], header: {} };

type Routes = Record<string, Response | (() => Response)>;

function installFetch(submit: Response | (() => Promise<Response>), routes: Routes = {}) {
    const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async (input) => {
        const url = String(input);
        const route = Object.entries(routes).find(([suffix]) => url.endsWith(suffix))?.[1];
        if (route) return typeof route === "function" ? route() : route;
        if (url.endsWith("/link")) return jsonResponse({ valid: true });
        if (url.endsWith("/context")) return jsonResponse(context);
        if (url.endsWith("/sessions/1/submit")) return typeof submit === "function" ? submit() : submit;
        return jsonResponse({}, 404);
    });
    global.fetch = fetchMock;
    return fetchMock;
}

const AUTH_NOTICE = "안전을 위해 휴대폰 번호를 다시 확인해 주세요.";
const AUTH_REQUIRED_MESSAGE = "로그인이 필요해요. 다시 로그인해 주세요.";

describe("service-record page submit errors", () => {
    beforeEach(() => {
        window.sessionStorage.clear();
        window.history.replaceState(null, "", "/service-record/test-token");
    });

    afterEach(() => jest.useRealTimers());

    async function submit() {
        const user = userEvent.setup();
        render(<ServiceRecordPage />);
        await waitFor(() => expect(screen.getByTestId("screen")).toHaveTextContent("overview"));
        await user.click(screen.getByRole("button", { name: "open day 1" }));
        await user.click(screen.getByRole("button", { name: "open submit modal" }));
        await user.click(await screen.findByRole("button", { name: "확인" }));
    }

    it("explains a REQUEST_CONFLICT (409) from the submit endpoint", async () => {
        installFetch(jsonResponse({ code: "REQUEST_CONFLICT" }, 409));
        await submit();
        expect(await screen.findByText("이미 처리되었거나 수정할 수 없는 상태예요.")).toBeInTheDocument();
    });

    it("keeps the generic message for an unregistered failure", async () => {
        installFetch(jsonResponse({}, 500));
        await submit();
        expect(await screen.findByText("제출에 실패했어요.")).toBeInTheDocument();
        expect(screen.queryByText("이미 처리되었거나 수정할 수 없는 상태예요.")).not.toBeInTheDocument();
    });

    it("keeps the generic header message when PUT /header answers with an unregistered failure", async () => {
        const fetchMock = installFetch(jsonResponse({}), { "/header": jsonResponse({}, 500) });
        const user = userEvent.setup();
        render(<ServiceRecordPage />);
        await waitFor(() => expect(screen.getByTestId("screen")).toHaveTextContent("overview"));
        await user.click(screen.getByRole("button", { name: "save header" }));

        const dialog = await screen.findByRole("dialog", { name: "요청을 완료하지 못했습니다." });
        expect(within(dialog).getByText("기본정보 저장에 실패했어요.")).toBeInTheDocument();
        expect(within(dialog).queryByText(/저장됐는지 확인하지 못했어요/)).not.toBeInTheDocument();
        expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
            "/api/service-record/test-token/link", "/api/service-record/test-token/context", "/api/service-record/test-token/header",
        ]);
    });

    it.each([false, true])("keeps a day and its input when submit gets no answer (editing: %s)", async (editing) => {
        jest.useFakeTimers();
        const submitReply = jest.fn<Promise<Response>, []>()
            .mockRejectedValueOnce(new TypeError("Failed to fetch"))
            .mockResolvedValue(jsonResponse({ ok: true }));
        const fetchMock = installFetch(submitReply, editing ? {
            "/context": jsonResponse({
                ...context,
                totalSessions: 2,
                sessions: [{ sessionIndex: 1, locked: true, serviceDate: "2026-07-17", clientSignature: "on-file" }],
            }),
        } : {});
        const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
        render(<ServiceRecordPage />);
        await waitFor(() => expect(screen.getByTestId("screen")).toHaveTextContent("overview"));
        await user.click(screen.getByRole("button", { name: "open day 1" }));
        expect(screen.getByTestId("screen")).toHaveTextContent("day");
        if (!editing) {
            await user.click(screen.getByRole("button", { name: "next page" }));
            await user.click(screen.getByRole("button", { name: "draw signature" }));
        }
        await user.click(screen.getByRole("button", { name: "change notes" }));
        const snapshot = () => ["screen", "day-page", "editing", "signature", "draft"]
            .map((id) => screen.getByTestId(id).textContent);
        const before = snapshot();
        expect(screen.getByTestId("editing")).toHaveTextContent(String(editing));
        expect(screen.getByTestId("draft")).toHaveTextContent("테스트 수정 내용");
        if (!editing) expect(screen.getByTestId("signature")).toHaveTextContent("data:image/png;base64,AAAA");
        const key = "daily-service-record-draft:test-token";
        const storedBefore = window.sessionStorage.getItem(key);
        if (!editing) expect(JSON.parse(storedBefore ?? "null")?.drafts?.[1]?.draft?.notes).toBe("테스트 수정 내용");

        await user.click(screen.getByRole("button", { name: "open submit modal" }));
        await user.click(await screen.findByRole("button", { name: "확인" }));
        const notification = await screen.findByRole("dialog", { name: "요청을 완료하지 못했습니다." });
        expect(within(notification).getByText("제출됐는지 확인하지 못했어요. 연결을 확인한 뒤 다시 제출해 주세요.")).toBeInTheDocument();
        await act(async () => { await jest.advanceTimersByTimeAsync(7000); });
        expect(screen.getByTestId("busy")).toHaveTextContent("false");
        expect(snapshot()).toEqual(before);
        expect(window.sessionStorage.getItem(key)).toBe(storedBefore);
        const link = "/api/service-record/test-token/link";
        const loadContext = "/api/service-record/test-token/context";
        const submitDay = "/api/service-record/test-token/sessions/1/submit";
        const requests = [link, loadContext, submitDay];
        expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(requests);
        expect(fetchMock.mock.calls[2]?.[1]?.method).toBe("POST");

        await user.click(within(notification).getByRole("button", { name: "확인" }));
        const confirmation = screen.getByRole("dialog", { name: "제출하시겠어요?" });
        const submitAgain = within(confirmation).getByRole("button", { name: "확인" });
        expect(submitAgain).toBeEnabled();
        if (editing) return;

        await user.click(submitAgain);
        await waitFor(() => expect(screen.getByTestId("screen")).toHaveTextContent("overview"));
        expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([...requests, submitDay, loadContext]);
        const firstBody = fetchMock.mock.calls[2]?.[1]?.body;
        expect(JSON.parse(String(firstBody))).toMatchObject({
            answers: { notes: "테스트 수정 내용" },
            clientSignature: "data:image/png;base64,AAAA",
        });
        expect(fetchMock.mock.calls[3]?.[1]).toEqual(expect.objectContaining({ method: "POST", body: firstBody }));
        expect(window.sessionStorage.getItem(key)).toBeNull();
        expect(screen.queryByText("제출하시겠어요?")).not.toBeInTheDocument();
    });

    it("keeps a 409 on the screen with no phone notice", async () => {
        installFetch(jsonResponse({ code: "REQUEST_CONFLICT" }, 409));
        await submit();
        expect(await screen.findByText("이미 처리되었거나 수정할 수 없는 상태예요.")).toBeInTheDocument();
        expect(screen.getByTestId("screen")).toHaveTextContent("day");
        expect(screen.getByTestId("phone-notice")).toBeEmptyDOMElement();
    });

    describe("a write refused for auth", () => {
        async function renderOverview() {
            const user = userEvent.setup();
            render(<ServiceRecordPage />);
            await waitFor(() => expect(screen.getByTestId("screen")).toHaveTextContent("overview"));
            expect(screen.getByTestId("phone-notice")).toBeEmptyDOMElement();
            return user;
        }

        async function expectSentToPhone() {
            await waitFor(() => expect(screen.getByTestId("screen")).toHaveTextContent("phone"));
            expect(screen.getByTestId("phone-notice")).toHaveTextContent(AUTH_NOTICE);
            expect(screen.queryByText(AUTH_REQUIRED_MESSAGE)).not.toBeInTheDocument();
        }

        it("sends a 401 on header save to the phone screen with the notice", async () => {
            installFetch(jsonResponse({}), { "/header": jsonResponse({ code: "AUTH_REQUIRED" }, 401) });
            const user = await renderOverview();
            await user.click(screen.getByRole("button", { name: "save header" }));
            await expectSentToPhone();
        });

        it("sends a 401 on submit to the phone screen with the notice and closes the submit modal", async () => {
            installFetch(jsonResponse({ code: "AUTH_REQUIRED" }, 401));
            await submit();
            await expectSentToPhone();
            expect(screen.queryByRole("button", { name: "확인" })).not.toBeInTheDocument();
        });

        it("sends a 403 on submit to the phone screen with the notice", async () => {
            installFetch(jsonResponse({ code: "FORBIDDEN" }, 403));
            await submit();
            await expectSentToPhone();
        });





        it("clears the notice once the caregiver verifies again", async () => {
            installFetch(jsonResponse({ code: "AUTH_REQUIRED" }, 401), { "/verify": jsonResponse({ ok: true }) });
            const user = userEvent.setup();
            render(<ServiceRecordPage />);
            await waitFor(() => expect(screen.getByTestId("screen")).toHaveTextContent("overview"));
            await user.click(screen.getByRole("button", { name: "open day 1" }));
            await user.click(screen.getByRole("button", { name: "open submit modal" }));
            await user.click(await screen.findByRole("button", { name: "확인" }));
            await expectSentToPhone();

            await user.click(screen.getByRole("button", { name: "type phone" }));
            await user.click(screen.getByRole("button", { name: "verify phone" }));
            await waitFor(() => expect(screen.getByTestId("screen")).toHaveTextContent("overview"));
            expect(screen.getByTestId("phone-notice")).toBeEmptyDOMElement();
        });

        it("keeps a stored new-day draft across the round trip", async () => {
            const key = "daily-service-record-draft:test-token";
            window.sessionStorage.setItem(key, JSON.stringify({ day: 1, pageIdx: 2, draft: { notes: "keep me" } }));
            installFetch(jsonResponse({ code: "AUTH_REQUIRED" }, 401), { "/verify": jsonResponse({ ok: true }) });
            const user = userEvent.setup();
            render(<ServiceRecordPage />);
            await waitFor(() => expect(screen.getByTestId("screen")).toHaveTextContent("overview"));
            await user.click(screen.getByRole("button", { name: "open day 1" }));
            await waitFor(() => expect(screen.getByTestId("screen")).toHaveTextContent("day"));
            await user.click(screen.getByRole("button", { name: "open submit modal" }));
            await user.click(await screen.findByRole("button", { name: "확인" }));
            await expectSentToPhone();
            expect(JSON.parse(window.sessionStorage.getItem(key) ?? "null")?.drafts?.[1]?.draft?.notes).toBe("keep me");

            await user.click(screen.getByRole("button", { name: "type phone" }));
            await user.click(screen.getByRole("button", { name: "verify phone" }));
            await waitFor(() => expect(screen.getByTestId("screen")).toHaveTextContent("overview"));
            expect(JSON.parse(window.sessionStorage.getItem(key) ?? "null")?.drafts?.[1]?.draft?.notes).toBe("keep me");
        });
    });
});
