import { ConflictException } from "@nestjs/common";

import { assertCorrectedSchedulePeriodsDoNotOverlap } from "application/policies/employee-schedule-invariants.policy";

const branchId = "branch-a";
const clientId = 1;
const date = (iso: string): Date => new Date(`${iso}T00:00:00.000Z`);
const interval = (start: string, end: string) => ({ startDate: date(start), endDate: date(end) });
const corrected = (scheduleId: number, start: string, end: string) => ({ scheduleId, ...interval(start, end) });
const stored = (id: number, start: string, end: string) => ({ id, ...interval(start, end) });
const overlapResponse = { response: { code: "EMPLOYEE_SCHEDULE_OVERLAP" } };

function world(schedules = [
    stored(10, "2026-04-13", "2026-04-16"),
    stored(11, "2026-04-20", "2026-04-23"),
]) {
    const findMany = jest.fn().mockResolvedValue(schedules);
    const transaction = { employee_schedule: { findMany } };
    const validate = (periods: ReadonlyArray<ReturnType<typeof corrected>>) =>
        assertCorrectedSchedulePeriodsDoNotOverlap(transaction as never, { branchId, clientId, periods });
    return { findMany, validate };
}

describe("assertCorrectedSchedulePeriodsDoNotOverlap", () => {
    it("rejects a corrected period that lands on another live schedule", async () => {
        const error = await world().validate([corrected(11, "2026-04-13", "2026-04-16")])
            .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getStatus()).toBe(409);
        expect(error).toMatchObject(overlapResponse);
    });

    it("uses the corrected period of both schedules when both move out of each other's way", async () => {
        await expect(world().validate([
            corrected(11, "2026-04-13", "2026-04-16"),
            corrected(10, "2026-04-17", "2026-04-20"),
        ])).resolves.toBeUndefined();
    });

    it("rejects two corrected periods that overlap only when both move", async () => {
        await expect(world().validate([
            corrected(10, "2026-04-27", "2026-04-30"),
            corrected(11, "2026-04-28", "2026-05-01"),
        ])).rejects.toMatchObject(overlapResponse);
    });

    it("ignores replaced and terminated schedules", async () => {
        const { findMany, validate } = world([stored(11, "2026-04-20", "2026-04-23")]);

        await expect(validate([corrected(11, "2026-04-13", "2026-04-16")])).resolves.toBeUndefined();
        expect(findMany).toHaveBeenCalledTimes(1);
        expect(findMany).toHaveBeenCalledWith({
            where: { branchId, clientId, replaced: false, terminatedAt: null },
            select: { id: true, startDate: true, endDate: true },
        });
    });

    it("treats a shared boundary day as an overlap", async () => {
        await expect(world().validate([corrected(11, "2026-04-16", "2026-04-19")]))
            .rejects.toMatchObject(overlapResponse);
    });

    it("ignores a corrected period of a schedule that is not live", async () => {
        await expect(world().validate([corrected(12, "2026-04-13", "2026-04-23")]))
            .resolves.toBeUndefined();
    });

    it("does not judge two uncorrected live schedules", async () => {
        const { validate } = world([
            stored(10, "2026-04-13", "2026-04-16"),
            stored(11, "2026-04-13", "2026-04-16"),
            stored(12, "2026-04-20", "2026-04-23"),
        ]);

        await expect(validate([corrected(12, "2026-04-27", "2026-04-30")])).resolves.toBeUndefined();
    });

    it("does not silently skip validation when the transaction lacks the schedule accessor", async () => {
        await expect(assertCorrectedSchedulePeriodsDoNotOverlap({} as never, {
            branchId, clientId, periods: [],
        })).rejects.toThrow(TypeError);
    });
});
