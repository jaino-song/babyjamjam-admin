import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { isRecordLinkGroupSnapshotV2, SERVICE_RECORD_BUNDLE_TOKEN_PREFIX } from "@babyjamjam/shared/message/service-record-links";
import type { RecordLinkGroupSnapshot, ServiceRecordLinkTarget } from "@babyjamjam/shared/types/service-record";
import { Prisma } from "@prisma/client";

import { BACKFILLED_SCALAR_LINK_PREFIX, GROUP_RECORD_LINK_PREFIX, readBackfilledLinkPolicy } from "application/policies/baby-record-provenance.policy";
import {
    isBundleLinkToken, isPhoneChallengeLocked, SERVICE_RECORD_PHONE_CHALLENGE_MAX_FAILED_ATTEMPTS,
} from "application/policies/service-record-link-bundle.policy";
import { lockServiceRecordWriteSet } from "application/policies/service-record-write-lock.policy";
import { MessageTriggerTemplateKey } from "domain/constants/message-trigger-catalog";
import {
    getServiceRecordServiceEndedAt,
    isServiceRecordLinkManualDedupeKey,
    SERVICE_RECORD_LINK_RULE_ID,
    SERVICE_RECORD_LINK_RESCHEDULED_REASON,
} from "domain/constants/service-record-link-message";
import type { MessageTriggerJobEntity } from "domain/entities/message-trigger-job.entity";
import { resolveClientServiceState } from "domain/value-objects/service-status.vo";
import { loadClientRecordCompletion } from "infrastructure/database/utils/client-record-completion.loader";

import { hasSettledRecordLinkCarrierOutcome, readLegacyLinkOccurrence } from "./service-record-legacy-link-occurrence";
import { isServiceRecordTokenPastLife, serviceRecordTokenLifeFacts } from "application/policies/service-record-token-life.policy";

export { RECORD_LINK_GROUP_LOG_MARKER } from "./service-record-legacy-link-occurrence";
export const RECORD_LINK_GROUP_CHANGED = "제공기록지 링크의 담당자 또는 발송 대상이 변경되었습니다";
export const RECORD_LINK_GROUP_KEY_PREFIX = `${SERVICE_RECORD_LINK_RULE_ID}:group:`;

export const recordLinkGroupSupersededReasons = [SERVICE_RECORD_LINK_RESCHEDULED_REASON, RECORD_LINK_GROUP_CHANGED];
export const recordLinkGroupCarrierEvidence: Prisma.message_logWhereInput = {
    OR: [
        { providerCallStartedAt: { not: null } }, { providerAcceptedAt: { not: null } },
        { aligoMid: { not: null } }, { providerAcceptanceState: { not: "prepared" } },
    ],
};

export function hasSettledRecordLinkGroupCarrierOutcome(job: {
    status: string;
    logs: Array<{ status: string; providerAcceptanceState: string }>;
}): boolean {
    return job.status !== "dispatching" && job.logs.every(hasSettledRecordLinkCarrierOutcome);
}

export interface RecordLinkGroupMember {
    caseId: string;
    babyId: string;
    employeeId: number;
    assignmentVersion: number;
    activeRank: number;
    endDate: Date | null;
    employee: { name: string; phone: string; smsAutomationEnabled: boolean };
}

type GroupJob = Pick<MessageTriggerJobEntity, "id" | "ruleId" | "dedupeKey" | "payload" | "branchId"
    | "clientId" | "employeeScheduleId" | "recipientPhone"> & { templateKey: string };

export function isRecordLinkGroup(job: { dedupeKey: string; payload?: unknown; recipientEmployeeId?: number | null }): boolean {
    return job.dedupeKey.startsWith(RECORD_LINK_GROUP_KEY_PREFIX) || job.recipientEmployeeId != null
        || (!!job.payload && typeof job.payload === "object" && Object.prototype.hasOwnProperty.call(job.payload, "recordLinkGroup"));
}

function hasTaskAuthorityMarker(payload: object): boolean {
    return ["taskAutomationReference", "agentAutomationSeal", "agentAutomationRecord"]
        .some(key => Object.prototype.hasOwnProperty.call(payload, key));
}

