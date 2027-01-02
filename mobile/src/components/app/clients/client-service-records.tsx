"use client";
import { caseServiceRecordLinkAssignment, serviceRecordResetTarget } from "@babyjamjam/shared/utils";
import { normalizeApiError } from "@babyjamjam/shared";


import { createContext, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
    getServiceRecordStatusMeta,
    getSignatureStatusMeta,
    serviceRecordBabyLabel,
    serviceRecordCaseLabel,
    type ServiceRecordStatusMeta,
} from "@babyjamjam/shared/constants/service-record-display";
import { RefreshCw } from "lucide-react";

import {
    SERVICE_RECORD_FORM_LAYOUT,
    SERVICE_RECORD_LAYOUT_ANSWER_KEYS,
    type ServiceRecordFieldDescriptor,
} from "@babyjamjam/shared/constants/service-record-form-layout";
import type {
    AdminServiceRecordCaseSummary,
    ResetServiceRecordLinkRequest,
    ServiceRecordAssignment,
    ServiceRecordCase,
    ServiceRecordHeader,
    ServiceRecordLinkStatus,
    ServiceRecordOverview,
    ServiceRecordScheduleProjection,
    ServiceRecordSession,
    SignatureDocStatus,
} from "@babyjamjam/shared/types/service-record";
import { formatBirthdayYYMMDD } from "@babyjamjam/shared/utils/birthday";
import { UnsupportedKoreanHolidayYearError, type KrBusinessDayCalendar } from "@babyjamjam/shared/utils/business-days";
import {
    formatDateForDisplay,
    formatDateTimeKo,
    parseDateForDisplay,
} from "@babyjamjam/shared/utils/date";
import { getExpectedSessionDateFromRecords } from "@babyjamjam/shared/utils/service-record-schedule";

import { InfoCard, InfoRow } from "@/components/app/mobile-redesign/detail-sheet";
import { ServiceRecordFormViewer } from "@/components/app/service-record/ServiceRecordFormViewer";
import { ApprovalTwoButtonModal } from "@/components/app/ui/ApprovalTwoButtonModal";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { Button, ButtonLoadingContent } from "@/components/ui/button";
import { Alert, AlertTitle, AlertDescription } from "@/components/ui/alert";
import { StatusBadge } from "@/components/app/ui/status-badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import { useBackClosesLayer } from "@/hooks/use-back-closes-layer";
import {
    isAmbiguousServiceRecordLinkRequest, prepareServiceRecordGroupLink,
    useClientServiceRecords, useKeepPeriodMismatch, useFitPeriodMismatch, useSendServiceRecordLink,
} from "@/hooks/useServiceRecords";
import { toast } from "@/hooks/use-toast";
import type { Client } from "@/lib/client/types";
import { formatKoreanPhoneNumber } from "@/lib/phone";
import { ServiceRecordErrorBoundary } from "@/lib/observability/service-record-error-boundary";
import { canManageBranchFromAuthQuery } from "@/lib/auth/branch-role-policy";
import { activeServiceRecordBabyLabel } from "@/lib/service-records/baby-display";
import { getServiceRecordAdminHref } from "@/lib/frontend-origin";
import { cn } from "@/lib/utils";
import { useGetAuthUser } from "@/hooks/useGetAuthUser";

import { displayPeriodDate, outOfPeriodSessions, PERIOD_MISMATCH_WARNING_TITLE, periodMismatchQuestion, periodFitToast } from "./period-mismatch";

export interface ServiceRecordLinkResetSelection {
    caseId: string;
    scheduleId: number;
    employeeId: number;
    assignmentVersion: number;
    refresh?: () => void;
}

interface ClientServiceRecordsProps {
    "data-component": string;
    client: Client;
    activeTab: string;
    overview?: ServiceRecordOverview;
    isLoading: boolean;
    isError: boolean;
    isRefreshing?: boolean;
    onRefresh?: () => void;
    onPeriodFitted?: () => Promise<void>;
    onResetServiceRecordLink?: (selection: ServiceRecordLinkResetSelection) => void;
}

const ClientServiceRecordsDataComponentContext = createContext<string | null>(null);

function useClientServiceRecordsDataComponent(...parts: string[]): string {
    const root = useContext(ClientServiceRecordsDataComponentContext);
    if (!root) throw new Error("ClientServiceRecords requires a data-component owner path.");
    return [root, ...parts].join("_");
}

interface SessionSlot {
    sessionIndex: number;
    record: ServiceRecordSession | null;
    expectedDate: string | null;
}

type LinkBadgeTone = "gray" | "blue" | "green" | "burgundy";
type SessionTone = "green" | "orange" | "muted";

const LINK_STATUS_META: Record<ServiceRecordLinkStatus, { label: string; tone: LinkBadgeTone }> = {
    none: { label: "발송 전", tone: "gray" },
    scheduled: { label: "발송 예약", tone: "blue" },
    sending: { label: "발송 중", tone: "gray" },
    sent: { label: "발송됨", tone: "green" },
    failed: { label: "발송 실패", tone: "burgundy" },
    canceled: { label: "발송 취소", tone: "gray" },
};

const LINK_STATUS_TEXT_CLASS: Record<LinkBadgeTone, string> = {
    gray: "info-row-value-muted",
    blue: "info-row-value-primary",
    green: "info-row-value-green",
    burgundy: "info-row-value-burgundy",
};
const SIGNATURE_STATUS_TEXT_CLASS: Record<ServiceRecordStatusMeta["variant"], string> = {
    neutral: "info-row-value-muted",
    primary: "info-row-value-primary",
    info: "info-row-value-primary",
    success: "info-row-value-green",
    warning: "info-row-value-primary",
    danger: "info-row-value-burgundy",
};
const SERVICE_RECORD_SKELETON_CLASS = "service-record-skeleton-loader";

export function ClientServiceRecords({
    "data-component": dataComponent,
    ...props
}: ClientServiceRecordsProps) {
    return (
        <ServiceRecordErrorBoundary>
            <ClientServiceRecordsDataComponentContext.Provider value={dataComponent}>
                <ClientServiceRecordsContent {...props} />
            </ClientServiceRecordsDataComponentContext.Provider>
        </ServiceRecordErrorBoundary>
    );
}

// Mirrors service-record-period-mismatch.service.ts: a finalized case keeps or fits its
// out-of-period sessions too, and only the seconds of document generation wait.
const PERIOD_MISMATCH_ACTIONS_LOCKED_STATUSES = new Set<string>([
    "FINALIZING",
]);

