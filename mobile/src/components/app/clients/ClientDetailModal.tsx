"use client";

import { Pencil, Trash2, TriangleAlert, X } from "lucide-react";
import { Client, SERVICE_STATUS_OPTIONS, DocumentStatus } from "@/lib/client/types";
import { useLocale } from "@/providers/LocaleProvider";
import { t } from "@/lib/i18n/translations";
import type { Locale } from "@/app/actions/locale";
import { formatDateForDisplay } from "@/lib/date/format-date-for-display";
import {
    getClientDocumentStatusMeta,
    resolveClientDocumentDisplayStatus,
    type ClientDocumentDisplayStatus,
} from "@babyjamjam/shared/constants/client-document-status";
import type { StatusBadgeVariant } from "@babyjamjam/shared/tokens/status-badge";
import { formatBirthdayYYMMDD } from "@babyjamjam/shared/utils/birthday";

import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { InfoRow } from "@/components/app/ui/info-row";
import { Badge } from "@/components/ui/badge";

import { SERVICE_RECORD_OVERDUE_NOTICE } from "./service-record-overdue";

interface ClientDetailModalProps {
    "data-component": string;
    open: boolean;
    onClose: () => void;
    client: Client | null;
    onEdit: (client: Client) => void;
    onDelete: (id: number) => void;
}

const getStatusBadge = (status: string | null, serviceRecordOverdue?: boolean) => {
    // 기록 미완료 is a display state of a completed client, not a status staff can set.
    if (status === "completed" && serviceRecordOverdue === true) {
        return <Badge variant="v3-pending">기록 미완료</Badge>;
    }
    const option = SERVICE_STATUS_OPTIONS.find(o => o.value === status);
    if (!option) return <Badge variant="outline" className="bg-muted text-muted-foreground border-muted">-</Badge>;

    const variantMap: Record<string, "v3-active" | "v3-pending" | "v3-expired" | "outline"> = {
        pre_booking: "outline",
        active: "v3-active",
        pending: "v3-pending",
        waiting: "v3-pending",
        completed: "outline",
        terminated: "v3-expired",
        cancelled: "v3-expired",
        replacement_requested: "v3-expired",
    };
    
    const variant = variantMap[status || ""] || "outline";
    
    return (
        <Badge variant={variant}>
            {option.label}
        </Badge>
    );
};

const formatDate = (dateStr: string | null): string => {
    return formatDateForDisplay(dateStr);
};

const formatPrice = (price: string | null): string => {
    if (!price) return "-";
    const cleaned = price.replace(/,/g, "");
    const num = parseInt(cleaned, 10);
    if (isNaN(num)) return "-";
    return `${num.toLocaleString("ko-KR")}원`;
};

const DOC_STATUS_LABEL_KEYS = {
    signed: "clients.form.document-signed",
    created: "clients.form.doc-created",
    opened: "clients.form.doc-opened",
    requested: "clients.form.doc-requested",
    completed: "clients.form.doc-completed",
    rejected: "clients.form.doc-rejected",
    revoke_requested: "clients.form.doc-revoke-requested",
    revoked: "clients.form.doc-revoked",
    deleted: "clients.form.doc-deleted",
    voided: "clients.form.doc-voided",
    none: "clients.form.doc-not-sent",
} as const satisfies Record<ClientDocumentDisplayStatus, string>;

const DOC_STATUS_BADGE_VARIANTS = {
    success: "v3-active",
    warning: "v3-pending",
    danger: "v3-expired",
    info: "v3-info",
    primary: "v3-info",
    neutral: "outline",
} as const satisfies Record<StatusBadgeVariant, string>;

// The shared meta is the single source for the Korean label and badge tone (incl. the signed step
// derived from hasSigned); other locales map the same resolved status onto their own message keys.
const getDocStatusBadge = (status: DocumentStatus, hasSigned: boolean, locale: Locale) => {
    const display = resolveClientDocumentDisplayStatus(status, { hasSigned });
    const meta = getClientDocumentStatusMeta(status, { hasSigned });
    const label = locale === "ko" ? meta.label : t(locale, DOC_STATUS_LABEL_KEYS[display]);

    return <Badge variant={DOC_STATUS_BADGE_VARIANTS[meta.variant]}>{label}</Badge>;
};

