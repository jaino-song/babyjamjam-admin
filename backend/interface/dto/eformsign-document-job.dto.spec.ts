import "reflect-metadata";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
    EformsignDocumentJobEntity,
    type EformsignDocumentJobProps,
} from "domain/entities/eformsign-document-job.entity";
import { toEformsignDocumentJobResponse } from "./eformsign-document-job.dto";

afterEach(() => jest.restoreAllMocks());

const job = (overrides: Partial<EformsignDocumentJobProps> = {}): EformsignDocumentJobEntity =>
    new EformsignDocumentJobEntity({
        id: "job-1", branchId: "branch-a", clientId: 7, documentId: "doc-1",
        jobType: "create_document", source: "staff", status: "processing",
        requestKey: "contract-create-1", activeKey: "create:branch-a:7",
        payload: { clientId: 7, contractData: { customerName: "고객" } },
        payloadFingerprint: "private-fingerprint", progressDetail: null, progressStep: "preparing", attempts: 1,
        nextAttemptAt: new Date("2026-11-03T00:00:00.000Z"), heartbeatAt: null,
        leaseToken: "private-lease", autoFinalizeOutcomeRecordedAt: null,
        autoFinalizeOutcomeAttempts: null, startedAt: null, completedAt: null,
        lastErrorCode: null, createdByUserId: "staff-private",
        createdAt: new Date("2026-11-02T00:00:00.000Z"),
        updatedAt: new Date("2026-11-03T00:00:00.000Z"), clientName: "고객",
        ...overrides,
    });