function ClientServiceRecordsContent({
    client,
    activeTab,
    overview: householdOverview,
    isLoading: isHouseholdLoading,
    isError: isHouseholdError,
    isRefreshing = false,
    onRefresh: refreshHousehold,
    onPeriodFitted,
    onResetServiceRecordLink,
}: Omit<ClientServiceRecordsProps, "data-component">) {
    const dataComponent = useClientServiceRecordsDataComponent();
    const alertDataComponent = useClientServiceRecordsDataComponent("sessions-card", "out-of-period-alert");
    const [selection, setSelection] = useState<{ clientId: number; caseId: string }>();
    const selectedCaseId = selection?.clientId === client.id ? selection.caseId : undefined;
    const selectedQuery = useClientServiceRecords(client.id, {
        caseId: selectedCaseId, enabled: Boolean(selectedCaseId) && activeTab === "serviceRecords",
    });
    const overview = selectedCaseId ? selectedQuery.data : householdOverview;
    const scheduleProjection = overview?.scheduleProjection;
    const isLoading = selectedCaseId ? selectedQuery.isLoading : isHouseholdLoading;
    const isError = selectedCaseId ? selectedQuery.isError : isHouseholdError;
    const onRefresh = selectedCaseId ? () => void selectedQuery.refetch() : refreshHousehold;
    const cases = overview?.cases ?? householdOverview?.cases ?? [];
    const picker = cases.length > 1 || (!overview?.record && cases.length > 0) ? (
        <ul data-component={`${dataComponent}_case-picker`} data-slot="case-picker" className="flex flex-wrap gap-2">
            {cases.map((item) => {
                const rankLabel = serviceRecordCaseLabel(item.babyId ? item : { ...item, babyCount: null });
                const names = item.assignees.map(({ name }) => name).join(", ");
                return <li key={item.caseId} data-component={`${dataComponent}_case-picker_option`} data-slot="option" className="min-w-0 max-w-full">
                    <Button data-component={`${dataComponent}_case-picker_option_button`} data-slot="case-select"
                        className="h-auto min-h-10 max-w-full whitespace-normal py-1 [overflow-wrap:anywhere]"
                        type="button" variant="outline" aria-pressed={selectedCaseId === item.caseId}
                        onClick={() => setSelection({ clientId: client.id, caseId: item.caseId })}>
                        {rankLabel}{names ? ` · ${names}` : ""} · {item.submittedSessions}/{item.totalSessions}회차{item.retired ? " · 보관" : ""}
                    </Button>
                </li>;
            })}
        </ul>
    ) : null;
    const record = overview?.record ?? null;
    const selectedCase = cases.find((item) => item.caseId === record?.id);
    const babyLabel = !selectedCaseId || record?.id === selectedCaseId
        ? activeServiceRecordBabyLabel(selectedCase, record?.header?.babyName ?? null) : null;
    const retired = Boolean(selectedCase?.retired);
    const credentialTarget = overview && serviceRecordResetTarget(overview, selectedCaseId);
    const groupTarget = credentialTarget && "members" in credentialTarget.request ? credentialTarget.request : undefined;
    const matchesCredential = (assignment: ServiceRecordAssignment) => {
        if (retired || assignment.replaced) return false;
        if (overview?.legacyLinkAssignment === undefined && !selectedCase?.babyId) return true;
        return Boolean(credentialTarget?.scheduleId === assignment.scheduleId
            && (!groupTarget || groupTarget.employeeId === assignment.employee.id));
    };
    const isSelectionFetching = selectedCaseId ? selectedQuery.isFetching : isRefreshing;
    const assignments = useMemo(
        () => sortAssignmentsNewestFirst(overview?.assignments ?? []),
        [overview?.assignments],
    );
    const keepMutation = useKeepPeriodMismatch();
    const fitMutation = useFitPeriodMismatch();
    const authUserQuery = useGetAuthUser();
    const canEditServiceRecord = canManageBranchFromAuthQuery(authUserQuery);
    const mismatches = outOfPeriodSessions(record, assignments);
    const unkept = mismatches.filter((session) => session.periodMismatchKeptAt == null);
    const mismatchDates = new Map(mismatches.map((session) => [session.sessionIndex, session.serviceDate.slice(0, 10)]));
    const periodStart = record?.startDate;
    const periodEnd = record?.endDate;
    const mutationInFlight = useRef(false);
    const [isMutating, setIsMutating] = useState(false);
    const isPeriodPending = isMutating || keepMutation.isPending || fitMutation.isPending;
    const handlePeriodMismatch = async (action: "keep" | "fit") => {
        if (retired || !canEditServiceRecord || !record?.startDate || !record.endDate || !unkept.length || mutationInFlight.current || isPeriodPending) return;
        mutationInFlight.current = true;
        setIsMutating(true);
        const before = { startDate: record.startDate, endDate: record.endDate };
        try {
            if (action === "keep") {
                await keepMutation.mutateAsync({ clientId: client.id, ...(selectedCaseId ? { caseId: selectedCaseId } : {}), sessionIndexes: unkept.map((session) => session.sessionIndex) });
            } else {
                const result = await fitMutation.mutateAsync({ clientId: client.id, ...(selectedCaseId ? { caseId: selectedCaseId } : {}) });
                const description = periodFitToast(before, result);
                if (description) toast({ variant: "success", description });
                await onPeriodFitted?.();
            }
        } catch (error) {
            toast({ variant: "destructive", description: getErrorDescription(error, "서비스 기간을 처리하지 못했어요") });
        } finally {
            mutationInFlight.current = false;
            setIsMutating(false);
        }
    };
    const [selectedEntry, setSelectedEntry] = useState<{
        key: string;
        assignmentScheduleId: number;
        sessionIndex: number;
    } | null>(null);

    const detailKey = `${activeTab}:${client.id}:${selectedCaseId ?? ""}`;
    const selectedAssignment = selectedEntry?.key === detailKey
        ? assignments.find((assignment) => assignment.scheduleId === selectedEntry.assignmentScheduleId) ?? null
        : null;
    const closeSessionDetail = () => setSelectedEntry(null);
    useBackClosesLayer(activeTab === "serviceRecords" && Boolean(selectedAssignment) && !isLoading, closeSessionDetail);

    if (isLoading) {
        return <>{picker}<ServiceRecordsSkeleton /></>;
    }

    // A failed load is not an empty result: with nothing cached, show the error with a retry.
    // With cached data, the data stays visible and a notice above it says the refresh failed.
    if (isError && !overview) {
        return (
            <QueryErrorState
                dataComponent={`${dataComponent}_error`}
                title="제공기록지 정보를 불러오지 못했습니다"
                onRetry={() => onRefresh?.()}
                isRetrying={isRefreshing}
            />
        );
    }

    const staleNotice = isError ? (
        <QueryErrorState
            dataComponent={`${dataComponent}_stale-error`}
            size="inline"
            title="최신 정보를 불러오지 못했습니다"
            onRetry={() => onRefresh?.()}
            isRetrying={isRefreshing}
        />
    ) : null;

    if (assignments.length === 0 && !record) {
        if (picker) return <>{staleNotice}{picker}</>;
        return (
            <>
                {staleNotice}
                <div
                    data-component={`${dataComponent}_empty`}
                    data-slot="client-service-records"
                    className="detail-empty-state"
                >
                    제공기록지 배정 정보가 없습니다.
                </div>
            </>
        );
    }

    if (selectedAssignment && selectedEntry) {
        return (
            <div
                data-component={dataComponent}
                data-slot="client-service-records"
                data-source-component="ClientServiceRecords"
            >
                {staleNotice}
                <ServiceSessionSlots assignment={selectedAssignment} client={client} projection={scheduleProjection}>
                    {(slots) => {
                        const slot = slots[selectedEntry.sessionIndex - 1];
                        return (
                            <ServiceRecordSessionDetail
                                record={slot?.record ?? null}
                                babyLabel={babyLabel}
                                expectedDate={slot?.expectedDate ?? null}
                                sessionIndex={selectedEntry.sessionIndex}
                                onBack={closeSessionDetail}
                            />
                        );
                    }}
                </ServiceSessionSlots>
            </div>
        );
    }

    return (
        <div
            data-component={dataComponent}
            data-slot="client-service-records"
            data-source-component="ClientServiceRecords"
            className="detail-column"
        >
            {staleNotice}
            {picker}
            {record ? <RecordStatusCard record={record} babyLabel={babyLabel} /> : null}
            {record ? <ServiceHeaderCard header={record.header} babyLabel={babyLabel} delay={60} /> : null}
            {assignments.map((assignment, assignmentIndex) => (
                <div
                    key={assignment.scheduleId}
                    className="detail-column"
                    data-component={`${dataComponent}_assignment-${assignmentIndex + 1}`}
                    data-slot="client-service-records-assignment"
                >
                    <LinkCard
                        data-component={`${dataComponent}_assignment-${assignmentIndex + 1}_link-card`}
                        assignment={assignment}
                        clientId={client.id}
                        caseId={selectedCaseId}
                        formCaseId={record?.id}
                        babyLabel={babyLabel}
                        readOnly={!matchesCredential(assignment) || (Boolean(groupTarget) && (isSelectionFetching || isError))}
                        target={matchesCredential(assignment) ? groupTarget : undefined}
                        cases={cases}
                        onResetLink={selectedCase?.babyId && groupTarget && onResetServiceRecordLink && matchesCredential(assignment)
                            ? () => onResetServiceRecordLink({
                                caseId: selectedCase.caseId,
                                scheduleId: assignment.scheduleId,
                                employeeId: groupTarget.employeeId,
                                assignmentVersion: groupTarget.members[0].assignmentVersion,
                                refresh: onRefresh,
                            }) : undefined}
                        delay={assignmentIndex * 180}
                        showStatus={!record}
                    />
                    {!record ? <ServiceHeaderCard header={assignment.header} delay={assignmentIndex * 180 + 60} /> : null}
                    <ServiceSessionSlots assignment={assignment} client={client} projection={scheduleProjection}>
                        {(slots) => (
                            <ServiceSessionsCard
                                assignment={assignment}
                                slots={slots}
                                delay={assignmentIndex * 180 + 120}
                                mismatchDates={mismatchDates}
                                periodMismatchAlert={assignmentIndex === 0 && record && !retired && !PERIOD_MISMATCH_ACTIONS_LOCKED_STATUSES.has(record.status) && periodStart && periodEnd && unkept.length > 0 ? (
                                    <Alert
                                        variant="warning"
                                        className="mt-1 mb-2.5"
                                        data-component={alertDataComponent}
                                        dataComponents={{ icon: `${alertDataComponent}_icon`, content: `${alertDataComponent}_content` }}
                                    >
                                        <AlertTitle className="leading-[1.35]" data-component={`${alertDataComponent}_content_title`}>{PERIOD_MISMATCH_WARNING_TITLE}</AlertTitle>
                                        <AlertDescription data-component={`${alertDataComponent}_content_description`}>
                                            {[...unkept.map((session) =>
                                                `${session.sessionIndex}회차 서비스 제공일(${displayPeriodDate(session.serviceDate)})이 고객의 서비스 기간(${displayPeriodDate(periodStart)} ~ ${displayPeriodDate(periodEnd)})보다 ${session.serviceDate.slice(0, 10) < periodStart.slice(0, 10) ? "앞이에요." : "뒤예요."}`,
                                            ), periodMismatchQuestion(unkept, periodStart, periodEnd, record.plannedEndDate)].join(" ")}
                                        </AlertDescription>
                                        {canEditServiceRecord ? (
                                            <div className="flex gap-2 mt-2.5" data-component={`${alertDataComponent}_content_actions`}>
                                                <button
                                                    type="button"
                                                    data-component={`${alertDataComponent}_content_actions_keep`}
                                                    data-slot="period-mismatch-keep"
                                                    className="btn btn-secondary flex-1"
                                                    disabled={isPeriodPending}
                                                    onClick={() => void handlePeriodMismatch("keep")}
                                                >
                                                    유지
                                                </button>
                                                <button
                                                    type="button"
                                                    data-component={`${alertDataComponent}_content_actions_fit`}
                                                    data-slot="period-mismatch-fit"
                                                    className="btn btn-primary flex-1"
                                                    disabled={isPeriodPending}
                                                    onClick={() => void handlePeriodMismatch("fit")}
                                                >
                                                    변경
                                                </button>
                                            </div>
                                        ) : null}
                                    </Alert>
                                ) : null}
                                isRefreshing={isRefreshing}
                                onRefresh={onRefresh}
                                onSelectSession={(sessionIndex, trigger) => {
                                    const selectSession = () => setSelectedEntry({
                                        key: detailKey,
                                        assignmentScheduleId: assignment.scheduleId,
                                        sessionIndex,
                                    });
                                    const scrollContainer = trigger.closest(".detail-body");

                                    if (scrollContainer instanceof HTMLElement && scrollContainer.scrollTop > 0) {
                                        scrollContainer.scrollTop = 0;
                                        window.requestAnimationFrame(selectSession);
                                        return;
                                    }

                                    selectSession();
                                }}
                            />
                        )}
                    </ServiceSessionSlots>
                </div>
            ))}
            {record?.signatureDocs.map((signatureDoc) => (
                <SignatureDocumentCard
                    key={signatureDoc.documentId}
                    signatureDoc={signatureDoc}
                />
            ))}
        </div>
    );
}

