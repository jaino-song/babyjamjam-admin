import { act, renderHook } from "@testing-library/react";
import type { ClientEndDateChangePreview, ServiceRecordEditPreviewView } from "@babyjamjam/shared/types/service-record";

import type { clientsApi } from "@/features/clients/api/clients.api";
import { useClientEndDateChange } from "../use-client-end-date-change";

type Request = ReturnType<typeof useClientEndDateChange>["request"];
type PreviewArgs = Parameters<typeof clientsApi.previewEndDateChange>;
type PreviewResponse = { data: ClientEndDateChangePreview };
const mockPreview = jest.fn<Promise<PreviewResponse>, PreviewArgs>();

jest.mock("@/features/clients/api/clients.api", () => ({
    clientsApi: { previewEndDateChange: (...args: PreviewArgs) => mockPreview(...args) },
}));

const input = { clientId: 7, endDate: "2026-04-28", expectedEndDate: "2026-04-30", locale: "ko" } as const;
const period = {
    before: { startDate: "2026-04-03", endDate: input.expectedEndDate },
    after: { startDate: "2026-04-03", endDate: input.endDate },
};
const refusal = {
    code: "SUBMITTED_SESSION",
    title: "제출된 회차의 날짜보다 이전으로 수정할 수 없어요",
    detail: "종료일은 마지막으로 제출된 회차 날짜이거나 그 이후여야 해요.",
};
const refusalMessage = "제출된 회차의 날짜보다 이전으로 수정할 수 없어요. 종료일은 마지막으로 제출된 회차 날짜이거나 그 이후여야 해요.";
const blockedPreview: ServiceRecordEditPreviewView = {
    requiredSessionCount: 20,
    before: { ...period.before, sessions: [] },
    after: { ...period.after, sessions: [] },
    contentChanges: { headerChanged: false, changedSessionIndexes: [] },
    impactedAssignments: [],
    blockingReasons: [
        { code: "NON_SERVICE_DAY", message: "Not a service day" },
        { code: "NON_SERVICE_DAY", message: "Another non-service day" },
    ],
    signatureMetadata: { treatment: "preserve_existing", evidence: "observed", sessions: [] },
    documentScope: {
        evidence: "observed",
        serviceRecordSnapshot: { documentIds: [], snapshotVersion: null, chunks: [] },
        currentRevision: { id: null, revisionNumber: null, formVersion: null },
        form: { version: null },
        contract: { currentDocumentId: null, stage: null },
    },
};

function answer(kind: ClientEndDateChangePreview["kind"], overrides?: Partial<ClientEndDateChangePreview>): ClientEndDateChangePreview {
    const confirmable = kind !== "REFUSED" && kind !== "NONE";
    return {
        kind, period,
        decisionKey: confirmable ? "k" : null,
        sessionCount: confirmable ? 20 : null,
        refusal: kind === "REFUSED" ? refusal : null,
        preview: null,
        ...overrides,
    };
}

