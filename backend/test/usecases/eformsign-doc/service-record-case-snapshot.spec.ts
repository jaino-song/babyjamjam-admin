import { CreateAndSendServiceRecordSnapshotUsecase } from "application/usecases/eformsign-doc/create-and-send-service-record-snapshot.usecase";
import { LIST_ONLY_HISTORICAL_MATERNITY_TEMPLATE_IDS } from "application/utils/eformsign-historical-template-policy";

const TEST_PRINCIPAL = { branchId: "branch-1", globalRole: "owner" };
const createBoundary = () => ({
    withCredentials: jest.fn((
        _principal: unknown,
        _capability: unknown,
        operation: (credentials: { accessToken: string; refreshToken: string }) => unknown,
    ) => operation({ accessToken: "token", refreshToken: "refresh-token" })),
});

const dbDate = (day: number) => new Date(`2026-07-${String(day).padStart(2, "0")}T00:00:00.000Z`);

type PreparedChunk = {
    assignmentId: string | null;
    employeeName: string;
    days: unknown[];
    tier: number;
    templateId: string;
    sourceHash: string;
    compatibleSourceHashes: string[];
    documentName: string;
    chunkIndex: number;
    chunkCount: number;
    firstSessionIndex: number;
    lastSessionIndex: number;
};

type PersistedChunkLayout = {
    assignmentId: string | null;
    chunkIndex: number;
    chunkCount: number;
    firstSessionIndex: number;
    lastSessionIndex: number;
    employeeNameSnapshot: string;
};

/** base-only env (only EFORMSIGN_SERVICE_RECORD_TEMPLATE_ID set) — preserves the pre-multi-tier 5-only chunking. */
const BASE_ONLY_TIERS = [5];
const BASE_ONLY_TEMPLATE_BY_TIER = new Map([[5, "template-1"]]);

/** all 4 tiers configured (BJJ-multi-tier). */
const ALL_TIERS = [5, 10, 15, 20];
const ALL_TEMPLATE_BY_TIER = new Map([
    [5, "template-5"],
    [10, "template-10"],
    [15, "template-15"],
    [20, "template-20"],
]);

/** Calls the private buildCaseChunks(record, tiers, templateIdByTier) via cast. */
function callBuildCaseChunks(
    usecase: CreateAndSendServiceRecordSnapshotUsecase,
    record: ReturnType<typeof makeRecord>,
    tiers: number[],
    templateIdByTier: Map<number, string>,
    persistedLayout: PersistedChunkLayout[] = [],
): PreparedChunk[] {
    return (usecase as unknown as {
        buildCaseChunks(
            value: ReturnType<typeof makeRecord>,
            tiers: number[],
            templateIdByTier: Map<number, string>,
            persistedLayout?: PersistedChunkLayout[],
        ): PreparedChunk[];
    }).buildCaseChunks(record, tiers, templateIdByTier, persistedLayout);
}

function makeRecord() {
    return {
        id: "11111111-2222-3333-4444-555555555555",
        branchId: "branch-1",
        clientId: 10,
        status: "FINALIZING",
        startDate: dbDate(1),
        endDate: dbDate(12),
        requiredSessionCount: 7,
        formVersion: 1,
        momName: "김산모",
        momBirth: "900101",
        babyName: "김아기",
        babyBirth: "260701",
        deliveryType: "자연분만",
        babyWeight: "3.2",
        completedAt: new Date(),
        finalizationDueAt: new Date("2026-07-12T11:00:00.000Z"),
        finalizationStartedAt: new Date(),
        finalizedAt: null,
        documentsCompletedAt: null,
        finalizationAttempts: 1,
        nextAttemptAt: null,
        lastError: null,
        version: 1,
        createdAt: new Date(),
        updatedAt: new Date(),
        branch: { name: "인천 아이미래로" },
        client: { name: "김고객" },
        assignments: [
            {
                id: "assignment-a",
                scheduleId: 101,
                employeeId: 1,
                employeeNameSnapshot: "제공A",
                startDate: dbDate(1),
                endDate: dbDate(6),
            },
            {
                id: "assignment-b",
                scheduleId: 102,
                employeeId: 2,
                employeeNameSnapshot: "제공B",
                startDate: dbDate(7),
                endDate: dbDate(12),
            },
        ],
        days: Array.from({ length: 7 }, (_, index) => {
            const sessionIndex = index + 1;
            const secondProvider = sessionIndex === 7;
            return {
                scheduleId: secondProvider ? 102 : 101,
                caseSessionIndex: sessionIndex,
                employeeId: secondProvider ? 2 : 1,
                employeeNameSnapshot: secondProvider ? "제공B" : "제공A",
                serviceDate: dbDate(sessionIndex),
                answers: {},
                etcService: null,
                notes: null,
                paymentConfirmed: true,
                momApproval: "approved",
                clientSignature: null as string | null,
                locked: true,
            };
        }),
    };
}