export function ClientDetailModal({
    "data-component": dataComponent,
    open,
    onClose,
    client,
    onEdit,
    onDelete
}: ClientDetailModalProps) {
    const locale = useLocale();
    const sub = (suffix: string) => `${dataComponent}_${suffix}`;

    if (!client) return null;

    const enabledServiceDays = [
        client.allowSaturdayService && "clients.form.service-day-saturday",
        client.allowSundayService && "clients.form.service-day-sunday",
        client.allowHolidayService && "clients.form.service-day-holiday",
    ].filter((key): key is string => Boolean(key));

    const handleEdit = () => {
        onEdit(client);
        onClose();
    };

    const handleDelete = () => {
        onDelete(client.id);
        onClose();
    };

    return (
        <Dialog data-component={dataComponent} open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
            <DialogContent className="max-w-lg rounded-2xl shadow-[0_20px_60px_hsla(214,50%,20%,0.15)] border-none bg-white p-0 overflow-hidden gap-0">
                <DialogHeader data-component={sub("header")} className="p-6 text-center border-b border-border bg-gradient-to-br from-[hsl(214,80%,98%)] to-white relative">
                    <div className="mx-auto w-20 h-20 rounded-2xl flex items-center justify-center text-2xl font-bold text-white mb-4 shadow-[0_12px_32px_hsla(214,100%,34%,0.3)] bg-gradient-to-br from-[hsl(214,100%,34%)] to-[hsl(214,100%,28%)]">
                        {client.name.charAt(0)}
                    </div>
                    <DialogTitle className="text-xl font-bold text-[hsl(214,40%,18%)] mb-1">
                        {client.name}
                    </DialogTitle>
                    <div className="text-xs text-muted-foreground font-medium mb-4">
                        {client.type || "일반"} · {client.duration}일
                    </div>
                    <div className="flex justify-center">
                         {getStatusBadge(client.serviceStatus, client.serviceRecordOverdue)}
                    </div>
                    {client.serviceRecordOverdue === true && (
                        <p
                            data-component={sub("header_record-overdue-notice")}
                            data-slot="record-overdue-notice"
                            role="status"
                            className="mt-2 flex items-center justify-center gap-1 text-xs leading-[1.4] text-status-warning-fg"
                        >
                            <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0" />
                            <span className="min-w-0">{SERVICE_RECORD_OVERDUE_NOTICE}</span>
                        </p>
                    )}
                    
                    <DialogDescription className="sr-only">
                        {t(locale, "clients.detail.description")}
                    </DialogDescription>
                    <Button
                        variant="ghost"
                        size="icon"
                        className="absolute right-4 top-4 h-8 w-8 rounded-full hover:bg-black/5"
                        onClick={onClose}
                    >
                        <X className="h-4 w-4" />
                        <span className="sr-only">Close</span>
                    </Button>
                </DialogHeader>

                <div className="flex gap-2 justify-center p-4 border-b border-border bg-white">
                     <Button variant="ghost" className="flex-1 flex-col h-auto py-3 gap-1 hover:bg-[hsl(214,80%,95%)] hover:text-[hsl(214,100%,34%)] rounded-2xl">
                        <span className="text-lg">📞</span>
                        <span className="text-[10px] font-semibold">전화</span>
                     </Button>
                     <Button variant="ghost" className="flex-1 flex-col h-auto py-3 gap-1 hover:bg-[hsl(214,80%,95%)] hover:text-[hsl(214,100%,34%)] rounded-2xl">
                        <span className="text-lg">💬</span>
                        <span className="text-[10px] font-semibold">메시지</span>
                     </Button>
                     <Button variant="ghost" className="flex-1 flex-col h-auto py-3 gap-1 hover:bg-[hsl(214,80%,95%)] hover:text-[hsl(214,100%,34%)] rounded-2xl">
                        <span className="text-lg">📝</span>
                        <span className="text-[10px] font-semibold">계약</span>
                     </Button>
                </div>

                <div data-component={sub("content")} className="p-6 space-y-6 max-h-[400px] overflow-y-auto">
                    <div>
                        <h4 className="text-[11px] font-bold text-muted-foreground uppercase tracking-widest mb-3">
                            {t(locale, "clients.form.section-basic")}
                        </h4>
                        <div className="space-y-3">
                            <InfoRow label={t(locale, "clients.form.name")} value={client.name} />
                            <InfoRow
                                label={t(locale, "clients.form.birthday")}
                                value={client.birthday ? formatBirthdayYYMMDD(client.birthday) : "-"}
                            />
                            <InfoRow label={t(locale, "clients.form.due-date")} value={formatDate(client.dueDate)} />
                            <InfoRow label={t(locale, "clients.form.phone")} value={client.phone} />
                            <InfoRow label={t(locale, "clients.form.address")} value={client.address} />
                        </div>
                    </div>

                    <Separator />

                    <div>
                        <h4 className="text-[11px] font-bold text-muted-foreground uppercase tracking-widest mb-3">
                            {t(locale, "clients.form.section-employee")}
                        </h4>
                        <div className="space-y-3">
                            <InfoRow label={t(locale, "clients.form.primary-employee")} value={client.primaryEmployee?.name ?? "-"} />
                            <InfoRow label={t(locale, "clients.form.secondary-employee")} value={client.secondaryEmployee?.name ?? "-"} />
                        </div>
                    </div>

                    <Separator />

                    <div>
                        <h4 className="text-[11px] font-bold text-muted-foreground uppercase tracking-widest mb-3">
                            {t(locale, "clients.form.section-service")}
                        </h4>
                         <div className="space-y-3">
                            <InfoRow label={t(locale, "clients.form.voucher-type")} value={client.type} />
                            <InfoRow
                                label={t(locale, "clients.form.duration")}
                                value={client.duration ? `${client.duration}일` : "-"}
                            />
                        </div>
                    </div>

                    <Separator />

                    <div>
                        <h4 className="text-[11px] font-bold text-muted-foreground uppercase tracking-widest mb-3">
                            {t(locale, "clients.form.section-pricing")}
                        </h4>
                        <div className="space-y-3">
                            <InfoRow label={t(locale, "clients.form.full-price")} value={formatPrice(client.fullPrice)} />
                            <InfoRow label={t(locale, "clients.form.grant")} value={formatPrice(client.grant)} />
                            <InfoRow label={t(locale, "clients.form.actual-price")} value={formatPrice(client.actualPrice)} />
                        </div>
                    </div>

                    <Separator />

                    <div>
                        <h4 className="text-[11px] font-bold text-muted-foreground uppercase tracking-widest mb-3">
                            {t(locale, "clients.form.section-flags")}
                        </h4>
                        <div className="flex flex-wrap gap-2 mt-2">
                            {client.voucherClient && (
                                <Badge variant="outline">
                                    {t(locale, "clients.form.voucher-client")}
                                </Badge>
                            )}
                            {client.careCenter && (
                                <Badge variant="outline">
                                    {t(locale, "clients.form.care-center")}
                                </Badge>
                            )}
                            {client.breastPump && (
                                <Badge variant="outline">
                                    {t(locale, "clients.form.breast-pump")}
                                </Badge>
                            )}
                            {!client.voucherClient && !client.careCenter && !client.breastPump && (
                                <span className="text-sm text-muted-foreground">-</span>
                            )}
                        </div>
                        {enabledServiceDays.length > 0 && (
                            <div className="mt-3 space-y-1">
                                <span className="text-xs text-muted-foreground">
                                    {t(locale, "clients.form.section-service-days")}
                                </span>
                                <div className="flex flex-wrap gap-2">
                                    {enabledServiceDays.map((textKey) => (
                                        <Badge key={textKey} variant="outline">
                                            {t(locale, textKey)}
                                        </Badge>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>

                    <Separator />

                    <div>
                        <h4 className="text-[11px] font-bold text-muted-foreground uppercase tracking-widest mb-3">
                            {t(locale, "clients.form.section-document")}
                        </h4>
                        <div className="flex items-center justify-between py-2">
                             <span className="text-sm text-muted-foreground">{t(locale, "clients.form.document-status")}</span>
                             {getDocStatusBadge(client.documentStatus, client.hasSigned, locale)}
                        </div>
                    </div>
                </div>

                <DialogFooter className="p-4 border-t border-border bg-[hsl(214,20%,97%)]">
                    <Button
                        variant="destructive"
                        onClick={handleDelete}
                        className="gap-2 rounded-full"
                    >
                        <Trash2 className="h-4 w-4" />
                        {t(locale, "common.delete")}
                    </Button>
                    <Button
                        onClick={handleEdit}
                        className="gap-2 rounded-full bg-[hsl(214,100%,34%)] hover:bg-[hsl(214,100%,28%)]"
                    >
                        <Pencil className="h-4 w-4" />
                        {t(locale, "common.edit")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
