import { ConflictException } from "@nestjs/common";
import type { service_record_day } from "@prisma/client";
import { blankPermissions, insertedBlanks } from "application/policies/service-record-inserted-blank.policy";
import { AdminServiceRecordMissingSessionService } from "application/services/admin-service-record-missing-session.service";
import { ServiceRecordEntryService } from "application/services/service-record-entry.service";
import { codeOnlyProblemBody } from "application/utils/problem-bodies";
import { KR_BUILTIN_CALENDAR } from "domain/utils/business-days";
import type { MissingSessionState } from "infrastructure/database/repositories/admin-service-record-missing-session.repository";
import { validate } from "class-validator";
import { CaregiverMissingSessionDto } from "interface/dto/service-record-entry.dto";

const scope = { branchId: "branch", clientId: 1, caseId: "case" };
const ctx = { tokenId: "token", branchId: "branch", employeeId: 2, scheduleId: 3, serviceRecordCaseId: "case" };
const holiday = "2026-12-27";
const insert = { action: "insert", serviceDate: holiday, confirm: false } as const;

function blank() {
    return {
        id: "blank", branchId: ctx.branchId, employeeId: 2, scheduleId: 3, sessionIndex: 2, caseSessionIndex: 2,
        serviceDate: new Date(holiday), answers: {}, etcService: null, notes: null, paymentConfirmed: false,
        momApproval: null, clientSignature: null, clientSignedAt: null, periodMismatchKeptAt: null,
        locked: false, submittedAt: null,
    } as service_record_day;
}

function fixture() {
    const dates = { startDate: new Date("2026-12-21"), endDate: new Date("2027-01-08") };
    const state = {
        record: {
            ...dates, babyId: null, version: 1, requiredSessionCount: 10, plannedSessions: null,
            currentUsableDocumentVersion: null, formVersion: 1,
            assignments: [{
                id: "assignment", ...dates, branchId: ctx.branchId, employeeId: 2, scheduleId: 3, updatedAt: dates.startDate,
                schedule: { ...dates, id: 3, branchId: ctx.branchId, clientId: 1, primaryEmployeeId: 2 },
                employee: { id: 2, name: "Fixture", branchId: ctx.branchId, deletedAt: null },
            }],
            days: ["2026-12-24", "2026-12-28"].map((serviceDate, index) => ({
                ...blank(), id: String(index), caseSessionIndex: index + 1, sessionIndex: index + 1,
                serviceDate: new Date(serviceDate), locked: true, submittedAt: new Date(serviceDate),
            })),
        },
        events: [], currentSchedule: { id: 3 }, babyOwners: [], client: { allowSundayService: false },
    } as unknown as MissingSessionState;
    const writeDaysAndPlan = jest.fn().mockResolvedValue("blank");
    const appendInTransaction = jest.fn();
    const tx = { admin_audit_event: { count: jest.fn().mockResolvedValue(1) } };
    const service = new AdminServiceRecordMissingSessionService(
        { withCase: (_scope: unknown, _confirm: boolean, fn: (tx: object, state: MissingSessionState) => Promise<unknown>) => fn(tx, state), writeDaysAndPlan } as never,
        { fromReadData: () => KR_BUILTIN_CALENDAR } as never,
        { recompute: () => ({ version: 2 }) } as never,
        { appendInTransaction } as never,
        { emit: jest.fn() } as never,
    );
    const revalidate = jest.fn();
    const run = (dto: CaregiverMissingSessionDto) => service.caregiverMissingSession(scope, { ctx, dto, validate: revalidate });
    return { state, run, writeDaysAndPlan, appendInTransaction, revalidate, service, tx };
}

