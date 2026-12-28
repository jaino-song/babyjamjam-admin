import { useEffect } from "react";

import { useVoucherPriceInfos, useVoucherYears } from "@/hooks";
import { resolveVoucherLookupYear } from "@/lib/voucher-year";
import { useMessageFormStore } from "@/stores/message-form-store";
import {
  isAmountsStale,
  isTableAmounts,
  knownVoucherType,
  matchVoucherType,
  messageVoucherYear,
  type VoucherAmounts,
} from "@/stores/message-voucher";

export function useMessageVoucher() {
  const { data: availableYears = [] } = useVoucherYears();
  const year = useMessageFormStore((state) => messageVoucherYear(state, availableYears));
  const voucherType = useMessageFormStore((state) => matchVoucherType(state.voucherType));
  const isStale = useMessageFormStore(isAmountsStale);
  return { year, voucherType, isStale, availableYears };
}

const NO_AMOUNTS: VoucherAmounts = { fullPrice: "", grant: "", actualPrice: "" };

/**
 * 어느 화면에서든 유형·기간·연도가 바뀌면 새 것의 표 금액을 보여 주고, 표에 없으면 비워요.
 * 서비스 날짜만 다른 해로 옮겼으면, 담아 둔 금액이 옛 해의 표 금액일 때만 바꿔요.
 * 되돌리면 담아 둔 금액이 돌아와요.
 */
export function useMessageVoucherAmounts() {
  const { year, voucherType, isStale, availableYears } = useMessageVoucher();
  const store = useMessageFormStore();
  const kept = store.amountsOf;
  const type = knownVoucherType(voucherType);
  // 연도를 직접 고르면 금액을 비워요. 그러니 유형과 기간이 같은데 연도만 다르면 날짜를 옮긴 거예요.
  const onlyDatesMoved = Boolean(
    isStale && kept && kept.type === voucherType && kept.duration === store.voucherDuration,
  );
  // 옛 해의 표는 그 해를 골랐을 때 보던 표예요.
  const keptYear = onlyDatesMoved && kept
    ? resolveVoucherLookupYear({ startDate: `${kept.year}-01-01`, availableYears })
    : year;
  const { data: rows } = useVoucherPriceInfos(isStale ? type : "", year);
  const { data: keptTable } = useVoucherPriceInfos(onlyDatesMoved ? type : "", keptYear);

  useEffect(() => {
    // 그린 뒤에 값이 또 바뀌었으면(선택창이 모르는 유형을 비운 경우) 다음에 다시 봐요.
    if (store !== useMessageFormStore.getState() || !store.amountsOf) return;
    const inTable = (table: typeof rows) => table?.find((row) => row.duration === store.voucherDuration);
    const show = (source: Partial<Record<keyof VoucherAmounts, string | null>> | undefined) => store.showAmounts({
      fullPrice: source?.fullPrice ?? "",
      grant: source?.grant ?? "",
      actualPrice: source?.actualPrice ?? "",
    });

    if (!isStale) return show(store.amountsOf);
    if (!onlyDatesMoved) return show(inTable(rows));
    // 모르는 유형은 표가 없으니 기다릴 것도 없어요.
    const keptRows = type ? keptTable : [];
    // 옛 해의 표가 올 때까지는 어느 금액인지 몰라요.
    if (!keptRows) return show(NO_AMOUNTS);
    const keptRow = inTable(keptRows);
    show(keptRow && isTableAmounts(store.amountsOf, keptRow) ? inTable(rows) : store.amountsOf);
  }, [store, isStale, onlyDatesMoved, rows, type, keptTable]);

  return year;
}
