import { enqueueContractEndDateSync } from "infrastructure/database/utils/enqueue-contract-end-date-sync";
import {
    ServiceRecordEditConflictError,
    ServiceRecordEditNotFoundError,
    ServiceRecordRevisionOperationUnresolvedError,
} from "domain/errors/service-record-edit.error";
import { Prisma } from "@prisma/client";
import { ConflictException } from "@nestjs/common";
import { getServiceRecordTokenExpiresAt } from "domain/constants/service-record-link-message";
import type {
    ServiceRecordEditConfirmCasePlan,
    ServiceRecordEditConfirmPlan,
    ServiceRecordEditConfirmSnapshot,
    ServiceRecordEditHouseholdSnapshot,
    ServiceRecordEditSource,
} from "domain/repositories/service-record-edit.repository.interface";
import {
    assertNoBlockingRevisionDocumentStates,
    ServiceRecordEditRepository,
} from "infrastructure/database/repositories/service-record-edit.repository";

// Its own spec covers the queued row; here only when a confirm asks for it matters.
jest.mock("infrastructure/database/utils/enqueue-contract-end-date-sync", () => ({
    enqueueContractEndDateSync: jest.fn().mockResolvedValue(undefined),
}));
const enqueueEndDateSync = jest.mocked(enqueueContractEndDateSync);
beforeEach(() => enqueueEndDateSync.mockClear());

const branchId = "11111111-1111-4111-8111-111111111111";
const caseId = "22222222-2222-4222-8222-222222222222";
const draftId = "33333333-3333-4333-8333-333333333333";
const actorId = "44444444-4444-4444-8444-444444444444";
const system_setting = { findUnique: async ({ where: { key } }: { where: { key: string } }) => {
    if (key !== "service_record_in_house_cutoff_at") throw new Error("Unexpected system setting read");
    return null;
} };

function draftRow(overrides: Record<string, unknown> = {}) {
    return {
        id: draftId,
        branchId,
        serviceRecordCaseId: caseId,
        createdByUserId: actorId,
        updatedByUserId: actorId,
        discardedByUserId: null,
        sourceCaseVersion: 7,
        sourceFingerprint: "source-fingerprint",
        sourceSnapshot: { status: "IN_PROGRESS", submittedAt: null },
        changes: { header: { momName: "Before" } },
        draftVersion: 1,
        status: "ACTIVE",
        createdAt: new Date("2026-09-08T00:00:00.000Z"),
        updatedAt: new Date("2026-09-08T00:00:00.000Z"),
        discardedAt: null,
        ...overrides,
    };
}

function revisionRow(overrides: Record<string, unknown> = {}) {
    return {
        id: "55555555-5555-4555-8555-555555555555",
        branchId,
        serviceRecordCaseId: caseId,
        revisionNumber: 1,
        confirmedByUserId: actorId,
        confirmedAt: new Date("2026-09-08T00:00:00.000Z"),
        payload: { sessions: [] },
        plannedSessions: [{ sessionIndex: 1, serviceDate: "2026-09-08", assignmentId: "assignment-1" }],
        provenance: { sourceCaseVersion: 7, sourceFingerprint: "source-fingerprint" },
        formVersionAtConfirm: 1,
        snapshotReference: "snapshot-1",
        ...overrides,
    };
}

function uniqueError(): Error {
    return Object.assign(new Error("duplicate active draft"), { code: "P2002" });
}

const sqlText = (value: unknown): string => {
    if (value && typeof value === "object" && "strings" in value) {
        return ((value as { strings: string[] }).strings ?? []).join("");
    }
    return String(value);
};

const sqlTextWithValues = (value: unknown): string => {
    if (value && typeof value === "object" && "strings" in value && "values" in value) {
        const sql = value as { strings?: unknown; values?: unknown };
        const strings = Array.isArray(sql.strings) ? sql.strings : [];
        const values = Array.isArray(sql.values) ? sql.values : [];
        return strings.map((part, index) => (
            `${String(part)}${index < values.length ? sqlTextWithValues(values[index]) : ""}`
        )).join("");
    }
    return sqlText(value);
};

function transactionalPrisma<T extends Record<string, unknown>>(transactionClient: T) {
    return {
        $transaction: jest.fn(async (callback: (client: T) => Promise<unknown>) => callback(Object.assign(transactionClient, { system_setting }))),
    };
}

function automationDelegates() {
    return {
        message_trigger_rule: { findUnique: jest.fn().mockResolvedValue({ id: "marker" }) },
        message_trigger_job: { upsert: jest.fn(), updateMany: jest.fn() },
    };
}

function futureSource(): ServiceRecordEditSource {
    const assignmentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    return {
        caseId,
        caseVersion: 7,
        formVersion: 3,
        caseLifecycle: {
            status: "IN_PROGRESS",
            completedAt: null,
            finalizationDueAt: null,
            finalizationStartedAt: null,
            finalizedAt: null,
            documentsCompletedAt: null,
        },
        requiredSessionCount: 2,
        startDate: "2026-09-01",
        endDate: "2026-09-02",
        header: {
            momName: "산모",
            momBirth: "900101",
            babyName: "아기",
            babyBirth: "260901",
            deliveryType: "자연분만",
            babyWeight: "3.2",
        },
        sessions: [{
            id: "day-1",
            branchId,
            sourceRowId: "day-1",
            scheduleId: 55,
            sessionIndex: 1,
            rawCaseSessionIndex: 1,
            rawSessionIndex: 1,
            ambiguous: false,
            serviceDate: "2026-09-01",
            answers: {},
            etcService: null,
            notes: null,
            paymentConfirmed: false,
            momApproval: null,
            clientSignature: null,
            clientSignedAt: null,
            locked: false,
            submittedAt: null,
            employeeId: 9,
            employeeNameSnapshot: "제공자",
            formVersion: 3,
        }],
        assignments: [{
            id: assignmentId,
            branchId,
            serviceRecordCaseId: caseId,
            scheduleId: 55,
            employeeId: 9,
            startDate: "2026-09-01",
            endDate: "2026-09-02",
            replaced: false,
            employeeName: "제공자",
            scheduleStartDate: "2026-09-01",
            scheduleEndDate: "2026-09-02",
            scheduleTerminatedAt: null,
            primaryEmployeeId: 9,
            secondaryEmployeeId: null,
            primaryEmployeeName: "제공자",
        }],
        plannedSessions: [
            { sessionIndex: 1, serviceDate: "2026-09-01" },
            { sessionIndex: 2, serviceDate: "2026-09-02" },
        ],
        client: {
            id: 101,
            branchId,
            name: "산모",
            duration: 2,
            startDate: "2026-09-01",
            endDate: "2026-09-02",
            serviceStatus: "in_progress",
        },
    };
}