function setup(options: { templateId?: string } = {}) {
    const snapshotChunk = {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        create: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockResolvedValue({}),
    };
    const eformsignDoc = {
        upsert: jest.fn().mockResolvedValue({}),
    };
    const serviceRecordCase = {
        findUnique: jest.fn(),
    };
    const prisma = {
        system_setting: { findUnique: async ({ where: { key } }: { where: { key: string } }) => {
            if (key !== "service_record_in_house_cutoff_at") throw new Error("Unexpected system setting read");
            return null;
        } },
        service_record_case: serviceRecordCase,
        service_record_snapshot_chunk: snapshotChunk,
        eformsign_doc: eformsignDoc,
    };
    const prismaWithTransaction = Object.assign(prisma, {
        $transaction: jest.fn(async (callback: (tx: typeof prisma) => Promise<unknown>) => callback(prisma)),
    });
    const remoteDocument = {
        id: "remote-doc-1",
        document_number: "SR-1",
        template: { id: "template-1", name: "제공기록지" },
        document_name: "서비스 제공기록지 - 김고객 (1/1) [SR-11111111-v1]",
        creator: { recipient_type: "01", id: "reviewer@example.com", name: "검토자" },
        last_editor: { recipient_type: "01", id: "editor@example.com", name: "최종 편집자" },
        created_date: Date.now(),
        updated_date: Date.now(),
        current_status: {
            status_type: "doc_accept_reviewer",
            status_doc_type: "진행중",
            status_doc_detail: "검토 요청",
            step_type: "06",
            step_index: "2",
            step_name: "제공업체 확인",
            step_recipients: [{ recipient_type: "01", id: "reviewer@example.com", name: "검토자" }],
            step_group: 0,
            expired_date: Date.now() + 86_400_000,
            _expired: false,
        },
    };
    const eformsignClient = {
        createDocument: jest.fn().mockRejectedValue(new TypeError("fetch failed")),
        findDocumentsByTitle: jest.fn().mockResolvedValue([remoteDocument]),
    };
    const credentialBoundary = createBoundary();
    const usecase = new CreateAndSendServiceRecordSnapshotUsecase(
        eformsignClient as never,
        prismaWithTransaction as never,
        credentialBoundary as never,
        {
            get: jest.fn((key: string) => (
                key === "EFORMSIGN_SERVICE_RECORD_TEMPLATE_ID" ? options.templateId : undefined
            )),
        } as never,
    );
    return { usecase, prisma: prismaWithTransaction, eformsignClient, remoteDocument, credentialBoundary };
}

