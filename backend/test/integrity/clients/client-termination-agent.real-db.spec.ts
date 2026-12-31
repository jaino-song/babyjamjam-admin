import { randomUUID } from "node:crypto";

import type { Prisma } from "@prisma/client";

import { AgentActionCertainFailureError } from "application/agent/action-coordinator.service";
import { agentAutomationScheduleIdentity } from "application/agent/agent-automation-consent";
import { answerAgentAutomationQuestion, createAgentAutomationQuestion } from "application/agent/agent-automation-question";
import { AgentAutomationRecordStoreService } from "application/agent/agent-automation-record-store.service";
import { decodeAgentAutomationTerminalRow, isCoverage } from "application/agent/agent-automation-terminal-record";
import type { AgentContext } from "application/agent/agent-context";
import { parseTaskAutomationArtifact, TASK_AUTOMATION_ARTIFACT_KEY } from "application/agent/agent-task-automation-artifact";
import { MessageAutomationBranchLockService } from "application/services/message-automation-branch-lock.service";
import { clientAgentTargetVersion } from "application/usecases/client/client-agent-target";
import { AGENT_AUTOMATION_RECORD_DEDUPE_PREFIX } from "domain/constants/agent-automation-storage";
import { MessageTriggerTemplateKey } from "domain/constants/message-trigger-catalog";
import { SERVICE_RECORD_LINK_RULE_ID } from "domain/constants/service-record-link-message";
import type { AgentAutomationEffect } from "domain/entities/agent-automation-consent";
import type { ClientAutomationImpact } from "domain/ports/client-automation-impact.port";
import { agentBindingHash } from "domain/repositories/agent-linked-action.types";
import {
    CLIENT_TERMINATION_REQUESTED_ACTION as REQUESTED,
    CLIENT_TERMINATION_SETTLED_ACTION as SETTLED,
    CLIENT_TERMINATION_SKIPPED_ACTION as SKIPPED,
} from "infrastructure/database/utils/client-termination-latch";

import {
    assertThrowawayTarget, closeIntegrityPrisma, createIntegrityPrisma, describeReal, type IntegrityPrisma,
} from "../helpers/real-db";
import { dbDate } from "./test-helpers";
import {
    CUT_TO_SEVEN, EDITED_END, EMPTY_ORIGINALS, expectS1, expectTokenClosed, makeTerminationWindowAgentProvider,
    makeTerminationWindowFixtures, press, readCase, readClient, readMarkers, setWindowClock, settleWindow, STORED_PERIOD,
    type TerminationWindowFixture, UNCUT_PRICING, useTerminationWindowClock, WINDOW_TIME,
} from "./termination-window.fixtures";

jest.setTimeout(120_000);

const CAPABILITY = "clients.update";
const CAPABILITY_VERSION = "1.1.0";
const TASK_REVISION = 2;
const GREETING_RULE_ID = "termination-window-greeting";
const EARLIER_TASK_TIME = "2026-12-10T05:00:00.000Z";
const CONCURRENT_EDIT_TIME = "2026-12-10T05:30:00.000Z";
const AFTER_SETTLE_EDIT_TIME = "2026-12-11T01:00:00.000Z";
const STALE_APPROVAL_MESSAGE = "Client changed after approval; review a new proposal";
const UNCUT_CLIENT = { ...STORED_PERIOD, ...UNCUT_PRICING, ...EMPTY_ORIGINALS };
const TRIMMED_PERIOD = { ...STORED_PERIOD, endDate: dbDate(EDITED_END) };
const TRIMMED_CLIENT = { ...TRIMMED_PERIOD, ...CUT_TO_SEVEN, serviceStatus: "terminated" };
const EFFECT_DIGESTS = {
    recipientDigest: agentBindingHash("synthetic recipient"),
    sourceDigest: agentBindingHash("synthetic source"),
    templateDigest: agentBindingHash("synthetic template"),
    policyDigest: agentBindingHash("synthetic policy"),
    recipeDigest: agentBindingHash("synthetic recipe"),
};

type ApprovedInput = { id: number } & ({ serviceStatus: "terminated" } | { endDate: string });
type TaskConsent = { choice: "yes" | "no"; effect: AgentAutomationEffect };
type ApprovedContext = AgentContext & { actionId: string };

function clientRuleEffect(ruleId: string, change: "refresh" | "cancel"): AgentAutomationEffect {
    return {
        ...EFFECT_DIGESTS, kind: "client-rule", ruleId, scheduleId: null, recipientType: "client",
        templateKey: MessageTriggerTemplateKey.CLIENT_GREETING, change,
    };
}

