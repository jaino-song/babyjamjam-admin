"use client";

import { formatShortDate } from "@babyjamjam/service-record-ui";
import type { AdminServiceRecordCaseSummary, ClientEndDateChangePreview } from "@babyjamjam/shared/types/service-record";

import { weekdayIndex } from "@/components/app/holidays/holiday-format";
import { MobileTwoButtonModal } from "@/components/app/ui/MobileTwoButtonModal";
import { InfoRow } from "@/components/app/v3/InfoRow";
import { useClientServiceRecords } from "@/hooks/useServiceRecords";
import { activeServiceRecordBabyLabel } from "@/lib/service-records/baby-display";
import { formatPrice } from "./SessionCutValue";
import type { PendingClientEndDateChange } from "./use-client-end-date-change";

interface ClientEndDateChangeModalProps {
    "data-component": string;
    pending: PendingClientEndDateChange | null;
    cases?: readonly AdminServiceRecordCaseSummary[];
    overviewClientId?: number;
    loading?: boolean;
    onConfirm(): void;
    onDismiss(): void;
}

type Row = { slot: string } & ({ label: string; before: string; after: string } | { text: string });

const WEEKDAYS = "일월화수목금토";

function formatDate(date: string | null | undefined): string {
    return date ? formatShortDate(date) : "없음";
}

function formatPeriod({ startDate, endDate }: ClientEndDateChangePreview["period"]["before"]): string {
    return `${formatDate(startDate)} ~ ${formatDate(endDate)}`;
}

function formatRemovedDate(date: string | undefined): string {
    if (!date) return "없음";
    return `${formatShortDate(date).slice(5)}(${WEEKDAYS[weekdayIndex(date)]})`;
}

function formatSessionRanges(indexes: readonly number[]): string {
    const ranges: Array<{ start: number; end: number }> = [];
    for (const index of [...indexes].sort((a, b) => a - b)) {
        const last = ranges.at(-1);
        if (last && index === last.end + 1) last.end = index;
        else ranges.push({ start: index, end: index });
    }
    return ranges.map(({ start, end }) => `${start === end ? start : `${start}–${end}`}회차`).join(", ");
}

function getRows(answer: ClientEndDateChangePreview, cases: readonly AdminServiceRecordCaseSummary[]): Row[] {
    const { before, after } = answer.period;
    if (answer.kind === "SLIDE") {
        return [
            { slot: "start-date", label: "시작일", before: formatDate(before.startDate), after: formatDate(after.startDate) },
            { slot: "end-date", label: "종료일", before: formatDate(before.endDate), after: formatDate(after.endDate) },
        ];
    }

    const rows: Row[] = [
        { slot: "period", label: "서비스 기간", before: formatPeriod(before), after: formatPeriod(after) },
    ];
    const preview = answer.preview;
    if (answer.kind !== "TRIM") return rows;

    if (preview?.removedSessionIndexes?.length && preview.sessionCount) {
        rows.push({
            slot: "session-count", label: "회차 수",
            before: `${preview.sessionCount.before}회`, after: `${preview.sessionCount.after}회`,
        });
    }

    const cut = answer.sessionCut;
    if (cut) {
        if (cut.duration.before !== cut.duration.after) {
            rows.push({
                slot: "service-days", label: "서비스 일수",
                before: `${cut.duration.before}일`, after: `${cut.duration.after}일`,
            });
        }
        const amountRows = [
            { ...cut.fullPrice, slot: "full-price", label: "총 서비스 금액" },
            { ...cut.grant, slot: "grant", label: "정부지원금" },
            { ...cut.actualPrice, slot: "actual-price", label: "본인부담금" },
        ];
        for (const { before, after, slot, label } of amountRows) {
            if (before !== after) rows.push({ slot, label, before: formatPrice(before), after: formatPrice(after) });
        }
    }

    if (preview?.removedSessionIndexes?.length) {
        const dates = new Map(preview.before.sessions.map(({ sessionIndex, serviceDate }) => [sessionIndex, serviceDate]));
        const editedCaseId = preview.household?.records.find(({ edited }) => edited)?.record.caseId;
        const babyLabel = editedCaseId ? activeServiceRecordBabyLabel(cases.find(({ caseId }) => caseId === editedCaseId)) : null;
        for (const index of [...preview.removedSessionIndexes].sort((a, b) => a - b)) {
            const text = `${index}회차 ${formatRemovedDate(dates.get(index))} 삭제`;
            rows.push({ slot: `removed-session-${index}`, text: babyLabel ? `${babyLabel} 기록지 · ${text}` : text });
        }
    }

    for (const sibling of preview?.household?.records ?? []) {
        if (sibling.edited !== false || !sibling.removedSessionIndexes?.length) continue;
        const { caseId, babyName } = sibling.record;
        const identity = activeServiceRecordBabyLabel(cases.find((record) => record.caseId === caseId));
        const label = `${identity ?? (babyName?.trim() || "다른 아기")} 기록지`;
        if (sibling.sessionCount) {
            rows.push({
                slot: `sibling-${caseId}-session-count`, label: `${label} · 회차 수`,
                before: `${sibling.sessionCount.before}회`, after: `${sibling.sessionCount.after}회`,
            });
        }
        rows.push({
            slot: `sibling-${caseId}-removed`,
            text: `${label} · ${formatSessionRanges(sibling.removedSessionIndexes)} 삭제`,
        });
    }
    return rows;
}

