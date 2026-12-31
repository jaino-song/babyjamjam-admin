import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { MessageTriggerService } from "application/services/message-trigger.service";
import { ReceiptLinkDeliveryEnricher } from "application/services/receipt-link-delivery-enricher.service";
import { ReceiptLinkIssueService } from "application/services/receipt-link-issue.service";
import { ReceiptLinkTokenService } from "application/services/receipt-link-token.service";
import { SmsTriggerDeliveryService, SMS_DELIVERY_SNAPSHOT_VARIABLE, SMS_TEMPLATE_DELIVERY } from "application/services/sms-trigger-delivery.service";
import { SmsTriggerPayloadEnricherRegistry } from "application/services/sms-trigger-payload-enricher.registry";
import { MessageTriggerRecipientType, MessageTriggerTemplateKey } from "domain/constants/message-trigger-catalog";
import { MANUAL_DEDUPE_MARKER, SERVICE_END_NOTICE_RULE_ID } from "domain/constants/service-end-notice-message";
import { MessageLogEntity } from "domain/entities/message-log.entity";
import { MessageTriggerJobEntity } from "domain/entities/message-trigger-job.entity";
import { STANDALONE_RECEIPT_HISTORY_PLACEHOLDER, STANDALONE_RECEIPT_LOG_REFERENCE } from "domain/entities/standalone-receipt-request";

jest.mock("infrastructure/database/schema-capabilities", () => ({
    hasColumn: jest.fn().mockResolvedValue(true),
    hasTable: jest.fn().mockResolvedValue(true),
}));

const uuid = (id: number) => `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`;
const branchId = uuid(1);
const clientId = 42;
const recipientPhone = "01000000123";
const recipientName = "합성 고객";
const templateKey = MessageTriggerTemplateKey.SERVICE_END_NOTICE;
const sentAt = new Date("2026-11-01T00:00:00Z");
const salt = "synthetic-receipt-history-salt";
const baseUrl = "https://receipts.invalid";
const template = `{{name}}님\n${STANDALONE_RECEIPT_HISTORY_PLACEHOLDER} {{receiptUrl}}\n감사합니다.`;

const unexpected = () => jest.fn(() => { throw new Error("Unexpected history dependency call"); });

function receiptServices(config: ConfigService) {
    const tokenRepository = { createOrRefreshContractLink: unexpected(), insertStandaloneLink: unexpected() };
    const storage = { createSignedUrl: unexpected(), download: unexpected(), createPrivateObject: unexpected() };
    const tokenService = new ReceiptLinkTokenService(tokenRepository as never, config);
    const issueService = new ReceiptLinkIssueService({} as never, {} as never, {} as never, {} as never,
        config, { render: unexpected() } as never, tokenService, storage as never,
        { load: unexpected() } as never, { render: unexpected() } as never);
    return { tokenService, issueService, storage, forbiddenIO: [...Object.values(tokenRepository), ...Object.values(storage)] };
}

