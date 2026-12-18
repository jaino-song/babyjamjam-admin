import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { api } from "@/lib/api/client";
import { useTerminateClient } from "../useClients";

jest.mock("@/lib/api/client", () => ({ api: { patch: jest.fn() } }));

function setup() {
    const queryClient = new QueryClient();
    const invalidate = jest.spyOn(queryClient, "invalidateQueries");
    const { result } = renderHook(useTerminateClient, {
        wrapper: ({ children }: { children: ReactNode }) => (
            <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        ),
    });
    return { result, invalidate };
}

beforeEach(() => { jest.mocked(api.patch).mockReset(); });

it("writes only the confirmed status and refreshes all affected query keys", async () => {
    const updated = { id: 77, serviceStatus: "terminated" };
    jest.mocked(api.patch).mockResolvedValueOnce({ data: updated });
    const { result, invalidate } = setup();

    await act(async () => { await expect(result.current.mutateAsync(77)).resolves.toEqual(updated); });

    expect(api.patch).toHaveBeenCalledTimes(1);
    expect(api.patch).toHaveBeenCalledWith("/clients/77", { serviceStatus: "terminated", confirmTermination: true });
    for (const queryKey of [
        ["clients"], ["clients", "detail", 77], ["employees"], ["service-records", "client-overview", 77],
        ["message-triggers"], ["messages", "logs"], ["dashboard", "due"],
    ]) {
        expect(invalidate).toHaveBeenCalledWith({ queryKey });
    }
});

it("refreshes client queries after a stale preview without sending a write", () => {
    const { result, invalidate } = setup();

    act(() => { result.current.refreshAfterStale(77); });

    expect(invalidate.mock.calls).toEqual([
        [{ queryKey: ["clients"] }],
        [{ queryKey: ["clients", "detail", 77] }],
    ]);
    expect(api.patch).not.toHaveBeenCalled();
});
