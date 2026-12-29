import { GROUP_RECORD_LINK_PREFIX, readBackfilledScalarHousehold } from "application/policies/baby-record-provenance.policy";
import { randomUUID } from "node:crypto";

import { isRecordLinkGroupSnapshotV2, renderServiceRecordLinks, SERVICE_RECORD_BUNDLE_TOKEN_PREFIX } from "@babyjamjam/shared/message/service-record-links";
import type { RecordLinkGroupSnapshot } from "@babyjamjam/shared/types/service-record";
import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma, type message_trigger_job } from "@prisma/client";

import { codeOnlyProblemBody, codeOnlyProblemException } from "application/utils/problem-bodies";
import { isBundleLinkToken, lockRecordBundleCredentials } from "application/policies/service-record-link-bundle.policy";
import { MessageTriggerRecipientType, MessageTriggerTemplateKey } from "domain/constants/message-trigger-catalog";
import {
    getServiceRecordLinkScheduledFor,
    getServiceRecordTokenExpiresAt,
    isServiceRecordLinkManualDedupeKey,
    SERVICE_RECORD_LINK_RESCHEDULED_REASON,
    SERVICE_RECORD_LINK_RULE_ID,
} from "domain/constants/service-record-link-message";
import { SystemTemplateKey } from "domain/constants/system-template-registry";
import type { MessageTriggerJobPayload } from "domain/entities/message-trigger-job.entity";
import { MESSAGE_AUTOMATION_DATABASE, type MessageAutomationDatabase } from "domain/repositories/message-automation-database.repository.interface";
import { hasApprovedRecordLinkSender, lockRecordLinkSchedule } from "infrastructure/database/repositories/record-link-recovery.repository";

import { MessageAutomationActivationService } from "./message-automation-activation.service";
import { MessageAutomationBranchLockService } from "./message-automation-branch-lock.service";
import { DEFAULT_MOBILE_SERVICE_RECORD_BASE_URL } from "./service-record-link-automation-effect-recipe";
import {
    canHandOverAcceptedLegacyLink, canSendRecordLinkGroup, currentRecordLinkGroupHash, hasSettledRecordLinkGroupCarrierOutcome,
    readRecordLinkGroupSource, recordLinkBundleSourceHash, recordLinkGroupCarrierEvidence, recordLinkGroupSourceHash,
    recordLinkGroupSupersededReasons, recordLinkGroupVariables,
    recordLinkHash, recordLinkPhone, RECORD_LINK_GROUP_KEY_PREFIX,
    type RecordLinkGroupMember, type RecordLinkGroupSource, unreservedRecordLinkMembers,
} from "./service-record-link-group-source";
import { ServiceRecordLinkBundleService, type ServiceRecordBundleLink, type ServiceRecordBundleSelection } from "./service-record-link-bundle.service";
import { readLegacyLinkOccurrence } from "./service-record-legacy-link-occurrence";
import { SERVICE_RECORD_PHONE_CHALLENGE_MAX_FAILED_ATTEMPTS, ServiceRecordTokenService } from "./service-record-token.service";
import { SystemTemplateService } from "./system-template.service";

export interface RecordLinkSelection {
    employeeId: number;
    members: { caseId: string; assignmentVersion: number }[];
}

export interface RecordLinkSendSelection extends RecordLinkSelection {
    version?: 1 | 2;
    members: { caseId: string; assignmentVersion: number; preparedLinkToken: string }[];
    recipientPhone?: string;
    requestId?: string;
}

export interface RecordLinkPrepareSelection {
    employeeId: number;
    caseIds: string[];
    recipientPhone?: string;
}

const pendingStatuses = ["pending", "processing", "needs_setup"];

interface ResidualReservation {
    scheduledFor: Date;
    nextAttemptAt: Date | null;
    residualOfManualJobId: string;
}

interface RecordLinkAdmission {
    links: readonly { caseId: string; preparedLinkToken: string }[];
    previewHash?: string;
    bundleId?: string;
}

interface RecordLinkScheduleOptions {
    employeeId?: number;
    supersededSourceHash?: string;
}

export interface RecordLinkAdmissionResult {
    jobId: string;
    scheduledFor: Date;
    created: boolean;
    // Present when admission must return the current status without dispatching.
    status?: string;
}

type RecordLinkRequestJob = Pick<message_trigger_job, "id" | "dedupeKey" | "payload" | "scheduledFor" | "status">;
const groupOf = (job: Pick<RecordLinkRequestJob, "payload">) =>
    (job.payload as unknown as MessageTriggerJobPayload | null)?.recordLinkGroup;

function requestIdsOf(job: Pick<RecordLinkRequestJob, "payload">): string[] {
    const ids = groupOf(job)?.requestIds;
    return Array.isArray(ids) ? ids.filter(id => typeof id === "string") : [];
}

function findRequestJob(jobs: RecordLinkRequestJob[], requestId: string, requestKey?: string) {
    const matches = jobs.filter(job => job.dedupeKey === requestKey || requestIdsOf(job).includes(requestId));
    return matches.find(job => job.status !== "canceled") ?? matches[0];
}

const changed = () => codeOnlyProblemException("SERVICE_RECORD_WRITE_TARGET_CHANGED");

