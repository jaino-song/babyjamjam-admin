import { Logger } from "@nestjs/common";

import { EformsignDispatchBoundaryService } from "application/services/eformsign-dispatch-boundary.service";
import { staffCompletionEndBeforeStartException } from "application/services/eformsign.service";
import { FinalizeDocumentHeadlessUsecase } from "application/usecases/eformsign-doc/finalize-document-headless.usecase";
import { EFORMSIGN_DOCUMENT_KIND } from "domain/entities/eformsign-doc.entity";
import { SbEformsignDispatchIntentRepository } from "infrastructure/database/repositories/sb.eformsign-dispatch-intent.repository";
import { B, intentInput, principal, runtimeFixture } from "../../utils/eformsign-contract-recovery.fixture";

/**
 * A finalize refused before the send leaves its dispatch intent `prepared`
 * (released, nothing sent). The business key does not change while the local
 * document's updatedDate does not move, so the corrected retry carries a new
 * fingerprint against the same key. It must be accepted, exactly once, and
 * only for a released finalize intent: every other state keeps its conflict.
 *
 * Runs the real use case, boundary service and repositories on the in-memory
 * runtime fixture the recovery specs use.
 */
describe("FinalizeDocumentHeadlessUsecase corrected retry after a pre-send refusal", () => {
    const TEMPLATE_START = "2026-12-07";
    const GENERATION = new Date("2026-12-01T00:00:00.000Z");

    beforeEach(() => {
        jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    function build() {
        const f = runtimeFixture();
        f.state.authorities = [];
        f.state.docs.push({
            id: 12, documentId: "doc-fin", branchId: B, clientId: 2, statusType: "070",
            createdDate: new Date("2026-11-01T00:00:00.000Z"), updatedDate: GENERATION,
            permanentPurgeRequestedAt: null, voidedAt: null,
        });
        const boundary = new EformsignDispatchBoundaryService(
            new SbEformsignDispatchIntentRepository(f.prisma) as never,
            f.repository as never,
        );
        const eformsignService = {
            generateStaffCompletionOptions: jest.fn(async (
                _documentId: string, _access: string, _refresh: string, endDate?: string,
            ) => {
                if (endDate !== undefined && endDate < TEMPLATE_START) throw staffCompletionEndBeforeStartException();
                return { mode: { type: "02" } };
            }),
        };
        const headlessService = {
            dispatchFinalize: jest.fn(async ({ onProgress }: { onProgress: (step: string) => Promise<void> }) => {
                await onProgress("creating");
                await onProgress("sent");
                return { ok: true, durationMs: 1 };
            }),
        };
        const documentRepository = {
            findByDocumentId: jest.fn().mockResolvedValue({
                id: 12, documentId: "doc-fin", documentKind: EFORMSIGN_DOCUMENT_KIND.CONTRACT, clientId: 2,
                employeeScheduleId: null, templateId: "template-1", statusType: "070", expired: false,
                isVoided: false, updatedDate: GENERATION,
            }),
        };
        const usecase = new FinalizeDocumentHeadlessUsecase(
            eformsignService as never,
            headlessService as never,
            { withCredentials: jest.fn(async (_p: unknown, _c: unknown, run: (c: unknown) => unknown) =>
                run({ accessToken: "access", refreshToken: "refresh" })) } as never,
            { emit: jest.fn() } as never,
            undefined,
            undefined,
            documentRepository as never,
            { assertAssignedClient: jest.fn().mockResolvedValue({ scheduleId: 1 }) } as never,
            boundary,
        );
        return { f, boundary, usecase, eformsignService, headlessService };
    }

    const run = (usecase: FinalizeDocumentHeadlessUsecase, prefillEndDate: string) =>
        usecase.execute({ documentId: "doc-fin", branchId: B, prefillEndDate }, principal as never);

    it("sends exactly once with the corrected date after an early date was refused", async () => {
        const { f, usecase, eformsignService, headlessService } = build();

        await expect(run(usecase, "2026-12-04")).resolves.toMatchObject({
            ok: false,
            reason: "end_date_before_contract_start",
            code: "CONTRACT_END_DATE_BEFORE_START",
        });
        expect(headlessService.dispatchFinalize).not.toHaveBeenCalled();
        const [released] = f.state.intents.filter((row: { action: string }) => row.action === "finalize");
        expect(released).toMatchObject({ status: "prepared", attemptCount: 1 });
        const refusedFingerprint = released.fingerprint;

        await expect(run(usecase, "2026-12-09")).resolves.toMatchObject({ ok: true, completed: true });

        expect(eformsignService.generateStaffCompletionOptions).toHaveBeenCalledTimes(2);
        expect(headlessService.dispatchFinalize).toHaveBeenCalledTimes(1);
        const finalizeRows = f.state.intents.filter((row: { action: string }) => row.action === "finalize");
        expect(finalizeRows).toHaveLength(1);
        expect(finalizeRows[0]).toMatchObject({ status: "accepted", attemptCount: 2 });
        expect(finalizeRows[0].fingerprint).not.toBe(refusedFingerprint);
    });

    it("keeps the same-date retry and does not send twice once accepted", async () => {
        const { usecase, headlessService } = build();

        await expect(run(usecase, "2026-12-09")).resolves.toMatchObject({ ok: true, completed: true });
        await expect(run(usecase, "2026-12-09")).resolves.toMatchObject({
            ok: false, reason: "dispatch_already_accepted",
        });
        expect(headlessService.dispatchFinalize).toHaveBeenCalledTimes(1);
    });

    describe("a different fingerprint against a claim that is not a released finalize", () => {
        const claimInput = (fingerprint: string) => ({
            ...intentInput, action: "finalize" as const, businessKey: "finalize-key",
            providerDocumentId: "doc-fin", fingerprint,
        });

        async function claimWithStatus(status: string) {
            const { f, boundary } = build();
            await boundary.claim(claimInput("fingerprint-a"));
            f.state.intents.find((row: { businessKey: string }) => row.businessKey === "finalize-key").status = status;
            return { f, boundary };
        }

        it.each(["started", "uncertain", "accepted", "reconciled_not_delivered", "reconciled_delivered"])(
            "still conflicts while the intent is %s",
            async (status) => {
                const { f, boundary } = await claimWithStatus(status);
                await expect(boundary.claim(claimInput("fingerprint-b"))).rejects.toMatchObject({ status: 409 });
                const row = f.state.intents.find((r: { businessKey: string }) => r.businessKey === "finalize-key");
                expect(row).toMatchObject({ status, fingerprint: "fingerprint-a" });
            },
        );

        it("accepts the new fingerprint for a prepared finalize intent, once, and moves it to started", async () => {
            const { f, boundary } = await claimWithStatus("prepared");

            await expect(boundary.claim(claimInput("fingerprint-b"))).resolves.toMatchObject({ disposition: "claimed" });

            const row = f.state.intents.find((r: { businessKey: string }) => r.businessKey === "finalize-key");
            expect(row).toMatchObject({ status: "started", fingerprint: "fingerprint-b" });
            // A second claimant with yet another fingerprint now meets a started intent.
            await expect(boundary.claim(claimInput("fingerprint-c"))).rejects.toMatchObject({ status: 409 });
        });

        it("keeps the conflict for a prepared creation intent", async () => {
            const { f, boundary } = build();
            expect(f.state.intents[0]).toMatchObject({ action: "create", status: "prepared" });
            await expect(boundary.claim({
                ...intentInput, providerDocumentId: "doc-fin", fingerprint: "fingerprint-b",
            })).rejects.toMatchObject({ status: 409 });
            expect(f.state.intents[0]).toMatchObject({ status: "prepared" });
        });
    });
});