export function isAutomaticRecordLinkGroup(job: GroupJob): boolean {
    return job.ruleId === SERVICE_RECORD_LINK_RULE_ID && job.templateKey === MessageTriggerTemplateKey.SERVICE_RECORD_LINK
        && job.dedupeKey.startsWith(RECORD_LINK_GROUP_KEY_PREFIX) && !isServiceRecordLinkManualDedupeKey(job.dedupeKey)
        && !job.payload.sentByUserId && job.payload.templateVariables?.["triggerType"] !== "agent_scheduled"
        && !hasTaskAuthorityMarker(job.payload);
}

export function recordLinkHash(value: string): string {
    return createHash("sha256").update(value).digest("hex");
}

export function recordLinkPhone(phone: string | null | undefined): string | null {
    const digits = phone?.replace(/\D/g, "");
    return digits && /^01[016789]\d{7,8}$/.test(digits) ? digits : null;
}

export async function readRecordLinkGroupSource(
    tx: Prisma.TransactionClient, branchId: string, scheduleId: number, lock = false,
) {
    const where = { id: scheduleId, branchId, client: { branchId, deletedAt: null } };
    const anchor = await tx.employee_schedule.findFirst({ where, select: { clientId: true } });
    if (!anchor) return null;
    const scope = { branchId, clientId: anchor.clientId };
    if (lock) await lockServiceRecordWriteSet(tx, { ...scope, scheduleIds: [scheduleId] });
    const schedule = await tx.employee_schedule.findFirst({
        where: { ...where, clientId: anchor.clientId, replaced: false, terminatedAt: null },
        include: { client: true },
    });
    if (!schedule) return null;
    const current = await tx.employee_schedule.findFirst({
        where: { ...scope, replaced: false, terminatedAt: null },
        select: { id: true },
        orderBy: { id: "desc" },
    });
    if (current?.id !== scheduleId) return null;

    const babies = await tx.client_baby.findMany({
        where: { ...scope, active: true }, orderBy: [{ ordinal: "asc" }, { id: "asc" }], select: { id: true },
    });
    const cases = await tx.service_record_case.findMany({
        where: { ...scope, babyId: { in: babies.map(({ id }) => id) }, finalizedAt: null },
        select: { id: true, babyId: true, endDate: true, status: true, completedAt: true, finalizedAt: true },
    });
    const assignments = await tx.service_record_baby_assignment.findMany({
        where: {
            ...scope, scheduleId, activeOwner: true, endedAt: null, teamSlot: { active: true },
            employee: { branchId, deletedAt: null },
        },
        select: { babyId: true, employeeId: true, version: true, employee: { select: { name: true, phone: true, smsAutomationEnabled: true } } },
    });
    const byBaby = new Map(assignments.map(row => [row.babyId, row]));
    const caseByBaby = new Map(cases.map(row => [row.babyId, row]));
    const members: RecordLinkGroupMember[] = babies.flatMap(({ id }, index) => {
        const record = caseByBaby.get(id);
        const owner = byBaby.get(id);
        return record && owner ? [{
            caseId: record.id, babyId: id, employeeId: owner.employeeId, assignmentVersion: owner.version,
            activeRank: index + 1, endDate: record.endDate, employee: owner.employee,
        }] : [];
    });
    const completion = await loadClientRecordCompletion(tx, branchId, [scope.clientId]);
    const caseLifeFacts = new Map(cases.map(record => [
        record.id, serviceRecordTokenLifeFacts({ ...record, baby: { active: true } }, schedule.client),
    ]));
    return { schedule, scope, caseLifeFacts, householdBabyCount: babies.length, members, recordCompletion: completion.get(scope.clientId) ?? "none" };
}

export type RecordLinkGroupSource = NonNullable<Awaited<ReturnType<typeof readRecordLinkGroupSource>>>;