function RecordStatusCard({ record, babyLabel }: { record: ServiceRecordCase; babyLabel: string | null }) {
    const dataComponent = useClientServiceRecordsDataComponent("status-card");
    const statusLabel = getRecordStatusLabel(record.status);
    const submitted = record.sessions.filter((session) => session.locked).length;

    return (
        <div data-component={dataComponent}>
            <InfoCard data-component={`${dataComponent}_info-card`} title={babyLabel ? `${babyLabel} 제공기록지 진행 상태` : "제공기록지 진행 상태"}>
                <InfoRow label="상태" value={statusLabel} />
                <InfoRow
                    label="서비스 기간"
                    value={`${formatDateKo(record.startDate)} - ${formatDateKo(record.endDate)}`}
                />
                <InfoRow label="작성 현황" value={`${submitted}/${record.totalSessions}회`} />
                <InfoRow label="기록 완료" value={formatDateTimeKo(record.completedAt)} />
                <InfoRow label="전자문서 생성" value={formatDateTimeKo(record.finalizedAt)} />
            </InfoCard>
        </div>
    );
}

function getRecordStatusLabel(status: string): string {
    return getServiceRecordStatusMeta(status).label;
}

function LinkCard({
    "data-component": dataComponent,
    assignment,
    clientId,
    caseId,
    formCaseId,
    babyLabel,
    readOnly,
    target,
    cases,
    onResetLink,
    delay,
    showStatus,
}: {
    "data-component": string;
    assignment: ServiceRecordAssignment;
    clientId: number;
    caseId?: string;
    formCaseId?: string;
    babyLabel: string | null;
    readOnly?: boolean;
    target?: Extract<ResetServiceRecordLinkRequest, { members: unknown }>;
    cases: AdminServiceRecordCaseSummary[];
    onResetLink?: () => void;
    delay: number;
    showStatus: boolean;
}) {
    const sendLinkMutation = useSendServiceRecordLink();
    const authUserQuery = useGetAuthUser();
    const canEditServiceRecord = canManageBranchFromAuthQuery(authUserQuery);
    const [resendModalOpen, setResendModalOpen] = useState(false);
    const [formViewerOpen, setFormViewerOpen] = useState(false);
    const [isSending, setIsSending] = useState(false);
    const sendInFlight = useRef(false);
    const [selection, setSelection] = useState<{ key: string; caseIds: string[] }>();
    const [bundlePreview, setBundlePreview] = useState<{
        scope: string;
        data: Extract<Awaited<ReturnType<typeof prepareServiceRecordGroupLink>>, { version: 2 }>;
    }>();
    const defaultCaseId = target?.members[0]?.caseId;
    const selectionKey = `${clientId}:${assignment.scheduleId}:${target?.employeeId}:${defaultCaseId}`;
    const eligibleCases = target ? cases.flatMap((record) => {
        const credential = caseServiceRecordLinkAssignment(record);
        if (credential?.scheduleId !== assignment.scheduleId || credential.employeeId !== target.employeeId
            || !record.babyId || record.rank === null) return [];
        return [{ caseId: record.caseId, assignmentVersion: credential.assignmentVersion,
            babyId: record.babyId, rank: record.rank, label: serviceRecordBabyLabel(record) ?? serviceRecordCaseLabel(record) }];
    }).sort((a, b) => a.rank - b.rank) : [];
    // Every baby of this caregiver is selected by default so the send carries one combined link.
    const selectedCaseIds = eligibleCases.length > 1
        ? selection?.key === selectionKey ? selection.caseIds : eligibleCases.map(({ caseId }) => caseId)
        : [defaultCaseId];
    const selectedBabies = eligibleCases.filter(({ caseId }) => selectedCaseIds.includes(caseId));
    const sendTarget = target && eligibleCases.length > 1
        ? { employeeId: target.employeeId, members: selectedBabies.map(({ caseId, assignmentVersion }) => ({ caseId, assignmentVersion })) }
        : target;
    const scope = JSON.stringify([selectionKey, sendTarget, selectedBabies]);
    const confirmedPreview = bundlePreview?.scope === scope ? bundlePreview.data : undefined;
    const statusMeta = LINK_STATUS_META[assignment.link.status];
    const isResend = assignment.link.status === "sent" || assignment.link.status === "failed";
    const showSentMetadata = assignment.link.status === "sent"
        || assignment.link.status === "failed"
        || assignment.link.status === "canceled";
    const expiresAt = assignment.link.token?.expiresAt ?? endDateExpiry(assignment.endDate);
    // 토큰이 발급된 적 없는 배정(발송 전)은 예상 만료일만 보여주고 만료됨 배지는 달지 않는다.
    const isExpired = assignment.link.token
        ? assignment.link.token.state === "expired" || isPastDate(expiresAt)
        : false;
    // A link past its date that stays valid until the record is complete (missing value = false).
    const validUntilRecordComplete = assignment.link.token?.validUntilRecordComplete === true;
    const isPending = isSending || sendLinkMutation.isPending;
    const isFormViewerOpen = Boolean(formCaseId) && formViewerOpen;
    const isLinkApprovalOpen = resendModalOpen || Boolean(bundlePreview);
    const closeFormViewer = () => setFormViewerOpen(false);
    const handleLinkApprovalOpenChange = (open: boolean) => {
        if (isPending) return;
        setResendModalOpen(open);
        if (!open) setBundlePreview(undefined);
    };

    useBackClosesLayer(isFormViewerOpen, closeFormViewer);
    useBackClosesLayer(isLinkApprovalOpen, () => handleLinkApprovalOpenChange(false), { closeDisabled: isPending });
    // A link in "sending" is already being delivered by the scheduler, so a manual
    // send is blocked to avoid a second SMS. "scheduled" stays sendable on purpose:
    // it is the manual "send now" path.
    const isLinkSending = assignment.link.status === "sending";
    const actionBlocked = Boolean(readOnly || isLinkSending || sendTarget?.members.length === 0);
    const latestSendState = useRef({ scope, actionBlocked });
    latestSendState.current = { scope, actionBlocked };
    const mounted = useRef(false);
    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);

    const sendLink = async (): Promise<boolean> => {
        const canSend = () => mounted.current && !latestSendState.current.actionBlocked && latestSendState.current.scope === scope;
        if (sendInFlight.current || !canSend() || (bundlePreview && !confirmedPreview)) return false;
        sendInFlight.current = true;
        setIsSending(true);
        try {
            const preview = confirmedPreview ?? (sendTarget && sendTarget.members.length > 1
                ? await prepareServiceRecordGroupLink(assignment.scheduleId, sendTarget) : undefined);
            if (!canSend()) return false;
            if (preview?.version === 2 && !confirmedPreview) {
                if (!preview.members.every(({ caseId, activeRank, babyId }) => selectedBabies.some((baby) =>
                    baby.caseId === caseId && baby.rank === activeRank && baby.babyId === babyId))) {
                    toast({ variant: "destructive", description: "제공기록지 배정이 변경되었어요." });
                    return false;
                }
                setBundlePreview({ scope, data: preview });
                return false;
            }
            const result = await sendLinkMutation.mutateAsync({
                scheduleId: assignment.scheduleId, ...(sendTarget ? { target: sendTarget } : caseId ? { caseId } : {}),
                ...(preview && { preview }),
                clientId,
            });
            // The outcome is decided by the job status alone: `ok` is false for
            // every non-sent job, including one the scheduler is already
            // delivering, and treating that as a failure makes staff resend
            // (the caregiver then gets two SMS).
            switch (result.status) {
                case "sent":
                    toast({ variant: "success", description: "제공기록지 링크를 보냈어요" });
                    break;
                case "processing":
                case "dispatching":
                    toast({ description: "발송 처리 중이에요" });
                    break;
                case "pending":
                    toast({ description: "잠시 후 다시 발송돼요" });
                    break;
                default:
                    toast({ variant: "destructive", description: "제공기록지 링크 발송에 실패했어요" });
                    break;
            }
        } catch (error) {
            toast({
                description: getErrorDescription(error),
                variant: "destructive",
            });
            if (confirmedPreview && isAmbiguousServiceRecordLinkRequest(error)) return false;
        } finally {
            sendInFlight.current = false;
            setIsSending(false);
        }
        setBundlePreview(undefined);
        return true;
    };

    const handleSendClick = () => {
        if (actionBlocked) return;
        setBundlePreview(undefined);
        if (isResend) {
            setResendModalOpen(true);
            return;
        }

        void sendLink();
    };

    const handleConfirmResend = async () => {
        const attempted = await sendLink();
        if (attempted) setResendModalOpen(false);
    };

    const actionLabel = selectedBabies.length > 1 ? selectedBabies.map(({ label }) => label).join(", ")
        : selectedBabies[0]?.caseId !== defaultCaseId ? selectedBabies[0]?.label : babyLabel;
    const resendQuestion = actionLabel && !readOnly
        ? `${actionLabel} 제공기록지 메시지를 재전송하시겠습니까?`
        : "제공기록지 메시지를 재전송하시겠습니까?";
    const previewDataComponent = `${dataComponent}_resend-approval_body`;

    return (
        <InfoCard data-component={dataComponent} title={babyLabel && !readOnly ? `${babyLabel} 제공기록지 작성 링크` : "제공기록지 작성 링크"} delay={delay}>
            {showStatus ? (
                <InfoRow
                    label="상태"
                    value={<span className={LINK_STATUS_TEXT_CLASS[statusMeta.tone]}>{statusMeta.label}</span>}
                />
            ) : null}
            <InfoRow
                label="제공인력"
                value={`${assignment.employee.name} · ${formatKoreanPhoneNumber(assignment.employee.phone) || "-"}`}
            />
            {showSentMetadata ? (
                <InfoRow
                    label="최근 발송"
                    value={assignment.link.status === "sent" ? formatDateTimeKo(assignment.link.lastSentAt) : "-"}
                    tone={assignment.link.status === "sent" ? undefined : "muted"}
                />
            ) : null}
            <InfoRow
                label="발송 이력"
                value={assignment.link.sentCount > 0 ? `${assignment.link.sentCount}회` : "-"}
                tone={assignment.link.sentCount > 0 ? undefined : "muted"}
            />
            {showSentMetadata || assignment.link.token ? (
                <InfoRow
                    label="링크 인증"
                    value={
                        assignment.link.token?.verifiedAt ? (
                            <span className="info-row-value-primary">전화번호 인증 완료</span>
                        ) : (
                            <span className="info-row-value">미인증</span>
                        )
                    }
                />
            ) : null}
            {validUntilRecordComplete ? (
                <InfoRow label="링크 유효" value="기록지가 완성될 때까지 유효" />
            ) : (
                <InfoRow
                    label="링크 만료"
                    value={
                        <span className="status-value-with-time" data-slot="status-value-with-time"
                            data-component={`${dataComponent}_expiry`}>
                            <span>{formatDateTimeKo(expiresAt)}</span>
                            {isExpired ? <span className="badge-mini burgundy">만료됨</span> : null}
                        </span>
                    }
                />
            )}
            {eligibleCases.length > 1 ? (
                <fieldset data-component={`${dataComponent}_send-targets`} data-slot="send-targets" className="space-y-2">
                    <legend>발송 대상</legend>
                    <div className="flex flex-wrap gap-2">
                        {eligibleCases.map(({ caseId, label, rank }) => (
                            <Button key={caseId} type="button" size="sm" variant={selectedCaseIds.includes(caseId) ? "v3-soft" : "outline"}
                                className="h-auto min-h-9 max-w-full whitespace-normal py-1 [overflow-wrap:anywhere]"
                                data-component={`${dataComponent}_send-targets_baby-${rank}`}
                                aria-pressed={selectedCaseIds.includes(caseId)} disabled={readOnly || isPending}
                                onClick={() => setSelection({ key: selectionKey, caseIds: selectedCaseIds.includes(caseId)
                                    ? selectedBabies.filter((baby) => baby.caseId !== caseId).map((baby) => baby.caseId)
                                    : [...selectedBabies.map((baby) => baby.caseId), caseId] })}>
                                {label}
                            </Button>
                        ))}
                    </div>
                </fieldset>
            ) : null}
            <div className="detail-actions card-actions flex-col">
                <button
                    type="button"
                    className={cn("btn", isPending && "relative", isResend ? "btn-secondary" : "btn-primary")}
                    data-component={isResend
                        ? `${dataComponent}_actions_resend`
                        : `${dataComponent}_actions_send`}
                    disabled={actionBlocked || isPending}
                    aria-busy={isPending || undefined}
                    data-loading={isPending ? "" : undefined}
                    onClick={handleSendClick}
                >
                    <ButtonLoadingContent loading={isPending} loadingLabel="발송 중">제공기록지 링크 발송</ButtonLoadingContent>
                </button>
                {onResetLink && canEditServiceRecord ? (
                    <Button type="button" variant="outline" disabled={readOnly}
                        data-component={`${dataComponent}_actions_reset`} onClick={onResetLink}>
                        제공기록지 링크 재설정
                    </Button>
                ) : null}
                {isLinkSending ? (
                    <p className="info-row-value-muted" role="status">
                        발송 처리 중이에요. 끝난 뒤에 다시 보낼 수 있어요.
                    </p>
                ) : null}
                {canEditServiceRecord ? (
                    <Button
                        asChild
                        variant="v3-outline"
                        size="md"
                        className="w-full"
                        data-component={`${dataComponent}_actions_edit-service-record`}
                    >
                        <a
                            href={`${getServiceRecordAdminHref(clientId)}${caseId ? `?caseId=${encodeURIComponent(caseId)}` : ""}`}
                            target="_blank"
                            rel="noopener noreferrer"
                        >
                            제공기록지 수정
                        </a>
                    </Button>
                ) : null}
                {canEditServiceRecord && formCaseId ? (
                    <Button
                        type="button"
                        variant="v3-outline"
                        size="md"
                        className="w-full"
                        data-component={`${dataComponent}_actions_view-form`}
                        onClick={(event) => {
                            event.currentTarget.focus();
                            setFormViewerOpen(true);
                        }}
                    >
                        문서로 보기
                    </Button>
                ) : null}
            </div>
            {formCaseId ? (
                <ServiceRecordFormViewer
                    data-component={`${dataComponent}_form-viewer`}
                    open={isFormViewerOpen}
                    onClose={closeFormViewer}
                    clientId={clientId}
                    caseId={formCaseId}
                    babyLabel={babyLabel}
                />
            ) : null}
            <ApprovalTwoButtonModal
                open={isLinkApprovalOpen}
                onOpenChange={handleLinkApprovalOpenChange}
                data-component={`${dataComponent}_resend-approval`}
                title={resendModalOpen ? resendQuestion : "제공기록지 메시지를 발송하시겠습니까?"}
                description={isLinkSending
                    ? "발송 처리 중이에요. 끝난 뒤에 다시 보낼 수 있어요."
                    : bundlePreview && !confirmedPreview ? "제공기록지 배정이 변경되었어요. 대상을 다시 선택해 주세요."
                    : confirmedPreview ? `${actionLabel} · 제공기록지 링크 1개`
                    : `${selectedBabies.length > 1 ? "제공기록지를 함께 작성하는 통합 링크를" : "제공기록지 작성 링크가 포함된 메시지를"} 다시 전송합니다. ${resendQuestion}`}
                isDescriptionVisuallyHidden={false}
                size={confirmedPreview ? "detail" : "compact"}
                approvalLabel={resendModalOpen ? "메시지 재전송" : "메시지 발송"}
                pendingLabel={resendModalOpen ? "메시지 재전송 중" : "메시지 발송 중"}
                approvalDisabled={actionBlocked || Boolean(bundlePreview && !confirmedPreview)}
                isPending={isPending}
                onApprove={handleConfirmResend}
            >
                {confirmedPreview && !actionBlocked ? (
                    <div className="space-y-2">
                        <Textarea data-component={`${previewDataComponent}_message-preview`}
                            aria-label="메시지 미리보기" value={confirmedPreview.previewContent} readOnly rows={5} />
                        <Button data-component={`${previewDataComponent}_copy-link`} type="button" variant="outline"
                            onClick={async () => {
                                if (latestSendState.current.actionBlocked || latestSendState.current.scope !== scope) return;
                                try {
                                    await navigator.clipboard.writeText(confirmedPreview.serviceRecordUrl);
                                    toast({ variant: "success", description: "제공기록지 링크를 복사했어요" });
                                } catch {
                                    toast({ variant: "destructive", description: "링크를 복사하지 못했어요" });
                                }
                            }}>
                            링크 복사
                        </Button>
                    </div>
                ) : null}
            </ApprovalTwoButtonModal>
        </InfoCard>
    );
}

