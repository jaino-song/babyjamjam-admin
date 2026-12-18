import { ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { isUUID } from "class-validator";
import { PROBLEM_CATALOG } from "@babyjamjam/shared/errors/problem-details";
import type { ClientEndDateChangePreview, ClientTerminationPreview } from "@babyjamjam/shared/types/service-record";
import {
    buildClientEndDateChangeView,
    classifyClientEndDateChange,
    clientEndDateChangeCase,
    type ClientEndDateChangeCase,
    type ClientEndDateChangeCaseViewInput,
} from "application/policies/client-end-date-change.policy";
import {
    planTerminationSettlement,
    type TerminationSettlementCase,
    type TerminationSettlementInput,
} from "application/policies/client-termination-settlement.policy";
import { nextTerminationMidnight } from "application/policies/client-termination-snapshot.policy";
import { resolveServiceRecordScheduleProjection } from "application/policies/service-record-edit-preview.policy";
import { codeOnlyProblemBody } from "application/utils/problem-bodies";
import { getServiceRecordKstDay } from "domain/constants/service-record-link-message";
import {
    SERVICE_RECORD_EDIT_REPOSITORY,
    type ClientTerminationFacts,
    type IServiceRecordEditRepository,
    type ServiceRecordEditSource,
} from "domain/repositories/service-record-edit.repository.interface";
import { applySessionCut } from "domain/services/client-session-cut";
import type { KrBusinessDayCalendar } from "domain/utils/business-days";
import { withClientServiceDays } from "domain/utils/client-service-days";
import { SERVICE_STATUS } from "domain/value-objects/service-status.vo";
import { chooseSessionCutCount } from "./client-session-cut";
import { HolidayCalendarService } from "./holiday-calendar.service";
import {
    DATE_EDITABLE_FINALIZED_STATUSES,
    IMMUTABLE_FINALIZATION_STATUSES,
    SERVICE_RECORD_CASE_STATUS,
} from "./service-record-lifecycle.service";

interface EndDateInput {
    endDate: string;
    expectedEndDate?: string | null;
}

interface TerminationSettlementOptions {
    calendar: KrBusinessDayCalendar;
    actorUserId: string | null | undefined;
    casesBeforePress?: Readonly<Record<string, { status: string }>>;
}

export interface LoadedTerminationSettlementInput {
    input: TerminationSettlementInput;
    client: ClientTerminationFacts["client"];
    hasLiveSchedule: boolean;
}

function writeTargetChanged(): ConflictException {
    return new ConflictException(codeOnlyProblemBody("SERVICE_RECORD_WRITE_TARGET_CHANGED"));
}

@Injectable()
export class ClientEndDateChangeService {
    constructor(
        private readonly holidayCalendar: HolidayCalendarService,
        @Inject(SERVICE_RECORD_EDIT_REPOSITORY) private readonly repository: IServiceRecordEditRepository,
    ) {}

    async classify(
        tx: Prisma.TransactionClient | null,
        loadCase: (caseId: string) => Promise<ServiceRecordEditSource | null>,
        params: EndDateInput & { branchId: string; clientId: number; calendar?: KrBusinessDayCalendar },
    ) {
        const { branchId, clientId, endDate, expectedEndDate } = params;
        const facts = await this.repository.loadClientEndDateChangeFacts(tx, branchId, clientId);
        if (!facts) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
        const { client, liveSchedule } = facts;
        if (expectedEndDate !== undefined && expectedEndDate !== client.endDate) throw writeTargetChanged();

        const activeBabies = facts.babies.filter(({ active }) => active);
        const open: Array<{ caseId: string; rank: number; trimBlocked: boolean }> = [];
        const retiredSubmittedDates: string[] = [];
        const finalizedCases: typeof facts.cases = [];
        for (const entry of facts.cases) {
            const rank = activeBabies.findIndex(({ id }) => id === entry.babyId) + 1;
            if (IMMUTABLE_FINALIZATION_STATUSES.has(entry.status)) finalizedCases.push(entry);
            else if (entry.babyId !== null && rank === 0) retiredSubmittedDates.push(...entry.submittedDates);
            else open.push({
                caseId: entry.caseId,
                rank: rank || Infinity,
                trimBlocked: entry.status === "MIGRATION_REVIEW_REQUIRED" || entry.documentsBlockTrim,
            });
        }
        open.sort((left, right) => left.rank - right.rank);

        const calendar = withClientServiceDays(
            params.calendar ?? await this.holidayCalendar.forBranch(branchId, { fresh: true }),
            client,
        );
        const cases: ClientEndDateChangeCaseViewInput[] = [];
        const classificationCases: ClientEndDateChangeCase[] = [];
        for (const { caseId, trimBlocked } of open) {
            const source = await loadCase(caseId);
            if (!source) throw writeTargetChanged();
            const entry = { source, projection: resolveServiceRecordScheduleProjection(source, calendar) };
            cases.push(entry);
            classificationCases.push({ ...clientEndDateChangeCase(entry), trimBlocked });
        }

        const classification = classifyClientEndDateChange({
            clientId,
            client: {
                ...client,
                serviceDays: {
                    saturday: client.allowSaturdayService,
                    sunday: client.allowSundayService,
                    holiday: client.allowHolidayService,
                },
            },
            liveSchedule,
            requestedEndDate: endDate,
            calendar,
            finalizedCases,
            retiredSubmittedDates,
            archivedSubmission: facts.hasArchivedSubmission,
            cases: classificationCases,
        });
        return { classification, facts, cases, finalizedCases, calendar };
    }

    async preview(
        branchId: string,
        clientId: number,
        { endDate, expectedEndDate }: EndDateInput,
    ): Promise<ClientEndDateChangePreview> {
        const { classification, facts, cases, finalizedCases, calendar } = await this.classify(
            null,
            (caseId) => this.repository.loadSource(branchId, { clientId, caseId }),
            { branchId, clientId, endDate, expectedEndDate },
        );
        const { kind, decisionKey, period, sessionCount, refusalCode } = classification;
        const refusal = kind === "REFUSED" && refusalCode ? {
            code: refusalCode,
            title: PROBLEM_CATALOG[refusalCode].title["ko-KR"],
            detail: PROBLEM_CATALOG[refusalCode].detail["ko-KR"],
        } : null;

        // A finalized case can supply the display, but never the open-case trim plan.
        const displayCase = cases.length === 0 && (kind === "TRIM" || kind === "EXTEND") ? finalizedCases[0] : undefined;
        const source = displayCase ? await this.repository.loadSource(branchId, { clientId, caseId: displayCase.caseId }) : null;
        if (displayCase && (!source || source.caseVersion !== displayCase.version || source.caseLifecycle.status !== displayCase.status)) {
            throw writeTargetChanged();
        }
        const finalizedCase = source ? { source, projection: resolveServiceRecordScheduleProjection(source, calendar) } : undefined;

        const { client } = facts;
        const trims = kind === "TRIM" ? classification.trim ?? [] : [];
        const loweredCounts = trims.filter(({ before, after }) => after < before).map(({ after }) => after);
        let count = loweredCounts.length > 0 ? Math.min(...loweredCounts) : null;
        if (count !== null && cases.some(({ source }) => source.client.serviceStatus === "terminated")) {
            const { rule, counts } = await this.repository.loadSessionCutRule(branchId, clientId, { requestedEndDate: endDate });
            const afterCounts = new Map(counts);
            for (const { caseId, after } of trims) afterCounts.set(caseId, after);
            count = chooseSessionCutCount(counts, afterCounts, rule);
        }
        const cut = count === null ? null : applySessionCut(client, count);
        const sessionCut = cut && cut.duration !== null && client.duration !== null ? {
            duration: { before: client.duration, after: cut.duration },
            fullPrice: { before: client.fullPrice, after: cut.fullPrice },
            grant: { before: client.grant, after: cut.grant },
            actualPrice: { before: client.actualPrice, after: cut.actualPrice },
        } : null;

        return {
            kind, decisionKey, period, sessionCount, refusal, sessionCut,
            preview: buildClientEndDateChangeView({
                classification, requestedEndDate: endDate, client: facts.client, liveSchedule: facts.liveSchedule, cases, finalizedCase,
            }),
        };
    }

    async loadTerminationSettlementInput(
        tx: Prisma.TransactionClient | null,
        branchId: string,
        clientId: number,
        options: TerminationSettlementOptions,
    ): Promise<LoadedTerminationSettlementInput | null> {
        const facts = await this.repository.loadClientTerminationFacts(tx, branchId, clientId);
        if (!facts) return null;
        return this.buildTerminationSettlementInput(tx, branchId, clientId, facts, options);
    }

    private async buildTerminationSettlementInput(
        tx: Prisma.TransactionClient | null,
        branchId: string,
        clientId: number,
        facts: ClientTerminationFacts,
        { calendar, actorUserId, casesBeforePress }: TerminationSettlementOptions,
    ): Promise<LoadedTerminationSettlementInput> {
        const { client, hasLiveSchedule } = facts;
        const clientCalendar = withClientServiceDays(calendar, client);
        const activeBabyIds = new Set(facts.babies.filter(({ active }) => active).map(({ id }) => id));
        const cases: TerminationSettlementCase[] = [];
        for (const entry of facts.cases) {
            const { caseId, status, babyId, documentsBlockTrim, hasCurrentRevision } = entry;
            const finalized = DATE_EDITABLE_FINALIZED_STATUSES.has(status);
            const flags = {
                statusBeforePress: casesBeforePress?.[caseId]?.status ?? status,
                retired: babyId !== null && !activeBabyIds.has(babyId),
                finalizing: status === SERVICE_RECORD_CASE_STATUS.FINALIZING,
                finalized,
                documentsBlockTrim,
                hasCurrentRevision,
            };
            if (finalized) {
                cases.push({
                    caseId, requiredSessionCount: entry.requiredSessionCount, rows: entry.rows,
                    planned: [], blockingReasons: [], ...flags,
                });
                continue;
            }

            const target = { clientId, caseId };
            const source = tx
                ? await this.repository.loadSourceInTransaction(tx, branchId, target)
                : await this.repository.loadSource(branchId, target);
            if (!source || source.caseVersion !== entry.version || source.caseLifecycle.status !== status) {
                throw writeTargetChanged();
            }
            const projection = resolveServiceRecordScheduleProjection(source, clientCalendar);
            const { requiredSessionCount, planned, blockingReasons, rows } = clientEndDateChangeCase({ source, projection });
            cases.push({ caseId, requiredSessionCount, planned, blockingReasons, rows, ...flags });
        }
        const { startDate, endDate, duration } = client;
        return { input: { client: { startDate, endDate, duration }, actorIsUuid: isUUID(actorUserId ?? ""), cases }, client, hasLiveSchedule };
    }

    async previewTermination(
        branchId: string,
        clientId: number,
        { actorUserId, now }: { actorUserId: string | null | undefined; now: Date },
    ): Promise<ClientTerminationPreview> {
        const facts = await this.repository.loadClientTerminationFacts(null, branchId, clientId);
        if (!facts) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));

        const terminated = facts.client.serviceStatus === SERVICE_STATUS.TERMINATED;
        const marker = terminated ? await this.repository.loadClientTerminationPreviewMarker(branchId, clientId) : null;
        if (terminated && !marker) return { state: "legacy" };
        if (marker && marker.kind !== "pending") {
            const { kind, reason, resolvedAt, beforePayload, afterPayload } = marker;
            const resolution = { resolvedAt: resolvedAt.toISOString(), details: { beforePayload, afterPayload } };
            return kind === "settled" ? { state: "settled", ...resolution } : { state: "skipped", reason, ...resolution };
        }
        if (marker && !marker.snapshotComparison) throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));

        const calendar = await this.holidayCalendar.forBranch(branchId, { fresh: true });
        const { input, client, hasLiveSchedule } = await this.buildTerminationSettlementInput(null, branchId, clientId, facts, {
            calendar,
            actorUserId: marker ? marker.actorUserId : actorUserId,
            casesBeforePress: marker ? Object.fromEntries(marker.cases.map((entry) => [entry.id, entry])) : undefined,
        });
        const { outcome, endDate, clientCount, cases } = planTerminationSettlement(input);
        const cut = clientCount === null ? null : applySessionCut(client, clientCount);
        const { kstDate } = getServiceRecordKstDay(marker?.terminatedAt ?? now);
        const estimate = {
            terminatedOn: kstDate.toISOString().slice(0, 10),
            endDate: { before: client.endDate, estimate: outcome === "SETTLE" ? endDate : client.endDate, basis: outcome },
            sessionCount: { before: client.duration, estimate: clientCount ?? client.duration },
            sessionCut: cut && cut.duration !== null && client.duration !== null ? {
                duration: { before: client.duration, after: cut.duration },
                fullPrice: { before: client.fullPrice, after: cut.fullPrice },
                grant: { before: client.grant, after: cut.grant },
                actualPrice: { before: client.actualPrice, after: cut.actualPrice },
            } : null,
            cases: cases.map((entry) => ({
                caseId: entry.caseId,
                result: entry.result,
                before: entry.before,
                after: entry.result === "NOT_COUNTED" ? null : entry.result === "KEPT" ? entry.before : entry.after,
                reason: entry.result === "KEPT" ? entry.reason : null,
            })),
        };
        if (marker?.snapshotComparison) {
            return {
                state: "pending", ...estimate,
                recordWindowClosesAt: marker.recordWindowClosesAt?.toISOString() ?? null,
                editedAfterPress: marker.snapshotComparison.changed,
                differences: marker.snapshotComparison.differences,
            };
        }
        return {
            state: "estimate", ...estimate,
            recordWindowClosesAt: hasLiveSchedule ? nextTerminationMidnight(now).toISOString() : null,
        };
    }
}