export function serviceRecordGroupUrl(config: ConfigService, token: string): string {
    const base = config.get<string>("MOBILE_SERVICE_RECORD_BASE_URL", DEFAULT_MOBILE_SERVICE_RECORD_BASE_URL);
    return `${base.replace(/\/+$/, "")}/service-record/${token}`;
}

@Injectable()
export class ServiceRecordLinkGroupService {
    constructor(
        @Inject(MESSAGE_AUTOMATION_DATABASE) private readonly prisma: MessageAutomationDatabase,
        private readonly branchLock: MessageAutomationBranchLockService,
        private readonly tokenService: ServiceRecordTokenService,
        private readonly templates: SystemTemplateService,
        private readonly config: ConfigService,
        private readonly activation: MessageAutomationActivationService,
        private readonly bundles: ServiceRecordLinkBundleService,
    ) {}

    private async withSource<T>(
        branchId: string, scheduleId: number,
        work: (source: RecordLinkGroupSource, tx: Prisma.TransactionClient) => Promise<T>,
    ): Promise<T> {
        return this.branchLock.runExclusive(branchId, async tx => {
            // Client/employee/case/schedule locks precede the job and token writes.
            const source = await readRecordLinkGroupSource(tx, branchId, scheduleId, true);
            if (!source) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
            await lockRecordLinkSchedule(tx, scheduleId);
            return work(source, tx);
        });
    }

    async targets(branchId: string, scheduleId: number) {
        const source = await readRecordLinkGroupSource(this.prisma, branchId, scheduleId);
        if (!source) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
        const targets = new Map<number, {
            employeeId: number; employeeName: string; recipientPhone: string;
            members: { caseId: string; babyId: string; assignmentVersion: number; activeRank: number }[];
        }>();
        for (const { employee, employeeId, caseId, babyId, activeRank, assignmentVersion } of source.members) {
            const recipientPhone = recordLinkPhone(employee.phone);
            if (!recipientPhone || !canSendRecordLinkGroup(source, true)) continue;
            const target = targets.get(employeeId) ?? { employeeId, employeeName: employee.name, recipientPhone, members: [] };
            target.members.push({ caseId, babyId, activeRank, assignmentVersion });
            targets.set(employeeId, target);
        }
        return { householdBabyCount: source.householdBabyCount, targets: [...targets.values()] };
    }

    async prepare(branchId: string, scheduleId: number, input: RecordLinkPrepareSelection) {
        return this.withSource(branchId, scheduleId, async (source, tx) => {
            const members = await this.select(tx, source, input.employeeId, input.caseIds.map(caseId => ({ caseId })), input.recipientPhone);
            const prepared = [];
            for (const member of members) {
                const params = this.params(source, member, true);
                const token = await this.tokenService.reuseActiveLink(params, { includeLocked: false }, tx)
                    ?? await this.tokenService.prepareLink(params, tx);
                prepared.push(this.linkMember(member, params.expiresAt, token.linkToken));
            }
            return this.prepareResponse(tx, source, members, prepared);
        });
    }

    /** Prepare the exact link and message for a selected multi-case scope. */
    async prepareBundle(branchId: string, scheduleId: number, input: RecordLinkPrepareSelection) {
        return this.withSource(branchId, scheduleId, async (source, tx) => {
            const members = await this.select(tx, source, input.employeeId, input.caseIds.map(caseId => ({ caseId })), input.recipientPhone);
            const bundle = await this.bundles.prepare(this.bundleSelection(source, members, "manual"), tx);
            const prepared = this.bundleLinks(bundle, members);
            return {
                ...await this.prepareResponse(tx, source, members, prepared, 2),
                version: 2 as const, bundleId: bundle.bundleId, serviceRecordUrl: serviceRecordGroupUrl(this.config, bundle.linkToken),
            };
        });
    }

    private async prepareResponse(tx: Prisma.TransactionClient, source: RecordLinkGroupSource, members: RecordLinkGroupMember[],
        prepared: ReturnType<ServiceRecordLinkGroupService["linkMember"]>[], version?: 2) {
        const { content, buttonUrl, template } = await this.preview(tx, source, members, prepared, version);
        return {
            kind: "group" as const, employeeId: members[0]!.employeeId, householdBabyCount: source.householdBabyCount,
            members: prepared, previewContent: content, buttonUrl, effectiveTemplate: template.content,
            templateMetadata: { key: template.templateKey, id: template.id, updatedAt: template.updatedAt,
                requiredVariables: template.requiredVariables, customVariables: template.customVariables },
        };
    }

    async reset(branchId: string, scheduleId: number, input: RecordLinkSelection) {
        return this.withSource(branchId, scheduleId, async (source, tx) => {
            const members = await this.select(tx, source, input.employeeId, input.members);
            await this.bundles.revokeSubset(this.bundleSelection(source, members, "manual"), tx);
            await this.retireBoundLegacyTokens(tx, source, members, false);
            const links = [];
            for (const member of members) {
                const params = this.params(source, member, true);
                const { linkToken } = await this.tokenService.issueLink({ ...params, resetChallenge: true }, tx);
                links.push({
                    caseId: member.caseId, babyId: member.babyId, activeRank: member.activeRank,
                    assignmentVersion: member.assignmentVersion, expiresAt: params.expiresAt,
                    serviceRecordUrl: serviceRecordGroupUrl(this.config, linkToken),
                });
            }
            return { kind: "group" as const, employeeId: input.employeeId, members: links };
        });
    }

