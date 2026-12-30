"use client";

import { caseServiceRecordLinkAssignment, serviceRecordResetTarget } from "@babyjamjam/shared/utils";
import type { ServiceRecordLinkResetSelection } from "./ServiceRecordLinkResetDialog";

import { ServiceRecordCasePicker } from "@/components/app/service-record/ServiceRecordCasePicker";
import { ServiceRecordFormDialog } from "@/components/app/service-record/ServiceRecordFormDialog";
import { activeCaseBabyLabel, caseSummaryWithSavedHeader, serviceRecordEditorPath } from "@/features/service-records/utils/case-selection";
import Link from "next/link";


import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
    getServiceRecordStatusMeta,
    getSignatureStatusMeta,
    serviceRecordBabyLabel,
    serviceRecordCaseLabel,
} from "@babyjamjam/shared/constants/service-record-display";
import { ChevronDown, RefreshCw } from "lucide-react";
import { normalizeApiError } from "@babyjamjam/shared";
import { formatDateTimeKo } from "@babyjamjam/shared/utils/date";
import { getExpectedSessionDateFromRecords } from "@babyjamjam/shared/utils/service-record-schedule";
import { useBusinessDayCalendar } from "@/hooks/useBusinessDayCalendar";
import type { KrBusinessDayCalendar, ServiceDayPolicy } from "@/lib/date/business-days";
import { calendarWithServiceDays } from "@/lib/date/service-day-policy";

import { DetailEmptyState, InfoCard, InfoRow } from "@/components/app/v3";
import { TwoButtonModal } from "@/components/app/ui/TwoButtonModal";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { StatusPill } from "@/components/app/ui/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { describeScheduleBlockingReasons } from "@/components/app/service-record/service-record-blocking-reasons";
import { canManageBranchFromAuthQuery } from "@/lib/auth/branch-role-policy";
import { formatDateForDisplay } from "@/lib/date/format-date-for-display";
import { formatKoreanPhoneNumber } from "@/lib/phone";
import { cn } from "@/lib/utils";
import { useGetAuthUser } from "@/hooks/useGetAuthUser";
import { ServiceRecordErrorBoundary } from "@/lib/observability/service-record-error-boundary";
import { useDocumentJobs } from "@/features/document-jobs/DocumentJobsProvider";
import { InitialDocumentRecoveryDialog } from "@/features/document-jobs/InitialDocumentRecoveryDialog";
import { initialDocumentStateLabel } from "@/features/document-jobs/failure-popup-copy";
import {
    INITIAL_DOCUMENT_RECOVERY_COPY,
    isInitialRegenerationState,
    strictestInitialRegenerationBlockedCopy,
} from "@/features/document-jobs/service-record-recovery-copy";
import { useActiveBranchId } from "@/features/system-templates/branch-context";
import {
    matchesInitialDocument,
    type InitialDocumentAction,
    type InitialRegenerationProjection,
} from "@/lib/eformsign/initial-document-recovery-contract";
import {
    SERVICE_RECORD_FORM_LAYOUT,
    SERVICE_RECORD_LAYOUT_ANSWER_KEYS,
    type ServiceRecordFieldDescriptor,
} from "@/features/service-records/constants/form-layout";
import { ServiceRecordHeaderCard, serviceRecordHeaderRows } from "@/features/service-records/components/ServiceRecordHeaderCard";
import type { Client } from "@/features/clients/types";
import { useKeepPeriodMismatch, useFitPeriodMismatch, useSendServiceRecordLink } from "@/features/service-records/hooks/use-service-records";
import { PERIOD_MISMATCH_WARNING_TITLE } from "@/features/service-records/period-mismatch-text";
import type {
    ServiceRecordAssignment,
    ServiceRecordCase,
    ServiceRecordEditPreviewBlockingReason,
    ServiceRecordLinkStatus,
    ServiceRecordOverview,
    ServiceRecordRevisionDocumentSummary,
    ServiceRecordRevisionHistoryResponse,
    ServiceRecordRevisionDocumentOperation,
    ServiceRecordRevisionDocumentStatus,
    ServiceRecordSession,
    ServiceRecordPlannedSession,
    SignatureDocStatus,
} from "@/features/service-records/types";
import { dateDirectionParticle } from "./service-record-period-mismatch";
import { LegacyCaseReconciliation } from "./LegacyCaseReconciliation";

interface ClientServiceRecordsTabProps {
    "data-component": string;
    layout?: "desktop" | "mobile";
    overview?: ServiceRecordOverview;
    householdOverview?: ServiceRecordOverview;
    client?: Client;
    reconciliationConfirmed?: boolean;
    canReconcileNow?: () => boolean;
    onReconcileRefresh?: (adoptedCaseId?: string) => void | Promise<void>;
    clientId: number | null;
    isLoading: boolean;
    isError: boolean;
    isRefreshing?: boolean;
    isTextRefreshing?: boolean;
    onRefresh?: () => void;
    revisionHistory?: ServiceRecordRevisionHistoryResponse;
    isRevisionHistoryLoading?: boolean;
    isRevisionHistoryError?: boolean;
    revisionHistoryErrorStatus?: number;
    isRevisionHistoryRefreshing?: boolean;
    onRefreshRevisionHistory?: () => void;
    onRetryRevisionDocument?: (
        revisionId: string,
        documentStateId: string,
        expectedGeneration: string,
    ) => Promise<void>;
    retryingDocumentKey?: string | null;
    /** Days this client accepts service on besides plain business days; absent means none. */
    serviceDays?: ServiceDayPolicy;
    selectedCaseId?: string;
    onSelectCase?: (caseId: string) => void;
    onResetServiceRecordLink?: (selection: ServiceRecordLinkResetSelection) => void;
}

const ClientServiceRecordsDataComponentContext = createContext<string | null>(null);
const SEND_LINK_FAILURE_DESCRIPTION = "제공기록지 링크 발송에 실패했어요";
const SEND_LINK_IN_PROGRESS_DESCRIPTION = "발송 처리 중이에요";
const SEND_LINK_DEFERRED_DESCRIPTION = "잠시 후 다시 발송돼요";
// A link in "sending" is already being delivered by the scheduler; a manual send
// would queue a second SMS, so the button stays disabled until the job settles.
const SEND_LINK_BLOCKED_HINT = "발송 처리 중이에요. 끝난 뒤에 다시 보낼 수 있어요.";
const CANCELED_LINK_HINT = "자동 발송 예약이 취소되었습니다. 다시 보내려면 수동 전송하세요.";
const LINK_VALID_UNTIL_RECORD_COMPLETE_TEXT = "기록지가 완성될 때까지 유효";
const MISSING_RECORD_ALERT_SESSION_COUNT = 2;
const MISSING_RECORD_ALERT_HOUR_KST = 18;
const KOREA_UTC_OFFSET = "+09:00";
const MAX_TIMEOUT_DELAY_MS = 2_147_483_647;

function useClientServiceRecordsDataComponent(...parts: string[]): string {
    const root = useContext(ClientServiceRecordsDataComponentContext);
    if (!root) {
        throw new Error("ClientServiceRecordsTab requires a data-component owner path.");
    }
    return [root, ...parts].join("_");
}

interface SessionSlot {
    sessionIndex: number;
    record: ServiceRecordSession | null;
    expectedDate: string | null;
    plannedSession: ServiceRecordPlannedSession | null;
}

const LINK_STATUS_META: Record<ServiceRecordLinkStatus, {
    label: string;
    variant: "neutral" | "primary" | "success" | "warning" | "danger";
}> = {
    none: { label: "발송 전", variant: "neutral" },
    scheduled: { label: "발송 예약", variant: "primary" },
    sending: { label: "발송 중", variant: "neutral" },
    sent: { label: "발송됨", variant: "success" },
    failed: { label: "발송 실패", variant: "danger" },
    canceled: { label: "발송 취소", variant: "neutral" },
};

export function ClientServiceRecordsTab({
    "data-component": dataComponent,
    ...props
}: ClientServiceRecordsTabProps) {
    return (
        <ServiceRecordErrorBoundary>
            <ClientServiceRecordsDataComponentContext.Provider value={dataComponent}>
                <ClientServiceRecordsTabContent {...props} />
            </ClientServiceRecordsDataComponentContext.Provider>
        </ServiceRecordErrorBoundary>
    );
}

