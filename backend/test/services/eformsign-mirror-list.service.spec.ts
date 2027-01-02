import {
    EformsignMirrorListService,
    enrichMirrorPage,
    type MirrorListQuery,
} from "application/services/eformsign-mirror-list.service";
import { EformsignTemplateScopeService } from "application/services/eformsign-template-scope.service";
import { documentCustomerNameValue } from "application/utils/eformsign-document-customer-name";
import {
    MIRROR_RECIPIENT_NAME_KEY,
    MIRROR_UNASSIGNED_KEY,
} from "application/utils/eformsign-list-doc-from-mirror";
import { EformsignDocEntity } from "domain/entities/eformsign-doc.entity";
import { AreaTemplateEntity } from "domain/entities/area-template.entity";
import { createKrBusinessDayCalendar, KR_BUILTIN_HOLIDAYS } from "domain/utils/business-days";
import { createHolidayCalendarStub } from "../utils/holiday-calendar.stub";

function createMirrorDocument(overrides: {
    documentId: string;
    createdDate?: string;
    statusType?: string;
    stepType?: string;
    stepName?: string;
    templateId?: string | null;
    customerName?: string | null;
    documentName?: string | null;
    stepRecipientName?: string;
    clientId?: number | null;
    voidedAt?: Date | null;
    voidedBy?: string | null;
}): EformsignDocEntity {
    const createdDate = new Date(overrides.createdDate ?? "2026-07-01T00:00:00.000Z");
    return EformsignDocEntity.reconstitute({
        id: 1,
        documentId: overrides.documentId,
        documentName: overrides.documentName ?? `문서 ${overrides.documentId}`,
        documentNumber: `NO-${overrides.documentId}`,
        templateName: "표준 계약서",
        customerName: overrides.customerName === undefined ? "김고객" : overrides.customerName,
        creatorName: "생성자",
        lastEditorName: "편집자",
        stepRecipientTypes: ["05"],
        createdDate,
        updatedDate: createdDate,
        statusType: overrides.statusType ?? "060",
        statusDetail: "서명 요청됨",
        stepType: overrides.stepType ?? "01",
        stepIndex: "1",
        stepName: overrides.stepName ?? "이용자 서명",
        stepRecipientType: "05",
        stepRecipientName: overrides.stepRecipientName ?? "정다라",
        stepRecipientSms: "01012345678",
        expiredDate: new Date("2026-08-01T00:00:00.000Z"),
        expired: false,
        clientId: overrides.clientId === undefined ? null : overrides.clientId,
        documentKind: null,
        employeeScheduleId: null,
        templateId: overrides.templateId === undefined ? "template-1" : overrides.templateId,
        voidedAt: overrides.voidedAt,
        voidedBy: overrides.voidedBy,
    });
}

function createQuery(overrides: Partial<MirrorListQuery> = {}): MirrorListQuery {
    return {
        branchId: "branch-1",
        isHeadquarters: false,
        scope: "all",
        templateMatch: "include",
        ...overrides,
    };
}

