"use client";

import { useEffect, useState, type ReactNode } from "react";

import type { AgentActionPreview } from "@babyjamjam/shared";
import { formatDateTimeKo } from "@babyjamjam/shared/utils/date";
import { ActionRow } from "@/components/ui/action-row";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";

const SOURCE_COMPONENT = "AgentActionApprovalCard";
const CARD_CONTENT_SOURCE_COMPONENT = "CardContent";
const STRONG_ACKNOWLEDGEMENT_RISKS = [
    "irreversible-write",
    "external-side-effect",
    "paid-action",
    "privileged-administration",
] as const;

export interface AgentActionApprovalCardProps {
    "data-component": string;
    actionId: string;
    capability: string;
    title: string;
    summary: string;
    contact?: ReactNode;
    expiresAt: string;
    expectedRevision: string;
    risk?: string;
    branchId?: string;
    target?: Record<string, unknown>;
    changes: Record<string, unknown>;
    preview?: AgentActionPreview;
    provider?: string;
    estimatedCost?: string;
    acknowledgementToken?: string;
    terminal?: boolean;
    onApprove?: (actionId: string, expectedRevision: string, acknowledgementToken?: string) => void;
    onReject?: (actionId: string) => void;
}

const PREVIEW_EMPTY_VALUE = "—";

