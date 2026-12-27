import { randomUUID } from "node:crypto";
import type { PropsWithChildren } from "react";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AxiosError, AxiosHeaders } from "axios";

import { api } from "@/lib/api/client";
import { clientQueryKeys } from "@/hooks/useClients";
import { dashboardQueryKeys } from "@/hooks/useDashboardDue";
import { resetServiceRecordLink, serviceRecordQueryKeys, useFitPeriodMismatch, useKeepPeriodMismatch, useSendServiceRecordLink } from "../useServiceRecords";

jest.mock("@/lib/api/client", () => ({ api: { post: jest.fn() } }));

function setup() {
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false }, queries: { retry: false } } });
    const invalidate = jest.spyOn(queryClient, "invalidateQueries").mockResolvedValue();
    function Wrapper({ children }: PropsWithChildren) {
        return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
    }
    return { queryClient, invalidate, wrapper: Wrapper };
}

const originalRandomUUID = Object.getOwnPropertyDescriptor(globalThis.crypto, "randomUUID");
beforeAll(() => Object.defineProperty(globalThis.crypto, "randomUUID", { configurable: true, value: randomUUID }));
afterAll(() => {
    if (originalRandomUUID) Object.defineProperty(globalThis.crypto, "randomUUID", originalRandomUUID);
    else Reflect.deleteProperty(globalThis.crypto, "randomUUID");
});
beforeEach(() => jest.clearAllMocks());

it("keeps the requested indexes and awaits the overview refresh", async () => {
    const { queryClient, invalidate, wrapper } = setup();
    const response = { keptSessionIndexes: [1, 3] };
    jest.mocked(api.post).mockResolvedValue({ data: response });
    let finishRefresh!: () => void;
    invalidate.mockReturnValue(new Promise<void>((resolve) => { finishRefresh = resolve; }));
    const { result } = renderHook(() => useKeepPeriodMismatch(), { wrapper });
    let settled = false;
    let mutation!: Promise<unknown>;
    await act(async () => {
        mutation = result.current.mutateAsync({ clientId: 12, sessionIndexes: [1, 3] }).then((value) => { settled = true; return value; });
    });
    expect(api.post).toHaveBeenCalledWith("/admin/service-records/client/12/period-mismatch/keep", { sessionIndexes: [1, 3] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: serviceRecordQueryKeys.clientOverview(12) });
    expect(settled).toBe(false);
    await act(async () => { finishRefresh(); expect(await mutation).toEqual(response); });
    queryClient.clear();
});

it.each([true, false])("invalidates both list caches only after a successful keep (success: %s)", async (success) => {
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const listKey = [...clientQueryKeys.lists(), { scope: "all-pages", limit: 50 }];
    const dueKey = dashboardQueryKeys.due("2026-12-03");
    const flaggedClient = { id: 12, servicePeriodMismatch: true };
    queryClient.setQueryData(listKey, { data: [flaggedClient] });
    queryClient.setQueryData(dueKey, { rows: [flaggedClient] });
    const wrapper = ({ children }: PropsWithChildren) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const response = { keptSessionIndexes: [1] };
    const error = new Error("keep failed");
    if (success) jest.mocked(api.post).mockResolvedValueOnce({ data: response });
    else jest.mocked(api.post).mockRejectedValueOnce(error);
    const { result, unmount } = renderHook(useKeepPeriodMismatch, { wrapper });

    try {
        await act(async () => {
            const keep = result.current.mutateAsync({ clientId: 12, sessionIndexes: [1] });
            if (success) await expect(keep).resolves.toEqual(response);
            else await expect(keep).rejects.toBe(error);
        });
        expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(success);
        expect(queryClient.getQueryState(dueKey)?.isInvalidated).toBe(success);
    } finally {
        unmount();
        queryClient.clear();
    }
});

it("fits with an empty body, returns the period, and refreshes overview, client details, client lists, and dashboard due", async () => {
    const { queryClient, invalidate, wrapper } = setup();
    const response = { startDate: "2026-10-30", endDate: "2026-11-19" };
    jest.mocked(api.post).mockResolvedValue({ data: response });
    const { result } = renderHook(() => useFitPeriodMismatch(), { wrapper });
    await act(async () => { expect(await result.current.mutateAsync({ clientId: 12 })).toEqual(response); });
    expect(api.post).toHaveBeenCalledWith("/admin/service-records/client/12/period-mismatch/fit", {});
    expect(invalidate).toHaveBeenCalledWith({ queryKey: serviceRecordQueryKeys.clientOverview(12) });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: clientQueryKeys.detail(12) });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: clientQueryKeys.lists() });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["dashboard", "due"] });
    queryClient.clear();
});

