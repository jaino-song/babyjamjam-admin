import { BadRequestException, ConflictException, Logger, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { serviceRecordSignatureFingerprint } from "application/utils/service-record-signature-fingerprint";

import { AdminServiceRecordEditService } from "application/services/admin-service-record-edit.service";
import {
    ServiceRecordEditConflictError,
    ServiceRecordRevisionOperationUnresolvedError,
} from "domain/errors/service-record-edit.error";
import {
    KOREAN_HOLIDAY_CALENDAR,
    KR_BUILTIN_CALENDAR,
    createKrBusinessDayCalendar,
    type KrBusinessDayCalendar,
} from "domain/utils/business-days";
import type {
    ServiceRecordEditRevisionFactsSource,
    ServiceRecordEditSource,
    ServiceRecordEditConfirmPlan,
    ServiceRecordEditConfirmInput,
    ServiceRecordEditHouseholdSnapshot,
    ServiceRecordEditJsonValue,
} from "domain/repositories/service-record-edit.repository.interface";
import { ServiceRecordEditRepository } from "infrastructure/database/repositories/service-record-edit.repository";
import { isPrismaTransactionBudgetExceeded } from "infrastructure/database/prisma-error.utils";
import { mapHttpProblem } from "infrastructure/filters/problem-response";
import * as serviceRecordSentry from "infrastructure/observability/service-record-sentry";
import { createHolidayCalendarStub } from "../utils/holiday-calendar.stub";
import type { Request, Response } from "express";

jest.mock("node:crypto", () => {
    const actual = jest.requireActual<typeof import("node:crypto")>("node:crypto");
    return { ...actual, randomUUID: jest.fn(actual.randomUUID) };
});

function hashConfirmPlan(plan: unknown): string {
    const sortedJson = JSON.stringify(plan, (_key, value: unknown) =>
        value !== null && typeof value === "object" && !Array.isArray(value)
            ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)))
            : value);
    return createHash("sha256").update(sortedJson).digest("hex");
}

const BRANCH_ID = "11111111-1111-4111-8111-111111111111";
const CASE_ID = "22222222-2222-4222-8222-222222222222";
const DRAFT_ID = "33333333-3333-4333-8333-333333333333";
const ACTOR_ID = "44444444-4444-4444-8444-444444444444";
const CLIENT_ID = 101;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function sourceSnapshot(overrides: Record<string, unknown> = {}): ServiceRecordEditSource {
    return {
        caseId: CASE_ID,
        caseVersion: 7,
        formVersion: 3,
        requiredSessionCount: 3,
        startDate: "2026-09-01",
        endDate: "2026-09-15",
        header: {
            momName: "산모",
            momBirth: "900101",
            babyName: "아기",
            babyBirth: "260901",
            deliveryType: "자연분만",
            babyWeight: "3.2",
        },
        sessions: [
            {
                id: "day-1",
                branchId: BRANCH_ID,
                sourceRowId: "day-1",
                scheduleId: 55,
                sessionIndex: 1,
                rawCaseSessionIndex: 1,
                rawSessionIndex: 1,
                ambiguous: false,
                serviceDate: "2026-09-01",
                answers: { perineum: ["이상없음"] },
                etcService: null,
                notes: null,
                paymentConfirmed: false,
                momApproval: "approved",
                clientSignature: "data:image/png;base64,aGVsbG8=",
                clientSignedAt: "2026-09-01T03:00:00.000Z",
                locked: true,
                submittedAt: "2026-09-01T04:00:00.000Z",
                employeeId: 9,
                employeeNameSnapshot: "제공자",
                formVersion: 3,
            },
        ],
        assignments: [{
            id: null,
            branchId: BRANCH_ID,
            serviceRecordCaseId: CASE_ID,
            scheduleId: 55,
            employeeId: 9,
            startDate: "2026-09-01",
            endDate: "2026-09-15",
            replaced: false,
            employeeName: "제공자",
            scheduleStartDate: "2026-09-01",
            scheduleEndDate: "2026-09-15",
            scheduleTerminatedAt: null,
            primaryEmployeeId: 9,
            secondaryEmployeeId: null,
            primaryEmployeeName: "제공자",
        }],
        plannedSessions: [{ sessionIndex: 1, serviceDate: "2026-09-01" }],
        client: {
            id: CLIENT_ID,
            branchId: BRANCH_ID,
            name: "산모",
            duration: 10,
            startDate: "2026-09-01",
            endDate: "2026-09-15",
            serviceStatus: "in_progress",
        },
        ...overrides,
    } as unknown as ServiceRecordEditSource;
}

function draft(overrides: Record<string, unknown> = {}) {
    return {
        id: DRAFT_ID,
        branchId: BRANCH_ID,
        serviceRecordCaseId: CASE_ID,
        createdByUserId: ACTOR_ID,
        updatedByUserId: ACTOR_ID,
        discardedByUserId: null,
        sourceCaseVersion: 7,
        sourceFingerprint: "source-fingerprint",
        sourceSnapshot: { caseId: CASE_ID, caseVersion: 7 },
        changes: { header: { momName: "수정 산모" } },
        draftVersion: 1,
        status: "ACTIVE",
        createdAt: new Date("2026-09-08T00:00:00.000Z"),
        updatedAt: new Date("2026-09-08T00:00:00.000Z"),
        discardedAt: null,
        ...overrides,
    };
}

function previewSourceSnapshot(...additionalWrittenIndexes: Array<2 | 3>): ServiceRecordEditSource {
    const base = sourceSnapshot();
    const assignmentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const assignment = { ...base.assignments[0]!, id: assignmentId };
    const dates = ["2026-09-01", "2026-09-02", "2026-09-03"];
    return {
        ...base,
        caseLifecycle: {
            status: "IN_PROGRESS",
            completedAt: null,
            finalizationDueAt: null,
            finalizationStartedAt: null,
            finalizedAt: null,
            documentsCompletedAt: null,
        },
        startDate: dates[0]!,
        endDate: dates.at(-1)!,
        sessions: [
            ...base.sessions,
            ...additionalWrittenIndexes.map((sessionIndex) => ({
                ...base.sessions[0]!,
                id: `day-${sessionIndex}`,
                sourceRowId: `day-${sessionIndex}`,
                sessionIndex,
                rawCaseSessionIndex: sessionIndex,
                rawSessionIndex: sessionIndex,
                serviceDate: dates[sessionIndex - 1]!,
                clientSignature: null,
                clientSignedAt: null,
                submittedAt: null,
            })),
        ],
        assignments: [assignment],
        plannedSessions: dates.map((serviceDate, index) => ({
            sessionIndex: index + 1,
            serviceDate,
            originalDate: serviceDate,
            assignmentId,
            scheduleId: assignment.scheduleId,
            employeeId: assignment.employeeId,
            provenanceVersion: "case-7",
        })),
    };
}

function observedRevisionFactsSource(): ServiceRecordEditRevisionFactsSource {
    return {
        document: {
            documentId: "contract-document-1",
            branchId: BRANCH_ID,
            clientId: CLIENT_ID,
            documentVersion: null,
            templateId: "contract-template",
            templateVersion: "v12",
            mirrorGeneration: "mirror-generation-7",
            statusType: "070",
            stepType: "06",
            stepIndex: "3",
            stepName: "표시용 단계 이름",
            stage: "provider_review",
            workflowScope: {
                statusType: "070",
                stepType: "06",
                stepIndex: "3",
                stepName: "표시용 단계 이름",
            },
            allowedFieldIds: ["이용자 성명", "계약 시작일", "계약 종료일", "서비스 기간", "본인부담금 수령일", "본인부담금"],
            detailPayload: {
                id: "contract-document-1",
                template: { id: "contract-template", name: "계약서" },
                current_status: {
                    status_type: "070",
                    step_type: "06",
                    step_index: "3",
                    step_name: "표시용 단계 이름",
                    step_recipients: [],
                },
                fields: [
                    { id: "이용자 성명", value: "산모", type: "text" },
                    { id: "계약 시작일", value: "2026-09-01", type: "date" },
                    { id: "계약 종료일", value: "2026-09-03", type: "date" },
                    { id: "서비스 기간", value: "20260901 ~ 20260903", type: "text" },
                    { id: "본인부담금 수령일", value: "2026-08-31", type: "date" },
                    { id: "본인부담금", value: "462000", type: "number" },
                ],
                recipients: [{ recipient_type: "02", id: "customer@example.com", name: "산모" }],
            },
        },
        receiptTokens: [],
    };
}

function completeSourceSnapshot(): ServiceRecordEditSource {
    const base = previewSourceSnapshot();
    const assignment = base.assignments[0]!;
    const dates = ["2026-09-01", "2026-09-02", "2026-09-03"];
    return {
        ...base,
        caseLifecycle: {
            status: "READY_TO_FINALIZE",
            completedAt: null,
            finalizationDueAt: null,
            finalizationStartedAt: null,
            finalizedAt: null,
            documentsCompletedAt: null,
        },
        startDate: dates[0]!,
        endDate: dates.at(-1)!,
        sessions: dates.map((serviceDate, index) => ({
            ...base.sessions[0]!,
            id: `day-${index + 1}`,
            sourceRowId: `day-${index + 1}`,
            sessionIndex: index + 1,
            rawCaseSessionIndex: index + 1,
            rawSessionIndex: index + 1,
            serviceDate,
            ambiguous: false,
        })),
        plannedSessions: dates.map((serviceDate, index) => ({
            sessionIndex: index + 1,
            serviceDate,
            originalDate: serviceDate,
            assignmentId: assignment.id,
            scheduleId: assignment.scheduleId,
            employeeId: assignment.employeeId,
            provenanceVersion: "case-7",
        })),
    };
}

function realisticAnswers() {
    return {
        perineum: ["이상없음"],
        breast: ["이상없음"],
        excretion: ["이상없음"],
        sitzBath: "실시",
        meals_meal: 3,
        meals_snack: 2,
        temperature_temp: 36.5,
        sleep: "잘 잠",
        breastFeeding_count: 4,
        formulaFeeding_count: 1,
        formulaFeeding_ml: 60,
        stool: "정상변",
        stool_color: "",
        bath: "실시",
    };
}

function createHarness(options: {
    source?: ReturnType<typeof sourceSnapshot> | null;
    activeDraft?: ReturnType<typeof draft> | null;
    targetDraft?: { serviceRecordCaseId: string } | null;
    calendar?: KrBusinessDayCalendar;
    caseEventBus?: { emit: jest.Mock };
} = {}) {
    const repository = {
        createOrResumeDraft: jest.fn().mockImplementation((input: { sourceFingerprint: string; sourceSnapshot: unknown; changes?: unknown }) => Promise.resolve(draft({
            sourceFingerprint: input.sourceFingerprint,
            sourceSnapshot: input.sourceSnapshot,
            changes: input.changes ?? {},
        }))),
        createDraftIfNoneActive: jest.fn().mockImplementation((input: { sourceFingerprint: string; sourceSnapshot: unknown; changes?: unknown }) => Promise.resolve(draft({
            sourceFingerprint: input.sourceFingerprint,
            sourceSnapshot: input.sourceSnapshot,
            changes: input.changes ?? {},
        }))),
        findActiveDraft: jest.fn().mockResolvedValue(options.activeDraft ?? null),
        findActiveDraftForStart: jest.fn().mockResolvedValue(options.activeDraft ?? null),
        findDraft: jest.fn().mockResolvedValue(options.activeDraft ?? draft()),
        findDraftById: jest.fn().mockResolvedValue(options.targetDraft ?? { serviceRecordCaseId: CASE_ID }),
        loadSource: jest.fn().mockResolvedValue(options.source ?? sourceSnapshot()),
        updateDraft: jest.fn().mockResolvedValue(draft({
            draftVersion: 2,
            changes: { header: { momName: "저장됨" } },
        })),
        discardDraft: jest.fn().mockResolvedValue(draft({ status: "DISCARDED", draftVersion: 2 })),
        confirmDraft: jest.fn(),
    };
    const holidayCalendar = createHolidayCalendarStub();
    const { calendar } = options;
    if (calendar) (holidayCalendar.forBranch as jest.Mock).mockImplementation(async () => calendar);
    const service = new AdminServiceRecordEditService(
        repository as never,
        holidayCalendar,
        options.caseEventBus as never,
    );
    return { service, repository, holidayCalendar };
}

