import { Inject, Injectable } from "@nestjs/common";
import {
    EFORMSIGN_DOC_REPOSITORY,
    IEformsignDocRepository,
    ReviewStageContract,
} from "domain/repositories/eformsign-doc.repository.interface";

/**
 * Contracts at the provider review request (070) or provider confirm step (060),
 * with auto-finalize bookkeeping for the dashboard's 검토 필요 계약서 card.
 * Branch scoping is the caller's job:
 * the same pool feeds the (unscoped) nightly scheduler.
 */
@Injectable()
export class ListReviewStageContractsUsecase {
    constructor(
        @Inject(EFORMSIGN_DOC_REPOSITORY)
        private readonly eformsignDocRepository: IEformsignDocRepository,
    ) {}

    async execute(): Promise<ReviewStageContract[]> {
        return this.eformsignDocRepository.findReviewStageContracts();
    }
}
