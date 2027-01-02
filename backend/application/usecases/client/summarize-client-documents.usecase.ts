import { Inject, Injectable, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import { HolidayCalendarService } from "application/services/holiday-calendar.service";
import { selectCurrentContractDocument } from "application/utils/current-contract-document";
import { resolveEformsignDocDisplayStatus } from "application/utils/eformsign-doc-display-status";
import {
    configuredServiceRecordTemplateIds,
    isServiceRecordEformsignDocument,
} from "application/utils/eformsign-document-kind";
import {
    getDocumentStatusCategory,
    isProviderReviewStep,
    type EformsignListDoc,
} from "application/utils/eformsign-document-list";
import {
    EFORMSIGN_DOC_REPOSITORY,
    type ClientDocumentStateRow,
    type IEformsignDocRepository,
} from "domain/repositories/eformsign-doc.repository.interface";

export const CLIENT_DOCUMENT_FILTER_VALUES = ["review", "pending", "expired"] as const;
export type ClientDocumentFilter = (typeof CLIENT_DOCUMENT_FILTER_VALUES)[number];

/** Which of a client's documents need attention, for the client list's chips and row badges. */
export interface ClientDocumentState {
    clientId: number;
    /** 검토 필요 contract. An older contract still counts: the client detail lists it too. */
    contractReview: boolean;
    /** 검토 필요 service record. */
    serviceRecordReview: boolean;
    /** A contract waiting for the customer's signature. */
    pending: boolean;
    /** The client's current contract expired. An older expired contract asks nothing of anyone. */
    expired: boolean;
}

export interface ClientDocumentSummary {
    /** Clients, not documents: one client with two review documents counts once. */
    counts: Record<ClientDocumentFilter, number>;
    clients: ClientDocumentState[];
}

const matchesFilter = (state: ClientDocumentState, filter: ClientDocumentFilter): boolean =>
    filter === "review" ? state.contractReview || state.serviceRecordReview : state[filter];

/**
 * Reads every linked document of a branch once and judges it with the same display-status rule the
 * client detail and the document list use, so a chip never disagrees with the document it points to.
 */
@Injectable()
export class SummarizeClientDocumentsUsecase {
    constructor(
        @Inject(EFORMSIGN_DOC_REPOSITORY)
        private readonly eformsignDocRepository: IEformsignDocRepository,
        private readonly holidayCalendar: HolidayCalendarService,
        @Optional() private readonly configService?: ConfigService,
    ) {}

    async execute(branchId: string, now: Date = new Date()): Promise<ClientDocumentSummary> {
        const rows = await this.eformsignDocRepository.findClientDocumentStateRows(branchId);
        const listDocs = new Map(rows.map((row) => [row.documentId, toListDoc(row)] as const));
        // Only review-step documents depend on the end date; parsing every payload would tax the list.
        const reviewStepIds = [...listDocs.values()]
            .filter((doc) => getDocumentStatusCategory(doc) === "in-progress" && isProviderReviewStep(doc))
            .map((doc) => doc.id);
        const [endDates, calendar] = await Promise.all([
            this.eformsignDocRepository.findContractEndDatesByDocumentIds(reviewStepIds),
            this.holidayCalendar.forBranch(branchId),
        ]);
        const serviceRecordTemplateIds = configuredServiceRecordTemplateIds(this.configService);

        const rowsByClientId = new Map<number, ClientDocumentStateRow[]>();
        for (const row of rows) {
            const clientRows = rowsByClientId.get(row.clientId);
            if (clientRows) clientRows.push(row);
            else rowsByClientId.set(row.clientId, [row]);
        }

        const clients: ClientDocumentState[] = [];
        for (const [clientId, clientRows] of rowsByClientId) {
            const currentContract = selectCurrentContractDocument(clientRows, serviceRecordTemplateIds);
            const state: ClientDocumentState = {
                clientId,
                contractReview: false,
                serviceRecordReview: false,
                pending: false,
                expired: false,
            };
            for (const row of clientRows) {
                // Kept in the rows only so that it can still be the current contract.
                if (row.permanentPurgeRequestedAt !== null) continue;
                const endDate = endDates.get(row.documentId);
                const status = resolveEformsignDocDisplayStatus({
                    ...listDocs.get(row.documentId)!,
                    ...(endDate ? { contract_end_date: endDate } : {}),
                }, now, calendar);
                const isServiceRecord = isServiceRecordEformsignDocument(row, serviceRecordTemplateIds);
                if (status === "review") {
                    if (isServiceRecord) state.serviceRecordReview = true;
                    else state.contractReview = true;
                }
                if (status === "pending" && !isServiceRecord) state.pending = true;
                if (status === "expired" && row === currentContract) state.expired = true;
            }
            if (CLIENT_DOCUMENT_FILTER_VALUES.some((filter) => matchesFilter(state, filter))) {
                clients.push(state);
            }
        }

        const count = (filter: ClientDocumentFilter) =>
            clients.filter((state) => matchesFilter(state, filter)).length;
        return {
            counts: { review: count("review"), pending: count("pending"), expired: count("expired") },
            clients,
        };
    }

    async findClientIds(branchId: string, filter: ClientDocumentFilter): Promise<number[]> {
        const { clients } = await this.execute(branchId);
        return clients.filter((state) => matchesFilter(state, filter)).map(({ clientId }) => clientId);
    }
}

function toListDoc(row: ClientDocumentStateRow): EformsignListDoc {
    return {
        id: row.documentId,
        isVoided: row.voidedAt !== null,
        current_status: {
            status_type: row.statusType,
            step_type: row.stepType,
            step_name: row.stepName,
        },
    };
}