it.each([useKeepPeriodMismatch, useFitPeriodMismatch])("propagates errors without invalidation", async (hook) => {
    const { queryClient, invalidate, wrapper } = setup();
    const error = new Error("failed");
    jest.mocked(api.post).mockRejectedValue(error);
    const { result } = renderHook(() => hook(), { wrapper });
    await act(async () => {
        await expect(result.current.mutateAsync({ clientId: 12, sessionIndexes: [1] })).rejects.toBe(error);
    });
    expect(invalidate).not.toHaveBeenCalled();
    queryClient.clear();
});

const secondCase = "10000000-0000-4000-8000-000000000002";
const member = { caseId: secondCase, assignmentVersion: 7 };
const target = { employeeId: 32, members: [member] };
const groupTarget = { ...target, members: [
    { caseId: "10000000-0000-4000-8000-000000000001", assignmentVersion: 3 }, member,
] };
const bundleToken = `efl_bundle__${"C".repeat(35)}`;
const bundleUrl = `https://mobile.test/service-record/${bundleToken}`;
const bundlePreview = {
    kind: "group", version: 2, employeeId: groupTarget.employeeId,
    bundleId: "20000000-0000-4000-8000-000000000001", householdBabyCount: 2,
    serviceRecordUrl: bundleUrl, buttonUrl: bundleUrl, previewContent: `첫째, 둘째 제공기록지\n${bundleUrl}`,
    members: groupTarget.members.map((member, index) => ({
        ...member, activeRank: index + 1, serviceRecordUrl: bundleUrl, preparedLinkToken: bundleToken,
    })),
};

it("sends the version 2 scope, URLs' shared token, and the same ID on an ambiguous retry", async () => {
    const { wrapper } = setup();
    const post = jest.mocked(api.post);
    post.mockResolvedValueOnce({ data: bundlePreview }).mockRejectedValueOnce(new Error("Network Error"))
        .mockResolvedValueOnce({ data: bundlePreview }).mockResolvedValueOnce({ data: { status: "sent" } });
    const { result } = renderHook(useSendServiceRecordLink, { wrapper });
    const input = { clientId: 13, scheduleId: 11, target: groupTarget };
    await act(async () => {
        await expect(result.current.mutateAsync(input)).rejects.toThrow("Network Error");
        await expect(result.current.mutateAsync(input)).resolves.toEqual({ status: "sent" });
    });
    const requestId = (post.mock.calls[1][1] as { requestId: string }).requestId;
    expect(requestId).toMatch(/^[\da-f-]{36}$/i);
    const prepare = ["/admin/service-records/schedules/11/prepare-link", {
        employeeId: groupTarget.employeeId, caseIds: groupTarget.members.map(({ caseId }) => caseId),
    }];
    const send = ["/admin/service-records/schedules/11/send-link", {
        employeeId: groupTarget.employeeId, version: 2, requestId,
        members: groupTarget.members.map((member) => ({ ...member, preparedLinkToken: bundleToken })),
    }];
    expect(post.mock.calls).toEqual([prepare, send, prepare, send]);
});

it.each([
    ["bundle ID", { bundleId: "20000000-0000-4000-8000-000000000002" }],
    ["bundle URL", { serviceRecordUrl: `https://other.mobile.test/service-record/${bundleToken}` }],
])("rejects a changed %s after an ambiguous version 2 send", async (_scenario, override) => {
    const { wrapper } = setup();
    const retryPreview = { ...bundlePreview, ...override };
    const { serviceRecordUrl } = retryPreview;
    const post = jest.mocked(api.post);
    post.mockResolvedValueOnce({ data: bundlePreview })
        .mockRejectedValueOnce(new Error("Network Error"))
        .mockResolvedValueOnce({ data: {
            ...retryPreview,
            buttonUrl: serviceRecordUrl,
            previewContent: `첫째, 둘째 제공기록지\n${serviceRecordUrl}`,
            members: retryPreview.members.map((member) => ({ ...member, serviceRecordUrl })),
        } });
    const { result } = renderHook(useSendServiceRecordLink, { wrapper });
    const input = { clientId: 13, scheduleId: 11, target: groupTarget };

    await act(async () => {
        await expect(result.current.mutateAsync(input)).rejects.toThrow("Network Error");
        await expect(result.current.mutateAsync(input)).rejects.toThrow("배정이 변경");
    });

    expect(post.mock.calls.map(([path]) => path)).toEqual([
        "/admin/service-records/schedules/11/prepare-link",
        "/admin/service-records/schedules/11/send-link",
        "/admin/service-records/schedules/11/prepare-link",
    ]);
});