async function stagedReceipt(logId: number) {
    const id = uuid(100 + logId);
    const requestId = uuid(200 + logId);
    const tokenId = uuid(300 + logId);
    const request = {
        version: 1 as const, requestId, jobId: id, branchId, clientId, recipientPhone,
        issuerName: "합성 발급자", expectedBirthdayHash: "b".repeat(64), acceptedBy: uuid(3),
        acceptedAt: sentAt.toISOString(), nonce: "c".repeat(64), artifactId: uuid(400 + logId),
        receipt: { customerName: recipientName, serviceStartDate: "2026-10-01", endDate: "2026-10-15",
            receivedDate: "2026-10-15", issueDate: "2026-11-01", fullPrice: 100, grant: 50, actualPrice: 50 },
    };
    const dedupeKey = `${SERVICE_END_NOTICE_RULE_ID}:client:${clientId}${MANUAL_DEDUPE_MARKER}${id}`;
    const payload = { clientId, memberId: `client:${clientId}`, recipientName, recipientPhone, sentByUserId: request.acceptedBy,
        standaloneReceipt: request, templateVariables: {} as Record<string, string> };
    const job = MessageTriggerJobEntity.reconstitute(id, branchId, SERVICE_END_NOTICE_RULE_ID, "processing", sentAt,
        null, null, null, clientId, null, MessageTriggerRecipientType.CLIENT, recipientPhone, templateKey, dedupeKey,
        payload, sentAt, sentAt, 0, null, null, null, requestId);

    const config = new ConfigService({ RECEIPT_LINK_HASH_SALT: salt, MOBILE_RECEIPT_BASE_URL: baseUrl });
    const { tokenService, issueService } = receiptServices(config);
    const { linkToken, linkTokenHash } = tokenService.deriveStandaloneLink(request);
    const url = issueService.buildReceiptUrl(linkToken);
    const registry = new SmsTriggerPayloadEnricherRegistry();
    const configService = { getByKeyForBranch: async () => ({ content: template, updatedAt: sentAt, id: "synthetic-template" }) };
    new ReceiptLinkDeliveryEnricher(registry, issueService, tokenService, undefined, undefined,
        { resolve: async () => linkToken } as never).onModuleInit();
    const delivery = new SmsTriggerDeliveryService({} as never, configService as never, {} as never, undefined, registry,
        { consumePreparation: async () => true } as never);
    const preparation = await delivery.prepareJob(job);
    if (!preparation) throw new Error("Synthetic standalone receipt did not stage");

    // Build the persisted record with production masking and provider proof from the staged send.
    const log = delivery["buildSmsLog"]({ job, config: SMS_TEMPLATE_DELIVERY[templateKey]!, snapshot: preparation.snapshot,
        receiver: recipientPhone, status: "sent", aligoMid: "synthetic", errorMessage: null, msgType: "AUTO",
        templateVariables: job.payload.templateVariables, retryDelayMs: 0 });
    Object.assign(log, { id: logId });
    const row = { id, branchId, clientId, ruleId: job.ruleId, templateKey, dedupeKey, recipientType: job.recipientType,
        recipientPhone, employeeScheduleId: null, standaloneRequestId: requestId, standaloneIssuedTokenId: tokenId,
        scheduledFor: job.scheduledFor, payload: job.payload };
    const token = { id: tokenId, branchId, clientId, jobId: id, kind: "standalone", linkTokenHash,
        active: true, revokedAt: null as Date | null, expiresAt: new Date("2099-01-01") };
    return { log, row, token, request, url, sentMessage: preparation.snapshot.message };
}

type StagedReceipt = Awaited<ReturnType<typeof stagedReceipt>>;

