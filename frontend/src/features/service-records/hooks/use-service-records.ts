"use client";

import { useEffect, useRef, useState } from "react";
import {
    beginServiceRecordSendAttempt,
    resetServiceRecordHousehold,
    serviceRecordHouseholdResetLinks,
    type ServiceRecordSendAttempt,
} from "@babyjamjam/shared/utils";
import type { ResetServiceRecordLinkRequest, ResetServiceRecordLinkResponse } from "@babyjamjam/shared/types/service-record";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { clientKeys } from "@/features/clients/hooks/keys";
import { getActiveBranchId, isBranchContextAligned, useActiveBranchId } from "@/features/system-templates/branch-context";
import { dashboardQueryKeys } from "@/hooks/useDashboardStats";

import { isIndividualServiceRecordLink, preparedServiceRecordGroup } from "../api/service-record-link-preparation";
import { serviceRecordHouseholdResetScope, type ServiceRecordHouseholdResetScope } from "../api/service-record-link-reset-scope";
import { serviceRecordsApi } from "../api/service-records.api";
import type {
    RetryServiceRecordDocumentInput,
    ServiceRecordCaregiverEditChangesResponse,
    ServiceRecordRevisionChangesResponse,
    ServiceRecordRevisionHistoryResponse,
    ServiceRecordOverview,
} from "../types";
import { serviceRecordKeys } from "./keys";

export function useClientServiceRecords(
    clientId: number | null,
    options?: { enabled?: boolean; caseId?: string; branchId?: string | null; refreshOnFocus?: boolean },
) {
    const { caseId, branchId } = options ?? {};
    const isInScope = () => branchId === undefined || isBranchContextAligned(branchId);
    return useQuery<ServiceRecordOverview>({
        queryKey: serviceRecordKeys.clientOverview(clientId, caseId, branchId),
        queryFn: async () => {
            if (clientId === null) {
                throw new Error("clientId is required");
            }
            if (!isInScope()) throw new Error("Active branch changed");
            const { data } = await serviceRecordsApi.getClientOverview(clientId, ...(caseId ? [caseId] : []));
            if (!isInScope()) throw new Error("Active branch changed");
            return data;
        },
        enabled: clientId !== null && isInScope() && (options?.enabled ?? true),
        ...(options?.refreshOnFocus ? {
            staleTime: 0,
            refetchOnWindowFocus: "always",
            refetchOnReconnect: "always",
        } as const : {}),
    });
}

export function useClientServiceRecordRevisionHistory(
    clientId: number | null,
    options?: { enabled?: boolean; caseId?: string; branchId?: string | null },
) {
    const { caseId, branchId } = options ?? {};
    const isInScope = () => branchId === undefined || isBranchContextAligned(branchId);
    return useQuery<ServiceRecordRevisionHistoryResponse>({
        queryKey: serviceRecordKeys.revisionHistory(clientId, caseId, branchId),
        queryFn: async () => {
            if (clientId === null) {
                throw new Error("clientId is required");
            }
            if (!isInScope()) throw new Error("Active branch changed");
            const { data } = await serviceRecordsApi.getClientRevisionHistory(clientId, ...(caseId ? [caseId] : []));
            if (!isInScope()) throw new Error("Active branch changed");
            return data;
        },
        enabled: clientId !== null && isInScope() && (options?.enabled ?? true),
        staleTime: 0,
        refetchOnWindowFocus: true,
        refetchOnReconnect: true,
    });
}

/** One revision's before -> after changes. Disabled until a revision is selected. */
export function useClientServiceRecordRevisionChanges(
    clientId: number | null,
    revisionId: string | null,
    options?: { enabled?: boolean; caseId?: string },
) {
    return useQuery<ServiceRecordRevisionChangesResponse>({
        queryKey: serviceRecordKeys.revisionChanges(clientId, revisionId, options?.caseId),
        queryFn: () => {
            if (clientId === null || revisionId === null) {
                throw new Error("clientId and revisionId are required");
            }
            return serviceRecordsApi.getClientRevisionChanges(clientId, revisionId, ...(options?.caseId ? [options.caseId] : [])).then((response) => response.data);
        },
        enabled: clientId !== null && revisionId !== null && (options?.enabled ?? true),
    });
}