function deferResponse() {
    let resolve!: (response: PreviewResponse) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<PreviewResponse>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

function begin(request: Request, params: Parameters<Request>[0] = input) {
    let outcome!: ReturnType<Request>;
    act(() => { outcome = request(params); });
    return outcome;
}

async function finish(outcome: ReturnType<Request>) {
    await act(async () => { await outcome; });
    return outcome;
}

describe("useClientEndDateChange", () => {
    beforeEach(() => { mockPreview.mockReset(); });

    it("returns none without opening the modal", async () => {
        mockPreview.mockResolvedValueOnce({ data: answer("NONE") });
        const { result } = renderHook(useClientEndDateChange);

        expect(await finish(begin(result.current.request))).toEqual({ status: "none" });
        expect(mockPreview).toHaveBeenCalledWith(7, { endDate: input.endDate, expectedEndDate: input.expectedEndDate });
        expect(result.current.pending).toBeNull();
        expect(result.current.takeDecision()).toBeNull();
    });

    it.each(["SLIDE", "TRIM", "EXTEND"] as const)("holds the %s answer and lets the caller take it once", async (kind) => {
        const data = answer(kind);
        mockPreview.mockResolvedValueOnce({ data });
        const { result } = renderHook(useClientEndDateChange);

        expect(await finish(begin(result.current.request))).toEqual({ status: "pending" });
        expect(result.current.pending).toEqual({ endDate: input.endDate, answer: data });
        act(() => {
            expect(result.current.takeDecision()).toEqual({ kind, decisionKey: "k", endDate: input.endDate });
            expect(result.current.takeDecision()).toBeNull();
        });
        expect(result.current.pending).toBeNull();
    });

    it("returns the refused title and detail without a preview", async () => {
        mockPreview.mockResolvedValueOnce({ data: answer("REFUSED") });
        const { result } = renderHook(useClientEndDateChange);

        expect(await finish(begin(result.current.request))).toEqual({ status: "refused", message: refusalMessage });
        expect(result.current.pending).toBeNull();
    });

    it("appends the translated blocking reason once when the preview repeats it", async () => {
        mockPreview.mockResolvedValueOnce({ data: answer("REFUSED", { preview: blockedPreview }) });
        const { result } = renderHook(useClientEndDateChange);

        expect(await finish(begin(result.current.request))).toEqual({
            status: "refused", message: `${refusalMessage} 서비스일이 아닌 날이 포함돼 있어요`,
        });
        expect(result.current.pending).toBeNull();
    });

    it("distinguishes a preview request failure and checks only while the request is in flight", async () => {
        const preview = deferResponse();
        const error = new Error("network");
        mockPreview.mockReturnValueOnce(preview.promise);
        const { result } = renderHook(useClientEndDateChange);
        expect(result.current.isChecking).toBe(false);

        const outcome = begin(result.current.request);
        expect(result.current.isChecking).toBe(true);
        preview.reject(error);

        expect(await finish(outcome)).toEqual({ status: "failed", reason: "preview", error });
        expect(result.current.isChecking).toBe(false);
        expect(result.current.pending).toBeNull();
    });

    it.each(["TRIM", "NONE"] as const)("reports the stale write cause on a %s retry and consumes it only once", async (kind) => {
        const cause = new Error("stale write");
        mockPreview.mockResolvedValueOnce({ data: answer(kind) }).mockResolvedValueOnce({ data: answer("TRIM") });
        const { result } = renderHook(useClientEndDateChange);
        result.current.markStale("k", cause);

        expect(await finish(begin(result.current.request))).toEqual({ status: "failed", reason: "stale", error: cause });
        expect(result.current.pending).toBeNull();
        expect(await finish(begin(result.current.request))).toEqual({ status: "pending" });
    });

    it("accepts a fresh decision key after a stale write", async () => {
        mockPreview.mockResolvedValueOnce({ data: answer("TRIM", { decisionKey: "new-key" }) });
        const { result } = renderHook(useClientEndDateChange);
        result.current.markStale("k", new Error("stale write"));

        expect(await finish(begin(result.current.request))).toEqual({ status: "pending" });
        expect(result.current.pending?.answer.decisionKey).toBe("new-key");
    });

    it.each(["SLIDE", "NONE", "REFUSED"] as const)("supersedes a %s answer for a draft that is no longer current", async (kind) => {
        const preview = deferResponse();
        mockPreview.mockReturnValueOnce(preview.promise);
        const { result } = renderHook(useClientEndDateChange);

        const outcome = begin(result.current.request, { ...input, isCurrent: () => false });
        expect(result.current.isChecking).toBe(true);
        preview.resolve({ data: answer(kind) });

        expect(await finish(outcome)).toEqual({ status: "superseded" });
        expect(result.current.pending).toBeNull();
        expect(result.current.isChecking).toBe(false);
    });

    it("supersedes a rejected preview for a draft that is no longer current", async () => {
        const preview = deferResponse();
        mockPreview.mockReturnValueOnce(preview.promise);
        const { result } = renderHook(useClientEndDateChange);

        const outcome = begin(result.current.request, { ...input, isCurrent: () => false });
        preview.reject(new Error("network"));

        expect(await finish(outcome)).toEqual({ status: "superseded" });
        expect(result.current.pending).toBeNull();
        expect(result.current.isChecking).toBe(false);
    });

    it("dismisses an in-flight preview immediately and ignores its answer", async () => {
        const preview = deferResponse();
        mockPreview.mockReturnValueOnce(preview.promise);
        const { result } = renderHook(useClientEndDateChange);

        const outcome = begin(result.current.request);
        expect(result.current.isChecking).toBe(true);
        act(() => { result.current.dismiss(); });
        expect(result.current.isChecking).toBe(false);

        preview.resolve({ data: answer("SLIDE") });
        expect(await finish(outcome)).toEqual({ status: "superseded" });
        expect(result.current.isChecking).toBe(false);
        expect(result.current.pending).toBeNull();
    });

    it("does not let an older rejection stop the newer in-flight preview", async () => {
        const first = deferResponse();
        const second = deferResponse();
        mockPreview.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
        const { result } = renderHook(useClientEndDateChange);

        const older = begin(result.current.request);
        const endDate = "2026-05-01";
        const newer = begin(result.current.request, { ...input, endDate });
        first.reject(new Error("first request failed"));
        expect(await finish(older)).toEqual({ status: "superseded" });
        expect(result.current.isChecking).toBe(true);
        expect(result.current.pending).toBeNull();

        const data = answer("EXTEND", { period: { ...period, after: { ...period.after, endDate } } });
        second.resolve({ data });
        expect(await finish(newer)).toEqual({ status: "pending" });
        expect(result.current.isChecking).toBe(false);
        expect(result.current.pending).toEqual({ endDate, answer: data });
    });

    it("does not let an older success replace an answer from the newer request", async () => {
        const first = deferResponse();
        const data = answer("TRIM");
        mockPreview.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ data });
        const { result } = renderHook(useClientEndDateChange);

        const older = begin(result.current.request);
        expect(await finish(begin(result.current.request))).toEqual({ status: "pending" });
        first.resolve({ data: answer("SLIDE") });

        expect(await finish(older)).toEqual({ status: "superseded" });
        expect(result.current.isChecking).toBe(false);
        expect(result.current.pending).toEqual({ endDate: input.endDate, answer: data });
    });

    it("supersedes a request that settles after unmount", async () => {
        const preview = deferResponse();
        mockPreview.mockReturnValueOnce(preview.promise);
        const { result, unmount } = renderHook(useClientEndDateChange);

        const outcome = begin(result.current.request);
        unmount();

        preview.resolve({ data: answer("SLIDE") });
        expect(await outcome).toEqual({ status: "superseded" });
    });
});
