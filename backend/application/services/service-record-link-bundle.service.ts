import { randomBytes } from "node:crypto";
import { ConflictException } from "@nestjs/common";
import { Prisma, type PrismaClient, type service_record_link_bundle } from "@prisma/client";
import { z } from "zod";

import {
    BUNDLE_ACCESS_TOKEN_PREFIX,
    SERVICE_RECORD_PHONE_CHALLENGE_MAX_FAILED_ATTEMPTS,
    SERVICE_RECORD_PHONE_CHALLENGE_WINDOW_MS,
    bundleCaseId,
    bundleSelection,
    credentialHash,
    isBundleAccessToken,
    isBundleLinkToken,
    isPhoneChallengeLocked,
    lockRecordBundleCredentials,
    revokeRecordBundleMembers,
} from "application/policies/service-record-link-bundle.policy";
import { lockEmployeeSchedulesForWrite, lockServiceRecordWriteSet } from "application/policies/service-record-write-lock.policy";
import { codeOnlyProblemBody } from "application/utils/problem-bodies";
import { getServiceRecordTokenExpiresAt } from "domain/constants/service-record-link-message";
import { isRecordWindowOpen, readLatestTerminationState } from "infrastructure/database/utils/client-termination-latch";
import { tenantContextStore } from "infrastructure/tenant/tenant-context.store";
import { SERVICE_RECORD_BUNDLE_TOKEN_PREFIX } from "../../vendor/shared-agent/message/service-record-links";

import { canSendRecordLinkGroup, readRecordLinkGroupSource, recordLinkPhone } from "./service-record-link-group-source";
import type { ServiceRecordSecurityEventService } from "./service-record-security-event.service";
import { isServiceRecordTokenPastLife, serviceRecordTokenLifeFacts, type ServiceRecordTokenLifeFacts } from "application/policies/service-record-token-life.policy";
import type { ServiceRecordTokenContext, VerifyPhoneResult } from "./service-record-token.service";

export type ServiceRecordBundleSelection = z.infer<typeof bundleSelection>;

type BundleScope = Pick<service_record_link_bundle,
    "branchId" | "clientId" | "scheduleId" | "scheduleIncarnationId" | "employeeId">;
type BundleWithMembers = Prisma.service_record_link_bundleGetPayload<{ include: { members: true } }>;
type MemberVersion = ServiceRecordBundleSelection["members"][number];
type CurrentBundleContext = ServiceRecordTokenContext & {
    serviceRecordCaseId: string;
    babyRank: number;
    bundle: NonNullable<ServiceRecordTokenContext["bundle"]>;
};
type BundleMember = MemberVersion & { babyId: string; expiresAt: Date };

export interface ServiceRecordBundleLink {
    bundleId: string;
    linkToken: string;
    members: BundleMember[];
}

const failed = { ok: false, reason: "verification_failed" } as const;

function changed() {
    return new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_WRITE_TARGET_CHANGED"));
}

function scopeHash(members: readonly MemberVersion[]) {
    return credentialHash(JSON.stringify([...members].sort((left, right) => left.caseId.localeCompare(right.caseId))
        .map(({ caseId, assignmentVersion }) => [caseId, assignmentVersion])));
}

function matchesSelection(
    bundle: BundleWithMembers, members: readonly BundleMember[], phoneHash: string, now: Date,
    lifeFacts: ReadonlyMap<string, ServiceRecordTokenLifeFacts>,
) {
    return !bundle.revokedAt && bundle.expectedPhoneHash === phoneHash && bundle.members.length === members.length
        && bundle.members.every(member => !member.revokedAt
            && !isServiceRecordTokenPastLife(member, lifeFacts.get(member.caseId), now.getTime())
            && members.some(selected =>
            member.caseId === selected.caseId && member.babyId === selected.babyId
            && member.assignmentVersion === selected.assignmentVersion));
}