/** One caregiver edit's before -> after changes. Disabled until an edit is selected. */
export function useClientServiceRecordCaregiverEditChanges(
    clientId: number | null,
    editId: string | null,
    options?: { enabled?: boolean; caseId?: string },
) {
    return useQuery<ServiceRecordCaregiverEditChangesResponse>({
        queryKey: serviceRecordKeys.caregiverEditChanges(clientId, editId, options?.caseId),
        queryFn: () => {
            if (clientId === null || editId === null) {
                throw new Error("clientId and editId are required");
            }
            return serviceRecordsApi.getClientCaregiverEditChanges(clientId, editId, ...(options?.caseId ? [options.caseId] : [])).then((response) => response.data);
        },
        enabled: clientId !== null && editId !== null && (options?.enabled ?? true),
    });
}

export function useRetryServiceRecordDocument() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: (input: RetryServiceRecordDocumentInput) =>
            serviceRecordsApi.retryRevisionDocument(input).then((response) => response.data),
        onSuccess: async () => {
            await queryClient.invalidateQueries({ queryKey: serviceRecordKeys.revisionHistories() });
            await queryClient.invalidateQueries({ queryKey: serviceRecordKeys.all });
        },
    });
}

export async function readServiceRecordHouseholdResetScope(clientId: number) {
    const { data } = await serviceRecordsApi.getClientOverview(clientId);
    return serviceRecordHouseholdResetScope(data);
}

export function useResetServiceRecordHousehold(clientId: number | null = null) {
    const queryClient = useQueryClient();
    const branchId = useActiveBranchId();
    const [loaded, setLoaded] = useState<{ clientId: number; branchId: string | null; scope?: ServiceRecordHouseholdResetScope } | null>(null);
    const isLoaded = loaded?.clientId === clientId && loaded.branchId === branchId;
    const review = { loading: clientId !== null && !isLoaded, scope: isLoaded ? loaded.scope : undefined };
    useEffect(() => {
        if (clientId === null) return;
        let cancelled = false;
        void readServiceRecordHouseholdResetScope(clientId).then((scope) => {
            if (!cancelled) setLoaded({ clientId, branchId, scope });
        }).catch(() => {
            if (!cancelled) setLoaded({ clientId, branchId });
        });
        return () => { cancelled = true; };
    }, [clientId, branchId]);
    const attempt = useRef<{
        scope: string;
        requests: Map<string, { key?: string; result?: ResetServiceRecordLinkResponse }>;
    } | null>(null);

    const reset = async (clientId: number, confirmed: ServiceRecordHouseholdResetScope) => {
        if (!confirmed.plan.requests.length) return;
        const branchId = getActiveBranchId();
        const current = await readServiceRecordHouseholdResetScope(clientId);
        if (getActiveBranchId() !== branchId || current.key !== confirmed.key) {
            attempt.current = null;
            return;
        }

        const scope = JSON.stringify([branchId, clientId, confirmed.key]);
        const active = attempt.current?.scope === scope ? attempt.current : { scope, requests: new Map() };
        attempt.current = active;

        try {
            const result = await resetServiceRecordHousehold(confirmed.plan, async (scheduleId, request) => {
                const groupId = `${scheduleId}:${"employeeId" in request ? request.employeeId : "legacy"}`;
                const previous = active.requests.get(groupId);
                if (previous?.result) return previous.result;
                const multi = "members" in request && request.members.length > 1;
                const key = multi ? previous?.key ?? crypto.randomUUID() : undefined;
                active.requests.set(groupId, { key });
                const { data } = key
                    ? await serviceRecordsApi.resetLink(scheduleId, request, key)
                    : await serviceRecordsApi.resetLink(scheduleId, request);

                const target = confirmed.plan.requests.find((item) => item.request === request);
                const links = serviceRecordHouseholdResetLinks(data, request, target?.ranksByCaseId, target?.labelsByCaseId);
                if (!links) throw new Error("Unexpected service record reset target");
                if (data.kind === "group" && data.version === 2) {
                    const group = confirmed.groups.find((item) => item.scheduleId === scheduleId
                        && "employeeId" in item.request && "employeeId" in request && item.request.employeeId === request.employeeId);
                    if (!group?.babies || data.members.some(({ caseId, babyId }) =>
                        !group.babies?.some((baby) => baby.caseId === caseId && baby.babyId === babyId))) {
                        throw new Error("Unexpected service record reset target");
                    }
                } else if (links.some(({ url }) => !isIndividualServiceRecordLink(url))
                    || new Set(links.map(({ url }) => url)).size !== links.length) {
                    throw new Error("Unexpected service record reset target");
                }
                active.requests.set(groupId, { result: data });
                return data;
            });
            attempt.current = null;
            return result;
        } finally {
            void queryClient.invalidateQueries({ queryKey: serviceRecordKeys.clientOverview(clientId) });
        }
    };
    return {
        reset,
        review,
        discard: () => {
            attempt.current = null;
            setLoaded(null);
        },
    };
}