function AgentActionPreviewTables({ "data-component": dataComponent, preview }: { "data-component": string; preview: AgentActionPreview }) {
    return (
        <div data-component={dataComponent} data-slot="preview" className="flex flex-col gap-3">
            {preview.sections.map((section, sectionIndex) => (
                <section key={sectionIndex} data-component={`${dataComponent}_section`} data-slot="preview-section" className="flex flex-col gap-1">
                    <h4 data-component={`${dataComponent}_section_title`} className="text-xs font-semibold">{section.title}</h4>
                    <div data-component={`${dataComponent}_section_scroll`} className="overflow-x-auto rounded border border-amber-300 bg-white/60">
                        <table data-component={`${dataComponent}_section_table`} data-slot="preview-table" className="w-full text-xs">
                            <thead data-component={`${dataComponent}_section_table_head`}>
                                <tr data-component={`${dataComponent}_section_table_head_row`} className="border-b border-amber-300 text-left text-amber-800/70">
                                    <th data-component={`${dataComponent}_section_table_head_label`} scope="col" className="px-2 py-1 font-medium">항목</th>
                                    <th data-component={`${dataComponent}_section_table_head_before`} scope="col" className="px-2 py-1 font-medium">변경 전</th>
                                    <th data-component={`${dataComponent}_section_table_head_after`} scope="col" className="px-2 py-1 font-medium">변경 후</th>
                                </tr>
                            </thead>
                            <tbody data-component={`${dataComponent}_section_table_body`}>
                                {section.rows.map((row, rowIndex) => {
                                    const changed = row.before !== row.after;
                                    return (
                                        <tr
                                            key={rowIndex}
                                            data-component={`${dataComponent}_section_table_row`}
                                            data-slot="preview-row"
                                            data-changed={changed ? "true" : "false"}
                                            className={changed ? "border-b border-amber-200 bg-amber-200/60 font-semibold last:border-b-0" : "border-b border-amber-200 last:border-b-0"}
                                        >
                                            <th data-component={`${dataComponent}_section_table_row_label`} scope="row" className="px-2 py-1 text-left font-medium">{row.label}</th>
                                            <td data-component={`${dataComponent}_section_table_row_before`} className="px-2 py-1">{row.before ?? PREVIEW_EMPTY_VALUE}</td>
                                            <td data-component={`${dataComponent}_section_table_row_after`} className="px-2 py-1">
                                                {row.after ?? PREVIEW_EMPTY_VALUE}
                                                {row.note && <p data-component={`${dataComponent}_section_table_row_note`} data-slot="preview-note" role="note" className="mt-0.5 font-medium text-red-700">{row.note}</p>}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </section>
            ))}
        </div>
    );
}

export function AgentActionApprovalCard({
    "data-component": dataComponent,
    actionId,
    capability,
    title,
    summary,
    contact,
    expiresAt,
    expectedRevision,
    risk,
    branchId,
    target,
    changes,
    preview,
    provider,
    estimatedCost,
    acknowledgementToken,
    terminal = false,
    onApprove,
    onReject,
}: AgentActionApprovalCardProps) {
    const [now, setNow] = useState(0);
    const [acknowledgement, setAcknowledgement] = useState<{ actionId: string; checked: boolean }>({ actionId: "", checked: false });
    const sub = (suffix: string) => `${dataComponent}_${suffix}`;

    useEffect(() => {
        const update = () => setNow(Date.now());
        update();
        const timer = window.setInterval(update, 30_000);
        return () => window.clearInterval(timer);
    }, []);

    const expired = now > 0 && new Date(expiresAt).getTime() <= now;
    const acknowledged = acknowledgement.actionId === actionId && acknowledgement.checked;
    const requiresStrongAcknowledgement = Boolean(acknowledgementToken)
        || STRONG_ACKNOWLEDGEMENT_RISKS.some((strongRisk) => strongRisk === risk);
    const approvalDisabled = terminal
        || expired
        || (requiresStrongAcknowledgement && (!acknowledged || !acknowledgementToken));

    return (
        <Card
            data-component={dataComponent}
            data-source-component={SOURCE_COMPONENT}
            data-slot="action-proposal"
            className={terminal ? "border-border bg-card text-card-foreground" : "border-amber-300 bg-amber-50 text-amber-950"}
            aria-label={terminal ? "처리된 작업 제안" : "승인 대기 작업"}
        >
            <CardContent
                data-component={sub("content")}
                data-source-component={CARD_CONTENT_SOURCE_COMPONENT}
                className="flex flex-col gap-3 p-4"
            >
                <div data-component={sub("header")} data-slot="header" className="flex items-start justify-between gap-3">
                    <div data-component={sub("header_copy")}>
                        <p data-slot="title" className="text-sm font-semibold">{title}</p>
                        <p data-slot="capability" className="text-xs opacity-75">{capability}</p>
                    </div>
                    <span data-slot="expiry" className="text-xs">{terminal ? "읽기 전용" : expired ? "만료됨" : `만료 ${formatDateTimeKo(expiresAt)}`}</span>
                </div>
                <p data-slot="summary" className="whitespace-pre-wrap text-sm">{summary}</p>
                {contact}
                {preview && <AgentActionPreviewTables data-component={sub("content_preview")} preview={preview} />}
                <dl data-slot="details" className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
                    {risk && <><dt className="text-amber-800/70">위험도</dt><dd>{risk}</dd></>}
                    {branchId && <><dt className="text-amber-800/70">지점</dt><dd className="truncate">{branchId}</dd></>}
                    {target && <><dt className="text-amber-800/70">대상 변경</dt><dd className="col-span-2 whitespace-pre-wrap break-words">{JSON.stringify(omitMaskedContactKeys(target))}</dd></>}
                    <dt className="text-amber-800/70">실제 변경값</dt>
                    <dd className="col-span-2 whitespace-pre-wrap break-words">{JSON.stringify(omitMaskedContactKeys(changes), null, 2)}</dd>
                    {provider && <><dt className="text-amber-800/70">외부 제공자</dt><dd>{provider}</dd></>}
                    {estimatedCost && <><dt className="text-amber-800/70">예상 비용</dt><dd>{estimatedCost}</dd></>}
                </dl>
                {!terminal && requiresStrongAcknowledgement && (
                    <div
                        data-component={sub("strong-acknowledgement")}
                        data-slot="strong-acknowledgement"
                        className="flex min-h-11 items-start gap-2"
                    >
                        <Checkbox
                            id={`mobile-agent-action-ack-${actionId}`}
                            className="h-11 w-11"
                            checked={acknowledged}
                            onCheckedChange={(value) => setAcknowledgement({ actionId, checked: value === true })}
                        />
                        <Label htmlFor={`mobile-agent-action-ack-${actionId}`} className="text-xs leading-5">
                            실제 부작용, 수신자, 제공자 및 비용을 확인했습니다.
                        </Label>
                    </div>
                )}
                {!terminal && <ActionRow data-component={sub("actions")} data-slot="actions" className="gap-2">
                    <Button
                        data-component={sub("actions_reject")}
                        type="button"
                        size="sm"
                        variant="outline"
                        className="min-h-11 flex-1"
                        disabled={terminal || expired}
                        onClick={() => onReject?.(actionId)}
                    >
                        거절
                    </Button>
                    <Button
                        data-component={sub("actions_approve")}
                        type="button"
                        size="sm"
                        className="min-h-11 flex-[2]"
                        disabled={approvalDisabled}
                        onClick={() => onApprove?.(actionId, expectedRevision, acknowledgementToken)}
                    >
                        승인하고 실행
                    </Button>
                </ActionRow>}
            </CardContent>
        </Card>
    );
}

export function omitMaskedContactKeys(value: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(Object.entries(value).filter(([key]) =>
        !["phonelast4", "maskedcontact", "maskedreceiver", "receiver"].includes(key.toLowerCase()),
    ));
}
