import type { Prisma } from "@prisma/client";

import { lockServiceRecordWriteSet } from "application/policies/service-record-write-lock.policy";
import { allowsLegacyServiceRecordLink } from "application/services/service-record-legacy-link-target";
import { resolveRecordLinkGroup } from "application/services/service-record-link-group-source";
import { SmsRetryApprovalUnavailableError, SmsRetryService } from "application/services/sms-retry.service";
import { SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY } from "domain/constants/service-record-link-message";
import { MessageLogEntity } from "domain/entities/message-log.entity";
import { hasApprovedRecordLinkSender, lockRecordLinkSchedule } from "infrastructure/database/repositories/record-link-recovery.repository";

jest.mock("infrastructure/database/repositories/record-link-recovery.repository", () => ({
    ...jest.requireActual("infrastructure/database/repositories/record-link-recovery.repository"),
    hasApprovedRecordLinkSender: jest.fn(),
    lockRecordLinkSchedule: jest.fn(),
}));

jest.mock("application/services/service-record-link-group-source", () => ({
    ...jest.requireActual("application/services/service-record-link-group-source"),
    resolveRecordLinkGroup: jest.fn(),
}));

jest.mock("application/services/service-record-legacy-link-target", () => ({
    ...jest.requireActual("application/services/service-record-legacy-link-target"),
    allowsLegacyServiceRecordLink: jest.fn(),
}));

jest.mock("application/policies/service-record-write-lock.policy", () => ({
    ...jest.requireActual("application/policies/service-record-write-lock.policy"),
    lockServiceRecordWriteSet: jest.fn(),
}));