    /** The caller supplies a stable key for the reset operation. */
    async resetBundle(branchId: string, scheduleId: number, input: RecordLinkSelection, resetRequestId: string) {
        return this.withSource(branchId, scheduleId, async (source, tx) => {
            const members = await this.select(tx, source, input.employeeId, input.members);
            await this.lockMemberBundles(tx, source, members);
            const bundle = await this.bundles.reset({
                ...this.bundleSelection(source, members, "manual"), resetRequestId: resetRequestId.toLowerCase(),
            }, tx);
            return {
                kind: "group" as const, version: 2 as const, employeeId: input.employeeId, bundleId: bundle.bundleId,
                serviceRecordUrl: serviceRecordGroupUrl(this.config, bundle.linkToken),
                members: this.bundleLinks(bundle, members).map(({ caseId, babyId, activeRank, assignmentVersion, serviceRecordUrl, expiresAt }) =>
                    ({ caseId, babyId, activeRank, assignmentVersion, serviceRecordUrl, expiresAt })),
            };
        });
    }

    /** The scalar reset also has to retire a surviving bundle member after a household shrinks. */
    async revokeScalarResetMember(tx: Prisma.TransactionClient, branchId: string, scheduleId: number, employeeId: number) {
        const source = await readRecordLinkGroupSource(tx, branchId, scheduleId);
        const member = source?.members[0];
        if (source?.householdBabyCount === 1 && member?.employeeId === employeeId) {
            await this.bundles.revokeSubset(this.bundleSelection(source, [member], "manual"), tx);
        }
    }

    async send(branchId: string, scheduleId: number, input: RecordLinkSendSelection, actorUserId: string) {
        const bundleToken = input.version === 2 ? input.members[0]?.preparedLinkToken : undefined;
        if (input.version === 2
            ? input.members.length < 2 || !isBundleLinkToken(bundleToken) || input.members.some(member => member.preparedLinkToken !== bundleToken)
            : (input.version !== undefined && input.version !== 1)
                || input.members.some(member => typeof member.preparedLinkToken !== "string"
                    || member.preparedLinkToken.startsWith(SERVICE_RECORD_BUNDLE_TOKEN_PREFIX))) throw changed();
        return this.withSource(branchId, scheduleId, async (source, tx) => {
            const members = await this.select(tx, source, input.employeeId, input.members, input.recipientPhone);
            const requestId = input.requestId?.toLowerCase();
            // A partial manual send can reserve an automatic bundle for the whole assignment.
            await this.lockMemberBundles(tx, source, source.members.filter(member => member.employeeId === input.employeeId));
            return this.admit(tx, source, members, async () => {
                if (!await this.releaseLegacyCredential(tx, source, members, true, requestId !== undefined, input.version)) throw changed();
                if (bundleToken) {
                    const selection = this.bundleSelection(source, members, "manual");
                    if (!await this.bundles.activatePrepared({ ...selection, linkToken: bundleToken }, tx)) throw changed();
                    const bundle = await tx.service_record_link_bundle.findFirst({
                        where: { ...source.scope, scheduleId, employeeId: input.employeeId,
                            scheduleIncarnationId: source.schedule.incarnationId, linkToken: bundleToken },
                        select: { id: true },
                    });
                    if (!bundle) throw changed();
                    const links = members.map(member => this.linkMember(member, this.params(source, member, true).expiresAt, bundleToken));
                    const preview = await this.preview(tx, source, members, links, 2);
                    return { links, bundleId: bundle.id, previewHash: recordLinkHash(preview.content) };
                }
                const selected = new Map(input.members.map(member => [member.caseId, member.preparedLinkToken]));
                const links = [];
                for (const member of members) {
                    const params = this.params(source, member, true);
                    const linkToken = selected.get(member.caseId)!;
                    if (!await this.tokenService.activatePreparedLink({ ...params, linkToken }, tx)) throw changed();
                    links.push(this.linkMember(member, params.expiresAt, linkToken));
                }
                const preview = await this.preview(tx, source, members, links);
                return { links, previewHash: recordLinkHash(preview.content) };
            }, { actorUserId, requestId, bundleToken }, undefined, bundleToken ? members : undefined);
        });
    }

    async findRequestReplacement(branchId: string, scheduleId: number, employeeId: number, canceledJobId: string, requestId: string) {
        const occurrence = { branchId, employeeScheduleId: scheduleId, ruleId: SERVICE_RECORD_LINK_RULE_ID, recipientEmployeeId: employeeId };
        const canceled = await this.prisma.message_trigger_job.findFirst({
            where: { ...occurrence, id: canceledJobId, status: "canceled" },
            select: { clientId: true, payload: true },
        });
        if (canceled?.clientId == null) return undefined;
        const sourceHash = groupOf(canceled)?.sourceHash;
        if (sourceHash === undefined) return undefined;

        const jobs = await this.prisma.message_trigger_job.findMany({
            where: { ...occurrence, clientId: canceled.clientId, status: { not: "canceled" } },
            select: { id: true, dedupeKey: true, payload: true, scheduledFor: true, status: true },
        });
        const replacement = findRequestJob(jobs, requestId.toLowerCase());
        if (!replacement || groupOf(replacement)?.sourceHash !== sourceHash) return undefined;
        const { id, scheduledFor, status } = replacement;
        return { id, scheduledFor, status };
    }