describe("AdminServiceRecordEditService", () => {
    describe.each(["startDraft", "startOwnDraft"] as const)("%s date validation", (method) => {
        it.each(["2026-08-24", "2026-09-02"])("refuses changed date %s without dateMove before creating", async (serviceDate) => {
            const harness = createHarness({ source: previewSourceSnapshot() });
            await expect(harness.service[method](BRANCH_ID, CLIENT_ID, ACTOR_ID, {
                changes: { sessions: [{ sessionIndex: 1, serviceDate }] },
            })).rejects.toMatchObject({ status: 400, response: {
                scheduleCode: "DATE_MOVE_REQUIRED", sessionIndex: 1,
            } });
            expect(harness.repository.createOrResumeDraft).not.toHaveBeenCalled();
            expect(harness.repository.createDraftIfNoneActive).not.toHaveBeenCalled();
            expect(harness.holidayCalendar.forBranch).toHaveBeenCalledWith(BRANCH_ID, { fresh: true });
        });

        it("accepts an unchanged business date echoed outside the period window", async () => {
            const source = previewSourceSnapshot();
            // The persisted vector and written day agree on Aug 24, a Monday,
            // earlier than start Sep 1 minus seven days (Aug 25).
            source.sessions[0]!.serviceDate = "2026-08-24";
            (source.plannedSessions as Array<{ serviceDate: string }>)[0]!.serviceDate = "2026-08-24";
            const harness = createHarness({ source });
            const result = await harness.service[method](BRANCH_ID, CLIENT_ID, ACTOR_ID, {
                changes: { sessions: [{ sessionIndex: 1, serviceDate: "2026-08-24" }] },
            });
            expect(result.draft?.id).toBe(DRAFT_ID);
            const create = method === "startDraft" ? harness.repository.createOrResumeDraft : harness.repository.createDraftIfNoneActive;
            expect(create).toHaveBeenCalledTimes(1);
        });

        it("stores content-only changes unchanged without loading a calendar", async () => {
            const harness = createHarness();
            const changes = { header: { momName: "수정산모" }, sessions: [{ sessionIndex: 1, notes: "메모" }] };
            await harness.service[method](BRANCH_ID, CLIENT_ID, ACTOR_ID, { changes });
            const create = method === "startDraft" ? harness.repository.createOrResumeDraft : harness.repository.createDraftIfNoneActive;
            expect(create.mock.calls[0]![0].changes).toEqual(changes);
            expect(harness.holidayCalendar.forBranch).not.toHaveBeenCalled();
        });
    });

    it("resumes an ACTIVE draft without validating incoming dates the repository would ignore", async () => {
        const active = draft({ changes: { header: { momName: "기존 초안" } } });
        const harness = createHarness({ source: previewSourceSnapshot(), activeDraft: active });
        const result = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {
            changes: { sessions: [{ sessionIndex: 1, serviceDate: "2026-08-24" }] },
        });
        expect(result.draft).toEqual(active);
        expect(harness.holidayCalendar.forBranch).not.toHaveBeenCalled();
        expect(harness.repository.createOrResumeDraft).not.toHaveBeenCalled();
    });

    it("captures a realistic 14-field payload without mutating source provenance", async () => {
        const harness = createHarness({ source: previewSourceSnapshot() });
        const changes = {
            header: { momName: "수정산모" },
            sessions: [{
                sessionIndex: 1,
                serviceDate: "2026-09-01",
                answers: realisticAnswers(),
                etcService: "수유 자세 안내",
                notes: "특이사항 없음",
                paymentConfirmed: true,
            }],
        };

        const result = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, { changes });

        expect(result).toMatchObject({ draft: { id: DRAFT_ID }, sourceChanged: false, sourceCaseVersion: 7 });
        expect(harness.repository.createOrResumeDraft).toHaveBeenCalledWith(expect.objectContaining({
            branchId: BRANCH_ID,
            serviceRecordCaseId: CASE_ID,
            actorUserId: ACTOR_ID,
            sourceCaseVersion: 7,
            sourceFingerprint: expect.any(String),
            sourceSnapshot: expect.objectContaining({
                caseId: CASE_ID,
                sessions: expect.arrayContaining([
                    expect.objectContaining({
                        branchId: BRANCH_ID,
                        sourceRowId: "day-1",
                        rawCaseSessionIndex: 1,
                        rawSessionIndex: 1,
                        employeeNameSnapshot: "제공자",
                        formVersion: 3,
                        clientSignature: "data:image/png;base64,aGVsbG8=",
                        submittedAt: "2026-09-01T04:00:00.000Z",
                    }),
                ]),
            }),
            changes: expect.objectContaining({ sessions: expect.any(Array) }),
        }));
    });

    it("reads without creating and marks a resumed draft when the source fingerprint changed", async () => {
        const active = draft({ sourceFingerprint: "old-source" });
        const harness = createHarness({ activeDraft: active });

        const result = await harness.service.getDraft(BRANCH_ID, CLIENT_ID);

        expect(result).toMatchObject({ draft: active, sourceChanged: true, sourceCaseVersion: 7 });
        expect(harness.repository.findActiveDraft).toHaveBeenCalledWith(BRANCH_ID, CASE_ID);
        expect(harness.repository.createOrResumeDraft).not.toHaveBeenCalled();
    });

    it("reports sourceChanged on POST resume without rebasing the stored snapshot", async () => {
        const active = draft({ sourceFingerprint: "old-source", sourceSnapshot: { original: true } });
        const harness = createHarness({ activeDraft: active });
        harness.repository.createOrResumeDraft.mockResolvedValue(active);

        const result = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {
            changes: { header: { momName: "새입력" } },
        });

        expect(result).toMatchObject({ draft: active, sourceChanged: true });
        expect(result.draft?.sourceSnapshot).toEqual(active.sourceSnapshot);
        expect(harness.repository.createOrResumeDraft).toHaveBeenCalledWith(expect.objectContaining({
            sourceSnapshot: expect.objectContaining({ caseId: CASE_ID }),
            sourceFingerprint: expect.any(String),
        }));
        expect((harness.repository.createOrResumeDraft.mock.calls[0]?.[0] as { sourceSnapshot: unknown }).sourceSnapshot)
            .not.toEqual(active.sourceSnapshot);
    });

    it("includes client period and raw schedule facts in the source fingerprint", async () => {
        const harness = createHarness();
        const first = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
        const persisted = first.draft;
        if (!persisted) throw new Error("expected a draft");
        harness.repository.findActiveDraft.mockResolvedValue(persisted);
        const changedSource = sourceSnapshot();
        changedSource.client = {
            ...changedSource.client,
            duration: 11,
            endDate: "2026-09-16",
        };
        changedSource.assignments = [{
            ...changedSource.assignments[0]!,
            scheduleStartDate: "2026-09-02",
            scheduleEndDate: "2026-09-16",
        }];
        harness.repository.loadSource.mockResolvedValue(changedSource);

        const result = await harness.service.getDraft(BRANCH_ID, CLIENT_ID);

        expect(result.sourceChanged).toBe(true);
    });

    it("tracks client renames while ignoring lifecycle-only status and version changes", async () => {
        const harness = createHarness();
        const first = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
        const persisted = first.draft;
        if (!persisted) throw new Error("expected a draft");
        harness.repository.findActiveDraft.mockResolvedValue(persisted);

        const baseline = sourceSnapshot();
        harness.repository.loadSource.mockResolvedValue({
            ...baseline,
            client: { ...baseline.client, name: "이름 변경" },
        });
        await expect(harness.service.getDraft(BRANCH_ID, CLIENT_ID)).resolves.toMatchObject({ sourceChanged: true });

        harness.repository.loadSource.mockResolvedValue({
            ...baseline,
            caseVersion: baseline.caseVersion + 1,
            client: { ...baseline.client, serviceStatus: "completed" },
        });
        await expect(harness.service.getDraft(BRANCH_ID, CLIENT_ID)).resolves.toMatchObject({ sourceChanged: false });
    });

    it.each([
        ["meals_meal", "1.5"],
        ["temperature_temp", "36.75"],
        ["meals_meal", "NaN"],
    ])("rejects invalid numeric draft answer %s=%s before persistence", async (key, value) => {
        const harness = createHarness();

        await expect(harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {
            changes: {
                sessions: [{
                    sessionIndex: 1,
                    answers: { [key]: value },
                }],
            },
        })).rejects.toBeInstanceOf(BadRequestException);
        expect(harness.repository.createOrResumeDraft).not.toHaveBeenCalled();
    });

    it.each([
        ["momBirth", "260230", "SERVICE_RECORD_HEADER_DATE_INVALID"],
        ["babyBirth", "2402290", "SERVICE_RECORD_HEADER_DATE_INVALID"],
        ["babyWeight", "-1", "SERVICE_RECORD_HEADER_WEIGHT_INVALID"],
        ["babyWeight", "0", "SERVICE_RECORD_HEADER_WEIGHT_INVALID"],
        ["babyWeight", "0.0", "SERVICE_RECORD_HEADER_WEIGHT_INVALID"],
        ["babyWeight", "NaN", "SERVICE_RECORD_HEADER_WEIGHT_INVALID"],
        ["babyWeight", "Infinity", "SERVICE_RECORD_HEADER_WEIGHT_INVALID"],
        ["babyWeight", "0x10", "SERVICE_RECORD_HEADER_WEIGHT_INVALID"],
        ["babyWeight", "1e2", "SERVICE_RECORD_HEADER_WEIGHT_INVALID"],
    ] as const)("rejects invalid changed header %s=%s before persistence", async (key, value, code) => {
        const harness = createHarness();

        await expect(harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {
            changes: { header: { [key]: value } },
        })).rejects.toMatchObject({ response: { code } });
        expect(harness.repository.createOrResumeDraft).not.toHaveBeenCalled();
    });

    it("accepts valid leap-day dates and finite positive decimal weights", async () => {
        const harness = createHarness();

        await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {
            changes: { header: { momBirth: "240229", babyBirth: "240229", babyWeight: "3.2" } },
        });

        expect(harness.repository.createOrResumeDraft).toHaveBeenCalledWith(expect.objectContaining({
            changes: { header: { momBirth: "240229", babyBirth: "240229", babyWeight: "3.2" } },
        }));
    });

    it("persists a valid ISO birthday updateDraft with only the edited fields in the patch", async () => {
        const harness = createHarness();

        const result = await harness.service.updateDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: 1,
            changes: { header: { momBirth: "1990-01-01", babyBirth: "2026-07-14" } },
        });

        expect(result.draft).toMatchObject({ id: DRAFT_ID, status: "ACTIVE" });
        // The patch carries exactly the edited ISO fields; the untouched
        // historic six-digit source values are never revalidated or included.
        expect(harness.repository.updateDraft).toHaveBeenCalledWith(expect.objectContaining({
            changes: { header: { momBirth: "1990-01-01", babyBirth: "2026-07-14" } },
        }));
    });

    it("persists ISO leap-day birthday writes without rewriting them", async () => {
        const source = sourceSnapshot({
            header: { ...sourceSnapshot().header, momBirth: "1990-01-01", babyBirth: "2024-02-29" },
        });
        const harness = createHarness({ source });

        await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {
            changes: { header: { momBirth: "2024-02-29" } },
        });

        expect(harness.repository.createOrResumeDraft).toHaveBeenCalledWith(expect.objectContaining({
            changes: { header: { momBirth: "2024-02-29" } },
        }));
    });

    it.each([
        ["momBirth", "2023-02-29"], // impossible leap day
        ["momBirth", "2026-02-30"], // impossible calendar day
        ["momBirth", "2999-12-31"], // future date
        ["momBirth", "1990-1-1"], // malformed separator shape
        ["momBirth", "19900101"], // eight digits are not an ISO birthday
        ["momBirth", " 1990-01-01"], // padded value must not be trimmed into a valid one
        ["babyBirth", "2023-02-29"],
        ["babyBirth", "2999-12-31"],
    ] as const)("rejects invalid ISO %s=%s with the structured date code", async (key, value) => {
        const harness = createHarness();

        await expect(harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {
            changes: { header: { [key]: value } },
        })).rejects.toMatchObject({ response: { code: "SERVICE_RECORD_HEADER_DATE_INVALID" } });
        expect(harness.repository.createOrResumeDraft).not.toHaveBeenCalled();
    });

    it("keeps legacy six-digit birthday writes valid while ISO writes are introduced", async () => {
        const harness = createHarness();

        await harness.service.updateDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: 1,
            changes: { header: { babyBirth: "260615" } },
        });

        expect(harness.repository.updateDraft).toHaveBeenCalledWith(expect.objectContaining({
            changes: { header: { babyBirth: "260615" } },
        }));
    });

    it("preserves untouched historic header fields on a name-only edit", async () => {
        const harness = createHarness();

        await harness.service.updateDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: 1,
            changes: { header: { momName: "새산모" } },
        });

        expect(harness.repository.updateDraft).toHaveBeenCalledWith(expect.objectContaining({
            changes: { header: { momName: "새산모" } },
        }));
        const call = harness.repository.updateDraft.mock.calls[0]?.[0] as { changes: { header: Record<string, unknown> } };
        expect(Object.keys(call.changes.header)).toEqual(["momName"]);
    });

    it.each([
        ["momName", "김 산모"],
        ["babyName", "김 아기"],
        ["deliveryType", "수압분만"],
    ] as const)("rejects invalid new %s=%s with a structured header code", async (key, value) => {
        const harness = createHarness();

        await expect(harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {
            changes: { header: { [key]: value } },
        })).rejects.toMatchObject({ response: {
            code: key === "deliveryType" ? "SERVICE_RECORD_HEADER_DELIVERY_TYPE_INVALID" : "SERVICE_RECORD_HEADER_NAME_INVALID",
        } });
        expect(harness.repository.createOrResumeDraft).not.toHaveBeenCalled();
    });

    it("keeps blank header values and session-only partial patches compatible", async () => {
        const blankHeaderHarness = createHarness();
        await blankHeaderHarness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {
            changes: { header: { momBirth: "", babyBirth: " ", babyWeight: "" } },
        });
        expect(blankHeaderHarness.repository.createOrResumeDraft).toHaveBeenCalledWith(expect.objectContaining({
            changes: { header: { momBirth: "", babyBirth: "", babyWeight: "" } },
        }));

        const legacySource = sourceSnapshot({
            header: { ...sourceSnapshot().header, babyBirth: "2026-09-01", babyWeight: "Infinity" },
        });
        const sessionOnlyHarness = createHarness({ source: legacySource });
        await sessionOnlyHarness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {
            changes: { sessions: [{ sessionIndex: 1, notes: "회차 메모" }] },
        });
        expect(sessionOnlyHarness.repository.createOrResumeDraft).toHaveBeenCalled();
    });

    it("rejects invalid header updates before the repository update and omits the raw value", async () => {
        const harness = createHarness();

        await expect(harness.service.updateDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: 1,
            changes: { header: { babyBirth: "260230" } },
        })).rejects.toMatchObject({ response: {
            code: "SERVICE_RECORD_HEADER_DATE_INVALID",
            message: expect.not.stringContaining("260230"),
        } });
        expect(harness.repository.updateDraft).not.toHaveBeenCalled();
    });

    it("rejects authority fields, duplicate sessions, and invalid dates before persistence", async () => {
        const harness = createHarness();
        const forbidden = {
            branchId: "attacker-branch",
            sessions: [{ sessionIndex: 1, serviceDate: "2026-02-30" }],
        };

        await expect(harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {
            changes: forbidden as never,
        })).rejects.toMatchObject({
            response: expect.objectContaining({
                code: "VALIDATION_FAILED",
                errors: [expect.objectContaining({
                    pointer: "/changes/branchId",
                    code: "UNEXPECTED_FIELD",
                })],
            }),
        });
        expect(harness.repository.createOrResumeDraft).not.toHaveBeenCalled();

        await expect(harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {
            changes: {
                sessions: [
                    { sessionIndex: 1, serviceDate: "2026-09-01" },
                    { sessionIndex: 1, serviceDate: "2026-09-02" },
                ],
            },
        })).rejects.toMatchObject({
            response: expect.objectContaining({
                code: "VALIDATION_FAILED",
                errors: [expect.objectContaining({
                    pointer: "/changes/sessions",
                    code: "INVALID_VALUE",
                })],
            }),
        });
    });

    it("returns the latest safe draft state as a 409 on stale CAS", async () => {
        const active = draft({ sourceFingerprint: "old-source" });
        const latest = draft({ draftVersion: 2, changes: { header: { momName: "다른 관리자" } } });
        const harness = createHarness({ activeDraft: active });
        harness.repository.updateDraft.mockRejectedValue(new ServiceRecordEditConflictError());
        harness.repository.findDraft.mockResolvedValue(latest);

        const operation = harness.service.updateDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: 1,
            changes: { header: { momName: "내저장" } },
        });
        await expect(operation).rejects.toBeInstanceOf(ConflictException);
        await expect(operation).rejects.toMatchObject({
            response: expect.objectContaining({
                code: "SERVICE_RECORD_WRITE_TARGET_CHANGED",
                outcome: "NOT_APPLIED",
                recovery: { action: "NONE", retry: { mode: "NEVER" } },
                latestDraft: latest,
                sourceChanged: true,
            }),
        });
    });

    it("returns 404 for a draft whose case is not present in the requested branch", async () => {
        const harness = createHarness({ targetDraft: null });
        harness.repository.findDraftById.mockResolvedValue(null);

        await expect(harness.service.updateDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: 1,
            changes: {},
        })).rejects.toBeInstanceOf(NotFoundException);
        expect(harness.repository.updateDraft).not.toHaveBeenCalled();
    });

    it("does not create a draft when the client or case is outside the tenant branch", async () => {
        const harness = createHarness();
        harness.repository.loadSource.mockResolvedValue(null);

        await expect(harness.service.startDraft(BRANCH_ID, 999, ACTOR_ID, {})).rejects.toBeInstanceOf(NotFoundException);
        expect(harness.repository.createOrResumeDraft).not.toHaveBeenCalled();

        await expect(harness.service.getDraft(BRANCH_ID, CLIENT_ID)).rejects.toBeInstanceOf(NotFoundException);
        expect(harness.repository.findActiveDraft).not.toHaveBeenCalled();
    });

    it("rejects editing a session target when canonical and legacy rows are ambiguous", async () => {
        const baseSource = sourceSnapshot();
        const ambiguousSource = sourceSnapshot({
            sessions: [
                baseSource.sessions[0],
                {
                    ...baseSource.sessions[0]!,
                    id: "day-legacy-1",
                    sourceRowId: "day-legacy-1",
                    rawCaseSessionIndex: null,
                    sessionIndex: 1,
                    ambiguous: true,
                    serviceDate: "2026-09-02",
                    answers: { breast: ["울혈"] },
                },
            ],
        });
        const harness = createHarness({ source: ambiguousSource });

        await expect(harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {
            changes: { sessions: [{ sessionIndex: 1, notes: "수정" }] },
        })).rejects.toMatchObject({
            response: expect.objectContaining({
                code: "VALIDATION_FAILED",
                errors: [expect.objectContaining({
                    pointer: "/changes/sessions",
                    code: "INVALID_VALUE",
                })],
            }),
        });
        expect(harness.repository.createOrResumeDraft).not.toHaveBeenCalled();
    });

    it("rechecks the linked client branch when a draft resolves by case id", async () => {
        const harness = createHarness();
        harness.repository.loadSource.mockResolvedValue(null);

        await expect(harness.service.updateDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: 1,
            changes: { header: { momName: "수정" } },
        })).rejects.toBeInstanceOf(NotFoundException);
        expect(harness.repository.updateDraft).not.toHaveBeenCalled();
    });

    it("builds a read-only preview from the full authoritative planned vector", async () => {
        const harness = createHarness({ source: previewSourceSnapshot() });
        const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
        if (!started.draft) throw new Error("expected a draft");
        const activeDraft = {
            ...started.draft,
            changes: { sessions: [{ sessionIndex: 2, notes: "수정" }] },
        };
        const atomicRepository = harness.repository as typeof harness.repository & { loadDraftWithSource: jest.Mock };
        atomicRepository.loadDraftWithSource = jest.fn().mockResolvedValue({
            draft: activeDraft,
            source: previewSourceSnapshot(),
        });
        harness.repository.findDraftById.mockResolvedValue(activeDraft);

        const result = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
        });

        expect(result.previewId).toMatch(/^srp_[a-f0-9]{64}$/);
        expect(result.draftId).toBe(DRAFT_ID);
        expect(result.draftVersion).toBe(1);
        expect(result.requiredSessionCount).toBe(3);
        expect(result.before.sessions).toHaveLength(3);
        expect(result.after.sessions).toHaveLength(3);
        expect(result.contentChanges.changedSessionIndexes).toEqual([2]);
        expect(result.blockingReasons).toEqual([]);
        expect(harness.repository.updateDraft).not.toHaveBeenCalled();
        expect(atomicRepository.loadDraftWithSource).toHaveBeenCalledWith(BRANCH_ID, DRAFT_ID);
        expect(harness.repository.findDraftById).not.toHaveBeenCalled();
        expect(harness.repository.loadSource).toHaveBeenCalledTimes(1);
    });

    it("merges sparse session answer patches into the immutable confirmation row", async () => {
        const source = previewSourceSnapshot();
        source.sessions[0] = {
            ...source.sessions[0]!,
            answers: {
                perineum: ["이상없음"],
                breast: ["울혈"],
            },
        };
        const harness = createHarness({ source });
        const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
        if (!started.draft) throw new Error("expected a draft");
        const activeDraft = {
            ...started.draft,
            changes: {
                sessions: [{
                    sessionIndex: 1,
                    answers: { breast: ["이상없음"] },
                }],
            },
        };
        harness.repository.findDraftById.mockResolvedValue(activeDraft);
        harness.repository.loadSource.mockResolvedValue(source);
        const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
        });
        harness.repository.confirmDraft.mockResolvedValue({
            status: "confirmed" as const,
            caseId: CASE_ID,
            clientId: CLIENT_ID,
            draftId: DRAFT_ID,
            draftVersion: 2,
            caseVersion: 8,
            revisionId: "55555555-5555-4555-8555-555555555555",
            revisionNumber: 1,
            documentStatus: "capability_unverified" as const,
            confirmedAt: "2026-09-08T01:02:03.000Z",
        });

        await harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
            previewId: preview.previewId,
            idempotencyKey: "11111111-1111-4111-8111-111111111111",
        });

        const input = harness.repository.confirmDraft.mock.calls.at(-1)?.[0] as {
            prepare: (snapshot: { draft: typeof activeDraft; source: ServiceRecordEditSource }) => unknown;
        };
        const plan = input.prepare({ draft: activeDraft, source }) as ServiceRecordEditConfirmPlan;
        const bytesHash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
        // Pinned against this pre-existing fixture before introducing beforeSnapshot.
        expect({
            revisionPayload: bytesHash(plan.revision?.payload),
            revisionFingerprint: plan.documentJob?.payloadFingerprint,
            documentJobPayload: bytesHash(plan.documentJob?.payload),
            contractImmutableInput: bytesHash(plan.contractOperation?.immutableInput),
            receiptImmutableInput: bytesHash(plan.receiptOperation?.immutableInput),
        }).toEqual({
            contractImmutableInput: "17522468ae55ca34c4a75644631d5def376e3ba6d17023965d28ee86f0974602",
            documentJobPayload: "a2a5a37767da82212f44ecb021f3c0f05cc7447e48fcb54a16c4b2ae48c41292",
            receiptImmutableInput: "7938134c25809346905c0be4772af31ec247830138aa11310e0b0c82edb7e5f1",
            revisionFingerprint: "4f5a18231965c321cbfa2136e70b3902abd48da3a09fb574f7a63eecea5cae07",
            revisionPayload: "4f5a18231965c321cbfa2136e70b3902abd48da3a09fb574f7a63eecea5cae07",
        });
        expect(plan.revision?.beforeSnapshot).toEqual({
            snapshotVersion: 1,
            startDate: source.startDate,
            endDate: source.endDate,
            header: source.header,
            plannedSessions: preview.before.sessions,
            sessions: source.sessions.map((session) => ({
                sessionIndex: session.sessionIndex,
                serviceDate: session.serviceDate,
                answers: session.answers,
                etcService: session.etcService,
                notes: session.notes,
                paymentConfirmed: session.paymentConfirmed,
                employeeId: session.employeeId,
                employeeNameSnapshot: session.employeeNameSnapshot,
                clientSignatureFingerprint: serviceRecordSignatureFingerprint(session.clientSignature),
            })),
        });
        expect(JSON.stringify(plan.revision?.beforeSnapshot)).not.toContain("data:image");
        expect(plan.sessions[0]?.answers).toEqual({
            perineum: ["이상없음"],
            breast: ["이상없음"],
        });
        expect(plan.revision?.payload).toEqual(expect.objectContaining({
            sessions: expect.arrayContaining([
                expect.objectContaining({
                    sourceRowId: "day-1",
                    answers: {
                        perineum: ["이상없음"],
                        breast: ["이상없음"],
                    },
                }),
            ]),
        }));
    });

    it("treats a sparse answer patch that preserves the effective answers as a preview and confirm no-op", async () => {
        const source = previewSourceSnapshot();
        source.sessions[0] = {
            ...source.sessions[0]!,
            answers: {
                perineum: ["이상없음"],
                breast: ["울혈"],
            },
        };
        const harness = createHarness({ source });
        const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
        if (!started.draft) throw new Error("expected a draft");
        const activeDraft = {
            ...started.draft,
            changes: {
                sessions: [{
                    sessionIndex: 1,
                    answers: { breast: ["울혈"] },
                }],
            },
        };
        harness.repository.findDraftById.mockResolvedValue(activeDraft);
        harness.repository.loadSource.mockResolvedValue(source);
        const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
        });

        expect(preview.contentChanges.changedSessionIndexes).toEqual([]);

        harness.repository.confirmDraft.mockResolvedValue({
            status: "no_changes" as const,
            caseId: CASE_ID,
            clientId: CLIENT_ID,
            draftId: DRAFT_ID,
            draftVersion: 1,
            caseVersion: 7,
            revisionId: null,
            revisionNumber: null,
            documentStatus: "capability_unverified" as const,
            confirmedAt: "2026-09-08T01:02:03.000Z",
        });
        await harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
            previewId: preview.previewId,
            idempotencyKey: "66666666-6666-4666-8666-666666666666",
        });

        const input = harness.repository.confirmDraft.mock.calls.at(-1)?.[0] as {
            prepare: (snapshot: { draft: typeof activeDraft; source: ServiceRecordEditSource }) => unknown;
        };
        const plan = input.prepare({ draft: activeDraft, source }) as {
            status: "confirmed" | "no_changes";
            sessions: Array<Record<string, unknown>>;
            revision: unknown;
            documentJob: unknown;
        };
        expect(plan.status).toBe("no_changes");
        expect(plan.sessions[0]?.["answers"]).toEqual({
            perineum: ["이상없음"],
            breast: ["울혈"],
        });
        expect(plan.revision).toBeNull();
        expect(plan.documentJob).toBeNull();
    });

    it("plans explicit future content with canonical provenance in the immutable revision", async () => {
        const source = previewSourceSnapshot();
        const harness = createHarness({ source });
        const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
        if (!started.draft) throw new Error("expected a draft");
        const activeDraft = {
            ...started.draft,
            changes: { sessions: [{ sessionIndex: 2, answers: {}, notes: "관리자 미래 메모" }] },
        };
        harness.repository.findDraftById.mockResolvedValue(activeDraft);
        harness.repository.loadSource.mockResolvedValue(source);
        const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
        });
        const response = {
            status: "confirmed" as const,
            caseId: CASE_ID,
            clientId: CLIENT_ID,
            draftId: DRAFT_ID,
            draftVersion: 2,
            caseVersion: 8,
            revisionId: "55555555-5555-4555-8555-555555555555",
            revisionNumber: 1,
            documentStatus: "capability_unverified" as const,
            confirmedAt: "2026-09-08T01:02:03.000Z",
        };
        harness.repository.confirmDraft.mockResolvedValue(response);

        await harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
            previewId: preview.previewId,
            idempotencyKey: "11111111-1111-4111-8111-111111111111",
        });

        const input = harness.repository.confirmDraft.mock.calls.at(-1)?.[0] as {
            prepare: (snapshot: { draft: typeof activeDraft; source: ServiceRecordEditSource }) => unknown;
        };
        const plan = input.prepare({ draft: activeDraft, source }) as {
            status: "confirmed" | "no_changes";
            sessions: Array<Record<string, unknown>>;
            newSessions: Array<Record<string, unknown>>;
            revision: { payload: Record<string, unknown> } | null;
        };
        expect(plan.status).toBe("confirmed");
        expect(plan.sessions).toHaveLength(1);
        expect(plan.newSessions).toHaveLength(1);
        const future = plan.newSessions[0]!;
        expect(future).toMatchObject({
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
        });
        expect(future["sourceRowId"]).toEqual(expect.stringMatching(UUID_PATTERN));
        expect(plan.revision?.payload).toEqual(expect.objectContaining({
            completeness: "partial",
            sessions: expect.arrayContaining([
                expect.objectContaining({
                    sourceRowId: future["sourceRowId"],
                    sessionIndex: 2,
                    notes: "관리자 미래 메모",
                    locked: false,
                    submittedAt: null,
                    clientSignature: null,
                    clientSignedAt: null,
                    employeeId: 9,
                    scheduleId: 55,
                    formVersion: 3,
                }),
            ]),
            newSessions: expect.arrayContaining([
                expect.objectContaining({
                    sourceRowId: future["sourceRowId"],
                    sessionIndex: 2,
                    notes: "관리자 미래 메모",
                }),
            ]),
        }));
    });

    it("builds observed contract date fields on the real confirm-planner path", async () => {
        const source = previewSourceSnapshot();
        source.documentScope = {
            evidence: "observed",
            serviceRecordSnapshot: {
                documentIds: [],
                snapshotVersion: null,
                chunks: [],
            },
            currentRevision: { id: null, revisionNumber: null, formVersion: null },
            form: { version: source.formVersion },
            contract: { currentDocumentId: "contract-document-1", stage: "in_progress" },
            receipt: {
                evidence: "observed",
                eformsignDocId: null,
                tokenIds: [],
                sourceDocumentId: "contract-document-1",
            },
        };
        const harness = createHarness({ source });
        const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
        if (!started.draft) throw new Error("expected a draft");
        const activeDraft = {
            ...started.draft,
            changes: { sessions: [{ sessionIndex: 3, serviceDate: "2026-09-04" }] },
        };
        harness.repository.findDraftById.mockResolvedValue(activeDraft);
        harness.repository.loadSource.mockResolvedValue(source);
        const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
        });
        harness.repository.confirmDraft.mockResolvedValue({
            status: "confirmed" as const,
            caseId: CASE_ID,
            clientId: CLIENT_ID,
            draftId: DRAFT_ID,
            draftVersion: 2,
            caseVersion: 8,
            revisionId: "55555555-5555-4555-8555-555555555555",
            revisionNumber: 1,
            documentStatus: "capability_unverified" as const,
            confirmedAt: "2026-09-08T01:02:03.000Z",
        });

        await harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
            previewId: preview.previewId,
            idempotencyKey: "11111111-1111-4111-8111-111111111111",
        });

        const input = harness.repository.confirmDraft.mock.calls.at(-1)?.[0] as {
            prepare: (snapshot: {
                draft: typeof activeDraft;
                source: ServiceRecordEditSource;
                revisionFactsSource?: ServiceRecordEditRevisionFactsSource;
            }) => unknown;
        };
        const plan = input.prepare({
            draft: activeDraft,
            source,
            revisionFactsSource: observedRevisionFactsSource(),
        }) as {
            contractOperation: {
                status: string;
                immutableInput: Record<string, unknown>;
            } | null;
        };
        expect(plan.contractOperation?.status).toBe("pending");
        expect(plan.contractOperation?.immutableInput).toEqual(expect.objectContaining({
            target: expect.objectContaining({
                startDate: "2026-09-01",
                endDate: "2026-09-04",
                receiptPeriod: "2026-09-01~2026-09-04",
                fields: {
                    "계약 시작일": "2026-09-01",
                    "계약 종료일": "2026-09-04",
                    "서비스 기간": "20260901 ~ 20260904",
                },
            }),
        }));
        const immutableInput = plan.contractOperation?.immutableInput;
        const target = immutableInput?.["target"] as Record<string, unknown> | undefined;
        expect(target?.["fields"]).not.toHaveProperty("본인부담금 수령일");
        expect(target?.["fields"]).not.toHaveProperty("본인부담금");
    });

    it.each([
        ["session-index-only", { sessions: [{ sessionIndex: 2 }] }],
        ["date-only", { sessions: [{ sessionIndex: 2, serviceDate: "2026-09-02" }] }],
        ["blank-note", { sessions: [{ sessionIndex: 2, notes: "" }] }],
    ])("keeps an ineffective future patch a no-op (%s)", async (_label, changes) => {
        const source = previewSourceSnapshot();
        const harness = createHarness({ source });
        const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
        if (!started.draft) throw new Error("expected a draft");
        const activeDraft = { ...started.draft, changes };
        harness.repository.findDraftById.mockResolvedValue(activeDraft);
        harness.repository.loadSource.mockResolvedValue(source);
        const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
        });
        harness.repository.confirmDraft.mockResolvedValue({
            status: "confirmed" as const,
            caseId: CASE_ID,
            clientId: CLIENT_ID,
            draftId: DRAFT_ID,
            draftVersion: 2,
            caseVersion: 8,
            revisionId: "55555555-5555-4555-8555-555555555555",
            revisionNumber: 1,
            documentStatus: "capability_unverified" as const,
            confirmedAt: "2026-09-08T01:02:03.000Z",
        });
        await harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
            previewId: preview.previewId,
            idempotencyKey: "11111111-1111-4111-8111-111111111111",
        });
        const input = harness.repository.confirmDraft.mock.calls.at(-1)?.[0] as {
            prepare: (snapshot: { draft: typeof activeDraft; source: ServiceRecordEditSource }) => unknown;
        };
        const plan = input.prepare({ draft: activeDraft, source }) as {
            status: "confirmed" | "no_changes";
            newSessions: Array<Record<string, unknown>>;
            revision: unknown;
        };
        expect(plan.status).toBe("no_changes");
        expect(plan.newSessions).toEqual([]);
        expect(plan.revision).toBeNull();
    });

    it("keeps an explicit blank content clear in the durable revision payload", async () => {
        const source = previewSourceSnapshot();
        source.sessions[0] = { ...source.sessions[0]!, notes: "기존 메모" };
        const harness = createHarness({ source });
        const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
        if (!started.draft) throw new Error("expected a draft");
        const activeDraft = {
            ...started.draft,
            changes: { sessions: [{ sessionIndex: 1, notes: "" }] },
        };
        harness.repository.findDraftById.mockResolvedValue(activeDraft);
        harness.repository.loadSource.mockResolvedValue(source);
        const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
        });
        harness.repository.confirmDraft.mockResolvedValue({
            status: "confirmed" as const,
            caseId: CASE_ID,
            clientId: CLIENT_ID,
            draftId: DRAFT_ID,
            draftVersion: 2,
            caseVersion: 8,
            revisionId: "55555555-5555-4555-8555-555555555555",
            revisionNumber: 1,
            documentStatus: "capability_unverified" as const,
            confirmedAt: "2026-09-08T01:02:03.000Z",
        });
        await harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
            previewId: preview.previewId,
            idempotencyKey: "11111111-1111-4111-8111-111111111111",
        });
        const input = harness.repository.confirmDraft.mock.calls.at(-1)?.[0] as {
            prepare: (snapshot: { draft: typeof activeDraft; source: ServiceRecordEditSource }) => unknown;
        };
        const plan = input.prepare({ draft: activeDraft, source }) as {
            sessions: Array<Record<string, unknown>>;
            revision: { payload: Record<string, unknown> } | null;
        };
        expect(plan.sessions).toEqual([expect.objectContaining({ sourceRowId: "day-1", notes: "" })]);
        expect(plan.revision?.payload).toEqual(expect.objectContaining({
            sessions: expect.arrayContaining([
                expect.objectContaining({ sourceRowId: "day-1", notes: "" }),
            ]),
        }));
    });

    it("fails closed when future content lacks canonical employee ownership", async () => {
        const source = previewSourceSnapshot();
        source.assignments = [{
            ...source.assignments[0]!,
            employeeName: null,
            primaryEmployeeName: null,
        }];
        const harness = createHarness({ source });
        const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
        if (!started.draft) throw new Error("expected a draft");
        const activeDraft = {
            ...started.draft,
            changes: { sessions: [{ sessionIndex: 2, notes: "관리자 미래 메모" }] },
        };
        harness.repository.findDraftById.mockResolvedValue(activeDraft);
        harness.repository.loadSource.mockResolvedValue(source);
        const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
        });
        harness.repository.confirmDraft.mockResolvedValue({
            status: "confirmed" as const,
            caseId: CASE_ID,
            clientId: CLIENT_ID,
            draftId: DRAFT_ID,
            draftVersion: 2,
            caseVersion: 8,
            revisionId: "55555555-5555-4555-8555-555555555555",
            revisionNumber: 1,
            documentStatus: "capability_unverified" as const,
            confirmedAt: "2026-09-08T01:02:03.000Z",
        });
        await harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
            previewId: preview.previewId,
            idempotencyKey: "11111111-1111-4111-8111-111111111111",
        });
        const input = harness.repository.confirmDraft.mock.calls.at(-1)?.[0] as {
            prepare: (snapshot: { draft: typeof activeDraft; source: ServiceRecordEditSource }) => unknown;
        };
        expect(() => input.prepare({ draft: activeDraft, source })).toThrow(ConflictException);
        expect(() => input.prepare({ draft: activeDraft, source })).toThrow(
            expect.objectContaining({ response: expect.objectContaining({
                code: "REQUEST_CONFLICT",
                outcome: "NOT_APPLIED",
            }) }),
        );
    });

    it("binds signature and document metadata into the preview identifier", async () => {
        const source = previewSourceSnapshot();
        source.signatureMetadata = {
            treatment: "preserve_existing",
            evidence: "observed",
            sessions: [{
                sessionIndex: 1,
                hasSignature: true,
                signedAt: "2026-09-01T03:00:00.000Z",
                submittedAt: "2026-09-01T04:00:00.000Z",
            }],
        };
        source.documentScope = {
            evidence: "observed",
            serviceRecordSnapshot: {
                documentIds: ["snapshot-doc-1"],
                snapshotVersion: 3,
                chunks: [{ documentId: "snapshot-doc-1", snapshotVersion: 3, snapshotChunkIndex: 0 }],
            },
            currentRevision: { id: "revision-1", revisionNumber: 2, formVersion: 3 },
            form: { version: 3 },
            contract: { currentDocumentId: "contract-doc-1", stage: "in_progress" },
        };
        const harness = createHarness({ source });
        const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
        if (!started.draft) throw new Error("expected a draft");
        expect(harness.repository.createOrResumeDraft).toHaveBeenCalledWith(expect.objectContaining({
            sourceSnapshot: expect.objectContaining({
                signatureMetadata: source.signatureMetadata,
                documentScope: source.documentScope,
            }),
        }));
        const activeDraft = { ...started.draft, changes: {} };
        const atomicRepository = harness.repository as typeof harness.repository & { loadDraftWithSource: jest.Mock };
        atomicRepository.loadDraftWithSource = jest.fn().mockResolvedValue({ draft: activeDraft, source });

        const result = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
        });

        expect(result.signatureMetadata).toEqual(source.signatureMetadata);
        expect(result.documentScope).toEqual(source.documentScope);
        expect(result.previewId).toMatch(/^srp_[a-f0-9]{64}$/);
        const changed = { ...source, documentScope: {
            ...source.documentScope,
            contract: { currentDocumentId: "contract-doc-2", stage: "completed" as const },
        } };
        const changedHarness = createHarness({ source: changed });
        const changedStarted = await changedHarness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
        if (!changedStarted.draft) throw new Error("expected a changed draft");
        const changedDraft = { ...changedStarted.draft, changes: {} };
        const changedAtomicRepository = changedHarness.repository as typeof changedHarness.repository & { loadDraftWithSource: jest.Mock };
        changedAtomicRepository.loadDraftWithSource = jest.fn().mockResolvedValue({ draft: changedDraft, source: changed });
        const changedPreview = await changedHarness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: changedDraft.draftVersion,
        });
        expect(changedPreview.previewId).not.toBe(result.previewId);
    });

    it("binds a preview to the current source fingerprint and rejects stale drafts", async () => {
        const changedSource = previewSourceSnapshot();
        const harness = createHarness({
            source: changedSource,
            targetDraft: draft({ sourceFingerprint: "old-source" }),
        });

        await expect(harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: 1,
        })).rejects.toMatchObject({
            response: expect.objectContaining({
                code: "SERVICE_RECORD_WRITE_TARGET_CHANGED",
                sourceChanged: true,
            }),
        });

        const stale = createHarness({
            source: changedSource,
            targetDraft: draft({ draftVersion: 1 }),
        });
        stale.repository.findDraft.mockResolvedValue(draft({ draftVersion: 2 }));
        await expect(stale.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: 2,
        })).rejects.toMatchObject({
            response: expect.objectContaining({ code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" }),
        });
    });

    it("uses the latest lifecycle-only case version without rebasing a matching draft", async () => {
        const original = previewSourceSnapshot();
        const harness = createHarness({ source: original });
        const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
        if (!started.draft) throw new Error("expected a draft");
        harness.repository.findDraftById.mockResolvedValue(started.draft);
        harness.repository.loadSource.mockResolvedValue({ ...original, caseVersion: original.caseVersion + 1 });

        const result = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: started.draft.draftVersion,
        });

        expect(result.sourceCaseVersion).toBe(original.caseVersion + 1);
        expect(result.blockingReasons).toEqual([]);
    });

    it("captures complete signed provenance and marks incomplete sources partial", async () => {
        const source = completeSourceSnapshot();
        const harness = createHarness({ source });
        const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
        if (!started.draft) throw new Error("expected a draft");
        const activeDraft = { ...started.draft, changes: { header: { momName: "수정 산모" } } };
        harness.repository.findDraftById.mockResolvedValue(activeDraft);
        harness.repository.loadSource.mockResolvedValue(source);
        const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
        });
        const response = {
            status: "confirmed" as const,
            caseId: CASE_ID,
            clientId: CLIENT_ID,
            draftId: DRAFT_ID,
            draftVersion: 2,
            caseVersion: 8,
            revisionId: "55555555-5555-4555-8555-555555555555",
            revisionNumber: 1,
            documentStatus: "capability_unverified" as const,
            confirmedAt: "2026-09-08T01:02:03.000Z",
        };
        harness.repository.confirmDraft.mockResolvedValue(response);
        await harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
            previewId: preview.previewId,
            idempotencyKey: "11111111-1111-4111-8111-111111111111",
        });
        const input = harness.repository.confirmDraft.mock.calls.at(-1)?.[0] as {
            prepare: (snapshot: { draft: typeof activeDraft; source: ServiceRecordEditSource }) => unknown;
        };
        const plan = input.prepare({ draft: activeDraft, source });
        if (!plan || typeof plan !== "object") throw new Error("expected confirmation plan");
        const typedPlan = plan as {
            documentJob: { payload: Record<string, unknown> } | null;
            revision: { payload: Record<string, unknown> } | null;
            documentStatus: string;
        };
        expect(typedPlan.documentStatus).toBe("capability_unverified");
        expect(typedPlan.documentJob?.payload["completeness"]).toBe("complete");
        expect(typedPlan.revision?.payload).toEqual(expect.objectContaining({
            completeness: "complete",
            caseLifecycle: expect.objectContaining({ status: "READY_TO_FINALIZE" }),
            sessions: expect.arrayContaining([
                expect.objectContaining({
                    clientSignature: "data:image/png;base64,aGVsbG8=",
                    employeeNameSnapshot: "제공자",
                    momApproval: "approved",
                    locked: true,
                    submittedAt: "2026-09-01T04:00:00.000Z",
                }),
            ]),
        }));

        const incompleteSource = {
            ...source,
            sessions: source.sessions.slice(0, 2),
        };
        const incompleteHarness = createHarness({ source: incompleteSource });
        const incompleteStarted = await incompleteHarness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
        if (!incompleteStarted.draft) throw new Error("expected an incomplete draft");
        const incompleteDraft = { ...incompleteStarted.draft, changes: { header: { momName: "수정 산모" } } };
        incompleteHarness.repository.findDraftById.mockResolvedValue(incompleteDraft);
        incompleteHarness.repository.loadSource.mockResolvedValue(incompleteSource);
        const incompletePreview = await incompleteHarness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: incompleteDraft.draftVersion,
        });
        incompleteHarness.repository.confirmDraft.mockResolvedValue(response);
        await incompleteHarness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: incompleteDraft.draftVersion,
            previewId: incompletePreview.previewId,
            idempotencyKey: "22222222-2222-4222-8222-222222222222",
        });
        const incompleteInput = incompleteHarness.repository.confirmDraft.mock.calls.at(-1)?.[0] as {
            prepare: (snapshot: { draft: typeof incompleteDraft; source: ServiceRecordEditSource }) => unknown;
        };
        const incompletePlan = incompleteInput.prepare({ draft: incompleteDraft, source: incompleteSource }) as {
            documentJob: { payload: Record<string, unknown> } | null;
            documentStatus: string;
        };
        expect(incompletePlan.documentStatus).toBe("waiting_for_completion");
        expect(incompletePlan.documentJob?.payload["completeness"]).toBe("partial");
    });

    it("marks a complete source partial when the effective edited header is incomplete", async () => {
        const source = completeSourceSnapshot();
        const harness = createHarness({ source });
        const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
        if (!started.draft) throw new Error("expected a draft");
        const activeDraft = {
            ...started.draft,
            changes: { header: { momName: "" } },
        };
        harness.repository.findDraftById.mockResolvedValue(activeDraft);
        harness.repository.loadSource.mockResolvedValue(source);
        const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
        });
        harness.repository.confirmDraft.mockResolvedValue({
            status: "confirmed" as const,
            caseId: CASE_ID,
            clientId: CLIENT_ID,
            draftId: DRAFT_ID,
            draftVersion: 2,
            caseVersion: 8,
            revisionId: "55555555-5555-4555-8555-555555555555",
            revisionNumber: 1,
            documentStatus: "capability_unverified" as const,
            confirmedAt: "2026-09-08T01:02:03.000Z",
        });
        await harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
            previewId: preview.previewId,
            idempotencyKey: "77777777-7777-4777-8777-777777777777",
        });

        const input = harness.repository.confirmDraft.mock.calls.at(-1)?.[0] as {
            prepare: (snapshot: { draft: typeof activeDraft; source: ServiceRecordEditSource }) => unknown;
        };
        const plan = input.prepare({ draft: activeDraft, source }) as {
            header: Record<string, unknown>;
            documentStatus: string;
            documentJob: { payload: Record<string, unknown> } | null;
            revision: { payload: Record<string, unknown> } | null;
        };
        expect(plan.header["momName"]).toBe("");
        expect(plan.documentStatus).toBe("waiting_for_completion");
        expect(plan.documentJob?.payload["completeness"]).toBe("partial");
        expect(plan.revision?.payload["completeness"]).toBe("partial");
    });

    it("keeps valid ISO header birthdays through preview and the confirmation plan", async () => {
        const source = completeSourceSnapshot();
        source.header = {
            ...source.header,
            momBirth: "1990-01-01", // already ISO (earlier ISO save)
            babyBirth: "260615", // untouched historic six-digit value
        };
        const harness = createHarness({ source });
        const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {
            changes: { header: { babyBirth: "2026-07-14" } },
        });
        if (!started.draft) throw new Error("expected a draft");
        const activeDraft = started.draft;
        harness.repository.findDraftById.mockResolvedValue(activeDraft);
        harness.repository.loadSource.mockResolvedValue(source);
        const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
        });
        expect(preview.blockingReasons).toEqual([]);
        harness.repository.confirmDraft.mockResolvedValue({
            status: "confirmed" as const,
            caseId: CASE_ID,
            clientId: CLIENT_ID,
            draftId: DRAFT_ID,
            draftVersion: 2,
            caseVersion: 8,
            revisionId: "55555555-5555-4555-8555-555555555555",
            revisionNumber: 1,
            documentStatus: "capability_unverified" as const,
            confirmedAt: "2026-09-08T01:02:03.000Z",
        });
        await harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
            previewId: preview.previewId,
            idempotencyKey: "77777777-7777-4777-8777-777777777777",
        });

        const input = harness.repository.confirmDraft.mock.calls.at(-1)?.[0] as {
            prepare: (snapshot: { draft: typeof activeDraft; source: ServiceRecordEditSource }) => unknown;
        };
        const plan = input.prepare({ draft: activeDraft, source }) as {
            header: Record<string, unknown>;
            revision: { payload: Record<string, unknown> } | null;
        };
        // The saved record's header carries the exact ISO values — no rewrite
        // of the edited field and no conversion of the historic six-digit one.
        expect(plan.header["momBirth"]).toBe("1990-01-01");
        expect(plan.header["babyBirth"]).toBe("2026-07-14");
    });

    it("forwards the server preview and idempotency contract to the repository", async () => {
        const harness = createHarness();
        const response = {
            status: "confirmed" as const,
            caseId: CASE_ID,
            clientId: CLIENT_ID,
            draftId: DRAFT_ID,
            draftVersion: 2,
            caseVersion: 8,
            revisionId: "55555555-5555-4555-8555-555555555555",
            revisionNumber: 1,
            documentStatus: "capability_unverified" as const,
            confirmedAt: "2026-09-08T01:02:03.000Z",
        };
        harness.repository.confirmDraft.mockResolvedValue(response);

        await expect(harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: 1,
            previewId: `srp_${"a".repeat(64)}`,
            idempotencyKey: "11111111-1111-4111-8111-111111111111",
        })).resolves.toEqual(response);

        expect(harness.repository.confirmDraft).toHaveBeenCalledWith(expect.objectContaining({
            branchId: BRANCH_ID,
            draftId: DRAFT_ID,
            expectedDraftVersion: 1,
            previewId: `srp_${"a".repeat(64)}`,
            idempotencyKey: "11111111-1111-4111-8111-111111111111",
            actorUserId: ACTOR_ID,
            requestFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
            prepare: expect.any(Function),
        }));
    });

    it("rejects a forged confirmation identifier before opening the repository boundary", async () => {
        const harness = createHarness();

        await expect(harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: 1,
            previewId: "preview-from-client",
            idempotencyKey: "11111111-1111-4111-8111-111111111111",
        })).rejects.toBeInstanceOf(BadRequestException);
        expect(harness.repository.confirmDraft).not.toHaveBeenCalled();
    });

    describe("confirm guard reason and case-changed event", () => {
        const confirmDto = {
            expectedDraftVersion: 1,
            previewId: `srp_${"a".repeat(64)}`,
            idempotencyKey: "11111111-1111-4111-8111-111111111111",
        };
        const confirmed = {
            status: "confirmed" as const,
            caseId: CASE_ID,
            clientId: CLIENT_ID,
            draftId: DRAFT_ID,
            draftVersion: 2,
            caseVersion: 9,
            revisionId: "55555555-5555-4555-8555-555555555555",
            revisionNumber: 2,
            documentStatus: "capability_unverified" as const,
            confirmedAt: "2026-09-08T01:02:03.000Z",
        };

        describe("transaction timings", () => {
            let warn: jest.SpyInstance;
            let logError: jest.SpyInstance;
            let record: jest.SpyInstance;
            let now: number;

            beforeEach(() => {
                now = 100;
                jest.spyOn(performance, "now").mockImplementation(() => now);
                warn = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
                logError = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
                record = jest.spyOn(serviceRecordSentry, "recordPrismaTransactionStages");
            });

            afterEach(() => jest.restoreAllMocks());

            it.each([
                { elapsedMs: 3000, slow: true },
                { elapsedMs: 2999.8, slow: false },
            ])("logs only slow successes ($elapsedMs ms)", async ({ elapsedMs, slow }) => {
                const harness = createHarness();
                harness.repository.confirmDraft.mockImplementation(async ({ onStage }: ServiceRecordEditConfirmInput) => {
                    now += 1.7;
                    onStage?.("draft-found");
                    now = 100 + elapsedMs;
                    return confirmed;
                });

                await expect(harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, confirmDto)).resolves.toBe(confirmed);
                expect(warn).toHaveBeenCalledTimes(slow ? 1 : 0);
                if (slow) {
                    expect(warn).toHaveBeenCalledWith({
                        event: "service_record_confirm_slow", draftId: DRAFT_ID, totalMs: 3000, stages: { "draft-found": 2 },
                    });
                }
                expect(logError).not.toHaveBeenCalled();
                expect(record).not.toHaveBeenCalled();
            });

            it.each([
                {
                    errorCode: "P2028",
                    errorName: "PrismaClientKnownRequestError",
                    makeError: () => new Prisma.PrismaClientKnownRequestError("private P2028 message", { code: "P2028", clientVersion: "6.19.1" }),
                },
                {
                    errorCode: "P2034",
                    errorName: "PrismaClientKnownRequestError",
                    makeError: () => new Prisma.PrismaClientKnownRequestError("private P2034 message", { code: "P2034", clientVersion: "6.19.1" }),
                },
                {
                    errorCode: null,
                    errorName: "Error",
                    makeError: () => new Error("private plain error message"),
                },
                {
                    errorCode: "SERVICE_RECORD_EDIT_CONFLICT",
                    errorName: "ServiceRecordEditConflictError",
                    makeError: () => new ServiceRecordEditConflictError("private conflict message"),
                },
                {
                    errorCode: null,
                    errorName: "non-error",
                    makeError: () => "private non-error message",
                },
            ].flatMap((entry) => [5000, 2999].map((elapsedMs) => ({ ...entry, elapsedMs }))))(
                "records $errorName ($errorCode) failures after $elapsedMs ms", async ({ errorCode, errorName, makeError, elapsedMs }) => {
                const harness = createHarness();
                const error = makeError();
                harness.repository.confirmDraft.mockImplementation(async ({ onStage }: ServiceRecordEditConfirmInput) => {
                    now = 104.7;
                    onStage?.("draft-found");
                    now = 100 + elapsedMs - 500.8;
                    onStage?.("rows-written");
                    now = 100 + elapsedMs;
                    throw error;
                });

                const confirming = harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, confirmDto);
                if (error instanceof ServiceRecordEditConflictError) {
                    await expect(confirming).rejects.toBeInstanceOf(ConflictException);
                    await expect(confirming).rejects.toMatchObject({ response: { code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" } });
                } else {
                    await expect(confirming).rejects.toBe(error);
                }
                const stages = { "draft-found": 5, "rows-written": elapsedMs - 501 };
                expect(isPrismaTransactionBudgetExceeded(error)).toBe(errorCode === "P2028");
                if (errorCode === "P2028") {
                    expect(warn.mock.calls).toEqual([]);
                    expect(logError.mock.calls).toEqual([[{
                        event: "service_record_confirm_transaction_closed", draftId: DRAFT_ID, totalMs: elapsedMs, stages,
                    }]]);
                    expect(record.mock.calls).toEqual([[error, { ...stages, totalMs: elapsedMs }]]);
                    expect(record.mock.calls[0]?.[0]).toBe(error);
                } else {
                    expect(warn.mock.calls).toEqual(elapsedMs === 5000 ? [[{
                        event: "service_record_confirm_slow_failure",
                        draftId: DRAFT_ID,
                        totalMs: 5000,
                        stages,
                        errorName,
                        errorCode,
                    }]] : []);
                    expect(logError.mock.calls).toEqual([]);
                    expect(record.mock.calls).toEqual([]);
                }
                expect(JSON.stringify([warn.mock.calls, logError.mock.calls]))
                    .not.toContain(error instanceof Error ? error.message : error);
            });
        });

        it("names the blocking operation in the 409 body without changing the problem code", async () => {
            const harness = createHarness();
            harness.repository.confirmDraft.mockRejectedValue(new ServiceRecordRevisionOperationUnresolvedError(
                "A revision document operation is unresolved",
                "contract_period",
                "processing",
                null,
            ));

            const error = await harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, confirmDto)
                .catch((caught: unknown) => caught);

            expect(error).toBeInstanceOf(ConflictException);
            expect((error as ConflictException).getStatus()).toBe(409);
            expect((error as ConflictException).getResponse()).toMatchObject({
                code: "SERVICE_RECORD_WRITE_TARGET_CHANGED",
                blockingOperation: { operation: "contract_period", status: "processing", lastErrorCode: null },
            });
        });

        it("keeps a plain repository conflict free of blockingOperation", async () => {
            const harness = createHarness();
            harness.repository.confirmDraft.mockRejectedValue(new ServiceRecordEditConflictError());

            const error = await harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, confirmDto)
                .catch((caught: unknown) => caught);

            expect(error).toBeInstanceOf(ConflictException);
            const body = (error as ConflictException).getResponse() as Record<string, unknown>;
            expect(body["code"]).toBe("SERVICE_RECORD_WRITE_TARGET_CHANGED");
            expect(body).not.toHaveProperty("blockingOperation");
        });

        it("emits the new case version once after a successful confirm", async () => {
            const caseEventBus = { emit: jest.fn() };
            const harness = createHarness({ caseEventBus });
            harness.repository.confirmDraft.mockResolvedValue(confirmed);

            await expect(harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, confirmDto))
                .resolves.toEqual(confirmed);

            expect(caseEventBus.emit).toHaveBeenCalledTimes(1);
            expect(caseEventBus.emit).toHaveBeenCalledWith({
                branchId: BRANCH_ID,
                clientId: CLIENT_ID,
                caseId: CASE_ID,
                caseVersion: 9,
            });
        });

        it("emits one case event per sibling of the response", async () => {
            const caseEventBus = { emit: jest.fn() };
            const harness = createHarness({ caseEventBus });
            const siblings = [
                {
                    caseId: "23232323-2323-4323-8323-232323232323",
                    caseVersion: 8,
                    revisionId: "66666666-6666-4666-8666-666666666666",
                    revisionNumber: 1,
                    documentStatus: "waiting_for_completion" as const,
                },
                {
                    caseId: "24242424-2424-4424-8424-242424242424",
                    caseVersion: 5,
                    revisionId: null,
                    revisionNumber: null,
                    documentStatus: "not_required" as const,
                },
            ];
            const result = { ...confirmed, siblings };
            harness.repository.confirmDraft.mockResolvedValue(result);
            caseEventBus.emit.mockImplementationOnce(() => undefined)
                .mockImplementationOnce(() => { throw new Error("sibling subscriber failed"); });

            await expect(harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, confirmDto)).resolves.toEqual(result);

            expect(caseEventBus.emit.mock.calls).toEqual([confirmed, ...siblings].map(({ caseId, caseVersion }) => [{
                branchId: BRANCH_ID, clientId: CLIENT_ID, caseId, caseVersion,
            }]));
        });

        it("does not emit when the confirm is refused", async () => {
            const caseEventBus = { emit: jest.fn() };
            const harness = createHarness({ caseEventBus });
            harness.repository.confirmDraft.mockRejectedValue(new ServiceRecordEditConflictError());

            await expect(harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, confirmDto))
                .rejects.toBeInstanceOf(ConflictException);
            expect(caseEventBus.emit).not.toHaveBeenCalled();
        });

        it("never fails the confirm when the event bus throws", async () => {
            const caseEventBus = { emit: jest.fn().mockImplementation(() => { throw new Error("bus down"); }) };
            const harness = createHarness({ caseEventBus });
            harness.repository.confirmDraft.mockResolvedValue(confirmed);

            await expect(harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, confirmDto))
                .resolves.toEqual(confirmed);
            expect(caseEventBus.emit).toHaveBeenCalledTimes(1);
        });

        it("still confirms when no event bus is provided", async () => {
            const harness = createHarness();
            harness.repository.confirmDraft.mockResolvedValue(confirmed);

            await expect(harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, confirmDto))
                .resolves.toEqual(confirmed);
        });
    });

    describe("registered problem contract bodies", () => {
        const expectProblemBody = async (
            rejection: Promise<unknown>,
            status: number,
            code: string,
            extra: Record<string, unknown> = {},
        ) => {
            await expect(rejection).rejects.toMatchObject({
                status,
                response: expect.objectContaining({
                    code,
                    outcome: "NOT_APPLIED",
                    recovery: { action: "NONE", retry: { mode: "NEVER" } },
                    ...extra,
                }),
            });
        };

        it("keeps the 404 contract with a registered code for a forged confirm identifier", async () => {
            const harness = createHarness();

            await expectProblemBody(
                harness.service.confirmDraft(BRANCH_ID, "not-a-uuid", ACTOR_ID, {
                    expectedDraftVersion: 1,
                    previewId: `srp_${"a".repeat(64)}`,
                    idempotencyKey: "11111111-1111-4111-8111-111111111111",
                }),
                404,
                "RESOURCE_NOT_FOUND",
            );
            expect(harness.repository.confirmDraft).not.toHaveBeenCalled();
        });

        it("binds the confirm version guard to a validation problem body", async () => {
            const harness = createHarness();

            await expect(harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                expectedDraftVersion: 0,
                previewId: `srp_${"a".repeat(64)}`,
                idempotencyKey: "11111111-1111-4111-8111-111111111111",
            })).rejects.toMatchObject({
                response: expect.objectContaining({
                    code: "VALIDATION_FAILED",
                    errors: [expect.objectContaining({
                        pointer: "/expectedDraftVersion",
                        code: "INVALID_FORMAT",
                    })],
                }),
            });
        });

        it("binds the preview id guard to a validation problem body", async () => {
            const harness = createHarness();

            await expect(harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                expectedDraftVersion: 1,
                previewId: "srp_forged",
                idempotencyKey: "11111111-1111-4111-8111-111111111111",
            })).rejects.toMatchObject({
                response: expect.objectContaining({
                    code: "VALIDATION_FAILED",
                    errors: [expect.objectContaining({
                        pointer: "/previewId",
                        code: "INVALID_FORMAT",
                    })],
                }),
            });
        });

        it("maps a closed draft to the registered request-not-pending code", async () => {
            const harness = createHarness({
                targetDraft: draft({ status: "CONFIRMED" }),
            });

            await expectProblemBody(
                harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, { expectedDraftVersion: 1 }),
                409,
                "REQUEST_NOT_PENDING",
            );
        });

        it("maps a stale preview confirmation to the registered request-stale code", async () => {
            const source = previewSourceSnapshot();
            const harness = createHarness({ source });
            const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
            if (!started.draft) throw new Error("expected a draft");
            const activeDraft = { ...started.draft, changes: {} };
            harness.repository.confirmDraft.mockResolvedValue({ status: "confirmed" });

            await harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                expectedDraftVersion: activeDraft.draftVersion,
                previewId: `srp_${"b".repeat(64)}`,
                idempotencyKey: "11111111-1111-4111-8111-111111111111",
            });
            const input = harness.repository.confirmDraft.mock.calls.at(-1)?.[0] as {
                prepare: (snapshot: { draft: typeof activeDraft; source: ServiceRecordEditSource }) => unknown;
            };

            await expectProblemBody(
                Promise.resolve().then(() => input.prepare({ draft: activeDraft, source })),
                409,
                "REQUEST_STALE",
            );
        });

        it("maps a blocked preview confirmation to a registered conflict body", async () => {
            const source = previewSourceSnapshot();
            source.requiredSessionCount = null;
            const harness = createHarness({ source });
            const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
            if (!started.draft) throw new Error("expected a draft");
            const activeDraft = { ...started.draft, changes: {} };
            harness.repository.findDraftById.mockResolvedValue(activeDraft);
            harness.repository.confirmDraft.mockResolvedValue({ status: "confirmed" });
            const stalePreview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                expectedDraftVersion: activeDraft.draftVersion,
            });

            await harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                expectedDraftVersion: activeDraft.draftVersion,
                previewId: stalePreview.previewId,
                idempotencyKey: "11111111-1111-4111-8111-111111111111",
            });
            const input = harness.repository.confirmDraft.mock.calls.at(-1)?.[0] as {
                prepare: (snapshot: { draft: typeof activeDraft; source: ServiceRecordEditSource }) => unknown;
            };

            await expectProblemBody(
                Promise.resolve().then(() => input.prepare({ draft: activeDraft, source })),
                409,
                "REQUEST_CONFLICT",
            );
        });

        it("binds the draft-changes-required guard to a validation problem body", async () => {
            const harness = createHarness({ targetDraft: draft() });

            await expect(harness.service.updateDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                expectedDraftVersion: 1,
                changes: undefined,
            } as unknown as Parameters<typeof harness.service.updateDraft>[3])).rejects.toMatchObject({
                response: expect.objectContaining({
                    code: "VALIDATION_FAILED",
                    errors: [expect.objectContaining({
                        pointer: "/changes",
                        code: "REQUIRED",
                    })],
                }),
            });
        });

        it("returns a registered not-found body when the draft or source is missing", async () => {
            const harness = createHarness({ targetDraft: null });
            harness.repository.findDraftById.mockResolvedValue(null);

            await expectProblemBody(
                harness.service.updateDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                    expectedDraftVersion: 1,
                    changes: { header: { momName: "수정" } },
                }),
                404,
                "RESOURCE_NOT_FOUND",
            );
        });
    });

    describe("branch calendar", () => {
        // 2026-09-04 is a Friday that only this branch closes.
        const branchCalendar = (date: string, version: string) => createKrBusinessDayCalendar(
            [...KOREAN_HOLIDAY_CALENDAR[2026]!, date],
            { version, supportedYears: [2026] },
        );

        async function previewWith(calendar?: KrBusinessDayCalendar) {
            const source = previewSourceSnapshot();
            const harness = createHarness({ source, calendar });
            const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
            if (!started.draft) throw new Error("expected a draft");
            const activeDraft = { ...started.draft, changes: {} };
            (harness.repository as typeof harness.repository & { loadDraftWithSource: jest.Mock }).loadDraftWithSource =
                jest.fn().mockResolvedValue({ draft: activeDraft, source });
            const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                expectedDraftVersion: activeDraft.draftVersion,
            });
            return { harness, source, activeDraft, preview };
        }

        it("normalizes a date move with the fresh branch calendar before persisting the draft", async () => {
            const harness = createHarness({
                source: previewSourceSnapshot(2),
                calendar: branchCalendar("2026-09-04", "kr-db-branch-a"),
            });
            await harness.service.updateDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                expectedDraftVersion: 1,
                changes: { header: { momName: "수정" } },
                dateMove: { sessionIndex: 2, toDate: "2026-09-03" },
            });
            expect(harness.holidayCalendar.forBranch).toHaveBeenCalledWith(BRANCH_ID, { fresh: true });
            const saved = harness.repository.updateDraft.mock.calls.at(-1)?.[0] as {
                changes: { sessions: Array<{ sessionIndex: number; serviceDate?: string }> };
            };
            // Built-in calendar would put session 3 on Friday 09-04; the branch closes it.
            expect(saved.changes.sessions.map(({ sessionIndex, serviceDate }) => [sessionIndex, serviceDate])).toEqual([
                [2, "2026-09-03"],
                [3, "2026-09-07"],
            ]);

            const builtin = createHarness({ source: previewSourceSnapshot(2) });
            await builtin.service.updateDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                expectedDraftVersion: 1,
                changes: { header: { momName: "수정" } },
                dateMove: { sessionIndex: 2, toDate: "2026-09-03" },
            });
            const builtinSaved = builtin.repository.updateDraft.mock.calls.at(-1)?.[0] as {
                changes: { sessions: Array<{ sessionIndex: number; serviceDate?: string }> };
            };
            expect(builtinSaved.changes.sessions.map(({ serviceDate }) => serviceDate)).toEqual(["2026-09-03", "2026-09-04"]);
        });

        it("previews with the fresh branch calendar without invalidating historical dates", async () => {
            const builtin = await previewWith();
            expect(builtin.preview.blockingReasons).toEqual([]);
            expect(builtin.harness.holidayCalendar.forBranch).toHaveBeenCalledWith(BRANCH_ID, { fresh: true });

            // 2026-09-02 is inside the planned vector (09-01..09-03).
            const branch = await previewWith(branchCalendar("2026-09-02", "kr-db-branch-b"));
            expect(branch.preview.calendarVersion).toBe("kr-db-branch-b");
            expect(branch.preview.blockingReasons).toEqual([]);
            expect(branch.preview.before.sessions).toEqual(builtin.preview.before.sessions);
            expect(branch.preview.previewId).not.toBe(builtin.preview.previewId);
        });

        it("confirms with the preview's calendar and answers REQUEST_STALE once the calendar changed", async () => {
            const calendarA = branchCalendar("2026-09-04", "kr-db-branch-a");
            const { harness, source, activeDraft, preview } = await previewWith(calendarA);
            expect(preview.calendarVersion).toBe("kr-db-branch-a");
            harness.repository.confirmDraft.mockResolvedValue({ status: "confirmed" });
            const confirmDto = {
                expectedDraftVersion: activeDraft.draftVersion,
                previewId: preview.previewId,
                idempotencyKey: "11111111-1111-4111-8111-111111111111",
            };

            await harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, confirmDto);
            expect(harness.holidayCalendar.forBranch).toHaveBeenLastCalledWith(BRANCH_ID, { fresh: true });
            const sameCalendar = harness.repository.confirmDraft.mock.calls.at(-1)?.[0] as {
                prepare: (snapshot: { draft: typeof activeDraft; source: ServiceRecordEditSource }) => unknown;
            };
            expect(() => sameCalendar.prepare({ draft: activeDraft, source })).not.toThrow();

            (harness.holidayCalendar.forBranch as jest.Mock).mockImplementation(
                async () => branchCalendar("2026-09-04", "kr-db-branch-c"),
            );
            await harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, confirmDto);
            const changedCalendar = harness.repository.confirmDraft.mock.calls.at(-1)?.[0] as {
                prepare: (snapshot: { draft: typeof activeDraft; source: ServiceRecordEditSource }) => unknown;
            };
            expect(() => changedCalendar.prepare({ draft: activeDraft, source })).toThrow(
                expect.objectContaining({ response: expect.objectContaining({ code: "REQUEST_STALE" }) }),
            );
        });
    });
});

