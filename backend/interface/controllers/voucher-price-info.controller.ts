import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Patch,
  ParseIntPipe,
  Post,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { VoucherPriceInfoService } from "application/services/voucher-price-info.service";
import { problemBody } from "application/utils/problem-bodies";
import { JwtGuard } from "infrastructure/auth/jwt.guard";
import { OwnerOrAdminGuard } from "infrastructure/auth/owner-or-admin.guard";
import { TenantGuard } from "infrastructure/tenant";
import {
  BulkUpdateVoucherPriceInfoDto,
  ContractVoucherPriceInfoDto,
  CreateVoucherPriceInfoDto,
  UpdateVoucherPriceInfoDto,
} from "interface/dto/voucher-price-info.dto";
import { parseOptionalInteger } from "interface/parse-integer";

@Controller("voucher-price-infos")
export class VoucherPriceInfoController {
    constructor(private readonly voucherService: VoucherPriceInfoService) {}

    @Post()
    @UseGuards(JwtGuard, OwnerOrAdminGuard)
    create(@Body() dto: CreateVoucherPriceInfoDto) {
        return this.voucherService.create({
            type: dto.type,
            duration: BigInt(dto.duration),
            fullPrice: dto.fullPrice,
            grant: dto.grant,
            actualPrice: dto.actualPrice,
            year: dto.year,
        });
    }

    @Get()
    @UseGuards(JwtGuard, TenantGuard)
    list() {
        return this.voucherService.list();
    }

    /**
     * Return the non-sensitive price fields used by contract detail cards.
     * Contract viewers need a read-only, branch-authenticated view; mutation
     * routes below remain owner/admin-only.
     */
    @Get("contract-view")
    @UseGuards(JwtGuard, TenantGuard)
    async contractView(@Query("year") year?: string): Promise<ContractVoucherPriceInfoDto[]> {
        const parsedYear = parseOptionalInteger(year, "year", { min: 1900, max: 2200 });
        const rows = await this.voucherService.list();

        return rows
            .filter((row) => parsedYear === undefined || row.year === parsedYear)
            .map((row) => ({
                type: row.type,
                duration: row.duration?.toString() ?? null,
                fullPrice: row.fullPrice,
                grant: row.grant,
                actualPrice: row.actualPrice,
                year: row.year,
            }));
    }

    // 공개 웹사이트가 로그인 없이 공시된 정부 바우처 요금을 조회하므로 읽기 전용으로 유지한다.
    @Get("type")
    findByType(@Query("type") type: string | string[], @Query("year") year?: string) {
        if (type !== undefined && (typeof type !== "string" || type.includes("\0"))) {
            throw new BadRequestException(problemBody("VALIDATION_FAILED", {
                pointer: "/type",
                code: "INVALID_FORMAT",
                detail: "type 값은 널 문자가 없는 문자열 하나여야 해요.",
            }));
        }
        return this.voucherService.findByType(type, parseOptionalInteger(year, "year", { min: 1900, max: 2200 }));
    }

    @Get("years")
    @UseGuards(JwtGuard, TenantGuard)
    getDistinctYears() {
        return this.voucherService.getDistinctYears();
    }

    @Get("id")
    @UseGuards(JwtGuard, TenantGuard)
    findById(@Query("id", ParseIntPipe) id: number) {
        return this.voucherService.findById(id);
    }

    @Patch()
    @UseGuards(JwtGuard, OwnerOrAdminGuard)
    update(@Query("id", ParseIntPipe) id: number, @Body() dto: UpdateVoucherPriceInfoDto) {
        return this.voucherService.update(id, {
            type: dto.type ?? undefined,
            duration: dto.duration != null ? BigInt(dto.duration) : undefined,
            fullPrice: dto.fullPrice ?? undefined,
            grant: dto.grant ?? undefined,
            actualPrice: dto.actualPrice ?? undefined,
            year: dto.year ?? undefined,
        });
    }

    @Delete()
    @UseGuards(JwtGuard, OwnerOrAdminGuard)
    delete(@Query("id", ParseIntPipe) id: number) {
        return this.voucherService.delete(id);
    }

    /**
     * 바우처 요금표 이미지 파싱
     * POST /voucher-price-infos/parse-image
     */
    @Post("parse-image")
    @UseGuards(JwtGuard, OwnerOrAdminGuard)
    @UseInterceptors(FileInterceptor("image"))
    parseImage(@UploadedFile() file: Express.Multer.File) {
        return this.voucherService.parseImage(file);
    }

    /**
     * 바우처 가격 정보 일괄 업데이트
     * POST /voucher-price-infos/bulk-update
     * @param dto.items - 파싱된 바우처 가격 항목 배열
     * @param dto.year - 적용 연도 (unique constraint: year + type + duration)
     */
    @Post("bulk-update")
    @UseGuards(JwtGuard, OwnerOrAdminGuard)
    bulkUpdate(@Body() dto: BulkUpdateVoucherPriceInfoDto) {
        return this.voucherService.bulkUpdate(dto.items, dto.year);
    }
}