    async refreshForEmployee(branchId: string, employeeId: number): Promise<void> {
        const schedules = await this.prisma.employee_schedule.findMany({
            where: { branchId, replaced: false, terminatedAt: null, client: { branchId, deletedAt: null, fetalConfirmation: "CONFIRMED" },
                recordBabyAssignments: { some: { branchId, employeeId, activeOwner: true, endedAt: null, teamSlot: { active: true } } } },
            select: { id: true, clientId: true }, orderBy: { id: "asc" },
        });
        for (const { id, clientId } of schedules) {
            if (await readBackfilledScalarHousehold(this.prisma, { branchId, clientId })) continue;
            try {
                await this.schedule(branchId, id, { employeeId });
            } catch (error) {
                if (!(error instanceof NotFoundException)) throw error;
            }
        }
    }

    schedule(branchId: string, scheduleId: number, options: RecordLinkScheduleOptions = {}): Promise<boolean> {
        return this.scheduleWith(branchId, scheduleId, options, "bundle");
    }

    /** Construct pre-cutover automatic reservations for compatibility tests. */
    scheduleLegacy(branchId: string, scheduleId: number, options: RecordLinkScheduleOptions = {}): Promise<boolean> {
        return this.scheduleWith(branchId, scheduleId, options, "individual");
    }

    private async scheduleWith(branchId: string, scheduleId: number, options: RecordLinkScheduleOptions,
        issuance: "individual" | "bundle",
    ): Promise<boolean> {
        return this.withSource(branchId, scheduleId, async (source, tx) => {
            if (!canSendRecordLinkGroup(source, false)) return false;
            if (!(await hasApprovedRecordLinkSender(tx, branchId)) || !(await this.activation.getTriggerDispatchEnabled(branchId, tx))) return false;
            if (!await tx.message_trigger_rule.findFirst({
                where: { id: SERVICE_RECORD_LINK_RULE_ID, branchId: null, deletedAt: null, isActive: true }, select: { id: true },
            })) return false;
            const override = await tx.message_trigger_rule_branch_override.findUnique({
                where: { branchId_ruleId: { branchId, ruleId: SERVICE_RECORD_LINK_RULE_ID } }, select: { isActive: true },
            });
            if (override?.isActive === false) return false;
            const groups = new Map<number, RecordLinkGroupMember[]>();
            for (const member of source.members) {
                if (options.employeeId !== undefined && options.employeeId !== member.employeeId) continue;
                if (!member.employee.smsAutomationEnabled || !recordLinkPhone(member.employee.phone)) continue;
                const group = groups.get(member.employeeId) ?? [];
                group.push(member);
                groups.set(member.employeeId, group);
            }
            const due = new Map<number, RecordLinkGroupMember[]>();
            for (const [employeeId, owned] of groups) {
                due.set(employeeId, await unreservedRecordLinkMembers(tx, source, owned));
            }
            const jobs = await tx.message_trigger_job.findMany({
                where: { ...source.scope, employeeScheduleId: scheduleId, ruleId: SERVICE_RECORD_LINK_RULE_ID,
                    recipientEmployeeId: options.employeeId ?? { not: null }, status: { in: pendingStatuses } },
                select: { id: true, recipientEmployeeId: true, payload: true, recordMembers: true },
            });
            const retained = new Set<number>();
            for (const job of jobs) {
                const payload = job.payload as unknown as MessageTriggerJobPayload;
                const proof = payload.recordLinkGroup;
                const employeeId = job.recipientEmployeeId!;
                const owned = groups.get(employeeId) ?? [];
                const manual = Boolean(payload.sentByUserId);
                const expected = manual ? source.members.filter(member => member.employeeId === employeeId
                    && job.recordMembers.some(row => row.serviceRecordCaseId === member.caseId)) : due.get(employeeId) ?? [];
                if (proof && expected.length === job.recordMembers.length
                    && currentRecordLinkGroupHash(source, expected, owned, proof, manual) === proof.sourceHash) {
                    if (!manual) retained.add(employeeId);
                    continue;
                }
                await this.cancel(tx, job.id);
            }
            let admitted = false;
            for (const [employeeId, members] of due) {
                if (!members.length || retained.has(employeeId)) continue;
                const owned = groups.get(employeeId)!;
                const access = issuance === "bundle" && owned.length > 1 ? owned : undefined;
                // A locked credential or a policy/template race can refuse a job with an otherwise
                // current source. Dispatch recovery should not continually recreate that same job.
                if (options.supersededSourceHash === recordLinkGroupSourceHash(source, members)
                    || options.supersededSourceHash === recordLinkBundleSourceHash(source, members, owned)) continue;
                if (access) await this.lockMemberBundles(tx, source, access);
                if (!await this.releaseLegacyCredential(tx, source, members, false)) continue;
                const result = await this.admit(tx, source, members,
                    () => this.automaticAdmission(tx, source, members, access), undefined, undefined, access);
                admitted ||= result.created;
            }
            return admitted;
        });
    }

