import { clientRecordCompletionTabWhere, clientRecordIncompleteWhere } from "domain/repositories/client-record-completion";
import { buildClientListWhere, clientListTabWhere } from "domain/repositories/client.repository.interface";
import {
    resolveClientServiceState,
    SERVICE_RECORD_COMPLETION_RULE_START_DATE,
    type ClientCalendarDate,
    type ClientRecordCompletion,
    type ClientServiceStateFacts,
} from "domain/value-objects/service-status.vo";
import { matchesWhere } from "../utils/prisma-where-evaluator";

const NOW = new Date("2026-12-09T03:00:00.000Z");
const todayStart = new Date("2026-12-09T00:00:00.000Z");
const D = "2026-12-01";
const BRANCH = "branch-a";
const OTHER_BRANCH = "branch-b";
const day = (monthDay: string) => new Date(`2026-${monthDay}T00:00:00.000Z`);
const tabs = ["pre_booking", "waiting", "active", "completed", "record_incomplete", "terminated", "replacement_requested"] as const;
type ListTab = (typeof tabs)[number];

type RecordCase = {
    branchId: string;
    babyId: number | null;
    baby: { active: boolean } | null;
    status: string;
    completedAt: Date | null;
};
type ClientRow = ClientServiceStateFacts & Record<string, unknown> & { serviceRecordCases?: RecordCase[] };

const open: RecordCase = { branchId: BRANCH, babyId: null, baby: null, status: "AWAITING_COMPLETION", completedAt: null };
const closed: RecordCase = { ...open, status: "READY_TO_FINALIZE", completedAt: day("11-29") };
const finalized: RecordCase = { ...open, status: "DOCUMENTS_CREATED" };
const activeBabyOpen: RecordCase = { ...open, babyId: 1, baby: { active: true } };
const retiredBabyOpen: RecordCase = { ...open, babyId: 2, baby: { active: false } };
const terminationReview: RecordCase = { ...open, status: "TERMINATED_REVIEW_REQUIRED" };
const migrationReview: RecordCase = { ...open, status: "MIGRATION_REVIEW_REQUIRED" };

function clientRow(serviceRecordCases: RecordCase[] | undefined, end = "12-05", overrides: Partial<ClientServiceStateFacts> = {}): ClientRow {
    return {
        branchId: BRANCH,
        serviceStatus: "active",
        startDate: day("11-10"),
        endDate: day(end),
        bookingConfirmedAt: day("11-01"),
        ...overrides,
        ...(serviceRecordCases === undefined ? {} : { serviceRecordCases }),
    };
}

function matchingTabs(row: ClientRow, ruleStartDate: ClientCalendarDate | null): ListTab[] {
    return tabs.filter((tab) => matchesWhere(row, clientListTabWhere(tab, BRANCH, todayStart, ruleStartDate)));
}

function fixtureCompletion(row: ClientRow): ClientRecordCompletion {
    const countable = (row.serviceRecordCases ?? []).filter(({ baby, status, branchId }) =>
        branchId === BRANCH && (baby === null || baby.active) && status !== "TERMINATED_REVIEW_REQUIRED" && status !== "MIGRATION_REVIEW_REQUIRED");
    if (countable.length === 0) return "none";

    const finalizedStatuses = ["FINALIZING", "FINALIZATION_FAILED", "DOCUMENTS_CREATED", "COMPLETED"];
    return countable.every(({ completedAt, status }) => completedAt !== null || finalizedStatuses.includes(status))
        ? "complete"
        : "incomplete";
}

