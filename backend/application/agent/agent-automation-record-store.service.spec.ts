import { createAgentAutomationTerminalRecord, agentAutomationRecordKey } from "./agent-automation-terminal-record";
import { agentAutomationCoverageRecordDigest } from "./agent-automation-coverage";
import type { AgentAutomationCoverage, AgentAutomationScope } from "domain/entities/agent-automation-consent";
import { AGENT_AUTOMATION_RECORD_CANCEL_REASON } from "domain/constants/agent-automation-storage";
import type { AgentAutomationAuthority, AgentAutomationEffect } from "domain/entities/agent-automation-consent";
import { MessageTriggerEventType, MessageTriggerTemplateKey } from "domain/constants/message-trigger-catalog";
import { MESSAGE_AUTOMATION_INTENT_RULE_ID } from "domain/constants/message-automation-intent";
import { AGENT_AUTOMATION_RECORD_PAYLOAD_KEY } from "domain/constants/agent-automation-storage";
import { agentAutomationEffectDigest, agentAutomationRecordDigest } from "./agent-automation-consent";
import { AgentAutomationRecordRefusedError, AgentAutomationRecordStoreService } from "./agent-automation-record-store.service";
import { AGENT_AUTOMATION_TASK_SCOPE_CANCEL_REASON } from "domain/constants/agent-automation-storage";
import { agentBindingHash } from "domain/repositories/agent-linked-action.types";
import type { AgentContext } from "./agent-context";
import { createAgentAutomationQuestion } from "./agent-automation-question";
import { TASK_AUTOMATION_ARTIFACT_KEY, type AgentTaskAutomationArtifact } from "./agent-task-automation-artifact";

const branchId = "76000000-0000-4000-8000-000000000001";
const scheduleIncarnationId = "76000000-0000-4000-8000-000000000002";
const mutationId = "76000000-0000-4000-8000-000000000003";
const taskId = "76000000-0000-4000-8000-000000000004";
const digest = "a".repeat(64);

function employeeAssignmentEffect(change: AgentAutomationEffect["change"] = "refresh"): AgentAutomationEffect {
    return {
        kind: "employee-assignment",
        ruleId: "assignment-rule",
        scheduleId: 7,
        recipientType: "primary-employee",
        templateKey: MessageTriggerTemplateKey.EMPLOYEE_ASSIGNED,
        change,
        recipientDigest: digest,
        sourceDigest: digest,
        templateDigest: digest,
        policyDigest: digest,
        recipeDigest: digest,
    };
}

function taskAuthority(effect: AgentAutomationEffect, decision: AgentAutomationAuthority["decision"] = "allow"): AgentAutomationAuthority {
    const record: AgentAutomationAuthority = {
        version: 1,
        id: "76000000-0000-4000-8000-000000000005",
        scope: {
            branchId,
            clientId: 41,
            clientIdentity: digest,
            kind: effect.kind,
            ruleId: effect.ruleId,
            scheduleId: effect.scheduleId,
            scheduleIdentity: digest,
            recipientType: effect.recipientType,
        },
        sequence: 1,
        previousId: null,
        origin: {
            kind: "task",
            userId: "76000000-0000-4000-8000-000000000006",
            actionId: "76000000-0000-4000-8000-000000000007",
            taskId,
            taskRevision: 1,
            consentEventId: "76000000-0000-4000-8000-000000000008",
        },
        decision,
        noSend: decision !== "allow",
        effects: [effect],
        scopeEffectDigest: agentAutomationEffectDigest([effect]),
        reviewedEffectDigest: digest,
        reviewedPolicyDigest: digest,
        recordedAt: "2026-09-18T00:00:00.000Z",
        recordDigest: "",
    };
    return { ...record, recordDigest: agentAutomationRecordDigest(record) };
}

function ordinaryAuthority(effect: AgentAutomationEffect): AgentAutomationAuthority {
    const origin = { kind: "ordinary" as const, mutationId, operation: "schedule-write" as const };
    const record: AgentAutomationAuthority = {
        ...taskAuthority(effect),
        id: "76000000-0000-4000-8000-000000000009",
        sequence: 2,
        previousId: "76000000-0000-4000-8000-000000000005",
        origin,
        decision: "deny",
        noSend: true,
        effects: [effect],
        scopeEffectDigest: agentAutomationEffectDigest([effect]),
        reviewedEffectDigest: agentAutomationEffectDigest([effect]),
        recordedAt: "2026-09-18T00:01:00.000Z",
        recordDigest: "",
    };
    return { ...record, recordDigest: agentAutomationRecordDigest(record) };
}

