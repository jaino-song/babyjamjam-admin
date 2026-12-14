import { ServiceRecordFinalizationSchedulerService } from "application/services/service-record-finalization-scheduler.service";
import { createSchedulerLeaseMock } from "../utils/mocks/scheduler-lease.mock";

describe("ServiceRecordFinalizationSchedulerService", () => {
    const createConfigService = () => ({
        get: jest.fn((key: string) =>
            key === "SERVICE_RECORD_AUTO_FINALIZE_ENABLED" ? "true" : undefined),
    });

    const createFinalizationService = () => ({
        backfillCompletedClients: jest.fn().mockResolvedValue(0),
        processDueCases: jest.fn().mockResolvedValue(0),
    });

    it("skips the run when the scheduler lease is not held", async () => {
        const configService = createConfigService();
        const finalizationService = createFinalizationService();
        const service = new ServiceRecordFinalizationSchedulerService(
            configService as never,
            finalizationService as never,
            createSchedulerLeaseMock(false),
        );

        await service.finalizeDueServiceRecords();

        expect(finalizationService.backfillCompletedClients).not.toHaveBeenCalled();
        expect(finalizationService.processDueCases).not.toHaveBeenCalled();
    });

    it("runs the completion backfill under the lease even when auto-finalization is off", async () => {
        const finalizationService = createFinalizationService();
        const service = new ServiceRecordFinalizationSchedulerService(
            { get: () => "false" } as never, finalizationService as never, createSchedulerLeaseMock(true),
        );

        await service.finalizeDueServiceRecords();

        expect(finalizationService.backfillCompletedClients).toHaveBeenCalledTimes(1);
        expect(finalizationService.processDueCases).not.toHaveBeenCalled();
    });

    it("processes due cases in the same tick when the completion backfill fails", async () => {
        const finalizationService = createFinalizationService();
        finalizationService.backfillCompletedClients.mockRejectedValueOnce(new Error("backfill failed"));
        const service = new ServiceRecordFinalizationSchedulerService(
            createConfigService() as never, finalizationService as never, createSchedulerLeaseMock(true),
        );

        await service.finalizeDueServiceRecords();

        expect(finalizationService.backfillCompletedClients).toHaveBeenCalledTimes(1);
        expect(finalizationService.processDueCases).toHaveBeenCalledTimes(1);
    });
});
