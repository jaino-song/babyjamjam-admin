"use client";

import { focusManager, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
    eformsignApi,
    type CancelEformsignDocumentJobResponse,
    type RetryEformsignDocumentJobResponse,
    type CreateEformsignDocumentJobRequest,
    type EformsignDocumentJobList,
    type EformsignDocumentJobSummary,
    type EnqueueEformsignDocumentJobResponse,
    type FinalizeEformsignDocumentJobRequest,
} from "@/services/api";
import type { ContractNonDeliveryConfirmation } from "@/services/eformsign";
import { eformsignQueryKeys } from "@/hooks/useEformsignDocuments";
import { clientKeys } from "@/features/clients/hooks/keys";
import { isBranchContextAligned, useActiveBranchId } from "@/features/system-templates/branch-context";

export type {
    CreateEformsignDocumentJobRequest,
    EformsignDocumentJobList,
    EformsignDocumentJobResponse,
    EformsignDocumentJobStatus,
    EformsignDocumentJobSummary,
    EnqueueEformsignDocumentJobResponse,
    FinalizeEformsignDocumentJobRequest,
} from "@/services/api";

const JOB_SUMMARY_REFETCH_INTERVAL_MS = 10_000;
const JOB_LIST_REFETCH_INTERVAL_MS = 3_000;

export const eformsignDocumentJobsQueryKeys = {
    all: ["eformsign-document-jobs"] as const,
    summary: (branchId: string | null) => [
        ...eformsignDocumentJobsQueryKeys.all,
        "summary",
        branchId ?? "unavailable",
    ] as const,
    list: (branchId: string | null) => [
        ...eformsignDocumentJobsQueryKeys.all,
        "list",
        branchId ?? "unavailable",
    ] as const,
};

// Singular alias keeps the factory discoverable alongside other eformsign keys.
export const eformsignDocumentJobQueryKeys = eformsignDocumentJobsQueryKeys;

export function useEformsignDocumentJobsSummary(isAuthenticated = true) {
    const activeBranchId = useActiveBranchId();
    const branchContextReady = isBranchContextAligned(activeBranchId);
    const summaryContextReady = isAuthenticated && branchContextReady;
    const query = useQuery<EformsignDocumentJobSummary>({
        queryKey: eformsignDocumentJobsQueryKeys.summary(activeBranchId),
        queryFn: () => {
            if (!activeBranchId || !isBranchContextAligned(activeBranchId)) {
                throw new Error("Branch selection required");
            }
            return eformsignApi.getDocumentJobSummary();
        },
        enabled: summaryContextReady,
        refetchInterval: JOB_SUMMARY_REFETCH_INTERVAL_MS,
        refetchIntervalInBackground: true,
        refetchOnWindowFocus: false,
    });

    // A branch switch changes the query key, but hide any cached result until
    // the new cookie identity is aligned so an old tenant's count cannot flash.
    return summaryContextReady ? query : { ...query, data: undefined };
}

export interface UseEformsignDocumentJobsOptions {
    isAuthenticated?: boolean;
    isPopoverOpen?: boolean;
    /**
     * Keep the list warm while any job is active, even with the popover closed.
     * The app-wide provider turns this off: the list is only needed when someone
     * can see it, and it would otherwise poll every 3 s on every page.
     */
    fetchWhenActive?: boolean;
    /** Poll the list in hidden tabs. Foreground-only polling refreshes on visibility or visible reconnect. */
    refetchIntervalInBackground?: boolean;
}