function linkReceipt(bundle: BundleWithMembers): ServiceRecordBundleLink {
    return {
        bundleId: bundle.id,
        linkToken: bundle.linkToken,
        members: bundle.members.map(({ caseId, babyId, assignmentVersion, expiresAt }) => ({
            caseId, babyId, assignmentVersion, expiresAt,
        })),
    };
}

export class ServiceRecordLinkBundleService {
    constructor(
        private readonly prisma: PrismaClient,
        private readonly lookupPublicLink: (tx: Prisma.TransactionClient, linkToken: string) => Promise<service_record_link_bundle | null>,
        private readonly securityEvents?: ServiceRecordSecurityEventService,
    ) {}

    /** Composer preview. An existing active link or an identical prepared link can be reused. */
    prepare(input: ServiceRecordBundleSelection, tx?: Prisma.TransactionClient): Promise<ServiceRecordBundleLink> {
        return this.persist(input, false, tx);
    }

    /** Ordinary issue/reissue keeps the same verification state for an unchanged, usable scope. */
    resend(input: ServiceRecordBundleSelection, tx?: Prisma.TransactionClient): Promise<ServiceRecordBundleLink> {
        return this.persist(input, true, tx);
    }

    private persist(input: ServiceRecordBundleSelection, active: boolean, tx?: Prisma.TransactionClient) {
        return this.withSelection(input, 2, tx, async (db, scope, members, phoneHash, now, lifeFacts) => {
            const bundles = await this.lockOverlappingBundles(db, scope, members);
            await this.assertChallengeAvailable(db, scope, members, bundles);
            const fingerprint = scopeHash(members);
            const existing = bundles.find(bundle => bundle.scopeHash === fingerprint && matchesSelection(bundle, members, phoneHash, now, lifeFacts));
            if (!existing) return linkReceipt(await this.create(db, scope, members, phoneHash, active));
            if (active && !existing.active) {
                await db.service_record_link_bundle.update({ where: { id: existing.id, branchId: scope.branchId }, data: { active: true } });
            }
            return linkReceipt(existing);
        });
    }

    /** Accept the exact previewed link, only while the full previewed scope is still current. */
    async activatePrepared(input: ServiceRecordBundleSelection & { linkToken: string }, tx?: Prisma.TransactionClient): Promise<boolean> {
        if (!isBundleLinkToken(input.linkToken)) return false;
        return this.withSelection(input, 2, tx, async (db, scope, members, phoneHash, now, lifeFacts) => {
            const bundles = await this.lockOverlappingBundles(db, scope, members);
            const bundle = bundles.find(record => record.linkToken === input.linkToken);
            if (!bundle || bundle.scopeHash !== scopeHash(members) || !matchesSelection(bundle, members, phoneHash, now, lifeFacts)) return false;
            await this.assertChallengeAvailable(db, scope, members, bundles);
            if (!bundle.active) {
                await db.service_record_link_bundle.update({ where: { id: bundle.id, branchId: scope.branchId }, data: { active: true } });
            }
            return true;
        });
    }

    /** Explicit authorized reset. A replay returns the same receipt or conflicts if its scope is stale. */
    reset(input: ServiceRecordBundleSelection & { resetRequestId: string }, tx?: Prisma.TransactionClient): Promise<ServiceRecordBundleLink> {
        const { resetRequestId } = input;
        if (!bundleCaseId.safeParse(resetRequestId).success) throw changed();
        return this.withSelection(input, 2, tx, async (db, scope, members, phoneHash, now, lifeFacts) => {
            const replay = await db.service_record_link_bundle.findFirst({
                where: { ...scope, resetRequestId }, include: { members: { orderBy: { caseId: "asc" } } },
            });
            if (replay) {
                if (!replay.active || replay.scopeHash !== scopeHash(members) || !matchesSelection(replay, members, phoneHash, now, lifeFacts)) throw changed();
                return linkReceipt(replay);
            }

            // An explicit reset also retires v1 links for the selected, bound cases.
            const caseIds = members.map(({ caseId }) => caseId);
            await db.service_record_token.updateMany({
                where: {
                    branchId: scope.branchId, scheduleId: scope.scheduleId, employeeId: scope.employeeId,
                    serviceRecordCaseId: { in: caseIds }, revokedAt: null,
                },
                data: { active: false, revokedAt: now, accessTokenHash: null, verifiedAt: null },
            });
            await this.retireSelection(db, scope, members, now);
            return linkReceipt(await this.create(db, scope, members, phoneHash, true, resetRequestId));
        });
    }