it("preserves prepared v1 groups with distinct URLs and tokens", async () => {
    const { wrapper } = setup();
    const members = groupTarget.members.map((member, index) => ({
        ...member, serviceRecordUrl: `https://mobile.test/service-record/individual-${index}`,
        preparedLinkToken: `individual-${index}`,
    }));
    const post = jest.mocked(api.post);
    post.mockResolvedValueOnce({ data: { kind: "group", employeeId: groupTarget.employeeId,
        previewContent: members.map(({ serviceRecordUrl }) => serviceRecordUrl).join("\n"), members,
    } }).mockResolvedValueOnce({ data: { status: "sent" } });
    const { result } = renderHook(useSendServiceRecordLink, { wrapper });
    await act(async () => { await result.current.mutateAsync({ scheduleId: 11, target: groupTarget }); });
    expect(post).toHaveBeenLastCalledWith("/admin/service-records/schedules/11/send-link", {
        employeeId: groupTarget.employeeId, requestId: expect.any(String),
        members: members.map(({ caseId, assignmentVersion, preparedLinkToken }) => ({ caseId, assignmentVersion, preparedLinkToken })),
    });
});

it.each([
    ["different employee", { employeeId: 31 }],
    ["different assignment", { members: [{ ...bundlePreview.members[0], assignmentVersion: 8 }, bundlePreview.members[1]] }],
    ["different URL", { members: [{ ...bundlePreview.members[0], serviceRecordUrl: "https://mobile.test/other" }, bundlePreview.members[1]] }],
    ["different token", { members: [{ ...bundlePreview.members[0], preparedLinkToken: "old" }, bundlePreview.members[1]] }],
    ["extra URL", { previewContent: `${bundleUrl}\nhttps://mobile.test/other` }],
    ["wrong button URL", { buttonUrl: "https://mobile.test/other" }],
    ["wrong version", { version: 1 }],
    ["malformed preview", { members: [null, bundlePreview.members[1]] }],
])("rejects a bundle preview with %s before calling send", async (_scenario, override) => {
    const { wrapper } = setup();
    jest.mocked(api.post).mockResolvedValueOnce({ data: { ...bundlePreview, ...override } });
    const { result } = renderHook(useSendServiceRecordLink, { wrapper });
    await act(async () => {
        await expect(result.current.mutateAsync({ scheduleId: 11, target: groupTarget })).rejects.toThrow("배정이 변경");
    });
    expect(api.post).toHaveBeenCalledTimes(1);
});

it("prepares and sends only the selected second case and keeps its persisted version", async () => {
    const { wrapper } = setup();
    const url = "https://mobile.test/service-record/second";
    jest.mocked(api.post).mockResolvedValueOnce({
        data: {
            kind: "group", employeeId: 32, previewContent: `둘째 아기 제공기록지\n${url}`,
            members: [{ ...member, serviceRecordUrl: url, preparedLinkToken: "efl_second" }],
        },
    }).mockResolvedValueOnce({ data: { status: "sent" } });
    const { result } = renderHook(() => useSendServiceRecordLink(), { wrapper });
    await act(async () => {
        await result.current.mutateAsync({ clientId: 13, scheduleId: 11, target });
    });
    expect(jest.mocked(api.post).mock.calls).toEqual([
        ["/admin/service-records/schedules/11/prepare-link", { employeeId: 32, caseIds: [secondCase] }],
        ["/admin/service-records/schedules/11/send-link", { employeeId: 32, members: [{ ...member, preparedLinkToken: "efl_second" }], requestId: expect.stringMatching(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i) }],
    ]);
});

it("reuses the send request ID after a lost response and replaces it after a 4xx", async () => {
    const { queryClient, wrapper } = setup();
    const input = { clientId: 13, scheduleId: 11, target };
    const preparedMember = { ...member, preparedLinkToken: "efl_second" };
    const sendBody = { employeeId: target.employeeId, members: [preparedMember] };
    const sendPath = "/admin/service-records/schedules/11/send-link";
    const url = "https://mobile.test/service-record/second";
    const prepared = {
        data: {
            kind: "group", employeeId: target.employeeId, previewContent: `둘째 아기 제공기록지\n${url}`,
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

it("rejects a mismatched prepared case version and forwards the exact reset target", async () => {
    const { wrapper } = setup();
    jest.mocked(api.post).mockResolvedValueOnce({
        data: {
            kind: "group", employeeId: 32, previewContent: "https://mobile.test/service-record/second",
            members: [{ ...member, assignmentVersion: 6, serviceRecordUrl: "https://mobile.test/service-record/second", preparedLinkToken: "efl_old" }],
        },
    }).mockResolvedValueOnce({ data: { kind: "group", ...target } });
    const { result } = renderHook(() => useSendServiceRecordLink(), { wrapper });
    await act(async () => {
        await expect(result.current.mutateAsync({ clientId: 13, scheduleId: 11, target })).rejects.toThrow("배정이 변경");
    });
    expect(api.post).toHaveBeenCalledTimes(1);
    await resetServiceRecordLink(11, target);
    expect(api.post).toHaveBeenLastCalledWith("/admin/service-records/schedules/11/reset-link", target);
});
