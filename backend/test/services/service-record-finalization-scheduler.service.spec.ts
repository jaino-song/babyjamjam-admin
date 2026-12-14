import { Logger } from "@nestjs/common";
import { ServiceRecordFinalizationSchedulerService } from "application/services/service-record-finalization-scheduler.service";
import { createSchedulerLeaseMock } from "../utils/mocks/scheduler-lease.mock";

describe("ServiceRecordFinalizationSchedulerService", () => {
    const createFinalizationService = () => ({
        backfillCompletedClients: jest.fn().mockResolvedValue(0),
        processDueCases: jest.fn().mockResolvedValue(0),
    });

    it("skips the run when the scheduler lease is not held", async () => {
        const finalizationService = createFinalizationService();
        const service = new ServiceRecordFinalizationSchedulerService(
            finalizationService as never,
            createSchedulerLeaseMock(false),
        );

        await service.finalizeDueServiceRecords();

        expect(finalizationService.backfillCompletedClients).not.toHaveBeenCalled();
        expect(finalizationService.processDueCases).not.toHaveBeenCalled();
    });

    it("runs the completion backfill before processing due cases under the lease", async () => {
        const finalizationService = createFinalizationService();
        const service = new ServiceRecordFinalizationSchedulerService(
            finalizationService as never, createSchedulerLeaseMock(true),
        );

        await service.finalizeDueServiceRecords();

        expect(finalizationService.backfillCompletedClients).toHaveBeenCalledTimes(1);
        expect(finalizationService.processDueCases).toHaveBeenCalledTimes(1);
        expect(finalizationService.backfillCompletedClients.mock.invocationCallOrder[0])
            .toBeLessThan(finalizationService.processDueCases.mock.invocationCallOrder[0]!);
    });

    it("processes due cases in the same tick when the completion backfill fails", async () => {
        const finalizationService = createFinalizationService();
        finalizationService.backfillCompletedClients.mockRejectedValueOnce(new Error("backfill failed"));
        const service = new ServiceRecordFinalizationSchedulerService(
            finalizationService as never, createSchedulerLeaseMock(true),
        );

        await service.finalizeDueServiceRecords();

        expect(finalizationService.backfillCompletedClients).toHaveBeenCalledTimes(1);
        expect(finalizationService.processDueCases).toHaveBeenCalledTimes(1);
    });

    it("stops the tick and enters cooldown when the backfill loses database connectivity", async () => {
        const finalizationService = createFinalizationService();
        finalizationService.backfillCompletedClients.mockRejectedValueOnce(
            Object.assign(new Error("Database unavailable"), { code: "P1001" }),
        );
        const service = new ServiceRecordFinalizationSchedulerService(
            finalizationService as never, createSchedulerLeaseMock(true),
        );
        const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

        try {
            await service.finalizeDueServiceRecords();
            await service.finalizeDueServiceRecords();

            expect(finalizationService.backfillCompletedClients).toHaveBeenCalledTimes(1);
            expect(finalizationService.processDueCases).not.toHaveBeenCalled();
            expect(warn).toHaveBeenCalledWith(expect.stringContaining("(P1001: Database unavailable)"));
        } finally {
            warn.mockRestore();
        }
    });
});
