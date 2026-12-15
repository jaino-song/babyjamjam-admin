import { ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { PROBLEM_CATALOG } from "@babyjamjam/shared/errors/problem-details";
import type { ClientEndDateChangePreview } from "@babyjamjam/shared/types/service-record";
import {
    buildClientEndDateChangeView,
    classifyClientEndDateChange,
    clientEndDateChangeCase,
    type ClientEndDateChangeCase,
    type ClientEndDateChangeCaseViewInput,
} from "application/policies/client-end-date-change.policy";
import { resolveServiceRecordScheduleProjection } from "application/policies/service-record-edit-preview.policy";
import { codeOnlyProblemBody } from "application/utils/problem-bodies";
import {
    SERVICE_RECORD_EDIT_REPOSITORY,
    type IServiceRecordEditRepository,
    type ServiceRecordEditSource,
} from "domain/repositories/service-record-edit.repository.interface";
import { applySessionCut } from "domain/services/client-session-cut";
import type { KrBusinessDayCalendar } from "domain/utils/business-days";
import { withClientServiceDays } from "domain/utils/client-service-days";
import { HolidayCalendarService } from "./holiday-calendar.service";
import { IMMUTABLE_FINALIZATION_STATUSES } from "./service-record-lifecycle.service";

interface EndDateInput {
    endDate: string;
    expectedEndDate?: string | null;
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
        const loweredCounts = kind === "TRIM"
            ? classification.trim?.filter(({ before, after }) => after < before).map(({ after }) => after) ?? []
            : [];
        const cut = loweredCounts.length > 0 ? applySessionCut(client, Math.min(...loweredCounts)) : null;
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
}