function SignatureDocumentCard({ signatureDoc }: { signatureDoc: SignatureDocStatus }) {
    const dataComponent = useClientServiceRecordsDataComponent("signature-card");
    const title = signatureDoc.snapshotChunkIndex
        ? `제공기록지 전자문서 ${signatureDoc.snapshotChunkIndex}`
        : "제공기록지 전자문서";
    const signatureStatus = getSignatureStatusMeta(signatureDoc);

    return (
        <div data-component={dataComponent}>
            <InfoCard data-component={`${dataComponent}_info-card`} title={title}>
                <InfoRow
                    label="상태"
                    value={<span className={SIGNATURE_STATUS_TEXT_CLASS[signatureStatus.variant]}>{signatureStatus.label}</span>}
                />
                <InfoRow label="문서 발송" value={formatDateTimeKo(signatureDoc.createdDate)} />
                <InfoRow label="상태 갱신" value={formatDateTimeKo(signatureDoc.updatedDate)} />
                <InfoRow label="단계" value={signatureDoc.stepName || "-"} />
                <InfoRow label="문서 ID" value={signatureDoc.documentId} />
            </InfoCard>
        </div>
    );
}

function ServiceHeaderCard({
    header,
    babyLabel,
    delay,
}: {
    header: ServiceRecordHeader | null;
    babyLabel?: string | null;
    delay: number;
}) {
    const dataComponent = useClientServiceRecordsDataComponent("header-card");

    return (
        <InfoCard data-component={dataComponent} title="서비스 기본정보" delay={delay}>
            {header ? (
                <>
                    <InfoRow label="산모 성명" value={header.momName ?? "-"} />
                    <InfoRow
                        label="산모 생년월일"
                        value={header.momBirth ? formatBirthdayYYMMDD(header.momBirth) : "-"}
                    />
                    <InfoRow data-component={`${dataComponent}_baby-name`} label={`${babyLabel ?? "신생아"} 성명`} value={header.babyName ?? "-"} />
                    <InfoRow
                        data-component={`${dataComponent}_baby-birth`}
                        label={`${babyLabel ?? "신생아"} 출생일자`}
                        value={header.babyBirth ? formatBirthdayYYMMDD(header.babyBirth) : "-"}
                    />
                    <InfoRow label="분만형태" value={header.deliveryType ?? "-"} />
                    <InfoRow data-component={`${dataComponent}_baby-weight`} label={`${babyLabel ?? "신생아"} 몸무게`} value={formatBabyWeight(header.babyWeight)} />
                </>
            ) : (
                <div
                    className="detail-empty-state"
                    data-component={`${dataComponent}_empty`}
                >
                    아직 작성된 기본정보가 없습니다.<br />제공인력이 링크 접속 후 입력하면 표시됩니다.
                </div>
            )}
        </InfoCard>
    );
}

