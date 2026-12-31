import {
    Controller,
    HttpCode,
    Get,
    Header,
    Post,
    Put,
    Delete,
    Body,
    Headers,
    Param,
    Req,
    ParseIntPipe,
    Query,
    UseGuards,
} from "@nestjs/common";
import { Type } from "class-transformer";
import { IsDefined, IsInt, Max, Min } from "class-validator";
import type { ServiceRecordLinkCasesResponse } from "@babyjamjam/shared/types/service-record";
import type { HolidayYearPayload } from "@babyjamjam/shared/utils/holiday-calendar";
import { HolidayCalendarService } from "application/services/holiday-calendar.service";
import { ServiceRecordEntryService } from "application/services/service-record-entry.service";
import { ServiceRecordCollectionAccess, ServiceRecordGuard, type ServiceRecordRequest } from "infrastructure/auth/service-record.guard";
import { RateLimitGuard } from "infrastructure/auth/rate-limit.guard";
import {
    CaregiverMissingSessionDto,
    VerifyServiceRecordPhoneDto,
    SaveServiceHeaderDto,
    UpsertSessionDto,
} from "interface/dto/service-record-entry.dto";

const INSERTION_MARKER_HEADER = "x-service-record-insertion";
const ROW_VERSION_HEADER = "x-service-record-row-version";

/** `?year=` of the token-page holiday read; unlike the admin read it is required. */
export class ServiceRecordHolidaysQueryDto {
    @IsDefined()
    @Type(() => Number)
    @IsInt()
    @Min(2000)
    @Max(2100)
    year!: number;
}

/**
 * No-login 제공기록지 endpoints (BJJ-247).
 * `link/:token` + `verify` are public (link token + phone). Everything else is behind
 * ServiceRecordGuard and reads the assignment context off the request.
 */
@Controller("service-record")
export class ServiceRecordEntryController {
    constructor(
        private readonly service: ServiceRecordEntryService,
        private readonly holidayCalendar: HolidayCalendarService,
    ) {}

    @Get("link/:linkToken")
    @UseGuards(RateLimitGuard)
    linkStatus(@Param("linkToken") linkToken: string) {
        return this.service.linkStatus(linkToken);
    }

    @Post("verify")
    @UseGuards(RateLimitGuard)
    verify(@Body() dto: VerifyServiceRecordPhoneDto) {
        return this.service.verify(dto.linkToken, dto.phone);
    }

    @UseGuards(ServiceRecordGuard)
    @ServiceRecordCollectionAccess()
    @Header("Cache-Control", "no-store")
    @Get("cases")
    getCases(@Req() req: ServiceRecordRequest): Promise<ServiceRecordLinkCasesResponse> {
        return this.service.getCases(req.serviceRecordContexts);
    }

    @UseGuards(ServiceRecordGuard)
    @Get("context")
    getContext(@Req() req: ServiceRecordRequest) {
        return this.service.getContext(req.serviceRecordContext);
    }

    @UseGuards(ServiceRecordGuard)
    @Post("missing-session")
    @HttpCode(200)
    @Header("Cache-Control", "no-store")
    missingSession(
        @Req() req: ServiceRecordRequest,
        @Body() dto: CaregiverMissingSessionDto,
        @Headers(INSERTION_MARKER_HEADER) insertionMarker?: string,
        @Headers(ROW_VERSION_HEADER) rowVersion?: string,
    ) {
        return this.service.missingSession(req.serviceRecordContext, dto, insertionMarker, rowVersion);
    }

    /**
     * The branch's effective holidays for the caregiver page. The branch comes
     * from the link token, never from the request; branch-excluded dates are
     * omitted and branch additions are included.
     */
    @UseGuards(ServiceRecordGuard)
    @ServiceRecordCollectionAccess()
    @Get("holidays")
    async getHolidays(
        @Req() req: ServiceRecordRequest,
        @Query() query: ServiceRecordHolidaysQueryDto,
    ): Promise<HolidayYearPayload> {
        const effective = await this.holidayCalendar.getEffectiveYear(
            req.serviceRecordContext.branchId,
            query.year,
            { fresh: true },
        );
        return {
            year: effective.year,
            revision: effective.revision,
            supported: effective.supported,
            holidays: effective.holidays
                .filter((holiday) => !holiday.excluded)
                .map(({ date, name }) => ({ date, name })),
        };
    }

    @UseGuards(ServiceRecordGuard)
    @Put("header")
    saveHeader(@Req() req: ServiceRecordRequest, @Body() dto: SaveServiceHeaderDto) {
        return this.service.saveHeader(req.serviceRecordContext, dto);
    }

    @UseGuards(ServiceRecordGuard)
    @Put("sessions/:index")
    saveSession(
        @Req() req: ServiceRecordRequest,
        @Param("index", ParseIntPipe) index: number,
        @Body() dto: UpsertSessionDto,
        @Headers(INSERTION_MARKER_HEADER) insertionMarker?: string,
        @Headers(ROW_VERSION_HEADER) rowVersion?: string,
    ) {
        return this.service.upsertSession(req.serviceRecordContext, index, dto, false, insertionMarker, rowVersion);
    }

    @UseGuards(ServiceRecordGuard)
    @Delete("sessions/:index")
    deleteSession(
        @Req() req: ServiceRecordRequest,
        @Param("index", ParseIntPipe) index: number,
        @Headers(INSERTION_MARKER_HEADER) insertionMarker?: string,
        @Headers(ROW_VERSION_HEADER) rowVersion?: string,
    ) {
        return this.service.deleteSession(req.serviceRecordContext, index, insertionMarker, rowVersion);
    }

    @UseGuards(ServiceRecordGuard)
    @Post("sessions/:index/submit")
    submitSession(
        @Req() req: ServiceRecordRequest,
        @Param("index", ParseIntPipe) index: number,
        @Body() dto: UpsertSessionDto,
        @Headers(INSERTION_MARKER_HEADER) insertionMarker?: string,
        @Headers(ROW_VERSION_HEADER) rowVersion?: string,
    ) {
        return this.service.upsertSession(req.serviceRecordContext, index, dto, true, insertionMarker, rowVersion);
    }

    @UseGuards(ServiceRecordGuard)
    @Post("finalize")
    finalize(@Req() req: ServiceRecordRequest) {
        return this.service.finalize(req.serviceRecordContext);
    }
}
