import { ConflictException } from "@nestjs/common";
import { SbEformsignDispatchIntentRepository } from "infrastructure/database/repositories/sb.eformsign-dispatch-intent.repository";
import { freshManualFixture, B, J, U, principal, workflowPlan } from "../utils/eformsign-contract-recovery.fixture";

const baseRow = (overrides: Record<string, unknown> = {}) => {
    const now = new Date("2026-08-29T00:00:00.000Z");
    return {
        id: "11111111-1111-4111-8111-111111111111",
        branchId: "22222222-2222-4222-8222-222222222222",
        clientId: 7,
        localDocumentId: 11,
        assignmentId: 13,
        providerDocumentId: null,
        templateId: "template-1",
        action: "finalize",
        generation: "generation-1",
        businessKey: "a".repeat(64),
        fingerprint: "b".repeat(64),
        status: "prepared",
        attemptCount: 0,
        startedAt: null,
        providerAcceptedAt: null,
        uncertainAt: null,
        uncertainReason: null,
        providerReceipt: null,
        reconciledAt: null,
        reconciledOutcome: null,
        reconciledByUserId: null,
        reconciliationReason: null,
        createdAt: now,
        updatedAt: now,
        ...overrides,
    };
};

const prepareInput = {
    branchId: "22222222-2222-4222-8222-222222222222",
    clientId: 7,
    localDocumentId: 11,
    assignmentId: 13,
    templateId: "template-1",
    action: "finalize" as const,
    generation: "generation-1",
    businessKey: "a".repeat(64),
    fingerprint: "b".repeat(64),
};