function ClientServiceRecordsTabContent({
    layout = "desktop",
    overview: requestedOverview,
    householdOverview,
    client,
    reconciliationConfirmed = true,
    canReconcileNow,
    onReconcileRefresh,
    clientId,
    isLoading,
    isError,
    isRefreshing = false,
    isTextRefreshing = false,
    onRefresh,
    revisionHistory,
    isRevisionHistoryLoading = false,
    isRevisionHistoryError = false,
    revisionHistoryErrorStatus,
    isRevisionHistoryRefreshing = false,
    onRefreshRevisionHistory,
    onRetryRevisionDocument,
    retryingDocumentKey = null,
    serviceDays,
    selectedCaseId,
    onSelectCase,
    onResetServiceRecordLink,
}: Omit<ClientServiceRecordsTabProps, "data-component">) {
    const dataComponent = useClientServiceRecordsDataComponent();
    const { toast } = useToast();
    const sendLinkMutation = useSendServiceRecordLink();
    const overview = selectedCaseId && requestedOverview?.record && requestedOverview.record.id !== selectedCaseId
        ? undefined : requestedOverview;
    const assignments = overview?.assignments ?? [];
    const record = overview?.record ?? null;
    const selectedCase = overview?.cases?.find((item) => item.caseId === record?.id);
    const caseList = householdOverview?.cases ?? overview?.cases ?? [];
    const selectedSummary = selectedCase ?? caseList.find((item) => item.caseId === record?.id);
    const activeCase = selectedSummary && caseSummaryWithSavedHeader(selectedSummary, record);
    const cases = caseList.map((item) => activeCase?.caseId === item.caseId ? activeCase : item);
    const babyLabel = activeCaseBabyLabel(activeCase);
    const loadingBabyLabel = activeCaseBabyLabel(cases.find((item) => item.caseId === selectedCaseId));
    const credentialTarget = overview && serviceRecordResetTarget(overview, selectedCaseId);
    const groupTarget = credentialTarget && "members" in credentialTarget.request ? credentialTarget.request : undefined;
    // One message covers every baby this caregiver records on the schedule, so the
    // send carries a combined link instead of a new link for the selected baby only.
    const sendCases = groupTarget ? (overview?.cases ?? []).filter((item) => {
        const link = caseServiceRecordLinkAssignment(item);
        return link?.scheduleId === credentialTarget?.scheduleId && link?.employeeId === groupTarget.employeeId;
    }).sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity)) : [];
    const sendTarget = groupTarget && {
        employeeId: groupTarget.employeeId,
        members: sendCases.flatMap((item) => {
            const link = caseServiceRecordLinkAssignment(item);
            return link ? [{ caseId: item.caseId, assignmentVersion: link.assignmentVersion }] : [];
        }),
    };
    const sendTargetKey = JSON.stringify(sendTarget?.members);
    const matchesCredential = (assignment: ServiceRecordAssignment) => {
        if (selectedCase?.retired || assignment.replaced) return false;
        if (overview?.legacyLinkAssignment === undefined && !selectedCase?.babyId) return true;
        return Boolean(credentialTarget?.scheduleId === assignment.scheduleId
            && (!groupTarget || groupTarget.employeeId === assignment.employee.id));
    };
    const showPicker = cases.length > 1 || (!record && cases.length > 0);
    const visibleCaseId = selectedCaseId ?? record?.id ?? (cases.length === 1 ? cases[0]?.caseId : undefined);
    const picker = showPicker && onSelectCase ? (
        <ServiceRecordCasePicker data-component={`${dataComponent}_case-picker`}
            cases={cases} selectedCaseId={visibleCaseId} onSelect={onSelectCase} />
    ) : null;
    const householdCases = householdOverview?.cases;
    const visibleCase = householdCases?.find(({ caseId }) => caseId === visibleCaseId);
    const reconciliation = layout === "desktop" && client && client.id === clientId && householdCases && visibleCase ? (
        <LegacyCaseReconciliation data-component={`${dataComponent}_legacy-reconciliation`}
            client={client} record={visibleCase} householdCases={householdCases} detail={overview}
            confirmed={reconciliationConfirmed && !isError && !isRefreshing}
            canReconcileNow={canReconcileNow} onRefresh={onReconcileRefresh ?? onRefresh} />
    ) : null;
    const scheduleProjection = overview?.scheduleProjection;
    const hasAuthoritativeProjection = scheduleProjection !== undefined;
    const isServiceRecordSourceUnavailable = scheduleProjection?.blockingReasons.some(
        (reason) => reason.code === "SERVICE_RECORD_SOURCE_UNAVAILABLE",
    ) ?? false;
    const isNoServiceRecordCase = !isLoading
        && !isError
        && overview?.record === null
        && assignments.length === 0
        && isServiceRecordSourceUnavailable;
    const isRevisionHistoryEmpty = isNoServiceRecordCase
        && isRevisionHistoryError
        && revisionHistoryErrorStatus === 404;
    const projectionEntries = scheduleProjection && scheduleProjection.blockingReasons.length === 0
        ? scheduleProjection.entries
        : [];
    const activeAssignment = assignments.find(matchesCredential)
        ?? assignments.find((assignment) => !assignment.replaced)
        ?? assignments[0]
        ?? null;
    // The confirmation remembers only which assignment it was opened for; the
    // assignment itself is always read from the latest overview, so a refresh that
    // moves the link to "sending" while the dialog is open is seen by the approve
    // button and the send handler.
    const [pendingResend, setPendingResend] = useState<{
        scheduleId: number;
        employeeId: number;
        caseId?: string;
        sendTargetKey?: string;
    } | null>(null);
    const pendingResendAssignment = pendingResend
        && pendingResend.caseId === selectedCaseId && pendingResend.sendTargetKey === sendTargetKey
        ? assignments.find((assignment) => assignment.scheduleId === pendingResend.scheduleId
            && assignment.employee.id === pendingResend.employeeId && matchesCredential(assignment)) ?? null
        : null;
    const isPendingResendSending = pendingResendAssignment?.link.status === "sending";
    const latestSendState = useRef({ assignments, selectedCaseId, sendTargetKey });
    latestSendState.current = { assignments, selectedCaseId, sendTargetKey };
    const [sendingSchedule, setSendingSchedule] = useState<{
        scheduleId: number;
        isResend: boolean;
    } | null>(null);

    const getSendingState = (assignment: ServiceRecordAssignment) => ({
        scheduleId: assignment.scheduleId,
        isResend: assignment.link.status === "sent" || assignment.link.status === "failed",
    });

    const sendLink = async (assignment: ServiceRecordAssignment): Promise<boolean> => {
        if (!matchesCredential(assignment) || isRefreshing) return false;
        // The caller may hold an assignment captured before the latest refresh, so the
        // send itself checks the newest status instead of trusting the click handler.
        const current = latestSendState.current;
        if (current.selectedCaseId !== selectedCaseId || current.sendTargetKey !== sendTargetKey) return false;
        const latest = current.assignments.find(
            (candidate) => candidate.scheduleId === assignment.scheduleId && candidate.employee.id === assignment.employee.id,
        );
        if (!latest || latest.replaced || latest.link.status === "sending") return false;
        setSendingSchedule(getSendingState(assignment));
        try {
            const result = await sendLinkMutation.mutateAsync({
                scheduleId: assignment.scheduleId,
                clientId: clientId ?? undefined,
                ...(sendTarget ? { target: sendTarget } : selectedCaseId ? { caseId: selectedCaseId } : {}),
            });
            // The outcome is decided by the job status alone: `ok` is false for
            // every non-sent job, including one the scheduler is already
            // delivering, and treating that as a failure makes staff resend
            // (the caregiver then gets two SMS).
            switch (result.status) {
                case "sent":
                    toast({ variant: "success", description: "제공기록지 링크를 보냈어요" });
                    return true;
                case "processing":
                case "dispatching":
                    toast({ description: SEND_LINK_IN_PROGRESS_DESCRIPTION });
                    return true;
                case "pending":
                    toast({ description: SEND_LINK_DEFERRED_DESCRIPTION });
                    return true;
                default:
                    toast({
                        variant: "destructive",
                        description: SEND_LINK_FAILURE_DESCRIPTION,
                    });
                    return false;
            }
        } catch (error) {
            toast({
                description: getErrorDescription(error),
                variant: "destructive",
            });
            return false;
        } finally {
            setSendingSchedule(null);
        }
    };

    const handleSendLink = async (assignment: ServiceRecordAssignment) => {
        if (assignment.link.status === "sending") return;
        const isResend = assignment.link.status === "sent" || assignment.link.status === "failed";
        if (isResend) {
            setPendingResend({
                scheduleId: assignment.scheduleId,
                employeeId: assignment.employee.id,
                caseId: selectedCaseId,
                sendTargetKey,
            });
            return;
        }

        await sendLink(assignment);
    };

    const handleResendConfirm = async () => {
        if (!pendingResendAssignment || isPendingResendSending) return;

        const sent = await sendLink(pendingResendAssignment);
        if (sent) {
            setPendingResend(null);
        }
    };

    if (clientId === null) {
        return (
            <DetailEmptyState
                message="고객 정보가 없어 제공기록지를 조회할 수 없어요"
            />
        );
    }

    // Failed read with nothing from an earlier successful load to show: the failure
    // state, never the "no assignments" empty text. With cached content (assignments,
    // a record, a schedule projection that renders, or revision-history rows that this
    // layout renders) the tab keeps it and says so inline (below). A revision-history
    // loading/error flag alone is only a shell, so it does not count as cached content.
    // With no assignments or record a projection renders only through its blocking-reason
    // alert, so one without blocking reasons is not cached content either.
    const hasCachedRevisionHistory = layout === "desktop" && revisionHistory !== undefined;
    const hasRenderedProjection = (scheduleProjection?.blockingReasons.length ?? 0) > 0;
    const isFatalError = isError
        && assignments.length === 0
        && !record
        && !hasRenderedProjection
        && !hasCachedRevisionHistory;
    const hasRevisionHistoryState = revisionHistory !== undefined
        || isRevisionHistoryLoading
        || isRevisionHistoryError;
    const showOnlyPicker = picker && !record && !selectedCaseId && !hasRevisionHistoryState;
    const showEmpty = assignments.length === 0 && !record && !hasRevisionHistoryState && !hasAuthoritativeProjection;

    const renderBody = () => {
        if (isLoading) return <ClientServiceRecordsSkeleton layout={layout} babyLabel={loadingBabyLabel} />;
        if (isFatalError) {
            return (
                <QueryErrorState
                    dataComponent={`${dataComponent}_error`}
                    title="제공기록지 정보를 불러오지 못했습니다"
                    onRetry={() => onRefresh?.()}
                    isRetrying={isRefreshing}
                />
            );
        }
        if (showOnlyPicker) return null;
        if (showEmpty) return <DetailEmptyState message="제공기록지 배정 정보가 없습니다" />;

        return (
            <>
                {isError ? (
                    <QueryErrorState
                        dataComponent={`${dataComponent}_refresh-error`}
                        title="최신 정보를 불러오지 못했습니다"
                        size="inline"
                        onRetry={() => onRefresh?.()}
                        isRetrying={isRefreshing}
                    />
                ) : null}
                {scheduleProjection && scheduleProjection.blockingReasons.length > 0 ? (
                    <ScheduleProjectionAlert reasons={scheduleProjection.blockingReasons} />
                ) : null}
                {record ? (
                    <>
                        <div
                            data-component={`${dataComponent}_overview-grid`}
                            className={cn("grid grid-cols-1 items-stretch [&>*]:content-start", layout === "desktop" ? "gap-[calc(16px*var(--glint-ui-scale,1))] lg:grid-cols-3" : "gap-3")}
                        >
                            <RecordStatusCard
                                record={record}
                                clientId={clientId}
                                isRefreshing={isTextRefreshing}
                                viewHref={layout === "desktop" && clientId != null
                                    ? serviceRecordEditorPath(clientId, babyLabel ? record.id : selectedCaseId)
                                    : null}
                            />
                            {layout === "desktop" && (<ServiceRecordHeaderCard
                                data-component={`${dataComponent}_overview-grid_header-card`}
                                header={record.header}
                                babyLabel={babyLabel}
                                showStatusBadge={false}
                                isLoading={isTextRefreshing}
                            />)}
                            {activeAssignment ? (
                                <LinkStatusCard
                                    layout={layout}
                                    clientId={clientId}
                                    caseId={selectedCaseId}
                                    readOnly={!matchesCredential(activeAssignment) || (Boolean(groupTarget) && isRefreshing)}
                                    onResetLink={selectedCase?.babyId && groupTarget && onResetServiceRecordLink && matchesCredential(activeAssignment)
                                        ? () => onResetServiceRecordLink({
                                            caseId: selectedCase.caseId,
                                            scheduleId: activeAssignment.scheduleId,
                                            employeeId: groupTarget.employeeId,
                                            assignmentVersion: groupTarget.members[0]?.assignmentVersion,
                                            employeeName: activeAssignment.employee.name,
                                            ...(babyLabel ? { babyLabel } : {}),
                                        }) : undefined}
                                    assignment={activeAssignment}
                                    isRefreshing={isTextRefreshing}
                                    isPending={sendingSchedule?.scheduleId === activeAssignment.scheduleId
                                        || (sendLinkMutation.isPending
                                            && sendLinkMutation.variables?.scheduleId === activeAssignment.scheduleId)}
                                    isSendingResend={Boolean(
                                        sendingSchedule?.scheduleId === activeAssignment.scheduleId
                                        && sendingSchedule.isResend,
                                    )}
                                    onSendLink={() => void handleSendLink(activeAssignment)}
                                    showStatusBadge={false}
                                />
                            ) : (
                                <InfoCard
                                    data-component={`${dataComponent}_overview-grid_link-unassigned`}
                                    title="제공기록지 작성 링크"
                                    description="제공인력 배정 후 작성 링크가 생성됩니다"
                                >
                                <ServiceRecordInfoRow label="상태" value={<StatusPill variant="neutral">배정 대기</StatusPill>} />
                                </InfoCard>
                            )}
                            {layout === "mobile" && (<ServiceRecordHeaderCard
                                data-component={`${dataComponent}_overview-grid_header-card`}
                                header={record.header}
                                babyLabel={babyLabel}
                                showStatusBadge={false}
                                isLoading={isTextRefreshing}
                            />)}
                        </div>
                        {assignments.length > 1 && <AssignmentHistoryCard assignments={assignments} isRefreshing={isTextRefreshing} />}
                        <ServiceSessionsCard
                            clientId={clientId}
                            caseId={selectedCaseId}
                            babyLabel={babyLabel}
                            enablePeriodMismatch={!selectedCase?.retired}
                            periodMismatchActionsLocked={PERIOD_MISMATCH_ACTIONS_LOCKED_STATUSES.has(record.status)}
                            startDate={record.startDate}
                            endDate={record.endDate}
                            plannedEndDate={record.plannedEndDate}
                            totalSessions={record.totalSessions}
                            sessions={record.sessions}
                            plannedSessions={hasAuthoritativeProjection ? projectionEntries : undefined}
                            hasAuthoritativeProjection={hasAuthoritativeProjection}
                            serviceDays={serviceDays}
                            isTextRefreshing={isTextRefreshing}
                            isRefreshing={isRefreshing}
                            onRefresh={onRefresh}
                        />
                        {record.signatureDocs.map((signatureDoc) => (
                            <SignatureDocCard key={signatureDoc.documentId} signatureDoc={signatureDoc} />
                        ))}
                    </>
                ) : assignments.map((assignment, index) => (
                    <div
                        key={assignment.scheduleId}
                        data-component={`${dataComponent}_assignment`}
                        className="space-y-[calc(16px*var(--glint-ui-scale,1))]"
                    >
                        {assignments.length > 1 && (
                            <div
                                data-component={`${dataComponent}_assignment_period`}
                                className="flex items-center gap-[calc(10px*var(--glint-ui-scale,1))] text-[calc(11.5px*var(--glint-ui-scale,1))] font-semibold text-v3-text-muted"
                            >
                                <span className="h-px flex-1 bg-v3-border" />
                                <span>배정 기간 {formatDateKo(assignment.startDate)} - {formatDateKo(assignment.endDate)}</span>
                                <span className="h-px flex-1 bg-v3-border" />
                            </div>
                        )}
                        <LinkStatusCard
                            layout={layout}
                            clientId={clientId}
                            assignment={assignment}
                            readOnly={!matchesCredential(assignment)}
                            isRefreshing={isTextRefreshing}
                            isPending={sendingSchedule?.scheduleId === assignment.scheduleId
                                || (sendLinkMutation.isPending
                                    && sendLinkMutation.variables?.scheduleId === assignment.scheduleId)}
                            isSendingResend={Boolean(
                                sendingSchedule?.scheduleId === assignment.scheduleId
                                && sendingSchedule.isResend,
                            )}
                            onSendLink={() => void handleSendLink(assignment)}
                        />
                        <ServiceRecordHeaderCard
                            data-component={`${dataComponent}_assignment_header-card`}
                            header={assignment.header}
                            isLoading={isTextRefreshing}
                        />
                        <ServiceSessionsCard
                            clientId={clientId}
                            startDate={assignment.startDate}
                            endDate={assignment.endDate}
                            totalSessions={assignment.totalSessions}
                            sessions={assignment.sessions}
                            plannedSessions={hasAuthoritativeProjection
                                ? projectionEntries.filter((entry) => entry.scheduleId === assignment.scheduleId)
                                : undefined}
                            hasAuthoritativeProjection={hasAuthoritativeProjection}
                            serviceDays={serviceDays}
                            isTextRefreshing={isTextRefreshing}
                            enableMissingRecordAlert={
                                !assignment.replaced
                                && assignment.scheduleId === activeAssignment?.scheduleId
                            }
                            isRefreshing={isRefreshing}
                            onRefresh={onRefresh}
                        />
                        {assignment.signatureDoc && (
                            <SignatureDocCard signatureDoc={assignment.signatureDoc} />
                        )}
                        {index < assignments.length - 1 && <div className="h-px bg-v3-border" />}
                    </div>
                ))}
                {layout === "desktop" && <RevisionHistoryCard
                    history={revisionHistory}
                    isLoading={isRevisionHistoryLoading}
                    isError={isRevisionHistoryError}
                    isEmpty={isRevisionHistoryEmpty}
                    isRefreshing={isRevisionHistoryRefreshing}
                    onRefresh={onRefreshRevisionHistory}
                    onRetry={onRetryRevisionDocument}
                    retryingDocumentKey={retryingDocumentKey}
                />}
                <TwoButtonModal
                    open={pendingResend !== null}
                    onOpenChange={(open) => {
                        if (!open) setPendingResend(null);
                    }}
                    dataComponent={`${dataComponent}_resend-approval`}
                    title="제공기록지 메시지를 재전송하시겠습니까?"
                    description={isPendingResendSending
                        ? SEND_LINK_BLOCKED_HINT
                        : pendingResendAssignment
                            ? sendCases.length > 1
                                ? `${sendCases.map((item) => serviceRecordBabyLabel(item) ?? serviceRecordCaseLabel(item)).join(", ")} 제공기록지를 함께 작성하는 통합 링크를 다시 전송합니다.`
                                : "제공기록지 작성 링크가 포함된 메시지를 다시 전송합니다."
                            : "배정이 변경되었어요. 제공기록지를 다시 선택해 주세요."}
                    isDescriptionVisuallyHidden={false}
                    approvalLabel="메시지 재전송"
                    pendingLabel="메시지 재전송 중"
                    approvalDisabled={isPendingResendSending || !pendingResendAssignment}
                    isPending={sendLinkMutation.isPending}
                    onApprove={() => void handleResendConfirm()}
                />
            </>
        );
    };

    return (
        <div data-component={dataComponent} data-source-component="ClientServiceRecordsTab" className="space-y-[calc(16px*var(--glint-ui-scale,1))]">
            {picker}
            {reconciliation}
            {renderBody()}
        </div>
    );
}

