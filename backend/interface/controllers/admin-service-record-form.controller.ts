import {
    Controller,
    Get,
    Header,
    Param,
    ParseIntPipe,
    ParseUUIDPipe,
    Query,
    Res,
    StreamableFile,
    UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import { ServiceRecordFormService } from "application/services/service-record-form.service";
import { codeOnlyProblemException } from "application/utils/problem-bodies";
import { BranchManagerGuard } from "infrastructure/auth/branch-manager.guard";
import { JwtGuard } from "infrastructure/auth/jwt.guard";
import { CurrentTenant, TenantGuard, type VerifiedTenantPrincipal } from "infrastructure/tenant";

const validationProblem = () => codeOnlyProblemException("VALIDATION_FAILED");

@Controller("admin/service-records")
@UseGuards(JwtGuard, TenantGuard, BranchManagerGuard)
export class AdminServiceRecordFormController {
    constructor(private readonly forms: ServiceRecordFormService) {}

    @Get("client/:clientId/form-pages/:page")
    @Header("Cache-Control", "private, no-store")
    async renderPage(
        @CurrentTenant() tenant: VerifiedTenantPrincipal,
        @Param("clientId", new ParseIntPipe({ exceptionFactory: validationProblem })) clientId: number,
        @Param("page") pageSegment: string,
        @Query("caseId", new ParseUUIDPipe({ exceptionFactory: validationProblem })) caseId: string,
        @Res({ passthrough: true }) response: Response,
    ): Promise<StreamableFile> {
        const page = Number(pageSegment);
        if (!/^\d+$/.test(pageSegment) || !Number.isSafeInteger(page) || page < 1) throw validationProblem();

        const { png, pageCount, stamp } = await this.forms.renderPage(tenant.branchId, clientId, caseId, page);
        response.setHeader("X-Form-Page-Count", String(pageCount));
        response.setHeader("X-Form-Stamp", stamp);
        return new StreamableFile(png, { type: "image/png" });
    }
}