describe("operator reconciliation of contract drafts", () => {
    afterEach(() => jest.useRealTimers());

    async function exposeDraft() {
        jest.useFakeTimers();
        const f = freshManualFixture();
        await f.service.open(J, principal, true);
        const authority = f.state.authorities[0];
        const draft = f.state.intents.find((row: { id: string }) => row.id === authority.draftIntentId);
        const expiresAt = authority.claimExpiresAt.getTime();
        const input = {
            branchId: B, intentId: draft.id, actorUserId: U, attemptCount: 1,
            outcome: "not_delivered" as const,
            reason: "Provider console showed no document",
        };
        const repository = new SbEformsignDispatchIntentRepository(f.prisma);
        const reasonAt = (offset: number) =>
            `investigated_at=${new Date(expiresAt + offset).toISOString()} Provider console showed no document`;
        return { ...f, authority, draft, expiresAt, input, repository, reasonAt };
    }

    it("blocks non-delivery while the embedded editor claim is live", async () => {
        const f = await exposeDraft();
        const before = structuredClone(f.state);
        await expect(f.repository.reconcileForOperator(f.input))
            .rejects.toMatchObject({ response: { code: "DOCUMENT_DISPATCH_IN_PROGRESS" } });
        expect(f.state).toEqual(before);
    });

    it.each([
        ["missing", undefined],
        ["before expiry", -1],
        ["at expiry", 0],
        ["in the future", 2_001],
    ] as const)("rejects a provider investigation %s after the claim has ended", async (_label, offset) => {
        const f = await exposeDraft();
        jest.setSystemTime(f.expiresAt + 2_000);
        const before = structuredClone(f.state);
        await expect(f.repository.reconcileForOperator({
            ...f.input,
            reason: offset === undefined ? f.input.reason : f.reasonAt(offset),
        })).rejects.toBeInstanceOf(ConflictException);
        expect(f.state).toEqual(before);
    });

    it("stores post-expiry investigation proof under the authority and intent locks after payload purge", async () => {
        const f = await exposeDraft();
        const reconciledAt = new Date(f.expiresAt + 2_000);
        jest.setSystemTime(reconciledAt);
        f.state.jobs[0].payload = null;
        f.sql.length = 0;
        const input = { ...f.input, jobId: J, reason: f.reasonAt(1_000) };
        const proof = {
            status: "reconciled_not_delivered",
            reconciledOutcome: "not_delivered",
            reconciledByUserId: U,
            reconciliationReason: input.reason,
            reconciledAt,
        };

        await expect(f.repository.reconcileForOperator(input)).resolves.toMatchObject(proof);
        expect(f.state.intents.find((row: { id: string }) => row.id === input.intentId)).toMatchObject(proof);
        expect(f.sql.filter(query => query.text.includes("FOR UPDATE"))
            .map(query => query.text.match(/FROM (\w+)/)?.[1])).toEqual([
            "client", "eformsign_contract_authority", "eformsign_document_job", "eformsign_dispatch_intent",
        ]);
        jest.setSystemTime(f.expiresAt + 3_000);
        await expect(f.repository.reconcileForOperator(input)).resolves.toMatchObject(proof);
    });

    it("keeps the generic reconciliation path from bypassing the embedded guard", async () => {
        const f = await exposeDraft();
        await expect(f.repository.reconcile(f.input)).rejects.toBeInstanceOf(ConflictException);
    });

    it("rechecks the claim under lock when recovery renews it after the initial intent read", async () => {
        const f = await exposeDraft();
        jest.setSystemTime(f.expiresAt + 2_000);
        f.prisma.eformsign_dispatch_intent.findFirst.mockImplementationOnce(async () => {
            f.authority.claimExpiresAt = new Date(f.expiresAt + 600_000);
            return structuredClone(f.draft);
        });

        await expect(f.repository.reconcileForOperator({ ...f.input, reason: f.reasonAt(1_000) }))
            .rejects.toMatchObject({ response: { code: "DOCUMENT_DISPATCH_IN_PROGRESS" } });
        expect(f.state.intents.find((row: { id: string }) => row.id === f.input.intentId))
            .toMatchObject({ status: "uncertain", reconciledAt: null });
    });

    it("requires the investigated attempt and refreshes an earlier non-delivery without timely proof", async () => {
        const f = await exposeDraft();
        Object.assign(f.draft, {
            status: "reconciled_not_delivered", reconciledOutcome: "not_delivered",
            reconciledByUserId: U, reconciledAt: new Date(f.expiresAt - 1), reconciliationReason: f.input.reason,
        });
        const recordedAt = new Date(f.expiresAt + 2_000);
        jest.setSystemTime(recordedAt);
        const input = { ...f.input, reason: f.reasonAt(1_000) };
        await expect(f.repository.reconcileForOperator({ ...input, attemptCount: 2 }))
            .rejects.toBeInstanceOf(ConflictException);
        await expect(f.repository.reconcileForOperator(input)).resolves.toMatchObject({
            reconciledAt: recordedAt,
            reconciliationReason: input.reason,
        });
    });

    it("preserves delivered reconciliation during the live embedded claim", async () => {
        const f = await exposeDraft();
        await expect(f.repository.reconcileForOperator({
            ...f.input, outcome: "delivered", providerDocumentId: "confirmed-provider-document",
        })).resolves.toMatchObject({
            status: "reconciled_delivered", providerDocumentId: "confirmed-provider-document",
        });
    });

    it("preserves the legacy draft reconciliation and its in-flight guard", async () => {
        const f = freshManualFixture();
        const state = await f.repository.open(J, B, U);
        const claim = { jobId: J, branchId: B, userId: U, claimEpoch: state.claimEpoch };
        const draft = await f.repository.beginDraft(claim, "template_ABC", {
            companyId: "company-abc", creatorId: "service@example.test", workflow: workflowPlan,
        });
        const input = {
            branchId: B, intentId: draft.id, actorUserId: U, attemptCount: 1,
            outcome: "not_delivered" as const, reason: "Provider console showed no document",
        };
        const repository = new SbEformsignDispatchIntentRepository(f.prisma);
        await expect(repository.reconcileForOperator(input))
            .rejects.toMatchObject({ response: { code: "DOCUMENT_DISPATCH_IN_PROGRESS" } });
        await f.repository.markDraftUncertain(claim, draft.id);
        await expect(repository.reconcileForOperator(input)).resolves.toMatchObject({
            status: "reconciled_not_delivered", reconciliationReason: input.reason,
        });
    });
});

