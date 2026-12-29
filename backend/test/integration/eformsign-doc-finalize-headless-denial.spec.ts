import { ExecutionContext, INestApplication, ValidationPipe } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import request from "supertest";
import { ConfigService } from "@nestjs/config";
import { EformsignDocService } from "application/services/eformsign-doc.service";
import { EformsignDocsEventBus } from "application/services/eformsign-docs-event-bus.service";
import { EformsignHeadlessProgressService } from "application/services/eformsign-headless-progress.service";
import { EformsignDocumentJobService } from "application/services/eformsign-document-job.service";
import { EformsignDispatchBoundaryService } from "application/services/eformsign-dispatch-boundary.service";
import { DispatchDocumentHeadlessUsecase } from "application/usecases/eformsign-doc/dispatch-document-headless.usecase";
import { FinalizeDocumentHeadlessUsecase } from "application/usecases/eformsign-doc/finalize-document-headless.usecase";
import { AdoptEformsignDocUsecase } from "application/usecases/eformsign-doc/adopt-eformsign-doc.usecase";
import { ListClientNamesByBranchUsecase } from "application/usecases/eformsign-doc/list-client-names-by-branch.usecase";
import { ListReviewStageContractsUsecase } from "application/usecases/eformsign-doc/list-review-stage-contracts.usecase";
import { ListEformsignLinkConfirmationsUsecase } from "application/usecases/eformsign-doc/list-eformsign-link-confirmations.usecase";
import { JwtGuard } from "infrastructure/auth/jwt.guard";
import { TenantGuard } from "infrastructure/tenant";
import { EformsignDocController } from "interface/controllers/eformsign-doc.controller";

/**
 * The denial that headquarters could see but not interpret.
 *
 * An eformsign-console document has no client, branch or kind attached, so it
 * appears in the headquarters list (which includes branchId: null) while every
 * finalize gate refuses it. The controller used to answer that click with a
 * bare 403, which the frontend could only render as a generic failure — so the
 * operator clicked again. The refusal itself must not move: what changed is
 * that it now arrives in the finalize contract's own shape, which the frontend
 * maps to a sentence naming the missing client registration.
 */