    private async lockMemberBundles(tx: Prisma.TransactionClient, source: RecordLinkGroupSource, members: RecordLinkGroupMember[]) {
        const bundles = await tx.service_record_link_bundle.findMany({
            where: {
                ...source.scope, scheduleId: source.schedule.id, scheduleIncarnationId: source.schedule.incarnationId,
                employeeId: members[0]!.employeeId, revokedAt: null,
                members: { some: { revokedAt: null, OR: members.map(({ caseId, assignmentVersion }) => ({ caseId, assignmentVersion })) } },
            },
            select: { id: true },
        });
        await lockRecordBundleCredentials(tx, bundles.map(bundle => bundle.id));
    }

    private async releaseLegacyCredential(
        tx: Prisma.TransactionClient, source: RecordLinkGroupSource,
        members: RecordLinkGroupMember[], manual: boolean, hasRequestId = false, version: 1 | 2 = 1,
    ): Promise<boolean> {
        const { scope, schedule, householdBabyCount } = source;
        const member = members[0]!;
        const phone = recordLinkPhone(member.employee.phone)!;
        const deliberateMultiBabySend = manual && hasRequestId && householdBabyCount > 1;
        const legacy = await readLegacyLinkOccurrence(tx, { ...scope, scheduleId: schedule.id,
            incarnationId: schedule.incarnationId, employeeId: member.employeeId, phone }, deliberateMultiBabySend);
        if (deliberateMultiBabySend) {
            if (!legacy.settled) return false;
            if (version === 1) await this.retireBoundLegacyTokens(tx, source, members, true);
            return true;
        }
        if (legacy.jobs.some(job => (!manual && job.canceledByUser)
            || (householdBabyCount === 1 && member.employeeId === schedule.primaryEmployeeId
                && pendingStatuses.includes(job.status)))) return false;
        if (legacy.blocked) {
            // Activation checks the active challenge before retiring this URL.
            return manual && canHandOverAcceptedLegacyLink(tx, source, members, legacy.acceptedCredential);
        }

        const legacyTokens = { branchId: scope.branchId, scheduleId: schedule.id, employeeId: member.employeeId,
            active: true, revokedAt: null, NOT: { linkTokenHash: { startsWith: GROUP_RECORD_LINK_PREFIX } },
            OR: [{ serviceRecordCaseId: { in: members.map(item => item.caseId) } },
                ...(householdBabyCount === 1 ? [{ serviceRecordCaseId: null }] : [])],
        };
        const active = await tx.service_record_token.findMany({ where: legacyTokens,
            select: { id: true, linkTokenHash: true, expectedPhoneHash: true } });
        const rejected = new Set(legacy.rejected.map(log => log.credential));
        if (active.some(token => token.expectedPhoneHash !== recordLinkHash(phone) || !rejected.has(token.linkTokenHash))) return false;
        if (active.length) {
            // Retire only the exact credential proved unused by this occurrence.
            // The original provider and occurrence records are kept for audit.
            await tx.service_record_token.updateMany({
                where: { ...legacyTokens, id: { in: active.map(token => token.id) } },
                data: { active: false, revokedAt: new Date() },
            });
        }
        return true;
    }

    private async retireBoundLegacyTokens(
        tx: Prisma.TransactionClient, source: RecordLinkGroupSource, members: RecordLinkGroupMember[], checkChallenge: boolean,
    ) {
        const employeeId = members[0]!.employeeId;
        const active = await tx.$queryRaw<Array<{ id: string; lockedAt: Date | null; failedAttempts: number }>>`
            SELECT id, locked_at AS "lockedAt", failed_attempts AS "failedAttempts"
            FROM service_record_token
            WHERE branch_id = ${source.scope.branchId}::uuid AND schedule_id = ${source.schedule.id}
              AND employee_id = ${employeeId} AND active AND revoked_at IS NULL
              AND service_record_case_id IN (${Prisma.join(members.map(member => Prisma.sql`${member.caseId}::uuid`))})
              AND left(link_token_hash, ${GROUP_RECORD_LINK_PREFIX.length}::int) <> ${GROUP_RECORD_LINK_PREFIX}
            ORDER BY id FOR UPDATE
        `;
        if (checkChallenge && active.some(token => token.lockedAt || token.failedAttempts >= SERVICE_RECORD_PHONE_CHALLENGE_MAX_FAILED_ATTEMPTS)) {
            throw changed();
        }
        if (!active.length) return;
        await tx.service_record_token.updateMany({
            where: { branchId: source.scope.branchId, id: { in: active.map(token => token.id) } },
            data: { active: false, revokedAt: new Date(), accessTokenHash: null, verifiedAt: null },
        });
    }

    private async automaticLinks(tx: Prisma.TransactionClient, source: RecordLinkGroupSource, members: RecordLinkGroupMember[]) {
        const prepared = [];
        for (const member of members) {
            const params = this.params(source, member, false);
            const token = await this.tokenService.issueLink(params, tx);
            prepared.push(this.linkMember(member, params.expiresAt, token.linkToken));
        }
        return prepared;
    }

