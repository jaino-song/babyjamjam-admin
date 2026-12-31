import type { ClientTerminationPreview } from "@babyjamjam/shared/types/service-record";
import { buildClientTerminationConfirmation } from "application/services/client-termination-confirmation";

describe("buildClientTerminationConfirmation", () => {
    const estimate: Extract<ClientTerminationPreview, { state: "estimate" }> = {
        state: "estimate",
        terminatedOn: "2026-12-17",
        recordWindowClosesAt: "2026-12-17T15:00:00.000Z",
        endDate: { before: "2026-12-20", estimate: "2026-12-16", basis: "SETTLE" },
        sessionCount: { before: 10, estimate: 5 },
        sessionCut: {
            duration: { before: 10, after: 5 },
            fullPrice: { before: "1000000", after: "500000" },
            grant: { before: "600000", after: "300000" },
            actualPrice: { before: "400000", after: "200000" },
        },
        cases: [],
    };
    const openWindow = "오늘 23:59까지: 담당 제공인력이 오늘까지의 제공기록지를 제출할 수 있어요.";
    const noWindow = "담당 제공인력이 없어 추가로 제출할 수 있는 기록은 없어요.";

    it.each<{
        label: string;
        preview?: ClientTerminationPreview;
        windowLine?: string;
        estimateLine?: string;
    }>([
        {
            label: "estimate with amounts and an open window",
            preview: estimate,
            windowLine: openWindow,
            estimateLine: "지금 기준 예상: 종료일 2026-12-16, 일수 5일, 총금액 500,000원, 정부지원금 300,000원, 본인부담금 200,000원",
        },
        {
            label: "NO_RECORD estimate",
            preview: { ...estimate, endDate: { ...estimate.endDate, basis: "NO_RECORD", estimate: null }, sessionCut: null },
            windowLine: openWindow,
            estimateLine: "지금은 제출된 기록이 없어요. 자정까지 기록이 없으면 종료일·일수·금액은 그대로예요.",
        },
        {
            label: "null window",
            preview: { ...estimate, recordWindowClosesAt: null, sessionCut: null },
            windowLine: noWindow,
            estimateLine: "지금 기준 예상: 종료일 2026-12-16, 일수 5일",
        },
        { label: "missing preview" },
        { label: "legacy preview", preview: { state: "legacy" } },
    ])("renders exact copy for $label", ({ preview, windowLine, estimateLine }) => {
        expect(buildClientTerminationConfirmation({ clientId: 1, clientName: "홍길동", preview })).toEqual({
            title: "산모 홍길동(#1)의 서비스를 중단할까요?",
            lines: [
                "지금: 상태가 '중단'으로 바뀌고 남은 제공인력 일정이 닫혀요. 서비스 종료 문자(영수증·설문)는 보내지 않아요.",
                ...(windowLine ? [windowLine] : []),
                "자정: 마지막 기록 날짜로 종료일·일수·금액이 확정되고 기록 링크가 닫혀요.",
                "자정 전에 종료일·일수·금액이나 제공인력을 직접 고치면 자동으로 확정하지 않아요.",
                ...(estimateLine ? [estimateLine] : []),
                "상태를 다시 바꿔도 닫힌 일정은 다시 열리지 않아요.",
            ],
        });
    });

    it("uses the client id when the name is unavailable", () => {
        expect(buildClientTerminationConfirmation({ clientId: 1 }).title).toBe("산모 #1의 서비스를 중단할까요?");
    });
});