const POINTER_DOCUMENT_ID = "contract-document-1";
const CURRENT_DOCUMENT_ID = "contract-document-2";
const TOKEN_ID = "66666666-6666-4666-8666-666666666666";

function pinnedFactsSource(): ServiceRecordEditRevisionFactsSource {
    return observedRevisionFactsSource();
}

function liveToken() {
    return {
        id: TOKEN_ID,
        eformsignDocId: 77,
        branchId: BRANCH_ID,
        clientId: CLIENT_ID,
        active: true,
        revokedAt: null,
    };
}

async function planWith(
    revisionFactsSource: ServiceRecordEditRevisionFactsSource,
    {
        changes = { sessions: [{ sessionIndex: 3, serviceDate: "2026-09-04" }] },
        prepareDraftId,
    }: { changes?: ServiceRecordEditJsonValue; prepareDraftId?: string } = {},
) {
    const source = previewSourceSnapshot();
    source.documentScope = {
        evidence: "observed",
        serviceRecordSnapshot: { documentIds: [], snapshotVersion: null, chunks: [] },
        currentRevision: { id: null, revisionNumber: null, formVersion: null },
        form: { version: source.formVersion },
        // client.eDocId still points at the OLD document...
        contract: { currentDocumentId: POINTER_DOCUMENT_ID, stage: "in_progress" },
        // ...while the receipt token was issued for the newer current contract.
        receipt: {
            evidence: "observed",
            eformsignDocId: 77,
            tokenIds: [TOKEN_ID],
            sourceDocumentId: CURRENT_DOCUMENT_ID,
        },
    };
    const harness = createHarness({ source });
    const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
    if (!started.draft) throw new Error("expected a draft");
    const activeDraft = {
        ...started.draft,
        changes,
    };
    harness.repository.findDraftById.mockResolvedValue(activeDraft);
    harness.repository.loadSource.mockResolvedValue(source);
    const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
        expectedDraftVersion: activeDraft.draftVersion,
    });
    harness.repository.confirmDraft.mockResolvedValue({
        status: "confirmed" as const,
        caseId: CASE_ID,
        clientId: CLIENT_ID,
        draftId: DRAFT_ID,
        draftVersion: 2,
        caseVersion: 8,
        revisionId: "55555555-5555-4555-8555-555555555555",
        revisionNumber: 1,
        documentStatus: "capability_unverified" as const,
        confirmedAt: "2026-09-08T01:02:03.000Z",
    });
    await harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
        expectedDraftVersion: activeDraft.draftVersion,
        previewId: preview.previewId,
        idempotencyKey: "11111111-1111-4111-8111-111111111111",
    });
    const input = harness.repository.confirmDraft.mock.calls.at(-1)?.[0] as {
        serviceRecordTemplateIds?: string[];
        prepare: (snapshot: {
            draft: typeof activeDraft;
            source: ServiceRecordEditSource;
            revisionFactsSource?: ServiceRecordEditRevisionFactsSource;
        }) => unknown;
    };
    const plan = input.prepare({
        draft: prepareDraftId === undefined ? activeDraft : { ...activeDraft, id: prepareDraftId },
        source,
        revisionFactsSource,
    }) as {
        contractOperation: {
            status: string;
            sourceDocumentId: string | null;
            immutableInput: Record<string, unknown>;
        } | null;
        receiptOperation: {
            status: string;
            sourceDocumentId: string | null;
            lastErrorCode: string | null;
            immutableInput: Record<string, unknown>;
        } | null;
    };
    return { plan, input };
}

describe("AdminServiceRecordEditService receipt facts follow the current contract", () => {
    /** The same observed contract, re-issued as the client's newer current document. */
    function currentFactsDocument(): NonNullable<ServiceRecordEditRevisionFactsSource["document"]> {
        const pinned = pinnedFactsSource().document!;
        const detail = pinned.detailPayload as Record<string, unknown>;
        return {
            ...pinned,
            documentId: CURRENT_DOCUMENT_ID,
            mirrorGeneration: "mirror-generation-9",
            detailPayload: { ...detail, id: CURRENT_DOCUMENT_ID },
        };
    }

    it("rebuilds the receipt from the current contract while the eDocId pointer lags", async () => {
        const { plan } = await planWith({
            document: pinnedFactsSource().document,
            receiptTokens: [liveToken()],
            receiptDocument: currentFactsDocument(),
        });

        expect(plan.receiptOperation?.status).toBe("pending");
        expect(plan.receiptOperation?.sourceDocumentId).toBe(CURRENT_DOCUMENT_ID);
        expect(plan.receiptOperation?.immutableInput).toEqual(expect.objectContaining({
            kind: "receipt_refresh",
            tokens: { eformsignDocId: 77, tokenIds: [TOKEN_ID] },
            source: expect.objectContaining({
                documentId: CURRENT_DOCUMENT_ID,
                mirrorGeneration: "mirror-generation-9",
            }),
        }));
    });

    it("leaves contract-revision targeting on the eDocId-pinned document", async () => {
        const { plan } = await planWith({
            document: pinnedFactsSource().document,
            receiptTokens: [liveToken()],
            receiptDocument: currentFactsDocument(),
        });

        expect(plan.contractOperation?.status).toBe("pending");
        expect(plan.contractOperation?.sourceDocumentId).toBe(POINTER_DOCUMENT_ID);
        expect(plan.contractOperation?.immutableInput).toEqual(expect.objectContaining({
            kind: "contract_period",
            original: expect.objectContaining({
                documentId: POINTER_DOCUMENT_ID,
                mirrorGeneration: "mirror-generation-7",
            }),
        }));
        // Neither the facts the contract write is built from nor its pinned workflow carry the
        // receipt's document (the embedded revision payload legitimately records the scope).
        expect(JSON.stringify(plan.contractOperation?.immutableInput?.["original"])).not.toContain(CURRENT_DOCUMENT_ID);
        expect(JSON.stringify(plan.contractOperation?.immutableInput?.["target"])).not.toContain(CURRENT_DOCUMENT_ID);
    });

    it("fails the receipt closed, not onto the pointer's document, when the current contract is unresolved", async () => {
        const { plan } = await planWith({
            document: pinnedFactsSource().document,
            receiptTokens: [liveToken()],
            receiptDocument: null,
        });

        expect(plan.receiptOperation?.status).toBe("manual_review");
        expect(plan.receiptOperation?.lastErrorCode).toBe("SERVICE_RECORD_RECEIPT_FACTS_UNAVAILABLE");
        expect(plan.receiptOperation?.sourceDocumentId).not.toBe(POINTER_DOCUMENT_ID);
        // The contract operation is not affected by the receipt failing closed.
        expect(plan.contractOperation?.status).toBe("pending");
        expect(plan.contractOperation?.sourceDocumentId).toBe(POINTER_DOCUMENT_ID);
    });

    it("keeps the previous behaviour when the receipt document is the pointer's document", async () => {
        const pinned = pinnedFactsSource().document!;
        const sameDocument = await planWith({
            document: pinned,
            receiptTokens: [liveToken()],
            receiptDocument: pinned,
        });
        const omitted = await planWith({
            document: pinned,
            receiptTokens: [liveToken()],
        });

        for (const { plan } of [sameDocument, omitted]) {
            expect(plan.receiptOperation?.status).toBe("pending");
            expect(plan.receiptOperation?.immutableInput).toEqual(expect.objectContaining({
                source: expect.objectContaining({ documentId: POINTER_DOCUMENT_ID }),
            }));
        }
        expect(sameDocument.plan.receiptOperation?.immutableInput)
            .toEqual(omitted.plan.receiptOperation?.immutableInput);
    });

    it("hands the configured service-record template ids to the repository for the current-contract rule", async () => {
        const { input } = await planWith({
            document: pinnedFactsSource().document,
            receiptTokens: [liveToken()],
            receiptDocument: currentFactsDocument(),
        });

        expect(Array.isArray(input.serviceRecordTemplateIds)).toBe(true);
    });
});

