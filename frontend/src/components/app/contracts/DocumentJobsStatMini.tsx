"use client";

import { FileText, LoaderCircle, TriangleAlert } from "lucide-react";
import { useEffect, useId } from "react";

import { ContractDocumentJobsPopover } from "@/components/app/contracts/ContractDocumentJobsPopover";
import { StatMini, type StatMiniDensity } from "@/components/app/v3/StatMini";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { initialDocumentRecoveryItems } from "@/features/document-jobs/initial-document-recovery";
import { useDocumentJobs } from "@/features/document-jobs/DocumentJobsProvider";

function SpinningLoader({ className }: { className?: string }) {
  return <LoaderCircle aria-hidden="true" className={`animate-spin motion-reduce:animate-none ${className ?? ""}`} />;
}

export type DocumentJobsStatMode = "always" | "whenActive";

export interface DocumentJobsStatMiniProps {
  /** "always" keeps the card at 0; "whenActive" also keeps it mounted while its list is open. */
  mode: DocumentJobsStatMode;
  density?: StatMiniDensity;
  /** The stats bar's name; data-component values derive from `${name}_stats`. */
  name: string;
  className?: string;
  onOpenChange?: (open: boolean) => void;
  /** Set when the stats bar places DocumentJobsSummaryAlert itself, outside the card row. */
  hideSummaryAlert?: boolean;
}

/**
 * Whether the card renders anything. A stats bar with no other items uses this to
 * avoid drawing an empty row.
 */
export function useDocumentJobsStatVisible(mode: DocumentJobsStatMode | undefined): boolean {
  const { summary, total, isPopoverOpen } = useDocumentJobs();
  if (mode === "always") return true;
  if (mode === "whenActive") return isPopoverOpen || (summary !== undefined && (total > 0 || initialDocumentRecoveryItems(summary).length > 0));
  return false;
}

export function DocumentJobsStatMini({
  mode,
  density = "default",
  name,
  className,
  onOpenChange,
  hideSummaryAlert = false,
}: DocumentJobsStatMiniProps) {
  const cardId = useId();
  const {
    summary,
    isSummaryLoading,
    jobs,
    jobsError,
    isJobsLoading,
    refetchJobs,
    unresolvedCount,
    isPopoverOpen,
    setPopoverOpen,
    registerCard,
    primaryCardId,
  } = useDocumentJobs();
  const visible = useDocumentJobsStatVisible(mode);

  useEffect(() => {
    if (!visible) return undefined;
    return registerCard(cardId);
  }, [visible, registerCard, cardId]);

  if (!visible) return null;

  const base = `${name}_stats_document-jobs`;
  const hasSummary = summary !== undefined;
  const recoveryCount = initialDocumentRecoveryItems(summary).length;
  const attentionCount = unresolvedCount + recoveryCount;
  const label = unresolvedCount > 0 ? "문서 처리 실패" : recoveryCount > 0 ? "전자문서 확인 필요" : "전자문서 처리중";
  const isOpen = isPopoverOpen && primaryCardId === cardId;
  const handleOpenChange = (open: boolean) => {
    setPopoverOpen(open);
    onOpenChange?.(open);
  };

  return (
    <>
      <ContractDocumentJobsPopover
        open={isOpen}
        onOpenChange={handleOpenChange}
        summary={summary ? { ...summary, requiresAttentionCount: summary.unresolvedCount } : null}
        documentJobs={jobs ?? null}
        isJobsLoading={isJobsLoading}
        jobsError={jobsError}
        onRetryJobs={refetchJobs}
        className={className}
        data-component={`${base}-popover`}
        trigger={
          <StatMini
            data-component={`${base}-popover_trigger`}
            icon={attentionCount > 0 ? TriangleAlert : (summary?.activeCount ?? 0) > 0 ? SpinningLoader : FileText}
            value={hasSummary ? (attentionCount > 0 ? attentionCount : summary.activeCount) : "—"}
            label={label}
            counter="건"
            colorIndex={attentionCount > 0 ? 3 : 2}
            isLoading={isSummaryLoading}
            density={density}
            // The summary can change the label from one line to two on the same card.
            className={mode === "always" ? "[&_[data-slot=stat-mini-label]]:min-h-[calc(34px*var(--glint-ui-scale,1))]" : undefined}
            interactive
            aria-label={`${label} 작업 보기`}
          />
        }
      />

      {hideSummaryAlert ? null : <DocumentJobsSummaryAlert mode={mode} name={name} className="order-last basis-full" />}
    </>
  );
}

/** The notice shown when the e-document counts could not be refreshed. */
export function DocumentJobsSummaryAlert({
  mode,
  name,
  className,
}: Pick<DocumentJobsStatMiniProps, "mode" | "name" | "className">) {
  const { summary, summaryError, isSummaryFetching, refetchSummary } = useDocumentJobs();
  const visible = useDocumentJobsStatVisible(mode);
  if (!visible || summaryError === undefined || summaryError === null) return null;

  const base = `${name}_stats_document-jobs`;
  const hasSummary = summary !== undefined;

  return (
    <Alert
      data-component={`${base}-summary-alert`}
      className={className}
      variant={hasSummary ? "warning" : "destructive"}
    >
      <AlertTitle>
        {hasSummary
          ? "전자문서 처리 현황을 최신 상태로 불러오지 못했어요"
          : "전자문서 처리 현황을 불러오지 못했어요"}
      </AlertTitle>
      <AlertDescription>
        <p>
          {hasSummary
            ? "최근 성공한 처리 현황을 표시하고 있어요. 다시 시도해 주세요."
            : "처리 중인 전자문서 수를 확인할 수 없어요. 다시 시도해 주세요."}
        </p>
        <Button
          loading={isSummaryFetching}
          loadingLabel="다시 시도 중"
          type="button"
          size="sm"
          variant="outline"
          data-component={`${base}-summary-alert_retry`}
          className="mt-3"
          onClick={refetchSummary}
          disabled={isSummaryFetching}
          aria-label={isSummaryFetching ? undefined : "전자문서 처리 현황 다시 시도"}
        >
          다시 시도
        </Button>
      </AlertDescription>
    </Alert>
  );
}
