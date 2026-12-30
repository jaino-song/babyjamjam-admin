import { EformsignDocumentJobService } from "application/services/eformsign-document-job.service";
import type { ContractDataDto } from "application/dto/contract.dto";
import { ContractRecoveryError } from "domain/repositories/eformsign-contract-recovery.repository.interface";
import { classifyRecovery } from "domain/entities/eformsign-document-job.entity";
import { SbEformsignDocumentJobRepository } from "infrastructure/database/repositories/sb.eformsign-document-job.repository";
import { SbEformsignDispatchIntentRepository } from "infrastructure/database/repositories/sb.eformsign-dispatch-intent.repository";
import { provenNoEffect } from "infrastructure/database/utils/eformsign-contract-authority-release";
import { runtimeFixture, B, J, G, I, U, F, data, worker, intentInput, intentFingerprint, workflowPlan } from "../utils/eformsign-contract-recovery.fixture";
const enqueue = { branchId: B, clientId: 2, jobType: "create_document" as const, source: "staff" as const, requestKey: "new-request", activeKey: "new-active", payload: { clientId: 2, contractData: data }, payloadFingerprint: F };
describe("authority-bound runtime repository (explicit Prisma stubs, no PostgreSQL concurrency proof)", () => {
    it.each(["missing", "lease", "generation", "payload", "fingerprint"])("refuses %s before STARTED or authority mutation", async defect => {
        const f = runtimeFixture();
        if (defect === "missing") f.state.jobs = [];
        if (defect === "lease") f.state.jobs[0].leaseToken = J;
        if (defect === "generation") f.state.jobs[0].contractGeneration = J;
        if (defect === "payload") f.state.jobs[0].payload.contractData.customerName = "Changed";
        if (defect === "fingerprint") f.state.jobs[0].payloadFingerprint = "b".repeat(64);
        await expect(f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan })).rejects.toBeInstanceOf(ContractRecoveryError);
        expect(f.events).toEqual([]);
    });
    it("atomically associates creation intent and STARTED, retaining the old undefined-template fingerprint and key", async () => {
        const f = runtimeFixture(), result = await f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan });
        expect(result.disposition).toBe("claimed"); expect(result.intent.fingerprint).toBe(intentFingerprint); expect(result.intent.businessKey).toBe(intentInput.businessKey);
        expect(f.state.intents[0]).toMatchObject({ status: "started", attemptCount: 1 });
        expect(f.state.authorities[0]).toMatchObject({ creationIntentId: I, phase: "creation_pending" });
        expect(f.state.jobs[0].payload.contractDispatch).toMatchObject({ templateId: null, effectiveTemplateId: "template_ABC", generation: "prior-doc" });
        const locks = f.sql.filter(query => query.text.includes("FOR UPDATE")).map(query => query.text);
        expect(locks[0]).toMatch(/FROM client[\s\S]*ORDER BY id FOR UPDATE/); expect(locks[1]).toContain("FROM eformsign_contract_authority");
        expect(locks[2]).toContain("FROM eformsign_document_job");
    });
    it.each(["template", "assignment", "local", "fingerprint", "contractData"])("does not accept an echoed but wrong dispatch %s", async field => {
        const f = runtimeFixture(), proposed = { ...intentInput }, effect = { contractData: data, workflow: workflowPlan };
        if (field === "template") proposed.templateId = "other" as never;
        if (field === "assignment") proposed.assignmentId = 100;
        if (field === "local") proposed.localDocumentId = 100;
        if (field === "fingerprint") proposed.fingerprint = "b".repeat(64);
        if (field === "contractData") effect.contractData = { ...data, customerName: "Caller" };
        await expect(f.repository.claimCreation(proposed, worker, effect)).rejects.toBeInstanceOf(ContractRecoveryError); expect(f.events).toEqual([]);
    });
    it.each(["started", "uncertain", "accepted"])("existing %s keeps the same intent and cannot start another attempt", async status => {
        const f = runtimeFixture(); Object.assign(f.state.intents[0], { status, attemptCount: 1, providerDocumentId: status === "accepted" ? "bound-doc" : null });
        const result = await f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan });
        expect(result.disposition).toBe(status === "accepted" ? "already_accepted" : "uncertain"); expect(f.state.intents).toHaveLength(1); expect(f.state.intents[0].attemptCount).toBe(1);
    });
    it("refuses a worker claim of an existing intent prepared by a generic pre-send release", async () => {
        const f = runtimeFixture();
        Object.assign(f.state.intents[0], { status: "started", attemptCount: 1, startedAt: new Date() });
        const intents = new SbEformsignDispatchIntentRepository(f.prisma);
        await expect(intents.releaseBeforeSend(I, B, 1, "timeout")).resolves.toMatchObject({
            status: "prepared", attemptCount: 1, startedAt: null, uncertainReason: "pre_send:timeout",
        });
        const before = structuredClone(f.state.intents);

        await expect(f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan }))
            .resolves.toMatchObject({ disposition: "uncertain", intent: { id: I, status: "prepared", attemptCount: 1 } });
        expect(f.state.intents).toEqual(before);
        expect(f.state.authorities[0]).toMatchObject({ creationIntentId: I, phase: "creation_uncertain" });
        expect(f.state.clients[0].eDocId).toBe("prior-doc");
    });
    it("preserves operator reconciliation audit fields when restarting", async () => {
        const f = runtimeFixture();
        const audit = { reconciledAt: new Date(), reconciledOutcome: "not_delivered", reconciledByUserId: U,
            reconciliationReason: "Operator confirmed non-delivery" };
        Object.assign(f.state.intents[0], audit, { status: "reconciled_not_delivered", attemptCount: 1 });

        await expect(f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan }))
            .resolves.toMatchObject({ disposition: "claimed", intent: { ...audit, attemptCount: 2 } });
        expect(f.state.intents[0]).toMatchObject(audit);
    });
    it("a stale authority CAS rolls back STARTED and does not touch any pointer", async () => {
        const f = runtimeFixture(); f.flags.casZero = true;
        await expect(f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan })).rejects.toBeInstanceOf(ContractRecoveryError);
        expect(f.state.intents[0].status).toBe("prepared"); expect(f.state.clients[0].eDocId).toBe("prior-doc");
        expect(f.tx.client.updateMany).not.toHaveBeenCalled();
    });
    it.each(["reserved", "human_exposed", "verified"])("direct legacy contracts cannot bypass unresolved %s", async phase => {
        const f = runtimeFixture(); f.state.authorities[0].phase = phase;
        await expect(f.repository.claimLegacyCreation(intentInput)).rejects.toBeInstanceOf(ContractRecoveryError); expect(f.events).toEqual([]);
    });
    it("new staff create inserts its durable job and reservation in one transaction", async () => {
        const f = runtimeFixture(); f.state.jobs = []; f.state.authorities = [];
        const result = await new SbEformsignDocumentJobRepository(f.prisma).enqueue(enqueue);
        expect(result.existing).toBe(false); expect(result.job.contractGeneration).toMatch(/^[a-f0-9-]{36}$/);
        expect(f.state.authorities[0]).toMatchObject({ creationJobId: result.job.id, generation: result.job.contractGeneration, phase: "reserved", priorDocumentId: "prior-doc" });
        expect(f.prisma.$transaction).toHaveBeenCalledTimes(1);
    });
    it("legacy request replay remains NULL and is never adopted", async () => {
        const f = runtimeFixture(); f.state.authorities = []; f.state.jobs[0].contractGeneration = null; f.state.intents[0].status = "started";
        const result = await new SbEformsignDocumentJobRepository(f.prisma).enqueue({ ...enqueue, requestKey: "request", activeKey: "active" });
        expect(result.existing).toBe(true); expect(result.job.contractGeneration).toBeNull(); expect(f.events).toEqual([]);
    });
    it.each(["reserved", "creation_uncertain", "human_exposed", "verified"])("released activeKey cannot bypass authority %s", async phase => {
        const f = runtimeFixture(); f.state.authorities[0].phase = phase; f.state.jobs[0].activeKey = null;
        await expect(new SbEformsignDocumentJobRepository(f.prisma).enqueue(enqueue)).rejects.toThrow(); expect(f.state.jobs).toHaveLength(1);
    });
    it("closed authority rotates without rewriting the previous job generation", async () => {
        const f = runtimeFixture(); f.state.authorities[0].phase = "closed"; f.state.jobs[0].activeKey = null;
        const result = await new SbEformsignDocumentJobRepository(f.prisma).enqueue(enqueue);
        expect(result.job.contractGeneration).not.toBe(G); expect(f.state.jobs[0].contractGeneration).toBe(G);
        expect(f.state.authorities[0].generation).toBe(result.job.contractGeneration);
    });
    it("terminal payload cleanup includes new failed generations, preserving legacy failed cleanup semantics", async () => {
        const execute = jest.fn().mockResolvedValue(0), repo = new SbEformsignDocumentJobRepository({ $executeRaw: execute } as never);
        await expect(repo.purgeExpiredAttentionPayloads(new Date())).resolves.toBe(0);
        const query = execute.mock.calls[0]![0];
        expect(query.text).toContain("status = 'requires_attention' OR (status = 'failed' AND contract_generation IS NOT NULL)");
        expect(query.text).toContain("completed_at <"); expect(query.values).toHaveLength(1);
    });
});