describe("AdminServiceRecordEditService confirm assignment dates", () => {
    const base = previewSourceSnapshot();
    const caregiverA = {
        ...base.assignments[0]!,
        id: "aaaaaaaa-0000-4000-8000-00000000000a",
        scheduleId: 701,
        employeeId: 31,
        employeeName: "가상관리사갑",
        primaryEmployeeId: 31,
        primaryEmployeeName: "가상관리사갑",
        startDate: "2026-10-01",
        endDate: "2026-10-14",
        scheduleStartDate: "2026-10-01",
        scheduleEndDate: "2026-10-14",
        replaced: true,
    };
    const caregiverB = {
        ...caregiverA,
        id: "bbbbbbbb-0000-4000-8000-00000000000b",
        scheduleId: 702,
        employeeId: 32,
        employeeName: "가상관리사을",
        primaryEmployeeId: 32,
        primaryEmployeeName: "가상관리사을",
        startDate: "2026-10-14",
        endDate: "2026-10-23",
        scheduleStartDate: "2026-10-14",
        scheduleEndDate: "2026-10-23",
        replaced: false,
    };
    const dates = [
        "2026-10-01", "2026-10-02", "2026-10-06", "2026-10-07", "2026-10-08",
        "2026-10-12", "2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16",
        "2026-10-19", "2026-10-20", "2026-10-21", "2026-10-22", "2026-10-23",
    ];

    function written(sessionIndex: number, owner: typeof caregiverA) {
        return {
            ...base.sessions[0]!,
            id: `day-${sessionIndex}`,
            sourceRowId: `day-${sessionIndex}`,
            sessionIndex,
            rawCaseSessionIndex: sessionIndex,
            rawSessionIndex: sessionIndex,
            serviceDate: dates[sessionIndex - 1]!,
            scheduleId: owner.scheduleId,
            employeeId: owner.employeeId,
            employeeNameSnapshot: owner.employeeName,
        };
    }

    /** The stored vector gives sessions 1-7 to A and 8-15 to B, as an earlier confirmed edit left it. */
    function handoverSource(rows: ReturnType<typeof written>[]): ServiceRecordEditSource {
        return {
            ...base,
            requiredSessionCount: dates.length,
            startDate: dates[0]!,
            endDate: dates.at(-1)!,
            client: { ...base.client, startDate: dates[0]!, endDate: dates.at(-1)! },
            sessions: rows,
            assignments: [caregiverA, caregiverB],
            plannedSessions: dates.map((serviceDate, index) => {
                const owner = index < 7 ? caregiverA : caregiverB;
                return {
                    sessionIndex: index + 1,
                    serviceDate,
                    originalDate: serviceDate,
                    assignmentId: owner.id,
                    scheduleId: owner.scheduleId,
                    employeeId: owner.employeeId,
                    provenanceVersion: "case-7",
                };
            }),
        };
    }

    async function confirmedAssignments(
        source: ServiceRecordEditSource,
        changes: Record<string, unknown>,
    ) {
        const harness = createHarness({ source });
        const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
        if (!started.draft) throw new Error("expected a draft");
        const activeDraft = { ...started.draft, changes };
        harness.repository.findDraftById.mockResolvedValue(activeDraft);
        harness.repository.loadSource.mockResolvedValue(source);
        const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
        });
        expect(preview.blockingReasons).toEqual([]);
        harness.repository.confirmDraft.mockResolvedValue({
            status: "confirmed" as const,
            caseId: CASE_ID,
            clientId: CLIENT_ID,
            draftId: DRAFT_ID,
            draftVersion: 2,
            caseVersion: 8,
            revisionId: "55555555-5555-4555-8555-555555555555",
            revisionNumber: 1,
            documentStatus: "capability_unverified" as const,
            confirmedAt: "2026-10-08T01:02:03.000Z",
        });
        await harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
            previewId: preview.previewId,
            idempotencyKey: "11111111-1111-4111-8111-111111111111",
        });
        const input = harness.repository.confirmDraft.mock.calls.at(-1)?.[0] as {
            prepare: (snapshot: { draft: typeof activeDraft; source: ServiceRecordEditSource }) => unknown;
        };
        return input.prepare({ draft: activeDraft, source }) as {
            assignments: Array<{
                assignmentId: string | null;
                scheduleId: number | null;
                startDate: string;
                endDate: string;
                datesChanged?: boolean;
            }>;
            revision: { provenance: Array<{ assignmentId: string; startDate: string; endDate: string }> } | null;
        };
    }

    async function expectInvalidAssignmentPreview(
        source: ServiceRecordEditSource,
        changes: ServiceRecordEditJsonValue,
        assignmentId: string,
    ) {
        const harness = createHarness({ source });
        const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
        if (!started.draft) throw new Error("expected a draft");
        const activeDraft = { ...started.draft, changes };
        harness.repository.findDraftById.mockResolvedValue(activeDraft);
        const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
        });
        expect(preview.blockingReasons).toEqual([{
            code: "INVALID_ASSIGNMENT_RANGE",
            message: `Assignment ${assignmentId} would be written with its start after its end`,
        }]);
        expect(preview).not.toHaveProperty("period");
        expect(preview).not.toHaveProperty("assignmentPeriods");

        harness.repository.confirmDraft.mockImplementation(async ({ prepare }: ServiceRecordEditConfirmInput) => {
            await prepare({ draft: activeDraft, source });
            throw new Error("expected confirm to refuse the plan");
        });
        await expect(harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
            previewId: preview.previewId,
            idempotencyKey: "11111111-1111-4111-8111-111111111111",
        })).rejects.toMatchObject({
            response: { code: "REQUEST_CONFLICT", blockingReasons: preview.blockingReasons },
        });
    }

    const headerOnly = { header: { momName: "수정 산모" } };

    it("keeps the stored handover boundary on a header-only confirm", async () => {
        const plan = await confirmedAssignments(
            handoverSource([written(1, caregiverA), written(8, caregiverB)]),
            headerOnly,
        );
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: caregiverA.id, scheduleId: 701, startDate: "2026-10-01", endDate: "2026-10-14" }),
            expect.objectContaining({ assignmentId: caregiverB.id, scheduleId: 702, startDate: "2026-10-14", endDate: "2026-10-23" }),
        ]);
        // The revision still records the owned session ranges.
        expect(plan.revision?.provenance).toEqual([
            expect.objectContaining({ assignmentId: caregiverA.id, startDate: "2026-10-01", endDate: "2026-10-13" }),
            expect.objectContaining({ assignmentId: caregiverB.id, startDate: "2026-10-14", endDate: "2026-10-23" }),
        ]);
    });

    it("keeps both stored boundaries after the new caregiver backfilled earlier sessions", async () => {
        const rows = [written(1, caregiverA), ...[2, 3, 4, 5, 6, 7].map((index) => written(index, caregiverB))];
        const plan = await confirmedAssignments(handoverSource(rows), headerOnly);
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: caregiverA.id, startDate: "2026-10-01", endDate: "2026-10-14" }),
            expect.objectContaining({ assignmentId: caregiverB.id, startDate: "2026-10-14", endDate: "2026-10-23" }),
        ]);
        expect(plan.revision?.provenance).toEqual([
            expect.objectContaining({ assignmentId: caregiverA.id, startDate: "2026-10-01", endDate: "2026-10-01" }),
            expect.objectContaining({ assignmentId: caregiverB.id, startDate: "2026-10-02", endDate: "2026-10-23" }),
        ]);
    });

    it("keeps every stored date for three caregivers after a partial backfill", async () => {
        // Vector A 1-7 / B 8-10 / C 11-15. A wrote 1 and C backfilled 2, so B owns no session at all.
        const caregiverC = {
            ...caregiverB,
            id: "cccccccc-0000-4000-8000-00000000000c",
            scheduleId: 703,
            employeeId: 33,
            employeeName: "후임",
            primaryEmployeeId: 33,
            primaryEmployeeName: "후임",
            startDate: "2026-10-19",
            scheduleStartDate: "2026-10-19",
            endDate: "2026-10-23",
            scheduleEndDate: "2026-10-23",
            replaced: false,
        };
        const middle = {
            ...caregiverB,
            replaced: true,
            endDate: "2026-10-19",
            scheduleEndDate: "2026-10-19",
        };
        const source: ServiceRecordEditSource = {
            ...handoverSource([written(1, caregiverA), written(2, caregiverC)]),
            assignments: [caregiverA, middle, caregiverC],
            plannedSessions: dates.map((serviceDate, index) => {
                const owner = index < 7 ? caregiverA : index < 10 ? middle : caregiverC;
                return {
                    sessionIndex: index + 1,
                    serviceDate,
                    originalDate: serviceDate,
                    assignmentId: owner.id,
                    scheduleId: owner.scheduleId,
                    employeeId: owner.employeeId,
                    provenanceVersion: "case-7",
                };
            }),
        };
        const plan = await confirmedAssignments(source, headerOnly);
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: caregiverA.id, startDate: "2026-10-01", endDate: "2026-10-14" }),
            expect.objectContaining({ assignmentId: middle.id, startDate: "2026-10-14", endDate: "2026-10-19" }),
            expect.objectContaining({ assignmentId: caregiverC.id, startDate: "2026-10-19", endDate: "2026-10-23" }),
        ]);
    });

    it("moves only the case's last edge, never the handover, when sessions move later", async () => {
        // Every session from 7 on moves two business days later, so A now owns a session (10-15) after
        // the stored handover day (10-14). The handover is the caregiver replacement flow's to change, so it
        // stays; only the latest assignment's end follows the new last session.
        const moved = ["2026-10-15", "2026-10-16", "2026-10-19", "2026-10-20", "2026-10-21", "2026-10-22", "2026-10-23", "2026-10-26", "2026-10-27"];
        const plan = await confirmedAssignments(
            handoverSource([written(1, caregiverA), written(8, caregiverB)]),
            { sessions: moved.map((serviceDate, offset) => ({ sessionIndex: offset + 7, serviceDate })) },
        );
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: caregiverA.id, startDate: "2026-10-01", endDate: "2026-10-14" }),
            expect.objectContaining({ assignmentId: caregiverB.id, startDate: "2026-10-14", endDate: "2026-10-27" }),
        ]);
    });

    it("reports a conflict instead of writing an assignment whose end precedes its start", async () => {
        // Stored A end = B start = 10-22 (after a pause). Sessions 8-9 are moved back to 10-14 and 10-15,
        // so the case would end before B's stored start.
        const afterPause = ["2026-10-22", "2026-10-23"];
        const source: ServiceRecordEditSource = {
            ...handoverSource([written(1, caregiverA)]),
            requiredSessionCount: 9,
            endDate: "2026-10-23",
            assignments: [
                { ...caregiverA, endDate: "2026-10-22", scheduleEndDate: "2026-10-22" },
                { ...caregiverB, startDate: "2026-10-22", scheduleStartDate: "2026-10-22" },
            ],
            plannedSessions: [...dates.slice(0, 7), ...afterPause].map((serviceDate, index) => {
                const owner = index < 7 ? caregiverA : caregiverB;
                return {
                    sessionIndex: index + 1,
                    serviceDate,
                    originalDate: serviceDate,
                    assignmentId: owner.id,
                    scheduleId: owner.scheduleId,
                    employeeId: owner.employeeId,
                    provenanceVersion: "case-7",
                };
            }),
        };
        await expectInvalidAssignmentPreview(source, {
            sessions: [
                { sessionIndex: 8, serviceDate: "2026-10-14" },
                { sessionIndex: 9, serviceDate: "2026-10-15" },
            ],
        }, caregiverB.id);
    });

    /** A terminated schedule on the case: dates only, never an outer edge (even when it owns no session). */
    const terminated = {
        ...caregiverB,
        scheduleTerminatedAt: "2026-09-06T00:00:00.000Z",
        id: "dddddddd-0000-4000-8000-00000000000d",
        scheduleId: 704,
        employeeId: 34,
        employeeName: "종료",
        primaryEmployeeId: 34,
        primaryEmployeeName: "종료",
        replaced: false,
    };
    function singleOwnerSource(
        single: typeof caregiverB,
        extra: typeof terminated,
        order: "extra-first" | "extra-last",
    ): ServiceRecordEditSource {
        return {
            ...handoverSource([written(1, single)]),
            assignments: order === "extra-first" ? [extra, single] : [single, extra],
            plannedSessions: dates.map((serviceDate, index) => ({
                sessionIndex: index + 1,
                serviceDate,
                originalDate: serviceDate,
                assignmentId: single.id,
                scheduleId: single.scheduleId,
                employeeId: single.employeeId,
                provenanceVersion: "case-7",
            })),
        };
    }

    it("does not treat a session-less terminated schedule before the first session as the case start", async () => {
        const single = {
            ...caregiverB,
            startDate: "2026-09-28",
            scheduleStartDate: "2026-09-28",
            endDate: "2026-10-23",
            scheduleEndDate: "2026-10-23",
        };
        const early = {
            ...terminated,
            startDate: "2026-09-01",
            scheduleStartDate: "2026-09-01",
            endDate: "2026-09-05",
            scheduleEndDate: "2026-09-05",
        };
        const plan = await confirmedAssignments(singleOwnerSource(single, early, "extra-first"), headerOnly);
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: early.id, scheduleId: 704, startDate: "2026-09-01", endDate: "2026-09-05" }),
            expect.objectContaining({ assignmentId: single.id, scheduleId: 702, startDate: "2026-10-01", endDate: "2026-10-23" }),
        ]);
    });

    it("does not extend a session-less terminated schedule stored after the last session", async () => {
        const single = {
            ...caregiverB,
            startDate: "2026-10-01",
            scheduleStartDate: "2026-10-01",
            endDate: "2026-10-25",
            scheduleEndDate: "2026-10-25",
        };
        const late = {
            ...terminated,
            startDate: "2026-10-26",
            scheduleStartDate: "2026-10-26",
            endDate: "2026-10-30",
            scheduleEndDate: "2026-10-30",
        };
        const plan = await confirmedAssignments(singleOwnerSource(single, late, "extra-last"), headerOnly);
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: single.id, startDate: "2026-10-01", endDate: "2026-10-23" }),
            expect.objectContaining({ assignmentId: late.id, scheduleId: 704, startDate: "2026-10-26", endDate: "2026-10-30" }),
        ]);
    });

    it("keeps both stored ranges when only the later caregiver wrote sessions, backfilling the earlier ones", async () => {
        // B wrote sessions 1-8, so the provenance holds only B. B's first session (10-01) lies inside A's
        // stored period, so B's start must stay on the stored handover day, not move to 10-01.
        const rows = [1, 2, 3, 4, 5, 6, 7, 8].map((index) => written(index, caregiverB));
        const plan = await confirmedAssignments(handoverSource(rows), headerOnly);
        expect(plan.revision?.provenance).toEqual([
            expect.objectContaining({ assignmentId: caregiverB.id, startDate: "2026-10-01", endDate: "2026-10-23" }),
        ]);
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: caregiverA.id, startDate: "2026-10-01", endDate: "2026-10-14", datesChanged: false }),
            expect.objectContaining({ assignmentId: caregiverB.id, startDate: "2026-10-14", endDate: "2026-10-23", datesChanged: false }),
        ]);
    });

    it("ends the latest assignment on the last session even when the earlier caregiver owns every session", async () => {
        // Mirror of the header-only backfill case: every session is A's, and the last (10-23) lies inside B's
        // stored period. Ownership no longer decides the edges: B is the latest active assignment, so it
        // covers 10-23 and its end follows the last planned session, which is its stored end already.
        // A is the earliest and starts on the first session (its stored start). Both stay unchanged; the
        // old "keep B because A owns everything" reasoning is gone, only the result is the same.
        const source: ServiceRecordEditSource = {
            ...handoverSource(dates.map((_, index) => written(index + 1, caregiverA))),
            plannedSessions: dates.map((serviceDate, index) => ({
                sessionIndex: index + 1,
                serviceDate,
                originalDate: serviceDate,
                assignmentId: caregiverA.id,
                scheduleId: caregiverA.scheduleId,
                employeeId: caregiverA.employeeId,
                provenanceVersion: "case-7",
            })),
        };
        const plan = await confirmedAssignments(source, headerOnly);
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: caregiverA.id, startDate: "2026-10-01", endDate: "2026-10-14", datesChanged: false }),
            expect.objectContaining({ assignmentId: caregiverB.id, startDate: "2026-10-14", endDate: "2026-10-23", datesChanged: false }),
        ]);
    });

    it("ends the latest assignment on a moved last session even when the earlier caregiver owns every session", async () => {
        // Same ownership, but the last session moves to 10-27: B (the latest active assignment) ends on 10-27
        // although it owns no session, since its period covers the day; A keeps its stored dates.
        const source: ServiceRecordEditSource = {
            ...handoverSource(dates.map((_, index) => written(index + 1, caregiverA))),
            plannedSessions: dates.map((serviceDate, index) => ({
                sessionIndex: index + 1,
                serviceDate,
                originalDate: serviceDate,
                assignmentId: caregiverA.id,
                scheduleId: caregiverA.scheduleId,
                employeeId: caregiverA.employeeId,
                provenanceVersion: "case-7",
            })),
        };
        const plan = await confirmedAssignments(source, { sessions: [{ sessionIndex: 15, serviceDate: "2026-10-27" }] });
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: caregiverA.id, startDate: "2026-10-01", endDate: "2026-10-14", datesChanged: false }),
            expect.objectContaining({ assignmentId: caregiverB.id, startDate: "2026-10-14", endDate: "2026-10-27", datesChanged: true }),
        ]);
    });

    it("starts the replaced caregiver on the moved first session when she wrote nothing and the successor backfilled", async () => {
        // A (10-01..10-14, replaced) wrote nothing; B (10-14..10-23) owns every session. Session 1 moves to
        // 09-29. The case now starts on 09-29, and A's period must cover it: A, the earliest active
        // assignment, starts on 09-29. B and A's end stay (inner handover untouched).
        const source: ServiceRecordEditSource = {
            ...handoverSource(dates.map((_, index) => written(index + 1, caregiverB))),
            plannedSessions: dates.map((serviceDate, index) => ({
                sessionIndex: index + 1,
                serviceDate,
                originalDate: serviceDate,
                assignmentId: caregiverB.id,
                scheduleId: caregiverB.scheduleId,
                employeeId: caregiverB.employeeId,
                provenanceVersion: "case-7",
            })),
        };
        const plan = await confirmedAssignments(source, { sessions: [{ sessionIndex: 1, serviceDate: "2026-09-29" }] });
        expect(plan.revision?.provenance).toEqual([
            expect.objectContaining({ assignmentId: caregiverB.id }),
        ]);
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: caregiverA.id, startDate: "2026-09-29", endDate: "2026-10-14", datesChanged: true }),
            expect.objectContaining({ assignmentId: caregiverB.id, startDate: "2026-10-14", endDate: "2026-10-23", datesChanged: false }),
        ]);
    });

    it("ends the successor on the moved last session when the replaced caregiver wrote nothing", async () => {
        const source: ServiceRecordEditSource = {
            ...handoverSource(dates.map((_, index) => written(index + 1, caregiverB))),
            plannedSessions: dates.map((serviceDate, index) => ({
                sessionIndex: index + 1,
                serviceDate,
                originalDate: serviceDate,
                assignmentId: caregiverB.id,
                scheduleId: caregiverB.scheduleId,
                employeeId: caregiverB.employeeId,
                provenanceVersion: "case-7",
            })),
        };
        const plan = await confirmedAssignments(source, { sessions: [{ sessionIndex: 15, serviceDate: "2026-10-27" }] });
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: caregiverA.id, startDate: "2026-10-01", endDate: "2026-10-14", datesChanged: false }),
            expect.objectContaining({ assignmentId: caregiverB.id, startDate: "2026-10-14", endDate: "2026-10-27", datesChanged: true }),
        ]);
    });

    const shiftedAll = [
        "2026-10-15", "2026-10-16", "2026-10-19", "2026-10-20", "2026-10-21",
        "2026-10-22", "2026-10-23", "2026-10-26", "2026-10-27", "2026-10-28",
        "2026-10-29", "2026-10-30", "2026-11-02", "2026-11-03", "2026-11-04",
    ].map((serviceDate, offset) => ({ sessionIndex: offset + 1, serviceDate }));

    it("keeps an assignment that wrote nothing when every session moves past its stored end", async () => {
        // A (10-01..10-14) wrote nothing, B owns the sessions. All 15 sessions shift to start on 10-15, after
        // A's stored end. A owns no session, so it keeps its stored period instead of failing the confirm
        // (the replacement flow cannot edit a replaced schedule, so a throw would make the case uneditable);
        // the next assignment's start is an inner boundary and stays. B, the latest, ends on the last session.
        const source: ServiceRecordEditSource = {
            // The written first session moves within the window; its unwritten followers are plan dates.
            ...handoverSource([written(1, caregiverB)]),
            plannedSessions: dates.map((serviceDate, index) => ({
                sessionIndex: index + 1,
                serviceDate,
                originalDate: serviceDate,
                assignmentId: caregiverB.id,
                scheduleId: caregiverB.scheduleId,
                employeeId: caregiverB.employeeId,
                provenanceVersion: "case-7",
            })),
        };
        const plan = await confirmedAssignments(source, { sessions: shiftedAll });
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: caregiverA.id, startDate: "2026-10-01", endDate: "2026-10-14", datesChanged: false }),
            expect.objectContaining({ assignmentId: caregiverB.id, startDate: "2026-10-14", endDate: "2026-11-04", datesChanged: true }),
        ]);
    });

    it("still reports a conflict when the earliest assignment owns sessions and they all move past its stored end", async () => {
        // A owns sessions 1-7 and B 8-15. Every session moves to 10-15 or later, so A, which owns sessions,
        // would start after its stored end 10-14: a real conflict for the replacement flow.
        await expectInvalidAssignmentPreview(
            handoverSource([written(1, caregiverA), written(8, caregiverB)]),
            { sessions: shiftedAll },
            caregiverA.id,
        );
    });

    it("keeps the latest assignment that wrote nothing when every session now ends before its stored start", async () => {
        // Mirror: A owns every session and the plan now ends 10-13, before B's stored start 10-14. B owns
        // nothing, so it keeps its stored period instead of failing the confirm; A is untouched.
        const source: ServiceRecordEditSource = {
            ...handoverSource([written(1, caregiverA)]),
            requiredSessionCount: 7,
            endDate: "2026-10-13",
            plannedSessions: dates.slice(0, 7).map((serviceDate, index) => ({
                sessionIndex: index + 1,
                serviceDate,
                originalDate: serviceDate,
                assignmentId: caregiverA.id,
                scheduleId: caregiverA.scheduleId,
                employeeId: caregiverA.employeeId,
                provenanceVersion: "case-7",
            })),
        };
        const plan = await confirmedAssignments(source, headerOnly);
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: caregiverA.id, startDate: "2026-10-01", endDate: "2026-10-14", datesChanged: false }),
            expect.objectContaining({ assignmentId: caregiverB.id, startDate: "2026-10-14", endDate: "2026-10-23", datesChanged: false }),
        ]);
    });

    it("keeps a replaced zero-length period and its successor's start when every session shifts one slot later", async () => {
        // R was replaced before the contract start, so it is stored as [10-01,10-01]; B [10-01,10-23] owns
        // every session. The first session moves to 10-02: R (owns nothing) must not throw, nor move.
        const replacedEarly = {
            ...caregiverA,
            startDate: "2026-10-01",
            scheduleStartDate: "2026-10-01",
            endDate: "2026-10-01",
            scheduleEndDate: "2026-10-01",
        };
        const successor = { ...caregiverB, startDate: "2026-10-01", scheduleStartDate: "2026-10-01" };
        const shifted = [...dates.slice(1), "2026-10-26"];
        const source: ServiceRecordEditSource = {
            ...handoverSource(dates.map((_, index) => written(index + 1, successor))),
            assignments: [replacedEarly, successor],
            plannedSessions: dates.map((serviceDate, index) => ({
                sessionIndex: index + 1,
                serviceDate,
                originalDate: serviceDate,
                assignmentId: successor.id,
                scheduleId: successor.scheduleId,
                employeeId: successor.employeeId,
                provenanceVersion: "case-7",
            })),
        };
        const plan = await confirmedAssignments(source, {
            sessions: shifted.map((serviceDate, offset) => ({ sessionIndex: offset + 1, serviceDate })),
        });
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: replacedEarly.id, startDate: "2026-10-01", endDate: "2026-10-01", datesChanged: false }),
            expect.objectContaining({ assignmentId: successor.id, startDate: "2026-10-01", endDate: "2026-10-26", datesChanged: true }),
        ]);
    });

    it("keeps the first active start when a terminated assignment stored before it ends after the first session", async () => {
        const single = {
            ...caregiverB,
            startDate: "2026-09-28",
            scheduleStartDate: "2026-09-28",
            endDate: "2026-10-23",
            scheduleEndDate: "2026-10-23",
        };
        const overlapping = {
            ...terminated,
            startDate: "2026-09-20",
            scheduleStartDate: "2026-09-20",
            endDate: "2026-10-05",
            scheduleEndDate: "2026-10-05",
        };
        const plan = await confirmedAssignments(singleOwnerSource(single, overlapping, "extra-first"), headerOnly);
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: overlapping.id, startDate: "2026-09-20", endDate: "2026-10-05", datesChanged: false }),
            expect.objectContaining({ assignmentId: single.id, startDate: "2026-09-28", endDate: "2026-10-23", datesChanged: false }),
        ]);
    });

    it("keeps the last active end when a terminated assignment stored after it starts before the last session", async () => {
        const single = {
            ...caregiverB,
            startDate: "2026-10-01",
            scheduleStartDate: "2026-10-01",
            endDate: "2026-10-25",
            scheduleEndDate: "2026-10-25",
        };
        const overlapping = {
            ...terminated,
            startDate: "2026-10-20",
            scheduleStartDate: "2026-10-20",
            endDate: "2026-10-30",
            scheduleEndDate: "2026-10-30",
        };
        const plan = await confirmedAssignments(singleOwnerSource(single, overlapping, "extra-last"), headerOnly);
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: single.id, startDate: "2026-10-01", endDate: "2026-10-25", datesChanged: false }),
            expect.objectContaining({ assignmentId: overlapping.id, startDate: "2026-10-20", endDate: "2026-10-30", datesChanged: false }),
        ]);
    });

    it("keeps the contracted period of a single terminated caregiver, extending its end but never shrinking it", async () => {
        // A case ended early (중도 종료) has its only schedule terminated, and termination deliberately keeps
        // the contracted period in end_date (client.service.ts). The schedule owns the sessions, so it is
        // still an outer edge, but only to grow: stored 09-28..10-25. Header-only: the first session (10-01)
        // is later than the stored start and the last (10-23) earlier than the stored end, so nothing
        // shrinks. Last session moved to 10-26: the end extends, the start still stays.
        const single = {
            ...caregiverB,
            scheduleTerminatedAt: "2026-10-20T00:00:00.000Z",
            startDate: "2026-09-28",
            scheduleStartDate: "2026-09-28",
            endDate: "2026-10-25",
            scheduleEndDate: "2026-10-25",
        };
        const source = {
            ...handoverSource([written(1, single)]),
            assignments: [single],
            plannedSessions: dates.map((serviceDate, index) => ({
                sessionIndex: index + 1,
                serviceDate,
                originalDate: serviceDate,
                assignmentId: single.id,
                scheduleId: single.scheduleId,
                employeeId: single.employeeId,
                provenanceVersion: "case-7",
            })),
        };
        const unchanged = await confirmedAssignments(source, headerOnly);
        expect(unchanged.assignments).toEqual([
            expect.objectContaining({ assignmentId: single.id, startDate: "2026-09-28", endDate: "2026-10-25", datesChanged: false }),
        ]);
        const later = await confirmedAssignments(source, { sessions: [{ sessionIndex: 15, serviceDate: "2026-10-26" }] });
        expect(later.assignments).toEqual([
            expect.objectContaining({ assignmentId: single.id, startDate: "2026-09-28", endDate: "2026-10-26", datesChanged: true }),
        ]);
    });

    it("moves a terminated caregiver's start earlier when the first session precedes it", async () => {
        const single = {
            ...caregiverB,
            scheduleTerminatedAt: "2026-10-20T00:00:00.000Z",
            startDate: "2026-10-03",
            scheduleStartDate: "2026-10-03",
            endDate: "2026-10-25",
            scheduleEndDate: "2026-10-25",
        };
        const source = {
            ...handoverSource([written(1, single)]),
            assignments: [single],
            plannedSessions: dates.map((serviceDate, index) => ({
                sessionIndex: index + 1,
                serviceDate,
                originalDate: serviceDate,
                assignmentId: single.id,
                scheduleId: single.scheduleId,
                employeeId: single.employeeId,
                provenanceVersion: "case-7",
            })),
        };
        const plan = await confirmedAssignments(source, headerOnly);
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: single.id, startDate: "2026-10-01", endDate: "2026-10-25", datesChanged: true }),
        ]);
    });

    it("ends a terminated latest caregiver on the last session when she owns sessions", async () => {
        const terminatedB = { ...caregiverB, scheduleTerminatedAt: "2026-10-25T00:00:00.000Z" };
        const source: ServiceRecordEditSource = {
            ...handoverSource([written(1, caregiverA), written(8, terminatedB)]),
            assignments: [caregiverA, terminatedB],
        };
        const plan = await confirmedAssignments(source, { sessions: [{ sessionIndex: 15, serviceDate: "2026-10-27" }] });
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: caregiverA.id, startDate: "2026-10-01", endDate: "2026-10-14", datesChanged: false }),
            expect.objectContaining({ assignmentId: terminatedB.id, startDate: "2026-10-14", endDate: "2026-10-27", datesChanged: true }),
        ]);
    });

    it("keeps the last active end when a session-less terminated assignment starts exactly on it", async () => {
        // A [10-01,10-14] owns sessions 1-7 (plan now ends 10-13); T [10-14,10-23] is terminated and owns
        // nothing. T abuts A's end, so A's end is a boundary shared with T and must not shrink to 10-13.
        const abutting = {
            ...terminated,
            startDate: "2026-10-14",
            scheduleStartDate: "2026-10-14",
            endDate: "2026-10-23",
            scheduleEndDate: "2026-10-23",
        };
        const source: ServiceRecordEditSource = {
            ...handoverSource([written(1, caregiverA)]),
            requiredSessionCount: 7,
            endDate: "2026-10-13",
            assignments: [caregiverA, abutting],
            plannedSessions: dates.slice(0, 7).map((serviceDate, index) => ({
                sessionIndex: index + 1,
                serviceDate,
                originalDate: serviceDate,
                assignmentId: caregiverA.id,
                scheduleId: caregiverA.scheduleId,
                employeeId: caregiverA.employeeId,
                provenanceVersion: "case-7",
            })),
        };
        const plan = await confirmedAssignments(source, headerOnly);
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: caregiverA.id, startDate: "2026-10-01", endDate: "2026-10-14", datesChanged: false }),
            expect.objectContaining({ assignmentId: abutting.id, startDate: "2026-10-14", endDate: "2026-10-23", datesChanged: false }),
        ]);
    });

    it("keeps the first active start when a session-less terminated assignment ends exactly on it", async () => {
        // Mirror: T [09-25,10-01] is terminated and owns nothing; B [10-01,10-23] owns the sessions and the
        // plan now starts 10-02. T's end is shared with B's start, so B's start must not move to 10-02.
        const abutting = {
            ...terminated,
            startDate: "2026-09-25",
            scheduleStartDate: "2026-09-25",
            endDate: "2026-10-01",
            scheduleEndDate: "2026-10-01",
        };
        const successor = { ...caregiverB, startDate: "2026-10-01", scheduleStartDate: "2026-10-01" };
        const source: ServiceRecordEditSource = {
            ...handoverSource([]),
            requiredSessionCount: 14,
            startDate: "2026-10-02",
            assignments: [abutting, successor],
            plannedSessions: dates.slice(1).map((serviceDate, index) => ({
                sessionIndex: index + 1,
                serviceDate,
                originalDate: serviceDate,
                assignmentId: successor.id,
                scheduleId: successor.scheduleId,
                employeeId: successor.employeeId,
                provenanceVersion: "case-7",
            })),
        };
        const plan = await confirmedAssignments(source, headerOnly);
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: abutting.id, startDate: "2026-09-25", endDate: "2026-10-01", datesChanged: false }),
            expect.objectContaining({ assignmentId: successor.id, startDate: "2026-10-01", endDate: "2026-10-23", datesChanged: false }),
        ]);
    });

    /** B owns every session; `others` are session-less neighbours stored around it. */
    function successorOwnsAllSource(
        successor: typeof caregiverB,
        others: Array<typeof terminated>,
        order: "others-first" | "others-last" = "others-first",
    ): ServiceRecordEditSource {
        return {
            ...handoverSource(dates.map((_, index) => written(index + 1, successor))),
            assignments: order === "others-first" ? [...others, successor] : [successor, ...others],
            plannedSessions: dates.map((serviceDate, index) => ({
                sessionIndex: index + 1,
                serviceDate,
                originalDate: serviceDate,
                assignmentId: successor.id,
                scheduleId: successor.scheduleId,
                employeeId: successor.employeeId,
                provenanceVersion: "case-7",
            })),
        };
    }

    const placeholderOn = (date: string, suffix: string, scheduleId: number) => ({
        ...terminated,
        id: `eeeeeeee-0000-4000-8000-0000000000${suffix}`,
        scheduleId,
        startDate: date,
        scheduleStartDate: date,
        endDate: date,
        scheduleEndDate: date,
    });

    it("lets the successor start on an earlier first session and moves the same-day zero-length terminated placeholder with it", async () => {
        // T was replaced before the service started (stored [10-01,10-01], owns nothing); B [10-01,10-23]
        // owns every session. The first session moves to 09-29: B's start follows it, and T moves to
        // [09-29,09-29] so T's end still equals B's start.
        const placeholder = placeholderOn("2026-10-01", "01", 704);
        const successor = { ...caregiverB, startDate: "2026-10-01", scheduleStartDate: "2026-10-01" };
        const plan = await confirmedAssignments(
            successorOwnsAllSource(successor, [placeholder]),
            { sessions: [{ sessionIndex: 1, serviceDate: "2026-09-29" }] },
        );
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: placeholder.id, startDate: "2026-09-29", endDate: "2026-09-29", datesChanged: true }),
            expect.objectContaining({ assignmentId: successor.id, startDate: "2026-09-29", endDate: "2026-10-23", datesChanged: true }),
        ]);
    });

    it("leaves a same-day zero-length terminated placeholder alone when the first session does not move earlier", async () => {
        const placeholder = placeholderOn("2026-10-01", "01", 704);
        const successor = { ...caregiverB, startDate: "2026-10-01", scheduleStartDate: "2026-10-01" };
        const plan = await confirmedAssignments(successorOwnsAllSource(successor, [placeholder]), headerOnly);
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: placeholder.id, startDate: "2026-10-01", endDate: "2026-10-01", datesChanged: false }),
            expect.objectContaining({ assignmentId: successor.id, startDate: "2026-10-01", endDate: "2026-10-23", datesChanged: false }),
        ]);
    });

    it("moves none of several same-day zero-length terminated placeholders and keeps the successor's start", async () => {
        const first = placeholderOn("2026-10-01", "01", 704);
        const second = placeholderOn("2026-10-01", "02", 705);
        const successor = { ...caregiverB, startDate: "2026-10-01", scheduleStartDate: "2026-10-01" };
        const plan = await confirmedAssignments(
            successorOwnsAllSource(successor, [first, second]),
            { sessions: [{ sessionIndex: 1, serviceDate: "2026-09-29" }] },
        );
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: first.id, startDate: "2026-10-01", endDate: "2026-10-01", datesChanged: false }),
            expect.objectContaining({ assignmentId: second.id, startDate: "2026-10-01", endDate: "2026-10-01", datesChanged: false }),
            expect.objectContaining({ assignmentId: successor.id, startDate: "2026-10-01", endDate: "2026-10-23", datesChanged: false }),
        ]);
    });

    it("keeps blocking when a non-placeholder terminated neighbour abuts the first active start", async () => {
        // T [09-25,10-01] is a real (non-zero-length) period ending on B's start: it is a boundary, not a
        // placeholder, so B's start must not move to 09-29 and T must not move.
        const real = {
            ...terminated,
            startDate: "2026-09-25",
            scheduleStartDate: "2026-09-25",
            endDate: "2026-10-01",
            scheduleEndDate: "2026-10-01",
        };
        const successor = { ...caregiverB, startDate: "2026-10-01", scheduleStartDate: "2026-10-01" };
        const plan = await confirmedAssignments(
            successorOwnsAllSource(successor, [real]),
            { sessions: [{ sessionIndex: 1, serviceDate: "2026-09-29" }] },
        );
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: real.id, startDate: "2026-09-25", endDate: "2026-10-01", datesChanged: false }),
            expect.objectContaining({ assignmentId: successor.id, startDate: "2026-10-01", endDate: "2026-10-23", datesChanged: false }),
        ]);
    });

    it("lets the last active end follow a later last session and moves the same-day zero-length terminated placeholder after it", async () => {
        // Mirror: B [10-01,10-23] owns every session; T is stored [10-23,10-23] and owns nothing.
        const placeholder = placeholderOn("2026-10-23", "03", 704);
        const successor = { ...caregiverB, startDate: "2026-10-01", scheduleStartDate: "2026-10-01" };
        const plan = await confirmedAssignments(
            successorOwnsAllSource(successor, [placeholder], "others-last"),
            { sessions: [{ sessionIndex: 15, serviceDate: "2026-10-27" }] },
        );
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: successor.id, startDate: "2026-10-01", endDate: "2026-10-27", datesChanged: true }),
            expect.objectContaining({ assignmentId: placeholder.id, startDate: "2026-10-27", endDate: "2026-10-27", datesChanged: true }),
        ]);
    });

    it("keeps the placeholder and the successor's start when the first session moves later (inward)", async () => {
        // T [10-01,10-01] owns nothing; B [10-01,10-23] owns every session. Sessions 1 and 2 move later
        // (first now 10-03): an inward move never pulls the shared boundary apart, so T and B keep their dates.
        const placeholder = placeholderOn("2026-10-01", "01", 704);
        const successor = { ...caregiverB, startDate: "2026-10-01", scheduleStartDate: "2026-10-01" };
        const source = successorOwnsAllSource(successor, [placeholder]);
        // These inward corrections use weekends (10-03 is also a holiday).
        source.client.allowSaturdayService = true;
        source.client.allowSundayService = true;
        source.client.allowHolidayService = true;
        const plan = await confirmedAssignments(
            source,
            { sessions: [{ sessionIndex: 1, serviceDate: "2026-10-03" }, { sessionIndex: 2, serviceDate: "2026-10-04" }] },
        );
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: placeholder.id, startDate: "2026-10-01", endDate: "2026-10-01", datesChanged: false }),
            expect.objectContaining({ assignmentId: successor.id, startDate: "2026-10-01", endDate: "2026-10-23", datesChanged: false }),
        ]);
    });

    it("keeps the placeholder and the last active end when the last session moves earlier (inward)", async () => {
        const placeholder = placeholderOn("2026-10-23", "03", 704);
        const successor = { ...caregiverB, startDate: "2026-10-01", scheduleStartDate: "2026-10-01" };
        const source = successorOwnsAllSource(successor, [placeholder], "others-last");
        // These inward corrections use the client's weekend service days.
        source.client.allowSaturdayService = true;
        source.client.allowSundayService = true;
        const plan = await confirmedAssignments(
            source,
            {
                sessions: [
                    { sessionIndex: 11, serviceDate: "2026-10-17" },
                    { sessionIndex: 12, serviceDate: "2026-10-18" },
                    { sessionIndex: 13, serviceDate: "2026-10-19" },
                    { sessionIndex: 14, serviceDate: "2026-10-20" },
                    { sessionIndex: 15, serviceDate: "2026-10-22" },
                ],
            },
        );
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: successor.id, startDate: "2026-10-01", endDate: "2026-10-23", datesChanged: false }),
            expect.objectContaining({ assignmentId: placeholder.id, startDate: "2026-10-23", endDate: "2026-10-23", datesChanged: false }),
        ]);
    });

    it("treats a same-day placeholder as the head side whatever the source order of identical stored periods", async () => {
        // B stored [10-01,10-01] owns the sessions and the placeholder is listed AFTER it: the sort still puts
        // the session-less terminated one first, so the first session moving to 09-29 carries both.
        const placeholder = placeholderOn("2026-10-01", "01", 704);
        const successor = {
            ...caregiverB,
            startDate: "2026-10-01",
            scheduleStartDate: "2026-10-01",
            endDate: "2026-10-01",
            scheduleEndDate: "2026-10-01",
        };
        const plan = await confirmedAssignments(
            successorOwnsAllSource(successor, [placeholder], "others-last"),
            { sessions: [{ sessionIndex: 1, serviceDate: "2026-09-29" }] },
        );
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: placeholder.id, startDate: "2026-09-29", endDate: "2026-09-29", datesChanged: true }),
            expect.objectContaining({ assignmentId: successor.id, startDate: "2026-09-29" }),
        ]);
    });

    it("never writes a conflict for a pause between caregivers: the later caregiver's period is a record only", async () => {
        // A [10-01,10-14] (replaced) owns every session (9); B [10-22,10-23] owns none. Sessions 8 and 9
        // move to 10-15 and 10-16, which lie in neither period's outer reach for B. The confirm succeeds and
        // keeps both stored periods untouched.
        const pausedB = { ...caregiverB, startDate: "2026-10-22", scheduleStartDate: "2026-10-22" };
        const planned = [...dates.slice(0, 7), "2026-10-15", "2026-10-16"];
        const source: ServiceRecordEditSource = {
            ...handoverSource([written(1, caregiverA)]),
            requiredSessionCount: 9,
            endDate: "2026-10-23",
            assignments: [caregiverA, pausedB],
            plannedSessions: [...dates.slice(0, 7), "2026-10-22", "2026-10-23"].map((serviceDate, index) => ({
                sessionIndex: index + 1,
                serviceDate,
                originalDate: serviceDate,
                assignmentId: caregiverA.id,
                scheduleId: caregiverA.scheduleId,
                employeeId: caregiverA.employeeId,
                provenanceVersion: "case-7",
            })),
        };
        const plan = await confirmedAssignments(source, {
            sessions: [
                { sessionIndex: 8, serviceDate: planned[7]! },
                { sessionIndex: 9, serviceDate: planned[8]! },
            ],
        });
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: caregiverA.id, startDate: "2026-10-01", endDate: "2026-10-14", datesChanged: false }),
            expect.objectContaining({ assignmentId: pausedB.id, startDate: "2026-10-22", endDate: "2026-10-23", datesChanged: false }),
        ]);
    });

    it("flags an assignment whose employee_schedule disagrees with the computed dates", async () => {
        const drifted = { ...caregiverB, scheduleStartDate: "2026-10-12" };
        const source: ServiceRecordEditSource = {
            ...handoverSource([written(1, caregiverA), written(8, caregiverB)]),
            assignments: [caregiverA, drifted],
        };
        const plan = await confirmedAssignments(source, headerOnly);
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: caregiverA.id, datesChanged: false }),
            expect.objectContaining({ assignmentId: caregiverB.id, startDate: "2026-10-14", endDate: "2026-10-23", datesChanged: true }),
        ]);
    });

    it("flags no assignment as changed when a confirm leaves every date alone", async () => {
        const plan = await confirmedAssignments(
            handoverSource([written(1, caregiverA), written(8, caregiverB)]),
            headerOnly,
        );
        expect(plan.assignments).toHaveLength(2);
        expect(plan.assignments.map((assignment) => assignment.datesChanged)).toEqual([false, false]);
    });

    it("flags only the outer-edge assignment whose dates actually move", async () => {
        const moved = ["2026-10-15", "2026-10-16", "2026-10-19", "2026-10-20", "2026-10-21", "2026-10-22", "2026-10-23", "2026-10-26", "2026-10-27"];
        const plan = await confirmedAssignments(
            handoverSource([written(1, caregiverA), written(8, caregiverB)]),
            { sessions: moved.map((serviceDate, offset) => ({ sessionIndex: offset + 7, serviceDate })) },
        );
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: caregiverA.id, datesChanged: false }),
            expect.objectContaining({ assignmentId: caregiverB.id, datesChanged: true }),
        ]);
    });

    it("flags a moved start and leaves a session-less neighbour unflagged", async () => {
        const single = {
            ...caregiverB,
            startDate: "2026-09-28",
            scheduleStartDate: "2026-09-28",
            endDate: "2026-10-23",
            scheduleEndDate: "2026-10-23",
        };
        const early = {
            ...terminated,
            startDate: "2026-09-01",
            scheduleStartDate: "2026-09-01",
            endDate: "2026-09-05",
            scheduleEndDate: "2026-09-05",
        };
        const plan = await confirmedAssignments(singleOwnerSource(single, early, "extra-first"), headerOnly);
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: early.id, datesChanged: false }),
            expect.objectContaining({ assignmentId: single.id, datesChanged: true }),
        ]);
    });

    it("still moves a single caregiver's end with the last session", async () => {
        const single = {
            ...caregiverB,
            startDate: "2026-10-01",
            scheduleStartDate: "2026-10-01",
            endDate: "2026-10-23",
            scheduleEndDate: "2026-10-23",
        };
        const source = {
            ...handoverSource([written(1, single)]),
            assignments: [single],
            plannedSessions: dates.map((serviceDate, index) => ({
                sessionIndex: index + 1,
                serviceDate,
                originalDate: serviceDate,
                assignmentId: single.id,
                scheduleId: single.scheduleId,
                employeeId: single.employeeId,
                provenanceVersion: "case-7",
            })),
        };
        const plan = await confirmedAssignments(source, { sessions: [{ sessionIndex: 15, serviceDate: "2026-10-26" }] });
        expect(plan.assignments).toEqual([
            expect.objectContaining({ assignmentId: single.id, scheduleId: 702, startDate: "2026-10-01", endDate: "2026-10-26" }),
        ]);
    });
});