function ClientServiceRecordsSkeleton({ layout, babyLabel }: { layout: "desktop" | "mobile"; babyLabel?: string | null }) {
    const dataComponent = useClientServiceRecordsDataComponent();
    return (
        <>
            <div
                data-component={`${dataComponent}_overview-grid`}
                className={cn("grid grid-cols-1 items-stretch [&>*]:content-start", layout === "desktop" ? "gap-[calc(16px*var(--glint-ui-scale,1))] lg:grid-cols-3" : "gap-3")}
            >
                <InfoCard
                    title="제공기록지 진행 상태"
                    data-component={`${dataComponent}_overview-grid_status-card`}
                >
                    {[
                        "상태",
                        "서비스 기간",
                        "작성 현황",
                        "기록 완료",
                        "전자문서 생성",
                    ].map((label) => (
                        <ServiceRecordInfoRowSkeleton key={label} label={label} />
                    ))}
                </InfoCard>

                {layout === "desktop" && (<InfoCard
                    title="서비스 기본정보"
                    data-component={`${dataComponent}_overview-grid_header-card`}
                >
                    {serviceRecordHeaderRows(babyLabel).map(([key, label]) => (
                        <ServiceRecordInfoRowSkeleton key={key} label={label} />
                    ))}
                </InfoCard>)}

                <InfoCard
                    title="제공기록지 작성 링크"
                    data-component={`${dataComponent}_overview-grid_link-card`}
                >
                    {[
                        "제공인력 이름",
                        "제공인력 연락처",
                        "메시지 최근 발송",
                        "제공기록지 본인 인증",
                    ].map((label) => (
                        <ServiceRecordInfoRowSkeleton key={label} label={label} />
                    ))}
                    <Skeleton className="mt-[calc(14px*var(--glint-ui-scale,1))] h-9 w-full rounded-full bg-white/70" />
                </InfoCard>
                {layout === "mobile" && (<InfoCard
                    title="서비스 기본정보"
                    data-component={`${dataComponent}_overview-grid_header-card`}
                >
                    {serviceRecordHeaderRows(babyLabel).map(([key, label]) => (
                        <ServiceRecordInfoRowSkeleton key={key} label={label} />
                    ))}
                </InfoCard>)}
            </div>

            <InfoCard
                title="회차별 제공기록"
                data-component={`${dataComponent}_sessions`}
                titleTrailing={(
                    <Skeleton className="ml-auto h-[calc(14px*var(--glint-ui-scale,1))] w-[calc(96px*var(--glint-ui-scale,1))] bg-white/70" />
                )}
            >
                <div className="mt-[calc(8px*var(--glint-ui-scale,1))]">
                    {[0, 1, 2].map((index) => (
                        <div
                            key={index}
                            className="flex items-center gap-[calc(12px*var(--glint-ui-scale,1))] border-b border-v3-border px-[calc(4px*var(--glint-ui-scale,1))] py-[calc(13px*var(--glint-ui-scale,1))] last:border-b-0"
                        >
                            <Skeleton className="h-[calc(30px*var(--glint-ui-scale,1))] w-[calc(30px*var(--glint-ui-scale,1))] shrink-0 rounded-full bg-white/70" />
                            <div className="min-w-0 flex-1 space-y-1.5">
                                <Skeleton className="h-[calc(13px*var(--glint-ui-scale,1))] w-[calc(72px*var(--glint-ui-scale,1))] bg-white/70" />
                                <Skeleton className="h-[calc(11px*var(--glint-ui-scale,1))] w-[calc(132px*var(--glint-ui-scale,1))] bg-white/70" />
                            </div>
                            <Skeleton className="h-[calc(24px*var(--glint-ui-scale,1))] w-[calc(58px*var(--glint-ui-scale,1))] shrink-0 rounded-full bg-white/70" />
                        </div>
                    ))}
                </div>
            </InfoCard>

            {layout === "desktop" && <InfoCard
                title="수정본·문서 이력"
                data-component={`${dataComponent}_revision-history`}
                titleTrailing={<Skeleton className="h-8 w-20 bg-white/70" />}
            >
                {[
                    "현재 확정본",
                    "사용 가능 문서",
                    "문서 작업",
                ].map((label) => (
                    <ServiceRecordInfoRowSkeleton key={label} label={label} />
                ))}
            </InfoCard>}
        </>
    );
}

function ScheduleProjectionAlert({ reasons }: { reasons: ServiceRecordEditPreviewBlockingReason[] }) {
    const dataComponent = useClientServiceRecordsDataComponent("schedule-projection-alert");
    return (
        <Alert data-component={dataComponent} variant="warning">
            <AlertTitle>예정 회차를 확인할 수 없습니다.</AlertTitle>
            <AlertDescription>
                <ul className="list-disc space-y-1 pl-5">
                    {describeScheduleBlockingReasons(reasons).map((line) => (
                        <li key={line.key} data-slot="schedule-projection-reason">{line.label}</li>
                    ))}
                </ul>
            </AlertDescription>
        </Alert>
    );
}

function ServiceRecordInfoRowSkeleton({ label }: { label: string }) {
    const dataComponent = useClientServiceRecordsDataComponent("skeleton", "row");
    return (
        <div
            data-component={dataComponent}
            className="flex items-start gap-[calc(16px*var(--glint-ui-scale,1))] border-b border-v3-border py-[calc(10px*var(--glint-ui-scale,1))] last:border-b-0"
        >
            <span className="min-w-0 [overflow-wrap:anywhere] text-[calc(12px*var(--glint-ui-scale,1))] text-v3-text-muted">
                {label}
            </span>
            <Skeleton className="ml-auto h-[calc(14px*var(--glint-ui-scale,1))] w-[calc(88px*var(--glint-ui-scale,1))] bg-white/70" />
        </div>
    );
}

function ServiceRecordInfoRow({
    label,
    value,
    isRefreshing = false,
}: { label: string; value: ReactNode; isRefreshing?: boolean }) {
    return (
        <InfoRow
            label={label}
            value={isRefreshing ? <ServiceRecordValueSkeleton /> : value}
            size="compact"
        />
    );
}

function ServiceRecordValueSkeleton() {
    return (
        <Skeleton className="block h-[calc(14px*var(--glint-ui-scale,1))] w-[calc(88px*var(--glint-ui-scale,1))] bg-white/70" />
    );
}

function RecordStatusCard({
    record,
    clientId,
    isRefreshing,
    viewHref,
}: {
    record: ServiceRecordCase;
    clientId: number | null;
    isRefreshing: boolean;
    /** Same destination as the client menu's 제공기록지 보기 item. */
    viewHref: string | null;
}) {
    const dataComponent = useClientServiceRecordsDataComponent("overview-grid", "status-card");
    const authUserQuery = useGetAuthUser();
    const canViewServiceRecord = canManageBranchFromAuthQuery(authUserQuery);
    const [isFormOpen, setFormOpen] = useState(false);
    const formTriggerRef = useRef<HTMLButtonElement>(null);
    const status = getRecordStatusMeta(record.status);
    const { activeSessions } = partitionSessionsByPeriod(
        record.startDate,
        record.endDate,
        record.totalSessions,
        record.sessions,
    );
    const submitted = activeSessions.filter((session) => session.locked).length;

    return (
        <InfoCard
            title="제공기록지 진행 상태"
            data-component={dataComponent}
        >
            <ServiceRecordInfoRow label="상태" value={status.label} isRefreshing={isRefreshing} />
            <ServiceRecordInfoRow
                label="서비스 기간"
                value={`${formatDateKo(record.startDate)} - ${formatDateKo(record.endDate)}`}
                isRefreshing={isRefreshing}
            />
            <ServiceRecordInfoRow
                label="작성 현황"
                value={`${submitted}/${record.totalSessions}회`}
                isRefreshing={isRefreshing}
            />
            <ServiceRecordInfoRow
                label="기록 완료"
                value={formatDateTimeKo(record.completedAt)}
                isRefreshing={isRefreshing}
            />
            <ServiceRecordInfoRow
                label="전자문서 생성"
                value={formatDateTimeKo(record.finalizedAt)}
                isRefreshing={isRefreshing}
            />
            {viewHref && canViewServiceRecord && (
                <div className="mt-[calc(14px*var(--glint-ui-scale,1))] grid grid-cols-[repeat(auto-fit,minmax(min(7rem,100%),1fr))] gap-2">
                    <Button
                        asChild
                        variant="positive"
                        size="sm"
                        width="lg"
                        className="shrink-0"
                        data-component={`${dataComponent}_actions_view`}
                    >
                        <a href={viewHref} target="_blank" rel="noopener noreferrer">
                            제공기록지 보기
                        </a>
                    </Button>
                    <Button
                        ref={formTriggerRef}
                        type="button"
                        variant="positive-outline"
                        size="sm"
                        width="lg"
                        className="shrink-0"
                        data-component={`${dataComponent}_actions_form`}
                        onClick={() => setFormOpen(true)}
                    >
                        문서로 보기
                    </Button>
                    {isFormOpen && clientId != null && (
                        <ServiceRecordFormDialog
                            key={`${clientId}:${record.id}`}
                            data-component={`${dataComponent}_form-dialog`}
                            clientId={clientId}
                            caseId={record.id}
                            onClose={() => setFormOpen(false)}
                            onCloseAutoFocus={(event) => {
                                event.preventDefault();
                                formTriggerRef.current?.focus({ preventScroll: true });
                            }}
                        />
                    )}
                </div>
            )}
        </InfoCard>
    );
}

