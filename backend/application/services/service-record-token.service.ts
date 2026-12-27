import {
    BACKFILLED_SCALAR_LINK_PREFIX, GROUP_RECORD_LINK_PREFIX, readBackfilledLinkPolicy,
} from "application/policies/baby-record-provenance.policy";
import { BadRequestException, ConflictException, Injectable, Optional } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash, randomBytes } from "crypto";
import { lockClientForScheduleWrite } from "application/policies/employee-schedule-invariants.policy";
import {
    FINALIZED_SERVICE_RECORD_CASE_STATUSES,
    REVIEW_SERVICE_RECORD_CASE_STATUSES,
} from "domain/repositories/client-record-completion";
import { clientRecordCompletionRuleApplies } from "domain/value-objects/service-status.vo";
import { readClientRecordCompletionLatch } from "infrastructure/database/utils/client-service-record-completion-latch";
import { isRecordWindowOpen, readLatestTerminationState } from "infrastructure/database/utils/client-termination-latch";
import { PrismaService } from "infrastructure/database/prisma.service";
import { runSystemScope } from "infrastructure/tenant/run-system-scope";
import { tenantContextStore } from "infrastructure/tenant/tenant-context.store";

import { ServiceRecordSecurityEventService } from "./service-record-security-event.service";
import { resolveServiceRecordCaseTarget, type ServiceRecordCaseTarget } from "./service-record-case-target";
import { codeOnlyProblemBody, problemBody } from "application/utils/problem-bodies";
import {
    BUNDLE_ACCESS_TOKEN_PREFIX, bundleCaseId, isBundleLinkToken, SERVICE_RECORD_PHONE_CHALLENGE_MAX_FAILED_ATTEMPTS,
    SERVICE_RECORD_PHONE_CHALLENGE_WINDOW_MS, revokeRecordBundleMembers, setRecordBundleMemberExpiry,
} from "application/policies/service-record-link-bundle.policy";
import { SERVICE_RECORD_BUNDLE_TOKEN_PREFIX } from "../../vendor/shared-agent/message/service-record-links";
import { ServiceRecordLinkBundleService } from "./service-record-link-bundle.service";

export { SERVICE_RECORD_PHONE_CHALLENGE_MAX_FAILED_ATTEMPTS, SERVICE_RECORD_PHONE_CHALLENGE_WINDOW_MS };

/** The state of a token's record case and client that decides whether the link outlives `expires_at`. */
export interface ServiceRecordTokenLifeFacts {
    case: {
        status: string;
        completedAt: Date | null;
        finalizedAt: Date | null;
        babyId: string | null;
        /** Whether the case's baby is active; ignored for a case with no baby. */
        babyActive: boolean;
    };
    clientEndDate: Date | null;
    clientTerminated: boolean;
}

const finalizedCaseStatuses = new Set<string>(FINALIZED_SERVICE_RECORD_CASE_STATUSES);
const reviewCaseStatuses = new Set<string>(REVIEW_SERVICE_RECORD_CASE_STATUSES);

/** Facts of one case row and its client, as read from the database. */
export function serviceRecordTokenLifeFacts(
    record: {
        status: string;
        completedAt: Date | null;
        finalizedAt: Date | null;
        babyId: string | null;
        baby?: { active: boolean } | null;
    },
    client: { endDate: Date | null; serviceStatus: string | null } | null | undefined,
): ServiceRecordTokenLifeFacts {
    return {
        case: {
            status: record.status,
            completedAt: record.completedAt,
            finalizedAt: record.finalizedAt,
            babyId: record.babyId,
            babyActive: record.baby?.active === true,
        },
        clientEndDate: client?.endDate ?? null,
        clientTerminated: client?.serviceStatus === "terminated",
    };
}

/**
 * Is this token past its life? A token lives until `expiresAt`, and beyond it
 * for as long as its record case is open and countable (the meaning of
 * `openServiceRecordCaseWhere` with `countableServiceRecordCaseWhere`), the
 * client is under the record-completion rule and the client is not
 * terminated. Without facts the plain `expiresAt` comparison applies. Every
 * other refusal (inactive, revoked, locked, replaced schedule, phone
 * verification, date window) is checked elsewhere and is not touched here.
 */
export function isServiceRecordTokenPastLife(
    token: { expiresAt: Date },
    facts: ServiceRecordTokenLifeFacts | null | undefined,
    now: number = Date.now(),
): boolean {
    if (token.expiresAt.getTime() > now) return false;
    return !keepsServiceRecordTokenAlive(facts);
}

/** True when the record rule, not the clock, keeps a token alive. */
export function keepsServiceRecordTokenAlive(facts: ServiceRecordTokenLifeFacts | null | undefined): boolean {
    if (!facts || facts.clientTerminated || !clientRecordCompletionRuleApplies(facts.clientEndDate)) return false;
    const { status, completedAt, finalizedAt, babyId, babyActive } = facts.case;
    return !reviewCaseStatuses.has(status) && (babyId === null || babyActive)
        && completedAt === null && finalizedAt === null && !finalizedCaseStatuses.has(status);
}

/**
 * Read the facts of a token's case. A token with no case id (an older
 * single-baby link) belongs to the client's single record case, resolved as
 * `credentialScope` resolves it; no case is guessed for a household with more.
 */
export async function loadServiceRecordTokenLifeFacts(
    db: Prisma.TransactionClient,
    token: { branchId: string; scheduleId: number; serviceRecordCaseId: string | null },
): Promise<ServiceRecordTokenLifeFacts | null> {
    const { branchId, scheduleId } = token;
    return tenantContextStore.run({ origin: "http", branchId }, async () => {
        const schedule = await db.employee_schedule.findFirst({ where: { id: scheduleId, branchId }, select: { clientId: true } });
        if (!schedule) return null;
        const { clientId } = schedule;
        let caseId = token.serviceRecordCaseId;
        if (!caseId) {
            const singleton = await resolveServiceRecordCaseTarget(db, { branchId, clientId });
            if (singleton.kind !== "resolved") return null;
            caseId = singleton.caseId;
        }
        const record = await db.service_record_case.findFirst({
            where: { id: caseId, branchId, clientId },
            select: {
                status: true, completedAt: true, finalizedAt: true, babyId: true,
                baby: { select: { active: true } },
                client: { select: { endDate: true, serviceStatus: true } },
            },
        });
        return record ? serviceRecordTokenLifeFacts(record, record.client) : null;
    });
}

