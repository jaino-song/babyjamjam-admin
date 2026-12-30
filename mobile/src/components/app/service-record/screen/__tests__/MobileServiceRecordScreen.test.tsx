import { GUIDE_SLIDES } from "../../guide/guideSlides";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DEFAULT_DAILY_ANSWERS } from "@babyjamjam/service-record-ui";

import { MobileServiceRecordScreen, type MobileServiceRecordScreenProps } from "../MobileServiceRecordScreen";

// jsdom has no canvas: a stand-in for the signature pad.
jest.mock("@/components/app/service-record/SignaturePad", () => ({
    SignaturePad: () => <div>서명 입력</div>,
}));

const ROOT = "mobile_service-record_wizard";
const q = (suffix: string) => document.querySelector(`[data-component="${ROOT}_${suffix}"]`);

const makeProps = (overrides: Partial<MobileServiceRecordScreenProps> = {}): MobileServiceRecordScreenProps => ({
    "data-component": ROOT, screen: "overview", phone: "", phoneError: null,
    // A saved header: with `header: null` the how-to guide opens over the service step (see "how-to guide" below).
    context: { totalSessions: 3, startDate: "2026-09-21", header: {}, sessions: [], org: { name: "테스트 기관" } },
    header: {}, day: 1, pageIdx: 0, draft: { ...DEFAULT_DAILY_ANSWERS }, editing: false, clientSignature: null,
    busy: false, isRecordFinalized: false, lockedDays: new Set<number>(), nextOpenDay: () => 1,

    defaultDate: () => "2026-09-21", onServiceDateChange: jest.fn(), onFieldChange: jest.fn(),
    onPhoneChange: jest.fn(), onSubmitPhone: jest.fn(), onBack: jest.fn(), onHeaderChange: jest.fn(),
    onDeliveryTypeChange: jest.fn(), onSaveHeader: jest.fn(), onOpenDay: jest.fn(),

    onToggleMulti: jest.fn(), onSignatureChange: jest.fn(), onNextPage: jest.fn(),
    onOpenSubmitModal: jest.fn(), onEditSection: jest.fn(), ...overrides,
});

describe("service-record button appearance after shared Button changes", () => {
    it.each<[MobileServiceRecordScreenProps["screen"], number, string]>([
        ["phone", 0, "확인하기"],
        ["service", 0, "다음"],
        ["day", 0, "다음"],
        ["day", 1, "다음"],
        ["day", 2, "다음"],
        ["day", 3, "확인"],
    ])("keeps the %s step's page %i primary action 46px high", (step, pageIdx, label) => {
        render(<MobileServiceRecordScreen {...makeProps({ screen: step, pageIdx })} />);

        expect(screen.getByRole("button", { name: label })).toHaveClass("h-[46px]", "rounded-full");
    });

    it.each<[MobileServiceRecordScreenProps["screen"], number]>([
        ["service", 0],
        ["day", 0],
        ["day", 1],
        ["day", 2],
        ["day", 3],
    ])("keeps the %s step's page %i back button rounded with a 16px radius", (step, pageIdx) => {
        render(<MobileServiceRecordScreen {...makeProps({ screen: step, pageIdx })} />);

        const back = screen.getByRole("button", { name: "이전" });
        expect(back).toHaveClass("rounded-2xl");
        expect(back).not.toHaveClass("rounded-full");
    });

    it("keeps the overview help radius and the flexible action's minimum height", () => {
        render(<MobileServiceRecordScreen {...makeProps()} />);

        expect(screen.getByRole("button", { name: "사용방법" })).toHaveClass("rounded-2xl", "h-auto");
        expect(screen.getByRole("button", { name: "기록 시작" })).toHaveClass("h-auto", "min-h-[46px]");
    });

    it("keeps both submitted-record actions 46px high", () => {
        const props = makeProps({
            screen: "day", pageIdx: 3, editing: true,
            context: {
                totalSessions: 3, startDate: "2026-09-21", header: {},
                sessions: [{ sessionIndex: 1, serviceDate: "2026-09-21", locked: true, clientSignature: "saved" }],
            },
        });
        render(<MobileServiceRecordScreen {...props} />);

        for (const label of ["기록 삭제", "확인"]) {
            expect(screen.getByRole("button", { name: label })).toHaveClass("h-[46px]", "rounded-full");
        }
    });
});