export function ClientEndDateChangeModal({ overviewClientId, ...props }: ClientEndDateChangeModalProps) {
    if (overviewClientId && props.pending?.answer.preview?.household) {
        return <ClientEndDateChangeWithOverview {...props} clientId={overviewClientId} />;
    }
    return <ClientEndDateChangeContent {...props} />;
}

function ClientEndDateChangeWithOverview({ clientId, ...props }: ClientEndDateChangeModalProps & { clientId: number }) {
    const { data, isPlaceholderData } = useClientServiceRecords(clientId);
    return <ClientEndDateChangeContent {...props} cases={isPlaceholderData ? undefined : data?.cases} />;
}

function ClientEndDateChangeContent({
    "data-component": dataComponent,
    pending,
    cases = [],
    loading,
    onConfirm,
    onDismiss,
}: ClientEndDateChangeModalProps) {
    const answer = pending?.answer;
    if (!answer || answer.kind === "NONE" || answer.kind === "REFUSED") return null;

    const isSlide = answer.kind === "SLIDE";
    const rowsComponent = `${dataComponent}_rows`;
    return (
        <MobileTwoButtonModal
            data-component={dataComponent}
            open
            title={isSlide ? "서비스 기간 변경" : "수정 내용 확인"}
            description={isSlide ? `${answer.sessionCount}일 제공일을 유지한 채 시작일도 변경할까요?` : undefined}
            cancelLabel="취소"
            confirmLabel={isSlide ? "수정" : "수정 확정"}
            confirmVariant="default"
            actionOrder="cancel-confirm"
            loading={loading}
            onCancel={onDismiss}
            onConfirm={onConfirm}
            onOpenChange={(open) => { if (!open && !loading) onDismiss(); }}
        >
            <div data-component={rowsComponent} data-slot="rows" className="max-h-[50dvh] overflow-y-auto">
                {getRows(answer, cases).map((row) => {
                    const rowComponent = `${rowsComponent}_${row.slot}`;
                    if ("text" in row) {
                        return <p key={row.slot} data-component={rowComponent} data-slot={row.slot} className="[overflow-wrap:anywhere]">{row.text}</p>;
                    }
                    return (
                        <div key={row.slot} data-component={rowComponent} data-slot={row.slot}>
                            <InfoRow label={row.label} wrap="value" value={(
                                <>
                                    <span data-component={`${rowComponent}_before`} data-slot="before" className="whitespace-nowrap">{row.before}</span>
                                    {" → "}
                                    <span data-component={`${rowComponent}_after`} data-slot="after" className="whitespace-nowrap">{row.after}</span>
                                </>
                            )} />
                        </div>
                    );
                })}
            </div>
        </MobileTwoButtonModal>
    );
}
