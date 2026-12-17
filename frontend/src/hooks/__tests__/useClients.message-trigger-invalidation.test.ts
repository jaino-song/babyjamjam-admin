import { useMutation, useQueryClient } from "@tanstack/react-query";

import { messageTriggerKeys } from "@/features/message-triggers/hooks/keys";
import { serviceRecordKeys } from "@/features/service-records/hooks/keys";
import { api } from "@/lib/api/client";
import { dashboardQueryKeys } from "@/hooks/dashboard-due-keys";
import { employeeQueryKeys } from "@/hooks/useEmployees";
import { clientQueryKeys, useCreateClient, useTerminateClient, useUpdateClient } from "../useClients";

jest.mock("@/lib/api/client", () => ({ api: { patch: jest.fn() } }));

jest.mock("@tanstack/react-query", () => ({
    useMutation: jest.fn((options) => options),
    useQuery: jest.fn(),
    useInfiniteQuery: jest.fn(),
    useQueryClient: jest.fn(),
}));

// Legacy hooks must refresh the 알림 발송 목록 right away, like the features/clients ones do.
describe("legacy client mutation message job invalidation", () => {
    const invalidateQueries = jest.fn();
    const setQueriesData = jest.fn();
    const setQueryData = jest.fn();

    beforeEach(() => {
        jest.clearAllMocks();
        (useMutation as jest.Mock).mockImplementation((options) => options);
        (useQueryClient as jest.Mock).mockReturnValue({
            getQueryCache: () => ({ findAll: () => [] }),
            invalidateQueries,
            setQueriesData,
            setQueryData,
        });
    });

    it("invalidates upcoming jobs after creating a client", async () => {
        const mutation = useCreateClient() as unknown as { onSuccess: () => Promise<void> };

        await mutation.onSuccess();

        expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: clientQueryKeys.all });
        expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: messageTriggerKeys.upcoming() });
    });

    it("invalidates upcoming jobs after updating a client", async () => {
        const mutation = useUpdateClient() as unknown as {
            onSuccess: (client: { id: number }, variables: { id: number; dto: object }) => Promise<void>;
        };

        await mutation.onSuccess({ id: 42 }, { id: 42, dto: {} });

        expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: clientQueryKeys.all });
        expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: messageTriggerKeys.upcoming() });
        expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: serviceRecordKeys.clientOverview(42) });
        expect(invalidateQueries).not.toHaveBeenCalledWith({ queryKey: employeeQueryKeys.all });
    });

    it("sends the status-only termination and invalidates every affected view", async () => {
        const client = { id: 42, serviceStatus: "terminated" };
        jest.mocked(api.patch).mockResolvedValue({ data: client });
        const mutation = useTerminateClient() as unknown as {
            mutationFn: (id: number) => Promise<typeof client>;
            onSuccess: (updated: typeof client, id: number) => Promise<void>;
        };

        const updated = await mutation.mutationFn(42);
        expect(api.patch).toHaveBeenCalledTimes(1);
        expect(api.patch).toHaveBeenCalledWith("/clients/42", {
            serviceStatus: "terminated",
            confirmTermination: true,
        });
        expect(updated).toEqual(client);
        await mutation.onSuccess(updated, 42);

        expect(invalidateQueries.mock.calls).toEqual(expect.arrayContaining([
            [{ queryKey: clientQueryKeys.all }],
            [{ queryKey: employeeQueryKeys.all }],
            [{ queryKey: serviceRecordKeys.clientOverview(42) }],
            [{ queryKey: messageTriggerKeys.all }],
            [{ queryKey: dashboardQueryKeys.overviewAll() }],
            [{ queryKey: ["dashboard"] }, { cancelRefetch: false }],
        ]));
    });

    it.each([{ primaryEmployeeId: 9 }, { primaryEmployeeId: null }, { secondaryEmployeeId: 9 }, { secondaryEmployeeId: null }])(
        "invalidates employee views when assignment fields are supplied: %j", async (dto) => {
            const mutation = useUpdateClient() as unknown as {
                onSuccess: (client: { id: number }, variables: { id: number; dto: object }) => Promise<void>;
            };

            await mutation.onSuccess({ id: 42 }, { id: 42, dto });

            expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: employeeQueryKeys.all });
        },
    );
});