function ServiceSessionsCard({
    assignment,
    slots,
    delay,
    mismatchDates,
    periodMismatchAlert,
    isRefreshing,
    onRefresh,
    onSelectSession,
}: {
    assignment: ServiceRecordAssignment;
    slots: SessionSlot[];
    delay: number;
    mismatchDates: Map<number, string>;
    periodMismatchAlert: ReactNode;
    isRefreshing: boolean;
    onRefresh?: () => void;
    onSelectSession: (sessionIndex: number, trigger: HTMLElement) => void;
}) {
    const dataComponent = useClientServiceRecordsDataComponent("sessions-card");
    const lockedCount = assignment.sessions.filter((session) => session.locked).length;
    const draftCount = assignment.sessions.filter((session) => !session.locked).length;

    return (
        <div
            className="info-card pop-up"
            data-component={dataComponent}
            style={{ animationDelay: `${delay}ms` }}
        >
            <div
                className="service-record-card-title-row"
                data-component={`${dataComponent}_header`}
            >
                <div className="info-card-title">회차별 제공기록</div>
                <div
                    className="service-record-progress-row"
                    data-component={`${dataComponent}_header_progress`}
                >
                    {onRefresh ? (
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="shrink-0 rounded-full text-v3-text-muted [&_svg]:size-3.5"
                            data-slot="service-record-refresh-button"
                            loading={isRefreshing}
                            loadingLabel="제공기록 새로고침 중"
                            data-component={`${dataComponent}_header_refresh`}
                            aria-label={isRefreshing ? "제공기록 새로고침 중" : "제공기록 새로고침"}
                            aria-busy={isRefreshing}
                            disabled={isRefreshing}
                            onClick={onRefresh}
                        >
                            <RefreshCw size={14} aria-hidden="true" />
                        </Button>
                    ) : null}
                    <span className="info-row-value">
                        {`${lockedCount}/${slots.length} 제출완료${draftCount > 0 ? ` · 임시저장 ${draftCount}` : ""}`}
                    </span>
                </div>
            </div>
            {periodMismatchAlert}
            {slots.map((slot) => (
                <SessionRow
                    key={slot.sessionIndex}
                    slot={slot}
                    isOutOfPeriod={Boolean(slot.record?.locked && mismatchDates.get(slot.sessionIndex) === slot.record.serviceDate.slice(0, 10))}
                    onSelect={(trigger) => onSelectSession(slot.sessionIndex, trigger)}
                />
            ))}
        </div>
    );
}

