import {
    CONTRACT_REVIEW_EDIT_COPY,
    CONTRACT_REVIEW_EDIT_MESSAGES,
    createProblemDetails,
    type ProblemCode,
    type ProblemError,
} from "@babyjamjam/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AxiosError, AxiosHeaders } from "axios";
import { Fragment, StrictMode, type ComponentType, type ReactNode } from "react";

import { eformsignApi } from "@/services/api";

import { ContractReviewEditPane } from "../ContractReviewEditPane";

const mockToast = jest.fn();
jest.mock("@/hooks/use-toast", () => ({
    useToast: () => ({ toast: mockToast }),
}));

jest.mock("@/hooks/useBusinessDayCalendar", () => ({
    useBusinessDayCalendar: () => ({ calendar: jest.requireActual("@/lib/date/business-days").KR_BUILTIN_CALENDAR }),
}));

jest.mock("@/services/api", () => ({
    eformsignApi: {
        getContractReviewEdit: jest.fn(),
        saveContractReviewEdit: jest.fn(),
    },
}));

const read = eformsignApi.getContractReviewEdit as jest.Mock;
const save = eformsignApi.saveContractReviewEdit as jest.Mock;

const VALUES = {
    serviceCost: "1000000",
    governmentSupport: "600000",
    selfPayment: "400000",
    contractStartDate: "2026-12-01",
    contractEndDate: "2026-12-14",
    provider1Name: "이전이름",
    provider1Contact: "010-0000-0000",
};

const BASE = "mobile_test_review-edit_pane";
const FORM = `${BASE}_body_form`;

function axiosProblem(code: ProblemCode, errors?: ProblemError[]): AxiosError {
    const problem = createProblemDetails({
        code,
        requestId: "req-test-1",
        ...(errors ? { errors } : {}),
    });
    return new AxiosError("failed", "ERR_BAD_RESPONSE", undefined, undefined, {
        status: problem.status,
        statusText: String(problem.status),
        headers: {},
        config: { headers: new AxiosHeaders() },
        data: problem,
    });
}

const onClose = jest.fn();
const onDocumentChanged = jest.fn();
const onSavingChange = jest.fn();

function renderSheet(Wrapper: ComponentType<{ children: ReactNode }> = Fragment) {
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    return render(
        <Wrapper>
        <QueryClientProvider client={queryClient}>
            <ContractReviewEditPane
                data-component={BASE}
                documentId="doc-1"
                opening={1}
                onSavingChange={onSavingChange}
                onClose={onClose}
                onDocumentChanged={onDocumentChanged}
            />
        </QueryClientProvider>
        </Wrapper>,
    );
}

const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) => fireEvent.change(input(label), { target: { value } });
const saveButton = () => screen.getByRole("button", { name: /^저장/ });
const byDataComponent = (value: string) => document.querySelector(`[data-component="${value}"]`);

async function openLoaded(values: Record<string, string> = VALUES) {
    read.mockResolvedValue({ revision: 11, values });
    renderSheet();
    await screen.findByLabelText("서비스 비용");
}

beforeEach(() => {
    jest.clearAllMocks();
    read.mockReset();
    save.mockReset();
    save.mockResolvedValue({ ok: true });
});

afterEach(cleanup);