describe("ServiceRecordEditRepository", () => {
    it("creates one active draft and resumes it without rebasing its source snapshot", async () => {
        const service_record_edit_draft = {
            findFirst: jest.fn()
                .mockResolvedValueOnce(null)
                .mockResolvedValueOnce(draftRow()),
            create: jest.fn().mockResolvedValue(draftRow()),
        };
        const tx = {
            $queryRaw: jest.fn().mockResolvedValue([{ version: 7 }]),
            admin_audit_event: { count: jest.fn().mockResolvedValue(0) },
            service_record_edit_draft,
        };
        const repository = new ServiceRecordEditRepository({
            ...transactionalPrisma(tx),
            service_record_edit_draft,
        } as never);

        const input = {
            branchId,
            serviceRecordCaseId: caseId,
            actorUserId: actorId,
            sourceCaseVersion: 7,
            sourceFingerprint: "source-fingerprint",
            sourceSnapshot: { status: "IN_PROGRESS", submittedAt: null },
            changes: { header: { momName: "Before" } },
        };

        await expect(repository.createOrResumeDraft(input)).resolves.toMatchObject({
            id: draftId,
            draftVersion: 1,
            sourceFingerprint: "source-fingerprint",
        });
        await expect(repository.createOrResumeDraft(input)).resolves.toMatchObject({ id: draftId });

        expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
        expect(service_record_edit_draft.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                branchId,
                serviceRecordCaseId: caseId,
                sourceCaseVersion: 7,
                sourceFingerprint: "source-fingerprint",
                sourceSnapshot: input.sourceSnapshot,
                changes: input.changes,
                status: "ACTIVE",
                draftVersion: 1,
            }),
        });
        expect(service_record_edit_draft.create).toHaveBeenCalledTimes(1);
    });

    describe("createDraftIfNoneActive", () => {
        const input = {
            branchId,
            serviceRecordCaseId: caseId,
            actorUserId: actorId,
            sourceCaseVersion: 7,
            sourceFingerprint: "source-fingerprint",
            sourceSnapshot: { status: "IN_PROGRESS" },
        };
        function repositoryOver(draftTable: Record<string, jest.Mock>) {
            const tx = {
                $queryRaw: jest.fn().mockResolvedValue([{ version: 7 }]),
                admin_audit_event: { count: jest.fn().mockResolvedValue(0) },
                service_record_edit_draft: draftTable,
            };
            return {
                tx,
                repository: new ServiceRecordEditRepository({
                    ...transactionalPrisma(tx),
                    service_record_edit_draft: draftTable,
                } as never),
            };
        }

        it("creates the draft, under the case lock, when none is active", async () => {
            const table = { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue(draftRow()) };
            const { repository, tx } = repositoryOver(table);
            await expect(repository.createDraftIfNoneActive(input)).resolves.toMatchObject({ id: draftId, draftVersion: 1, status: "ACTIVE" });
            expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
            expect(table.create).toHaveBeenCalledTimes(1);
        });

        it("returns null and creates nothing when a draft is already active, even the caller's own", async () => {
            const table = { findFirst: jest.fn().mockResolvedValue(draftRow()), create: jest.fn() };
            const { repository } = repositoryOver(table);
            await expect(repository.createDraftIfNoneActive(input)).resolves.toBeNull();
            expect(table.create).not.toHaveBeenCalled();
        });

        it("returns null, never the winner's draft, on a concurrent unique violation", async () => {
            const table = {
                findFirst: jest.fn().mockResolvedValue(null),
                create: jest.fn().mockRejectedValue(uniqueError()),
            };
            const { repository } = repositoryOver(table);
            await expect(repository.createDraftIfNoneActive(input)).resolves.toBeNull();
            // It did not go looking for the winner either: findFirst ran once, before the create.
            expect(table.findFirst).toHaveBeenCalledTimes(1);
        });

        it("rethrows any other failure", async () => {
            const table = { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn().mockRejectedValue(new Error("boom")) };
            const { repository } = repositoryOver(table);
            await expect(repository.createDraftIfNoneActive(input)).rejects.toThrow("boom");
        });
    });

    it("returns the winner after a concurrent active-draft unique-index race", async () => {
        const winner = draftRow({ changes: { header: { momName: "Winner" } } });
        const service_record_edit_draft = {
            findFirst: jest.fn()
                .mockResolvedValueOnce(null)
                .mockResolvedValueOnce(winner),
            create: jest.fn().mockRejectedValue(uniqueError()),
        };
        const tx = {
            $queryRaw: jest.fn().mockResolvedValue([{ version: 7 }]),
            admin_audit_event: { count: jest.fn().mockResolvedValue(0) },
            service_record_edit_draft,
        };
        const repository = new ServiceRecordEditRepository({
            ...transactionalPrisma(tx),
            service_record_edit_draft,
        } as never);

        await expect(repository.createOrResumeDraft({
            branchId,
            serviceRecordCaseId: caseId,
            actorUserId: actorId,
            sourceCaseVersion: 9,
            sourceFingerprint: "loser-fingerprint",
            sourceSnapshot: { status: "IN_PROGRESS" },
        })).resolves.toMatchObject({ changes: { header: { momName: "Winner" } } });
        expect(service_record_edit_draft.findFirst).toHaveBeenCalledTimes(2);
    });

    it("captures a normalized source snapshot and preserves duplicate session provenance", async () => {
        const sourceDay = {
            id: "day-1",
            branchId,
            scheduleId: 55,
            caseSessionIndex: 1,
            sessionIndex: 1,
            employeeNameSnapshot: "제공자",
            formVersion: 3,
            serviceDate: new Date("2026-09-08T00:00:00.000Z"),
            answers: { perineum: ["이상없음"] },
            etcService: null,
            notes: null,
            paymentConfirmed: false,
            momApproval: "approved",
            clientSignature: "signature",
            clientSignedAt: new Date("2026-09-08T03:00:00.000Z"),
            locked: true,
            submittedAt: new Date("2026-09-08T04:00:00.000Z"),
            employeeId: 9,
        };
        const legacyDay = {
            ...sourceDay,
            id: "day-legacy",
            caseSessionIndex: null,
            serviceDate: new Date("2026-09-09T00:00:00.000Z"),
            answers: { breast: ["울혈"] },
        };
        const client = {
            findFirst: jest.fn()
                .mockResolvedValueOnce({ id: 101 })
                .mockResolvedValueOnce({
                    id: 101,
                    branchId,
                    name: "산모",
                    duration: 10,
                    startDate: new Date("2026-09-08T00:00:00.000Z"),
                    endDate: new Date("2026-09-22T00:00:00.000Z"),
                    serviceStatus: "in_progress",
                }),
        };
        const service_record_case = {
            findMany: jest.fn().mockResolvedValue([{ id: caseId, babyId: null }]),
            findFirst: jest.fn().mockResolvedValue({
                id: caseId,
                clientId: 101, babyId: null,
                version: 4,
                formVersion: 3,
                status: "IN_PROGRESS",
                completedAt: null,
                finalizationDueAt: null,
                finalizationStartedAt: null,
                finalizedAt: null,
                documentsCompletedAt: null,
                requiredSessionCount: 2,
                startDate: new Date("2026-09-08T00:00:00.000Z"),
                endDate: new Date("2026-09-09T00:00:00.000Z"),
                momName: "산모",
                momBirth: "900101",
                babyName: "아기",
                babyBirth: "260901",
                deliveryType: "자연분만",
                babyWeight: "3.2",
                plannedSessions: [{ sessionIndex: 1, serviceDate: "2026-09-08" }],
                days: [sourceDay, legacyDay],
            }),
        };
        const employee_schedule = {
            findMany: jest.fn().mockResolvedValue([{
                id: 55,
                branchId,
                startDate: new Date("2026-09-08T00:00:00.000Z"),
                endDate: new Date("2026-09-22T00:00:00.000Z"),
                replaced: false,
                terminatedAt: null,
                primaryEmployeeId: 9,
                secondaryEmployeeId: null,
                primaryEmployee: { name: "제공자" },
            }]),
        };
        const tx = { client, service_record_case, employee_schedule, client_baby: { findMany: jest.fn().mockResolvedValue([]) }, service_record_assignment: { findMany: jest.fn().mockResolvedValue([]) } };
        const prisma = transactionalPrisma(tx);
        const repository = new ServiceRecordEditRepository(prisma as never);

        const snapshot = await repository.loadSource(branchId, { clientId: 101 });
        expect(snapshot).toMatchObject({
            caseId: caseId,
            caseLifecycle: {
                status: "IN_PROGRESS",
                completedAt: null,
                finalizationDueAt: null,
                finalizationStartedAt: null,
                finalizedAt: null,
                documentsCompletedAt: null,
            },
            client: { id: 101, duration: 10, startDate: "2026-09-08", endDate: "2026-09-22" },
            sessions: [
                expect.objectContaining({
                    sourceRowId: "day-1",
                    rawCaseSessionIndex: 1,
                    rawSessionIndex: 1,
                    serviceDate: "2026-09-08",
                }),
                expect.objectContaining({
                    sourceRowId: "day-legacy",
                    rawCaseSessionIndex: null,
                    rawSessionIndex: 1,
                    serviceDate: "2026-09-09",
                }),
            ],
        });
        expect(snapshot?.sessions.every((session) => session.ambiguous)).toBe(true);
        expect(snapshot?.sessions[0]?.clientSignedAt).toBe("2026-09-08T03:00:00.000Z");
        expect(prisma.$transaction).toHaveBeenCalled();
    });

    function buildDraftSourceFixture(contractStatus = "060") {
        const currentRevisionId = "66666666-6666-4666-8666-666666666666";
        const service_record_edit_draft = {
            findFirst: jest.fn().mockResolvedValue(draftRow()),
        };
        const service_record_case = {
            findMany: jest.fn().mockResolvedValue([{ id: caseId, babyId: null }]),
            findFirst: jest.fn().mockResolvedValue({
                id: caseId,
                clientId: 101, babyId: null,
                version: 8,
                formVersion: 4,
                status: "COMPLETED",
                completedAt: new Date("2026-09-09T05:00:00.000Z"),
                finalizationDueAt: new Date("2026-09-10T05:00:00.000Z"),
                finalizationStartedAt: new Date("2026-09-10T06:00:00.000Z"),
                finalizedAt: new Date("2026-09-10T07:00:00.000Z"),
                documentsCompletedAt: new Date("2026-09-10T08:00:00.000Z"),
                currentRevisionId,
                currentUsableRevisionId: currentRevisionId,
                currentUsableDocumentVersion: 2,
                requiredSessionCount: 1,
                startDate: new Date("2026-09-08T00:00:00.000Z"),
                endDate: new Date("2026-09-08T00:00:00.000Z"),
                momName: "산모",
                momBirth: null,
                babyName: null,
                babyBirth: null,
                deliveryType: null,
                babyWeight: null,
                plannedSessions: [{
                    sessionIndex: 1,
                    serviceDate: "2026-09-08",
                    originalDate: "2026-09-08",
                    assignmentId: "assignment-1",
                    scheduleId: 55,
                    employeeId: 9,
                    provenanceVersion: "case-8",
                }],
                days: [],
            }),
        };
        const client = {
            findFirst: jest.fn().mockResolvedValue({
                id: 101,
                branchId,
                name: "산모",
                duration: 1,
                startDate: new Date("2026-09-08T00:00:00.000Z"),
                endDate: new Date("2026-09-08T00:00:00.000Z"),
                serviceStatus: "in_progress",
                eDocId: "contract-1",
            }),
        };
        const employee_schedule = { findMany: jest.fn().mockResolvedValue([]) };
        const eformsign_doc = {
            findMany: jest.fn().mockResolvedValue([
                {
                    documentId: "snapshot-1",
                    documentKind: "service_record_snapshot",
                    statusType: "050",
                    clientId: 101,
                    serviceRecordCaseId: caseId,
                    employeeScheduleId: null,
                    snapshotVersion: 2,
                    snapshotChunkIndex: 0,
                    stepName: "서비스 기록",
                    updatedDate: new Date("2026-09-08T05:00:00.000Z"),
                    createdDate: new Date("2026-09-08T04:00:00.000Z"),
                },
                {
                    documentId: "contract-1",
                    documentKind: "contract",
                    statusType: contractStatus,
                    clientId: 101,
                    serviceRecordCaseId: null,
                    employeeScheduleId: null,
                    snapshotVersion: null,
                    snapshotChunkIndex: null,
                    stepName: "이용자 서명",
                    updatedDate: new Date("2026-09-08T03:00:00.000Z"),
                    createdDate: new Date("2026-09-08T02:00:00.000Z"),
                },
            ]),
        };
        const service_record_revision = {
            findMany: jest.fn().mockResolvedValue([{
                id: currentRevisionId,
                revisionNumber: 3,
                formVersionAtConfirm: 4,
            }]),
        };
        const tx = {
            service_record_edit_draft,
            service_record_case,
            client,
            employee_schedule,
            eformsign_doc,
            service_record_revision,
            client_baby: { findMany: jest.fn().mockResolvedValue([]) }, service_record_assignment: { findMany: jest.fn().mockResolvedValue([]) },
        };
        const prisma = transactionalPrisma(tx);
        const repository = new ServiceRecordEditRepository(prisma as never);
        return {
            prisma,
            repository,
            currentRevisionId,
            service_record_edit_draft,
            service_record_case,
            eformsign_doc,
        };
    }

    it("loads the draft and branch-owned source from one repeatable-read snapshot", async () => {
        const {
            prisma,
            repository,
            currentRevisionId,
            service_record_edit_draft,
            service_record_case,
            eformsign_doc,
        } = buildDraftSourceFixture();

        await expect(repository.loadDraftWithSource(branchId, draftId)).resolves.toMatchObject({
            draft: { id: draftId, draftVersion: 1 },
            source: {
                caseId,
                caseLifecycle: {
                    status: "COMPLETED",
                    completedAt: "2026-09-09T05:00:00.000Z",
                    finalizationDueAt: "2026-09-10T05:00:00.000Z",
                    finalizationStartedAt: "2026-09-10T06:00:00.000Z",
                    finalizedAt: "2026-09-10T07:00:00.000Z",
                    documentsCompletedAt: "2026-09-10T08:00:00.000Z",
                },
                documentScope: {
                    evidence: "observed",
                    serviceRecordSnapshot: {
                        documentIds: ["snapshot-1"],
                        snapshotVersion: 2,
                        chunks: [{ documentId: "snapshot-1", snapshotVersion: 2, snapshotChunkIndex: 0 }],
                    },
                    currentRevision: { id: currentRevisionId, revisionNumber: 3, formVersion: 4 },
                    form: { version: 4 },
                    contract: { currentDocumentId: "contract-1", stage: "in_progress" },
                },
            },
        });
        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(prisma.$transaction).toHaveBeenCalledWith(
            expect.any(Function),
            { isolationLevel: "RepeatableRead" },
        );
        expect(service_record_edit_draft.findFirst).toHaveBeenCalledTimes(1);
        expect(service_record_case.findFirst).toHaveBeenCalledTimes(1);
        expect(eformsign_doc.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ branchId }),
        }));
    });

    it.each([
        ["060", "in_progress"],
        ["040", "in_progress"],
        ["045", "in_progress"],
        ["041", "in_progress"],
        ["042", "rejected"],
        ["090", "rejected"],
        ["099", "rejected"],
        ["047", "rejected"],
        ["049", "rejected"],
        ["062", "completed"],
        ["050", "completed"],
        ["070", "in_progress"],
        // 계약-04: a reviewer rejection is a live contract, not a rejected one.
        ["071", "in_progress"],
        ["080", "rejected"],
        ["061", "rejected"],
        ["xyz", "unknown"],
    ])("reports contract status %s as the %s stage", async (contractStatus, stage) => {
        const { repository } = buildDraftSourceFixture(contractStatus);

        await expect(repository.loadDraftWithSource(branchId, draftId)).resolves.toMatchObject({
            source: {
                documentScope: { contract: { currentDocumentId: "contract-1", stage } },
            },
        });
    });

    it("does not probe or create a draft when the case is foreign to the requested branch", async () => {
        const service_record_edit_draft = {
            findFirst: jest.fn(),
            create: jest.fn(),
        };
        const tx = {
            $queryRaw: jest.fn().mockResolvedValue([]),
            service_record_edit_draft,
        };
        const repository = new ServiceRecordEditRepository(transactionalPrisma(tx) as never);

        await expect(repository.createOrResumeDraft({
            branchId,
            serviceRecordCaseId: caseId,
            actorUserId: actorId,
            sourceCaseVersion: 1,
            sourceFingerprint: "fingerprint",
            sourceSnapshot: {},
        })).rejects.toBeInstanceOf(ServiceRecordEditNotFoundError);
        expect(service_record_edit_draft.findFirst).not.toHaveBeenCalled();
        expect(service_record_edit_draft.create).not.toHaveBeenCalled();
    });

    it("compare-and-swaps changes while leaving source provenance untouched", async () => {
        const service_record_edit_draft = {
            findFirst: jest.fn()
                .mockResolvedValueOnce(draftRow())
                .mockResolvedValueOnce(draftRow({
                    changes: { sessions: [{ sessionIndex: 1, notes: "After" }] },
                    draftVersion: 2,
                    updatedByUserId: actorId,
                })),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        };
        const tx = { service_record_edit_draft };
        const repository = new ServiceRecordEditRepository(transactionalPrisma(tx) as never);

        await expect(repository.updateDraft({
            branchId,
            serviceRecordCaseId: caseId,
            draftId,
            expectedDraftVersion: 1,
            actorUserId: actorId,
            changes: { sessions: [{ sessionIndex: 1, notes: "After" }] },
        })).resolves.toMatchObject({ draftVersion: 2, sourceCaseVersion: 7 });

        expect(service_record_edit_draft.updateMany).toHaveBeenCalledWith({
            where: {
                id: draftId,
                branchId,
                serviceRecordCaseId: caseId,
                status: "ACTIVE",
                draftVersion: 1,
                serviceRecordCase: {
                    branchId,
                    AND: [
                        { OR: [{ clientId: null }, { client: { branchId, deletedAt: null } }] },
                        { OR: [{ babyId: null }, { baby: { active: true } }] },
                    ],
                },
            },
            data: {
                changes: { sessions: [{ sessionIndex: 1, notes: "After" }] },
                draftVersion: { increment: 1 },
                updatedByUserId: actorId,
            },
        });
    });

    it("maps a lost compare-and-swap race to a domain 409", async () => {
        const service_record_edit_draft = {
            findFirst: jest.fn().mockResolvedValue(draftRow()),
            updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        };
        const tx = { service_record_edit_draft };
        const repository = new ServiceRecordEditRepository(transactionalPrisma(tx) as never);

        await expect(repository.updateDraft({
            branchId,
            serviceRecordCaseId: caseId,
            draftId,
            expectedDraftVersion: 1,
            actorUserId: actorId,
            changes: {},
        })).rejects.toMatchObject({
            name: "ServiceRecordEditDraftConflictError",
            statusCode: 409,
        });
    });

    it("returns its own CAS row while a later writer is queued behind the transaction", async () => {
        const ownChanges = { header: { momName: "first response" } };
        const laterChanges = { header: { momName: "later writer" } };
        const service_record_edit_draft = {
            findFirst: jest.fn()
                .mockResolvedValueOnce(draftRow())
                .mockResolvedValueOnce(draftRow({ changes: ownChanges, draftVersion: 2 })),
            updateMany: jest.fn().mockImplementation(async () => {
                queuedWriter();
                return { count: 1 };
            }),
        };
        const queuedWriter = jest.fn();
        const rootDraftDelegate = {
            findFirst: jest.fn().mockResolvedValue(draftRow({ changes: laterChanges, draftVersion: 3 })),
        };
        const tx = { service_record_edit_draft };
        const repository = new ServiceRecordEditRepository({
            ...transactionalPrisma(tx),
            service_record_edit_draft: rootDraftDelegate,
        } as never);

        await expect(repository.updateDraft({
            branchId,
            serviceRecordCaseId: caseId,
            draftId,
            expectedDraftVersion: 1,
            actorUserId: actorId,
            changes: ownChanges,
        })).resolves.toMatchObject({ changes: ownChanges, draftVersion: 2 });
        expect(queuedWriter).toHaveBeenCalledTimes(1);
        expect(rootDraftDelegate.findFirst).not.toHaveBeenCalled();
    });

    it("discards only the active version and keeps the draft payload available for audit", async () => {
        const service_record_edit_draft = {
            findFirst: jest.fn()
                .mockResolvedValueOnce(draftRow())
                .mockResolvedValueOnce(draftRow({
                    status: "DISCARDED",
                    discardedByUserId: actorId,
                    discardedAt: new Date("2026-09-08T00:10:00.000Z"),
                    draftVersion: 2,
                })),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        };
        const tx = { service_record_edit_draft };
        const repository = new ServiceRecordEditRepository(transactionalPrisma(tx) as never);

        await expect(repository.discardDraft({
            branchId,
            serviceRecordCaseId: caseId,
            draftId,
            expectedDraftVersion: 1,
            actorUserId: actorId,
        })).resolves.toMatchObject({ status: "DISCARDED", draftVersion: 2 });
        expect(service_record_edit_draft.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ branchId, serviceRecordCaseId: caseId, draftVersion: 1 }),
            data: expect.objectContaining({
                status: "DISCARDED",
                discardedByUserId: actorId,
                draftVersion: { increment: 1 },
            }),
        }));
    });

    it("creates an unlocked future day and narrows partial confirmation supersession", async () => {
        const source = futureSource();
        const activeDraft = draftRow({ sourceCaseVersion: source.caseVersion });
        const service_record_edit_draft = {
            findFirst: jest.fn().mockResolvedValue(activeDraft),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        };
        const service_record_day = {
            updateMany: jest.fn(),
            create: jest.fn().mockResolvedValue({ id: "future-day" }),
        };
        const tx = {
            $queryRaw: jest.fn().mockResolvedValue([]),
            $executeRaw: jest.fn().mockResolvedValue(0),
            service_record_edit_draft,
            service_record_case: {
                update: jest.fn().mockResolvedValue({ version: source.caseVersion + 1 }),
            },
            client: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
            service_record_day,
            service_record_token: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
        };
        const prisma = transactionalPrisma(tx);
        const repository = new ServiceRecordEditRepository(prisma as never);
        const internals = repository as unknown as {
            findDraftByIdWithClient: jest.Mock;
            loadSourceWithClient: jest.Mock;
        };
        jest.spyOn(internals, "findDraftByIdWithClient").mockResolvedValue(activeDraft);
        jest.spyOn(internals, "loadSourceWithClient").mockResolvedValue(source);

        const plan: ServiceRecordEditConfirmPlan = {
            status: "confirmed",
            sourceFingerprint: "a".repeat(64),
            caseId,
            clientId: source.client.id,
            formVersion: source.formVersion,
            requiredSessionCount: source.requiredSessionCount,
            startDate: source.startDate,
            endDate: source.endDate,
            header: source.header,
            plannedSessions: source.plannedSessions,
            sessions: [],
            newSessions: [{
                sourceRowId: "55555555-5555-4555-8555-555555555555",
                sessionIndex: 2,
                serviceDate: "2026-09-02",
                originalDate: "2026-09-02",
                assignmentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                provenanceVersion: "case-7",
                answers: {},
                etcService: null,
                notes: "관리자 미래 메모",
                paymentConfirmed: false,
                momApproval: null,
                clientSignature: null,
                clientSignedAt: null,
                locked: false,
                submittedAt: null,
                scheduleId: 55,
                employeeId: 9,
                employeeNameSnapshot: "제공자",
                formVersion: 3,
            }],
            assignments: [],
            revision: null,
            dispatchContext: null,
            documentStatus: "capability_unverified",
            documentJob: {
                requestKey: `service-record-revision:${caseId}:draft-1`,
                activeKey: `service-record-revision:${caseId}`,
                payload: {
                    kind: "service_record_revision",
                    completeness: "partial",
                    periodChanged: false,
                },
                payloadFingerprint: "c".repeat(64),
            },
        };

        await expect(repository.confirmDraft({
            branchId,
            draftId,
            expectedDraftVersion: activeDraft.draftVersion,
            previewId: `srp_${"a".repeat(64)}`,
            idempotencyKey: "66666666-6666-4666-8666-666666666666",
            requestFingerprint: "b".repeat(64),
            actorUserId: actorId,
            prepare: () => plan,
        })).resolves.toMatchObject({
            status: "confirmed",
            caseId,
            draftId,
            revisionId: null,
        });

        expect(service_record_day.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                id: "55555555-5555-4555-8555-555555555555",
                branchId,
                serviceRecordCaseId: caseId,
                caseSessionIndex: 2,
                sessionIndex: 2,
                serviceDate: new Date("2026-09-02T00:00:00.000Z"),
                scheduleId: 55,
                employeeId: 9,
                employeeNameSnapshot: "제공자",
                formVersion: 3,
                notes: "관리자 미래 메모",
                locked: false,
                submittedAt: null,
                clientSignature: null,
                clientSignedAt: null,
                momApproval: null,
            }),
        });
        expect(service_record_day.updateMany).not.toHaveBeenCalled();
        const documentStatements = [...tx.$queryRaw.mock.calls, ...tx.$executeRaw.mock.calls]
            .map(([query]) => sqlTextWithValues(query))
            .filter((query) => query.includes('"eformsign_document_job"'));
        expect(documentStatements.some((query) => (
            query.includes("COALESCE(job.request_key, '') LIKE 'service-record-revision:%'")
            && query.includes("COALESCE(job.request_key, '') LIKE 'service-record-initial-finalization:%'")
        ))).toBe(true);
    });

    it("writes assignment and schedule dates only for assignments whose dates this confirm changes", async () => {
        const source = futureSource();
        const activeDraft = draftRow({ sourceCaseVersion: source.caseVersion });
        const service_record_assignment = { updateMany: jest.fn().mockResolvedValue({ count: 1 }) };
        const employee_schedule = { updateMany: jest.fn().mockResolvedValue({ count: 1 }) };
        const tx = {
            $queryRaw: jest.fn().mockResolvedValue([]),
            service_record_edit_draft: {
                findFirst: jest.fn().mockResolvedValue(activeDraft),
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            service_record_case: {
                update: jest.fn().mockResolvedValue({ version: source.caseVersion + 1 }),
            },
            client: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
            service_record_day: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), create: jest.fn() },
            service_record_token: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
            service_record_assignment,
            employee_schedule,
        };
        const repository = new ServiceRecordEditRepository(transactionalPrisma(tx) as never);
        const internals = repository as unknown as {
            findDraftByIdWithClient: jest.Mock;
            loadSourceWithClient: jest.Mock;
        };
        jest.spyOn(internals, "findDraftByIdWithClient").mockResolvedValue(activeDraft);
        jest.spyOn(internals, "loadSourceWithClient").mockResolvedValue(source);

        const plan: ServiceRecordEditConfirmPlan = {
            status: "confirmed",
            sourceFingerprint: "a".repeat(64),
            caseId,
            clientId: source.client.id,
            formVersion: source.formVersion,
            requiredSessionCount: source.requiredSessionCount,
            startDate: source.startDate,
            endDate: source.endDate,
            header: source.header,
            plannedSessions: source.plannedSessions,
            sessions: [],
            newSessions: [],
            assignments: [
                { assignmentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", scheduleId: 55, startDate: "2026-09-01", endDate: "2026-09-10", datesChanged: false },
                { assignmentId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", scheduleId: 56, startDate: "2026-09-10", endDate: "2026-09-20", datesChanged: true },
                { assignmentId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", scheduleId: 57, startDate: "2026-09-20", endDate: "2026-09-30" },
            ],
            revision: null,
            dispatchContext: null,
            documentStatus: "capability_unverified",
            documentJob: null,
        };

        await repository.confirmDraft({
            branchId,
            draftId,
            expectedDraftVersion: activeDraft.draftVersion,
            previewId: `srp_${"a".repeat(64)}`,
            idempotencyKey: "66666666-6666-4666-8666-666666666666",
            requestFingerprint: "b".repeat(64),
            actorUserId: actorId,
            prepare: () => plan,
        });

        const assignmentWrites = service_record_assignment.updateMany.mock.calls.map(([call]) => call.where.id);
        expect(assignmentWrites).toEqual([
            "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        ]);
        expect(employee_schedule.updateMany.mock.calls.map(([call]) => call.where.id)).toEqual([56, 57]);
        expect(service_record_assignment.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            data: {
                startDate: new Date("2026-09-10T00:00:00.000Z"),
                endDate: new Date("2026-09-20T00:00:00.000Z"),
            },
        }));
        expect(employee_schedule.updateMany).toHaveBeenCalledWith({
            where: { id: 56, branchId },
            data: {
                startDate: new Date("2026-09-10T00:00:00.000Z"),
                endDate: new Date("2026-09-20T00:00:00.000Z"),
            },
        });
    });

    describe("client service-day toggles", () => {
        async function confirmWith(planOverrides: Partial<ServiceRecordEditConfirmPlan>, onStage?: jest.Mock) {
            const source = futureSource();
            const activeDraft = draftRow({ sourceCaseVersion: source.caseVersion });
            const order: string[] = [];
            const tx = {
                ...automationDelegates(),
                $queryRaw: jest.fn().mockResolvedValue([]),
                $executeRaw: jest.fn().mockResolvedValue(1),
                service_record_edit_draft: {
                    findFirst: jest.fn().mockResolvedValue(activeDraft),
                    updateMany: jest.fn().mockImplementation(async () => {
                        order.push("draft");
                        return { count: 1 };
                    }),
                },
                service_record_case: {
                    update: jest.fn().mockImplementation(async () => {
                        order.push("case");
                        return { version: source.caseVersion + 1 };
                    }),
                },
                client: {
                    updateMany: jest.fn().mockImplementation(async (args: { data: Record<string, unknown> }) => {
                        order.push("allowSaturdayService" in args.data ? "flags" : "period");
                        return { count: 1 };
                    }),
                },
                service_record_day: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), create: jest.fn() },
                service_record_token: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
                service_record_assignment: { updateMany: jest.fn() },
                employee_schedule: { updateMany: jest.fn() },
            };
            const prisma = transactionalPrisma(tx);
            const repository = new ServiceRecordEditRepository(prisma as never);
            const internals = repository as unknown as {
                findDraftByIdWithClient: jest.Mock;
                loadSourceWithClient: jest.Mock;
            };
            jest.spyOn(internals, "findDraftByIdWithClient").mockResolvedValue(activeDraft);
            jest.spyOn(internals, "loadSourceWithClient").mockResolvedValue(source);
            const plan: ServiceRecordEditConfirmPlan = {
                status: "confirmed",
                sourceFingerprint: "a".repeat(64),
                caseId,
                clientId: source.client.id,
                formVersion: source.formVersion,
                requiredSessionCount: source.requiredSessionCount,
                startDate: source.startDate,
                endDate: source.endDate,
                header: source.header,
                plannedSessions: source.plannedSessions,
                sessions: [],
                newSessions: [],
                assignments: [],
                revision: null,
                dispatchContext: null,
                documentStatus: "capability_unverified",
                documentJob: null,
                ...planOverrides,
            };
            const response = await repository.confirmDraft({
                branchId,
                draftId,
                expectedDraftVersion: activeDraft.draftVersion,
                previewId: `srp_${"a".repeat(64)}`,
                idempotencyKey: "66666666-6666-4666-8666-666666666666",
                requestFingerprint: "b".repeat(64),
                actorUserId: actorId,
                onStage,
                prepare: () => plan,
            });
            return { tx, prisma, order, response, source };
        }

        const readAndPlanStages = [
            "draft-found", "source-loaded", "source-locked", "draft-locked",
            "source-reloaded", "facts-loaded", "plan-prepared",
        ];

        it.each([
            { status: "confirmed" as const, stages: [...readAndPlanStages, "rows-written", "documents-prepared", "finished"] },
            { status: "no_changes" as const, stages: [...readAndPlanStages, "finished"] },
        ])("bounds the transaction and reports each stage for $status", async ({ status, stages }) => {
            const onStage = jest.fn();
            const { prisma, response } = await confirmWith({ status }, onStage);
            expect(prisma.$transaction).toHaveBeenCalledTimes(1);
            expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { maxWait: 5000, timeout: 20000 });
            expect(onStage.mock.calls).toEqual(stages.map((stage) => [stage]));
            expect(response.status).toBe(status);
        });

        it("confirms even when every stage callback throws", async () => {
            const onStage = jest.fn(() => { throw new Error("diagnostics failed"); });
            const { response } = await confirmWith({}, onStage);
            expect(onStage).toHaveBeenCalledTimes(10);
            expect(response.status).toBe("confirmed");
        });

        it.each(["2026-09-01", "2026-09-02"])("clears confirmation only when the admin-confirm date changes to %s", async (serviceDate) => {
            const session = futureSource().sessions[0]!;
            const { tx } = await confirmWith({ sessions: [{ ...session, serviceDate }] });
            const data = tx.service_record_day.updateMany.mock.calls[0]![0].data;
            if (serviceDate !== session.serviceDate) {
                expect(data.periodMismatchKeptAt).toBeNull();
            } else {
                expect(data).not.toHaveProperty("periodMismatchKeptAt");
            }
        });

        it("confirms a note-only edit with document supersession and no message writes or intents", async () => {
            const source = futureSource();
            const { tx, response } = await confirmWith({
                sessions: [{ ...source.sessions[0]!, notes: "updated note" }],
                assignments: [{ assignmentId: source.assignments[0]!.id, scheduleId: 55,
                    startDate: "2026-09-01", endDate: "2026-09-02", datesChanged: false }],
                documentJob: { requestKey: "service-record-revision:note", activeKey: "note",
                    payload: { kind: "service_record_revision", periodChanged: false }, payloadFingerprint: "c".repeat(64) },
            });
            expect(response.status).toBe("confirmed");
            expect(tx.service_record_day.updateMany).toHaveBeenCalledWith({
                where: { id: source.sessions[0]!.sourceRowId, branchId, serviceRecordCaseId: caseId },
                data: expect.objectContaining({ notes: "updated note" }),
            });
            expect(tx.message_trigger_job.upsert).not.toHaveBeenCalled();
            expect(tx.message_trigger_job.updateMany).not.toHaveBeenCalled();
            const statements = [...tx.$queryRaw.mock.calls, ...tx.$executeRaw.mock.calls].map(([sql]) => sqlText(sql));
            expect(statements.some((sql) => sql.includes('UPDATE "eformsign_document_job"'))).toBe(true);
            expect(statements.some((sql) => sql.includes('"message_trigger_job"'))).toBe(false);
        });

        it("does not create reevaluation work for token expiry alone", async () => {
            const { tx } = await confirmWith({ status: "no_changes", tokenExpiryMode: "raise_only" });
            expect(tx.message_trigger_job.upsert).not.toHaveBeenCalled();
        });

        it("writes only changed schedule scopes and immutable client work for a real schedule date change", async () => {
            const source = futureSource();
            const { tx } = await confirmWith({ assignments: [{ assignmentId: source.assignments[0]!.id, scheduleId: 55,
                startDate: "2026-09-01", endDate: "2026-09-03", datesChanged: true }] });
            expect(tx.message_trigger_job.upsert).toHaveBeenCalledTimes(2);
            const calls = tx.message_trigger_job.upsert.mock.calls.map(([call]) => call);
            expect(calls[0]).toMatchObject({ update: {}, create: { branchId, clientId: source.client.id,
                dedupeKey: expect.stringContaining(":dates:"), payload: { templateVariables: {
                    intentKind: "client_dates", dateScope: JSON.stringify({ startDate: false, endDate: false, scheduleIds: [55] }),
                } } } });
            expect(calls[1]).toMatchObject({ update: {}, create: { employeeScheduleId: 55,
                dedupeKey: expect.stringContaining(":schedule:55:dates:"), payload: { templateVariables: { refreshServiceRecordLink: "true" } } } });
        });

        const toggles = { saturday: true, sunday: false, holiday: true };
        const flagWrite = (source: ServiceRecordEditSource) => ({
            where: { id: source.client.id, branchId },
            data: { allowSaturdayService: true, allowSundayService: false, allowHolidayService: true },
        });

        it("writes the three flags inside the confirm transaction together with the confirmed dates", async () => {
            const { tx, prisma, order, source } = await confirmWith({ clientServiceDays: toggles });
            expect(prisma.$transaction).toHaveBeenCalledTimes(1);
            expect(tx.client.updateMany).toHaveBeenCalledWith(flagWrite(source));
            // The period write of the confirmed branch is untouched.
            expect(tx.client.updateMany).toHaveBeenCalledWith({
                where: { id: source.client.id, branchId },
                data: { startDate: new Date("2026-09-01T00:00:00.000Z"), endDate: new Date("2026-09-02T00:00:00.000Z") },
            });
            expect(order.indexOf("flags")).toBeLessThan(order.indexOf("draft"));
        });

        it("writes the flags of a toggle-only change without any case, revision or period write", async () => {
            const { tx, order, response, source } = await confirmWith({ status: "no_changes", clientServiceDays: toggles });
            expect(response).toMatchObject({ status: "no_changes", revisionId: null, revisionNumber: null, documentStatus: "not_required" });
            expect(tx.client.updateMany).toHaveBeenCalledTimes(1);
            expect(tx.client.updateMany).toHaveBeenCalledWith(flagWrite(source));
            expect(tx.service_record_case.update).not.toHaveBeenCalled();
            expect(order).toEqual(["flags", "draft"]);
        });

        it("leaves the client alone when the plan carries no toggles", async () => {
            const noChanges = await confirmWith({ status: "no_changes" });
            expect(noChanges.tx.client.updateMany).not.toHaveBeenCalled();
            const confirmed = await confirmWith({});
            expect(confirmed.tx.client.updateMany.mock.calls.map(([call]) => Object.keys(call.data))).toEqual([
                ["startDate", "endDate"],
            ]);
        });
    });

    describe("legacy vector materialization", () => {
        const vector = [
            { sessionIndex: 1, serviceDate: "2026-09-01" },
            { sessionIndex: 2, serviceDate: "2026-09-05" },
        ];
        const toggles = { saturday: true, sunday: false, holiday: false };

        async function confirmMaterialized(
            materialize: { plannedSessions: unknown; endDate: string | null },
            finalizationDueAt?: string,
            projectedCaseEnd?: string,
            latched = false,
        ) {
            const source = futureSource();
            if (projectedCaseEnd) source.endDate = projectedCaseEnd;
            const activeDraft = draftRow({ sourceCaseVersion: source.caseVersion });
            const tx = {
                ...automationDelegates(),
                admin_audit_event: { findFirst: jest.fn().mockResolvedValue(latched ? { createdAt: new Date() } : null) },
                $queryRaw: jest.fn().mockResolvedValue([]),
                service_record_edit_draft: {
                    findFirst: jest.fn().mockResolvedValue(activeDraft),
                    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
                },
                service_record_case: {
                    update: jest.fn().mockResolvedValue({ version: source.caseVersion + 1 }),
                },
                client: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
                service_record_day: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), create: jest.fn() },
                service_record_token: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
                service_record_assignment: { updateMany: jest.fn() },
                employee_schedule: { updateMany: jest.fn() },
                service_record_revision: { create: jest.fn() },
                service_record_document_job: { create: jest.fn() },
            };
            const repository = new ServiceRecordEditRepository(transactionalPrisma(tx) as never);
            const internals = repository as unknown as { findDraftByIdWithClient: jest.Mock; loadSourceWithClient: jest.Mock };
            jest.spyOn(internals, "findDraftByIdWithClient").mockResolvedValue(activeDraft);
            jest.spyOn(internals, "loadSourceWithClient").mockResolvedValue(source);
            const plan: ServiceRecordEditConfirmPlan = {
                status: "no_changes",
                sourceFingerprint: "a".repeat(64),
                caseId,
                clientId: source.client.id,
                formVersion: source.formVersion,
                requiredSessionCount: source.requiredSessionCount,
                startDate: source.startDate,
                endDate: materialize.endDate,
                header: source.header,
                plannedSessions: materialize.plannedSessions as never,
                sessions: [],
                newSessions: [],
                assignments: [],
                revision: null,
                dispatchContext: null,
                documentStatus: "capability_unverified",
                documentJob: null,
                clientServiceDays: toggles,
                materializedPlannedSessions: materialize as never,
                ...(finalizationDueAt ? { finalizationDueAt } : {}),
            };
            const response = await repository.confirmDraft({
                branchId,
                draftId,
                expectedDraftVersion: activeDraft.draftVersion,
                previewId: `srp_${"a".repeat(64)}`,
                idempotencyKey: "77777777-7777-4777-8777-777777777777",
                requestFingerprint: "b".repeat(64),
                actorUserId: actorId,
                prepare: () => plan,
            });
            return { tx, response, source };
        }

        it("materialization reevaluates the stored client end date when the case already projects the new date", async () => {
            const { tx } = await confirmMaterialized({ plannedSessions: vector, endDate: "2026-09-05" }, undefined, "2026-09-05");
            expect(tx.message_trigger_job.upsert).toHaveBeenCalledTimes(1);
            expect(tx.message_trigger_job.upsert).toHaveBeenCalledWith(expect.objectContaining({
                update: {}, create: expect.objectContaining({ payload: expect.objectContaining({ templateVariables: expect.objectContaining({
                    intentKind: "client_dates", dateScope: JSON.stringify({ startDate: false, endDate: true, scheduleIds: [] }),
                }) }) }),
            }));
        });

        it("flags/vector materialization retaining the stored dates creates no automation work", async () => {
            const { tx } = await confirmMaterialized({ plannedSessions: vector, endDate: "2026-09-02" });
            expect(tx.message_trigger_job.upsert).not.toHaveBeenCalled();
        });

        it("stores the vector, the version bump and the new end date without a revision, document or start date", async () => {
            const { tx, response, source } = await confirmMaterialized({ plannedSessions: vector, endDate: "2026-09-05" });
            expect(response).toMatchObject({
                status: "no_changes",
                caseVersion: source.caseVersion + 1,
                revisionId: null,
                documentStatus: "not_required",
            });
            expect(tx.service_record_case.update).toHaveBeenCalledTimes(1);
            expect(tx.service_record_case.update).toHaveBeenCalledWith({
                where: { id: caseId },
                data: {
                    plannedSessions: vector,
                    endDate: new Date("2026-09-05T00:00:00.000Z"),
                    version: { increment: 1 },
                },
                select: { version: true },
            });
            expect(tx.client.updateMany).toHaveBeenCalledTimes(2);
            expect(tx.client.updateMany).toHaveBeenCalledWith({
                where: { id: source.client.id, branchId },
                data: { allowSaturdayService: true, allowSundayService: false, allowHolidayService: false },
            });
            expect(tx.client.updateMany).toHaveBeenCalledWith({
                where: { id: source.client.id, branchId },
                data: { endDate: new Date("2026-09-05T00:00:00.000Z") },
            });
            expect(enqueueEndDateSync.mock.calls).toEqual([[tx, {
                branchId, clientId: source.client.id, previousEndDate: source.client.endDate,
            }]]);
            expect(tx.service_record_token.updateMany).toHaveBeenCalledWith({
                where: {
                    branchId,
                    serviceRecordCaseId: caseId,
                    active: true,
                    revokedAt: null,
                    expiresAt: { not: expect.any(Date) },
                },
                data: { expiresAt: expect.any(Date) },
            });
            expect(tx.service_record_revision.create).not.toHaveBeenCalled();
            expect(tx.service_record_document_job.create).not.toHaveBeenCalled();
        });

        it("writes the deadline with a materialized end date without a revision", async () => {
            const { tx } = await confirmMaterialized({ plannedSessions: vector, endDate: "2026-09-05" }, "2026-09-05T11:00:00.000Z");
            expect(tx.service_record_case.update).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    endDate: new Date("2026-09-05T00:00:00.000Z"),
                    finalizationDueAt: new Date("2026-09-05T11:00:00.000Z"),
                }),
            }));
            expect(tx.service_record_revision.create).not.toHaveBeenCalled();
        });

        it("materializes a latched client's vector without moving the client or case end", async () => {
            const { tx } = await confirmMaterialized(
                { plannedSessions: vector, endDate: "2026-09-05" }, "2026-09-05T11:00:00.000Z", undefined, true,
            );

            expect(tx.service_record_case.update).toHaveBeenCalledWith({
                where: { id: caseId },
                data: { plannedSessions: vector, version: { increment: 1 } },
                select: { version: true },
            });
            expect(tx.client.updateMany.mock.calls.map(([call]) => call.data)).toEqual([
                { allowSaturdayService: true, allowSundayService: false, allowHolidayService: false },
            ]);
            expect(tx.service_record_token.updateMany).not.toHaveBeenCalled();
        });

        it("leaves the end dates alone where they already match", async () => {
            const { tx, source } = await confirmMaterialized({ plannedSessions: vector, endDate: futureSource().endDate });
            expect(tx.service_record_case.update).toHaveBeenCalledWith({
                where: { id: caseId },
                data: { plannedSessions: vector, version: { increment: 1 } },
                select: { version: true },
            });
            expect(tx.client.updateMany).toHaveBeenCalledTimes(1);
            expect(tx.client.updateMany).toHaveBeenCalledWith({
                where: { id: source.client.id, branchId },
                data: { allowSaturdayService: true, allowSundayService: false, allowHolidayService: false },
            });
            // No end date moves, so no link is reset (a later-reissued link must not be clawed back).
            expect(tx.service_record_token.updateMany).not.toHaveBeenCalled();
        });
    });

    describe("resume replan plan", () => {
        type FakeToken = { id: string; active: boolean; revokedAt: Date | null; expiresAt: Date };
        const GOLDEN_NEW_EXPIRY = new Date("2026-11-09T15:00:00.000Z");

        async function confirmWith(
            planOverrides: Partial<ServiceRecordEditConfirmPlan>,
            options: { tokens?: FakeToken[]; failOn?: "token" | "assignment" | "schedule"; latched?: boolean } = {},
        ) {
            const source = futureSource();
            const activeDraft = draftRow({ sourceCaseVersion: source.caseVersion });
            const tokens = options.tokens ?? [];
            const fail = (name: "token" | "assignment" | "schedule") => (options.failOn === name
                ? jest.fn().mockRejectedValue(new Error(`${name} write failed`))
                : null);
            const tx = {
                $queryRaw: jest.fn().mockResolvedValue([]),
                admin_audit_event: { findFirst: jest.fn().mockResolvedValue(options.latched ? { createdAt: new Date() } : null) },
                service_record_edit_draft: {
                    findFirst: jest.fn().mockResolvedValue(activeDraft),
                    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
                },
                service_record_case: { update: jest.fn().mockResolvedValue({ version: source.caseVersion + 1 }) },
                client: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
                service_record_day: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), create: jest.fn() },
                service_record_token: {
                    // Applies the where clause like the database would, so a raise-only filter is observable.
                    updateMany: fail("token") ?? jest.fn().mockImplementation(async (args: {
                        where: { active: boolean; revokedAt: null; expiresAt?: { lt: Date } };
                        data: { expiresAt: Date };
                    }) => {
                        let count = 0;
                        for (const token of tokens) {
                            if (token.active !== args.where.active || token.revokedAt !== args.where.revokedAt) continue;
                            if (args.where.expiresAt && !(token.expiresAt < args.where.expiresAt.lt)) continue;
                            token.expiresAt = args.data.expiresAt;
                            count += 1;
                        }
                        return { count };
                    }),
                },
                service_record_assignment: { updateMany: fail("assignment") ?? jest.fn().mockResolvedValue({ count: 1 }) },
                employee_schedule: { updateMany: fail("schedule") ?? jest.fn().mockResolvedValue({ count: 1 }) },
            };
            const prisma = transactionalPrisma(tx);
            const repository = new ServiceRecordEditRepository(prisma as never);
            const internals = repository as unknown as {
                findDraftByIdWithClient: jest.Mock;
                loadSourceWithClient: jest.Mock;
            };
            jest.spyOn(internals, "findDraftByIdWithClient").mockResolvedValue(activeDraft);
            jest.spyOn(internals, "loadSourceWithClient").mockResolvedValue(source);
            const plan: ServiceRecordEditConfirmPlan = {
                status: "confirmed",
                sourceFingerprint: "a".repeat(64),
                caseId,
                clientId: source.client.id,
                formVersion: source.formVersion,
                requiredSessionCount: source.requiredSessionCount,
                startDate: "2026-10-01",
                endDate: "2026-11-02",
                header: source.header,
                plannedSessions: source.plannedSessions,
                sessions: [],
                newSessions: [],
                assignments: [
                    { assignmentId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", scheduleId: 55, startDate: "2026-10-01", endDate: "2026-10-01", datesChanged: true },
                    { assignmentId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", scheduleId: 56, startDate: "2026-10-14", endDate: "2026-11-02", datesChanged: true },
                ],
                revision: null,
                dispatchContext: null,
                documentStatus: "capability_unverified",
                documentJob: null,
                ...planOverrides,
            };
            const confirmed = repository.confirmDraft({
                branchId,
                draftId,
                expectedDraftVersion: activeDraft.draftVersion,
                previewId: `srp_${"a".repeat(64)}`,
                idempotencyKey: "66666666-6666-4666-8666-666666666666",
                requestFingerprint: "b".repeat(64),
                actorUserId: actorId,
                prepare: () => plan,
            });
            return { tx, prisma, tokens, confirmed };
        }

        const resumePlan = { finalizationDueAt: "2026-11-02T11:00:00.000Z", tokenExpiryMode: "raise_only" as const };

        it("writes finalizationDueAt with the case update only when the plan carries it", async () => {
            const withDue = await confirmWith(resumePlan);
            await withDue.confirmed;
            expect(withDue.tx.service_record_case.update).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    endDate: new Date("2026-11-02T00:00:00.000Z"),
                    finalizationDueAt: new Date("2026-11-02T11:00:00.000Z"),
                }),
            }));
            const without = await confirmWith({});
            await without.confirmed;
            const data = without.tx.service_record_case.update.mock.calls[0]![0].data as Record<string, unknown>;
            expect("finalizationDueAt" in data).toBe(false);
        });

        it("writes the boundary to the assignment and its schedule inside the one transaction", async () => {
            const { tx, prisma, confirmed } = await confirmWith(resumePlan);
            await confirmed;
            expect(prisma.$transaction).toHaveBeenCalledTimes(1);
            expect(tx.service_record_assignment.updateMany.mock.calls.map(([call]) => [call.where.id, call.data])).toEqual([
                ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", {
                    startDate: new Date("2026-10-01T00:00:00.000Z"),
                    endDate: new Date("2026-10-01T00:00:00.000Z"),
                }],
                ["bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", {
                    startDate: new Date("2026-10-14T00:00:00.000Z"),
                    endDate: new Date("2026-11-02T00:00:00.000Z"),
                }],
            ]);
            expect(tx.employee_schedule.updateMany.mock.calls.map(([call]) => [call.where.id, call.data.endDate])).toEqual([
                [55, new Date("2026-10-01T00:00:00.000Z")],
                [56, new Date("2026-11-02T00:00:00.000Z")],
            ]);
        });

        it("raises an active token to the new end and leaves a revoked one alone", async () => {
            const tokens: FakeToken[] = [
                { id: "b-active", active: true, revokedAt: null, expiresAt: new Date("2026-10-23T15:00:00.000Z") },
                { id: "a-revoked", active: true, revokedAt: new Date("2026-10-14T00:00:00.000Z"), expiresAt: new Date("2026-10-13T15:00:00.000Z") },
                { id: "a-inactive", active: false, revokedAt: null, expiresAt: new Date("2026-10-13T15:00:00.000Z") },
            ];
            const { tx, confirmed } = await confirmWith(resumePlan, { tokens });
            await confirmed;
            expect(enqueueEndDateSync).toHaveBeenCalledTimes(1);
            expect(tx.service_record_token.updateMany).toHaveBeenCalledWith({
                where: {
                    branchId,
                    serviceRecordCaseId: caseId,
                    active: true,
                    revokedAt: null,
                    expiresAt: { lt: GOLDEN_NEW_EXPIRY },
                },
                data: { expiresAt: GOLDEN_NEW_EXPIRY },
            });
            expect(tokens.map(({ id, expiresAt }) => [id, expiresAt.toISOString()])).toEqual([
                ["b-active", "2026-11-09T15:00:00.000Z"],
                ["a-revoked", "2026-10-13T15:00:00.000Z"],
                ["a-inactive", "2026-10-13T15:00:00.000Z"],
            ]);
        });

        it("never lowers a token whose stored expiry is later than the recomputed one", async () => {
            const later = new Date("2026-12-01T15:00:00.000Z");
            const tokens: FakeToken[] = [{ id: "later", active: true, revokedAt: null, expiresAt: later }];
            const { confirmed } = await confirmWith(resumePlan, { tokens });
            await confirmed;
            expect(tokens[0]!.expiresAt).toEqual(later);
        });

        it("writes a non-resume deadline while retaining the unconditional token expiry write", async () => {
            const tokens: FakeToken[] = [{ id: "later", active: true, revokedAt: null, expiresAt: new Date("2026-12-01T15:00:00.000Z") }];
            const { tx, confirmed } = await confirmWith({ finalizationDueAt: "2026-11-02T11:00:00.000Z" }, { tokens });
            await confirmed;
            expect(tx.service_record_case.update).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({ finalizationDueAt: new Date("2026-11-02T11:00:00.000Z") }),
            }));
            expect(tx.service_record_token.updateMany).toHaveBeenCalledWith({
                where: { branchId, serviceRecordCaseId: caseId, active: true, revokedAt: null },
                data: { expiresAt: GOLDEN_NEW_EXPIRY },
            });
            expect(tokens[0]!.expiresAt).toEqual(GOLDEN_NEW_EXPIRY);
        });

        it("keeps the unconditional token write for every other plan", async () => {
            const tokens: FakeToken[] = [{ id: "later", active: true, revokedAt: null, expiresAt: new Date("2026-12-01T15:00:00.000Z") }];
            const { tx, confirmed } = await confirmWith({}, { tokens });
            await confirmed;
            const where = tx.service_record_token.updateMany.mock.calls[0]![0].where as Record<string, unknown>;
            expect("expiresAt" in where).toBe(false);
            expect(tokens[0]!.expiresAt).toEqual(GOLDEN_NEW_EXPIRY);
        });

        it("keeps the active token expiry when an admin confirms a latched client's period edit", async () => {
            const expiry = new Date("2026-10-23T15:00:00.000Z");
            const tokens: FakeToken[] = [{ id: "active", active: true, revokedAt: null, expiresAt: expiry }];
            const { tx, confirmed } = await confirmWith({}, { tokens, latched: true });

            await expect(confirmed).resolves.toMatchObject({ status: "confirmed" });

            expect(tx.service_record_case.update).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({ endDate: new Date("2026-11-02") }),
            }));
            expect(tx.service_record_token.updateMany).not.toHaveBeenCalled();
            expect(tokens[0]!.expiresAt).toEqual(expiry);
        });

        describe("a no_changes plan", () => {
            // Every date, owner and due time already matches; only the token can still be behind.
            const noChanges = { status: "no_changes" as const, assignments: [], documentStatus: "not_required" as const };
            const behindToken = (): FakeToken[] => [
                { id: "b-active", active: true, revokedAt: null, expiresAt: new Date("2026-10-23T15:00:00.000Z") },
                { id: "a-revoked", active: true, revokedAt: new Date("2026-10-14T00:00:00.000Z"), expiresAt: new Date("2026-10-13T15:00:00.000Z") },
            ];

            it("still raises an active token when the marker plan asks for raise_only, and closes the draft", async () => {
                const tokens = behindToken();
                const { tx, confirmed } = await confirmWith({ ...noChanges, ...resumePlan }, { tokens });
                const response = await confirmed;
                expect(tx.service_record_token.updateMany).toHaveBeenCalledTimes(1);
                expect(tx.service_record_token.updateMany).toHaveBeenCalledWith({
                    where: {
                        branchId,
                        serviceRecordCaseId: caseId,
                        active: true,
                        revokedAt: null,
                        expiresAt: { lt: GOLDEN_NEW_EXPIRY },
                    },
                    data: { expiresAt: GOLDEN_NEW_EXPIRY },
                });
                expect(tokens.map(({ id, expiresAt }) => [id, expiresAt.toISOString()])).toEqual([
                    ["b-active", "2026-11-09T15:00:00.000Z"],
                    ["a-revoked", "2026-10-13T15:00:00.000Z"],
                ]);
                // A token raise is not a business change: no case write, no revision, no document.
                expect(tx.service_record_case.update).not.toHaveBeenCalled();
                expect(tx.service_record_assignment.updateMany).not.toHaveBeenCalled();
                expect(response).toMatchObject({ status: "no_changes", revisionId: null, documentStatus: "not_required" });
                expect(tx.service_record_edit_draft.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                    data: expect.objectContaining({ status: "CONFIRMED" }),
                }));
            });

            it("never lowers a token whose stored expiry is later", async () => {
                const later = new Date("2026-12-01T15:00:00.000Z");
                const tokens: FakeToken[] = [{ id: "later", active: true, revokedAt: null, expiresAt: later }];
                const { confirmed } = await confirmWith({ ...noChanges, ...resumePlan }, { tokens });
                await confirmed;
                expect(tokens[0]!.expiresAt).toEqual(later);
            });

            it("writes no token for a non-marker plan, and still closes the draft", async () => {
                const tokens = behindToken();
                const { tx, confirmed } = await confirmWith(noChanges, { tokens });
                await confirmed;
                expect(tx.service_record_token.updateMany).not.toHaveBeenCalled();
                expect(tokens[0]!.expiresAt).toEqual(new Date("2026-10-23T15:00:00.000Z"));
                expect(tx.service_record_edit_draft.updateMany).toHaveBeenCalledTimes(1);
            });

            it("fails the whole transaction when the token write rejects, so the draft stays open", async () => {
                const { tx, prisma, confirmed } = await confirmWith({ ...noChanges, ...resumePlan }, { failOn: "token" });
                await expect(confirmed).rejects.toThrow("token write failed");
                expect(prisma.$transaction).toHaveBeenCalledTimes(1);
                expect(tx.service_record_edit_draft.updateMany).not.toHaveBeenCalled();
            });
        });

        it.each(["token", "assignment", "schedule"] as const)(
            "fails the whole transaction when the %s write rejects, so nothing commits",
            async (failOn) => {
                const { tx, prisma, confirmed } = await confirmWith(resumePlan, { failOn });
                await expect(confirmed).rejects.toThrow(`${failOn} write failed`);
                expect(prisma.$transaction).toHaveBeenCalledTimes(1);
                // The draft is only marked CONFIRMED after every business write succeeded.
                expect(tx.service_record_edit_draft.updateMany).not.toHaveBeenCalled();
            },
        );
    });

    it("reads the client's service-day toggles into the source, defaulting a missing flag to false", async () => {
        const clientRows = [
            { allowSaturdayService: true, allowSundayService: null, allowHolidayService: true },
            {},
        ];
        const sources: ServiceRecordEditSource[] = [];
        const selects: Array<Record<string, unknown>> = [];
        for (const flags of clientRows) {
            const client = {
                findFirst: jest.fn()
                    .mockResolvedValueOnce({ id: 101 })
                    .mockImplementationOnce(async (args: { select: Record<string, unknown> }) => {
                        selects.push(args.select);
                        return {
                            id: 101,
                            branchId,
                            name: "산모",
                            duration: 2,
                            startDate: new Date("2026-09-01T00:00:00.000Z"),
                            endDate: new Date("2026-09-02T00:00:00.000Z"),
                            serviceStatus: "in_progress",
                            ...flags,
                        };
                    }),
            };
            const service_record_case = {
                findMany: jest.fn().mockResolvedValue([{ id: caseId, babyId: null }]),
                findFirst: jest.fn().mockResolvedValue({
                    id: caseId,
                    clientId: 101, babyId: null,
                    version: 4,
                    formVersion: 3,
                    status: "IN_PROGRESS",
                    completedAt: null,
                    finalizationDueAt: null,
                    finalizationStartedAt: null,
                    finalizedAt: null,
                    documentsCompletedAt: null,
                    requiredSessionCount: 2,
                    startDate: new Date("2026-09-01T00:00:00.000Z"),
                    endDate: new Date("2026-09-02T00:00:00.000Z"),
                    momName: "산모",
                    momBirth: "900101",
                    babyName: "아기",
                    babyBirth: "260901",
                    deliveryType: "자연분만",
                    babyWeight: "3.2",
                    plannedSessions: null,
                    days: [],
                }),
            };
            const employee_schedule = { findMany: jest.fn().mockResolvedValue([]) };
            const repository = new ServiceRecordEditRepository(
                transactionalPrisma({ client, service_record_case, employee_schedule, client_baby: { findMany: jest.fn().mockResolvedValue([]) }, service_record_assignment: { findMany: jest.fn().mockResolvedValue([]) } }) as never,
            );
            const snapshot = await repository.loadSource(branchId, { clientId: 101 });
            sources.push(snapshot!);
        }
        expect(selects[0]).toMatchObject({ allowSaturdayService: true, allowSundayService: true, allowHolidayService: true });
        expect(sources[0]!.client).toMatchObject({ allowSaturdayService: true, allowSundayService: false, allowHolidayService: true });
        expect(sources[1]!.client).toMatchObject({ allowSaturdayService: false, allowSundayService: false, allowHolidayService: false });
    });

    it("allocates the next revision number under a case lock and never updates a prior revision", async () => {
        const tx = {
            $queryRaw: jest.fn().mockResolvedValue([{ id: caseId }]),
            service_record_revision: {
                findFirst: jest.fn().mockResolvedValue(revisionRow({ revisionNumber: 4 })),
                create: jest.fn().mockResolvedValue(revisionRow({ revisionNumber: 5, snapshotReference: "snapshot-5" })),
            },
        };
        const prisma = {
            $transaction: jest.fn(async (callback: (client: unknown) => Promise<unknown>) => callback(tx)),
        };
        const repository = new ServiceRecordEditRepository(prisma as never);

        await expect(repository.appendRevision({
            branchId,
            serviceRecordCaseId: caseId,
            actorUserId: actorId,
            payload: { header: { momName: "Confirmed" }, sessions: [] },
            plannedSessions: [{ sessionIndex: 1, serviceDate: "2026-09-08", assignmentId: "assignment-1" }],
            provenance: { sourceCaseVersion: 7 },
            formVersionAtConfirm: 1,
            snapshotReference: "snapshot-5",
        })).resolves.toMatchObject({ revisionNumber: 5, snapshotReference: "snapshot-5" });
        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(tx.service_record_revision.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                branchId,
                serviceRecordCaseId: caseId,
                revisionNumber: 5,
                payload: { header: { momName: "Confirmed" }, sessions: [] },
                beforeSnapshot: Prisma.DbNull,
                plannedSessions: [{ sessionIndex: 1, serviceDate: "2026-09-08", assignmentId: "assignment-1" }],
                provenance: { sourceCaseVersion: 7 },
                formVersionAtConfirm: 1,
            }),
        });
    });

    it("rejects a foreign case before attempting to append a revision", async () => {
        const tx = {
            $queryRaw: jest.fn().mockResolvedValue([]),
            service_record_revision: {
                findFirst: jest.fn(),
                create: jest.fn(),
            },
        };
        const repository = new ServiceRecordEditRepository({
            $transaction: jest.fn(async (callback: (client: unknown) => Promise<unknown>) => callback(tx)),
        } as never);

        await expect(repository.appendRevision({
            branchId,
            serviceRecordCaseId: caseId,
            actorUserId: actorId,
            payload: {},
            plannedSessions: [],
            provenance: {},
            formVersionAtConfirm: 1,
        })).rejects.toBeInstanceOf(ServiceRecordEditNotFoundError);
        expect(tx.service_record_revision.create).not.toHaveBeenCalled();
    });

    it("persists before snapshots separately and selects only the revision counter", async () => {
        const tx = {
            $queryRaw: jest.fn().mockResolvedValue([{ id: caseId }]),
            service_record_revision: { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue(revisionRow()) },
        };
        const repository = new ServiceRecordEditRepository(transactionalPrisma(tx) as never);
        const beforeSnapshot = { snapshotVersion: 1, header: { momName: "Before" } };
        const input = { branchId, serviceRecordCaseId: caseId, actorUserId: actorId, payload: { header: { momName: "After" } }, plannedSessions: [], provenance: {}, formVersionAtConfirm: 1 };
        await repository.appendRevision({ ...input, beforeSnapshot });
        expect(tx.service_record_revision.create).toHaveBeenLastCalledWith({ data: expect.objectContaining({ payload: input.payload, beforeSnapshot }) });
        expect(tx.service_record_revision.findFirst).toHaveBeenCalledWith({ where: { branchId, serviceRecordCaseId: caseId }, orderBy: { revisionNumber: "desc" }, select: { revisionNumber: true } });
        await repository.appendRevision({ ...input, beforeSnapshot: null });
        expect(tx.service_record_revision.create).toHaveBeenLastCalledWith({ data: expect.objectContaining({ beforeSnapshot: Prisma.DbNull }) });
    });

    it("reads changes by branch, client and revision and rejects malformed IDs before querying", async () => {
        const findFirst = jest.fn().mockResolvedValue({ ...revisionRow(), beforeSnapshot: { snapshotVersion: 1 } });
        const repository = new ServiceRecordEditRepository({ service_record_revision: { findFirst } } as never);
        const id = revisionRow().id;
        expect(await repository.findRevisionForChanges(branchId, 42, id)).toMatchObject({ id, beforeSnapshot: { snapshotVersion: 1 } });
        expect(findFirst).toHaveBeenCalledWith({
            where: { id, branchId, serviceRecordCase: { branchId, clientId: 42 } },
            select: { id: true, revisionNumber: true, confirmedAt: true, formVersionAtConfirm: true, payload: true, plannedSessions: true, beforeSnapshot: true },
        });
        findFirst.mockClear();
        expect(await repository.findRevisionForChanges(branchId, 42, "not-a-uuid")).toBeNull();
        expect(findFirst).not.toHaveBeenCalled();
        findFirst.mockResolvedValue(null);
        expect(await repository.findRevisionForChanges(branchId, 42, id)).toBeNull();
    });

    it("lists revision changes in one query scoped by revision branch and case branch/client", async () => {
        const row = {
            id: revisionRow().id, revisionNumber: 1, confirmedAt: revisionRow().confirmedAt,
            formVersionAtConfirm: 1,
            payload: { startDate: null, endDate: null, header: { nested: [true, 1, "value"] }, sessions: [{ sessionIndex: 1, clientSignatureFingerprint: "fingerprint" }] },
            plannedSessions: [{ sessionIndex: 2, serviceDate: "2026-09-09" }],
            beforeSnapshot: { sessions: [] },
        };
        const rows = [row, { ...row, revisionNumber: 2 }];
        const $queryRaw = jest.fn().mockResolvedValue(rows);
        const repository = new ServiceRecordEditRepository({ $queryRaw } as never);

        const result = await repository.listRevisionsForChanges(branchId, 42);
        expect(result).toEqual(rows);
        expect(result[0]?.confirmedAt).toBe(row.confirmedAt);
        // JSON fields are recursively mapped through toDomainJson.
        expect(result[0]?.payload).not.toBe(row.payload);
        expect(result[0]?.plannedSessions).not.toBe(row.plannedSessions);
        expect(result[0]?.beforeSnapshot).not.toBe(row.beforeSnapshot);
        expect($queryRaw).toHaveBeenCalledTimes(1);
        const sql = $queryRaw.mock.calls[0]![0] as Prisma.Sql;
        expect(sql.text).toMatch(/FROM "service_record_revision" AS r/);
        expect(sql.text).toMatch(/INNER JOIN "service_record_case" AS c/);
        expect(sql.text).toMatch(/c\.branch_id = r\.branch_id/);
        expect(sql.text).toMatch(/c\.id = r\.service_record_case_id/);
        expect(sql.text).toMatch(/r\.branch_id = \$\d+::uuid/);
        expect(sql.text).toMatch(/c\.branch_id = \$\d+::uuid/);
        expect(sql.text).toMatch(/c\.client_id = \$\d+/);
        expect(sql.values).toEqual([branchId, branchId, 42]);
        expect(sql.text).toMatch(/- 'clientSignature'/);
        expect(sql.text).toMatch(/jsonb_typeof\(e\.s->'clientSignature'\) = 'string'/);
        expect(sql.text).toContain("encode(sha256(convert_to(e.s->>'clientSignature', 'UTF8')), 'hex')");
        expect(sql.text.match(/\br\.payload\b(?!\s*->)/g)).toBeNull();
        expect(sql.text).toMatch(/before_snapshot IS NOT NULL/);
        expect(sql.text).toMatch(/ORDER BY r\.revision_number ASC/);
        for (const alias of ["id", "revisionNumber", "confirmedAt", "formVersionAtConfirm", "payload", "plannedSessions", "beforeSnapshot"]) {
            expect(sql.text).toContain(`AS "${alias}"`);
        }
        expect(sql.text).toContain("jsonb_typeof(r.payload->'sessions') = 'array'");
        expect(sql.text).toContain("jsonb_typeof(e.s) = 'object'");
        expect(sql.text).toContain("WITH ORDINALITY AS e(s, ord)");
        expect(sql.text).toContain("ORDER BY e.ord");
        expect(sql.text).toContain("), '[]'::jsonb)");
        $queryRaw.mockResolvedValue([]);
        expect(await repository.listRevisionsForChanges(branchId, 42)).toEqual([]);
    });

    it("rejects malformed branches and invalid clients before querying revision changes", async () => {
        const $queryRaw = jest.fn();
        const repository = new ServiceRecordEditRepository({ $queryRaw } as never);
        for (const invalidBranch of ["", "not-a-uuid", "x".repeat(256)]) {
            await expect(repository.listRevisionsForChanges(invalidBranch, 42)).rejects.toBeInstanceOf(ServiceRecordEditConflictError);
        }
        for (const invalidClient of [0, -1, 1.5, NaN, Infinity]) {
            await expect(repository.listRevisionsForChanges(branchId, invalidClient)).rejects.toBeInstanceOf(ServiceRecordEditConflictError);
        }
        expect($queryRaw).not.toHaveBeenCalled();
    });

    it("reads a caregiver edit scoped by branch AND client (never by id alone) and rejects malformed IDs before querying", async () => {
        const editId = "66666666-6666-4666-8666-666666666666";
        const row = {
            id: editId,
            editedAt: new Date("2026-10-28T01:02:03.000Z"),
            employeeNameSnapshot: "김제공",
            caseSessionIndex: 3,
            before: { notes: "old" },
            after: { notes: "new" },
        };
        const findFirst = jest.fn().mockResolvedValue(row);
        const repository = new ServiceRecordEditRepository({ service_record_day_edit_log: { findFirst } } as never);
        expect(await repository.findCaregiverEditForChanges(branchId, 42, editId)).toEqual(row);
        expect(findFirst).toHaveBeenCalledTimes(1);
        expect(findFirst).toHaveBeenCalledWith({
            where: { id: editId, branchId, serviceRecordCase: { branchId, clientId: 42 } },
            select: { id: true, editedAt: true, employeeNameSnapshot: true, caseSessionIndex: true, before: true, after: true },
        });
        findFirst.mockClear();
        for (const bad of ["not-a-uuid", "", "x".repeat(256)]) {
            expect(await repository.findCaregiverEditForChanges(branchId, 42, bad)).toBeNull();
        }
        expect(findFirst).not.toHaveBeenCalled();
        findFirst.mockResolvedValue(null);
        expect(await repository.findCaregiverEditForChanges(branchId, 42, editId)).toBeNull();
    });

    it("lists caregiver edits newest first inside the history transaction, scoped to the case, without before/after", async () => {
        const editRows = [
            { id: "e2", editedAt: new Date("2026-10-28T02:00:00.000Z"), sessionIndex: 2, employeeName: "B" },
            { id: "e1", editedAt: "2026-10-28T01:00:00.000Z", sessionIndex: 1, employeeName: "A" },
        ];
        const queries: string[] = [];
        const values: unknown[][] = [];
        const tx = {
            $queryRaw: jest.fn(async (sql: Prisma.Sql) => {
                const text = sql.strings.join("?");
                queries.push(text);
                values.push(sql.values);
                if (text.includes('FROM "service_record_case"')) {
                    return [{ caseId, caseVersion: 4, currentRevisionId: null, currentUsableRevisionId: null }];
                }
                if (text.includes('FROM "service_record_day_edit_log"')) return editRows;
                return [];
            }),
        };
        const prisma = { $transaction: jest.fn((callback: (client: typeof tx) => unknown) => callback(tx)) };
        const repository = new ServiceRecordEditRepository(prisma as never);

        const history = await repository.listRevisionHistory(branchId, 42);

        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        const editIndex = queries.findIndex((text) => text.includes('FROM "service_record_day_edit_log"'));
        expect(editIndex).toBeGreaterThanOrEqual(0);
        const editQuery = queries[editIndex]!;
        expect(editQuery).toMatch(/branch_id = \?::uuid/);
        expect(editQuery).toMatch(/service_record_case_id = \?::uuid/);
        expect(editQuery).toMatch(/ORDER BY edited_at DESC, id DESC/);
        expect(values[editIndex]).toEqual([branchId, caseId]);
        // The list never selects the payloads.
        expect(editQuery).not.toMatch(/\bbefore\b|\bafter\b/i);
        expect(history?.caregiverEdits).toEqual([
            { id: "e2", editedAt: "2026-10-28T02:00:00.000Z", sessionIndex: 2, employeeName: "B" },
            { id: "e1", editedAt: "2026-10-28T01:00:00.000Z", sessionIndex: 1, employeeName: "A" },
        ]);
        expect(history?.revisions).toEqual([]);
    });

    it("allocates contiguous revision numbers without accepting caller overrides", async () => {
        const tx = {
            $queryRaw: jest.fn().mockResolvedValue([{ id: caseId }]),
            service_record_revision: {
                findFirst: jest.fn()
                    .mockResolvedValueOnce(null)
                    .mockResolvedValueOnce(revisionRow({ revisionNumber: 1 })),
                create: jest.fn()
                    .mockResolvedValueOnce(revisionRow({ revisionNumber: 1 }))
                    .mockResolvedValueOnce(revisionRow({ revisionNumber: 2 })),
            },
        };
        const prisma = {
            $transaction: jest.fn(async (callback: (client: unknown) => Promise<unknown>) => callback(tx)),
        };
        const repository = new ServiceRecordEditRepository(prisma as never);

        const input = {
            branchId,
            serviceRecordCaseId: caseId,
            actorUserId: actorId,
            payload: {},
            plannedSessions: [],
            provenance: {},
            formVersionAtConfirm: 1,
        };
        await expect(repository.appendRevision(input)).resolves.toMatchObject({ revisionNumber: 1 });
        await expect(repository.appendRevision(input)).resolves.toMatchObject({ revisionNumber: 2 });
        expect(tx.service_record_revision.create).toHaveBeenNthCalledWith(2, expect.objectContaining({
            data: expect.objectContaining({ revisionNumber: 2 }),
        }));
    });

    it("does not supersede a document job after its provider dispatch is irreversible", async () => {
        const tx = {
            $queryRaw: jest.fn().mockResolvedValueOnce([{ id: "document-job-1" }]),
        };
        const repository = new ServiceRecordEditRepository({} as never);

        await expect((repository as unknown as {
            invalidateSupersededJobs: (client: unknown, branch: string, serviceCase: string, clientId: number) => Promise<void>;
        }).invalidateSupersededJobs(tx, branchId, caseId, 101)).rejects.toThrow(
            "A service-record document dispatch is already irreversible",
        );
        expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    });

    it("treats a job carrying dispatch_authorized as in flight, exactly like creating", async () => {
        const tx = {
            $queryRaw: jest.fn().mockResolvedValueOnce([{ id: "document-job-1" }]),
        };
        const repository = new ServiceRecordEditRepository({} as never);

        await expect((repository as unknown as {
            invalidateSupersededJobs: (client: unknown, branch: string, serviceCase: string, clientId: number) => Promise<void>;
        }).invalidateSupersededJobs(tx, branchId, caseId, 101)).rejects.toThrow(
            "A service-record document dispatch is already irreversible",
        );
        const inFlight = tx.$queryRaw.mock.calls[0]?.[0] as { values: unknown[] };
        expect(sqlText(inFlight)).toContain("job.progress_step IN ('creating', 'sent', ");
        expect(sqlTextWithValues(inFlight)).toContain("job.progress_step IN ('creating', 'sent', dispatch_authorized)");
        expect(sqlTextWithValues(inFlight)).toContain("job.status IN ('processing', 'reconciling')");
        expect(inFlight.values).toContain("dispatch_authorized");
    });

    it("fallback supersession filters on dispatch_authorized as well as creating and sent", async () => {
        const documentJobs = {
            findMany: jest.fn().mockResolvedValueOnce([{
                id: "authorized-in-flight",
                status: "processing",
                progressStep: "dispatch_authorized",
                requestKey: "create:branch:101",
                payload: null,
            }]),
        };
        const tx = {
            client: { findFirst: jest.fn().mockResolvedValue({ eDocId: "document-1" }) },
            eformsign_doc: { findMany: jest.fn().mockResolvedValue([]) },
            eformsign_document_job: documentJobs,
            message_trigger_job: { findMany: jest.fn().mockResolvedValue([]) },
        };
        const repository = new ServiceRecordEditRepository({} as never);

        await expect((repository as unknown as {
            invalidateSupersededJobs: (
                client: unknown,
                branch: string,
                serviceCase: string,
                clientId: number,
                scope: "all" | "revision_generation",
            ) => Promise<void>;
        }).invalidateSupersededJobs(tx, branchId, caseId, 101, "all")).rejects.toThrow(
            "A service-record document dispatch is already irreversible",
        );
        expect(documentJobs.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                status: { in: ["processing", "reconciling"] },
                progressStep: { in: ["creating", "sent", "dispatch_authorized"] },
            }),
        }));
    });

    it("allows unrelated message dispatching during document supersession", async () => {
        const tx = {
            $queryRaw: jest.fn().mockResolvedValue([]),
            $executeRaw: jest.fn().mockResolvedValue(1),
        };
        const repository = new ServiceRecordEditRepository({} as never);
        await expect((repository as unknown as {
            invalidateSupersededJobs: (client: unknown, branch: string, serviceCase: string, clientId: number) => Promise<void>;
        }).invalidateSupersededJobs(tx, branchId, caseId, 101)).resolves.toBeUndefined();
        const statements = [...tx.$queryRaw.mock.calls, ...tx.$executeRaw.mock.calls].map(([sql]) => sqlText(sql));
        expect(statements.every((sql) => !sql.includes('"message_trigger_job"'))).toBe(true);
    });

    it("fences legacy client-owned eform jobs without touching message claims", async () => {
        // The two in-flight probes are row-returning selects; the supersession updates have no
        // rows to read, so they go through `$executeRaw` (the affected count drives the hint).
        const tx = {
            $queryRaw: jest.fn()
                .mockResolvedValueOnce([])
                .mockResolvedValueOnce([]),
            $executeRaw: jest.fn().mockResolvedValue(1),
        };
        const repository = new ServiceRecordEditRepository({} as never);

        await expect((repository as unknown as {
            invalidateSupersededJobs: (client: unknown, branch: string, serviceCase: string, clientId: number) => Promise<void>;
        }).invalidateSupersededJobs(tx, branchId, caseId, 101)).resolves.toBeUndefined();

        expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
        expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
        const documentUpdate = sqlText(tx.$executeRaw.mock.calls[0]?.[0]);
        expect(documentUpdate).toContain("job_type IN ('create_document', 'finalize_document')");
        expect(documentUpdate).not.toContain("payload->'context'");
        expect(documentUpdate).not.toContain("message_trigger_job");
    });

    it("preserves revision generation payloads while superseding queued document jobs", async () => {
        // The two in-flight probes are row-returning selects; the supersession updates have no
        // rows to read, so they go through `$executeRaw` (the affected count drives the hint).
        const tx = {
            $queryRaw: jest.fn()
                .mockResolvedValueOnce([])
                .mockResolvedValueOnce([]),
            $executeRaw: jest.fn().mockResolvedValue(1),
        };
        const repository = new ServiceRecordEditRepository({} as never);

        await expect((repository as unknown as {
            invalidateSupersededJobs: (client: unknown, branch: string, serviceCase: string, clientId: number) => Promise<void>;
        }).invalidateSupersededJobs(tx, branchId, caseId, 101)).resolves.toBeUndefined();

        const documentUpdate = sqlTextWithValues(tx.$executeRaw.mock.calls[0]?.[0]);
        expect(documentUpdate).toContain("payload = CASE");
        expect(documentUpdate).toContain("job.payload->>'kind' = 'service_record_revision'");
        expect(documentUpdate).toContain("ELSE NULL");
    });

    it("content-only revisions scope supersession to service-record generation jobs", async () => {
        // The two in-flight probes are row-returning selects; the supersession updates have no
        // rows to read, so they go through `$executeRaw` (the affected count drives the hint).
        const tx = {
            $queryRaw: jest.fn()
                .mockResolvedValueOnce([])
                .mockResolvedValueOnce([]),
            $executeRaw: jest.fn().mockResolvedValue(1),
        };
        const repository = new ServiceRecordEditRepository({} as never);

        await expect((repository as unknown as {
            invalidateSupersededJobs: (
                client: unknown,
                branch: string,
                serviceCase: string,
                clientId: number,
                scope: "all" | "revision_generation",
            ) => Promise<void>;
        }).invalidateSupersededJobs(tx, branchId, caseId, 101, "revision_generation")).resolves.toBeUndefined();

        const inFlight = sqlTextWithValues(tx.$queryRaw.mock.calls[0]?.[0]);
        const documentUpdate = sqlTextWithValues(tx.$executeRaw.mock.calls[0]?.[0]);
        for (const statement of [inFlight, documentUpdate]) {
            expect(statement).toContain("job.payload->>'kind' = 'service_record_revision'");
            expect(statement).toContain("COALESCE(job.request_key, '') LIKE 'service-record-revision:%'");
            expect(statement).toContain("COALESCE(job.request_key, '') LIKE 'service-record-initial-finalization:%'");
            expect(statement).toContain("NOT LIKE 'service-record-revision-operations:%'");
            expect(statement).toContain("NOT LIKE 'create:%'");
            expect(statement).toContain("NOT LIKE 'finalize:%'");
        }
        expect(documentUpdate).toContain("job_type IN ('create_document', 'finalize_document')");
    });

    it("fallback supersession blocks redacted record generations and retains contract or operation jobs", async () => {
        const documentJobs = {
            findMany: jest.fn()
                .mockResolvedValueOnce([{
                    id: "redacted-in-flight",
                    status: "processing",
                    progressStep: "creating",
                    requestKey: "service-record-initial-finalization:revision-1",
                    payload: null,
                }]),
        };
        const tx = {
            client: { findFirst: jest.fn().mockResolvedValue({ eDocId: "document-1" }) },
            eformsign_doc: { findMany: jest.fn().mockResolvedValue([]) },
            eformsign_document_job: documentJobs,
            message_trigger_job: { findMany: jest.fn().mockResolvedValue([]) },
        };
        const repository = new ServiceRecordEditRepository({} as never);

        await expect((repository as unknown as {
            invalidateSupersededJobs: (
                client: unknown,
                branch: string,
                serviceCase: string,
                clientId: number,
                scope: "all" | "revision_generation",
            ) => Promise<void>;
        }).invalidateSupersededJobs(tx, branchId, caseId, 101, "revision_generation")).rejects.toThrow(
            "A service-record document dispatch is already irreversible",
        );
        expect(documentJobs.findMany).toHaveBeenCalledTimes(1);
    });

    it("fallback content-only cancellation retains redacted operations and ordinary contract jobs", async () => {
        const documentJobs = {
            findMany: jest.fn()
                .mockResolvedValueOnce([])
                .mockResolvedValueOnce([
                    {
                        id: "redacted-record",
                        requestKey: "service-record-initial-finalization:revision-1",
                        payload: null,
                    },
                    {
                        id: "ordinary-contract",
                        requestKey: "create:client-101",
                        payload: null,
                    },
                    {
                        id: "redacted-operation",
                        requestKey: "service-record-revision-operations:revision-1:contract+receipt",
                        payload: null,
                    },
                ]),
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        };
        const tx = {
            client: { findFirst: jest.fn().mockResolvedValue({ eDocId: "document-1" }) },
            eformsign_doc: { findMany: jest.fn().mockResolvedValue([]) },
            eformsign_document_job: documentJobs,
            message_trigger_job: {
                findMany: jest.fn().mockResolvedValue([]),
                updateMany: jest.fn().mockResolvedValue({ count: 0 }),
            },
        };
        const repository = new ServiceRecordEditRepository({} as never);

        await expect((repository as unknown as {
            invalidateSupersededJobs: (
                client: unknown,
                branch: string,
                serviceCase: string,
                clientId: number,
                scope: "all" | "revision_generation",
            ) => Promise<void>;
        }).invalidateSupersededJobs(tx, branchId, caseId, 101, "revision_generation")).resolves.toBeUndefined();

        expect(documentJobs.updateMany).toHaveBeenCalledTimes(1);
        expect(documentJobs.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: { in: ["redacted-record"] } },
            data: expect.objectContaining({
                status: "failed",
                lastErrorCode: "SERVICE_RECORD_REVISION_SUPERSEDED",
            }),
        }));
    });

    it("period-changing revisions retain broad document-job invalidation", async () => {
        // The two in-flight probes are row-returning selects; the supersession updates have no
        // rows to read, so they go through `$executeRaw` (the affected count drives the hint).
        const tx = {
            $queryRaw: jest.fn()
                .mockResolvedValueOnce([])
                .mockResolvedValueOnce([]),
            $executeRaw: jest.fn().mockResolvedValue(1),
        };
        const repository = new ServiceRecordEditRepository({} as never);

        await expect((repository as unknown as {
            invalidateSupersededJobs: (
                client: unknown,
                branch: string,
                serviceCase: string,
                clientId: number,
                scope: "all" | "revision_generation",
            ) => Promise<void>;
        }).invalidateSupersededJobs(tx, branchId, caseId, 101, "all")).resolves.toBeUndefined();

        const documentUpdate = sqlTextWithValues(tx.$executeRaw.mock.calls[0]?.[0]);
        expect(documentUpdate).toContain("AND COALESCE(job.request_key, '') NOT LIKE service-record-contract-end-date:%");
        expect(documentUpdate).toContain("job_type IN ('create_document', 'finalize_document')");
        expect(documentUpdate).not.toContain("COALESCE(job.payload->>'kind' = 'service_record_revision', false)");
    });

    it("uses the same-branch canonical document owner for null-client eform jobs", async () => {
        // The two in-flight probes are row-returning selects; the supersession updates have no
        // rows to read, so they go through `$executeRaw` (the affected count drives the hint).
        const tx = {
            $queryRaw: jest.fn()
                .mockResolvedValueOnce([])
                .mockResolvedValueOnce([]),
            $executeRaw: jest.fn().mockResolvedValue(1),
        };
        const repository = new ServiceRecordEditRepository({} as never);

        await expect((repository as unknown as {
            invalidateSupersededJobs: (client: unknown, branch: string, serviceCase: string, clientId: number) => Promise<void>;
        }).invalidateSupersededJobs(tx, branchId, caseId, 101)).resolves.toBeUndefined();

        const inFlight = sqlTextWithValues(tx.$queryRaw.mock.calls[0]?.[0]);
        const documentUpdate = sqlTextWithValues(tx.$executeRaw.mock.calls[0]?.[0]);
        for (const statement of [inFlight, documentUpdate]) {
            expect(statement).toContain('job.client_id IS NULL');
            expect(statement).toContain('"eformsign_doc" AS owner_doc');
            expect(statement).toContain('owner_doc.branch_id');
            expect(statement).toContain('owner_doc.client_id');
            expect(statement).toContain('owner_client.e_doc_id');
            expect(statement).toContain('owner_client.branch_id');
        }
    });
});