function SessionRow({
    slot,
    isOutOfPeriod,
    onSelect,
}: {
    slot: SessionSlot;
    isOutOfPeriod: boolean;
    onSelect: (trigger: HTMLElement) => void;
}) {
    const dataComponent = useClientServiceRecordsDataComponent("sessions-card", "row");
    const record = slot.record;
    const tone: SessionTone = record ? (record.locked ? "green" : "orange") : "muted";
    const badge = record ? (record.locked ? "제출완료" : "임시저장") : "미작성";
    const titleDate = record ? formatShortDateKo(record.serviceDate) : null;
    const meta = record
        ? record.locked
            ? `제출 ${formatDateTimeKo(record.submittedAt ?? record.updatedAt)}`
            : `마지막 저장 ${formatDateTimeKo(record.updatedAt)} · 작성 중`
        : formatUnwrittenSessionDate(slot.expectedDate);
    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onSelect(event.currentTarget);
        }
    };

    return (
        <div
            className="doc-row doc-row-tappable"
            role="button"
            tabIndex={0}
            data-component={dataComponent}
            onClick={(event) => onSelect(event.currentTarget)}
            onKeyDown={handleKeyDown}
        >
            <div className={`doc-icon doc-icon-${tone}`}>{slot.sessionIndex}</div>
            <div className="doc-info">
                <div className="doc-title">
                    {record && titleDate ? `${slot.sessionIndex}회차 · ${titleDate}` : `${slot.sessionIndex}회차`}
                    {isOutOfPeriod ? <StatusBadge variant="warning" className="ml-1 px-2 py-0.5 text-[11px] font-bold" data-component={`${dataComponent}_period-badge`}>기간 밖</StatusBadge> : null}
                </div>
                <div className="doc-meta">{meta}</div>
            </div>
            <span className={cn("badge-mini", tone === "muted" ? "gray" : tone)}>{badge}</span>
        </div>
    );
}

