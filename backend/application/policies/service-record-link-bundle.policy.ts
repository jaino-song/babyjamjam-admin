import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { isServiceRecordTokenPastLife, serviceRecordTokenLifeFacts } from "./service-record-token-life.policy";
import { SERVICE_RECORD_BUNDLE_TOKEN_PREFIX } from "../../vendor/shared-agent/message/service-record-links";

export const BUNDLE_ACCESS_TOKEN_PREFIX = "efa_bundle__";
export const SERVICE_RECORD_PHONE_CHALLENGE_MAX_FAILED_ATTEMPTS = 5;
export const SERVICE_RECORD_PHONE_CHALLENGE_WINDOW_MS = 15 * 60 * 1000;

export const bundleCaseId = z.string().length(36).regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
export const bundleSelection = z.object({
    branchId: bundleCaseId,
    clientId: z.number().int().positive().max(2_147_483_647),
    scheduleId: z.number().int().positive().max(2_147_483_647),
    scheduleIncarnationId: bundleCaseId,
    employeeId: z.number().int().positive().max(32_767),
    expectedPhone: z.string().min(1).max(64),
    members: z.array(z.object({
        caseId: bundleCaseId,
        assignmentVersion: z.number().int().positive().max(2_147_483_647),
    })).min(1).refine(members => new Set(members.map(member => member.caseId)).size === members.length),
    mode: z.enum(["manual", "automatic"]),
});

export function credentialHash(value: string): string {
    return createHash("sha256").update(value).digest("hex");
}

function isCanonicalToken(token: unknown, prefix: string, bytes: number): token is string {
    if (typeof token !== "string" || !token.startsWith(prefix)) return false;
    const payload = token.slice(prefix.length);
    if (payload.length !== Math.ceil(bytes * 4 / 3) || /[^A-Za-z0-9_-]/.test(payload)) return false;
    const decoded = Buffer.from(payload, "base64url");
    return decoded.length === bytes && decoded.toString("base64url") === payload;
}

export function isBundleLinkToken(token: unknown): token is string {
    return isCanonicalToken(token, SERVICE_RECORD_BUNDLE_TOKEN_PREFIX, 26);
}

export function isBundleAccessToken(token: unknown): token is string {
    return isCanonicalToken(token, BUNDLE_ACCESS_TOKEN_PREFIX, 32);
}

export function isPhoneChallengeLocked(record: { lockedAt: Date | null; failedAttempts: number }): boolean {
    return Boolean(record.lockedAt) || record.failedAttempts >= SERVICE_RECORD_PHONE_CHALLENGE_MAX_FAILED_ATTEMPTS;
}

/** The client write fence precedes credential locks, and parents precede their members. */
export async function lockRecordBundleCredentials(tx: Prisma.TransactionClient, ids: readonly string[]) {
    if (!ids.length) return;
    await tx.$queryRaw(Prisma.sql`
        SELECT id FROM service_record_link_bundle
        WHERE id IN (${Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`))})
        ORDER BY id FOR UPDATE
    `);
    await tx.$queryRaw(Prisma.sql`
        SELECT case_id FROM service_record_link_bundle_member
        WHERE bundle_id IN (${Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`))})
        ORDER BY bundle_id, case_id FOR UPDATE
    `);
}

type ScopedMembers = Prisma.service_record_link_bundle_memberWhereInput & { branchId: string };

/** Called inside a client-owned write transaction. Never revive a retired member or an exhausted session. */
export async function setRecordBundleMemberExpiry(
    tx: Prisma.TransactionClient,
    where: ScopedMembers,
    expiresAt: Date,
) {
    // Narrow unit transaction doubles may omit unrelated delegates.
    if (!tx.service_record_link_bundle_member) return;
    const scope = { ...where, revokedAt: null, bundle: { revokedAt: null } };
    const affected = await tx.service_record_link_bundle_member.findMany({
        where: scope, distinct: ["bundleId"], select: { bundleId: true },
    });
    const ids = affected.map(({ bundleId }) => bundleId);
    if (!ids.length) return;
    await lockRecordBundleCredentials(tx, ids);

    const now = new Date();
    const clearExhaustedSessions = async () => {
        const members = await tx.service_record_link_bundle_member.findMany({
            where: {
                branchId: where.branchId, bundleId: { in: ids }, revokedAt: null,
                bundle: { active: true, revokedAt: null, accessTokenHash: { not: null } },
                recordCase: { finalizedAt: null, baby: { active: true } },
                assignment: { activeOwner: true, endedAt: null, teamSlot: { active: true } },
            },
            select: {
                bundleId: true, expiresAt: true,
                recordCase: { select: {
                    status: true, completedAt: true, finalizedAt: true, babyId: true,
                    client: { select: { endDate: true, serviceStatus: true } },
                } },
            },
        });
        const live = new Set(members.filter(({ recordCase, ...member }) => !isServiceRecordTokenPastLife(
            member, serviceRecordTokenLifeFacts({ ...recordCase, baby: { active: true } }, recordCase.client), now.getTime(),
        )).map(({ bundleId }) => bundleId));
        const exhausted = ids.filter(id => !live.has(id));
        if (!exhausted.length) return;
        await tx.service_record_link_bundle.updateMany({
            where: { branchId: where.branchId, id: { in: exhausted }, accessTokenHash: { not: null } },
            data: { accessTokenHash: null, verifiedAt: null },
        });
    };
    // An extension can make an expired link usable again. Require a fresh
    // phone check if its last usable member had already expired.
    await clearExhaustedSessions();
    await tx.service_record_link_bundle_member.updateMany({ where: scope, data: { expiresAt } });
    if (expiresAt <= now) await clearExhaustedSessions();
}

/** A retired member can never be restored. Siblings retain their own session and expiry. */
export async function revokeRecordBundleMembers(
    tx: Prisma.TransactionClient,
    where: ScopedMembers,
    now: Date,
): Promise<number> {
    if (!tx.service_record_link_bundle_member) return 0;
    const scope = { ...where, revokedAt: null };
    const affected = await tx.service_record_link_bundle_member.findMany({
        where: scope, distinct: ["bundleId"], select: { bundleId: true },
    });
    const ids = affected.map(({ bundleId }) => bundleId);
    if (!ids.length) return 0;
    await lockRecordBundleCredentials(tx, ids);
    const retired = await tx.service_record_link_bundle_member.updateMany({ where: scope, data: { revokedAt: now } });
    await tx.service_record_link_bundle.updateMany({
        where: { branchId: where.branchId, id: { in: ids }, revokedAt: null, members: { none: { revokedAt: null } } },
        data: { active: false, revokedAt: now, accessTokenHash: null, verifiedAt: null },
    });
    return retired.count;
}