describe("ServiceRecordEditRepository.loadConfirmSnapshot", () => {
    it("reads the draft, the branch-owned source and the revision facts, scoped to the branch, and writes nothing", async () => {
        const activeDraft = draftRow();
        const source = futureSource();
        const writes = { create: jest.fn(), update: jest.fn(), updateMany: jest.fn(), delete: jest.fn(), upsert: jest.fn() };
        const draftTable = { findFirst: jest.fn().mockResolvedValue(activeDraft), ...writes };
        const tx = { service_record_edit_draft: draftTable, $queryRaw: jest.fn(), $executeRaw: jest.fn(), $executeRawUnsafe: jest.fn() };
        const prisma = { $transaction: jest.fn(async (run: (client: unknown) => unknown) => run(tx)) };
        const repository = new ServiceRecordEditRepository(prisma as never);
        const internals = repository as unknown as { loadSourceWithClient: jest.Mock };
        jest.spyOn(internals, "loadSourceWithClient").mockResolvedValue(source);

        const snapshot = await repository.loadConfirmSnapshot(branchId, draftId, []);

        expect(snapshot).toMatchObject({ draft: { id: draftId }, source: { caseId: source.caseId }, revisionFactsSource: { document: null } });
        expect(draftTable.findFirst).toHaveBeenCalledWith({ where: { id: draftId, branchId } });
        expect(internals.loadSourceWithClient).toHaveBeenCalledWith(tx, branchId, { caseId, writable: true });
        for (const write of Object.values(writes)) expect(write).not.toHaveBeenCalled();
        expect(tx.$executeRaw).not.toHaveBeenCalled();
        expect(tx.$executeRawUnsafe).not.toHaveBeenCalled();
        // No lock either: the confirm's FOR UPDATE queries ($queryRaw) are not issued.
        expect(tx.$queryRaw).not.toHaveBeenCalled();
    });

    it("finds nothing for a draft of another branch or without a source", async () => {
        const draftTable = { findFirst: jest.fn().mockResolvedValue(null) };
        const prisma = { $transaction: jest.fn(async (run: (client: unknown) => unknown) => run({ service_record_edit_draft: draftTable })) };
        const repository = new ServiceRecordEditRepository(prisma as never);
        await expect(repository.loadConfirmSnapshot("99999999-9999-4999-8999-999999999999", draftId, [])).resolves.toBeNull();
        expect(draftTable.findFirst).toHaveBeenCalledWith({ where: { id: draftId, branchId: "99999999-9999-4999-8999-999999999999" } });

        const found = { findFirst: jest.fn().mockResolvedValue(draftRow()) };
        const second = new ServiceRecordEditRepository({ $transaction: jest.fn(async (run: (client: unknown) => unknown) => run({ service_record_edit_draft: found })) } as never);
        jest.spyOn(second as unknown as { loadSourceWithClient: jest.Mock }, "loadSourceWithClient").mockResolvedValue(null);
        await expect(second.loadConfirmSnapshot(branchId, draftId, [])).resolves.toBeNull();
    });
});

