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

/** 금액이 딸린 유형·기간·연도예요. 늦게 오는 연도 목록에는 흔들리지 않아요. */
export function messageVoucherKey(state: VoucherYearSource & { voucherType: string; voucherDuration: string }): string {
    return [matchVoucherType(state.voucherType), state.voucherDuration, messageVoucherYear(state, [])].join("|");
}