describe("MobileServiceRecordScreen", () => {
    beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(new Date("2026-09-21T00:00:00Z")); });
    afterEach(() => jest.useRealTimers());

    it("uses saved identity in the verified header, fields, day and review", () => {
        const context = { ...makeProps().context!, babyId: "baby-2", babyRank: 2, babyCount: 2, header: { babyName: " 이애기 " } };
        const props = makeProps({ context, header: { babyName: "입력 중" } });
        const { rerender } = render(<MobileServiceRecordScreen {...props} screen="service" />);

        expect(screen.getByRole("heading", { name: "둘째(이애기) 제공기록지" })).toBeInTheDocument();
        expect(screen.getByLabelText("둘째(이애기) 성명")).toHaveValue("입력 중");
        expect(screen.getByLabelText("둘째(이애기) 출생일자")).toBeInTheDocument();
        expect(screen.getByLabelText("둘째(이애기) 몸무게 (kg)")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "다음" }));
        expect(screen.getByText("둘째(이애기) 출생일자를 입력해 주세요")).toBeInTheDocument();

        rerender(<MobileServiceRecordScreen {...props} screen="day" pageIdx={1} />);
        expect(q("top-bar")).toHaveTextContent("1회차 · 둘째(이애기) 기록 (2/4)");
        expect(q("body_day-title")).toHaveTextContent("둘째(이애기) 기록");
        rerender(<MobileServiceRecordScreen {...props} screen="day" pageIdx={3} />);
        expect(screen.getByText("둘째(이애기)", { exact: true })).toBeInTheDocument();
    });

    it.each(["phone", "invalid", "loading", "load-failed"] as const)("hides a saved name on %s", (step) => {
        const context = { ...makeProps().context!, babyId: "baby-1", babyRank: 1, babyCount: 2, header: { babyName: "이아기" } };
        render(<MobileServiceRecordScreen {...makeProps({ screen: step, context })} />);
        expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("산모·신생아 건강관리 서비스 제공기록지");
        expect(document.body).not.toHaveTextContent("이아기");
    });

    it("closes the open guide when verification is required again", () => {
        const context = { ...makeProps().context!, babyId: "baby-1", babyRank: 1, babyCount: 2, header: { babyName: "저장된이름" } };
        const props = makeProps({ context });
        const { rerender } = render(<MobileServiceRecordScreen {...props} />);
        fireEvent.click(screen.getByRole("button", { name: "사용방법" }));
        const guide = screen.getByRole("dialog", { name: "제공기록지 작성 가이드" });
        expect(guide).not.toHaveTextContent("저장된이름");
        rerender(<MobileServiceRecordScreen {...props} screen="phone" />);
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("uses the shared seventh-child wording and falls back for unverifiable identity", () => {
        const context = { ...makeProps().context!, babyId: "baby-7", babyRank: 7, babyCount: 7, header: {} };
        const props = makeProps({ context, screen: "service" });
        const { rerender } = render(<MobileServiceRecordScreen {...props} />);
        expect(screen.getByRole("heading", { name: "일곱째 아기 제공기록지" })).toBeInTheDocument();
        expect(screen.getByLabelText("일곱째 아기 성명")).toBeInTheDocument();
        rerender(<MobileServiceRecordScreen {...props} context={{ ...context, babyCount: 1 }} />);
        expect(screen.getByLabelText("신생아 성명")).toBeInTheDocument();
    });

    it("uses the unnamed first child on first entry until the saved header arrives", () => {
        const context = { ...makeProps().context!, babyId: "baby-1", babyRank: 1, babyCount: 2, header: null };
        const props = makeProps({ context, screen: "service", header: { babyName: "이아기" } });
        const { rerender } = render(<MobileServiceRecordScreen {...props} />);
        fireEvent.click(screen.getByRole("button", { name: "건너뛰기" }));

        expect(screen.getByRole("heading", { name: "첫째 아기 제공기록지" })).toBeInTheDocument();
        expect(screen.getByLabelText("첫째 아기 성명")).toHaveValue("이아기");
        rerender(<MobileServiceRecordScreen {...props} context={{ ...context, header: { babyName: "이아기" } }} />);
        expect(screen.getByRole("heading", { name: "첫째(이아기) 제공기록지" })).toBeInTheDocument();
        expect(screen.getByLabelText("첫째(이아기) 성명")).toHaveValue("이아기");
    });

    describe("status screens and the header", () => {
        it("shows a loading status with placeholder shapes and an indeterminate header bar", () => {
            render(<MobileServiceRecordScreen {...makeProps({ screen: "loading", context: null })} />);
            const status = screen.getByRole("status", { name: "불러오는 중…" });
            expect(status).toHaveAttribute("aria-busy", "true");
            expect(status.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
            const bar = screen.getByRole("progressbar");
            expect(bar).not.toHaveAttribute("aria-valuenow");
            expect(bar).toHaveAttribute("aria-busy", "true");
        });

        it("returns the header bar to a determinate percentage once a step is shown", () => {
            render(<MobileServiceRecordScreen {...makeProps({ screen: "phone", context: null })} />);
            expect(screen.queryByRole("status", { name: "불러오는 중…" })).not.toBeInTheDocument();
            expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow");
        });

        it("shows the invalid-link state", () => {
            render(<MobileServiceRecordScreen {...makeProps({ screen: "invalid", context: null })} />);
            expect(q("body_invalid-center_title")).toHaveTextContent("링크를 사용할 수 없습니다");
            expect(screen.getByText("만료되었거나 더 이상 유효하지 않은 링크입니다. 지점에 문의해 주세요.")).toBeInTheDocument();
            expect(screen.queryByRole("alert")).not.toBeInTheDocument();
        });

        it("renders the load failure with a retry action and the same header as invalid", () => {
            const onRetryLoad = jest.fn();
            const { rerender } = render(<MobileServiceRecordScreen {...makeProps({ screen: "invalid" })} />);
            const invalidHeader = q("top-bar")?.outerHTML;
            rerender(<MobileServiceRecordScreen {...makeProps({ screen: "load-failed", onRetryLoad })} />);

            const alert = screen.getByRole("alert");
            expect(alert).toBe(q("body_load-failed"));
            expect(within(alert).getByText("불러오지 못했습니다")).toBeInTheDocument();
            expect(within(alert).getByText("잠시 후 다시 시도해 주세요.")).toBeInTheDocument();
            expect(screen.queryByText("링크를 사용할 수 없습니다")).not.toBeInTheDocument();
            expect(q("top-bar")?.outerHTML).toBe(invalidHeader);
            fireEvent.click(within(alert).getByRole("button", { name: "다시 시도" }));
            expect(onRetryLoad).toHaveBeenCalledTimes(1);
        });

        it("tells the caregiver the write went through if only the reload failed", () => {
            render(<MobileServiceRecordScreen {...makeProps({ screen: "load-failed", loadFailedAfterWrite: true })} />);
            const alert = within(screen.getByRole("alert"));
            expect(alert.getByText("요청은 처리됐어요. 잠시 후 다시 시도해 주세요.")).toBeInTheDocument();
            expect(alert.queryByText("잠시 후 다시 시도해 주세요.")).not.toBeInTheDocument();
        });

        it("shows the wrong-link copy when the link matches no record", () => {
            render(<MobileServiceRecordScreen {...makeProps({ screen: "invalid", context: null, invalidReason: "not_found" })} />);
            expect(q("body_invalid-center_title")).toHaveTextContent("링크를 사용할 수 없습니다");
            expect(screen.getByText("잘못된 링크입니다. 다시 확인해 주세요.")).toBeInTheDocument();
            expect(screen.queryByText("만료되었거나 더 이상 유효하지 않은 링크입니다. 지점에 문의해 주세요.")).not.toBeInTheDocument();
            expect(screen.getByText("받으신 문자에서 링크를 다시 열어 주세요. 계속 열리지 않으면 문자를 보낸 지점에 문의해 주세요.")).toBeVisible();
        });

        it("keeps the expired copy for an unavailable link", () => {
            render(<MobileServiceRecordScreen {...makeProps({ screen: "invalid", context: null, invalidReason: "unavailable" })} />);
            expect(screen.getByText("만료되었거나 더 이상 유효하지 않은 링크입니다. 지점에 문의해 주세요.")).toBeInTheDocument();
            expect(screen.queryByText("잘못된 링크입니다. 다시 확인해 주세요.")).not.toBeInTheDocument();
            expect(screen.getByText("받으신 문자에서 링크를 다시 열어 주세요. 계속 열리지 않으면 문자를 보낸 지점에 문의해 주세요.")).toBeVisible();
        });

        it("shows the completion state with the final crumb and a full progress bar", () => {
            render(<MobileServiceRecordScreen {...makeProps({ screen: "done" })} />);
            expect(screen.getByRole("heading", { name: "제공기록지 제출이 완료되었습니다." })).toBeInTheDocument();
            expect(screen.getByText("✅")).toBeInTheDocument();
            expect(within(q("top-bar") as HTMLElement).getByText("최종 제출 완료")).toBeInTheDocument();
            expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");
        });

        it("renders the title, the provider and the crumb of each step", () => {
            const { rerender } = render(<MobileServiceRecordScreen {...makeProps({ screen: "phone", context: null })} />);
            expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("산모·신생아 건강관리 서비스 제공기록지");
            expect(q("top-bar_meta_provider-name")).toHaveTextContent("인천 아이미래로");
            expect(q("top-bar")).toHaveTextContent("1단계 · 본인 확인");
            rerender(<MobileServiceRecordScreen {...makeProps({ screen: "service" })} />);
            expect(q("top-bar_meta_provider-name")).toHaveTextContent("테스트 기관");
            expect(q("top-bar")).toHaveTextContent("2단계 · 서비스 기본정보");
            rerender(<MobileServiceRecordScreen {...makeProps({ screen: "overview" })} />);
            expect(q("top-bar")).toHaveTextContent("3단계 · 일자별 기록");
            expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "20");
            rerender(<MobileServiceRecordScreen {...makeProps({ screen: "day", day: 2, pageIdx: 1 })} />);
            expect(q("top-bar")).toHaveTextContent("2회차 · 신생아 기록 (2/4)");
        });

        it("leaves unwritten cards dateless even with a stale planned vector", () => {
            render(<MobileServiceRecordScreen {...makeProps({ context: { totalSessions: 3, startDate: "2026-09-21", header: null, sessions: [], plannedSessionDates: [] } })} />);
            expect(screen.queryByRole("alert")).toBeNull();
            expect(q("body_day-grid")).not.toHaveTextContent("9.21");
        });

        it("renders the four modal slots after the step", () => {
            render(<MobileServiceRecordScreen {...makeProps({
                slots: {
                    submitModal: <i>submit-slot</i>, deleteModal: <i>delete-slot</i>,
                    serviceDateSheet: <i>date-slot</i>, errorNotification: <i>error-slot</i>,
                },
            })} />);
            for (const text of ["submit-slot", "delete-slot", "date-slot", "error-slot"]) {
                expect(screen.getByText(text)).toBeInTheDocument();
            }
        });
    });

    describe("phone step", () => {
        it("shows a spinner with 확인 중 while busy and disables the submit", () => {
            render(<MobileServiceRecordScreen {...makeProps({ screen: "phone", context: null, busy: true })} />);
            const button = screen.getByRole("button", { name: "확인 중" });
            expect(button).toBeDisabled();
            expect(button.querySelector('[data-slot="spinner"]')).toBeInTheDocument();
        });

        it("forwards typing to onPhoneChange", () => {
            const props = makeProps({ screen: "phone", context: null });
            render(<MobileServiceRecordScreen {...props} />);
            fireEvent.change(screen.getByLabelText("휴대폰 번호"), { target: { value: "010" } });
            expect(props.onPhoneChange).toHaveBeenCalledWith("010");
        });

        it("shows the phone notice as a muted line, not an alert, and nothing without one", () => {
            const { rerender } = render(<MobileServiceRecordScreen {...makeProps({ screen: "phone", context: null })} />);
            expect(screen.queryByText("안전을 위해 휴대폰 번호를 다시 확인해 주세요.")).not.toBeInTheDocument();
            rerender(<MobileServiceRecordScreen {...makeProps({ screen: "phone", context: null, phoneNotice: "안전을 위해 휴대폰 번호를 다시 확인해 주세요." })} />);
            const notice = screen.getByText("안전을 위해 휴대폰 번호를 다시 확인해 주세요.");
            expect(notice).not.toHaveAttribute("role", "alert");
            expect(notice).toHaveAttribute("data-component", `${ROOT}_body_phone-notice`);
        });
    });

    describe("service step", () => {
        const header = { momName: "이예지", momBirth: "1999-01-01", babyName: "이아기", babyBirth: "2026-06-15", deliveryType: "", babyWeight: "3.2" };

        it("shows the read-only provider rows and a spinner with 저장 중 while busy", () => {
            render(<MobileServiceRecordScreen {...makeProps({
                screen: "service", header, busy: true,
                context: { totalSessions: 3, startDate: "2026-09-21", header: {}, sessions: [], employee: { id: 1, name: "김제공" } },
            })} />);
            expect(q("body_readonly-row")).toHaveTextContent("김제공");
            expect(q("body_readonly-row-2")).toHaveTextContent("인천 아이미래로");
            const button = screen.getByRole("button", { name: "저장 중" });
            expect(button).toBeDisabled();
            expect(button.querySelector('[data-slot="spinner"]')).toBeInTheDocument();
        });

        it("selects the delivery type through onDeliveryTypeChange and goes back", async () => {
            jest.useRealTimers();
            const user = userEvent.setup();
            const props = makeProps({ screen: "service", header });
            render(<MobileServiceRecordScreen {...props} />);
            await user.click(within(screen.getByRole("radiogroup", { name: "분만형태" })).getByRole("button", { name: "제왕절개" }));
            expect(props.onDeliveryTypeChange).toHaveBeenCalledWith("제왕절개");
            await user.click(screen.getByRole("button", { name: "이전" }));
            expect(props.onBack).toHaveBeenCalledTimes(1);
        });

        it("saves a complete header", () => {
            const props = makeProps({ screen: "service", header: { ...header, deliveryType: "자연분만" } });
            render(<MobileServiceRecordScreen {...props} />);
            fireEvent.click(screen.getByRole("button", { name: "다음" }));
            expect(props.onSaveHeader).toHaveBeenCalledTimes(1);
        });

        it("renders nothing for the service step without a context", () => {
            render(<MobileServiceRecordScreen {...makeProps({ screen: "service", context: null })} />);
            expect(q("body")).toBeNull();
        });
    });

    describe("overview step", () => {
        it("marks the open day as enterable, later days as waiting and shows no back button", () => {
            render(<MobileServiceRecordScreen {...makeProps()} />);
            const grid = q("body_day-grid") as HTMLElement;
            const cards = Array.from(grid.children) as HTMLButtonElement[];
            expect(cards).toHaveLength(3);
            expect(cards[0]).toBeEnabled();
            expect(cards[0]).toHaveTextContent("입력 가능");
            expect(cards[1]).toBeDisabled();
            expect(cards[1]).toHaveTextContent("대기");
            expect(q("body_day-grid_day_number")).toHaveTextContent("1");
            expect(q("body_overview-back")).toBeNull();
            expect(screen.getByRole("button", { name: "기록 시작" })).toBeEnabled();
        });

        it("opens a submitted day for editing and the next open day from the action bar", async () => {
            jest.useRealTimers();
            const user = userEvent.setup();
            const props = makeProps({ lockedDays: new Set([1]), nextOpenDay: () => 2 });
            render(<MobileServiceRecordScreen {...props} />);
            const cards = Array.from((q("body_day-grid") as HTMLElement).children) as HTMLButtonElement[];
            expect(cards[0]).toHaveTextContent("제출완료");
            await user.click(cards[0]);
            expect(props.onOpenDay).toHaveBeenCalledWith(1, true);
            await user.click(screen.getByRole("button", { name: "다음 회차 입력" }));
            expect(props.onOpenDay).toHaveBeenLastCalledWith(2);
        });

        it("disables every card and action once the record is finalized", () => {
            render(<MobileServiceRecordScreen {...makeProps({ isRecordFinalized: true, lockedDays: new Set([1]), nextOpenDay: () => 2 })} />);
            for (const card of Array.from((q("body_day-grid") as HTMLElement).children)) expect(card).toBeDisabled();
            expect(screen.getByRole("button", { name: "다음 회차 입력" })).toBeDisabled();
        });

        it("allows every gap and the next session after a delete", () => {
            render(<MobileServiceRecordScreen {...makeProps({ lockedDays: new Set([2]), nextOpenDay: () => 1, openDays: () => [1, 3] })} />);
            const cards = Array.from(q("body_day-grid")!.children);
            expect(cards[0]).toBeEnabled();
            expect(cards[0]).toHaveTextContent("입력 가능");
            expect(cards[1]).toHaveTextContent("제출완료");
            expect(cards[2]).toBeEnabled();
            expect(cards[2]).toHaveTextContent("입력 가능");
            expect(cards[0]).not.toHaveTextContent("9.21");
        });

        it("has no action bar once every session is submitted", () => {
            render(<MobileServiceRecordScreen {...makeProps({ lockedDays: new Set([1, 2, 3]) })} />);
            expect(q("body_overview-actions")).toBeNull();
            expect(screen.queryByRole("button", { name: "기록 시작" })).toBeNull();
        });

        it("names each day card by its date", () => {
            render(<MobileServiceRecordScreen {...makeProps()} />);
            const first = (q("body_day-grid") as HTMLElement).children[0];
            expect(first).toHaveAccessibleName(expect.stringContaining("1"));
            expect(first).not.toHaveAccessibleName(expect.stringContaining("9.21"));
        });
    });

    describe("day pages", () => {
        it("keeps the picked service date across review and back", () => {
            const props = makeProps({ screen: "day", day: 1, pageIdx: 0, draft: { _date: "2026-09-23" } });
            const { rerender } = render(<MobileServiceRecordScreen {...props} />);
            expect(screen.getByLabelText("서비스 제공일")).toHaveValue("2026-09-23");
            rerender(<MobileServiceRecordScreen {...props} pageIdx={3} />);
            expect(screen.queryByLabelText("서비스 제공일")).toBeNull();
            rerender(<MobileServiceRecordScreen {...props} pageIdx={0} />);
            expect(screen.getByLabelText("서비스 제공일")).toHaveValue("2026-09-23");
        });

        it("renders one body per screen: no hidden day page next to the review", () => {
            render(<MobileServiceRecordScreen {...makeProps({ screen: "day", pageIdx: 3 })} />);
            expect(document.querySelectorAll(`[data-component="${ROOT}_body"]`)).toHaveLength(1);
            expect(screen.queryByLabelText("서비스 제공일")).toBeNull();
        });
    });
});