describe("SbEformsignDispatchIntentRepository", () => {
    it("treats immutable identity drift as a conflict even when the business key matches", async () => {
        const prisma = {
            eformsign_dispatch_intent: {
                findUnique: jest.fn().mockResolvedValue(baseRow({ assignmentId: 99 })),
            },
        };
        const repository = new SbEformsignDispatchIntentRepository(prisma as never);

        await expect(repository.prepare(prepareInput)).rejects.toBeInstanceOf(ConflictException);
    });

    it("uses a branch-scoped CAS claim and reports a concurrent claimant without replaying", async () => {
        const started = baseRow({
            status: "started",
            attemptCount: 1,
            startedAt: new Date("2026-08-29T00:01:00.000Z"),
        });
        const updateMany = jest.fn().mockResolvedValue({ count: 0 });
        const findFirst = jest.fn().mockResolvedValue(started);
        const prisma = { eformsign_dispatch_intent: { updateMany, findFirst } };
        const repository = new SbEformsignDispatchIntentRepository(prisma as never);

        const result = await repository.claim(started.id, started.branchId);

        expect(result).toEqual(expect.objectContaining({ claimed: false }));
        expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                id: started.id,
                branchId: started.branchId,
                attemptCount: started.attemptCount,
                status: { in: ["prepared", "reconciled_not_delivered"] },
            }),
        }));
    });

    it("does not overwrite a terminal provider receipt from a late response", async () => {
        const accepted = baseRow({
            status: "accepted",
            providerDocumentId: "provider-1",
            providerAcceptedAt: new Date("2026-08-29T00:02:00.000Z"),
        });
        const updateMany = jest.fn();
        const prisma = {
            eformsign_dispatch_intent: {
                findFirst: jest.fn().mockResolvedValue(accepted),
                updateMany,
            },
        };
        const repository = new SbEformsignDispatchIntentRepository(prisma as never);

        const result = await repository.markAccepted(accepted.id, accepted.branchId, accepted.attemptCount, "provider-1", {
            late: true,
        });

        expect(result).toMatchObject({ status: "accepted", providerDocumentId: "provider-1" });
        expect(updateMany).not.toHaveBeenCalled();
    });

    it("drops a stale attempt-A acceptance after attempt B reclaimed the intent", async () => {
        const attemptA = baseRow({
            status: "started",
            attemptCount: 1,
            startedAt: new Date("2026-08-29T00:02:00.000Z"),
        });
        const attemptB = baseRow({
            status: "started",
            attemptCount: 2,
            startedAt: new Date("2026-08-29T00:03:00.000Z"),
        });
        const updateMany = jest.fn().mockResolvedValue({ count: 0 });
        // A reads its STARTED row, then B is reclaimed before A's CAS update.
        const findFirst = jest.fn().mockResolvedValueOnce(attemptA).mockResolvedValueOnce(attemptB);
        const repository = new SbEformsignDispatchIntentRepository({
            eformsign_dispatch_intent: { findFirst, updateMany },
        } as never);

        const lateAcceptance = await repository.markAccepted(
            attemptA.id,
            attemptA.branchId,
            attemptA.attemptCount,
            "provider-attempt-a",
        );

        expect(lateAcceptance).toMatchObject({
            status: "started",
            attemptCount: 2,
            providerDocumentId: null,
        });
        expect(updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                attemptCount: 1,
                status: {
                    in: ["started", "uncertain"],
                },
            }),
        }));
    });

    it("rejects a not-delivered reconciliation after an accepted receipt", async () => {
        const accepted = baseRow({
            status: "accepted",
            providerDocumentId: "provider-1",
            providerAcceptedAt: new Date("2026-08-29T00:02:00.000Z"),
        });
        const prisma = {
            eformsign_dispatch_intent: {
                findFirst: jest.fn().mockResolvedValue(accepted),
            },
        };
        const repository = new SbEformsignDispatchIntentRepository(prisma as never);

        await expect(repository.reconcile({
            branchId: accepted.branchId,
            intentId: accepted.id,
            outcome: "not_delivered",
            actorUserId: "33333333-3333-4333-8333-333333333333",
            reason: "provider receipt confirms delivery",
        })).rejects.toBeInstanceOf(ConflictException);
    });

    it("does not reconcile an active STARTED provider attempt as not delivered", async () => {
        const started = baseRow({
            status: "started",
            attemptCount: 1,
            startedAt: new Date("2026-08-29T00:02:00.000Z"),
        });
        const updateMany = jest.fn();
        const prisma = {
            eformsign_dispatch_intent: {
                findFirst: jest.fn().mockResolvedValue(started),
                updateMany,
            },
        };
        const repository = new SbEformsignDispatchIntentRepository(prisma as never);

        await expect(repository.reconcile({
            branchId: started.branchId,
            intentId: started.id,
            outcome: "not_delivered",
            actorUserId: "33333333-3333-4333-8333-333333333333",
            reason: "provider request is still in flight",
        })).rejects.toMatchObject({ response: { code: "DOCUMENT_DISPATCH_IN_PROGRESS" } });
        expect(updateMany).not.toHaveBeenCalled();
    });

    it("fences a claim that starts between the read and reconciliation CAS", async () => {
        const prepared = baseRow({ status: "prepared" });
        const started = baseRow({
            status: "started",
            attemptCount: 1,
            startedAt: new Date("2026-08-29T00:02:00.000Z"),
        });
        const updateMany = jest.fn().mockResolvedValue({ count: 0 });
        const findFirst = jest.fn().mockResolvedValueOnce(prepared).mockResolvedValueOnce(started);
        const prisma = { eformsign_dispatch_intent: { findFirst, updateMany } };
        const repository = new SbEformsignDispatchIntentRepository(prisma as never);

        await expect(repository.reconcile({
            branchId: prepared.branchId,
            intentId: prepared.id,
            outcome: "not_delivered",
            actorUserId: "33333333-3333-4333-8333-333333333333",
            reason: "claim won while reconciliation was pending",
        })).rejects.toMatchObject({ response: { code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" } });
        expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                status: {
                    notIn: ["accepted", "started", "reconciled_delivered"],
                },
            }),
        }));
    });

    it("clears a stale create receipt when an operator confirms non-delivery", async () => {
        const uncertain = baseRow({
            action: "create",
            status: "uncertain",
            providerDocumentId: "orphan-provider-1",
            uncertainAt: new Date("2026-08-29T00:02:00.000Z"),
        });
        const reconciled = baseRow({
            action: "create",
            status: "reconciled_not_delivered",
            providerDocumentId: null,
            reconciledAt: new Date("2026-08-29T00:03:00.000Z"),
            reconciledOutcome: "not_delivered",
            reconciledByUserId: "33333333-3333-4333-8333-333333333333",
            reconciliationReason: "provider receipt confirms no delivery",
        });
        const updateMany = jest.fn().mockResolvedValue({ count: 1 });
        const findFirst = jest.fn()
            .mockResolvedValueOnce(uncertain)
            .mockResolvedValueOnce(reconciled);
        const prisma = { eformsign_dispatch_intent: { findFirst, updateMany } };
        const repository = new SbEformsignDispatchIntentRepository(prisma as never);

        const result = await repository.reconcile({
            branchId: uncertain.branchId,
            intentId: uncertain.id,
            outcome: "not_delivered",
            actorUserId: "33333333-3333-4333-8333-333333333333",
            reason: "provider receipt confirms no delivery",
            providerDocumentId: "orphan-provider-1",
        });

        expect(result).toMatchObject({
            status: "reconciled_not_delivered",
            providerDocumentId: null,
        });
        expect(updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ providerDocumentId: null }),
        }));
    });
});