describe("caregiver missing session", () => {
    beforeEach(() => jest.useFakeTimers({ now: new Date("2026-12-30") }));
    afterEach(() => { jest.useRealTimers(); });

    it("preserves only trusted stale-version hints on preview", async () => {
        const { service, writeDaysAndPlan, run, revalidate } = fixture();
        const entry = new ServiceRecordEntryService(
            { service_record_case: { findFirst: async () => ({ id: scope.caseId, clientId: scope.clientId }) } } as never,
            { currentEmployeeForWrite: async () => ({ name: "Fixture" }) } as never,
            {} as never, {} as never, undefined, undefined, undefined, service,
        );
        await expect(entry.missingSession(ctx, insert)).rejects.toMatchObject({
            status: 409, response: { errors: [{ pointer: "/insertionMarker" }] },
        });
        await expect(entry.missingSession(ctx, { ...insert, action: "undo", serviceDate: "2026-12-28" }, "1", "stale"))
            .rejects.toMatchObject({ status: 409, response: { errors: [{ pointer: "/rowVersion" }] } });
        revalidate.mockRejectedValueOnce(new ConflictException({
            code: "REQUEST_CONFLICT", errors: [{ pointer: "/rowVersion", detail: "internal" }],
        }));
        await expect(run(insert)).rejects.toHaveProperty("response", codeOnlyProblemBody("REQUEST_CONFLICT"));
        expect(writeDaysAndPlan).not.toHaveBeenCalled();
    });

    it("requires explicit confirmation for an exception and keeps calendar flags intact", async () => {
        const { run, writeDaysAndPlan, appendInTransaction, revalidate, state, tx } = fixture();
        const preview = await run(insert);
        const confirm = { ...insert, fingerprint: preview.fingerprint, confirm: true };
        expect(preview).toMatchObject({ requiresHolidayConfirmation: true, sessionIndex: 2,
            moves: [{ serviceDate: "2026-12-28", from: 2, to: 3 }] });
        await expect(run(confirm)).rejects.toBeInstanceOf(ConflictException);
        expect(writeDaysAndPlan).not.toHaveBeenCalled();
        await expect(run({ ...confirm, holidayConfirmed: true })).resolves.toMatchObject({
            insertionMarker: "1", rowId: "blank",
        });
        expect(revalidate).toHaveBeenCalledTimes(3);
        expect(appendInTransaction).toHaveBeenCalledWith(tx, expect.objectContaining({
            after: expect.objectContaining({ action: "insert", employeeId: 2, dayId: "blank", holidayConfirmed: true }),
        }));
        expect(state.client.allowSundayService).toBe(false);
    });

    it("rejects stale previews, changed assignment and conflicting edits", async () => {
        const { run, state, writeDaysAndPlan } = fixture();
        const preview = await run(insert);
        state.record.version++;
        await expect(run({ ...insert, confirm: true, holidayConfirmed: true, fingerprint: preview.fingerprint }))
            .rejects.toBeInstanceOf(ConflictException);
        state.competingChange = true;
        await expect(run(insert)).rejects.toBeInstanceOf(ConflictException);
        state.competingChange = false;
        state.currentSchedule!.id++;
        await expect(run(insert)).rejects.toBeInstanceOf(ConflictException);
        expect(writeDaysAndPlan).not.toHaveBeenCalled();
    });

    it("rejects removal of a draft, unsigned normal day or another caregiver's blank", async () => {
        const { run, state } = fixture();
        state.record.days[1]!.caseSessionIndex = state.record.days[1]!.sessionIndex = 3;
        const day = blank();
        state.record.days.splice(1, 0, day);
        const undo = { ...insert, action: "undo" } as const;
        await expect(run(undo)).rejects.toBeInstanceOf(ConflictException);
        const detail = { action: "insert", dayId: day.id, employeeId: 7, serviceDate: holiday };
        state.events.push({ id: "insert", actorUserId: null, createdAt: new Date(), beforePayload: null, afterPayload: detail });
        await expect(run(undo)).rejects.toBeInstanceOf(ConflictException);
        detail.employeeId = 2;
        await expect(run(undo)).resolves.toMatchObject({ moves: [{ serviceDate: "2026-12-28", from: 3, to: 2 }] });
        day.answers = { recorded: true };
        await expect(run(undo)).rejects.toBeInstanceOf(ConflictException);
        day.answers = {};
        day.clientSignature = "fixture";
        expect(blankPermissions(insertedBlanks(state.events), day, ctx)).toEqual({});
        await expect(run(undo)).rejects.toBeInstanceOf(ConflictException);
    });

    it("rejects invalid date, action, missing fingerprint and nonboolean consent", async () => {
        const errors = await validate(Object.assign(new CaregiverMissingSessionDto(), {
            serviceDate: "2026-02-29", confirm: true, action: "delete", holidayConfirmed: "true",
        }));
        expect(errors.map(({ property }) => property).sort()).toEqual(["action", "fingerprint", "holidayConfirmed", "serviceDate"]);
    });
});