describe("MobileServiceRecordScreen: field state survives leaving a step and coming back", () => {
    beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(new Date("2026-09-21T00:00:00Z")); });
    afterEach(() => jest.useRealTimers());

    it("keeps the header messages after service -> overview/phone -> service", () => {
        const props = makeProps({ screen: "service", header: {} });
        const { rerender } = render(<MobileServiceRecordScreen {...props} />);
        fireEvent.click(screen.getByRole("button", { name: "다음" }));
        expect(document.getElementById("service-record-header-momName-error")).toHaveTextContent("산모 성명을 입력해 주세요");

        rerender(<MobileServiceRecordScreen {...props} screen="phone" />);
        expect(document.getElementById("service-record-header-momName-error")).toBeNull();
        rerender(<MobileServiceRecordScreen {...props} screen="service" />);

        expect(document.getElementById("service-record-header-momName-error")).toHaveTextContent("산모 성명을 입력해 주세요");
        expect(document.getElementById("service-record-header-deliveryType-error")).toHaveTextContent("분만형태를 선택해 주세요");
    });

    it("keeps a touched birthday error and the had-value flag of a cleared field", () => {
        const props = makeProps({ screen: "service", header: { momBirth: "1999-01-0", momName: "이예지" } });
        const { rerender } = render(<MobileServiceRecordScreen {...props} />);
        const birth = screen.getByLabelText("산모 생년월일");
        fireEvent.focus(birth);
        fireEvent.blur(birth);
        expect(document.getElementById("service-record-header-momBirth-error")).toHaveTextContent("8자리로 입력해 주세요");

        rerender(<MobileServiceRecordScreen {...props} screen="overview" />);
        // The name is cleared while the step is away: it held a value before, so "required" shows on return.
        rerender(<MobileServiceRecordScreen {...props} header={{ momBirth: "1999-01-0", momName: "" }} screen="service" />);
        expect(document.getElementById("service-record-header-momBirth-error")).toHaveTextContent("8자리로 입력해 주세요");
        expect(document.getElementById("service-record-header-momName-error")).toHaveTextContent("산모 성명을 입력해 주세요");
    });

    it("keeps the phone message after phone -> service -> phone", () => {
        const props = makeProps({ screen: "phone", context: null, phone: "010-12" });
        const { rerender } = render(<MobileServiceRecordScreen {...props} />);
        const phone = screen.getByLabelText("휴대폰 번호");
        fireEvent.focus(phone);
        fireEvent.blur(phone);
        expect(document.getElementById("service-record-phone-helper")).toHaveTextContent("010-1234-5678로 입력해 주세요");

        rerender(<MobileServiceRecordScreen {...props} screen="service" context={makeProps().context} />);
        rerender(<MobileServiceRecordScreen {...props} />);
        expect(document.getElementById("service-record-phone-helper")).toHaveTextContent("010-1234-5678로 입력해 주세요");
        expect(screen.getByLabelText("휴대폰 번호")).toHaveAttribute("aria-invalid", "true");
    });
});