function AssignmentHistoryCard({
    assignments,
    isRefreshing,
}: {
    assignments: ServiceRecordAssignment[];
    isRefreshing: boolean;
}) {
    const dataComponent = useClientServiceRecordsDataComponent("assignment-history");
    const ordered = [...assignments].sort((left, right) => (
        new Date(left.startDate).getTime() - new Date(right.startDate).getTime()
    ));
    return (
        <InfoCard
            data-component={dataComponent}
            title="제공인력 배정 이력"
            description="담당자가 바뀌어도 회차 기록은 연속해서 이어집니다"
        >
            <div>
                {ordered.map((assignment) => (
                    <div
                        key={assignment.scheduleId}
                        className="flex items-center gap-[calc(12px*var(--glint-ui-scale,1))] border-b border-v3-border py-[calc(8px*var(--glint-ui-scale,1))] last:border-b-0"
                    >
                        <div className="min-w-0 flex-1">
                            <div className="truncate text-[calc(12.5px*var(--glint-ui-scale,1))] font-semibold text-v3-dark">
                                {isRefreshing ? (
                                    <Skeleton className="h-[calc(13px*var(--glint-ui-scale,1))] w-[calc(72px*var(--glint-ui-scale,1))] bg-white/70" />
                                ) : assignment.employee.name}
                            </div>
                            <div className="mt-0.5 text-[calc(11.3px*var(--glint-ui-scale,1))] text-v3-text-muted">
                                {formatDateKo(assignment.startDate)} - {formatDateKo(assignment.endDate)}
                            </div>
                        </div>
                        <StatusPill variant={assignment.replaced ? "neutral" : "primary"}>
                            {assignment.replaced ? "이전 배정" : "현재 배정"}
                        </StatusPill>
                    </div>
                ))}
            </div>
        </InfoCard>
    );
}

const REVISION_DOCUMENT_STATUS_META: Record<ServiceRecordRevisionDocumentStatus, {
    label: string;
    variant: "neutral" | "primary" | "success" | "warning" | "danger";
}> = {
    not_required: { label: "처리 불필요", variant: "neutral" },
    waiting_for_completion: { label: "기록 완료 대기", variant: "warning" },
    waiting_for_signature: { label: "서명 대기", variant: "warning" },
    capability_unverified: { label: "기능 확인 필요", variant: "warning" },
    manual_review: { label: "수동 확인 필요", variant: "danger" },
    pending: { label: "처리 대기", variant: "primary" },
    processing: { label: "처리 중", variant: "primary" },
    unknown: { label: "확인 필요", variant: "danger" },
    failed: { label: "실패", variant: "danger" },
    completed: { label: "완료", variant: "success" },
};

const REVISION_DOCUMENT_OPERATION_LABELS: Record<ServiceRecordRevisionDocumentOperation, string> = {
    record_snapshot: "제공기록지 문서",
    contract_period: "계약 기간 문서",
    receipt_refresh: "영수증 연결",
};

const REVISION_DOCUMENT_REASON_LABELS: Record<string, string> = {
    SERVICE_RECORD_REVISION_WAITING_FOR_COMPLETION: "모든 회차의 기록이 완료되면 문서를 생성합니다.",
    PROVIDER_TIMEOUT: "문서 처리 응답을 확인하지 못했습니다.",
};

function getRevisionDocumentReasonLabel(reasonCode: string | null): string | null {
    if (!reasonCode) return null;
    return initialDocumentStateLabel(reasonCode) ?? REVISION_DOCUMENT_REASON_LABELS[reasonCode] ?? null;
}

function RevisionHistoryCard({
    history,
    isLoading,
    isError,
    isEmpty,
    isRefreshing,
    onRefresh,
    onRetry,
    retryingDocumentKey,
}: {
    history?: ServiceRecordRevisionHistoryResponse;
    isLoading: boolean;
    isError: boolean;
    isEmpty: boolean;
    isRefreshing: boolean;
    onRefresh?: () => void;
    onRetry?: (
        revisionId: string,
        documentStateId: string,
        expectedGeneration: string,
    ) => Promise<void>;
    retryingDocumentKey?: string | null;
}) {
    const dataComponent = useClientServiceRecordsDataComponent("revision-history");
    const { toast } = useToast();
    const { summary } = useDocumentJobs();
    const branchId = useActiveBranchId();

    if (isLoading) {
        return (
            <InfoCard
                data-component={dataComponent}
                title="수정본·문서 이력"
                titleTrailing={<Skeleton className="h-8 w-20 bg-white/70" />}
            >
                {["현재 확정본", "사용 가능 문서", "문서 작업"].map((label) => (
                    <ServiceRecordInfoRowSkeleton key={label} label={label} />
                ))}
            </InfoCard>
        );
    }

    if (isEmpty) {
        return (
            <InfoCard data-component={dataComponent} title="수정본·문서 이력">
                <div
                    data-component={`${dataComponent}_empty`}
                    className="py-[calc(12px*var(--glint-ui-scale,1))] text-[calc(12px*var(--glint-ui-scale,1))] text-v3-text-muted"
                >
                    아직 제공기록지 이력이 없습니다.
                </div>
            </InfoCard>
        );
    }

    // A failed read with no earlier history to show gets the failure state; with
    // cached history the card below keeps it and adds an inline notice.
    if (isError && history === undefined) {
        return (
            <InfoCard data-component={dataComponent} title="수정본·문서 이력">
                <QueryErrorState
                    dataComponent={`${dataComponent}_error`}
                    title="문서 이력을 불러오지 못했습니다"
                    size="inline"
                    onRetry={() => onRefresh?.()}
                    isRetrying={isRefreshing}
                />
            </InfoCard>
        );
    }

    const revisions = history?.revisions ?? [];
    const listComponent = `${dataComponent}_body_list`;
    return (
        <InfoCard
            data-component={dataComponent}
            title="수정본·문서 이력"
            description="수정 확정 결과와 문서 작업 상태는 서버 기록을 기준으로 표시됩니다"
            titleTrailing={onRefresh ? (
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={onRefresh}
                    disabled={isRefreshing}
                    loading={isRefreshing}
                    loadingLabel="조회 중"
                >
                    새로고침
                </Button>
            ) : undefined}
        >
            {isError ? (
                <QueryErrorState
                    dataComponent={`${dataComponent}_refresh-error`}
                    title="최신 정보를 불러오지 못했습니다"
                    size="inline"
                    onRetry={() => onRefresh?.()}
                    isRetrying={isRefreshing}
                    className="mb-[calc(12px*var(--glint-ui-scale,1))]"
                />
            ) : null}
            <div data-component={`${dataComponent}_pointers`} className="mb-[calc(12px*var(--glint-ui-scale,1))]">
                <ServiceRecordInfoRow
                    label="현재 확정본"
                    value={history?.currentRevisionId ? "현재 확정본 있음" : "없음"}
                />
                <ServiceRecordInfoRow
                    label="사용 가능 문서"
                    value={history?.currentUsableRevisionId ? "검증된 문서 있음" : "검증 전 또는 없음"}
                />
            </div>
            {revisions.length === 0 ? (
                <div
                    data-component={`${dataComponent}_empty`}
                    className="py-[calc(12px*var(--glint-ui-scale,1))] text-[calc(12px*var(--glint-ui-scale,1))] text-v3-text-muted"
                >
                    확정된 수정본이 없습니다.
                </div>
            ) : (
                <div data-component={listComponent} className="space-y-[calc(10px*var(--glint-ui-scale,1))]">
                    {revisions.map((revision, revisionIndex) => (
                        <div
                            key={revision.id}
                            data-component={`${listComponent}_revision-${revisionIndex + 1}`}
                            className="rounded-[calc(12px*var(--glint-ui-scale,1))] border border-v3-border bg-white/50 p-[calc(12px*var(--glint-ui-scale,1))]"
                        >
                            <div className="flex items-center gap-[calc(8px*var(--glint-ui-scale,1))]">
                                <span className="text-[calc(12.5px*var(--glint-ui-scale,1))] font-semibold text-v3-dark">
                                    수정본 #{revision.revisionNumber}
                                </span>
                                {revision.isCurrent && <StatusPill variant="primary">현재 확정본</StatusPill>}
                                <span className="ml-auto text-[calc(11px*var(--glint-ui-scale,1))] text-v3-text-muted">
                                    {formatDateTimeKo(revision.confirmedAt)}
                                </span>
                            </div>
                            {revision.documents.length === 0 ? (
                                <div className="mt-[calc(8px*var(--glint-ui-scale,1))] text-[calc(11.5px*var(--glint-ui-scale,1))] text-v3-text-muted">
                                    연결된 문서 작업이 없습니다.
                                </div>
                            ) : (
                                <div
                                    className="mt-[calc(8px*var(--glint-ui-scale,1))] space-y-[calc(8px*var(--glint-ui-scale,1))]"
                                    data-component={`${listComponent}_revision-${revisionIndex + 1}_documents`}
                                    data-slot="revision-documents"
                                >
                                    {revision.documents.map((document, documentIndex) => (
                                        <RevisionDocumentRow
                                            key={document.id}
                                            revisionId={revision.id}
                                            document={document}
                                            branchId={branchId}
                                            isHistoryCurrent={!isError}
                                            data-component={`${listComponent}_revision-${revisionIndex + 1}_documents_document-${documentIndex + 1}`}
                                            regeneration={summary?.initialRegenerations?.find(projection => matchesInitialDocument(projection, {
                                                stateId: document.id, revisionId: revision.id, generation: document.generation,
                                            }))}
                                            onRetry={onRetry}
                                            retryingDocumentKey={retryingDocumentKey}
                                            onRetryError={() => {
                                                toast({
                                                    variant: "destructive",
                                                    description: "문서 작업을 다시 시작하지 못했습니다. 잠시 후 다시 시도해 주세요.",
                                                });
                                            }}
                                        />
                                    ))}
                                </div>
                            )}
                        </div>
                    ))}
                </div>
            )}
        </InfoCard>
    );
}