    /** For explicit subset retirement, including a one-case reset paired with v1 issuance in the caller's transaction. */
    revokeSubset(input: ServiceRecordBundleSelection, tx?: Prisma.TransactionClient): Promise<number> {
        return this.withSelection(input, 1, tx, (db, scope, members, _phoneHash, now) =>
            this.retireSelection(db, scope, members, now));
    }

    private retireSelection(tx: Prisma.TransactionClient, scope: BundleScope, members: MemberVersion[], now: Date) {
        return revokeRecordBundleMembers(tx, {
            branchId: scope.branchId, clientId: scope.clientId, scheduleId: scope.scheduleId, employeeId: scope.employeeId,
            bundle: { scheduleIncarnationId: scope.scheduleIncarnationId },
            OR: members.map(({ caseId, assignmentVersion }) => ({ caseId, assignmentVersion })),
        }, now);
    }

    private async withSelection<T>(
        input: ServiceRecordBundleSelection,
        minimum: number,
        transaction: Prisma.TransactionClient | undefined,
        work: (
            tx: Prisma.TransactionClient, scope: BundleScope, members: BundleMember[], phoneHash: string, now: Date,
            lifeFacts: ReadonlyMap<string, ServiceRecordTokenLifeFacts>,
        ) => Promise<T>,
    ): Promise<T> {
        const parsed = bundleSelection.safeParse(input);
        if (!parsed.success || parsed.data.members.length < minimum) throw changed();
        const { members: selection, expectedPhone, mode, ...scope } = parsed.data;
        const run = async (tx: Prisma.TransactionClient) => {
            // Re-read the source under the same client -> employee -> case -> schedule locks as the SMS path.
            const source = await readRecordLinkGroupSource(tx, scope.branchId, scope.scheduleId, true);
            const now = new Date();
            if (!source || source.scope.clientId !== scope.clientId || source.schedule.incarnationId !== scope.scheduleIncarnationId
                || !canSendRecordLinkGroup(source, mode === "manual", now)) throw changed();
            const selected = new Map(selection.map(member => [member.caseId, member.assignmentVersion]));
            const current = source.members.filter(member => member.employeeId === scope.employeeId
                && selected.get(member.caseId) === member.assignmentVersion);
            const phone = recordLinkPhone(expectedPhone);
            if (!phone || current.length !== selection.length
                || current.some(member => recordLinkPhone(member.employee.phone) !== phone)) throw changed();
            const members = current.map(({ caseId, babyId, assignmentVersion, endDate }) => {
                const expiry = getServiceRecordTokenExpiresAt(endDate ?? source.schedule.endDate);
                const expiresAt = mode === "manual" && expiry <= now ? new Date(now.getTime() + 86_400_000) : expiry;
                return { caseId, babyId, assignmentVersion, expiresAt };
            });
            if (members.some(member => isServiceRecordTokenPastLife(member, source.caseLifeFacts.get(member.caseId), now.getTime()))) {
                throw changed();
            }
            return work(tx, scope, members, credentialHash(phone), now, source.caseLifeFacts);
        };
        return transaction ? run(transaction) : this.prisma.$transaction(run);
    }

