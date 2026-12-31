import {
    describeScheduleBlockingReasons,
    formatSessionIndices,
    GENERIC_BLOCKING_REASON,
} from "./service-record-blocking-reasons";

describe("describeScheduleBlockingReasons", () => {
    it("tells the admin to refresh an outdated household display", () => {
        const [line] = describeScheduleBlockingReasons([
            { code: "HOUSEHOLD_SCREEN_OUTDATED", message: "Household display support required" },
        ]);
        expect(line.label).toBe("화면이 오래되어 이 변경을 확인할 수 없어요. 페이지를 새로 고친 뒤 다시 시도해 주세요.");
    });

    it.each([
        ["HOUSEHOLD_SOURCE_UNAVAILABLE", "같은 가정의 다른 기록지를 확인할 수 없어요. 잠시 후 다시 시도해 주세요."],
        ["HOUSEHOLD_SIBLING_FINALIZED", "같은 가정의 다른 기록지가 이미 최종 확정되어 날짜를 함께 바꿀 수 없어요."],
        ["HOUSEHOLD_SESSION_COUNT_MISMATCH", "같은 가정의 기록지와 회차 수가 달라 날짜를 함께 바꿀 수 없어요."],
        ["HOUSEHOLD_SIBLING_BLOCKED", "같은 가정의 기록지에 이 변경을 함께 적용할 수 없어요."],
        ["HOUSEHOLD_SCHEDULE_OVERLAP", "바뀌는 기간이 이 고객의 다른 제공인력 일정과 겹쳐요."],
    ])("maps each household code to its Korean copy (%s)", (code, copy) => {
        expect(describeScheduleBlockingReasons([{ code, message: "Household conflict" }])[0].label).toBe(copy);
    });

    it("appends each named record once", () => {
        const reason = { code: "HOUSEHOLD_SIBLING_BLOCKED", message: "Sibling blocked" };
        const second = { caseId: "case-2", babyName: null };
        const first = { caseId: "case-1", babyName: null };
        const lines = describeScheduleBlockingReasons([
            { ...reason, record: second, sessionIndex: 3 },
            { ...reason, record: first, sessionIndex: 1 },
            { ...reason, record: second, sessionIndex: 2 },
        ], { recordLabel: (record) => record.caseId === "case-2" ? "둘째" : "첫째" });
        expect(lines.map(({ label }) => label)).toEqual([
            "같은 가정의 기록지에 이 변경을 함께 적용할 수 없어요 (1–3회차, 둘째, 첫째)",
        ]);
    });

    it("uses the baby name, then the fallback, without a resolver", () => {
        const reason = { code: "HOUSEHOLD_SIBLING_BLOCKED", message: "Sibling blocked" };
        const lines = describeScheduleBlockingReasons([
            { ...reason, record: { caseId: "case-2", babyName: " 하늘 " } },
            { ...reason, record: { caseId: "case-3", babyName: null } },
            { ...reason, record: { caseId: "case-4", babyName: "  " } },
        ]);
        expect(lines.map(({ label }) => label)).toEqual([
            "같은 가정의 기록지에 이 변경을 함께 적용할 수 없어요 (하늘, 다른 아기)",
        ]);
    });

    it("groups 15 same-code reasons into one line with a 회차 range", () => {
        const reasons = Array.from({ length: 15 }, (_, index) => ({
            code: "MISSING_ASSIGNMENT_PROVENANCE",
            message: `Session ${index + 1} has no uniquely-owned service-record assignment`,
            sessionIndex: index + 1,
        }));
        const lines = describeScheduleBlockingReasons(reasons);
        expect(lines).toHaveLength(1);
        expect(lines[0].label).toBe("담당 제공인력 배정 정보를 찾을 수 없어요 (1–15회차)");
        expect(lines[0].label).not.toMatch(/[A-Za-z]/);
    });

    it("maps an out-of-window reason to the approved Korean copy", () => {
        expect(describeScheduleBlockingReasons([
            { code: "SERVICE_DATE_OUT_OF_RANGE", message: "Outside the allowed date window", sessionIndex: 2 },
        ])[0].text).toBe("고를 수 있는 기간이 아니에요.");
    });

    it("explains why an unwritten session date move was refused", () => {
        const [line] = describeScheduleBlockingReasons([
            { code: "UNWRITTEN_SESSION_DATE_LOCKED", message: "This session has not been written", sessionIndex: 10 },
        ]);
        expect(line.text).toBe("작성되지 않은 회차의 날짜는 바꿀 수 없어요.");
    });

    it("shows the shared-household service-days reason without a session suffix", () => {
        expect(describeScheduleBlockingReasons([
            { code: "SHARED_HOUSEHOLD_SERVICE_DAYS", message: "Service days cannot be changed for this household" },
        ])[0].label).toBe("아기별 기록지가 여러 개인 가정은 여기서 서비스 요일을 바꿀 수 없어요.");
    });

    it("keeps one line per code for mixed codes, in first-seen order", () => {
        const lines = describeScheduleBlockingReasons([
            { code: "NON_SERVICE_DAY", message: "Session 5 is dated x", sessionIndex: 5 },
            { code: "MISSING_PLANNED_DATE", message: "Session 1 has no planned service date", sessionIndex: 1 },
            { code: "NON_SERVICE_DAY", message: "Session 3 is dated y", sessionIndex: 3 },
            { code: "NON_SERVICE_DAY", message: "Session 4 is dated z", sessionIndex: 4 },
            { code: "INVALID_SESSION_COUNT", message: "서비스 제공 회차 수가 설정되지 않았습니다." },
        ]);
        expect(lines.map((line) => line.label)).toEqual([
            "서비스일이 아닌 날짜가 있어요 (3–5회차)",
            "예정된 제공일이 없는 회차가 있어요 (1회차)",
            "서비스 제공 회차 수가 설정되지 않았어요.",
        ]);
    });

    it("falls back to the generic Korean line for an unknown code with an English message", () => {
        const lines = describeScheduleBlockingReasons([
            { code: "SOMETHING_NEW", message: "Something odd happened", sessionIndex: 2 },
            { code: "SOMETHING_NEW", message: "Something odd happened", sessionIndex: 3 },
        ]);
        expect(lines).toHaveLength(1);
        expect(lines[0].text).toBe(GENERIC_BLOCKING_REASON);
        expect(lines[0].label).toBe("제공일을 계산할 수 없는 회차가 있어요 (2–3회차)");
    });

    it("shows an unknown code's message as is when every message in the group is the same Korean text", () => {
        const lines = describeScheduleBlockingReasons([
            { code: "BRAND_NEW", message: "새로운 사유가 있습니다." },
        ]);
        expect(lines).toHaveLength(1);
        expect(lines[0].label).toBe("새로운 사유가 있습니다.");
    });

    it("groups 15 unknown-code reasons with session-specific Korean messages into one generic line", () => {
        const reasons = Array.from({ length: 15 }, (_, index) => ({
            code: "NEW_BLOCKER",
            message: `${index + 1}회차에 새로운 사유가 있습니다.`,
            sessionIndex: index + 1,
        }));
        const lines = describeScheduleBlockingReasons(reasons);
        expect(lines).toHaveLength(1);
        expect(lines[0].label).toBe("제공일을 계산할 수 없는 회차가 있어요 (1–15회차)");
    });

    it("keeps an identical Korean message for an unknown code across sessions and appends the range", () => {
        const lines = describeScheduleBlockingReasons([
            { code: "NEW_BLOCKER", message: "새로운 사유가 있어요.", sessionIndex: 2 },
            { code: "NEW_BLOCKER", message: "새로운 사유가 있어요.", sessionIndex: 4 },
        ]);
        expect(lines).toHaveLength(1);
        expect(lines[0].label).toBe("새로운 사유가 있어요 (2, 4회차)");
    });

    it("uses the generic line for mixed Korean/English or differing messages under one unknown code", () => {
        const mixed = describeScheduleBlockingReasons([
            { code: "BRAND_NEW", message: "첫 번째 사유" },
            { code: "BRAND_NEW", message: "Second reason" },
        ]);
        expect(mixed.map((line) => line.label)).toEqual([GENERIC_BLOCKING_REASON]);
        const differing = describeScheduleBlockingReasons([
            { code: "BRAND_NEW", message: "첫 번째 사유" },
            { code: "BRAND_NEW", message: "두 번째 사유" },
        ]);
        expect(differing.map((line) => line.label)).toEqual([GENERIC_BLOCKING_REASON]);
    });

    it("treats codes that collide with Object.prototype members as unknown", () => {
        const lines = describeScheduleBlockingReasons([
            { code: "constructor", message: "oops", sessionIndex: 1 },
            { code: "__proto__", message: "oops", sessionIndex: 2 },
            { code: "toString", message: "oops" },
        ]);
        expect(lines.map((line) => line.text)).toEqual([GENERIC_BLOCKING_REASON, GENERIC_BLOCKING_REASON, GENERIC_BLOCKING_REASON]);
        expect(lines.map((line) => line.code)).toEqual(["constructor", "__proto__", "toString"]);
    });

    it("counts decomposed Jamo as Korean", () => {
        const decomposed = "새로운 사유".normalize("NFD");
        expect(decomposed).not.toBe("새로운 사유");
        const [line] = describeScheduleBlockingReasons([{ code: "BRAND_NEW", message: decomposed }]);
        expect(line.label).toBe("새로운 사유");
    });

    it("prefers the Korean table over the backend message for known codes", () => {
        const [line] = describeScheduleBlockingReasons([
            { code: "EDITOR_PROJECTION_UNAVAILABLE", message: "서비스 예정 회차 근거를 확인할 수 없습니다." },
        ]);
        expect(line.label).toBe("서비스 예정 회차 근거를 확인할 수 없어요.");
    });
});

describe("formatSessionIndices", () => {
    it("collapses runs and lists the rest", () => {
        expect(formatSessionIndices([5, 1, 2, 3, 3])).toBe("1–3, 5회차");
        expect(formatSessionIndices([2])).toBe("2회차");
        expect(formatSessionIndices([])).toBe("");
    });
});
