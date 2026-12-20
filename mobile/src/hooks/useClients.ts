"use client";

import { useQuery, useMutation, useQueryClient, type QueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useCallback } from "react";

import { api } from "@/lib/api/client";
import { acknowledgeDashboardDueEdit, confirmClientDeleted, invalidateDashboardAfterClientWrite } from "@/hooks/useDashboardDue";
import { messageTriggerKeys } from "@/features/message-triggers/hooks/keys";
import { employeeQueryKeys } from "@/hooks/useEmployees";
import { serviceRecordQueryKeys } from "@/hooks/useServiceRecords";
import {
    removeById,
    restoreQueries,
    snapshotAndTransformQueries,
    type QuerySnapshot,
} from "@/lib/query/optimistic-list-cache";
import type { 
    Client, 
    CreateClientDto, 
    UpdateClientDto, 
    PaginatedResponse 
} from "@/lib/client/types";

import { clientMutationKeys } from "./client-mutation-keys";

interface UseClientsOptions {
    refetchOnMount?: boolean | "always";
    staleTime?: number;
}

// Query keys - using factory pattern for proper invalidation
export const clientQueryKeys = {
    all: ["clients"] as const,
    lists: () => [...clientQueryKeys.all, "list"] as const,
    list: (page?: number, limit?: number, search?: string) => 
        [...clientQueryKeys.lists(), { page, limit, search }] as const,
    filtered: (filter: string) => [...clientQueryKeys.all, "filtered", filter] as const,
    details: () => [...clientQueryKeys.all, "detail"] as const,
    detail: (id: number) => [...clientQueryKeys.details(), id] as const,
};

function isValidClientId(id: number): boolean {
    return Number.isInteger(id) && id > 0;
}

export async function fetchClient(id: number): Promise<Client> {
    const { data } = await api.get(`/clients/${id}`);
    return data;
}

// Fetch all clients (paginated)
export function useClients(
    page: number = 1,
    limit: number = 10,
    search?: string,
    options: UseClientsOptions = {},
) {
    return useQuery<PaginatedResponse<Client>>({
        queryKey: clientQueryKeys.list(page, limit, search),
        queryFn: async () => {
            const params = new URLSearchParams();
            params.set("page", String(page));
            params.set("limit", String(limit));
            if (search) params.set("search", search);
            
            const { data } = await api.get(`/clients?${params.toString()}`);
            return data;
        },
        refetchOnMount: options.refetchOnMount,
        staleTime: options.staleTime ?? 1000 * 60 * 5, // 5 minutes
    });
}

// Fetch all clients (non-paginated, for dropdowns)
export function useAllClients() {
    return useQuery<Client[]>({
        queryKey: clientQueryKeys.all,
        queryFn: async () => {
            const { data } = await api.get("/clients");
            if (Array.isArray(data)) return data as Client[];
            if (data && typeof data === "object") {
                if (Array.isArray((data as Record<string, unknown>).data)) return (data as Record<string, unknown>).data as Client[];
                if (Array.isArray((data as Record<string, unknown>).items)) return (data as Record<string, unknown>).items as Client[];
            }
            throw new Error("Clients response shape is invalid");
        },
        staleTime: 1000 * 60 * 5,
    });
}

// Fetch single client by ID
type FreshClientResult = Omit<UseQueryResult<Client>, "data"> & { data: Client | undefined };

export function useClient(id: number): UseQueryResult<Client>;
export function useClient(id: number, options: { freshOnMount: true }): FreshClientResult;
export function useClient(id: number, options?: { freshOnMount: true }): FreshClientResult {
    const result = useQuery<Client>({
        queryKey: clientQueryKeys.detail(id),
        queryFn: () => fetchClient(id),
        enabled: isValidClientId(id),
        ...(options?.freshOnMount ? { refetchOnMount: "always", staleTime: 0 } as const : {}),
    });
    if (!options?.freshOnMount) return result;
    // The wizard snapshots a version for the lifetime of the form. A failed
    // refetch also changes isFetchedAfterMount, so never pair it with cached data.
    if (result.isFetchedAfterMount && result.isSuccess && !result.isFetching && !result.isPlaceholderData) return result;
    return { ...result, data: undefined };
}

// Fetch filtered clients
export function useFilteredClients(filter: string) {
    return useQuery<Client[]>({
        queryKey: clientQueryKeys.filtered(filter),
        queryFn: async () => {
            const { data } = await api.get(`/clients?filter=${filter}`);
            return data;
        },
        enabled: !!filter,
        staleTime: 1000 * 60,
    });
}

// Create client mutation
export function useCreateClient() {
    const queryClient = useQueryClient();

    return useMutation({
        mutationFn: async (
            request: CreateClientDto & { confirmedUnavailableEmployeeIds?: number[] },
        ) => {
            const { data } = await api.post("/clients", request);
            return data as Client;
        },
        onSuccess: () => {
            // Invalidate all client queries (lists + details) using prefix match
            queryClient.invalidateQueries({ queryKey: clientQueryKeys.all });
            // Dashboard summary counters derive from clients (review finding:
            // with staleTime 60s they otherwise show stale counts post-mutation).
            invalidateDashboardAfterClientWrite(queryClient);
        },
    });
}