/** `isServiceRecordTokenPastLife`, reading the case state only when the clock has run out. */
export async function isServiceRecordTokenPastLifeIn(
    db: Prisma.TransactionClient,
    token: { branchId: string; scheduleId: number; serviceRecordCaseId: string | null; expiresAt: Date },
    now: number = Date.now(),
): Promise<boolean> {
    if (token.expiresAt.getTime() > now) return false;
    return isServiceRecordTokenPastLife(token, await loadServiceRecordTokenLifeFacts(db, token), now);
}

/**
 * Whether a token row may still authorise a caregiver write. Shared by
 * `resolveAccess` (request guard) and the entry service's in-transaction
 * re-check so the two cannot drift apart. `lifeFacts` carries the record state
 * that keeps a token alive past `expiresAt`; without it the clock decides.
 */
export function isServiceRecordAccessTokenUsable(
    record: {
        active: boolean;
        revokedAt: Date | null;
        verifiedAt: Date | null;
        lockedAt: Date | null;
        failedAttempts: number;
        expiresAt: Date;
    },
    now: number = Date.now(),
    lifeFacts?: ServiceRecordTokenLifeFacts | null,
): boolean {
    return record.active
        && !record.revokedAt
        && Boolean(record.verifiedAt)
        && !record.lockedAt
        && record.failedAttempts < SERVICE_RECORD_PHONE_CHALLENGE_MAX_FAILED_ATTEMPTS
        && !isServiceRecordTokenPastLife(record, lifeFacts, now);
}

/** Resolved context attached to a request after the access token is validated. */
export interface ServiceRecordTokenContext {
    tokenId: string;
    branchId: string;
    scheduleId: number;
    employeeId: number;
    serviceRecordCaseId?: string | null;
    babyId?: string | null;
    babyRank?: number | null;
    babyCount?: number | null;
    employeeName?: string;
    /** Internal proof that the verified session did not rotate before a write. */
    accessTokenHash?: string;
    /** Internal binding between a v2 session, the exact form link and assignment generation. */
    bundle?: { linkTokenHash: string; assignmentVersion: number };
}

export type VerifyPhoneResult =
    | { ok: true; accessToken: string }
    | { ok: false; reason: "verification_failed" };


interface ServiceRecordLinkTokenParams {
    branchId: string;
    scheduleId: number;
    employeeId: number;
    serviceRecordCaseId?: string | null;
    expectedPhone: string;
    expiresAt: Date;
    resetChallenge?: boolean;
    grouped?: boolean;
    taskAutomation?: boolean;
}

/** A change in caregiver history leaves an unbound case for explicit adoption. */
export async function hasConflictingUnboundCaseHistory(
    db: Prisma.TransactionClient,
    { branchId, clientId, scheduleId, employeeId, babyId }: {
        branchId: string; clientId: number; scheduleId: number; employeeId: number; babyId: string;
    },
): Promise<boolean> {
    const conflictingAssignment = await db.service_record_baby_assignment.findFirst({
        where: { branchId, clientId, OR: [{ employeeId: { not: employeeId } }, { babyId: { not: babyId } }] },
        select: { id: true },
    });
    if (conflictingAssignment) return true;

    // The first configured allocation may have no outgoing baby owners.
    // Other schedules still carry that legacy caregiver history.
    return Boolean(await db.employee_schedule.findFirst({
        where: { branchId, clientId, id: { not: scheduleId }, primaryEmployeeId: { not: employeeId } },
        select: { id: true },
    }));
}

/** Keep both unauthenticated link lookups at the existing system-scope boundary. */
export function createServiceRecordLinkBundleService(prisma: PrismaService, securityEvents?: ServiceRecordSecurityEventService) {
    return new ServiceRecordLinkBundleService(prisma, async (tx, linkToken) => {
        if (!isBundleLinkToken(linkToken)) return null;
        return runSystemScope(() => tx.service_record_link_bundle.findUnique({ where: { linkToken } }));
    }, securityEvents);
}

/**
 * No-login per-assignment service-record access (BJJ-247).
 * Two secrets per token row:
 *   - link token: carried in the SMS URL (possession). Stored plaintext so the issued
 *     form URL can be recovered from the database when needed; only reaches the phone challenge.
 *   - access token: minted after a correct phone number (knowledge). Grants the service-record endpoints
 *     until expiresAt (= midnight KST after schedule.endDate).
 * The access token and expected phone remain sha256 hashes. `linkTokenHash` retains its
 * legacy Prisma/database name even though newly issued form-link values are plaintext.
 */
@Injectable()
export class ServiceRecordTokenService {
    constructor(
        private readonly prismaService: PrismaService,
        @Optional() private readonly securityEventService?: ServiceRecordSecurityEventService,
        @Optional() private readonly bundleService?: ServiceRecordLinkBundleService,
    ) {}

    private hash(value: string): string {
        return createHash("sha256").update(value).digest("hex");
    }

    /** Strip everything but digits so "010-1234-5678" and "01012345678" compare equal. */
    private normalizePhone(phone: string): string {
        return (phone ?? "").replace(/\D/g, "");
    }

