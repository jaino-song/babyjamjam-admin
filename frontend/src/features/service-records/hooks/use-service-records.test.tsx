import { randomUUID } from "node:crypto";
import type { PropsWithChildren } from "react";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AxiosError, AxiosHeaders } from "axios";

import { api } from "@/lib/api/client";
import { useSendServiceRecordLink } from "./use-service-records";

jest.mock("@/lib/api/client", () => ({ api: { post: jest.fn() } }));

const originalRandomUUID = Object.getOwnPropertyDescriptor(globalThis.crypto, "randomUUID");
beforeAll(() => Object.defineProperty(globalThis.crypto, "randomUUID", { configurable: true, value: randomUUID }));
afterAll(() => {
    if (originalRandomUUID) Object.defineProperty(globalThis.crypto, "randomUUID", originalRandomUUID);
    else Reflect.deleteProperty(globalThis.crypto, "randomUUID");
});

it("reuses the send request ID after a lost response and replaces it after a 4xx", async () => {
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const wrapper = ({ children }: PropsWithChildren) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const employeeId = 32;
    const member = { caseId: "10000000-0000-4000-8000-000000000002", assignmentVersion: 7 };
    const input = { clientId: 13, scheduleId: 11, target: { employeeId, members: [member] } };
    const preparedMember = { ...member, preparedLinkToken: "test-prepared-link" };
    const sendBody = { employeeId, members: [preparedMember] };
    const sendPath = "/admin/service-records/schedules/11/send-link";
    const url = "https://desktop.test/service-record/second";
    const prepared = {
        data: {
            kind: "group", employeeId, previewContent: `둘째 아기 제공기록지\n${url}`,
            members: [{ ...preparedMember, serviceRecordUrl: url }],
        },
    };
    const config = { method: "post", url: sendPath, headers: new AxiosHeaders() };
    const networkError = new AxiosError("Network Error", AxiosError.ERR_NETWORK, config);
    const badRequest = new AxiosError("Request failed with status code 400", AxiosError.ERR_BAD_REQUEST, config, undefined, {
        status: 400, statusText: "Bad Request", headers: {}, config, data: {},
    });
    const sent = { ok: true, jobId: "test-job", status: "sent", scheduledFor: "2026-12-22T00:00:00Z" };
    const post = jest.mocked(api.post);
    post.mockResolvedValueOnce(prepared).mockRejectedValueOnce(networkError)
        .mockResolvedValueOnce(prepared).mockRejectedValueOnce(badRequest)
        .mockResolvedValueOnce(prepared).mockResolvedValueOnce({ data: sent });

    const { result, unmount } = renderHook(useSendServiceRecordLink, { wrapper });
    try {
        await act(async () => {
            await expect(result.current.mutateAsync(input)).rejects.toBe(networkError);
        });
        await act(async () => {
            await expect(result.current.mutateAsync(input)).rejects.toBe(badRequest);
        });
        await act(async () => {
            await expect(result.current.mutateAsync(input)).resolves.toEqual(sent);
        });

        const sends = post.mock.calls.filter(([path]) => path === sendPath);
        const firstBody = sends[0]?.[1] as { requestId?: string } | undefined;
        const firstRequestId = firstBody?.requestId;
        const uuidV4 = expect.stringMatching(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i);
        expect(sends).toStrictEqual([
            [sendPath, { ...sendBody, requestId: uuidV4 }],
            [sendPath, { ...sendBody, requestId: firstRequestId }],
            [sendPath, { ...sendBody, requestId: uuidV4 }],
        ]);
        expect(sends[2][1]).not.toMatchObject({ requestId: firstRequestId });
    } finally {
        unmount();
        queryClient.clear();
    }
});