function ServiceRecordSessionDetail({
    record,
    babyLabel,
    expectedDate,
    sessionIndex,
    onBack,
}: {
    record: ServiceRecordSession | null;
    babyLabel: string | null;
    expectedDate: string | null;
    sessionIndex: number;
    onBack: () => void;
}) {
    const dataComponent = useClientServiceRecordsDataComponent("sessions-card", "row", "detail");
    const answers = getAnswerObject(record?.answers ?? {});
    const unknownEntries = Object.entries(answers)
        .filter(([key, value]) => !SERVICE_RECORD_LAYOUT_ANSWER_KEYS.has(key) && hasDisplayValue(value));
    const statusTone: SessionTone = record ? (record.locked ? "green" : "orange") : "muted";

    return (
        <div className="message-detail pop-up" data-component={dataComponent}>
            <button
                type="button"
                className="message-detail-back"
                data-component={`${dataComponent}_back`}
                onClick={onBack}
            >
                <span aria-hidden="true">‹ </span>
                목록으로
            </button>

            <div className="message-detail-head">
                <div className={`doc-icon doc-icon-${statusTone}`}>{sessionIndex}</div>
                <div className="message-detail-head-text">
                    <div className="message-detail-title">{sessionIndex}회차 제공기록</div>
                    <div className="message-detail-subtitle">
                        {record
                            ? <>제공일 {formatDateKo(record.serviceDate)} · {record.locked
                                ? `제출 ${formatTimeKo(record.submittedAt ?? record.updatedAt)}`
                                : `마지막 저장 ${formatTimeKo(record.updatedAt)}`}</>
                            : formatUnwrittenSessionDate(expectedDate)}
                    </div>
                </div>
                <span className="message-detail-subtitle">
                    {record ? (record.locked ? "제출완료" : "임시저장") : "미작성"}
                </span>
            </div>

            {SERVICE_RECORD_FORM_LAYOUT.map((section) => (
                <InfoCard
                    data-component={`${dataComponent}_section-${section.id}`}
                    key={section.id}
                    title={section.id === "baby" && babyLabel ? `${babyLabel} 기록` : section.title}
                >
                    {section.fields.map((field) => (
                        <SessionFieldRow
                            key={field.key}
                            field={field}
                            answers={answers}
                            record={record}
                        />
                    ))}
                </InfoCard>
            ))}

            {unknownEntries.length > 0 ? (
                <InfoCard data-component={`${dataComponent}_other-fields`} title="기타 항목">
                    {unknownEntries.map(([key, value]) => (
                        <InfoRow key={key} label={key} value={formatUnknownValue(value)} />
                    ))}
                </InfoCard>
            ) : null}

            <div className="detail-empty-state service-record-snapshot-note">
                제출 시점의 양식 스냅샷 기준으로 표시됩니다. 양식에 없는 항목은 &quot;기타 항목&quot;으로 표시됩니다.
            </div>
        </div>
    );
}

function SessionFieldRow({
    field,
    answers,
    record,
}: {
    field: ServiceRecordFieldDescriptor;
    answers: Record<string, unknown>;
    record: ServiceRecordSession | null;
}) {
    const display = formatFieldValue(field, answers, record);

    if (field.kind === "text" && display.value) {
        return (
            <div className="info-row service-record-text-row">
                <span className="info-row-label">{field.label}</span>
                <span className={cn("message-detail-body", !display.value && "info-row-value-muted")}>
                    {display.value || "-"}
                </span>
            </div>
        );
    }

    return (
        <InfoRow
            label={field.label}
            value={display.value || "-"}
        />
    );
}

function formatFieldValue(
    field: ServiceRecordFieldDescriptor,
    answers: Record<string, unknown>,
    record: ServiceRecordSession | null,
): { value: ReactNode } {
    if (field.source === "session") {
        if (field.key === "etcService") return { value: record?.etcService ?? "" };
        if (field.key === "notes") return { value: record?.notes ?? "" };
        if (field.key === "paymentConfirmed") {
            if (!record) return { value: "" };
            return record.paymentConfirmed ? { value: "완료" } : { value: "미확인" };
        }
        if (field.key === "hasMomApproval") {
            if (!record) return { value: "" };
            return record.hasMomApproval ? { value: "서명함" } : { value: "서명 전" };
        }
    }

    if (field.kind === "multi") {
        const answerValue = answers[field.key];
        const values = Array.isArray(answerValue) ? answerValue.filter(hasDisplayValue).map(String) : [];
        const value = values.join(", ");
        return { value };
    }

    if (field.kind === "radio") {
        const value = hasDisplayValue(answers[field.key]) ? String(answers[field.key]) : "";
        const colorValue = field.key === "stool" && hasDisplayValue(answers.stool_color)
            ? String(answers.stool_color)
            : "";
        const displayValue = [value, colorValue].filter(Boolean).join(" · ");
        return { value: displayValue };
    }

    if (field.kind === "counts") {
        const parts = (field.subKeys ?? [])
            .map((subKey) => {
                const value = answers[subKey.key];
                if (!hasDisplayValue(value)) return null;
                const prefix = subKey.label === "횟수" || subKey.label === "체온" ? "" : `${subKey.label} `;
                return `${prefix}${String(value)}${subKey.unit}`;
            })
            .filter((part): part is string => Boolean(part));
        return { value: parts.join(" · ") };
    }

    return { value: "" };
}

function sortAssignmentsNewestFirst(assignments: ServiceRecordAssignment[]): ServiceRecordAssignment[] {
    return [...assignments].sort((a, b) => {
        const aTime = new Date(a.startDate).getTime();
        const bTime = new Date(b.startDate).getTime();
        const aSort = Number.isFinite(aTime) ? aTime : 0;
        const bSort = Number.isFinite(bTime) ? bTime : 0;
        return bSort - aSort || b.scheduleId - a.scheduleId;
    });
}

interface ServiceSessionSlotsProps {
    assignment: ServiceRecordAssignment;
    client: Client;
    projection?: ServiceRecordScheduleProjection;
    children: (slots: SessionSlot[]) => ReactNode;
}

function ServiceSessionSlots({ assignment, client, projection, children }: ServiceSessionSlotsProps) {
    if (projection === undefined) {
        return <FallbackServiceSessionSlots assignment={assignment} client={client}>{children}</FallbackServiceSessionSlots>;
    }

    const plannedSessions = projection.blockingReasons.length === 0
        ? projection.entries.filter((entry) => entry.scheduleId === assignment.scheduleId)
        : [];
    const datesByIndex = new Map(plannedSessions.map((entry) => [entry.sessionIndex, entry.serviceDate]));
    return children(buildSessionSlots(assignment, (sessionIndex) => datesByIndex.get(sessionIndex) ?? null));
}

function FallbackServiceSessionSlots({ assignment, client, children }: Omit<ServiceSessionSlotsProps, "projection">) {
    const calendarYears = useMemo(() => {
        const years = new Set<number>();
        for (const date of [assignment.startDate, ...assignment.sessions.map((session) => session.serviceDate)]) {
            const datePart = datePartOf(date);
            if (datePart) {
                const year = Number(datePart.slice(0, 4));
                years.add(year);
                years.add(year + 1);
            }
        }
        return [...years];
    }, [assignment.startDate, assignment.sessions]);
    const { calendar: branchCalendar } = useBusinessDayCalendar({ extraYears: calendarYears });
    const saturday = client.allowSaturdayService ?? false;
    const sunday = client.allowSundayService ?? false;
    const holiday = client.allowHolidayService ?? false;
    const calendar = useMemo(
        () => branchCalendar.withServiceDays({ saturday, sunday, holiday }),
        [branchCalendar, saturday, sunday, holiday],
    );

    return children(buildSessionSlots(assignment, (sessionIndex) => getFallbackSessionDate(assignment, sessionIndex, calendar)));
}

