import {
    currentSessionIndexAfterInsertions, eligibleMissingSessionPlans, planMissingSessionRemoval,
    readInsertionDetails, readRemovalTail, type MissingSessionPlan, type MissingSessionSource,
} from "application/policies/service-record-missing-session.policy";
import { KR_BUILTIN_CALENDAR } from "domain/utils/business-days";
import type { ServiceRecordPlannedSession } from "@babyjamjam/shared/utils/service-record-schedule";

const dates = [
    "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-14",
    "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-21", "2026-12-22", "2026-12-23",
];
const calendar = KR_BUILTIN_CALENDAR.withServiceDays({ saturday: true, sunday: true, holiday: false });

function source(): MissingSessionSource {
    return {
        branchId: "branch",
        startDate: "2026-12-07",
        endDate: "2027-01-25",
        totalSessions: 40,
        activeScheduleId: 1,
        days: dates.map((date, i) => ({
            id: `row-${i + 1}`, branchId: "branch", caseSessionIndex: i + 1, sessionIndex: i + 1,
            scheduleId: 1, employeeId: 99, serviceDate: new Date(date), locked: true, submittedAt: new Date(date),
        })),
        activeAssignments: [{
            id: "owner", scheduleId: 1, employeeId: 99, employeeName: "Synthetic",
            startDate: "2026-12-07", endDate: "2027-01-25", provenanceVersion: "1",
        }],
        planned: null,
    };
}

function getPlans(input = source()) {
    return eligibleMissingSessionPlans(input, calendar, "2026-12-24");
}

function appendLaterDrafts(input: MissingSessionSource, firstKey = 13) {
    for (const [offset, serviceDate] of ["2026-12-24", "2026-12-26"].entries()) {
        const caseSessionIndex = 13 + offset;
        input.days.push({
            ...input.days[0]!, id: `row-${caseSessionIndex}`, caseSessionIndex,
            sessionIndex: offset === 0 ? firstKey : 30, serviceDate: new Date(serviceDate),
            locked: false, submittedAt: null,
        });
    }
}

