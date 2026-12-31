"use client";

import { useId } from "react";
import { serviceRecordHouseholdResetDisplay, type ServiceRecordHouseholdResetResult } from "@babyjamjam/shared/utils";

import { ApprovalTwoButtonModal } from "@/components/app/ui/ApprovalTwoButtonModal";
import { Textarea } from "@/components/ui/textarea";

interface ServiceRecordLinkResetResultModalProps {
    "data-component": string;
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
    babyLabel,
    household,
    onClose,
    onCopy,
}: ServiceRecordLinkResetResultModalProps) {
    const fieldId = useId();
    const multiBaby = serviceRecordHouseholdResetDisplay(household);
    const singleUrl = serviceRecordUrl ?? household?.links[0]?.url ?? "";
    const bundleId = household?.links[0]?.bundleId;
    const isSingleBundle = bundleId !== undefined && multiBaby?.fields.length === 1
        && household?.links.every((link) => link.bundleId === bundleId && link.url === singleUrl);
    const title = babyLabel
        ? `${babyLabel} 제공기록지 링크가 재설정되었습니다`
        : "제공기록지 링크가 재설정되었습니다";

    return (
        <ApprovalTwoButtonModal
            open={open}
            data-component={dataComponent}
            title={title}
            description={multiBaby
                ? "메시지는 발송되지 않았습니다. 아래 링크를 복사해 직접 전달해 주세요."
                : `${title}. 메시지는 발송되지 않았습니다. 아래 링크를 복사해 직접 전달해 주세요.`}
            isDescriptionVisuallyHidden={false}
            size="detail"
            cancelLabel="닫기"
            approvalLabel="링크 복사"
            onOpenChange={(nextOpen) => {
                if (!nextOpen) onClose();
            }}
            onApprove={() => onCopy(isSingleBundle ? singleUrl : (multiBaby?.copyText ?? singleUrl))}
        >
            {multiBaby ? (
                <div className="space-y-4">
                    {multiBaby.fields.map(({ activeRank, label, url }) => {
                        const id = `${fieldId}-${activeRank}`;
                        return (
                            <div key={activeRank} data-component={`${dataComponent}_body_baby-${activeRank}`}
                                data-slot="reset-link-field" className="space-y-2">
                                <label htmlFor={id} className="block text-[13px] font-semibold text-v3-text [overflow-wrap:anywhere]">
                                    {label}
                                </label>
                                <Textarea
                                    id={id}
                                    data-component={`${dataComponent}_body_baby-${activeRank}_url`}
                                    value={url}
                                    readOnly
                                    rows={3}
                                    className="min-h-[76px] resize-none break-all bg-white text-xs leading-5"
                                />
                            </div>
                        );
                    })}
                    {multiBaby.skippedLabels ? (
                        <p data-component={`${dataComponent}_body_skipped-links`}
                            className="text-sm text-v3-text [overflow-wrap:anywhere]">
                            {multiBaby.skippedLabels} 링크는 재설정하지 못했어요.
                        </p>
                    ) : null}
                </div>
            ) : (
                <div className="space-y-2">
                    <label htmlFor={fieldId} className="block text-[13px] font-semibold text-v3-text">
                        제공기록지 링크
                    </label>
                    <Textarea
                        id={fieldId}
                        data-component={`${dataComponent}_body_url`}
                        value={singleUrl}
                        readOnly
                        rows={3}
                        className="min-h-[76px] resize-none break-all bg-white text-xs leading-5"
                    />
                </div>
            )}
        </ApprovalTwoButtonModal>
    );
}
