import { Logger } from "@nestjs/common";
import { EformsignDocumentSnapshotService } from "application/services/eformsign-document-snapshot.service";
import { clientAgentTargetVersion } from "application/usecases/client/client-agent-target";
import { CreateEformsignDocParams, CreateEformsignDocUsecase } from "application/usecases/eformsign-doc/create-eformsign-doc.usecase";
import { ClientEntity } from "domain/entities/client.entity";
import type { IClientRepository } from "domain/repositories/client.repository.interface";
import { EformsignDocOwnershipConflictError } from "domain/repositories/eformsign-doc.repository.interface";
import { EFORMSIGN_DOCUMENT_KIND, EformsignDocEntity } from "domain/entities/eformsign-doc.entity";
import { createKrBusinessDayCalendar, KOREAN_HOLIDAY_CALENDAR, KR_BUILTIN_CALENDAR } from "domain/utils/business-days";
import { createHolidayCalendarStub } from "../../utils/holiday-calendar.stub";

/** A branch calendar over the given years: the built-in 2026 holidays plus the given branch-added days off. */
const branchCalendar = (extra: string[], supportedYears = [2026]) => createKrBusinessDayCalendar(
    [...(KOREAN_HOLIDAY_CALENDAR[2026] ?? []), ...extra],
    { supportedYears, version: "branch-test" },
);