    private async automaticAdmission(tx: Prisma.TransactionClient, source: RecordLinkGroupSource,
        occurrence: RecordLinkGroupMember[], access?: RecordLinkGroupMember[],
    ): Promise<RecordLinkAdmission> {
        if (!access) return { links: await this.automaticLinks(tx, source, occurrence) };
        const bundle = await this.bundles.resend(this.bundleSelection(source, access, "automatic"), tx);
        return { bundleId: bundle.bundleId, links: this.bundleLinks(bundle, access) };
    }

    private bundleSelection(source: RecordLinkGroupSource, members: RecordLinkGroupMember[],
        mode: ServiceRecordBundleSelection["mode"],
    ): ServiceRecordBundleSelection {
        const member = members[0]!;
        return {
            ...source.scope, scheduleId: source.schedule.id, scheduleIncarnationId: source.schedule.incarnationId,
            employeeId: member.employeeId, expectedPhone: member.employee.phone, mode,
            members: members.map(({ caseId, assignmentVersion }) => ({ caseId, assignmentVersion })),
        };
    }

    private bundleLinks(bundle: ServiceRecordBundleLink, members: RecordLinkGroupMember[]) {
        return members.map(member => this.linkMember(member,
            bundle.members.find(item => item.caseId === member.caseId)!.expiresAt, bundle.linkToken));
    }

    private async select(
        tx: Prisma.TransactionClient, source: RecordLinkGroupSource, employeeId: number,
        selection: readonly { caseId: string; assignmentVersion?: number }[], phone?: string,
    ) {
        const selectors = new Map(selection.map(member => [member.caseId, member.assignmentVersion]));
        const members = source.members.filter(member => member.employeeId === employeeId && selectors.has(member.caseId));
        if (!members.length || members.length !== selection.length) {
            const count = await tx.service_record_case.count({ where: { ...source.scope, id: { in: [...selectors.keys()] } } });
            if (count !== selectors.size) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
            throw changed();
        }
        if (!canSendRecordLinkGroup(source, true) || members.some(member => {
            const expected = selectors.get(member.caseId);
            return expected !== undefined && expected !== member.assignmentVersion;
        })) throw changed();
        const registeredPhone = recordLinkPhone(members[0]?.employee.phone);
        if (phone !== undefined && recordLinkPhone(phone) !== registeredPhone) throw changed();
        if (!registeredPhone) throw new BadRequestException(codeOnlyProblemBody("INVALID_PROVIDER_PHONE"));
        return members;
    }

    private params(source: RecordLinkGroupSource, member: RecordLinkGroupMember, manual: boolean) {
        const expiry = getServiceRecordTokenExpiresAt(member.endDate ?? source.schedule.endDate);
        return {
            branchId: source.scope.branchId, scheduleId: source.schedule.id, serviceRecordCaseId: member.caseId,
            employeeId: member.employeeId, expectedPhone: member.employee.phone,
            grouped: true,
            expiresAt: manual && expiry.getTime() <= Date.now() ? new Date(Date.now() + 86_400_000) : expiry,
        };
    }

    private linkMember(member: RecordLinkGroupMember, expiresAt: Date, preparedLinkToken: string) {
        return {
            caseId: member.caseId, babyId: member.babyId, activeRank: member.activeRank, assignmentVersion: member.assignmentVersion,
            serviceRecordUrl: serviceRecordGroupUrl(this.config, preparedLinkToken), preparedLinkToken, expiresAt,
        };
    }

    private async preview(tx: Prisma.TransactionClient, source: RecordLinkGroupSource, members: RecordLinkGroupMember[],
        links: readonly { activeRank: number; serviceRecordUrl: string }[], version?: 2) {
        const template = await this.templates.getByKeyForBranch(source.scope.branchId, SystemTemplateKey.SERVICE_RECORD_LINK, tx);
        const result = renderServiceRecordLinks({
            version, template: template.content, variables: recordLinkGroupVariables(source, members[0]!),
            householdBabyCount: source.householdBabyCount,
            members: links.map(({ activeRank, serviceRecordUrl }) => ({ activeRank, url: serviceRecordUrl })),
        });
        if (!result.ok) throw new BadRequestException({ ...codeOnlyProblemBody("VALIDATION_FAILED"), reason: result.reason });
        return { content: result.content, buttonUrl: result.buttonUrl, template };
    }

    private async cancel(tx: Prisma.TransactionClient, id: string) {
        return tx.message_trigger_job.updateMany({
            where: { id, canceledByUser: false, status: { in: pendingStatuses }, logs: { none: recordLinkGroupCarrierEvidence } },
            data: { status: "canceled", cancelReason: SERVICE_RECORD_LINK_RESCHEDULED_REASON, canceledAt: new Date(),
                claimToken: null, nextAttemptAt: null, processingDeadlineAt: null },
        });
    }