describe("AdminServiceRecordEditService service-day schedule replacement", () => {
    const off = { saturday: false, sunday: false, holiday: false };
    const saturdayOn = { saturday: true, sunday: false, holiday: false };
    // previewSourceSnapshot(): 3 sessions on Tue 2026-09-01 .. Thu 09-03, session 1 locked + submitted.
    // 2026-09-05 is a Saturday.
    const KEEP_LOCKED = ["2026-09-01", "2026-09-02", "2026-09-05"];

    /** The preview source with its (single) written row unlocked, so session 1 may move. */
    function unlockedSource(): ServiceRecordEditSource {
        const base = previewSourceSnapshot();
        return {
            ...base,
            sessions: base.sessions.map((session) => ({ ...session, locked: false, submittedAt: null })),
        };
    }

    async function rejection(run: () => Promise<unknown>): Promise<BadRequestException> {
        try {
            await run();
        } catch (error) {
            if (error instanceof BadRequestException) return error;
            throw error;
        }
        throw new Error("expected a BadRequestException");
    }

    function patch(
        harness: ReturnType<typeof createHarness>,
        dto: Record<string, unknown>,
    ) {
        return harness.service.updateDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: 1,
            changes: {},
            ...dto,
        } as never);
    }

    function savedChanges(harness: ReturnType<typeof createHarness>) {
        return (harness.repository.updateDraft.mock.calls.at(-1)?.[0] as { changes: Record<string, unknown> }).changes;
    }

    it.each([
        ["start minus eight", 1, "2026-08-24", false, "SERVICE_DATE_OUT_OF_RANGE"],
        ["end plus eight", 3, "2026-09-11", false, "SERVICE_DATE_OUT_OF_RANGE"],
        ["Saturday off", 3, "2026-09-05", false, "NON_BUSINESS_DATE"],
        ["branch holiday off", 3, "2026-09-04", false, "NON_BUSINESS_DATE"],
    ] as const)("rejects an admin dateMove at %s", async (_label, sessionIndex, toDate, shiftFollowing, scheduleCode) => {
        const calendar = createKrBusinessDayCalendar([...KOREAN_HOLIDAY_CALENDAR[2026]!, "2026-09-04"], {
            version: "branch-admin-dates", supportedYears: [2026],
        });
        const source = sessionIndex === 3 ? previewSourceSnapshot(3) : previewSourceSnapshot();
        const harness = createHarness({ source, calendar });
        const error = await rejection(() => patch(harness, { dateMove: { sessionIndex, toDate, shiftFollowing } }));
        expect(error.getStatus()).toBe(400);
        expect(error.getResponse()).toMatchObject({ scheduleCode, sessionIndex });
        expect(harness.repository.updateDraft).not.toHaveBeenCalled();
        expect(harness.holidayCalendar.forBranch).toHaveBeenCalledWith(BRANCH_ID, { fresh: true });
    });

    it.each([
        ["start minus seven", 1, "2026-08-25", false, false],
        ["end plus seven", 3, "2026-09-10", false, false],
        ["Saturday on", 3, "2026-09-05", true, false],
        ["branch holiday on", 3, "2026-09-04", false, true],
    ] as const)("allows an admin dateMove at %s", async (_label, sessionIndex, toDate, saturday, holiday) => {
        const source = sessionIndex === 3 ? previewSourceSnapshot(3) : previewSourceSnapshot();
        source.client.allowSaturdayService = saturday;
        source.client.allowHolidayService = holiday;
        const calendar = createKrBusinessDayCalendar([...KOREAN_HOLIDAY_CALENDAR[2026]!, "2026-09-04"], {
            version: "branch-admin-dates", supportedYears: [2026],
        });
        const harness = createHarness({ source, calendar });
        await patch(harness, { dateMove: { sessionIndex, toDate, shiftFollowing: false } });
        expect(savedChanges(harness)["sessions"]).toEqual(expect.arrayContaining([{ sessionIndex, serviceDate: toDate }]));
    });

    it("normalizes a schedule into every session date plus the server-produced toggles", async () => {
        const harness = createHarness({ source: previewSourceSnapshot() });
        await patch(harness, { schedule: { serviceDays: saturdayOn, dates: KEEP_LOCKED } });
        expect(savedChanges(harness)).toEqual({
            serviceDays: saturdayOn,
            sessions: KEEP_LOCKED.map((serviceDate, index) => ({ sessionIndex: index + 1, serviceDate })),
        });
    });

    it.each([
        ["too few dates", { serviceDays: off, dates: ["2026-09-01", "2026-09-02"] }, "SCHEDULE_COUNT_MISMATCH"],
        ["too many dates", { serviceDays: off, dates: ["2026-09-01", "2026-09-02", "2026-09-03", "2026-09-04"] }, "SCHEDULE_COUNT_MISMATCH"],
        ["a Saturday while Saturday service is off", { serviceDays: off, dates: KEEP_LOCKED }, "NON_SERVICE_DAY"],
        ["a locked session moved", { serviceDays: off, dates: ["2026-09-02", "2026-09-03", "2026-09-04"] }, "LOCKED_SESSION_DATE_CHANGED"],
        ["descending dates", { serviceDays: off, dates: ["2026-09-01", "2026-09-04", "2026-09-02"] }, "INVERTED_SERVICE_DATES"],
        ["duplicate dates", { serviceDays: off, dates: ["2026-09-01", "2026-09-02", "2026-09-02"] }, "DUPLICATE_SERVICE_DATE"],
        ["an impossible date", { serviceDays: off, dates: ["2026-09-01", "2026-09-02", "2026-09-31"] }, "INVALID_DATE"],
        ["a date in an unpopulated holiday year", { serviceDays: off, dates: ["2026-09-01", "2026-09-02", "2028-01-03"] }, "UNSUPPORTED_HOLIDAY_YEAR"],
    ])("answers %s with 400 INVALID_VALUE and the scheduleCode %s", async (_label, schedule, scheduleCode) => {
        const harness = createHarness({ source: previewSourceSnapshot() });
        const error = await rejection(() => patch(harness, { schedule }));
        expect(error.getResponse()).toMatchObject({
            code: "VALIDATION_FAILED",
            errors: [expect.objectContaining({ code: "INVALID_VALUE" })],
            scheduleCode,
        });
        expect(harness.repository.updateDraft).not.toHaveBeenCalled();
    });

    it("rejects a date before the service start", async () => {
        const harness = createHarness({ source: unlockedSource() });
        const error = await rejection(() => patch(harness, {
            schedule: { serviceDays: off, dates: ["2026-08-31", "2026-09-02", "2026-09-03"] },
        }));
        expect(error.getResponse()).toMatchObject({ scheduleCode: "SCHEDULE_BEFORE_START", sessionIndex: 1 });
    });

    it("accepts a Saturday once Saturday service is on, and uses the client's stored toggles by default", async () => {
        const harness = createHarness({ source: unlockedSource() });
        await patch(harness, { schedule: { serviceDays: saturdayOn, dates: ["2026-09-01", "2026-09-02", "2026-09-05"] } });
        expect(savedChanges(harness)["serviceDays"]).toEqual(saturdayOn);

        const source = unlockedSource();
        source.client.allowSaturdayService = true;
        const stored = createHarness({ source });
        await patch(stored, { schedule: { serviceDays: saturdayOn, dates: ["2026-09-01", "2026-09-02", "2026-09-05"] } });
        expect(stored.repository.updateDraft).toHaveBeenCalled();
        // A date move on a stored-Saturday client may land on a Saturday without any schedule.
        const written = previewSourceSnapshot(3);
        written.client.allowSaturdayService = true;
        const moved = createHarness({ source: written });
        await patch(moved, { dateMove: { sessionIndex: 3, toDate: "2026-09-05", shiftFollowing: false } });
        expect(moved.repository.updateDraft).toHaveBeenCalledTimes(1);
        expect(savedChanges(moved)["sessions"]).toEqual([{ sessionIndex: 3, serviceDate: "2026-09-05" }]);
    });

    it("refuses a schedule together with a dateMove or any per-session serviceDate", async () => {
        const harness = createHarness({ source: previewSourceSnapshot() });
        const schedule = { serviceDays: off, dates: ["2026-09-01", "2026-09-02", "2026-09-03"] };
        const withMove = await rejection(() => patch(harness, {
            schedule,
            dateMove: { sessionIndex: 2, toDate: "2026-09-03" },
        }));
        expect(withMove.getResponse()).toMatchObject({
            code: "VALIDATION_FAILED",
            errors: [expect.objectContaining({ code: "INVALID_VALUE" })],
            scheduleCode: "SCHEDULE_WITH_DATE_MOVE",
        });
        const withDates = await rejection(() => patch(harness, {
            schedule,
            changes: { sessions: [{ sessionIndex: 2, serviceDate: "2026-09-03" }] },
        }));
        expect(withDates.getResponse()).toMatchObject({ scheduleCode: "SCHEDULE_WITH_DATE_MOVE" });
        expect(harness.repository.updateDraft).not.toHaveBeenCalled();

        // Header and non-date session edits may ride along with a schedule.
        await patch(harness, {
            schedule,
            changes: { header: { momName: "수정" }, sessions: [{ sessionIndex: 2, notes: "메모" }] },
        });
        expect(savedChanges(harness)).toMatchObject({
            header: { momName: "수정" },
            serviceDays: off,
            sessions: [
                { sessionIndex: 1, serviceDate: "2026-09-01" },
                { sessionIndex: 2, notes: "메모", serviceDate: "2026-09-02" },
                { sessionIndex: 3, serviceDate: "2026-09-03" },
            ],
        });
    });

    it("refuses a malformed schedule shape without reaching the policy", async () => {
        const harness = createHarness({ source: previewSourceSnapshot() });
        for (const schedule of [
            { dates: KEEP_LOCKED },
            { serviceDays: { saturday: true, sunday: false }, dates: KEEP_LOCKED },
            { serviceDays: { saturday: "yes", sunday: false, holiday: false }, dates: KEEP_LOCKED },
            { serviceDays: off, dates: [] },
            { serviceDays: off, dates: ["2026/09/01"] },
        ]) {
            const error = await rejection(() => patch(harness, { schedule }));
            expect(error.getResponse()).toMatchObject({ code: "VALIDATION_FAILED" });
        }
        expect(harness.repository.updateDraft).not.toHaveBeenCalled();
    });

    it("keeps scheduleCode on the serialized problem body", async () => {
        const harness = createHarness({ source: previewSourceSnapshot() });
        const error = await rejection(() => patch(harness, { schedule: { serviceDays: off, dates: KEEP_LOCKED } }));
        const response = { locals: {} } as unknown as Response;
        const problem = mapHttpProblem(error, { method: "PATCH" } as Request, response);
        expect(problem).toMatchObject({
            code: "VALIDATION_FAILED",
            status: 400,
            scheduleCode: "NON_SERVICE_DAY",
            sessionIndex: 3,
        });
        // The internal message still never leaves the process.
        expect(JSON.stringify(problem)).not.toContain("not a service day");
    });

    it("keeps the toggles through a later header save", async () => {
        const harness = createHarness({ source: previewSourceSnapshot() });
        await patch(harness, { schedule: { serviceDays: saturdayOn, dates: KEEP_LOCKED } });
        const first = savedChanges(harness);
        harness.repository.findDraftById.mockResolvedValue(draft({ changes: first }));
        await patch(harness, { changes: { header: { momName: "수정" } } });
        expect(savedChanges(harness)).toEqual({ ...first, header: { momName: "수정" } });
    });

    it("never accepts service days from the client-sent changes", async () => {
        const harness = createHarness({ source: previewSourceSnapshot() });
        const error = await rejection(() => patch(harness, { changes: { serviceDays: saturdayOn } }));
        expect(error.getResponse()).toMatchObject({
            errors: [expect.objectContaining({ pointer: "/changes/serviceDays", code: "UNEXPECTED_FIELD" })],
        });
        await expect(harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {
            changes: { serviceDays: saturdayOn } as never,
        })).rejects.toBeInstanceOf(BadRequestException);
        expect(harness.repository.updateDraft).not.toHaveBeenCalled();
        expect(harness.repository.createOrResumeDraft).not.toHaveBeenCalled();
    });

    describe("source fingerprint", () => {
        async function fingerprintOf(client: Record<string, unknown>) {
            const base = sourceSnapshot();
            const harness = createHarness({ source: { ...base, client: { ...base.client, ...client } } as ServiceRecordEditSource });
            await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
            return (harness.repository.createOrResumeDraft.mock.calls[0]![0] as { sourceFingerprint: string }).sourceFingerprint;
        }

        /** The fingerprint exactly as it was computed before the toggles existed. */
        function legacyFingerprint(source: ServiceRecordEditSource) {
            const canonical = (value: unknown): string => {
                if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
                if (value !== null && typeof value === "object") {
                    return `{${Object.entries(value as Record<string, unknown>)
                        .filter(([, item]) => item !== undefined)
                        .sort(([left], [right]) => left.localeCompare(right))
                        .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
                        .join(",")}}`;
                }
                return JSON.stringify(value);
            };
            return createHash("sha256").update(canonical({
                caseId: source.caseId,
                branchName: source.branchName ?? null,
                formVersion: source.formVersion,
                requiredSessionCount: source.requiredSessionCount,
                startDate: source.startDate,
                endDate: source.endDate,
                client: {
                    id: source.client.id,
                    name: source.client.name,
                    duration: source.client.duration,
                    startDate: source.client.startDate,
                    endDate: source.client.endDate,
                },
                header: source.header,
                sessions: source.sessions,
                assignments: source.assignments,
                plannedSessions: source.plannedSessions,
                signatureMetadata: source.signatureMetadata ?? null,
                documentScope: source.documentScope ?? null,
            })).digest("hex");
        }

        it("is unchanged for an all-false client, however the false flags are stored", async () => {
            const legacy = legacyFingerprint(sourceSnapshot());
            expect(await fingerprintOf({})).toBe(legacy);
            expect(await fingerprintOf({ allowSaturdayService: false, allowSundayService: false, allowHolidayService: false }))
                .toBe(legacy);
            expect(await fingerprintOf({ allowSaturdayService: null, allowSundayService: null, allowHolidayService: null }))
                .toBe(legacy);
        });

        it("changes as soon as a toggle is turned on, and tells the toggles apart", async () => {
            const off = await fingerprintOf({});
            const saturday = await fingerprintOf({ allowSaturdayService: true });
            const sunday = await fingerprintOf({ allowSundayService: true });
            const holiday = await fingerprintOf({ allowHolidayService: true });
            expect(new Set([off, saturday, sunday, holiday]).size).toBe(4);
        });

        it("marks an open draft stale when a toggle changes elsewhere", async () => {
            const harness = createHarness();
            const first = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
            harness.repository.findActiveDraft.mockResolvedValue(first.draft);
            const base = sourceSnapshot();
            harness.repository.loadSource.mockResolvedValue({ ...base, client: { ...base.client, allowSundayService: true } });
            await expect(harness.service.getDraft(BRANCH_ID, CLIENT_ID)).resolves.toMatchObject({ sourceChanged: true });
        });
    });

    describe("preview and confirm", () => {
        async function previewAndPrepare(options: {
            source: ServiceRecordEditSource;
            changes: Record<string, unknown>;
            confirmSource?: ServiceRecordEditSource;
            confirmFingerprintOf?: ServiceRecordEditSource;
        }) {
            const harness = createHarness({ source: options.source });
            const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
            if (!started.draft) throw new Error("expected a draft");
            const activeDraft = { ...started.draft, changes: options.changes };
            (harness.repository as typeof harness.repository & { loadDraftWithSource: jest.Mock }).loadDraftWithSource =
                jest.fn().mockResolvedValue({ draft: activeDraft, source: options.source });
            const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                expectedDraftVersion: activeDraft.draftVersion,
            });
            harness.repository.confirmDraft.mockResolvedValue({ status: "confirmed" });
            await harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                expectedDraftVersion: activeDraft.draftVersion,
                previewId: preview.previewId,
                idempotencyKey: "11111111-1111-4111-8111-111111111111",
            });
            const input = harness.repository.confirmDraft.mock.calls.at(-1)?.[0] as {
                prepare: (snapshot: { draft: unknown; source: ServiceRecordEditSource }) => ServiceRecordEditConfirmPlan;
            };
            return {
                harness,
                preview,
                activeDraft,
                prepare: (draftOverride?: unknown) => input.prepare({
                    draft: draftOverride ?? activeDraft,
                    source: options.confirmSource ?? options.source,
                }),
            };
        }

        async function savedScheduleChanges(source: ServiceRecordEditSource, schedule: unknown) {
            const harness = createHarness({ source });
            await patch(harness, { schedule });
            return savedChanges(harness);
        }

        it("previews the new dates under the pending toggles and binds the toggles into the preview id", async () => {
            const source = unlockedSource();
            const changes = await savedScheduleChanges(source, {
                serviceDays: saturdayOn,
                dates: ["2026-09-01", "2026-09-02", "2026-09-05"],
            });
            const { preview } = await previewAndPrepare({ source, changes });
            expect(preview.blockingReasons).toEqual([]);
            expect(preview.serviceDays).toEqual({ before: off, after: saturdayOn });
            expect(preview.calendarVersion).toBe(`${KR_BUILTIN_CALENDAR.version}+sd-100`);
            expect(preview.after.sessions.map(({ serviceDate }) => serviceDate)).toEqual(["2026-09-01", "2026-09-02", "2026-09-05"]);

            const toggleFlipped = await previewAndPrepare({
                source,
                changes: { ...changes, serviceDays: { saturday: true, sunday: true, holiday: false } },
            });
            expect(toggleFlipped.preview.previewId).not.toBe(preview.previewId);
        });

        it("reports the stored toggles as 'before' and writes the new ones with the confirmed dates", async () => {
            const source = unlockedSource();
            source.client.allowSundayService = true;
            const changes = await savedScheduleChanges(source, {
                serviceDays: saturdayOn,
                dates: ["2026-09-01", "2026-09-02", "2026-09-05"],
            });
            const { preview, prepare } = await previewAndPrepare({ source, changes });
            expect(preview.serviceDays).toEqual({ before: { saturday: false, sunday: true, holiday: false }, after: saturdayOn });
            const plan = prepare();
            expect(plan.status).toBe("confirmed");
            expect(plan.clientServiceDays).toEqual(saturdayOn);
            expect(plan.revision).not.toBeNull();
        });

        it("plans no client write when the toggles are unchanged", async () => {
            const source = unlockedSource();
            const changes = await savedScheduleChanges(source, {
                serviceDays: off,
                dates: ["2026-09-01", "2026-09-02", "2026-09-04"],
            });
            const { prepare } = await previewAndPrepare({ source, changes });
            const plan = prepare();
            expect(plan.status).toBe("confirmed");
            expect(plan.clientServiceDays).toBeUndefined();
            expect("clientServiceDays" in plan).toBe(false);
            const header = await previewAndPrepare({ source, changes: { header: { momName: "수정" } } });
            expect(header.prepare().clientServiceDays).toBeUndefined();
        });

        it("saves a toggle-only change without a revision or document", async () => {
            const source = unlockedSource();
            const changes = await savedScheduleChanges(source, {
                serviceDays: saturdayOn,
                dates: ["2026-09-01", "2026-09-02", "2026-09-03"],
            });
            const { preview, prepare } = await previewAndPrepare({ source, changes });
            expect(preview.blockingReasons).toEqual([]);
            const plan = prepare();
            expect(plan.status).toBe("no_changes");
            expect(plan.clientServiceDays).toEqual(saturdayOn);
            expect(plan.revision).toBeNull();
            expect(plan.documentJob).toBeNull();
            expect(plan.dispatchContext).toBeNull();
        });

        /**
         * A legacy case: no stored vector, no written rows, so the dates are projected on read.
         * Under the all-off policy the 3 sessions run Thu 09-03, Fri 09-04, Mon 09-07; with
         * Saturday on the projection would put session 3 on Sat 09-05.
         */
        function legacySource(): ServiceRecordEditSource {
            const base = unlockedSource();
            return {
                ...base,
                plannedSessions: null,
                sessions: [],
                startDate: "2026-09-03",
                endDate: "2026-09-07",
                client: { ...base.client, startDate: "2026-09-03", endDate: "2026-09-07" },
            };
        }
        const LEGACY_DATES = ["2026-09-03", "2026-09-04", "2026-09-07"];

        it("stores the selected vector when a legacy case's toggles change under dates equal to its old projection", async () => {
            const source = legacySource();
            const changes = await savedScheduleChanges(source, { serviceDays: saturdayOn, dates: LEGACY_DATES });
            const { preview, prepare } = await previewAndPrepare({ source, changes });
            expect(preview.blockingReasons).toEqual([]);
            const plan = prepare();
            expect(plan.status).toBe("no_changes");
            expect(plan.clientServiceDays).toEqual(saturdayOn);
            expect(plan.materializedPlannedSessions).toEqual({
                plannedSessions: expect.any(Array),
                endDate: "2026-09-07",
            });
            expect((plan.materializedPlannedSessions!.plannedSessions as Array<{ serviceDate: string }>)
                .map(({ serviceDate }) => serviceDate)).toEqual(LEGACY_DATES);
            expect(plan.plannedSessions).toEqual(plan.materializedPlannedSessions!.plannedSessions);
            expect(plan.revision).toBeNull();
            expect(plan.documentJob).toBeNull();
            expect(plan.dispatchContext).toBeNull();
            expect(plan.startDate).toBe("2026-09-03");
        });

        it("omits the preview period when a Saturday toggle materializes the legacy vector with the same end date", async () => {
            const source = legacySource();
            const changes = await savedScheduleChanges(source, { serviceDays: saturdayOn, dates: LEGACY_DATES });
            const { preview, prepare } = await previewAndPrepare({ source, changes });
            const plan = prepare();

            expect(preview.blockingReasons).toEqual([]);
            expect(plan.status).toBe("no_changes");
            expect(plan.materializedPlannedSessions?.endDate).toBe(source.endDate);
            expect(preview).not.toHaveProperty("period");
        });

        it("recomputes the deadline when legacy materialization corrects the stored end date", async () => {
            const source = { ...legacySource(), endDate: "2026-09-10" };
            const changes = await savedScheduleChanges(source, { serviceDays: saturdayOn, dates: LEGACY_DATES });
            const { prepare } = await previewAndPrepare({ source, changes });
            const plan = prepare();
            expect(plan.status).toBe("no_changes");
            expect(plan.materializedPlannedSessions?.endDate).toBe("2026-09-07");
            expect(plan.finalizationDueAt).toBe("2026-09-07T11:00:00.000Z");
            expect("tokenExpiryMode" in plan).toBe(false);
        });

        it("keeps a legacy case with unchanged toggles at no_changes without a vector", async () => {
            const source = legacySource();
            const changes = await savedScheduleChanges(source, { serviceDays: off, dates: LEGACY_DATES });
            const { prepare } = await previewAndPrepare({ source, changes });
            const plan = prepare();
            expect(plan.status).toBe("no_changes");
            expect(plan.clientServiceDays).toBeUndefined();
            expect("materializedPlannedSessions" in plan).toBe(false);
        });

        it("keeps a stored-vector case with changed toggles and the same dates at flags only", async () => {
            const source = unlockedSource();
            const changes = await savedScheduleChanges(source, {
                serviceDays: saturdayOn,
                dates: ["2026-09-01", "2026-09-02", "2026-09-03"],
            });
            const { prepare } = await previewAndPrepare({ source, changes });
            const plan = prepare();
            expect(plan.status).toBe("no_changes");
            expect(plan.clientServiceDays).toEqual(saturdayOn);
            expect("materializedPlannedSessions" in plan).toBe(false);
        });

        async function previewOfStoredChanges(source: ServiceRecordEditSource, changes: Record<string, unknown>) {
            const harness = createHarness({ source });
            const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
            const activeDraft = { ...started.draft!, changes };
            (harness.repository as typeof harness.repository & { loadDraftWithSource: jest.Mock }).loadDraftWithSource =
                jest.fn().mockResolvedValue({ draft: activeDraft, source });
            return harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                expectedDraftVersion: activeDraft.draftVersion,
            });
        }

        it("blocks a stored date change of a locked session at preview, for a schedule draft", async () => {
            const preview = await previewOfStoredChanges(previewSourceSnapshot(), {
                serviceDays: off,
                sessions: [{ sessionIndex: 1, serviceDate: "2026-08-31" }],
            });
            expect(preview.blockingReasons).toEqual([
                expect.objectContaining({ code: "LOCKED_SESSION_DATE_CHANGED", sessionIndex: 1 }),
            ]);
        });

        it("does not hold a dateMove draft (no service days) to the locked-session guard at preview", async () => {
            const preview = await previewOfStoredChanges(previewSourceSnapshot(), {
                sessions: [{ sessionIndex: 1, serviceDate: "2026-08-31" }],
            });
            expect(preview.blockingReasons.map(({ code }) => code)).not.toContain("LOCKED_SESSION_DATE_CHANGED");
        });

        it("lets a dateMove move a locked session at PATCH and confirm exactly as before schedule replacement", async () => {
            const source = previewSourceSnapshot();
            const harness = createHarness({ source });
            await patch(harness, { dateMove: { sessionIndex: 1, toDate: "2026-09-04" } });
            const changes = savedChanges(harness);
            expect(changes["serviceDays"]).toBeUndefined();
            expect(changes["sessions"]).toEqual(expect.arrayContaining([{ sessionIndex: 1, serviceDate: "2026-09-04" }]));
            const { preview, prepare } = await previewAndPrepare({ source, changes });
            expect(preview.blockingReasons.map(({ code }) => code)).not.toContain("LOCKED_SESSION_DATE_CHANGED");
            expect(() => prepare()).not.toThrow();
        });

        it("answers a session locked after the schedule preview with REQUEST_CONFLICT and LOCKED_SESSION_DATE_CHANGED", async () => {
            // The preview saw session 1 unlocked, so moving it was fine then.
            const source = unlockedSource();
            const changes = await savedScheduleChanges(source, {
                serviceDays: off,
                dates: ["2026-09-02", "2026-09-03", "2026-09-04"],
            });
            // Then the caregiver locks/submits it: the source rows read inside the confirm
            // transaction now differ from the ones the draft was bound to.
            const lockedLater: ServiceRecordEditSource = {
                ...source,
                sessions: source.sessions.map((session) => ({
                    ...session,
                    locked: true,
                    submittedAt: "2026-09-02T04:00:00.000Z",
                })),
            };
            const { prepare, activeDraft } = await previewAndPrepare({ source, changes, confirmSource: lockedLater });
            // The ORIGINAL draft, still bound to the unlocked source's fingerprint.
            expect(() => prepare(activeDraft)).toThrow(
                expect.objectContaining({
                    response: expect.objectContaining({
                        code: "REQUEST_CONFLICT",
                        blockingReasons: [expect.objectContaining({ code: "LOCKED_SESSION_DATE_CHANGED", sessionIndex: 1 })],
                    }),
                }),
            );
        });

        it("still reports a stale source for a non-schedule draft whose rows changed", async () => {
            const source = unlockedSource();
            const lockedLater: ServiceRecordEditSource = {
                ...source,
                sessions: source.sessions.map((session) => ({ ...session, locked: true, submittedAt: "2026-09-02T04:00:00.000Z" })),
            };
            const { prepare, activeDraft } = await previewAndPrepare({
                source,
                changes: { header: { momName: "수정" } },
                confirmSource: lockedLater,
            });
            expect(() => prepare(activeDraft)).toThrow(
                expect.objectContaining({
                    response: expect.objectContaining({ code: "SERVICE_RECORD_WRITE_TARGET_CHANGED", sourceChanged: true }),
                }),
            );
        });
    });
});