describe("EformsignMirrorListService", () => {
    let repository: {
        findAllVisibleInMirror: jest.Mock;
        findAllVisibleInMirrorForHeadquarters: jest.Mock;
        findContractEndDatesByDocumentIds: jest.Mock;
        findByDocumentIdUnscoped: jest.Mock;
        findVoidedByNames: jest.Mock;
    };
    let service: EformsignMirrorListService;

    beforeEach(() => {
        repository = {
            findAllVisibleInMirror: jest.fn().mockResolvedValue([]),
            findAllVisibleInMirrorForHeadquarters: jest.fn().mockResolvedValue([]),
            findContractEndDatesByDocumentIds: jest.fn().mockResolvedValue(new Map()),
            findByDocumentIdUnscoped: jest.fn().mockResolvedValue(null),
            findVoidedByNames: jest.fn().mockResolvedValue(new Map()),
        };
        service = new EformsignMirrorListService(repository as never, createHolidayCalendarStub());
    });

    it("returns documents newest first, tie-broken by id", async () => {
        repository.findAllVisibleInMirror.mockResolvedValue([
            createMirrorDocument({ documentId: "doc-b", createdDate: "2026-07-01T00:00:00.000Z" }),
            createMirrorDocument({ documentId: "doc-c", createdDate: "2026-07-02T00:00:00.000Z" }),
            createMirrorDocument({ documentId: "doc-a", createdDate: "2026-07-01T00:00:00.000Z" }),
        ]);

        const { documents } = await service.buildList(createQuery());

        expect(documents.map((document) => document.id)).toEqual(["doc-c", "doc-a", "doc-b"]);
    });

    it("reads the headquarters scope from the method that includes unclaimed rows", async () => {
        repository.findAllVisibleInMirrorForHeadquarters.mockResolvedValue([
            createMirrorDocument({ documentId: "doc-hq" }),
        ]);

        const { documents } = await service.buildList(createQuery({ isHeadquarters: true }));

        expect(repository.findAllVisibleInMirrorForHeadquarters)
            .toHaveBeenCalledWith("branch-1");
        expect(documents.map((document) => document.id)).toEqual(["doc-hq"]);
    });

    it("selects a tab by status rather than by vendor inbox", async () => {
        repository.findAllVisibleInMirror.mockResolvedValue([
            createMirrorDocument({ documentId: "doc-open", statusType: "060" }),
            createMirrorDocument({ documentId: "doc-done", statusType: "050" }),
            createMirrorDocument({ documentId: "doc-gone", statusType: "080" }),
        ]);

        const inProgress = await service.buildList(createQuery({ scope: "in-progress" }));
        const completed = await service.buildList(createQuery({ scope: "completed" }));
        const rejected = await service.buildList(createQuery({ scope: "rejected" }));

        expect(inProgress.documents.map((d) => d.id)).toEqual(["doc-open"]);
        expect(completed.documents.map((d) => d.id)).toEqual(["doc-done"]);
        expect(rejected.documents.map((d) => d.id)).toEqual(["doc-gone"]);
    });

    it("puts a deleted document in the rejected tab, where the desktop shows it", async () => {
        // 047/049 land in the "unknown" category, which also holds every unrecognised
        // status — those belong in 진행 중, and only the deleted ones in 기간 만료.
        repository.findAllVisibleInMirror.mockResolvedValue([
            createMirrorDocument({ documentId: "doc-deleted", statusType: "049" }),
            createMirrorDocument({ documentId: "doc-strange", statusType: "999" }),
        ]);

        const rejected = await service.buildList(createQuery({ scope: "rejected" }));
        const inProgress = await service.buildList(createQuery({ scope: "in-progress" }));

        expect(rejected.documents.map((d) => d.id)).toEqual(["doc-deleted"]);
        expect(inProgress.documents.map((d) => d.id)).toEqual(["doc-strange"]);
    });

    it("applies template include and exclude across a comma-separated list", async () => {
        repository.findAllVisibleInMirror.mockResolvedValue([
            createMirrorDocument({ documentId: "doc-1", templateId: "t-1" }),
            createMirrorDocument({ documentId: "doc-2", templateId: "t-2" }),
            createMirrorDocument({ documentId: "doc-3", templateId: "t-9" }),
        ]);

        const included = await service.buildList(
            createQuery({ templateId: "t-1, t-2", templateMatch: "include" }),
        );
        const excluded = await service.buildList(
            createQuery({ templateId: "t-1, t-2", templateMatch: "exclude" }),
        );

        expect(included.documents.map((d) => d.id).sort()).toEqual(["doc-1", "doc-2"]);
        expect(excluded.documents.map((d) => d.id)).toEqual(["doc-3"]);
    });

    it("excludes deleted documents only when asked", async () => {
        repository.findAllVisibleInMirror.mockResolvedValue([
            createMirrorDocument({ documentId: "doc-live", statusType: "060" }),
            createMirrorDocument({ documentId: "doc-deleted", statusType: "047" }),
            createMirrorDocument({ documentId: "doc-deleted-legacy", statusType: "099" }),
        ]);

        const kept = await service.buildList(createQuery());
        const dropped = await service.buildList(createQuery({ excludeDeleted: true }));

        expect(kept.documents).toHaveLength(3);
        expect(dropped.documents.map((d) => d.id)).toEqual(["doc-live"]);
    });

    it("searches the recipient name, including by 초성", async () => {
        repository.findAllVisibleInMirror.mockResolvedValue([
            createMirrorDocument({ documentId: "doc-song", stepRecipientName: "정다라" }),
            createMirrorDocument({ documentId: "doc-park", stepRecipientName: "박수신" }),
        ]);

        const exact = await service.buildList(createQuery({ search: "정다" }));
        const chosung = await service.buildList(createQuery({ search: "ㅈㄷㄹ" }));

        expect(exact.documents.map((d) => d.id)).toEqual(["doc-song"]);
        expect(chosung.documents.map((d) => d.id)).toEqual(["doc-song"]);
    });

    it("searches the persisted customerName, including by Korean 초성", async () => {
        repository.findAllVisibleInMirror.mockResolvedValue([
            createMirrorDocument({
                documentId: "doc-1",
                customerName: "홍가람",
                documentName: "계약",
                stepRecipientName: "정다라",
            }),
        ]);

        const exact = await service.buildList(createQuery({ search: "홍가람" }));
        const chosung = await service.buildList(createQuery({ search: "ㅎㄱㄹ" }));

        expect(exact.documents.map((document) => document.id)).toEqual(["doc-1"]);
        expect(chosung.documents.map((document) => document.id)).toEqual(["doc-1"]);
    });

    it("serves a historical maternity target through the resolved template scope and name search", async () => {
        const scopeService = new EformsignTemplateScopeService(
            { findAll: jest.fn().mockResolvedValue([
                new AreaTemplateEntity("area-1", "Seoul", "active-template", "활성 계약서"),
            ]) } as never,
            { get: jest.fn().mockReturnValue(undefined) } as never,
        );
        const filter = await scopeService.resolveTemplateFilter("maternity", "branch-1");
        repository.findAllVisibleInMirror.mockResolvedValue([
            createMirrorDocument({
                documentId: "0123456789abcdef0123456789abcdef",
                templateId: "d1591da29590495d800f55f1d1fc1378",
                customerName: "홍가람",
            }),
        ]);

        const exact = await service.buildList(createQuery({
            templateId: filter?.templateId,
            search: "홍가람",
        }));
        const chosung = await service.buildList(createQuery({
            templateId: filter?.templateId,
            search: "ㅎㄱㄹ",
        }));

        expect(filter?.templateId).toContain("d1591da29590495d800f55f1d1fc1378");
        expect(exact.documents.map((document) => document.id)).toEqual([
            "0123456789abcdef0123456789abcdef",
        ]);
        expect(chosung.documents.map((document) => document.id)).toEqual([
            "0123456789abcdef0123456789abcdef",
        ]);
    });

    it("only searches recipient names the branch owns", async () => {
        // Headquarters sees unclaimed documents, but the API path builds its recipient-name
        // corpus from findAll(branchId), so their names are not searchable there.
        repository.findAllVisibleInMirrorForHeadquarters.mockResolvedValue([
            createMirrorDocument({
                documentId: "doc-unassigned",
                documentName: "무관한 제목",
                stepRecipientName: "박수신",
            }),
        ]);
        repository.findAllVisibleInMirror.mockResolvedValue([]);

        const { documents } = await service.buildList(
            createQuery({ isHeadquarters: true, search: "박수신" }),
        );

        expect(documents).toHaveLength(0);

        const customerSearch = await service.buildList(
            createQuery({ isHeadquarters: true, search: "김고객" }),
        );
        expect(customerSearch.documents.map((document) => document.id)).toEqual(["doc-unassigned"]);
    });

    it("attaches the contract end date to in-progress provider-review documents", async () => {
        repository.findAllVisibleInMirror.mockResolvedValue([
            createMirrorDocument({
                documentId: "doc-review",
                statusType: "070",
                stepType: "06",
                stepName: "제공기관 확인",
            }),
            createMirrorDocument({ documentId: "doc-waiting" }),
        ]);
        repository.findContractEndDatesByDocumentIds.mockResolvedValue(
            new Map([["doc-review", "2026-08-07"]]),
        );

        const { documents } = await service.buildList(createQuery());
        const byId = new Map(documents.map((document) => [document.id, document] as const));

        // Only the provider-review row is asked about, and only it carries the date.
        expect(repository.findContractEndDatesByDocumentIds).toHaveBeenCalledWith(["doc-review"]);
        expect(byId.get("doc-review")).toMatchObject({ contract_end_date: "2026-08-07" });
        expect(byId.get("doc-waiting")).not.toHaveProperty("contract_end_date");
    });

    it("filters by display status against the branch calendar, fetched once for the request", async () => {
        // End date Fri 2026-08-07, "today" Wed 2026-08-05 (KST). On the built-in calendar the
        // review window opens Thu 8/6, so the row is 서명 완료; a branch holiday on 8/6 moves
        // the window to Wed 8/5, so the same row is 검토 필요 for that branch.
        const branchCalendar = createKrBusinessDayCalendar([...KR_BUILTIN_HOLIDAYS, "2026-08-06"], {
            supportedYears: [2026],
        });
        repository.findAllVisibleInMirror.mockResolvedValue([
            createMirrorDocument({
                documentId: "doc-review",
                statusType: "070",
                stepType: "06",
                stepName: "제공기관 확인",
                clientId: 7,
            }),
        ]);
        repository.findContractEndDatesByDocumentIds.mockResolvedValue(
            new Map([["doc-review", "2026-08-07"]]),
        );

        jest.useFakeTimers({ now: new Date("2026-08-05T03:00:00.000Z") });
        try {
            const builtin = await service.buildList(createQuery({ displayStatus: "review" }));
            const stub = createHolidayCalendarStub();
            (stub.forBranch as jest.Mock).mockResolvedValue(branchCalendar);
            const branchService = new EformsignMirrorListService(repository as never, stub);
            const branch = await branchService.buildList(createQuery({ displayStatus: "review" }));
            const branchSigned = await branchService.buildList(createQuery({ displayStatus: "signed" }));

            expect(builtin.documents).toEqual([]);
            expect(branch.documents.map((document) => document.id)).toEqual(["doc-review"]);
            expect(branchSigned.documents).toEqual([]);
            expect(stub.forBranch).toHaveBeenCalledTimes(2);
            expect(stub.forBranch).toHaveBeenCalledWith("branch-1");
        } finally {
            jest.useRealTimers();
        }
    });

    it("leaves provider-review documents bare when no end date is recoverable", async () => {
        repository.findAllVisibleInMirror.mockResolvedValue([
            createMirrorDocument({
                documentId: "doc-review",
                statusType: "070",
                stepType: "06",
                stepName: "제공기관 확인",
            }),
        ]);
        repository.findContractEndDatesByDocumentIds.mockResolvedValue(new Map());

        const { documents } = await service.buildList(createQuery());

        expect(documents[0]).not.toHaveProperty("contract_end_date");
    });

    describe("buildDetailDisplayFields", () => {
        const calendar = createKrBusinessDayCalendar(KR_BUILTIN_HOLIDAYS, { supportedYears: [2026] });
        const reviewStep = {
            statusType: "070",
            stepType: "06",
            stepName: "제공기관 확인",
        };

        function stored(document: EformsignDocEntity) {
            repository.findByDocumentIdUnscoped.mockResolvedValue({ document, branchId: "branch-1" });
        }

        it("resolves an unclaimed provider-review contract to unassigned, never review", async () => {
            stored(createMirrorDocument({ documentId: "doc-unclaimed", ...reviewStep, clientId: null }));

            const fields = await service.buildDetailDisplayFields("doc-unclaimed", calendar);

            expect(repository.findByDocumentIdUnscoped).toHaveBeenCalledWith("doc-unclaimed");
            expect(fields).toEqual({ display_status: "unassigned", voided_at: null, voided_by_name: null });
        });

        it("resolves a claimed one with the same end date the list attaches", async () => {
            stored(createMirrorDocument({ documentId: "doc-claimed", ...reviewStep, clientId: 7 }));
            repository.findContractEndDatesByDocumentIds.mockResolvedValue(
                new Map([["doc-claimed", "2026-03-31"]]),
            );

            const fields = await service.buildDetailDisplayFields("doc-claimed", calendar);

            expect(repository.findContractEndDatesByDocumentIds).toHaveBeenCalledWith(["doc-claimed"]);
            expect(fields).toEqual({ display_status: "review", contract_end_date: "2026-03-31", voided_at: null, voided_by_name: null });
        });

        it("leaves the end date out when none is recoverable, as the list does", async () => {
            stored(createMirrorDocument({ documentId: "doc-claimed", ...reviewStep, clientId: 7 }));

            const fields = await service.buildDetailDisplayFields("doc-claimed", calendar);

            expect(fields).toEqual({ display_status: "review", voided_at: null, voided_by_name: null });
        });

        it("does not read the detail payload for a document outside the review step", async () => {
            stored(createMirrorDocument({ documentId: "doc-waiting", clientId: 7 }));

            const fields = await service.buildDetailDisplayFields("doc-waiting", calendar);

            expect(fields).toEqual({ display_status: "pending", voided_at: null, voided_by_name: null });
            expect(repository.findContractEndDatesByDocumentIds).not.toHaveBeenCalled();
            expect(repository.findVoidedByNames).not.toHaveBeenCalled();
        });

        it("returns null when the row no longer exists", async () => {
            await expect(service.buildDetailDisplayFields("gone", calendar)).resolves.toBeNull();
            expect(repository.findVoidedByNames).not.toHaveBeenCalled();
        });
        it.each(["파기 담당자", null, undefined])("returns only the void timestamp and actor name (%s)", async (name) => {
            const voidedAt = new Date("2026-10-14T00:00:00Z");
            stored(createMirrorDocument({ documentId: "voided", statusType: "072", voidedAt, voidedBy: "actor-id" }));
            repository.findVoidedByNames.mockResolvedValue(name === undefined ? new Map() : new Map([["actor-id", name]]));
            const fields = await service.buildDetailDisplayFields("voided", calendar);
            expect(fields).toEqual({ display_status: "voided", voided_at: voidedAt.toISOString(), voided_by_name: name ?? null });
            expect(repository.findVoidedByNames).toHaveBeenCalledTimes(1);
            expect(repository.findVoidedByNames).toHaveBeenCalledWith(["actor-id"]);
            expect(fields).not.toHaveProperty("voided_by");
            expect(fields).not.toHaveProperty("email");
        });
    });

    it.each(["072", "060", "042", "080"])("files and counts a voided %s row only in the rejected/expired bucket", async (statusType) => {
        repository.findAllVisibleInMirror.mockResolvedValue([
            createMirrorDocument({ documentId: "voided", statusType, voidedAt: new Date("2026-10-14T00:00:00Z") }),
            createMirrorDocument({ documentId: "completed", statusType: "072" }),
            createMirrorDocument({ documentId: "pending", statusType: "060" }),
        ]);
        const documents = await service.loadScopeDocuments(createQuery());
        const calendar = await createHolidayCalendarStub().forBranch("branch-1");
        const select = (overrides: Partial<MirrorListQuery>) => service.filterScope(documents, createQuery(overrides), calendar).documents;
        expect(select({ scope: "rejected" }).map((doc) => doc.id)).toEqual(["voided"]);
        expect(select({ statusCategory: "expired" })).toHaveLength(1);
        expect(select({ scope: "completed" }).map((doc) => doc.id)).toEqual(["completed"]);
        expect(select({ scope: "in-progress" }).map((doc) => doc.id)).toEqual(["pending"]);
        expect(select({ statusCategory: "drafting" }).map((doc) => doc.id)).toEqual(["pending"]);
        expect(select({ statusCategory: "in-progress" })).toHaveLength(0);
        expect(select({ displayStatus: "voided" }).map((doc) => doc.id)).toEqual(["voided"]);
    });

    it("splits the documents no client owns into open and closed ones", async () => {
        repository.findAllVisibleInMirror.mockResolvedValue([
            createMirrorDocument({ documentId: "linked", clientId: 7 }),
            createMirrorDocument({ documentId: "signing" }),
            createMirrorDocument({ documentId: "review", statusType: "070", stepType: "06" }),
            createMirrorDocument({ documentId: "completed", statusType: "072" }),
            createMirrorDocument({ documentId: "expired", statusType: "080" }),
            createMirrorDocument({ documentId: "deleted", statusType: "049" }),
        ]);

        const ids = async (overrides: Partial<MirrorListQuery>) =>
            (await service.buildList(createQuery(overrides))).documents.map((doc) => doc.id).sort();

        await expect(ids({})).resolves.toHaveLength(6);
        await expect(ids({ unlinked: "open" })).resolves.toEqual(["review", "signing"]);
        await expect(ids({ unlinked: "closed" })).resolves.toEqual(["completed", "expired"]);
    });

    it("does not read detail payloads when nothing sits in the provider-review step", async () => {
        repository.findAllVisibleInMirror.mockResolvedValue([
            createMirrorDocument({ documentId: "doc-waiting" }),
        ]);

        await service.buildList(createQuery());

        expect(repository.findContractEndDatesByDocumentIds).not.toHaveBeenCalled();
    });
});

