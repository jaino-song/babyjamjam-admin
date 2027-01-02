import type { ClientDocumentFilter, ClientDocumentState } from "@/features/clients/types";
import { isContractInfoMismatchBadge } from "@/lib/client/badges";
import type { ClientBadge } from "@/lib/client/types";

const documentBadge = (label: string, status: ClientBadge["status"], tone: ClientBadge["tone"]): ClientBadge =>
    ({ key: "contract_status", status, label, tone, priority: 0 });

/**
 * Adds a client's document states to its list badges. 검토 필요 always shows, behind the "정보
 * 불일치" icon that leads every row; 서명 대기 and 만료 show only while the list is narrowed to them.
 * The state the list is narrowed to comes first, since it is why the row is there.
 */
export function withClientDocumentBadges(
    badges: ClientBadge[],
    state: ClientDocumentState | undefined,
    filter: ClientDocumentFilter | undefined,
): ClientBadge[] {
    if (!state) return badges;
    // One badge for both: a row has room for one, and a second would hide behind "+N".
    const reviewed = [state.contractReview && "계약서", state.serviceRecordReview && "기록지"].filter(Boolean).join("·");
    const documentBadges: ClientBadge[] = [
        ...(state.pending && filter === "pending" ? [documentBadge("계약서 서명 대기", "pending", "neutral")] : []),
        ...(state.expired && filter === "expired" ? [documentBadge("계약서 만료", "expired", "danger")] : []),
        ...(reviewed ? [documentBadge(`${reviewed} 검토 필요`, "review", "warning")] : []),
    ];
    if (filter) return [...documentBadges, ...badges];
    return [
        ...badges.filter(isContractInfoMismatchBadge),
        ...documentBadges,
        ...badges.filter((badge) => !isContractInfoMismatchBadge(badge)),
    ];
}