describe("loading the document", () => {
    it("shows a loading state with save disabled, then only the fields the document has", async () => {
        let resolve: (value: unknown) => void = () => undefined;
        read.mockReturnValue(new Promise((done) => { resolve = done; }));
        renderSheet();

        expect(byDataComponent(`${BASE}_body_loading`)).not.toBeNull();
        expect(saveButton()).toBeDisabled();

        resolve({ revision: 11, values: VALUES });

        expect(await screen.findByLabelText("서비스 비용")).toHaveValue("1,000,000");
        expect(input("계약 시작일")).toHaveValue("2026-12-01");
        expect(input("제공인력 1 성명")).toHaveValue("이전이름");
        expect(screen.queryByLabelText("서비스 기간")).not.toBeInTheDocument();
        expect(screen.queryByLabelText("제공인력 2 성명")).not.toBeInTheDocument();
        expect(screen.getByText(/앱에 저장된 고객 정보는 바뀌지 않습니다/))
            .toBeInTheDocument();
        expect(read).toHaveBeenCalledWith("doc-1");
        expect(saveButton()).toBeDisabled();
    });

    it("offers a retry when the read fails", async () => {
        read.mockRejectedValueOnce(new AxiosError("offline", "ERR_NETWORK"));
        read.mockResolvedValueOnce({ revision: 11, values: VALUES });
        renderSheet();

        expect(await screen.findByText("문서 값을 불러오지 못했습니다")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: /다시/ }));

        expect(await screen.findByLabelText("서비스 비용")).toBeInTheDocument();
        expect(read).toHaveBeenCalledTimes(2);
    });

    it("says so when the document is no longer at the review step", async () => {
        read.mockRejectedValue(axiosProblem("REQUEST_CONFLICT"));
        renderSheet();

        expect(await screen.findByText("지금은 검토 단계가 아니어서 수정할 수 없습니다")).toBeInTheDocument();
        expect(saveButton()).toBeDisabled();
    });
});

describe("validation at the field", () => {
    it("shows the sum mismatch without recomputing the other amounts, and sends nothing", async () => {
        await openLoaded();

        type("서비스 비용", "1,200,000");

        expect(byDataComponent(`${FORM}_field-service-cost_error`)).toHaveTextContent(
            CONTRACT_REVIEW_EDIT_MESSAGES.amountSum,
        );
        expect(input("정부지원금")).toHaveValue("600,000");
        expect(input("본인부담금")).toHaveValue("400,000");
        fireEvent.click(saveButton());
        expect(save).not.toHaveBeenCalled();
    });

    it("requires a real date, and an end date on or after the start date", async () => {
        await openLoaded();

        type("계약 시작일", "20260230");
        fireEvent.click(saveButton());
        expect(byDataComponent(`${FORM}_field-contract-start-date_error`)).toHaveTextContent(
            CONTRACT_REVIEW_EDIT_MESSAGES.date,
        );

        type("계약 시작일", "20261220");
        expect(byDataComponent(`${FORM}_field-contract-start-date_error`)).toHaveTextContent(
            CONTRACT_REVIEW_EDIT_MESSAGES.dateOrder,
        );
        fireEvent.click(saveButton());
        expect(save).not.toHaveBeenCalled();
    });

    it("does not offer clearing a value", async () => {
        await openLoaded();

        type("제공인력 1 성명", "");
        fireEvent.click(saveButton());

        expect(byDataComponent(`${FORM}_field-provider-1-name_error`)).toHaveTextContent(
            CONTRACT_REVIEW_EDIT_MESSAGES.required,
        );
        expect(save).not.toHaveBeenCalled();
    });

    it("shows the server's field errors at their fields until the field is edited", async () => {
        save.mockRejectedValue(
            axiosProblem("VALIDATION_FAILED", [
                { pointer: "/changes/provider1Contact", code: "INVALID_FORMAT", detail: "x", location: "body" },
            ]),
        );
        await openLoaded();

        type("제공인력 1 연락처", "010-1111-2222");
        fireEvent.click(saveButton());

        await waitFor(() =>
            expect(byDataComponent(`${FORM}_field-provider-1-contact_error`)).toHaveTextContent(
                CONTRACT_REVIEW_EDIT_MESSAGES.phone,
            ),
        );
        expect(input("제공인력 1 연락처")).toHaveValue("010-1111-2222");
        type("제공인력 1 연락처", "010-1111-3333");
        expect(byDataComponent(`${FORM}_field-provider-1-contact_error`)).toBeNull();
    });
});

