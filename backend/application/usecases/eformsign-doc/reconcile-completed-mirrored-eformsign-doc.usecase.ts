import { Inject, Injectable, Optional } from "@nestjs/common";

import { ServiceRecordLifecycleService } from "application/services/service-record-lifecycle.service";
import {
    EFORMSIGN_DOCUMENT_MIRROR_REPOSITORY,
    IEformsignDocumentMirrorRepository,
} from "domain/repositories/eformsign-document-mirror.repository.interface";
import { EformsignApiDocumentResponse } from "domain/repositories/eformsign.client.interface";

import {
    LinkMirroredEformsignDocByPhoneUsecase,
    LinkMirroredEformsignDocOptions,
    LinkMirroredEformsignDocResult,
    ExpectedEformsignMirrorGeneration,
} from "./link-mirrored-eformsign-doc-by-phone.usecase";

/**
 * Applies only durable completion effects recovered from a fully mirrored
 * document. Webhook claims and live-update publication stay with the webhook.
 */
@Injectable()
export class ReconcileCompletedMirroredEformsignDocUsecase {
    constructor(
        private readonly linkMirroredDocumentByPhoneUsecase: LinkMirroredEformsignDocByPhoneUsecase,
        @Inject(EFORMSIGN_DOCUMENT_MIRROR_REPOSITORY)
        private readonly mirrorRepository: IEformsignDocumentMirrorRepository,
        @Optional()
        private readonly serviceRecordLifecycle?: ServiceRecordLifecycleService,
    ) {}

    async execute(params: {
        documentId: string;
        /** @deprecated The reconciler fences and consumes the current stored detail. */
        detail: EformsignApiDocumentResponse;
        options?: LinkMirroredEformsignDocOptions;
        deferServiceRecordLifecycle?: boolean;
    }): Promise<LinkMirroredEformsignDocResult> {
        const expectedMirrorGeneration = await this.currentReadyMirrorGeneration(
            params.documentId,
        );
        if (!expectedMirrorGeneration) {
            return "mirror_not_ready";
        }
        const linkResult = await this.linkMirroredDocumentByPhoneUsecase.execute(
            params.documentId,
            params.options,
            expectedMirrorGeneration,
        );
        if (linkResult !== "skipped") {
            return linkResult;
        }
        const state = await this.mirrorRepository.findState(params.documentId);
        if (!isCurrentVersionReady(state) || !state.branchId) {
            return linkResult;
        }

        if (!params.deferServiceRecordLifecycle) {
            await this.completeServiceRecordSnapshotFromReadyMirror({
                branchId: state.branchId,
                documentId: params.documentId,
                mirrorVersion: {
                    detailSourceUpdatedDate: state.detailSourceUpdatedDate,
                    detailSyncedAt: state.detailSyncedAt,
                },
            });
        }
        return linkResult;
    }

    /**
     * Completion webhooks claim the branch-owned status after the mirror is ready.
     * Re-read that ready generation after the claim so service-record lifecycle
     * completion observes the relational status projection instead of its pre-claim
     * value. `null` means the mirror is not ready and must be retried; a boolean
     * means the mirror was ready and reports whether local lifecycle state changed.
     */
    async reconcileServiceRecordSnapshotCompletion(
        documentId: string,
    ): Promise<boolean | null> {
        const state = await this.mirrorRepository.findState(documentId);
        if (!isCurrentVersionReady(state) || !state.branchId) {
            return null;
        }
        return this.completeServiceRecordSnapshotFromReadyMirror({
            branchId: state.branchId,
            documentId,
            mirrorVersion: {
                detailSourceUpdatedDate: state.detailSourceUpdatedDate,
                detailSyncedAt: state.detailSyncedAt,
            },
        });
    }

    private async currentReadyMirrorGeneration(
        documentId: string,
    ): Promise<ExpectedEformsignMirrorGeneration | null> {
        const state = await this.mirrorRepository.findState(documentId);
        if (!isCurrentVersionReady(state)) return null;
        return {
            detailSourceUpdatedDate: state.detailSourceUpdatedDate,
            detailSyncedAt: state.detailSyncedAt,
        };
    }

    private async completeServiceRecordSnapshotFromReadyMirror(params: {
        branchId: string;
        documentId: string;
        mirrorVersion: {
            detailSourceUpdatedDate: Date;
            detailSyncedAt: Date;
        };
    }): Promise<boolean> {
        return (await this.serviceRecordLifecycle
            ?.completeServiceRecordSnapshotIfReady(params)) ?? false;
    }
}

function isCurrentVersionReady(state: Awaited<ReturnType<IEformsignDocumentMirrorRepository["findState"]>>): state is NonNullable<Awaited<ReturnType<IEformsignDocumentMirrorRepository["findState"]>>> & {
    detailPayload: EformsignApiDocumentResponse;
    detailSourceUpdatedDate: Date;
    detailSyncedAt: Date;
} {
    if (
        !state?.detailPayload
        || !state.detailSourceUpdatedDate
        || !state.detailSyncedAt
        || state.syncStatus !== "ready"
        || Boolean(state.permanentPurgeRequestedAt)
    ) {
        return false;
    }
    return ["document", "audit_trail"].every((fileType) =>
        state.files.some((file) =>
            file.fileType === fileType
            && file.sourceUpdatedDate.getTime()
                === state.detailSourceUpdatedDate!.getTime(),
        ),
    );
}
