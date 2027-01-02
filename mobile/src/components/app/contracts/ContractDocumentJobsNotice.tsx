"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight, CircleAlert, FileText, X } from "lucide-react";

import { Badge, ListItemRow } from "@/components/app/mobile-redesign/primitives";
import { LoadingState } from "@/components/app/ui/LoadingState";
import { QueryErrorState } from "@/components/app/ui/QueryErrorState";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { jobOperation, jobStatus } from "@/features/document-jobs/document-job-display";
import { useBackClosesLayer } from "@/hooks/use-back-closes-layer";
import { toast } from "@/hooks/use-toast";
import type { ContractJob } from "@/lib/eformsign/document-jobs-contract";
import { rememberLayoutCount, useLayoutCountHint } from "@/lib/layout-count-hint";
import { documentJobsService, isDocumentJobsBranchCurrent } from "@/services/document-jobs";

import { ContractDocumentJobDetail } from "./ContractDocumentJobDetail";

interface Props {
  "data-component": string;
  branchId: string;
  onContractsChanged: () => void;
  enabled?: boolean;
}

function subscribeToBranchContext(onChange: () => void) {
  window.addEventListener("focus", onChange);
  window.addEventListener("pageshow", onChange);
  document.addEventListener("visibilitychange", onChange);
  return () => {
    window.removeEventListener("focus", onChange);
    window.removeEventListener("pageshow", onChange);
    document.removeEventListener("visibilitychange", onChange);
  };
}

function DocumentJobsNoticePlaceholder({ base }: { base: string }) {
  return (
    <section data-component={base} data-slot="document-jobs" data-source-component="ContractDocumentJobsNotice" className="flex shrink-0 flex-col">
      <Skeleton aria-hidden="true" data-component={`${base}_notice-skeleton`} className="min-h-11 w-full rounded-2xl" />
    </section>
  );
}

export function ContractDocumentJobsNotice({ enabled = true, ...props }: Props) {
  const aligned = useSyncExternalStore(subscribeToBranchContext, () => isDocumentJobsBranchCurrent(props.branchId), () => false);
  const hint = useLayoutCountHint(`contract-jobs:${props.branchId}`);
  if (!aligned) return null;
  if (!enabled) {
    return hint !== null && hint > 0 ? <DocumentJobsNoticePlaceholder base={props["data-component"]} /> : null;
  }
  return <BranchDocumentJobsNotice key={props.branchId} {...props} hint={hint} />;
}