describe("enrichMirrorPage", () => {
    const entity = createMirrorDocument({ documentId: "doc-1", customerName: "최고객" });

    it("fills in the customer name the list renders", async () => {
        const service = new EformsignMirrorListService({
            findAllVisibleInMirror: jest.fn().mockResolvedValue([entity]),
            findAllVisibleInMirrorForHeadquarters: jest.fn(),
        } as never, createHolidayCalendarStub());
        const { documents } = await service.buildList(createQuery());

        const [enriched] = enrichMirrorPage(documents);

        expect(documentCustomerNameValue(enriched!)).toBe("최고객");
    });

    it("falls back to the recipient name, but not when it is just the document title", async () => {
        // Adoption can put the document title in stepRecipientName; a title is not a
        // customer name, and the API path skips those for the same reason.
        const titled = createMirrorDocument({
            documentId: "doc-titled",
            customerName: null,
            documentName: "산모 계약서",
            stepRecipientName: "산모 계약서",
            clientId: 42,
        });
        const named = createMirrorDocument({
            documentId: "doc-named",
            customerName: null,
            stepRecipientName: "정다라",
            clientId: 42,
        });
        const service = new EformsignMirrorListService({
            findAllVisibleInMirror: jest.fn().mockResolvedValue([titled, named]),
            findAllVisibleInMirrorForHeadquarters: jest.fn(),
        } as never, createHolidayCalendarStub());
        const { documents } = await service.buildList(createQuery());

        const enriched = enrichMirrorPage(documents);
        const byId = new Map(enriched.map((document) => [document.id, document] as const));

        expect(documentCustomerNameValue(byId.get("doc-named")!)).toBe("정다라");
        expect(documentCustomerNameValue(byId.get("doc-titled")!)).toBeNull();
    });

    it("does not pass off the adoption sentinel as a customer name", async () => {
        // Adoption stores the literal word 수신자 when it had neither a recipient name nor
        // a document title. The API path's own lookup nulls it out before enrichment sees
        // it; emitting it here would put it on screen and stop the UI falling back to
        // 고객 미지정, which is the only signal that the name is still unknown.
        const sentinel = createMirrorDocument({
            documentId: "doc-sentinel",
            customerName: null,
            stepRecipientName: "수신자",
        });
        const service = new EformsignMirrorListService({
            findAllVisibleInMirror: jest.fn().mockResolvedValue([sentinel]),
            findAllVisibleInMirrorForHeadquarters: jest.fn(),
        } as never, createHolidayCalendarStub());
        const { documents } = await service.buildList(createQuery());

        expect(documentCustomerNameValue(enrichMirrorPage(documents)[0]!)).toBeNull();
    });

    it("never uses a current-step recipient for a branch-owned but unassigned row", async () => {
        const unassigned = createMirrorDocument({
            documentId: "doc-repaired-branch",
            customerName: null,
            stepRecipientName: "제공기관 검토자",
        });
        const service = new EformsignMirrorListService({
            findAllVisibleInMirror: jest.fn().mockResolvedValue([unassigned]),
            findAllVisibleInMirrorForHeadquarters: jest.fn(),
        } as never, createHolidayCalendarStub());

        const { documents } = await service.buildList(createQuery());

        expect(documents[0]?.[MIRROR_UNASSIGNED_KEY]).toBe(true);
        expect(documents[0]?.[MIRROR_RECIPIENT_NAME_KEY]).toBe("제공기관 검토자");
        expect(documentCustomerNameValue(enrichMirrorPage(documents)[0]!)).toBeNull();
    });
});
