import { createHash, randomUUID } from "node:crypto";
import { ConflictException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { EMBEDDED_CONTRACT_CREATE_EXPOSED } from "domain/repositories/eformsign-contract-recovery.repository.interface";
import { SbEformsignDocumentJobRepository } from "../repositories/sb.eformsign-document-job.repository";
import { normalizeVerifiedAuthority, retireProvenNoEffect } from "./eformsign-contract-authority-release";
import { SbEformsignDispatchIntentRepository } from "../repositories/sb.eformsign-dispatch-intent.repository";
import { freshManualFixture, runtimeFixture, B, J, G, I, U, F, data, worker, intentInput, principal, workflowPlan } from "../../../test/utils/eformsign-contract-recovery.fixture";
const next = { branchId: B, clientId: 2, jobType: "create_document" as const, source: "staff" as const,
    requestKey: "next", activeKey: "next-active", payload: { clientId: 2, contractData: data }, payloadFingerprint: F };
async function historical(status = "064") {
    const f = runtimeFixture(); await f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan });
    Object.assign(f.state.intents[0], { status: "accepted", providerDocumentId: "bound-doc" }); f.forward();
    await f.service.completeAutomatic(worker, "bound-doc", { branchId: B, source: "worker" });
    Object.assign(f.state.authorities[0], { phase: "verified", claimUserId: U, claimExpiresAt: new Date(Date.now() + 60000) });
    Object.assign(f.state.intents[0], { status: "uncertain", reconciledAt: null, reconciledByUserId: null, reconciledOutcome: null });
    f.state.docs.find((row: { documentId: string }) => row.documentId === "bound-doc").statusType = status;
    return f;
}
// The first replay/active reads see no collision. A same-branch, same-fingerprint
// row appears only at INSERT, so the ordinary fallback would return existing:true.
function collideAtInsert(f: ReturnType<typeof runtimeFixture>) {
    const query = f.tx.$queryRaw.getMockImplementation()!;
    f.tx.$queryRaw.mockImplementation(async (sql: Prisma.Sql) => {
        if (/INSERT INTO "eformsign_document_job"/.test(sql.text)) {
            expect(f.state.jobs.some((row: { requestKey: string }) => row.requestKey === next.requestKey)).toBe(false);
            f.state.jobs.push({ ...structuredClone(f.state.jobs[0]), id: I, branchId: next.branchId, clientId: next.clientId,
                requestKey: next.requestKey, activeKey: next.activeKey, payloadFingerprint: next.payloadFingerprint, contractGeneration: null });
            f.flags.insertZero = true;
        }
        return query(sql);
    });
}
async function collisionFixture(site: "normalization" | "retirement") {
    const f = site === "normalization" ? await historical() : runtimeFixture();
    if (site === "retirement") {
        await f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan }); f.manual();
    }
    return f;
}
describe("post-mutation INSERT same-branch collision rollback", () => {
    it.each(["normalization", "retirement"] as const)("rolls back %s even when same-branch same-fingerprint fallback would succeed", async site => {
        const f = await collisionFixture(site), before = structuredClone(f.state);
        collideAtInsert(f); f.events.length = 0;
        const error = await new SbEformsignDocumentJobRepository(f.prisma).enqueue(next).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(ConflictException);
        expect((error as ConflictException).getResponse()).toEqual({ code: "REQUEST_CONFLICT" });
        expect(f.events).toContain("authority.cas");
        expect(f.events).toContain(site === "normalization" ? "intents.updateMany" : "jobs.updateMany");
        expect(f.tx.$queryRaw.mock.calls.some(([sql]: [Prisma.Sql]) => /INSERT INTO "eformsign_document_job"/.test(sql.text))).toBe(true);
        expect(f.state).toEqual(before); // Includes all authority/job/key/intent/pointer/mirror/payload fields.
        expect(f.state.jobs.every((row: { branchId: string }) => row.branchId === B)).toBe(true);
    });
    it.each(["normalization", "retirement"] as const)("positive control: the %s collision qualifies for ordinary fallback without mutation", async site => {
        const f = await collisionFixture(site);
        const closed = site === "normalization"
            ? await normalizeVerifiedAuthority(f.tx, f.state.authorities[0])
            : await retireProvenNoEffect(f.tx, f.state.authorities[0], f.state.clients[0].eDocId);
        expect(closed).toBe(true);
        const authority = structuredClone(f.state.authorities), intents = structuredClone(f.state.intents);
        collideAtInsert(f);
        await expect(new SbEformsignDocumentJobRepository(f.prisma).enqueue(next)).resolves.toMatchObject({ existing: true,
            job: { id: I, branchId: B, requestKey: next.requestKey, payloadFingerprint: F } });
        expect(f.state.authorities).toEqual(authority); expect(f.state.intents).toEqual(intents);
        expect(f.state.jobs).toHaveLength(2);
    });
});
describe("historical atomic completion normalization at hold enforcement", () => {
    it.each(["064", "061", "080"])("enqueue settles exact old create before unresolved check despite mutable mirror %s", async status => {
        const f = await historical(status), repo = new SbEformsignDocumentJobRepository(f.prisma), before = structuredClone(f.state);
        await expect(repo.enqueue({ ...next, requestKey: "request" })).resolves.toMatchObject({ existing: true });
        expect(f.state).toEqual(before);
        await expect(repo.enqueue(next)).resolves.toMatchObject({ existing: false });
        expect(f.state.authorities[0].generation).not.toBe(G);
        expect(f.state.intents[0]).toMatchObject({ status: "reconciled_delivered", attemptCount: 1, providerDocumentId: "bound-doc", reconciledByUserId: U,
            reconciliationReason: "Historical atomic verified completion confirmed same-document provider delivery" });
        expect(f.state.clients[0].eDocId).toBe("bound-doc");
    });
    it.each(["provider", "legacy"])("normalizes at %s admission without UI open", async site => {
        const f = await historical();
        const input = { ...intentInput, businessKey: "next-intent", providerDocumentId: "bound-doc", action: "finalize" as const, generation: "new-finalize" };
        await (site === "provider" ? f.repository.claimProvider(input) : f.repository.claimLegacyCreation(input));
        expect(f.state.authorities[0].phase).toBe("closed"); expect(f.state.intents[0].status).toBe("reconciled_delivered");
    });
    it.each(["actor", "generation", "fingerprint", "job-doc", "pointer", "lease", "active-key", "draft", "write-step", "purge", "void", "foreign", "template", "service", "intent-cas", "authority-cas", "insert", "unrelated", "unrelated-active"])("refuses/rolls back historical normalization on %s", async defect => {
        const f = await historical(), a = f.state.authorities[0], job = f.state.jobs[0], doc = f.state.docs.find((row: { documentId: string }) => row.documentId === "bound-doc");
        if (defect === "actor") a.claimUserId = null;
        if (defect === "generation") job.contractGeneration = I;
        if (defect === "fingerprint") job.payloadFingerprint = "b".repeat(64);
        if (defect === "job-doc") job.documentId = "wrong";
        if (defect === "pointer") f.state.clients[0].eDocId = "wrong";
        if (defect === "lease") job.leaseToken = J;
        if (defect === "active-key") job.activeKey = "held";
        if (defect === "draft") doc.statusType = "001";
        if (defect === "write-step") doc.stepType = "00";
        if (defect === "purge") doc.permanentPurgeRequestedAt = new Date();
        if (defect === "void") doc.voidedAt = new Date();
        if (defect === "foreign") doc.clientId = 3;
        if (defect === "template") f.state.intents[0].templateId = "wrong";
        if (defect === "service") doc.documentKind = "service_record";
        if (defect === "intent-cas") f.tx.eformsign_dispatch_intent.updateMany.mockResolvedValueOnce({ count: 0 });
        if (defect === "authority-cas") f.flags.casZero = true;
        if (defect === "insert") f.flags.insertZero = true;
        if (defect === "unrelated") f.state.intents.push({ ...f.state.intents[0], id: J, businessKey: "unrelated" });
        if (defect === "unrelated-active") f.state.jobs.push({ ...job, id: I, activeKey: next.activeKey, requestKey: "unrelated" });
        const before = structuredClone(f.state);
        await expect(new SbEformsignDocumentJobRepository(f.prisma).enqueue(next)).rejects.toThrow(); expect(f.state).toEqual(before);
    });
    it("does not treat a reviewer-step temp save (001/06) as an unsent draft", async () => {
        const f = await historical(), doc = f.state.docs.find((row: { documentId: string }) => row.documentId === "bound-doc");
        doc.statusType = "001";
        doc.stepType = "06";
        await expect(new SbEformsignDocumentJobRepository(f.prisma).enqueue(next)).resolves.toBeDefined();
    });

    it("retains a positively disproved predecessor beside a genuine human/draft effect", async () => {
        const f = runtimeFixture(); f.manual(); const opened = await f.service.open(J, { branchId: B, userId: U, branchRole: "manager" }); f.forward();
        await f.service.verify(J, { branchId: B, userId: U, branchRole: "manager" }, BigInt(opened.claimEpoch));
        f.state.authorities[0].phase = "verified"; const old = structuredClone(f.state.intents[0]);
        await new SbEformsignDocumentJobRepository(f.prisma).enqueue(next);
        expect(f.state.intents[0]).toEqual(old);
    });
    it.each([0, 1])("prepared attempt %s is no-effect only with durable before-open release", async attempts => {
        const f = runtimeFixture(); f.manual(); const a = f.state.authorities[0]; a.phase = "creation_pending"; a.creationIntentId = null;
        const key = createHash("sha256").update(`contract-draft:${G}`).digest("hex");
        Object.assign(f.state.intents[0], { action: "create_draft", generation: G, fingerprint: F, localDocumentId: null, assignmentId: null,
            templateId: "template_ABC", businessKey: key, status: "prepared", attemptCount: attempts, startedAt: null,
            reconciliationReason: attempts ? "draft_released_before_open" : null }); a.draftIntentId = I;
        await expect(new SbEformsignDocumentJobRepository(f.prisma).enqueue(next)).resolves.toMatchObject({ existing: false });
    });
});