describe("CreateEformsignDocUsecase", () => {
    const branchId = "branch-1";
    const documentId = "doc-1";

    const createClient = (id: number, phone: string | null): ClientEntity =>
        ClientEntity.reconstitute(
            id,
            `고객 ${id}`,
            null,
            phone,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            true,
            null,
            null,
            null,
            false,
            null,
        );

    const originalService = {
        duration: 20,
        fullPrice: "2000000",
        grant: "1600000",
        actualPrice: "400000",
        startDate: new Date("2026-01-12"),
        endDate: new Date("2026-02-06"),
    };

    const cutService = {
        duration: 18,
        fullPrice: "1800000",
        grant: "1440000",
        actualPrice: "360000",
        startDate: originalService.startDate,
        endDate: new Date("2026-02-05"),
        originalDuration: originalService.duration,
        originalFullPrice: originalService.fullPrice,
        originalGrant: originalService.grant,
        originalActualPrice: originalService.actualPrice,
    };

    const createParams = (overrides: Partial<CreateEformsignDocParams> = {}): CreateEformsignDocParams => ({
        documentId,
        clientId: 7,
        statusType: "060",
        statusDetail: "대기",
        stepType: "01",
        stepIndex: "1",
        stepName: "서명 요청",
        stepRecipientType: "01",
        stepRecipientName: "고객",
        stepRecipientSms: "010-1234-5678",
        expiredDate: new Date("2026-06-01T00:00:00.000Z"),
        linkToClient: true,
        ...overrides,
    });

    const eformsignDocRepository = {
        upsertByDocumentId: jest.fn(async (_branchId: string, doc: EformsignDocEntity) => doc),
    };
    const clientRepository = {
        findById: jest.fn(),
        findByPhone: jest.fn(),
        update: jest.fn(),
        updateIfTargetVersion: jest.fn<
            ReturnType<IClientRepository["updateIfTargetVersion"]>,
            Parameters<IClientRepository["updateIfTargetVersion"]>
        >(),
    };
    const documentSnapshotService = { bumpVersion: jest.fn() };

    let usecase: CreateEformsignDocUsecase;

    beforeEach(() => {
        jest.clearAllMocks();
        clientRepository.update.mockReset();
        clientRepository.updateIfTargetVersion.mockReset().mockImplementation(async (branch, id, version, updates, calendar) => {
            const client: ClientEntity | null = await clientRepository.findById.getMockImplementation()?.(branch, id);
            if (!client || clientAgentTargetVersion(client) !== version) return null;

            // Reuse configured storage failures without recording a call to the legacy update method.
            await clientRepository.update.getMockImplementation()?.(branch, client);
            client.update(updates, calendar);
            return client;
        });
        documentSnapshotService.bumpVersion.mockReset().mockResolvedValue(1);
        usecase = new CreateEformsignDocUsecase(
            eformsignDocRepository as never,
            clientRepository as never, createHolidayCalendarStub(),
            documentSnapshotService as unknown as EformsignDocumentSnapshotService,
        );
    });

    it.each([true, false])("bumps the branch snapshot once after saving (linkToClient=%s)", async (linkToClient) => {
        clientRepository.findById.mockResolvedValue(createClient(7, "010-1234-5678"));

        const result = await usecase.execute(branchId, createParams({ linkToClient }));

        expect(result).toBe(await eformsignDocRepository.upsertByDocumentId.mock.results[0]?.value);
        expect(result.warnings).toBeUndefined();
        expect(documentSnapshotService.bumpVersion).toHaveBeenCalledTimes(1);
        expect(documentSnapshotService.bumpVersion).toHaveBeenCalledWith(branchId);
    });

    it("does not bump the snapshot when the document write throws", async () => {
        clientRepository.findById.mockResolvedValue(createClient(7, "010-1234-5678"));
        const error = new Error("document write failed");
        eformsignDocRepository.upsertByDocumentId.mockRejectedValueOnce(error);

        await expect(usecase.execute(branchId, createParams())).rejects.toBe(error);

        expect(documentSnapshotService.bumpVersion).not.toHaveBeenCalled();
    });

    it("keeps the saved result unchanged when snapshot invalidation rejects", async () => {
        clientRepository.findById.mockResolvedValue(createClient(7, "010-1234-5678"));
        documentSnapshotService.bumpVersion.mockRejectedValueOnce(new Error("private cache connection details"));
        const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);

        try {
            const result = await usecase.execute(branchId, createParams());

            expect(result).toBe(await eformsignDocRepository.upsertByDocumentId.mock.results[0]?.value);
            expect(result.warnings).toBeUndefined();
            expect(documentSnapshotService.bumpVersion).toHaveBeenCalledTimes(1);
            expect(documentSnapshotService.bumpVersion).toHaveBeenCalledWith(branchId);
            expect(warn).toHaveBeenCalledTimes(1);
            expect(warn).toHaveBeenCalledWith("Failed to invalidate document snapshot after document creation");
        } finally {
            warn.mockRestore();
        }
    });

    it("creates the document when the optional snapshot service is absent", async () => {
        clientRepository.findById.mockResolvedValue(createClient(7, "010-1234-5678"));
        const usecaseWithoutSnapshot = new CreateEformsignDocUsecase(
            eformsignDocRepository as never,
            clientRepository as never,
            createHolidayCalendarStub(),
        );

        const result = await usecaseWithoutSnapshot.execute(branchId, createParams());

        expect(result).toBe(await eformsignDocRepository.upsertByDocumentId.mock.results[0]?.value);
        expect(result.warnings).toBeUndefined();
    });

    it("skips snapshot invalidation when the branch id is empty", async () => {
        clientRepository.findById.mockResolvedValue(createClient(7, "010-1234-5678"));

        const result = await usecase.execute("", createParams());

        expect(result.documentId).toBe(documentId);
        expect(documentSnapshotService.bumpVersion).not.toHaveBeenCalled();
    });

    it.each([true, false])("rejects a foreign client before saving (linkToClient=%s)", async (linkToClient) => {
        clientRepository.findById.mockResolvedValue(null);
        clientRepository.findByPhone.mockResolvedValue(null);

        await expect(usecase.execute(branchId, createParams({ clientId: 999, linkToClient })))
            .rejects.toMatchObject({
                status: 404,
                response: expect.objectContaining({ code: "RESOURCE_NOT_FOUND", outcome: "NOT_APPLIED" }),
            });

        expect(clientRepository.findById).toHaveBeenCalledWith(branchId, 999);
        expect(eformsignDocRepository.upsertByDocumentId).not.toHaveBeenCalled();
        expect(clientRepository.update).not.toHaveBeenCalled();
        expect(documentSnapshotService.bumpVersion).not.toHaveBeenCalled();
    });

    it("links the explicit client when recipient phone matches that client", async () => {
        const client = createClient(7, "010-1234-5678");
        clientRepository.findById.mockResolvedValue(client);
        clientRepository.findByPhone.mockResolvedValue(client);

        const result = await usecase.execute(branchId, createParams());

        expect(result.clientId).toBe(7);
        expect(result.documentKind).toBe(EFORMSIGN_DOCUMENT_KIND.CONTRACT);
        expect(eformsignDocRepository.upsertByDocumentId).toHaveBeenCalledWith(
            branchId,
            expect.objectContaining({ clientId: 7, documentId }),
        );
        expect(clientRepository.updateIfTargetVersion).toHaveBeenCalledTimes(1);
        expect(clientRepository.updateIfTargetVersion).toHaveBeenCalledWith(
            branchId, client.id, clientAgentTargetVersion(client), { eDocId: documentId }, KR_BUILTIN_CALENDAR,
        );
        expect(clientRepository.update).not.toHaveBeenCalled();
    });

    it("retries an unversioned link with the version from the second read", async () => {
        const client = Object.assign(createClient(7, "010-1234-5678"), originalService);
        const current = Object.assign(createClient(7, "010-1234-5678"), cutService);
        const firstVersion = clientAgentTargetVersion(client);
        const currentVersion = clientAgentTargetVersion(current);
        clientRepository.findById.mockResolvedValueOnce(client).mockResolvedValueOnce(current);
        clientRepository.updateIfTargetVersion.mockResolvedValueOnce(null).mockResolvedValueOnce(current);

        const result = await usecase.execute(branchId, createParams());

        expect(firstVersion).not.toBe(currentVersion);
        expect(clientRepository.findById.mock.calls).toEqual([[branchId, client.id], [branchId, client.id]]);
        expect(clientRepository.updateIfTargetVersion.mock.calls).toEqual([
            [branchId, client.id, firstVersion, { eDocId: documentId }, KR_BUILTIN_CALENDAR],
            [branchId, client.id, currentVersion, { eDocId: documentId }, KR_BUILTIN_CALENDAR],
        ]);
        expect(result.warnings).toBeUndefined();
    });

    it.each([true, false])("returns the document with a link warning after a conflict (client still exists: %s)", async (clientStillExists) => {
        const client = createClient(7, "010-1234-5678");
        clientRepository.findById.mockResolvedValueOnce(client).mockResolvedValueOnce(clientStillExists ? client : null);
        clientRepository.updateIfTargetVersion.mockResolvedValue(null);

        const result = await usecase.execute(branchId, createParams());

        expect(result).toBe(await eformsignDocRepository.upsertByDocumentId.mock.results[0]?.value);
        expect(result.documentId).toBe(documentId);
        expect(result.warnings).toEqual(["client_link_failed"]);
        expect(clientRepository.findById.mock.calls).toEqual([[branchId, client.id], [branchId, client.id]]);
        expect(clientRepository.updateIfTargetVersion).toHaveBeenCalledTimes(clientStillExists ? 2 : 1);
        expect(clientRepository.update).not.toHaveBeenCalled();
    });

    it("uses the supplied target version once and does not reread after a conflict", async () => {
        const client = createClient(7, "010-1234-5678");
        clientRepository.findById.mockResolvedValue(client);
        clientRepository.updateIfTargetVersion.mockResolvedValue(null);

        const result = await usecase.execute(branchId, createParams({ clientTargetVersion: "approved-version" }));

        expect(clientRepository.updateIfTargetVersion).toHaveBeenCalledTimes(1);
        expect(clientRepository.updateIfTargetVersion).toHaveBeenCalledWith(
            branchId, client.id, "approved-version", { eDocId: documentId }, KR_BUILTIN_CALENDAR,
        );
        expect(clientRepository.findById).toHaveBeenCalledTimes(1);
        expect(result.warnings).toEqual(["client_link_failed"]);
    });

    it("preserves a session cut committed between reading a client and linking the document", async () => {
        let stored = Object.assign(createClient(7, "010-1234-5678"), originalService);
        clientRepository.findById.mockImplementation(async () =>
            Object.assign(createClient(stored.id, stored.phone), stored),
        );
        clientRepository.updateIfTargetVersion.mockImplementation(async (_branch, _id, version, updates, calendar) => {
            if (clientAgentTargetVersion(stored) !== version) return null;
            stored.update(updates, calendar);
            return stored;
        });
        clientRepository.update.mockImplementation(async (_branch, client: typeof stored) => {
            stored = client;
            return stored;
        });
        eformsignDocRepository.upsertByDocumentId.mockImplementationOnce(async (_branch, doc) => {
            stored = Object.assign(createClient(7, "010-1234-5678"), cutService);
            return doc;
        });

        const result = await usecase.execute(branchId, createParams());

        expect(stored).toMatchObject({ ...cutService, eDocId: documentId });
        expect(result.warnings).toBeUndefined();
    });

    it("links a cut client whose count is below the business days in its service period", () => {
        const client = Object.assign(createClient(7, "010-1234-5678"), cutService);
        expect(KR_BUILTIN_CALENDAR.countBusinessDays("2026-01-12", "2026-02-05")).toBe(19);

        client.update({ eDocId: documentId }, KR_BUILTIN_CALENDAR);

        expect(client).toMatchObject({ ...cutService, eDocId: documentId });
    });

    it("always prefers the supplied client id over a recipient phone match", async () => {
        const suppliedClient = createClient(7, "010-0000-0000");
        const phoneMatchedClient = createClient(12, "01012345678");
        clientRepository.findById.mockResolvedValue(suppliedClient);
        clientRepository.findByPhone.mockResolvedValue(phoneMatchedClient);

        const result = await usecase.execute(branchId, createParams());

        expect(result.clientId).toBe(7);
        expect(eformsignDocRepository.upsertByDocumentId).toHaveBeenCalledWith(
            branchId,
            expect.objectContaining({ clientId: 7, documentId }),
        );
        expect(suppliedClient.eDocId).toBe(documentId);
        expect(clientRepository.findByPhone).not.toHaveBeenCalled();
    });

    it.each([true, false])("never falls back to a recipient-phone client when the supplied one does not exist (linkToClient=%s)", async (linkToClient) => {
        const phoneMatchedClient = createClient(12, "01012345678");
        clientRepository.findById.mockResolvedValue(null);
        clientRepository.findByPhone.mockResolvedValue(phoneMatchedClient);

        await expect(usecase.execute(branchId, createParams({ linkToClient })))
            .rejects.toMatchObject({
                status: 404,
                response: expect.objectContaining({ code: "RESOURCE_NOT_FOUND", outcome: "NOT_APPLIED" }),
            });

        expect(clientRepository.findByPhone).not.toHaveBeenCalled();
        expect(eformsignDocRepository.upsertByDocumentId).not.toHaveBeenCalled();
        expect(clientRepository.update).not.toHaveBeenCalled();
        expect(phoneMatchedClient.eDocId).toBeNull();
    });

    describe("branch calendar", () => {
        // 2026-05-04..08 has 4 business days (5/5 is a holiday); the branch adds 5/7 off.
        const createClientWithPeriod = (): ClientEntity =>
            ClientEntity.reconstitute(
                7, "고객 7", null, "010-1234-5678", null, null, null, null, null,
                new Date("2026-05-04T00:00:00.000Z"), new Date("2026-05-08T00:00:00.000Z"),
                null, true, null, null, null, false, null,
            );

        it("derives the linked client's duration with the branch calendar, loaded fresh", async () => {
            const holidayCalendar = createHolidayCalendarStub();
            (holidayCalendar.forBranch as jest.Mock).mockResolvedValue(branchCalendar(["2026-05-07"]));
            const branchUsecase = new CreateEformsignDocUsecase(
                eformsignDocRepository as never,
                clientRepository as never,
                holidayCalendar,
            );
            const client = createClientWithPeriod();
            clientRepository.findById.mockResolvedValue(client);

            await branchUsecase.execute(branchId, createParams());

            expect(holidayCalendar.forBranch).toHaveBeenCalledWith(branchId, { fresh: true });
            expect(client.duration).toBe(3);
        });

        it("passes the fresh branch calendar to the locked target-version write", async () => {
            const calendar = branchCalendar(["2026-05-07"]);
            const holidayCalendar = createHolidayCalendarStub();
            (holidayCalendar.forBranch as jest.Mock).mockResolvedValue(calendar);
            const updateIfTargetVersion = jest.fn().mockResolvedValue(createClientWithPeriod());
            const branchUsecase = new CreateEformsignDocUsecase(
                eformsignDocRepository as never,
                { ...clientRepository, updateIfTargetVersion } as never,
                holidayCalendar,
            );
            clientRepository.findById.mockResolvedValue(createClientWithPeriod());

            await branchUsecase.execute(branchId, createParams({ clientTargetVersion: "version-1" }));

            expect(updateIfTargetVersion).toHaveBeenCalledWith(
                branchId,
                7,
                "version-1",
                { eDocId: documentId },
                calendar,
            );
        });
    });

    it("returns a warning while keeping the document when client linking fails", async () => {
        const client = createClient(7, "010-1234-5678");
        clientRepository.findById.mockResolvedValue(client);
        clientRepository.update.mockRejectedValue(new Error("link failed"));

        const result = await usecase.execute(branchId, createParams());

        expect(result.documentId).toBe(documentId);
        expect(result.warnings).toEqual(["client_link_failed"]);
        expect(eformsignDocRepository.upsertByDocumentId).toHaveBeenCalledTimes(1);
        expect(documentSnapshotService.bumpVersion).toHaveBeenCalledTimes(1);
        expect(documentSnapshotService.bumpVersion).toHaveBeenCalledWith(branchId);
    });

    it("keeps an existing ready projection intact while adoption assigns ownership", async () => {
        const client = createClient(7, "010-1234-5678");
        clientRepository.findById.mockResolvedValue(client);

        await usecase.execute(branchId, createParams({
            preserveExistingMirrorProjection: true,
        }));

        expect(eformsignDocRepository.upsertByDocumentId).toHaveBeenCalledWith(
            branchId,
            expect.objectContaining({ clientId: 7, documentId }),
            { preserveExistingMirrorProjection: true },
        );
    });

    it("falls back to the supplied client when recipient phone has no client match", async () => {
        const client = createClient(7, "010-0000-0000");
        clientRepository.findById.mockResolvedValue(client);
        clientRepository.findByPhone.mockResolvedValue(null);

        const result = await usecase.execute(branchId, createParams());

        expect(result.clientId).toBe(7);
        expect(clientRepository.updateIfTargetVersion).toHaveBeenCalledWith(
            branchId, client.id, clientAgentTargetVersion(client), { eDocId: documentId }, KR_BUILTIN_CALENDAR,
        );
    });

    it.each([true, false])("threads the inferred owner expectation (preserveProjection=%s)", async (preserveExistingMirrorProjection) => {
        clientRepository.findById.mockResolvedValue(createClient(7, "01012345678"));

        await usecase.execute(branchId, createParams({
            preserveExistingMirrorProjection,
            expectedOwnerClientId: 7,
        }));

        expect(eformsignDocRepository.upsertByDocumentId).toHaveBeenCalledWith(
            branchId,
            expect.objectContaining({ clientId: 7 }),
            {
                ...(preserveExistingMirrorProjection ? { preserveExistingMirrorProjection: true } : {}),
                expectedOwnerClientId: 7,
            },
        );
    });

    it.each([undefined, "version-1"])("propagates ownership conflict before any client pointer write (version=%s)", async (clientTargetVersion) => {
        const client = createClient(7, "01012345678");
        clientRepository.findById.mockResolvedValue(client);
        const conflict = new EformsignDocOwnershipConflictError(documentId);
        eformsignDocRepository.upsertByDocumentId.mockRejectedValueOnce(conflict);
        const updateIfTargetVersion = jest.fn();
        const fencedUsecase = new CreateEformsignDocUsecase(
            eformsignDocRepository as never,
            { ...clientRepository, updateIfTargetVersion } as never,
            createHolidayCalendarStub(),
        );

        await expect(fencedUsecase.execute(branchId, createParams({
            preserveExistingMirrorProjection: true,
            expectedOwnerClientId: 7,
            clientTargetVersion,
        }))).rejects.toBe(conflict);

        expect(client.eDocId).toBeNull();
        expect(clientRepository.update).not.toHaveBeenCalled();
        expect(updateIfTargetVersion).not.toHaveBeenCalled();
    });

    it("stores service-record snapshot linkage without updating the client contract pointer", async () => {
        clientRepository.findById.mockResolvedValue(createClient(7, "01012345678"));
        const result = await usecase.execute(branchId, createParams({
            documentId: "service-record-doc-1",
            documentName: "서비스 제공기록지 - 김고객",
            linkToClient: false,
            documentKind: EFORMSIGN_DOCUMENT_KIND.SERVICE_RECORD_SNAPSHOT,
            employeeScheduleId: 33,
            templateId: "service-record-template-1",
        }));

        expect(result.documentKind).toBe(EFORMSIGN_DOCUMENT_KIND.SERVICE_RECORD_SNAPSHOT);
        expect(result.employeeScheduleId).toBe(33);
        expect(result.templateId).toBe("service-record-template-1");
        expect(result.documentName).toBe("서비스 제공기록지 - 김고객");
        expect(clientRepository.findById).toHaveBeenCalledWith(branchId, 7);
        expect(clientRepository.update).not.toHaveBeenCalled();
    });

    it("stores a known template name", async () => {
        const client = createClient(7, "010-1234-5678");
        clientRepository.findById.mockResolvedValue(client);

        const result = await usecase.execute(branchId, createParams({
            templateName: "표준 계약서",
        }));

        expect(result.templateName).toBe("표준 계약서");
    });

    it("stores the customer name the caller carried", async () => {
        const client = createClient(7, "010-1234-5678");
        clientRepository.findById.mockResolvedValue(client);

        const result = await usecase.execute(branchId, createParams({
            customerName: "김산모",
        }));

        expect(result.customerName).toBe("김산모");
    });

    it("leaves the customer name null rather than substituting the linked client", async () => {
        // A document with no customer-name field is resolved by the list's own chain, not
        // from the client row — so filling it in here would make the mirror disagree with
        // what the list shows.
        const client = createClient(7, "010-1234-5678");
        clientRepository.findById.mockResolvedValue(client);

        const result = await usecase.execute(branchId, createParams({}));

        expect(result.customerName).toBeNull();
    });
});