export async function canHandOverAcceptedLegacyLink(
    tx: Prisma.TransactionClient, source: RecordLinkGroupSource, members: readonly RecordLinkGroupMember[],
    acceptedCredential: string | null, { requireRetired = false } = {},
): Promise<boolean> {
    const [member] = members;
    if (!acceptedCredential || !member || members.length !== 1 || source.householdBabyCount !== 1) return false;

    // Group preparation itself ends scalar issuance. The backfilled allocation
    // still proves the provenance of the original URL after prepare or reset.
    const historical = await readBackfilledLinkPolicy(tx, source.scope);
    if (!historical || historical.caseId !== member.caseId || historical.babyId !== member.babyId
        || historical.scheduleId !== source.schedule.id || historical.employeeId !== member.employeeId) return false;

    const phone = recordLinkPhone(member.employee.phone);
    if (!phone) return false;
    const tokens = await tx.service_record_token.findMany({
        where: {
            branchId: source.scope.branchId, scheduleId: source.schedule.id, employeeId: member.employeeId,
            NOT: { linkTokenHash: { startsWith: GROUP_RECORD_LINK_PREFIX } },
            AND: [
                { OR: [{ serviceRecordCaseId: member.caseId }, { serviceRecordCaseId: null }] },
                { OR: [{ linkTokenHash: acceptedCredential }, { revokedAt: null }, { active: true }] },
            ],
        },
        select: { linkTokenHash: true, expectedPhoneHash: true, createdAt: true, active: true, revokedAt: true },
    });
    const [token] = tokens;
    return tokens.length === 1 && token?.linkTokenHash === acceptedCredential && token.expectedPhoneHash === recordLinkHash(phone)
        && (token.createdAt < historical.backfilledAt || token.linkTokenHash.startsWith(BACKFILLED_SCALAR_LINK_PREFIX))
        && (token.active ? !requireRetired && token.revokedAt === null : token.revokedAt !== null);
}

export function canSendRecordLinkGroup(source: RecordLinkGroupSource, manual: boolean, now = new Date()): boolean {
    const { client, endDate } = source.schedule;
    const { status } = resolveClientServiceState(client, source.recordCompletion, now);
    return source.recordCompletion !== "latched" && client.fetalConfirmation === "CONFIRMED" && status !== "pre_booking"
        && status !== "terminated"
        && (manual || (status !== "completed"
            && getServiceRecordServiceEndedAt(endDate) > now
            && (!client.endDate || getServiceRecordServiceEndedAt(client.endDate) > now)));
}

const dateForMessage = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", dateStyle: "long" });

export function recordLinkGroupVariables(source: RecordLinkGroupSource, member: RecordLinkGroupMember): Record<string, string> {
    return {
        name: member.employee.name,
        employeeName: member.employee.name,
        clientName: source.schedule.client.name,
        serviceStartDate: dateForMessage.format(source.schedule.startDate),
        serviceEndDate: dateForMessage.format(source.schedule.endDate),
    };
}

export function recordLinkGroupSourceHash(source: RecordLinkGroupSource, members: readonly RecordLinkGroupMember[]): string {
    return recordLinkHash(JSON.stringify({
        ...source.scope,
        scheduleId: source.schedule.id,
        incarnation: source.schedule.incarnationId,
        start: source.schedule.startDate,
        end: source.schedule.endDate,
        clientName: source.schedule.client.name,
        employeeId: members[0]?.employeeId,
        employeeName: members[0]?.employee.name,
        recipientPhone: recordLinkPhone(members[0]?.employee.phone),
        householdBabyCount: source.householdBabyCount,
        members: members.map(({ caseId, babyId, activeRank, assignmentVersion, endDate }) => ({
            caseId, babyId, activeRank, assignmentVersion, endDate,
        })),
    }));
}

function memberKey(caseId: string, version: number): string {
    return `${caseId}:${version}`;
}

export function recordLinkBundleSourceHash(source: RecordLinkGroupSource, members: RecordLinkGroupMember[], access: RecordLinkGroupMember[]) {
    return recordLinkHash(JSON.stringify([2, recordLinkGroupSourceHash(source, members), recordLinkGroupSourceHash(source, access)]));
}