describe("ServiceRecordEditRepository household confirmation locks", () => {
    const siblingId = "77777777-7777-4777-8777-777777777777";
    const otherCaseId = "88888888-8888-4888-8888-888888888888";
    const caseRows = [{ id: caseId }, { id: siblingId }];
    const employeeRows = [{ employeeId: 12 }, { employeeId: 9 }, { employeeId: null }, { employeeId: 12 }];

    function setup(sharedHousehold = true, editedParticipates = true) {
        const source = { ...futureSource(), ...(sharedHousehold ? { sharedHousehold: true } : {}) };
        source.assignments = source.assignments.map((assignment) => ({ ...assignment, secondaryEmployeeId: 7 }));
        const household: ServiceRecordEditHouseholdSnapshot = {
            editedParticipates,
            participants: editedParticipates ? [{ source: { ...source, caseId: siblingId } }] : [],
            nonParticipants: [],
        };
        const draftWrites = jest.fn().mockResolvedValue({ count: 1 });
        const caseWrites = jest.fn().mockResolvedValue({ version: source.caseVersion + 1 });
        const clientWrites = jest.fn().mockResolvedValue({ count: 1 });
        const revisionWrites = jest.fn().mockResolvedValue(revisionRow());
        const tokenWrites = jest.fn().mockResolvedValue({ count: 1 });
        const executeRaw = jest.fn().mockResolvedValue(1);
        const tx = {
            system_setting,
            ...automationDelegates(),
            $queryRaw: jest.fn<Promise<unknown[]>, [unknown]>(async (sql) => (
                sqlText(sql).includes("WHERE id = ::uuid") ? [{ id: caseId }] : []
            )),
            $executeRaw: executeRaw,
            service_record_case: {
                findMany: jest.fn().mockResolvedValue(caseRows), update: caseWrites,
                updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            service_record_assignment: {
                findMany: jest.fn().mockResolvedValue(employeeRows), updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            },
            service_record_edit_draft: {
                findFirst: jest.fn().mockResolvedValue(draftRow()),
                updateMany: draftWrites,
            },
            service_record_revision: { findFirst: jest.fn().mockResolvedValue(null), create: revisionWrites },
            service_record_token: { updateMany: tokenWrites },
            service_record_day: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), create: jest.fn() },
            employee_schedule: { findFirst: jest.fn().mockResolvedValue(null), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
            client: {
                findFirst: jest.fn().mockResolvedValue({ serviceStatus: "active", bookingConfirmedAt: new Date("2026-08-28") }),
                updateMany: clientWrites,
            },
        };
        const repository = new ServiceRecordEditRepository(transactionalPrisma(tx) as never);
        const internals = repository as unknown as {
            confirmDraftWithClient: (
                transaction: typeof tx,
                input: Omit<Parameters<ServiceRecordEditRepository["confirmDraft"]>[0], "previewId">,
                lockedSource: ServiceRecordEditSource,
            ) => ReturnType<ServiceRecordEditRepository["confirmDraft"]>;
            loadSourceWithClient: jest.Mock;
            loadHouseholdSnapshot: jest.Mock;
        };
        const loadSource = jest.spyOn(internals, "loadSourceWithClient").mockResolvedValue(source);
        const loadHousehold = jest.spyOn(internals, "loadHouseholdSnapshot")
            .mockImplementation(async (_tx: unknown, _branchId: string, from: ServiceRecordEditSource) => (
                from.sharedHousehold === true ? household : undefined
            ));
        const plan: ServiceRecordEditConfirmPlan = {
            status: "no_changes",
            sourceFingerprint: "a".repeat(64),
            caseId,
            clientId: source.client.id,
            formVersion: source.formVersion,
            requiredSessionCount: source.requiredSessionCount,
            startDate: source.startDate,
            endDate: source.endDate,
            header: source.header,
            plannedSessions: source.plannedSessions,
            sessions: [],
            newSessions: [],
            assignments: [],
            revision: null,
            dispatchContext: null,
            documentStatus: "not_required",
            documentJob: null,
        };
        const prepare = jest.fn<ServiceRecordEditConfirmPlan, [ServiceRecordEditConfirmSnapshot]>();
        const input = {
            branchId, draftId, expectedDraftVersion: 1,
            previewId: `srp_${"a".repeat(64)}`,
            idempotencyKey: "66666666-6666-4666-8666-666666666666",
            requestFingerprint: "b".repeat(64),
            actorUserId: actorId,
            prepare,
        };
        const period = { startDate: "2026-09-01", endDate: "2026-09-02" };
        const householdPlan: NonNullable<ServiceRecordEditConfirmPlan["household"]> = {
            ...period,
            clientDatesChanged: false,
            schedules: [{ ...period, scheduleId: 55, datesChanged: false }],
            participants: [siblingId, caseId].map((id) => ({
                ...period, caseId: id, fingerprint: "a".repeat(64), assignments: [],
            })),
        };
        const confirm = (overrides: Partial<ServiceRecordEditConfirmPlan> = {}, ownerJson = false) => {
            prepare.mockReturnValue({ ...plan, ...overrides });
            return ownerJson
                ? internals.confirmDraftWithClient(tx, input, source)
                : repository.confirmDraft(input);
        };
        const expectNoWrites = () => {
            for (const write of [draftWrites, caseWrites, clientWrites, revisionWrites, tokenWrites, executeRaw]) {
                expect(write).not.toHaveBeenCalled();
            }
        };
        return { tx, source, household, householdPlan, prepare, loadSource, loadHousehold, confirm, expectNoWrites, input };
    }

    function orderedConfirmWrites(tx: ReturnType<typeof setup>["tx"]) {
        const delegates: Array<[string, jest.Mock]> = [
            ["client.updateMany", tx.client.updateMany],
            ["service_record_revision.create", tx.service_record_revision.create],
            ["service_record_case.update", tx.service_record_case.update],
            ["service_record_case.updateMany", tx.service_record_case.updateMany],
            ["service_record_day.updateMany", tx.service_record_day.updateMany],
            ["service_record_day.create", tx.service_record_day.create],
            ["service_record_assignment.updateMany", tx.service_record_assignment.updateMany],
            ["employee_schedule.updateMany", tx.employee_schedule.updateMany],
            ["service_record_token.updateMany", tx.service_record_token.updateMany],
            ["message_trigger_job.upsert", tx.message_trigger_job.upsert],
            ["message_trigger_job.updateMany", tx.message_trigger_job.updateMany],
            ["service_record_edit_draft.updateMany", tx.service_record_edit_draft.updateMany],
        ];
        const rawWrites = [tx.$queryRaw, tx.$executeRaw].flatMap((delegate) => delegate.mock.calls.flatMap(([sql], i) => {
            const statement = sqlText(sql).trim();
            const operation = statement.match(/^(?:UPDATE|INSERT INTO|DELETE FROM)\s+"?[a-z_]+"?/)?.[0];
            if (!operation) return [];
            const values = (sql as Prisma.Sql).values;
            const name = operation === 'INSERT INTO "service_record_revision_document_state"'
                ? `${operation} (${values[4]})`
                : operation === 'INSERT INTO "eformsign_document_job"'
                    ? `${operation} (${values[2]})`
                    : operation;
            return [{ order: delegate.mock.invocationCallOrder[i]!, name }];
        }));
        return [...rawWrites, ...delegates.flatMap(([name, delegate]) => delegate.mock.invocationCallOrder
            .map((order) => ({ order, name })))].sort((a, b) => a.order - b.order).map(({ name }) => name);
    }

    it("locks every record of the household and the union of employees", async () => {
        const { tx, confirm, source } = setup(true, false);
        await confirm();

        const locks = tx.$queryRaw.mock.calls.map(([sql]) => sqlTextWithValues(sql));
        expect(locks.map((sql) => sql.match(/\bFROM "?([a-z_]+)"?/)?.[1])).toEqual([
            "client", "employee", "service_record_case", "employee_schedule",
            "service_record_assignment", "service_record_assignment",
            "service_record_day", "service_record_day",
            "eformsign_doc", "eformsign_doc", "eformsign_doc",
            "service_record_edit_draft", "service_record_revision", "service_record_revision",
            "service_record_revision_document_state", "service_record_revision_document_state", "eformsign_document_job",
        ]);
        expect(locks[1]).toMatch(/AND id IN \(7,\s*9,\s*12\)/);
        expect(locks[2]).toMatch(new RegExp(`AND id IN \\(${caseId}::uuid,\\s*${siblingId}::uuid\\)`));
        expect(locks[3]).toContain("AND id IN (55)");
        for (const index of [4, 6, 8, 12]) {
            expect(locks[index]).toContain(`service_record_case_id = ${caseId}::uuid`);
            expect(locks[index + 1]).toContain(`service_record_case_id = ${siblingId}::uuid`);
            expect(locks[index]).toMatch(/ORDER BY id ASC\s+FOR UPDATE\s*$/);
            expect(locks[index + 1]).toMatch(/ORDER BY id ASC\s+FOR UPDATE\s*$/);
        }
        expect(locks[10]).toContain(`owner_doc.client_id = ${source.client.id}`);
        expect(locks[14]).toContain(`owner_case.id = ${caseId}::uuid`);
        expect(locks[14]).not.toContain(siblingId);
        expect(locks[15]).toContain(`owner_case.id = ${siblingId}::uuid`);
        expect(tx.service_record_case.findMany.mock.calls).toEqual(Array.from({ length: 2 }, () => [{
            where: { branchId, clientId: source.client.id },
            select: { id: true },
            orderBy: { id: "asc" },
        }]));
        expect(tx.service_record_assignment.findMany.mock.calls).toEqual(Array.from({ length: 2 }, () => [{
            where: { branchId, serviceRecordCaseId: { in: [caseId, siblingId] } },
            select: { employeeId: true },
        }]));
        expect(tx.service_record_assignment.findMany.mock.invocationCallOrder[0])
            .toBeLessThan(Math.min(...tx.$queryRaw.mock.invocationCallOrder));
    });

    it("prepare receives the household read after the locks", async () => {
        const { tx, source, household, loadHousehold, prepare, confirm } = setup();
        await confirm();

        const lastLock = Math.max(...tx.$queryRaw.mock.invocationCallOrder);
        expect(loadHousehold).toHaveBeenCalledTimes(1);
        expect(loadHousehold).toHaveBeenCalledWith(tx, branchId, source);
        expect(loadHousehold.mock.invocationCallOrder[0]).toBeGreaterThan(lastLock);
        expect(tx.service_record_assignment.findMany.mock.invocationCallOrder[1]).toBeGreaterThan(lastLock);
        expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ household }));
        expect(prepare.mock.calls[0]?.[0].household).toBe(household);
    });

    it.each(["records", "employees"])("conflicts when the household's %s changed while waiting", async (changed) => {
        const { tx, confirm, expectNoWrites, prepare } = setup();
        if (changed === "records") {
            tx.service_record_case.findMany.mockResolvedValueOnce(caseRows)
                .mockResolvedValueOnce([{ id: caseId }, { id: otherCaseId }]);
        } else {
            tx.service_record_assignment.findMany.mockResolvedValueOnce(employeeRows)
                .mockResolvedValueOnce([{ employeeId: 9 }, { employeeId: 13 }]);
        }

        await expect(confirm()).rejects.toThrow("Service-record ownership changed while confirmation was waiting");
        expect(prepare).not.toHaveBeenCalled();
        expectNoWrites();
    });

    it("conflicts when the record became shared while waiting", async () => {
        const { source, loadSource, loadHousehold, prepare, confirm, expectNoWrites } = setup(false);
        loadSource.mockResolvedValueOnce(source).mockResolvedValueOnce({ ...source, sharedHousehold: true });

        await expect(confirm()).rejects.toThrow("Service-record ownership changed while confirmation was waiting");
        expect(loadHousehold).not.toHaveBeenCalled();
        expect(prepare).not.toHaveBeenCalled();
        expectNoWrites();
    });

    it("conflicts when the record became unshared while waiting", async () => {
        const { source, loadSource, loadHousehold, prepare, confirm, expectNoWrites } = setup();
        const unsharedSource = { ...source };
        delete unsharedSource.sharedHousehold;
        loadSource.mockResolvedValueOnce(source).mockResolvedValueOnce(unsharedSource);

        await expect(confirm()).rejects.toThrow("Service-record ownership changed while confirmation was waiting");
        expect(loadHousehold).not.toHaveBeenCalled();
        expect(prepare).not.toHaveBeenCalled();
        expectNoWrites();
    });

    it("owner-JSON confirm loads no household and rejects a plan carrying household", async () => {
        const { tx, source, householdPlan, loadHousehold, prepare, confirm, expectNoWrites } = setup();
        await expect(confirm({
            status: "confirmed",
            household: householdPlan,
            revision: {
                branchId, serviceRecordCaseId: caseId, actorUserId: actorId,
                payload: {}, plannedSessions: [], provenance: {}, formVersionAtConfirm: source.formVersion,
            },
        }, true)).rejects.toThrow("Owner JSON confirmation requires a content-only revision");

        expect(prepare).toHaveBeenCalledTimes(1);
        expect(prepare.mock.calls[0]?.[0]).not.toHaveProperty("household");
        expect(loadHousehold).not.toHaveBeenCalled();
        expect(tx.service_record_case.findMany).not.toHaveBeenCalled();
        expect(tx.service_record_assignment.findMany).not.toHaveBeenCalled();
        expectNoWrites();
    });

    it.each([
        "another participant", "duplicate participant", "excluded edited record", "no_changes status", "unlocked schedule",
    ])("refuses a household plan that does not match the locked snapshot (%s)", async (mismatch) => {
        const { householdPlan, confirm, expectNoWrites } = setup(true, mismatch !== "excluded edited record");
        if (mismatch === "another participant" || mismatch === "duplicate participant") {
            const [sibling, edited] = householdPlan.participants;
            if (!sibling || !edited) throw new Error("Two participants are required for this fixture");
            householdPlan.participants = [{ ...sibling, caseId: mismatch === "another participant" ? otherCaseId : caseId }, edited];
        }
        if (mismatch === "unlocked schedule") {
            householdPlan.schedules = householdPlan.schedules.map((schedule) => ({ ...schedule, scheduleId: 999 }));
        }

        await expect(confirm({
            status: mismatch === "no_changes status" ? "no_changes" : "confirmed",
            household: householdPlan,
        })).rejects.toThrow("Confirmation plan does not match the locked source");
        expectNoWrites();
    });

    it("a single-record confirm issues no household query", async () => {
        const { tx, prepare, confirm } = setup(false);
        await expect(confirm()).resolves.toMatchObject({ status: "no_changes" });

        expect(tx.service_record_case.findMany).not.toHaveBeenCalled();
        expect(tx.service_record_assignment.findMany).not.toHaveBeenCalled();
        expect(prepare.mock.calls[0]?.[0]).not.toHaveProperty("household");
    });

    const storedDate = (date: string) => new Date(`${date}T00:00:00.000Z`);
    const periods = (startDate: string, endDate: string) => ({ startDate, endDate });
    const dbPeriod = (startDate: string, endDate: string) => ({ startDate: storedDate(startDate), endDate: storedDate(endDate) });
    const revision = {
        branchId, serviceRecordCaseId: caseId, actorUserId: actorId,
        payload: {}, plannedSessions: [], provenance: {}, formVersionAtConfirm: 3,
    };

    function householdWritesFixture() {
        const fixture = setup();
        const { source, household, householdPlan, confirm } = fixture;
        const editedRow = source.assignments[0]!;
        const secondSchedule = {
            ...editedRow, id: null, serviceRecordCaseId: null, scheduleId: 56,
            ...periods("2026-09-04", "2026-09-04"), scheduleStartDate: "2026-09-04", scheduleEndDate: "2026-09-04",
        };
        source.assignments.push(secondSchedule, {
            ...secondSchedule, scheduleId: 57,
            ...periods("2026-09-06", "2026-09-07"), scheduleStartDate: "2026-09-06", scheduleEndDate: "2026-09-07",
        });
        const sibling = household.participants[0]!.source;
        sibling.caseVersion = 12;
        sibling.header = { ...sibling.header, babyName: "둘째" };
        sibling.assignments = [
            { ...editedRow, id: "sibling-assignment-55", serviceRecordCaseId: siblingId },
            { ...secondSchedule, id: "sibling-assignment-56", serviceRecordCaseId: siblingId },
        ];
        const [siblingPlan, editedPlan] = householdPlan.participants;
        const period = periods("2026-09-01", "2026-09-07");
        const schedule55 = { scheduleId: 55, ...periods("2026-09-01", "2026-09-03"), datesChanged: true };
        const schedule56 = { scheduleId: 56, ...periods("2026-09-04", "2026-09-05"), datesChanged: true };
        Object.assign(householdPlan, period, {
            clientDatesChanged: true,
            schedules: [schedule56, { scheduleId: 57, ...periods("2026-09-06", "2026-09-07"), datesChanged: false }, schedule55],
        });
        Object.assign(siblingPlan!, period, {
            finalizationDueAt: "2026-09-08T15:00:00.000Z",
            assignments: [
                { ...schedule55, assignmentId: sibling.assignments[0]!.id! },
                { ...schedule56, assignmentId: sibling.assignments[1]!.id! },
            ],
        });
        Object.assign(editedPlan!, period, { assignments: [{ ...schedule55, assignmentId: editedRow.id! }] });
        const confirmHousehold = (overrides: Partial<ServiceRecordEditConfirmPlan> = {}) => confirm({
            ...period, status: "confirmed", household: householdPlan,
            assignments: editedPlan!.assignments, ...overrides,
        });
        return { ...fixture, sibling, siblingPlan: siblingPlan!, editedPlan: editedPlan!, confirmHousehold };
    }

    function twinSessionWritesFixture(siblingCompleteness: "partial" | "complete" = "partial") {
        const fixture = householdWritesFixture();
        const { tx, source, sibling, siblingPlan, confirmHousehold } = fixture;
        sibling.sessions = sibling.sessions.map((day) => ({ ...day, id: "sibling-day-1", sourceRowId: "sibling-day-1" }));
        const editedRevision = revisionRow();
        const siblingRevision = revisionRow({
            id: "99999999-9999-4999-8999-999999999999", serviceRecordCaseId: siblingId, revisionNumber: 4,
        });
        tx.service_record_revision.create.mockResolvedValueOnce(editedRevision).mockResolvedValueOnce(siblingRevision);
        tx.service_record_case.update.mockResolvedValueOnce({ version: 8 }).mockResolvedValueOnce({ version: 13 });

        function casePlan(stored: ServiceRecordEditSource, completeness: "partial" | "complete") {
            const activeKey = `service-record-revision:${stored.caseId}`;
            const plannedSessions = [
                { sessionIndex: 1, serviceDate: "2026-09-02" },
                { sessionIndex: 2, serviceDate: "2026-09-03" },
            ];
            const documentStatus = completeness === "partial" ? "waiting_for_completion" : "capability_unverified";
            return {
                caseId: stored.caseId,
                formVersion: stored.formVersion,
                requiredSessionCount: stored.requiredSessionCount,
                plannedSessions,
                sessions: stored.sessions.map((day) => ({ ...day, serviceDate: "2026-09-02" })),
                newSessions: [],
                revision: { ...revision, serviceRecordCaseId: stored.caseId, plannedSessions },
                dispatchContext: {
                    branchId, clientId: stored.client.id, serviceRecordCaseId: stored.caseId,
                    revisionId: null, revisionNumber: null, businessFingerprint: "a".repeat(64),
                    plannedSessionCount: stored.requiredSessionCount, plannedSessionDates: plannedSessions,
                    documentSyncStatus: documentStatus, lifecycleStatus: stored.caseLifecycle.status, formVersion: stored.formVersion,
                },
                documentStatus,
                documentJob: {
                    requestKey: `${activeKey}:${draftId}`, activeKey,
                    payload: { kind: "service_record_revision", completeness, periodChanged: false },
                    payloadFingerprint: "c".repeat(64),
                },
                contractOperation: { operation: "contract_period", immutableInput: {}, status: "not_required", step: "not_required" },
                receiptOperation: { operation: "receipt_refresh", immutableInput: {}, status: "not_required", step: "not_required" },
            } satisfies ServiceRecordEditConfirmCasePlan;
        }

        const edited = casePlan(source, "complete");
        const movedSibling = casePlan(sibling, siblingCompleteness);
        siblingPlan.casePlan = movedSibling;

        const defaultQuery = tx.$queryRaw.getMockImplementation();
        if (!defaultQuery) throw new Error("Missing default query mock for confirmation locks");
        const snapshotStates = new Map<unknown, Record<string, unknown>>();
        tx.$queryRaw.mockImplementation(async (sql) => {
            const statement = sqlText(sql).trim();
            const { values } = sql as Prisma.Sql;
            if (statement.startsWith('INSERT INTO "service_record_revision_document_state"')) {
                const [ownerBranch, clientId, ownerCase, revisionId, operation, generation, immutableInput,
                    inputFingerprint] = values;
                const isSnapshot = operation === "record_snapshot";
                const [step, status] = values.slice(-5);
                const state = {
                    id: ownerCase === siblingId ? "88888888-8888-4888-8888-888888888888" : "66666666-6666-4666-8666-666666666666",
                    branchId: ownerBranch, clientId, serviceRecordCaseId: ownerCase, revisionId, operation, generation,
                    immutableInput: JSON.parse(String(immutableInput)), inputFingerprint, documentVersion: null,
                    sourceDocumentId: null, targetDocumentId: null, templateId: null, templateVersion: null,
                    workflowScope: isSnapshot ? JSON.parse(String(values[13])) : null,
                    mirrorGeneration: null, outputProof: null, step, status,
                    attempts: 0, nextAttemptAt: null, lastErrorCode: null, version: 0,
                    createdAt: editedRevision.confirmedAt, updatedAt: editedRevision.confirmedAt,
                };
                if (isSnapshot) snapshotStates.set(ownerCase, state);
                return [state];
            }
            if (statement.includes('AS "currentRevisionId"') && statement.includes('FROM "service_record_case"')) {
                const current = values[2] === siblingId ? siblingRevision : editedRevision;
                return [{ currentRevisionId: current.id, formVersion: source.formVersion, currentUsableDocumentVersion: null }];
            }
            const snapshotState = snapshotStates.get(values[2]);
            if (statement.includes('FROM "service_record_revision_document_state" AS state') && snapshotState) {
                return [snapshotState];
            }
            if (statement.startsWith("SELECT GREATEST(")) return [{ maxVersion: 3 }];
            if (statement.startsWith('UPDATE "service_record_revision_document_state"')) {
                const updatedState = snapshotStates.get(values[4]);
                if (updatedState) return [{ ...updatedState, documentVersion: values[0], version: 1 }];
            }
            if (statement.startsWith('INSERT INTO "eformsign_document_job"')) return [{ id: "queued-job" }];
            return defaultQuery(sql);
        });
        return {
            ...fixture, edited, movedSibling, editedRevision, siblingRevision,
            confirmTwin: () => confirmHousehold(edited),
        };
    }

    it("a twin confirm with a moved sibling issues exactly this ordered list", async () => {
        const { tx, edited, confirmTwin } = twinSessionWritesFixture();

        await expect(confirmTwin()).resolves.toMatchObject({ status: "confirmed" });

        expect(orderedConfirmWrites(tx)).toEqual([
            "service_record_revision.create", "service_record_case.update",
            "employee_schedule.updateMany", "employee_schedule.updateMany", "client.updateMany",
            "service_record_revision.create", "service_record_case.update",
            "service_record_day.updateMany", "service_record_day.updateMany",
            "service_record_assignment.updateMany", "service_record_assignment.updateMany", "service_record_assignment.updateMany",
            "service_record_token.updateMany", "service_record_token.updateMany", 'UPDATE "eformsign_document_job"',
            'INSERT INTO "service_record_revision_document_state" (record_snapshot)',
            'UPDATE "service_record_revision_document_state"',
            `INSERT INTO "eformsign_document_job" (${edited.documentJob.requestKey})`,
            'INSERT INTO "service_record_revision_document_state" (contract_period)',
            'INSERT INTO "service_record_revision_document_state" (receipt_refresh)',
            'INSERT INTO "service_record_revision_document_state" (record_snapshot)',
            'INSERT INTO "service_record_revision_document_state" (contract_period)',
            'INSERT INTO "service_record_revision_document_state" (receipt_refresh)',
            "message_trigger_job.upsert", "message_trigger_job.upsert", "message_trigger_job.upsert",
            "service_record_edit_draft.updateMany",
        ]);
        const stateWrites = tx.$queryRaw.mock.calls.flatMap(([sql]) => {
            if (!sqlText(sql).trimStart().startsWith('INSERT INTO "service_record_revision_document_state"')) return [];
            const { values } = sql as Prisma.Sql;
            return [[values[2], values[4]]];
        });
        expect(stateWrites).toEqual([caseId, siblingId].flatMap((owner) =>
            ["record_snapshot", "contract_period", "receipt_refresh"].map((operation) => [owner, operation])));
    });

    it("a complete sibling job is enqueued", async () => {
        const { tx, edited, movedSibling, confirmTwin } = twinSessionWritesFixture("complete");
        await confirmTwin();

        const ordered = orderedConfirmWrites(tx);
        const supersession = ordered.indexOf('UPDATE "eformsign_document_job"');
        expect(ordered.slice(supersession + 1).filter((name) => name.startsWith('INSERT INTO "eformsign_document_job"'))).toEqual([
            `INSERT INTO "eformsign_document_job" (${edited.documentJob.requestKey})`,
            `INSERT INTO "eformsign_document_job" (${movedSibling.documentJob.requestKey})`,
        ]);
        const supersessionOrder = tx.$executeRaw.mock.invocationCallOrder[0]!;
        const queries = tx.$queryRaw.mock.calls.map(([sql], index) => ({
            text: sqlTextWithValues(sql), order: tx.$queryRaw.mock.invocationCallOrder[index]!,
        }));
        const siblingChunkLocks = queries.filter(({ text, order }) => order > supersessionOrder
            && /FROM service_record_snapshot_chunk[\s\S]*ORDER BY id ASC/.test(text)
            && text.includes(`service_record_case_id = ${siblingId}::uuid`));
        expect(siblingChunkLocks).toHaveLength(1);
        const siblingJob = queries.find(({ text }) => text.trimStart().startsWith('INSERT INTO "eformsign_document_job"')
            && text.includes(movedSibling.documentJob.requestKey));
        expect(siblingChunkLocks[0]!.order).toBeLessThan(siblingJob!.order);
    });

    it("writes a revision and day dates per sibling", async () => {
        const { tx, confirmTwin } = twinSessionWritesFixture();
        await confirmTwin();

        expect(tx.service_record_revision.create.mock.calls.map(([call]) => call.data.serviceRecordCaseId)).toEqual([caseId, siblingId]);
        expect(tx.service_record_day.updateMany.mock.calls).toEqual([
            [{ where: { id: "day-1", branchId, serviceRecordCaseId: caseId }, data: expect.objectContaining({ serviceDate: storedDate("2026-09-02") }) }],
            [{ where: { id: "sibling-day-1", branchId, serviceRecordCaseId: siblingId }, data: expect.objectContaining({ serviceDate: storedDate("2026-09-02") }) }],
        ]);
        expect(tx.service_record_day.create).not.toHaveBeenCalled();
    });

    it("the sibling's version comes from its case update and is bumped once", async () => {
        const { tx, siblingPlan, siblingRevision, movedSibling, confirmTwin } = twinSessionWritesFixture();
        tx.service_record_case.update.mockReset().mockResolvedValueOnce({ version: 8 }).mockResolvedValueOnce({ version: 19 });

        const result = await confirmTwin();

        expect(tx.service_record_case.update).toHaveBeenCalledTimes(2);
        expect(tx.service_record_case.update).toHaveBeenNthCalledWith(2, {
            where: { id: siblingId },
            data: {
                ...dbPeriod(siblingPlan.startDate, siblingPlan.endDate),
                finalizationDueAt: new Date(siblingPlan.finalizationDueAt!),
                plannedSessions: movedSibling.plannedSessions, requiredSessionCount: movedSibling.requiredSessionCount,
                currentRevisionId: siblingRevision.id, version: { increment: 1 },
            },
            select: { version: true },
        });
        expect(tx.service_record_case.updateMany).not.toHaveBeenCalled();
        expect(result.siblings).toEqual([{
            caseId: siblingId, caseVersion: 19, revisionId: siblingRevision.id,
            revisionNumber: siblingRevision.revisionNumber, documentStatus: "waiting_for_completion",
        }]);
    });

    it("supersedes once, before the first enqueue", async () => {
        const { tx, confirmTwin } = twinSessionWritesFixture("complete");
        await confirmTwin();

        const ordered = orderedConfirmWrites(tx);
        const supersession = 'UPDATE "eformsign_document_job"';
        expect(ordered.filter((write) => write === supersession)).toHaveLength(1);
        expect(ordered.indexOf(supersession)).toBeLessThan(ordered.findIndex((write) => write.startsWith('INSERT INTO "eformsign_document_job"')));
        expect(sqlText(tx.$executeRaw.mock.calls[0]?.[0])).toContain("NOT LIKE 'service-record-revision-operations:%'");
    });

    it("scope is all when any record needs it", async () => {
        const { tx, movedSibling, confirmTwin } = twinSessionWritesFixture();
        movedSibling.documentJob.payload.periodChanged = true;
        await confirmTwin();

        const supersession = sqlText(tx.$executeRaw.mock.calls[0]?.[0]);
        expect(supersession).toContain('UPDATE "eformsign_document_job"');
        expect(supersession).not.toContain("NOT LIKE 'service-record-revision-operations:%'");
        expect(supersession).toMatch(/AND COALESCE\(job\.request_key, ''\) NOT LIKE \S*\s*$/);
    });

    function mockUnresolvedSibling(tx: ReturnType<typeof setup>["tx"]) {
        const fallback = tx.$queryRaw.getMockImplementation();
        if (!fallback) throw new Error("Missing fallback query mock");
        tx.$queryRaw.mockImplementation(async (sql) => {
            if (sqlTextWithValues(sql).includes(`owner_case.id = ${siblingId}::uuid`)) {
                return [{ operation: "contract_period", status: "pending", step: "dispatch", lastErrorCode: null }];
            }
            return fallback(sql);
        });
    }

    it("an unresolved sibling operation refuses before any write", async () => {
        const { tx, prepare, confirmHousehold, edited } = twinSessionWritesFixture();
        mockUnresolvedSibling(tx);

        const outcome = confirmHousehold({ ...edited, clientServiceDays: { saturday: true, sunday: false, holiday: false } });

        await expect(outcome).rejects.toBeInstanceOf(ServiceRecordRevisionOperationUnresolvedError);
        await expect(outcome).rejects.toMatchObject({
            operation: "contract_period", status: "pending", lastErrorCode: null,
            message: "A revision document operation is unresolved (contract_period:pending:contract_period:dispatch)",
        });
        expect(prepare).toHaveBeenCalledTimes(1);
        expect(orderedConfirmWrites(tx)).toEqual([]);
    });

    it("a sibling without a case plan keeps its period-only write", async () => {
        const { tx, sibling, confirmHousehold } = householdWritesFixture();
        mockUnresolvedSibling(tx);

        const result = await confirmHousehold({ revision });

        expect(tx.service_record_case.updateMany).toHaveBeenCalledTimes(1);
        expect(tx.service_record_revision.create).toHaveBeenCalledTimes(1);
        expect(tx.service_record_day.updateMany).not.toHaveBeenCalled();
        expect(result.siblings).toEqual([{
            caseId: siblingId, caseVersion: sibling.caseVersion + 1,
            revisionId: null, revisionNumber: null, documentStatus: "not_required",
        }]);
    });

    function mockSiblingInitial(tx: ReturnType<typeof setup>["tx"], clientId: number, jobInProgress = false) {
        const revisionId = "10101010-1010-4010-8010-101010101010";
        const state = {
            id: "12121212-1212-4212-8212-121212121212", branchId, clientId, revisionId,
            generation: "13131313-1313-4313-8313-131313131313",
            documentVersion: 1, status: "failed", lastErrorCode: "SERVICE_RECORD_INITIAL_NO_PROVIDER_DOCUMENT",
        };
        const fallback = tx.$queryRaw.getMockImplementation();
        if (!fallback) throw new Error("Missing fallback query mock");
        tx.$queryRaw.mockImplementation(async (sql) => {
            const query = sqlTextWithValues(sql);
            if (query.includes(`owner_case.id = ${siblingId}::uuid`) && query.includes("FOR UPDATE OF state")) {
                return [{
                    ...state, operation: "record_snapshot", step: "failed",
                    workflowScope: { generationKind: "INITIAL_FINALIZATION", requestKey: `service-record-initial-finalization:${revisionId}` },
                }];
            }
            if (query.includes(`WHERE id = ${siblingId}::uuid AND current_revision_id = ${revisionId}::uuid`)) {
                return [{ id: siblingId, branchId, clientId }];
            }
            if (query.includes(`state.revision_id = ${revisionId}::uuid`) && query.includes("ORDER BY state.created_at DESC")) {
                return [state];
            }
            if (query.includes(`job.payload->'context'->>'serviceRecordCaseId' = ${siblingId}::text`)
                && query.includes('SELECT status, lease_token')) {
                return [{ status: jobInProgress ? "processing" : "failed", leaseToken: null }];
            }
            return fallback(sql);
        });
    }

    it.each([true, false])("locks sibling INITIAL readiness before client jobs (sibling moves: %s)", async (moves) => {
        const { tx, source, sibling, siblingPlan, prepare, confirmTwin } = twinSessionWritesFixture();
        sibling.caseLifecycle = { ...sibling.caseLifecycle, status: "FINALIZATION_FAILED" };
        if (!moves) delete siblingPlan.casePlan;
        mockSiblingInitial(tx, source.client.id);

        await confirmTwin();

        const queries = tx.$queryRaw.mock.calls.map(([sql], index) => ({
            text: sqlTextWithValues(sql), order: tx.$queryRaw.mock.invocationCallOrder[index]!,
        }));
        const clientJobLock = queries.find(({ text }) => text.includes('SELECT job.id')
            && text.includes('FROM "eformsign_document_job" AS job')
            && text.includes("owner_client.e_doc_id"));
        expect(clientJobLock).toBeDefined();
        const siblingChunkLocks = queries.filter(({ text }) => text.includes('FROM "service_record_snapshot_chunk"')
            && text.includes(`service_record_case_id = ${siblingId}::uuid`) && /FOR UPDATE\s*$/.test(text));
        const siblingDocumentLocks = queries.filter(({ text }) => text.includes('JOIN service_record_snapshot_chunk AS chunk')
            && text.includes(`chunk.service_record_case_id = ${siblingId}::uuid`) && /FOR UPDATE OF doc\s*$/.test(text));
        expect(siblingChunkLocks).toHaveLength(moves ? 2 : 1);
        expect(siblingDocumentLocks).toHaveLength(moves ? 2 : 1);
        for (const locks of [siblingChunkLocks, siblingDocumentLocks]) {
            expect(locks[0]!.order).toBeLessThan(clientJobLock!.order);
            if (moves) expect(locks[1]!.text).toBe(locks[0]!.text);
        }
        const releases = tx.$executeRaw.mock.calls.flatMap(([sql], index) =>
            sqlTextWithValues(sql).includes("active_key = NULL, status = 'failed'")
                ? [tx.$executeRaw.mock.invocationCallOrder[index]!] : []);
        expect(releases).toHaveLength(moves ? 1 : 0);
        if (moves) {
            expect(releases[0]).toBeGreaterThan(prepare.mock.invocationCallOrder[0]!);
            expect(releases[0]).toBeLessThan(tx.service_record_revision.create.mock.invocationCallOrder[0]!);
            expect(tx.service_record_case.update).toHaveBeenLastCalledWith(expect.objectContaining({
                where: { id: siblingId }, data: expect.objectContaining({ nextAttemptAt: expect.any(Date) }),
            }));
        }
    });

    it("reports the unresolved INITIAL readiness reason for a moved sibling", async () => {
        const { tx, source, confirmTwin } = twinSessionWritesFixture();
        mockSiblingInitial(tx, source.client.id, true);

        await expect(confirmTwin()).rejects.toMatchObject({
            operation: "record_snapshot", status: "failed", lastErrorCode: "SERVICE_RECORD_INITIAL_JOB_IN_PROGRESS",
            message: "A revision document operation is unresolved (record_snapshot:failed:SERVICE_RECORD_INITIAL_JOB_IN_PROGRESS)",
        });
        expect(orderedConfirmWrites(tx)).toEqual([]);
    });

    const invalidCasePlans: Array<[string, (fixture: ReturnType<typeof twinSessionWritesFixture>) => void]> = [
        ["on edited record", ({ editedPlan, edited }) => { editedPlan.casePlan = edited; }],
        ["case ID", ({ siblingPlan, movedSibling }) => { siblingPlan.casePlan = { ...movedSibling, caseId }; }],
        ["session count", ({ movedSibling }) => { movedSibling.requiredSessionCount = 3; }],
        ["form version", ({ movedSibling }) => { movedSibling.formVersion++; }],
        ["missing day", ({ movedSibling }) => { movedSibling.sessions = []; }],
        ["unknown day", ({ movedSibling }) => { movedSibling.sessions[0]!.sourceRowId = "day-1"; }],
        ["duplicate day", ({ movedSibling, sibling }) => {
            sibling.sessions.push({ ...sibling.sessions[0]!, sourceRowId: "sibling-day-2" });
            movedSibling.sessions.push({ ...movedSibling.sessions[0]! });
        }],
        ["new day", ({ siblingPlan, movedSibling }) => {
            siblingPlan.casePlan = { ...movedSibling, newSessions: [{} as ServiceRecordEditConfirmPlan["newSessions"][number]] };
        }],
        ["missing revision", ({ siblingPlan, movedSibling }) => { siblingPlan.casePlan = { ...movedSibling, revision: null }; }],
        ["revision case", ({ movedSibling }) => { movedSibling.revision.serviceRecordCaseId = caseId; }],
        ["revision branch", ({ movedSibling }) => { movedSibling.revision.branchId = actorId; }],
        ["planned sessions not an array", ({ siblingPlan, movedSibling }) => {
            siblingPlan.casePlan = { ...movedSibling, plannedSessions: null };
        }],
        ["planned session count", ({ movedSibling }) => { movedSibling.plannedSessions.pop(); }],
        ["missing job", ({ siblingPlan, movedSibling }) => { siblingPlan.casePlan = { ...movedSibling, documentJob: null }; }],
        ["job active key", ({ movedSibling, edited }) => { movedSibling.documentJob.activeKey = edited.documentJob.activeKey; }],
        ["job request key", ({ movedSibling, edited }) => { movedSibling.documentJob.requestKey = edited.documentJob.requestKey; }],
        ["dispatch case", ({ movedSibling }) => { movedSibling.dispatchContext.serviceRecordCaseId = caseId; }],
        ["dispatch client", ({ movedSibling }) => { movedSibling.dispatchContext.clientId++; }],
        ["dispatch branch", ({ movedSibling }) => { movedSibling.dispatchContext.branchId = actorId; }],
        ["contract operation", ({ siblingPlan, movedSibling }) => {
            siblingPlan.casePlan = { ...movedSibling, contractOperation: { ...movedSibling.contractOperation, status: "pending" } };
        }],
        ["receipt operation", ({ siblingPlan, movedSibling }) => {
            siblingPlan.casePlan = { ...movedSibling, receiptOperation: { ...movedSibling.receiptOperation, status: "pending" } };
        }],
        ["period-only plan", ({ siblingPlan }) => { siblingPlan.materializedPlannedSessions = []; }],
    ];

    it.each(invalidCasePlans)("refuses a case plan that does not match the locked sibling (%s)", async (_name, change) => {
        const fixture = twinSessionWritesFixture();
        change(fixture);

        const outcome = fixture.confirmHousehold({
            ...fixture.edited, clientServiceDays: { saturday: true, sunday: false, holiday: false },
        });
        await expect(outcome).rejects.toBeInstanceOf(ServiceRecordEditConflictError);
        await expect(outcome).rejects.toThrow("Confirmation plan does not match the locked source");
        expect(orderedConfirmWrites(fixture.tx)).toEqual([]);
    });

    it("replay returns stored sibling results", async () => {
        const { tx, input, prepare, siblingRevision, confirmTwin } = twinSessionWritesFixture();
        const result = await confirmTwin();

        const stored = tx.service_record_edit_draft.updateMany.mock.calls[0]?.[0].data;
        expect(stored.confirmationResponse).toEqual(result);
        expect(result.siblings).toEqual([{
            caseId: siblingId, caseVersion: 13, revisionId: siblingRevision.id,
            revisionNumber: siblingRevision.revisionNumber, documentStatus: "waiting_for_completion",
        }]);
        tx.service_record_edit_draft.findFirst.mockResolvedValue(draftRow(stored));
        const repository = new ServiceRecordEditRepository(transactionalPrisma(tx) as never);

        await expect(repository.confirmDraft(input)).resolves.toEqual(result);
        expect(prepare).toHaveBeenCalledTimes(1);
        expect(tx.service_record_revision.create).toHaveBeenCalledTimes(2);
        expect(tx.service_record_edit_draft.updateMany).toHaveBeenCalledTimes(1);
    });

    it("writes each household schedule once and no schedule from the assignment loop", async () => {
        const { tx, source, confirmHousehold } = householdWritesFixture();
        await confirmHousehold();

        expect(tx.employee_schedule.updateMany.mock.calls).toEqual([
            [{ where: { id: 55, branchId, clientId: source.client.id }, data: dbPeriod("2026-09-01", "2026-09-03") }],
            [{ where: { id: 56, branchId, clientId: source.client.id }, data: dbPeriod("2026-09-04", "2026-09-05") }],
        ]);
    });

    it.each([["active", "completed"], ["replacement_requested", "replacement_requested"]])(
        "writes the client period with the recomputed status (%s → %s)", async (serviceStatus, expectedStatus) => {
            const { tx, source, confirmHousehold } = householdWritesFixture();
            tx.client.findFirst.mockResolvedValue({ serviceStatus, bookingConfirmedAt: storedDate("2026-08-28") });
            jest.useFakeTimers({ now: storedDate("2026-09-08") });
            try {
                await confirmHousehold();
            } finally {
                jest.useRealTimers();
            }

            const where = { id: source.client.id, branchId };
            expect(tx.client.findFirst.mock.calls).toEqual([[{ where, select: { serviceStatus: true, bookingConfirmedAt: true } }]]);
            expect(tx.client.updateMany.mock.calls).toEqual([[{
                where, data: { ...dbPeriod("2026-09-01", "2026-09-07"), serviceStatus: expectedStatus },
            }]]);
            expect(enqueueEndDateSync.mock.calls).toEqual([[tx, {
                branchId, clientId: source.client.id, previousEndDate: source.client.endDate,
            }]]);
        },
    );

    it("writes completed with the new client period when all records are submitted", async () => {
        const { tx, source, householdPlan, confirmHousehold } = householdWritesFixture();
        householdPlan.endDate = "2026-12-20";
        const completedAt = new Date("2026-09-06T03:00:00Z");
        tx.service_record_case.findMany.mockImplementation(async (query: Prisma.service_record_caseFindManyArgs) =>
            query.select?.completedAt
                ? caseRows.map(() => ({ clientId: source.client.id, completedAt, status: "IN_PROGRESS" }))
                : caseRows,
        );
        jest.useFakeTimers({ now: new Date("2026-12-09T03:00:00Z") });
        try {
            await confirmHousehold();
        } finally {
            jest.useRealTimers();
        }

        expect(tx.client.updateMany).toHaveBeenCalledWith({
            where: { id: source.client.id, branchId },
            data: { ...dbPeriod("2026-09-01", "2026-12-20"), serviceStatus: "completed" },
        });
    });

    it("writes the sibling's period, deadline and version under its snapshot version", async () => {
        const { tx, source, sibling, siblingPlan, confirmHousehold } = householdWritesFixture();
        await confirmHousehold();

        expect(tx.service_record_case.updateMany.mock.calls).toEqual([[{
            where: { id: siblingId, branchId, clientId: source.client.id, version: sibling.caseVersion },
            data: {
                ...dbPeriod("2026-09-01", "2026-09-07"), finalizationDueAt: new Date(siblingPlan.finalizationDueAt!),
                version: { increment: 1 },
            },
        }]]);
    });

    it("stores a sibling's materialized vector even when its period did not change", async () => {
        const { tx, sibling, siblingPlan, confirmHousehold } = householdWritesFixture();
        Object.assign(sibling, periods(siblingPlan.startDate, siblingPlan.endDate));
        delete siblingPlan.finalizationDueAt;
        siblingPlan.materializedPlannedSessions = [{ sessionIndex: 1, serviceDate: "2026-09-01" }];
        await confirmHousehold();

        expect(tx.service_record_case.updateMany.mock.calls[0]?.[0].data).toEqual({
            ...dbPeriod("2026-09-01", "2026-09-07"),
            plannedSessions: [{ sessionIndex: 1, serviceDate: "2026-09-01" }],
            version: { increment: 1 },
        });
    });

    it("writes assignment rows of both records", async () => {
        const { tx, editedPlan, siblingPlan, confirmHousehold } = householdWritesFixture();
        const [first, second] = siblingPlan.assignments;
        second!.datesChanged = false;
        await confirmHousehold();

        const assignmentWrite = (id: string, serviceRecordCaseId: string) => [{
            where: { id, branchId, serviceRecordCaseId }, data: dbPeriod("2026-09-01", "2026-09-03"),
        }];
        expect(tx.service_record_assignment.updateMany.mock.calls).toEqual([
            assignmentWrite(editedPlan.assignments[0]!.assignmentId, caseId),
            assignmentWrite(first!.assignmentId, siblingId),
        ]);
    });

    it.each([true, false])("moves the sibling's token expiry only when its end changes (%s)", async (endChanged) => {
        const { tx, sibling, siblingPlan, confirmHousehold } = householdWritesFixture();
        if (!endChanged) {
            sibling.startDate = "2026-08-31";
            sibling.endDate = siblingPlan.endDate;
            delete siblingPlan.finalizationDueAt;
        }
        await confirmHousehold({ tokenExpiryMode: "raise_only" });

        const expiresAt = getServiceRecordTokenExpiresAt(storedDate(siblingPlan.endDate));
        expect(tx.service_record_token.updateMany.mock.calls).toEqual((endChanged ? [caseId, siblingId] : [caseId])
            .map((serviceRecordCaseId) => [{
                where: { branchId, serviceRecordCaseId, active: true, revokedAt: null, expiresAt: { lt: expiresAt } },
                data: { expiresAt },
            }]));
    });

    it("aborts before confirming the draft when a sibling was written by someone else", async () => {
        const { tx, confirmHousehold } = householdWritesFixture();
        tx.service_record_case.updateMany.mockResolvedValue({ count: 0 });
        await expect(confirmHousehold()).rejects.toBeInstanceOf(ServiceRecordEditConflictError);
        expect(tx.service_record_case.updateMany).toHaveBeenCalledTimes(1);
        expect(tx.service_record_edit_draft.updateMany).not.toHaveBeenCalled();
        expect(tx.message_trigger_job.upsert).not.toHaveBeenCalled();
    });

    describe.each(["employee_schedule", "client", "service_record_assignment"] as const)(
        "household %s writes", (delegate) => {
            it.each([0, 2])("aborts confirmation when updateMany affects %i rows", async (count) => {
                const { tx, confirmHousehold } = householdWritesFixture();
                const write = tx[delegate].updateMany;
                write.mockResolvedValueOnce({ count });

                await expect(confirmHousehold()).rejects.toBeInstanceOf(ServiceRecordEditConflictError);

                expect(write).toHaveBeenCalledTimes(1);
                expect(tx.service_record_token.updateMany).not.toHaveBeenCalled();
                expect(tx.message_trigger_job.upsert).not.toHaveBeenCalled();
                expect(tx.service_record_edit_draft.updateMany).not.toHaveBeenCalled();
            });
        },
    );

    it.each(["unknown", "owned by the edited case"] as const)(
        "rejects a sibling assignment ID that is %s before any write", async (ownership) => {
            const { tx, editedPlan, siblingPlan, confirmHousehold, expectNoWrites } = householdWritesFixture();
            siblingPlan.assignments[0]!.assignmentId = ownership === "unknown"
                ? "99999999-9999-4999-8999-999999999999"
                : editedPlan.assignments[0]!.assignmentId;

            await expect(confirmHousehold({ revision })).rejects.toBeInstanceOf(ServiceRecordEditConflictError);

            expectNoWrites();
            expect(tx.employee_schedule.updateMany).not.toHaveBeenCalled();
            expect(tx.service_record_case.updateMany).not.toHaveBeenCalled();
            expect(tx.service_record_assignment.updateMany).not.toHaveBeenCalled();
            expect(tx.message_trigger_job.upsert).not.toHaveBeenCalled();
        },
    );

    it("runs the overlap check after all schedule writes and lets its conflict through", async () => {
        const { tx, source, confirmHousehold } = householdWritesFixture();
        tx.employee_schedule.findFirst.mockResolvedValue({ id: 56, clientId: source.client.id });

        const outcome = confirmHousehold();
        await expect(outcome).rejects.toBeInstanceOf(ConflictException);
        await expect(outcome).rejects.toMatchObject({ response: { code: "EMPLOYEE_SCHEDULE_OVERLAP" } });
        expect(tx.employee_schedule.updateMany).toHaveBeenCalledTimes(2);
        expect(tx.employee_schedule.findFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                branchId, clientId: source.client.id, id: { not: 55 },
                startDate: { lte: storedDate("2026-09-03") }, endDate: { gte: storedDate("2026-09-01") },
            }),
        }));
        expect(tx.employee_schedule.findFirst.mock.invocationCallOrder[0])
            .toBeGreaterThan(Math.max(...tx.employee_schedule.updateMany.mock.invocationCallOrder));
        expect(tx.service_record_edit_draft.updateMany).not.toHaveBeenCalled();
    });

    it("feeds reevaluation intents the household period and every written schedule", async () => {
        const { tx, source, confirmHousehold } = householdWritesFixture();
        await confirmHousehold();

        const calls = tx.message_trigger_job.upsert.mock.calls.map(([call]) => call.create);
        expect(calls.map((call) => call.employeeScheduleId)).toEqual([null, 55, 56]);
        expect(calls[0]).toMatchObject({ branchId, clientId: source.client.id, payload: { templateVariables: {
            intentKind: "client_dates", dateScope: JSON.stringify({ startDate: false, endDate: true, scheduleIds: [55, 56] }),
        } } });
        for (const schedule of calls.slice(1)) {
            expect(schedule).toMatchObject({ branchId, clientId: source.client.id, payload: { templateVariables: {
                refreshServiceRecordLink: "true",
            } } });
        }
    });

    it("stores the written siblings in the confirmation response and replays them", async () => {
        const { tx, sibling, input, prepare, confirmHousehold } = householdWritesFixture();
        const response = await confirmHousehold({ revision });
        expect(response.siblings).toEqual([{
            caseId: siblingId, caseVersion: sibling.caseVersion + 1,
            revisionId: null, revisionNumber: null, documentStatus: "not_required",
        }]);
        expect(tx.service_record_revision.create).toHaveBeenCalledTimes(1);
        const stored = tx.service_record_edit_draft.updateMany.mock.calls[0]?.[0].data;
        expect(stored.confirmationResponse).toEqual(response);
        tx.service_record_edit_draft.findFirst.mockResolvedValue(draftRow(stored));
        const repository = new ServiceRecordEditRepository(transactionalPrisma(tx) as never);

        await expect(repository.confirmDraft(input)).resolves.toEqual(response);
        expect(prepare).toHaveBeenCalledTimes(1);
        expect(tx.service_record_case.updateMany).toHaveBeenCalledTimes(1);
        expect(tx.service_record_edit_draft.updateMany).toHaveBeenCalledTimes(1);
    });

    it.each([false, true])("refuses assignment periods only when they newly overlap (stored overlap: %s)", async (alreadyOverlaps) => {
        const { tx, sibling, siblingPlan, confirmHousehold, expectNoWrites } = householdWritesFixture();
        siblingPlan.assignments[1]!.startDate = siblingPlan.assignments[0]!.endDate;
        if (alreadyOverlaps) sibling.assignments[1]!.startDate = sibling.assignments[0]!.endDate;

        const outcome = confirmHousehold({ revision });
        if (alreadyOverlaps) {
            await expect(outcome).resolves.toMatchObject({ status: "confirmed" });
            return;
        }
        await expect(outcome).rejects.toBeInstanceOf(ConflictException);
        await expect(outcome).rejects.toMatchObject({ response: {
            code: "REQUEST_CONFLICT",
            blockingReasons: [{
                code: "HOUSEHOLD_SIBLING_BLOCKED", message: "A record of this household cannot follow this change",
                record: { caseId: siblingId, babyName: sibling.header.babyName },
            }],
        } });
        expectNoWrites();
        expect(tx.employee_schedule.updateMany).not.toHaveBeenCalled();
        expect(tx.service_record_assignment.updateMany).not.toHaveBeenCalled();
        expect(tx.service_record_case.updateMany).not.toHaveBeenCalled();
    });

    it("omits the record on the edited record's own overlap", async () => {
        const { tx, source, editedPlan, confirmHousehold } = householdWritesFixture();
        const assignmentId = "edited-assignment-56";
        source.assignments[1] = { ...source.assignments[1]!, id: assignmentId, serviceRecordCaseId: caseId };
        editedPlan.assignments.push({
            scheduleId: 56, startDate: "2026-09-03", endDate: "2026-09-05", datesChanged: true, assignmentId,
        });

        const conflict: unknown = await confirmHousehold({ revision }).catch((error: unknown) => error);
        if (!(conflict instanceof ConflictException)) throw new Error("Expected assignment overlap conflict");
        const response = conflict.getResponse();
        if (typeof response !== "object" || !("blockingReasons" in response)) throw new Error("Missing blocking reasons");
        expect(response).toMatchObject({ code: "REQUEST_CONFLICT" });
        expect(response.blockingReasons).toEqual([{
            code: "HOUSEHOLD_SIBLING_BLOCKED", message: "A record of this household cannot follow this change",
        }]);
        expect(orderedConfirmWrites(tx)).toEqual([]);
    });

    it("does not read or write client status when clientDatesChanged is false", async () => {
        const { tx, source, householdPlan, confirmHousehold } = householdWritesFixture();
        householdPlan.clientDatesChanged = false;
        Object.assign(source.client, periods(householdPlan.startDate, householdPlan.endDate));
        await confirmHousehold();

        expect(tx.client.findFirst).not.toHaveBeenCalled();
        expect(tx.client.updateMany).not.toHaveBeenCalled();
    });

    it("does not update or report an unchanged sibling with no materialized plan, even when its assignments change", async () => {
        const { tx, sibling, siblingPlan, confirmHousehold } = householdWritesFixture();
        Object.assign(sibling, periods(siblingPlan.startDate, siblingPlan.endDate));
        delete siblingPlan.finalizationDueAt;
        const response = await confirmHousehold();

        expect(tx.service_record_case.updateMany).not.toHaveBeenCalled();
        expect(tx.service_record_assignment.updateMany.mock.calls.map(([call]) => call.where.serviceRecordCaseId))
            .toEqual([caseId, siblingId, siblingId]);
        expect(response).not.toHaveProperty("siblings");
    });

    it("writes no client or schedule row for a shared-household plan without household", async () => {
        const { tx, source, confirm } = setup();
        await confirm({ status: "confirmed", endDate: "2026-09-03", assignments: [{
            ...periods("2026-09-01", "2026-09-03"), assignmentId: source.assignments[0]!.id, scheduleId: 55, datesChanged: true,
        }] });

        expect(tx.service_record_assignment.updateMany).toHaveBeenCalledTimes(1);
        expect(tx.client.findFirst).not.toHaveBeenCalled();
        expect(tx.client.updateMany).not.toHaveBeenCalled();
        expect(tx.employee_schedule.updateMany).not.toHaveBeenCalled();
        expect(tx.message_trigger_job.upsert).not.toHaveBeenCalled();
    });

    it("issues exactly the ordered write statements of a single-record confirmation", async () => {
        const { tx, source, confirm } = setup(false);
        await confirm({
            status: "confirmed", endDate: "2026-09-03", revision,
            clientServiceDays: { saturday: true, sunday: false, holiday: false },
            sessions: [{ ...source.sessions[0]!, notes: "updated note" }],
            assignments: [{
                ...periods("2026-09-01", "2026-09-03"), assignmentId: source.assignments[0]!.id, scheduleId: 55, datesChanged: true,
            }],
            documentJob: {
                requestKey: "service-record-revision:period", activeKey: "period",
                payload: { kind: "service_record_revision", periodChanged: true }, payloadFingerprint: "c".repeat(64),
            },
        });

        const delegates: Array<[string, jest.Mock]> = [
            ["client.updateMany", tx.client.updateMany],
            ["service_record_revision.create", tx.service_record_revision.create],
            ["service_record_case.update", tx.service_record_case.update],
            ["service_record_case.updateMany", tx.service_record_case.updateMany],
            ["service_record_day.updateMany", tx.service_record_day.updateMany],
            ["service_record_day.create", tx.service_record_day.create],
            ["service_record_assignment.updateMany", tx.service_record_assignment.updateMany],
            ["employee_schedule.updateMany", tx.employee_schedule.updateMany],
            ["service_record_token.updateMany", tx.service_record_token.updateMany],
            ["message_trigger_job.upsert", tx.message_trigger_job.upsert],
            ["message_trigger_job.updateMany", tx.message_trigger_job.updateMany],
            ["service_record_edit_draft.updateMany", tx.service_record_edit_draft.updateMany],
        ];
        const rawWrites = [tx.$queryRaw, tx.$executeRaw].flatMap((delegate) => delegate.mock.calls.flatMap(([sql], i) => {
            const operation = sqlText(sql).trim().match(/^(?:UPDATE|INSERT INTO|DELETE FROM)\s+"?[a-z_]+"?/);
            return operation ? [{ order: delegate.mock.invocationCallOrder[i]!, name: operation[0] }] : [];
        }));
        const writes = [...rawWrites, ...delegates.flatMap(([name, delegate]) => delegate.mock.invocationCallOrder
            .map((order) => ({ order, name })))].sort((a, b) => a.order - b.order);

        expect(writes.map(({ name }) => name)).toEqual([
            "client.updateMany", "service_record_revision.create", "service_record_case.update", "client.updateMany",
            "service_record_day.updateMany", "service_record_assignment.updateMany", "employee_schedule.updateMany",
            "service_record_token.updateMany", 'UPDATE "eformsign_document_job"',
            "message_trigger_job.upsert", "message_trigger_job.upsert", "service_record_edit_draft.updateMany",
        ]);
    });

    it("issues exactly the ordered write statements of a confirmation with a future day, a document job and a pending contract operation", async () => {
        const { tx, source, confirm } = setup(false);
        const defaultQuery = tx.$queryRaw.getMockImplementation();
        if (!defaultQuery) throw new Error("Missing default query mock for confirmation locks");
        const requestKey = "service-record-revision:period";
        const storedRevision = revisionRow();
        let snapshotState: Record<string, unknown> | undefined;
        tx.$queryRaw.mockImplementation(async (sql) => {
            const statement = sqlText(sql).trim();
            const { values } = sql as Prisma.Sql;
            if (statement.startsWith('INSERT INTO "service_record_revision_document_state"')) {
                const [ownerBranch, clientId, ownerCase, revisionId, operation, generation, immutableInput,
                    inputFingerprint] = values;
                const isSnapshot = operation === "record_snapshot";
                const state = {
                    id: isSnapshot ? "66666666-6666-4666-8666-666666666666" : "77777777-7777-4777-8777-777777777777",
                    branchId: ownerBranch, clientId, serviceRecordCaseId: ownerCase, revisionId, operation, generation,
                    immutableInput: JSON.parse(String(immutableInput)), inputFingerprint, documentVersion: null,
                    sourceDocumentId: null, targetDocumentId: null, templateId: null, templateVersion: null,
                    workflowScope: isSnapshot ? JSON.parse(String(values[13])) : null,
                    mirrorGeneration: null, outputProof: null,
                    step: isSnapshot ? "capability_unverified" : "pending",
                    status: isSnapshot ? "capability_unverified" : "pending",
                    attempts: 0, nextAttemptAt: null, lastErrorCode: null, version: 0,
                    createdAt: storedRevision.confirmedAt, updatedAt: storedRevision.confirmedAt,
                };
                if (isSnapshot) snapshotState = state;
                return [state];
            }
            if (statement.includes('AS "currentRevisionId"') && statement.includes('FROM "service_record_case"')) {
                return [{ currentRevisionId: storedRevision.id, formVersion: source.formVersion, currentUsableDocumentVersion: null }];
            }
            if (statement.includes('FROM "service_record_revision_document_state" AS state') && snapshotState) {
                return [snapshotState];
            }
            if (statement.startsWith("SELECT GREATEST(")) return [{ maxVersion: 3 }];
            if (statement.startsWith('UPDATE "service_record_revision_document_state"') && snapshotState) {
                return [{ ...snapshotState, documentVersion: values[0], version: 1 }];
            }
            if (statement.startsWith('INSERT INTO "eformsign_document_job"')) return [{ id: "queued-job" }];
            return defaultQuery(sql);
        });

        await expect(confirm({
            status: "confirmed", endDate: "2026-09-03", revision,
            sessions: [{ ...source.sessions[0]!, notes: "updated note" }],
            newSessions: [{
                sourceRowId: "99999999-9999-4999-8999-999999999999",
                sessionIndex: 2, serviceDate: "2026-09-02", originalDate: "2026-09-02",
                assignmentId: source.assignments[0]!.id!, provenanceVersion: "case-7",
                answers: {}, etcService: null, notes: "관리자 미래 메모", paymentConfirmed: false,
                momApproval: null, clientSignature: null, clientSignedAt: null, locked: false, submittedAt: null,
                scheduleId: 55, employeeId: 9, employeeNameSnapshot: "제공자", formVersion: 3,
            }],
            assignments: [{
                ...periods("2026-09-01", "2026-09-03"), assignmentId: source.assignments[0]!.id, scheduleId: 55, datesChanged: true,
            }],
            dispatchContext: {
                branchId, clientId: source.client.id, serviceRecordCaseId: caseId, revisionId: null, revisionNumber: null,
                businessFingerprint: "a".repeat(64), plannedSessionCount: 2,
                plannedSessionDates: [
                    { sessionIndex: 1, serviceDate: "2026-09-01" }, { sessionIndex: 2, serviceDate: "2026-09-02" },
                ],
                documentSyncStatus: "capability_unverified", lifecycleStatus: source.caseLifecycle.status, formVersion: source.formVersion,
            },
            documentStatus: "capability_unverified",
            documentJob: {
                requestKey, activeKey: "period",
                payload: { kind: "service_record_revision", completeness: "complete", periodChanged: true },
                payloadFingerprint: "c".repeat(64),
            },
            contractOperation: { operation: "contract_period", immutableInput: {}, step: "pending", status: "pending" },
        })).resolves.toMatchObject({ status: "confirmed" });

        expect(orderedConfirmWrites(tx)).toEqual([
            "service_record_revision.create", "service_record_case.update", "client.updateMany",
            "service_record_day.updateMany", "service_record_day.create", "service_record_assignment.updateMany",
            "employee_schedule.updateMany", "service_record_token.updateMany", 'UPDATE "eformsign_document_job"',
            'INSERT INTO "service_record_revision_document_state" (record_snapshot)',
            'UPDATE "service_record_revision_document_state"',
            `INSERT INTO "eformsign_document_job" (${requestKey})`,
            'INSERT INTO "service_record_revision_document_state" (contract_period)',
            `INSERT INTO "eformsign_document_job" (service-record-revision-operations:${storedRevision.id}:contract)`,
            "message_trigger_job.upsert", "message_trigger_job.upsert", "service_record_edit_draft.updateMany",
        ]);
    });
});

