import { Inject, Injectable, Logger, NotFoundException, Optional } from "@nestjs/common";
import { codeOnlyProblemBody } from "application/utils/problem-bodies";
import {
    EFORMSIGN_DOCUMENT_KIND,
    EformsignDocEntity,
    EformsignDocumentKind,
} from "domain/entities/eformsign-doc.entity";
import { ClientEntity } from "domain/entities/client.entity";
import { EFORMSIGN_DOC_REPOSITORY, IEformsignDocRepository } from "domain/repositories/eformsign-doc.repository.interface";
import { CLIENT_REPOSITORY, IClientRepository } from "domain/repositories/client.repository.interface";
import { HolidayCalendarService } from "application/services/holiday-calendar.service";
import { EformsignDocumentSnapshotService } from "application/services/eformsign-document-snapshot.service";
import { clientAgentTargetVersion } from "application/usecases/client/client-agent-target";

export interface CreateEformsignDocParams {
    documentId: string;
    documentName?: string | null;
    templateName?: string | null;
    customerName?: string | null;
    creatorName?: string | null;
    lastEditorName?: string | null;
    stepRecipientTypes?: string[] | null;
    clientId: number;
    statusType: string;
    statusDetail: string;
    stepType: string;
    stepIndex: string;
    stepName: string;
    stepRecipientType: string;
    stepRecipientName: string;
    stepRecipientSms: string;
    expiredDate: Date;
    linkToClient?: boolean; // If true, also update client.e_doc_id
    documentKind?: EformsignDocumentKind | null;
    employeeScheduleId?: number | null;
    templateId?: string | null;
    /** Internal adopt-path fence; ordinary document creation must leave this unset. */
    preserveExistingMirrorProjection?: boolean;
    /** Inferred adoption only: do not overwrite a client linked since inference. */
    expectedOwnerClientId?: number;
    /** Approval target hash used to prevent a stale post-provider client link. */
    clientTargetVersion?: string;
}

export type CreateEformsignDocWarning = "client_link_failed" | "mirror_sync_failed";

export type CreateEformsignDocResult = EformsignDocEntity & {
    warnings?: CreateEformsignDocWarning[];
};

@Injectable()
export class CreateEformsignDocUsecase {
    private readonly logger = new Logger(CreateEformsignDocUsecase.name);

    constructor(
        @Inject(EFORMSIGN_DOC_REPOSITORY)
        private readonly eformsignDocRepository: IEformsignDocRepository,
        @Inject(CLIENT_REPOSITORY)
        private readonly clientRepository: IClientRepository,
        private readonly holidayCalendar: HolidayCalendarService,
        @Optional()
        private readonly documentSnapshotService?: EformsignDocumentSnapshotService,
    ) {}

    async execute(
        branchid: string,
        params: CreateEformsignDocParams
    ): Promise<CreateEformsignDocResult> {
        const now = new Date();
        const linkedClient = params.linkToClient
            ? await this.resolveLinkedClient(branchid, params)
            : null;
        const clientId = linkedClient?.id ?? params.clientId;
        if (!linkedClient && !await this.clientRepository.findById(branchid, clientId)) {
            throw new NotFoundException(codeOnlyProblemBody("RESOURCE_NOT_FOUND"));
        }

        const entity = EformsignDocEntity.create({
            documentId: params.documentId,
            documentName: params.documentName?.trim() || null,
            documentNumber: null,
            templateName: params.templateName?.trim() || null,
            // No fallback to the linked client's name. The contract paths already pass the
            // same value they wrote into the document, and adopt passes what it extracted —
            // so a null here means the document genuinely carries no customer-name field,
            // and the list resolves those through its own chain rather than the client row.
            // Substituting would make the mirror disagree with what the list shows.
            customerName: params.customerName?.trim() || null,
            creatorName: params.creatorName?.trim() || null,
            lastEditorName: params.lastEditorName?.trim() || null,
            stepRecipientTypes: params.stepRecipientTypes ?? null,
            clientId,
            createdDate: now,
            statusType: params.statusType,
            statusDetail: params.statusDetail,
            stepType: params.stepType,
            stepIndex: params.stepIndex,
            stepName: params.stepName,
            stepRecipientType: params.stepRecipientType,
            stepRecipientName: params.stepRecipientName,
            stepRecipientSms: params.stepRecipientSms,
            expiredDate: params.expiredDate,
            expired: false,
            documentKind: params.documentKind ?? (params.linkToClient ? EFORMSIGN_DOCUMENT_KIND.CONTRACT : null),
            employeeScheduleId: params.employeeScheduleId ?? null,
            templateId: params.templateId ?? null,
        });
        const createdDoc = params.preserveExistingMirrorProjection || params.expectedOwnerClientId !== undefined
            ? await this.eformsignDocRepository.upsertByDocumentId(
                branchid,
                entity,
                {
                    ...(params.preserveExistingMirrorProjection ? { preserveExistingMirrorProjection: true } : {}),
                    ...(params.expectedOwnerClientId === undefined ? {} : { expectedOwnerClientId: params.expectedOwnerClientId }),
                },
            )
            : await this.eformsignDocRepository.upsertByDocumentId(branchid, entity);
        const warnings: CreateEformsignDocWarning[] = [];

        // If linkToClient is true, also update client.e_doc_id to track this document
        if (params.linkToClient) {
            try {
                const client = linkedClient ?? await this.clientRepository.findById(branchid, clientId);
                if (client) {
                    // The client update uses the branch calendar to fill a missing duration.
                    const calendar = await this.holidayCalendar.forBranch(branchid, { fresh: true });
                    const updates = { eDocId: params.documentId };
                    let linked = await this.clientRepository.updateIfTargetVersion(
                        branchid,
                        client.id,
                        params.clientTargetVersion || clientAgentTargetVersion(client),
                        updates,
                        calendar,
                    );
                    if (!linked && !params.clientTargetVersion) {
                        const current = await this.clientRepository.findById(branchid, client.id);
                        if (current) {
                            linked = await this.clientRepository.updateIfTargetVersion(
                                branchid,
                                client.id,
                                clientAgentTargetVersion(current),
                                updates,
                                calendar,
                            );
                        }
                    }
                    if (!linked) {
                        throw new Error("Client changed before contract link could be persisted");
                    }
                    this.logger.log(`Linked document ${params.documentId} to client ${client.id}`);
                } else {
                    this.logger.warn(`Client ${clientId} not found, skipping e_doc_id update`);
                }
            } catch (error) {
                this.logger.error(`Failed to link document to client: ${error}`);
                warnings.push("client_link_failed");
            }
        }

        if (branchid) {
            try {
                await this.documentSnapshotService?.bumpVersion(branchid);
            } catch {
                // 캐시 무효화 실패가 문서 생성 성공을 되돌리면 안 된다.
                this.logger.warn("Failed to invalidate document snapshot after document creation");
            }
        }

        return Object.assign(createdDoc, warnings.length > 0 ? { warnings } : {});
    }

    private async resolveLinkedClient(
        branchid: string,
        params: CreateEformsignDocParams,
    ): Promise<ClientEntity | null> {
        // Only the client the caller named is linked. A recipient phone alone never
        // selects a different client (business rule 계약-05).
        return this.clientRepository.findById(branchid, params.clientId);
    }
}