describe("SmsRetryService record-link sender approval prechecks", () => {
    const branchId = "11111111-1111-1111-1111-111111111111";
    const receiver = "01012345678";
    const message = "기록지 링크 https://records.example.test/service-record/efl_fixture";
    const scheduleId = 17;
    const employeeId = 27;
    const caseId = "test-record-case";
    const senderApproved = jest.mocked(hasApprovedRecordLinkSender);

    function setup(kind: "grouped" | "legacy", completedAt: Date | null = null) {
        const grouped = kind === "grouped";
        const job = { id: "job-1", recipientEmployeeId: employeeId, dedupeKey: "record-link-test", status: "failed" };
        const clientId = 7;
        const source = MessageLogEntity.create({
            branchId, provider: "aligo_sms", templateKey: SERVICE_RECORD_LINK_SMS_LOG_TEMPLATE_KEY,
            triggerJobId: grouped ? job.id : undefined, receiver, clientId, messageBody: message,
            providerAcceptanceState: "rejected", variables: { scheduleId: String(scheduleId) },
        });
        source.status = "failed";
        const schedule = {
            id: scheduleId, incarnationId: "legacy-incarnation", primaryEmployeeId: employeeId,
            primaryEmployee: { phone: receiver, smsAutomationEnabled: true },
            client: {
                serviceStatus: "active", startDate: new Date("2026-12-01"), endDate: new Date("2026-12-20"),
                bookingConfirmedAt: new Date("2026-11-30"),
            },
        };
        const tx = {
            message_trigger_job: {
                findUnique: jest.fn().mockResolvedValue(job),
                findFirst: jest.fn().mockResolvedValue(null),
            },
            employee_schedule: { findFirst: jest.fn().mockResolvedValueOnce(schedule).mockResolvedValueOnce({ id: scheduleId }) },
            $queryRaw: jest.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: source.id }]),
            message_log: { findMany: jest.fn().mockResolvedValue([{
                id: source.id, status: source.status, messageBody: message, providerAcceptanceState: "rejected",
                occurrenceClaimsAccepted: [],
            }]) },
            client: { findFirst: jest.fn().mockResolvedValue({ fetalConfirmation: null }) },
            service_record_case: {
                findMany: jest.fn().mockResolvedValue([{ id: caseId, babyId: null, clientId, completedAt, status: "IN_PROGRESS" }]),
                findFirst: jest.fn().mockResolvedValue({ id: caseId }),
            },
            client_baby: { findMany: jest.fn().mockResolvedValue([]) },
            service_record_token: { findFirst: jest.fn().mockResolvedValue({ serviceRecordCaseId: caseId }) },
        };
        const transaction = tx as unknown as Prisma.TransactionClient;
        const delivery = { resolveCanonicalDeliverySnapshot: jest.fn().mockResolvedValue({ receiver, message }) };
        const jobRepository = { findByIdInBranch: jest.fn().mockResolvedValue(job) };
        const service = new SmsRetryService({} as never, {} as never, {} as never,
            undefined, undefined, undefined, delivery as never, jobRepository as never);
        const precheck = service as unknown as {
            permitsRecordLinkRetry(log: MessageLogEntity, tx: Prisma.TransactionClient, invocation: "automatic"): Promise<boolean>;
        };
        const readAfterApproval = grouped ? delivery.resolveCanonicalDeliverySnapshot : tx.service_record_token.findFirst;
        return { transaction, readAfterApproval, check: () => precheck.permitsRecordLinkRetry(source, transaction, "automatic") };
    }

    beforeEach(() => {
        jest.useFakeTimers().setSystemTime(new Date("2026-12-09T03:00:00Z"));
        jest.resetAllMocks();
        jest.mocked(resolveRecordLinkGroup).mockResolvedValue({ version: 1, employeeId, links: [], householdBabyCount: 1, variables: {} });
        jest.mocked(allowsLegacyServiceRecordLink).mockResolvedValue(true);
        jest.mocked(lockServiceRecordWriteSet).mockResolvedValue({ scheduleIds: [scheduleId], employeeIds: [employeeId] });
        jest.mocked(lockRecordLinkSchedule).mockResolvedValue(undefined);
    });
    afterEach(() => jest.useRealTimers());

    describe.each(["grouped", "legacy"] as const)("%s record-link retry", kind => {
        const prerequisite = kind === "grouped"
            ? jest.mocked(resolveRecordLinkGroup)
            : jest.mocked(allowsLegacyServiceRecordLink);

        it("preserves the original error as the cause of sender approval unavailability", async () => {
            const { transaction, readAfterApproval, check } = setup(kind);
            const cause = new Error("approval query failed");
            senderApproved.mockRejectedValueOnce(cause);

            const error = await check().catch((failure: unknown) => failure);

            expect(error).toBeInstanceOf(SmsRetryApprovalUnavailableError);
            expect((error as SmsRetryApprovalUnavailableError).cause).toBe(cause);
            expect(senderApproved).toHaveBeenCalledWith(transaction, branchId);
            expect(prerequisite).toHaveBeenCalled();
            expect(prerequisite.mock.invocationCallOrder[0]).toBeLessThan(senderApproved.mock.invocationCallOrder[0]!);
            expect(readAfterApproval).not.toHaveBeenCalled();
        });

        it("returns false for a real denial without continuing", async () => {
            const { transaction, readAfterApproval, check } = setup(kind);
            senderApproved.mockResolvedValueOnce(false);

            await expect(check()).resolves.toBe(false);
            expect(senderApproved).toHaveBeenCalledWith(transaction, branchId);
            expect(prerequisite).toHaveBeenCalled();
            expect(prerequisite.mock.invocationCallOrder[0]).toBeLessThan(senderApproved.mock.invocationCallOrder[0]!);
            expect(readAfterApproval).not.toHaveBeenCalled();
        });

        it("skips the sender approval read when its prerequisite fails", async () => {
            const { check } = setup(kind);
            senderApproved.mockResolvedValueOnce(true);
            if (kind === "grouped") {
                jest.mocked(resolveRecordLinkGroup).mockResolvedValueOnce(null);
            } else {
                jest.mocked(allowsLegacyServiceRecordLink).mockResolvedValueOnce(false);
            }

            await expect(check()).resolves.toBe(false);
            expect(prerequisite).toHaveBeenCalled();
            expect(senderApproved).not.toHaveBeenCalled();
        });

        it("continues with the existing checks when the sender is approved", async () => {
            const { transaction, readAfterApproval, check } = setup(kind);
            senderApproved.mockResolvedValueOnce(true);

            await expect(check()).resolves.toBe(true);
            expect(senderApproved).toHaveBeenCalledWith(transaction, branchId);
            expect(readAfterApproval).toHaveBeenCalledTimes(1);
        });
    });

    it("blocks a legacy retry when all records are submitted before the client end date", async () => {
        const { check, readAfterApproval } = setup("legacy", new Date("2026-12-08T03:00:00Z"));
        senderApproved.mockResolvedValueOnce(true);

        await expect(check()).resolves.toBe(false);

        expect(senderApproved).not.toHaveBeenCalled();
        expect(readAfterApproval).not.toHaveBeenCalled();
    });

    it("allows a legacy retry when the client end date is in the future and a record is still open", async () => {
        const { check, readAfterApproval } = setup("legacy");
        senderApproved.mockResolvedValueOnce(true);

        await expect(check()).resolves.toBe(true);

        expect(readAfterApproval).toHaveBeenCalledTimes(1);
    });

    it("keeps filtering the legacy retry's token on expires_at even while the record is open", async () => {
        const { check, transaction } = setup("legacy");
        senderApproved.mockResolvedValueOnce(true);
        const tokenRead = jest.mocked(transaction.service_record_token.findFirst);
        tokenRead.mockResolvedValueOnce(null);

        await expect(check()).resolves.toBe(false);

        expect(tokenRead).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ expiresAt: { gt: new Date("2026-12-09T03:00:00Z") } }),
        }));
    });

    it("propagates the original grouped canonical delivery snapshot error after sender approval", async () => {
        const { check, readAfterApproval } = setup("grouped");
        const error = new Error("canonical delivery snapshot failed");
        senderApproved.mockResolvedValueOnce(true);
        readAfterApproval.mockRejectedValueOnce(error);

        await expect(check()).rejects.toBe(error);
    });
});