import { EformsignDispatchBoundaryService } from "application/services/eformsign-dispatch-boundary.service";
it("missing authority binding refuses provider-changing and contract dispatch before any legacy write", async () => {
    const legacy = { prepare: jest.fn(), claim: jest.fn() }, boundary = new EformsignDispatchBoundaryService(legacy as never);
    await expect(boundary.claim({ ...intentInput, action: "finalize", providerDocumentId: "bound-doc" })).rejects.toMatchObject({ code: "RECOVERY_UNAVAILABLE" });
    await expect(boundary.claimContract(intentInput)).rejects.toMatchObject({ code: "RECOVERY_UNAVAILABLE" });
    expect(legacy.prepare).not.toHaveBeenCalled(); expect(legacy.claim).not.toHaveBeenCalled();
});
it("the real same-provider guard allows absent authority but rejects human exposure before intent writes", async () => {
    const f = runtimeFixture(), input = { ...intentInput, action: "finalize" as const, providerDocumentId: "bound-doc", businessKey: "independent-finalize" };
    f.state.authorities = []; await expect(f.repository.claimProvider(input)).resolves.toMatchObject({ disposition: "claimed" });
    const exposed = runtimeFixture(); exposed.manual(); await exposed.service.open(J, { branchId: B, userId: U, branchRole: "manager" }); exposed.events.length = 0;
    await expect(exposed.repository.claimProvider(input)).rejects.toMatchObject({ code: "REQUEST_CONFLICT" }); expect(exposed.events).toEqual([]);
});
it("a replay cannot rewrite the workflow frozen at STARTED", async () => {
    const f = runtimeFixture(); await f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan });
    const frozen = structuredClone(f.state.jobs[0].payload.contractDispatch);
    await expect(f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: { ...workflowPlan, steps: workflowPlan.steps.map(step => ({ ...step, seq: "99" })) } })).rejects.toBeInstanceOf(ContractRecoveryError);
    expect(f.state.jobs[0].payload.contractDispatch).toEqual(frozen); expect(f.state.intents[0].attemptCount).toBe(1);
});
it("an unrelated service-record create keeps its original key under another document's human exposure", async () => {
    const f = runtimeFixture(); f.manual(); await f.service.open(J, { branchId: B, userId: U, branchRole: "manager" });
    const boundary = new EformsignDispatchBoundaryService(new SbEformsignDispatchIntentRepository(f.prisma), f.repository);
    await expect(boundary.claim({ ...intentInput, businessKey: "original-service-record-key", generation: "record-1", localDocumentId: null })).resolves.toMatchObject({ disposition: "claimed", intent: { businessKey: "original-service-record-key" } });
    expect(f.state.authorities[0].phase).toBe("human_exposed");
});
it("the actual bare resolve method's guarded SQL cannot complete a new generation", async () => {
    const row: any = { id: J, branch_id: B, contract_generation: G, status: "failed", progress_step: null };
    const query = jest.fn(async (sql: { text: string }) => {
        if (sql.text.includes("WITH resolved")) { if (sql.text.includes("j.contract_generation IS NULL")) return []; row.status = "completed"; return [row]; }
        return [row];
    });
    await expect(new SbEformsignDocumentJobRepository({ $queryRaw: query } as never).resolveManually({ jobId: J, branchId: B, userId: U, now: new Date() })).resolves.toMatchObject({ kind: "invalid_state" });
    expect(row.status).toBe("failed");
});
it.each([
    ["create_draft", "7f3732dc4bdd2f1fefcf3bdcde89799a8a4751de293c1b348fc78c72ffb5ed9d"],
    ["manual_process", "a59fa6736f0ec7621a2c9121a2bb8ed40f9267472dfc6452c2abaf86d5573efc"],
])("%s uses a distinct stable generation key satisfying the literal database64hex constraint", async (action, expected) => {
    const f = runtimeFixture(); f.manual(); await f.service.open(J, { branchId: B, userId: U, branchRole: "manager" });
    const key = f.state.intents.find((intent: { action: string }) => intent.action === action).businessKey;
    expect(key).toMatch(/^[0-9a-f]{64}$/); expect(key).toBe(expected);
    expect(new Set(f.state.intents.slice(1).map((intent: { businessKey: string }) => intent.businessKey)).size).toBe(2);
    await f.service.open(J, { branchId: B, userId: U, branchRole: "manager" });
    expect(f.state.intents).toHaveLength(3); expect(f.state.intents.find((intent: { action: string }) => intent.action === action).businessKey).toBe(key);
    const sameGeneration = runtimeFixture(); sameGeneration.manual(); await sameGeneration.service.open(J, { branchId: B, userId: U, branchRole: "manager" });
    expect(sameGeneration.state.intents.find((intent: { action: string }) => intent.action === action).businessKey).toBe(key);
});
it("ignores a newer purged mirror when deriving the original legacy identity", async () => {
    const f = runtimeFixture(); f.state.docs.push({ ...f.state.docs[0], id: 12, documentId: "purged", createdDate: new Date(Date.now() + 1), permanentPurgeRequestedAt: new Date() });
    await expect(f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan })).resolves.toMatchObject({ disposition: "claimed", intent: { businessKey: intentInput.businessKey } });
});
it("binding rechecks client pointers after the document lifecycle lock", async () => {
    const f = runtimeFixture(); f.manual(); const opened = await f.repository.open(J, B, U), claim = { jobId: J, branchId: B, userId: U, claimEpoch: opened.claimEpoch };
    const intent = await f.repository.beginDraft(claim, "template_ABC", { companyId: "company-abc", creatorId: "service@example.test", workflow: workflowPlan });
    await f.repository.recordDraftCandidate(claim, intent.id, "bound-doc");
    const upsert = f.tx.eformsign_doc.upsert.getMockImplementation()!;
    f.tx.eformsign_doc.upsert.mockImplementation(async (args: unknown) => { f.state.clients.push({ id: 3, branchId: B, eDocId: "bound-doc" }); return upsert(args); });
    await expect(f.repository.bindDocument(claim, { documentId: "bound-doc", templateId: "template_ABC", companyId: "company-abc", creatorId: "service@example.test", statusType: "001", stepType: "00", stepIndex: "1", stepName: "write", confirmed: false, createdAt: new Date(), updatedAt: new Date(), expiresAt: new Date() }, intent.id)).rejects.toMatchObject({ code: "REQUEST_CONFLICT" });
    expect(f.state.authorities[0].providerDocumentId).toBeNull(); expect(f.state.clients[0].eDocId).toBe("prior-doc");
});
it.each(["closed", "human_exposed"])("a transferred prior pointer distinguishes historical vs unresolved authority: %s", async phase => {
    const f = runtimeFixture(); f.state.authorities.push({ ...f.state.authorities[0], clientId: 8, generation: I, creationJobId: I, providerDocumentId: "prior-doc", phase });
    const result = f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan });
    if (phase !== "closed") { await expect(result).rejects.toMatchObject({ code: "REQUEST_CONFLICT" }); expect(f.events).toEqual([]); return; }
    await expect(result).resolves.toMatchObject({ disposition: "claimed" }); Object.assign(f.state.intents[0], { status: "accepted", providerDocumentId: "bound-doc" }); f.forward();
    await f.service.completeAutomatic(worker, "bound-doc", { branchId: B, source: "worker" });
    expect(f.state.clients[0].eDocId).toBe("bound-doc"); expect(f.state.authorities[1].providerDocumentId).toBe("prior-doc");
});
it.each(["started", "uncertain"])("unresolved legacy contract %s prevents issuing any new generation", async status => {
    const f = runtimeFixture(); f.state.jobs = []; f.state.authorities = []; f.state.intents[0].status = status;
    await expect(new SbEformsignDocumentJobRepository(f.prisma).enqueue(enqueue)).rejects.toThrow(); expect(f.state.jobs).toEqual([]); expect(f.state.authorities).toEqual([]);
});
it.each(["finalize", "service-record"])("legacy-intent generation guard preserves %s independence", async kind => {
    const f = runtimeFixture(); f.state.jobs = []; f.state.authorities = []; f.state.intents[0].status = "started";
    if (kind === "finalize") f.state.intents[0].action = "finalize";
    const input = kind === "service-record" ? { ...enqueue, requestKey: "service-record-create", payload: { ...enqueue.payload, kind: "service_record_revision" } } : enqueue;
    await expect(new SbEformsignDocumentJobRepository(f.prisma).enqueue(input)).resolves.toMatchObject({ existing: false });
    expect(f.state.jobs[0].contractGeneration === null).toBe(kind === "service-record");
});

