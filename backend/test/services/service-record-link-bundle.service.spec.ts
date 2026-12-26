import type { PrismaClient } from "@prisma/client";
import {
    isBundleAccessToken, isBundleLinkToken,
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
