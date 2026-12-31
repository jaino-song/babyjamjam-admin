"use client";

import { formatShortDate } from "@babyjamjam/service-record-ui";
import type { ClientTerminationPreview } from "@babyjamjam/shared/types/service-record";
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { LoadingState } from "@/components/app/ui/LoadingState";
import { MobileTwoButtonModal } from "@/components/app/ui/MobileTwoButtonModal";
import { InfoRow } from "@/components/app/v3/InfoRow";
import { clientsApi } from "@/features/clients/api/clients.api";

import { formatPrice } from "./SessionCutValue";

export interface ClientTerminationConfirmationProps {
    clientId: number;
    open: boolean;
    loading: boolean;
    onConfirm: () => void | Promise<void>;
    onCancel: () => void;
    onPreviewError: (error: unknown) => void;
    onStale: () => void;
    "data-component": string;
}

type Estimate = Extract<ClientTerminationPreview, { state: "estimate" }>;

const COPY = {
    title: "서비스를 중단할까요?",
    now: "지금: 상태가 '중단'으로 바뀌고 남은 제공인력 일정이 닫혀요. 서비스 종료 문자(영수증·설문)는 보내지 않아요.",
    recordWindow: "오늘 23:59까지: 담당 제공인력이 오늘까지의 제공기록지를 제출할 수 있어요.",
    noRecordWindow: "담당 제공인력이 없어 추가로 제출할 수 있는 기록은 없어요.",
    midnight: "자정: 마지막 기록 날짜로 종료일·일수·금액이 확정되고 기록 링크가 닫혀요.",
    manualEdit: "자정 전에 종료일·일수·금액이나 제공인력을 직접 고치면 자동으로 확정하지 않아요.",
    noRecord: "지금은 제출된 기록이 없어요. 자정까지 기록이 없으면 종료일·일수·금액은 그대로예요.",
    estimate: "지금 기준 예상",
    closedSchedule: "상태를 다시 바꿔도 닫힌 일정은 다시 열리지 않아요.",
};

function getEstimateRows({ endDate, sessionCount, sessionCut }: Estimate) {
    const rows = [
        { slot: "end-date", label: "종료일", value: endDate.estimate === null ? "미정" : formatShortDate(endDate.estimate) },
        { slot: "session-count", label: "일수", value: sessionCount.estimate === null ? "미정" : `${sessionCount.estimate}일` },
    ];
    if (sessionCut) {
        const won = (amount: string | null) => amount === null ? "미정" : formatPrice(amount);
        rows.push(
            { slot: "full-price", label: "총금액", value: won(sessionCut.fullPrice.after) },
            { slot: "grant", label: "정부지원금", value: won(sessionCut.grant.after) },
            { slot: "actual-price", label: "본인부담금", value: won(sessionCut.actualPrice.after) },
        );
    }
    return rows;
}

export function ClientTerminationConfirmation({ open, ...props }: ClientTerminationConfirmationProps) {
    return open ? <OpenClientTerminationConfirmation key={props.clientId} {...props} /> : null;
}

function OpenClientTerminationConfirmation({
    clientId, loading, onConfirm, onCancel, onPreviewError, onStale, "data-component": dataComponent,
}: Omit<ClientTerminationConfirmationProps, "open">) {
    const [preview, setPreview] = useState<Estimate | "unavailable" | null>(null);
    const generation = useRef(0);
    const reportPreviewError = useEffectEvent(onPreviewError);
    const reportStale = useEffectEvent(onStale);

    useLayoutEffect(() => {
        const activeGeneration = ++generation.current;
        const fetchPreview = async () => {
            if (generation.current !== activeGeneration) return;
            let answer: ClientTerminationPreview;
            try {
                ({ data: answer } = await clientsApi.previewTermination(clientId));
            } catch (error) {
                if (generation.current !== activeGeneration) return;
                setPreview("unavailable");
                reportPreviewError(error);
                return;
            }
            if (generation.current !== activeGeneration) return;
            if (answer.state !== "estimate") {
                setPreview("unavailable");
                reportStale();
                return;
            }
            setPreview(answer);
        };
        // Wait for the opening commit so effect replay cannot send a duplicate preview.
        queueMicrotask(() => { void fetchPreview(); });
        return () => { generation.current += 1; };
    }, [clientId]);

    if (preview === "unavailable") return null;
    const bodyComponent = `${dataComponent}_body`;
    const estimateComponent = `${bodyComponent}_estimate`;
    return (
        <MobileTwoButtonModal
            data-component={dataComponent}
            open
            title={COPY.title}
            cancelLabel="취소"
            confirmLabel="중단하기"
            confirmVariant="destructive"
            loading={loading}
            confirmDisabled={!preview}
            onCancel={onCancel}
            onConfirm={onConfirm}
            onOpenChange={(isOpen) => { if (!isOpen && !loading) onCancel(); }}
        >
            {preview ? (
                <div
                    data-component={bodyComponent}
                    data-slot="body"
                    data-source-component="ClientTerminationConfirmation"
                    className="max-h-[55dvh] space-y-2 overflow-y-auto break-keep text-sm leading-snug text-v3-dark"
                >
                    <p data-component={`${bodyComponent}_immediate-effect`}>{COPY.now}</p>
                    <p data-component={`${bodyComponent}_record-window`}>
                        {preview.recordWindowClosesAt === null ? COPY.noRecordWindow : COPY.recordWindow}
                    </p>
                    <p data-component={`${bodyComponent}_midnight-update`}>{COPY.midnight}</p>
                    <p data-component={`${bodyComponent}_manual-edit`}>{COPY.manualEdit}</p>
                    {preview.endDate.basis === "NO_RECORD" ? (
                        <p data-component={`${bodyComponent}_no-record`}>{COPY.noRecord}</p>
                    ) : (
                        <section data-component={estimateComponent} data-slot="estimate">
                            <h3 data-component={`${estimateComponent}_heading`} className="font-semibold">{COPY.estimate}</h3>
                            {getEstimateRows(preview).map(({ slot, label, value }) => (
                                <div key={slot} data-slot={slot}>
                                    <InfoRow data-component={`${estimateComponent}_${slot}`} label={label} value={value} />
                                </div>
                            ))}
                        </section>
                    )}
                    <p data-component={`${bodyComponent}_closed-schedule`}>{COPY.closedSchedule}</p>
                </div>
            ) : (
                <LoadingState data-component={`${dataComponent}_preview-loading`} label="중단 예상 정보를 불러오는 중" />
            )}
        </MobileTwoButtonModal>
    );
}