    private async currentProvider(
        record: Pick<ServiceRecordLinkTokenParams, "branchId" | "scheduleId" | "employeeId" | "serviceRecordCaseId">,
        db: Prisma.TransactionClient,
        options: { lockCase?: boolean; throwOnFinalized?: boolean; terminationWindow?: { now: Date } } = {},
    ) {
        return tenantContextStore.run({ origin: "http", branchId: record.branchId }, async () => {
            const { branchId, scheduleId, employeeId } = record;
            const original = await db.employee_schedule.findFirst({
                where: { id: scheduleId, branchId },
                select: { clientId: true },
            });
            if (!original) return null;
            const { clientId } = original;
            // Allocation and entry writes take the client lock before the case
            // and token. Re-read the authority after waiting on these locks.
            if (options.lockCase) {
                await db.$executeRaw(Prisma.sql`
                    SELECT id FROM client WHERE id = ${clientId} AND branch_id = ${branchId}::uuid FOR UPDATE
                `);
                await db.$executeRaw(Prisma.sql`
                    SELECT id FROM employee WHERE id = ${employeeId} AND branch_id = ${branchId}::uuid FOR SHARE
                `);
            }
            const target = await resolveServiceRecordCaseTarget(db, {
                branchId, clientId, caseId: record.serviceRecordCaseId ?? undefined,
            });
            if (target.kind !== "resolved") return null;
            const { caseId, babyId } = target;
            if (babyId === null && record.serviceRecordCaseId) {
                const singleton = await resolveServiceRecordCaseTarget(db, { branchId, clientId });
                if (singleton.kind !== "resolved" || singleton.caseId !== caseId) return null;
            }

            if (options.lockCase) {
                await db.$executeRaw(Prisma.sql`
                    SELECT id FROM service_record_case
                    WHERE branch_id = ${branchId}::uuid AND client_id = ${clientId} AND id = ${caseId}::uuid
                    FOR SHARE
                `);
            }
            const serviceCase = await db.service_record_case.findFirst({
                where: { id: caseId, branchId, clientId },
                select: { finalizedAt: true },
            });
            if (!serviceCase) return null;
            if (serviceCase.finalizedAt) {
                if (options.throwOnFinalized) {
                    throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                        pointer: "/scheduleId",
                        code: "INVALID_VALUE",
                        detail: "최종 확정된 제공기록지는 링크를 다시 발급할 수 없습니다.",
                        location: "body",
                    }));
                }
                return null;
            }

            const select = {
                id: true, incarnationId: true, primaryEmployeeId: true,
                client: { select: { serviceStatus: true, fetalConfirmation: true } },
            } as const;
            let current = await db.employee_schedule.findFirst({
                where: {
                    clientId, branchId, replaced: false, terminatedAt: null,
                    client: { branchId, deletedAt: null },
                },
                orderBy: { id: "desc" },
                select,
            });
            if (!current || current.id !== scheduleId || current.client.serviceStatus === "terminated") {
                if (!options.terminationWindow) return null;
                const client = current?.client ?? await db.client.findFirst({
                    where: { id: clientId, branchId, deletedAt: null },
                    select: { serviceStatus: true },
                });
                if (client?.serviceStatus !== "terminated") return null;
                const state = await readLatestTerminationState(db, { branchId, clientId });
                const window = state?.requested.window;
                if (!isRecordWindowOpen(state, options.terminationWindow.now)
                    || window?.scheduleId !== scheduleId || !window.employeeIds.includes(employeeId)) return null;
                current = await db.employee_schedule.findFirst({
                    where: { id: scheduleId, clientId, branchId, replaced: false, client: { branchId, deletedAt: null, serviceStatus: "terminated" } },
                    select,
                });
                if (!current) return null;
            }