function RevisionDocumentRow({
    revisionId,
    document,
    onRetry,
    retryingDocumentKey,
    onRetryError,
    branchId,
    isHistoryCurrent,
    regeneration,
    "data-component": base,
}: {
    revisionId: string;
    document: ServiceRecordRevisionDocumentSummary;
    branchId: string | null;
    isHistoryCurrent: boolean;
    regeneration?: InitialRegenerationProjection;
    "data-component": string;
    onRetry?: (
        revisionId: string,
        documentStateId: string,
        expectedGeneration: string,
    ) => Promise<void>;
    retryingDocumentKey?: string | null;
    onRetryError: () => void;
}) {
    const [action, setAction] = useState<{ request: InitialDocumentAction; branchId: string | null } | null>(null);
    const [isActionOpen, setActionOpen] = useState(false);
    const trigger = useRef<HTMLButtonElement>(null);
    const row = useRef<HTMLDivElement>(null);
    const statusMeta = REVISION_DOCUMENT_STATUS_META[document.status];
    const reasonLabel = getRevisionDocumentReasonLabel(document.reasonCode);
    const target = { stateId: document.id, revisionId, generation: document.generation };
    const readiness = strictestInitialRegenerationBlockedCopy(
        document.regenerationBlockedReason, regeneration?.reasonCode, document.reasonCode,
    );
    const documentKey = `${revisionId}:${document.id}`;
    const isRetrying = retryingDocumentKey === documentKey;
    const retryable = document.canRetry && !readiness && document.generation !== "unknown" && Boolean(onRetry);
    const initial = document.operation === "record_snapshot"
        && (regeneration !== undefined || isInitialRegenerationState(document.reasonCode));
    const projection = document.noProviderDocumentConfirmable;
    const confirmation = projection && matchesInitialDocument(projection, target) ? projection : undefined;
    const isActionOffered = action && isHistoryCurrent && matchesInitialDocument(action.request.target, target)
        && (action.request.kind === "regenerate" ? retryable && initial : Boolean(confirmation));

    const openAction = (request: InitialDocumentAction, button: HTMLButtonElement) => {
        trigger.current = button;
        setAction({ request, branchId });
        setActionOpen(true);
    };
    const handleRetry = (button: HTMLButtonElement) => {
        if (!onRetry || !retryable || isRetrying) return;
        if (initial) {
            openAction({ kind: "regenerate", target }, button);
            return;
        }
        void onRetry(revisionId, document.id, document.generation).catch(onRetryError);
    };

    return (
        <div
            ref={row}
            tabIndex={-1}
            data-component={base}
            data-slot="revision-document-row"
            className="flex flex-wrap items-center gap-[calc(8px*var(--glint-ui-scale,1))] border-t border-v3-border pt-[calc(8px*var(--glint-ui-scale,1))] first:border-t-0 first:pt-0"
        >
            <div className="min-w-0 flex-1">
                <div className="truncate text-[calc(11.8px*var(--glint-ui-scale,1))] font-medium text-v3-dark">
                    {REVISION_DOCUMENT_OPERATION_LABELS[document.operation]}
                    {document.documentVersion ? ` · v${document.documentVersion}` : ""}
                </div>
                {reasonLabel && (
                    <div className="mt-0.5 text-[calc(10.8px*var(--glint-ui-scale,1))] text-v3-text-muted">
                        {reasonLabel}
                    </div>
                )}
                {readiness && (
                    <p data-component={`${base}_readiness`} data-slot="initial-document-readiness" className="mt-0.5 text-xs text-v3-text-muted">
                        {readiness}
                    </p>
                )}
            </div>
            <StatusPill variant={statusMeta.variant}>{statusMeta.label}</StatusPill>
            {retryable && (
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-component={`${base}_${initial ? "regenerate" : "retry"}`}
                    data-slot="revision-document-retry"
                    onClick={event => handleRetry(event.currentTarget)}
                    disabled={isRetrying || (initial && !isHistoryCurrent)}
                    loading={isRetrying}
                    loadingLabel="재시도 중"
                >
                    {initial ? INITIAL_DOCUMENT_RECOVERY_COPY.regenerateLabel : "다시 시도"}
                </Button>
            )}
            {confirmation && <Button type="button" variant="outline" size="sm"
                data-component={`${base}_confirm-no-provider-document`} data-slot="initial-document-confirm"
                disabled={!isHistoryCurrent}
                onClick={event => openAction({ kind: "confirm-no-provider-document", target: confirmation }, event.currentTarget)}
            >{INITIAL_DOCUMENT_RECOVERY_COPY.confirmLabel}</Button>}
            {action && action.branchId === branchId && <InitialDocumentRecoveryDialog
                action={action.request}
                audience="admin"
                branchId={action.branchId}
                open={isActionOpen}
                isOffered={Boolean(isActionOffered)}
                data-component={`${base}_initial-document-action`}
                onClose={() => setActionOpen(false)}
                onCloseAutoFocus={event => {
                    event.preventDefault();
                    (trigger.current?.isConnected ? trigger.current : row.current)?.focus({ preventScroll: true });
                    setAction(null);
                }}
            />}
        </div>
    );
}

function getRecordStatusMeta(status: string): {
    label: string;
    variant: "neutral" | "primary" | "success" | "warning" | "danger";
} {
    const meta = getServiceRecordStatusMeta(status);
    return { label: meta.label, variant: meta.variant === "info" ? "primary" : meta.variant };
}

function LinkStatusCard({
    layout = "desktop",
    clientId,
    caseId,
    readOnly,
    assignment,
    isRefreshing,
    isPending,
    isSendingResend = false,
    onSendLink,
    onResetLink,
    showStatusBadge = true,
}: {
    layout?: "desktop" | "mobile";
    clientId?: number | null;
    caseId?: string;
    readOnly?: boolean;
    assignment: ServiceRecordAssignment;
    isRefreshing: boolean;
    isPending: boolean;
    isSendingResend?: boolean;
    onSendLink: () => void;
    onResetLink?: () => void;
    showStatusBadge?: boolean;
}) {
    const dataComponent = useClientServiceRecordsDataComponent("overview-grid", "link-card");
    const { link, employee } = assignment;
    const authUserQuery = useGetAuthUser();
    const canEditServiceRecord = canManageBranchFromAuthQuery(authUserQuery);
    const statusMeta = LINK_STATUS_META[link.status];
    const isResend = link.status === "sent" || link.status === "failed";
    const isLinkSending = link.status === "sending";
    const usesResendLayout = isResend || isSendingResend;
    // "scheduled" stays sendable on purpose: it is the manual "send now" path.
    // "sending" (an in-flight job) blocks the button so staff cannot double-send.
    const expiresAt = link.token?.expiresAt ?? endDateExpiry(assignment.endDate);
    // The link is past its date but stays usable until the record is complete (a missing value means false).
    const validUntilRecordComplete = link.token?.validUntilRecordComplete === true;

    return (
        <InfoCard
            data-component={dataComponent}
            title="제공기록지 작성 링크"
            titleTrailing={showStatusBadge ? (
                <div className="ml-auto flex shrink-0 items-center gap-[calc(8px*var(--glint-ui-scale,1))]">
                    <StatusPill variant={statusMeta.variant}>{statusMeta.label}</StatusPill>
                </div>
            ) : undefined}
        >
            {layout === "desktop" ? <>
            <ServiceRecordInfoRow label="제공인력 이름" value={employee.name} isRefreshing={isRefreshing} />
            <ServiceRecordInfoRow label="제공인력 연락처" value={formatKoreanPhoneNumber(employee.phone) || "-"} isRefreshing={isRefreshing} />
            <ServiceRecordInfoRow label="메시지 최근 발송" value={formatDateTimeKo(link.lastSentAt)} isRefreshing={isRefreshing} />
            <ServiceRecordInfoRow
                label="제공기록지 본인 인증"
                value={<TokenVerificationValue assignment={assignment} />}
                isRefreshing={isRefreshing}
            />
            {validUntilRecordComplete ? (
                <ServiceRecordInfoRow label="링크 유효" value={LINK_VALID_UNTIL_RECORD_COMPLETE_TEXT} isRefreshing={isRefreshing} />
            ) : null}
            </> : <>
                <ServiceRecordInfoRow label="제공인력" value={`${employee.name} · ${formatKoreanPhoneNumber(employee.phone) || "-"}`} isRefreshing={isRefreshing} />
                <ServiceRecordInfoRow label="최근 발송" value={formatDateTimeKo(link.lastSentAt)} isRefreshing={isRefreshing} />
                <ServiceRecordInfoRow label="발송 이력" value={link.sentCount > 0 ? `${link.sentCount}회` : "-"} isRefreshing={isRefreshing} />
                <ServiceRecordInfoRow label="링크 인증" value={link.token?.verifiedAt ? "전화번호 인증 완료" : "미인증"} isRefreshing={isRefreshing} />
                {validUntilRecordComplete ? (
                    <ServiceRecordInfoRow label="링크 유효" value={LINK_VALID_UNTIL_RECORD_COMPLETE_TEXT} isRefreshing={isRefreshing} />
                ) : (
                    <ServiceRecordInfoRow label="링크 만료" value={formatDateTimeKo(expiresAt)} isRefreshing={isRefreshing} />
                )}
            </>}
            <div className="mt-[calc(14px*var(--glint-ui-scale,1))] flex flex-col items-end">
                {/* Stays mounted and collapses so the button glides up instead of jumping. */}
                <div
                    aria-hidden={(usesResendLayout || layout === "mobile") && !isLinkSending}
                    className={cn(
                        "grid w-full transition-[grid-template-rows,opacity] duration-500 ease-out motion-reduce:transition-none",
                        (usesResendLayout || layout === "mobile") && !isLinkSending ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr]",
                    )}
                >
                    <p className="overflow-hidden pb-[calc(12px*var(--glint-ui-scale,1))] text-[calc(11.5px*var(--glint-ui-scale,1))] leading-6 text-v3-text-muted">
                        {isLinkSending
                            ? SEND_LINK_BLOCKED_HINT
                            : link.status === "canceled"
                            ? CANCELED_LINK_HINT
                            : "서비스 시작 전날 정오(한국 시간)에 자동 발송됩니다. 지금 바로 보내려면 수동 전송하세요."}
                    </p>
                </div>
                <Button
                    type="button"
                    variant="positive"
                    size="sm"
                    width={usesResendLayout ? "lg" : undefined}
                    // Explicit idle width so the switch to w-full interpolates instead of snapping from auto.
                    className={cn(
                        "shrink-0 duration-500 ease-out motion-reduce:transition-none",
                        layout === "mobile" ? "w-full" : !usesResendLayout && "w-[calc(118px*var(--glint-ui-scale,1))]",
                    )}
                    disabled={readOnly || isPending || isLinkSending}
                    loading={isPending}
                    loadingLabel={isResend ? "메시지 재전송 중" : "링크 발송 중"}
                    onClick={onSendLink}
                    data-component={isResend
                        ? `${dataComponent}_actions_resend`
                        : `${dataComponent}_actions_send`}
                >
                    {isResend ? "메시지 재전송" : layout === "mobile" ? "제공기록지 링크 발송" : "링크 수동 전송"}
                </Button>
                {onResetLink && canEditServiceRecord ? (
                    <Button type="button" variant="outline" className="mt-2" disabled={readOnly}
                        data-component={`${dataComponent}_actions_reset`} onClick={onResetLink}>
                        제공기록지 링크 재설정
                    </Button>
                ) : null}
                {layout === "mobile" && clientId != null && canEditServiceRecord && (
                    <Button asChild variant="outline" className="mt-2 w-full" data-component={`${dataComponent}_actions_edit`}>
                        <Link href={serviceRecordEditorPath(clientId, caseId)}>제공기록지 수정</Link>
                    </Button>
                )}
            </div>
        </InfoCard>
    );
}

function TokenVerificationValue({ assignment }: { assignment: ServiceRecordAssignment }) {
    const token = assignment.link.token;
    return token?.verifiedAt ? "완료" : "미완료";
}

// Mirrors service-record-period-mismatch.service.ts: a finalized case keeps or fits its
// out-of-period sessions too, and only the seconds of document generation wait.
const PERIOD_MISMATCH_ACTIONS_LOCKED_STATUSES = new Set<string>([
    "FINALIZING",
]);