function sameTargets(left: readonly ServiceRecordLinkTarget[], right: readonly ServiceRecordLinkTarget[]): boolean {
    const keys = new Set(left.map(item => memberKey(item.caseId, item.assignmentVersion)));
    return keys.size === right.length && left.length === right.length
        && right.every(item => keys.has(memberKey(item.caseId, item.assignmentVersion)));
}

/** The occurrence can be smaller than the automatic link's full current access scope. */
export function currentRecordLinkGroupHash(
    source: RecordLinkGroupSource, occurrence: RecordLinkGroupMember[], owned: RecordLinkGroupMember[],
    proof: RecordLinkGroupSnapshot | undefined, manual: boolean,
): string | undefined {
    if (proof?.version === 1) return recordLinkGroupSourceHash(source, occurrence);
    const access = manual ? occurrence : owned;
    if (!isRecordLinkGroupSnapshotV2(proof) || !sameTargets(occurrence, proof.members)
        || !sameTargets(access, proof.accessMembers)) return undefined;
    return recordLinkBundleSourceHash(source, occurrence, access);
}

export async function unreservedRecordLinkMembers(
    tx: Prisma.TransactionClient, source: RecordLinkGroupSource, members: RecordLinkGroupMember[], excludedJobId?: string,
): Promise<RecordLinkGroupMember[]> {
    const employeeId = members[0]?.employeeId;
    if (!employeeId) return [];
    const history = await tx.message_trigger_job.findMany({
        where: {
            ...source.scope, employeeScheduleId: source.schedule.id, ruleId: SERVICE_RECORD_LINK_RULE_ID,
            recipientEmployeeId: employeeId, ...(excludedJobId ? { id: { not: excludedJobId } } : {}),
            OR: [
                { status: { in: ["sent", "dispatching"] } },
                { status: { in: ["pending", "processing"] }, dedupeKey: { contains: ":manual:" } },
                { canceledByUser: true },
                { status: "canceled", cancelReason: { notIn: recordLinkGroupSupersededReasons } },
                { logs: { some: recordLinkGroupCarrierEvidence } },
            ],
        },
        select: { status: true, payload: true, canceledByUser: true,
            logs: { where: recordLinkGroupCarrierEvidence, take: 1, select: { id: true } },
            recordMembers: { select: { serviceRecordCaseId: true, assignmentVersion: true } } },
    });
    const covered = new Set(history.flatMap(job => {
        const keys = job.recordMembers.map(member => memberKey(member.serviceRecordCaseId, member.assignmentVersion));
        if (!job.canceledByUser && !job.logs.length && (job.status === "pending" || job.status === "processing")) {
            const selected = members.filter(member => keys.includes(memberKey(member.caseId, member.assignmentVersion)));
            const payload = job.payload as unknown as MessageTriggerJobEntity["payload"];
            const proof = payload.recordLinkGroup;
            if (!proof || selected.length !== keys.length
                || currentRecordLinkGroupHash(source, selected, members, proof, true) !== proof.sourceHash) return [];
        }
        return keys;
    }));
    return members.filter(member => !covered.has(memberKey(member.caseId, member.assignmentVersion)));
}