            let employee: { name: string; phone: string | null } | null;
            if (babyId) {
                employee = (await db.service_record_baby_assignment.findFirst({
                    where: {
                        branchId, clientId, scheduleId, babyId, employeeId,
                        activeOwner: true, endedAt: null, teamSlot: { active: true },
                        employee: { branchId, deletedAt: null },
                    },
                    select: { employee: { select: { name: true, phone: true } } },
                }))?.employee ?? null;
            } else {
                if (current.primaryEmployeeId !== employeeId) return null;
                const { babyCount } = target;
                if (babyCount !== null) {
                    if (babyCount !== 1) return null;
                    const [owner, otherOwner] = await db.service_record_baby_assignment.findMany({
                        where: {
                            branchId, clientId, scheduleId, activeOwner: true, endedAt: null,
                            baby: { active: true }, teamSlot: { active: true },
                        },
                        select: { babyId: true, employeeId: true },
                        take: 2,
                    });
                    if (!owner || otherOwner || owner.employeeId !== employeeId
                        || await hasConflictingUnboundCaseHistory(db, { branchId, clientId, scheduleId, employeeId, babyId: owner.babyId })) {
                        return null;
                    }
                }
                employee = await db.employee.findFirst({
                    where: { id: employeeId, branchId, deletedAt: null },
                    select: { name: true, phone: true },
                });
            }
            const phone = this.normalizePhone(employee?.phone ?? "");
            return employee && phone ? {
                target, clientId, scheduleIncarnationId: current.incarnationId, employeeName: employee.name, phoneHash: this.hash(phone),
                configured: current.client.fetalConfirmation === "CONFIRMED",
            } : null;
        });
    }

    private async credentialScope(
        tx: Prisma.TransactionClient,
        params: ServiceRecordLinkTokenParams,
        current: { clientId: number; target: Extract<ServiceRecordCaseTarget, { kind: "resolved" }>; configured: boolean },
    ): Promise<Prisma.service_record_tokenWhereInput> {
        const { branchId, scheduleId, employeeId } = params;
        const explicitCase = { serviceRecordCaseId: current.target.caseId };
        const singleton = params.serviceRecordCaseId
            ? await resolveServiceRecordCaseTarget(tx, { branchId, clientId: current.clientId })
            : current.target;
        return {
            branchId, scheduleId, employeeId, revokedAt: null,
            ...(params.grouped
                ? { linkTokenHash: { startsWith: GROUP_RECORD_LINK_PREFIX } }
                : current.configured ? { NOT: { linkTokenHash: { startsWith: GROUP_RECORD_LINK_PREFIX } } } : {}),
            ...(singleton.kind === "resolved" && singleton.caseId === current.target.caseId
                ? { OR: [explicitCase, { serviceRecordCaseId: null }] }
                : explicitCase),
        };
    }

    private async usesBackfilledScalarCredential(
        tx: Prisma.TransactionClient,
        params: ServiceRecordLinkTokenParams,
        current: NonNullable<Awaited<ReturnType<ServiceRecordTokenService["currentProvider"]>>>,
    ) {
        if (!current.configured) return false;
        if (!params.grouped && !params.taskAutomation) {
            const historical = await readBackfilledLinkPolicy(tx, { branchId: params.branchId, clientId: current.clientId });
            if (historical?.caseId === current.target.caseId
                && historical.scheduleId === params.scheduleId && historical.employeeId === params.employeeId) {
                if (!historical.scalarAllowed) throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_WRITE_TARGET_CHANGED"));
                return true;
            }
        }
        return false;
    }

    private async retireBackfilledScalarLinks(
        tx: Prisma.TransactionClient,
        params: ServiceRecordLinkTokenParams,
        current: { clientId: number; target: Extract<ServiceRecordCaseTarget, { kind: "resolved" }> },
        groupScope: Prisma.service_record_tokenWhereInput,
        checkChallenge = false,
    ) {
        const { branchId, scheduleId, employeeId } = params;
        const historical = await readBackfilledLinkPolicy(tx, { branchId, clientId: current.clientId });
        if (historical?.caseId !== current.target.caseId
            || historical.scheduleId !== scheduleId || historical.employeeId !== employeeId) return;

        // A grouped prepare already leaves durable group provenance. Use the
        // historical tuple and token provenance even when scalar writes are fenced.
        const where: Prisma.service_record_tokenWhereInput = {
            ...groupScope,
            linkTokenHash: { not: { startsWith: GROUP_RECORD_LINK_PREFIX } },
            AND: [{ OR: [
                { createdAt: { lt: historical.backfilledAt } },
                { linkTokenHash: { startsWith: BACKFILLED_SCALAR_LINK_PREFIX } },
            ] }],
        };
        if (checkChallenge && await tx.service_record_token.findFirst({ where: { ...where, active: true }, select: { id: true } })) {
            const activeRows = await this.lockActiveRowsForAssignment(tx, params, current.target.caseId, Boolean(groupScope.OR));
            if (activeRows.some(row => row.lockedAt || row.failedAttempts >= SERVICE_RECORD_PHONE_CHALLENGE_MAX_FAILED_ATTEMPTS)) {
                throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_WRITE_TARGET_CHANGED"));
            }
        }
        // Retire the previous URL and its verified session before promotion.
        // The database also permits just one active token bound to each case.
        await tx.service_record_token.updateMany({
            where,
            data: { active: false, revokedAt: new Date(), accessTokenHash: null, verifiedAt: null },
        });
    }

    private async hasLockedBundleMember(
        tx: Prisma.TransactionClient,
        { branchId, scheduleId, employeeId }: ServiceRecordLinkTokenParams,
        current: NonNullable<Awaited<ReturnType<ServiceRecordTokenService["currentProvider"]>>>,
    ): Promise<boolean> {
        if (!this.bundleService || !current.target.babyId) return false;
        return this.bundleService.hasLockedMember(tx, {
            branchId, clientId: current.clientId, scheduleId, scheduleIncarnationId: current.scheduleIncarnationId, employeeId,
        }, current.target.caseId);
    }

    /** A link stays with its case and employee for the lifetime of the credential. */
    async issueLink(params: ServiceRecordLinkTokenParams, transaction?: Prisma.TransactionClient): Promise<{ linkToken: string }> {
        return this.persistLink(params, true, transaction);
    }

    private async persistLink(params: ServiceRecordLinkTokenParams, activate: boolean, transaction?: Prisma.TransactionClient): Promise<{ linkToken: string }> {
        const persist = async (tx: Prisma.TransactionClient) => {
            const current = await this.currentProvider(params, tx, { lockCase: true, throwOnFinalized: true });
            if (!current || current.phoneHash !== this.hash(this.normalizePhone(params.expectedPhone))
                || await readClientRecordCompletionLatch(tx, { branchId: params.branchId, clientId: current.clientId })
                || (!params.resetChallenge && await this.hasLockedBundleMember(tx, params, current))) {
                throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_WRITE_TARGET_CHANGED"));
            }

            const historical = await this.usesBackfilledScalarCredential(tx, params, current);
            const scope = await this.credentialScope(tx, params, current);
            if (activate && params.resetChallenge && !params.grouped && current.configured) {
                // A shrunk household can still have an active, bound v1 group token occupying this case.
                await tx.service_record_token.updateMany({
                    where: {
                        branchId: params.branchId, scheduleId: params.scheduleId, employeeId: params.employeeId,
                        serviceRecordCaseId: current.target.caseId, revokedAt: null,
                        linkTokenHash: { startsWith: GROUP_RECORD_LINK_PREFIX },
                    },
                    data: { active: false, revokedAt: new Date(), accessTokenHash: null, verifiedAt: null },
                });
            }
            if (params.grouped && current.configured && activate) {
                await this.retireBackfilledScalarLinks(tx, params, current, scope, !params.resetChallenge);
            }
            const row = await tx.service_record_token.findFirst({
                where: scope,
                orderBy: [{ active: "desc" }, { createdAt: "desc" }, { id: "desc" }],
            });
            if (row) {
                const authenticationChanged = row.expectedPhoneHash !== current.phoneHash;
                const updated = await tx.service_record_token.updateMany({
                    where: { ...scope, id: row.id },
                    data: {
                        expectedPhoneHash: current.phoneHash,
                        expiresAt: params.expiresAt,
                        ...(activate ? { active: true } : {}),
                        ...(authenticationChanged || params.resetChallenge ? {
                            accessTokenHash: null, verifiedAt: null, failedAttempts: 0,
                            challengeWindowStartedAt: null, lockedAt: null,
                        } : {}),
                    },
                });
                if (updated.count === 1) return { linkToken: row.linkTokenHash };
            }

            const prefix = params.grouped ? GROUP_RECORD_LINK_PREFIX : historical ? BACKFILLED_SCALAR_LINK_PREFIX : "efl_";
            const linkToken = `${prefix}${randomBytes(prefix === "efl_" ? 32 : 26).toString("base64url")}`;
            await tx.service_record_token.create({
                data: {
                    branchId: params.branchId, scheduleId: params.scheduleId, employeeId: params.employeeId,
                    serviceRecordCaseId: current.target.caseId, linkTokenHash: linkToken,
                    expectedPhoneHash: current.phoneHash, expiresAt: params.expiresAt, active: activate,
                },
            });
            return { linkToken };
        };
        return transaction ? persist(transaction) : this.prismaService.$transaction(persist);
    }

    async reuseActiveLink(
        params: ServiceRecordLinkTokenParams,
        options: { includeLocked?: boolean } = {},
        transaction?: Prisma.TransactionClient,
    ): Promise<{ linkToken: string } | null> {
        const reuse = async (tx: Prisma.TransactionClient) => {
            const current = await this.currentProvider(params, tx, { lockCase: true });
            if (!current || current.phoneHash !== this.hash(this.normalizePhone(params.expectedPhone))
                || await readClientRecordCompletionLatch(tx, { branchId: params.branchId, clientId: current.clientId })
                || await this.hasLockedBundleMember(tx, params, current)) return null;
            await this.usesBackfilledScalarCredential(tx, params, current);
            const where = {
                ...await this.credentialScope(tx, params, current),
                expectedPhoneHash: current.phoneHash,
                active: true,
                ...(options.includeLocked === false ? { lockedAt: null } : {}),
            };
            const record = await tx.service_record_token.findFirst({
                where, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            });
            if (!record) return null;

            const updated = await tx.service_record_token.updateMany({
                where: { ...where, id: record.id },
                data: { expiresAt: params.expiresAt },
            });
            return updated.count === 1 ? { linkToken: record.linkTokenHash } : null;
        };
        return transaction ? reuse(transaction) : this.prismaService.$transaction(reuse);
    }

    /** Prepare the exact URL shown in the composer without activating it. */
    async prepareLink(params: ServiceRecordLinkTokenParams, transaction?: Prisma.TransactionClient): Promise<{ linkToken: string }> {
        return this.persistLink(params, false, transaction);
    }

    async activatePreparedLink(params: ServiceRecordLinkTokenParams & { linkToken: string }, transaction?: Prisma.TransactionClient): Promise<boolean> {
        const expectedPhoneHash = this.hash(this.normalizePhone(params.expectedPhone));

        const activate = async (tx: Prisma.TransactionClient) => {
            const candidate = await this.findByLinkToken(params.linkToken, tx);
            if (!candidate || candidate.branchId !== params.branchId
                || candidate.scheduleId !== params.scheduleId || candidate.employeeId !== params.employeeId) return false;

            const current = await this.currentProvider(params, tx, { lockCase: true });
            if (!current || current.phoneHash !== expectedPhoneHash
                || await readClientRecordCompletionLatch(tx, { branchId: params.branchId, clientId: current.clientId })
                || await this.hasLockedBundleMember(tx, params, current)) return false;
            await this.usesBackfilledScalarCredential(tx, params, current);
            const scope = await this.credentialScope(tx, params, current);
            const record = await tx.service_record_token.findFirst({
                where: { ...scope, id: candidate.id },
            });
            if (!record || record.expectedPhoneHash !== expectedPhoneHash
                || await isServiceRecordTokenPastLifeIn(tx, record)) return false;

            // Serialize activation with the active challenge without clearing a lock.
            const activeRows = await this.lockActiveRowsForAssignment(tx, record, current.target.caseId, Boolean(scope.OR));
            if (activeRows.some((row) => row.lockedAt || row.failedAttempts >= SERVICE_RECORD_PHONE_CHALLENGE_MAX_FAILED_ATTEMPTS)) return false;
            if (params.grouped && current.configured) {
                await this.retireBackfilledScalarLinks(tx, params, current, scope);
            }
            const updated = await tx.service_record_token.updateMany({
                where: { ...scope, id: record.id, expectedPhoneHash },
                data: { active: true, expiresAt: params.expiresAt },
            });
            if (params.grouped && updated.count !== 1) {
                throw new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_WRITE_TARGET_CHANGED"));
            }
            return updated.count === 1;
        };
        return transaction ? activate(transaction) : this.prismaService.$transaction(activate);
    }

    async resolveLink(linkToken: string) {
        if (typeof linkToken !== "string") return null;
        if (linkToken.startsWith(SERVICE_RECORD_BUNDLE_TOKEN_PREFIX)) {
            return await this.bundleService?.resolveLink(linkToken) ?? null;
        }
        const record = await this.findByLinkToken(linkToken, this.prismaService);
        const now = new Date();
        if (!record?.active || record.revokedAt
            || await isServiceRecordTokenPastLifeIn(this.prismaService, record, now.getTime())) return null;
        const current = await this.currentProvider(record, this.prismaService, { terminationWindow: { now } });
        if (!current) return null;
        const unchangedPhone = record.expectedPhoneHash === current.phoneHash;
        if (unchangedPhone && (record.lockedAt || record.failedAttempts >= SERVICE_RECORD_PHONE_CHALLENGE_MAX_FAILED_ATTEMPTS)) return null;
        return record;
    }

    /** Does a token row exist for this exact link token (any state)? Lets the UI tell a wrong link from an unusable one. */
    async linkTokenExists(linkToken: string): Promise<boolean> {
        if (typeof linkToken !== "string") return false;
        if (linkToken.startsWith(SERVICE_RECORD_BUNDLE_TOKEN_PREFIX)) {
            return await this.bundleService?.linkTokenExists(linkToken) ?? false;
        }
        return Boolean(await this.findByLinkToken(linkToken, this.prismaService));
    }

    /** Resolve form links by their plaintext database value. */
    private async findByLinkToken(linkToken: string, client: Prisma.TransactionClient | PrismaService) {
        return runSystemScope(async () => await client.service_record_token.findUnique({
            where: { linkTokenHash: linkToken },
        }));
    }

    /**
     * Lock the challenge row before reading its attempt state. The fallback keeps
     * unit-test doubles and old adapters compatible; production Prisma always has
     * `$queryRaw`, so concurrent guesses serialize on this row lock.
     */
    private async findAndLockByLinkToken(linkToken: string, tx: Prisma.TransactionClient) {
        const transaction = tx as Prisma.TransactionClient & {
            $queryRaw?: <T>(query: Prisma.Sql) => Promise<T>;
        };
        if (typeof transaction.$queryRaw !== "function") {
            return this.findByLinkToken(linkToken, tx);
        }

        const rows = await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT "id"
            FROM "service_record_token"
            WHERE "link_token_hash" = ${linkToken}
            FOR UPDATE
        `);
        const [row] = rows;
        return row
            ? this.findByLinkToken(linkToken, tx)
            : null;
    }

    private async lockActiveRowsForAssignment(
        tx: Prisma.TransactionClient,
        record: { branchId: string; scheduleId: number; employeeId: number },
        caseId: string,
        allowLegacy: boolean,
    ) {
        const { branchId, scheduleId, employeeId } = record;
        if (typeof tx.$queryRaw !== "function") {
            return tx.service_record_token.findMany({
                where: {
                    branchId, scheduleId, employeeId, active: true, revokedAt: null,
                    OR: [{ serviceRecordCaseId: caseId }, ...(allowLegacy ? [{ serviceRecordCaseId: null }] : [])],
                },
                select: { lockedAt: true, failedAttempts: true },
            });
        }

        return tx.$queryRaw<Array<{ lockedAt: Date | null; failedAttempts: number }>>(Prisma.sql`
            SELECT locked_at AS "lockedAt", failed_attempts AS "failedAttempts"
            FROM service_record_token
            WHERE branch_id = ${branchId}::uuid AND schedule_id = ${scheduleId} AND employee_id = ${employeeId}
              AND (service_record_case_id = ${caseId}::uuid
                   ${allowLegacy ? Prisma.sql`OR service_record_case_id IS NULL` : Prisma.empty})
              AND active = TRUE AND revoked_at IS NULL
            ORDER BY id FOR UPDATE
        `);
    }

    private unavailable(reason: "invalid_token" | "expired" | "locked"): VerifyPhoneResult {
        this.securityEventService?.emit({
            outcome: "challenge_unavailable",
            reason,
        });
        return { ok: false, reason: "verification_failed" };
    }

    private emitChallengeEvent(
        record: {
            id: string;
            branchId: string;
            scheduleId: number;
            employeeId: number;
        },
        outcome: "challenge_failed" | "challenge_locked" | "challenge_succeeded",
        failedAttempts: number,
    ): void {
        this.securityEventService?.emit({
            outcome,
            tokenId: record.id,
            branchId: record.branchId,
            scheduleId: record.scheduleId,
            employeeId: record.employeeId,
            failedAttempts,
        });
    }

    /**
     * Verify a phone number against the link token. On success mint + persist a new access token.
     * Wrong phone numbers consume a finite per-link budget in a fifteen-minute window.
     * The fifth failed guess locks the link until an authenticated admin reissues it.
     *
     * Authentication always uses the current assigned provider's registered phone.
     * Ownership or phone changes invalidate the old access session, including before SMS reissue.
     */
    async verifyPhoneAndMintAccess(linkToken: string, phone: string): Promise<VerifyPhoneResult> {
        if (typeof linkToken !== "string") return this.unavailable("invalid_token");
        if (linkToken.startsWith(SERVICE_RECORD_BUNDLE_TOKEN_PREFIX)) {
            return await this.bundleService?.verifyPhoneAndMintAccess(linkToken, phone)
                ?? this.unavailable("invalid_token");
        }
        const submittedPhoneHash = this.hash(this.normalizePhone(phone));
        return this.prismaService.$transaction(async (tx) => {
            const candidate = await this.findByLinkToken(linkToken, tx);
            if (!candidate) return this.unavailable("invalid_token");
            // Read once after the owning locks have been acquired. Live links
            // keep checking expiry after the challenge row is locked.
            let checkedAt: Date | undefined;
            const nowForCheck = () => checkedAt ??= new Date();
            const current = await this.currentProvider(candidate, tx, {
                lockCase: true, terminationWindow: { get now() { return nowForCheck(); } },
            });
            if (!current) return this.unavailable("invalid_token");
            const record = await this.findAndLockByLinkToken(linkToken, tx);
            if (!record) return this.unavailable("invalid_token");
            return tenantContextStore.run({ origin: "http", branchId: record.branchId }, async (): Promise<VerifyPhoneResult> => {
                const now = nowForCheck();
                if (!record.active || record.revokedAt
                    || record.scheduleId !== candidate.scheduleId || record.employeeId !== candidate.employeeId
                    || record.serviceRecordCaseId !== candidate.serviceRecordCaseId) return this.unavailable("invalid_token");
                if (await isServiceRecordTokenPastLifeIn(tx, record, now.getTime())) return this.unavailable("expired");
                const currentPhoneHash = current.phoneHash;
                if (record.expectedPhoneHash !== currentPhoneHash) {
                    const healed = await tx.service_record_token.update({
                        where: { id: record.id, branchId: record.branchId },
                        data: {
                            expectedPhoneHash: currentPhoneHash, accessTokenHash: null, verifiedAt: null,
                            failedAttempts: 0, challengeWindowStartedAt: null, lockedAt: null,
                        },
                    });
                    Object.assign(record, healed);
                }
                if (record.lockedAt) return this.unavailable("locked");

                let failedAttempts = record.failedAttempts;
                let challengeWindowStartedAt = record.challengeWindowStartedAt;

                // Legacy rows may carry an audit count without the new lock marker. Never
                // let such a row mint access after the finite budget has already been spent.
                if (failedAttempts >= SERVICE_RECORD_PHONE_CHALLENGE_MAX_FAILED_ATTEMPTS) {
                    await tx.service_record_token.update({
                        where: { id: record.id, branchId: record.branchId },
                        data: {
                            lockedAt: now,
                            accessTokenHash: null,
                            verifiedAt: null,
                        },
                    });
                    this.emitChallengeEvent(record, "challenge_locked", failedAttempts);
                    return { ok: false, reason: "verification_failed" };
                }

                if (
                    challengeWindowStartedAt
                    && now.getTime() - challengeWindowStartedAt.getTime() >= SERVICE_RECORD_PHONE_CHALLENGE_WINDOW_MS
                ) {
                    failedAttempts = 0;
                    challengeWindowStartedAt = null;
                    await tx.service_record_token.update({
                        where: { id: record.id, branchId: record.branchId },
                        data: {
                            failedAttempts: 0,
                            challengeWindowStartedAt: null,
                        },
                    });
                }

                if (submittedPhoneHash !== currentPhoneHash) {
                    const nextFailedAttempts = failedAttempts + 1;
                    const shouldLock = nextFailedAttempts >= SERVICE_RECORD_PHONE_CHALLENGE_MAX_FAILED_ATTEMPTS;
                    await tx.service_record_token.update({
                        where: { id: record.id, branchId: record.branchId },
                        data: {
                            failedAttempts: nextFailedAttempts,
                            challengeWindowStartedAt: challengeWindowStartedAt ?? now,
                            ...(shouldLock
                                ? {
                                    lockedAt: now,
                                    accessTokenHash: null,
                                    verifiedAt: null,
                                }
                                : {}),
                        },
                    });
                    this.emitChallengeEvent(
                        record,
                        shouldLock ? "challenge_locked" : "challenge_failed",
                        nextFailedAttempts,
                    );
                    return { ok: false, reason: "verification_failed" };
                }

                const accessToken = `efa_${randomBytes(32).toString("base64url")}`;
                await tx.service_record_token.update({
                    where: { id: record.id, branchId: record.branchId },
                    data: {
                        accessTokenHash: this.hash(accessToken),
                        verifiedAt: now,
                        failedAttempts: 0,
                        challengeWindowStartedAt: null,
                        lockedAt: null,
                    },
                });
                this.emitChallengeEvent(record, "challenge_succeeded", failedAttempts);
                return { ok: true, accessToken };
            });
        });
    }

    /**
     * Lock one token row by id and return its current state, for a caregiver write
     * transaction that must re-check the token after the guard resolved it. The
     * lock makes a concurrent revoke/replace serialise with the write. The row is
     * read through system scope so tenant scoping cannot hide it. The fallback
     * keeps narrow unit-test doubles compatible; production Prisma always has
     * `$queryRaw` on its transaction client.
     */
    async lockAccessTokenForWrite(tx: Prisma.TransactionClient, tokenId: string) {
        const transaction = tx as Prisma.TransactionClient & {
            $queryRaw?: <T>(query: Prisma.Sql) => Promise<T>;
        };
        if (typeof transaction.$queryRaw === "function") {
            await transaction.$queryRaw<Array<{ id: string }>>(Prisma.sql`
                SELECT "id"
                FROM "service_record_token"
                WHERE "id" = ${tokenId}::uuid
                FOR UPDATE
            `);
        }
        return runSystemScope(async () => await tx.service_record_token.findUnique({
            where: { id: tokenId },
        }));
    }

    /** List only currently authorized cases. V2 requires the exact form link alongside the session. */
    async resolveAccessContexts(accessToken: string, linkToken: string): Promise<ServiceRecordTokenContext[]> {
        if (typeof linkToken !== "string") return [];
        if (linkToken.startsWith(SERVICE_RECORD_BUNDLE_TOKEN_PREFIX)) {
            return await this.bundleService?.resolveAccessContexts(accessToken, linkToken) ?? [];
        }
        const context = await this.resolveAccess(accessToken, linkToken);
        return context ? [context] : [];
    }

    /** V2 additionally requires an explicit case. Legacy callers may supply the session alone. */
    async resolveAccess(accessToken: string, linkToken?: string, caseId?: string): Promise<ServiceRecordTokenContext | null> {
        if (typeof accessToken !== "string" || (linkToken !== undefined && typeof linkToken !== "string")) return null;
        if (linkToken?.startsWith(SERVICE_RECORD_BUNDLE_TOKEN_PREFIX)) {
            if (!bundleCaseId.safeParse(caseId).success) return null;
            const contexts = await this.bundleService?.resolveAccessContexts(accessToken, linkToken, caseId);
            return contexts?.[0] ?? null;
        }
        if (accessToken.startsWith(BUNDLE_ACCESS_TOKEN_PREFIX)) return null;
        const record = await runSystemScope(async () => await this.prismaService.service_record_token.findUnique({
            where: { accessTokenHash: this.hash(accessToken) },
        }));
        const now = new Date();
        if (!record || (linkToken !== undefined && record.linkTokenHash !== linkToken)
            || !isServiceRecordAccessTokenUsable(
                record, now.getTime(), await this.lifeFactsOfLapsed(this.prismaService, record, now.getTime()),
            )) {
            return null;
        }
        const current = await this.currentProvider(record, this.prismaService, { terminationWindow: { now } });
        if (!current || current.phoneHash !== record.expectedPhoneHash
            || (caseId !== undefined && current.target.caseId !== caseId)) return null;
        return {
            tokenId: record.id,
            branchId: record.branchId,
            scheduleId: record.scheduleId,
            employeeId: record.employeeId,
            serviceRecordCaseId: current.target.caseId,
            babyId: current.target.babyId,
            babyRank: current.target.rank,
            babyCount: current.target.babyCount,
            employeeName: current.employeeName,
            accessTokenHash: record.accessTokenHash ?? undefined,
        };
    }

    /** The case facts of a token whose clock has run out; not read while `expiresAt` is ahead. */
    private async lifeFactsOfLapsed(
        db: Prisma.TransactionClient,
        token: { branchId: string; scheduleId: number; serviceRecordCaseId: string | null; expiresAt: Date },
        now: number,
    ): Promise<ServiceRecordTokenLifeFacts | null> {
        return token.expiresAt.getTime() > now ? null : loadServiceRecordTokenLifeFacts(db, token);
    }

    /** Called after the entry service has acquired the owning write set. */
    async currentEmployeeForWrite(tx: Prisma.TransactionClient, ctx: ServiceRecordTokenContext, caseId: string) {
        if (ctx.bundle) return await this.bundleService?.currentEmployeeForWrite(tx, ctx, caseId) ?? null;
        const token = await this.lockAccessTokenForWrite(tx, ctx.tokenId);
        const now = new Date();
        if (!token || !isServiceRecordAccessTokenUsable(
                token, now.getTime(), await this.lifeFactsOfLapsed(tx, token, now.getTime()),
            )
            || token.branchId !== ctx.branchId || token.scheduleId !== ctx.scheduleId
            || token.employeeId !== ctx.employeeId || token.accessTokenHash !== ctx.accessTokenHash) return null;
        const current = await this.currentProvider(token, tx, { terminationWindow: { now } });
        return current?.target.caseId === caseId && current.phoneHash === token.expectedPhoneHash
            ? { name: current.employeeName } : null;
    }

    async extendExpiryForSchedule(scheduleId: number, newExpiresAt: Date, tx?: Prisma.TransactionClient): Promise<void> {
        const write = async (db: Prisma.TransactionClient) => {
            const schedule = await db.employee_schedule.findUnique({ where: { id: scheduleId }, select: { branchId: true, clientId: true } });
            if (!schedule?.branchId || !await this.mayUpdateExpiry(db, schedule.branchId, schedule.clientId)) return;
            await db.service_record_token.updateMany({
                where: { scheduleId, branchId: schedule.branchId, active: true, revokedAt: null },
                data: { expiresAt: newExpiresAt },
            });
            await setRecordBundleMemberExpiry(db, { scheduleId, branchId: schedule.branchId }, newExpiresAt);
        };
        if (tx || typeof this.prismaService.$transaction !== "function") await write(tx ?? this.prismaService);
        else await this.prismaService.$transaction(write);
    }

    async extendExpiryForCase(
        serviceRecordCaseId: string,
        newExpiresAt: Date,
        tx?: Prisma.TransactionClient,
        options: { onlyRaise?: boolean } = {},
    ): Promise<void> {
        const write = async (db: Prisma.TransactionClient) => {
            const record = await db.service_record_case.findUnique({ where: { id: serviceRecordCaseId }, select: { branchId: true, clientId: true } });
            if (!record || !await this.mayUpdateExpiry(db, record.branchId, record.clientId)) return;
            await db.service_record_token.updateMany({
                where: {
                    serviceRecordCaseId,
                    branchId: record.branchId,
                    active: true,
                    revokedAt: null,
                    // onlyRaise: an earlier end date must not cut short a link already sent.
                    ...(options.onlyRaise ? { expiresAt: { lt: newExpiresAt } } : {}),
                },
                data: { expiresAt: newExpiresAt },
            });
            await setRecordBundleMemberExpiry(db, {
                caseId: serviceRecordCaseId, branchId: record.branchId,
                ...(options.onlyRaise ? { expiresAt: { lt: newExpiresAt } } : {}),
            }, newExpiresAt);
        };
        if (tx || typeof this.prismaService.$transaction !== "function") await write(tx ?? this.prismaService);
        else await this.prismaService.$transaction(write);
    }

    private async mayUpdateExpiry(db: Prisma.TransactionClient, branchId: string, clientId: number | null): Promise<boolean> {
        if (clientId == null) return true;
        if (typeof db.$queryRaw === "function" && !await lockClientForScheduleWrite(db, branchId, clientId)) return false;
        return !await readClientRecordCompletionLatch(db, { branchId, clientId });
    }

    /**
     * Revoke every active token for an assignment (replacement / termination).
     * `tx` lets a caller that already holds the schedule fence revoke on its own
     * connection: opening another transaction from inside it would wait on
     * client/case locks that this connection
     * cannot see.
     */
    async revokeForSchedule(scheduleId: number, tx?: Prisma.TransactionClient): Promise<void> {
        const write = async (db: Prisma.TransactionClient) => {
            const schedule = await db.employee_schedule.findUnique({
                where: { id: scheduleId }, select: { branchId: true, clientId: true },
            });
            if (!schedule?.branchId) return;
            // A supplied transaction may already own the SMS schedule/job fence.
            // Taking the client lock from that position would invert the send path's order.
            if (!tx && typeof db.$queryRaw === "function" && typeof schedule.clientId === "number"
                && !await lockClientForScheduleWrite(db, schedule.branchId, schedule.clientId)) return;
            const now = new Date();
            await db.service_record_token.updateMany({
                where: { scheduleId, branchId: schedule.branchId, revokedAt: null },
                data: { active: false, revokedAt: now, accessTokenHash: null, verifiedAt: null },
            });
            await revokeRecordBundleMembers(db, { scheduleId, branchId: schedule.branchId }, now);
        };
        if (tx || typeof this.prismaService.$transaction !== "function") await write(tx ?? this.prismaService);
        else await this.prismaService.$transaction(write);
    }
}
