import { RequestMethod } from "@nestjs/common";
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { Test, TestingModule } from "@nestjs/testing";

import { AdminServiceRecordService } from "application/services/admin-service-record.service";
import { AdminServiceRecordEditService } from "application/services/admin-service-record-edit.service";
import { ServiceRecordCaseEventBus } from "application/services/service-record-case-event-bus.service";
import { BranchManagerGuard } from "infrastructure/auth/branch-manager.guard";
import { JwtGuard } from "infrastructure/auth/jwt.guard";
import { ServiceRecordInitialNoProviderDocumentService } from "infrastructure/eformsign/service-record-initial-no-provider-document.service";
import { TenantGuard } from "infrastructure/tenant";
import { AdminServiceRecordController, AdminServiceRecordNoQueryPipe } from "interface/controllers/admin-service-record.controller";
import { ServiceRecordEntryController } from "interface/controllers/service-record-entry.controller";

import { attestationReplayInBranch } from "../utils/service-record-attestation-branch.fixture";

describe("AdminServiceRecordController (Integration)", () => {
    const tenant = {
        userId: "admin-1",
        branchId: "branch-1",
        globalRole: "admin",
        branchRole: "admin",
    };

    let moduleFixture: TestingModule;
    let controller: AdminServiceRecordController;
    let confirmNoProviderDocument: jest.Mock;
    let adminServiceRecordService: {
        getClientEditor: jest.Mock;
        getRevisionHistory: jest.Mock;
        getRevisionChanges: jest.Mock;
        getCaregiverEditChanges: jest.Mock;
        retryRevisionDocument: jest.Mock;
    };
    let adminServiceRecordEditService: {
        startDraft: jest.Mock;
        getDraft: jest.Mock;
        updateDraft: jest.Mock;
        discardDraft: jest.Mock;
        previewDraft: jest.Mock;
    };

    beforeEach(async () => {
        confirmNoProviderDocument = jest.fn();
        adminServiceRecordService = {
            getClientEditor: jest.fn(),
            getRevisionHistory: jest.fn(),
            getRevisionChanges: jest.fn(),
            getCaregiverEditChanges: jest.fn(),
            retryRevisionDocument: jest.fn(),
        };
        adminServiceRecordEditService = {
            startDraft: jest.fn(),
            getDraft: jest.fn(),
            updateDraft: jest.fn(),
            discardDraft: jest.fn(),
            previewDraft: jest.fn(),
        };

        moduleFixture = await Test.createTestingModule({
            controllers: [AdminServiceRecordController],
            providers: [
                {
                    provide: AdminServiceRecordService,
                    useValue: adminServiceRecordService,
                },
                {
                    provide: AdminServiceRecordEditService,
                    useValue: adminServiceRecordEditService,
                },
                ServiceRecordCaseEventBus,
                { provide: ServiceRecordInitialNoProviderDocumentService,
                    useValue: { confirmInitialNoProviderDocument: confirmNoProviderDocument } },
            ],
        })
            .overrideGuard(JwtGuard)
            .useValue({ canActivate: () => true })
            .overrideGuard(TenantGuard)
            .useValue({ canActivate: () => true })
            .overrideGuard(BranchManagerGuard)
            .useValue({ canActivate: () => true })
            .compile();

        controller = moduleFixture.get(AdminServiceRecordController);
    });

    afterEach(async () => {
        await moduleFixture.close();
    });

    it("protects the read-only editor route with branch-manager authority", () => {
        const handler = AdminServiceRecordController.prototype.getClientEditor;
        expect(Reflect.getMetadata(GUARDS_METADATA, handler) ?? []).toContain(BranchManagerGuard);
        expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.GET);
        expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("client/:clientId/editor");
    });

    it("leaves the legacy overview route guard surface unchanged", () => {
        const handler = AdminServiceRecordController.prototype.getClientOverview;
        expect(Reflect.getMetadata(GUARDS_METADATA, handler) ?? []).not.toContain(BranchManagerGuard);
        expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.GET);
        expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("client/:clientId");
    });

    it("passes the verified tenant branch to the read-only service path", async () => {
        const overview = { record: null, assignments: [] };
        adminServiceRecordService.getClientEditor.mockResolvedValue(overview);

        await expect(controller.getClientEditor(tenant, 42)).resolves.toBe(overview);
        expect(adminServiceRecordService.getClientEditor).toHaveBeenCalledWith("branch-1", 42);
    });

    it("protects and scopes revision changes with branch-manager authority", async () => {
        const handler = AdminServiceRecordController.prototype.getRevisionChanges;
        expect(Reflect.getMetadata(GUARDS_METADATA, handler) ?? []).toContain(BranchManagerGuard);
        expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.GET);
        expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("clients/:clientId/revisions/:revisionId/changes");
        const result = { beforeAvailable: false, basicInfo: [], sessions: [] };
        adminServiceRecordService.getRevisionChanges.mockResolvedValue(result);
        await expect(controller.getRevisionChanges(tenant, 42, "revision-1")).resolves.toBe(result);
        expect(adminServiceRecordService.getRevisionChanges).toHaveBeenCalledWith("branch-1", 42, "revision-1");
    });

    it("protects and scopes caregiver edit changes with branch-manager authority", async () => {
        const handler = AdminServiceRecordController.prototype.getCaregiverEditChanges;
        expect(Reflect.getMetadata(GUARDS_METADATA, handler) ?? []).toContain(BranchManagerGuard);
        expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.GET);
        expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("clients/:clientId/caregiver-edits/:editId/changes");
        const result = { editId: "edit-1", editedAt: "2026-10-28T00:00:00.000Z", employeeName: "A", session: { sessionIndex: 1, kind: "changed", serviceDateBefore: null, serviceDateAfter: null, changes: [] } };
        adminServiceRecordService.getCaregiverEditChanges.mockResolvedValue(result);
        await expect(controller.getCaregiverEditChanges(tenant, 42, "edit-1")).resolves.toBe(result);
        // Branch authority comes from the tenant principal, never from the request.
        expect(adminServiceRecordService.getCaregiverEditChanges).toHaveBeenCalledWith("branch-1", 42, "edit-1");
    });

    it("rejects query authority and does not expose a history/changes route to provider links", () => {
        const pipe = new AdminServiceRecordNoQueryPipe();
        expect(pipe.transform({})).toEqual({});
        expect(() => pipe.transform({ branchId: "other" })).toThrow();
        for (const name of Object.getOwnPropertyNames(ServiceRecordEntryController.prototype)) {
            const handler = Object.getOwnPropertyDescriptor(ServiceRecordEntryController.prototype, name)?.value;
            if (typeof handler !== "function") continue;
            expect(Reflect.getMetadata(PATH_METADATA, handler) ?? "").not.toMatch(/revisions|changes|history|caregiver-edits/);
            expect(handler).not.toBe(AdminServiceRecordController.prototype.getRevisionChanges);
            expect(handler).not.toBe(AdminServiceRecordController.prototype.getCaregiverEditChanges);
        }
    });

    it("protects and scopes revision history and retry routes", async () => {
        const historyHandler = AdminServiceRecordController.prototype.getRevisionHistory;
        const retryHandler = AdminServiceRecordController.prototype.retryRevisionDocument;
        expect(Reflect.getMetadata(GUARDS_METADATA, historyHandler) ?? []).toContain(BranchManagerGuard);
        expect(Reflect.getMetadata(METHOD_METADATA, historyHandler)).toBe(RequestMethod.GET);
        expect(Reflect.getMetadata(PATH_METADATA, historyHandler)).toBe("clients/:clientId/revisions");
        expect(Reflect.getMetadata(GUARDS_METADATA, retryHandler) ?? []).toContain(BranchManagerGuard);
        expect(Reflect.getMetadata(METHOD_METADATA, retryHandler)).toBe(RequestMethod.POST);
        expect(Reflect.getMetadata(PATH_METADATA, retryHandler)).toBe("revisions/:revisionId/documents/:documentStateId/retry");

        const history = { caseId: "case-1", caseVersion: 2, revisions: [] };
        const retry = { id: "state-1", status: "pending" };
        adminServiceRecordService.getRevisionHistory.mockResolvedValue(history);
        adminServiceRecordService.retryRevisionDocument.mockResolvedValue(retry);

        await expect(controller.getRevisionHistory(tenant, 42)).resolves.toBe(history);
        await expect(controller.retryRevisionDocument(
            tenant,
            "revision-1",
            "state-1",
            { expectedGeneration: "generation-1" },
        )).resolves.toBe(retry);

        expect(adminServiceRecordService.getRevisionHistory).toHaveBeenCalledWith("branch-1", 42);
        expect(adminServiceRecordService.retryRevisionDocument).toHaveBeenCalledWith(
            "branch-1",
            "revision-1",
            "state-1",
            "generation-1",
            "admin-1",
        );
    });

    it("protects the attestation POST and scopes the state read to the verified tenant branch", async () => {
        const handler = AdminServiceRecordController.prototype.confirmInitialNoProviderDocument;
        expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toContain(BranchManagerGuard);
        expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(RequestMethod.POST);
        expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe("revisions/:revisionId/documents/:documentStateId/confirm-no-provider-document");
        const revisionId = "revision-1", documentStateId = "state-1", expectedGeneration = "generation-1";
        confirmNoProviderDocument.mockImplementation(attestationReplayInBranch(tenant.branchId, {
            revisionId, documentStateId, expectedGeneration,
        }));
        await expect(controller.confirmInitialNoProviderDocument(tenant, revisionId, documentStateId, { expectedGeneration }))
            .resolves.toMatchObject({ id: documentStateId, status: "failed" });
        expect(confirmNoProviderDocument).toHaveBeenCalledWith({
            branchId: tenant.branchId, actorUserId: tenant.userId, revisionId, documentStateId, expectedGeneration,
        });
        await expect(controller.confirmInitialNoProviderDocument({ ...tenant, branchId: "other" }, revisionId, documentStateId,
            { expectedGeneration })).rejects.toMatchObject({ status: 404 });
        expect(confirmNoProviderDocument).toHaveBeenLastCalledWith(expect.objectContaining({ branchId: "other" }));
    });

    it.each([
        ["startDraft", RequestMethod.POST, "client/:clientId/draft"],
        ["getDraft", RequestMethod.GET, "client/:clientId/draft"],
        ["updateDraft", RequestMethod.PATCH, "drafts/:draftId"],
        ["discardDraft", RequestMethod.POST, "drafts/:draftId/discard"],
        ["previewDraft", RequestMethod.POST, "drafts/:draftId/preview"],
    ] as const)("protects %s with branch-manager authority", (methodName, httpMethod, path) => {
        const handler = AdminServiceRecordController.prototype[methodName];
        expect(Reflect.getMetadata(GUARDS_METADATA, handler) ?? []).toContain(BranchManagerGuard);
        expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(httpMethod);
        expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(path);
    });

    it("forwards the authenticated actor and branch to draft mutations", async () => {
        const body = { changes: { header: { momName: "Draft" } } };
        const response = { draft: { id: "draft-1" }, sourceChanged: false };
        adminServiceRecordEditService.startDraft.mockResolvedValue(response);
        adminServiceRecordEditService.updateDraft.mockResolvedValue(response);
        adminServiceRecordEditService.discardDraft.mockResolvedValue(response);
        adminServiceRecordEditService.previewDraft.mockResolvedValue(response);

        await expect(controller.startDraft(tenant, 42, body)).resolves.toBe(response);
        await expect(controller.updateDraft(tenant, "draft-1", {
            expectedDraftVersion: 1,
            changes: {},
        })).resolves.toBe(response);
        await expect(controller.discardDraft(tenant, "draft-1", { expectedDraftVersion: 2 })).resolves.toBe(response);
        await expect(controller.previewDraft(tenant, "draft-1", { expectedDraftVersion: 2 })).resolves.toBe(response);

        expect(adminServiceRecordEditService.startDraft).toHaveBeenCalledWith("branch-1", 42, "admin-1", body);
        expect(adminServiceRecordEditService.updateDraft).toHaveBeenCalledWith("branch-1", "draft-1", "admin-1", {
            expectedDraftVersion: 1,
            changes: {},
        });
        expect(adminServiceRecordEditService.discardDraft).toHaveBeenCalledWith("branch-1", "draft-1", "admin-1", {
            expectedDraftVersion: 2,
        });
        expect(adminServiceRecordEditService.previewDraft).toHaveBeenCalledWith("branch-1", "draft-1", "admin-1", {
            expectedDraftVersion: 2,
        }, { householdDisplay: false });
    });

    it("reads a draft through the branch-pinned service without creating one in the controller", async () => {
        const response = { draft: null, sourceChanged: false };
        adminServiceRecordEditService.getDraft.mockResolvedValue(response);

        await expect(controller.getDraft(tenant, 42)).resolves.toBe(response);
        expect(adminServiceRecordEditService.getDraft).toHaveBeenCalledWith("branch-1", 42);
    });
});
