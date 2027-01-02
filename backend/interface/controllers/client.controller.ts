import { hasAllocationInput } from "application/services/client-allocation.service";
import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Header, HttpCode, Optional, Param, ParseIntPipe, Query, Patch, Post, UseGuards } from "@nestjs/common";
import type { ClientEndDateChangePreview, ClientTerminationPreview } from "@babyjamjam/shared/types/service-record";
import { ClientEndDateChangeService } from "application/services/client-end-date-change.service";
import { ClientService } from "application/services/client.service";
import {
    CLIENT_DOCUMENT_FILTER_VALUES,
    SummarizeClientDocumentsUsecase,
    type ClientDocumentFilter,
    type ClientDocumentSummary,
} from "application/usecases/client/summarize-client-documents.usecase";
import {
    CLIENT_LIST_TAB_VALUES,
    ClientEndDateChangePreviewDto,
    CreateClientDto,
    CreateClientWithEmployeeActivationDto,
    UpdateClientDto,
    TerminateServiceDto,
    RequestReplacementDto,
} from "interface/dto/client.dto";
import type { ClientListTab } from "interface/dto/client.dto";
import { JwtGuard } from "infrastructure/auth/jwt.guard";
import { CurrentTenant, TenantGuard, type VerifiedTenantPrincipal } from "infrastructure/tenant";
import { parseInteger } from "interface/parse-integer";
import { codeOnlyProblemBody, codeOnlyProblemException, problemBody } from "application/utils/problem-bodies";

function parseClientListTab(value: string | undefined): ClientListTab {
    if (value === undefined || value === "") return "all";
    if ((CLIENT_LIST_TAB_VALUES as readonly string[]).includes(value)) {
        return value as ClientListTab;
    }

    throw new BadRequestException(problemBody("VALIDATION_FAILED", {
        pointer: "/tab",
        code: "INVALID_VALUE",
        detail: "tab 값이 올바르지 않아요.",
    }));
}

function parseClientDocumentFilter(value: string | undefined): ClientDocumentFilter | undefined {
    if (value === undefined || value === "") return undefined;
    if ((CLIENT_DOCUMENT_FILTER_VALUES as readonly string[]).includes(value)) {
        return value as ClientDocumentFilter;
    }

    throw new BadRequestException(problemBody("VALIDATION_FAILED", {
        pointer: "/documentFilter",
        code: "INVALID_VALUE",
        detail: "documentFilter 값이 올바르지 않아요.",
    }));
}

@Controller("clients")
@UseGuards(JwtGuard, TenantGuard)
export class ClientController {
    constructor(
        private readonly clientService: ClientService,
        @Optional() private readonly endDateChange?: ClientEndDateChangeService,
        @Optional() private readonly clientDocuments?: SummarizeClientDocumentsUsecase,
    ) {}

    private requireClientDocuments(): SummarizeClientDocumentsUsecase {
        if (!this.clientDocuments) throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        return this.clientDocuments;
    }

    @Post()
    create(@CurrentTenant() tenant: { branchId?: string }, @Body() dto: CreateClientDto) {
        return this.createClient(tenant.branchId ?? "", dto);
    }

    @Post("with-employee-activation")
    createWithEmployeeActivation(
        @CurrentTenant() tenant: { branchId?: string },
        @Body() dto: CreateClientWithEmployeeActivationDto,
    ) {
        return this.createClient(tenant.branchId ?? "", dto, dto.confirmedUnavailableEmployeeIds);
    }