    private async admit(tx: Prisma.TransactionClient, source: RecordLinkGroupSource, members: RecordLinkGroupMember[],
        prepareLinks: () => Promise<RecordLinkAdmission>, manual?: { actorUserId: string; requestId?: string; bundleToken?: string },
        residual?: ResidualReservation, access?: RecordLinkGroupMember[]): Promise<RecordLinkAdmissionResult> {
        const member = members[0]!;
        const { scope, schedule } = source;
        const sourceHash = access ? recordLinkBundleSourceHash(source, members, access) : recordLinkGroupSourceHash(source, members);
        const occurrence = { ...scope, employeeScheduleId: schedule.id, ruleId: SERVICE_RECORD_LINK_RULE_ID, recipientEmployeeId: member.employeeId };
        const key = `${RECORD_LINK_GROUP_KEY_PREFIX}${schedule.id}:employee:${member.employeeId}`;
        const requestId = manual?.requestId;
        const requestKey = requestId === undefined ? undefined : `${key}:manual:${requestId}`;
        // Keep the existing preparation order for automatic and legacy callers.
        const prepared = requestId === undefined && !access ? await prepareLinks() : undefined;
        const jobs = await tx.message_trigger_job.findMany({
            where: occurrence,
            include: { recordMembers: true, logs: {
                where: recordLinkGroupCarrierEvidence, select: { status: true, providerAcceptanceState: true },
            } },
        });
        if (requestId !== undefined) {
            const replay = findRequestJob(jobs, requestId, requestKey);
            if (replay) {
                if (groupOf(replay)?.sourceHash !== sourceHash) throw changed();
                if (manual?.bundleToken) await this.assertBundleReplay(tx, source, member.employeeId, replay, manual.bundleToken);
                return { jobId: replay.id, scheduledFor: replay.scheduledFor, created: false };
            }
        }

        const isExact = (job: RecordLinkRequestJob) => groupOf(job)?.sourceHash === sourceHash;
        const exact = jobs.filter(isExact);
        const targets = new Set(members.map(item => `${item.caseId}:${item.assignmentVersion}`));
        const overlapping = jobs.filter(job =>
            job.recordMembers.some(item => targets.has(`${item.serviceRecordCaseId}:${item.assignmentVersion}`)));
        if (requestId !== undefined) {
            const unsettled = overlapping.filter(job => !hasSettledRecordLinkGroupCarrierOutcome(job));
            if (unsettled.some(job => !isExact(job))) throw changed();
            const existing = unsettled[0];
            if (existing) {
                if (manual?.bundleToken) await this.assertBundleReplay(tx, source, member.employeeId, existing, manual.bundleToken);
                return { jobId: existing.id, scheduledFor: existing.scheduledFor, created: false, status: existing.status };
            }
        }

        // 사용자 취소는 자동 재생성을 막고, 명시적인 수동 발송은 발송 증거가 없는 경우 새 작업을 만들 수 있다.
        const blocksReplacement = (job: typeof jobs[number]) => (requestId === undefined || pendingStatuses.includes(job.status))
            && (job.status === "sent" || job.status === "dispatching" || job.logs.length > 0 || (!manual && job.canceledByUser));
        if (requestId === undefined) {
            const acceptedOrPending = exact.find(job => blocksReplacement(job)
                || (!manual && (pendingStatuses.includes(job.status) || (job.status === "canceled"
                    && (job.cancelReason === null || !recordLinkGroupSupersededReasons.includes(job.cancelReason)))))
                || (manual && (job.payload as unknown as MessageTriggerJobPayload).sentByUserId && pendingStatuses.includes(job.status)));
            if (acceptedOrPending) {
                if (manual?.bundleToken) await this.assertBundleReplay(tx, source, member.employeeId, acceptedOrPending, manual.bundleToken);
                return { jobId: acceptedOrPending.id, scheduledFor: acceptedOrPending.scheduledFor, created: false };
            }
        }

        const replaced = [];
        const requestIds = new Set<string>();
        const canceledJobIds: string[] = [];
        for (const job of overlapping) {
            const payload = job.payload as unknown as MessageTriggerJobPayload;
            const pending = pendingStatuses.includes(job.status);
            const replacesManual = requestId !== undefined && pending && isExact(job) && Boolean(payload.sentByUserId);
            if (!replacesManual && blocksReplacement(job)) {
                if (manual) throw changed();
                return { jobId: job.id, scheduledFor: job.scheduledFor, created: false };
            }
            if (!manual || !pending) continue;
            if ((await this.cancel(tx, job.id)).count !== 1) {
                // Any earlier cancellation must roll back if the exact job won dispatch.
                if (!replacesManual || canceledJobIds.length > 0) throw changed();
                const current = await tx.message_trigger_job.findFirst({
                    where: { ...occurrence, id: job.id },
                    select: { id: true, scheduledFor: true, status: true },
                });
                if (!current) throw changed();
                return { jobId: current.id, scheduledFor: current.scheduledFor, created: false, status: current.status };
            }
            canceledJobIds.push(job.id);
            if (replacesManual) {
                for (const id of requestIdsOf(job)) requestIds.add(id);
            } else if (!isServiceRecordLinkManualDedupeKey(job.dedupeKey) && !payload.sentByUserId) replaced.push(job);
        }

        const { links, previewHash, bundleId } = prepared ?? await prepareLinks();
        let proof: RecordLinkGroupSnapshot;
        if (access && bundleId) {
            const target = ({ caseId, assignmentVersion }: RecordLinkGroupMember) => ({ caseId, assignmentVersion });
            proof = { version: 2, bundleId, sourceHash, members: members.map(target), accessMembers: access.map(target) };
        } else {
            if (access || bundleId) throw changed();
            const tokens = await tx.service_record_token.findMany({
                where: { branchId: scope.branchId, scheduleId: schedule.id, employeeId: member.employeeId,
                    linkTokenHash: { in: links.map(link => link.preparedLinkToken) }, active: true, revokedAt: null },
                select: { id: true, linkTokenHash: true },
            });
            proof = { version: 1, sourceHash, members: links.map(link => {
                const token = tokens.find(item => item.linkTokenHash === link.preparedLinkToken);
                if (!token) throw changed();
                return { caseId: link.caseId, tokenId: token.id };
            }) };
        }
        const employeePhone = recordLinkPhone(member.employee.phone)!;
        if (requestId !== undefined) requestIds.add(requestId);
        const payload: MessageTriggerJobPayload = {
            clientId: scope.clientId, employeeId: member.employeeId, scheduleId: schedule.id,
            scheduleIncarnationId: schedule.incarnationId, memberId: `employee:${member.employeeId}`,
            recipientName: member.employee.name, recipientPhone: employeePhone, templateVariables: {},
            recordLinkGroup: { ...proof, ...(manual ? { previewHash } : {}),
                ...(requestId === undefined ? {} : { requestIds: [...requestIds] }) },
            ...(manual ? { sentByUserId: manual.actorUserId } : {}),
            ...(residual ? { residualOfManualJobId: residual.residualOfManualJobId } : {}),
        };
        const scheduledFor = manual ? new Date() : residual?.scheduledFor ?? getServiceRecordLinkScheduledFor(schedule.startDate);
        if (requestId !== undefined) await this.retireRetries(tx, scope.branchId, overlapping.map(job => job.id), canceledJobIds);
        const job = await tx.message_trigger_job.create({
            data: {
                ...occurrence, scheduledFor, nextAttemptAt: residual?.nextAttemptAt,
                dedupeKey: requestKey ?? (manual ? `${key}:manual:${randomUUID()}` : `${key}:${sourceHash}:${exact.length}`),
                recipientType: MessageTriggerRecipientType.PRIMARY_EMPLOYEE, recipientPhone: employeePhone,
                templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
                payload: payload as unknown as Prisma.InputJsonValue,
            },
            select: { id: true },
        });
        await tx.service_record_job_member.createMany({
            data: members.map(item => ({ ...scope, jobId: job.id, scheduleId: schedule.id, employeeId: member.employeeId,
                serviceRecordCaseId: item.caseId, babyId: item.babyId, assignmentVersion: item.assignmentVersion })),
        });
        if (replaced.length && canSendRecordLinkGroup(source, false) && member.employee.smsAutomationEnabled) {
            const owned = source.members.filter(item => item.employeeId === member.employeeId);
            const access = owned.length > 1 ? owned : undefined;
            const remaining = await unreservedRecordLinkMembers(tx, source, owned);
            const reserved = new Set<string>();
            for (const original of replaced.sort((a, b) => a.scheduledFor.getTime() - b.scheduledFor.getTime())) {
                const siblings = remaining.filter(item => {
                    const target = `${item.caseId}:${item.assignmentVersion}`;
                    return !targets.has(target) && !reserved.has(target)
                        && original.recordMembers.some(row => row.serviceRecordCaseId === item.caseId && row.assignmentVersion === item.assignmentVersion);
                });
                if (!siblings.length) continue;
                await this.admit(tx, source, siblings, () => this.automaticAdmission(tx, source, siblings, access), undefined, {
                    scheduledFor: original.scheduledFor, nextAttemptAt: original.nextAttemptAt, residualOfManualJobId: job.id,
                }, access);
                siblings.forEach(item => reserved.add(`${item.caseId}:${item.assignmentVersion}`));
            }
        }
        return { jobId: job.id, scheduledFor, created: true };
    }