describe("ServiceRecordEditRepository household snapshots", () => {
    type HouseholdCase = { id: string; babyId: string | null; status: string; babyName: string | null };
    const edited = { id: caseId, babyId: "baby-1", status: "IN_PROGRESS", babyName: "첫째" };
    const sibling = { id: "77777777-7777-4777-8777-777777777777", babyId: "baby-2", status: "IN_PROGRESS", babyName: "둘째" };
    const excludedEdit = { editedParticipates: false, participants: [], nonParticipants: [] };
    const soleRecordSnapshot = { editedParticipates: false, soleRecord: true, participants: [], nonParticipants: [] };

    function householdFixture({
        editedCaseId = caseId,
        records = [edited, sibling],
        activeBabyIds = [edited.babyId, sibling.babyId],
        fetalConfirmation = "CONFIRMED",
        sharedHousehold = true,
        unreadableCaseId,
    }: {
        editedCaseId?: string;
        records?: HouseholdCase[];
        activeBabyIds?: string[];
        fetalConfirmation?: "CONFIRMED" | "UNCONFIRMED";
        sharedHousehold?: boolean;
        unreadableCaseId?: string;
    } = {}) {
        const base = futureSource();
        const tx = {
            service_record_edit_draft: {
                findFirst: jest.fn().mockResolvedValue(draftRow({ serviceRecordCaseId: editedCaseId })),
            },
            client: { findFirst: jest.fn().mockResolvedValue({ fetalConfirmation }) },
            service_record_case: {
                findMany: jest.fn(async ({ orderBy }: { orderBy?: { id: string } }) => (
                    orderBy?.id === "asc" ? [...records].sort((a, b) => a.id.localeCompare(b.id)) : records
                )),
            },
            client_baby: { findMany: jest.fn().mockResolvedValue(activeBabyIds.map((id) => ({ id }))) },
            $queryRaw: jest.fn(),
        };
        const sources = new Map<string, ServiceRecordEditSource>(records.map((record) => [record.id, {
            ...base,
            caseId: record.id,
            ...(sharedHousehold ? { sharedHousehold: true } : {}),
            header: { ...base.header, babyName: record.babyName },
            assignments: base.assignments.map((assignment) => ({ ...assignment, serviceRecordCaseId: record.id })),
        }]));
        const prisma = transactionalPrisma(tx);
        const repository = new ServiceRecordEditRepository(prisma as never);
        const internals = repository as unknown as { loadSourceWithClient: jest.Mock };
        const loadSource = jest.spyOn(internals, "loadSourceWithClient").mockImplementation(
            async (_tx: unknown, _branchId: string, target: { caseId: string }) => (
                target.caseId === unreadableCaseId ? null : (sources.get(target.caseId) ?? null)
            ),
        );
        return { repository, tx, prisma, sources, loadSource, clientId: base.client.id };
    }

    it("loads the other participating twin as a full source", async () => {
        const { repository, tx, sources, loadSource } = householdFixture();

        const result = await repository.loadDraftWithSource(branchId, draftId);

        expect(result).toHaveProperty("household", {
            editedParticipates: true,
            participants: [{ source: sources.get(sibling.id) }],
            nonParticipants: [],
        });
        expect(loadSource).toHaveBeenCalledWith(tx, branchId, { caseId: sibling.id, writable: true });
    });

    it("one persisted record of a two-baby client gives a non-participating sole snapshot", async () => {
        const { repository } = householdFixture({ records: [edited] });

        const result = await repository.loadDraftWithSource(branchId, draftId);

        expect(result).toHaveProperty("household", {
            editedParticipates: false,
            soleRecord: true,
            participants: [],
            nonParticipants: [],
        });
    });

    it("an unbound sole record of a two-baby client gives the sole snapshot", async () => {
        const { repository } = householdFixture({ records: [{ ...edited, babyId: null }] });

        const result = await repository.loadDraftWithSource(branchId, draftId);

        expect(result).toHaveProperty("household", soleRecordSnapshot);
    });

    it("a sole record of an unconfirmed two-baby client gives the sole snapshot", async () => {
        const { repository } = householdFixture({ records: [edited], fetalConfirmation: "UNCONFIRMED" });

        const result = await repository.loadDraftWithSource(branchId, draftId);

        expect(result).toHaveProperty("household", soleRecordSnapshot);
    });

    it.each([
        { status: "COMPLETED", activeBabyIds: [edited.babyId, sibling.babyId], reason: "finalized" },
        { status: "MIGRATION_REVIEW_REQUIRED", activeBabyIds: [edited.babyId, sibling.babyId], reason: "migration_review" },
        { status: "IN_PROGRESS", activeBabyIds: [edited.babyId], reason: "inactive_baby" },
    ])("reports a sibling excluded as $reason", async ({ status, activeBabyIds, reason }) => {
        const { repository, loadSource } = householdFixture({
            records: [edited, { ...sibling, status }],
            activeBabyIds,
        });

        const result = await repository.loadDraftWithSource(branchId, draftId);

        expect(result).toHaveProperty("household", {
            editedParticipates: true,
            participants: [],
            nonParticipants: [{ caseId: sibling.id, babyName: sibling.babyName, reason }],
        });
        expect(loadSource).toHaveBeenCalledTimes(1);
    });

    it("excludes the edited bound record when the client is not confirmed", async () => {
        const { repository, tx } = householdFixture({ fetalConfirmation: "UNCONFIRMED" });

        expect(await repository.loadDraftWithSource(branchId, draftId)).toHaveProperty("household", excludedEdit);
        expect(tx.client_baby.findMany).not.toHaveBeenCalled();
    });

    it.each([
        {
            scenario: "the confirmed client has two active babies",
            fetalConfirmation: "CONFIRMED",
            activeBabyIds: [edited.babyId, sibling.babyId],
            boundSiblings: [sibling],
            expected: excludedEdit,
        },
        {
            scenario: "the confirmed client has no active babies or bound cases",
            fetalConfirmation: "CONFIRMED",
            activeBabyIds: [],
            boundSiblings: [],
            expected: soleRecordSnapshot,
        },
        {
            scenario: "the unconfirmed client has a bound sibling case",
            fetalConfirmation: "UNCONFIRMED",
            activeBabyIds: [],
            boundSiblings: [sibling],
            expected: excludedEdit,
        },
    ] as const)("excludes the edited unbound record when $scenario", async ({ fetalConfirmation, activeBabyIds, boundSiblings, expected }) => {
        const { repository } = householdFixture({
            records: [{ ...edited, babyId: null }, ...boundSiblings],
            fetalConfirmation,
            activeBabyIds: [...activeBabyIds],
        });

        expect(await repository.loadDraftWithSource(branchId, draftId)).toHaveProperty("household", expected);
    });

    it("omits the household if a participating sibling cannot be read", async () => {
        const { repository, tx, loadSource } = householdFixture({ unreadableCaseId: sibling.id });

        const result = await repository.loadDraftWithSource(branchId, draftId);

        expect(loadSource).toHaveBeenCalledWith(tx, branchId, { caseId: sibling.id, writable: true });
        expect(result).toMatchObject({ source: { caseId } });
        expect(result).not.toHaveProperty("household");
    });

    it("includes the same household alongside the edited record's confirm revision facts", async () => {
        const { repository, sources } = householdFixture();

        const snapshot = await repository.loadConfirmSnapshot(branchId, draftId);

        expect(snapshot).toHaveProperty("revisionFactsSource", { document: null });
        expect(snapshot).toHaveProperty("household", {
            editedParticipates: true,
            participants: [{ source: sources.get(sibling.id) }],
            nonParticipants: [],
        });
    });

    it("scopes each household query to the branch in the draft transaction without a raw query", async () => {
        const { repository, tx, prisma, clientId } = householdFixture();

        await repository.loadDraftWithSource(branchId, draftId);

        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "RepeatableRead" });
        expect(tx.client.findFirst).toHaveBeenCalledWith({
            where: { id: clientId, branchId },
            select: { fetalConfirmation: true },
        });
        expect(tx.service_record_case.findMany).toHaveBeenCalledWith({
            where: { branchId, clientId },
            select: { id: true, babyId: true, status: true, babyName: true },
            orderBy: { id: "asc" },
        });
        expect(tx.client_baby.findMany).toHaveBeenCalledWith({
            where: { branchId, clientId, active: true },
            select: { id: true },
        });
        expect(tx.$queryRaw).not.toHaveBeenCalled();
    });

    it("omits the household and makes no household queries for a single-record source", async () => {
        const { repository, tx } = householdFixture({ records: [edited], sharedHousehold: false });

        const result = await repository.loadDraftWithSource(branchId, draftId);

        expect(result).toMatchObject({ source: { caseId } });
        expect(result).not.toHaveProperty("household");
        expect(tx.client.findFirst).not.toHaveBeenCalled();
        expect(tx.service_record_case.findMany).not.toHaveBeenCalled();
        expect(tx.client_baby.findMany).not.toHaveBeenCalled();
    });

    it("classifies the bound sibling as superseded when editing the unbound record", async () => {
        const { repository } = householdFixture({
            records: [{ ...edited, babyId: null }, sibling],
            activeBabyIds: [sibling.babyId],
        });

        expect(await repository.loadDraftWithSource(branchId, draftId)).toHaveProperty("household", {
            editedParticipates: true,
            participants: [],
            nonParticipants: [{ caseId: sibling.id, babyName: sibling.babyName, reason: "superseded_by_unbound" }],
        });
    });

    it("excludes the edited bound record when the unbound record supersedes it", async () => {
        const { repository } = householdFixture({
            editedCaseId: sibling.id,
            records: [{ ...edited, babyId: null }, sibling],
            activeBabyIds: [sibling.babyId],
        });

        expect(await repository.loadDraftWithSource(branchId, draftId)).toHaveProperty("household", excludedEdit);
    });

    const earlier = { id: "11111111-1111-4111-8111-111111111111", babyId: "baby-3", status: "IN_PROGRESS", babyName: "셋째" };
    it.each([earlier.id, edited.id, sibling.id])("keeps both lists in case ID order when editing %s", async (editedCaseId) => {
        const finalized = { ...edited, id: "66666666-6666-4666-8666-666666666666", babyId: "baby-4", status: "COMPLETED" };
        const inactive = { ...sibling, id: "55555555-5555-4555-8555-555555555555", babyId: "baby-5" };
        const { repository, sources } = householdFixture({
            editedCaseId,
            records: [finalized, sibling, earlier, inactive, edited],
            activeBabyIds: [earlier.babyId, edited.babyId, sibling.babyId, finalized.babyId],
        });

        expect(await repository.loadDraftWithSource(branchId, draftId)).toHaveProperty("household", {
            editedParticipates: true,
            participants: [earlier, edited, sibling].filter(({ id }) => id !== editedCaseId)
                .map(({ id }) => ({ source: sources.get(id) })),
            nonParticipants: [
                { caseId: inactive.id, babyName: inactive.babyName, reason: "inactive_baby" },
                { caseId: finalized.id, babyName: finalized.babyName, reason: "finalized" },
            ],
        });
    });
});

