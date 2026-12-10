import { dateDirectionParticle, periodFitToast, periodMismatchQuestion } from "../period-mismatch";

describe("dateDirectionParticle", () => {
    it.each([
        [0, "으로"], [1, "로"], [2, "로"], [3, "으로"], [4, "로"],
        [5, "로"], [6, "으로"], [7, "로"], [8, "로"], [9, "로"],
    ])("uses the Korean date particle for digit %i", (digit, particle) => {
        expect(dateDirectionParticle(`2026.11.2${digit}`)).toBe(particle);
    });
});

describe("periodMismatchQuestion", () => {
    const start = "2026-12-01T00:00:00Z";
    const end = "2026-12-07T00:00:00Z";
    const session = (sessionIndex: number, date: string) => ({
        sessionIndex, serviceDate: `${date}T00:00:00Z`, locked: true, submittedAt: date, updatedAt: date,
        answers: {}, etcService: null, notes: null, paymentConfirmed: false, hasMomApproval: false,
    });

    it("proposes a planned end that is later than the submitted date", () => {
        expect(periodMismatchQuestion([session(1, "2026-12-08")], start, end, "2026-12-16"))
            .toBe("고객 정보의 서비스 종료일을 2026.12.16으로 바꿀까요?");
    });

    it.each(["2026-12-09", null])("proposes the latest submitted date with planned end %s", (plannedEndDate) => {
        expect(periodMismatchQuestion([session(1, "2026-12-10"), session(2, "2026-12-08")], start, end, plannedEndDate))
            .toBe("고객 정보의 서비스 종료일을 2026.12.10으로 바꿀까요?");
    });

    it("proposes the latest submitted date when the planned end is absent", () => {
        expect(periodMismatchQuestion([session(1, "2026-12-10"), session(2, "2026-12-08")], start, end))
            .toBe("고객 정보의 서비스 종료일을 2026.12.10으로 바꿀까요?");
    });

    it.each([
        ["2026-12-16", "고객 정보의 서비스 시작일을 2026.11.30으로, 종료일을 2026.12.16으로 바꿀까요?"],
        ["2026-12-07", "고객 정보의 서비스 시작일을 2026.11.30으로 바꿀까요?"],
        ["2026-12-04", "고객 정보의 서비스 시작일을 2026.11.30으로 바꿀까요?"],
    ])("uses the planned end %s only if it extends the period when all mismatches are early", (plannedEndDate, question) => {
        expect(periodMismatchQuestion([session(1, "2026-11-30")], start, end, plannedEndDate)).toBe(question);
    });
});

it("does not claim an unchanged period was fitted", () => {
    expect(periodFitToast({ startDate: "2026-11-02T00:00:00+09:00", endDate: "2026-11-17" }, { startDate: "2026-11-02", endDate: "2026-11-17" })).toBeNull();
});

it.each([
    { startDate: null, endDate: null },
    { startDate: null, endDate: "2026-11-20" },
    { startDate: "2026-11-01", endDate: null },
])("does not claim an open period was fitted %j", (after) => {
    expect(periodFitToast({ startDate: "2026-11-02", endDate: "2026-11-17" }, after)).toBeNull();
});
