import {
    buildServiceRecordFormPages,
    type ServiceRecordFormDay,
    type ServiceRecordFormPage,
    type ServiceRecordFormSource,
} from "../../application/services/service-record-form-pages";

const NULL_HEADER = {
    momName: null,
    momBirth: null,
    babyName: null,
    babyBirth: null,
    deliveryType: null,
    babyWeight: null,
};

function day(index: number, caregiver = "가"): ServiceRecordFormDay {
    return {
        scheduleId: caregiver === "가" ? 101 : 102,
        employeeId: caregiver === "가" ? 1 : 2,
        employeeNameSnapshot: caregiver,
        caseSessionIndex: index,
        serviceDate: new Date("2026-07-09T00:00:00Z"),
        answers: {},
        etcService: null,
        notes: null,
        paymentConfirmed: false,
        clientSignature: null,
    };
}

function source(days: ServiceRecordFormDay[]): ServiceRecordFormSource {
    return {
        header: NULL_HEADER,
        providerName: "개발QA점",
        assignments: ["가", "나"].map((employeeNameSnapshot, i) => ({
            id: `assignment-${i}`,
            scheduleId: 101 + i,
            employeeId: 1 + i,
            employeeNameSnapshot,
            startDate: new Date("2026-07-01T00:00:00Z"),
            endDate: new Date("2026-07-15T00:00:00Z"),
        })),
        days,
    };
}

const fields = (page: ServiceRecordFormPage) => Object.fromEntries(page.fields.map(({ id, value }) => [id, value]));

it.each([[0, 1], [1, 1], [5, 1], [6, 2], [25, 5], [118, 24]])(
    "%i sessions yield %i pages with one header",
    (count, expected) => {
        const pages = buildServiceRecordFormPages(source(Array.from({ length: count }, (_, i) => day(i + 1))));
        expect(pages).toHaveLength(expected);
        expect(pages.map(({ withHeader }) => withHeader)).toEqual([true, ...Array(expected - 1).fill(false)]);
        expect(pages.flatMap(({ sessions }) => sessions.map(({ sessionIndex }) => sessionIndex)))
            .toEqual(Array.from({ length: count }, (_, i) => i + 1));
    },
);

it("starts a header for every consecutive run, including returning caregivers", () => {
    const pages = buildServiceRecordFormPages(source(["가", "나", "가", "나"].map((name, i) => day(i + 1, name))));
    expect(pages.map((page) => [page.withHeader, fields(page)["제공인력 이름"]])).toEqual([
        [true, "가"], [true, "나"], [true, "가"], [true, "나"],
    ]);
});

it("keeps the run index on a continuation, without filling any header field", () => {
    const days = [...Array.from({ length: 6 }, (_, i) => day(i + 1)), day(7, "나")];
    const pages = buildServiceRecordFormPages(source(days));
    expect(pages.map((p) => [p.withHeader, p.sessions.length, p.runFirstSessionIndex, fields(p)["제공인력 이름"]])).toEqual([
        [true, 5, 1, "가"], [false, 1, 1, undefined], [true, 1, 7, "나"],
    ]);
    for (const id of ["제공기관 이름", "제공인력 이름", "산모 이름", "산모 생년월일", "신생아 이름", "신생아 출생일자", "신생아 몸무게", "자연분만", "제왕절개"]) {
        expect(fields(pages[1]!)).not.toHaveProperty(id);
    }
});

it("keeps provider and caregiver with six null header columns, and keeps UTC dates", () => {
    const [page] = buildServiceRecordFormPages(source([day(1)]));
    expect(fields(page!)).toMatchObject({
        "제공기관 이름": "개발QA점",
        "제공인력 이름": "가",
        "산모 이름": "",
        "산모 생년월일": "",
        "신생아 이름": "",
        "신생아 출생일자": "",
        "신생아 몸무게": "",
        "자연분만": "",
        "제왕절개": "",
        "월 1": "07",
        "일 1": "09",
    });
    expect(page?.sessions).toEqual([{ slot: 1, sessionIndex: 1, month: "07", day: "09" }]);
});

it("keeps the provider and no run attribution on the zero-session header", () => {
    const [page] = buildServiceRecordFormPages(source([]));
    expect(page).toMatchObject({ withHeader: true, runFirstSessionIndex: null, sessions: [] });
    expect(fields(page!)).toMatchObject({ "제공기관 이름": "개발QA점", "제공인력 이름": "" });
});

it("preserves stored signature shape while admitting only scalar and string-array answers", () => {
    const [page] = buildServiceRecordFormPages(source([{
        ...day(1),
        caseSessionIndex: null,
        clientSignature: " data:image/png;base64,AAAA ",
        answers: { perineum: ["혈종", { kind: "이상없음" }], breast: "통증", meals_meal: 0, meals_snack: Infinity },
    }]));
    expect(fields(page!)).toMatchObject({
        "산모확인서명 1": " data:image/png;base64,AAAA ",
        "회음절개부위 혈종 1": "체크1",
        "식사 1": "0",
    });
    expect(fields(page!)).not.toHaveProperty("회음절개부위 이상없음 1");
    expect(fields(page!)).not.toHaveProperty("유방상태 통증 1");
    expect(fields(page!)).not.toHaveProperty("간식 1");
    expect(page?.sessions).toEqual([{ slot: 1, sessionIndex: null, month: "07", day: "09" }]);
});