describe("toEformsignDocumentJobResponse display projection", () => {
    it.each([
        ["staff create", {}, "service_contract", "generate"],
        ["staff finalize", { jobType: "finalize_document", payload: { documentId: "doc-1" } }, "service_contract", "review"],
        ["scheduler finalize", { source: "auto_finalize", jobType: "finalize_document", payload: { documentId: "doc-1" } }, "service_contract", "review"],
        ["initial record generation needing manual review", {
            source: "auto_finalize", requestKey: "service-record-initial-finalization:1",
            payload: { kind: "service_record_revision", generationKind: "INITIAL_FINALIZATION", manualReviewRequired: true },
        }, "service_record", "generate"],
    ] as const)("labels known %s", (_label, overrides, documentKind, displayOperation) => {
        expect(toEformsignDocumentJobResponse(job(overrides))).toMatchObject({ documentKind, displayOperation });
    });

    describe.each(["completed", "reconciling"] as const)("cleared payload after %s", (status) => {
        it.each([
            ["staff", "create_document", "contract-create-1", "generate"],
            ["staff", "finalize_document", "contract-finalize-1", "review"],
            ["auto_finalize", "finalize_document", "auto_finalize:doc-1:2026-11-03", "review"],
        ] as const)("keeps %s %s label", (source, jobType, requestKey, displayOperation) => {
            expect(toEformsignDocumentJobResponse(job({
                source, jobType, requestKey, status, payload: null,
            }))).toMatchObject({ documentKind: "service_contract", displayOperation, recoveryKind: null });
        });
    });

    it.each([
        ["staff", "create_document", "contract-create-1", "generate"],
        ["staff", "finalize_document", "contract-finalize-1", "review"],
        ["auto_finalize", "finalize_document", "auto_finalize:doc-1:2026-11-03", "review"],
    ] as const)("preserves legacy cancelled %s %s label", (source, jobType, requestKey, displayOperation) => {
        expect(toEformsignDocumentJobResponse(job({
            source, jobType, requestKey, payload: null, status: "failed",
            lastErrorCode: "SERVICE_RECORD_REVISION_SUPERSEDED",
        }))).toMatchObject({ documentKind: "service_contract", displayOperation, failureReasonCode: null });
    });

    it.each([
        { requestKey: "service-record-initial-finalization:1" },
        { source: "auto_finalize", requestKey: "service-record-revision:1" },
        { source: "future" as EformsignDocumentJobProps["source"], jobType: "finalize_document", requestKey: "auto_finalize:doc-1:2026-11-03" },
        { source: "auto_finalize", jobType: "finalize_document", documentId: "doc 1", requestKey: "auto_finalize:doc 1:2026-11-03" },
        { source: "auto_finalize", jobType: "finalize_document", requestKey: "auto_finalize:doc-2:2026-11-03" },
        { source: "auto_finalize", jobType: "finalize_document", requestKey: "auto_finalize:doc-1:2026-02-30" },
        { source: "auto_finalize", jobType: "finalize_document", requestKey: "auto_finalize:doc-1:2026-02-29" },
        { source: "auto_finalize", jobType: "finalize_document", requestKey: "auto_finalize:doc-1:2026-11-3" },
        { source: "auto_finalize", jobType: "finalize_document", requestKey: "auto_finalize:doc-1:2026-11-03:extra" },
        { source: "auto_finalize", jobType: "finalize_document", requestKey: "auto_finalize:doc-1:2026-11-03", documentId: null },
        { source: "auto_finalize", jobType: "finalize_document", requestKey: "fake_auto_finalize:doc-1:2026-11-03" },
        { source: "auto_finalize", requestKey: "auto_finalize:doc-1:2026-11-03" },
    ] as const)("rejects insufficient null-payload producer evidence %j", (overrides) => {
        expect(toEformsignDocumentJobResponse(job({ payload: null, ...overrides })))
            .toMatchObject({ documentKind: "unknown", displayOperation: "unknown" });
    });

    it.each([
        { payload: { kind: "future_document", contractData: {} } },
        { payload: { generationKind: "FUTURE", contractData: {} } },
        { payload: { kind: "service_record_revision", generationKind: "FUTURE" }, source: "auto_finalize" },
        { payload: { kind: "service_record_revision_operations" }, source: "auto_finalize" },
        { payload: { kind: "service_record_revision", generationKind: "INITIAL_FINALIZATION" } },
        { payload: { kind: "service_record_revision", generationKind: "INITIAL_FINALIZATION" }, source: "auto_finalize", jobType: "finalize_document" },
        { payload: {} },
        { payload: { contractData: "invalid" } },
        { payload: { contractData: [] } },
        { source: "future" as EformsignDocumentJobProps["source"], jobType: "finalize_document", payload: { documentId: "doc-1" } },
        { source: "auto_finalize" },
        { jobType: "finalize_document", payload: { documentId: "" } },
    ] as const)("does not turn unknown payloads into contract or record review %j", (overrides) => {
        expect(toEformsignDocumentJobResponse(job(overrides)))
            .toMatchObject({ documentKind: "unknown", displayOperation: "unknown" });
    });

    it("fails closed for a future source or jobType, including null payloads", () => {
        for (const payload of [null, { documentId: "doc-1" }]) {
            // Deliberately exercise future persisted values outside today's TypeScript vocabulary.
            const unknownSource = job({ source: "future" as EformsignDocumentJobProps["source"], payload });
            const unknownType = job({ jobType: "future" as EformsignDocumentJobProps["jobType"], payload });
            for (const fixture of [unknownSource, unknownType]) {
                expect(toEformsignDocumentJobResponse(fixture))
                    .toMatchObject({ documentKind: "unknown", displayOperation: "unknown" });
            }
        }
    });

    it("validates a real leap-day scheduler date independently of the current date", () => {
        expect(toEformsignDocumentJobResponse(job({
            source: "auto_finalize", jobType: "finalize_document", payload: null,
            requestKey: "auto_finalize:doc-1:2028-02-29",
        }))).toMatchObject({ documentKind: "service_contract", displayOperation: "review" });
    });

    it("does not grant recovery authority from an auto-finalize display label", () => {
        expect(toEformsignDocumentJobResponse(job({
            source: "auto_finalize", jobType: "finalize_document", payload: null,
            requestKey: "auto_finalize:doc-1:2026-11-03", status: "requires_attention",
        }))).toMatchObject({ documentKind: "service_contract", displayOperation: "review", recoveryKind: null });
    });

    it.each([
        "PROVIDER_STATE_UNAVAILABLE", "PRE_SEND_RETRY_EXHAUSTED",
        "SERVICE_RECORD_REVISION_CAPABILITY_UNVERIFIED", "SERVICE_RECORD_REVISION_MANUAL_REVIEW_REQUIRED",
        "JOB_TARGET_NOT_OWNED_BY_BRANCH", "RECOVERY_PAYLOAD_EXPIRED",
    ])("exposes only the safe reason %s in failure or attention states", (lastErrorCode) => {
        for (const status of ["failed", "requires_attention"] as const) {
            expect(toEformsignDocumentJobResponse(job({ status, lastErrorCode })))
                .toMatchObject({ failureReasonCode: lastErrorCode });
        }
    });

    it.each(["queued", "processing", "reconciling", "completed"] as const)("clears stale reasons in %s", (status) => {
        expect(toEformsignDocumentJobResponse(job({ status, lastErrorCode: "PROVIDER_STATE_UNAVAILABLE" })))
            .toMatchObject({ failureReasonCode: null });
    });

    it.each([null, "MANUAL_REVIEW_REQUIRED", "raw provider error with private-contact", "PROVIDER_STATE_UNAVAILABLE:private-token"])(
        "redacts unknown reasons %s", (lastErrorCode) => {
            expect(toEformsignDocumentJobResponse(job({ status: "failed", lastErrorCode })))
                .toMatchObject({ failureReasonCode: null });
        },
    );

    it("exposes safe record reasons without exposing the coordinator's original error field", () => {
        expect(toEformsignDocumentJobResponse(job({
            source: "auto_finalize", requestKey: "service-record-initial-finalization:1", status: "requires_attention",
            payload: { kind: "service_record_revision", generationKind: "INITIAL_FINALIZATION" },
            lastErrorCode: "SERVICE_RECORD_REVISION_MANUAL_REVIEW_REQUIRED",
        }))).toMatchObject({
            documentKind: "service_record", displayOperation: "generate", recoveryKind: null,
            failureReasonCode: "SERVICE_RECORD_REVISION_MANUAL_REVIEW_REQUIRED", lastErrorCode: null,
        });
    });

    it("preserves existing fields and masks the manual claim without leaking internal inputs", () => {
        jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-03T00:00:00.000Z"));
        const response = toEformsignDocumentJobResponse(job({
            contractGeneration: "private-generation",
            payload: { contractData: { customerContact: "private-contact", accessToken: "private-token", templateId: "private-template" } },
            progressStep: "manual_in_progress:staff-private:1793664600000",
            status: "requires_attention", lastErrorCode: "PROVIDER_STATE_UNAVAILABLE",
        }));
        expect(response).toMatchObject({
            jobId: "job-1", jobType: "create_document", source: "staff", status: "requires_attention",
            clientId: 7, documentId: "doc-1", progressStep: "manual_in_progress", attempts: 1,
            nextAttemptAt: "2026-11-03T00:00:00.000Z", startedAt: null, completedAt: null,
            createdAt: "2026-11-02T00:00:00.000Z", updatedAt: "2026-11-03T00:00:00.000Z",
            clientName: "고객", recoveryKind: "verify_result", lastErrorCode: "PROVIDER_STATE_UNAVAILABLE",
        });
        for (const key of ["payload", "requestKey", "payloadFingerprint", "leaseToken", "activeKey", "createdByUserId", "branchId"]) {
            expect(response).not.toHaveProperty(key);
        }
        expect(JSON.stringify(response)).not.toMatch(/private-|staff-private|1793664600000/);
    });
});

