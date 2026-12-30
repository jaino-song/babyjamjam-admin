import { ExecutionContext, INestApplication, MessageEvent } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { Subscription } from "rxjs";
import request from "supertest";

import { EformsignDocService } from "application/services/eformsign-doc.service";
import { EformsignDocsEventBus } from "application/services/eformsign-docs-event-bus.service";
import { EformsignDocumentSnapshotService } from "application/services/eformsign-document-snapshot.service";
import { EformsignHeadlessProgressService } from "application/services/eformsign-headless-progress.service";
import { EformsignDocumentJobService } from "application/services/eformsign-document-job.service";
import { DispatchDocumentHeadlessUsecase } from "application/usecases/eformsign-doc/dispatch-document-headless.usecase";
import { FinalizeDocumentHeadlessUsecase } from "application/usecases/eformsign-doc/finalize-document-headless.usecase";
import { AdoptEformsignDocUsecase } from "application/usecases/eformsign-doc/adopt-eformsign-doc.usecase";
import { ListClientNamesByBranchUsecase } from "application/usecases/eformsign-doc/list-client-names-by-branch.usecase";
import { ListReviewStageContractsUsecase } from "application/usecases/eformsign-doc/list-review-stage-contracts.usecase";
import { ListEformsignLinkConfirmationsUsecase, type EformsignLinkConfirmation } from "application/usecases/eformsign-doc/list-eformsign-link-confirmations.usecase";
import { EFORMSIGN_DOCUMENT_MIRROR_REPOSITORY } from "domain/repositories/eformsign-document-mirror.repository.interface";
import { JwtGuard } from "infrastructure/auth/jwt.guard";
import { TenantGuard } from "infrastructure/tenant";
import { EformsignDocController } from "interface/controllers/eformsign-doc.controller";