function taskArtifact(f: TerminationWindowFixture, context: ApprovedContext, inputHash: string, targetVersion: string, task: TaskConsent) {
    const { id, createdAt } = f.client;
    if (!createdAt) throw new Error("The fixture client needs a creation timestamp for task identity");
    const impact: ClientAutomationImpact = {
        availability: "available", complete: true, affectedJobs: [], grandfatheredEffects: [], effects: [task.effect],
        clientIdentity: agentBindingHash({ version: 1, resource: "client", id, createdAt: createdAt.toISOString() }),
        sourceGuard: agentBindingHash("synthetic approval source"),
    };
    const question = createAgentAutomationQuestion(impact);
    const answer = answerAgentAutomationQuestion({
        presented: question, current: question, choice: task.choice, noSend: false, clientEventId: randomUUID(),
    });
    if (answer.status !== "accepted") throw new Error("The synthetic task consent was refused");
    const artifact = parseTaskAutomationArtifact({
        version: 1, actionId: context.actionId, taskId: randomUUID(), taskRevision: TASK_REVISION,
        sessionId: context.sessionId, userId: f.actorUserId, branchId: f.branchId, capability: CAPABILITY,
        inputHash, targetClientId: f.clientId, targetVersion, question, consent: answer.consent, noSend: false, impact,
    });
    if (!artifact) throw new Error("The synthetic task artifact did not parse");
    return artifact;
}

