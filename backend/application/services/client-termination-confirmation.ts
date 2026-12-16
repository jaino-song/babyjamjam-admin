import type { ClientTerminationPreview } from "@babyjamjam/shared/types/service-record";

export function buildClientTerminationConfirmation({
    clientId,
    clientName,
    preview,
}: {
    clientId: number;
    clientName?: string;
    preview?: ClientTerminationPreview;
}): { title: string; lines: string[] } {
    const clientRef = clientName ? `${clientName}(#${clientId})` : `#${clientId}`;
    const estimate = preview?.state === "estimate" ? preview : undefined;
    const recordWindowClosesAt = preview && "recordWindowClosesAt" in preview ? preview.recordWindowClosesAt : undefined;
    const title = `산모 ${clientRef}의 서비스를 중단할까요?`;
    const lines = [
        "지금: 상태가 '중단'으로 바뀌고 남은 제공인력 일정이 닫혀요. 서비스 종료 문자(영수증·설문)는 보내지 않아요.",
    ];
    if (recordWindowClosesAt !== undefined) {
        lines.push(recordWindowClosesAt === null
            ? "담당 제공인력이 없어 추가로 제출할 수 있는 기록은 없어요."
            : "오늘 23:59까지: 담당 제공인력이 오늘까지의 제공기록지를 제출할 수 있어요.");
    }
    lines.push(
        "자정: 마지막 기록 날짜로 종료일·일수·금액이 확정되고 기록 링크가 닫혀요.",
        "자정 전에 종료일·일수·금액이나 제공인력을 직접 고치면 자동으로 확정하지 않아요.",
    );
    if (estimate?.endDate.basis === "NO_RECORD") {
        lines.push("지금은 제출된 기록이 없어요. 자정까지 기록이 없으면 종료일·일수·금액은 그대로예요.");
    } else if (estimate) {
        const days = estimate.sessionCount.estimate;
        const details = [`종료일 ${estimate.endDate.estimate ?? "미정"}`, `일수 ${days === null ? "미정" : `${days}일`}`];
        if (estimate.sessionCut) {
            const { fullPrice, grant, actualPrice } = estimate.sessionCut;
            const won = (amount: string | null) => amount === null ? "미정" : `${Number(amount).toLocaleString("ko-KR")}원`;
            details.push(`총금액 ${won(fullPrice.after)}`, `정부지원금 ${won(grant.after)}`, `본인부담금 ${won(actualPrice.after)}`);
        }
        lines.push(`지금 기준 예상: ${details.join(", ")}`);
    }
    lines.push("상태를 다시 바꿔도 닫힌 일정은 다시 열리지 않아요.");
    return { title, lines };
}