function getFallbackSessionDate(assignment: ServiceRecordAssignment, sessionIndex: number, calendar: KrBusinessDayCalendar): string | null {
    try {
        return getExpectedSessionDateFromRecords(assignment.startDate, sessionIndex, assignment.sessions, calendar);
    } catch (error) {
        if (error instanceof UnsupportedKoreanHolidayYearError) return null;
        throw error;
    }
}

function buildSessionSlots(assignment: ServiceRecordAssignment, getExpectedDate: (sessionIndex: number) => string | null): SessionSlot[] {
    const total = Math.max(
        assignment.totalSessions,
        assignment.sessions.reduce((max, session) => Math.max(max, session.sessionIndex), 0),
    );
    const sessionsByIndex = new Map(assignment.sessions.map((session) => [session.sessionIndex, session]));
    return Array.from({ length: total }, (_, index) => {
        const sessionIndex = index + 1;
        const record = sessionsByIndex.get(sessionIndex) ?? null;
        return {
            sessionIndex,
            record,
            expectedDate: record ? null : getExpectedDate(sessionIndex),
        };
    });
}

function formatUnwrittenSessionDate(expectedDate: string | null): string {
    return expectedDate ? `예정 ${formatDateKo(expectedDate)}` : "날짜 미정";
}

// Mirrors getServiceRecordTokenExpiresAt (end + CAREGIVER_DATE_WINDOW_DAYS + 1)
function endDateExpiry(endDate: string): string | null {
    const datePart = datePartOf(endDate);
    if (!datePart) return null;
    const nextDate = new Date(`${datePart}T00:00:00.000Z`);
    nextDate.setUTCDate(nextDate.getUTCDate() + 8);
    const nextDatePart = nextDate.toISOString().slice(0, 10);
    return `${nextDatePart}T00:00:00+09:00`;
}

function isPastDate(value: string | null): boolean {
    if (!value) return false;
    const date = new Date(value);
    return !Number.isNaN(date.getTime()) && date.getTime() < Date.now();
}

function datePartOf(value: string | null): string | null {
    if (!value) return null;
    const match = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
    return match?.[0] ?? null;
}

function formatDateKo(value: string | null): string {
    return formatDateForDisplay(value);
}

function formatShortDateKo(value: string | null): string {
    return formatDateKo(value);
}

function formatTimeKo(value: string | null): string {
    const date = parseDateForDisplay(value);
    if (!date) return "-";
    return new Intl.DateTimeFormat("ko-KR", {
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
    }).format(date);
}

function formatBabyWeight(value: string | null): string {
    if (!value) return "-";
    return value.endsWith("kg") ? value : `${value}kg`;
}

function getAnswerObject(value: Record<string, unknown>): Record<string, unknown> {
    if (value && typeof value === "object" && !Array.isArray(value)) {
        return value;
    }
    return {};
}

function hasDisplayValue(value: unknown): boolean {
    if (value === null || value === undefined) return false;
    if (typeof value === "string") return value.trim().length > 0;
    if (Array.isArray(value)) return value.length > 0;
    return true;
}

function formatUnknownValue(value: unknown): string {
    if (Array.isArray(value)) return value.map(String).join(", ");
    if (typeof value === "object" && value !== null) return JSON.stringify(value);
    return String(value);
}

// Shared problem contract resolution — the raw `data.message`/`data.error`
// strings and Error.message internals are never rendered; the normalized
// catalog copy (or the locally authored fallback) is.
function getErrorDescription(error: unknown, fallback = "제공기록지 링크를 보내지 못했어요"): string {
    const normalized = normalizeApiError(error, { locale: "ko-KR", operation: "mutation" });
    return normalized.verified ? normalized.message : fallback;
}

function SkeletonInfoRow({
    labelClassName,
    valueClassName,
}: {
    labelClassName: string;
    valueClassName: string;
}) {
    return (
        <div className="info-row">
            <Skeleton className={cn(SERVICE_RECORD_SKELETON_CLASS, "info-row-label h-3 rounded-md", labelClassName)} />
            <Skeleton className={cn(SERVICE_RECORD_SKELETON_CLASS, "ml-auto h-3 rounded-md", valueClassName)} />
        </div>
    );
}

function ServiceRecordsSkeleton() {
    const dataComponent = useClientServiceRecordsDataComponent("skeleton");
    return (
        <div
            data-component={dataComponent}
            data-slot="client-service-records"
            className="detail-column"
            aria-hidden
        >
            <div className="info-card pop-up" data-component={`${dataComponent}_link-card`}>
                <Skeleton className={cn(SERVICE_RECORD_SKELETON_CLASS, "info-card-title h-3 w-32 rounded-md")} />
                <SkeletonInfoRow labelClassName="w-8" valueClassName="w-14" />
                <SkeletonInfoRow labelClassName="w-14" valueClassName="w-36" />
                <SkeletonInfoRow labelClassName="w-16" valueClassName="w-28" />
                <SkeletonInfoRow labelClassName="w-16" valueClassName="w-10" />
                <SkeletonInfoRow labelClassName="w-16" valueClassName="w-24" />
                <SkeletonInfoRow labelClassName="w-16" valueClassName="w-36" />
                <Skeleton className={cn(SERVICE_RECORD_SKELETON_CLASS, "mt-3 h-10 w-full rounded-2xl")} />
            </div>
            <div className="info-card pop-up" data-component={`${dataComponent}_header-card`}>
                <Skeleton className={cn(SERVICE_RECORD_SKELETON_CLASS, "info-card-title h-3 w-24 rounded-md")} />
                {Array.from({ length: 6 }, (_, index) => (
                    <SkeletonInfoRow key={index} labelClassName="w-16" valueClassName="w-28" />
                ))}
            </div>
            <div className="info-card pop-up" data-component={`${dataComponent}_sessions-card`}>
                <div className="service-record-card-title-row">
                    <Skeleton className={cn(SERVICE_RECORD_SKELETON_CLASS, "info-card-title h-3 w-24 rounded-md")} />
                    <Skeleton className={cn(SERVICE_RECORD_SKELETON_CLASS, "h-3 w-20 rounded-md")} />
                </div>
                {Array.from({ length: 3 }, (_, index) => (
                    <div key={index} className="doc-row">
                        <Skeleton className={cn(SERVICE_RECORD_SKELETON_CLASS, "h-8 w-8 shrink-0 rounded-full")} />
                        <div className="flex-1 space-y-1.5">
                            <Skeleton className={cn(SERVICE_RECORD_SKELETON_CLASS, "h-3 w-20 rounded-md")} />
                            <Skeleton className={cn(SERVICE_RECORD_SKELETON_CLASS, "h-3 w-32 rounded-md")} />
                        </div>
                        <Skeleton className={cn(SERVICE_RECORD_SKELETON_CLASS, "h-6 w-14 rounded-full")} />
                    </div>
                ))}
            </div>
        </div>
    );
}