    private createClient(
        branchId: string,
        dto: CreateClientDto,
        confirmedUnavailableEmployeeIds?: number[],
    ) {
        return this.clientService.create(branchId, {
            name: dto.name,
            primaryEmployeeId: dto.primaryEmployeeId,
            secondaryEmployeeId: dto.providers === undefined ? dto.secondaryEmployeeId ?? null : dto.secondaryEmployeeId,
            address: dto.address ?? null,
            phone: dto.phone ?? null,
            type: dto.type ?? null,
            duration: dto.duration ?? null,
            allowBusinessDayMismatch: dto.allowBusinessDayMismatch,
            confirmedUnavailableEmployeeIds,
            fullPrice: dto.fullPrice ?? null,
            grant: dto.grant ?? null,
            actualPrice: dto.actualPrice ?? null,
            startDate: dto.startDate ?? null,
            endDate: dto.endDate ?? null,
            copaymentReceivedDate: dto.copaymentReceivedDate,
            careCenter: dto.careCenter ?? null,
            voucherClient: dto.voucherClient,
            birthday: dto.birthday ?? null,
            dueDate: dto.dueDate ?? null,
            birthDate: dto.birthDate ?? null,
            serviceStatus: dto.serviceStatus ?? null,
            breastPump: dto.breastPump,
            allowSaturdayService: dto.allowSaturdayService,
            allowSundayService: dto.allowSundayService,
            allowHolidayService: dto.allowHolidayService,
            areaId: dto.areaId ?? null,
            suppressGreetingSms: dto.suppressGreetingSms,
            applyMessageAutomation: dto.applyMessageAutomation,
            smsAutomationEnabled: dto.smsAutomationEnabled,
            reuseExistingClient: dto.reuseExistingClient,
            source: dto.source,
            ...(hasAllocationInput(dto) ? {
                fetalType: dto.fetalType,
                babyCount: dto.babyCount,
                providers: dto.providers,
                babyAssignments: dto.babyAssignments,
                voucherIssuanceYear: dto.voucherIssuanceYear,
            } : {}),
        });
    }

    @Get()
    async findAll(
        @CurrentTenant() tenant: { branchId?: string },
        @Query("page") page?: string,
        @Query("limit") limit?: string,
        @Query("search") search?: string,
        @Query("filter") filter?: string,
        @Query("tab") tab?: string,
        @Query("documentFilter") documentFilter?: string,
    ) {
        if (filter) {
            return this.clientService.findByFilter(tenant.branchId ?? "", filter);
        }
        const parsedDocumentFilter = parseClientDocumentFilter(documentFilter);
        if (parsedDocumentFilter) {
            const branchid = tenant.branchId ?? "";
            const parsedPage = parseInteger(page, "page", { defaultValue: 1, min: 1 });
            const parsedLimit = parseInteger(limit, "limit", { defaultValue: 20, min: 1, max: 100 });
            const parsedTab = parseClientListTab(tab);
            return this.clientService.findAllPaginated(
                branchid,
                parsedPage,
                parsedLimit,
                search,
                parsedTab,
                await this.requireClientDocuments().findClientIds(branchid, parsedDocumentFilter),
            );
        }
        if (page !== undefined || limit !== undefined || tab !== undefined) {
            const branchid = tenant.branchId ?? "";
            const parsedPage = parseInteger(page, "page", { defaultValue: 1, min: 1 });
            const parsedLimit = parseInteger(limit, "limit", { defaultValue: 20, min: 1, max: 100 });
            if (tab === undefined) {
                return this.clientService.findAllPaginated(branchid, parsedPage, parsedLimit, search);
            }
            return this.clientService.findAllPaginated(
                branchid,
                parsedPage,
                parsedLimit,
                search,
                parseClientListTab(tab),
            );
        }
        return this.clientService.findAll(tenant.branchId ?? "");
    }


    @Get("stats")
    getStats(@CurrentTenant() tenant: { branchId?: string }) {
        return this.clientService.getStats(tenant.branchId ?? "");
    }

    @Get("service-record-missing")
    getServiceRecordMissing(@CurrentTenant() tenant: { branchId?: string }) {
        return this.clientService.getServiceRecordMissing(tenant.branchId ?? "");
    }

    @Get("list-summary")
    getListSummary(
        @CurrentTenant() tenant: { branchId?: string },
        @Query("search") search?: string,
    ) {
        return this.clientService.getListSummary(tenant.branchId ?? "", search);
    }