// Update client mutation
export function useUpdateClient() {
    const queryClient = useQueryClient();

    const mutation = useMutation({
        mutationKey: clientMutationKeys.update(),
        mutationFn: async ({ id, dto }: { id: number; dto: UpdateClientDto }) => {
            const { data } = await api.patch(`/clients/${id}`, dto);
            return data as Client;
        },
        onSuccess: (_, variables) => {
            // Capture before invalidation can land post-commit data. The first
            // render that sees success may already be displaying that data.
            const sources = acknowledgeDashboardDueEdit(queryClient, variables);
            queryClient.invalidateQueries({ queryKey: messageTriggerKeys.upcoming() });
            queryClient.invalidateQueries({ queryKey: serviceRecordQueryKeys.clientOverview(variables.id) });
            // Invalidate all client queries (lists + details) using prefix match
            queryClient.invalidateQueries({ queryKey: clientQueryKeys.all });
            // Also explicitly invalidate the specific detail query
            queryClient.invalidateQueries({ 
                queryKey: clientQueryKeys.detail(variables.id) 
            });
            invalidateDashboardAfterClientWrite(queryClient, sources);
        },
    });

    // Give each mutation its own WeakMap key even if callers reuse the input object.
    const { mutate, mutateAsync } = mutation;
    const submit = useCallback<typeof mutate>((variables, options) => mutate({ ...variables }, options), [mutate]);
    const submitAsync = useCallback<typeof mutateAsync>(
        (variables, options) => mutateAsync({ ...variables }, options), [mutateAsync],
    );
    return { ...mutation, mutate: submit, mutateAsync: submitAsync };
}

const terminationDto = { serviceStatus: "terminated", confirmTermination: true } satisfies UpdateClientDto;

function invalidateClientQueries(queryClient: QueryClient, id?: number): void {
    void queryClient.invalidateQueries({ queryKey: clientQueryKeys.all });
    if (id !== undefined) {
        void queryClient.invalidateQueries({ queryKey: clientQueryKeys.detail(id) });
    }
}

export function invalidateClientTermination(
    queryClient: QueryClient,
    id?: number,
    sources?: ReturnType<typeof acknowledgeDashboardDueEdit>,
): void {
    invalidateClientQueries(queryClient, id);
    void queryClient.invalidateQueries({ queryKey: employeeQueryKeys.all });
    void queryClient.invalidateQueries({
        queryKey: id === undefined ? serviceRecordQueryKeys.clientOverviews() : serviceRecordQueryKeys.clientOverview(id),
    });
    void queryClient.invalidateQueries({ queryKey: messageTriggerKeys.all });
    void queryClient.invalidateQueries({ queryKey: ["messages", "logs"] });
    invalidateDashboardAfterClientWrite(queryClient, sources);
}

export function useTerminateClient() {
    const queryClient = useQueryClient();

    const refreshAfterStale = useCallback((id: number) => {
        invalidateClientQueries(queryClient, id);
    }, [queryClient]);

    const { mutateAsync, isPending } = useMutation({
        mutationKey: clientMutationKeys.update(),
        mutationFn: async (id: number) => {
            const { data } = await api.patch<Client>(`/clients/${id}`, terminationDto);
            return data;
        },
        onSuccess: (_, id) => {
            const sources = acknowledgeDashboardDueEdit(queryClient, { id, dto: terminationDto });
            invalidateClientTermination(queryClient, id, sources);
        },
    });

    return { mutateAsync, isPending, refreshAfterStale };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null;

const isPaginatedClientResponse = (value: unknown): value is PaginatedResponse<Client> =>
    isRecord(value) && Array.isArray(value.data);

// Removes a client from a cached list, adjusting counts only when the client was
// actually present. Covers the plain all-clients array, the paginated list keys
// and the `useInfiniteClients` all-pages aggregate (an ordinary paginated
// response, not TanStack `InfiniteData`). Unknown shapes pass through unchanged.
const removeClientFromCacheData = (currentData: unknown, id: number): unknown => {
    if (!currentData) return currentData;

    if (Array.isArray(currentData)) {
        return removeById(currentData as Client[], id);
    }

    if (isPaginatedClientResponse(currentData)) {
        const data = removeById(currentData.data, id);
        if (data === currentData.data) return currentData;

        const total = Math.max(0, currentData.total - 1);
        return {
            ...currentData,
            data,
            total,
            totalPages:
                currentData.limit > 0 ? Math.ceil(total / currentData.limit) : currentData.totalPages,
        };
    }

    return currentData;
};

export function useDeleteClient() {
    const queryClient = useQueryClient();

    return useMutation<void, Error, number, { previous: QuerySnapshot }>({
        mutationKey: clientMutationKeys.delete(),
        mutationFn: async (id: number) => {
            await api.delete(`/clients/${id}`);
        },
        onMutate: async (id) => {
            // Covers the exact all-clients array, paginated lists, the all-pages
            // aggregate and filtered arrays, while excluding detail caches.
            const previous = await snapshotAndTransformQueries(
                queryClient,
                {
                    queryKey: clientQueryKeys.all,
                    predicate: (query) => query.queryKey[1] !== "detail",
                },
                (current) => removeClientFromCacheData(current, id),
            );
            return { previous };
        },
        onError: (_error, _id, context) => {
            if (context?.previous) restoreQueries(queryClient, context.previous);
        },
        onSuccess: (_data, id) => {
            // Keep the row hidden before the mutation stops being pending.
            confirmClientDeleted(queryClient, id);
        },
        onSettled: () => {
            queryClient.invalidateQueries({ queryKey: clientQueryKeys.all });
            invalidateDashboardAfterClientWrite(queryClient);
            // Backend client deletion also cancels that client's pending jobs.
            queryClient.invalidateQueries({ queryKey: messageTriggerKeys.upcoming() });
        },
    });
}
