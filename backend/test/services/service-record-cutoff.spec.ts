import { Logger } from "@nestjs/common";
import { ClientService } from "application/services/client.service";
import { ServiceRecordFinalizationService } from "application/services/service-record-finalization.service";
import { ServiceRecordLifecycleService } from "application/services/service-record-lifecycle.service";
import { readServiceRecordCutoff } from "application/services/service-record-cutoff";
import { CreateClientUsecase } from "application/usecases/client/create-client.usecase";
import { ServiceRecordEditRepository } from "infrastructure/database/repositories/service-record-edit.repository";
import { createHolidayCalendarStub } from "../utils/holiday-calendar.stub";

function settings(value?: string) {
    return { system_setting: { findUnique: jest.fn().mockResolvedValue(value === undefined ? null : { value }) } };
}

describe("readServiceRecordCutoff", () => {
    it.each([
        ["2026-12-14T03:00Z", "2026-12-14T03:00:00.000Z"],
        ["2026-12-14T12:00+09:00", "2026-12-14T03:00:00.000Z"],
        ["2026-12-13T20:30:45.12-06:30", "2026-12-14T03:00:45.120Z"],
        ["2028-02-29T03:00:00.001Z", "2028-02-29T03:00:00.001Z"],
    ])("parses %s as %s", async (value, expected) => {
        await expect(readServiceRecordCutoff(settings(value))).resolves.toEqual(new Date(expected));
    });

    it.each([
        "",
        "2026-12-14T12:00",
        "2026-02-30T12:00Z",
        "2026-02-29T12:00Z",
        "2026-12-14T12:00+9:00",
        "2026-12-14T12:00+24:00",
        "2026-12-14T12:00+09:60",
        "2026-12-14T24:00Z",
        "2026-12-14T12:00:60Z",
        "2026-12-14T12:00:00.1234Z",
        "2026-12-14T12:00Z\n",
    ])("rejects malformed cutoff %j", async (value) => {
        await expect(readServiceRecordCutoff(settings(value))).rejects.toMatchObject({ status: 500 });
    });

    it("reads only the cutoff key and re-reads it when a row appears", async () => {
        const tx = settings();
        await expect(readServiceRecordCutoff(tx)).resolves.toBeNull();
        tx.system_setting.findUnique.mockResolvedValue({ value: "2026-12-14T12:00+09:00" });
        await expect(readServiceRecordCutoff(tx)).resolves.toEqual(new Date("2026-12-14T03:00:00Z"));
        expect(tx.system_setting.findUnique.mock.calls).toEqual([
            [{ where: { key: "service_record_in_house_cutoff_at" } }],
            [{ where: { key: "service_record_in_house_cutoff_at" } }],
        ]);
    });
});