describe("missing-session planning", () => {
    it("produces six descending row updates and displays the six moves in ascending order", () => {
        const plan = getPlans().find(({ serviceDate }) => serviceDate === "2026-12-15")!;
        expect(plan.sessionIndex).toBe(7);
        expect(plan.updates.map(({ day, caseSessionIndex, sessionIndex }) => [day.id, caseSessionIndex, sessionIndex]))
            .toEqual([12, 11, 10, 9, 8, 7].map((from) => [`row-${from}`, from + 1, from + 1]));
        expect(plan.moves).toEqual(dates.slice(6).map((serviceDate, offset) => ({ serviceDate, from: offset + 7, to: offset + 8 })));
        expect(plan.planned).toBeNull();
    });

    it("preserves the explicit prefix and actual suffix dates by consuming one unused plan slot", () => {
        const input = source();
        const future = [
            "2026-12-24", "2026-12-26", "2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31",
            ...Array.from({ length: 21 }, (_, offset) => `2027-01-${String(offset + 2).padStart(2, "0")}`),
        ];
        const plan: ServiceRecordPlannedSession[] = [...dates, ...future].map((date, i) => ({
            sessionIndex: i + 1, serviceDate: date, originalDate: date, scheduleId: 1,
            employeeId: 99, assignmentId: "owner", provenanceVersion: "1",
        }));
        input.planned = plan;
        const planned = getPlans(input).find(({ serviceDate }) => serviceDate === "2026-12-15")?.planned;
        expect(planned?.slice(0, 6)).toEqual(plan.slice(0, 6));
        expect(planned?.[6]).toMatchObject({ sessionIndex: 7, serviceDate: "2026-12-15", originalDate: "2026-12-15" });
        expect(planned?.slice(7).map(({ serviceDate }) => serviceDate)).toEqual([...dates.slice(6), ...future.slice(0, -1)]);
        expect(planned).toHaveLength(40);
    });

    it("supports nonaligned indices outside the contracted slots after moving", () => {
        const input = source();
        input.days[6]!.sessionIndex = 40;
        const plan = getPlans(input).find(({ serviceDate }) => serviceDate === "2026-12-15");
        expect(plan?.updates.at(-1)).toMatchObject({ caseSessionIndex: 8, sessionIndex: 41 });
    });

    it("rejects an insertion that would block a moved draft's aligned caregiver save", () => {
        const input = source();
        input.days[5]!.sessionIndex = 8;
        Object.assign(input.days[6]!, { sessionIndex: 20, locked: false, submittedAt: null });
        input.days[7]!.sessionIndex = 30;
        expect(getPlans(input).map(({ serviceDate }) => serviceDate)).not.toContain("2026-12-15");
    });

    it.each(["draft", "empty"])("rejects a moved key that blocks an unchanged %s slot", (slot) => {
        const input = source();
        input.days[4]!.sessionIndex = 30;
        Object.assign(input.days[5]!, { sessionIndex: 20, locked: false, submittedAt: null });
        input.days[6]!.sessionIndex = 5;
        if (slot === "empty") input.days.splice(5, 1);
        expect(getPlans(input).map(({ serviceDate }) => serviceDate)).not.toContain("2026-12-15");
    });

    it.each([7, 40])("allows a moved draft whose aligned write is safe with legacy key %i", (sessionIndex) => {
        const input = source();
        Object.assign(input.days[6]!, { sessionIndex, locked: false, submittedAt: null });
        const plan = getPlans(input).find(({ serviceDate }) => serviceDate === "2026-12-15");
        expect(plan?.updates.at(-1)).toMatchObject({ caseSessionIndex: 8, sessionIndex: sessionIndex + 1 });
    });

    it.each([15, 40])("rejects a locked prefix key that blocks future slot %i", (sessionIndex) => {
        const input = source();
        input.days[5]!.sessionIndex = sessionIndex;
        appendLaterDrafts(input);
        expect(getPlans(input).map(({ serviceDate }) => serviceDate)).not.toContain("2026-12-15");
    });

    it("rejects a future key held by a draft the caregiver can skip", () => {
        const input = source();
        Object.assign(input.days[6]!, { sessionIndex: 14, locked: false, submittedAt: null });
        appendLaterDrafts(input, 20);
        expect(getPlans(input).map(({ serviceDate }) => serviceDate)).not.toContain("2026-12-15");
    });

    it("allows later drafts that free their legacy keys as they are submitted in order", () => {
        const input = source();
        appendLaterDrafts(input, 14);
        const plan = getPlans(input).find(({ serviceDate }) => serviceDate === "2026-12-15");
        expect(plan?.updates.slice(0, 2)).toMatchObject([
            { caseSessionIndex: 15, sessionIndex: 31 },
            { caseSessionIndex: 14, sessionIndex: 15 },
        ]);
    });

    it("rejects a final insert collision with an unchanged prefix key", () => {
        const input = source();
        input.days[5]!.sessionIndex = 7;
        input.days[6]!.sessionIndex = 6;
        expect(getPlans(input).map(({ serviceDate }) => serviceDate)).not.toContain("2026-12-15");
    });

    it("rejects descending updates that collide before valid final keys can be reached", () => {
        const input = source();
        input.days[6]!.sessionIndex = 10;
        input.days[7]!.sessionIndex = 9;
        input.days[8]!.sessionIndex = 8;
        input.days[9]!.sessionIndex = 7;
        expect(getPlans(input)).toEqual([]);
    });

    it("rejects occupied dates, insufficient capacity, and ambiguous owners", () => {
        expect(getPlans().map(({ serviceDate }) => serviceDate)).not.toContain("2026-12-16");
        const input = source();
        input.totalSessions = 12;
        expect(getPlans(input)).toEqual([]);
        input.totalSessions = 40;
        input.activeAssignments.push({ ...input.activeAssignments[0]!, id: "another" });
        expect(getPlans(input)).toEqual([]);
    });

    it("projects prior edit badges through each insertion by revision order", () => {
        const confirmedAt = new Date("2026-12-24T10:00:00Z");
        const event = (id: string, revisionNumber: number, from: number, serviceDate: string) => ({
            id, createdAt: new Date("2026-12-24T09:00:00Z"), actorUserId: "actor",
            beforePayload: { revisionNumber },
            afterPayload: {
                serviceDate: "2026-12-15", sessionIndex: from,
                moves: [{ serviceDate, from, to: from + 1 }],
            },
        });
        const events = [event("second", 2, 8, "2026-12-16"), event("first", 1, 7, "2026-12-16")];
        expect(currentSessionIndexAfterInsertions(7, { revisionNumber: 1, confirmedAt }, events)).toBe(9);
        expect(currentSessionIndexAfterInsertions(7, { revisionNumber: 2, confirmedAt }, events)).toBe(7);
    });
});