const draftEvidence = () => ({ documentId: "bound-doc", templateId: "template_ABC", companyId: "company-abc", creatorId: "service@example.test", statusType: "001", stepType: "00", stepIndex: "1", stepName: "write", confirmed: false, createdAt: new Date(), updatedAt: new Date(), expiresAt: new Date() });
describe("post-TTL completeManual exact mirror template", () => {
    async function purgedCreate() {
        const f = runtimeFixture();
        await f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan });
        Object.assign(f.state.jobs[0], { status: "requires_attention", leaseToken: null, activeKey: null, completedAt: new Date() });
        Object.assign(f.state.authorities[0], { phase: "creation_uncertain" });
        Object.assign(f.state.intents[0], { status: "uncertain", providerDocumentId: "bound-doc" });
        const opened = await f.repository.open(J, B, U), claim = { jobId: J, branchId: B, userId: U, claimEpoch: opened.claimEpoch };
        await f.repository.bindDocument(claim, draftEvidence());
        Object.assign(f.state.jobs[0], { payload: null, completedAt: new Date(Date.now() - 8 * 86400000) });
        const snapshot = await f.repository.readClaim(claim);
        expect(snapshot.verificationOnly).toMatchObject({ documentId: "bound-doc", templateId: "template_ABC" });
        expect(snapshot.payload).toEqual({});
        expect(f.state.intents[0].templateId).toBeNull();
        expect(f.state.authorities[0]).toMatchObject({ creationIntentId: I, draftIntentId: null, humanIntentId: null });
        f.events.length = 0;
        return { f, claim };
    }
    it("rejects post-TTL completeManual template mismatch with NULL create template and preserves every durable field", async () => {
        const { f, claim } = await purgedCreate(), before = structuredClone(f.state);
        await expect(f.repository.completeManual(claim, { ...draftEvidence(), templateId: "different-template", confirmed: true,
            statusType: "060", stepType: "05" })).rejects.toBeInstanceOf(ContractRecoveryError);
        expect(f.state).toEqual(before);
        expect(f.events).toEqual([]);
    });
    it("positive control: the exact post-TTL mirror template completes without restoring the purged payload", async () => {
        const { f, claim } = await purgedCreate();
        await f.repository.completeManual(claim, { ...draftEvidence(), confirmed: true, statusType: "060", stepType: "05" });
        expect(f.state.authorities[0].phase).toBe("closed");
        expect(f.state.jobs[0]).toMatchObject({ status: "completed", payload: null, documentId: "bound-doc" });
        expect(f.state.clients[0].eDocId).toBe("bound-doc");
        expect(f.state.intents[0].status).toBe("reconciled_delivered");
    });
});
describe("terminal generation release regressions", () => {
    async function exhausted() {
        const f = runtimeFixture(); f.state.jobs[0].attempts = 4;
        await f.repository.recoverBeforeCreation(worker, null, "PRE_SEND_RETRY_EXHAUSTED");
        return f;
    }
    const principal = { branchId: B, userId: U, branchRole: "manager" };
    it.each([false, true])("replaces proven pre-send exhaustion with purged payload=%s and keeps history without recovery", async purged => {
        const f = await exhausted();
        if (purged) { f.state.jobs[0].payload = null; f.state.jobs[0].completedAt = new Date(0); }
        const next = await new SbEformsignDocumentJobRepository(f.prisma).enqueue(enqueue);
        expect(next.existing).toBe(false); expect(next.job.contractGeneration).not.toBe(G);
        expect(f.state.jobs[0]).toMatchObject({ status: "failed", lastErrorCode: "PRE_SEND_RETRY_EXHAUSTED", progressStep: "superseded", contractGeneration: G });
        expect(classifyRecovery(f.state.jobs[0])).toBeNull();
        await expect(f.repository.open(J, B, U)).rejects.toMatchObject({ code: "RECOVERY_STALE" });
        await expect(f.repository.readClaim({ jobId: J, branchId: B, userId: U, claimEpoch: 0n })).rejects.toMatchObject({ code: "RECOVERY_STALE" });
    });
    it("preserves idempotent exhausted request replay", async () => {
        const f = await exhausted(), before = structuredClone(f.state);
        const result = await new SbEformsignDocumentJobRepository(f.prisma).enqueue({ ...enqueue, requestKey: "request" });
        expect(result.existing).toBe(true); expect(result.job.contractGeneration).toBe(G); expect(f.state).toEqual(before);
    });
    it("keeps queued pre-send retry held", async () => {
        const f = runtimeFixture(); f.state.jobs[0].attempts = 1;
        await f.repository.recoverBeforeCreation(worker, new Date(), "offline"); f.state.jobs[0].activeKey = null;
        await expect(new SbEformsignDocumentJobRepository(f.prisma).enqueue(enqueue)).rejects.toThrow();
        expect(f.state.jobs).toHaveLength(1); expect(f.state.authorities[0].generation).toBe(G);
    });
    it("keeps exhaustion manually recoverable before new enqueue", async () => {
        const f = await exhausted(); await expect(f.service.open(J, principal)).resolves.toMatchObject({ kind: "editable" });
    });
    it.each(["claim", "creationIntentId", "draftIntentId", "humanIntentId", "providerDocumentId", "started", "uncertain", "wrong-generation", "wrong-fingerprint", "wrong-error", "job-cas", "authority-cas"])("replacement with %s follows exact structural proof", async defect => {
        const f = await exhausted(), a = f.state.authorities[0];
        if (defect === "claim") Object.assign(a, { claimUserId: U, claimExpiresAt: new Date(Date.now() + 60000) });
        if (["creationIntentId", "draftIntentId", "humanIntentId"].includes(defect)) a[defect] = I;
        if (defect === "providerDocumentId") a.providerDocumentId = "bound-doc";
        if (["started", "uncertain"].includes(defect)) f.state.intents[0].status = defect;
        if (defect === "wrong-generation") f.state.jobs[0].contractGeneration = I;
        if (defect === "wrong-fingerprint") f.state.jobs[0].payloadFingerprint = "b".repeat(64);
        if (defect === "wrong-error") f.state.jobs[0].lastErrorCode = "OTHER";
        if (defect === "job-cas") f.flags.jobZero = true;
        if (defect === "authority-cas") f.flags.casZero = true;
        const before = structuredClone(f.state);
        if (defect === "wrong-error") {
            const repo = new SbEformsignDocumentJobRepository(f.prisma);
            await expect(repo.enqueue({ ...enqueue, requestKey: "request" })).resolves.toMatchObject({ existing: true, job: { id: J } });
            expect(f.state).toEqual(before);
            const result = await repo.enqueue(enqueue);
            expect(result.existing).toBe(false); expect(result.job.contractGeneration).not.toBe(G);
            expect(f.state.jobs).toHaveLength(2);
            expect(f.state.jobs[0]).toEqual({ ...before.jobs[0], status: "failed", progressStep: "superseded", activeKey: null, payload: null, leaseToken: null, heartbeatAt: null });
            expect(f.state.authorities[0]).toMatchObject({ generation: result.job.contractGeneration, creationJobId: result.job.id, phase: "reserved", priorDocumentId: "prior-doc" });
            expect(f.state.intents).toEqual(before.intents); expect(f.state.clients).toEqual(before.clients); expect(f.state.docs).toEqual(before.docs);
        } else {
            await expect(new SbEformsignDocumentJobRepository(f.prisma).enqueue(enqueue)).rejects.toThrow(); expect(f.state).toEqual(before);
        }
    });
    it("an expired claim permits proven no-effect replacement", async () => {
        const f = await exhausted(); Object.assign(f.state.authorities[0], { claimUserId: U, claimExpiresAt: new Date(0), claimEpoch: 1n });
        await expect(new SbEformsignDocumentJobRepository(f.prisma).enqueue(enqueue)).resolves.toMatchObject({ existing: false });
    });
    it("confirmed manual draft completion settles human intent and permits reissue", async () => {
        const f = await exhausted(), opened = await f.service.open(J, principal); f.forward();
        const humanId = f.state.authorities[0].humanIntentId;
        await f.service.verify(J, principal, BigInt(opened.claimEpoch));
        expect(f.state.authorities[0].phase).toBe("closed");
        expect(f.state.intents.find((row: { id: string }) => row.id === humanId)).toMatchObject({ status: "reconciled_delivered", reconciledOutcome: "delivered", reconciledByUserId: U, reconciledAt: expect.any(Date), reconciliationReason: expect.any(String) });
        await expect(new SbEformsignDocumentJobRepository(f.prisma).enqueue(enqueue)).resolves.toMatchObject({ existing: false });
    });
    it.each(["started", "uncertain"])("confirmed bound %s create is reconciled before generation release", async status => {
        const f = runtimeFixture(); await f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan });
        Object.assign(f.state.jobs[0], { status: "requires_attention", leaseToken: null, activeKey: null });
        Object.assign(f.state.authorities[0], { phase: "creation_uncertain" });
        Object.assign(f.state.intents[0], { status, providerDocumentId: "bound-doc" });
        const opened = await f.service.open(J, principal); f.forward();
        await f.service.verify(J, principal, BigInt(opened.claimEpoch));
        expect(f.state.intents[0]).toMatchObject({ status: "reconciled_delivered", attemptCount: 1, providerDocumentId: "bound-doc", reconciledOutcome: "delivered", reconciledByUserId: U });
        expect(f.state.authorities[0].phase).toBe("closed");
        await expect(new SbEformsignDocumentJobRepository(f.prisma).enqueue(enqueue)).resolves.toMatchObject({ existing: false });
    });
    it("never settles an unrelated create intent while completing the bound document", async () => {
        const f = runtimeFixture(); await f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan });
        Object.assign(f.state.jobs[0], { status: "requires_attention", leaseToken: null, activeKey: null });
        Object.assign(f.state.authorities[0], { phase: "creation_uncertain" });
        Object.assign(f.state.intents[0], { status: "uncertain", providerDocumentId: "bound-doc" });
        f.state.intents.push({ ...f.state.intents[0], id: J, businessKey: "other-key", providerDocumentId: "other-doc" });
        const unrelated = structuredClone(f.state.intents[1]);
        const opened = await f.service.open(J, principal); f.forward(); await f.service.verify(J, principal, BigInt(opened.claimEpoch));
        expect(f.state.intents[1]).toEqual(unrelated);
        await expect(new SbEformsignDocumentJobRepository(f.prisma).enqueue(enqueue)).rejects.toThrow();
    });
    it.each(["intent-cas", "pointer-cas", "mirror-cas", "job-cas", "authority-cas", "document", "generation", "fingerprint", "branch", "client", "action", "attempt-race", "unconfirmed"])("completion rolls back on %s", async defect => {
        const f = runtimeFixture(); await f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan });
        Object.assign(f.state.jobs[0], { status: "requires_attention", leaseToken: null, activeKey: null });
        Object.assign(f.state.authorities[0], { phase: "creation_uncertain", providerDocumentId: "bound-doc" });
        Object.assign(f.state.intents[0], { status: "uncertain", providerDocumentId: "bound-doc" });
        const opened = await f.repository.open(J, B, U);
        if (defect === "intent-cas") f.tx.eformsign_dispatch_intent.updateMany.mockResolvedValueOnce({ count: 0 });
        if (defect === "pointer-cas") f.tx.client.updateMany.mockResolvedValueOnce({ count: 0 });
        if (defect === "mirror-cas") f.tx.eformsign_doc.updateMany.mockResolvedValueOnce({ count: 0 });
        if (defect === "job-cas") f.flags.jobZero = true;
        if (defect === "authority-cas") f.flags.casZero = true;
        if (defect === "document") f.state.intents[0].providerDocumentId = "other";
        if (defect === "generation") f.state.intents[0].generation = "other";
        if (defect === "fingerprint") f.state.intents[0].fingerprint = "b".repeat(64);
        if (defect === "branch") f.state.intents[0].branchId = J;
        if (defect === "client") f.state.intents[0].clientId = 3;
        if (defect === "action") f.state.intents[0].action = "finalize";
        if (defect === "attempt-race") {
            const update = f.tx.eformsign_dispatch_intent.updateMany.getMockImplementation()!;
            f.tx.eformsign_dispatch_intent.updateMany.mockImplementationOnce(async (args: unknown) => { f.state.intents[0].attemptCount += 1; return update(args); });
        }
        const before = structuredClone(f.state);
        await expect(f.repository.completeManual({ jobId: J, branchId: B, userId: U, claimEpoch: opened.claimEpoch }, { ...draftEvidence(), confirmed: defect !== "unconfirmed", statusType: "060", stepType: "05" })).rejects.toBeInstanceOf(ContractRecoveryError);
        expect(f.state).toEqual(before);
    });
});
describe("reexposeHuman", () => {
    const principal = { branchId: B, userId: U, branchRole: "manager" };
    it.each(["started", "uncertain"])("refuses a pending %s finalize without any writes", async status => {
        const f = runtimeFixture(); f.manual(); await f.service.open(J, principal);
        const a = f.state.authorities[0];
        const intent = f.state.intents.find((row: { id: string }) => row.id === a.humanIntentId);
        f.state.intents.push({ ...intent, id: J, businessKey: "pending-finalize", action: "finalize", status });
        const before = structuredClone(f.state), attemptCount = intent.attemptCount; f.events.length = 0;
        await expect(f.repository.reexposeHuman({ jobId: J, branchId: B, userId: U, claimEpoch: a.claimEpoch }, draftEvidence())).rejects.toMatchObject({ code: "REQUEST_CONFLICT" });
        expect(f.state.intents.find((row: { id: string }) => row.id === a.humanIntentId).attemptCount).toBe(attemptCount);
        expect(f.state).toEqual(before); expect(f.events).toEqual([]);
    });
    it("refuses a tombstoned mirrored document without any writes", async () => {
        const f = runtimeFixture(); f.manual(); await f.service.open(J, principal);
        const a = f.state.authorities[0];
        f.state.docs.find((row: { documentId: string }) => row.documentId === "bound-doc").permanentPurgeRequestedAt = new Date();
        const before = structuredClone(f.state); f.events.length = 0;
        await expect(f.repository.reexposeHuman({ jobId: J, branchId: B, userId: U, claimEpoch: a.claimEpoch }, draftEvidence())).rejects.toMatchObject({ code: "REQUEST_CONFLICT", reason: "document_mismatch" });
        expect(f.state).toEqual(before); expect(f.events).toEqual([]);
    });
    it("reuses the same started intent, bumping only attemptCount and startedAt", async () => {
        const f = runtimeFixture(); f.manual(); await f.service.open(J, principal);
        const authority = structuredClone(f.state.authorities[0]);
        const intent = f.state.intents.find((row: { id: string }) => row.id === authority.humanIntentId);
        intent.startedAt = new Date(0); const before = structuredClone(intent);
        f.tx.eformsign_dispatch_intent.create.mockClear(); f.events.length = 0;
        await f.repository.reexposeHuman({ jobId: J, branchId: B, userId: U, claimEpoch: authority.claimEpoch }, draftEvidence());
        expect(f.state.authorities[0]).toEqual(authority);
        expect(intent).toEqual({ ...before, attemptCount: before.attemptCount + 1, startedAt: expect.any(Date) });
        expect(intent.startedAt.getTime()).toBeGreaterThan(before.startedAt.getTime());
        expect(f.events).toEqual(["intents.updateMany"]); expect(f.tx.eformsign_dispatch_intent.create).not.toHaveBeenCalled(); expect(f.draft.dispatchDraft).toHaveBeenCalledTimes(1);
    });
    it.each(["epoch", "user", "expiry", "phase", "missing-intent", "action", "status", "document", "generation", "template", "branch", "client", "cas", "confirmed-evidence", "non-draft-status", "non-write-step"])("refuses %s without any intent mutation", async defect => {
        const f = runtimeFixture(); f.manual(); const opened = await f.service.open(J, principal);
        const evidence = draftEvidence();
        const claim = { jobId: J, branchId: B, userId: U, claimEpoch: BigInt(opened.claimEpoch) };
        const a = f.state.authorities[0], intent = f.state.intents.find((row: { id: string }) => row.id === a.humanIntentId);
        if (defect === "epoch") await f.repository.open(J, B, U);
        if (defect === "user") claim.userId = I;
        if (defect === "expiry") a.claimExpiresAt = new Date(0);
        if (defect === "phase") a.phase = "document_ready";
        if (defect === "missing-intent") a.humanIntentId = null;
        if (defect === "action") intent.action = "create_draft";
        if (defect === "status") intent.status = "uncertain";
        if (defect === "document") intent.providerDocumentId = "other";
        if (defect === "generation") intent.generation = I;
        if (defect === "template") intent.templateId = "other";
        if (defect === "branch") intent.branchId = I;
        if (defect === "client") intent.clientId = 9;
        if (defect === "cas") f.tx.eformsign_dispatch_intent.updateMany.mockResolvedValueOnce({ count: 0 });
        if (defect === "confirmed-evidence") evidence.confirmed = true;
        if (defect === "non-draft-status") evidence.statusType = "003";
        if (defect === "non-write-step") evidence.stepType = "05";
        const before = structuredClone(f.state); f.events.length = 0;
        await expect(f.repository.reexposeHuman(claim, evidence)).rejects.toMatchObject({ code: "RECOVERY_STALE" });
        expect(f.state).toEqual(before); expect(f.events).toEqual([]); expect(f.state.intents).toHaveLength(3);
    });
});

