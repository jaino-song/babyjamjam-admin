"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ClientTerminationPreview } from "@babyjamjam/shared/types/service-record";
import { LoadingState } from "@/components/app/ui/LoadingState";
import { TwoButtonModal } from "@/components/app/ui/TwoButtonModal";
import { clientsApi } from "@/features/clients/api/clients.api";
import type { Client } from "@/features/clients/types";
import { clientQueryKeys, useTerminateClient } from "@/hooks/useClients";
import { formatDateForDisplay } from "@/lib/date/format-date-for-display";

const TITLE = "서비스를 중단할까요?";
const NOW = "지금: 상태가 '중단'으로 바뀌고 남은 제공인력 일정이 닫혀요. 서비스 종료 문자(영수증·설문)는 보내지 않아요.";
const OPEN_RECORD_WINDOW = "오늘 23:59까지: 담당 제공인력이 오늘까지의 제공기록지를 제출할 수 있어요.";
const NO_RECORD_WINDOW = "담당 제공인력이 없어 추가로 제출할 수 있는 기록은 없어요.";
const MIDNIGHT = "자정: 마지막 기록 날짜로 종료일·일수·금액이 확정되고 기록 링크가 닫혀요.";
const MANUAL_EDIT = "자정 전에 종료일·일수·금액이나 제공인력을 직접 고치면 자동으로 확정하지 않아요.";
const NO_RECORD = "지금은 제출된 기록이 없어요. 자정까지 기록이 없으면 종료일·일수·금액은 그대로예요.";
const CLOSED_SCHEDULES = "상태를 다시 바꿔도 닫힌 일정은 다시 열리지 않아요.";
const UNDECIDED = "미정";

type TerminationEstimate = Extract<ClientTerminationPreview, { state: "estimate" }>;

interface ClientTerminationConfirmationProps {
    clientId: number;
    "data-component": string;
    isCurrent: () => boolean;
    beginSubmit: () => boolean;
    endSubmit: () => void;
    onDone: (client: Client) => void;
    onError: (error: unknown, operation: "read" | "mutation") => void;
    onStale: () => void;
    onCancel: () => void;
}

function formatWon(amount: string | null) {
    return amount === null ? UNDECIDED : `${Number(amount).toLocaleString("ko-KR")}원`;
}

function estimateRows({ endDate, sessionCount, sessionCut }: TerminationEstimate) {
    const rows = [
        { slot: "end-date", label: "종료일", value: formatDateForDisplay(endDate.estimate, UNDECIDED) },
        { slot: "days", label: "일수", value: sessionCount.estimate === null ? UNDECIDED : `${sessionCount.estimate}일` },
    ];
    if (sessionCut) {
        rows.push(
            { slot: "total", label: "총금액", value: formatWon(sessionCut.fullPrice.after) },
            { slot: "grant", label: "정부지원금", value: formatWon(sessionCut.grant.after) },
            { slot: "co-payment", label: "본인부담금", value: formatWon(sessionCut.actualPrice.after) },
        );
    }
    return rows;
}

export function ClientTerminationConfirmation({
    clientId, "data-component": base, isCurrent, beginSubmit, endSubmit, onDone, onError, onStale, onCancel,
}: ClientTerminationConfirmationProps) {
    const queryClient = useQueryClient();
    const terminateClient = useTerminateClient();
    const [estimate, setEstimate] = useState<TerminationEstimate | null>(null);
    // Retain the attempt across effect replay, but start a fresh preview on every open.
    const requestRef = useRef<ReturnType<typeof clientsApi.previewTermination> | null>(null);
    const receivePreview = useEffectEvent((preview: ClientTerminationPreview) => {
        if (!isCurrent()) return;
        if (preview.state !== "estimate") {
            void queryClient.invalidateQueries({ queryKey: clientQueryKeys.all });
            onStale();
            return;
        }
        setEstimate(preview);
    });
    const rejectPreview = useEffectEvent((error: unknown) => {
        if (isCurrent()) onError(error, "read");
    });

    useEffect(() => {
        let active = true;
        requestRef.current ??= clientsApi.previewTermination(clientId);
        void requestRef.current.then(
            ({ data }) => { if (active) receivePreview(data); },
            (error: unknown) => { if (active) rejectPreview(error); },
        );
        return () => { active = false; };
    }, [clientId]);

    const confirm = async () => {
        if (!estimate || !beginSubmit()) return;
        try {
            const updated = await terminateClient.mutateAsync(clientId);
            onDone(updated);
        } catch (error: unknown) {
            onError(error, "mutation");
        } finally {
            endSubmit();
        }
    };

    const detailsBase = `${base}_body_details`;
    const estimateBase = `${detailsBase}_estimate`;
    return (
        <TwoButtonModal
            open
            onOpenChange={(nextOpen) => { if (!nextOpen) onCancel(); }}
            onCancel={onCancel}
            data-component={base}
            titleDataComponent={`${base}_header_title`}
            descriptionDataComponent={`${base}_header_description`}
            cancelButtonDataComponent={`${base}_footer_cancel`}
            approvalButtonDataComponent={`${base}_footer_approve`}
            layer="nested"
            size="detail"
            title={TITLE}
            description={NOW}
            isDescriptionVisuallyHidden={!estimate}
            approvalLabel="중단하기"
            approvalVariant="destructive"
            approvalDisabled={!estimate}
            isPending={terminateClient.isPending}
            onApprove={() => void confirm()}
        >
            {estimate ? (
                <div data-component={detailsBase} data-slot="details" data-source-component="ClientTerminationConfirmation"
                    className="grid gap-2 break-keep text-sm text-v3-text-secondary">
                    <p data-component={`${detailsBase}_record-window`}>
                        {estimate.recordWindowClosesAt ? OPEN_RECORD_WINDOW : NO_RECORD_WINDOW}
                    </p>
                    <p data-component={`${detailsBase}_midnight`}>{MIDNIGHT}</p>
                    <p data-component={`${detailsBase}_manual-edit`}>{MANUAL_EDIT}</p>
                    {estimate.endDate.basis === "NO_RECORD" ? (
                        <p data-component={`${detailsBase}_no-record`}>{NO_RECORD}</p>
                    ) : (
                        <section data-component={estimateBase} data-slot="estimate" className="grid gap-1">
                            <h3 data-component={`${estimateBase}_title`} className="font-semibold">지금 기준 예상</h3>
                            <dl data-component={`${estimateBase}_rows`} data-slot="estimate-rows" className="grid gap-1">
                                {estimateRows(estimate).map(({ slot, label, value }) => {
                                    const rowBase = `${estimateBase}_rows_${slot}`;
                                    return (
                                        <div key={slot} data-component={rowBase} data-slot={slot} className="flex justify-between gap-4">
                                            <dt data-component={`${rowBase}_label`} data-slot="label">{label}</dt>
                                            <dd data-component={`${rowBase}_value`} data-slot="value">{value}</dd>
                                        </div>
                                    );
                                })}
                            </dl>
                        </section>
                    )}
                    <p data-component={`${detailsBase}_closed-schedules`}>{CLOSED_SCHEDULES}</p>
                </div>
            ) : (
                <LoadingState label="중단 예상 정보 불러오는 중" data-component={`${base}_body_loading`} />
            )}
        </TwoButtonModal>
    );
}
