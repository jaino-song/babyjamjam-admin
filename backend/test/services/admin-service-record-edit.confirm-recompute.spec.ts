import type { ServiceRecordEditConfirmResponse } from "@babyjamjam/shared/types/service-record";
import { ConflictException, Logger } from "@nestjs/common";

import { AdminServiceRecordEditService } from "application/services/admin-service-record-edit.service";
import type { HolidayCalendarService } from "application/services/holiday-calendar.service";
import type { ServiceRecordCaseEventBus } from "application/services/service-record-case-event-bus.service";
import {
    SERVICE_RECORD_CASE_STATUS,
    ServiceRecordLifecycleService,
} from "application/services/service-record-lifecycle.service";
import { ServiceRecordEditConflictError } from "domain/errors/service-record-edit.error";
import type { IServiceRecordEditRepository } from "domain/repositories/service-record-edit.repository.interface";
import { KR_BUILTIN_CALENDAR } from "domain/utils/business-days";
import type { PrismaService } from "infrastructure/database/prisma.service";
import type { OwnerRecordJsonRequest } from "interface/dto/owner-record-json.dto";

const BRANCH_ID = "branch-1";
const CASE_ID = "adbd34d6-0089-4cbb-9871-5389aabef839";
const CLIENT_ID = 12;
const USER_ID = "owner-1";
const DRAFT_ID = "dd82b425-3943-46dd-b856-6bc85d8c0127";
const IDEMPOTENCY_KEY = "621f0ddc-861f-4941-8af7-e042aeac6de2";
const DRAFT_REQUEST = {
    expectedDraftVersion: 1,
    previewId: "srp_" + "a".repeat(64),
    idempotencyKey: IDEMPOTENCY_KEY,
};
const OWNER_PRINCIPAL = { branchId: BRANCH_ID, userId: USER_ID, sessionId: "session-1", tokenVersion: 1 };
const OWNER_TARGET = { caseId: CASE_ID, clientId: CLIENT_ID };
const OWNER_REQUEST: OwnerRecordJsonRequest = {
    idempotencyKey: IDEMPOTENCY_KEY,
    expectedCaseVersion: 6,
    expectedSourceFingerprint: "b".repeat(64),
    operations: [{ op: "fill", sessionIndex: 1, serviceDate: "2026-09-07", changes: { notes: "Session complete" } }],
};
const OWNER_RECEIPT = {
    ...OWNER_TARGET,
    status: "confirmed",
    caseVersion: 7,
    revisionId: null,
    revisionNumber: null,
    documentStatus: "waiting_for_completion",
    confirmedAt: "2026-09-09T00:00:00.000Z",
} as const;
const CONFIRMED: ServiceRecordEditConfirmResponse = {
    ...OWNER_RECEIPT,
    draftId: DRAFT_ID,
    draftVersion: 2,
};
const SIBLINGS = ["sibling-1", "sibling-2"].map((caseId): NonNullable<ServiceRecordEditConfirmResponse["siblings"]>[number] => ({
    caseId,
    caseVersion: 3,
    revisionId: null,
    revisionNumber: null,
    documentStatus: "waiting_for_completion",
}));

function deferred() {
    let resolve: () => void = () => undefined;
    const promise = new Promise<void>((done) => { resolve = done; });
    return { promise, resolve };
}

function setup(confirmed: ServiceRecordEditConfirmResponse = CONFIRMED, replayed = false) {
    const trace: string[] = [];
    const repository = {
        confirmDraft: jest.fn(async () => {
            trace.push("draft:resolved");
            return confirmed;
        }),
        confirmOwnerJson: jest.fn(async () => {
            trace.push("owner:resolved");
            return { confirmed, replayed };
        }),
    };
    const calendar = { ...KR_BUILTIN_CALENDAR, marker: "branch calendar" };
    const holidayCalendar = { forBranch: jest.fn().mockResolvedValue(calendar) };
    const caseEventBus = {
        emit: jest.fn(({ caseId }: Parameters<ServiceRecordCaseEventBus["emit"]>[0]) => {
            trace.push(`emit:${caseId}`);
        }),
    };
    const lifecycle = {
        recompute: jest.fn<Promise<void>, Parameters<ServiceRecordLifecycleService["recompute"]>>()
            .mockImplementation(async (caseId) => {
                trace.push(`recompute:${caseId}`);
            }),
    };
    const dependencies = [
        repository as unknown as IServiceRecordEditRepository,
        holidayCalendar as unknown as HolidayCalendarService,
        caseEventBus as unknown as ServiceRecordCaseEventBus,
    ] as const;
    const service = new AdminServiceRecordEditService(
        ...dependencies,
        undefined,
        lifecycle as unknown as ServiceRecordLifecycleService,
    );
    return { service, trace, repository, calendar, caseEventBus, lifecycle, dependencies };
}