it("appends only the exhausted worker CAS and rolls the failure back if the append rejects", async () => {
    const retry = runtimeFixture();
    await expect(retry.repository.recoverBeforeCreation(worker, new Date(), "offline")).resolves.toBe("retry");
    expect(retry.sql.some(query => query.text.includes("document_job_failure_events"))).toBe(false);
    expect(retry.state.failureEvents).toEqual([]);

    const stale = runtimeFixture();
    stale.state.jobs[0].attempts = 4;
    stale.flags.jobZero = true;
    await expect(stale.repository.recoverBeforeCreation(worker, null, "offline")).rejects.toMatchObject({ code: "RECOVERY_STALE" });
    expect(stale.sql.some(query => query.text.includes("document_job_failure_events"))).toBe(false);

    const exhausted = runtimeFixture();
    exhausted.state.jobs[0].attempts = 4;
    await expect(exhausted.repository.recoverBeforeCreation(worker, null, "offline")).resolves.toBe("failed");
    expect(exhausted.state.failureEvents).toEqual([{ branchId: B, jobId: J, ordinal: 1, status: "failed" }]);
    expect(exhausted.events.slice(-3)).toEqual(["jobs.updateMany", "failure.lock", "failure.event"]);

    const rejected = runtimeFixture();
    rejected.state.jobs[0].attempts = 4;
    const error = new Error("failure history write rejected");
    const write = rejected.tx.$executeRaw.getMockImplementation()!;
    rejected.tx.$executeRaw.mockImplementation(async (query: { text: string }) => {
        if (query.text.includes("INSERT INTO \"eformsign_document_job_failure_events\"")) throw error;
        return write(query);
    });
    const before = structuredClone(rejected.state);
    await expect(rejected.repository.recoverBeforeCreation(worker, null, "offline")).rejects.toBe(error);
    expect(rejected.state).toEqual(before);
});