describe("POST /eformsign-docs/finalize-headless (denied targets)", () => {
    let app: INestApplication;
    let eformsignDocService: { findByDocumentId: jest.Mock };
    let finalizeHeadlessUsecase: { execute: jest.Mock };

    const authGuard = {
        canActivate: (context: ExecutionContext) => {
            const req = context.switchToHttp().getRequest();
            req.user = { userId: "user-a", branchId: "branch-a", role: "admin", branchRole: "admin" };
            req.tenant = {
                userId: "user-a",
                branchId: "branch-a",
                globalRole: "admin",
                branchRole: "admin",
            };
            return true;
        },
    };

    beforeEach(async () => {
        eformsignDocService = { findByDocumentId: jest.fn() };
        finalizeHeadlessUsecase = { execute: jest.fn() };

        const moduleFixture: TestingModule = await Test.createTestingModule({
            controllers: [EformsignDocController],
            providers: [
                { provide: EformsignDocService, useValue: eformsignDocService },
                { provide: ListClientNamesByBranchUsecase, useValue: {} },
                { provide: ListReviewStageContractsUsecase, useValue: {} },
                { provide: ListEformsignLinkConfirmationsUsecase, useValue: {} },
                { provide: DispatchDocumentHeadlessUsecase, useValue: {} },
                { provide: FinalizeDocumentHeadlessUsecase, useValue: finalizeHeadlessUsecase },
                { provide: AdoptEformsignDocUsecase, useValue: {} },
                { provide: EformsignDocsEventBus, useValue: {} },
                { provide: EformsignHeadlessProgressService, useValue: {} },
                { provide: ConfigService, useValue: { get: jest.fn(() => undefined) } },
                { provide: EformsignDocumentJobService, useValue: {} },
                { provide: EformsignDispatchBoundaryService, useValue: {} },
            ],
        })
            .overrideGuard(JwtGuard)
            .useValue(authGuard)
            .overrideGuard(TenantGuard)
            .useValue(authGuard)
            .compile();

        app = moduleFixture.createNestApplication();
        app.useGlobalPipes(new ValidationPipe({
            transform: true,
            whitelist: true,
            forbidNonWhitelisted: true,
        }));
        await app.listen(0, "127.0.0.1");
    });

    afterEach(async () => {
        await app.close();
    });

    it("refuses a document the branch cannot see, without ever reaching the usecase", async () => {
        eformsignDocService.findByDocumentId.mockResolvedValue(null);

        const response = await request(app.getHttpServer())
            .post("/eformsign-docs/finalize-headless")
            .send({ documentId: "document-unassigned" });

        // Still closed: the lookup is branch-scoped, and nothing downstream runs.
        expect(eformsignDocService.findByDocumentId).toHaveBeenCalledWith("branch-a", "document-unassigned");
        expect(finalizeHeadlessUsecase.execute).not.toHaveBeenCalled();

        // Now legible: the frontend maps `authorization_denied` to a sentence
        // about client registration instead of a generic failure toast. The
        // additive 5-4b fields name the registered code, outcome, and recovery
        // for the same refusal without changing any legacy field.
        expect(response.status).toBe(201);
        expect(response.body).toEqual({
            ok: false,
            durationMs: 0,
            reason: "authorization_denied",
            fallbackHint: "manual_check",
            code: "ACCESS_DENIED",
            outcome: "NOT_APPLIED",
            recovery: { action: "NONE", retry: { mode: "NEVER" } },
        });
    });

    it("says nothing about why — an existing row elsewhere is denied identically", async () => {
        // The refusal must not distinguish "no such document" from "another
        // branch's" from "unclaimed", or it becomes a probe for document ids.
        eformsignDocService.findByDocumentId.mockResolvedValue(null);

        const missing = await request(app.getHttpServer())
            .post("/eformsign-docs/finalize-headless")
            .send({ documentId: "no-such-document" });
        const otherBranch = await request(app.getHttpServer())
            .post("/eformsign-docs/finalize-headless")
            .send({ documentId: "branch-b-document" });

        expect(missing.body).toEqual(otherBranch.body);
    });

    it("runs the usecase for a document the branch can see", async () => {
        eformsignDocService.findByDocumentId.mockResolvedValue({ documentId: "document-1" });
        finalizeHeadlessUsecase.execute.mockResolvedValue({ ok: true, completed: true, durationMs: 12 });

        const response = await request(app.getHttpServer())
            .post("/eformsign-docs/finalize-headless")
            .send({ documentId: "document-1" });

        expect(response.body).toEqual({ ok: true, completed: true, durationMs: 12 });
        expect(finalizeHeadlessUsecase.execute).toHaveBeenCalledTimes(1);
    });

    it("forwards the usecase failure's code, outcome, and recovery without dropping legacy fields", async () => {
        eformsignDocService.findByDocumentId.mockResolvedValue({ documentId: "document-1" });
        finalizeHeadlessUsecase.execute.mockResolvedValue({
            ok: false,
            reason: "operation_in_progress",
            fallbackHint: "manual_check",
            dispatchIntentId: "intent-7",
            durationMs: 4,
            code: "DOCUMENT_FINALIZE_IN_PROGRESS",
            outcome: "NOT_APPLIED",
            recovery: { action: "NONE", retry: { mode: "NEVER" } },
        });

        const response = await request(app.getHttpServer())
            .post("/eformsign-docs/finalize-headless")
            .send({ documentId: "document-1" });

        expect(response.status).toBe(201);
        expect(response.body).toEqual({
            ok: false,
            durationMs: 4,
            reason: "operation_in_progress",
            fallbackHint: "manual_check",
            dispatchIntentId: "intent-7",
            code: "DOCUMENT_FINALIZE_IN_PROGRESS",
            outcome: "NOT_APPLIED",
            recovery: { action: "NONE", retry: { mode: "NEVER" } },
        });
    });

    it("answers an end date before the contract start with its registered problem instead of an ok:false body", async () => {
        eformsignDocService.findByDocumentId.mockResolvedValue({ documentId: "document-1" });
        finalizeHeadlessUsecase.execute.mockResolvedValue({
            ok: false,
            reason: "end_date_before_contract_start",
            fallbackHint: "iframe",
            dispatchIntentId: "intent-7",
            durationMs: 4,
            code: "CONTRACT_END_DATE_BEFORE_START",
            outcome: "NOT_APPLIED",
            recovery: { action: "NONE", retry: { mode: "NEVER" } },
        });

        const response = await request(app.getHttpServer())
            .post("/eformsign-docs/finalize-headless")
            .send({ documentId: "document-1", prefillEndDate: "2026-12-04" });

        // A reason token the screens do not know would read as a generic
        // failure, and the "iframe" hint would reopen a retired fallback. The
        // registered problem carries the Korean copy and nothing is retried.
        expect(response.status).toBe(409);
        expect(response.body).toMatchObject({
            code: "CONTRACT_END_DATE_BEFORE_START",
            outcome: "NOT_APPLIED",
            recovery: { action: "NONE", retry: { mode: "NEVER" } },
        });
    });
});