describe("clientListTabWhere record completion", () => {
    const scenarios: [string, ClientRow, ListTab, ClientCalendarDate | null][] = [
        ["lists overdue service with open records as record_incomplete", clientRow([open]), "record_incomplete", null],
        ["lists overdue service with open records and a stored completed status as record_incomplete", clientRow([open], "12-05", { serviceStatus: "completed" }), "record_incomplete", null],
        ["lists an open case of an active baby past the end date as record_incomplete", clientRow([closed, activeBabyOpen]), "record_incomplete", null],
        ["lists past-end service with open records and the exported rule start as record_incomplete", clientRow([open], "12-05"), "record_incomplete", D],
        ["completes overdue closed records", clientRow([closed]), "completed", null],
        ["counts finalized status as closed even without completedAt", clientRow([finalized]), "completed", null],
        ["completes ended service with no records", clientRow([]), "completed", null],
        ["completes ended service with the relation absent", clientRow(undefined), "completed", null],
        ["completes closed records before the end date", clientRow([closed], "12-20"), "completed", null],
        ["keeps open records before the end date active", clientRow([open], "12-20"), "active", null],
        ["keeps service with no records active before the end date", clientRow([], "12-20"), "active", null],
        ["keeps service with no records active on the end date", clientRow([], "12-09"), "active", null],
        ["counts an open case of an active baby", clientRow([closed, activeBabyOpen], "12-20"), "active", null],
        ["ignores an open case of a retired baby alongside a closed case", clientRow([closed, retiredBabyOpen]), "completed", null],
        ["uses dates when the only case belongs to a retired baby", clientRow([retiredBabyOpen]), "completed", null],
        ["ignores termination review alongside a closed case", clientRow([closed, terminationReview]), "completed", null],
        ["uses dates when the only case is in migration review", clientRow([migrationReview]), "completed", null],
        ["preserves terminated with open records", clientRow([open], "12-05", { serviceStatus: "terminated" }), "terminated", null],
        ["preserves replacement requested with closed records", clientRow([closed], "12-20", { serviceStatus: "replacement_requested" }), "replacement_requested", null],
        ["preserves waiting with closed records", clientRow([closed], "12-24", { startDate: day("12-10") }), "waiting", null],
        ["preserves pre-booking with closed records", clientRow([closed], "12-05", { bookingConfirmedAt: null }), "pre_booking", null],
        ["uses dates for open records ending before D", clientRow([open], "11-30", { startDate: day("11-02") }), "completed", D],
        ["applies the completion rule when service ends on D", clientRow([open], "12-01", { startDate: day("11-02") }), "record_incomplete", D],
        ["keeps an open record of another branch out of record_incomplete", clientRow([{ ...open, branchId: OTHER_BRANCH }], "12-08"), "completed", D],
        ["keeps ended service without a start date out of record_incomplete", clientRow([open], "12-05", { startDate: null }), "pre_booking", D],
        ["keeps ended service without a booking out of record_incomplete", clientRow([open], "12-05", { bookingConfirmedAt: null }), "pre_booking", D],
        ["uses dates for closed records ending before D", clientRow([closed], "11-30", { startDate: day("11-02") }), "completed", D],
    ];

    it.each(scenarios)("%s", (_name, row, expected, ruleStartDate) => {
        expect(matchingTabs(row, ruleStartDate)).toEqual([expected]);
    });

    it.each([
        { startDate: day("11-10"), endDate: day("12-20"), serviceStatus: "active" },
        { startDate: day("12-10"), endDate: day("12-20"), serviceStatus: "waiting" },
        { startDate: day("11-10"), endDate: day("11-29"), serviceStatus: "completed" },
    ])("keeps a latched client with an open sibling exclusively in the completed tab", (facts) => {
        const row = { id: 17, ...clientRow([closed, activeBabyOpen], "12-20", facts) };
        const matched = tabs.filter((tab) => matchesWhere(row, clientListTabWhere(tab, BRANCH, todayStart, D, [row.id])));
        expect(matched).toEqual(["completed"]);
        expect(resolveClientServiceState(row, "latched", NOW)).toEqual({ status: "completed", serviceRecordOverdue: false });
    });

    it("keeps a latched client that ended past the rule start with an open case exclusively in the completed tab", () => {
        const row = { id: 17, ...clientRow([closed, activeBabyOpen], "12-05", { serviceStatus: "completed" }) };

        // Without the latch the record facts alone would make it 기록 미완료: the latch is what keeps it out.
        expect(matchesWhere(row, clientListTabWhere("record_incomplete", BRANCH, todayStart, D))).toBe(true);

        const matched = tabs.filter((tab) => matchesWhere(row, clientListTabWhere(tab, BRANCH, todayStart, D, [row.id])));
        expect(matched).toEqual(["completed"]);
        expect(resolveClientServiceState(row, "latched", NOW)).toEqual({ status: "completed", serviceRecordOverdue: false });
    });

    function generatedMatrix(): { row: ClientRow; ruleStartDate: ClientCalendarDate | null }[] {
        const statuses = [null, "active", "completed", "terminated", "replacement_requested"];
        const confirmations = [day("11-01"), null];
        const starts = [day("11-10"), day("12-10")];
        const ends = [null, day("11-30"), day("12-01"), day("12-08"), day("12-09"), day("12-20")];
        const ruleStarts = [null, D] as const;
        const caseSets = [undefined, [], [open], [closed], [finalized], [closed, open], [closed, retiredBabyOpen], [migrationReview]];
        const bookings = confirmations.flatMap((bookingConfirmedAt) => starts.flatMap((startDate) =>
            ends.map((endDate) => ({ bookingConfirmedAt, startDate, endDate }))));
        const rows = statuses.flatMap((serviceStatus) => bookings.flatMap((booking) =>
            caseSets.map((cases) => clientRow(cases, "12-05", { serviceStatus, ...booking }))));
        const matrix = ruleStarts.flatMap((ruleStartDate) => rows.map((row) => ({ row, ruleStartDate })));
        expect(matrix).toHaveLength(1920);
        return matrix;
    }

    it("partitions the generated matrix the same way as resolveClientServiceState", () => {
        const mismatches = generatedMatrix().flatMap(({ row, ruleStartDate }) => {
            const completion = fixtureCompletion(row);
            const state = resolveClientServiceState(row, completion, NOW, ruleStartDate);
            // 기록 미완료 is a display tab of a completed client: the flag, not a status value.
            const expected: ListTab = state.serviceRecordOverdue ? "record_incomplete" : state.status;
            const matched = matchingTabs(row, ruleStartDate);
            return matched.length === 1 && matched[0] === expected
                ? []
                : [{ row, ruleStartDate, completion, expected, matched }];
        });
        expect(mismatches).toEqual([]);
    });

    it("is in tab record_incomplete exactly when resolveClientServiceState sets serviceRecordOverdue", () => {
        const matrix = generatedMatrix();
        const mismatches = matrix.flatMap(({ row, ruleStartDate }) => {
            const overdue = resolveClientServiceState(row, fixtureCompletion(row), NOW, ruleStartDate).serviceRecordOverdue;
            const inTab = matchesWhere(row, clientListTabWhere("record_incomplete", BRANCH, todayStart, ruleStartDate));
            return inTab === overdue ? [] : [{ row, ruleStartDate, overdue, inTab }];
        });
        expect(mismatches).toEqual([]);
        // Not vacuous: the matrix has rows on both sides.
        const overdueRows = matrix.filter(({ row, ruleStartDate }) =>
            resolveClientServiceState(row, fixtureCompletion(row), NOW, ruleStartDate).serviceRecordOverdue);
        expect(overdueRows.length).toBeGreaterThan(0);
        expect(overdueRows.length).toBeLessThan(matrix.length);
    });

    it("puts every past-end client in exactly one of completed and record_incomplete", () => {
        const pastEnd = generatedMatrix().filter(({ row }) =>
            row.startDate !== null && row.bookingConfirmedAt !== null && row.endDate !== null
            && row.startDate <= todayStart && row.endDate < todayStart
            && row.serviceStatus !== "terminated" && row.serviceStatus !== "replacement_requested");
        expect(pastEnd.length).toBeGreaterThan(0);

        for (const { row, ruleStartDate } of pastEnd) {
            const inCompleted = matchesWhere(row, clientListTabWhere("completed", BRANCH, todayStart, ruleStartDate));
            const inIncomplete = matchesWhere(row, clientListTabWhere("record_incomplete", BRANCH, todayStart, ruleStartDate));
            expect([inCompleted, inIncomplete].filter(Boolean)).toHaveLength(1);
        }
    });

    it("leaves the other tabs as they were when a record is incomplete", () => {
        const row = clientRow([open], "12-05");
        const other = ["pre_booking", "waiting", "active", "terminated", "replacement_requested"] as const;
        expect(other.filter((tab) => matchesWhere(row, clientListTabWhere(tab, BRANCH, todayStart, D)))).toEqual([]);
        expect(matchingTabs(clientRow([open], "12-05", { serviceStatus: "terminated" }), D)).toEqual(["terminated"]);
        expect(matchingTabs(clientRow([open], "12-05", { serviceStatus: "replacement_requested" }), D)).toEqual(["replacement_requested"]);
    });

    it.each(tabs)("defaults %s to the exported rule-start date", (tab) => {
        expect(clientListTabWhere(tab, BRANCH, todayStart)).toEqual(
            clientListTabWhere(tab, BRANCH, todayStart, SERVICE_RECORD_COMPLETION_RULE_START_DATE),
        );
    });

    it.each([
        ["11-30", "completed"],
        ["12-01", "record_incomplete"],
    ] as const)("puts a client ending %s with an open case only in the %s tab by default", (end, expected) => {
        const row = clientRow([open], end);
        const matched = (["active", "completed", "record_incomplete"] as const).filter((tab) =>
            matchesWhere(row, clientListTabWhere(tab, BRANCH, todayStart)));

        expect(matched).toEqual([expected]);
    });

    it("uses the end date when an ended client's only open case belongs to another branch", () => {
        const row = clientRow([{ ...open, branchId: OTHER_BRANCH }], "12-08");

        expect(matchesWhere(row, buildClientListWhere(BRANCH, undefined, "active", todayStart))).toBe(false);
        expect(matchesWhere(row, buildClientListWhere(BRANCH, undefined, "completed", todayStart))).toBe(true);
        expect(matchesWhere(row, clientListTabWhere("active", BRANCH, todayStart, D))).toBe(false);
        expect(matchesWhere(row, clientListTabWhere("completed", BRANCH, todayStart, D))).toBe(true);
    });

    it("keeps an in-period client active when only another branch's case is closed", () => {
        const row = clientRow([open, { ...closed, branchId: OTHER_BRANCH }], "12-10");

        expect(matchesWhere(row, buildClientListWhere(BRANCH, undefined, "active", todayStart))).toBe(true);
        expect(matchesWhere(row, buildClientListWhere(BRANCH, undefined, "completed", todayStart))).toBe(false);
    });

    it.each([null, D] as const)("scopes every active and completed case predicate with rule start %s", (ruleStartDate) => {
        function collectCasePredicates(value: unknown): unknown[] {
            if (Array.isArray(value)) return value.flatMap(collectCasePredicates);
            if (value === null || typeof value !== "object") return [];
            return Object.entries(value).flatMap(([key, child]) =>
                key === "serviceRecordCases" ? Object.values(child as Record<string, unknown>) : collectCasePredicates(child));
        }

        // The completed tab also carries the record_incomplete exclusion (one more open-case predicate).
        const expectedCount = { active: 2, completed: 3 } as const;
        for (const tab of ["active", "completed"] as const) {
            const predicates = collectCasePredicates(clientRecordCompletionTabWhere(tab, BRANCH, todayStart, ruleStartDate));
            expect(predicates).toHaveLength(expectedCount[tab]);
            for (const predicate of predicates) expect(predicate).toMatchObject({ branchId: BRANCH });
        }
        expect(collectCasePredicates(clientRecordIncompleteWhere(BRANCH, todayStart, ruleStartDate))).toHaveLength(1);
        expect(collectCasePredicates(clientListTabWhere("record_incomplete", BRANCH, todayStart, ruleStartDate))).toHaveLength(1);
    });

    it("preserves the four other tab predicates", () => {
        const nonManual = {
            OR: [
                { serviceStatus: null },
                { serviceStatus: { notIn: ["terminated", "replacement_requested"] } },
            ],
        };
        expect(clientListTabWhere("pre_booking", BRANCH, todayStart, D)).toEqual({
            AND: [nonManual, { OR: [{ bookingConfirmedAt: null }, { startDate: null }, { endDate: null }] }],
        });
        expect(clientListTabWhere("waiting", BRANCH, todayStart, D)).toEqual({
            AND: [
                nonManual,
                { bookingConfirmedAt: { not: null } },
                { startDate: { gt: todayStart } },
                { endDate: { not: null } },
            ],
        });
        expect(clientListTabWhere("terminated", BRANCH, todayStart, D)).toEqual({ serviceStatus: "terminated" });
        expect(clientListTabWhere("replacement_requested", BRANCH, todayStart, D)).toEqual({ serviceStatus: "replacement_requested" });
    });
});