export function useSendServiceRecordLink() {
    const queryClient = useQueryClient();
    const sendAttempt = useRef<ServiceRecordSendAttempt | null>(null);

    return useMutation({
        mutationFn: async ({ scheduleId, preparedLinkToken, caseId, target }: {
            scheduleId: number;
            clientId?: number;
            preparedLinkToken?: string;
            caseId?: string;
            target?: Extract<ResetServiceRecordLinkRequest, { members: unknown }>;
        }) => {
            if (target) {
                const send = beginServiceRecordSendAttempt(sendAttempt, scheduleId, target);
                const { data } = await serviceRecordsApi.prepareLink(scheduleId, {
                    employeeId: target.employeeId, caseIds: target.members.map((member) => member.caseId),
                });
                const group = preparedServiceRecordGroup(data, target.employeeId, target.members);
                if (!group) throw new Error("제공기록지 배정이 변경되었어요.");
                return send((requestId) => serviceRecordsApi.sendLink(scheduleId, {
                    employeeId: target.employeeId, ...group, requestId,
                })).then(({ data }) => data);
            }
            sendAttempt.current = null;
            return serviceRecordsApi.sendLink(scheduleId, { ...(preparedLinkToken ? { preparedLinkToken } : {}), ...(caseId ? { caseId } : {}) }).then(({ data }) => data);
        },
        onSuccess: async (_, variables) => {
            if (variables.clientId !== undefined) {
                await queryClient.invalidateQueries({
                    queryKey: serviceRecordKeys.clientOverview(variables.clientId),
                });
                return;
            }

            await queryClient.invalidateQueries({ queryKey: serviceRecordKeys.all });
        },
    });
}

export function useKeepPeriodMismatch() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: ({ clientId, sessionIndexes, caseId }: { clientId: number; sessionIndexes: number[]; caseId?: string }) =>
            serviceRecordsApi.keepPeriodMismatch(clientId, sessionIndexes, ...(caseId ? [caseId] : [])).then((response) => response.data),
        onSuccess: async (_, { clientId }) => {
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: serviceRecordKeys.clientOverview(clientId) }),
                queryClient.invalidateQueries({ queryKey: clientKeys.lists() }),
                queryClient.invalidateQueries({ queryKey: dashboardQueryKeys.overviewAll() }),
            ]);
        },
    });
}

export function useFitPeriodMismatch() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: ({ clientId, caseId }: { clientId: number; caseId?: string }) =>
            serviceRecordsApi.fitPeriodMismatch(clientId, ...(caseId ? [caseId] : [])).then((response) => response.data),
        onSuccess: async (_, { clientId }) => {
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: serviceRecordKeys.clientOverview(clientId) }),
                queryClient.invalidateQueries({ queryKey: clientKeys.detail(clientId) }),
                queryClient.invalidateQueries({ queryKey: clientKeys.all }),
                queryClient.invalidateQueries({ queryKey: dashboardQueryKeys.overviewAll() }),
            ]);
        },
    });
}