export function useEformsignDocumentJobs({
    isAuthenticated = true,
    isPopoverOpen = false,
    fetchWhenActive = true,
    refetchIntervalInBackground = true,
}: UseEformsignDocumentJobsOptions = {}) {
    const activeBranchId = useActiveBranchId();
    const branchContextReady = isBranchContextAligned(activeBranchId);
    const listContextReady = isAuthenticated && branchContextReady;
    const summaryQuery = useEformsignDocumentJobsSummary(isAuthenticated);
    const hasActiveJobs = (summaryQuery.data?.activeCount ?? 0) > 0;
    const shouldFetchList = listContextReady && (isPopoverOpen || (fetchWhenActive && hasActiveJobs));

    const listQuery = useQuery<EformsignDocumentJobList>({
        queryKey: eformsignDocumentJobsQueryKeys.list(activeBranchId),
        queryFn: () => {
            if (!activeBranchId || !isBranchContextAligned(activeBranchId)) {
                throw new Error("Branch selection required");
            }
            return eformsignApi.getDocumentJobs();
        },
        enabled: shouldFetchList,
        refetchInterval: shouldFetchList ? JOB_LIST_REFETCH_INTERVAL_MS : false,
        refetchIntervalInBackground,
        refetchOnWindowFocus: refetchIntervalInBackground ? false : "always",
        ...(!refetchIntervalInBackground && {
            refetchOnReconnect: (): "always" | true => focusManager.isFocused() ? "always" : true,
        }),
    });

    return {
        ...listQuery,
        data: listContextReady ? listQuery.data : undefined,
        summary: summaryQuery.data,
        summaryQuery,
    };
}

async function invalidateDocumentJobQueries(
    queryClient: ReturnType<typeof useQueryClient>,
    documentId?: string,
    clientId?: number,
): Promise<void> {
    const invalidations = [
        queryClient.invalidateQueries({ queryKey: eformsignDocumentJobsQueryKeys.all }),
        queryClient.invalidateQueries({ queryKey: eformsignQueryKeys.documents() }),
    ];

    if (documentId) {
        invalidations.push(
            queryClient.invalidateQueries({
                queryKey: ["eformsign-documents", "detail", documentId],
            }),
        );
    }

    if (clientId !== undefined) {
        invalidations.push(
            queryClient.invalidateQueries({
                queryKey: ["eformsign-docs", "client", clientId],
            }),
        );
    }

    await Promise.all(invalidations);
}

export function useEnqueueEformsignDocumentCreation() {
    const queryClient = useQueryClient();

    return useMutation<
        EnqueueEformsignDocumentJobResponse,
        Error,
        CreateEformsignDocumentJobRequest
    >({
        mutationFn: (params) => eformsignApi.enqueueDocumentCreation(params),
        onSuccess: async (response, params) => {
            await Promise.all([
                invalidateDocumentJobQueries(queryClient, undefined, params.clientId),
                ...(params.contractData.copaymentReceivedDate && !response.existing
                    ? [queryClient.invalidateQueries({ queryKey: clientKeys.all })]
                    : []),
            ]);
        },
    });
}

export function useEnqueueEformsignDocumentFinalization() {
    const queryClient = useQueryClient();

    return useMutation<
        EnqueueEformsignDocumentJobResponse,
        Error,
        FinalizeEformsignDocumentJobRequest
    >({
        mutationFn: (params) => eformsignApi.enqueueDocumentFinalization(params),
        onSuccess: async (_response, params) => {
            await invalidateDocumentJobQueries(queryClient, params.documentId);
            await queryClient.invalidateQueries({ queryKey: clientKeys.all });
        },
    });
}

export function useCancelDocumentJob() {
    const queryClient = useQueryClient();

    return useMutation<CancelEformsignDocumentJobResponse, Error, string>({
        networkMode: "always",
        mutationFn: (jobId) => eformsignApi.cancelDocumentJob(jobId),
        onSuccess: async () => {
            await invalidateDocumentJobQueries(queryClient);
        },
    });
}

export function useRetryDocumentJob() {
    const queryClient = useQueryClient();
    return useMutation<RetryEformsignDocumentJobResponse, Error, string>({
        networkMode: "always",
        mutationFn: (jobId) => eformsignApi.retryDocumentJob(jobId),
        onSuccess: async () => {
            await invalidateDocumentJobQueries(queryClient);
        },
    });
}

export function useConfirmContractNonDelivery() {
    const queryClient = useQueryClient();
    return useMutation<void, Error, { jobId: string; confirmation: ContractNonDeliveryConfirmation }>({
        networkMode: "always",
        mutationFn: ({ jobId, confirmation }) => eformsignApi.confirmContractNonDelivery(jobId, confirmation),
        onSuccess: async () => {
            await invalidateDocumentJobQueries(queryClient);
        },
    });
}
