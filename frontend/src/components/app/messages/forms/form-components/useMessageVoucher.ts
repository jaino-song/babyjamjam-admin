import { useEffect } from "react";

import { useVoucherPriceInfos, useVoucherYears } from "@/hooks";
import { useMessageFormStore } from "@/stores/message-form-store";
import { knownVoucherType, matchVoucherType, messageVoucherKey, messageVoucherYear } from "@/stores/message-voucher";

export function useMessageVoucher() {
  const { data: availableYears = [] } = useVoucherYears();
  const year = useMessageFormStore((state) => messageVoucherYear(state, availableYears));
  const voucherType = useMessageFormStore((state) => matchVoucherType(state.voucherType));
  // 지금 금액을 담은 뒤에 유형·기간·연도가 바뀌었어요.
  const isStale = useMessageFormStore(
    (state) => state.amountsOf !== null && state.amountsOf.voucher !== messageVoucherKey(state),
  );
  return { year, voucherType, isStale };
}

/**
 * 어느 화면에서든 유형·기간·연도가 바뀌면 새 것의 표 금액을 보여 주고, 표에 없으면 비워요.
 * 되돌리면 담아 둔 금액이 돌아와요.
 */
export function useMessageVoucherAmounts() {
  const { year, voucherType, isStale } = useMessageVoucher();
  const store = useMessageFormStore();
  const { data: rows } = useVoucherPriceInfos(isStale ? knownVoucherType(voucherType) : "", year);

  useEffect(() => {
    // 그린 뒤에 값이 또 바뀌었으면(선택창이 모르는 유형을 비운 경우) 다음에 다시 봐요.
    if (store !== useMessageFormStore.getState() || !store.amountsOf) return;
    const source = isStale ? rows?.find((row) => row.duration === store.voucherDuration) : store.amountsOf;
    store.showAmounts({
      fullPrice: source?.fullPrice ?? "",
      grant: source?.grant ?? "",
      actualPrice: source?.actualPrice ?? "",
    });
  }, [store, isStale, rows]);

  return year;
}
