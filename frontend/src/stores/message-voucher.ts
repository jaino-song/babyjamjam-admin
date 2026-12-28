import voucherOptions from "@/components/app/messages/templates/json/voucher.json";
import { resolveVoucherLookupYear } from "@/lib/voucher-year";

const spelling = (value: string) => value.replace(/[\s-]/g, "");
const KNOWN_TYPES = new Map(
    Object.values(voucherOptions.voucherOptions).flatMap((types) =>
        Object.keys(types).map((type): [string, string] => [spelling(type), type]),
    ),
);

/** 선택창이 아는 유형의 이름이에요. 띄어쓰기와 하이픈이 달라도 같은 유형이에요. 모르는 유형이면 비어 있어요. */
export function knownVoucherType(type: string): string {
    return KNOWN_TYPES.get(spelling(type)) ?? "";
}

export function matchVoucherType(type: string): string {
    return knownVoucherType(type) || type;
}

interface VoucherYearSource {
    voucherYear: number | null;
    voucherIssuanceYear: number | null;
    startDate: string;
    endDate: string;
}

// 계약서와 같은 순서예요. 직원이 고른 연도, 고객에게 저장된 연도, 서비스 시작일의 연도 순이에요.
export function messageVoucherYear(state: VoucherYearSource, availableYears: readonly number[]): number {
    return state.voucherYear ?? state.voucherIssuanceYear ?? resolveVoucherLookupYear({
        startDate: state.startDate.slice(0, 10),
        endDate: state.endDate.slice(0, 10),
        availableYears,
    });
}

type VoucherSource = VoucherYearSource & { voucherType: string; voucherDuration: string };

export interface VoucherAmounts {
    fullPrice: string;
    grant: string;
    actualPrice: string;
}

/** 담아 둔 금액과 그 금액의 유형·기간·연도예요. */
export type KeptAmounts = VoucherAmounts & { type: string; duration: string; year: number };

// 금액이 딸린 유형·기간·연도예요. 늦게 오는 연도 목록에는 흔들리지 않아요.
export function messageVoucher(state: VoucherSource) {
    return {
        type: matchVoucherType(state.voucherType),
        duration: state.voucherDuration,
        year: messageVoucherYear(state, []),
    };
}

/** 금액을 담은 뒤에 유형·기간·연도가 바뀌었어요. */
export function isAmountsStale(state: VoucherSource & { amountsOf: KeptAmounts | null }): boolean {
    if (!state.amountsOf) return false;
    const { type, duration, year } = messageVoucher(state);
    return state.amountsOf.type !== type || state.amountsOf.duration !== duration || state.amountsOf.year !== year;
}

const digits = (amount: string | null) => (amount ?? "").replace(/,/g, "").trim();

// 이용자 정보 창과 같은 비교예요. 쉼표는 빼고, 세 금액이 모두 있고 같아야 해요.
export function isTableAmounts(amounts: VoucherAmounts, row: Record<keyof VoucherAmounts, string | null>): boolean {
    return (["fullPrice", "grant", "actualPrice"] as const).every(
        (field) => digits(row[field]) !== "" && digits(amounts[field]) !== "" && Number(digits(row[field])) === Number(digits(amounts[field])),
    );
}