describe("provider date exceptions and blank removal", () => {
    const weekdays = KR_BUILTIN_CALENDAR;
    function plannedSource(): MissingSessionSource {
        const input = source();
        const serviceDates = ["2026-12-24", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31"];
        input.totalSessions = serviceDates.length;
        input.days = input.days.slice(0, 2).map((day, offset) => ({
            ...day, serviceDate: new Date(serviceDates[offset]!), submittedAt: new Date(serviceDates[offset]!),
        }));
        input.planned = serviceDates.map((date, offset) => ({
            sessionIndex: offset + 1, serviceDate: date, originalDate: date,
            assignmentId: "owner", scheduleId: 1, employeeId: 99, provenanceVersion: "1",
        }));
        return input;
    }

    function provider(input: MissingSessionSource, confirmedDate: string, includeNext = false) {
        return eligibleMissingSessionPlans(input, weekdays, "2027-01-04", { confirmedDate, includeNext })[0];
    }

    function apply(input: MissingSessionSource, plan: MissingSessionPlan, removeId?: string): MissingSessionSource {
        const days = input.days.filter(({ id }) => id !== removeId).map((day) => {
            const update = plan.updates.find((item) => item.day.id === day.id);
            return update ? { ...day, caseSessionIndex: update.caseSessionIndex, sessionIndex: update.sessionIndex } : day;
        });
        if (!removeId) days.push({
            id: plan.serviceDate, branchId: input.branchId, scheduleId: 1, employeeId: 99,
            caseSessionIndex: plan.sessionIndex, sessionIndex: plan.sessionIndex,
            locked: false, submittedAt: null, serviceDate: new Date(plan.serviceDate),
        });
        return { ...input, planned: plan.planned, days: days.sort((a, b) => a.caseSessionIndex! - b.caseSessionIndex!) };
    }

    function event(plan: MissingSessionPlan, action: "insert" | "undo") {
        const { serviceDate, sessionIndex, moves, restoreTail } = plan;
        return {
            id: serviceDate, createdAt: new Date(), actorUserId: null, beforePayload: { revisionNumber: 3 },
            afterPayload: { action, serviceDate, sessionIndex, moves: moves.map((move) => ({ ...move })), restoreTail: restoreTail ?? null },
        };
    }

    it.each(["2026-12-25", "2026-12-26", "2026-12-27"])("allows just the requested exception %s", (date) => {
        const input = plannedSource();
        expect(eligibleMissingSessionPlans(input, weekdays, "2026-12-30")).toEqual([]);
        const plan = provider(input, date)!;
        expect(plan.moves).toEqual([{ serviceDate: "2026-12-28", from: 2, to: 3 }]);
        expect(plan.planned?.map(({ serviceDate }) => serviceDate)).toEqual([
            "2026-12-24", date, "2026-12-28", "2026-12-29", "2026-12-30",
        ]);
        expect(weekdays.isBusinessDay(date)).toBe(false);
        const after = apply(input, plan);
        const undo = planMissingSessionRemoval(after, weekdays, date, readRemovalTail([event(plan, "insert")]))!;
        expect(undo.moves).toEqual([{ serviceDate: "2026-12-28", from: 3, to: 2 }]);
        expect(apply(after, undo, date)).toEqual(input);
    });

    it("restores dropped slots in stack order even if the first blank is removed first", () => {
        const initial = plannedSource();
        const first = provider(initial, "2026-12-25")!;
        const after = apply(initial, first);
        const second = provider(after, "2026-12-27")!;
        const both = apply(after, second);
        const events = [event(second, "insert"), event(first, "insert")];
        const undo = planMissingSessionRemoval(both, weekdays, first.serviceDate, readRemovalTail(events))!;
        expect(undo.updates.map(({ caseSessionIndex }) => caseSessionIndex)).toEqual([2, 3]);
        events.unshift(event(undo, "undo"));
        const remaining = apply(both, undo, first.serviceDate);
        const last = planMissingSessionRemoval(remaining, weekdays, second.serviceDate, readRemovalTail(events))!;
        expect(apply(remaining, last, second.serviceDate)).toEqual(initial);
        expect(readInsertionDetails(events[0]!)).toBeNull();
        const revision = { revisionNumber: 1, confirmedAt: new Date() };
        expect(currentSessionIndexAfterInsertions(2, revision, events)).toBe(3);
        expect(currentSessionIndexAfterInsertions(2, revision, [event(last, "undo"), ...events])).toBe(2);
    });

    it("keeps displaced dates until a late holiday is removed after an earlier blank", () => {
        const input = plannedSource();
        for (const date of ["2027-01-04", "2027-01-05"]) {
            input.planned!.push({
                ...input.planned![0]!, sessionIndex: ++input.totalSessions, serviceDate: date, originalDate: date,
            });
        }
        const gap = provider(input, "2026-12-25")!;
        const afterGap = apply(input, gap);
        const late = provider(afterGap, "2027-01-01", true)!;
        const both = apply(afterGap, late);
        const events = [event(late, "insert"), event(gap, "insert")];
        const removeGap = planMissingSessionRemoval(both, weekdays, gap.serviceDate, readRemovalTail(events))!;
        const remaining = apply(both, removeGap, gap.serviceDate);
        expect(remaining.planned?.map((slot) => slot.serviceDate)).toEqual([
            "2026-12-24", "2026-12-28", "2027-01-01", "2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07",
        ]);
        events.unshift(event(removeGap, "undo"));
        const removeLate = planMissingSessionRemoval(remaining, weekdays, late.serviceDate, readRemovalTail(events))!;
        expect(apply(remaining, removeLate, late.serviceDate)).toEqual(input);
    });

    it("accepts an exceptional next date without moving records and restores overlapping plan dates", () => {
        const input = plannedSource();
        const date = "2027-01-01";
        expect(provider(input, date)).toBeUndefined();
        expect(provider(input, "2026-12-29", true)).toBeUndefined();
        const plan = provider(input, date, true)!;
        expect(plan.moves).toEqual([]);
        expect(plan.planned?.slice(2).map(({ serviceDate }) => serviceDate))
            .toEqual([date, "2027-01-04", "2027-01-05"]);
        const after = apply(input, plan);
        const undo = planMissingSessionRemoval(after, weekdays, date, readRemovalTail([event(plan, "insert")]))!;
        expect(apply(after, undo, date)).toEqual(input);
    });

    it("allows the first exceptional day and handles missing dates on an unplanned case", () => {
        const input = plannedSource();
        input.planned = null;
        const date = "2026-12-25";
        expect(provider({ ...input, days: [] }, date, true)).toMatchObject({ sessionIndex: 1, moves: [] });
        const after = apply(input, provider(input, date)!);
        const undo = planMissingSessionRemoval(after, weekdays, date, null)!;
        expect(apply(after, undo, date)).toEqual(input);
    });

    it("rejects invalid, future, duplicate and out-of-coverage dates", () => {
        const input = plannedSource();
        for (const date of ["2026-12-35", "2027-01-10", "2026-12-28", "2026-12-06"]) {
            expect(provider(input, date, true)).toBeUndefined();
        }
        input.activeAssignments[0]!.startDate = "2026-12-27";
        expect(provider(input, "2026-12-25")).toBeUndefined();
    });

    it("refuses to remove a submitted, foreign or unrestorable row", () => {
        const input = plannedSource();
        const date = "2026-12-25";
        const plan = provider(input, date)!;
        const after = apply(input, plan);
        const tail = plan.restoreTail!;
        expect(planMissingSessionRemoval(after, weekdays, date, null)).toBeNull();
        expect(planMissingSessionRemoval(after, weekdays, "row-1", tail)).toBeNull();
        after.days[1]!.employeeId = 200;
        expect(planMissingSessionRemoval(after, weekdays, date, tail)).toBeNull();
        Object.assign(after.days[1]!, { employeeId: 99, submittedAt: new Date() });
        expect(planMissingSessionRemoval(after, weekdays, date, tail)).toBeNull();
    });
});