function transaction() {
    return {
        client: {
            findFirst: jest.fn().mockResolvedValue({ id: 41, createdAt: new Date("2026-01-01T00:00:00.000Z") }),
        },
        employee_schedule: {
            findMany: jest.fn().mockResolvedValue([{ id: 7, incarnationId: scheduleIncarnationId }]),
            findFirst: jest.fn().mockResolvedValue({ incarnationId: scheduleIncarnationId }),
        },
        message_trigger_rule: {
            findMany: jest.fn().mockResolvedValue([{ id: "assignment-rule", branchId }]),
        },
        message_trigger_job: {
            create: jest.fn().mockResolvedValue(undefined),
        },
    };
}

describe("AgentAutomationRecordStoreService task mutation job cancellation", () => {
    function setupTask(
        status: "pending" | "needs_setup",
        serviceStatus = "terminated",
        jobOptions: { employeeScheduleId?: number; eventType?: MessageTriggerEventType; canceledByUser?: boolean } = {},
    ) {
        const client = { id: 41, createdAt: new Date("2026-01-01T00:00:00.000Z"), serviceStatus: "active" };
        const rule = { eventType: jobOptions.eventType ?? MessageTriggerEventType.SERVICE_END, recipientType: "CLIENT" };
        const versionedJob = {
            id: "76000000-0000-4000-8000-000000000010", branchId, ruleId: "receipt", status,
            scheduledFor: new Date("2026-10-03T00:00:00.000Z"), recipientPhone: "01000000041", payload: {},
            updatedAt: new Date("2026-10-01T00:00:00.000Z"), claimToken: null, dedupeKey: "receipt:client:41",
            canceledByUser: jobOptions.canceledByUser ?? false,
        };
        const job = { ...versionedJob, employeeScheduleId: jobOptions.employeeScheduleId ?? null, templateKey: "SERVICE_END_NOTICE", rule };
        const affectedJobs = [{ id: job.id, version: agentBindingHash(JSON.parse(JSON.stringify(versionedJob))) }];
        const impact: AgentTaskAutomationArtifact["impact"] = {
            availability: "none", effects: [], grandfatheredEffects: [], complete: true, sourceGuard: digest, affectedJobs,
            clientIdentity: agentBindingHash({ version: 1, resource: "client", id: client.id, createdAt: client.createdAt.toISOString() }),
        };
        const artifact: AgentTaskAutomationArtifact = {
            version: 1, actionId: "76000000-0000-4000-8000-000000000007", taskId, taskRevision: 1, sessionId: "session",
            userId: "76000000-0000-4000-8000-000000000006", branchId, capability: "clients.update",
            inputHash: digest, targetClientId: client.id, targetVersion: digest, question: createAgentAutomationQuestion(impact),
            consent: { choice: "no", binding: null }, noSend: true, impact,
        };
        const context = { actionId: artifact.actionId, sessionId: artifact.sessionId,
            principal: { userId: artifact.userId, branchId } } as AgentContext;
        const tx = {
            agent_action: {
                findFirst: jest.fn().mockResolvedValue({ status: "executing", effectReceipt: null,
                    proposal: { [TASK_AUTOMATION_ARTIFACT_KEY]: artifact } }),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            client: { findFirst: jest.fn(async () => ({ ...client })) },
            message_trigger_job: {
                findMany: jest.fn().mockResolvedValue([job]),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
        };
        const branchLocks = { runExclusive: jest.fn(async (_branch: string, work: (value: typeof tx) => Promise<unknown>) => work(tx)) };
        const store = new AgentAutomationRecordStoreService(branchLocks as never);
        const prepare = jest.fn(async () => {
            client.serviceStatus = serviceStatus;
            return { clientId: client.id, result: { id: client.id }, coverages: [], affectedJobs };
        });
        const stage = jest.fn();
        const run = () => store.runTaskMutation(context, artifact, prepare, stage);
        return { client, tx, job, prepare, stage, run };
    }

    it.each(["pending", "needs_setup"] as const)("cancels a covered %s job after termination in the task transaction", async (status) => {
        const f = setupTask(status);
        const receipt = await f.run();

        expect(f.prepare).toHaveBeenCalledWith(f.tx);
        expect(f.tx.client.findFirst.mock.invocationCallOrder[0]).toBeGreaterThan(f.prepare.mock.invocationCallOrder[0]!);
        expect(f.tx.message_trigger_job.updateMany).toHaveBeenCalledWith({
            where: { id: f.job.id, branchId, status, updatedAt: f.job.updatedAt, canceledByUser: false },
            data: { status: "canceled", canceledAt: expect.any(Date), cancelReason: "서비스 중단으로 취소",
                nextAttemptAt: null, claimToken: null },
        });
        expect(f.stage).toHaveBeenCalledWith(f.tx, { authorities: [], coverages: [] });
        expect(f.tx.agent_action.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ effectReceipt: receipt }),
        }));
    });

    it("refuses the task when a covered needs-setup job's client remains active", async () => {
        const f = setupTask("needs_setup", "active");
        await expect(f.run()).rejects.toBeInstanceOf(AgentAutomationRecordRefusedError);
        expect(f.tx.message_trigger_job.updateMany).not.toHaveBeenCalled();
        expect(f.tx.agent_action.updateMany).not.toHaveBeenCalled();
    });

    describe.each([
        { exclusion: "an employee schedule", jobOptions: { employeeScheduleId: 4 } },
        { exclusion: "a CLIENT_CREATED rule", jobOptions: { eventType: MessageTriggerEventType.CLIENT_CREATED } },
    ])("a job with $exclusion after termination", ({ jobOptions }) => {
        it("refuses the whole task mutation when the job needs setup", async () => {
            const f = setupTask("needs_setup", "terminated", jobOptions);

            await expect(f.run()).rejects.toBeInstanceOf(AgentAutomationRecordRefusedError);

            expect(f.tx.message_trigger_job.updateMany).not.toHaveBeenCalled();
            expect(f.stage).not.toHaveBeenCalled();
            expect(f.tx.agent_action.updateMany).not.toHaveBeenCalled();
        });

        it("cancels a pending job with the task-scope reason", async () => {
            const f = setupTask("pending", "terminated", jobOptions);

            await f.run();

            expect(f.tx.message_trigger_job.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({ status: "canceled", cancelReason: AGENT_AUTOMATION_TASK_SCOPE_CANCEL_REASON }),
            }));
        });
    });

    it("refuses a covered user-canceled job with a matching version after termination", async () => {
        const f = setupTask("needs_setup", "terminated", { canceledByUser: true });

        await expect(f.run()).rejects.toBeInstanceOf(AgentAutomationRecordRefusedError);

        expect(f.tx.message_trigger_job.updateMany).not.toHaveBeenCalled();
        expect(f.stage).not.toHaveBeenCalled();
        expect(f.tx.agent_action.updateMany).not.toHaveBeenCalled();
    });

    it("refuses a stale termination job version before canceling anything", async () => {
        const f = setupTask("needs_setup");
        f.job.updatedAt = new Date(f.job.updatedAt.getTime() + 1);
        await expect(f.run()).rejects.toBeInstanceOf(AgentAutomationRecordRefusedError);
        expect(f.tx.message_trigger_job.updateMany).not.toHaveBeenCalled();
        expect(f.stage).not.toHaveBeenCalled();
    });

    it("refuses a reused client id with a stale target identity", async () => {
        const f = setupTask("pending");
        f.client.createdAt = new Date(f.client.createdAt.getTime() + 1);
        await expect(f.run()).rejects.toBeInstanceOf(AgentAutomationRecordRefusedError);
        expect(f.tx.message_trigger_job.updateMany).not.toHaveBeenCalled();
        expect(f.tx.agent_action.updateMany).not.toHaveBeenCalled();
    });

    it("keeps the ordinary task cancellation reason when the client remains active", async () => {
        const f = setupTask("pending", "active");
        await f.run();
        expect(f.tx.message_trigger_job.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ cancelReason: AGENT_AUTOMATION_TASK_SCOPE_CANCEL_REASON }),
        }));
    });
});