describe("AdminServiceRecordEditService confirm lifecycle recompute", () => {
    afterEach(() => {
        jest.restoreAllMocks();
        jest.useRealTimers();
    });

    it("awaits each household recompute after the draft confirm commits and before emitting any events", async () => {
        const response = { ...CONFIRMED, siblings: SIBLINGS };
        const { service, repository, lifecycle, caseEventBus, calendar, trace } = setup(response);
        const repositoryStarted = deferred();
        const repositoryCommitted = deferred();
        const firstStarted = deferred();
        const firstFinished = deferred();
        repository.confirmDraft.mockImplementationOnce(async () => {
            repositoryStarted.resolve();
            await repositoryCommitted.promise;
            trace.push("draft:resolved");
            return response;
        });
        lifecycle.recompute.mockImplementationOnce(async (caseId) => {
            trace.push(`recompute:${caseId}`);
            firstStarted.resolve();
            await firstFinished.promise;
        });

        const confirmation = service.confirmDraft(BRANCH_ID, DRAFT_ID, USER_ID, DRAFT_REQUEST);
        try {
            await Promise.race([repositoryStarted.promise, confirmation]);
            expect(repository.confirmDraft).toHaveBeenCalledTimes(1);
            expect(lifecycle.recompute).not.toHaveBeenCalled();
            expect(caseEventBus.emit).not.toHaveBeenCalled();
            repositoryCommitted.resolve();

            await Promise.race([firstStarted.promise, confirmation]);
            expect(lifecycle.recompute).toHaveBeenCalledTimes(1);
            expect(caseEventBus.emit).not.toHaveBeenCalled();
            expect(trace).toEqual(["draft:resolved", `recompute:${CASE_ID}`]);
        } finally {
            repositoryCommitted.resolve();
            firstFinished.resolve();
        }

        await expect(confirmation).resolves.toBe(response);
        expect(lifecycle.recompute.mock.calls).toStrictEqual(
            [CASE_ID, "sibling-1", "sibling-2"].map((caseId) => [caseId, undefined, calendar, { preserveVersion: true }]),
        );
        for (const [, , passedCalendar] of lifecycle.recompute.mock.calls) {
            expect(passedCalendar).toBe(calendar);
        }
        expect(caseEventBus.emit).toHaveBeenCalledTimes(3);
        expect(trace).toEqual([
            "draft:resolved",
            `recompute:${CASE_ID}`, "recompute:sibling-1", "recompute:sibling-2",
            `emit:${CASE_ID}`, "emit:sibling-1", "emit:sibling-2",
        ]);
    });

    it("recomputes just the confirmed case when there are no siblings", async () => {
        const { service, lifecycle, calendar } = setup();

        await expect(service.confirmDraft(BRANCH_ID, DRAFT_ID, USER_ID, DRAFT_REQUEST)).resolves.toBe(CONFIRMED);

        expect(lifecycle.recompute.mock.calls).toStrictEqual([[CASE_ID, undefined, calendar, { preserveVersion: true }]]);
    });

    it.each([new ConflictException(), new Error("do not log this message")])(
        "continues draft recompute and emits after a %p",
        async (error) => {
            const response = { ...CONFIRMED, siblings: SIBLINGS.slice(0, 1) };
            const { service, lifecycle, caseEventBus, calendar } = setup(response);
            const errorLog = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
            lifecycle.recompute.mockRejectedValueOnce(error);

            await expect(service.confirmDraft(BRANCH_ID, DRAFT_ID, USER_ID, DRAFT_REQUEST)).resolves.toBe(response);

            expect(lifecycle.recompute.mock.calls).toStrictEqual([
                [CASE_ID, undefined, calendar, { preserveVersion: true }],
                ["sibling-1", undefined, calendar, { preserveVersion: true }],
            ]);
            expect(caseEventBus.emit).toHaveBeenCalledTimes(2);
            expect(errorLog.mock.calls).toStrictEqual([[{
                event: "service_record_confirm_recompute_failed",
                branchId: BRANCH_ID,
                clientId: CLIENT_ID,
                caseId: CASE_ID,
                errorName: error.name,
            }]]);
        },
    );

    it("does not recompute or emit when the draft repository reports a conflict", async () => {
        const { service, repository, lifecycle, caseEventBus } = setup();
        repository.confirmDraft.mockRejectedValueOnce(new ServiceRecordEditConflictError());

        await expect(service.confirmDraft(BRANCH_ID, DRAFT_ID, USER_ID, DRAFT_REQUEST)).rejects.toBeInstanceOf(ConflictException);

        expect(lifecycle.recompute).not.toHaveBeenCalled();
        expect(caseEventBus.emit).not.toHaveBeenCalled();
    });

    it("still confirms and emits when constructed with only three arguments", async () => {
        const { dependencies, trace } = setup();
        const service = new AdminServiceRecordEditService(...dependencies);

        await expect(service.confirmDraft(BRANCH_ID, DRAFT_ID, USER_ID, DRAFT_REQUEST)).resolves.toBe(CONFIRMED);

        expect(trace).toEqual(["draft:resolved", `emit:${CASE_ID}`]);
    });

    it("recomputes a fresh owner JSON confirm without passing a calendar before emitting", async () => {
        const { service, lifecycle, trace } = setup();

        await expect(service.confirmOwnerRecordJson(OWNER_PRINCIPAL, OWNER_TARGET, OWNER_REQUEST)).resolves.toEqual(OWNER_RECEIPT);

        expect(lifecycle.recompute.mock.calls).toStrictEqual([[CASE_ID, undefined, undefined, { preserveVersion: true }]]);
        expect(trace).toEqual(["owner:resolved", `recompute:${CASE_ID}`, `emit:${CASE_ID}`]);
    });

    it("neither recomputes nor emits on an owner JSON replay", async () => {
        const { service, lifecycle, caseEventBus, trace } = setup(CONFIRMED, true);

        await expect(service.confirmOwnerRecordJson(OWNER_PRINCIPAL, OWNER_TARGET, OWNER_REQUEST)).resolves.toEqual(OWNER_RECEIPT);

        expect(lifecycle.recompute).not.toHaveBeenCalled();
        expect(caseEventBus.emit).not.toHaveBeenCalled();
        expect(trace).toEqual(["owner:resolved"]);
    });

    it("still returns the owner JSON receipt and emits when recompute rejects", async () => {
        const { service, lifecycle, trace } = setup();
        jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
        lifecycle.recompute.mockImplementationOnce(async (caseId) => {
            trace.push(`recompute:${caseId}`);
            throw new Error("lifecycle write failed");
        });

        await expect(service.confirmOwnerRecordJson(OWNER_PRINCIPAL, OWNER_TARGET, OWNER_REQUEST)).resolves.toEqual(OWNER_RECEIPT);

        expect(trace).toEqual(["owner:resolved", `recompute:${CASE_ID}`, `emit:${CASE_ID}`]);
    });

    it("uses the lifecycle class as the fifth constructor token", () => {
        expect(Reflect.getMetadata("design:paramtypes", AdminServiceRecordEditService)[4]).toBe(ServiceRecordLifecycleService);
    });

    it("moves an awaiting case with all sessions submitted to ready without incrementing its version", async () => {
        jest.useFakeTimers({ now: new Date(CONFIRMED.confirmedAt) });
        const { dependencies } = setup();
        const record = {
            id: CASE_ID,
            branchId: BRANCH_ID,
            clientId: CLIENT_ID,
            status: SERVICE_RECORD_CASE_STATUS.AWAITING_COMPLETION,
            version: CONFIRMED.caseVersion,
            startDate: new Date("2026-09-07"),
            endDate: new Date("2026-09-08"),
            requiredSessionCount: 2,
            finalizationDueAt: new Date("2026-09-08T11:00:00.000Z"),
            completedAt: null,
            momName: "산모",
            momBirth: "900101",
            babyName: "아기",
            babyBirth: "260701",
            deliveryType: "자연분만",
            babyWeight: "3.2",
            assignments: [{ employeeId: 1, schedule: { replaced: false } }],
            days: ["2026-09-07", "2026-09-08"].map((serviceDate, index) => ({
                caseSessionIndex: index + 1,
                serviceDate: new Date(serviceDate),
                locked: true,
                momApproval: "approved",
            })),
        };
        const update = jest.fn(async ({ data }: { data: object }) => ({ ...record, ...data }));
        const prisma = {
            service_record_case: { findUnique: jest.fn().mockResolvedValue(record), update },
        };
        const lifecycle = new ServiceRecordLifecycleService(prisma as unknown as PrismaService, dependencies[1]);
        const service = new AdminServiceRecordEditService(...dependencies, undefined, lifecycle);

        await expect(service.confirmDraft(BRANCH_ID, DRAFT_ID, USER_ID, DRAFT_REQUEST)).resolves.toBe(CONFIRMED);

        expect(update).toHaveBeenCalledTimes(1);
        expect(update).toHaveBeenCalledWith({
            where: { id: CASE_ID, branchId: BRANCH_ID },
            data: expect.objectContaining({
                status: "READY_TO_FINALIZE",
                completedAt: expect.any(Date),
            }),
        });
        expect(update.mock.calls[0]?.[0].data).not.toHaveProperty("version");
    });
});