describe("PLAN5 bounded no-effect exits", () => {
    async function held(path: "released" | "zero" | "legacy-zero") {
        const f = runtimeFixture();
        if (path === "released") {
            await f.repository.claimCreation(intentInput, worker, { contractData: data, workflow: workflowPlan }); f.manual();
            const opened = await f.repository.open(J, B, U), claim = { jobId: J, branchId: B, userId: U, claimEpoch: opened.claimEpoch };
            const draft = await f.repository.beginDraft(claim, "template_ABC", { companyId: "company-abc", creatorId: "service@example.test", workflow: workflowPlan });
            await f.repository.releaseDraftBeforeOpen(claim, draft.id);
            expect(f.state.authorities[0]).toMatchObject({ phase: "reserved", draftIntentId: null, creationIntentId: I });
        } else {
            // Worker heartbeat/reconcile before claimCreation: no STARTED intent was ever linked.
            f.state.jobs[0].progressStep = "processing"; f.state.jobs[0].status = "reconciling";
            await f.repository.markAutomaticUncertain(worker);
            if (path === "legacy-zero") f.state.authorities[0].phase = "creation_uncertain";
            Object.assign(f.state.jobs[0], { status: "requires_attention", leaseToken: null, completedAt: new Date(), lastErrorCode: "RECOVERY_PENDING" });
        }
        if (f.state.authorities[0].claimUserId) f.state.authorities[0].claimExpiresAt = new Date(0);
        return f;
    }
    const ages = ["fresh", "day8-retained", "day8-purged"] as const;
    const paths = ["released", "zero", "legacy-zero"] as const;
    async function afterAcceptedHistory(path: "released" | "zero") {
        const f = runtimeFixture(), repo = new SbEformsignDocumentJobRepository(f.prisma);
        let prior = "prior-doc", currentWorker = worker, input = intentInput;
        for (const documentId of ["older-doc", "bound-doc"]) {
            const claimed = await f.repository.claimCreation(input, currentWorker, { contractData: data, workflow: workflowPlan });
            await new SbEformsignDispatchIntentRepository(f.prisma).markAccepted(claimed.intent.id, B, claimed.intent.attemptCount, documentId);
            f.remote.id = documentId; f.remote.created_date += 1000; f.remote.updated_date = f.remote.created_date; f.forward();
            await f.service.completeAutomatic(currentWorker, documentId, { branchId: B, source: "worker" });
            expect(f.state.authorities[0].phase).toBe("closed");
            expect(f.state.intents.find((row: { id: string }) => row.id === claimed.intent.id)).toMatchObject({ status: "accepted", providerDocumentId: documentId });
            expect(f.state.jobs.at(-1)).toMatchObject({ status: "completed", documentId });
            expect(f.state.clients[0].eDocId).toBe(documentId);
            // The in-memory fixture assigns every INSERT the same job/document ids.
            // Distinguish them here; all claims, receipts and completions use real repositories.
            const doc = f.state.docs.find((row: { documentId: string }) => row.documentId === documentId);
            doc.id = documentId === "older-doc" ? 22 : 23;
            const current = await repo.enqueue({ ...next, requestKey: `after-${documentId}`, activeKey: `after-${documentId}` });
            const job = f.state.jobs.at(-1), authority = f.state.authorities[0];
            job.id = randomUUID(); authority.creationJobId = job.id;
            Object.assign(job, { status: "reconciling", leaseToken: worker.leaseToken, progressStep: "processing" });
            currentWorker = { ...worker, jobId: job.id, contractGeneration: current.job.contractGeneration! };
            prior = documentId;
            input = { ...intentInput, generation: prior, localDocumentId: doc.id,
                fingerprint: createHash("sha256").update(JSON.stringify({ contractData: data, generation: prior })).digest("hex"),
                businessKey: createHash("sha256").update([B, 2, doc.id, 9, "-", "create", prior].join("|")).digest("hex") };
        }
        const job = f.state.jobs.at(-1), a = f.state.authorities[0];
        if (path === "released") {
            const claimed = await f.repository.claimCreation(input, currentWorker, { contractData: data, workflow: workflowPlan });
            await f.repository.markAutomaticUncertain(currentWorker);
            Object.assign(job, { status: "failed", leaseToken: null, completedAt: new Date() });
            await new SbEformsignDispatchIntentRepository(f.prisma).reconcile({ intentId: claimed.intent.id, branchId: B, outcome: "not_delivered", actorUserId: U, reason: "Provider console confirms no delivery", attemptCount: 1 });
            const opened = await f.repository.open(job.id, B, U), claim = { jobId: job.id, branchId: B, userId: U, claimEpoch: opened.claimEpoch };
            const draft = await f.repository.beginDraft(claim, "template_ABC", { companyId: "company-abc", creatorId: "service@example.test", workflow: workflowPlan });
            await f.repository.releaseDraftBeforeOpen(claim, draft.id); a.claimExpiresAt = new Date(0);
        } else {
            await f.repository.markAutomaticUncertain(currentWorker);
            Object.assign(job, { status: "requires_attention", leaseToken: null, completedAt: new Date(), lastErrorCode: "RECOVERY_PENDING" });
        }
        return { f, job, repo };
    }
    it.each(["released", "zero"].flatMap(path => ["retained", "purged"].map(payload => ({ path: path as "released" | "zero", payload }))))("$path retires beside multiple completed accepted histories with $payload payloads", async ({ path, payload }) => {
        const { f, job, repo } = await afterAcceptedHistory(path);
        if (payload === "purged") for (const row of f.state.jobs) row.payload = null;
        const before = structuredClone(f.state);
        expect(f.state.intents.filter((row: { status: string }) => row.status === "accepted").map((row: { providerDocumentId: string }) => row.providerDocumentId)).toEqual(["older-doc", "bound-doc"]);
        await expect(repo.enqueue({ ...next, requestKey: job.requestKey })).resolves.toMatchObject({ existing: true, job: { id: job.id } });
        expect(f.state).toEqual(before);
        const result = await repo.enqueue(next);
        expect(result.existing).toBe(false); expect(result.job.contractGeneration).not.toBe(before.authorities[0].generation);
        expect(f.state.jobs).toHaveLength(4);
        expect(job).toEqual({ ...before.jobs[2], status: "failed", progressStep: "superseded", activeKey: null, payload: null, leaseToken: null, heartbeatAt: null });
        expect(f.state.jobs.slice(0, 2)).toEqual(before.jobs.slice(0, 2)); expect(f.state.intents).toEqual(before.intents);
        expect(f.state.clients).toEqual(before.clients); expect(f.state.docs).toEqual(before.docs);
        expect(f.state.authorities[0]).toMatchObject({ generation: result.job.contractGeneration, creationJobId: result.job.id, priorDocumentId: "bound-doc", phase: "reserved" });
        const after = structuredClone(f.state);
        await expect(repo.enqueue(next)).resolves.toMatchObject({ existing: true, job: { id: result.job.id } }); expect(f.state).toEqual(after);
    });
    const historyDefects = ["no-prior", "null-provider", "empty-provider", "blank-provider", "started-prior", "uncertain-prior", "current-linked", "current-unlinked", "later-create-started", "later-create-uncertain", "later-draft-started", "later-draft-uncertain", "later-null-accepted", "later-empty-accepted", "later-blank-accepted"] as const;
    it.each(["released", "zero"].flatMap(path => historyDefects.map(defect => ({ path: path as "released" | "zero", defect }))))("$path historical acceptance never exempts $defect", async ({ path, defect }) => {
        const { f, job, repo } = await afterAcceptedHistory(path), a = f.state.authorities[0];
        if (defect === "no-prior") a.priorDocumentId = null; // Latest pointer must still match, including a missing prior.
        if (["null-provider", "empty-provider", "blank-provider"].includes(defect)) f.state.intents[0].providerDocumentId = defect === "null-provider" ? null : defect === "empty-provider" ? "" : " \t\n ";
        if (defect === "started-prior" || defect === "uncertain-prior") f.state.intents[0].status = defect === "started-prior" ? "started" : "uncertain";
        if (defect === "current-linked") {
            if (path === "zero") a.creationIntentId = f.state.intents[1].id;
            else Object.assign(f.state.intents.find((row: { id: string }) => row.id === a.creationIntentId), { status: "accepted", providerDocumentId: "bound-doc" });
        }
        if (defect === "current-unlinked") {
            const draft = { ...f.state.intents.at(-1), id: J, action: "create_draft", generation: a.generation, fingerprint: a.fingerprint,
                localDocumentId: null, assignmentId: null, templateId: "template_ABC", status: "accepted", providerDocumentId: "bound-doc",
                businessKey: createHash("sha256").update(`contract-draft:${a.generation}`).digest("hex") };
            if (path === "released") Object.assign(f.state.intents.at(-1), draft); else f.state.intents.push(draft);
        }
        if (defect.startsWith("later-")) f.state.intents.push({ ...f.state.intents[0], id: J, businessKey: "later-unknown",
            action: defect.includes("create-") ? "create" : "create_draft", status: defect.includes("accepted") ? "accepted" : defect.endsWith("started") ? "started" : "uncertain",
            providerDocumentId: defect === "later-null-accepted" ? null : defect === "later-empty-accepted" ? "" : defect === "later-blank-accepted" ? " \t\n " : "bound-doc" });
        // Use a different active key so refusal cannot be an unchanged active-job replay.
        const before = structuredClone(f.state); f.events.length = 0;
        await expect(repo.enqueue({ ...next, activeKey: `${job.activeKey}-next` })).rejects.toThrow();
        expect(f.state).toEqual(before); expect(f.events).not.toContain("authority.cas"); expect(f.events).not.toContain("jobs.updateMany");
    });
    it.each(["reserved", "creation_pending", "creation_uncertain"])("linked prepared-zero create in %s preserves the approved phase boundary", async phase => {
        const f = runtimeFixture(); f.manual(); f.state.authorities[0].phase = phase;
        Object.assign(f.state.intents[0], { status: "prepared", attemptCount: 0 });
        const before = structuredClone(f.state), repo = new SbEformsignDocumentJobRepository(f.prisma);
        if (phase === "reserved") { await expect(repo.enqueue(next)).rejects.toThrow(); expect(f.state).toEqual(before); }
        else { await expect(repo.enqueue(next)).resolves.toMatchObject({ existing: false }); expect(f.state.intents).toEqual(before.intents); }
    });
    it.each(["other-error", "residual-key"].flatMap(audit => ["create", "create_draft"].map(action => ({ audit, action }))))("zero-ref $audit still refuses unresolved $action", async ({ audit, action }) => {
        const f = await held("zero");
        if (audit === "other-error") f.state.jobs[0].lastErrorCode = "OTHER"; else f.state.jobs[0].activeKey = "residual";
        f.state.intents.push({ ...f.state.intents[0], id: J, businessKey: "unresolved", action, status: "uncertain", attemptCount: 1 });
        const before = structuredClone(f.state);
        await expect(new SbEformsignDocumentJobRepository(f.prisma).enqueue(next)).rejects.toThrow(); expect(f.state).toEqual(before);
    });
    it.each(paths.flatMap(path => ages.map(age => ({ path, age }))))("$path $age replay is immutable; new key retires once without changing audit or pointer", async ({ path, age }) => {
        const f = await held(path);
        if (age !== "fresh") f.state.jobs[0].completedAt = new Date(Date.now() - 8 * 86400000);
        if (age === "day8-purged") f.state.jobs[0].payload = null;
        const before = structuredClone(f.state), repo = new SbEformsignDocumentJobRepository(f.prisma);
        await expect(repo.enqueue({ ...next, requestKey: "request" })).resolves.toMatchObject({ existing: true, job: { id: J, contractGeneration: G } });
        expect(f.state).toEqual(before);
        const result = await repo.enqueue({ ...next, activeKey: "active" });
        expect(result).toMatchObject({ existing: false }); expect(result.job.contractGeneration).not.toBe(G);
        expect(f.state.jobs).toHaveLength(2); expect(f.state.jobs[0]).toEqual({ ...before.jobs[0], status: "failed", progressStep: "superseded", activeKey: null, payload: null, leaseToken: null, heartbeatAt: null });
        expect(f.state.intents).toEqual(before.intents); expect(f.state.clients).toEqual(before.clients); expect(f.state.docs).toEqual(before.docs);
        expect(f.state.authorities[0]).toMatchObject({ phase: "reserved", generation: result.job.contractGeneration, creationJobId: result.job.id, priorDocumentId: "prior-doc" });
        const after = structuredClone(f.state);
        await expect(repo.enqueue({ ...next, activeKey: "active" })).resolves.toMatchObject({ existing: true, job: { id: result.job.id } });
        expect(f.state).toEqual(after);
        if (path === "released") {
            const lock = f.sql.filter(query => /FROM eformsign_dispatch_intent.*ORDER BY id FOR UPDATE/.test(query.text)).at(-1)!;
            expect(lock.values).toEqual([...before.intents.map((row: { id: string }) => row.id)].sort());
        }
    });
    const defects = ["same-claim", "other-claim", "lease", "processing", "queued", "document", "human-ref", "hidden-human", "pointer", "job-generation", "job-fingerprint", "job-client", "job-source", "job-type", "job-request", "superseded", "authority-cas", "job-cas"] as const;
    it.each(paths.flatMap(path => defects.map(defect => ({ path, defect }))))("$path refuses $defect with no state changes", async ({ path, defect }) => {
        const f = await held(path), a = f.state.authorities[0], job = f.state.jobs[0];
        if (defect === "same-claim" || defect === "other-claim") Object.assign(a, { claimUserId: defect === "same-claim" ? U : J, claimExpiresAt: new Date(Date.now() + 60000) });
        if (defect === "lease") job.leaseToken = J;
        if (defect === "processing" || defect === "queued") job.status = defect;
        if (defect === "document") job.documentId = "candidate";
        if (defect === "human-ref") a.humanIntentId = I;
        if (defect === "hidden-human") f.state.intents.push({ ...f.state.intents[0], id: J, action: "manual_process", generation: G, fingerprint: F, businessKey: createHash("sha256").update(`contract-human:${G}`).digest("hex") });
        if (defect === "pointer") f.state.clients[0].eDocId = "foreign";
        if (defect === "job-generation") job.contractGeneration = I;
        if (defect === "job-fingerprint") job.payloadFingerprint = "b".repeat(64);
        if (defect === "job-client") job.clientId = 3;
        if (defect === "job-source") job.source = "service_record";
        if (defect === "job-type") job.jobType = "finalize_document";
        if (defect === "job-request") job.requestKey = "service-record-foreign";
        if (defect === "superseded") job.progressStep = "superseded";
        if (defect === "authority-cas") f.flags.casZero = true;
        if (defect === "job-cas") f.flags.jobZero = true;
        const before = structuredClone(f.state);
        const retired = await f.prisma.$transaction((tx: Prisma.TransactionClient) => retireProvenNoEffect(tx, a, f.state.clients[0].eDocId)).catch(() => false);
        expect(retired).toBe(false); expect(f.state).toEqual(before);
    });
    it.each(["reason", "startedAt", "started", "uncertain", "accepted", "provider", "branch", "client", "generation", "fingerprint", "local", "assignment", "template", "action"])("unlinked draft refuses %s even when its create was not delivered", async defect => {
        const f = await held("released"), draft = f.state.intents[1];
        if (defect === "reason") { draft.reconciliationReason = null; draft.attemptCount = 0; }
        if (defect === "startedAt") draft.startedAt = new Date();
        if (["started", "uncertain", "accepted"].includes(defect)) draft.status = defect;
        if (defect === "accepted") draft.providerDocumentId = "candidate";
        if (defect === "provider") draft.providerDocumentId = "candidate";
        if (defect === "branch") draft.branchId = J;
        if (defect === "client") draft.clientId = 3;
        if (defect === "generation") draft.generation = J;
        if (defect === "fingerprint") draft.fingerprint = "b".repeat(64);
        if (defect === "local") draft.localDocumentId = 11;
        if (defect === "assignment") draft.assignmentId = 9;
        if (defect === "template") draft.templateId = "wrong-template";
        if (defect === "action") draft.action = "manual_process";
        const before = structuredClone(f.state);
        await expect(new SbEformsignDocumentJobRepository(f.prisma).enqueue(next)).rejects.toThrow(); expect(f.state).toEqual(before);
    });
    it.each(paths.flatMap(path => ["create", "create_draft"].flatMap(action => ["started", "uncertain", "accepted"].map(status => ({ path, action, status })))))("$path classifies unrelated $action $status before retirement", async ({ path, action, status }) => {
        const f = await held(path);
        f.state.intents.push({ ...f.state.intents[0], id: J, businessKey: "unrelated", action, status, attemptCount: 1, providerDocumentId: status === "accepted" ? "candidate" : null });
        const before = structuredClone(f.state); f.events.length = 0;
        const retired = await retireProvenNoEffect(f.tx, f.state.authorities[0], "prior-doc");
        if (status === "accepted") {
            // Fixture-only unrelated receipt; completed multi-generation histories are covered above.
            expect(retired).toBe(true); expect(f.state.intents).toEqual(before.intents);
            expect(f.state.clients).toEqual(before.clients); expect(f.state.docs).toEqual(before.docs);
            expect(f.state.jobs[0]).toMatchObject({ progressStep: "superseded", activeKey: null, payload: null });
            expect(f.events.filter(event => event === "jobs.updateMany")).toHaveLength(1);
        } else { expect(retired).toBe(false); expect(f.state).toEqual(before); expect(f.events).toEqual([]); }
    });
    it("after the unrelated unknown create is legitimately reconciled no-effect, zero refs can retire", async () => {
        const f = await held("legacy-zero");
        Object.assign(f.state.intents[0], { status: "uncertain", attemptCount: 1 });
        const before = structuredClone(f.state);
        expect(await retireProvenNoEffect(f.tx, f.state.authorities[0], "prior-doc")).toBe(false); expect(f.state).toEqual(before);
        const { SbEformsignDispatchIntentRepository } = await import("../repositories/sb.eformsign-dispatch-intent.repository");
        await new SbEformsignDispatchIntentRepository(f.prisma).reconcile({ intentId: I, branchId: B, outcome: "not_delivered", actorUserId: U, reason: "Provider console confirms absence", attemptCount: 1 });
        await expect(new SbEformsignDocumentJobRepository(f.prisma).enqueue(next)).resolves.toMatchObject({ existing: false });
        expect(f.state.intents[0]).toMatchObject({ status: "reconciled_not_delivered", reconciledByUserId: U, attemptCount: 1 });
    });
    it("holds retirement when an older unlinked draft was exposed and marked not delivered", async () => {
        const f = await held("legacy-zero");
        Object.assign(f.state.intents[0], { action: "create_draft", status: "reconciled_not_delivered",
            attemptCount: 1, uncertainReason: EMBEDDED_CONTRACT_CREATE_EXPOSED, reconciledOutcome: "not_delivered",
            reconciledAt: new Date(), reconciledByUserId: U });
        const before = structuredClone(f.state);
        await expect(retireProvenNoEffect(f.tx, f.state.authorities[0], "prior-doc")).resolves.toBe(false);
        expect(f.state).toEqual(before);
    });
    it("re-reads the discovered draft under its union lock and refuses a concurrent reconcile", async () => {
        const f = await held("released"), query = f.tx.$queryRaw.getMockImplementation()!;
        f.tx.$queryRaw.mockImplementation(async (sql: Prisma.Sql) => {
            if (/FROM eformsign_dispatch_intent.*ORDER BY id FOR UPDATE/.test(sql.text)) Object.assign(f.state.intents[1], { status: "reconciled_delivered", providerDocumentId: "late-document" });
            return query(sql);
        });
        expect(await retireProvenNoEffect(f.tx, f.state.authorities[0], "prior-doc")).toBe(false);
        expect(f.events).not.toContain("authority.rotate"); expect(f.state.jobs[0].progressStep).not.toBe("superseded");
    });
});