describe("contract recovery preserves the last attempt's display detail", () => {
    const assertWrites = (f: ReturnType<typeof runtimeFixture>) => {
        expect(f.tx.eformsign_document_job.updateMany).toHaveBeenCalled();
        for (const [{ data }] of [...f.tx.eformsign_document_job.updateMany.mock.calls, ...f.tx.eformsign_document_job.update.mock.calls]) expect(data).not.toHaveProperty("progressDetail");
        for (const sql of f.sql) expect(sql.text).not.toContain("progress_detail");
        expect(f.state.jobs[0].progressDetail).toBe("info-inserted");
    };
    it.each([true, false])("recoverBeforeCreation preserves detail (retry=%s)", async retry => {
        const f = runtimeFixture(); f.state.jobs[0].progressDetail = "info-inserted"; f.state.jobs[0].attempts = retry ? 1 : 4;
        await f.repository.recoverBeforeCreation(worker, retry ? new Date() : null, "PRE_SEND_RETRY_EXHAUSTED"); assertWrites(f);
    });
    it.each([true, false])("completion preserves detail (automatic=%s)", async automatic => {
        const f = runtimeFixture(); f.state.jobs[0].progressDetail = "info-inserted";
        if (automatic) {
            await f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan });
            Object.assign(f.state.intents[0], { status: "accepted", providerDocumentId: "bound-doc" }); f.forward();
            await f.service.completeAutomatic(worker, "bound-doc", { branchId: B, source: "worker" });
        } else {
            f.manual(); const opened = await f.service.open(J, { branchId: B, userId: U, branchRole: "manager" }); f.forward();
            await f.service.verify(J, { branchId: B, userId: U, branchRole: "manager" }, BigInt(opened.claimEpoch));
        }
        assertWrites(f);
    });
});