describe("leading and trailing spaces", () => {
    it("does not treat them as a change", async () => {
        await openLoaded();

        type("제공인력 1 성명", "  이전이름 ");
        type("제공인력 1 연락처", "010-0000-0000 ");

        expect(saveButton()).toBeDisabled();
        fireEvent.submit(byDataComponent(FORM)!);
        expect(save).not.toHaveBeenCalled();
    });

    it("sends a real change without them", async () => {
        await openLoaded();

        type("제공인력 1 성명", "  새이름 ");
        fireEvent.click(saveButton());

        await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
        expect(save).toHaveBeenCalledWith("doc-1", { revision: 11, changes: { provider1Name: "새이름" } });
    });

    it("still refuses a value of spaces only", async () => {
        await openLoaded();

        type("제공인력 1 성명", "   ");
        fireEvent.click(saveButton());

        expect(byDataComponent(`${FORM}_field-provider-1-name_error`)).toHaveTextContent(
            CONTRACT_REVIEW_EDIT_MESSAGES.required,
        );
        expect(save).not.toHaveBeenCalled();
    });
});

// 검토 필요 opens one business day before the end date, so a later end date can close it again.
describe("an end date that leaves the review window", () => {
    const warning = () => byDataComponent(`${FORM}_field-contract-end-date_warning`);
    const WARNING =
        "이 종료일로 저장하면 서명 완료로 돌아가고, 새 종료일의 검토 기간(종료일 1영업일 전부터)이 될 때까지 여기에서 다시 수정할 수 없습니다.";

    beforeEach(() => {
        jest.useFakeTimers({ advanceTimers: true, now: new Date("2026-12-29T03:00:00.000Z") });
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it("warns at the field before saving, still saves, and says what the card will show", async () => {
        await openLoaded();
        expect(warning()).toBeNull();

        type("계약 종료일", "2027-03-15");

        expect(warning()).toHaveTextContent(WARNING);
        expect(input("계약 종료일").getAttribute("aria-describedby")?.split(" ")).toContain(warning()!.id);
        fireEvent.click(saveButton());
        await waitFor(() => expect(onClose).toHaveBeenCalled());
        expect(save).toHaveBeenCalledWith("doc-1", { revision: 11, changes: { contractEndDate: "2027-03-15" } });
        expect(mockToast).toHaveBeenCalledWith({
            variant: "success",
            description: "문서를 수정했습니다. 새 종료일의 검토 기간이 될 때까지 서명 완료로 표시됩니다.",
        });
    });

    it("says nothing when the new end date keeps the window open", async () => {
        await openLoaded();

        type("계약 종료일", "2026-12-30");

        expect(warning()).toBeNull();
        fireEvent.click(saveButton());
        await waitFor(() => expect(onClose).toHaveBeenCalled());
        expect(mockToast).toHaveBeenCalledWith({ variant: "success", description: "문서를 수정했습니다." });
    });

    it("shows the server's refusal of a year without holiday data at the field", async () => {
        save.mockRejectedValue(axiosProblem("VALIDATION_FAILED", [
            { pointer: "/changes/contractEndDate", code: "OUT_OF_RANGE", detail: "invalid", location: "body" },
        ]));
        await openLoaded();

        type("계약 종료일", "2062-12-14");
        fireEvent.click(saveButton());

        await waitFor(() => expect(byDataComponent(`${FORM}_field-contract-end-date_error`))
            .toHaveTextContent("휴일 정보가 없는 연도의 날짜라 저장할 수 없습니다."));
        expect(warning()).toBeNull();
    });
});

// Completion writes the end date again, taken from the client record when it has one: into
// 계약 종료일, and into the end of 서비스 기간 when that is written as two dates.
describe("an end date that completion writes again", () => {
    const note = () => byDataComponent(`${FORM}_field-contract-end-date_completion-note`);

    it("says at the field that the client record must change too", async () => {
        await openLoaded();
        expect(note()).toBeNull();

        type("계약 종료일", "2026-12-15");

        expect(note()).toHaveTextContent(
            "계약을 완료할 때는 고객 정보의 종료일이 계약 종료일과, 두 날짜로 적힌 서비스 기간의 끝날짜에 들어갈 수 있으니 고객 정보의 종료일도 같게 바꿔 주세요.",
        );
        expect(input("계약 종료일").getAttribute("aria-describedby")?.split(" ")).toContain(note()!.id);
    });

    it("says nothing about fields that completion leaves alone", async () => {
        await openLoaded();

        type("제공인력 1 성명", "새이름");
        type("계약 시작일", "2026-12-02");

        expect(document.querySelector('[data-component$="_completion-note"]')).toBeNull();
    });

    const allNotes = () => document.querySelectorAll('[data-component$="_completion-note"]');
    const periodNote = () => byDataComponent(`${FORM}_field-service-period_completion-note`);
    const WITH_PERIOD = { ...VALUES, servicePeriod: "2026-12-01 ~ 2026-12-14" };

    it("says it at 서비스 기간 when only that is changed", async () => {
        await openLoaded(WITH_PERIOD);

        type("서비스 기간", "2026-12-01 ~ 2026-12-15");

        expect(allNotes()).toHaveLength(1);
        expect(periodNote()).toHaveTextContent("고객 정보의 종료일도 같게 바꿔 주세요.");
        expect(input("서비스 기간").getAttribute("aria-describedby")?.split(" ")).toContain(periodNote()!.id);
    });

    it("says it once, at 계약 종료일, when both are changed", async () => {
        await openLoaded(WITH_PERIOD);
        type("서비스 기간", "2026-12-01 ~ 2026-12-15");

        type("계약 종료일", "2026-12-15");

        expect(allNotes()).toHaveLength(1);
        expect(note()).not.toBeNull();
        expect(periodNote()).toBeNull();
    });
});

// Nothing derives 서비스 기간 from the contract dates, so a date change asks the user to look at it.
describe("a contract date changed while 서비스 기간 is not", () => {
    const WITH_PERIOD = { ...VALUES, servicePeriod: "2026-12-01 ~ 2026-12-14" };
    const hint = () => byDataComponent(`${FORM}_field-service-period_check-note`);
    const HINT = "계약 날짜를 바꿨으니 서비스 기간도 맞는지 확인해 주세요.";

    it.each([
        ["계약 시작일", "2026-12-02", "contractStartDate"],
        ["계약 종료일", "2026-12-15", "contractEndDate"],
    ])("hints at the 서비스 기간 field when %s changes, and still saves", async (label, value, key) => {
        await openLoaded(WITH_PERIOD);
        expect(hint()).toBeNull();

        type(label, value);

        expect(hint()?.textContent).toBe(HINT);
        expect(input("서비스 기간").getAttribute("aria-describedby")?.split(" ")).toContain(hint()!.id);
        expect(saveButton()).toBeEnabled();
        fireEvent.click(saveButton());
        await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
        expect(save).toHaveBeenCalledWith("doc-1", { revision: 11, changes: { [key]: value } });
    });

    it("drops the hint once 서비스 기간 is changed, and surrounding spaces are not a change", async () => {
        await openLoaded(WITH_PERIOD);
        type("계약 시작일", "2026-12-02");

        type("서비스 기간", " 2026-12-01 ~ 2026-12-14 ");
        expect(hint()).not.toBeNull();

        type("서비스 기간", "2026-12-02 ~ 2026-12-14");
        expect(hint()).toBeNull();
        expect(input("서비스 기간").getAttribute("aria-describedby")?.split(" ")).toEqual([
            byDataComponent(`${FORM}_field-service-period_completion-note`)!.id,
        ]);
    });

    it("drops the hint once the dates go back", async () => {
        await openLoaded(WITH_PERIOD);
        type("계약 종료일", "2026-12-15");

        type("계약 종료일", "2026-12-14");

        expect(hint()).toBeNull();
    });

    it("says nothing when the document has no 서비스 기간", async () => {
        await openLoaded();

        type("계약 시작일", "2026-12-02");
        type("계약 종료일", "2026-12-15");

        expect(screen.queryByText(HINT)).toBeNull();
    });
});

describe("saving", () => {
    it("sends only the changed values with the revision, then toasts, refreshes and closes", async () => {
        await openLoaded();

        type("서비스 비용", "1100000");
        type("본인부담금", "500000");
        type("제공인력 1 성명", "새이름");
        type("계약 종료일", "2026-12-14");
        fireEvent.click(saveButton());

        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
        expect(save).toHaveBeenCalledWith("doc-1", {
            revision: 11,
            changes: { serviceCost: "1100000", selfPayment: "500000", provider1Name: "새이름" },
        });
        expect(mockToast).toHaveBeenCalledWith({ variant: "success", description: "문서를 수정했습니다." });
        expect(onDocumentChanged).toHaveBeenCalled();
    });

    it("locks the form while pending, reports it, and sends one request", async () => {
        let resolve: (value: unknown) => void = () => undefined;
        save.mockReturnValue(new Promise((done) => { resolve = done; }));
        await openLoaded();
        type("제공인력 1 성명", "새이름");

        const form = byDataComponent(FORM) as HTMLFormElement;
        fireEvent.submit(form);
        fireEvent.submit(form);

        expect(await screen.findByText(/최대 1분/)).toBeInTheDocument();
        expect(input("제공인력 1 성명")).toBeDisabled();
        expect(saveButton()).toBeDisabled();
        expect(screen.getByRole("button", { name: "취소" })).toBeDisabled();
        expect(onSavingChange).toHaveBeenLastCalledWith(true);
        expect(onClose).not.toHaveBeenCalled();
        expect(save).toHaveBeenCalledTimes(1);

        resolve({ ok: true });
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(onSavingChange).toHaveBeenLastCalledWith(false));
    });

    it("keeps the typed values through a conflict and saves them against the reloaded revision", async () => {
        save.mockRejectedValueOnce(axiosProblem("REQUEST_STALE"));
        await openLoaded();
        type("제공인력 1 성명", "새이름");
        fireEvent.click(saveButton());

        expect(await screen.findByText(CONTRACT_REVIEW_EDIT_MESSAGES.stale)).toBeInTheDocument();
        expect(input("제공인력 1 성명")).toHaveValue("새이름");
        expect(saveButton()).toBeDisabled();

        read.mockResolvedValue({ revision: 12, values: { ...VALUES, serviceCost: "1300000" } });
        fireEvent.click(screen.getByRole("button", { name: "다시 불러오기" }));

        await waitFor(() => expect(input("서비스 비용")).toHaveValue("1,300,000"));
        expect(input("제공인력 1 성명")).toHaveValue("새이름");
        await waitFor(() => expect(saveButton()).toBeEnabled());
        fireEvent.click(saveButton());
        await waitFor(() => expect(onClose).toHaveBeenCalled());
        expect(save).toHaveBeenLastCalledWith("doc-1", { revision: 12, changes: { provider1Name: "새이름" } });
    });

    it.each([
        ["an unconfirmed result", axiosProblem("DISPATCH_UNCERTAIN")],
        ["no response", new AxiosError("timeout", "ECONNABORTED")],
        ["an unrecognised failure", new AxiosError("failed", "ERR_BAD_RESPONSE")],
    ])("reports %s as not confirmed, never as success", async (_label, failure) => {
        save.mockRejectedValue(failure);
        await openLoaded();
        type("제공인력 1 성명", "새이름");
        fireEvent.click(saveButton());

        expect(await screen.findByText(CONTRACT_REVIEW_EDIT_MESSAGES.unconfirmed)).toBeInTheDocument();
        expect(input("제공인력 1 성명")).toHaveValue("새이름");
        expect(mockToast).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
        expect(onDocumentChanged).toHaveBeenCalled();
        expect(screen.getByRole("button", { name: "다시 불러오기" })).toBeInTheDocument();
    });

    it.each([
        ["DOCUMENT_FINALIZE_IN_PROGRESS" as const, CONTRACT_REVIEW_EDIT_MESSAGES.busy],
        ["REQUEST_CONFLICT" as const, CONTRACT_REVIEW_EDIT_MESSAGES.notEditable],
        ["DEPENDENCY_UNAVAILABLE" as const, CONTRACT_REVIEW_EDIT_MESSAGES.notSaved],
    ])("keeps the typed values after %s", async (code, message) => {
        save.mockRejectedValue(axiosProblem(code));
        await openLoaded();
        type("제공인력 1 성명", "새이름");
        fireEvent.click(saveButton());

        expect(await screen.findByText(new RegExp(message.replace(/\./g, "\\.")))).toBeInTheDocument();
        expect(input("제공인력 1 성명")).toHaveValue("새이름");
        await waitFor(() => expect(saveButton()).toBeEnabled());
    });
});

describe("on a phone", () => {
    it("asks for the right keyboard and keeps inputs and buttons at touch size", async () => {
        await openLoaded();

        expect(input("서비스 비용")).toHaveAttribute("inputmode", "numeric");
        expect(input("계약 시작일")).toHaveAttribute("inputmode", "numeric");
        expect(input("제공인력 1 연락처")).toHaveAttribute("inputmode", "tel");
        // 16px text in a 44px box: iOS does not zoom the page on focus.
        for (const element of [input("서비스 비용"), input("제공인력 1 성명")]) {
            expect(element).toHaveClass("h-[44px]", "text-base");
        }
        expect(saveButton()).toHaveClass("h-11");
        expect(screen.getByRole("button", { name: "취소" })).toHaveClass("h-11");
    });

    it("scrolls the fields and keeps save and cancel outside the scroll area", async () => {
        await openLoaded();

        const body = byDataComponent(`${BASE}_body`)!;
        expect(body).toHaveClass("overflow-y-auto", "min-h-0", "flex-1");
        expect(body.contains(saveButton())).toBe(false);
        expect(byDataComponent(`${BASE}_footer`)!.contains(saveButton())).toBe(true);
    });

    it("leaves the back control to the sheet header: nothing sits above the scroll area", async () => {
        await openLoaded();

        expect(screen.queryByRole("dialog")).toBeNull();
        expect(screen.queryByRole("button", { name: "계약 상세로 돌아가기" })).toBeNull();
        expect(byDataComponent(BASE)!.firstElementChild).toBe(byDataComponent(`${BASE}_body`));
    });

    it("goes back from 취소 when nothing is being saved", async () => {
        await openLoaded();

        fireEvent.click(screen.getByRole("button", { name: "취소" }));

        expect(onClose).toHaveBeenCalledTimes(1);
        expect(onClose.mock.calls[0]).toEqual([]);
    });
});

describe("the title and the notice", () => {
    const expectTitleAndNoticeAtTopOfScrollArea = () => {
        const title = screen.getByRole("heading", { level: 2, name: "문서 수정" });
        const notice = byDataComponent(`${BASE}_body_notice`)!;
        expect(title).toHaveAttribute("data-component", `${BASE}_body_title`);
        expect(Array.from(byDataComponent(`${BASE}_body`)!.children).slice(0, 2)).toEqual([title, notice]);
        expect(notice.tagName).toBe("P");
        expect(notice).toHaveTextContent(CONTRACT_REVIEW_EDIT_COPY.notice);
    };

    it("scroll with the fields, at the top", async () => {
        await openLoaded();

        expectTitleAndNoticeAtTopOfScrollArea();
        expect(byDataComponent(FORM)).not.toBeNull();
    });

    it("are there while the document loads", () => {
        read.mockReturnValue(new Promise(() => undefined));
        renderSheet();

        expectTitleAndNoticeAtTopOfScrollArea();
    });

    it("are there when the read fails", async () => {
        read.mockRejectedValue(new AxiosError("offline", "ERR_NETWORK"));
        renderSheet();
        await screen.findByText("문서 값을 불러오지 못했습니다");

        expectTitleAndNoticeAtTopOfScrollArea();
    });

    it("are there when the document has no editable field", async () => {
        read.mockResolvedValue({ revision: 11, values: {} });
        renderSheet();
        await screen.findByText(CONTRACT_REVIEW_EDIT_COPY.noFields);

        expectTitleAndNoticeAtTopOfScrollArea();
    });
});

describe("what going back after a save says about the review window", () => {
    it.each([
        ["an end date that leaves it", "2027-03-15", true],
        ["no new end date", undefined, false],
    ])("after %s", async (_label, endDate, leavesReview) => {
        await openLoaded();
        type("제공인력 1 성명", "새이름");
        if (endDate) type("계약 종료일", endDate);
        fireEvent.click(saveButton());

        await waitFor(() => expect(onClose).toHaveBeenCalledWith(leavesReview));
    });
});

// A save is pressed at the bottom of the scrolled body, and what it says is at the top or far up.
describe("bringing the result of 저장 into view", () => {
    const scrollIntoView = jest.fn();
    const scrolled = () => scrollIntoView.mock.contexts as Element[];
    const fieldBox = (slug: string) => byDataComponent(`${FORM}_field-${slug}`)!;

    beforeEach(() => {
        scrollIntoView.mockReset();
        Element.prototype.scrollIntoView = scrollIntoView;
    });

    afterEach(() => {
        delete (Element.prototype as Partial<Element>).scrollIntoView;
    });

    it("shows the pending text when the save starts", async () => {
        save.mockReturnValue(new Promise(() => undefined));
        await openLoaded();
        type("제공인력 1 성명", "새이름");
        fireEvent.click(saveButton());

        const pending = await screen.findByText(/최대 1분/);
        await waitFor(() => expect(scrolled()).toContain(pending));
        expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
        expect(input("제공인력 1 성명")).toHaveValue("새이름");
    });

    it("shows a general failure once, as an alert that does not also take focus", async () => {
        save.mockRejectedValue(new AxiosError("timeout", "ECONNABORTED"));
        await openLoaded();
        type("제공인력 1 성명", "새이름");
        fireEvent.click(saveButton());

        const message = await screen.findByText(CONTRACT_REVIEW_EDIT_MESSAGES.unconfirmed);
        await waitFor(() => expect(scrolled()).toContain(message));
        expect(scrolled().filter((element) => element === message)).toHaveLength(1);
        expect(screen.getAllByRole("alert")).toEqual([message]);
        expect(document.activeElement).not.toBe(message);
        expect(input("제공인력 1 성명")).toHaveValue("새이름");
    });

    it("shows the same failure again when the next save fails too", async () => {
        save.mockRejectedValue(axiosProblem("DOCUMENT_FINALIZE_IN_PROGRESS"));
        await openLoaded();
        type("제공인력 1 성명", "새이름");
        fireEvent.click(saveButton());
        await screen.findByText(CONTRACT_REVIEW_EDIT_MESSAGES.busy);
        await waitFor(() => expect(saveButton()).toBeEnabled());
        scrollIntoView.mockClear();

        fireEvent.click(saveButton());

        await waitFor(() => expect(scrolled()).toContain(screen.getByText(CONTRACT_REVIEW_EDIT_MESSAGES.busy)));
    });

    it("focuses the first field with an error on 저장, every time it is pressed", async () => {
        await openLoaded();
        type("제공인력 1 성명", "");
        type("서비스 비용", "1200000");

        fireEvent.click(saveButton());

        await waitFor(() => expect(input("서비스 비용")).toHaveFocus());
        expect(scrolled()).toContain(fieldBox("service-cost"));
        expect(scrolled()).not.toContain(fieldBox("provider-1-name"));

        input("제공인력 1 성명").focus();
        fireEvent.click(saveButton());

        await waitFor(() => expect(input("서비스 비용")).toHaveFocus());
        expect(save).not.toHaveBeenCalled();
    });

    it("focuses the field the server refused, once it can take focus again", async () => {
        save.mockRejectedValue(axiosProblem("VALIDATION_FAILED", [
            { pointer: "/changes/provider1Contact", code: "INVALID_FORMAT", detail: "x", location: "body" },
        ]));
        await openLoaded();
        type("제공인력 1 연락처", "010-1111-2222");
        fireEvent.click(saveButton());

        await waitFor(() => expect(input("제공인력 1 연락처")).toHaveFocus());
        expect(input("제공인력 1 연락처")).toBeEnabled();
        expect(scrolled()).toContain(fieldBox("provider-1-contact"));
        expect(scrolled()).not.toContain(screen.getByText(CONTRACT_REVIEW_EDIT_MESSAGES.invalid));

        // Typing clears the field error; it must not move the view again.
        scrollIntoView.mockClear();
        type("제공인력 1 연락처", "010-1111-3333");
        expect(scrollIntoView).not.toHaveBeenCalled();
    });

    it("shows the general message when the server names no field on screen", async () => {
        save.mockRejectedValue(axiosProblem("VALIDATION_FAILED", [
            { pointer: "/changes/unknown", code: "INVALID_FORMAT", detail: "x", location: "body" },
        ]));
        await openLoaded();
        type("제공인력 1 성명", "새이름");
        fireEvent.click(saveButton());

        const message = await screen.findByText(CONTRACT_REVIEW_EDIT_MESSAGES.invalid);
        await waitFor(() => expect(scrolled()).toContain(message));
    });
});

describe("leaving the screen while a save runs", () => {
    const UNCONFIRMED = "문서 수정 결과를 확인하지 못했습니다. 계약서를 열어 내용을 확인해 주세요.";

    async function startSave(Wrapper?: ComponentType<{ children: ReactNode }>) {
        let fail: (error: unknown) => void = () => undefined;
        save.mockReturnValue(new Promise((_done, reject) => { fail = reject; }));
        read.mockResolvedValue({ revision: 11, values: VALUES });
        renderSheet(Wrapper);
        await screen.findByLabelText("서비스 비용");
        type("제공인력 1 성명", "새이름");
        fireEvent.click(saveButton());
        await waitFor(() => expect(save).toHaveBeenCalled());
        return (error: unknown) => fail(error);
    }

    it.each([
        ["an uncertain result", () => new AxiosError("timeout", "ECONNABORTED"), UNCONFIRMED],
        ["a refusal", () => axiosProblem("DOCUMENT_FINALIZE_IN_PROGRESS"), /^문서 수정 내용을 저장하지 않았습니다\. /],
        [
            "server field errors",
            () => axiosProblem("VALIDATION_FAILED", [
                { pointer: "/changes/provider1Name", code: "INVALID_FORMAT", detail: "x", location: "body" },
            ]),
            /^문서 수정 내용을 저장하지 않았습니다\. /,
        ],
    ])("tells %s as an error toast once the form is gone", async (_label, error, expected) => {
        const fail = await startSave();
        cleanup();

        fail(error());

        await waitFor(() => expect(mockToast).toHaveBeenCalledTimes(1));
        expect(mockToast).toHaveBeenCalledWith({
            variant: "destructive",
            description: typeof expected === "string" ? expected : expect.stringMatching(expected),
        });
    });

    it("releases the host's hold on the sheet when the view goes away", async () => {
        save.mockReturnValue(new Promise(() => undefined));
        read.mockResolvedValue({ revision: 11, values: VALUES });
        const view = renderSheet();
        await screen.findByLabelText("서비스 비용");
        type("제공인력 1 성명", "새이름");
        fireEvent.click(saveButton());
        await waitFor(() => expect(onSavingChange).toHaveBeenLastCalledWith(true));

        view.unmount();

        expect(onSavingChange).toHaveBeenLastCalledWith(false);
    });

    it("adds no toast while the form is shown, also under StrictMode", async () => {
        const fail = await startSave(StrictMode);

        fail(new AxiosError("timeout", "ECONNABORTED"));

        await screen.findByText(CONTRACT_REVIEW_EDIT_MESSAGES.unconfirmed);
        expect(mockToast).not.toHaveBeenCalled();
    });

    it("still tells the result under StrictMode once the form is gone", async () => {
        const fail = await startSave(StrictMode);
        cleanup();

        fail(new AxiosError("timeout", "ECONNABORTED"));

        await waitFor(() => expect(mockToast).toHaveBeenCalledWith({ variant: "destructive", description: UNCONFIRMED }));
    });
});