    private async assertBundleReplay(tx: Prisma.TransactionClient, source: RecordLinkGroupSource,
        employeeId: number, job: RecordLinkRequestJob, linkToken: string,
    ) {
        const proof = groupOf(job);
        if (!isRecordLinkGroupSnapshotV2(proof) || !await tx.service_record_link_bundle.findFirst({
            where: { ...source.scope, id: proof.bundleId, scheduleId: source.schedule.id,
                scheduleIncarnationId: source.schedule.incarnationId, employeeId, linkToken },
            select: { id: true },
        })) throw changed();
    }

    private async retireRetries(tx: Prisma.TransactionClient, branchId: string, jobIds: string[], canceledJobIds: string[]) {
        if (!jobIds.length) return;
        const where = { branchId, triggerJobId: { in: jobIds } };
        await tx.message_log.updateMany({
            where: { ...where, nextRetryAt: { not: null }, providerAcceptanceState: { in: ["rejected", "reconciled_not_delivered"] } },
            data: { nextRetryAt: null },
        });
        await tx.message_log.updateMany({
            where: { ...where, status: "pending", providerAcceptanceState: "prepared",
                providerCallStartedAt: null, providerAcceptedAt: null, aligoMid: null,
                variables: { path: ["quietHoursDisposition"], equals: "DEFER" },
                OR: [
                    { triggerJobId: { in: canceledJobIds } },
                    ...["automatic", "manual"].map(invocation => ({ variables: { path: ["retryInvocation"], equals: invocation } })),
                ] },
            data: { status: "failed", nextRetryAt: null },
        });
    }
}