    private async lockOverlappingBundles(tx: Prisma.TransactionClient, scope: BundleScope, members: MemberVersion[]) {
        const where: Prisma.service_record_link_bundleWhereInput = {
            ...scope, revokedAt: null,
            members: { some: { revokedAt: null, OR: members.map(({ caseId, assignmentVersion }) => ({ caseId, assignmentVersion })) } },
        };
        const candidates = await tx.service_record_link_bundle.findMany({ where, select: { id: true } });
        await lockRecordBundleCredentials(tx, candidates.map(({ id }) => id));
        return tx.service_record_link_bundle.findMany({
            where, include: { members: { orderBy: { caseId: "asc" } } },
            orderBy: [{ active: "desc" }, { createdAt: "desc" }, { id: "desc" }],
        });
    }

    /** A one-case ordinary send must not issue around a locked multi-case link. */
    async hasLockedMember(tx: Prisma.TransactionClient, scope: BundleScope, caseId: string): Promise<boolean> {
        const { scheduleIncarnationId, ...owner } = scope;
        return Boolean(await tx.service_record_link_bundle_member.findFirst({
            where: {
                ...owner, caseId, revokedAt: null,
                assignment: { activeOwner: true, endedAt: null, teamSlot: { active: true } },
                bundle: {
                    scheduleIncarnationId, active: true, revokedAt: null,
                    OR: [{ lockedAt: { not: null } }, { failedAttempts: { gte: SERVICE_RECORD_PHONE_CHALLENGE_MAX_FAILED_ATTEMPTS } }],
                },
            },
            select: { bundleId: true },
        }));
    }

    private async assertChallengeAvailable(
        tx: Prisma.TransactionClient, scope: BundleScope, members: MemberVersion[], bundles: BundleWithMembers[],
    ) {
        if (bundles.some(isPhoneChallengeLocked) || await this.hasLockedV1(tx, scope, members.map(({ caseId }) => caseId))) throw changed();
    }

    private async hasLockedV1(tx: Prisma.TransactionClient, scope: BundleScope, caseIds: string[]) {
        return Boolean(await tx.service_record_token.findFirst({
            where: {
                branchId: scope.branchId, scheduleId: scope.scheduleId, employeeId: scope.employeeId, active: true, revokedAt: null,
                serviceRecordCaseId: { in: caseIds },
                OR: [{ lockedAt: { not: null } }, { failedAttempts: { gte: SERVICE_RECORD_PHONE_CHALLENGE_MAX_FAILED_ATTEMPTS } }],
            },
            select: { id: true },
        }));
    }

    private create(
        tx: Prisma.TransactionClient, scope: BundleScope, members: BundleMember[], expectedPhoneHash: string,
        active: boolean, resetRequestId?: string,
    ) {
        return tx.service_record_link_bundle.create({
            data: {
                ...scope,
                scopeHash: scopeHash(members), resetRequestId, expectedPhoneHash, active,
                linkToken: SERVICE_RECORD_BUNDLE_TOKEN_PREFIX + randomBytes(26).toString("base64url"),
                members: { createMany: { data: members } },
            },
            include: { members: { orderBy: { caseId: "asc" } } },
        });
    }

    async linkTokenExists(linkToken: string): Promise<boolean> {
        return Boolean(await this.findByLink(this.prisma, linkToken));
    }