function history(receipts: StagedReceipt[], options: { salt?: string; baseUrl?: string; register?: boolean } = {}) {
    const registry = new SmsTriggerPayloadEnricherRegistry();
    const config = new ConfigService({
        RECEIPT_LINK_HASH_SALT: options.salt ?? salt,
        MOBILE_RECEIPT_BASE_URL: options.baseUrl ?? baseUrl,
    });
    const { tokenService, issueService, storage, forbiddenIO } = receiptServices(config);
    const provider = { sendSms: unexpected() };
    const templates = { getByKeyForBranch: unexpected() };
    const standalone = { resolve: unexpected(), assertHandoff: unexpected() };
    const enricher = new ReceiptLinkDeliveryEnricher(registry, issueService, tokenService, storage as never, undefined, standalone as never);
    if (options.register !== false) enricher.onModuleInit();
    const sms = new SmsTriggerDeliveryService(provider as never, templates as never, {} as never, undefined, registry);
    const sideEffects = [
        ...forbiddenIO, provider.sendSms, templates.getByKeyForBranch, ...Object.values(standalone),
        jest.spyOn(enricher, "enrich").mockImplementation(unexpected()),
        jest.spyOn(enricher, "resolveStandaloneReceiptUrl").mockImplementation(unexpected()),
        jest.spyOn(enricher, "validateStagedSnapshot").mockImplementation(unexpected()),
        jest.spyOn(issueService, "issue").mockImplementation(unexpected()),
        jest.spyOn(tokenService, "issue").mockImplementation(unexpected()),
        jest.spyOn(sms, "prepareJob").mockImplementation(unexpected()),
        jest.spyOn(sms, "resolveDeliverySnapshot").mockImplementation(unexpected()),
        jest.spyOn(sms as unknown as { renderTemplate: () => string }, "renderTemplate").mockImplementation(unexpected()),
        jest.spyOn(sms, "sendJob").mockImplementation(unexpected()),
        jest.spyOn(sms, "sendPreparedJob").mockImplementation(unexpected()),
        jest.spyOn(sms, "resolveStandaloneLogRetry").mockImplementation(unexpected()),
        jest.spyOn(sms, "refreshPendingQuietAttempt").mockImplementation(unexpected()),
    ];
    const prisma = {
        client: { findFirst: jest.fn().mockResolvedValue({ id: clientId, phone: recipientPhone }) },
        message_trigger_job: { findMany: jest.fn().mockResolvedValue(receipts.map(({ row }) => row)), findFirst: unexpected(), update: unexpected() },
        receipt_link_token: { findMany: jest.fn().mockResolvedValue(receipts.map(({ token }) => token)), findFirst: unexpected(), update: unexpected() },
        $transaction: unexpected(), $queryRaw: unexpected(), $executeRaw: unexpected(),
    };
    const logRepository = { findClientHistoryPageByBranch: jest.fn().mockResolvedValue(receipts.map(({ log }) => log)),
        save: unexpected(), update: unexpected(), findByIdInBranch: unexpected() };
    const ruleRepository = { findAll: jest.fn().mockResolvedValue([]) };
    const jobRepository = { findClientHistoryPageByBranch: jest.fn().mockResolvedValue([]) };
    const deliveryService = { prepareJob: unexpected(), sendPreparedJob: unexpected() };
    const core = new MessageTriggerService(prisma as never, deliveryService as never, {} as never,
        ruleRepository as never, jobRepository as never, logRepository as never, templates as never, {} as never,
        undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, sms);
    return { prisma, logRepository, sideEffects: [...sideEffects, ...Object.values(deliveryService), prisma.message_trigger_job.findFirst,
        prisma.message_trigger_job.update, prisma.receipt_link_token.findFirst, prisma.receipt_link_token.update,
        prisma.$transaction, prisma.$queryRaw, prisma.$executeRaw, logRepository.save, logRepository.update, logRepository.findByIdInBranch],
        read: (limit?: number) => core.listClientHistoryPage(branchId, clientId, limit) };
}