    /** Clients with a 검토 필요, 서명 대기 or 만료 document: chip counts and row badges. */
    @Get("document-summary")
    getDocumentSummary(@CurrentTenant() tenant: { branchId?: string }): Promise<ClientDocumentSummary> {
        return this.requireClientDocuments().execute(tenant.branchId ?? "");
    }

    @Get("dashboard-overview")
    getDashboardOverview(
        @CurrentTenant() tenant: { branchId?: string },
        @Query("limit") limit?: string,
    ) {
        return this.clientService.getDashboardOverview(
            tenant.branchId ?? "",
            parseInteger(limit, "limit", { defaultValue: 50, min: 1, max: 100 }),
        );
    }

    @Get("dashboard-due")
    getDashboardDue(
        @CurrentTenant() tenant: { branchId?: string },
        @Query("page") page?: string,
        @Query("limit") limit?: string,
    ) {
        return this.clientService.getDashboardDue(tenant.branchId ?? "", {
            page: parseInteger(page, "page", { defaultValue: 1, min: 1 }),
            limit: parseInteger(limit, "limit", { defaultValue: 50, min: 1, max: 100 }),
        });
    }

    @Get("alerts")
    getActionRequiredAlerts(
        @CurrentTenant() tenant: { branchId?: string },
        @Query("limit") limit?: string,
    ) {
        return this.clientService.getActionRequiredAlerts(
            tenant.branchId ?? "",
            parseInteger(limit, "limit", { defaultValue: 3, min: 1, max: 100 }),
        );
    }

    @Get("check-phone")
    async checkPhone(@CurrentTenant() tenant: { branchId?: string }, @Query("phone") phone?: string) {
        return { exists: await this.clientService.checkPhoneExists(tenant.branchId ?? "", phone) };
    }

    @Get("baby-record-capability")
    @Header("Cache-Control", "private, no-store")
    getBabyRecordCapability(@CurrentTenant() tenant: { branchId?: string }) {
        return this.clientService.getBabyRecordCapability(tenant.branchId ?? "");
    }

    @Get(":id")
    findById(@CurrentTenant() tenant: { branchId?: string }, @Param("id", ParseIntPipe) id: number) {
        return this.clientService.findById(tenant.branchId ?? "", id);
    }

    @Post(":id/end-date-change/preview")
    @HttpCode(200)
    previewEndDateChange(
        @CurrentTenant() tenant: { branchId?: string },
        @Param("id", ParseIntPipe) id: number,
        @Body() dto: ClientEndDateChangePreviewDto,
    ): Promise<ClientEndDateChangePreview> {
        if (!this.endDateChange) throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        return this.endDateChange.preview(tenant.branchId ?? "", id, dto);
    }