    /** Reminders reuse one issued link only if it can open every still-open case in the unit. */
    async findReminderLink(
        tx: Prisma.TransactionClient,
        scope: Omit<BundleScope, "scheduleIncarnationId">,
        phone: string,
        caseIds: readonly string[],
        now: Date,
    ): Promise<string | null> {
        const candidates = await tx.service_record_link_bundle.findMany({
            where: { ...scope, active: true, revokedAt: null, lockedAt: null, expectedPhoneHash: credentialHash(phone) },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        });
        for (const bundle of candidates) {
            if (!isBundleLinkToken(bundle.linkToken)) continue;
            const { contexts } = await this.currentContexts(tx, bundle, now);
            const allowed = new Map(contexts.map(ctx => [ctx.serviceRecordCaseId, ctx.bundle.assignmentVersion]));
            if (!caseIds.every(caseId => allowed.has(caseId))) continue;
            const { scheduleIncarnationId } = bundle;
            const [lockedBundle, lockedIndividual] = await Promise.all([
                tx.service_record_link_bundle_member.findFirst({
                    where: {
                        ...scope, revokedAt: null,
                        OR: [...allowed].map(([caseId, assignmentVersion]) => ({ caseId, assignmentVersion })),
                        bundle: { scheduleIncarnationId, revokedAt: null, OR: [
                            { lockedAt: { not: null } }, { failedAttempts: { gte: SERVICE_RECORD_PHONE_CHALLENGE_MAX_FAILED_ATTEMPTS } },
                        ] },
                    },
                    select: { bundleId: true },
                }),
                this.hasLockedV1(tx, { ...scope, scheduleIncarnationId }, [...allowed.keys()]),
            ]);
            if (!lockedBundle && !lockedIndividual) return bundle.linkToken;
        }
        return null;
    }