describeReal("clients.update termination and end-date changes (PostgreSQL)", () => {
    let db: IntegrityPrisma;
    let fixtures: ReturnType<typeof makeTerminationWindowFixtures>;
    let records: AgentAutomationRecordStoreService;
    let branchIds: string[];

    beforeAll(async () => {
        assertThrowawayTarget();
        db = await createIntegrityPrisma();
    });

    beforeEach(() => {
        useTerminationWindowClock();
        records = new AgentAutomationRecordStoreService(new MessageAutomationBranchLockService(db.service));
        fixtures = makeTerminationWindowFixtures(db, { automationRecords: records });
        branchIds = [];
    });

    afterEach(async () => {
        jest.useRealTimers();
        jest.restoreAllMocks();
        for (const branchId of branchIds ?? []) {
            await db.raw.agent_action.deleteMany({ where: { branchId } });
            await db.raw.agent_task.deleteMany({ where: { branchId } });
            await db.raw.agent_session.deleteMany({ where: { branchId } });
        }
        // The shared cleanup deletes this branch's jobs, including terminal records, before the tracker.
        await fixtures?.cleanup();
    });

    afterAll(async () => {
        if (db) await closeIntegrityPrisma(db);
    });

    async function createFixture(submittedSessions: 0 | 1 | 6 = 0) {
        const f = await fixtures.create({ submittedSessions });
        branchIds.push(f.branchId);
        return f;
    }

    async function currentVersion(f: TerminationWindowFixture): Promise<string> {
        const entity = await fixtures.findClient.execute(f.branchId, f.clientId);
        if (!entity) throw new Error("The fixture client could not be read for approval");
        return clientAgentTargetVersion(entity);
    }

    async function seedApproval(
        f: TerminationWindowFixture, input: ApprovedInput, targetVersion: string, task?: TaskConsent,
    ): Promise<ApprovedContext> {
        const { branchId, actorUserId: userId } = f;
        const context: ApprovedContext = {
            principal: { userId, branchId, globalRole: "admin", branchRole: "admin" },
            sessionId: randomUUID(), actionId: randomUUID(), traceId: randomUUID(), locale: "ko",
        };
        const { sessionId, actionId } = context;
        const createdAt = new Date();
        const expiresAt = new Date("2026-12-14T15:00:00.000Z");
        const inputHash = agentBindingHash(input);
        const artifact = task ? taskArtifact(f, context, inputHash, targetVersion, task) : undefined;
        await db.raw.agent_session.create({
            data: { id: sessionId, branchId, userId, model: "synthetic", agentVersion: "termination-window", createdAt, expiresAt },
        });
        if (artifact) {
            await db.raw.agent_task.create({
                data: {
                    id: artifact.taskId, sessionId, userId, branchId, capabilityId: CAPABILITY,
                    revision: artifact.taskRevision, status: "executing", draft: {}, createdAt, expiresAt, activeActionId: actionId,
                },
            });
            context.taskAutomation = artifact;
        }
        await db.raw.agent_action.create({
            data: {
                id: actionId, sessionId, userId, branchId, capability: CAPABILITY, capabilityVersion: CAPABILITY_VERSION,
                taskId: artifact?.taskId, taskRevision: artifact?.taskRevision, targetVersion,
                risk: task?.choice === "yes" ? "external-side-effect" : "reversible-write", status: "executing",
                inputHash, proposal: artifact ? { [TASK_AUTOMATION_ARTIFACT_KEY]: artifact as unknown as Prisma.InputJsonValue } : {},
                proposalRevision: agentBindingHash({ actionId, inputHash }), authorizationContext: {}, createdAt, expiresAt,
                idempotencyKey: randomUUID(), requestDedupeKey: randomUUID(), dedupeExpiresAt: expiresAt,
            },
        });
        return context;
    }

    function executeApproval(context: ApprovedContext, input: ApprovedInput, version: string) {
        const impact = context.taskAutomation?.impact;
        // Use the reviewed impact as the in-transaction replan. The real record store validates it and commits the batch.
        const automationImpact = impact && {
            planClientWrite: async () => impact,
            planClientWriteInTransaction: async () => impact,
        };
        const provider = makeTerminationWindowAgentProvider(db, fixtures, { automationImpact, automationRecords: records });
        const update = provider.getCapabilities().find(({ meta }) => meta.name === CAPABILITY);
        if (!update?.executeApprovedTarget) throw new Error("The approved clients.update executor is required");
        return update.executeApprovedTarget(context, input, version);
    }

    function readAction(context: ApprovedContext) {
        return db.raw.agent_action.findUniqueOrThrow({
            where: { id: context.actionId, branchId: context.principal.branchId, userId: context.principal.userId },
            select: { status: true, effectReceipt: true, effectRecordedAt: true },
        });
    }

    async function expectReceipt(f: TerminationWindowFixture, context: ApprovedContext, instant: string) {
        const artifact = context.taskAutomation;
        expect(await readAction(context)).toMatchObject({
            status: "executing", effectRecordedAt: new Date(instant),
            effectReceipt: {
                actionId: context.actionId, capability: CAPABILITY, resourceType: "client", resourceId: f.clientId,
                recordedAt: instant, result: { id: f.clientId, status: "updated" },
                ...(artifact && { metadata: { automation: { taskId: artifact.taskId, taskRevision: artifact.taskRevision } } }),
            },
        });
    }

    function readSchedule(f: TerminationWindowFixture) {
        return db.raw.employee_schedule.findUniqueOrThrow({ where: { ...f.scope, id: f.schedule.id } });
    }

    function readJob(f: TerminationWindowFixture, id: string) {
        return db.raw.message_trigger_job.findUniqueOrThrow({ where: { ...f.scope, id } });
    }

    async function expectAgentPress(f: TerminationWindowFixture) {
        expect(await readClient(db, f)).toMatchObject({ ...UNCUT_CLIENT, serviceStatus: "terminated" });
        expect(await readSchedule(f)).toMatchObject({ terminatedAt: new Date(WINDOW_TIME.press), replaced: false });
        const markers = await readMarkers(db, f);
        expect(markers).toMatchObject([{
            action: REQUESTED, outcome: "requested", correlationId: null, actorUserId: f.actorUserId,
            createdAt: new Date(WINDOW_TIME.press),
            afterPayload: {
                terminatedAt: WINDOW_TIME.press, closesAt: WINDOW_TIME.midnight,
                window: { scheduleId: f.schedule.id, employeeIds: [f.employee.id] }, stampedScheduleIds: [f.schedule.id],
            },
        }]);
        return markers[0]!;
    }

    async function expectStaleApproval(f: TerminationWindowFixture, input: ApprovedInput, version: string, context: ApprovedContext, jobId: string) {
        setWindowClock(CONCURRENT_EDIT_TIME);
        const edited = await db.raw.client.update({
            where: { id: f.clientId, branchId: f.branchId },
            data: { address: "QA 승인 후 변경 주소" },
        });
        expect(await currentVersion(f)).not.toBe(version);
        const schedule = await readSchedule(f);
        const job = await readJob(f, jobId);
        expect(edited.serviceStatus).toBe("active");
        expect(schedule.terminatedAt).toBeNull();
        expect(job.status).toBe("pending");

        setWindowClock(WINDOW_TIME.press);
        const result = executeApproval(context, input, version);
        await expect(result).rejects.toBeInstanceOf(AgentActionCertainFailureError);
        await expect(result).rejects.toThrow(STALE_APPROVAL_MESSAGE);
        expect(await readClient(db, f)).toEqual(edited);
        expect(await readMarkers(db, f)).toEqual([]);
        expect(await readSchedule(f)).toEqual(schedule);
        expect(await readJob(f, jobId)).toEqual(job);
        expect(await readAction(context)).toEqual({ status: "executing", effectReceipt: null, effectRecordedAt: null });
    }

    async function expectAgentTrim(f: TerminationWindowFixture) {
        expect(await readClient(db, f)).toMatchObject(TRIMMED_CLIENT);
        expect(await readCase(db, f)).toMatchObject({ ...TRIMMED_PERIOD, requiredSessionCount: 7, currentRevisionId: null });
    }

    async function expectTrimPreserved(f: TerminationWindowFixture, requestedId: string) {
        await expectAgentTrim(f);
        const edited = await readClient(db, f);
        const editedCase = await readCase(db, f);
        expect(await settleWindow(fixtures, f)).toEqual({ kind: "skipped", reason: "edited_after_press" });
        expect(await readClient(db, f)).toEqual(edited);
        expect(await readCase(db, f)).toEqual(editedCase);
        expect(await readMarkers(db, f)).toMatchObject([
            { id: requestedId, action: REQUESTED },
            {
                action: SKIPPED, correlationId: requestedId, reason: "edited_after_press",
                afterPayload: { differences: expect.arrayContaining(["client.endDate"]) },
            },
        ]);
        await expectTokenClosed(db, f, new Date(WINDOW_TIME.settle));
    }

    async function readTerminals(f: TerminationWindowFixture) {
        const rows = await db.raw.message_trigger_job.findMany({
            where: { branchId: f.branchId, dedupeKey: { startsWith: AGENT_AUTOMATION_RECORD_DEDUPE_PREFIX } },
            orderBy: { dedupeKey: "asc" },
        });
        return rows.map(row => {
            const terminal = decodeAgentAutomationTerminalRow(row);
            if (!terminal) throw new Error(`Invalid terminal record ${row.id}`);
            return terminal;
        });
    }

    async function expectClientRuleTaskRecords(
        f: TerminationWindowFixture, context: ApprovedContext, effect: AgentAutomationEffect, decision: "allow" | "deny",
    ) {
        const artifact = context.taskAutomation;
        if (!artifact) throw new Error("Task terminal assertions require an approved artifact");
        const terminals = (await readTerminals(f)).filter(({ record }) => record.scope.kind === "client-rule");
        const origin = { kind: "task", actionId: artifact.actionId, taskId: artifact.taskId, taskRevision: artifact.taskRevision };
        const scope = {
            ...f.scope, clientIdentity: artifact.impact.clientIdentity, kind: "client-rule",
            scheduleId: null, scheduleIdentity: null, recipientType: "client",
        };
        expect(terminals.filter(({ record }) => isCoverage(record))).toMatchObject([{
            commit: origin, record: { kind: "coverage", scope, origin, sequence: 1, previousId: null },
        }]);
        expect(terminals.filter(({ record }) => !isCoverage(record))).toMatchObject([{
            commit: origin,
            record: { scope: { ...scope, ruleId: effect.ruleId }, origin, sequence: 1, previousId: null, decision, noSend: false, effects: [effect] },
        }]);
    }

    async function seedEarlierLinkAllow(f: TerminationWindowFixture) {
        setWindowClock(EARLIER_TASK_TIME);
        const input = { id: f.clientId, endDate: "2026-12-14" };
        const effect: AgentAutomationEffect = {
            ...EFFECT_DIGESTS, kind: "service-record-link", ruleId: SERVICE_RECORD_LINK_RULE_ID, scheduleId: f.schedule.id,
            recipientType: "primary-employee", templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK, change: "create",
        };
        const context = await seedApproval(f, input, await currentVersion(f), { choice: "yes", effect });
        const artifact = context.taskAutomation;
        if (!artifact?.impact.clientIdentity) throw new Error("The link task requires a client identity");
        const scope = {
            ...f.scope, clientIdentity: artifact.impact.clientIdentity, kind: effect.kind,
            scheduleId: f.schedule.id, scheduleIdentity: agentAutomationScheduleIdentity(f.schedule.incarnationId),
            recipientType: effect.recipientType,
        };
        await records.runTaskMutation(context, artifact, async () => ({
            clientId: f.clientId, result: { id: f.clientId, status: "updated" }, affectedJobs: [],
            coverages: [{ scope, grandfatheredScopes: [] }],
        }), async () => undefined);
        const earlier = (await readTerminals(f)).find(({ record }) =>
            record.scope.kind === "service-record-link" && !isCoverage(record));
        if (!earlier) throw new Error("The earlier task did not persist a link authority");
        expect(earlier).toMatchObject({
            commit: { kind: "task", taskId: artifact.taskId, actionId: artifact.actionId },
            record: { scope: { ...scope, ruleId: effect.ruleId }, effects: [effect], sequence: 1, previousId: null, decision: "allow", noSend: false },
        });
        return { earlier, scope, effect };
    }

    function stubIntentWrites() {
        const refuseIntent = async () => { throw new Error("A cancel-only termination must not stage a message intent"); };
        return {
            client: jest.spyOn(fixtures.intent, "persistClientIntent").mockImplementation(refuseIntent),
            schedule: jest.spyOn(fixtures.intent, "persistScheduleIntent").mockImplementation(refuseIntent),
        };
    }

    it("A1 terminates through an ordinary approval, leaves the token active until settle, and bills six sessions", async () => {
        const f = await createFixture(6);
        setWindowClock(WINDOW_TIME.press);
        const job = await f.createServiceEndJob();
        const input = { id: f.clientId, serviceStatus: "terminated" } as const;
        const version = await currentVersion(f);
        const context = await seedApproval(f, input, version);
        await executeApproval(context, input, version);

        const requested = await expectAgentPress(f);
        expect(await readJob(f, job.id)).toMatchObject({
            status: "canceled", cancelReason: "서비스 중단으로 취소", canceledAt: new Date(WINDOW_TIME.press),
        });
        await expectReceipt(f, context, WINDOW_TIME.press);
        expect(await db.raw.service_record_token.findUniqueOrThrow({
            where: { id: f.primary.ctx.tokenId, branchId: f.branchId, scheduleId: f.schedule.id },
            select: { active: true, revokedAt: true },
        })).toEqual({ active: true, revokedAt: null });
        expect(await settleWindow(fixtures, f)).toEqual({ kind: "settled", basis: "SETTLE" });
        await expectS1(db, f);
        expect(await readMarkers(db, f)).toMatchObject([
            { id: requested.id, action: REQUESTED },
            {
                action: SETTLED, correlationId: requested.id, createdAt: new Date(WINDOW_TIME.settle),
                afterPayload: { basis: "SETTLE", endDate: EDITED_END, clientCount: 6 },
            },
        ]);
        await expectTokenClosed(db, f, new Date(WINDOW_TIME.settle));
    });

    it("A2 rejects stale ordinary termination approval before writing anything", async () => {
        const f = await createFixture();
        setWindowClock(EARLIER_TASK_TIME);
        const job = await f.createServiceEndJob();
        const input = { id: f.clientId, serviceStatus: "terminated" } as const;
        const version = await currentVersion(f);
        const context = await seedApproval(f, input, version);
        await expectStaleApproval(f, input, version, context, job.id);
    });

    it("A3 / W6c trims to seven sessions during the window through an ordinary approval", async () => {
        const f = await createFixture(1);
        const requested = await press(db, fixtures, f);
        setWindowClock(WINDOW_TIME.staffEdit);
        const input = { id: f.clientId, endDate: EDITED_END };
        const version = await currentVersion(f);
        const context = await seedApproval(f, input, version);
        await executeApproval(context, input, version);
        await expectTrimPreserved(f, requested.id);
    });

    it("A4 / W6c trims to seven sessions during the window through a task that declined automation", async () => {
        const f = await createFixture(1);
        const requested = await press(db, fixtures, f);
        setWindowClock(WINDOW_TIME.staffEdit);
        const input = { id: f.clientId, endDate: EDITED_END };
        const version = await currentVersion(f);
        const effect = clientRuleEffect(GREETING_RULE_ID, "refresh");
        const context = await seedApproval(f, input, version, { choice: "no", effect });
        await executeApproval(context, input, version);
        await expectReceipt(f, context, WINDOW_TIME.staffEdit);
        await expectClientRuleTaskRecords(f, context, effect, "deny");
        await expectTrimPreserved(f, requested.id);
    });

    it("A5 / W6d trims a legacy case without submissions during the window and preserves the start date", async () => {
        const f = await createFixture();
        const requested = await press(db, fixtures, f);
        setWindowClock(WINDOW_TIME.staffEdit);
        const input = { id: f.clientId, endDate: EDITED_END };
        const version = await currentVersion(f);
        const context = await seedApproval(f, input, version);
        await executeApproval(context, input, version);
        await expectTrimPreserved(f, requested.id);
    });

    it("A6 / S7b retains original values at a NO_RECORD settle, then trims through an ordinary approval", async () => {
        const f = await createFixture();
        const requested = await press(db, fixtures, f);
        expect(await settleWindow(fixtures, f)).toEqual({ kind: "settled", basis: "NO_RECORD" });
        expect(await readClient(db, f)).toMatchObject({ ...UNCUT_CLIENT, serviceStatus: "terminated" });
        expect(await readCase(db, f)).toMatchObject({ ...STORED_PERIOD, requiredSessionCount: 10 });
        expect(await readMarkers(db, f)).toMatchObject([
            { id: requested.id, action: REQUESTED },
            { action: SETTLED, correlationId: requested.id, afterPayload: { basis: "NO_RECORD" } },
        ]);
        await expectTokenClosed(db, f, new Date(WINDOW_TIME.settle));

        setWindowClock(AFTER_SETTLE_EDIT_TIME);
        const input = { id: f.clientId, endDate: EDITED_END };
        const version = await currentVersion(f);
        const context = await seedApproval(f, input, version);
        await executeApproval(context, input, version);
        await expectAgentTrim(f);
    });

    it("A7 commits task termination and its cancel authority after fencing an earlier schedule-link allow", async () => {
        const f = await createFixture();
        const { earlier, scope, effect: linkEffect } = await seedEarlierLinkAllow(f);
        setWindowClock(WINDOW_TIME.press);
        const job = await f.createServiceEndJob();
        const input = { id: f.clientId, serviceStatus: "terminated" } as const;
        const version = await currentVersion(f);
        const effect = clientRuleEffect(GREETING_RULE_ID, "cancel");
        const context = await seedApproval(f, input, version, { choice: "yes", effect });
        const intents = stubIntentWrites();
        await executeApproval(context, input, version);

        await expectAgentPress(f);
        const linkAuthorities = (await readTerminals(f)).filter(({ record }) =>
            record.scope.kind === "service-record-link" && !isCoverage(record));
        expect(linkAuthorities).toMatchObject([earlier, {
            commit: { kind: "ordinary", operation: "schedule-write", recordedAt: WINDOW_TIME.press },
            record: {
                scope: { ...scope, ruleId: SERVICE_RECORD_LINK_RULE_ID }, sequence: 2, previousId: earlier.record.id,
                origin: { kind: "ordinary", operation: "schedule-write" }, decision: "deny", noSend: true,
                effects: [{ ...linkEffect, change: "cancel" }],
            },
        }]);
        await expectClientRuleTaskRecords(f, context, effect, "allow");
        expect(intents.client).not.toHaveBeenCalled();
        expect(intents.schedule).not.toHaveBeenCalled();
        expect(await readJob(f, job.id)).toEqual(job);
        expect(job.status).toBe("pending");
        await expectReceipt(f, context, WINDOW_TIME.press);
    });

    it("A8 rejects stale task termination approval and leaves the earlier link allow as the lineage head", async () => {
        const f = await createFixture();
        const { earlier } = await seedEarlierLinkAllow(f);
        const existingTerminals = await readTerminals(f);
        const job = await f.createServiceEndJob();
        const input = { id: f.clientId, serviceStatus: "terminated" } as const;
        const version = await currentVersion(f);
        const effect = clientRuleEffect(GREETING_RULE_ID, "cancel");
        const context = await seedApproval(f, input, version, { choice: "yes", effect });
        const intents = stubIntentWrites();
        await expectStaleApproval(f, input, version, context, job.id);

        const terminals = await readTerminals(f);
        expect(terminals.filter(({ record }) => record.scope.kind === "service-record-link" && !isCoverage(record))).toEqual([earlier]);
        expect(terminals.filter(({ record }) => record.scope.kind === "client-rule")).toEqual([]);
        expect(terminals).toEqual(existingTerminals);
        expect(intents.client).not.toHaveBeenCalled();
        expect(intents.schedule).not.toHaveBeenCalled();
    });
});