    @Patch(":id")
    update(
        @CurrentTenant() tenant: Partial<VerifiedTenantPrincipal>,
        @Param("id", ParseIntPipe) id: number,
        @Body() dto: UpdateClientDto,
    ) {
        const binding = dto.legacyRecordBinding;
        const params = {
            name: dto.name,
            primaryEmployeeId: dto.primaryEmployeeId,
            secondaryEmployeeId: dto.secondaryEmployeeId,
            address: dto.address,
            phone: dto.phone,
            type: dto.type,
            duration: dto.duration,
            allowBusinessDayMismatch: dto.allowBusinessDayMismatch,
            startDateChangeMode: dto.startDateChangeMode,
            actorUserId: tenant.userId,
            fullPrice: dto.fullPrice,
            grant: dto.grant,
            actualPrice: dto.actualPrice,
            startDate: dto.startDate,
            endDate: dto.endDate,
            copaymentReceivedDate: dto.copaymentReceivedDate,
            careCenter: dto.careCenter,
            voucherClient: dto.voucherClient,
            birthday: dto.birthday,
            dueDate: dto.dueDate,
            birthDate: dto.birthDate,
            serviceStatus: dto.serviceStatus,
            confirmTermination: dto.confirmTermination,
            breastPump: dto.breastPump,
            allowSaturdayService: dto.allowSaturdayService,
            allowSundayService: dto.allowSundayService,
            allowHolidayService: dto.allowHolidayService,
            areaId: dto.areaId,
            expectedEndDate: dto.expectedEndDate,
            endDateChange: dto.endDateChange,
            requireEndDateDecision: true,
            ...(hasAllocationInput(dto) ? {
                fetalType: dto.fetalType,
                babyCount: dto.babyCount,
                providers: dto.providers,
                babyAssignments: dto.babyAssignments,
                voucherIssuanceYear: dto.voucherIssuanceYear,
                expectedAllocationVersion: dto.expectedAllocationVersion,
            } : {}),
            smsAutomationEnabled: dto.smsAutomationEnabled,
        };
        if (!binding) return this.clientService.update(tenant.branchId ?? "", id, params);

        const { branchId, userId, globalRole, branchRole } = tenant;
        if (!branchId || !userId || !globalRole || !branchRole
            || !(globalRole === "owner" || branchRole === "admin" || branchRole === "manager")) {
            throw new ForbiddenException(codeOnlyProblemBody("ACCESS_DENIED"));
        }
        return this.clientService.update(branchId, id, params, undefined, {
            selection: binding,
            actor: { userId, globalRole, branchRole },
        });
    }

    @Delete(":id")
    delete(@CurrentTenant() tenant: { branchId?: string }, @Param("id", ParseIntPipe) id: number) {
        return this.clientService.delete(tenant.branchId ?? "", id);
    }

    @Post(":id/terminate/preview")
    @HttpCode(200)
    previewTermination(
        @CurrentTenant() tenant: { branchId?: string; userId?: string },
        @Param("id", ParseIntPipe) id: number,
    ): Promise<ClientTerminationPreview> {
        if (!this.endDateChange) throw new ConflictException(codeOnlyProblemBody("REQUEST_CONFLICT"));
        return this.endDateChange.previewTermination(tenant.branchId ?? "", id, { actorUserId: tenant.userId, now: new Date() });
    }

    /**
     * Terminate a client's service
     * Sets status to 'terminated' and ends the service immediately
     */
    @Patch(":id/terminate")
    terminate(
        @CurrentTenant() tenant: { branchId?: string; userId?: string },
        @Param("id", ParseIntPipe) id: number,
        @Body() dto: TerminateServiceDto
    ) {
        if (dto.confirmTermination !== true) {
            throw codeOnlyProblemException("REQUEST_CONFLICT", { reason: "termination_requires_confirmation" });
        }
        return this.clientService.terminateService(tenant.branchId ?? "", id, dto.reason, tenant.userId);
    }

    /**
     * Request a provider replacement for a client
     * Sets status to 'replacement_requested' and assigns new employees
     */
    @Patch(":id/request-replacement")
    requestReplacement(
        @CurrentTenant() tenant: { branchId?: string },
        @Param("id", ParseIntPipe) id: number,
        @Body() dto: RequestReplacementDto
    ) {
        return this.clientService.requestReplacement(
            tenant.branchId ?? "",
            id,
            dto.newPrimaryEmployeeId,
            dto.newSecondaryEmployeeId,
        );
    }

    /**
     * Complete a replacement and restore service to normal status
     */
    @Patch(":id/complete-replacement")
    completeReplacement(@CurrentTenant() tenant: { branchId?: string }, @Param("id", ParseIntPipe) id: number) {
        return this.clientService.completeReplacement(tenant.branchId ?? "", id);
    }

    /**
     * Confirm a booking: the only way a client leaves 예약 전 (rule 고객-04)
     */
    @Patch(":id/confirm-booking")
    confirmBooking(@CurrentTenant() tenant: { branchId?: string }, @Param("id", ParseIntPipe) id: number) {
        return this.clientService.confirmBooking(tenant.branchId ?? "", id);
    }
}