describe("R4 independently committed stale-start repair", () => {
    it.each(["creation_pending", "creation_uncertain"])("commits day8 purged create repair in %s despite open410", async phase => {
        const f = runtimeFixture(); await f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan });
        Object.assign(f.state.jobs[0], { status: "requires_attention", leaseToken: null, completedAt: new Date(Date.now() - 8 * 86400000), payload: null });
        f.state.authorities[0].phase = phase; const before = structuredClone(f.state);
        await expect(f.repository.open(J, B, U)).rejects.toMatchObject({ code: "RECOVERY_PAYLOAD_EXPIRED", status: 410 });
        expect(f.state.intents[0]).toEqual({ ...before.intents[0], status: "uncertain", uncertainAt: f.state.intents[0].uncertainAt, uncertainReason: "stale_start_after_terminal_job" });
        expect(f.state.authorities).toEqual([{ ...before.authorities[0], phase: "creation_uncertain" }]);
        expect(Number.isFinite(f.state.intents[0].uncertainAt.getTime())).toBe(true);
        expect(f.state.jobs).toEqual(before.jobs);
    });
    it.each(["reserved", "creation_pending", "creation_uncertain"])("worker repairs exact create even when phase %s", async phase => {
        const f = runtimeFixture(); await f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan });
        f.state.authorities[0].phase = phase; f.events.length = 0;
        await f.repository.markAutomaticUncertain(worker);
        expect(f.state.intents[0]).toMatchObject({ status: "uncertain", attemptCount: 1, providerDocumentId: null });
        expect(f.state.authorities[0].phase).toBe("creation_uncertain");
        if (phase === "creation_uncertain") expect(f.events).not.toContain("authority.cas");
    });
});