describe("client-owned service record snapshot", () => {
    it("allows a complete record snapshot before the contracted end time", () => {
        const { usecase } = setup();
        const record = makeRecord();
        record.finalizationDueAt = new Date("2099-07-12T11:00:00.000Z");
        const validator = usecase as unknown as {
            assertReadyForSnapshot(value: ReturnType<typeof makeRecord>): void;
        };

        expect(() => validator.assertReadyForSnapshot(record)).not.toThrow();
    });

    it("splits at provider boundaries as well as the five-session template limit", () => {
        const { usecase } = setup();
        const chunks = callBuildCaseChunks(usecase, makeRecord(), BASE_ONLY_TIERS, BASE_ONLY_TEMPLATE_BY_TIER);

        expect(chunks.map((chunk) => [chunk.employeeName, chunk.days.length])).toEqual([
            ["제공A", 5],
            ["제공A", 1],
            ["제공B", 1],
        ]);
    });

    it("groups backfilled rows under the writing schedule even when their dates precede that assignment's range", () => {
        const { usecase } = setup();
        const record = makeRecord();
        // Provider B (schedule 102, range day 7..12) backfilled sessions 5 and 6, dated inside A's range.
        record.days = record.days.map((day) => day.caseSessionIndex === 5 || day.caseSessionIndex === 6
            ? { ...day, scheduleId: 102, employeeId: 2, employeeNameSnapshot: "제공B" }
            : day);
        const chunks = callBuildCaseChunks(usecase, record, BASE_ONLY_TIERS, BASE_ONLY_TEMPLATE_BY_TIER);

        expect(chunks.map((chunk) => [chunk.assignmentId, chunk.firstSessionIndex, chunk.lastSessionIndex])).toEqual([
            ["assignment-a", 1, 4],
            ["assignment-b", 5, 7],
        ]);
    });

    it("uses the preserved mom-name snapshot when the client row has been deleted", () => {
        const { usecase } = setup();
        const record = {
            ...makeRecord(),
            clientId: null,
            client: null,
        } as unknown as ReturnType<typeof makeRecord>;

        const chunks = callBuildCaseChunks(usecase, record, BASE_ONLY_TIERS, BASE_ONLY_TEMPLATE_BY_TIER);

        expect(chunks[0]?.documentName).toContain("김산모");
    });

    it("throws the not-configured error when the base 5회 template env is missing", () => {
        const usecase = new CreateAndSendServiceRecordSnapshotUsecase(
            {} as never,
            {} as never,
            createBoundary() as never,
            { get: jest.fn().mockReturnValue(undefined) } as never,
        );
        const reader = usecase as unknown as { getConfiguredTiers(): unknown };

        expect(() => reader.getConfiguredTiers()).toThrow(/EFORMSIGN_SERVICE_RECORD_TEMPLATE_ID/);
    });

    it.each([
        ...LIST_ONLY_HISTORICAL_MATERNITY_TEMPLATE_IDS,
        ...LIST_ONLY_HISTORICAL_MATERNITY_TEMPLATE_IDS.map((templateId) => `  ${templateId}  `),
    ])("rejects retired configured tiers before durable or provider work: %s", async (templateId) => {
        const { usecase, prisma, eformsignClient, credentialBoundary } = setup({ templateId });

        await expect(usecase.executeCase("branch-1", "case-1", TEST_PRINCIPAL))
            .rejects.toThrow("historical list-only");

        expect(prisma.service_record_case.findUnique).not.toHaveBeenCalled();
        expect(prisma.service_record_snapshot_chunk.findMany).not.toHaveBeenCalled();
        expect(prisma.service_record_snapshot_chunk.create).not.toHaveBeenCalled();
        expect(prisma.service_record_snapshot_chunk.update).not.toHaveBeenCalled();
        expect(prisma.eformsign_doc.upsert).not.toHaveBeenCalled();
        expect(credentialBoundary.withCredentials).not.toHaveBeenCalled();
        expect(eformsignClient.createDocument).not.toHaveBeenCalled();
    });

    it("sizes each provider segment to the smallest fitting tier and carries that tier's templateId", () => {
        const { usecase } = setup();
        // 제공A has 6 days (5회 doesn't fit → 10회), 제공B has 1 day (→ 5회).
        const chunks = callBuildCaseChunks(usecase, makeRecord(), ALL_TIERS, ALL_TEMPLATE_BY_TIER);

        expect(chunks.map((chunk) => [chunk.employeeName, chunk.days.length, chunk.tier, chunk.templateId])).toEqual([
            ["제공A", 6, 10, "template-10"],
            ["제공B", 1, 5, "template-5"],
        ]);
    });

    it("preserves durable session boundaries when larger tiers are enabled before a retry", () => {
        const { usecase } = setup();
        const record = makeRecord();
        record.requiredSessionCount = 10;
        record.assignments = [{ ...record.assignments[0]!, endDate: dbDate(10) }];
        record.days = Array.from({ length: 10 }, (_, index) => ({
            ...makeRecord().days[0]!,
            scheduleId: 101,
            employeeId: 1,
            employeeNameSnapshot: "제공A",
            caseSessionIndex: index + 1,
            serviceDate: dbDate(index + 1),
        }));
        const persistedLayout: PersistedChunkLayout[] = [
            {
                assignmentId: "assignment-a",
                chunkIndex: 1,
                chunkCount: 2,
                firstSessionIndex: 1,
                lastSessionIndex: 5,
                employeeNameSnapshot: "제공A",
            },
            {
                assignmentId: "assignment-a",
                chunkIndex: 2,
                chunkCount: 2,
                firstSessionIndex: 6,
                lastSessionIndex: 10,
                employeeNameSnapshot: "제공A",
            },
        ];

        const chunks = callBuildCaseChunks(
            usecase,
            record,
            ALL_TIERS,
            ALL_TEMPLATE_BY_TIER,
            persistedLayout,
        );

        expect(chunks.map((chunk) => [
            chunk.chunkIndex,
            chunk.firstSessionIndex,
            chunk.lastSessionIndex,
            chunk.tier,
            chunk.templateId,
        ])).toEqual([
            [1, 1, 5, 5, "template-5"],
            [2, 6, 10, 5, "template-5"],
        ]);
    });

    it("splits a segment longer than the max tier into a max-tier document plus a re-tiered remainder", () => {
        const { usecase } = setup();
        const record = makeRecord();
        record.requiredSessionCount = 23;
        record.assignments = [{ ...record.assignments[0]!, endDate: dbDate(23) }];
        record.days = Array.from({ length: 23 }, (_, index) => ({
            ...makeRecord().days[0]!,
            scheduleId: 101,
            employeeId: 1,
            employeeNameSnapshot: "제공A",
            caseSessionIndex: index + 1,
            serviceDate: dbDate(index + 1),
        }));
        const chunks = callBuildCaseChunks(usecase, record, ALL_TIERS, ALL_TEMPLATE_BY_TIER);

        expect(chunks.map((chunk) => [chunk.days.length, chunk.tier, chunk.templateId])).toEqual([
            [20, 20, "template-20"],
            [3, 5, "template-5"],
        ]);
    });

    it("changes sourceHash when a day's clientSignature changes (legacy session gets a signature)", () => {
        const { usecase } = setup();
        const buildChunks = (record: ReturnType<typeof makeRecord>) =>
            callBuildCaseChunks(usecase, record, BASE_ONLY_TIERS, BASE_ONLY_TEMPLATE_BY_TIER);

        const withoutSignature = makeRecord();
        withoutSignature.requiredSessionCount = 1;
        withoutSignature.days = [withoutSignature.days[0]!];
        const hashWithoutSignature = buildChunks(withoutSignature)[0]!.sourceHash;

        const withSignature = makeRecord();
        withSignature.requiredSessionCount = 1;
        withSignature.days = [{
            ...withSignature.days[0]!,
            clientSignature: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB",
        }];
        const hashWithSignature = buildChunks(withSignature)[0]!.sourceHash;

        expect(hashWithSignature).not.toBe(hashWithoutSignature);
    });

    it("accepts the pre-provider-name source hash for an already-created chunk", async () => {
        const { usecase, prisma } = setup();
        const record = makeRecord();
        record.requiredSessionCount = 1;
        record.days = [record.days[0]!];
        record.assignments = [record.assignments[0]!];
        const chunk = callBuildCaseChunks(
            usecase,
            record,
            BASE_ONLY_TIERS,
            BASE_ONLY_TEMPLATE_BY_TIER,
        )[0]!;
        const previousHash = chunk.compatibleSourceHashes[0];

        expect(previousHash).toBeDefined();
        expect(previousHash).not.toBe(chunk.sourceHash);
        prisma.service_record_snapshot_chunk.findMany.mockResolvedValueOnce([{
            id: "chunk-1",
            chunkIndex: 1,
            status: "CREATED",
            sourceHash: previousHash,
        }]);

        const prepareChunkRows = usecase as unknown as {
            prepareChunkRows(
                value: ReturnType<typeof makeRecord>,
                chunks: PreparedChunk[],
            ): Promise<unknown>;
        };
        await expect(prepareChunkRows.prepareChunkRows(record, [chunk])).resolves.toBeDefined();
        expect(prisma.service_record_snapshot_chunk.update).not.toHaveBeenCalled();
    });

    it("reconciles an ambiguous create attempt by title without creating a second document", async () => {
        const { usecase, prisma, eformsignClient, remoteDocument } = setup();
        const record = makeRecord();
        record.requiredSessionCount = 1;
        record.days = [record.days[0]!];
        record.assignments = [record.assignments[0]!];
        const chunk = callBuildCaseChunks(usecase, record, BASE_ONLY_TIERS, BASE_ONLY_TEMPLATE_BY_TIER)[0]!;
        const processor = usecase as unknown as {
            processChunk(params: Record<string, unknown>): Promise<string>;
        };
        const common = {
            record,
            chunk,
            chunkId: "chunk-1",
            chunkAttempts: 0,
            chunkClaimedAt: null,
            chunkCreateAttemptedAt: null,
            templateId: "template-1",
            accessToken: "access-token",
            reviewer: { name: "검토자", id: "reviewer@example.com" },
        };

        await expect(processor.processChunk({ ...common, chunkStatus: "PENDING" }))
            .rejects.toThrow("fetch failed");
        expect(eformsignClient.createDocument).toHaveBeenCalledWith(
            "access-token",
            expect.objectContaining({
                prefillFields: expect.arrayContaining([
                    { id: "제공기관 이름", value: "인천 아이미래로" },
                ]),
            }),
        );
        expect(prisma.service_record_snapshot_chunk.update).toHaveBeenLastCalledWith(expect.objectContaining({
            data: expect.objectContaining({ status: "RECONCILING" }),
        }));

        await expect(processor.processChunk({
            ...common,
            chunkStatus: "RECONCILING",
            chunkAttempts: 1,
            chunkCreateAttemptedAt: new Date(),
        })).resolves.toBe(remoteDocument.id);

        expect(eformsignClient.createDocument).toHaveBeenCalledTimes(1);
        expect(eformsignClient.findDocumentsByTitle).toHaveBeenCalledWith(
            "access-token",
            chunk["documentName"],
        );
        expect(prisma.eformsign_doc.upsert).toHaveBeenCalledWith(expect.objectContaining({
            where: { documentId: remoteDocument.id },
            create: expect.objectContaining({
                documentName: chunk.documentName,
                templateName: "제공기록지",
                customerName: "김산모",
                creatorName: "검토자",
                lastEditorName: "최종 편집자",
                stepRecipientTypes: "01",
                statusType: "072",
            }),
            update: expect.objectContaining({
                documentName: chunk.documentName,
                templateName: "제공기록지",
                customerName: "김산모",
                creatorName: "검토자",
                lastEditorName: "최종 편집자",
                stepRecipientTypes: "01",
                statusType: "072",
                statusDetail: "검토 요청",
                stepType: "06",
                stepIndex: "2",
                expired: false,
            }),
        }));
        expect(prisma.service_record_snapshot_chunk.update).toHaveBeenLastCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                status: "CREATED",
                eformsignDocumentId: remoteDocument.id,
            }),
        }));
    });

    it("selects every field consumed from existing snapshot documents", async () => {
        const record = makeRecord();
        record.requiredSessionCount = 1;
        record.days = [record.days[0]!];
        record.assignments = [record.assignments[0]!];
        const snapshotChunk = {
            findMany: jest.fn()
                .mockResolvedValueOnce([])
                .mockResolvedValueOnce([])
                .mockResolvedValueOnce([{
                    id: "chunk-1",
                    chunkIndex: 1,
                }]),
            deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
            create: jest.fn().mockResolvedValue({}),
            update: jest.fn().mockResolvedValue({}),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        };
        const eformsignDoc = {
            findMany: jest.fn().mockResolvedValue([{
                documentId: "existing-doc-1",
                snapshotChunkIndex: 1,
            }]),
        };
        const prisma = {
            system_setting: { findUnique: async ({ where: { key } }: { where: { key: string } }) => {
                if (key !== "service_record_in_house_cutoff_at") throw new Error("Unexpected system setting read");
                return null;
            } },
            service_record_case: {
                findUnique: jest.fn().mockResolvedValue(record),
            },
            service_record_snapshot_chunk: snapshotChunk,
            eformsign_doc: eformsignDoc,
        };
        const prismaWithTransaction = Object.assign(prisma, {
            $transaction: jest.fn(async (callback: (tx: typeof prisma) => Promise<unknown>) => callback(prisma)),
        });
        const usecase = new CreateAndSendServiceRecordSnapshotUsecase(
            {} as never,
            prismaWithTransaction as never,
            createBoundary() as never,
            {
                get: jest.fn((key: string) => (
                    key === "EFORMSIGN_SERVICE_RECORD_TEMPLATE_ID" ? "template-1" : undefined
                )),
            } as never,
        );

        await expect(usecase.executeCase("branch-1", record.id, TEST_PRINCIPAL)).resolves.toEqual({
            documentIds: ["existing-doc-1"],
            documentId: "existing-doc-1",
            chunkCount: 1,
        });

        expect(eformsignDoc.findMany).toHaveBeenCalledWith({
            where: {
                serviceRecordCaseId: record.id,
                snapshotVersion: record.formVersion,
                documentKind: "service_record_snapshot",
            },
            select: {
                documentId: true,
                snapshotChunkIndex: true,
            },
            orderBy: { snapshotChunkIndex: "asc" },
        });
    });

    it.each([
        {
            name: "only list display columns are pending",
            column: "\"eformsign_doc\".\"template_name\"",
            omittedColumns: [
                "templateName",
                "customerName",
                "creatorName",
                "lastEditorName",
                "stepRecipientTypes",
            ],
            preservedColumns: {
                documentKind: "service_record_snapshot",
                templateId: "template-1",
                documentName: expect.any(String),
            },
        },
        {
            name: "document name and number columns are also pending",
            column: "eformsign_doc.document_name",
            omittedColumns: [
                "documentName",
                "documentNumber",
                "templateName",
                "customerName",
                "creatorName",
                "lastEditorName",
                "stepRecipientTypes",
            ],
            preservedColumns: {
                documentKind: "service_record_snapshot",
                templateId: "template-1",
            },
        },
        {
            name: "all compatibility columns are pending",
            column: "eformsign_doc.document_kind",
            omittedColumns: [
                "documentKind",
                "employeeScheduleId",
                "templateId",
                "documentName",
                "documentNumber",
                "templateName",
                "customerName",
                "creatorName",
                "lastEditorName",
                "stepRecipientTypes",
            ],
            preservedColumns: {},
        },
    ])(
        "retries snapshot persistence with the applicable migration groups when $name",
        async ({ column, omittedColumns, preservedColumns }) => {
            const { usecase, prisma, remoteDocument } = setup();
            const record = makeRecord();
            record.requiredSessionCount = 1;
            record.days = [record.days[0]!];
            record.assignments = [record.assignments[0]!];
            const chunk = callBuildCaseChunks(
                usecase,
                record,
                BASE_ONLY_TIERS,
                BASE_ONLY_TEMPLATE_BY_TIER,
            )[0]!;
            const pendingColumnError = Object.assign(
                new Error(`The column ${column} does not exist`),
                {
                    code: "P2022",
                    meta: { column },
                },
            );
            prisma.eformsign_doc.upsert
                .mockRejectedValueOnce(pendingColumnError)
                .mockResolvedValueOnce({ id: 1 });
            const persister = usecase as unknown as {
                persistRemoteDocument(params: Record<string, unknown>): Promise<void>;
            };

            await expect(persister.persistRemoteDocument({
                record,
                chunk,
                chunkId: "chunk-1",
                templateId: "template-1",
                reviewer: {
                    name: "검토자",
                    id: "reviewer@example.com",
                    phoneNumber: "01012345678",
                },
                documentId: remoteDocument.id,
                remoteDocument,
            })).resolves.toBeUndefined();

            expect(prisma.$transaction).toHaveBeenCalledTimes(2);
            expect(prisma.eformsign_doc.upsert).toHaveBeenCalledTimes(2);
            const retry = prisma.eformsign_doc.upsert.mock.calls[1]![0];
            expect(retry.select).toEqual({ id: true });
            expect(retry.create).toEqual(expect.objectContaining(preservedColumns));
            expect(retry.update).toEqual(expect.objectContaining(preservedColumns));
            for (const omittedColumn of omittedColumns) {
                expect(retry.create).not.toHaveProperty(omittedColumn);
                expect(retry.update).not.toHaveProperty(omittedColumn);
            }
            expect(prisma.service_record_snapshot_chunk.update).toHaveBeenCalledTimes(1);
            expect(prisma.service_record_snapshot_chunk.update).toHaveBeenCalledWith({
                where: { id: "chunk-1", AND: { eformsignDocumentId: null } },
                data: {
                    status: "CREATED",
                    eformsignDocumentId: remoteDocument.id,
                    nextAttemptAt: null,
                    lastError: null,
                },
            });
        },
    );

    it.each([
        ["missing column metadata", undefined],
        ["an unknown column", "eformsign_doc.some_future_column"],
    ])("does not retry snapshot persistence when P2022 has %s", async (_name, column) => {
        const { usecase, prisma, remoteDocument } = setup();
        const record = makeRecord();
        record.requiredSessionCount = 1;
        record.days = [record.days[0]!];
        record.assignments = [record.assignments[0]!];
        const chunk = callBuildCaseChunks(
            usecase,
            record,
            BASE_ONLY_TIERS,
            BASE_ONLY_TEMPLATE_BY_TIER,
        )[0]!;
        const pendingColumnError = Object.assign(
            new Error("A required column does not exist"),
            {
                code: "P2022",
                ...(column ? { meta: { column } } : {}),
            },
        );
        prisma.eformsign_doc.upsert.mockRejectedValueOnce(pendingColumnError);
        const persister = usecase as unknown as {
            persistRemoteDocument(params: Record<string, unknown>): Promise<void>;
        };

        await expect(persister.persistRemoteDocument({
            record,
            chunk,
            chunkId: "chunk-1",
            templateId: "template-1",
            reviewer: {
                name: "검토자",
                id: "reviewer@example.com",
                phoneNumber: "01012345678",
            },
            documentId: remoteDocument.id,
            remoteDocument,
        })).rejects.toBe(pendingColumnError);

        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(prisma.eformsign_doc.upsert).toHaveBeenCalledTimes(1);
        expect(prisma.service_record_snapshot_chunk.update).not.toHaveBeenCalled();
    });
});
