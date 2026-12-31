import { MessageRetrySchedulerService } from "application/services/message-retry-scheduler.service";
import { SmsRetryApprovalUnavailableError, SmsRetryService } from "application/services/sms-retry.service";
import { MessageLogEntity } from "domain/entities/message-log.entity";
import { IMessageLogRepository } from "domain/repositories/message-log.repository.interface";
import { captureBackendError } from "infrastructure/observability/service-record-sentry";
import { createSchedulerLeaseMock } from "../utils/mocks/scheduler-lease.mock";

jest.mock("infrastructure/observability/service-record-sentry", () => ({
    captureBackendError: jest.fn(),
}));

describe("MessageRetrySchedulerService", () => {
    const createLog = (
        provider: string,
        retrySafety?: string,
        triggerJobId: string | null = provider === "aligo_sms" ? "trigger-77" : null,
    ) =>
        MessageLogEntity.reconstitute(
            provider === "aligo_sms" ? 77 : 78,
            "branch-1",
            provider,
            provider === "aligo_sms" ? "client_greeting_sms" : "CLIENT_CREATED",
            triggerJobId,
            "01012345678",
            7,
            "message",
            retrySafety ? { retrySafety } : {},
            "failed",
            null,
            "retryable",
            1,
            new Date("2026-06-05T09:20:00.000Z"),
            new Date("2026-06-05T10:20:00.000Z"),
            new Date("2026-06-05T09:20:00.000Z"),
            new Date("2026-06-05T09:20:00.000Z"),
        );

    const createMockLogRepository = () => ({
        findPendingRetriesSystemScope: jest.fn(),
        update: jest.fn(),
    });

    let scheduler: MessageRetrySchedulerService;
    let logRepository: ReturnType<typeof createMockLogRepository>;
    let smsRetryService: { retry: jest.Mock; getRetryDelayMs: jest.Mock };
    let systemSettingService: { getMessageSettingsPolicyEnabled: jest.Mock };
    let nowSpy: jest.SpyInstance<number, []>;

    beforeEach(() => {
        logRepository = createMockLogRepository();
        smsRetryService = { retry: jest.fn().mockResolvedValue(undefined), getRetryDelayMs: jest.fn().mockResolvedValue(300_000) };
        systemSettingService = {
            getMessageSettingsPolicyEnabled: jest.fn().mockResolvedValue(true),
        };
        scheduler = new MessageRetrySchedulerService(
            logRepository as unknown as IMessageLogRepository,
            smsRetryService as unknown as SmsRetryService,
            createSchedulerLeaseMock(),
            systemSettingService as never,
        );
        nowSpy = jest.spyOn(Date, "now");
        nowSpy.mockReturnValue(0);
    });

    afterEach(() => {
        nowSpy.mockRestore();
        jest.clearAllMocks();
    });

    it("retries SMS and terminates legacy Alimtalk retries", async () => {
        const smsLog = createLog("aligo_sms");
        const alimtalkLog = createLog("aligo_alimtalk");
        logRepository.findPendingRetriesSystemScope.mockResolvedValue([smsLog, alimtalkLog]);

        await scheduler.retryFailedMessages();

        expect(smsRetryService.retry).toHaveBeenCalledWith(smsLog, "automatic", expect.any(Function));
        expect(alimtalkLog.status).toBe("failed");
        expect(alimtalkLog.nextRetryAt).toBeNull();
        expect(logRepository.update).toHaveBeenCalledWith(alimtalkLog);
    });

    it("leaves an SMS retry pending while the branch retry policy is disabled", async () => {
        const smsLog = createLog("aligo_sms");
        systemSettingService.getMessageSettingsPolicyEnabled.mockResolvedValue(false);
        logRepository.findPendingRetriesSystemScope.mockResolvedValue([smsLog]);

        await scheduler.retryFailedMessages();

        expect(systemSettingService.getMessageSettingsPolicyEnabled).toHaveBeenCalledWith(
            "branch-1",
            "sms-retry",
        );
        expect(smsRetryService.retry).not.toHaveBeenCalled();
        expect(logRepository.update).not.toHaveBeenCalled();
        expect(smsLog.nextRetryAt).not.toBeNull();
    });

    it("does not resend uncertain Aligo SMS and marks it for provider-history/manual verification", async () => {
        const uncertainLog = createLog("aligo_sms", "uncertain");
        logRepository.findPendingRetriesSystemScope.mockResolvedValue([uncertainLog]);

        await scheduler.retryFailedMessages();

        expect(smsRetryService.retry).not.toHaveBeenCalled();
        expect(logRepository.update).toHaveBeenCalledWith(uncertainLog);
        expect(uncertainLog.status).toBe("failed");
        expect(uncertainLog.nextRetryAt).toBeNull();
        expect(uncertainLog.errorMessage).toContain("제공자 이력");
        expect(uncertainLog.errorMessage).toContain("수동 확인");
    });

    it("does not resend a partial batch and preserves its recipient-level safety marker", async () => {
        const partialLog = createLog("aligo_sms", "partial");
        logRepository.findPendingRetriesSystemScope.mockResolvedValue([partialLog]);

        await scheduler.retryFailedMessages();

        expect(smsRetryService.retry).not.toHaveBeenCalled();
        expect(logRepository.update).toHaveBeenCalledWith(partialLog);
        expect(partialLog.variables["retrySafety"]).toBe("partial");
        expect(partialLog.nextRetryAt).toBeNull();
        expect(partialLog.errorMessage).toContain("부분 발송");
    });

    it("continues retrying provider-rejected Aligo SMS logs", async () => {
        const providerRejectedLog = createLog("aligo_sms", "provider-rejected");
        logRepository.findPendingRetriesSystemScope.mockResolvedValue([providerRejectedLog]);

        await scheduler.retryFailedMessages();

        expect(smsRetryService.retry).toHaveBeenCalledWith(providerRejectedLog, "automatic", expect.any(Function));
        expect(logRepository.update).not.toHaveBeenCalled();
    });

    it("does not spend an attempt while sender approval is unavailable and continues to the next row", async () => {
        const due = createLog("aligo_sms");
        const next = createLog("aligo_sms", undefined, "trigger-78");
        const markFailed = jest.spyOn(due, "markFailed");
        const { status, nextRetryAt, attempts } = due;
        const error = new SmsRetryApprovalUnavailableError(new Error("approval read failed"));
        smsRetryService.retry.mockRejectedValueOnce(error);
        logRepository.findPendingRetriesSystemScope.mockResolvedValue([due, next]);

        await scheduler.retryFailedMessages();

        expect(smsRetryService.retry).toHaveBeenNthCalledWith(2, next, "automatic", expect.any(Function));
        expect(captureBackendError).toHaveBeenCalledTimes(1);
        expect(captureBackendError).toHaveBeenCalledWith(error, { handled: true, operation: "message-retry-scheduler:retry" });
        expect(markFailed).not.toHaveBeenCalled();
        expect(logRepository.update).not.toHaveBeenCalled();
        expect(due).toMatchObject({ status, nextRetryAt, attempts });
    });

    it("still records a failed attempt for an unexpected retry error", async () => {
        const due = createLog("aligo_sms");
        const markFailed = jest.spyOn(due, "markFailed");
        smsRetryService.retry.mockRejectedValueOnce(new Error("retry failed"));
        logRepository.findPendingRetriesSystemScope.mockResolvedValue([due]);

        await scheduler.retryFailedMessages();

        expect(markFailed).toHaveBeenCalledWith("retry failed", 300_000);
        expect(logRepository.update).toHaveBeenCalledWith(due);
    });

    it("passes a live lease predicate to an SMS retry already in progress", async () => {
        const log = createLog("aligo_sms", "provider-rejected");
        const lease = createSchedulerLeaseMock();
        const holdsLease = jest.spyOn(lease, "holdsLease").mockReturnValue(true);
        logRepository.findPendingRetriesSystemScope.mockResolvedValue([log]);
        const observedLease: boolean[] = [];
        smsRetryService.retry.mockImplementation(async (_log, _invocation, leaseHeld: () => boolean) => {
            observedLease.push(leaseHeld());
            holdsLease.mockReturnValue(false);
            observedLease.push(leaseHeld());
        });
        const guarded = new MessageRetrySchedulerService(logRepository as never, smsRetryService as never, lease, systemSettingService as never);

        await guarded.retryFailedMessages();

        expect(observedLease).toEqual([true, false]);
        expect(smsRetryService.retry).toHaveBeenCalledTimes(1);
    });

    it("does not resend a manually rejected explicit retry even if it is selected", async () => {
        const manuallyRejectedLog = createLog("aligo_sms", "manual-provider-rejected", null);
        logRepository.findPendingRetriesSystemScope.mockResolvedValue([manuallyRejectedLog]);

        await scheduler.retryFailedMessages();

        expect(smsRetryService.retry).not.toHaveBeenCalled();
        expect(logRepository.update).toHaveBeenCalledWith(manuallyRejectedLog);
        expect(manuallyRejectedLog.nextRetryAt).toBeNull();
        expect(manuallyRejectedLog.errorMessage).toContain("명시적으로 다시 요청");
    });

    it("does not infer automatic ownership for an unbound stale SMS row", async () => {
        const unboundLog = createLog("aligo_sms", "provider-rejected", null);
        logRepository.findPendingRetriesSystemScope.mockResolvedValue([unboundLog]);

        await scheduler.retryFailedMessages();

        expect(smsRetryService.retry).not.toHaveBeenCalled();
        expect(logRepository.update).toHaveBeenCalledWith(unboundLog);
        expect(unboundLog.nextRetryAt).toBeNull();
        expect(unboundLog.errorMessage).toContain("소유자를 확인할 수 없어");
    });

    it("terminates unsupported message providers instead of retrying forever", async () => {
        const unsupportedLog = createLog("legacy_provider");
        logRepository.findPendingRetriesSystemScope.mockResolvedValue([unsupportedLog]);

        await scheduler.retryFailedMessages();

        expect(smsRetryService.retry).not.toHaveBeenCalled();
        expect(logRepository.update).toHaveBeenCalledWith(unsupportedLog);
        expect(unsupportedLog.errorMessage).toContain("지원이 종료된 메시지 공급자");
    });

    it("enters cooldown after transient prisma connectivity errors", async () => {
        const prismaError = Object.assign(
            new Error("Timed out fetching a new connection from the connection pool"),
            { code: "P2024" },
        );
        logRepository.findPendingRetriesSystemScope.mockRejectedValue(prismaError);

        await scheduler.retryFailedMessages();
        await scheduler.retryFailedMessages();

        expect(logRepository.findPendingRetriesSystemScope).toHaveBeenCalledTimes(1);
    });

    it("clears a stale lock and starts a fresh run", async () => {
        let releaseFirstRun: (() => void) | undefined;
        logRepository.findPendingRetriesSystemScope.mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    releaseFirstRun = () => resolve([]);
                }),
        );
        logRepository.findPendingRetriesSystemScope.mockResolvedValueOnce([]);

        const firstRun = scheduler.retryFailedMessages();

        nowSpy.mockReturnValue(16 * 60 * 1000);
        await scheduler.retryFailedMessages();

        expect(logRepository.findPendingRetriesSystemScope).toHaveBeenCalledTimes(2);

        releaseFirstRun?.();
        await firstRun;
    });

    it("skips the run when the scheduler lease is not held", async () => {
        scheduler = new MessageRetrySchedulerService(
            logRepository as unknown as IMessageLogRepository,
            smsRetryService as unknown as SmsRetryService,
            createSchedulerLeaseMock(false),
        );

        await scheduler.retryFailedMessages();

        expect(logRepository.findPendingRetriesSystemScope).not.toHaveBeenCalled();
    });

    it("stops when the lease is lost mid-run", async () => {
        const schedulerLease = createSchedulerLeaseMock(false);
        schedulerLease.holdsLease.mockReturnValueOnce(true).mockReturnValueOnce(true);
        scheduler = new MessageRetrySchedulerService(
            logRepository as unknown as IMessageLogRepository,
            smsRetryService as unknown as SmsRetryService,
            schedulerLease,
        );
        const firstLog = createLog("aligo_sms");
        const secondLog = createLog("aligo_sms");
        logRepository.findPendingRetriesSystemScope.mockResolvedValue([firstLog, secondLog]);

        await scheduler.retryFailedMessages();

        expect(smsRetryService.retry).toHaveBeenCalledTimes(1);
        expect(smsRetryService.retry).toHaveBeenCalledWith(firstLog, "automatic", expect.any(Function));
    });
});