describe("standalone receipt SMS in client history", () => {
    afterEach(() => jest.restoreAllMocks());

    it("returns the exact staged text for expired, revoked and inactive links with one scoped token read", async () => {
        const expired = await stagedReceipt(6);
        const revoked = await stagedReceipt(5);
        const inactive = await stagedReceipt(4);
        const lookahead = await stagedReceipt(2);
        expired.token.expiresAt = sentAt;
        revoked.token.revokedAt = sentAt;
        inactive.token.active = false;
        const ordinary = MessageLogEntity.create({ branchId, clientId, provider: "aligo_sms", templateKey: "manual_sms",
            receiver: recipientPhone, messageBody: `일반 안내 ${STANDALONE_RECEIPT_HISTORY_PLACEHOLDER}`, variables: {} });
        Object.assign(ordinary, { id: 3, status: "sent" });

        const visibleReceipts = [expired, revoked, inactive];
        const ctx = history([...visibleReceipts, lookahead]);
        ctx.logRepository.findClientHistoryPageByBranch.mockResolvedValue([...visibleReceipts.map(({ log }) => log), ordinary, lookahead.log]);
        const storedState = () => JSON.stringify(visibleReceipts.map(({ log, row, token }) => ({ log, row, token })));
        const original = storedState();
        const page = await ctx.read(4);

        expect(page.items.map(({ id, messageBody }) => [id, messageBody])).toEqual([
            ...visibleReceipts.map(({ log, url, sentMessage }) => {
                expect(sentMessage).toBe(`${recipientName}님\n${STANDALONE_RECEIPT_HISTORY_PLACEHOLDER} ${url}\n감사합니다.`);
                expect(log.messageBody).toContain(`${STANDALONE_RECEIPT_HISTORY_PLACEHOLDER} ${STANDALONE_RECEIPT_HISTORY_PLACEHOLDER}`);
                return [log.id, sentMessage];
            }),
            [ordinary.id, ordinary.messageBody],
        ]);
        expect(page.page.hasMore).toBe(true);
        expect(ctx.prisma.receipt_link_token.findMany).toHaveBeenCalledTimes(1);
        expect(ctx.prisma.receipt_link_token.findMany).toHaveBeenCalledWith({
            where: { branchId, clientId, kind: "standalone", id: { in: visibleReceipts.map(({ token }) => token.id) },
                jobId: { in: visibleReceipts.map(({ row }) => row.id) } },
            select: { id: true, branchId: true, clientId: true, jobId: true, kind: true, linkTokenHash: true },
        });
        expect(ctx.prisma.message_trigger_job.findMany).toHaveBeenCalledTimes(1);
        expect(ctx.prisma.message_trigger_job.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { branchId, id: { in: visibleReceipts.map(({ row }) => row.id) } },
        }));
        expect(ctx.prisma.client.findFirst).toHaveBeenCalledTimes(1);
        expect(ctx.logRepository.findClientHistoryPageByBranch).toHaveBeenCalledTimes(1);
        for (const dependency of ctx.sideEffects) expect(dependency).not.toHaveBeenCalled();
        expect(storedState()).toBe(original);
        for (const { url } of visibleReceipts) expect(original.includes(url)).toBe(false);
    });

    const mismatches: [string, (fixture: StagedReceipt) => void][] = [
        ["phone-matched log with null clientId", ({ log }) => { log.clientId = null; }],
        ["log from another client", ({ log }) => { log.clientId = clientId + 1; }],
        ["log from another branch", ({ log }) => { log.branchId = uuid(2); }],
        ["unsent log", ({ log }) => { log.status = "pending"; }],
        ["log with another recipient", ({ log }) => { log.recipientPhone = "01000000124"; }],
        ["log with another receiver", ({ log }) => { log.receiver = "01000000124"; }],
        ["log from another transport", ({ log }) => { log.provider = "aligo_alimtalk"; }],
        ["log from another template", ({ log }) => { log.templateKey = "manual_sms"; }],
        ["log with another title", ({ log }) => { log.variables["title"] = "edited title"; }],
        ["log with another message type", ({ log }) => { log.variables["msgType"] = "LMS"; }],
        ["job from another branch", ({ row }) => { Object.assign(row, { branchId: uuid(2) }); }],
        ["job from another client", ({ row }) => { Object.assign(row, { clientId: clientId + 1 }); }],
        ["job of another type", ({ row }) => { Object.assign(row, { templateKey: MessageTriggerTemplateKey.CLIENT_GREETING }); }],
        ["job with another dedupe key", ({ row }) => {
            row.dedupeKey = `${SERVICE_END_NOTICE_RULE_ID}:client:${clientId}${MANUAL_DEDUPE_MARKER}${uuid(2)}`;
        }],
        ["job with another rule", ({ row }) => { row.ruleId = "system:service_record_link"; }],
        ["job with another recipient type", ({ row }) => { row.recipientType = MessageTriggerRecipientType.PRIMARY_EMPLOYEE; }],
        ["job with an employee schedule", ({ row }) => { Object.assign(row, { employeeScheduleId: 1 }); }],
        ["job without an issued marker", ({ row }) => { Object.assign(row, { standaloneIssuedTokenId: null }); }],
        ["missing persisted request", ({ row }) => { delete row.payload.standaloneReceipt; }],
        ["request with another id", ({ request }) => { request.requestId = uuid(2); }],
        ["request with another job", ({ request }) => { request.jobId = uuid(2); }],
        ["request with another branch", ({ request }) => { request.branchId = uuid(2); }],
        ["request with another client", ({ request }) => { request.clientId = clientId + 1; }],
        ["request with another nonce", ({ request }) => { request.nonce = "d".repeat(64); }],
        ["request with another version", ({ request }) => { Object.assign(request, { version: 2 }); }],
        ["payload with another recipient phone", ({ row }) => { row.payload.recipientPhone = "01000000124"; }],
        ["payload with another client", ({ row }) => { row.payload.clientId = clientId + 1; }],
        ["job with the wrong URL reference", ({ row }) => { row.payload.buttonUrl = "wrong reference"; }],
        ["log with the wrong URL reference", ({ log }) => { log.variables[STANDALONE_RECEIPT_LOG_REFERENCE] = "wrong reference"; }],
        ["missing staged snapshot", ({ row }) => { delete row.payload.templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE]; }],
        ["invalid staged snapshot", ({ row }) => { row.payload.templateVariables[SMS_DELIVERY_SNAPSHOT_VARIABLE] = "{"; }],
        ["staged snapshot with edited text", ({ row }) => {
            const variables = row.payload.templateVariables;
            const staged = JSON.parse(variables[SMS_DELIVERY_SNAPSHOT_VARIABLE]!);
            variables[SMS_DELIVERY_SNAPSHOT_VARIABLE] = JSON.stringify({ ...staged, message: `${staged.message} edited` });
        }],
        ["log with the wrong snapshot hash", ({ log }) => { log.variables["standaloneReceiptSnapshotHash"] = "wrong hash"; }],
        ["log with no provider fingerprint", ({ log }) => { log.providerAcceptanceFingerprint = null; }],
        ["log with edited text", ({ log }) => { log.messageBody = `편집된 안내 ${STANDALONE_RECEIPT_HISTORY_PLACEHOLDER}`; }],
        ["token for another marker", ({ token }) => { token.id = uuid(2); }],
        ["token for another job", ({ token }) => { token.jobId = uuid(2); }],
        ["token for another branch", ({ token }) => { token.branchId = uuid(2); }],
        ["token for another client", ({ token }) => { token.clientId = clientId + 1; }],
        ["contract token", ({ token }) => { token.kind = "contract"; }],
        ["token with an unrelated derived hash", ({ token }) => { token.linkTokenHash = "d".repeat(64); }],
    ];

    it.each(mismatches)("retains stored history for %s", async (_case, breakProof) => {
        const fixture = await stagedReceipt(1);
        breakProof(fixture);
        const ctx = history([fixture]);
        const result = await ctx.read();
        expect(result.items[0]?.messageBody).toBe(fixture.log.messageBody);
        for (const dependency of ctx.sideEffects) expect(dependency).not.toHaveBeenCalled();
        if (fixture.log.clientId === null) {
            expect(ctx.logRepository.findClientHistoryPageByBranch).toHaveBeenCalledWith(
                branchId, { clientId, phoneKey: recipientPhone }, expect.anything(),
            );
            expect(ctx.prisma.receipt_link_token.findMany).not.toHaveBeenCalled();
        }
    });

    it("retains stored text for missing rows, lookup failures and changed derivation settings without logging sensitive data", async () => {
        const fixture = await stagedReceipt(1);
        const loggers = ["error", "warn", "log", "debug", "verbose", "fatal"] as const;
        const observed = loggers.map(level => jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined));
        const noJob = history([fixture]);
        noJob.prisma.message_trigger_job.findMany.mockResolvedValue([]);
        const noToken = history([fixture]);
        noToken.prisma.receipt_link_token.findMany.mockResolvedValue([]);
        const failedLookup = history([fixture]);
        failedLookup.prisma.receipt_link_token.findMany.mockRejectedValue(
            new Error([fixture.url, fixture.request.nonce, recipientPhone, fixture.token.linkTokenHash].join(" ")),
        );
        for (const ctx of [noJob, noToken, failedLookup, history([fixture], { register: false }),
            history([fixture], { salt: "rotated-synthetic-salt" }), history([fixture], { salt: "" }),
            history([fixture], { baseUrl: "https://changed.invalid" })]) {
            expect((await ctx.read()).items[0]?.messageBody).toBe(fixture.log.messageBody);
            for (const dependency of ctx.sideEffects) expect(dependency).not.toHaveBeenCalled();
        }
        for (const logger of observed) expect(logger).not.toHaveBeenCalled();
    });
});