describe("AdminServiceRecordEditService resume replan", () => {
    // The real incident with synthetic ids: A served 10-01, was replaced when service resumed on 10-14 with B.
    const A_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const B_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const OLD_DATES = [
        "2026-10-01", "2026-10-02", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-12", "2026-10-13",
        "2026-10-14", "2026-10-15", "2026-10-16", "2026-10-19", "2026-10-20", "2026-10-21", "2026-10-22", "2026-10-23",
    ];
    // Written down by hand from the calendar, not computed with the code under test.
    const NEW_DATES = [
        "2026-10-01", "2026-10-14", "2026-10-15", "2026-10-16", "2026-10-19", "2026-10-20", "2026-10-21",
        "2026-10-22", "2026-10-23", "2026-10-26", "2026-10-27", "2026-10-28", "2026-10-29", "2026-10-30", "2026-11-02",
    ];
    const golden = { fromSessionIndex: 2, resumeDate: "2026-10-14" };

    function goldenSource(status = "IN_PROGRESS"): ServiceRecordEditSource {
        const base = previewSourceSnapshot();
        const row = (index: number) => ({
            ...base.sessions[0]!,
            id: `day-${index}`,
            sourceRowId: `day-${index}`,
            scheduleId: index === 1 ? 55 : 56,
            sessionIndex: index,
            rawCaseSessionIndex: index,
            rawSessionIndex: index,
            serviceDate: OLD_DATES[index - 1]!,
            answers: { bath: "실시" },
            notes: `메모 ${index}`,
            momApproval: "approved",
            clientSignature: "signature",
            clientSignedAt: `${NEW_DATES[index - 1]}T09:00:00.000Z`,
            locked: true,
            // 18:00 KST on the date the session is about to get, so the golden case has no warnings.
            submittedAt: `${NEW_DATES[index - 1]}T09:00:00.000Z`,
            employeeId: index === 1 ? 9 : 10,
            employeeNameSnapshot: index === 1 ? "관리사A" : "관리사B",
        });
        const assignmentA = {
            ...base.assignments[0]!,
            id: A_ID, scheduleId: 55, employeeId: 9, employeeName: "관리사A", primaryEmployeeId: 9, primaryEmployeeName: "관리사A",
            startDate: "2026-10-01", endDate: "2026-10-14", scheduleStartDate: "2026-10-01", scheduleEndDate: "2026-10-14", replaced: true,
        };
        const assignmentB = {
            ...assignmentA,
            id: B_ID, scheduleId: 56, employeeId: 10, employeeName: "관리사B", primaryEmployeeId: 10, primaryEmployeeName: "관리사B",
            startDate: "2026-10-14", endDate: "2026-10-23", scheduleStartDate: "2026-10-14", scheduleEndDate: "2026-10-23", replaced: false,
        };
        return {
            ...base,
            caseLifecycle: { ...base.caseLifecycle, status, finalizationDueAt: "2026-10-23T11:00:00.000Z" },
            requiredSessionCount: OLD_DATES.length,
            startDate: OLD_DATES[0]!,
            endDate: OLD_DATES.at(-1)!,
            client: { ...base.client, startDate: OLD_DATES[0]!, endDate: OLD_DATES.at(-1)! },
            sessions: OLD_DATES.map((_date, offset) => row(offset + 1)),
            assignments: [assignmentA, assignmentB],
            plannedSessions: OLD_DATES.map((serviceDate, offset) => ({
                sessionIndex: offset + 1,
                serviceDate,
                originalDate: serviceDate,
                assignmentId: offset === 0 ? A_ID : B_ID,
                scheduleId: offset === 0 ? 55 : 56,
                employeeId: offset === 0 ? 9 : 10,
                provenanceVersion: "case-7",
            })),
        } as ServiceRecordEditSource;
    }

    /**
     * Resume day: only session 1 is written (by A) and the persisted vector still gives every session
     * to A, because the replacement flow never rewrites it. B took over on 10-14 and is active.
     */
    function resumeDaySource(): ServiceRecordEditSource {
        const base = goldenSource();
        return {
            ...base,
            sessions: base.sessions.slice(0, 1),
            plannedSessions: OLD_DATES.map((serviceDate, offset) => ({
                sessionIndex: offset + 1,
                serviceDate,
                originalDate: serviceDate,
                assignmentId: A_ID,
                scheduleId: 55,
                employeeId: 9,
                provenanceVersion: "case-7",
            })),
        } as ServiceRecordEditSource;
    }

    /** The golden incident after its dates were already corrected by hand, but not its assignment boundary. */
    function datesOnlyCorrectedSource(overrides: { aEnd?: string; dueAt?: string } = {}): ServiceRecordEditSource {
        const base = goldenSource();
        return {
            ...base,
            caseLifecycle: { ...base.caseLifecycle, finalizationDueAt: overrides.dueAt ?? "2026-11-02T11:00:00.000Z" },
            endDate: "2026-11-02",
            client: { ...base.client, endDate: "2026-11-02" },
            sessions: base.sessions.map((session) => ({ ...session, serviceDate: NEW_DATES[session.sessionIndex - 1]! })),
            assignments: base.assignments.map((assignment) => (assignment.id === A_ID
                ? { ...assignment, endDate: overrides.aEnd ?? "2026-10-14", scheduleEndDate: overrides.aEnd ?? "2026-10-14" }
                : { ...assignment, endDate: "2026-11-02", scheduleEndDate: "2026-11-02" })),
            plannedSessions: (base.plannedSessions as Array<Record<string, unknown>>).map((entry) => ({
                ...entry,
                serviceDate: NEW_DATES[(entry["sessionIndex"] as number) - 1],
            })),
        } as ServiceRecordEditSource;
    }

    async function rejection(run: () => Promise<unknown>): Promise<BadRequestException> {
        try {
            await run();
        } catch (error) {
            if (error instanceof BadRequestException) return error;
            throw error;
        }
        throw new Error("expected a BadRequestException");
    }

    function patch(harness: ReturnType<typeof createHarness>, dto: Record<string, unknown>) {
        return harness.service.updateDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, { expectedDraftVersion: 1, changes: {}, ...dto } as never);
    }

    function savedChanges(harness: ReturnType<typeof createHarness>) {
        return (harness.repository.updateDraft.mock.calls.at(-1)?.[0] as { changes: Record<string, unknown> }).changes;
    }

    async function conflictBody(run: () => Promise<unknown>): Promise<Record<string, unknown>> {
        try {
            await run();
        } catch (error) {
            if (error instanceof ConflictException) return error.getResponse() as Record<string, unknown>;
            throw error;
        }
        throw new Error("expected a ConflictException");
    }

    /** Previews a stored draft, confirms it with that preview id and returns the plan `prepare` builds. */
    async function previewAndConfirm(
        source: ServiceRecordEditSource,
        changes: Record<string, unknown>,
        confirmSource: ServiceRecordEditSource = source,
    ) {
        const harness = createHarness({ source });
        const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
        if (!started.draft) throw new Error("expected a draft");
        const activeDraft = { ...started.draft, changes };
        harness.repository.findDraftById.mockResolvedValue(activeDraft);
        const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
        });
        harness.repository.confirmDraft.mockResolvedValue({ status: "confirmed" });
        await harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
            previewId: preview.previewId,
            idempotencyKey: "11111111-1111-4111-8111-111111111111",
        });
        const input = harness.repository.confirmDraft.mock.calls.at(-1)?.[0] as {
            prepare: (snapshot: { draft: unknown; source: ServiceRecordEditSource }) => ServiceRecordEditConfirmPlan;
        };
        return {
            harness,
            preview,
            activeDraft,
            prepare: () => input.prepare({ draft: activeDraft, source: confirmSource }),
        };
    }

    async function startHouseholdDraft(
        source: ServiceRecordEditSource,
        changes: ServiceRecordEditJsonValue,
        household: ServiceRecordEditHouseholdSnapshot,
    ) {
        const harness = createHarness({ source });
        const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
        if (!started.draft) throw new Error("expected a draft");
        const activeDraft = { ...started.draft, changes };
        const repository = harness.repository as typeof harness.repository & { loadDraftWithSource: jest.Mock };
        repository.loadDraftWithSource = jest.fn().mockResolvedValue({ draft: activeDraft, source, household });
        return { harness, activeDraft, repository };
    }

    async function previewAndConfirmHousehold(
        source: ServiceRecordEditSource,
        changes: ServiceRecordEditJsonValue,
        household: ServiceRecordEditHouseholdSnapshot,
        beforePreview?: (service: AdminServiceRecordEditService) => void,
    ) {
        const { harness, activeDraft, repository } = await startHouseholdDraft(source, changes, household);
        beforePreview?.(harness.service);
        const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
        });
        repository.confirmDraft.mockResolvedValue({ status: "confirmed" });
        await harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
            expectedDraftVersion: activeDraft.draftVersion,
            previewId: preview.previewId,
            idempotencyKey: "11111111-1111-4111-8111-111111111111",
        });
        const input = repository.confirmDraft.mock.calls.at(-1)?.[0] as ServiceRecordEditConfirmInput;
        return {
            harness,
            preview,
            activeDraft,
            prepare: (h = household) => input.prepare({ draft: activeDraft, source, household: h }),
        };
    }

    async function goldenChanges(source = goldenSource()) {
        const harness = createHarness({ source });
        await patch(harness, { resumeReplan: golden });
        return savedChanges(harness);
    }

    function hashPreviewPayload(value: unknown): string {
        function serialize(input: unknown): string {
            if (Array.isArray(input)) return `[${input.map(serialize).join(",")}]`;
            if (input && typeof input === "object") {
                const sorted = Object.entries(input).sort(([left], [right]) => left.localeCompare(right));
                return `{${sorted.map(([key, item]) => `${JSON.stringify(key)}:${serialize(item)}`).join(",")}}`;
            }
            return JSON.stringify(input);
        }
        return `srp_${createHash("sha256").update(serialize(value)).digest("hex")}`;
    }

    describe("non-resume preview periods", () => {
        function novemberSource(): ServiceRecordEditSource {
            const base = goldenSource();
            const dates = [
                "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-16",
                "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-23",
                "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-12-01",
            ];
            const startDate = "2026-11-10";
            const endDate = "2026-11-30";
            const boundary = "2026-11-17";
            const assignments = [
                { ...base.assignments[0]!, startDate, endDate: boundary, scheduleStartDate: startDate, scheduleEndDate: boundary },
                { ...base.assignments[1]!, startDate: boundary, endDate, scheduleStartDate: boundary, scheduleEndDate: endDate },
            ];
            const plannedSessions = dates.map((serviceDate, index) => {
                const owner = assignments[index < 6 ? 0 : 1]!;
                return {
                    sessionIndex: index + 1, serviceDate, originalDate: serviceDate,
                    assignmentId: owner.id!, scheduleId: owner.scheduleId, employeeId: owner.employeeId, provenanceVersion: "case-7",
                };
            });
            return {
                ...base, startDate, endDate, assignments, plannedSessions,
                client: { ...base.client, startDate, endDate },
                sessions: plannedSessions.map(({ serviceDate, sessionIndex, scheduleId, employeeId }) => ({
                    ...base.sessions[sessionIndex - 1]!, serviceDate, scheduleId, employeeId,
                })),
            };
        }

        it("previews the exact dates the confirm plan writes", async () => {
            const { preview, prepare } = await previewAndConfirm(novemberSource(), {
                sessions: [{ sessionIndex: 14, serviceDate: "2026-11-30" }],
            });
            expect(preview.blockingReasons).toEqual([]);
            const { previewId, period, assignmentPeriods, ...basePayload } = preview;
            expect(previewId).toBe(hashPreviewPayload(basePayload));
            const plan = prepare();
            expect(plan.status).toBe("confirmed");
            expect(period?.after).toEqual({ startDate: plan.startDate, endDate: plan.endDate });
            expect(assignmentPeriods?.map(({ assignmentId }) => assignmentId)).toEqual([B_ID]);
            for (const { assignmentId, after } of assignmentPeriods!) {
                expect(plan.assignments.find((write) => write.assignmentId === assignmentId)).toEqual(
                    expect.objectContaining({ ...after, datesChanged: true }),
                );
            }
        });

        it("omits both period keys when confirmation has no changes to write", async () => {
            const { preview, prepare } = await previewAndConfirm(novemberSource(), {});
            expect(preview.blockingReasons).toEqual([]);
            expect(Object.keys(preview)).not.toContain("period");
            expect(Object.keys(preview)).not.toContain("assignmentPeriods");
            expect(prepare().status).toBe("no_changes");
        });

        it("omits both period keys when an empty future note is the only draft change", async () => {
            const source = previewSourceSnapshot();
            source.endDate = "2026-09-02";
            source.sessions = source.sessions.filter((session) => session.sessionIndex !== 3);
            const { preview, prepare } = await previewAndConfirm(source, { sessions: [{ sessionIndex: 3, notes: "" }] });
            const plan = prepare();
            expect(preview.blockingReasons).toEqual([]);
            expect(preview.contentChanges.changedSessionIndexes).toEqual([3]);
            expect(plan.status).toBe("no_changes");
            expect(plan.endDate).toBe("2026-09-03");
            expect(plan.materializedPlannedSessions).toBeUndefined();
            expect(preview).not.toHaveProperty("period");
            expect(preview).not.toHaveProperty("assignmentPeriods");
        });

        it("shows only the case end written when a Saturday toggle materializes the legacy vector", async () => {
            const base = previewSourceSnapshot();
            const source = {
                ...base,
                sessions: [],
                plannedSessions: null,
                startDate: "2026-09-09",
                endDate: "2026-09-14",
            };
            const { preview, prepare } = await previewAndConfirm(source, {
                serviceDays: { saturday: true, sunday: false, holiday: false },
            });
            const plan = prepare();
            expect(preview.blockingReasons).toEqual([]);
            expect(plan.status).toBe("no_changes");
            expect(plan.materializedPlannedSessions?.endDate).toBe("2026-09-11");
            expect(preview.period).toEqual({
                before: { startDate: source.startDate, endDate: source.endDate },
                after: { startDate: source.startDate, endDate: plan.materializedPlannedSessions?.endDate },
            });
            expect(preview).not.toHaveProperty("assignmentPeriods");
        });

        it("omits period changes for a shared-household Saturday toggle that confirm refuses", async () => {
            const source = {
                ...previewSourceSnapshot(),
                sessions: [],
                plannedSessions: null,
                startDate: "2026-09-09",
                endDate: "2026-09-14",
                sharedHousehold: true,
            };
            const harness = createHarness({ source });
            const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {}, source.caseId);
            if (!started.draft) throw new Error("expected a draft");
            const activeDraft = {
                ...started.draft,
                changes: { serviceDays: { saturday: true, sunday: false, holiday: false } },
            };
            harness.repository.findDraftById.mockResolvedValue(activeDraft);
            const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                expectedDraftVersion: activeDraft.draftVersion,
            });

            harness.repository.confirmDraft.mockImplementation(async ({ prepare }: ServiceRecordEditConfirmInput) => {
                await prepare({ draft: activeDraft, source });
                throw new Error("expected confirm to refuse the plan");
            });
            await expect(harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                expectedDraftVersion: activeDraft.draftVersion,
                previewId: preview.previewId,
                idempotencyKey: "11111111-1111-4111-8111-111111111111",
            })).rejects.toMatchObject({
                response: {
                    code: "REQUEST_CONFLICT",
                    blockingReasons: [{ code: "SHARED_HOUSEHOLD_SERVICE_DAYS" }],
                },
            });
            expect(preview.blockingReasons).toEqual([expect.objectContaining({ code: "SHARED_HOUSEHOLD_SERVICE_DAYS" })]);
            expect(preview.signatureMetadata.treatment).toBe("manual_review");
            expect(preview).not.toHaveProperty("period");
            expect(preview).not.toHaveProperty("assignmentPeriods");
        });

        function legacyPeriodSource(): ServiceRecordEditSource {
            return {
                ...previewSourceSnapshot(),
                sessions: [],
                plannedSessions: null,
                startDate: "2026-09-09",
                endDate: "2026-09-14",
            };
        }

        it("omits both periods for a shared-household Saturday toggle with a header edit", async () => {
            const source = legacyPeriodSource();
            const changes = {
                header: { momName: "수정" },
                serviceDays: { saturday: true, sunday: false, holiday: false },
            };
            const { preview: unsharedPreview } = await previewAndConfirm(source, changes);
            expect(unsharedPreview.period).toEqual({
                before: { startDate: "2026-09-09", endDate: "2026-09-14" },
                after: { startDate: "2026-09-09", endDate: "2026-09-11" },
            });
            expect(unsharedPreview.assignmentPeriods).toHaveLength(1);

            const sharedSource = { ...source, sharedHousehold: true };
            const harness = createHarness({ source: sharedSource });
            const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {}, sharedSource.caseId);
            if (!started.draft) throw new Error("expected a draft");
            const activeDraft = { ...started.draft, changes };
            harness.repository.findDraftById.mockResolvedValue(activeDraft);
            const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                expectedDraftVersion: activeDraft.draftVersion,
            });

            harness.repository.confirmDraft.mockImplementation(async ({ prepare }: ServiceRecordEditConfirmInput) => {
                await prepare({ draft: activeDraft, source: sharedSource });
                throw new Error("expected confirm to refuse the plan");
            });
            await expect(harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                expectedDraftVersion: activeDraft.draftVersion,
                previewId: preview.previewId,
                idempotencyKey: "11111111-1111-4111-8111-111111111111",
            })).rejects.toMatchObject({
                response: {
                    code: "REQUEST_CONFLICT",
                    blockingReasons: [{ code: "SHARED_HOUSEHOLD_SERVICE_DAYS" }],
                },
            });
            expect(preview.blockingReasons).toEqual([expect.objectContaining({ code: "SHARED_HOUSEHOLD_SERVICE_DAYS" })]);
            expect(preview.signatureMetadata).toEqual({ ...unsharedPreview.signatureMetadata, treatment: "manual_review" });
            expect(preview).not.toHaveProperty("period");
            expect(preview).not.toHaveProperty("assignmentPeriods");
        });

        const moveHouseholdSession = { sessions: [{ sessionIndex: 3, serviceDate: "2026-09-04" }] };
        const outdatedScreenReason = {
            code: "HOUSEHOLD_SCREEN_OUTDATED",
            message: "화면이 오래되어 이 변경을 확인할 수 없어요. 페이지를 새로 고친 뒤 다시 시도해 주세요.",
        };

        function householdFixture() {
            const source = { ...previewSourceSnapshot(), sharedHousehold: true };
            const siblingSource = previewSourceSnapshot();
            const sibling = {
                ...siblingSource,
                sharedHousehold: true,
                caseId: "23232323-2323-4323-8323-232323232323",
                header: { ...siblingSource.header, babyName: "둘째" },
            };
            const household: ServiceRecordEditHouseholdSnapshot = {
                editedParticipates: true, participants: [{ source: sibling }], nonParticipants: [],
            };
            return { source, sibling, household };
        }

        function householdWithSignedSiblingDay() {
            const { source, sibling, household } = householdFixture();
            const day = {
                ...sibling.sessions[0]!,
                id: "sibling-day-3",
                sourceRowId: "sibling-day-3",
                sessionIndex: 3,
                rawCaseSessionIndex: 3,
                rawSessionIndex: 3,
                serviceDate: "2026-09-03",
            };
            return {
                source,
                sibling,
                day,
                household: { ...household, participants: [{ source: { ...sibling, sessions: [...sibling.sessions, day] } }] },
            };
        }

        it("attaches the household block to a shared-household date edit and keeps the policy's signature treatment", async () => {
            const { source, household } = householdFixture();
            const { preview } = await previewAndConfirmHousehold(source, moveHouseholdSession, household);

            expect(preview.blockingReasons).toEqual([]);
            expect(preview.signatureMetadata.treatment).toBe("preserve_existing");
            expect(preview.household?.records).toHaveLength(2);
            expect(preview.household?.records.filter(({ edited }) => edited)).toEqual([
                expect.objectContaining({ record: expect.objectContaining({ caseId: source.caseId }) }),
            ]);
            const { previewId, period, assignmentPeriods, ...rest } = preview;
            void period;
            void assignmentPeriods;
            expect(previewId).toBe(hashPreviewPayload(rest));
        });

        it("a household preview is blocked for a caller that cannot display it", async () => {
            const { source, household } = householdFixture();
            const { harness, activeDraft } = await startHouseholdDraft(source, moveHouseholdSession, household);
            const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                expectedDraftVersion: activeDraft.draftVersion,
            }, { householdDisplay: false });

            expect(preview).not.toHaveProperty("household");
            expect(preview).not.toHaveProperty("period");
            expect(preview).not.toHaveProperty("assignmentPeriods");
            expect(preview.blockingReasons).toEqual([outdatedScreenReason]);
            expect(preview.signatureMetadata.treatment).toBe("manual_review");
        });

        it("and its confirm is refused and prepares no plan", async () => {
            const { source, household } = householdFixture();
            const { harness, activeDraft, repository } = await startHouseholdDraft(source, moveHouseholdSession, household);
            const previewDto = { expectedDraftVersion: activeDraft.draftVersion };
            const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, previewDto, { householdDisplay: true });
            const blocked = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, previewDto, { householdDisplay: false });
            expect(preview.household).toBeDefined();

            const write = jest.fn();
            repository.confirmDraft.mockImplementation(async ({ prepare }: ServiceRecordEditConfirmInput) => {
                write(prepare({ draft: activeDraft, source, household }));
                return { status: "confirmed" };
            });

            await expect(harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                ...previewDto,
                previewId: preview.previewId,
                idempotencyKey: "11111111-1111-4111-8111-111111111111",
            }, { householdDisplay: false })).rejects.toMatchObject({
                status: 409,
                response: {
                    code: "REQUEST_STALE",
                    previewId: blocked.previewId,
                    sourceCaseVersion: preview.sourceCaseVersion,
                    sourceFingerprint: preview.sourceFingerprint,
                },
            });
            expect(write).not.toHaveBeenCalled();
        });

        it("a caller that gives no options can display households", async () => {
            const { source, household } = householdFixture();
            const { harness, activeDraft } = await startHouseholdDraft(source, moveHouseholdSession, household);
            const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                expectedDraftVersion: activeDraft.draftVersion,
            });

            expect(preview.household?.records).toHaveLength(2);
        });

        it("returns the household plan from prepare", async () => {
            const { source, sibling, household } = householdFixture();
            const { prepare } = await previewAndConfirmHousehold(source, moveHouseholdSession, household);

            const plan = await prepare();
            expect(plan.household?.participants.map(({ caseId }) => caseId)).toEqual([source.caseId, sibling.caseId]);
            expect(plan.household?.participants.find(({ caseId }) => caseId === sibling.caseId)?.casePlan)
                .toMatchObject({ caseId: sibling.caseId });
        });

        it("plans each moved sibling with its own revision and job keys", async () => {
            const { source, sibling, household } = householdFixture();
            const { caseLifecycle, sessions } = completeSourceSnapshot();
            const complete = {
                ...sibling,
                caseId: "24242424-2424-4424-8424-242424242424",
                header: { ...sibling.header, babyName: "셋째" },
                caseLifecycle,
                sessions,
            };
            const { activeDraft, prepare } = await previewAndConfirmHousehold(source, moveHouseholdSession, {
                ...household,
                participants: [{ source: complete }, { source: sibling }],
            });

            const plan = await prepare();
            expect(plan.household?.participants.map(({ caseId, casePlan }) => [caseId, casePlan?.caseId])).toEqual([
                [source.caseId, undefined], [sibling.caseId, sibling.caseId], [complete.caseId, complete.caseId],
            ]);
            for (const record of [sibling, complete]) {
                const casePlan = plan.household?.participants.find(({ caseId }) => caseId === record.caseId)?.casePlan;
                const partial = record === sibling;
                expect(casePlan).toMatchObject({
                    newSessions: [],
                    revision: {
                        branchId: BRANCH_ID,
                        serviceRecordCaseId: record.caseId,
                        actorUserId: ACTOR_ID,
                        beforeSnapshot: { header: record.header },
                        payload: { caseId: record.caseId, completeness: partial ? "partial" : "complete" },
                    },
                    dispatchContext: {
                        serviceRecordCaseId: record.caseId,
                        branchId: BRANCH_ID,
                        clientId: CLIENT_ID,
                    },
                    documentStatus: partial ? "waiting_for_completion" : "capability_unverified",
                    documentJob: {
                        requestKey: `service-record-revision:${record.caseId}:${activeDraft.id}`,
                        activeKey: `service-record-revision:${record.caseId}`,
                        payload: {
                            context: { serviceRecordCaseId: record.caseId },
                            completeness: partial ? "partial" : "complete",
                            periodChanged: false,
                        },
                    },
                    contractOperation: { status: "not_required" },
                    receiptOperation: { status: "not_required" },
                });
                expect(casePlan?.plannedSessions).toEqual(expect.arrayContaining([
                    expect.objectContaining({ sessionIndex: 3, serviceDate: "2026-09-04" }),
                ]));
                expect(casePlan?.sessions).toHaveLength(record.sessions.length);
            }
        });

        it("preview sibling rows equal the sibling plan's writes", async () => {
            const { source, sibling, day, household } = householdWithSignedSiblingDay();
            const { preview, prepare } = await previewAndConfirmHousehold(source, moveHouseholdSession, household);
            const plan = await prepare();
            const casePlan = plan.household?.participants.find(({ caseId }) => caseId === sibling.caseId)?.casePlan;
            const previewRows = preview.household?.records.find(({ record }) => record.caseId === sibling.caseId)?.sessions;
            const write = casePlan?.sessions.find(({ sourceRowId }) => sourceRowId === day.sourceRowId);

            expect(write).toMatchObject({ serviceDate: "2026-09-04" });
            expect(previewRows).toEqual([{ sessionIndex: day.sessionIndex, before: day.serviceDate, after: write?.serviceDate }]);
        });

        it("a signed sibling session keeps its signature and waits for completion", async () => {
            const { source, sibling, day, household } = householdWithSignedSiblingDay();
            const { prepare } = await previewAndConfirmHousehold(source, moveHouseholdSession, household);
            const plan = await prepare();
            const casePlan = plan.household?.participants.find(({ caseId }) => caseId === sibling.caseId)?.casePlan;

            expect(casePlan?.sessions.find(({ sourceRowId }) => sourceRowId === day.sourceRowId)).toEqual({
                sourceRowId: day.sourceRowId,
                serviceDate: "2026-09-04",
                answers: day.answers,
                etcService: day.etcService,
                notes: day.notes,
                paymentConfirmed: day.paymentConfirmed,
            });
            expect(casePlan).toMatchObject({
                documentStatus: "waiting_for_completion",
                documentJob: { payload: { completeness: "partial" } },
                revision: {
                    payload: {
                        completeness: "partial",
                        sessions: expect.arrayContaining([expect.objectContaining({
                            sessionIndex: day.sessionIndex,
                            serviceDate: "2026-09-04",
                            locked: day.locked,
                            submittedAt: day.submittedAt,
                            clientSignature: day.clientSignature,
                            clientSignedAt: day.clientSignedAt,
                        })]),
                    },
                },
            });
        });

        it("a sibling already at the target gets no case plan", async () => {
            const { source, sibling, household } = householdFixture();
            const target = "2026-09-04";
            if (!Array.isArray(sibling.plannedSessions)) throw new Error("expected planned sessions");
            const plannedSessions = sibling.plannedSessions.map((session) =>
                session && typeof session === "object" && !Array.isArray(session) && session["sessionIndex"] === 3
                    ? { ...session, serviceDate: target }
                    : session);
            const { preview, prepare } = await previewAndConfirmHousehold(source, moveHouseholdSession, {
                ...household,
                participants: [{ source: { ...sibling, endDate: target, plannedSessions } }],
            });
            const plan = await prepare();
            const previewRecord = preview.household?.records.find(({ record }) => record.caseId === sibling.caseId);
            const participant = plan.household?.participants.find(({ caseId }) => caseId === sibling.caseId);

            expect(previewRecord).toMatchObject({ edited: false });
            expect(previewRecord).not.toHaveProperty("sessions");
            expect(participant).toMatchObject({ caseId: sibling.caseId });
            expect(participant).not.toHaveProperty("casePlan");
        });

        it.each(["different session dates", "no matching participant"])("refuses confirm when a hashed sibling has %s", async (mismatch) => {
            const { source, sibling, household } = householdFixture();
            const { preview, prepare } = await previewAndConfirmHousehold(source, moveHouseholdSession, household, (service) => {
                const applyHouseholdEdit = service["applyHouseholdEdit"].bind(service);
                const target = service as unknown as { applyHouseholdEdit: typeof applyHouseholdEdit };
                jest.spyOn(target, "applyHouseholdEdit").mockImplementation((...args) => {
                    const result = applyHouseholdEdit(...args);
                    const householdPreview = result.preview.household;
                    if (!householdPreview) throw new Error("expected a household preview");
                    return {
                        ...result,
                        preview: {
                            ...result.preview,
                            household: {
                                ...householdPreview,
                                records: householdPreview.records.map((entry) => entry.record.caseId === sibling.caseId
                                    ? mismatch === "different session dates"
                                        ? { ...entry, sessions: [{ sessionIndex: 3, before: "2026-09-03", after: "2026-09-05" }] }
                                        : { ...entry, record: { ...entry.record, caseId: "25252525-2525-4525-8525-252525252525" } }
                                    : entry),
                            },
                        },
                    };
                });
            });

            expect(preview.blockingReasons).toEqual([]);
            const write = jest.fn();
            const conflict = await conflictBody(async () => write(await prepare()));
            expect(conflict["code"]).toBe("REQUEST_CONFLICT");
            expect(conflict).not.toHaveProperty("blockingReasons");
            expect(write).not.toHaveBeenCalled();
        });

        describe("household period on the edited record", () => {
            const storedEnd = "2026-09-04";
            const laterEnd = "2026-09-07";
            const moveSessionEarlier = { sessions: [{ sessionIndex: 2, serviceDate: "2026-09-03" }] };

            function withPeriod(source: ServiceRecordEditSource, endDate: string, assignmentEnd: string): ServiceRecordEditSource {
                const plannedSessions = source.plannedSessions;
                if (!Array.isArray(plannedSessions)) throw new Error("expected planned sessions");
                const lastSession = plannedSessions[2];
                if (!lastSession || typeof lastSession !== "object" || Array.isArray(lastSession)) {
                    throw new Error("expected session 3");
                }
                return {
                    ...source,
                    endDate,
                    client: { ...source.client, endDate: storedEnd },
                    assignments: source.assignments.map((row) => ({ ...row, endDate: assignmentEnd, scheduleEndDate: storedEnd })),
                    plannedSessions: [...plannedSessions.slice(0, 2), { ...lastSession, serviceDate: endDate, originalDate: endDate }],
                };
            }

            function previewEarlierSession(siblingEnd = laterEnd, editedAssignmentEnd = storedEnd, move = moveSessionEarlier) {
                const { source, sibling, household } = householdFixture();
                return previewAndConfirmHousehold(withPeriod(source, storedEnd, editedAssignmentEnd), move, {
                    ...household,
                    participants: [{ source: withPeriod(sibling, siblingEnd, storedEnd) }],
                });
            }

            it("confirm plan golden: the per-record builder changes nothing", async () => {
                const rowId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
                const prepareDraftId = "44444444-4444-4444-8444-444444444444";
                jest.mocked(randomUUID).mockReturnValueOnce(rowId);
                const { plan: singlePlan } = await planWith({
                    document: pinnedFactsSource().document,
                    receiptTokens: [liveToken()],
                }, {
                    prepareDraftId,
                    changes: {
                        header: { momName: "수정산모" },
                        sessions: [
                            { sessionIndex: 2, answers: {}, notes: "관리자 미래 메모" },
                            { sessionIndex: 3, serviceDate: "2026-09-04" },
                        ],
                    },
                });
                expect(singlePlan).toMatchObject({
                    endDate: "2026-09-04",
                    header: { momName: "수정산모" },
                    newSessions: [{ sourceRowId: rowId, sessionIndex: 2 }],
                    documentJob: { requestKey: `service-record-revision:${CASE_ID}:${prepareDraftId}` },
                    contractOperation: { status: "pending" },
                    receiptOperation: { status: "pending" },
                });

                const { preview, prepare } = await previewEarlierSession();
                const twinPlan = await prepare();
                expect(twinPlan.endDate).toBe(laterEnd);
                expect(preview.after.endDate).not.toBe(laterEnd);

                expect([hashConfirmPlan(singlePlan), hashConfirmPlan(twinPlan)]).toEqual([
                    "4cf8b2c7db4a75aaac0f352606627b5d7a9a743fbd4aafb3deed27621e8237d1",
                    "f5f679884e3aa27fc7fc51505ff29110c618ec43f1ec570a26072261bc0817fb",
                ]);
            });

            it("the edited record's plan takes the household period", async () => {
                const { prepare } = await previewEarlierSession();
                const plan = await prepare();

                expect(plan.endDate).toBe(laterEnd);
                expect(plan.startDate).toBe(plan.household?.startDate);
                expect(plan.endDate).toBe(plan.household?.endDate);
            });

            it("the revision payload carries the household period", async () => {
                const { prepare } = await previewEarlierSession();
                const plan = await prepare();

                expect(plan.revision?.payload).toMatchObject({
                    startDate: plan.household?.startDate,
                    endDate: laterEnd,
                });
            });

            it("uses the sibling's earlier start in the plan and revision without changing the edited vector", async () => {
                const { source, sibling, household } = householdFixture();
                const siblingStart = "2026-08-31";
                const laterSibling = withPeriod(sibling, laterEnd, storedEnd);
                const [firstSession, ...laterSessions] = Array.isArray(laterSibling.plannedSessions) ? laterSibling.plannedSessions : [];
                if (!firstSession || typeof firstSession !== "object" || Array.isArray(firstSession)) {
                    throw new Error("expected sibling session 1");
                }
                const earlierSibling = {
                    ...laterSibling,
                    startDate: siblingStart,
                    sessions: sibling.sessions.map((day) => day.sessionIndex === 1 ? { ...day, serviceDate: siblingStart } : day),
                    plannedSessions: [{ ...firstSession, serviceDate: siblingStart, originalDate: siblingStart }, ...laterSessions],
                };
                const { preview, prepare } = await previewAndConfirmHousehold(withPeriod(source, storedEnd, storedEnd), moveSessionEarlier, {
                    ...household,
                    participants: [{ source: earlierSibling }],
                });
                const plan = await prepare();

                expect(preview.after.startDate).toBe(source.startDate);
                expect(plan.household?.startDate).toBe(siblingStart);
                expect(plan.startDate).toBe(siblingStart);
                expect(plan.revision?.payload).toMatchObject({ startDate: siblingStart });
            });

            it("the deadline uses the household end", async () => {
                const { prepare } = await previewEarlierSession();
                const plan = await prepare();
                const edited = plan.household?.participants.find(({ caseId }) => caseId === plan.caseId);

                expect(edited?.finalizationDueAt).toBe(`${laterEnd}T11:00:00.000Z`);
                expect(plan.finalizationDueAt).toBe(edited?.finalizationDueAt);
            });

            it("plan.assignments are the edited record's household rows", async () => {
                const { prepare } = await previewEarlierSession(laterEnd, laterEnd);
                const plan = await prepare();
                const edited = plan.household?.participants.find(({ caseId }) => caseId === plan.caseId);

                expect(edited?.assignments).toEqual([expect.objectContaining({ scheduleId: 55, endDate: laterEnd, datesChanged: false })]);
                expect(plan.household?.schedules).toEqual([expect.objectContaining({ scheduleId: 55, datesChanged: true })]);
                expect(plan.assignments).toEqual(edited?.assignments.map((row) => ({ ...row, datesChanged: true })));
            });

            it("the preview period and assignment periods equal the edited record's household entry", async () => {
                const { preview } = await previewEarlierSession();
                const { previewId, period, assignmentPeriods, ...identity } = preview;
                const edited = preview.household?.records.find(({ edited }) => edited);

                expect(edited?.period.after.endDate).toBe(laterEnd);
                expect(edited?.assignmentPeriods).toHaveLength(1);
                expect(period).toEqual(edited?.period);
                expect(assignmentPeriods).toEqual(edited?.assignmentPeriods);
                expect(previewId).toBe(hashPreviewPayload(identity));
            });

            it("the document job still reports no period change", async () => {
                const { prepare } = await previewEarlierSession();
                const plan = await prepare();

                expect(plan.documentJob?.payload).toMatchObject({ periodChanged: false });
            });

            it("the sibling follows a last-session shrink", async () => {
                const { preview, prepare } = await previewEarlierSession(storedEnd, storedEnd, {
                    sessions: [{ sessionIndex: 3, serviceDate: "2026-09-03" }],
                });
                const plan = await prepare();
                const sibling = plan.household?.participants.find(({ caseId }) => caseId !== plan.caseId);

                expect(plan.endDate).toBe("2026-09-03");
                expect(plan.finalizationDueAt).toBe("2026-09-03T11:00:00.000Z");
                expect(plan.revision?.payload).toMatchObject({ endDate: "2026-09-03" });
                expect(sibling?.casePlan?.revision?.payload).toMatchObject({ endDate: "2026-09-03" });
                expect(preview).toHaveProperty("period");
            });

            it("the sibling's revision carries the household period and its own header", async () => {
                const { source, sibling, household } = householdFixture();
                const { prepare } = await previewAndConfirmHousehold(withPeriod(source, laterEnd, storedEnd), moveSessionEarlier, {
                    ...household,
                    participants: [{ source: withPeriod(sibling, storedEnd, storedEnd) }],
                });
                const plan = await prepare();
                const casePlan = plan.household?.participants.find(({ caseId }) => caseId === sibling.caseId)?.casePlan;

                expect(casePlan?.revision?.payload).toMatchObject({
                    startDate: plan.household?.startDate,
                    endDate: laterEnd,
                    header: sibling.header,
                    plannedSessions: expect.arrayContaining([
                        expect.objectContaining({ sessionIndex: 2, serviceDate: "2026-09-03" }),
                    ]),
                });
            });
        });

        it("refuses a stale preview when a sibling's session fingerprint changes", async () => {
            const { source, sibling, household } = householdFixture();
            const { prepare } = await previewAndConfirmHousehold(source, moveHouseholdSession, household);
            const changedSibling = {
                ...sibling,
                sessions: sibling.sessions.map((session, index) => index === 0 ? { ...session, locked: false } : session),
            };

            const conflict = await conflictBody(async () =>
                prepare({ ...household, participants: [{ source: changedSibling }] }));
            expect(conflict["code"]).toBe("REQUEST_STALE");
        });

        it("refuses a stale preview when a sibling's header is saved before confirm", async () => {
            const { source, sibling, household } = householdFixture();
            const { prepare } = await previewAndConfirmHousehold(source, moveHouseholdSession, household);
            const changedSibling = {
                ...sibling,
                caseVersion: sibling.caseVersion + 1,
                header: { ...sibling.header, momName: "수정산모" },
            };

            const conflict = await conflictBody(async () =>
                prepare({ ...household, participants: [{ source: changedSibling }] }));
            expect(conflict["code"]).toBe("REQUEST_STALE");
        });

        it("blocks a shared-household date move without a household snapshot", async () => {
            const { source } = householdFixture();
            const { preview, prepare } = await previewAndConfirm(source, moveHouseholdSession);

            expect(preview.blockingReasons.map(({ code }) => code)).toEqual(["HOUSEHOLD_SOURCE_UNAVAILABLE"]);
            expect(preview).not.toHaveProperty("period");
            expect(preview).not.toHaveProperty("assignmentPeriods");
            expect(preview).not.toHaveProperty("household");
            expect(preview.signatureMetadata.treatment).toBe("manual_review");
            const conflict = await conflictBody(async () => prepare());
            expect(conflict).toMatchObject({ code: "REQUEST_CONFLICT" });
            expect(conflict["blockingReasons"]).toEqual(preview.blockingReasons);
        });

        it("names a finalized sibling", async () => {
            const { source, sibling, household } = householdFixture();
            const { preview } = await previewAndConfirmHousehold(source, moveHouseholdSession, {
                ...household,
                participants: [],
                nonParticipants: [{ caseId: sibling.caseId, babyName: sibling.header.babyName, reason: "finalized" }],
            });

            expect(preview.blockingReasons).toEqual([expect.objectContaining({
                code: "HOUSEHOLD_SIBLING_FINALIZED",
                record: { caseId: sibling.caseId, babyName: sibling.header.babyName },
            })]);
        });

        it("a household blocked by the planner shows only the outdated-screen reason to such a caller", async () => {
            const { source, sibling, household } = householdFixture();
            const { harness, activeDraft } = await startHouseholdDraft(source, moveHouseholdSession, {
                ...household,
                participants: [],
                nonParticipants: [{ caseId: sibling.caseId, babyName: sibling.header.babyName, reason: "finalized" }],
            });
            const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                expectedDraftVersion: activeDraft.draftVersion,
            }, { householdDisplay: false });

            expect(preview.blockingReasons).toEqual([outdatedScreenReason]);
        });

        it("the dry run passes the snapshot's household", async () => {
            const { source, sibling, household } = householdFixture();
            const { harness, activeDraft, preview } = await previewAndConfirmHousehold(source, moveHouseholdSession, household);
            const repository = harness.repository as typeof harness.repository & { loadConfirmSnapshot: jest.Mock };
            repository.loadConfirmSnapshot = jest.fn().mockResolvedValue({ draft: activeDraft, source, household });

            const plan = await harness.service.planConfirmDryRun(BRANCH_ID, DRAFT_ID, ACTOR_ID, preview.previewId);
            expect(plan.household?.participants.map(({ caseId }) => caseId)).toEqual([source.caseId, sibling.caseId]);
            expect(plan.household?.participants.find(({ caseId }) => caseId === sibling.caseId)?.casePlan)
                .toMatchObject({ caseId: sibling.caseId });
        });

        it("the dry run returns the sibling case plans", async () => {
            const { source, sibling, household } = householdFixture();
            const { harness, activeDraft, preview, prepare } = await previewAndConfirmHousehold(source, moveHouseholdSession, household);
            const repository = harness.repository as typeof harness.repository & { loadConfirmSnapshot: jest.Mock };
            repository.loadConfirmSnapshot = jest.fn().mockResolvedValue({ draft: activeDraft, source, household });
            repository.confirmDraft.mockClear();

            const plan = await harness.service.planConfirmDryRun(BRANCH_ID, DRAFT_ID, ACTOR_ID, preview.previewId);
            const casePlan = plan.household?.participants.find(({ caseId }) => caseId === sibling.caseId)?.casePlan;
            const prepared = await prepare();

            expect(casePlan).toMatchObject({ caseId: sibling.caseId });
            expect(plan).toEqual(prepared);
            expect(repository.confirmDraft).not.toHaveBeenCalled();
        });

        it("a shared-household notes edit has no household part", async () => {
            const { source, sibling, household } = householdFixture();
            const endDate = "2026-09-04";
            const plannedSessions = sibling.plannedSessions;
            if (!Array.isArray(plannedSessions)) throw new Error("expected sibling planned sessions");
            const lastSession = plannedSessions.at(-1);
            if (!lastSession || typeof lastSession !== "object" || Array.isArray(lastSession)) {
                throw new Error("expected a last sibling session");
            }
            const divergedSibling = {
                ...sibling,
                endDate,
                plannedSessions: [...plannedSessions.slice(0, -1), { ...lastSession, serviceDate: endDate, originalDate: endDate }],
            };
            const { preview, prepare } = await previewAndConfirmHousehold(
                source,
                { sessions: [{ sessionIndex: 1, notes: "수정" }] },
                { ...household, participants: [{ source: divergedSibling }] },
            );

            expect(preview).not.toHaveProperty("household");
            expect(await prepare()).not.toHaveProperty("household");
            const { previewId, period, assignmentPeriods, ...rest } = preview;
            void period;
            void assignmentPeriods;
            expect(previewId).toBe(hashPreviewPayload({ ...rest, keepsStoredPeriod: true }));
        });

        it("reports the locked-session hard stop before the shared-household service-day conflict on confirm", async () => {
            const source = { ...previewSourceSnapshot(), sharedHousehold: true };
            const { preview, prepare } = await previewAndConfirm(source, {
                serviceDays: { saturday: true, sunday: false, holiday: false },
                sessions: [{ sessionIndex: 1, serviceDate: "2026-08-31" }],
            });
            const codes = ["LOCKED_SESSION_DATE_CHANGED", "SHARED_HOUSEHOLD_SERVICE_DAYS"];
            expect(preview.blockingReasons.map(({ code }) => code)).toEqual(codes);

            const body = await conflictBody(async () => prepare());
            expect(body["code"]).toBe("REQUEST_CONFLICT");
            const blockingReasons = body["blockingReasons"] as typeof preview.blockingReasons;
            expect(blockingReasons.map(({ code }) => code)).toEqual(codes);
            expect(blockingReasons).toEqual(preview.blockingReasons);
        });

        it.each([
            ["shared to single-record", true],
            ["single-record to shared", false],
        ] as const)("refuses a stale preview when the household changes from %s", async (_description, wasShared) => {
            const source = legacyPeriodSource();
            const sharedSource = { ...source, sharedHousehold: true };
            const previewSource = wasShared ? sharedSource : source;
            const confirmSource = wasShared ? source : sharedSource;
            const harness = createHarness({ source: previewSource });
            const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {}, previewSource.caseId);
            if (!started.draft) throw new Error("expected a draft");
            const activeDraft = {
                ...started.draft,
                changes: {
                    header: { momName: "수정" },
                    serviceDays: { saturday: true, sunday: false, holiday: false },
                },
            };
            harness.repository.findDraftById.mockResolvedValue(activeDraft);
            const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                expectedDraftVersion: activeDraft.draftVersion,
            });
            if (wasShared) expect(preview).not.toHaveProperty("period");
            else expect(preview).toHaveProperty("period");

            const write = jest.fn().mockResolvedValue({ status: "confirmed" });
            harness.repository.confirmDraft.mockImplementation(async ({ prepare }: ServiceRecordEditConfirmInput) =>
                write(await prepare({ draft: activeDraft, source: confirmSource })));
            await expect(harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                expectedDraftVersion: activeDraft.draftVersion,
                previewId: preview.previewId,
                idempotencyKey: "11111111-1111-4111-8111-111111111111",
            })).rejects.toMatchObject({ response: { code: "REQUEST_STALE" } });
            expect(write).not.toHaveBeenCalled();
        });

        it.each([
            ["without a service-day toggle", {}],
            ["with the stored service-day toggle", { serviceDays: { saturday: false, sunday: false, holiday: false } }],
        ])("omits both periods for a shared-household header edit %s", async (_description, toggleChanges) => {
            const source = { ...legacyPeriodSource(), sharedHousehold: true };
            const { preview, prepare } = await previewAndConfirm(source, {
                header: { momName: "수정" },
                ...toggleChanges,
            });

            expect(prepare()).toMatchObject({
                status: "confirmed",
                header: { momName: "수정" },
                startDate: "2026-09-09",
                endDate: "2026-09-14",
            });
            expect(preview.blockingReasons).toEqual([]);
            expect(preview).not.toHaveProperty("period");
            expect(preview).not.toHaveProperty("assignmentPeriods");
            const { previewId, ...basePayload } = preview;
            expect(previewId).toBe(hashPreviewPayload({ ...basePayload, keepsStoredPeriod: true }));
        });

        it("omits the materialized period when a legacy case has no stored start date", async () => {
            const source = {
                ...previewSourceSnapshot(),
                sessions: completeSourceSnapshot().sessions,
                plannedSessions: null,
                startDate: null,
                endDate: "2026-09-04",
            };
            const { preview, prepare } = await previewAndConfirm(source, {
                serviceDays: { saturday: true, sunday: false, holiday: false },
            });

            expect(preview.blockingReasons).toEqual([]);
            const plan = prepare();
            expect(plan.status).toBe("no_changes");
            expect(plan.materializedPlannedSessions?.endDate).toBe("2026-09-03");
            expect(plan.materializedPlannedSessions?.endDate).not.toBe(source.endDate);
            expect(preview).not.toHaveProperty("period");
        });

        function withHouseholdEnd(source: ServiceRecordEditSource, endDate: string): ServiceRecordEditSource {
            return {
                ...source,
                endDate,
                client: { ...source.client, endDate },
                assignments: source.assignments.map((assignment) => ({ ...assignment, endDate, scheduleEndDate: endDate })),
            };
        }

        it("a kept-period preview keeps its id", async () => {
            const source = withHouseholdEnd(householdFixture().source, "2026-09-04");
            const { preview } = await previewAndConfirm(source, { sessions: [{ sessionIndex: 1, notes: "수정" }] });

            expect(preview.previewId).toBe("srp_678de79a4837b0168bec364c5cac07562a360cb86fc7dbbc6c42a0d872c689a9");
        });

        it("a single-record client has no household part and keeps its preview id", async () => {
            const { preview, prepare } = await previewAndConfirm(previewSourceSnapshot(), moveHouseholdSession);

            expect(preview).not.toHaveProperty("household");
            expect(prepare()).not.toHaveProperty("household");
            expect(preview.previewId).toBe("srp_de632c3193078914b4ba08e3440a6c988092b158aaa729bf155e04e4d5f4b4e5");
        });

        it("the flag does not change a preview without a household part", async () => {
            const { harness, activeDraft, preview } = await previewAndConfirm(previewSourceSnapshot(), moveHouseholdSession);
            const withoutHouseholdDisplay = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                expectedDraftVersion: activeDraft.draftVersion,
            }, { householdDisplay: false });

            expect(withoutHouseholdDisplay.previewId).toBe("srp_de632c3193078914b4ba08e3440a6c988092b158aaa729bf155e04e4d5f4b4e5");
            expect(withoutHouseholdDisplay).toStrictEqual(preview);
        });

        function expectKeptHouseholdPeriod({ preview, prepare }: Awaited<ReturnType<typeof previewAndConfirm>>) {
            expect(preview).not.toHaveProperty("period");
            expect(preview).not.toHaveProperty("assignmentPeriods");
            expect(preview).not.toHaveProperty("household");

            const plan = prepare();
            expect(plan).toMatchObject({
                status: "confirmed",
                startDate: "2026-09-01",
                endDate: "2026-09-04",
                assignments: [],
            });
            expect(plan).not.toHaveProperty("finalizationDueAt");
            expect(plan).not.toHaveProperty("tokenExpiryMode");
            expect(plan.revision?.payload).toMatchObject({ endDate: "2026-09-04" });
            return plan;
        }

        it("a shared-household notes edit keeps the stored period", async () => {
            const source = withHouseholdEnd(householdFixture().source, "2026-09-04");
            const result = await previewAndConfirm(source, { sessions: [{ sessionIndex: 1, notes: "수정" }] });

            expectKeptHouseholdPeriod(result);
        });

        const soleSnapshot: ServiceRecordEditHouseholdSnapshot = {
            editedParticipates: false, soleRecord: true, participants: [], nonParticipants: [],
        };

        function withoutSharedHousehold({ sharedHousehold, ...source }: ServiceRecordEditSource): ServiceRecordEditSource {
            void sharedHousehold;
            return source;
        }

        it("a notes edit on a sole shared record plans its own period", async () => {
            const source = withHouseholdEnd(householdFixture().source, "2026-09-04");
            const changes = { sessions: [{ sessionIndex: 1, notes: "수정" }] };
            const { preview, prepare } = await previewAndConfirmHousehold(source, changes, soleSnapshot);
            const single = await previewAndConfirm(withoutSharedHousehold(source), changes);

            expect(preview).toHaveProperty("period");
            const plan = await prepare();
            const singlePlan = single.prepare();
            expect(plan.endDate).toBe("2026-09-03");
            expect(plan.startDate).toBe(singlePlan.startDate);
            expect(plan.endDate).toBe(singlePlan.endDate);
            expect(plan.finalizationDueAt).toBe(singlePlan.finalizationDueAt);
            expect(plan.assignments).toEqual(singlePlan.assignments);
        });

        it.each([
            ["a second record appears", true],
            ["the record becomes the only one", false],
        ] as const)("a notes confirm is stale when %s after the preview", async (_change, wasSoleRecord) => {
            const { source, household } = householdFixture();
            const changes = { sessions: [{ sessionIndex: 1, notes: "수정" }] };
            const { prepare } = await previewAndConfirmHousehold(
                withHouseholdEnd(source, "2026-09-04"),
                changes,
                wasSoleRecord ? soleSnapshot : household,
            );
            const write = jest.fn();
            const conflict = await conflictBody(async () => write(await prepare(wasSoleRecord ? household : soleSnapshot)));

            expect(conflict).toMatchObject({ code: "REQUEST_STALE" });
            expect(write).not.toHaveBeenCalled();
        });

        it("the kept-period decision changes the preview id", async () => {
            const { source, household } = householdFixture();
            const stored = withHouseholdEnd(source, "2026-09-04");
            const changes = { sessions: [{ sessionIndex: 1, notes: "수정" }] };
            const sole = await previewAndConfirmHousehold(stored, changes, soleSnapshot);
            const shared = await previewAndConfirmHousehold(stored, changes, household);

            expect(sole.preview.period?.after.endDate).toBe("2026-09-03");
            expect(shared.preview).not.toHaveProperty("period");
            expect(shared.preview.previewId).not.toBe(sole.preview.previewId);
        });

        it("a kept-period preview and its confirm agree", async () => {
            const { source, household } = householdFixture();
            const stored = withHouseholdEnd(source, "2026-09-04");
            const changes = { sessions: [{ sessionIndex: 1, notes: "수정" }] };
            const { preview, prepare } = await previewAndConfirmHousehold(stored, changes, household);

            expect(preview).not.toHaveProperty("period");
            expect(preview).not.toHaveProperty("assignmentPeriods");
            expect(await prepare()).toMatchObject({
                status: "confirmed",
                startDate: stored.startDate,
                endDate: stored.endDate,
                assignments: [],
            });
        });

        it("a date move on a sole shared record has no household part", async () => {
            const { source } = householdFixture();
            const { preview, prepare } = await previewAndConfirmHousehold(source, moveHouseholdSession, soleSnapshot);
            const single = await previewAndConfirm(withoutSharedHousehold(source), moveHouseholdSession);
            const plan = await prepare();

            function withoutPeriodOperations({ documentJob, contractOperation, receiptOperation, ...rest }: ServiceRecordEditConfirmPlan) {
                void documentJob;
                void contractOperation;
                void receiptOperation;
                return rest;
            }

            expect(preview).not.toHaveProperty("household");
            expect(plan).not.toHaveProperty("household");
            expect(withoutPeriodOperations(plan)).toEqual(withoutPeriodOperations(single.prepare()));
        });

        it("a shared-household header edit keeps the stored period", async () => {
            const source = withHouseholdEnd(householdFixture().source, "2026-09-04");
            const result = await previewAndConfirm(source, { header: { momName: "수정" } });

            const plan = expectKeptHouseholdPeriod(result);
            expect(plan.header.momName).toBe("수정");
        });

        it("a kept-period confirm with no stored end plans no deadline", async () => {
            const source = { ...householdFixture().source, endDate: null };
            const { prepare } = await previewAndConfirm(source, { sessions: [{ sessionIndex: 1, notes: "수정" }] });

            const plan = prepare();
            expect(plan).toMatchObject({
                status: "confirmed",
                startDate: "2026-09-01",
                endDate: null,
                assignments: [],
            });
            expect(plan).not.toHaveProperty("finalizationDueAt");
            expect(plan.revision?.payload).toMatchObject({ endDate: null });
        });

        it("a single-record notes edit still plans its own period", async () => {
            const source = withHouseholdEnd(previewSourceSnapshot(), "2026-09-04");
            const { preview, prepare } = await previewAndConfirm(source, { sessions: [{ sessionIndex: 1, notes: "수정" }] });

            expect(preview).toHaveProperty("period");
            expect(prepare().endDate).toBe("2026-09-03");
        });

        it("a resume replan on a shared-household record plans as before", async () => {
            const source = goldenSource();
            const changes = await goldenChanges(source);
            const single = (await previewAndConfirm(source, changes)).prepare();
            const shared = (await previewAndConfirm({ ...source, sharedHousehold: true }, changes)).prepare();

            expect(shared.startDate).toBe(single.startDate);
            expect(shared.endDate).toBe(single.endDate);
            expect(shared.assignments).toEqual(single.assignments);
            expect(shared.finalizationDueAt).toBe(single.finalizationDueAt);
            expect(shared.tokenExpiryMode).toBe(single.tokenExpiryMode);
        });

        it("a shared-household resume replan corrects periods without moving session dates", async () => {
            // Session dates were already corrected, but the outgoing assignment still needs its boundary fixed.
            const source = {
                ...withHouseholdEnd(datesOnlyCorrectedSource(), "2026-11-03"),
                sharedHousehold: true,
            };
            const { preview, prepare } = await previewAndConfirm(source, await goldenChanges(source));
            const sessionDates = (sessions: typeof preview.before.sessions) =>
                sessions.map(({ sessionIndex, serviceDate }) => ({ sessionIndex, serviceDate }));

            expect(preview.blockingReasons).toEqual([]);
            expect(preview.warnings).toEqual([]);
            expect(sessionDates(preview.after.sessions)).toEqual(sessionDates(preview.before.sessions));
            expect(preview.assignmentPeriods?.find(({ assignmentId }) => assignmentId === A_ID)).toMatchObject({
                before: { endDate: "2026-11-03" },
                after: { endDate: "2026-10-01" },
            });

            const plan = prepare();
            expect(plan).toMatchObject({
                status: "confirmed",
                endDate: "2026-11-02",
                finalizationDueAt: "2026-11-02T11:00:00.000Z",
                tokenExpiryMode: "raise_only",
            });
            expect(plan.assignments.find(({ assignmentId }) => assignmentId === A_ID)).toMatchObject({
                endDate: "2026-10-01",
                datesChanged: true,
            });
        });
    });

    describe("PATCH", () => {
        it("stores the marker and the re-planned dates, and never serviceDays", async () => {
            const harness = createHarness({ source: goldenSource() });
            await patch(harness, { resumeReplan: golden });
            expect(savedChanges(harness)).toEqual({
                resumeReplan: golden,
                sessions: NEW_DATES.slice(1).map((serviceDate, offset) => ({ sessionIndex: offset + 2, serviceDate })),
            });
        });

        it("still requires a changes object next to a resumeReplan", async () => {
            const harness = createHarness({ source: goldenSource() });
            await expect(harness.service.updateDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                expectedDraftVersion: 1,
                resumeReplan: golden,
            } as never)).rejects.toBeInstanceOf(BadRequestException);
        });

        it.each([
            ["a Saturday resume date", { fromSessionIndex: 2, resumeDate: "2026-10-17" }, "RESUME_DATE_NOT_BUSINESS_DAY"],
            ["a resume date on the last kept session", { fromSessionIndex: 2, resumeDate: "2026-10-01" }, "INVALID_DATE"],
            ["an impossible resume date", { fromSessionIndex: 2, resumeDate: "2026-02-30" }, "INVALID_DATE"],
            ["a session index past N", { fromSessionIndex: 16, resumeDate: "2026-10-14" }, "INVALID_SESSION_INDEX"],
            ["an out-of-range last served date", { ...golden, outgoingLastServedDate: "2026-10-14" }, "OUTGOING_LAST_SERVED_OUT_OF_RANGE"],
            ["a last served date from session 1", { fromSessionIndex: 1, resumeDate: "2026-10-02", outgoingLastServedDate: "2026-10-01" }, "OUTGOING_LAST_SERVED_OUT_OF_RANGE"],
            ["a date in an unpopulated holiday year", { fromSessionIndex: 2, resumeDate: "2029-01-03" }, "UNSUPPORTED_HOLIDAY_YEAR"],
        ])("answers %s with 400 and the scheduleCode %s", async (_label, resumeReplan, scheduleCode) => {
            const harness = createHarness({ source: goldenSource() });
            const error = await rejection(() => patch(harness, { resumeReplan }));
            expect(error.getResponse()).toMatchObject({ code: "VALIDATION_FAILED", scheduleCode });
            expect(harness.repository.updateDraft).not.toHaveBeenCalled();
        });

        it("rejects an outgoing last served date when one caregiver owns every session", async () => {
            const source = goldenSource();
            source.plannedSessions = (source.plannedSessions as Array<Record<string, unknown>>)
                .map((entry) => ({ ...entry, assignmentId: B_ID, scheduleId: 56, employeeId: 10 }));
            source.sessions = source.sessions.map((session) => ({ ...session, scheduleId: 56, employeeId: 10 }));
            const harness = createHarness({ source });
            const error = await rejection(() => patch(harness, { resumeReplan: { ...golden, outgoingLastServedDate: "2026-10-08" } }));
            expect(error.getResponse()).toMatchObject({ scheduleCode: "OUTGOING_LAST_SERVED_OUT_OF_RANGE" });
        });

        it("stores the incoming assignment in the marker and carries it through a header-only save", async () => {
            const input = { ...golden, incomingAssignmentId: B_ID };
            const harness = createHarness({ source: resumeDaySource() });
            await patch(harness, { resumeReplan: input });
            const stored = savedChanges(harness);
            expect(stored["resumeReplan"]).toEqual(input);
            expect(stored["sessions"]).toEqual(NEW_DATES.slice(1).map((serviceDate, offset) => ({ sessionIndex: offset + 2, serviceDate })));
            harness.repository.findDraftById.mockResolvedValue(draft({ changes: stored }));
            await patch(harness, { changes: { header: { momName: "수정" } } });
            expect(savedChanges(harness)["resumeReplan"]).toEqual(input);
        });

        it("hands the sessions over on resume day without an explicit caregiver", async () => {
            const harness = createHarness({ source: resumeDaySource() });
            await patch(harness, { resumeReplan: golden });
            expect(savedChanges(harness)["resumeReplan"]).toEqual(golden);
        });

        it.each([
            ["the outgoing assignment", A_ID],
            ["an unknown assignment", "ffffffff-ffff-4fff-8fff-ffffffffffff"],
        ])("answers %s as incomingAssignmentId with INCOMING_ASSIGNMENT_INVALID", async (_label, incomingAssignmentId) => {
            const harness = createHarness({ source: resumeDaySource() });
            const error = await rejection(() => patch(harness, { resumeReplan: { ...golden, incomingAssignmentId } }));
            expect(error.getResponse()).toMatchObject({ code: "VALIDATION_FAILED", scheduleCode: "INCOMING_ASSIGNMENT_INVALID" });
            expect(harness.repository.updateDraft).not.toHaveBeenCalled();
        });

        it("rejects a replaced assignment as the incoming caregiver", async () => {
            const source = resumeDaySource();
            source.assignments = source.assignments.map((assignment) => (assignment.id === B_ID ? { ...assignment, replaced: true } : assignment));
            const harness = createHarness({ source });
            const error = await rejection(() => patch(harness, { resumeReplan: { ...golden, incomingAssignmentId: B_ID } }));
            expect(error.getResponse()).toMatchObject({ scheduleCode: "INCOMING_ASSIGNMENT_INVALID" });
        });

        it("lists the candidates when two live caregivers follow, and accepts an explicit choice", async () => {
            const C_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
            const source = resumeDaySource();
            source.assignments = [...source.assignments, {
                ...source.assignments[1]!, id: C_ID, scheduleId: 57, employeeId: 11, employeeName: "관리사C", primaryEmployeeId: 11,
                primaryEmployeeName: "관리사C",
            }];
            const harness = createHarness({ source });
            const error = await rejection(() => patch(harness, { resumeReplan: golden }));
            expect(error.getResponse()).toMatchObject({
                code: "VALIDATION_FAILED",
                scheduleCode: "INCOMING_ASSIGNMENT_REQUIRED",
                candidates: [
                    { assignmentId: B_ID, employeeName: "관리사B" },
                    { assignmentId: C_ID, employeeName: "관리사C" },
                ],
            });
            expect(harness.repository.updateDraft).not.toHaveBeenCalled();
            await patch(harness, { resumeReplan: { ...golden, incomingAssignmentId: C_ID } });
            expect(savedChanges(harness)["resumeReplan"]).toEqual({ ...golden, incomingAssignmentId: C_ID });
        });

        it.each([
            ["a numeric id", { ...golden, incomingAssignmentId: 5 }],
            ["an empty id", { ...golden, incomingAssignmentId: "" }],
        ])("refuses %s before reaching the policy", async (_label, resumeReplan) => {
            const harness = createHarness({ source: resumeDaySource() });
            const error = await rejection(() => patch(harness, { resumeReplan }));
            expect(error.getResponse()).toMatchObject({ code: "VALIDATION_FAILED" });
            expect(harness.repository.updateDraft).not.toHaveBeenCalled();
        });

        it("serializes the new codes onto the problem body", async () => {
            const harness = createHarness({ source: goldenSource() });
            const error = await rejection(() => patch(harness, { resumeReplan: { fromSessionIndex: 2, resumeDate: "2026-10-17" } }));
            expect(mapHttpProblem(error, { method: "PATCH" } as Request, { locals: {} } as unknown as Response))
                .toMatchObject({ code: "VALIDATION_FAILED", status: 400, scheduleCode: "RESUME_DATE_NOT_BUSINESS_DAY" });
        });

        it.each([
            ["a malformed session index", { fromSessionIndex: "2", resumeDate: "2026-10-14" }],
            ["a fractional session index", { fromSessionIndex: 2.5, resumeDate: "2026-10-14" }],
            ["a missing resume date", { fromSessionIndex: 2 }],
            ["a malformed resume date", { fromSessionIndex: 2, resumeDate: "10/14" }],
            ["a malformed last served date", { fromSessionIndex: 2, resumeDate: "2026-10-14", outgoingLastServedDate: "x" }],
        ])("refuses %s before reaching the policy", async (_label, resumeReplan) => {
            const harness = createHarness({ source: goldenSource() });
            const error = await rejection(() => patch(harness, { resumeReplan }));
            expect(error.getResponse()).toMatchObject({ code: "VALIDATION_FAILED" });
            expect(harness.repository.updateDraft).not.toHaveBeenCalled();
        });

        it("rejects a dateMove or a schedule in the same request", async () => {
            const harness = createHarness({ source: goldenSource() });
            for (const extra of [
                { dateMove: { sessionIndex: 15, toDate: "2026-10-26" } },
                { schedule: { serviceDays: { saturday: false, sunday: false, holiday: false }, dates: OLD_DATES } },
            ]) {
                const error = await rejection(() => patch(harness, { resumeReplan: golden, ...extra }));
                expect(error.getResponse()).toMatchObject({ scheduleCode: "RESUME_REPLAN_COMBINATION" });
            }
            expect(harness.repository.updateDraft).not.toHaveBeenCalled();
        });

        it("rejects a resume replan on a draft that already carries a dateMove", async () => {
            const source = goldenSource();
            const first = createHarness({ source });
            await patch(first, { dateMove: { sessionIndex: 15, toDate: "2026-10-26", shiftFollowing: false } });
            const moved = savedChanges(first);
            expect(moved["resumeReplan"]).toBeUndefined();
            const harness = createHarness({ source });
            harness.repository.findDraftById.mockResolvedValue(draft({ changes: moved }));
            const error = await rejection(() => patch(harness, { resumeReplan: golden }));
            expect(error.getResponse()).toMatchObject({ scheduleCode: "RESUME_REPLAN_COMBINATION" });
        });

        it("rejects a resume replan on a draft that already carries a schedule replacement", async () => {
            const harness = createHarness({ source: goldenSource() });
            harness.repository.findDraftById.mockResolvedValue(draft({
                changes: { serviceDays: { saturday: false, sunday: false, holiday: false } },
            }));
            const error = await rejection(() => patch(harness, { resumeReplan: golden }));
            expect(error.getResponse()).toMatchObject({ scheduleCode: "RESUME_REPLAN_COMBINATION" });
        });

        it.each([
            ["a dateMove", { dateMove: { sessionIndex: 15, toDate: "2026-11-03" } }],
            ["a schedule", { schedule: { serviceDays: { saturday: false, sunday: false, holiday: false }, dates: NEW_DATES } }],
            ["a serviceDate edit", { changes: { sessions: [{ sessionIndex: 3, serviceDate: "2026-10-20" }] } }],
        ])("rejects %s after the marker", async (_label, extra) => {
            const source = goldenSource();
            const stored = await goldenChanges(source);
            const harness = createHarness({ source });
            harness.repository.findDraftById.mockResolvedValue(draft({ changes: stored }));
            const error = await rejection(() => patch(harness, extra));
            expect(error.getResponse()).toMatchObject({ scheduleCode: "RESUME_REPLAN_COMBINATION" });
            expect(harness.repository.updateDraft).not.toHaveBeenCalled();
        });

        it("keeps the marker through a header-only save and a memo save", async () => {
            const source = goldenSource();
            const stored = await goldenChanges(source);
            const harness = createHarness({ source });
            harness.repository.findDraftById.mockResolvedValue(draft({ changes: stored }));
            await patch(harness, { changes: { header: { momName: "수정" } } });
            expect(savedChanges(harness)).toEqual({ ...stored, header: { momName: "수정" } });
            await patch(harness, { changes: { sessions: [{ sessionIndex: 3, notes: "수정 메모" }] } });
            expect(savedChanges(harness)).toMatchObject({
                resumeReplan: golden,
                sessions: expect.arrayContaining([{ sessionIndex: 3, serviceDate: NEW_DATES[2], notes: "수정 메모" }]),
            });
        });

        it("replaces the first marker with a second resume replan computed from the source", async () => {
            const source = goldenSource();
            const stored = await goldenChanges(source);
            const harness = createHarness({ source });
            harness.repository.findDraftById.mockResolvedValue(draft({ changes: stored }));
            const second = { fromSessionIndex: 3, resumeDate: "2026-10-15" };
            await patch(harness, { resumeReplan: second });
            const saved = savedChanges(harness);
            expect(saved["resumeReplan"]).toEqual(second);
            expect((saved["sessions"] as Array<Record<string, unknown>>)[0]).toEqual({ sessionIndex: 3, serviceDate: "2026-10-15" });
            expect((saved["sessions"] as Array<Record<string, unknown>>).some((session) => session["sessionIndex"] === 2)).toBe(false);
        });

        it("never accepts the marker from the client under changes", async () => {
            const harness = createHarness({ source: goldenSource() });
            const error = await rejection(() => patch(harness, { changes: { resumeReplan: golden } }));
            expect(error.getResponse()).toMatchObject({
                errors: [expect.objectContaining({ pointer: "/changes/resumeReplan", code: "UNEXPECTED_FIELD" })],
            });
            await expect(harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {
                changes: { resumeReplan: golden } as never,
            })).rejects.toBeInstanceOf(BadRequestException);
            expect(harness.repository.updateDraft).not.toHaveBeenCalled();
            expect(harness.repository.createOrResumeDraft).not.toHaveBeenCalled();
        });
    });

    describe("preview and confirm", () => {
        it("keeps an empty assignment-period key when a stored resume draft is blocked by a shared-household toggle", async () => {
            const source = resumeDaySource();
            // PATCH rejects this combination. Exercise the preview of already-persisted changes.
            const changes = {
                ...await goldenChanges(source),
                serviceDays: { saturday: true, sunday: false, holiday: false },
            };
            const { preview: unshared } = await previewAndConfirm(source, changes);
            expect(unshared.blockingReasons).toEqual([]);
            expect(unshared.assignmentPeriods).toHaveLength(2);

            const { preview } = await previewAndConfirm({ ...source, sharedHousehold: true }, changes);
            expect(preview.blockingReasons.map(({ code }) => code)).toEqual(["SHARED_HOUSEHOLD_SERVICE_DAYS"]);
            expect(preview.assignmentPeriods).toEqual([]);
            expect(preview.warnings).toEqual(unshared.warnings);
        });

        it("confirms the golden incident with every write the preview showed", async () => {
            const source = goldenSource();
            const { preview, prepare } = await previewAndConfirm(source, await goldenChanges(source));
            expect(preview.blockingReasons).toEqual([]);
            expect(preview.warnings).toEqual([]);
            expect(preview.assignmentPeriods).toEqual([
                {
                    assignmentId: A_ID,
                    employeeName: "관리사A",
                    before: { startDate: "2026-10-01", endDate: "2026-10-14" },
                    after: { startDate: "2026-10-01", endDate: "2026-10-01" },
                },
                {
                    assignmentId: B_ID,
                    employeeName: "관리사B",
                    before: { startDate: "2026-10-14", endDate: "2026-10-23" },
                    after: { startDate: "2026-10-14", endDate: "2026-11-02" },
                },
            ]);

            const plan = prepare();
            expect(plan.status).toBe("confirmed");
            expect(plan.startDate).toBe("2026-10-01");
            expect(plan.endDate).toBe("2026-11-02");
            expect(plan.finalizationDueAt).toBe("2026-11-02T11:00:00.000Z");
            expect(plan.tokenExpiryMode).toBe("raise_only");
            // Day rows get only a new date; content stays as read.
            expect(plan.sessions.map((session) => session.serviceDate)).toEqual(NEW_DATES);
            for (const [offset, session] of plan.sessions.entries()) {
                expect(session).toMatchObject({
                    sourceRowId: `day-${offset + 1}`,
                    answers: { bath: "실시" },
                    notes: `메모 ${offset + 1}`,
                    paymentConfirmed: false,
                });
            }
            expect(plan.newSessions).toEqual([]);
            // originalDate stays on every planned session.
            expect((plan.plannedSessions as Array<Record<string, unknown>>).map((entry) => entry["originalDate"])).toEqual(OLD_DATES);
            expect((plan.plannedSessions as Array<Record<string, unknown>>).map((entry) => entry["serviceDate"])).toEqual(NEW_DATES);
            expect(plan.assignments).toEqual([
                { assignmentId: A_ID, scheduleId: 55, startDate: "2026-10-01", endDate: "2026-10-01", datesChanged: true },
                { assignmentId: B_ID, scheduleId: 56, startDate: "2026-10-14", endDate: "2026-11-02", datesChanged: true },
            ]);
            // The writes are exactly what the approved preview showed.
            expect(preview.assignmentPeriods?.map((period) => [period.assignmentId, period.after])).toEqual(
                plan.assignments.map((write) => [write.assignmentId, { startDate: write.startDate, endDate: write.endDate }]),
            );
            expect(plan.revision).not.toBeNull();
        });

        it("confirms the resume-day handover: B owns sessions 2..15, A ends where it stopped", async () => {
            const source = resumeDaySource();
            const harness = createHarness({ source });
            await patch(harness, { resumeReplan: golden });
            const { preview, prepare } = await previewAndConfirm(source, savedChanges(harness));
            expect(preview.blockingReasons).toEqual([]);
            expect(preview.warnings).toEqual([]);
            expect(preview.assignmentPeriods).toEqual([
                {
                    assignmentId: A_ID,
                    employeeName: "관리사A",
                    before: { startDate: "2026-10-01", endDate: "2026-10-14" },
                    after: { startDate: "2026-10-01", endDate: "2026-10-01" },
                },
                {
                    assignmentId: B_ID,
                    employeeName: "관리사B",
                    before: { startDate: "2026-10-14", endDate: "2026-10-23" },
                    after: { startDate: "2026-10-14", endDate: "2026-11-02" },
                },
            ]);
            expect(preview.after.sessions.map((entry) => entry.assignmentId)).toEqual([A_ID, ...Array<string>(14).fill(B_ID)]);

            const plan = prepare();
            expect(plan.status).toBe("confirmed");
            expect(plan.endDate).toBe("2026-11-02");
            expect(plan.finalizationDueAt).toBe("2026-11-02T11:00:00.000Z");
            expect(plan.tokenExpiryMode).toBe("raise_only");
            const planned = plan.plannedSessions as Array<Record<string, unknown>>;
            expect(planned.map((entry) => entry["serviceDate"])).toEqual(NEW_DATES);
            expect(planned.map((entry) => entry["originalDate"])).toEqual(OLD_DATES);
            expect(planned.map((entry) => entry["assignmentId"])).toEqual([A_ID, ...Array<string>(14).fill(B_ID)]);
            expect(planned.slice(1).map((entry) => [entry["scheduleId"], entry["employeeId"]])).toEqual(
                Array.from({ length: 14 }, () => [56, 10]),
            );
            expect(plan.assignments).toEqual([
                { assignmentId: A_ID, scheduleId: 55, startDate: "2026-10-01", endDate: "2026-10-01", datesChanged: true },
                { assignmentId: B_ID, scheduleId: 56, startDate: "2026-10-14", endDate: "2026-11-02", datesChanged: true },
            ]);
            // The one written row keeps its content and its writer.
            expect(plan.sessions).toHaveLength(1);
            expect(plan.sessions[0]).toMatchObject({ sourceRowId: "day-1", serviceDate: "2026-10-01" });
        });

        it("confirms the same resume-day handover with an explicit incomingAssignmentId", async () => {
            const source = resumeDaySource();
            const harness = createHarness({ source });
            await patch(harness, { resumeReplan: { ...golden, incomingAssignmentId: B_ID } });
            const { prepare } = await previewAndConfirm(source, savedChanges(harness));
            expect(prepare().assignments).toEqual([
                { assignmentId: A_ID, scheduleId: 55, startDate: "2026-10-01", endDate: "2026-10-01", datesChanged: true },
                { assignmentId: B_ID, scheduleId: 56, startDate: "2026-10-14", endDate: "2026-11-02", datesChanged: true },
            ]);
        });

        describe("a boundary-only correction", () => {
            async function confirmPlanOf(source: ServiceRecordEditSource) {
                const harness = createHarness({ source });
                await patch(harness, { resumeReplan: golden });
                return (await previewAndConfirm(source, savedChanges(harness))).prepare();
            }

            it("is confirmed, not skipped, when only an assignment end still has to move", async () => {
                const source = datesOnlyCorrectedSource();
                // The dates are already the corrected ones: nothing about the sessions differs.
                expect((source.plannedSessions as Array<Record<string, unknown>>).map((entry) => entry["serviceDate"])).toEqual(NEW_DATES);
                const plan = await confirmPlanOf(source);
                expect(plan.status).toBe("confirmed");
                expect(plan.revision).not.toBeNull();
                expect(plan.assignments).toEqual([
                    { assignmentId: A_ID, scheduleId: 55, startDate: "2026-10-01", endDate: "2026-10-01", datesChanged: true },
                    { assignmentId: B_ID, scheduleId: 56, startDate: "2026-10-14", endDate: "2026-11-02", datesChanged: false },
                ]);
                expect(plan.finalizationDueAt).toBe("2026-11-02T11:00:00.000Z");
            });

            it("is confirmed when only the finalization due time is stale", async () => {
                const plan = await confirmPlanOf(datesOnlyCorrectedSource({ aEnd: "2026-10-01", dueAt: "2026-10-23T11:00:00.000Z" }));
                expect(plan.status).toBe("confirmed");
                expect(plan.finalizationDueAt).toBe("2026-11-02T11:00:00.000Z");
                expect(plan.assignments.every((write) => write.datesChanged === false)).toBe(true);
            });

            it("is confirmed when only the planned owners still have to be handed over", async () => {
                const base = resumeDaySource();
                const source = {
                    ...base,
                    endDate: "2026-11-02",
                    caseLifecycle: { ...base.caseLifecycle, finalizationDueAt: "2026-11-02T11:00:00.000Z" },
                    client: { ...base.client, endDate: "2026-11-02" },
                    plannedSessions: (base.plannedSessions as Array<Record<string, unknown>>).map((entry) => ({
                        ...entry,
                        serviceDate: NEW_DATES[(entry["sessionIndex"] as number) - 1],
                    })),
                    assignments: base.assignments.map((assignment) => (assignment.id === A_ID
                        ? { ...assignment, endDate: "2026-10-01", scheduleEndDate: "2026-10-01" }
                        : { ...assignment, endDate: "2026-11-02", scheduleEndDate: "2026-11-02" })),
                } as ServiceRecordEditSource;
                const plan = await confirmPlanOf(source);
                expect(plan.status).toBe("confirmed");
                expect(plan.assignments.every((write) => write.datesChanged === false)).toBe(true);
                expect((plan.plannedSessions as Array<Record<string, unknown>>).map((entry) => entry["assignmentId"]))
                    .toEqual([A_ID, ...Array<string>(14).fill(B_ID)]);
            });

            it("plans no_changes with the raise-only token mode and the new end date when only the link is behind", async () => {
                const plan = await confirmPlanOf(datesOnlyCorrectedSource({ aEnd: "2026-10-01" }));
                expect(plan.status).toBe("no_changes");
                expect(plan.endDate).toBe("2026-11-02");
                expect(plan.tokenExpiryMode).toBe("raise_only");
            });

            it("keeps resume assignment periods in the preview when the confirm plan has no changes", async () => {
                const source = datesOnlyCorrectedSource({ aEnd: "2026-10-01" });
                const { preview, prepare } = await previewAndConfirm(source, await goldenChanges(source));

                expect(preview.blockingReasons).toEqual([]);
                expect(prepare().status).toBe("no_changes");
                expect(preview.assignmentPeriods).toEqual([
                    {
                        assignmentId: A_ID,
                        employeeName: "관리사A",
                        before: { startDate: "2026-10-01", endDate: "2026-10-01" },
                        after: { startDate: "2026-10-01", endDate: "2026-10-01" },
                    },
                    {
                        assignmentId: B_ID,
                        employeeName: "관리사B",
                        before: { startDate: "2026-10-14", endDate: "2026-11-02" },
                        after: { startDate: "2026-10-14", endDate: "2026-11-02" },
                    },
                ]);
            });

            it("raises the incoming caregiver's token through the real repository and closes the draft", async () => {
                // Every derived value already matches; the token still expires 2026-10-23T15:00Z.
                const source = datesOnlyCorrectedSource({ aEnd: "2026-10-01" });
                const { activeDraft, harness } = await previewAndConfirm(source, await goldenChanges(source));
                const input = harness.repository.confirmDraft.mock.calls.at(-1)?.[0] as Parameters<
                    ServiceRecordEditRepository["confirmDraft"]
                >[0];
                const tokenUpdate = jest.fn().mockResolvedValue({ count: 1 });
                const draftUpdate = jest.fn().mockResolvedValue({ count: 1 });
                const tx = {
                    system_setting: { findUnique: async ({ where: { key } }: { where: { key: string } }) => {
                        if (key !== "service_record_in_house_cutoff_at") throw new Error("Unexpected system setting read");
                        return null;
                    } },
                    $queryRaw: jest.fn().mockResolvedValue([]),
                    service_record_edit_draft: {
                        findFirst: jest.fn().mockResolvedValue(activeDraft),
                        updateMany: draftUpdate,
                    },
                    service_record_case: { update: jest.fn() },
                    client: { updateMany: jest.fn() },
                    service_record_token: { updateMany: tokenUpdate },
                };
                const repository = new ServiceRecordEditRepository({
                    $transaction: jest.fn(async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx)),
                } as never);
                const internals = repository as unknown as {
                    findDraftByIdWithClient: jest.Mock;
                    loadSourceWithClient: jest.Mock;
                };
                jest.spyOn(internals, "findDraftByIdWithClient").mockResolvedValue(activeDraft);
                jest.spyOn(internals, "loadSourceWithClient").mockResolvedValue(source);

                const response = await repository.confirmDraft(input);

                expect(response).toMatchObject({ status: "no_changes", revisionId: null });
                expect(tokenUpdate).toHaveBeenCalledTimes(1);
                expect(tokenUpdate).toHaveBeenCalledWith({
                    where: {
                        branchId: BRANCH_ID,
                        serviceRecordCaseId: CASE_ID,
                        active: true,
                        revokedAt: null,
                        expiresAt: { lt: new Date("2026-11-09T15:00:00.000Z") },
                    },
                    data: { expiresAt: new Date("2026-11-09T15:00:00.000Z") },
                });
                expect(tx.service_record_case.update).not.toHaveBeenCalled();
                expect(draftUpdate).toHaveBeenCalledWith(expect.objectContaining({
                    data: expect.objectContaining({ status: "CONFIRMED" }),
                }));
            });

            it("stays no_changes when there truly is nothing to write", async () => {
                const plan = await confirmPlanOf(datesOnlyCorrectedSource({ aEnd: "2026-10-01" }));
                expect(plan.status).toBe("no_changes");
                expect(plan.revision).toBeNull();
            });
        });

        describe("a session kept by its writer", () => {
            /** Resume day plus an A-written draft row for session 3, while session 2 has no row yet. */
            function sparseWriterSource(): ServiceRecordEditSource {
                const base = resumeDaySource();
                return {
                    ...base,
                    sessions: [
                        ...base.sessions,
                        {
                            ...goldenSource().sessions[2]!, scheduleId: 55, employeeId: 9, employeeNameSnapshot: "관리사A",
                            locked: false, submittedAt: null, clientSignature: null, clientSignedAt: null,
                        },
                    ],
                } as ServiceRecordEditSource;
            }
            const interleaved = [A_ID, B_ID, A_ID, ...Array<string>(12).fill(B_ID)];

            it("confirms the explicit handover: A keeps session 3 on its new date, B takes the rest, nothing blocks", async () => {
                const source = sparseWriterSource();
                const harness = createHarness({ source });
                await patch(harness, { resumeReplan: { ...golden, incomingAssignmentId: B_ID } });
                const { preview, prepare } = await previewAndConfirm(source, savedChanges(harness));
                expect(preview.blockingReasons).toEqual([]);
                expect(preview.warnings?.map(({ code, sessionIndex, assignmentId }) => [code, sessionIndex, assignmentId]))
                    .toEqual([["ASSIGNMENT_MISMATCH", 3, A_ID]]);

                const plan = prepare();
                expect(plan.status).toBe("confirmed");
                const planned = plan.plannedSessions as Array<Record<string, unknown>>;
                expect(planned.map((entry) => entry["assignmentId"])).toEqual(interleaved);
                expect(planned.map((entry) => entry["serviceDate"])).toEqual(NEW_DATES);
                expect(planned.map((entry) => entry["originalDate"])).toEqual(OLD_DATES);
                // The row A wrote keeps its content and gets only the new date.
                expect(plan.sessions.map(({ sourceRowId, serviceDate }) => [sourceRowId, serviceDate])).toEqual([
                    ["day-1", "2026-10-01"],
                    ["day-3", "2026-10-15"],
                ]);
                expect(plan.assignments).toEqual([
                    { assignmentId: A_ID, scheduleId: 55, startDate: "2026-10-01", endDate: "2026-10-01", datesChanged: true },
                    { assignmentId: B_ID, scheduleId: 56, startDate: "2026-10-14", endDate: "2026-11-02", datesChanged: true },
                ]);
                expect(plan.finalizationDueAt).toBe("2026-11-02T11:00:00.000Z");
                expect(plan.tokenExpiryMode).toBe("raise_only");
                expect(preview.assignmentPeriods?.map((period) => [period.assignmentId, period.after])).toEqual(
                    plan.assignments.map((write) => [write.assignmentId, { startDate: write.startDate, endDate: write.endDate }]),
                );
            });

            it("previews and confirms a header-only correction of the state that confirm leaves behind", async () => {
                const base = sparseWriterSource();
                // As written by the confirm above: dates re-planned, A ends on its last served day, B runs to 11-02.
                const after = {
                    ...base,
                    endDate: "2026-11-02",
                    caseLifecycle: { ...base.caseLifecycle, finalizationDueAt: "2026-11-02T11:00:00.000Z" },
                    client: { ...base.client, endDate: "2026-11-02" },
                    sessions: base.sessions.map((session) => ({ ...session, serviceDate: NEW_DATES[session.sessionIndex - 1]! })),
                    assignments: base.assignments.map((assignment) => (assignment.id === A_ID
                        ? { ...assignment, endDate: "2026-10-01", scheduleEndDate: "2026-10-01" }
                        : { ...assignment, endDate: "2026-11-02", scheduleEndDate: "2026-11-02" })),
                    plannedSessions: NEW_DATES.map((serviceDate, offset) => ({
                        sessionIndex: offset + 1,
                        serviceDate,
                        originalDate: OLD_DATES[offset]!,
                        assignmentId: interleaved[offset]!,
                        scheduleId: interleaved[offset] === A_ID ? 55 : 56,
                        employeeId: interleaved[offset] === A_ID ? 9 : 10,
                        provenanceVersion: "case-7",
                    })),
                } as ServiceRecordEditSource;
                const { preview, prepare } = await previewAndConfirm(after, { header: { momName: "수정 산모" } });
                expect(preview.blockingReasons).toEqual([]);
                expect(prepare().status).toBe("confirmed");
            });
        });

        describe("a correction from session 1 that leaves the replaced writer's row on her", () => {
            /** Three sessions: A (replaced, stored [10-01, 10-01]) wrote session 1 on 10-01; B (live) owns 2 and 3. */
            function threeSessionSource(): ServiceRecordEditSource {
                const base = goldenSource();
                const dates3 = ["2026-10-01", "2026-10-02", "2026-10-06"];
                const ownerOf = (index: number) => (index === 1
                    ? { id: A_ID, scheduleId: 55, employeeId: 9 }
                    : { id: B_ID, scheduleId: 56, employeeId: 10 });
                return {
                    ...base,
                    requiredSessionCount: 3,
                    endDate: "2026-10-06",
                    client: { ...base.client, endDate: "2026-10-06" },
                    sessions: base.sessions.slice(0, 1),
                    assignments: [
                        { ...base.assignments[0]!, endDate: "2026-10-01", scheduleEndDate: "2026-10-01" },
                        { ...base.assignments[1]!, startDate: "2026-10-02", scheduleStartDate: "2026-10-02", endDate: "2026-10-06", scheduleEndDate: "2026-10-06" },
                    ],
                    plannedSessions: dates3.map((serviceDate, offset) => ({
                        sessionIndex: offset + 1,
                        serviceDate,
                        originalDate: serviceDate,
                        assignmentId: ownerOf(offset + 1).id,
                        scheduleId: ownerOf(offset + 1).scheduleId,
                        employeeId: ownerOf(offset + 1).employeeId,
                        provenanceVersion: "case-7",
                    })),
                } as ServiceRecordEditSource;
            }
            const fromOne = { fromSessionIndex: 1, resumeDate: "2026-10-14" };
            const periods = (assignments: Array<{ assignmentId?: string | null; id?: string | null; startDate: string; endDate: string }>) =>
                assignments.map((assignment) => [assignment.assignmentId ?? assignment.id, assignment.startDate, assignment.endDate]);

            /** The case as the confirm leaves it, read from the plan that confirm wrote (not from a hand-made copy). */
            function afterConfirm(source: ServiceRecordEditSource, plan: ServiceRecordEditConfirmPlan): ServiceRecordEditSource {
                const dateOfRow = new Map(plan.sessions.map((session) => [session.sourceRowId, session.serviceDate]));
                const writeOf = (assignmentId: string | null) => plan.assignments.find((write) => write.assignmentId === assignmentId)!;
                return {
                    ...source,
                    startDate: plan.startDate,
                    endDate: plan.endDate,
                    client: { ...source.client, endDate: plan.endDate },
                    sessions: source.sessions.map((session) => ({ ...session, serviceDate: dateOfRow.get(session.sourceRowId) ?? session.serviceDate })),
                    assignments: source.assignments.map((assignment) => {
                        const write = writeOf(assignment.id);
                        return {
                            ...assignment,
                            startDate: write.startDate,
                            endDate: write.endDate,
                            scheduleStartDate: write.startDate,
                            scheduleEndDate: write.endDate,
                        };
                    }),
                    plannedSessions: plan.plannedSessions as ServiceRecordEditSource["plannedSessions"],
                };
            }

            async function firstConfirm() {
                const source = threeSessionSource();
                const harness = createHarness({ source });
                await patch(harness, { resumeReplan: fromOne });
                const { preview, prepare } = await previewAndConfirm(source, savedChanges(harness));
                return { source, preview, plan: prepare() };
            }

            it("confirms A, B, B on 10-14, 10-15, 10-16 with A unchanged and B starting on its first owned session", async () => {
                const { preview, plan } = await firstConfirm();
                expect(preview.blockingReasons).toEqual([]);
                expect(plan.status).toBe("confirmed");
                const planned = plan.plannedSessions as Array<Record<string, unknown>>;
                expect(planned.map((entry) => entry["assignmentId"])).toEqual([A_ID, B_ID, B_ID]);
                // Wed 10-14, Thu 10-15, Fri 10-16.
                expect(planned.map((entry) => entry["serviceDate"])).toEqual(["2026-10-14", "2026-10-15", "2026-10-16"]);
                // The row A wrote keeps its content and gets only the new date.
                expect(plan.sessions.map(({ sourceRowId, serviceDate }) => [sourceRowId, serviceDate])).toEqual([["day-1", "2026-10-14"]]);
                expect(plan.assignments).toEqual([
                    { assignmentId: A_ID, scheduleId: 55, startDate: "2026-10-01", endDate: "2026-10-01", datesChanged: false },
                    { assignmentId: B_ID, scheduleId: 56, startDate: "2026-10-15", endDate: "2026-10-16", datesChanged: true },
                ]);
            });

            it("previews and confirms a header-only edit of the state that confirm leaves, moving no boundary", async () => {
                const { source, plan } = await firstConfirm();
                const state = afterConfirm(source, plan);
                expect(periods(state.assignments)).toEqual([
                    [A_ID, "2026-10-01", "2026-10-01"],
                    [B_ID, "2026-10-15", "2026-10-16"],
                ]);
                // A's only session is on 10-14, outside [10-01, 10-01]: a kept writer slot, not a period.
                const { preview, prepare } = await previewAndConfirm(state, { header: { momName: "수정 산모" } });
                expect(preview.blockingReasons).toEqual([]);
                expect(preview.provenance.map(({ assignmentId, startDate, endDate }) => [assignmentId, startDate, endDate]))
                    .toEqual([[B_ID, "2026-10-15", "2026-10-16"]]);
                const headerOnly = prepare();
                expect(headerOnly.status).toBe("confirmed");
                expect(headerOnly.assignments).toEqual([
                    { assignmentId: A_ID, scheduleId: 55, startDate: "2026-10-01", endDate: "2026-10-01", datesChanged: false },
                    { assignmentId: B_ID, scheduleId: 56, startDate: "2026-10-15", endDate: "2026-10-16", datesChanged: false },
                ]);
            });

            it("resumes again from session 2 without using A as the last served caregiver or extending her", async () => {
                const { source, plan } = await firstConfirm();
                const state = afterConfirm(source, plan);
                const harness = createHarness({ source: state });
                // Tue 10-20 and Wed 10-21.
                await patch(harness, { resumeReplan: { fromSessionIndex: 2, resumeDate: "2026-10-20" } });
                const second = await previewAndConfirm(state, savedChanges(harness));
                expect(second.preview.blockingReasons).toEqual([]);
                const next = second.prepare();
                expect((next.plannedSessions as Array<Record<string, unknown>>).map((entry) => [entry["assignmentId"], entry["serviceDate"]])).toEqual([
                    [A_ID, "2026-10-14"],
                    [B_ID, "2026-10-20"],
                    [B_ID, "2026-10-21"],
                ]);
                expect(next.assignments).toEqual([
                    { assignmentId: A_ID, scheduleId: 55, startDate: "2026-10-01", endDate: "2026-10-01", datesChanged: false },
                    { assignmentId: B_ID, scheduleId: 56, startDate: "2026-10-20", endDate: "2026-10-21", datesChanged: true },
                ]);
            });
        });

        it("confirms the same incident at READY_TO_FINALIZE", async () => {
            const source = goldenSource("READY_TO_FINALIZE");
            const { preview, prepare } = await previewAndConfirm(source, await goldenChanges(source));
            expect(preview.blockingReasons).toEqual([]);
            expect(prepare().endDate).toBe("2026-11-02");
        });

        it.each(["FINALIZING", "FINALIZATION_FAILED", "DOCUMENTS_CREATED", "COMPLETED"])(
            "previews a %s case as CASE_FINALIZED and refuses to confirm it with REQUEST_CONFLICT",
            async (status) => {
                const source = goldenSource(status);
                const harness = createHarness({ source });
                const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
                const activeDraft = { ...started.draft!, changes: await goldenChanges(goldenSource()) };
                harness.repository.findDraftById.mockResolvedValue(activeDraft);
                const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                    expectedDraftVersion: activeDraft.draftVersion,
                });
                expect(preview.blockingReasons.map(({ code }) => code)).toEqual(["CASE_FINALIZED"]);
                harness.repository.confirmDraft.mockResolvedValue({ status: "confirmed" });
                await harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                    expectedDraftVersion: activeDraft.draftVersion,
                    previewId: preview.previewId,
                    idempotencyKey: "11111111-1111-4111-8111-111111111111",
                });
                const input = harness.repository.confirmDraft.mock.calls.at(-1)?.[0] as {
                    prepare: (snapshot: { draft: unknown; source: ServiceRecordEditSource }) => unknown;
                };
                const body = await conflictBody(async () => input.prepare({ draft: activeDraft, source }));
                expect(body).toMatchObject({ code: "REQUEST_CONFLICT", blockingReasons: [expect.objectContaining({ code: "CASE_FINALIZED" })] });
            },
        );

        it("refuses with REQUEST_CONFLICT, not a stale preview, when the case is finalized after the preview", async () => {
            const open = goldenSource();
            const { prepare } = await previewAndConfirm(open, await goldenChanges(open), goldenSource("FINALIZING"));
            const body = await conflictBody(async () => prepare());
            expect(body).toMatchObject({ code: "REQUEST_CONFLICT", blockingReasons: [expect.objectContaining({ code: "CASE_FINALIZED" })] });
        });

        it("warns about a late submission and a stored owner without blocking the confirm", async () => {
            const source = goldenSource();
            source.sessions = source.sessions.map((session) => (session.sessionIndex === 2
                ? { ...session, submittedAt: "2026-10-02T09:00:00.000Z" }
                : session));
            const { preview, prepare } = await previewAndConfirm(source, await goldenChanges(source));
            expect(preview.blockingReasons).toEqual([]);
            expect(preview.warnings?.map(({ code, sessionIndex }) => [code, sessionIndex])).toEqual([["SUBMITTED_BEFORE_NEW_DATE", 2]]);
            expect(prepare().endDate).toBe("2026-11-02");

            // From session 1 a persisted split between two live caregivers keeps its owners and only the
            // outer edges move, so B keeps sessions 2..6 dated before its start.
            const liveSplit = () => {
                const split = goldenSource();
                split.assignments = split.assignments.map((assignment) => ({ ...assignment, replaced: false }));
                return split;
            };
            const fromOne = createHarness({ source: liveSplit() });
            await patch(fromOne, { resumeReplan: { fromSessionIndex: 1, resumeDate: "2026-10-02" } });
            const second = await previewAndConfirm(liveSplit(), savedChanges(fromOne));
            expect(second.preview.blockingReasons).toEqual([]);
            expect(second.preview.warnings?.filter(({ code }) => code === "ASSIGNMENT_MISMATCH").map(({ sessionIndex }) => sessionIndex))
                .toEqual([2, 3, 4, 5, 6]);
            expect(second.prepare().assignments).toEqual([
                expect.objectContaining({ assignmentId: A_ID, startDate: "2026-10-02", endDate: "2026-10-14" }),
                expect.objectContaining({ assignmentId: B_ID, startDate: "2026-10-14", endDate: "2026-10-26" }),
            ]);
        });

        it("planConfirmDryRun returns the plan the following confirm builds, and writes nothing", async () => {
            const source = goldenSource();
            const harness = createHarness({ source });
            await patch(harness, { dateMove: { sessionIndex: 15, toDate: "2026-10-26", shiftFollowing: false } });
            const changes = savedChanges(harness);
            const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
            const activeDraft = { ...started.draft!, changes };
            harness.repository.findDraftById.mockResolvedValue(activeDraft);
            const loadConfirmSnapshot = jest.fn().mockResolvedValue({ draft: activeDraft, source });
            (harness.repository as unknown as { loadConfirmSnapshot: jest.Mock }).loadConfirmSnapshot = loadConfirmSnapshot;
            const preview = await harness.service.previewDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, { expectedDraftVersion: activeDraft.draftVersion });

            const writeCalls = () => [
                harness.repository.createOrResumeDraft, harness.repository.updateDraft,
                harness.repository.discardDraft, harness.repository.confirmDraft,
            ].map((mock) => mock.mock.calls.length);
            const before = writeCalls();
            const dry = await harness.service.planConfirmDryRun(BRANCH_ID, DRAFT_ID, ACTOR_ID, preview.previewId);
            expect(writeCalls()).toEqual(before);
            expect(loadConfirmSnapshot).toHaveBeenCalledWith(BRANCH_ID, DRAFT_ID, expect.any(Array));

            harness.repository.confirmDraft.mockResolvedValue({ status: "confirmed" });
            await harness.service.confirmDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, {
                expectedDraftVersion: activeDraft.draftVersion,
                previewId: preview.previewId,
                idempotencyKey: "11111111-1111-4111-8111-111111111111",
            });
            const input = harness.repository.confirmDraft.mock.calls.at(-1)?.[0] as {
                prepare: (snapshot: { draft: typeof activeDraft; source: ServiceRecordEditSource }) => ServiceRecordEditConfirmPlan;
            };
            const real = input.prepare({ draft: activeDraft, source });
            const withoutRandomIds = (plan: ServiceRecordEditConfirmPlan) => JSON.parse(JSON.stringify(plan, (key, value) => (key === "sourceRowId" ? "id" : value)));
            expect(withoutRandomIds(dry)).toEqual(withoutRandomIds(real));
            expect(dry.status).toBe("confirmed");
            expect(dry.assignments.filter((write) => write.datesChanged !== false)).toEqual([
                expect.objectContaining({ assignmentId: B_ID, startDate: "2026-10-14", endDate: "2026-10-26" }),
            ]);
        });

        it("planConfirmDryRun refuses a stale preview id exactly like the confirm", async () => {
            const source = goldenSource();
            const harness = createHarness({ source });
            await patch(harness, { dateMove: { sessionIndex: 15, toDate: "2026-10-26", shiftFollowing: false } });
            const started = await harness.service.startDraft(BRANCH_ID, CLIENT_ID, ACTOR_ID, {});
            const activeDraft = { ...started.draft!, changes: savedChanges(harness) };
            (harness.repository as unknown as { loadConfirmSnapshot: jest.Mock }).loadConfirmSnapshot = jest.fn().mockResolvedValue({ draft: activeDraft, source });
            await expect(harness.service.planConfirmDryRun(BRANCH_ID, DRAFT_ID, ACTOR_ID, `srp_${"0".repeat(64)}`))
                .rejects.toBeInstanceOf(ConflictException);
            await expect(harness.service.planConfirmDryRun(BRANCH_ID, DRAFT_ID, ACTOR_ID, "nope")).rejects.toBeInstanceOf(BadRequestException);
            (harness.repository as unknown as { loadConfirmSnapshot: jest.Mock }).loadConfirmSnapshot = jest.fn().mockResolvedValue(null);
            await expect(harness.service.planConfirmDryRun(BRANCH_ID, DRAFT_ID, ACTOR_ID, `srp_${"0".repeat(64)}`))
                .rejects.toBeInstanceOf(NotFoundException);
        });

        it("binds the assignment boundary into the preview id", async () => {
            const source = goldenSource();
            const plain = await previewAndConfirm(source, await goldenChanges(source));
            const harness = createHarness({ source });
            await patch(harness, { resumeReplan: { ...golden, outgoingLastServedDate: "2026-10-08" } });
            const withOutgoing = await previewAndConfirm(source, savedChanges(harness));
            expect(withOutgoing.preview.previewId).not.toBe(plain.preview.previewId);
            expect(withOutgoing.prepare().assignments[0]).toMatchObject({ assignmentId: A_ID, endDate: "2026-10-08" });
        });

        it("keeps resume assignment periods in the preview id and excludes the case period", async () => {
            const { preview, prepare } = await previewAndConfirm(goldenSource(), await goldenChanges());
            const { previewId, period, ...basePayload } = preview;
            expect(period).toBeDefined();
            expect(basePayload.assignmentPeriods?.length).toBeGreaterThan(0);
            expect(previewId).toBe(hashPreviewPayload(basePayload));
            expect(prepare().status).toBe("confirmed");
        });

        it("keeps the marker's boundary write after a header-only save", async () => {
            const source = goldenSource();
            const stored = await goldenChanges(source);
            const harness = createHarness({ source });
            harness.repository.findDraftById.mockResolvedValue(draft({ changes: stored }));
            await patch(harness, { changes: { header: { momName: "수정" } } });
            const { prepare } = await previewAndConfirm(source, savedChanges(harness));
            expect(prepare().assignments).toEqual([
                expect.objectContaining({ assignmentId: A_ID, endDate: "2026-10-01" }),
                expect.objectContaining({ assignmentId: B_ID, startDate: "2026-10-14", endDate: "2026-11-02" }),
            ]);
        });

        it.each(["2026-10-23", "2026-10-27"])("recomputes the deadline when moving the last session from %s without changing token mode", async (oldEndDate) => {
            const base = goldenSource();
            const source = {
                ...base,
                endDate: oldEndDate,
                client: { ...base.client, endDate: oldEndDate },
                sessions: base.sessions.map((session) => session.sessionIndex === 15 ? { ...session, serviceDate: oldEndDate } : session),
                plannedSessions: (base.plannedSessions as Array<Record<string, unknown>>).map((session) => session["sessionIndex"] === 15 ? { ...session, serviceDate: oldEndDate } : session),
            } as ServiceRecordEditSource;
            const endDate = "2026-10-26";
            const sessions = [{ sessionIndex: 15, serviceDate: endDate }];
            const { prepare } = await previewAndConfirm(source, { sessions });
            const plan = prepare();
            expect(plan.endDate).toBe(endDate);
            expect(plan.finalizationDueAt).toBe(`${endDate}T11:00:00.000Z`);
            expect("tokenExpiryMode" in plan).toBe(false);
        });

        it.each(["FINALIZING", "FINALIZATION_FAILED", "DOCUMENTS_CREATED", "COMPLETED"])("preserves the deadline for a plain date move in %s", async (status) => {
            const source = goldenSource(status);
            const { prepare } = await previewAndConfirm(source, { sessions: [{ sessionIndex: 15, serviceDate: "2026-10-26" }] });
            const plan = prepare();
            expect(plan.endDate).toBe("2026-10-26");
            expect("finalizationDueAt" in plan).toBe(false);
            expect("tokenExpiryMode" in plan).toBe(false);
        });

        it("previews the assignment end correction without changing the case end, deadline or token mode", async () => {
            const base = previewSourceSnapshot();
            const source = { ...base, caseLifecycle: { ...base.caseLifecycle, finalizationDueAt: "2026-09-03T10:00:00.000Z" } };
            for (const changes of [
                { header: { momName: "수정 산모" } },
                { sessions: [{ sessionIndex: 1, serviceDate: "2026-09-01", notes: "메모" }] },
            ]) {
                const { preview, prepare } = await previewAndConfirm(source, changes);
                const plan = prepare();
                expect("finalizationDueAt" in plan).toBe(false);
                expect("tokenExpiryMode" in plan).toBe(false);
                expect("warnings" in preview).toBe(false);
                expect("period" in preview).toBe(false);
                expect(preview.assignmentPeriods).toEqual([{
                    assignmentId: base.assignments[0]!.id,
                    employeeName: "제공자",
                    before: { startDate: "2026-09-01", endDate: "2026-09-15" },
                    after: { startDate: "2026-09-01", endDate: "2026-09-03" },
                }]);
            }
        });
    });
});