describe("document job manual claim display", () => {
    const expiresAtMs = Date.parse("2026-11-03T00:10:00.000Z");

    it.each([
        ["before expiry", expiresAtMs - 1, "manual_in_progress"],
        ["at expiry", expiresAtMs, "manual_in_progress"],
        ["after expiry", expiresAtMs + 1, null],
    ] as const)("projects a valid claim %s", (_label, nowMs, expectedProgressStep) => {
        jest.spyOn(Date, "now").mockReturnValue(nowMs);

        const response = toEformsignDocumentJobResponse(job({
            status: "requires_attention",
            payload: null,
            progressStep: `manual_in_progress:staff-private:${expiresAtMs}`,
            progressDetail: "info-inserted",
            lastErrorCode: "PROVIDER_STATE_UNFINISHED",
        }));

        expect(response).toMatchObject({
            status: "requires_attention",
            progressStep: expectedProgressStep,
            progressDetail: "info-inserted",
            recoveryKind: "verify_result",
            lastErrorCode: "PROVIDER_STATE_UNFINISHED",
        });
        expect(JSON.stringify(response)).not.toMatch(/staff-private|manual_in_progress:/);
        expect(JSON.stringify(response)).not.toContain(String(expiresAtMs));
    });

    it.each([
        "manual_in_progress:",
        "manual_in_progress:staff-private",
        "manual_in_progress:staff-private:invalid-expiry",
    ])("masks malformed reserved step %s as occupied", progressStep => {
        const response = toEformsignDocumentJobResponse(job({ progressStep }));

        expect(response.progressStep).toBe("manual_in_progress");
        expect(JSON.stringify(response)).not.toMatch(/staff-private|manual_in_progress:/);
    });

    it.each([null, "manual_in_progress", "preparing", "manual_resolved"])("preserves nonclaim step %s", progressStep => {
        expect(toEformsignDocumentJobResponse(job({ progressStep })).progressStep).toBe(progressStep);
    });
});