describe("MobileServiceRecordScreen: how-to guide", () => {
    const FIRST_TIME = { totalSessions: 3, startDate: "2026-09-21", header: null, sessions: [], org: { name: "테스트 기관" } };
    const SAVED = { ...FIRST_TIME, header: {} };
    const guide = () => screen.queryByRole("dialog", { name: "제공기록지 작성 가이드" });

    // Real timers: the guide's demo runs for real and is stopped by the unmount at the end of each test.
    beforeEach(() => { jest.useRealTimers(); });

    it("opens over the service step when the customer has no saved header", () => {
        render(<MobileServiceRecordScreen {...makeProps({ screen: "service", context: FIRST_TIME })} />);
        expect(guide()).toBeInTheDocument();
        expect(within(guide() as HTMLElement).getByText(`1 / ${GUIDE_SLIDES.length}`)).toBeInTheDocument();
        expect(q("guide_sheet")).toBe(guide());
    });

    it("stays closed over the service step when a header is saved", () => {
        render(<MobileServiceRecordScreen {...makeProps({ screen: "service", context: SAVED })} />);
        expect(guide()).toBeNull();
    });

    it("does not open on the other steps without a saved header", () => {
        const { rerender } = render(<MobileServiceRecordScreen {...makeProps({ screen: "overview", context: FIRST_TIME })} />);
        expect(guide()).toBeNull();
        rerender(<MobileServiceRecordScreen {...makeProps({ screen: "day", context: FIRST_TIME })} />);
        expect(guide()).toBeNull();
    });

    it("does not reopen by itself once closed, however often the screen re-renders", async () => {
        const user = userEvent.setup();
        const props = makeProps({ screen: "service", context: FIRST_TIME });
        const { rerender } = render(<MobileServiceRecordScreen {...props} />);
        await user.click(within(guide() as HTMLElement).getByRole("button", { name: "건너뛰기" }));
        expect(guide()).toBeNull();

        rerender(<MobileServiceRecordScreen {...props} busy />);
        expect(guide()).toBeNull();
        rerender(<MobileServiceRecordScreen {...props} screen="overview" />);
        rerender(<MobileServiceRecordScreen {...props} screen="service" />);
        expect(guide()).toBeNull();
        // Nor is anything written to the browser for it.
        expect(window.localStorage.length).toBe(0);
    });

    it("saves a first-time (header == null) complete header once the guide is dismissed", async () => {
        const user = userEvent.setup();
        const complete = { momName: "이예지", momBirth: "1999-01-01", babyName: "이아기", babyBirth: "2026-06-15", deliveryType: "자연분만", babyWeight: "3.2" };
        const props = makeProps({ screen: "service", context: FIRST_TIME, header: complete });
        render(<MobileServiceRecordScreen {...props} />);
        await user.click(within(guide() as HTMLElement).getByRole("button", { name: "건너뛰기" }));
        expect(guide()).toBeNull();
        await user.click(screen.getByRole("button", { name: "다음" }));
        expect(props.onSaveHeader).toHaveBeenCalledTimes(1);
    });

    it("shows 사용방법 in the overview title row, which opens the guide on its first slide", async () => {
        const user = userEvent.setup();
        render(<MobileServiceRecordScreen {...makeProps({ screen: "overview", context: SAVED })} />);
        expect(guide()).toBeNull();
        const title = q("body_overview-title") as HTMLElement;
        expect(title).toHaveTextContent(/^제공기록표$/);
        const open = screen.getByRole("button", { name: "사용방법" });
        expect(open).toBe(q("body_overview-guide"));
        expect(open.parentElement).toBe(title.parentElement);

        await user.click(open);
        expect(within(guide() as HTMLElement).getByText(`1 / ${GUIDE_SLIDES.length}`)).toBeInTheDocument();

        await user.click(within(guide() as HTMLElement).getByRole("button", { name: "다음" }));
        await user.click(within(guide() as HTMLElement).getByRole("button", { name: "건너뛰기" }));
        expect(guide()).toBeNull();

        // Opened again, it starts from the first slide.
        await user.click(screen.getByRole("button", { name: "사용방법" }));
        expect(within(guide() as HTMLElement).getByText(`1 / ${GUIDE_SLIDES.length}`)).toBeInTheDocument();
    });
});

