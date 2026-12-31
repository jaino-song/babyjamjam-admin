"use client";

import { useId } from "react";
import { serviceRecordHouseholdResetDisplay, type ServiceRecordHouseholdResetResult } from "@babyjamjam/shared/utils";

import type { ServiceRecordHouseholdResetScope } from "@/features/service-records/api/service-record-link-reset-scope";
import { LoadingState } from "@/components/app/ui/LoadingState";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { TwoButtonModal } from "@/components/app/ui/TwoButtonModal";

interface ServiceRecordLinkResetResultModalProps {
    "data-component"?: string;
    open: boolean;
    serviceRecordUrl?: string;
    household?: ServiceRecordHouseholdResetResult | null;
    babyLabel?: string | null;
    onClose: () => void;
    onCopy: (serviceRecordUrl: string) => void;
}

export function ServiceRecordLinkResetResultModal({
    "data-component": dataComponent,
    open,
    serviceRecordUrl,
    household,
    babyLabel,
    onClose,
    onCopy,
}: ServiceRecordLinkResetResultModalProps) {
    const fieldId = useId();
    const multiBaby = serviceRecordHouseholdResetDisplay(household);
    const singleUrl = serviceRecordUrl ?? household?.links[0]?.url ?? "";
    const copyValue = multiBaby?.fields.length === 1 && household?.links.some(({ bundleId }) => bundleId)
        ? singleUrl
        : multiBaby?.copyText ?? singleUrl;
    return (
        <TwoButtonModal
            open={open}
            onOpenChange={(nextOpen) => {
                if (!nextOpen) onClose();
            }}
            data-component={dataComponent}
            dataComponent={dataComponent == null ? "desktop_clients-detail_reset-service-record-link_result" : undefined}
            title={babyLabel ? `${babyLabel} 제공기록지 링크가 재설정되었습니다` : "제공기록지 링크가 재설정되었습니다"}
            description="메시지는 발송되지 않았습니다. 아래 링크를 복사해 직접 전달해 주세요."
            isDescriptionVisuallyHidden={false}
            size="detail"
            cancelLabel="닫기"
            approvalLabel="링크 복사"
            onApprove={() => onCopy(copyValue)}
        >
            {multiBaby ? (
                <div className="space-y-4 px-6">
                    {multiBaby.fields.map(({ activeRank, label, url }) => {
                        const id = `${fieldId}-${activeRank}`;
                        const component = dataComponent ? `${dataComponent}_body_baby-${activeRank}-url` : undefined;
                        return (
                            <div key={activeRank}>
                                <label htmlFor={id} className="mb-2 block text-sm font-medium text-v3-text [overflow-wrap:anywhere]">
                                    {label}
                                </label>
                                <Textarea
                                    id={id}
                                    data-component={component}
                                    value={url}
                                    readOnly
                                    rows={3}
                                    className="min-h-[76px] resize-none break-all"
                                />
                            </div>
                        );
                    })}
                    {multiBaby.skippedLabels ? (
                        <p data-component={dataComponent ? `${dataComponent}_body_skipped-links` : undefined}
                            className="text-sm text-v3-text [overflow-wrap:anywhere]">
                            {multiBaby.skippedLabels} 링크는 재설정하지 못했어요.
                        </p>
                    ) : null}
                </div>
            ) : (
                <div className="px-6">
                    <label
                        htmlFor="reset-service-record-link-url"
                        className="mb-2 block text-sm font-medium text-v3-text"
                    >
                        제공기록지 링크
                    </label>
                    <Input
                        id="reset-service-record-link-url"
                        data-component={dataComponent ? `${dataComponent}_body_url` : "desktop_clients-detail_reset-service-record-link_url"}
                        value={singleUrl}
                        readOnly
                    />
                </div>
            )}
        </TwoButtonModal>
    );
}

export function ServiceRecordLinkResetScope({
    "data-component": dataComponent, loading, scope,
}: {
    "data-component": string;
    loading: boolean;
    scope?: ServiceRecordHouseholdResetScope;
}) {
    if (loading) return <LoadingState data-component={dataComponent} label="재설정 대상 확인 중" />;
    if (!scope?.plan.requests.length) {
        return (
            <p data-component={dataComponent} className="px-6">
                {scope ? "현재 배정된 제공기록지가 없어요." : "재설정 대상을 확인하지 못했어요. 다시 열어 주세요."}
            </p>
        );
    }
    if (scope.plan.babyCount < 2) return null;

    return (
        <ul data-component={dataComponent} data-source-component="ServiceRecordLinkResetScope" className="space-y-2 px-6">
            {scope.groups.map(({ scheduleId, request, employeeLabel, babies }) =>
                "employeeId" in request && babies ? (
                    <li key={`${scheduleId}:${request.employeeId}`}
                        data-component={`${dataComponent}_schedule-${scheduleId}-employee-${request.employeeId}`}>
                        {employeeLabel} · {babies.map(({ label }) => label).join(", ")}
                    </li>
                ) : null)}
        </ul>
    );
}