describe("EformsignDocController", () => {
    let app: INestApplication;
    const execute = jest.fn();
    let branchRole: string;
    let globalRole: string;
    const result: EformsignLinkConfirmation[] = [{
        documentId: "doc-1", documentName: null, statusType: "020", statusDetail: "진행",
        createdDate: "2026-09-01T00:00:00.000Z",
        document: { name: "계약산모", phone: "01012345678", birthday: "1990-01-01" },
        client: { id: 7, name: "등록산모", phone: "01012345678", birthday: null },
        differences: ["name", "birthday"],
    }];
    const guard = {
        canActivate(context: ExecutionContext) {
            context.switchToHttp().getRequest().tenant = {
                branchId: "B", userId: "staff", branchRole, globalRole,
            };
            return true;
        },
    };
    beforeAll(async () => {
        const env = jest.replaceProperty(process, "env", { ...process.env, VALKEY_URL: "" });
        const module = await Test.createTestingModule({
            controllers: [EformsignDocController],
            providers: [
                ...[EformsignDocService, ListClientNamesByBranchUsecase, ListReviewStageContractsUsecase,
                    DispatchDocumentHeadlessUsecase, FinalizeDocumentHeadlessUsecase, AdoptEformsignDocUsecase,
                    EformsignHeadlessProgressService, ConfigService,
                    EformsignDocumentJobService].map(provide => ({ provide, useValue: {} })),
                EformsignDocsEventBus,
                EformsignDocumentSnapshotService,
                { provide: EFORMSIGN_DOCUMENT_MIRROR_REPOSITORY, useValue: {} },
                { provide: ListEformsignLinkConfirmationsUsecase, useValue: { execute } },
            ],
        }).overrideGuard(JwtGuard).useValue(guard).overrideGuard(TenantGuard).useValue(guard)
            .compile().finally(() => env.restore());
        app = module.createNestApplication();
        await app.listen(0, "127.0.0.1");
    });
    beforeEach(() => {
        branchRole = "manager"; globalRole = "staff";
        execute.mockReset().mockResolvedValue(result);
    });
    afterAll(async () => { await app.close(); });

    it("serves the static route, passes tenant and parsed clientId, preserving the result fields", async () => {
        const response = await request(app.getHttpServer()).get("/eformsign-docs/link-confirmations?clientId=7").expect(200);
        expect(execute).toHaveBeenCalledWith("B", 7);
        expect(response.body).toEqual([{ ...result[0], canConfirm: true }]);
        expect(result[0]).not.toHaveProperty("canConfirm");
    });
    it("passes undefined when clientId is omitted", async () => {
        await request(app.getHttpServer()).get("/eformsign-docs/link-confirmations").expect(200);
        expect(execute).toHaveBeenCalledWith("B", undefined);
    });
    it.each(["nope", "7x", "0", "-1", "1.5", "", "9007199254740992"])("rejects invalid clientId %s", async id => {
        await request(app.getHttpServer()).get(`/eformsign-docs/link-confirmations?clientId=${id}`).expect(400);
        expect(execute).not.toHaveBeenCalled();
    });
    it.each([
        ["manager", "staff", true], ["admin", "staff", true], ["user", "owner", true],
        ["user", "staff", false], ["", "staff", false], ["user", "admin", false],
    ])("reports adoption capability for branch %s/global %s without denying reads", async (branch, global, allowed) => {
        branchRole = branch; globalRole = global;
        const response = await request(app.getHttpServer()).get("/eformsign-docs/link-confirmations").expect(200);
        expect(response.body).toEqual([{ ...result[0], canConfirm: allowed }]);
    });

    describe("events", () => {
        let subscriptions: Subscription;
        let bus: EformsignDocsEventBus;
        let snapshots: EformsignDocumentSnapshotService;

        function subscribe(tenant: { branchId?: string }) {
            const docs: MessageEvent["data"][] = [];
            const onPing = jest.fn();
            const subscription = app.get(EformsignDocController).events(tenant).subscribe((event) => {
                if (event.type === "ping") onPing();
                else if (event.type === "docs-changed") docs.push(event.data);
            });
            subscriptions.add(subscription);
            return { docs, onPing, subscription };
        }

        beforeEach(() => {
            jest.useFakeTimers();
            subscriptions = new Subscription();
            bus = app.get(EformsignDocsEventBus);
            snapshots = app.get(EformsignDocumentSnapshotService);
        });

        afterEach(() => {
            subscriptions.unsubscribe();
            jest.useRealTimers();
        });

        it("coalesces successful bumps for connected subscribers of the same branch at the next heartbeat", async () => {
            const first = subscribe({ branchId: "A" });
            const second = subscribe({ branchId: "A" });
            const other = subscribe({ branchId: "B" });

            jest.advanceTimersByTime(10_000);
            await snapshots.bumpVersion("A");
            const generation = await snapshots.bumpVersion("A");
            const late = subscribe({ branchId: "A" });

            jest.advanceTimersByTime(19_999);
            expect(first.docs).toEqual([]);

            jest.advanceTimersByTime(1);
            const change = { branchId: "A", reason: "snapshot:invalidated", snapshotGeneration: generation };
            expect(first.docs).toEqual([change]);
            expect(second.docs).toEqual([change]);
            expect(first.onPing).toHaveBeenCalledTimes(1);
            expect(other.docs).toEqual([]);

            jest.advanceTimersByTime(60_000);
            expect(first.docs).toEqual([change]);
            expect(first.onPing).toHaveBeenCalledTimes(3);
            expect(late.docs).toEqual([]);
        });

        it("delivers explicit events immediately and attaches a pending generation only for their own branch", async () => {
            const first = subscribe({ branchId: "A" });
            const other = subscribe({ branchId: "B" });
            const explicit = { branchId: "A", documentId: "doc-1", reason: "mirror:changed" };
            const otherBranch = { ...explicit, branchId: "B" };

            const firstGeneration = await snapshots.bumpVersion("A");
            bus.emit(otherBranch);
            bus.emit(explicit);
            const secondGeneration = await snapshots.bumpVersion("A");
            bus.emit(explicit);
            bus.emit(explicit);

            expect(first.docs).toEqual([
                { ...explicit, snapshotGeneration: firstGeneration },
                { ...explicit, snapshotGeneration: secondGeneration },
                explicit,
            ]);
            expect(other.docs).toEqual([otherBranch]);
            expect(explicit).not.toHaveProperty("snapshotGeneration");
            jest.advanceTimersByTime(60_000);
            expect(first.docs).toHaveLength(3);
        });

        it("drops pending work on disconnect and sends no invalidation for missing branches or company bumps", async () => {
            const first = subscribe({ branchId: "A" });
            const missing = subscribe({});
            const blank = subscribe({ branchId: " " });
            await snapshots.bumpVersion("A");
            await snapshots.bumpVersion("");
            await snapshots.bumpVersion(" ");
            await snapshots.bumpVersion(null as unknown as string);
            await snapshots.bumpCompanyEpoch();
            first.subscription.unsubscribe();
            const reopened = subscribe({ branchId: "A" });

            jest.advanceTimersByTime(30_000);
            for (const stream of [first, missing, blank, reopened]) expect(stream.docs).toEqual([]);
            expect(first.onPing).not.toHaveBeenCalled();
            subscriptions.unsubscribe();
            expect(jest.getTimerCount()).toBe(0);
        });
    });
});