describe("ServiceRecordEditRepository.findConfirmedDraftByIdempotencyKey", () => {
    const idempotencyKey = "66666666-6666-4666-8666-666666666666";
    const otherBranchId = "99999999-9999-4999-8999-999999999999";
    const response = { status: "confirmed", caseId, clientId: 101 };

    /** A findFirst that really applies `where`, so a wrong scope shows up as a wrong answer. */
    function repositoryWith(rows: Array<Record<string, unknown>>) {
        const findFirst = jest.fn(async ({ where }: { where: Record<string, unknown> }) => (
            rows.find((row) => Object.entries(where).every(([key, value]) => row[key] === value)) ?? null
        ));
        return { findFirst, repository: new ServiceRecordEditRepository({ service_record_edit_draft: { findFirst } } as never) };
    }

    const confirmedRow = (overrides: Record<string, unknown> = {}) => ({
        branchId,
        confirmedByUserId: actorId,
        confirmationIdempotencyKey: idempotencyKey,
        status: "CONFIRMED",
        confirmationResponse: response,
        ...overrides,
    });

    it("returns the stored response of the draft this user confirmed with the key, reading only", async () => {
        const { repository, findFirst } = repositoryWith([confirmedRow()]);
        await expect(repository.findConfirmedDraftByIdempotencyKey(branchId, actorId, idempotencyKey))
            .resolves.toEqual({ confirmationResponse: response });
        expect(findFirst).toHaveBeenCalledWith({
            where: { branchId, confirmedByUserId: actorId, confirmationIdempotencyKey: idempotencyKey, status: "CONFIRMED" },
            select: { confirmationResponse: true },
        });
    });

    it("finds nothing for an unknown key, another user, an unconfirmed draft, or another branch", async () => {
        const { repository } = repositoryWith([
            confirmedRow(),
            confirmedRow({ confirmationIdempotencyKey: "other-key", branchId: otherBranchId }),
            confirmedRow({ status: "ACTIVE", confirmationIdempotencyKey: "active-key" }),
        ]);
        expect(await repository.findConfirmedDraftByIdempotencyKey(branchId, actorId, "unknown")).toBeNull();
        expect(await repository.findConfirmedDraftByIdempotencyKey(branchId, "55555555-5555-4555-8555-555555555555", idempotencyKey)).toBeNull();
        expect(await repository.findConfirmedDraftByIdempotencyKey(branchId, actorId, "active-key")).toBeNull();
        expect(await repository.findConfirmedDraftByIdempotencyKey(otherBranchId, actorId, idempotencyKey)).toBeNull();
    });

    it("keeps a missing stored response as null rather than inventing one", async () => {
        const { repository } = repositoryWith([confirmedRow({ confirmationResponse: null })]);
        await expect(repository.findConfirmedDraftByIdempotencyKey(branchId, actorId, idempotencyKey))
            .resolves.toEqual({ confirmationResponse: null });
    });
});