describe("AgentAutomationRecordStoreService schedule-write successors", () => {
    it("appends one same-transaction cancellation successor for an allowed task scope", async () => {
        const tx = transaction();
        const branchLocks = {
            runExclusive: jest.fn(async (_branch: string, work: (value: typeof tx) => Promise<unknown>) => work(tx)),
        };
        const store = new AgentAutomationRecordStoreService(branchLocks as never);
        const effect = employeeAssignmentEffect();
        jest.spyOn(store, "readLineageEvidence").mockImplementation(async (_transaction, scope) => ({
            batch: {
                authorities: scope.ruleId === effect.ruleId && scope.recipientType === effect.recipientType
                    ? [taskAuthority(effect)] : [],
                coverages: [],
            },
            creationSubjects: [],
        }));

        await store.appendScheduleWriteFence(tx as never, {
            branchId,
            clientId: 41,
            mutationId,
            scheduleIds: [7],
        });

        expect(tx.message_trigger_job.create).toHaveBeenCalledTimes(1);
        expect(tx.message_trigger_rule.findMany).toHaveBeenCalledWith({
            where: {
                OR: [{ branchId }, { branchId: null }],
                deletedAt: null,
                eventType: "EMPLOYEE_ASSIGNED",
            },
            select: { id: true, branchId: true },
        });
        const payload = tx.message_trigger_job.create.mock.calls[0]![0].data.payload;
        const terminal = payload[AGENT_AUTOMATION_RECORD_PAYLOAD_KEY];
        expect(terminal.commit).toEqual(expect.objectContaining({
            kind: "ordinary",
            mutationId,
            operation: "schedule-write",
            resourceId: 41,
        }));
        expect(terminal.record.effects[0]).toEqual({ ...effect, change: "cancel" });
    });

    it.each([
        ["deny", taskAuthority(employeeAssignmentEffect(), "deny")],
        ["noSend", { ...taskAuthority(employeeAssignmentEffect()), noSend: true }],
    ])("preserves an explicit task %s decision without appending an ordinary successor", async (_label, authority) => {
        const tx = transaction();
        const branchLocks = {
            runExclusive: jest.fn(async (_branch: string, work: (value: typeof tx) => Promise<unknown>) => work(tx)),
        };
        const store = new AgentAutomationRecordStoreService(branchLocks as never);
        jest.spyOn(store, "readLineageEvidence").mockResolvedValue({
            batch: { authorities: [authority], coverages: [] },
            creationSubjects: [],
        });

        await store.appendScheduleWriteFence(tx as never, {
            branchId,
            clientId: 41,
            mutationId,
            scheduleIds: [7],
        });

        expect(tx.message_trigger_job.create).not.toHaveBeenCalled();
    });

    it("fails closed when an identity-free lineage resolves to a stale schedule incarnation", async () => {
        const tx = transaction();
        const branchLocks = {
            runExclusive: jest.fn(async (_branch: string, work: (value: typeof tx) => Promise<unknown>) => work(tx)),
        };
        const store = new AgentAutomationRecordStoreService(branchLocks as never);
        jest.spyOn(store, "readLineageEvidence").mockRejectedValue(new AgentAutomationRecordRefusedError());

        await expect(store.appendScheduleWriteFence(tx as never, {
            branchId,
            clientId: 41,
            mutationId,
            scheduleIds: [7],
        })).rejects.toBeInstanceOf(AgentAutomationRecordRefusedError);
        expect(tx.message_trigger_job.create).not.toHaveBeenCalled();
    });

    it("is idempotent for a replayed ordinary mutation and refuses a changed duplicate", async () => {
        const effect = employeeAssignmentEffect("cancel");
        const tx = transaction();
        const branchLocks = {
            runExclusive: jest.fn(async (_branch: string, work: (value: typeof tx) => Promise<unknown>) => work(tx)),
        };
        const store = new AgentAutomationRecordStoreService(branchLocks as never);
        jest.spyOn(store, "readLineageEvidence").mockResolvedValue({
            batch: { authorities: [ordinaryAuthority(effect)], coverages: [] },
            creationSubjects: [],
        });

        await store.appendOrdinarySuccessors(tx as never, {
            branchId,
            clientId: 41,
            mutationId,
            operation: "schedule-write",
            effects: [effect],
        });
        expect(tx.message_trigger_job.create).not.toHaveBeenCalled();

        await expect(store.appendOrdinarySuccessors(tx as never, {
            branchId,
            clientId: 41,
            mutationId,
            operation: "schedule-write",
            effects: [{ ...effect, sourceDigest: "b".repeat(64) }],
        })).rejects.toBeInstanceOf(AgentAutomationRecordRefusedError);
    });
});

