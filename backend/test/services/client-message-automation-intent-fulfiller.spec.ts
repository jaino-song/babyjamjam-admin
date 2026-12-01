import type { Prisma } from "@prisma/client";
import { createAgentAutomationTaskCommitReference } from "application/agent/agent-automation-storage.schema";
import { fulfillClientMessageAutomationIntent } from "application/services/client-message-automation-intent-fulfiller";
import { persistClientMessageAutomationIntent } from "application/services/message-automation-intent-writer";
import {
    MESSAGE_AUTOMATION_INTENT_RETRY_REASON,
    MESSAGE_AUTOMATION_INTENT_RULE_ID,
} from "domain/constants/message-automation-intent";
import { isEntityChangeHintsSuppressed } from "infrastructure/database/entity-change-suppression";

type FulfillFlags = Pick<Parameters<typeof fulfillClientMessageAutomationIntent>[0],
    "includePast" | "suppressGreeting" | "taskOrigin" | "taskAutomationReference">;

describe("fulfillClientMessageAutomationIntent realtime hints", () => {
    const claimedAt = new Date("2026-08-20T01:07:03.456Z");
    const claimToken = "claim-token-1";
    const templateVariables = { intentKind: "client", includePast: "false", suppressGreeting: "false" };
    const taskReference = (taskRevision: number) => createAgentAutomationTaskCommitReference({
        actionId: "70000000-0000-4000-8000-000000000004",
        taskId: "70000000-0000-4000-8000-000000000005",
        taskRevision,
        authorities: [{ id: "70000000-0000-4000-8000-000000000001", recordDigest: "a".repeat(64), scopeDigest: "b".repeat(64) }],
        coverages: [],
    });
    const setup = (
        approvals: string[] = ["approved", "approved"],
        payload: unknown = { templateVariables },
    ) => {
        const observed: string[] = [];
        const branchStatuses = [...approvals];
        const prisma = {
            $queryRaw: jest.fn().mockImplementation(async () => {
                observed.push(`claim:${isEntityChangeHintsSuppressed()}`);
                return [{
                    id: "intent-1",
                    scheduled_for: new Date("2026-08-20T01:02:03.000Z"),
                    updated_at: claimedAt,
                    payload,
                    claim_token: claimToken,
                }];
            }),
            branch: {
                findUnique: jest.fn().mockImplementation(async () => ({ smsSenderApprovalStatus: branchStatuses.shift() ?? "approved" })),
            },
            message_trigger_job: {
                updateMany: jest.fn().mockImplementation(async () => {
                    observed.push(`release:${isEntityChangeHintsSuppressed()}`);
                    return { count: 1 };
                }),
                deleteMany: jest.fn().mockImplementation(async () => {
                    observed.push(`delete:${isEntityChangeHintsSuppressed()}`);
                    return { count: 1 };
                }),
            },
        };
        const triggerService = {
            ensureDefaultRulesForBranch: jest.fn().mockImplementation(async () => {
                observed.push(`defaults:${isEntityChangeHintsSuppressed()}`);
            }),
            syncClientRulesForClient: jest.fn().mockImplementation(async () => {
                observed.push(`sync:${isEntityChangeHintsSuppressed()}`);
            }),
        };
        const run = (flags?: Partial<FulfillFlags>) => fulfillClientMessageAutomationIntent({
            prisma: prisma as never,
            triggerService: triggerService as never,
            branchId: "branch-1",
            clientId: 7,
            includePast: false,
            suppressGreeting: false,
            ...flags,
        });
        return { prisma, triggerService, observed, run };
    };

    it("suppresses the lease claim but announces the fulfilment's own writes and the delete", async () => {
        const { run, observed } = setup();
        await expect(run()).resolves.toBe(true);
        expect(observed).toEqual(["claim:true", "defaults:false", "sync:false", "delete:false"]);
    });

    it("syncs with matching true flags and a structurally equal task reference", async () => {
        const taskAutomationReference = taskReference(1);
        const { run, triggerService } = setup(undefined, {
            templateVariables: { ...templateVariables, includePast: "true", suppressGreeting: "true", taskOrigin: "true" },
            taskAutomationReference: taskReference(1),
        });

        await expect(run({ includePast: true, suppressGreeting: true, taskOrigin: true, taskAutomationReference })).resolves.toBe(true);
        expect(triggerService.ensureDefaultRulesForBranch).not.toHaveBeenCalled();
        expect(triggerService.syncClientRulesForClient).toHaveBeenCalledWith("branch-1", 7, true, true, {
            stableBatchAt: new Date("2026-08-20T01:02:03.000Z"),
            preserveExisting: true,
            taskOrigin: true,
            taskAutomationReference,
        });
    });

    it.each([
        {
            field: "includePast",
            payload: { templateVariables: { ...templateVariables, includePast: "true" } },
        },
        {
            field: "suppressGreeting",
            payload: { templateVariables: { ...templateVariables, suppressGreeting: "true" } },
        },
        {
            field: "taskOrigin",
            payload: { templateVariables, taskAutomationReference: taskReference(1) },
            flags: { taskOrigin: true, taskAutomationReference: taskReference(1) },
        },
        {
            field: "taskAutomationReference",
            payload: { templateVariables: { ...templateVariables, taskOrigin: "true" }, taskAutomationReference: taskReference(2) },
            flags: { taskOrigin: true, taskAutomationReference: taskReference(1) },
        },
        {
            field: "an invalid taskAutomationReference carrier",
            payload: { templateVariables, taskAutomationReference: null },
        },
    ])("releases a claim with $field differing from the caller", async ({ payload, flags }) => {
        const { run, observed, prisma, triggerService } = setup(undefined, payload);

        await expect(run(flags)).resolves.toBe(false);
        expect(observed).toEqual(["claim:true", "release:true"]);
        expect(triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
        expect(prisma.message_trigger_job.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: "intent-1", claimToken }),
            data: { attempts: 0, nextAttemptAt: expect.any(Date) },
        }));
        expect(prisma.message_trigger_job.deleteMany).not.toHaveBeenCalled();
    });

    it("deletes only the version and token returned by the claim", async () => {
        const { prisma, run } = setup();

        await expect(run()).resolves.toBe(true);

        expect(prisma.message_trigger_job.deleteMany).toHaveBeenCalledWith({
            where: {
                id: "intent-1",
                ruleId: MESSAGE_AUTOMATION_INTENT_RULE_ID,
                status: "failed",
                cancelReason: MESSAGE_AUTOMATION_INTENT_RETRY_REASON,
                canceledByUser: false,
                updatedAt: claimedAt,
                attempts: { gt: 0 },
                claimToken,
            },
        });

        const claimSql = (prisma.$queryRaw.mock.calls[0][0] as Prisma.Sql).strings.join("");
        expect(claimSql).toContain("claim_token = gen_random_uuid()::text");
        expect(claimSql).toMatch(/RETURNING\s+job\.id,\s*job\.scheduled_for,\s*job\.updated_at,\s*job\.payload,\s*job\.claim_token,\s*candidate\.is_approved/);
        expect(claimSql).toMatch(/SELECT\s+id,\s*scheduled_for,\s*updated_at,\s*payload,\s*claim_token\s+FROM updated/);
    });

    it("suppresses the lease release when generation fails", async () => {
        const { run, observed, triggerService, prisma } = setup();
        triggerService.syncClientRulesForClient.mockImplementation(async () => {
            observed.push(`sync:${isEntityChangeHintsSuppressed()}`);
            throw new Error("generation failed");
        });
        await expect(run()).rejects.toThrow("generation failed");
        expect(observed).toEqual(["claim:true", "defaults:false", "sync:false", "release:true"]);
        expect(prisma.message_trigger_job.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: "intent-1", claimToken }),
            data: { nextAttemptAt: expect.any(Date) },
        }));
    });

    it("suppresses the release that resets the stable batch when the branch is no longer approved", async () => {
        const { run, observed, prisma } = setup(["pending"]);
        await expect(run()).resolves.toBe(false);
        expect(observed).toEqual(["claim:true", "release:true"]);
        expect(prisma.message_trigger_job.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: "intent-1", claimToken }),
            data: expect.objectContaining({ attempts: 0 }),
        }));
        expect(prisma.message_trigger_job.deleteMany).not.toHaveBeenCalled();
    });

    it("releases only its claim after the branch loses approval during sync", async () => {
        const { run, observed, prisma } = setup(["approved", "pending"]);
        await expect(run()).resolves.toBe(false);
        expect(observed).toEqual(["claim:true", "defaults:false", "sync:false", "release:true"]);
        expect(prisma.message_trigger_job.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: "intent-1", claimToken }),
            data: { attempts: 0, nextAttemptAt: expect.any(Date) },
        }));
        expect(prisma.message_trigger_job.deleteMany).not.toHaveBeenCalled();
    });

    it("a mismatched payload release leaves a newer claim and batch anchor intact", async () => {
        const { run, prisma } = setup(undefined, {
            templateVariables: { ...templateVariables, suppressGreeting: "true" },
        });
        const newerClaim = { claimToken: "replacement-claim", attempts: 1, nextAttemptAt: new Date("2026-08-20T01:20:00Z") };
        const stored = { ...newerClaim };
        prisma.message_trigger_job.updateMany.mockImplementation(async ({ where, data }) => {
            if (where.claimToken !== undefined && where.claimToken !== stored.claimToken) return { count: 0 };
            Object.assign(stored, data);
            return { count: 1 };
        });

        await expect(run()).resolves.toBe(false);
        expect(stored).toEqual(newerClaim);
        expect(prisma.message_trigger_job.deleteMany).not.toHaveBeenCalled();
    });

    it.each(["mismatch", "generation error"] as const)("an obsolete %s release leaves an unclaimed replacement due", async (outcome) => {
        const { run, prisma, triggerService } = setup();
        const intentAt = new Date("2026-08-20T01:08:00.000Z");
        const stored = {
            id: "intent-1",
            ruleId: MESSAGE_AUTOMATION_INTENT_RULE_ID,
            status: "failed",
            cancelReason: MESSAGE_AUTOMATION_INTENT_RETRY_REASON,
            canceledByUser: false,
            claimToken: null as string | null,
            attempts: 0,
            nextAttemptAt: claimedAt,
        };
        prisma.$queryRaw.mockImplementationOnce(async () => {
            Object.assign(stored, { claimToken, attempts: 1, nextAttemptAt: new Date("2026-08-20T01:17:03.456Z") });
            return [{
                id: stored.id,
                scheduled_for: claimedAt,
                updated_at: claimedAt,
                claim_token: stored.claimToken,
                payload: { templateVariables },
            }];
        });
        const writer = {
            message_trigger_rule: { findUnique: jest.fn().mockResolvedValue({ id: stored.ruleId }) },
            message_trigger_job: { upsert: jest.fn(async ({ update }: { update: Partial<typeof stored> }) => {
                Object.assign(stored, update);
            }) },
        };
        const replaceMarker = async () => {
            expect(stored).toMatchObject({ claimToken, attempts: 1 });
            await persistClientMessageAutomationIntent(writer as never, {
                branchId: "branch-1", clientId: 7, includePast: true, suppressGreeting: false, intentAt,
            });
        };
        prisma.message_trigger_job.updateMany.mockImplementation(async ({ where, data }) => {
            if (!Object.entries(where).every(([field, value]) => stored[field as keyof typeof stored] === value)) {
                return { count: 0 };
            }
            Object.assign(stored, data);
            return { count: 1 };
        });

        if (outcome === "mismatch") {
            prisma.branch.findUnique.mockImplementationOnce(async () => {
                await replaceMarker();
                return { smsSenderApprovalStatus: "approved" };
            });
            await expect(run({ includePast: true })).resolves.toBe(false);
        } else {
            triggerService.syncClientRulesForClient.mockImplementationOnce(async () => {
                await replaceMarker();
                throw new Error("generation failed");
            });
            await expect(run()).rejects.toThrow("generation failed");
        }

        expect(prisma.message_trigger_job.updateMany).toHaveBeenCalledTimes(1);
        expect({
            result: await prisma.message_trigger_job.updateMany.mock.results[0]?.value,
            nextAttemptAt: stored.nextAttemptAt,
            attempts: stored.attempts,
        }).toEqual({ result: { count: 0 }, nextAttemptAt: intentAt, attempts: 0 });
        expect(prisma.message_trigger_job.deleteMany).not.toHaveBeenCalled();
    });
});