describe("R4 held-state exits and atomic refusal", () => {
    const jobs = (f: ReturnType<typeof runtimeFixture>) => new SbEformsignDocumentJobRepository(f.prisma);
    async function stale(kind: "create" | "draft", purged = true) {
        const f = runtimeFixture();
        if (kind === "create") await f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan });
        else {
            f.manual(); const opened = await f.repository.open(J, B, U);
            await f.repository.beginDraft({ jobId: J, branchId: B, userId: U, claimEpoch: opened.claimEpoch }, "template_ABC", { companyId: "company-abc", creatorId: "service@example.test", workflow: workflowPlan });
        }
        Object.assign(f.state.jobs[0], { status: "requires_attention", leaseToken: null, completedAt: new Date(Date.now() - 8 * 86400000) });
        if (purged) f.state.jobs[0].payload = null;
        f.state.authorities[0].claimExpiresAt = new Date(0);
        return f;
    }
    it.each(["create", "draft"] as const)("day8 %s commits repair, keeps fence, then exact operator proof permits row2 rotation", async kind => {
        const f = await stale(kind), ref = kind === "create" ? I : f.state.authorities[0].draftIntentId;
        const before = structuredClone(f.state);
        await expect(f.repository.open(J, B, U)).rejects.toMatchObject({ code: "RECOVERY_PAYLOAD_EXPIRED" });
        const row = f.state.intents.find((r: { id: string }) => r.id === ref);
        expect(row).toMatchObject({ status: "uncertain", attemptCount: 1, providerDocumentId: null });
        expect(f.state.jobs).toEqual(before.jobs);
        expect(f.state.authorities[0]).toEqual({ ...before.authorities[0], phase: "creation_uncertain" });
        const repaired = structuredClone(f.state);
        await expect(jobs(f).enqueue({ ...enqueue, activeKey: "active" })).resolves.toMatchObject({ existing: true, job: { id: J } });
        expect(f.state).toEqual(repaired);
        await expect(jobs(f).enqueue(enqueue)).rejects.toThrow(); expect(f.state).toEqual(repaired);
        await new SbEformsignDispatchIntentRepository(f.prisma).reconcile({ intentId: ref, branchId: B, outcome: "not_delivered", actorUserId: U, reason: "Provider console confirms no effect", attemptCount: 1 });
        const reconciled = structuredClone(f.state);
        await expect(jobs(f).enqueue({ ...enqueue, requestKey: "request", activeKey: "active" })).resolves.toMatchObject({ existing: true });
        expect(f.state).toEqual(reconciled);
        await expect(jobs(f).enqueue({ ...enqueue, activeKey: "active" })).resolves.toMatchObject({ existing: false });
        expect(f.state.jobs[0]).toMatchObject({ status: "failed", activeKey: null, payload: null, progressStep: "superseded" });
        expect(f.state.authorities[0].generation).not.toBe(G); expect(f.state.jobs).toHaveLength(2);
        expect(f.state.intents).toEqual(reconciled.intents);
    });
    it.each([false, true])("expired retained payload=%s also commits independently", async retained => {
        const f = await stale("draft", !retained), before = structuredClone(f.state.jobs);
        await expect(f.repository.open(J, B, U)).rejects.toMatchObject({ code: "RECOVERY_PAYLOAD_EXPIRED" });
        expect(f.state.intents[1].status).toBe("uncertain"); expect(f.state.jobs).toEqual(before);
    });
    it.each(["create", "draft"] as const)("withinTTL %s repair still claims but never dispatches unknown effect", async kind => {
        const f = await stale(kind, false); f.state.jobs[0].completedAt = new Date();
        await expect(f.service.open(J, { branchId: B, userId: U, branchRole: "manager" })).rejects.toMatchObject({ reason: "unverified_creation" });
        expect(f.state.intents[kind === "create" ? 0 : 1].status).toBe("uncertain"); expect(f.draft.dispatchDraft).not.toHaveBeenCalled();
        expect(f.state.authorities[0].claimEpoch).toBeGreaterThan(0n);
    });
    it.each(["lease", "same-user", "other-user", "active-job", "human", "candidate", "bound", "accepted", "uncertain", "phase"])("repair skips %s", async defect => {
        const f = await stale("create", false), a = f.state.authorities[0]; f.state.jobs[0].completedAt = new Date();
        if (defect === "lease") f.state.jobs[0].leaseToken = worker.leaseToken;
        if (["same-user", "other-user"].includes(defect)) Object.assign(a, { claimUserId: defect === "same-user" ? U : I, claimExpiresAt: new Date(Date.now() + 60000) });
        if (defect === "active-job") f.state.jobs[0].status = "processing";
        if (defect === "human") a.humanIntentId = J;
        if (defect === "candidate") f.state.intents[0].providerDocumentId = "candidate";
        if (defect === "bound") a.providerDocumentId = "candidate";
        if (["accepted", "uncertain"].includes(defect)) f.state.intents[0].status = defect;
        if (defect === "phase") a.phase = "document_ready";
        const before = structuredClone(f.state.intents); f.events.length = 0;
        await f.repository.open(J, B, U).catch(() => undefined);
        expect(f.state.intents).toEqual(before); expect(f.events).not.toContain("intents.updateMany");
    });
    it.each(["foreign", "generation", "intent-cas", "attempt", "authority-cas", "second-ref"])("repair rolls back all changes for %s", async defect => {
        const f = await stale("draft"), a = f.state.authorities[0];
        if (defect === "foreign") f.state.intents[1].clientId = 3;
        if (defect === "generation") f.state.intents[1].generation = J;
        if (defect === "intent-cas") f.tx.eformsign_dispatch_intent.updateMany.mockResolvedValueOnce({ count: 0 });
        if (defect === "attempt") {
            const update = f.tx.eformsign_dispatch_intent.updateMany.getMockImplementation()!;
            f.tx.eformsign_dispatch_intent.updateMany.mockImplementationOnce(async (args: unknown) => { f.state.intents[1].attemptCount++; return update(args); });
        }
        if (defect === "authority-cas") f.flags.casZero = true;
        if (defect === "second-ref") {
            Object.assign(f.state.intents[0], { status: "started", attemptCount: 1 });
            const update = f.tx.eformsign_dispatch_intent.updateMany.getMockImplementation()!;
            f.tx.eformsign_dispatch_intent.updateMany.mockImplementationOnce(update).mockResolvedValueOnce({ count: 0 });
        }
        const before = structuredClone(f.state);
        await expect(f.repository.open(J, B, U)).rejects.toMatchObject({ code: ["foreign", "generation"].includes(defect) ? "REQUEST_CONFLICT" : "RECOVERY_STALE" });
        expect(f.state).toEqual(before); expect(f.state.authorities[0].claimEpoch).toBe(a.claimEpoch);
    });
    it("evaluates both linked starts and changes no other durable field on day8", async () => {
        const f = await stale("draft"); Object.assign(f.state.intents[0], { status: "started", attemptCount: 1 });
        await expect(f.repository.open(J, B, U)).rejects.toMatchObject({ status: 410 });
        expect(f.state.intents.map((row: { status: string }) => row.status)).toEqual(["uncertain", "uncertain"]);
    });
    it.each(["reserved", "creation_pending", "creation_uncertain"])("worker CAS loss in %s rolls back", async phase => {
        const f = runtimeFixture(); await f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan });
        f.state.authorities[0].phase = phase; f.tx.eformsign_dispatch_intent.updateMany.mockResolvedValueOnce({ count: 0 }); const before = structuredClone(f.state);
        await expect(f.repository.markAutomaticUncertain(worker)).rejects.toMatchObject({ code: "RECOVERY_STALE" }); expect(f.state).toEqual(before);
    });
    it.each(["uncertain", "accepted"])("worker skips settled %s ref", async status => {
        const f = runtimeFixture(); await f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan });
        f.state.intents[0].status = status; f.events.length = 0; await f.repository.markAutomaticUncertain(worker);
        expect(f.events).not.toContain("intents.updateMany"); expect(f.state.intents[0].status).toBe(status);
    });
    it.each(["insert", "job-cas", "authority-cas", "unrelated", "live-claim", "prepared-attempt"])("row2 rotation rolls back/refuses %s", async defect => {
        const f = await stale("create"); Object.assign(f.state.intents[0], { status: "reconciled_not_delivered", reconciledOutcome: "not_delivered", reconciledAt: new Date(), reconciledByUserId: U });
        if (defect === "insert") f.flags.insertZero = true;
        if (defect === "job-cas") f.flags.jobZero = true;
        if (defect === "authority-cas") f.flags.casZero = true;
        if (defect === "unrelated") f.state.intents.push({ ...f.state.intents[0], id: J, businessKey: "unrelated", status: "uncertain" });
        if (defect === "live-claim") f.state.authorities[0].claimExpiresAt = new Date(Date.now() + 60000);
        if (defect === "prepared-attempt") Object.assign(f.state.intents[0], { status: "prepared", attemptCount: 1, startedAt: new Date() });
        const before = structuredClone(f.state); await expect(jobs(f).enqueue(enqueue)).rejects.toThrow(); expect(f.state).toEqual(before);
    });
});


it("owned worker phase-CAS loss rolls back the exact intent repair", async () => {
    const f = runtimeFixture(); await f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan });
    f.flags.casZero = true; const before = structuredClone(f.state);
    await expect(f.repository.markAutomaticUncertain(worker)).rejects.toMatchObject({ code: "RECOVERY_STALE" }); expect(f.state).toEqual(before);
});
it.each(["lease", "active-key"])("pre-send exhausted row with residual %s follows structural no-effect proof", async defect => {
    const f = runtimeFixture(); f.state.jobs[0].attempts = 4; await f.repository.recoverBeforeCreation(worker, null, "PRE_SEND_RETRY_EXHAUSTED");
    if (defect === "lease") f.state.jobs[0].leaseToken = worker.leaseToken; else f.state.jobs[0].activeKey = "other-active";
    const before = structuredClone(f.state);
    const repo = new SbEformsignDocumentJobRepository(f.prisma);
    await expect(repo.enqueue({ ...enqueue, requestKey: "request" })).resolves.toMatchObject({ existing: true, job: { id: J } });
    expect(f.state).toEqual(before);
    if (defect === "lease") {
        await expect(repo.enqueue(enqueue)).rejects.toThrow(); expect(f.state).toEqual(before);
    } else {
        const result = await repo.enqueue(enqueue);
        expect(result.existing).toBe(false); expect(result.job.contractGeneration).not.toBe(G); expect(f.state.jobs).toHaveLength(2);
        expect(f.state.jobs[0]).toEqual({ ...before.jobs[0], status: "failed", progressStep: "superseded", activeKey: null, payload: null, leaseToken: null, heartbeatAt: null });
        expect(f.state.authorities[0]).toMatchObject({ generation: result.job.contractGeneration, creationJobId: result.job.id, phase: "reserved", priorDocumentId: "prior-doc" });
        expect(f.state.intents).toEqual(before.intents); expect(f.state.clients).toEqual(before.clients); expect(f.state.docs).toEqual(before.docs);
    }
});

