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
import { ContractReviewEditUsecase } from "application/usecases/eformsign-doc/contract-review-edit.usecase";
import { JwtGuard } from "infrastructure/auth/jwt.guard";
import { TenantGuard } from "infrastructure/tenant";
import { EformsignDocController } from "interface/controllers/eformsign-doc.controller";

describe("eformsign-docs review-edit routes", () => {
    let app: INestApplication;
    let reviewEdit: { read: jest.Mock; save: jest.Mock };
    let branchRole: string;

    const authGuard = {
        canActivate: (context: ExecutionContext) => {
            const req = context.switchToHttp().getRequest();
            req.tenant = { userId: "user-a", branchId: "branch-a", branchRole, source: "http" };
            return true;
        },
    };

    beforeEach(async () => {
        branchRole = "manager";
        reviewEdit = {
            read: jest.fn().mockResolvedValue({ revision: 5, values: { serviceCost: "1" } }),
            save: jest.fn().mockResolvedValue(undefined),
        };
        const moduleFixture: TestingModule = await Test.createTestingModule({
            controllers: [EformsignDocController],
            providers: [
                ...[
                    EformsignDocService,
                    ListClientNamesByBranchUsecase,
                    ListReviewStageContractsUsecase,
                    ListEformsignLinkConfirmationsUsecase,
                    DispatchDocumentHeadlessUsecase,
                    FinalizeDocumentHeadlessUsecase,
                    AdoptEformsignDocUsecase,
                    EformsignDocsEventBus,
                    EformsignHeadlessProgressService,
                    EformsignDocumentJobService,
                    EformsignDispatchBoundaryService,
                ].map((provide) => ({ provide, useValue: {} })),
                { provide: ConfigService, useValue: { get: jest.fn(() => undefined) } },
                { provide: ContractReviewEditUsecase, useValue: reviewEdit },
            ],
        })
            .overrideGuard(JwtGuard)
            .useValue(authGuard)
            .overrideGuard(TenantGuard)
            .useValue(authGuard)
            .compile();

        app = moduleFixture.createNestApplication();
        app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
        await app.listen(0, "127.0.0.1");
    });

    afterEach(async () => {
        await app.close();
    });

    const url = "/eformsign-docs/doc-1/review-edit";

    it("reads and saves within the caller's branch", async () => {
        await request(app.getHttpServer()).get(url).expect(200, { revision: 5, values: { serviceCost: "1" } });
        await request(app.getHttpServer())
            .post(url)
            .send({ revision: 5, changes: { serviceCost: "2" } })
            .expect(200, { ok: true });

        const target = { branchId: "branch-a", documentId: "doc-1" };
        expect(reviewEdit.read).toHaveBeenCalledWith(target, expect.objectContaining({ branchId: "branch-a" }));
        expect(reviewEdit.save).toHaveBeenCalledWith(
            { ...target, revision: 5, changes: { serviceCost: "2" } },
            expect.objectContaining({ branchId: "branch-a" }),
        );
    });

    it("refuses a role without the finalize capability", async () => {
        branchRole = "user";

        await request(app.getHttpServer()).get(url).expect(403);
        await request(app.getHttpServer()).post(url).send({ revision: 5, changes: {} }).expect(403);
        expect(reviewEdit.read).not.toHaveBeenCalled();
        expect(reviewEdit.save).not.toHaveBeenCalled();
    });

    it.each([
        [{ changes: {} }],
        [{ revision: "5", changes: {} }],
        [{ revision: 5 }],
        [{ revision: 5, changes: {}, branchId: "branch-b" }],
    ])("rejects the body %j", async (body) => {
        await request(app.getHttpServer()).post(url).send(body).expect(400);
        expect(reviewEdit.save).not.toHaveBeenCalled();
    });
});