function BranchDocumentJobsNotice({ "data-component": base, branchId, onContractsChanged, hint }: Omit<Props, "enabled"> & { hint: number | null }) {
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState<ContractJob | null>(null);
  const [recoveryActive, setRecoveryActive] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const queryClient = useQueryClient();
  const queryKey = ["eformsign-docs", "contract-jobs", branchId];
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => documentJobsService.list(branchId, signal),
    refetchOnWindowFocus: false,
    retry: false,
    gcTime: 0,
  });
  const jobs = query.data ?? [];
  const currentJob = jobs.find(job => job.jobId === selection?.jobId);
  const selected = currentJob ?? (recoveryActive ? selection : null);
  if (query.isSuccess && selection && !selected) setSelection(null);
  const sheet = `${base}_sheet`;
  const pane = selected ? `${sheet}_detail` : `${sheet}_list`;

  useLayoutEffect(() => {
    if (open) title.current?.focus({ preventScroll: true });
  }, [open, selected?.jobId]);

  useEffect(() => {
    if (query.data !== undefined && query.isSuccess) {
      rememberLayoutCount(`contract-jobs:${branchId}`, query.data.length);
    }
  }, [branchId, query.data, query.isSuccess]);

  const refreshJobs = query.refetch;
  const refetch = useCallback(() => {
    if (isDocumentJobsBranchCurrent(branchId)) void refreshJobs();
  }, [branchId, refreshJobs]);

  useEffect(() => {
    const refreshVisibleJobs = () => {
      if (document.visibilityState === "visible" && isDocumentJobsBranchCurrent(branchId)) {
        void refreshJobs({ cancelRefetch: false });
      }
    };
    document.addEventListener("visibilitychange", refreshVisibleJobs);
    return () => document.removeEventListener("visibilitychange", refreshVisibleJobs);
  }, [branchId, refreshJobs]);
  const returnToList = () => {
    setSelection(null);
    setRecoveryActive(false);
  };
  const changeOpen = (next: boolean) => {
    setOpen(next);
    returnToList();
    if (next) refetch();
  };
  const closeJobsSheet = () => changeOpen(false);
  useBackClosesLayer(open, closeJobsSheet);
  useBackClosesLayer(open && selected !== null, returnToList);
  const operationFinished = (message: string, contractsChanged: boolean) => {
    returnToList();
    queryClient.setQueryData<ContractJob[]>(queryKey, jobs => jobs?.filter(job => job.jobId !== selection?.jobId));
    toast({ variant: "success", description: message });
    refetch();
    if (contractsChanged) onContractsChanged();
  };
  if (!open && !jobs.length && !query.isError) {
    return query.isPending && hint !== null && hint > 0 ? <DocumentJobsNoticePlaceholder base={base} /> : null;
  }
  return (
    <section data-component={base} data-slot="document-jobs" data-source-component="ContractDocumentJobsNotice" className="flex shrink-0 flex-col">
      {query.isError && !open ? (
        <QueryErrorState dataComponent={`${base}_error`} size="inline" title="전자문서 작업을 불러오지 못했어요."
          onRetry={refetch} isRetrying={query.isFetching} />
      ) : null}
      <Sheet open={open} onOpenChange={changeOpen}>
        <SheetTrigger asChild>
          <Button type="button" variant="ghost" data-component={`${base}_notice`} data-slot="job-entry"
            hidden={!jobs.length} className="min-h-11 w-full justify-start rounded-2xl border border-v3-orange/25 bg-v3-orange-light font-semibold text-v3-dark hover:bg-v3-orange-light">
            <CircleAlert aria-hidden="true" className="text-v3-orange" />
            문서 처리 실패 {jobs.length}건
            <ChevronRight aria-hidden="true" className="ml-auto" />
          </Button>
        </SheetTrigger>
        {open ? (
          <SheetContent side="bottom" data-component={sheet} aria-describedby={undefined}
            className="z-[100] mx-auto h-[85dvh] max-w-[44rem] gap-0 rounded-t-[28px] bg-white pb-[env(safe-area-inset-bottom)]"
            onOpenAutoFocus={event => { event.preventDefault(); title.current?.focus(); }}>
            <div aria-hidden="true" className="mx-auto mt-2.5 h-1 w-10 shrink-0 rounded-full bg-v3-border" />
            <SheetHeader data-component={`${sheet}_header`} className="flex-row items-center justify-between px-5">
              {selected ? (
                <Button type="button" variant="ghost" size="icon" aria-label="작업 목록으로"
                  data-component={`${sheet}_header_back`} onClick={returnToList}>
                  <ArrowLeft aria-hidden="true" />
                </Button>
              ) : null}
              <SheetTitle ref={title} tabIndex={-1} data-component={`${sheet}_header_title`} className="flex-1 outline-none">
                {selected?.clientName || (selected ? "고객명 확인 필요" : "전자문서 작업")}
              </SheetTitle>
              <Button ref={close} type="button" variant="ghost" size="icon" aria-label="닫기"
                data-component={`${sheet}_header_close`} onClick={closeJobsSheet}>
                <X aria-hidden="true" />
              </Button>
            </SheetHeader>
            <div data-component={pane} data-slot={selected ? "detail" : "list"} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-2">
              {query.isError ? (
                <QueryErrorState dataComponent={`${pane}_error`} size="inline" title="최신 작업 상태를 확인하지 못했어요."
                  onRetry={refetch} isRetrying={query.isFetching} />
              ) : null}
              {selected ? (
                <ContractDocumentJobDetail key={selected.jobId} data-component={`${pane}_job`}
                  branchId={branchId} job={selected} actionsDisabled={!currentJob || query.isError || query.isFetching}
                  onRecoveryActiveChange={setRecoveryActive}
                  onRefresh={refetch} onExitAutoFocus={() => close.current?.focus({ preventScroll: true })}
                  onFinished={operationFinished} />
              ) : (
                <>
                  <h3 data-component={`${pane}_heading`} data-slot="heading" className="mb-2 font-semibold text-v3-dark">확인 필요 {jobs.length}건</h3>
                  {query.isPending ? (
                    <LoadingState data-component={`${pane}_loading`} label="작업 불러오는 중" />
                  ) : null}
                  {query.isSuccess && !jobs.length ? (
                    <p data-component={`${pane}_empty`} data-slot="empty" className="py-5 text-sm text-v3-text-muted">확인이 필요한 계약서 작업이 없어요.</p>
                  ) : null}
                  {jobs.map(job => {
                    const row = `${pane}_job-${job.jobId.toLowerCase()}`;
                    return (
                      <ListItemRow key={job.jobId} data-component={row}
                        left={<FileText aria-hidden="true" className="mr-3 size-5 shrink-0 text-v3-orange" />}
                        name={job.clientName || "고객명 확인 필요"} meta={jobOperation(job)}
                        right={<Badge data-component={`${row}_right_status`} tone="orange" label={jobStatus(job)} />}
                        onClick={() => setSelection(job)} />
                    );
                  })}
                </>
              )}
            </div>
          </SheetContent>
        ) : null}
      </Sheet>
    </section>
  );
}