/** Reconstruct the selected assignment and credentials from durable rows. */
export async function resolveRecordLinkGroup(tx: Prisma.TransactionClient, job: GroupJob, lock = false) {
    const group = job.payload?.recordLinkGroup;
    if (job.ruleId !== SERVICE_RECORD_LINK_RULE_ID || job.templateKey !== MessageTriggerTemplateKey.SERVICE_RECORD_LINK
        || !job.branchId || job.employeeScheduleId === null || job.clientId === null
        || !(group?.version === 1 ? Array.isArray(group.members) && group.members.length : isRecordLinkGroupSnapshotV2(group))
        || job.payload.templateVariables?.["triggerType"] === "agent_scheduled"
        || hasTaskAuthorityMarker(job.payload)) return null;

    if (!group) return null;
    const manual = isServiceRecordLinkManualDedupeKey(job.dedupeKey);
    if (manual && (!job.payload.sentByUserId || !group.previewHash)) return null;
    if (!manual && !job.dedupeKey.startsWith(RECORD_LINK_GROUP_KEY_PREFIX)) return null;
    const source = await readRecordLinkGroupSource(tx, job.branchId, job.employeeScheduleId, lock);
    if (!source || source.scope.clientId !== job.clientId || !canSendRecordLinkGroup(source, manual)) return null;

    const row = await tx.message_trigger_job.findFirst({
        where: {
            id: job.id, branchId: job.branchId, clientId: job.clientId, employeeScheduleId: job.employeeScheduleId,
            ruleId: job.ruleId, dedupeKey: job.dedupeKey, canceledByUser: false,
        },
        select: { recipientEmployeeId: true, recipientPhone: true, recordMembers: true, payload: true },
    });
    if (!row?.recipientEmployeeId || !row.payload || typeof row.payload !== "object" || Array.isArray(row.payload)
        || hasTaskAuthorityMarker(row.payload)
        || row.recipientEmployeeId !== job.payload.employeeId || row.recipientPhone !== job.recipientPhone
        || row.recordMembers.length !== group.members.length) return null;

    const storedPayload = row.payload as unknown as MessageTriggerJobEntity["payload"];
    if (group.version === 2 && (
        !isDeepStrictEqual(group, storedPayload.recordLinkGroup)
        || job.payload.scheduleId !== source.schedule.id || job.payload.scheduleIncarnationId !== source.schedule.incarnationId
        || job.payload.clientId !== source.scope.clientId || storedPayload.scheduleIncarnationId !== source.schedule.incarnationId
        || storedPayload.sentByUserId !== job.payload.sentByUserId || Boolean(job.payload.sentByUserId) !== manual
    )) return null;
    const owned = source.members.filter(member => member.employeeId === row.recipientEmployeeId);
    const members = owned.filter(member => row.recordMembers.some(item => item.serviceRecordCaseId === member.caseId
        && item.babyId === member.babyId && item.assignmentVersion === member.assignmentVersion));
    const employee = members[0]?.employee;
    const phone = recordLinkPhone(employee?.phone);
    if (!employee || !phone || phone !== job.recipientPhone || phone !== job.payload.recipientPhone
        || (!manual && !employee.smsAutomationEnabled)
        || members.length !== row.recordMembers.length
        || currentRecordLinkGroupHash(source, members, owned, group, manual) !== group.sourceHash) return null;

    const legacy = await readLegacyLinkOccurrence(tx, { ...source.scope, scheduleId: source.schedule.id,
        incarnationId: source.schedule.incarnationId, employeeId: row.recipientEmployeeId, phone });
    const storedGroup = storedPayload.recordLinkGroup;
    if (manual && source.householdBabyCount > 1 && Array.isArray(storedGroup?.requestIds) && storedGroup.requestIds.length) {
        if (!legacy.settled) return null;
    } else if (legacy.blocked && (!manual || !await canHandOverAcceptedLegacyLink(
        tx, source, members, legacy.acceptedCredential, { requireRetired: true },
    ))) return null;

    if (!manual) {
        const unreserved = await unreservedRecordLinkMembers(tx, source, owned, job.id);
        if (unreserved.length !== members.length || unreserved.some((member, index) => member.caseId !== members[index]?.caseId)) return null;
    }

    const presentation = {
        employeeId: row.recipientEmployeeId,
        householdBabyCount: source.householdBabyCount,
        variables: recordLinkGroupVariables(source, members[0]!),
    };
    if (group.version === 2) {
        // At dispatch/retry, the source and schedule row locks above already
        // serialize this read with every bundle, assignment and challenge writer.
        const owner = { ...source.scope, scheduleId: source.schedule.id, employeeId: row.recipientEmployeeId };
        const challengeLocked = [{ lockedAt: { not: null } },
            { failedAttempts: { gte: SERVICE_RECORD_PHONE_CHALLENGE_MAX_FAILED_ATTEMPTS } }];
        const where = {
            ...owner, id: group.bundleId, scheduleIncarnationId: source.schedule.incarnationId,
            active: true, revokedAt: null, expectedPhoneHash: recordLinkHash(phone),
        };
        const bundle = await tx.service_record_link_bundle.findFirst({ where, include: { members: true } });
        const access = manual ? members : owned;
        const now = new Date();
        if (!bundle || !isBundleLinkToken(bundle.linkToken) || isPhoneChallengeLocked(bundle)
            || bundle.members.length !== access.length || !access.every(member => bundle.members.some(item =>
                item.caseId === member.caseId && item.babyId === member.babyId && item.assignmentVersion === member.assignmentVersion
                && !item.revokedAt && !isServiceRecordTokenPastLife(item, source.caseLifeFacts.get(member.caseId), now.getTime())))) return null;
        const [lockedBundleMember, lockedIndividual] = await Promise.all([
            tx.service_record_link_bundle_member.findFirst({
                where: {
                    ...owner, revokedAt: null,
                    OR: access.map(({ caseId, assignmentVersion }) => ({ caseId, assignmentVersion })),
                    bundle: { scheduleIncarnationId: source.schedule.incarnationId, revokedAt: null, OR: challengeLocked },
                },
                select: { bundleId: true },
            }),
            tx.service_record_token.findFirst({
                where: {
                    branchId: owner.branchId, scheduleId: owner.scheduleId, employeeId: owner.employeeId,
                    serviceRecordCaseId: { in: access.map(member => member.caseId) }, active: true, revokedAt: null, OR: challengeLocked,
                },
                select: { id: true },
            }),
        ]);
        if (lockedBundleMember || lockedIndividual) return null;
        return {
            ...presentation, version: 2 as const, scheduleIncarnationId: source.schedule.incarnationId,
            occurrenceMembers: members.map(({ caseId, assignmentVersion }) => ({ caseId, assignmentVersion })),
            links: access.map(({ activeRank }) => ({ activeRank, linkToken: bundle.linkToken })),
        };
    }

    const proofs = new Map(group.members.map(member => [member?.caseId, member?.tokenId]));
    if (proofs.size !== members.length || members.some(member => !proofs.get(member.caseId))) return null;
    // IDs in the proof are generated by the issuer. Validate before a UUID query.
    const ids = [...proofs.values()];
    if (ids.some(id => typeof id !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id))) return null;
    const tokens = await tx.service_record_token.findMany({
        where: {
            id: { in: ids }, branchId: job.branchId, scheduleId: job.employeeScheduleId,
            employeeId: row.recipientEmployeeId, expectedPhoneHash: recordLinkHash(phone),
            active: true, revokedAt: null, lockedAt: null,
        },
        select: { id: true, serviceRecordCaseId: true, linkTokenHash: true, expiresAt: true },
    });
    // A token past `expiresAt` still lives while its record case is open (see isServiceRecordTokenPastLife).
    const now = Date.now();
    const caseRows = tokens.some(({ expiresAt }) => expiresAt.getTime() <= now)
        ? await tx.service_record_case.findMany({
            where: { id: { in: members.map(({ caseId }) => caseId) }, ...source.scope },
            select: { id: true, status: true, completedAt: true, finalizedAt: true, babyId: true, baby: { select: { active: true } } },
        }) : [];
    const links = members.flatMap(member => {
        const token = tokens.find(token => token.id === proofs.get(member.caseId)
            && (token.serviceRecordCaseId === member.caseId || (token.serviceRecordCaseId === null && source.householdBabyCount === 1)));
        const caseRow = caseRows.find(({ id }) => id === member.caseId);
        const facts = caseRow ? serviceRecordTokenLifeFacts(caseRow, source.schedule.client) : null;
        return token && !token.linkTokenHash.startsWith(SERVICE_RECORD_BUNDLE_TOKEN_PREFIX)
            && !isServiceRecordTokenPastLife(token, facts, now)
            ? [{ activeRank: member.activeRank, linkToken: token.linkTokenHash }] : [];
    });
    if (links.length !== members.length) return null;
    return { ...presentation, version: 1 as const, links };
}