describe("assertNoBlockingRevisionDocumentStates", () => {
    const input = { branchId, clientId: 126, serviceRecordCaseId: caseId };

    it("excludes only born-stuck manual_review states that never created a provider document", async () => {
        const tx = { $queryRaw: jest.fn().mockResolvedValue([]) };

        await expect(assertNoBlockingRevisionDocumentStates(tx as never, input)).resolves.toBeUndefined();

        const statement = sqlTextWithValues(tx.$queryRaw.mock.calls[0]?.[0]);
        const normalized = statement.replace(/\s+/g, " ");
        expect(normalized).toContain("state.status = 'completed'");
        expect(normalized).toContain("state.status = 'not_required'");
        expect(normalized).toContain("state.operation = 'record_snapshot' AND state.status = 'waiting_for_completion'");
        expect(normalized).toMatch(
            /state\.status = 'manual_review' AND COALESCE\(state\.last_error_code IN \(.*SERVICE_RECORD_CONTRACT_FACTS_UNAVAILABLE.*SERVICE_RECORD_RECEIPT_FACTS_UNAVAILABLE.*\), FALSE\) AND state\.target_document_id IS NULL/,
        );
        // No other status or error code is waved through.
        expect(normalized).not.toContain("'processing'");
        expect(normalized).not.toContain("'failed'");
        expect(normalized).not.toContain("PROVIDER_STATE_CHANGED");
    });

    it.each([true, false])("uses INITIAL readiness to unblock confirm or expose the sibling reason (ready: %s)", async ready => {
        const initial = { id: "initial", operation: "record_snapshot", status: "failed", step: "failed", revisionId: "revision-1",
            workflowScope: { generationKind: "INITIAL_FINALIZATION", requestKey: "service-record-initial-finalization:revision-1" },
            lastErrorCode: "SERVICE_RECORD_REVISION_DOCUMENT_REJECTED" };
        const tx = { $queryRaw: jest.fn().mockResolvedValueOnce([initial])
            .mockResolvedValueOnce([{ id: caseId, branchId, clientId: 126 }])
            .mockResolvedValueOnce([{ ...initial, branchId, clientId: 126, generation: "gen2", documentVersion: 2 }])
            .mockResolvedValueOnce([{ documentId: "doc", chunkIndex: 1, chunkCount: 1 }])
            .mockResolvedValueOnce([{ documentId: "doc", statusType: ready ? "049" : "070",
                voided: false, purgePending: false, tombstoneEvaluated: ready }])
            .mockResolvedValueOnce([]), $executeRaw: jest.fn().mockResolvedValue(1) };
        if (ready) {
            await expect(assertNoBlockingRevisionDocumentStates(tx as never, input)).resolves.toBeUndefined();
            expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
        } else {
            await expect(assertNoBlockingRevisionDocumentStates(tx as never, input)).rejects.toMatchObject({ lastErrorCode: "SERVICE_RECORD_INITIAL_SIBLING_IN_PROGRESS" });
            expect(tx.$executeRaw).not.toHaveBeenCalled();
        }
        expect(sqlTextWithValues(tx.$queryRaw.mock.calls[0]![0])).toContain("newer_initial.created_at");
    });

    it("still refuses a selected in-flight operation and reports it on the error", async () => {
        const tx = {
            $queryRaw: jest.fn().mockResolvedValue([{
                id: "state-1",
                operation: "contract_period",
                status: "processing",
                step: "processing",
                lastErrorCode: null,
            }]),
        };

        const error = await assertNoBlockingRevisionDocumentStates(tx as never, input)
            .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(ServiceRecordRevisionOperationUnresolvedError);
        expect(error).toBeInstanceOf(ServiceRecordEditConflictError);
        expect(error).toMatchObject({
            code: "SERVICE_RECORD_REVISION_OPERATION_UNRESOLVED",
            operation: "contract_period",
            status: "processing",
            lastErrorCode: null,
        });
    });

    it("carries the provider-state reason of a blocking manual_review operation", async () => {
        const tx = {
            $queryRaw: jest.fn().mockResolvedValue([{
                id: "state-2",
                operation: "receipt_refresh",
                status: "manual_review",
                step: "manual_review",
                lastErrorCode: "SERVICE_RECORD_PROVIDER_STATE_CHANGED",
            }]),
        };

        await expect(assertNoBlockingRevisionDocumentStates(tx as never, input)).rejects.toMatchObject({
            operation: "receipt_refresh",
            status: "manual_review",
            lastErrorCode: "SERVICE_RECORD_PROVIDER_STATE_CHANGED",
        });
    });
});