describe("document job progress detail", () => {
    it.each(["client-started", "info-inserted", "creating", "sent"])("exposes display stage %s while masking a manual claim", progressDetail => {
        jest.spyOn(Date, "now").mockReturnValue(Date.parse("2026-09-01T00:00:00.000Z"));
        expect(toEformsignDocumentJobResponse(job({ progressDetail, progressStep: "manual_in_progress:private-user:1790000000000" })))
            .toMatchObject({ progressDetail, progressStep: "manual_in_progress" });
    });
    it.each([null, "unknown", "dispatch_authorized", "manual_in_progress:private-user:1790000000000", ""])("masks invalid display stage %s", progressDetail => {
        expect(toEformsignDocumentJobResponse(job({ progressDetail })).progressDetail).toBeNull();
    });
});


describe("document job recovery presentation", () => {
    it.each([
        ["failed", "manual_send"],
        ["requires_attention", "verify_result"],
    ] as const)("offers no presentation for generation-bound %s finalize jobs", (status, recoveryKind) => {
        expect(toEformsignDocumentJobResponse(job({
            status, jobType: "finalize_document", contractGeneration: "7",
            requestKey: "contract-finalize-1", payload: { documentId: "doc-1" },
        }))).toMatchObject({ recoveryKind, recoveryPresentation: null });
    });
    it.each(["failed", "requires_attention"] as const)("routes supported %s jobs without exposing generation authority", status => {
        expect(toEformsignDocumentJobResponse(job({ status, contractGeneration: "7" })))
            .toMatchObject({ recoveryPresentation: "iframe" });
        expect(toEformsignDocumentJobResponse(job({ status, contractGeneration: null })))
            .toMatchObject({ recoveryPresentation: "legacy" });
        expect(toEformsignDocumentJobResponse(job({ status, jobType: "finalize_document", contractGeneration: null })))
            .toMatchObject({ recoveryPresentation: "legacy" });
    });
    it.each([
        { status: "completed" },
        { status: "failed", progressStep: "manual_resolved" },
        { status: "failed", source: "auto_finalize" },
        { status: "requires_attention", requestKey: "service-record-revision:1", payload: { kind: "service_record_revision" } },
    ] as const)("projects no presentation when recovery classification is null: %j", overrides => {
        const response = toEformsignDocumentJobResponse(job({ contractGeneration: "7", ...overrides }));
        expect(response).toMatchObject({ recoveryKind: null, recoveryPresentation: null });
        expect(response).not.toHaveProperty("contractGeneration");
    });
});


describe("document job recovery API contract", () => {
    it("documents exactly the safe presentation enum and projects no internal authority", () => {
        const spec = JSON.parse(readFileSync(resolve(__dirname, "../../../docs/api/document-jobs-display-projection.openapi.json"), "utf8"));
        const routing = spec.components.schemas.EformsignDocumentJobRecoveryRouting;
        expect(routing.required).toEqual(["recoveryPresentation"]);
        expect(routing.properties.recoveryPresentation.enum).toEqual(["iframe", "legacy", null]);
        for (const contractGeneration of [null, "private-generation"]) {
            const response = toEformsignDocumentJobResponse(job({ status: "requires_attention", contractGeneration }));
            expect(routing.properties.recoveryPresentation.enum).toContain(response.recoveryPresentation);
            expect(response).not.toHaveProperty("contractGeneration");
            expect(JSON.stringify(response)).not.toContain("private-generation");
        }
    });
});


describe("document job cancellation projection", () => {
    it.each([
        ["requires_attention", true, "info-inserted", "manual_send"],
        ["requires_attention", false, "info-inserted", "verify_result"],
        ["failed", false, "info-inserted", "manual_send"],
        ["failed", false, "cancelled", null],
    ] as const)("projects %s cancellable=%s progress=%s", (status, cancellable, progressStep, recoveryKind) => {
        expect(toEformsignDocumentJobResponse(job({ contractGeneration: "generation", status, cancellable, progressStep })))
            .toMatchObject({ cancellable, recoveryKind, recoveryPresentation: recoveryKind ? "iframe" : null });
    });
    it("always exposes a boolean, including legacy and scheduler jobs", () => {
        expect(toEformsignDocumentJobResponse(job()).cancellable).toBe(false);
        expect(toEformsignDocumentJobResponse(job({ source: "auto_finalize" })).cancellable).toBe(false);
    });
});

describe("retryable projection", () => {
    it.each([true, false, undefined])("exposes only explicit retryable true (%s)", retryable => {
        expect(toEformsignDocumentJobResponse(job({ retryable })).retryable).toBe(retryable === true);
    });
});
