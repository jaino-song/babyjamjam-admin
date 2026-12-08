import { Inject, Injectable } from "@nestjs/common";
import { codeOnlyProblemException } from "application/utils/problem-bodies";
import {
    SERVICE_RECORD_FORM_SOURCE_REPOSITORY,
    type ServiceRecordFormSourceRepository,
} from "domain/repositories/service-record-form-source.repository.interface";
import {
    ServiceRecordFormPageOutOfRangeError,
    ServiceRecordFormRenderer,
    ServiceRecordFormUnavailableError,
} from "infrastructure/pdf/service-record-form-renderer";
import { buildServiceRecordFormPages } from "./service-record-form-pages";

@Injectable()
export class ServiceRecordFormService {
    constructor(
        @Inject(SERVICE_RECORD_FORM_SOURCE_REPOSITORY)
        private readonly repository: ServiceRecordFormSourceRepository,
        private readonly renderer: ServiceRecordFormRenderer,
    ) {}

    async renderPage(
        branchId: string, clientId: number, caseId: string, page: number,
    ): ReturnType<ServiceRecordFormRenderer["render"]> {
        const source = await this.repository.find(branchId, clientId, caseId);
        if (!source) throw codeOnlyProblemException("RESOURCE_NOT_FOUND");

        const pages = buildServiceRecordFormPages(source);
        try {
            return await this.renderer.render(pages, page);
        } catch (error) {
            if (error instanceof ServiceRecordFormPageOutOfRangeError) {
                throw codeOnlyProblemException("RESOURCE_NOT_FOUND");
            }
            if (error instanceof ServiceRecordFormUnavailableError) {
                throw codeOnlyProblemException("DEPENDENCY_UNAVAILABLE");
            }
            throw error;
        }
    }
}