describe("AdminServiceRecordEditService batched date moves", () => {
    const moves = [
        { sessionIndex: 3, toDate: "2026-09-04", shiftFollowing: false },
        { sessionIndex: 2, toDate: "2026-09-03", shiftFollowing: true },
        { sessionIndex: 1, toDate: "2026-08-31", shiftFollowing: false },
        { sessionIndex: 2, toDate: "2026-09-02", shiftFollowing: false },
        { sessionIndex: 1, toDate: "2026-09-01", shiftFollowing: false },
    ];
    const content = { header: { momName: "새산모" }, sessions: [{ sessionIndex: 2, notes: "새 메모" }] };
    type UpdateDto = Parameters<AdminServiceRecordEditService["updateDraft"]>[3];

    function statefulHarness(source = previewSourceSnapshot(2, 3)) {
        let persisted = draft({ changes: { sessions: [{ sessionIndex: 1, notes: "기존 메모" }] }, draftVersion: 4 });
        const harness = createHarness({ source });
        const loadDraftWithSource = jest.fn(async () => ({ draft: persisted, source }));
        Object.assign(harness.repository, { loadDraftWithSource });
        harness.repository.findDraftById.mockImplementation(async () => persisted);
        harness.repository.updateDraft.mockImplementation(async (input: { changes: unknown; expectedDraftVersion: number }) => {
            persisted = draft({ changes: input.changes, draftVersion: input.expectedDraftVersion + 1 });
            return persisted;
        });
        return { ...harness, loadDraftWithSource };
    }
    function patch(harness: ReturnType<typeof statefulHarness>, dto: Partial<UpdateDto>) {
        return harness.service.updateDraft(BRANCH_ID, DRAFT_ID, ACTOR_ID, { expectedDraftVersion: 4, changes: {}, ...dto });
    }
    function savedChanges(harness: ReturnType<typeof statefulHarness>) {
        return (harness.repository.updateDraft.mock.calls.at(-1)?.[0] as { changes: unknown }).changes;
    }
    async function rejection(run: () => Promise<unknown>) {
        try { await run(); } catch (error) {
            if (error instanceof BadRequestException) return error;
            throw error;
        }
        throw new Error("expected a BadRequestException");
    }

    it("folds three moves exactly like sequential PATCHes and writes with one CAS", async () => {
        const sequential = statefulHarness();
        for (const [index, dateMove] of moves.slice(0, 3).entries()) {
            await patch(sequential, { expectedDraftVersion: 4 + index, changes: index === 0 ? content : {}, dateMove });
        }
        const batch = statefulHarness();
        const result = await patch(batch, { changes: content, dateMoves: moves.slice(0, 3) });
        expect(savedChanges(batch)).toEqual(savedChanges(sequential));
        expect(batch.repository.updateDraft).toHaveBeenCalledTimes(1);
        expect(batch.repository.updateDraft).toHaveBeenCalledWith(expect.objectContaining({ expectedDraftVersion: 4 }));
        expect(result.draft?.draftVersion).toBe(5);
    });

    it("rejects an invalid second move exactly like its single PATCH without persisting any move", async () => {
        const invalid = { sessionIndex: 2, toDate: "2026-10-01", shiftFollowing: false };
        const sequential = statefulHarness();
        await patch(sequential, { changes: content, dateMove: moves[0] });
        const singleError = await rejection(() => patch(sequential, { expectedDraftVersion: 5, dateMove: invalid }));
        const batch = statefulHarness();
        const batchError = await rejection(() => patch(batch, { changes: content, dateMoves: [moves[0]!, invalid, moves[2]!] }));
        expect(batchError.getResponse()).toEqual(singleError.getResponse());
        expect(batchError.getResponse()).toMatchObject({ code: "VALIDATION_FAILED", scheduleCode: "SERVICE_DATE_OUT_OF_RANGE", sessionIndex: 2 });
        expect(batch.repository.updateDraft).not.toHaveBeenCalled();
    });

    it("rejects an unwritten second dateMoves entry before saving the batch", async () => {
        const first = { sessionIndex: 1, toDate: "2026-08-31", shiftFollowing: false };
        const second = { sessionIndex: 3, toDate: "2026-09-04", shiftFollowing: false };
        const allowed = statefulHarness(previewSourceSnapshot());
        const result = await patch(allowed, { dateMoves: [first] });
        expect(result.draft?.draftVersion).toBe(5);
        expect(allowed.repository.updateDraft).toHaveBeenCalledTimes(1);

        const batch = statefulHarness(previewSourceSnapshot());
        const error = await rejection(() => patch(batch, { dateMoves: [first, second] }));
        expect(error.getStatus()).toBe(400);
        expect(error.getResponse()).toMatchObject({ scheduleCode: "UNWRITTEN_SESSION_DATE_LOCKED", sessionIndex: 3 });
        expect(batch.repository.updateDraft).not.toHaveBeenCalled();
    });

    it.each([1, 5])("loads source and a fresh calendar once for %i moves", async (count) => {
        const harness = statefulHarness();
        await patch(harness, { dateMoves: moves.slice(0, count) });
        expect(harness.loadDraftWithSource).toHaveBeenCalledTimes(1);
        expect(harness.repository.loadSource).not.toHaveBeenCalled();
        expect(harness.holidayCalendar.forBranch).toHaveBeenCalledTimes(1);
        expect(harness.holidayCalendar.forBranch).toHaveBeenCalledWith(BRANCH_ID, { fresh: true });
        expect(harness.repository.updateDraft).toHaveBeenCalledTimes(1);
    });

    it("keeps single dateMove normalization and its content edits unchanged", async () => {
        const harness = statefulHarness();
        await patch(harness, { changes: content, dateMove: moves[0] });
        expect(savedChanges(harness)).toMatchObject({ header: content.header, sessions: expect.arrayContaining([
            { sessionIndex: 1, notes: "기존 메모" },
            { sessionIndex: 2, notes: "새 메모" },
            { sessionIndex: 3, serviceDate: "2026-09-04" },
        ]) });
        expect(harness.loadDraftWithSource).toHaveBeenCalledTimes(1);
        expect(harness.repository.loadSource).not.toHaveBeenCalled();
        expect(harness.holidayCalendar.forBranch).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["schedule", { schedule: { serviceDays: { saturday: false, sunday: false, holiday: false }, dates: ["2026-09-01"] } }, "SCHEDULE_WITH_DATE_MOVE", "/schedule"],
        ["resumeReplan", { resumeReplan: { fromSessionIndex: 1, resumeDate: "2026-09-01" } }, "RESUME_REPLAN_COMBINATION", "/resumeReplan"],
    ])("rejects %s with dateMoves in the service", async (_label, extra, scheduleCode, pointer) => {
        const harness = statefulHarness();
        const error = await rejection(() => patch(harness, { ...extra, dateMoves: moves.slice(0, 1) } as Partial<UpdateDto>));
        expect(error.getResponse()).toMatchObject({ code: "VALIDATION_FAILED", scheduleCode, errors: [{ pointer }] });
        expect(harness.loadDraftWithSource).not.toHaveBeenCalled();
        expect(harness.repository.updateDraft).not.toHaveBeenCalled();
    });

    it("rejects dateMove together with dateMoves without introducing a scheduleCode", async () => {
        const harness = statefulHarness();
        const error = await rejection(() => patch(harness, { dateMove: moves[0], dateMoves: moves.slice(0, 1) }));
        expect(error.getStatus()).toBe(400);
        expect(error.getResponse()).toMatchObject({ code: "VALIDATION_FAILED", errors: [expect.objectContaining({ pointer: "/dateMoves", code: "INVALID_VALUE" })] });
        expect(error.getResponse()).not.toHaveProperty("scheduleCode");
        expect(harness.loadDraftWithSource).not.toHaveBeenCalled();
        expect(harness.repository.updateDraft).not.toHaveBeenCalled();
    });
});
