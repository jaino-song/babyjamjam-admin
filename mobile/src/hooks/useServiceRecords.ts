"use client";

import { useRef } from "react";
import { SERVICE_RECORD_BUNDLE_TOKEN_PREFIX } from "@babyjamjam/shared/message/service-record-links";
import { beginServiceRecordSendAttempt, preparedServiceRecordMembers, type ServiceRecordSendAttempt } from "@babyjamjam/shared/utils";
import type { ResetServiceRecordLinkRequest } from "@babyjamjam/shared/types/service-record";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { clientQueryKeys } from "@/hooks/useClients";
import { dashboardQueryKeys } from "@/hooks/useDashboardDue";
import { api } from "@/lib/api/client";
import type {
    PrepareServiceRecordLinkResponse,
    ResetServiceRecordLinkResponse,
    SendServiceRecordLinkResponse,
    ServiceRecordOverview,
} from "@babyjamjam/shared/types/service-record";

export const serviceRecordQueryKeys = {
    all: ["service-records"] as const,
    clientOverviews: () => [...serviceRecordQueryKeys.all, "client-overview"] as const,
    clientOverview: (clientId: number | null, caseId?: string) =>
        [...serviceRecordQueryKeys.clientOverviews(), clientId ?? "none", ...(caseId ? [caseId] : [])] as const,
};

function isValidClientId(clientId: number | null): clientId is number {
    return Number.isInteger(clientId) && clientId !== null && clientId > 0;
}

function withCaseId(path: string, caseId?: string): string {
    return caseId === undefined ? path : `${path}?caseId=${encodeURIComponent(caseId)}`;
}

export async function fetchClientServiceRecords(clientId: number, caseId?: string): Promise<ServiceRecordOverview> {
    const { data } = await api.get<ServiceRecordOverview>(withCaseId(`/admin/service-records/client/${clientId}`, caseId));
    return data;
}

export async function resetServiceRecordLink(
    scheduleId: number, request: ResetServiceRecordLinkRequest = {}, idempotencyKey?: string,
): Promise<ResetServiceRecordLinkResponse> {
    const path = `/admin/service-records/schedules/${scheduleId}/reset-link`;
    const { data } = idempotencyKey && "members" in request && request.members.length > 1
        ? await api.post<ResetServiceRecordLinkResponse>(path, request, { headers: { "Idempotency-Key": idempotencyKey } })
        : await api.post<ResetServiceRecordLinkResponse>(path, request);
    return data;
}

export function useClientServiceRecords(
    clientId: number | null,
    options: { enabled?: boolean; caseId?: string } = {},
) {
    return useQuery<ServiceRecordOverview>({
        queryKey: serviceRecordQueryKeys.clientOverview(clientId, options.caseId),
        queryFn: () => {
            if (!isValidClientId(clientId)) {
                throw new Error("clientId is required");
            }
            return fetchClientServiceRecords(clientId, options.caseId);
        },
        enabled: isValidClientId(clientId) && (options.enabled ?? true),
    });
}

type GroupLinkTarget = Extract<ResetServiceRecordLinkRequest, { members: unknown }>;
type GroupLinkPreview = Extract<PrepareServiceRecordLinkResponse, { kind: "group" }>;

class ServiceRecordPreviewChanged extends Error {
    constructor() { super("제공기록지 배정이 변경되었어요."); }
}

function validatedPreparedMembers(data: PrepareServiceRecordLinkResponse, target: GroupLinkTarget) {
    if (data?.kind !== "group" || typeof data.previewContent !== "string"
        || !Array.isArray(data.members) || !data.members.every((member) => member
            && typeof member.preparedLinkToken === "string" && typeof member.serviceRecordUrl === "string")) return;
    if (data.version !== 2 && (data.previewContent.includes(SERVICE_RECORD_BUNDLE_TOKEN_PREFIX)
        || data.members.some(({ preparedLinkToken, serviceRecordUrl }) =>
            preparedLinkToken.startsWith(SERVICE_RECORD_BUNDLE_TOKEN_PREFIX) || serviceRecordUrl.includes(SERVICE_RECORD_BUNDLE_TOKEN_PREFIX)))) return;
    return preparedServiceRecordMembers(data, target.employeeId, target.members);
}

export async function prepareServiceRecordGroupLink(scheduleId: number, target: GroupLinkTarget): Promise<GroupLinkPreview> {
    const { data } = await api.post<GroupLinkPreview>(
        `/admin/service-records/schedules/${scheduleId}/prepare-link`,
        { employeeId: target.employeeId, caseIds: target.members.map(({ caseId }) => caseId) },
    );
    if (!validatedPreparedMembers(data, target)) throw new ServiceRecordPreviewChanged();
    return data;
}

