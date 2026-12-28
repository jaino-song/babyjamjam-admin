import { randomUUID } from "node:crypto";
import type { PropsWithChildren } from "react";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AxiosError, AxiosHeaders } from "axios";
import type { ResetServiceRecordLinkResponse } from "@babyjamjam/shared/types/service-record";

import { api } from "@/lib/api/client";
import { readServiceRecordHouseholdResetScope, useResetServiceRecordHousehold, useSendServiceRecordLink } from "./use-service-records";

jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn(), post: jest.fn() } }));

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

describe("useResetServiceRecordHousehold", () => {
    const get = jest.mocked(api.get);
    const post = jest.mocked(api.post);
    const clientId = 13;

    function renderReset() {
        const queryClient = new QueryClient();
        const invalidate = jest.spyOn(queryClient, "invalidateQueries");
        const wrapper = ({ children }: PropsWithChildren) => (
            <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        );
        const { result } = renderHook(useResetServiceRecordHousehold, { wrapper });
        return { reset: result.current.reset, invalidate };
    }

    beforeEach(() => {
        get.mockReset();
        post.mockReset();
    });

    it("invalidates the overview prefix after both caregivers finish when the second reset fails", async () => {
        const firstTarget = { caseId: "first", assignmentVersion: 3 };
        const secondTarget = { caseId: "second", assignmentVersion: 7 };
        get.mockResolvedValue({
            data: {
                assignments: [],
                cases: [firstTarget, secondTarget].map(({ caseId, assignmentVersion }, index) => ({
                    caseId, rank: index + 1, babyCount: 2, retired: false, status: "IN_PROGRESS",
                    linkAssignments: [{ scheduleId: 51, employeeId: 31 + index, assignmentVersion }],
                })),
            },
        });
        let finishFirst!: () => void;
        const firstResponse = new Promise((resolve) => {
            finishFirst = () => resolve({
                data: {
                    kind: "group", employeeId: 31,
                    members: [{ ...firstTarget, activeRank: 1, serviceRecordUrl: "https://desktop.test/first" }],
                },
            });
        });
        const failure = new Error("second reset failed");
        post.mockReturnValueOnce(firstResponse).mockRejectedValueOnce(failure);
        const { reset, invalidate } = renderReset();

        const scope = await readServiceRecordHouseholdResetScope(clientId);
        let rejection!: Promise<void>;
        await act(async () => {
            rejection = expect(reset(clientId, scope)).rejects.toBe(failure);
        });

        const resetPath = "/admin/service-records/schedules/51/reset-link";
        expect(post.mock.calls).toEqual([
            [resetPath, { employeeId: 31, members: [firstTarget] }],
            [resetPath, { employeeId: 32, members: [secondTarget] }],
        ]);
        expect(invalidate).not.toHaveBeenCalled();

        finishFirst();
        await rejection;
        expect(invalidate.mock.calls).toEqual([[{ queryKey: ["service-records", "client-overview", clientId] }]]);
    });

    it("does not invalidate the overview when there are no reset targets", async () => {
        get.mockResolvedValueOnce({ data: { assignments: [], cases: [] } });
        const { reset, invalidate } = renderReset();

        const scope = await readServiceRecordHouseholdResetScope(clientId);
        await expect(reset(clientId, scope)).resolves.toBeUndefined();
        expect(post).not.toHaveBeenCalled();
        expect(invalidate).not.toHaveBeenCalled();
    });

    it("does not invalidate the overview when the overview read fails", async () => {
        const failure = new Error("overview read failed");
        get.mockResolvedValueOnce({ data: { assignments: [{
            scheduleId: 51, employee: { id: 30 }, replaced: false,
        }] } }).mockRejectedValueOnce(failure);
        const { reset, invalidate } = renderReset();
        const scope = await readServiceRecordHouseholdResetScope(clientId);

        await expect(reset(clientId, scope)).rejects.toBe(failure);
        expect(post).not.toHaveBeenCalled();
        expect(invalidate).not.toHaveBeenCalled();
    });
    const token = `efl_bundle__${"A".repeat(35)}`;
    const serviceRecordUrl = `https://desktop.test/service-record/${token}`;
    const cases = [1, 2].map((rank) => ({
        caseId: `10000000-0000-4000-8000-00000000000${rank}`,
        babyId: `20000000-0000-4000-8000-00000000000${rank}`, rank, babyCount: 2, retired: false,
        assignees: [{ id: 31, name: "관리사" }],
        linkAssignments: [{ scheduleId: 51, employeeId: 31, assignmentVersion: rank }],
    }));
    const bundle = {
        kind: "group", version: 2, employeeId: 31,
        bundleId: "30000000-0000-4000-8000-000000000001", serviceRecordUrl,
        members: cases.map(({ caseId, babyId, rank }) => ({
            caseId, babyId, activeRank: rank, serviceRecordUrl, assignmentVersion: rank,
            expiresAt: "2026-12-31T00:00:00Z",
        })),
    } satisfies ResetServiceRecordLinkResponse;
    const individualGroup = {
        kind: "group", version: 1, employeeId: bundle.employeeId,
        members: bundle.members.map((member) => ({
            ...member, serviceRecordUrl: `https://desktop.test/service-record/baby-${member.activeRank}`,
        })),
    } satisfies ResetServiceRecordLinkResponse;

    it("reuses the multi reset key after a lost response and rotates it after a confirmed reset", async () => {
        get.mockResolvedValue({ data: { assignments: [], cases } });
        post.mockRejectedValueOnce(new Error("Network Error")).mockResolvedValue({ data: bundle });
        const scope = await readServiceRecordHouseholdResetScope(clientId);
        const { reset } = renderReset();

        await expect(reset(clientId, scope)).rejects.toThrow("Network Error");
        await expect(reset(clientId, scope)).resolves.toMatchObject({
            links: [{ url: serviceRecordUrl, activeRank: 1 }, { url: serviceRecordUrl, activeRank: 2 }],
        });
        await expect(reset(clientId, scope)).resolves.toBeDefined();

        const header = (index: number) => post.mock.calls[index][2]?.headers?.["Idempotency-Key"];
        expect(header(0)).toEqual(expect.stringMatching(/^[\da-f-]{36}$/));
        expect(header(1)).toBe(header(0));
        expect(header(2)).toEqual(expect.stringMatching(/^[\da-f-]{36}$/));
        expect(header(2)).not.toBe(header(0));
    });

    it("accepts a v1 reset response with a distinct URL for each baby", async () => {
        get.mockResolvedValue({ data: { assignments: [], cases } });
        post.mockResolvedValueOnce({ data: individualGroup });
        const scope = await readServiceRecordHouseholdResetScope(clientId);
        const { reset } = renderReset();

        await expect(reset(clientId, scope)).resolves.toMatchObject({
            links: individualGroup.members.map(({ activeRank, serviceRecordUrl }) => ({ activeRank, url: serviceRecordUrl })),
        });
    });

    it.each<{ name: string; response: ResetServiceRecordLinkResponse }>([
        {
            name: "a v2 reset response that has the right cases but different credentials",
            response: {
                ...bundle, members: [bundle.members[0], { ...bundle.members[1], serviceRecordUrl: "https://desktop.test/other" }],
            },
        },
        {
            name: "a v2 reset response that has the right cases but a baby outside the confirmed scope",
            response: {
                ...bundle,
                members: [bundle.members[0], { ...bundle.members[1], babyId: "20000000-0000-4000-8000-000000000003" }],
            },
        },
        {
            name: "a v1 reset response that repeats an individual URL for two babies",
            response: {
                ...individualGroup,
                members: individualGroup.members.map((member) => ({
                    ...member, serviceRecordUrl: individualGroup.members[0].serviceRecordUrl,
                })),
            },
        },
    ])("rejects $name", async ({ response }) => {
        get.mockResolvedValue({ data: { assignments: [], cases } });
        post.mockResolvedValueOnce({ data: response });
        const scope = await readServiceRecordHouseholdResetScope(clientId);
        const { reset } = renderReset();

        await expect(reset(clientId, scope)).rejects.toThrow("Unexpected service record reset target");
        expect(post).toHaveBeenCalledTimes(1);
    });

    it("requires fresh confirmation after replacement and sends no mutation against the stale scope", async () => {
        const replaced = { ...cases[1], linkAssignments: [{ scheduleId: 51, employeeId: 32, assignmentVersion: 7 }] };
        get.mockResolvedValueOnce({ data: { assignments: [], cases } })
            .mockResolvedValueOnce({ data: { assignments: [], cases: [cases[0], replaced] } });
        const scope = await readServiceRecordHouseholdResetScope(clientId);
        const { reset } = renderReset();

        await expect(reset(clientId, scope)).resolves.toBeUndefined();
        expect(post).not.toHaveBeenCalled();
    });

});