describe("AgentAutomationRecordStoreService internal marker rule", () => {
    const markerRuleTx = (stored: { id: string } | null) => ({
        message_trigger_rule: {
            findUnique: jest.fn().mockResolvedValue(stored),
            createManyAndReturn: jest.fn().mockResolvedValue([{ id: "marker", branchId: null }]),
        },
    });
    // `ensureInternalRule` is private on purpose (only the write path calls it); the write path needs a
    // full task artifact to reach it, so the unit under test is exercised directly.
    const ensure = (tx: ReturnType<typeof markerRuleTx>) =>
        (new AgentAutomationRecordStoreService({} as never) as unknown as {
            ensureInternalRule(transaction: unknown): Promise<void>;
        }).ensureInternalRule(tx);

    it("does not write the marker rule once it exists", async () => {
        const tx = markerRuleTx({ id: MESSAGE_AUTOMATION_INTENT_RULE_ID });

        await ensure(tx);

        expect(tx.message_trigger_rule.findUnique).toHaveBeenCalledWith({
            where: { id: MESSAGE_AUTOMATION_INTENT_RULE_ID, deletedAt: null },
            select: { id: true },
        });
        expect(tx.message_trigger_rule.createManyAndReturn).not.toHaveBeenCalled();
    });

    it("writes the marker rule exactly once, as an inactive branchless row, when it is missing", async () => {
        const tx = markerRuleTx(null);

        await ensure(tx);

        expect(tx.message_trigger_rule.createManyAndReturn).toHaveBeenCalledTimes(1);
        expect(tx.message_trigger_rule.createManyAndReturn).toHaveBeenCalledWith({
            data: [expect.objectContaining({ id: MESSAGE_AUTOMATION_INTENT_RULE_ID, branchId: null, isActive: false })],
            // `branchId` must stay selected: the realtime hint reads the inserted row's null branch to broadcast.
            select: { id: true, branchId: true },
            skipDuplicates: true,
        });
    });

    it("treats a lost creation race (no rows returned) as success", async () => {
        const tx = markerRuleTx(null);
        tx.message_trigger_rule.createManyAndReturn.mockResolvedValue([]);

        await expect(ensure(tx)).resolves.toBeUndefined();
    });
});

