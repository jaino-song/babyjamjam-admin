import type { PrismaClient } from "@prisma/client";
import {
    credentialHash, isBundleAccessToken, isBundleLinkToken,
} from "application/policies/service-record-link-bundle.policy";
import { ServiceRecordLinkBundleService } from "application/services/service-record-link-bundle.service";

const id = (suffix: string) => `72000000-0000-4000-8000-0000000000${suffix}`;
const selection = {
    branchId: id("01"), clientId: 2, scheduleId: 3, scheduleIncarnationId: id("04"), employeeId: 5,
    expectedPhone: "010-0000-1000", mode: "manual" as const,
    members: [{ caseId: id("06"), assignmentVersion: 1 }, { caseId: id("07"), assignmentVersion: 1 }],
};
const link = "efl_bundle__" + Buffer.alloc(26).toString("base64url");
const session = "efa_bundle__" + Buffer.alloc(32).toString("base64url");

describe("service-record link bundle input", () => {
    it("requires the full canonical base64url encoding for both credentials", () => {
        expect(isBundleLinkToken(link)).toBe(true);
        expect(isBundleAccessToken(session)).toBe(true);
        for (const invalid of [link + "x", link + "\n", link.slice(0, -1) + "B", link + "=", " " + link]) {
            expect(isBundleLinkToken(invalid)).toBe(false);
        }
        for (const invalid of [session + "x", session.slice(0, -1) + "B", session + "="]) {
            expect(isBundleAccessToken(invalid)).toBe(false);
        }
    });

    it("rejects a singleton, duplicate case, invalid version, and malformed scope before starting a transaction", async () => {
        const db = { $transaction: jest.fn() };
        const service = new ServiceRecordLinkBundleService(db as unknown as PrismaClient, jest.fn());
        const [first, second] = selection.members;
        for (const invalid of [
            { ...selection, members: [first!] },
            { ...selection, members: [first!, first!] },
            { ...selection, members: [first!, { ...second!, assignmentVersion: 0 }] },
            { ...selection, scheduleIncarnationId: "old-schedule" },
            { ...selection, scheduleIncarnationId: selection.scheduleIncarnationId + "\n" },
        ]) {
            await expect(service.prepare(invalid)).rejects.toMatchObject({ status: 409 });
        }
        await expect(service.resolveAccessContexts(session, link, "bad-case")).resolves.toEqual([]);
        await expect(service.verifyPhoneAndMintAccess(link + "x", selection.expectedPhone))
            .resolves.toEqual({ ok: false, reason: "verification_failed" });
        expect(db.$transaction).not.toHaveBeenCalled();
    });
});

it("keeps a verified bundle's lapsed open case accessible when its sibling completes", async () => {
    const firstBaby = id("10");
    const secondBaby = id("11");
    const bundle = {
        id: id("12"), branchId: selection.branchId, clientId: selection.clientId, scheduleId: selection.scheduleId,
        employeeId: selection.employeeId, scheduleIncarnationId: selection.scheduleIncarnationId, linkToken: link,
        active: true, revokedAt: null, lockedAt: null, failedAttempts: 0, verifiedAt: new Date(0),
        accessTokenHash: credentialHash(session), expectedPhoneHash: credentialHash("01000001000"),
    };
    const expired = new Date(0);
    const now = new Date("2026-12-20T00:00:00Z");
    const firstCase = { status: "IN_PROGRESS", completedAt: null as Date | null, finalizedAt: null, babyId: firstBaby };
    const secondCase = { ...firstCase, babyId: secondBaby };
    const findMembers = jest.fn().mockResolvedValue([
        { ...selection.members[0], babyId: firstBaby, expiresAt: expired, recordCase: firstCase },
        { ...selection.members[1], babyId: secondBaby, expiresAt: expired, recordCase: secondCase },
    ]);
    const db = {
        $transaction: async (run: (tx: unknown) => Promise<unknown>) => run(db),
        employee_schedule: { findFirst: jest.fn().mockResolvedValue({
            id: selection.scheduleId, terminatedAt: null, client: { endDate: now, serviceStatus: "in_progress" },
        }) },
        employee: { findFirst: jest.fn().mockResolvedValue({ name: "QA", phone: selection.expectedPhone }) },
        service_record_link_bundle_member: { findMany: findMembers },
        client_baby: { findMany: jest.fn().mockResolvedValue([{ id: firstBaby }, { id: secondBaby }]) },
    };
    const service = new ServiceRecordLinkBundleService(db as unknown as PrismaClient, jest.fn().mockResolvedValue(bundle));

    expect(await service.resolveAccessContexts(session, link)).toHaveLength(2);
    firstCase.completedAt = now;
    const contexts = await service.resolveAccessContexts(session, link);
    expect(contexts.map(({ serviceRecordCaseId }) => serviceRecordCaseId)).toEqual([selection.members[1]!.caseId]);
    expect(findMembers.mock.lastCall?.[0].where).toMatchObject({
        revokedAt: null,
        assignment: { activeOwner: true, endedAt: null, teamSlot: { active: true } },
        recordCase: { finalizedAt: null, baby: { active: true } },
    });
});