describe("retirement marker and close patch", () => {
    afterEach(() => jest.useRealTimers());

    it("rejects direct enqueue after pre-fix non-delivery of an exposed draft and lease expiry", async () => {
        jest.useFakeTimers();
        const f = freshManualFixture();
        await f.service.open(J, principal, true);
        const authority = f.state.authorities[0];
        const draft = f.state.intents.find((row: { id: string }) => row.id === authority.draftIntentId);
        expect(draft.uncertainReason).toBe(EMBEDDED_CONTRACT_CREATE_EXPOSED);
        Object.assign(draft, { status: "reconciled_not_delivered", reconciledOutcome: "not_delivered",
            reconciledAt: new Date(), reconciledByUserId: U, reconciliationReason: "Provider console showed no document" });
        jest.setSystemTime(authority.claimExpiresAt.getTime() + 1);

        const before = structuredClone(f.state);
        f.events.length = 0;
        await expect(new SbEformsignDocumentJobRepository(f.prisma).enqueue(next)).rejects.toBeInstanceOf(ConflictException);
        expect(f.state).toEqual(before);
        expect(f.events).not.toContain("jobs.updateMany");
        expect(f.events).not.toContain("jobs.insert");
        expect(f.events).not.toContain("authority.rotate");
    });

    it.each(["linked", "unlinked"])("blocks a new enqueue after pre-fix cancellation with a %s exposed draft", async link => {
        const f = freshManualFixture();
        await f.service.open(J, principal, true);
        const authority = f.state.authorities[0];
        const draft = f.state.intents.find((row: { id: string }) => row.id === authority.draftIntentId);
        Object.assign(draft, { status: "reconciled_not_delivered", reconciledOutcome: "not_delivered",
            reconciledAt: new Date(), reconciledByUserId: U, reconciliationReason: "Provider console showed no document" });
        Object.assign(authority, { phase: "closed", claimUserId: null, claimExpiresAt: null,
            draftIntentId: link === "linked" ? draft.id : null });
        Object.assign(f.state.jobs[0], { status: "failed", progressStep: "cancelled", activeKey: null, payload: null });

        const repo = new SbEformsignDocumentJobRepository(f.prisma), before = structuredClone(f.state);
        f.events.length = 0;
        await expect(repo.enqueue({ ...next, requestKey: "request" })).resolves.toMatchObject({ existing: true, job: { id: J } });
        await expect(repo.enqueue(next)).rejects.toMatchObject({ response: { code: "REQUEST_CONFLICT" } });
        expect(f.state).toEqual(before);
        expect(f.events).not.toContain("jobs.insert");
        expect(f.events).not.toContain("authority.rotate");
    });

    it.each(["legacy_not_delivered", "accepted", "reconciled_delivered"])("can enqueue beside closed draft history with %s proof", async proof => {
        const f = freshManualFixture();
        await f.service.open(J, principal, true);
        const authority = f.state.authorities[0];
        const draft = f.state.intents.find((row: { id: string }) => row.id === authority.draftIntentId);
        if (proof === "legacy_not_delivered") {
            Object.assign(draft, { status: "reconciled_not_delivered", uncertainReason: null, reconciledOutcome: "not_delivered",
                reconciledAt: new Date(), reconciledByUserId: U });
            Object.assign(f.state.jobs[0], { progressStep: "cancelled", activeKey: null, payload: null });
        } else {
            const docId = f.state.clients[0].eDocId;
            Object.assign(draft, { status: proof, providerDocumentId: docId, ...(proof === "accepted" ? { providerAcceptedAt: new Date() }
                : { reconciledOutcome: "delivered", reconciledAt: new Date(), reconciledByUserId: U }) });
            Object.assign(authority, { providerDocumentId: docId });
            Object.assign(f.state.jobs[0], { status: "completed", completedAt: new Date(), activeKey: null, documentId: docId });
        }
        Object.assign(authority, { phase: "closed", claimUserId: null, claimExpiresAt: null });

        const before = structuredClone(f.state.intents);
        await expect(new SbEformsignDocumentJobRepository(f.prisma).enqueue(next)).resolves.toMatchObject({ existing: false });
        expect(f.state.intents).toEqual(before);
        expect(f.state.authorities[0]).toMatchObject({ phase: "reserved" });
    });

    it.each(["linked", "unlinked"].flatMap(link => [null, "", " \t\u3000"].map(providerDocumentId => ({ link, providerDocumentId }))))(
        "blocks enqueue beside a $link exposed draft marked delivered with ID $providerDocumentId", async ({ link, providerDocumentId }) => {
            const f = freshManualFixture();
            await f.service.open(J, principal, true);
            const authority = f.state.authorities[0];
            const draft = f.state.intents.find((row: { id: string }) => row.id === authority.draftIntentId);
            Object.assign(draft, { status: "reconciled_delivered", providerDocumentId, reconciledOutcome: "delivered",
                reconciledAt: new Date(), reconciledByUserId: U });
            Object.assign(authority, { phase: "closed", claimUserId: null, claimExpiresAt: null,
                draftIntentId: link === "linked" ? draft.id : null });
            Object.assign(f.state.jobs[0], { status: "failed", progressStep: "cancelled", activeKey: null, payload: null });

            const before = structuredClone(f.state);
            f.events.length = 0;
            await expect(new SbEformsignDocumentJobRepository(f.prisma).enqueue(next)).rejects.toMatchObject({ response: { code: "REQUEST_CONFLICT" } });
            expect(f.state).toEqual(before);
            expect(f.events).not.toContain("jobs.insert");
            expect(f.events).not.toContain("authority.rotate");
        });

    it("blocks retirement beside an unlinked exposed draft marked delivered without a document ID", async () => {
        const f = runtimeFixture(); f.manual();
        f.state.intents.push({ ...f.state.intents[0], id: J, businessKey: "historical-draft", generation: J,
            action: "create_draft", uncertainReason: EMBEDDED_CONTRACT_CREATE_EXPOSED, status: "reconciled_delivered",
            providerDocumentId: null, reconciledOutcome: "delivered", reconciledAt: new Date(), reconciledByUserId: U });
        const before = structuredClone(f.state);
        f.events.length = 0;
        await expect(retireProvenNoEffect(f.tx, f.state.authorities[0], "prior-doc")).resolves.toBe(false);
        expect(f.state).toEqual(before);
        expect(f.events).toEqual([]);
    });

    it.each(["superseded", "cancelled"])("retires as %s while keeping claim clearing cancel-only", async progressStep => {
        const f = runtimeFixture(); f.manual();
        const a = f.state.authorities[0]; Object.assign(a, { claimUserId: U, claimExpiresAt: new Date(0) });
        const before = structuredClone(a);
        const retired = progressStep === "superseded" ? await retireProvenNoEffect(f.tx, a, "prior-doc")
            : await retireProvenNoEffect(f.tx, a, "prior-doc", progressStep, { claimUserId: null, claimExpiresAt: null });
        expect(retired).toBe(true); expect(f.state.jobs[0]).toMatchObject({ progressStep, payload: null });
        expect(f.state.authorities[0]).toMatchObject({ phase: "closed", claimUserId: progressStep === "cancelled" ? null : before.claimUserId,
            claimExpiresAt: progressStep === "cancelled" ? null : before.claimExpiresAt });
    });
});
