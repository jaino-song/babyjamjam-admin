import {
  IsArray,
  IsBoolean,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Min,
  ValidateNested,
} from "class-validator";
import { Type } from "class-transformer";

// The apps' price readers accept only plain or comma-grouped digits, and one
// other stored value fails the whole lookup for its voucher type.
const VOUCHER_AMOUNT_PATTERN = /^(\d+|\d{1,3}(,\d{3})+)$/;
// A whole number of days, at least 1, with no sign or decimal point.
const DURATION_PATTERN = /^[1-9]\d*$/;
const NOT_BLANK_PATTERN = /\S/;

export class CreateVoucherPriceInfoDto {
    @Matches(NOT_BLANK_PATTERN)
    type!: string;

    @Matches(DURATION_PATTERN)
    duration!: string;

    @Matches(VOUCHER_AMOUNT_PATTERN)
    fullPrice!: string;

    @Matches(VOUCHER_AMOUNT_PATTERN)
    grant!: string;

    @Matches(VOUCHER_AMOUNT_PATTERN)
    actualPrice!: string;

    @IsNumber()
    year!: number;
}

export class UpdateVoucherPriceInfoDto {
    @IsOptional()
    @Matches(NOT_BLANK_PATTERN)
    type?: string | null;

    @IsOptional()
    @Matches(DURATION_PATTERN)
    duration?: string | null;

    @IsOptional()
    @Matches(VOUCHER_AMOUNT_PATTERN)
    fullPrice?: string | null;

    @IsOptional()
    @Matches(VOUCHER_AMOUNT_PATTERN)
    grant?: string | null;

    @IsOptional()
    @Matches(VOUCHER_AMOUNT_PATTERN)
    actualPrice?: string | null;

    @IsOptional()
    @IsNumber()
    year?: number | null;
}

/**
 * Contract detail viewers only need the fields required to display prices and
 * match a document's persisted amounts to a voucher duration.
 */
export class ContractVoucherPriceInfoDto {
    type!: string | null;
    duration!: string | null;
    fullPrice!: string | null;
    grant!: string | null;
    actualPrice!: string | null;
    year!: number;
}

// 파싱된 바우처 가격 항목 DTO
export class ParsedVoucherPriceItemDto {
  @Matches(NOT_BLANK_PATTERN)
  type!: string;

  @IsInt()
  @Min(1)
  duration!: number;

  @Matches(VOUCHER_AMOUNT_PATTERN)
  fullPrice!: string;

  @Matches(VOUCHER_AMOUNT_PATTERN)
  grant!: string;

  @Matches(VOUCHER_AMOUNT_PATTERN)
  actualPrice!: string;

  @IsOptional()
  @IsNumber()
  year?: number;
}

// Bulk Update 요청 DTO
export class BulkUpdateVoucherPriceInfoDto {
  @IsArray()
  // ValidateNested alone walks into an array item instead of refusing it.
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => ParsedVoucherPriceItemDto)
  items!: ParsedVoucherPriceItemDto[];

  @IsNumber()
  year!: number;
}

// 이미지 파싱 응답 DTO
export class ParseImageResponseDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ParsedVoucherPriceItemDto)
  parsedData!: ParsedVoucherPriceItemDto[];

  @IsBoolean()
  hasValidationWarnings!: boolean;

  @IsArray()
  @IsString({ each: true })
  warnings!: string[];
}

// Bulk Update 결과 DTO
export class BulkUpdateResultDto {
  @IsArray()
  @IsNumber({}, { each: true })
  updated!: number[];

  @IsArray()
  @IsNumber({}, { each: true })
  created!: number[];

  @IsArray()
  @IsString({ each: true })
  errors!: string[];
}