describe("RULE-2 actual RecordStore new-family provenance fence", () => {
    it.each(["empty-review", "old-denial"] as const)("does not interpret %s terminal history as ordinary caregiver legacy consent", async (mode) => {
        const origin = taskAuthority(employeeAssignmentEffect(), "deny").origin;
        const coverage: AgentAutomationCoverage = { kind: "coverage", version: 1, id: "76000000-0000-4000-8000-000000000020",
            scope: { branchId, clientId: 41, clientIdentity: digest, kind: "client-rule", scheduleId: null, scheduleIdentity: null, recipientType: "client" },
            sequence: 1, previousId: null, origin, mutationDigest: digest, grandfatheredScopes: [], recordedAt: "2026-09-18T00:00:00.000Z", recordDigest: "" };
        coverage.recordDigest = agentAutomationCoverageRecordDigest(coverage);
        const record = mode === "empty-review" ? coverage : taskAuthority(employeeAssignmentEffect(), "deny");
        const taskOrigin = record.origin;
        if (taskOrigin.kind !== "task") throw new Error("fixture task origin required");
        const terminal = createAgentAutomationTerminalRecord(record, { version: 1, kind: "task", actionId: taskOrigin.actionId, userId: taskOrigin.userId,
            taskId: taskOrigin.taskId, taskRevision: taskOrigin.taskRevision, questionRef: "76000000-0000-4000-8000-000000000021", inputHash: digest,
            capability: "clients.update", resourceId: 41, receiptDigest: digest, recordedAt: record.recordedAt });
        const row = { id: record.id, branchId, ruleId: MESSAGE_AUTOMATION_INTENT_RULE_ID, dedupeKey: agentAutomationRecordKey(record), status: "canceled",
            cancelReason: AGENT_AUTOMATION_RECORD_CANCEL_REASON, canceledAt: new Date(record.recordedAt), scheduledFor: new Date(record.recordedAt), sentAt: null,
            clientId: null, employeeScheduleId: null, recipientPhone: null, recipientType: "CLIENT", templateKey: "CLIENT_GREETING", nextAttemptAt: null,
            claimToken: null, attempts: 0, canceledByUser: false, payload: { [AGENT_AUTOMATION_RECORD_PAYLOAD_KEY]: terminal } };
        const tx = { message_trigger_job: { findMany: jest.fn(async (query: { where: { payload?: unknown } }) => query.where.payload ? [row] : []) } };
        const store = new AgentAutomationRecordStoreService({} as never);
        const scope: AgentAutomationScope = { branchId, clientId: 41, clientIdentity: digest, kind: "caregiver-service", ruleId: "new-caregiver-child",
            scheduleId: 7, scheduleIdentity: digest, recipientType: "primary-employee" };
        await expect(store.readLineageEvidence(tx as never, scope)).rejects.toBeInstanceOf(AgentAutomationRecordRefusedError);
        expect(tx.message_trigger_job.findMany).toHaveBeenLastCalledWith({ where: { branchId, ruleId: MESSAGE_AUTOMATION_INTENT_RULE_ID,
            cancelReason: "agent_automation_authority_record", payload: { path: ["agentAutomationRecord", "record", "scope", "clientId"], equals: 41 } }, take: 4097 });
        expect(row.clientId).toBeNull();
        expect(await store.readLineageEvidence(tx as never, { ...scope, clientIdentity: "b".repeat(64) })).toEqual({ batch: { authorities: [], coverages: [] }, creationSubjects: [] });
    });
});