function ServiceSessionsCard({
    clientId,
    caseId,
    babyLabel,
    enablePeriodMismatch = false,
    periodMismatchActionsLocked = false,
    startDate,
    endDate,
    plannedEndDate,
    totalSessions: configuredSessions,
    sessions,
    plannedSessions,
    hasAuthoritativeProjection = false,
    serviceDays,
    enableMissingRecordAlert = true,
    isTextRefreshing,
    isRefreshing,
    onRefresh,
}: {
    clientId: number;
    caseId?: string;
    babyLabel?: string | null;
    enablePeriodMismatch?: boolean;
    periodMismatchActionsLocked?: boolean;
    startDate: string | null;
    endDate: string | null;
    plannedEndDate?: string | null;
    totalSessions: number;
    sessions: ServiceRecordSession[];
    plannedSessions?: ReadonlyArray<ServiceRecordPlannedSession>;
    hasAuthoritativeProjection?: boolean;
    serviceDays?: ServiceDayPolicy;
    enableMissingRecordAlert?: boolean;
    isTextRefreshing: boolean;
    isRefreshing: boolean;
    onRefresh?: () => void;
}) {
    const dataComponent = useClientServiceRecordsDataComponent("sessions");
    const { toast } = useToast();
    const keepMutation = useKeepPeriodMismatch();
    const fitMutation = useFitPeriodMismatch();
    const authUserQuery = useGetAuthUser();
    const canManagePeriod = canManageBranchFromAuthQuery(authUserQuery);
    const [isUpdatingPeriod, setIsUpdatingPeriod] = useState(false);
    const periodRequestInFlight = useRef(false);
    const isPeriodPending = isUpdatingPeriod || keepMutation.isPending || fitMutation.isPending;
    // Display-only: the built-in calendar stands in until the branch calendar loads.
    const calendarYears = useMemo(() => {
        const years = new Set<number>();
        for (const value of [startDate, ...sessions.map((session) => session.serviceDate)]) {
            const part = datePartOf(value);
            // The following year too: expected dates can run past New Year.
            if (part) {
                const year = Number(part.slice(0, 4));
                years.add(year);
                years.add(year + 1);
            }
        }
        return [...years];
    }, [sessions, startDate]);
    const { calendar: branchCalendar } = useBusinessDayCalendar({ extraYears: calendarYears });
    // Fallback expected dates follow the days this client accepts service on.
    const serviceSaturday = serviceDays?.saturday ?? false;
    const serviceSunday = serviceDays?.sunday ?? false;
    const serviceHoliday = serviceDays?.holiday ?? false;
    const calendar = useMemo(
        () => calendarWithServiceDays(branchCalendar, { saturday: serviceSaturday, sunday: serviceSunday, holiday: serviceHoliday }),
        [branchCalendar, serviceSaturday, serviceSunday, serviceHoliday],
    );
    const { activeSessions, outsideSessions } = useMemo(
        () => partitionSessionsByPeriod(
            startDate,
            endDate,
            configuredSessions,
            sessions,
        ),
        [configuredSessions, endDate, sessions, startDate],
    );
    const mismatchSessions = enablePeriodMismatch
        ? activeSessions.filter((session) => isPeriodMismatch(session, startDate, endDate))
            .sort((left, right) => left.sessionIndex - right.sessionIndex)
        : [];
    const unkeptSessions = mismatchSessions.filter((session) => session.periodMismatchKeptAt == null);
    const mismatchIndexes = new Set(mismatchSessions.map((session) => session.sessionIndex));
    const question = getPeriodMismatchQuestion(unkeptSessions, startDate, endDate, plannedEndDate);

    const updatePeriod = async (action: "keep" | "fit") => {
        if (periodRequestInFlight.current || isPeriodPending || !canManagePeriod) return;
        periodRequestInFlight.current = true;
        setIsUpdatingPeriod(true);
        try {
            if (action === "keep") {
                await keepMutation.mutateAsync({
                    clientId,
                    ...(caseId ? { caseId } : {}),
                    sessionIndexes: unkeptSessions.map((session) => session.sessionIndex),
                });
            } else {
                const result = await fitMutation.mutateAsync({ clientId, ...(caseId ? { caseId } : {}) });
                if (result.startDate === null || result.endDate === null) return;
                const startChanged = result.startDate !== datePartOf(startDate);
                const endChanged = result.endDate !== datePartOf(endDate);
                const description = startChanged && endChanged
                    ? "서비스 시작일과 종료일을 바꿨어요"
                    : startChanged
                        ? `서비스 시작일을 ${formatDateKo(result.startDate)}${dateDirectionParticle(result.startDate)} 바꿨어요`
                        : endChanged
                            ? `서비스 종료일을 ${formatDateKo(result.endDate)}${dateDirectionParticle(result.endDate)} 바꿨어요`
                            : null;
                if (description) toast({ variant: "success", description });
            }
        } catch (error) {
            toast({ variant: "destructive", description: getErrorDescription(error, "서비스 기간 처리에 실패했어요") });
        } finally {
            periodRequestInFlight.current = false;
            setIsUpdatingPeriod(false);
        }
    };
    const slots = useMemo(
        () => buildSessionSlots(
            startDate,
            configuredSessions,
            activeSessions,
            calendar,
            plannedSessions,
            hasAuthoritativeProjection,
        ),
        [activeSessions, calendar, configuredSessions, hasAuthoritativeProjection, plannedSessions, startDate],
    );
    const missingRecordAlertThreshold = useMemo(
        () => enableMissingRecordAlert ? getMissingRecordAlertThreshold(slots) : null,
        [enableMissingRecordAlert, slots],
    );
    const showMissingRecordAlert = useIsThresholdReached(missingRecordAlertThreshold);
    const lockedCount = activeSessions.filter((session) => session.locked).length;
    const draftCount = activeSessions.filter((session) => !session.locked).length;
    const totalSessions = slots.length;

    return (
        <>
            <InfoCard
                data-component={dataComponent}
                title="회차별 제공기록"
                titleTrailing={
                    <div className="ml-auto flex shrink-0 items-center gap-[calc(4px*var(--glint-ui-scale,1))]">
                        {onRefresh ? (
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                data-component={`${dataComponent}_head_refresh`}
                                className="[&_svg]:size-[calc(14px*var(--glint-ui-scale,1))] text-v3-text-muted transition-colors hover:bg-white/70 hover:text-v3-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v3-primary/30 disabled:cursor-wait disabled:opacity-70"
                                aria-label={isRefreshing ? "제공기록 새로고침 중" : "제공기록 새로고침"}
                                loading={isRefreshing}
                                loadingLabel="제공기록 새로고침 중"
                                disabled={isRefreshing}
                                onClick={onRefresh}
                            >
                                <RefreshCw
                                    aria-hidden="true"
                                    className={cn(
                                        "h-[calc(14px*var(--glint-ui-scale,1))] w-[calc(14px*var(--glint-ui-scale,1))]",
                                        isRefreshing && "service-record-refresh-icon--spinning",
                                    )}
                                />
                            </Button>
                        ) : null}
                        <span className="text-[calc(12px*var(--glint-ui-scale,1))] font-semibold text-v3-text-muted">
                            {isTextRefreshing ? (
                                <Skeleton className="inline-block h-[calc(12px*var(--glint-ui-scale,1))] w-[calc(88px*var(--glint-ui-scale,1))] align-middle bg-white/70" />
                            ) : (
                                <>
                                    <b className="text-v3-primary">{lockedCount}</b>/{totalSessions} 제출완료
                                    {draftCount > 0 ? ` · 임시저장 ${draftCount}` : ""}
                                </>
                            )}
                        </span>
                    </div>
                }
            >
                {showMissingRecordAlert ? (
                    <Alert
                        data-component={`${dataComponent}_missing-record-alert`}
                        variant="warning"
                        className="mb-[calc(12px*var(--glint-ui-scale,1))]"
                    >
                        <AlertTitle data-component={`${dataComponent}_missing-record-alert_title`}>
                            제공기록지 작성 확인이 필요해요
                        </AlertTitle>
                        <AlertDescription data-component={`${dataComponent}_missing-record-alert_description`}>
                            2회차 서비스 제공일 오후 6시가 지났지만 1·2회차 제공기록이 작성되지 않았어요.
                            제공인력에게 작성 여부를 확인해 주세요.
                        </AlertDescription>
                    </Alert>
                ) : null}
                {!periodMismatchActionsLocked && unkeptSessions.length > 0 ? (
                    <Alert
                        data-component={`${dataComponent}_out-of-period-alert`}
                        variant="warning"
                        className="mb-[calc(12px*var(--glint-ui-scale,1))]"
                    >
                        <AlertTitle data-component={`${dataComponent}_out-of-period-alert_title`}>
                            {PERIOD_MISMATCH_WARNING_TITLE}
                        </AlertTitle>
                        <AlertDescription data-component={`${dataComponent}_out-of-period-alert_description`}>
                            {unkeptSessions.map((session) => (
                                <p key={session.sessionIndex}>
                                    {session.sessionIndex}회차 서비스 제공일({formatDateKo(session.serviceDate)})이 고객의 서비스 기간({formatDateKo(startDate)} ~ {formatDateKo(endDate)})보다 {datePartOf(session.serviceDate)! < datePartOf(startDate)! ? "앞이에요." : "뒤예요."}
                                </p>
                            ))}
                            <p>{question}</p>
                        </AlertDescription>
                        {canManagePeriod ? (
                            <div data-component={`${dataComponent}_out-of-period-alert_actions`} className="mt-2 flex justify-end gap-2">
                                <Button
                                    data-component={`${dataComponent}_out-of-period-alert_actions_keep`}
                                    variant="outline"
                                    size="sm"
                                    className="w-[calc(88px*var(--glint-ui-scale,1))]"
                                    disabled={isPeriodPending}
                                    onClick={() => void updatePeriod("keep")}
                                >유지</Button>
                                <Button
                                    data-component={`${dataComponent}_out-of-period-alert_actions_change`}
                                    variant="positive"
                                    size="sm"
                                    className="w-[calc(88px*var(--glint-ui-scale,1))]"
                                    disabled={isPeriodPending}
                                    onClick={() => void updatePeriod("fit")}
                                >변경</Button>
                            </div>
                        ) : null}
                    </Alert>
                ) : null}
                <div data-component={`${dataComponent}_list`} className="mt-[calc(8px*var(--glint-ui-scale,1))]">
                    {slots.map((slot, index) => (
                        <SessionRow
                            key={slot.sessionIndex}
                            slot={slot}
                            babyLabel={babyLabel}
                            periodMismatch={mismatchIndexes.has(slot.sessionIndex)}
                            isRefreshing={isTextRefreshing}
                            defaultOpen={Boolean(slot.record && index === 0)}
                        />
                    ))}
                </div>
            </InfoCard>
            {outsideSessions.length > 0 ? (
                <OutOfPeriodSessionsCard
                    sessions={outsideSessions}
                    babyLabel={babyLabel}
                    plannedSessions={plannedSessions}
                    isRefreshing={isTextRefreshing}
                />
            ) : null}
        </>
    );
}

function OutOfPeriodSessionsCard({
    sessions,
    babyLabel,
    isRefreshing,
    plannedSessions,
}: {
    sessions: ServiceRecordSession[];
    babyLabel?: string | null;
    isRefreshing: boolean;
    plannedSessions?: ReadonlyArray<ServiceRecordPlannedSession>;
}) {
    const dataComponent = useClientServiceRecordsDataComponent("out-of-period-sessions");
    const plannedByIndex = new Map(plannedSessions?.map((entry) => [entry.sessionIndex, entry]) ?? []);
    return (
        <InfoCard
            data-component={dataComponent}
            title="기간 외 기록"
            description="변경된 서비스 기간 밖에 저장된 기록이에요. 삭제되지 않아요."
        >
            <div data-component={`${dataComponent}_list`} className="mt-[calc(8px*var(--glint-ui-scale,1))]">
                {sessions.map((record, index) => (
                    <SessionRow
                        key={`${record.sessionIndex}-${record.serviceDate}`}
                        slot={{
                            sessionIndex: record.sessionIndex,
                            record,
                            expectedDate: null,
                            plannedSession: plannedByIndex.get(record.sessionIndex) ?? null,
                        }}
                        isRefreshing={isRefreshing}
                        defaultOpen={index === 0}
                        babyLabel={babyLabel}
                        outsidePeriod
                    />
                ))}
            </div>
        </InfoCard>
    );
}