    async resolveLink(linkToken: string): Promise<{ kind: "bundle" } | null> {
        if (!isBundleLinkToken(linkToken)) return null;
        return this.prisma.$transaction(async tx => {
            const bundle = await this.findByLink(tx, linkToken);
            if (!bundle) return null;
            const { contexts } = await this.inBranch(bundle, () => this.currentContexts(tx, bundle, new Date()));
            return contexts.length ? { kind: "bundle" } : null;
        }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    }

    async verifyPhoneAndMintAccess(linkToken: string, phone: string): Promise<VerifyPhoneResult> {
        if (!isBundleLinkToken(linkToken)) return failed;
        return this.prisma.$transaction(async tx => {
            const candidate = await this.findByLink(tx, linkToken);
            if (!candidate) return failed;
            return this.inBranch(candidate, async () => {
                const { id, branchId, clientId, scheduleId, scheduleIncarnationId, employeeId } = candidate;
                await lockServiceRecordWriteSet(tx, { branchId, clientId, scheduleIds: [scheduleId], employeeIds: [employeeId] });
                const selection = await tx.service_record_link_bundle_member.findMany({
                    where: { bundleId: id, revokedAt: null },
                    select: { caseId: true, assignmentVersion: true },
                });
                const scope = { branchId, clientId, scheduleId, scheduleIncarnationId, employeeId };
                const overlapping = await this.lockOverlappingBundles(tx, scope, selection);
                const bundle = overlapping.find(record => record.id === id && record.linkToken === linkToken);
                if (!bundle) return failed;

                const now = new Date();
                const { contexts } = await this.currentContexts(tx, bundle, now);
                if (!contexts.length) return failed;
                const allowed = new Map(contexts.map(ctx => [ctx.serviceRecordCaseId, ctx.bundle.assignmentVersion]));
                const relevant = overlapping.filter(record => record.members.some(member =>
                    !member.revokedAt && allowed.get(member.caseId) === member.assignmentVersion));
                if (relevant.some(isPhoneChallengeLocked) || await this.hasLockedV1(tx, scope, [...allowed.keys()])) return failed;
                const inWindow = (record: BundleWithMembers) => record.challengeWindowStartedAt
                    && now.getTime() - record.challengeWindowStartedAt.getTime() < SERVICE_RECORD_PHONE_CHALLENGE_WINDOW_MS;
                const attemptCount = relevant.reduce((sum, record) => sum + (inWindow(record) ? record.failedAttempts : 0), 0);
                const submitted = typeof phone === "string" && phone.length <= 64 ? recordLinkPhone(phone) : null;
                if (attemptCount >= SERVICE_RECORD_PHONE_CHALLENGE_MAX_FAILED_ATTEMPTS
                    || !submitted || credentialHash(submitted) !== bundle.expectedPhoneHash) {
                    const locked = attemptCount + 1 >= SERVICE_RECORD_PHONE_CHALLENGE_MAX_FAILED_ATTEMPTS;
                    const failedAttempts = (inWindow(bundle) ? bundle.failedAttempts : 0) + 1;
                    await tx.service_record_link_bundle.update({
                        where: { id, branchId },
                        data: {
                            failedAttempts, challengeWindowStartedAt: inWindow(bundle) ? bundle.challengeWindowStartedAt : now,
                            ...(locked ? { lockedAt: now, accessTokenHash: null, verifiedAt: null } : {}),
                        },
                    });
                    this.emit(bundle, locked ? "challenge_locked" : "challenge_failed", failedAttempts);
                    return failed;
                }

                const accessToken = BUNDLE_ACCESS_TOKEN_PREFIX + randomBytes(32).toString("base64url");
                await tx.service_record_link_bundle.update({
                    where: { id, branchId },
                    data: {
                        accessTokenHash: credentialHash(accessToken), verifiedAt: now,
                        failedAttempts: 0, challengeWindowStartedAt: null,
                    },
                });
                this.emit(bundle, "challenge_succeeded", bundle.failedAttempts);
                return { ok: true, accessToken };
            });
        });
    }

    async resolveAccessContexts(accessToken: string, linkToken: string, caseId?: string): Promise<ServiceRecordTokenContext[]> {
        if (!isBundleAccessToken(accessToken) || !isBundleLinkToken(linkToken)
            || (caseId !== undefined && !bundleCaseId.safeParse(caseId).success)) return [];
        return this.prisma.$transaction(async tx => {
            const bundle = await this.findByLink(tx, linkToken);
            if (!bundle?.verifiedAt || bundle.accessTokenHash !== credentialHash(accessToken)) return [];
            const { contexts } = await this.inBranch(bundle, () => this.currentContexts(tx, bundle, new Date(), caseId));
            return contexts;
        }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
    }

    /** The entry service already holds the client, employee and selected case locks. */
    async currentEmployeeForWrite(tx: Prisma.TransactionClient, ctx: ServiceRecordTokenContext, caseId: string) {
        if (!ctx.bundle || !ctx.accessTokenHash || ctx.serviceRecordCaseId !== caseId
            || !bundleCaseId.safeParse(caseId).success || !bundleCaseId.safeParse(ctx.tokenId).success) return null;
        await lockEmployeeSchedulesForWrite(tx, ctx.branchId, [ctx.scheduleId]);
        await lockRecordBundleCredentials(tx, [ctx.tokenId]);
        const bundle = await tx.service_record_link_bundle.findFirst({
            where: { id: ctx.tokenId, branchId: ctx.branchId, scheduleId: ctx.scheduleId, employeeId: ctx.employeeId },
        });
        if (!bundle?.verifiedAt || bundle.accessTokenHash !== ctx.accessTokenHash
            || credentialHash(bundle.linkToken) !== ctx.bundle.linkTokenHash) return null;
        const { contexts, employeeName } = await this.currentContexts(tx, bundle, new Date(), caseId);
        const current = contexts[0];
        return current?.babyId === ctx.babyId && current?.bundle?.assignmentVersion === ctx.bundle.assignmentVersion && employeeName !== undefined
            ? { name: employeeName } : null;
    }

    private async findByLink(tx: Prisma.TransactionClient, linkToken: string) {
        if (!isBundleLinkToken(linkToken)) return null;
        const bundle = await this.lookupPublicLink(tx, linkToken);
        return bundle?.linkToken === linkToken ? bundle : null;
    }

    private inBranch<T>(bundle: BundleScope, work: () => Promise<T>) {
        return tenantContextStore.run({ origin: "http", branchId: bundle.branchId }, work);
    }

    /** One current authority predicate for challenge, list, single-case read, and write recheck. */
    private async currentContexts(tx: Prisma.TransactionClient, bundle: service_record_link_bundle, now: Date, caseId?: string) {
        const contexts: CurrentBundleContext[] = [];
        if (!bundle.active || bundle.revokedAt || isPhoneChallengeLocked(bundle)) return { contexts };
        const { branchId, clientId, scheduleId, employeeId } = bundle;
        const scope = { branchId, clientId };
        const schedule = await tx.employee_schedule.findFirst({
            where: { id: scheduleId, ...scope, replaced: false, incarnationId: bundle.scheduleIncarnationId,
                client: { deletedAt: null, fetalConfirmation: "CONFIRMED" } },
            select: { terminatedAt: true, client: { select: { serviceStatus: true, endDate: true } } },
        });
        if (!schedule || schedule.client.serviceStatus === "pre_booking") return { contexts };
        if (schedule.client.serviceStatus === "terminated") {
            const state = await readLatestTerminationState(tx, scope);
            const window = state?.requested.window;
            if (!isRecordWindowOpen(state, now) || window?.scheduleId !== scheduleId || !window.employeeIds.includes(employeeId)) return { contexts };
        } else {
            if (schedule.terminatedAt) return { contexts };
            const current = await tx.employee_schedule.findFirst({
                where: { ...scope, replaced: false, terminatedAt: null },
                orderBy: { id: "desc" }, select: { id: true },
            });
            if (current?.id !== scheduleId) return { contexts };
        }

        const employee = await tx.employee.findFirst({
            where: { branchId, id: employeeId, deletedAt: null }, select: { name: true, phone: true },
        });
        const phone = recordLinkPhone(employee?.phone);
        if (!employee || !phone || credentialHash(phone) !== bundle.expectedPhoneHash) return { contexts };

        const members = await tx.service_record_link_bundle_member.findMany({
            where: {
                bundleId: bundle.id, ...scope, scheduleId, employeeId, caseId, revokedAt: null,
                recordCase: { finalizedAt: null, baby: { active: true } },
                assignment: { activeOwner: true, endedAt: null, teamSlot: { active: true } },
            },
            select: {
                caseId: true, babyId: true, assignmentVersion: true, expiresAt: true,
                recordCase: { select: { status: true, completedAt: true, finalizedAt: true, babyId: true } },
            },
        });
        if (!members.length) return { contexts };
        const babies = await tx.client_baby.findMany({
            where: { ...scope, active: true }, orderBy: [{ ordinal: "asc" }, { id: "asc" }], select: { id: true },
        });
        const rank = new Map(babies.map(({ id }, index) => [id, index + 1]));
        const linkTokenHash = credentialHash(bundle.linkToken);
        for (const member of members) {
            const babyRank = rank.get(member.babyId);
            if (!babyRank) continue;
            const facts = serviceRecordTokenLifeFacts({ ...member.recordCase, baby: { active: true } }, schedule.client);
            if (isServiceRecordTokenPastLife(member, facts, now.getTime())) continue;
            contexts.push({
                tokenId: bundle.id, branchId, scheduleId, employeeId, serviceRecordCaseId: member.caseId,
                babyId: member.babyId, babyRank, babyCount: babies.length, employeeName: employee.name,
                accessTokenHash: bundle.accessTokenHash ?? undefined,
                bundle: { linkTokenHash, assignmentVersion: member.assignmentVersion },
            });
        }
        contexts.sort((left, right) => left.babyRank - right.babyRank);
        return { contexts, employeeName: employee.name };
    }

    private emit(
        bundle: service_record_link_bundle,
        outcome: "challenge_failed" | "challenge_locked" | "challenge_succeeded",
        failedAttempts: number,
    ) {
        this.securityEvents?.emit({
            outcome, tokenId: bundle.id, branchId: bundle.branchId, scheduleId: bundle.scheduleId,
            employeeId: bundle.employeeId, failedAttempts,
        });
    }
}