describe("invalid cutoff isolation", () => {
    const branchId = "11111111-1111-4111-8111-111111111111";
    const caseId = "22222222-2222-4222-8222-222222222222";
    const draftId = "33333333-3333-4333-8333-333333333333";
    const actorUserId = "44444444-4444-4444-8444-444444444444";

    it("logs an invalid cutoff and makes no claim while an absent row lets the case send", async () => {
        const candidate = { id: caseId, branchId, finalizationAttempts: 0, status: "READY_TO_FINALIZE" };
        const tx = {
            ...settings("invalid"),
            service_record_case: {
                findMany: jest.fn(({ where }) => where.snapshotChunks ? [candidate] : []),
                count: jest.fn().mockResolvedValue(0),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            service_record_token: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
        };
        const transaction = jest.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx));
        const executeCase = jest.fn().mockResolvedValue({ documentId: "doc-1", documentIds: ["doc-1"], chunkCount: 1 });
        const service = new ServiceRecordFinalizationService({ ...tx, $transaction: transaction } as never,
            {} as never, { executeCase } as never, createHolidayCalendarStub());
        const log = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
        try {
            await expect(service.processDueCases()).resolves.toBe(0);
            expect(log).toHaveBeenCalledWith("Service record finalization could not read the in-house cutoff");
            expect(transaction).not.toHaveBeenCalled();
            expect(executeCase).not.toHaveBeenCalled();
            tx.system_setting.findUnique.mockResolvedValue(null);
            await expect(service.processDueCases()).resolves.toBe(1);
            expect(transaction).toHaveBeenCalled();
            expect(executeCase).toHaveBeenCalledTimes(1);
        } finally {
            log.mockRestore();
        }
    });

    it("returns 500 before preparing or writing a confirm and accepts the same draft without a row", async () => {
        const date = "2026-09-01";
        const draft = { id: draftId, status: "ACTIVE", draftVersion: 1, serviceRecordCaseId: caseId };
        const source = { caseId, caseVersion: 1, client: { id: 1, startDate: date, endDate: date }, assignments: [] };
        const tx = {
            ...settings("invalid"),
            $queryRaw: jest.fn().mockResolvedValue([]),
            $executeRaw: jest.fn(),
            service_record_edit_draft: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
        };
        const repository = new ServiceRecordEditRepository({
            $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx),
        } as never);
        const reads = repository as unknown as { findDraftByIdWithClient: () => Promise<typeof draft>; loadSourceWithClient: () => Promise<typeof source> };
        jest.spyOn(reads, "findDraftByIdWithClient").mockResolvedValue(draft);
        jest.spyOn(reads, "loadSourceWithClient").mockResolvedValue(source);
        const prepare = jest.fn().mockReturnValue({
            caseId, clientId: 1, sourceFingerprint: "a".repeat(64), status: "no_changes",
            startDate: date, endDate: date, newSessions: [],
        });
        const confirm = () => repository.confirmDraft({
            branchId, draftId, actorUserId, expectedDraftVersion: 1, previewId: `srp_${"a".repeat(64)}`,
            idempotencyKey: actorUserId, requestFingerprint: "b".repeat(64), prepare,
        });
        await expect(confirm()).rejects.toMatchObject({ status: 500, response: { code: "INTERNAL_ERROR" } });
        expect(prepare).not.toHaveBeenCalled();
        expect(tx.$executeRaw).not.toHaveBeenCalled();
        expect(tx.service_record_edit_draft.updateMany).not.toHaveBeenCalled();

        tx.system_setting.findUnique.mockResolvedValue(null);
        await expect(confirm()).resolves.toMatchObject({ status: "no_changes", documentStatus: "not_required" });
        expect(tx.service_record_edit_draft.updateMany).toHaveBeenCalledTimes(1);
    });

    it("lets public client registration create a service record alongside an invalid cutoff", async () => {
        const date = "2026-09-01";
        const period = { startDate: new Date(date), endDate: new Date(date) };
        let clientId = 0;
        const clientRepository = {
            create: jest.fn(async (_branch: string, client: object) => ({ ...client, id: ++clientId })),
        };
        const createCase = jest.fn(async ({ data }) => ({ ...data, id: caseId }));
        const tx = {
            ...settings(),
            client: { findUnique: jest.fn(async () => ({
                ...period, branchId, duration: 1, employeeSchedules: [], serviceStatus: "active", bookingConfirmedAt: period.startDate,
            })) },
            service_record_case: { findMany: jest.fn().mockResolvedValue([]), create: createCase },
            service_record_token: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
        };
        const prisma = { ...tx, $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx) };
        const calendar = createHolidayCalendarStub();
        const lifecycle = new ServiceRecordLifecycleService(prisma as never, calendar);
        jest.spyOn(lifecycle, "recompute").mockResolvedValue({} as never);
        const service = new ClientService(new CreateClientUsecase(clientRepository as never, calendar),
            undefined as never, undefined as never, undefined as never, undefined as never, undefined as never,
            prisma as never, clientRepository as never, undefined as never, undefined as never, undefined as never,
            calendar, undefined, undefined, lifecycle);
        const register = (name: string) => service.create(branchId, {
            name, startDate: date, endDate: date, serviceStatus: "active",
            voucherClient: false, breastPump: false, careCenter: null, applyMessageAutomation: false,
        });
        const baseline = await register("Baseline");
        tx.system_setting.findUnique.mockResolvedValue({ value: "invalid" });
        const registered = await register("Invalid cutoff");
        expect(registered.id).not.toBe(baseline.id);
        expect(createCase).toHaveBeenCalledTimes(2);
        expect(createCase).toHaveBeenLastCalledWith({ data: expect.objectContaining({
            branchId, clientId: registered.id, requiredSessionCount: 1,
        }) });
        expect(tx.system_setting.findUnique).not.toHaveBeenCalled();
    });
});