function SessionRow({
    slot,
    babyLabel,
    defaultOpen,
    isRefreshing = false,
    outsidePeriod = false,
    periodMismatch = false,
}: {
    slot: SessionSlot;
    babyLabel?: string | null;
    defaultOpen: boolean;
    isRefreshing?: boolean;
    outsidePeriod?: boolean;
    periodMismatch?: boolean;
}) {
    const dataComponent = useClientServiceRecordsDataComponent(
        outsidePeriod ? "out-of-period-sessions" : "sessions",
        "list",
        "row",
    );
    const { record } = slot;
    if (!record) {
        return (
            <Collapsible
                defaultOpen={defaultOpen}
                data-component={dataComponent}
                className="border-b border-v3-border last:border-b-0"
            >
                <CollapsibleTrigger asChild>
                    <button
                        type="button"
                        className="group flex w-full items-center gap-[calc(12px*var(--glint-ui-scale,1))] px-[calc(4px*var(--glint-ui-scale,1))] py-[calc(13px*var(--glint-ui-scale,1))] text-left opacity-75"
                    >
                        <SessionNumber index={slot.sessionIndex} state="idle" />
                        <div className="min-w-0">
                            <div className="text-[calc(13px*var(--glint-ui-scale,1))] font-semibold text-v3-dark">{slot.sessionIndex}회차</div>
                            <div className="mt-0.5 flex flex-wrap gap-x-[calc(8px*var(--glint-ui-scale,1))] text-[calc(11.5px*var(--glint-ui-scale,1))] text-v3-text-muted">
                                <span data-slot="revised-date">{slot.expectedDate ? `예정 ${formatDateKo(slot.expectedDate)}` : "날짜 미정"}</span>
                                {getOriginalDateLabel(slot.plannedSession, slot.expectedDate) ? (
                                    <span data-slot="original-date">원본 {formatDateKo(slot.plannedSession?.originalDate ?? null)}</span>
                                ) : null}
                            </div>
                        </div>
                        <div className="ml-auto flex shrink-0 items-center gap-[calc(10px*var(--glint-ui-scale,1))] text-right">
                            {isRefreshing ? (
                                <Skeleton className="h-[calc(22px*var(--glint-ui-scale,1))] w-[calc(58px*var(--glint-ui-scale,1))] rounded-full bg-white/70" />
                            ) : (
                                <StatusPill variant="neutral">미작성</StatusPill>
                            )}
                            <ChevronDown className="h-[calc(14px*var(--glint-ui-scale,1))] w-[calc(14px*var(--glint-ui-scale,1))] text-v3-text-muted transition-transform group-data-[state=open]:rotate-180" />
                        </div>
                    </button>
                </CollapsibleTrigger>
                <CollapsibleContent>
                    <EmptySessionRecordDetail babyLabel={babyLabel} />
                </CollapsibleContent>
            </Collapsible>
        );
    }

    const state = record.locked ? "done" : "draft";

    return (
        <Collapsible
            defaultOpen={defaultOpen}
            data-component={dataComponent}
            className="border-b border-v3-border last:border-b-0"
        >
            <CollapsibleTrigger asChild>
                <button
                    type="button"
                    className="group flex w-full items-center gap-[calc(12px*var(--glint-ui-scale,1))] px-[calc(4px*var(--glint-ui-scale,1))] py-[calc(13px*var(--glint-ui-scale,1))] text-left"
                >
                    <SessionNumber index={slot.sessionIndex} state={state} />
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-[calc(8px*var(--glint-ui-scale,1))] text-[calc(13px*var(--glint-ui-scale,1))] font-semibold text-v3-dark">
                            <span data-slot="revised-date">{slot.sessionIndex}회차 · {formatDateKo(record.serviceDate)}</span>
                            {periodMismatch ? (
                                <StatusPill data-component={`${dataComponent}_period-mismatch-status`} variant="warning">
                                    기간 밖
                                </StatusPill>
                            ) : null}
                            {getOriginalDateLabel(slot.plannedSession, record.serviceDate) ? (
                                <span data-slot="original-date" className="text-[calc(11.5px*var(--glint-ui-scale,1))] font-normal text-v3-text-muted">
                                    원본 {formatDateKo(slot.plannedSession?.originalDate ?? null)}
                                </span>
                            ) : null}
                        </div>
                        <div className="mt-0.5 text-[calc(11.5px*var(--glint-ui-scale,1))] text-v3-text-muted">
                            {isRefreshing ? (
                                <Skeleton className="block h-[calc(12px*var(--glint-ui-scale,1))] w-[calc(132px*var(--glint-ui-scale,1))] bg-white/70" />
                            ) : (
                                <>
                                    {record.employeeName ? `${record.employeeName} · ` : ""}
                                    {record.locked
                                        ? <>제출 {formatDateTimeKo(record.submittedAt)}</>
                                        : <>마지막 저장 {formatDateTimeKo(record.updatedAt)} · 작성 중</>}
                                </>
                            )}
                        </div>
                    </div>
                    <div className="ml-auto flex shrink-0 items-center gap-[calc(10px*var(--glint-ui-scale,1))] text-right">
                        {outsidePeriod ? (
                            <StatusPill
                                data-component={`${dataComponent}_outside-period-status`}
                                variant="danger"
                            >
                                기간 외 기록
                            </StatusPill>
                        ) : null}
                        {isRefreshing ? (
                            <Skeleton className="h-[calc(22px*var(--glint-ui-scale,1))] w-[calc(58px*var(--glint-ui-scale,1))] rounded-full bg-white/70" />
                        ) : (
                            <StatusPill variant={record.locked ? "success" : "warning"}>
                                {record.locked ? "제출완료" : "임시저장"}
                            </StatusPill>
                        )}
                        <ChevronDown className="h-[calc(14px*var(--glint-ui-scale,1))] w-[calc(14px*var(--glint-ui-scale,1))] text-v3-text-muted transition-transform group-data-[state=open]:rotate-180" />
                    </div>
                </button>
            </CollapsibleTrigger>
            <CollapsibleContent>
                <SessionRecordDetail
                    dataComponent={`${dataComponent}_detail`}
                    record={record}
                    babyLabel={babyLabel}
                />
            </CollapsibleContent>
        </Collapsible>
    );
}

function SessionNumber({ index, state }: { index: number; state: "done" | "draft" | "idle" }) {
    return (
        <div
            className={cn(
                "flex h-[calc(30px*var(--glint-ui-scale,1))] w-[calc(30px*var(--glint-ui-scale,1))] shrink-0 items-center justify-center rounded-full text-[calc(12px*var(--glint-ui-scale,1))] font-bold",
                state === "done" && "bg-v3-green-light text-v3-green",
                state === "draft" && "bg-v3-primary-light text-v3-primary",
                state === "idle" && "bg-v3-dim-white text-v3-text-muted",
            )}
        >
            {index}
        </div>
    );
}