export function isAmbiguousServiceRecordLinkRequest(error: unknown): boolean {
    if (error instanceof ServiceRecordPreviewChanged) return false;
    const status = (error as { response?: { status?: number } } | null)?.response?.status;
    return status === undefined || (status >= 500 && status < 600);
}

export function useSendServiceRecordLink() {
    const queryClient = useQueryClient();
    const sendAttempt = useRef<ServiceRecordSendAttempt | null>(null);
    const attemptedPreview = useRef<{ scope: string; version: 1 | 2; bundleId?: string; url?: string } | null>(null);

    return useMutation({
        mutationFn: async ({ scheduleId, clientId, preparedLinkToken, caseId, target, preview }: {
            scheduleId: number;
            clientId?: number;
            preparedLinkToken?: string;
            caseId?: string;
            target?: GroupLinkTarget;
            preview?: GroupLinkPreview;
        }) => {
            if (target) {
                const scope = JSON.stringify([clientId, scheduleId, target.employeeId,
                    target.members.map(({ caseId, assignmentVersion }) => `${caseId}:${assignmentVersion}`).sort()]);
                if (scope !== attemptedPreview.current?.scope) sendAttempt.current = null;
                const data = preview ?? await prepareServiceRecordGroupLink(scheduleId, target);
                const members = validatedPreparedMembers(data, target);
                const previous = sendAttempt.current && attemptedPreview.current;
                if (!members) throw new ServiceRecordPreviewChanged();
                const version = data.version ?? 1;
                if (previous && (previous.version !== version
                    || (data.version === 2 && (previous.bundleId !== data.bundleId || previous.url !== data.serviceRecordUrl)))) {
                    throw new ServiceRecordPreviewChanged();
                }
                const send = beginServiceRecordSendAttempt(sendAttempt, scheduleId, target);
                attemptedPreview.current = {
                    scope, version, ...(data.version === 2 && { bundleId: data.bundleId, url: data.serviceRecordUrl }),
                };
                return send((requestId) => api.post<SendServiceRecordLinkResponse>(
                    `/admin/service-records/schedules/${scheduleId}/send-link`,
                    { employeeId: target.employeeId, members, requestId, ...(data.version === 2 && { version: 2 }) },
                )).then(({ data }) => data).finally(() => {
                    if (!sendAttempt.current) attemptedPreview.current = null;
                });
            }
            sendAttempt.current = null;
            attemptedPreview.current = null;
            return api.post<SendServiceRecordLinkResponse>(`/admin/service-records/schedules/${scheduleId}/send-link`, { ...(preparedLinkToken ? { preparedLinkToken } : {}), ...(caseId ? { caseId } : {}) }).then(({ data }) => data);
        },
        onSuccess: async (_, variables) => {
            if (Number.isInteger(variables.clientId) && variables.clientId !== undefined && variables.clientId > 0) {
                await queryClient.invalidateQueries({
                    queryKey: serviceRecordQueryKeys.clientOverview(variables.clientId),
                });
                return;
            }

            await queryClient.invalidateQueries({ queryKey: serviceRecordQueryKeys.all });
        },
    });
}

export function useKeepPeriodMismatch() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ clientId, sessionIndexes, caseId }: { clientId: number; sessionIndexes: number[]; caseId?: string }) => {
            const { data } = await api.post<{ keptSessionIndexes: number[] }>(
                withCaseId(`/admin/service-records/client/${clientId}/period-mismatch/keep`, caseId),
                { sessionIndexes },
            );
            return data;
        },
        onSuccess: async (_, { clientId }) => {
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: serviceRecordQueryKeys.clientOverview(clientId) }),
                queryClient.invalidateQueries({ queryKey: clientQueryKeys.lists() }),
                queryClient.invalidateQueries({ queryKey: dashboardQueryKeys.dueAll() }),
            ]);
        },
    });
}

export function useFitPeriodMismatch() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ clientId, caseId }: { clientId: number; caseId?: string }) => {
            const { data } = await api.post<{ startDate: string | null; endDate: string | null }>(
                withCaseId(`/admin/service-records/client/${clientId}/period-mismatch/fit`, caseId),
                {},
            );
            return data;
        },
        onSuccess: async (_, { clientId }) => {
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: serviceRecordQueryKeys.clientOverview(clientId) }),
                queryClient.invalidateQueries({ queryKey: clientQueryKeys.detail(clientId) }),
                queryClient.invalidateQueries({ queryKey: clientQueryKeys.lists() }),
                queryClient.invalidateQueries({ queryKey: dashboardQueryKeys.dueAll() }),
            ]);
        },
    });
}