it("PLAN5 zero-ref markAutomaticUncertain under a valid lease leaves every authority field unchanged and emits no CAS", async () => {
    const f = runtimeFixture(); f.state.jobs[0].status = "reconciling"; f.state.jobs[0].progressStep = "processing";
    const before = structuredClone(f.state); f.events.length = 0;
    await f.repository.markAutomaticUncertain(worker);
    expect(f.state.authorities[0]).toEqual(before.authorities[0]); expect(f.state.authorities[0].phase).toBe("reserved");
    expect(f.state).toEqual(before); expect(f.events).not.toContain("authority.cas");
});

describe("worker idle contract gate timeout", () => {
    async function started() {
        const fixture = runtimeFixture();
        const { intent } = await fixture.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan });
        fixture.state.jobs[0].progressStep = "client-started";
        return { ...fixture, intent, jobs: new SbEformsignDocumentJobRepository(fixture.prisma) };
    }

    const actor = { jobId: J, branchId: B, userId: U, now: new Date() };

    it.each(["retry", "form"] as const)("persists the proof and creates a fresh generation through %s", async action => {
        const f = await started();
        const original = structuredClone(f.state.jobs[0].payload);
        await f.repository.releaseIdleCreation(worker, f.intent);
        expect(f.state.intents[0]).toMatchObject({ status: "prepared", startedAt: null,
            attemptCount: 1, reconciliationReason: "contract_gate_idle_before_click" });
        expect(f.state.authorities[0]).toMatchObject({ phase: "creation_uncertain", creationIntentId: f.intent.id });
        expect(f.state.jobs[0]).toMatchObject({ status: "failed", leaseToken: null, payload: original });
        expect(f.state.failureEvents).toEqual([expect.objectContaining({ jobId: J, status: "failed" })]);
        if (action === "retry") {
            await expect(f.jobs.retry(actor)).resolves.toMatchObject({ kind: "retried", status: "queued" });
        } else {
            const jobs = new EformsignDocumentJobService(f.jobs, {} as never, { findById: jest.fn().mockResolvedValue({ id: 2 }) } as never);
            await expect(jobs.enqueueCreateDocument({ branchId: B, clientId: 2,
                requestKey: "request", contractData: data as ContractDataDto })).resolves.toMatchObject({ existing: true, job: { id: J, status: "failed" } });
            const edited = { ...data, customerName: "Edited contract" } as ContractDataDto;
            await expect(jobs.enqueueCreateDocument({ branchId: B, clientId: 2,
                requestKey: "fresh", contractData: edited })).resolves.toMatchObject({
                existing: false, job: { status: "queued", payload: { clientId: 2, contractData: edited } },
            });
        }
        expect(f.state.jobs).toHaveLength(2);
        expect(f.state.jobs[0]).toMatchObject({ progressStep: "superseded" });
        expect(f.state.jobs[1].contractGeneration).not.toBe(worker.contractGeneration);
    });

    it.each(["worker", "legacy"] as const)("a generic pre-send release after a %s restart cannot restore the idle proof", async path => {
        const f = await started();
        await f.repository.releaseIdleCreation(worker, f.intent);
        expect(provenNoEffect(f.state.intents[0], true)).toBe(true);
        await expect(f.jobs.retry(actor)).resolves.toMatchObject({ kind: "retried", status: "queued" });
        const next = f.state.jobs[1];
        const nextWorker = { ...worker, jobId: next.id, contractGeneration: next.contractGeneration };
        Object.assign(next, { status: "processing", leaseToken: nextWorker.leaseToken });

        if (path === "legacy") {
            next.attempts = 4;
            await expect(f.repository.recoverBeforeCreation(nextWorker, null, "PRE_SEND_RETRY_EXHAUSTED")).resolves.toBe("failed");
            await expect(f.jobs.cancel({ ...actor, jobId: next.id })).resolves.toEqual({ kind: "cancelled" });
        }
        const restarted = path === "legacy" ? await f.repository.claimLegacyCreation(intentInput)
            : await f.repository.claimCreation(intentInput, nextWorker, { contractData: data, workflow: workflowPlan });
        expect(restarted).toMatchObject({ disposition: "claimed", intent: { id: f.intent.id, status: "started", attemptCount: 2 } });

        const intents = new SbEformsignDispatchIntentRepository(f.prisma);
        await expect(intents.releaseBeforeSend(restarted.intent.id, B, restarted.intent.attemptCount, "timeout")).resolves.toMatchObject({
            status: "prepared", attemptCount: 2, startedAt: null, uncertainReason: "pre_send:timeout",
        });
        expect(provenNoEffect(f.state.intents[0], true)).toBe(false);
        expect(restarted.intent.reconciliationReason).toBeNull();
    });

    it("refuses generic pre_send without the exclusive proof through both retry and form", async () => {
        const f = await started();
        Object.assign(f.state.jobs[0], { status: "failed", leaseToken: null, activeKey: null, completedAt: new Date() });
        Object.assign(f.state.authorities[0], { phase: "creation_uncertain" });
        Object.assign(f.state.intents[0], { status: "prepared", startedAt: null, reconciliationReason: "pre_send: timeout" });
        const before = structuredClone(f.state);
        await expect(f.jobs.retry(actor)).resolves.toEqual({ kind: "not_retryable" });
        await expect(f.jobs.enqueue({ ...enqueue, requestKey: "fresh" })).rejects.toThrow();
        expect(f.state).toEqual(before);
    });

    it.each(["creating", "stale heartbeat", "stale lease", "wrong attempt", "receipt", "job CAS failure"])(
        "leaves the evidence unchanged when a release encounters %s", async scenario => {
            const f = await started();
            if (scenario === "creating") f.state.jobs[0].progressDetail = "creating";
            if (scenario === "stale heartbeat") f.state.jobs[0].heartbeatAt = new Date(Date.now() - 300_001);
            if (scenario === "stale lease") f.state.jobs[0].leaseToken = J;
            if (scenario === "wrong attempt") f.state.intents[0].attemptCount++;
            if (scenario === "receipt") f.state.intents[0].providerReceipt = { observed: true };
            if (scenario === "job CAS failure") f.flags.jobZero = true;
            const before = structuredClone(f.state);
            await expect(f.repository.releaseIdleCreation(worker, f.intent)).rejects.toBeInstanceOf(ContractRecoveryError);
            expect(f.state).toEqual(before);
        },
    );
});