function SessionRecordDetail({
    dataComponent,
    record,
    babyLabel,
}: {
    dataComponent: string;
    record: ServiceRecordSession;
    babyLabel?: string | null;
}) {
    const answers = getAnswerObject(record.answers);
    const unknownEntries = Object.entries(answers)
        .filter(([key, value]) => !SERVICE_RECORD_LAYOUT_ANSWER_KEYS.has(key) && hasDisplayValue(value));

    return (
        <div
            data-component={dataComponent}
            className="px-[calc(4px*var(--glint-ui-scale,1))] pb-[calc(18px*var(--glint-ui-scale,1))] pl-[calc(46px*var(--glint-ui-scale,1))]"
        >
            {SERVICE_RECORD_FORM_LAYOUT.map((section) => (
                <div key={section.id}>
                    <div className="mb-[calc(4px*var(--glint-ui-scale,1))] mt-[calc(14px*var(--glint-ui-scale,1))] flex items-center gap-[calc(6px*var(--glint-ui-scale,1))] text-[calc(11px*var(--glint-ui-scale,1))] font-bold tracking-[0.05em] text-v3-text-muted">
                        <span
                            className={cn(
                                "h-[calc(7px*var(--glint-ui-scale,1))] w-[calc(7px*var(--glint-ui-scale,1))] rounded-full",
                                section.tone === "mom" && "bg-v3-purple",
                                section.tone === "baby" && "bg-v3-primary",
                                section.tone === "finish" && "bg-v3-green",
                            )}
                        />
                        {section.id === "baby" && babyLabel ? `${babyLabel} 기록` : section.title}
                    </div>
                    <div className="grid grid-cols-2 gap-x-[calc(28px*var(--glint-ui-scale,1))] max-sm:grid-cols-1">
                        {section.fields.map((field) => (
                            <RecordFieldRow
                                key={field.key}
                                dataComponent={`${dataComponent}_field`}
                                field={field}
                                answers={answers}
                                record={record}
                            />
                        ))}
                    </div>
                </div>
            ))}
            {unknownEntries.length > 0 && (
                <div>
                    <div className="mb-[calc(4px*var(--glint-ui-scale,1))] mt-[calc(14px*var(--glint-ui-scale,1))] flex items-center gap-[calc(6px*var(--glint-ui-scale,1))] text-[calc(11px*var(--glint-ui-scale,1))] font-bold tracking-[0.05em] text-v3-text-muted">
                        <span className="h-[calc(7px*var(--glint-ui-scale,1))] w-[calc(7px*var(--glint-ui-scale,1))] rounded-full bg-v3-text-muted" />
                        기타 항목
                    </div>
                    <div className="grid grid-cols-2 gap-x-[calc(28px*var(--glint-ui-scale,1))] max-sm:grid-cols-1">
                        {unknownEntries.map(([key, value]) => (
                            <div key={key} className="flex items-center justify-between gap-[calc(12px*var(--glint-ui-scale,1))] border-b border-dashed border-v3-border py-[calc(7px*var(--glint-ui-scale,1))]">
                                <span className="shrink-0 text-[calc(12px*var(--glint-ui-scale,1))] text-v3-text-muted">{key}</span>
                                <span className="text-right text-[calc(12.3px*var(--glint-ui-scale,1))] font-medium text-v3-dark">{formatUnknownValue(value)}</span>
                            </div>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}

function EmptySessionRecordDetail({ babyLabel }: { babyLabel?: string | null }) {
    const dataComponent = useClientServiceRecordsDataComponent("sessions", "list", "row", "detail");
    return (
        <div
            data-component={dataComponent}
            className="px-[calc(4px*var(--glint-ui-scale,1))] pb-[calc(18px*var(--glint-ui-scale,1))] pl-[calc(46px*var(--glint-ui-scale,1))]"
        >
            {SERVICE_RECORD_FORM_LAYOUT.map((section) => (
                <div key={section.id}>
                    <div className="mb-[calc(4px*var(--glint-ui-scale,1))] mt-[calc(14px*var(--glint-ui-scale,1))] flex items-center gap-[calc(6px*var(--glint-ui-scale,1))] text-[calc(11px*var(--glint-ui-scale,1))] font-bold tracking-[0.05em] text-v3-text-muted">
                        <span
                            className={cn(
                                "h-[calc(7px*var(--glint-ui-scale,1))] w-[calc(7px*var(--glint-ui-scale,1))] rounded-full",
                                section.tone === "mom" && "bg-v3-purple",
                                section.tone === "baby" && "bg-v3-primary",
                                section.tone === "finish" && "bg-v3-green",
                            )}
                        />
                        {section.id === "baby" && babyLabel ? `${babyLabel} 기록` : section.title}
                    </div>
                    <div className="grid grid-cols-2 gap-x-[calc(28px*var(--glint-ui-scale,1))] max-sm:grid-cols-1">
                        {section.fields.map((field) => (
                            <div
                                key={field.key}
                                className={cn(
                                    "flex items-center justify-between gap-[calc(12px*var(--glint-ui-scale,1))] border-b border-dashed border-v3-border py-[calc(7px*var(--glint-ui-scale,1))]",
                                    field.kind === "text" && "col-span-full items-start",
                                )}
                            >
                                <span className="shrink-0 text-[calc(12px*var(--glint-ui-scale,1))] text-v3-text-muted">{field.label}</span>
                                <span
                                    data-component={`${dataComponent}_field_empty-value`}
                                    className="text-right text-[calc(12px*var(--glint-ui-scale,1))] font-medium text-v3-dark"
                                >
                                    -
                                </span>
                            </div>
                        ))}
                    </div>
                </div>
            ))}
        </div>
    );
}

function RecordFieldRow({
    dataComponent,
    field,
    answers,
    record,
}: {
    dataComponent: string;
    field: ServiceRecordFieldDescriptor;
    answers: Record<string, unknown>;
    record: ServiceRecordSession;
}) {
    const isWide = field.kind === "text";
    return (
        <div
            className={cn(
                "flex items-center justify-between gap-[calc(12px*var(--glint-ui-scale,1))] border-b border-dashed border-v3-border py-[calc(7px*var(--glint-ui-scale,1))]",
                isWide && "col-span-full items-start",
            )}
        >
            <span className="shrink-0 text-[calc(12px*var(--glint-ui-scale,1))] text-v3-text-muted">{field.label}</span>
            <div
                data-component={`${dataComponent}_value`}
                className="flex min-w-0 flex-wrap items-center justify-end gap-[calc(5px*var(--glint-ui-scale,1))] text-right text-[calc(12px*var(--glint-ui-scale,1))] font-medium text-v3-dark"
            >
                {renderFieldValue(field, answers, record)}
            </div>
        </div>
    );
}

function renderFieldValue(
    field: ServiceRecordFieldDescriptor,
    answers: Record<string, unknown>,
    record: ServiceRecordSession,
) {
    if (field.source === "session") {
        if (field.key === "etcService") return <FreeTextValue value={record.etcService} />;
        if (field.key === "notes") return <FreeTextValue value={record.notes} />;
        if (field.key === "paymentConfirmed") {
            return record.paymentConfirmed
                ? <span>완료</span>
                : <span className="text-v3-text-muted">미확인</span>;
        }
        if (field.key === "hasMomApproval") {
            return record.hasMomApproval
                ? <span>서명함</span>
                : <span className="text-v3-text-muted">서명 전</span>;
        }
    }

    if (field.kind === "multi") {
        const values = Array.isArray(answers[field.key]) ? answers[field.key] as unknown[] : [];
        if (values.length === 0) return <EmptyValue />;
        return values.map((value) => (
            <AnswerText key={String(value)} value={String(value)} />
        ));
    }

    if (field.kind === "radio") {
        const value = answers[field.key];
        const colorValue = field.key === "stool" ? answers.stool_color : null;
        if (!hasDisplayValue(value)) return <EmptyValue />;
        return (
            <>
                <AnswerText value={String(value)} />
                {hasDisplayValue(colorValue) && <AnswerText value={String(colorValue)} />}
            </>
        );
    }

    if (field.kind === "counts") {
        const parts = (field.subKeys ?? [])
            .map((subKey) => {
                const value = answers[subKey.key];
                if (!hasDisplayValue(value)) return null;
                return `${subKey.label} ${String(value)}${subKey.unit}`;
            })
            .filter((part): part is string => part !== null);
        return parts.length > 0 ? parts.join(" · ") : <EmptyValue />;
    }

    return <EmptyValue />;
}

function AnswerText({ value }: { value: string }) {
    return <span>{value}</span>;
}

function FreeTextValue({ value }: { value: string | null }) {
    if (!value) return <EmptyValue />;
    return <span className="min-w-0 whitespace-pre-wrap text-left">{value}</span>;
}

function EmptyValue() {
    return <span className="text-v3-text-muted">미입력</span>;
}

function SignatureDocCard({ signatureDoc }: { signatureDoc: SignatureDocStatus }) {
    const dataComponent = useClientServiceRecordsDataComponent("signature-card");
    const signatureStatus = getSignatureStatusMeta(signatureDoc);
    return (
        <InfoCard
            data-component={dataComponent}
            title={signatureDoc.snapshotChunkIndex
                ? `제공기록지 전자문서 ${signatureDoc.snapshotChunkIndex}`
                : "제공기록지 전자문서"}
            description="서비스 종료 후 자동 생성 · 제공기관 검토"
            titleTrailing={
                <div className="ml-auto flex shrink-0 items-center gap-[calc(8px*var(--glint-ui-scale,1))]">
                    <StatusPill variant={signatureStatus.variant === "info" ? "primary" : signatureStatus.variant}>{signatureStatus.label}</StatusPill>
                </div>
            }
        >
            <div className="grid grid-cols-2 gap-x-[calc(24px*var(--glint-ui-scale,1))] gap-y-[calc(6px*var(--glint-ui-scale,1))] max-sm:grid-cols-1">
                <MetaRow label="문서 발송" value={formatDateTimeKo(signatureDoc.createdDate)} />
                <MetaRow label="상태 갱신" value={formatDateTimeKo(signatureDoc.updatedDate)} />
                <MetaRow label="단계" value={signatureDoc.stepName} />
                <MetaRow label="문서 ID" value={signatureDoc.documentId} />
            </div>
        </InfoCard>
    );
}

function MetaRow({ label, value }: { label: string; value: ReactNode }) {
    return (
        <div className="flex min-w-0 items-center justify-between gap-[calc(12px*var(--glint-ui-scale,1))] py-[calc(4px*var(--glint-ui-scale,1))]">
            <span className="shrink-0 text-[calc(12px*var(--glint-ui-scale,1))] text-v3-text-muted">{label}</span>
            <span className="min-w-0 text-right text-[calc(12.5px*var(--glint-ui-scale,1))] font-medium text-v3-dark">{value}</span>
        </div>
    );
}

function buildSessionSlots(
    startDate: string | null,
    configuredSessions: number,
    sessions: ServiceRecordSession[],
    calendar: KrBusinessDayCalendar,
    plannedSessions?: ReadonlyArray<ServiceRecordPlannedSession>,
    hasAuthoritativeProjection = false,
): SessionSlot[] {
    const total = Math.max(0, configuredSessions);
    const sessionsByIndex = new Map(sessions.map((session) => [session.sessionIndex, session]));
    const plannedByIndex = new Map(plannedSessions?.map((entry) => [entry.sessionIndex, entry]) ?? []);
    return Array.from({ length: total }, (_, index) => {
        const sessionIndex = index + 1;
        const plannedSession = plannedByIndex.get(sessionIndex) ?? null;
        const record = sessionsByIndex.get(sessionIndex) ?? null;
        return {
            sessionIndex,
            record,
            expectedDate: hasAuthoritativeProjection
                ? plannedSession?.serviceDate ?? null
                : getExpectedSessionDate(startDate, sessionIndex, sessions, calendar),
            plannedSession,
        };
    });
}

function getOriginalDateLabel(
    plannedSession: ServiceRecordPlannedSession | null,
    revisedDate: string | null,
): string | null {
    const originalDate = datePartOf(plannedSession?.originalDate ?? null);
    const currentDate = datePartOf(revisedDate);
    return originalDate && currentDate && originalDate !== currentDate ? originalDate : null;
}

function getMissingRecordAlertThreshold(slots: SessionSlot[]): number | null {
    const firstSessions = slots.slice(0, MISSING_RECORD_ALERT_SESSION_COUNT);
    if (
        firstSessions.length < MISSING_RECORD_ALERT_SESSION_COUNT
        || firstSessions.some((slot) => slot.record !== null)
    ) {
        return null;
    }

    const secondSessionDate = firstSessions[MISSING_RECORD_ALERT_SESSION_COUNT - 1]?.expectedDate;
    if (!secondSessionDate) return null;

    const threshold = Date.parse(
        `${secondSessionDate}T${String(MISSING_RECORD_ALERT_HOUR_KST).padStart(2, "0")}:00:00${KOREA_UTC_OFFSET}`,
    );
    return Number.isNaN(threshold) ? null : threshold;
}

function useIsThresholdReached(threshold: number | null): boolean {
    const [now, setNow] = useState(() => Date.now());
    const isThresholdReached = threshold !== null && now >= threshold;

    useEffect(() => {
        if (threshold === null || isThresholdReached) return;

        const currentTime = Date.now();
        const timer = window.setTimeout(
            () => setNow(Date.now()),
            Math.max(0, Math.min(threshold - currentTime, MAX_TIMEOUT_DELAY_MS)),
        );
        return () => window.clearTimeout(timer);
    }, [isThresholdReached, now, threshold]);

    return isThresholdReached;
}

function shiftDatePart(value: string, days: number): string {
    const date = new Date(`${value}T00:00:00.000Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
}

// Called only for case sessions already partitioned into the configured ±7-day window.
function isPeriodMismatch(session: ServiceRecordSession, start: string | null, end: string | null): boolean {
    const date = datePartOf(session.serviceDate);
    const first = datePartOf(start);
    const last = datePartOf(end);
    return Boolean(session.locked && date && first && last && (date < first || date > last));
}

function getPeriodMismatchQuestion(
    sessions: ServiceRecordSession[],
    start: string | null,
    end: string | null,
    plannedEndDate?: string | null,
): string {
    const dates = sessions.map((session) => datePartOf(session.serviceDate)!).sort();
    const early = dates.find((date) => date < (datePartOf(start) ?? ""));
    const storedEnd = datePartOf(end) ?? "9999";
    const latestLate = dates.findLast((date) => date > storedEnd);
    const late = typeof plannedEndDate === "string" && plannedEndDate > storedEnd && (!latestLate || plannedEndDate > latestLate)
        ? plannedEndDate
        : latestLate;
    const target = (date: string) => `${formatDateKo(date)}${dateDirectionParticle(date)}`;
    if (early && late) return `고객 정보의 서비스 시작일을 ${target(early)}, 종료일을 ${target(late)} 바꿀까요?`;
    if (early) return `고객 정보의 서비스 시작일을 ${target(early)} 바꿀까요?`;
    if (late) return `고객 정보의 서비스 종료일을 ${target(late)} 바꿀까요?`;
    return "";
}

function partitionSessionsByPeriod(
    startDate: string | null,
    endDate: string | null,
    configuredSessions: number,
    sessions: ServiceRecordSession[],
): { activeSessions: ServiceRecordSession[]; outsideSessions: ServiceRecordSession[] } {
    const startDatePart = datePartOf(startDate);
    const endDatePart = datePartOf(endDate);
    if (!startDatePart || !endDatePart) {
        return {
            activeSessions: sessions.filter((session) => session.sessionIndex <= configuredSessions),
            outsideSessions: sessions.filter((session) => session.sessionIndex > configuredSessions),
        };
    }

    const activeSessions: ServiceRecordSession[] = [];
    const outsideSessions: ServiceRecordSession[] = [];
    const windowStart = shiftDatePart(startDatePart, -7);
    const windowEnd = shiftDatePart(endDatePart, 7);
    for (const session of sessions) {
        const serviceDate = datePartOf(session.serviceDate);
        const isWithinDates = Boolean(
            serviceDate
            && serviceDate >= windowStart
            && serviceDate <= windowEnd,
        );
        if (isWithinDates && session.sessionIndex <= configuredSessions) {
            activeSessions.push(session);
        } else {
            outsideSessions.push(session);
        }
    }
    return { activeSessions, outsideSessions };
}

function getExpectedSessionDate(
    startDate: string | null,
    sessionIndex: number,
    sessions: ServiceRecordSession[],
    calendar: KrBusinessDayCalendar,
): string | null {
    return getExpectedSessionDateFromRecords(startDate, sessionIndex, sessions, calendar);
}

// Mirrors getServiceRecordTokenExpiresAt (end + CAREGIVER_DATE_WINDOW_DAYS + 1)
function endDateExpiry(endDate: string | null): string | null {
    const datePart = datePartOf(endDate);
    if (!datePart) return null;
    const nextDate = new Date(`${datePart}T00:00:00.000Z`);
    if (Number.isNaN(nextDate.getTime())) return null;
    nextDate.setUTCDate(nextDate.getUTCDate() + 8);
    return `${nextDate.toISOString().slice(0, 10)}T00:00:00+09:00`;
}

function datePartOf(value: string | null): string | null {
    if (!value) return null;
    const match = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
    return match?.[0] ?? null;
}

function formatDateKo(value: string | null): string {
    return formatDateForDisplay(value);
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

function getErrorDescription(error: unknown, fallback = SEND_LINK_FAILURE_DESCRIPTION): string {
    // Registered problem message (verified) or locally authored copy —
    // upstream body messages are never rendered.
    const normalized = normalizeApiError(error, { locale: "ko-KR", operation: "mutation" });
    return normalized.verified ? normalized.message : fallback;
}