it("enlarges status titles while retaining the 48px completion emoji", () => {
    const { rerender } = render(<MobileServiceRecordScreen {...makeProps({ screen: "invalid", context: null })} />);
    expect(q("body_invalid-center_title")).toHaveClass("text-xl");
    expect(q("body_invalid-center_title")?.nextElementSibling).toHaveClass("text-base");
    rerender(<MobileServiceRecordScreen {...makeProps({ screen: "done" })} />);
    expect(q("body_done-center_title")).toHaveClass("text-xl");
    expect(screen.getByText("✅")).toHaveClass("text-5xl");
});

it("enlarges phone title, help, error, input and submit text one step", () => {
    render(<MobileServiceRecordScreen {...makeProps({ screen: "phone", context: null, phoneError: "인증 오류", phoneNotice: "안내" })} />);
    expect(q("body_phone-title")).toHaveClass("text-xl");
    expect(q("body_phone-help")).toHaveClass("text-base");
    expect(q("body_phone-notice")).toHaveClass("text-base");
    expect(q("body_phone-error")).toHaveClass("text-base");
    expect(q("body_phone-input")).toHaveClass("text-lg");
    expect(q("body_phone-submit")).toHaveClass("text-base");
});

it("enlarges service details, fields, delivery options and navigation text one step", () => {
    render(<MobileServiceRecordScreen {...makeProps({ screen: "service" })} />);
    expect(q("body_service-title")).toHaveClass("text-xl");
    expect(q("body_readonly-row")).toHaveClass("text-base");
    expect(q("body_service-back")).toHaveClass("text-sm");
    expect(q("body_service-next")).toHaveClass("text-base");
    expect(document.querySelector('[data-component$="_control"]')).toHaveClass("text-lg");
    expect(q("body_delivery-field_options_option-0")).toHaveClass("text-base");
    expect(q("body_delivery-field_options_option-0_indicator")).toHaveClass("text-xs");
});
