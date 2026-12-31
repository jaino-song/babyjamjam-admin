import { Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ClientTerminationSettleSchedulerService } from "application/services/client-termination-settle-scheduler.service";
import type { ClientTerminationSettleService } from "application/services/client-termination-settle.service";
import { SchedulerExecutionGuard } from "application/services/scheduler-execution.guard";
import { captureBackendError } from "infrastructure/observability/service-record-sentry";
import { createSchedulerLeaseMock } from "../utils/mocks/scheduler-lease.mock";

jest.mock("infrastructure/observability/service-record-sentry", () => ({ captureBackendError: jest.fn() }));

const counts = { settled: 0, skipped: 0, waiting: 0, retried: 0, failed: 0 };

describe("ClientTerminationSettleSchedulerService", () => {
    const capture = jest.mocked(captureBackendError);

    function harness(held = true) {
        const settleDue = jest.fn().mockResolvedValue(counts);
        const service = new ClientTerminationSettleSchedulerService(
            { settleDue } as unknown as ClientTerminationSettleService, createSchedulerLeaseMock(held),
        );
        return { service, settleDue };
    }

    afterEach(() => {
        jest.restoreAllMocks();
        capture.mockClear();
    });

    it("C1 skips the tick without the lease", async () => {
        const { service, settleDue } = harness(false);
        await service.settleDueTerminations();
        expect(settleDue).not.toHaveBeenCalled();
    });

    it("C2 skips an overlapping tick while the first settlement is active", async () => {
        const { service, settleDue } = harness();
        let finishSettlement!: (value: typeof counts) => void;
        settleDue.mockReturnValueOnce(new Promise<typeof counts>((resolve) => { finishSettlement = resolve; }));
        const first = service.settleDueTerminations();
        try {
            await service.settleDueTerminations();
            expect(settleDue).toHaveBeenCalledTimes(1);
        } finally {
            finishSettlement(counts);
            await first;
        }
    });

    it("C3 captures a thrown error once and releases the guard for the next tick", async () => {
        jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
        const { service, settleDue } = harness();
        const error = new Error("settle failed");
        settleDue.mockRejectedValueOnce(error);
        await service.settleDueTerminations();
        await service.settleDueTerminations();
        expect(capture).toHaveBeenCalledTimes(1);
        expect(capture).toHaveBeenCalledWith(error, { handled: true, operation: "client-termination-settle-scheduler:tick" });
        expect(settleDue).toHaveBeenCalledTimes(2);
    });

    it("C4 starts a cooldown after a transient Prisma connectivity error", async () => {
        const enterCooldown = jest.spyOn(SchedulerExecutionGuard.prototype, "enterCooldown");
        const { service, settleDue } = harness();
        settleDue.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError("unreachable", {
            code: "P1001", clientVersion: "test",
        }));
        await service.settleDueTerminations();
        await service.settleDueTerminations();
        expect(capture).toHaveBeenCalledTimes(1);
        expect(enterCooldown).toHaveBeenCalledTimes(1);
        expect(settleDue).toHaveBeenCalledTimes(1);
    });

    it("C5 calls settleDue with a Date and logs only nonzero results", async () => {
        const log = jest.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
        const { service, settleDue } = harness();
        await service.settleDueTerminations();
        expect(settleDue).toHaveBeenCalledWith(expect.any(Date));
        expect(log).not.toHaveBeenCalled();

        settleDue.mockResolvedValueOnce({ ...counts, settled: 1 });
        await service.settleDueTerminations();
        expect(log).toHaveBeenCalledTimes(1);
    });
});
