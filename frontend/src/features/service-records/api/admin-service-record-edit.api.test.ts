import { AdminServiceRecordEditApiError } from "../types";
import {
    adminServiceRecordEditApi,
    normalizeAdminServiceRecordEditConfirm,
    normalizeAdminServiceRecordEditPreview,
    normalizeAdminServiceRecordEditState,
    SERVICE_RECORD_HOUSEHOLD_HEADER,
    SERVICE_RECORD_HOUSEHOLD_HEADER_VALUE,
} from "./admin-service-record-edit.api";

const originalFetch = global.fetch;

function response(body: unknown, status: number) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
    } as unknown as Response;
}

const strictMetadata = {
    signatureMetadata: {
        treatment: "preserve_existing",
        evidence: "observed",
        sessions: [{ sessionIndex: 1, hasSignature: true, signedAt: "2026-07-11T01:00:00.000Z", submittedAt: "2026-07-11T02:00:00.000Z" }],
    },
    documentScope: {
        evidence: "observed",
        serviceRecordSnapshot: {
            documentIds: ["doc-1"],
            snapshotVersion: 2,
            chunks: [{ documentId: "doc-1", snapshotVersion: 2, snapshotChunkIndex: 1 }],
        },
        currentRevision: { id: "revision-1", revisionNumber: 1, formVersion: 1 },
        form: { version: 1 },
        contract: { currentDocumentId: "contract-1", stage: "in_progress" },
    },
};

function strictPreview(overrides: Record<string, unknown> = {}) {
    const sessions = Array.from({ length: 13 }, (_, index) => ({
        sessionIndex: index + 1,
        serviceDate: `2026-07-${String(index + 1).padStart(2, "0")}`,
        originalDate: `2026-07-${String(index + 1).padStart(2, "0")}`,
        assignmentId: "assignment-1",
        scheduleId: 7,
        employeeId: 12,
        provenanceVersion: "case-7",
    }));
    return {
        previewId: "preview-13",
        draftId: "draft-13",
        draftVersion: 2,
        sourceCaseVersion: 7,
        sourceFingerprint: "source-13",
        requiredSessionCount: 13,
        calendarVersion: "kr-2026",
        before: { startDate: "2026-07-01", endDate: "2026-07-20", sessions },
        after: { startDate: "2026-07-01", endDate: "2026-07-20", sessions },
        provenance: [{
            assignmentId: "assignment-1",
            scheduleId: 7,
            employeeId: 12,
            startDate: "2026-07-01",
            endDate: "2026-07-20",
            provenanceVersion: "case-7",
        }],
        contentChanges: { headerChanged: false, changedSessionIndexes: [] },
        impactedAssignments: [],
        blockingReasons: [],
        ...strictMetadata,
        ...overrides,
    };
}

const householdPeriod = {
    before: { startDate: "2026-11-10", endDate: "2026-11-30" },
    after: { startDate: "2026-11-10", endDate: "2026-12-01" },
};
const editedHouseholdRecord = {
    record: { caseId: "case-1", babyName: null },
    edited: true,
    fingerprint: "case-1-fingerprint",
    period: householdPeriod,
    assignmentPeriods: [{ assignmentId: "assignment-1", employeeName: "임선녀", ...householdPeriod }],
    storesPlan: false,
};
const otherHouseholdRecord = {
    ...editedHouseholdRecord,
    record: { caseId: "case-2", babyName: "하늘" },
    edited: false,
    fingerprint: "case-2-fingerprint",
    storesPlan: true,
};
const householdSchedule = { scheduleId: 7, employeeName: null, ...householdPeriod };
const household = {
    client: { ...householdPeriod, before: { ...householdPeriod.before, startDate: null } },
    schedules: [householdSchedule],
    records: [editedHouseholdRecord, otherHouseholdRecord],
};
const siblingSession = { sessionIndex: 1, before: "2026-11-30", after: "2026-12-01" };
const signedSiblingSession = strictMetadata.signatureMetadata.sessions[0];

function previewWithSiblingFields(fields: Record<string, unknown>) {
    return strictPreview({ household: {
        ...household, records: [editedHouseholdRecord, { ...otherHouseholdRecord, ...fields }],
    } });
}

const confirmResponse = {
    status: "confirmed",
    caseId: "case-1",
    clientId: 42,
    draftId: "draft-1",
    draftVersion: 3,
    caseVersion: 8,
    revisionId: "revision-1",
    revisionNumber: 2,
    documentStatus: "waiting_for_completion",
    confirmedAt: "2026-09-08T01:02:03.000Z",
};
const confirmSibling = {
    caseId: "case-2", caseVersion: 0, revisionId: null, revisionNumber: null, documentStatus: "not_required",
};

afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
});

describe("admin service-record edit API adapter", () => {
    it("keeps a well-formed household block", () => {
        const result = normalizeAdminServiceRecordEditPreview(strictPreview({ household }));
        expect(result.household).toEqual(household);
        expect(result.blockingReasons).toEqual([]);
    });

    it.each([
        ["missing client", { schedules: household.schedules, records: household.records }],
        ["invalid schedule date", { ...household, schedules: [
            { ...householdSchedule, after: { ...householdSchedule.after, endDate: "2026-02-30" } },
        ] }],
        ["zero schedule ID", { ...household, schedules: [{ ...householdSchedule, scheduleId: 0 }] }],
        ["fractional schedule ID", { ...household, schedules: [{ ...householdSchedule, scheduleId: 7.5 }] }],
        ["non-string schedule employee name", { ...household, schedules: [{ ...householdSchedule, employeeName: 7 }] }],
        ["missing fingerprint", { ...household, records: [{
            record: editedHouseholdRecord.record,
            edited: true,
            period: householdPeriod,
            assignmentPeriods: [],
            storesPlan: false,
        }] }],
        ["empty fingerprint", { ...household, records: [
            editedHouseholdRecord, { ...otherHouseholdRecord, fingerprint: "" },
        ] }],
        ["non-boolean storesPlan", { ...household, records: [
            editedHouseholdRecord, { ...otherHouseholdRecord, storesPlan: "true" },
        ] }],
        ["records is not an array", { ...household, records: {} }],
        ["no edited record", { ...household, records: [otherHouseholdRecord] }],
        ["more than one edited record", { ...household, records: [
            editedHouseholdRecord, { ...otherHouseholdRecord, edited: true },
        ] }],
        ["invalid assignment period", { ...household, records: [{
            ...editedHouseholdRecord,
            assignmentPeriods: [...editedHouseholdRecord.assignmentPeriods, { assignmentId: "malformed" }],
        }] }],
    ])("blocks the preview when the household block is malformed (%s)", (_label, malformedHousehold) => {
        const blockingReason = { code: "HOUSEHOLD_SIBLING_BLOCKED", message: "Sibling blocked" };
        const result = normalizeAdminServiceRecordEditPreview(strictPreview({
            household: malformedHousehold,
            blockingReasons: [blockingReason],
        }));
        expect(result).not.toHaveProperty("household");
        expect(result.blockingReasons.map(({ code }) => code)).toEqual([blockingReason.code, "INVALID_PREVIEW_RESPONSE"]);
    });

    it("keeps well-formed sessions and signed sessions", () => {
        const secondSession = { sessionIndex: 2, before: "2026-12-01", after: "2026-12-02" };
        const result = normalizeAdminServiceRecordEditPreview(previewWithSiblingFields({
            sessions: [secondSession, siblingSession],
            signedSessions: [signedSiblingSession],
        }));
        expect(result.household?.records[1]).toEqual({
            ...otherHouseholdRecord,
            sessions: [siblingSession, secondSession],
            signedSessions: [signedSiblingSession],
        });
        expect(result.blockingReasons).toEqual([]);
    });

    it("a malformed session entry invalidates the household block", () => {
        const result = normalizeAdminServiceRecordEditPreview(previewWithSiblingFields({
            sessions: [{ ...siblingSession, sessionIndex: 1.5 }],
        }));
        expect(result.household).toBeUndefined();
        expect(result.blockingReasons.map(({ code }) => code)).toEqual(["INVALID_PREVIEW_RESPONSE"]);
    });

    it("a signed session outside sessions invalidates the household block", () => {
        const result = normalizeAdminServiceRecordEditPreview(previewWithSiblingFields({
            sessions: [siblingSession], signedSessions: [{ ...signedSiblingSession, sessionIndex: 2 }],
        }));
        expect(result.household).toBeUndefined();
        expect(result.blockingReasons.map(({ code }) => code)).toEqual(["INVALID_PREVIEW_RESPONSE"]);
    });

    it.each(["sessions", "signedSessions"])("blocks the preview for %s on the edited record, even when empty", (key) => {
        const result = normalizeAdminServiceRecordEditPreview(strictPreview({ household: {
            ...household, records: [{ ...editedHouseholdRecord, [key]: [] }, otherHouseholdRecord],
        } }));
        expect(result.household).toBeUndefined();
        expect(result.blockingReasons.map(({ code }) => code)).toEqual(["INVALID_PREVIEW_RESPONSE"]);
    });

    it.each([
        ["duplicate sessionIndex", { sessions: [siblingSession, { ...siblingSession, after: "2026-12-02" }] }],
        ["unchanged date", { sessions: [{ ...siblingSession, after: siblingSession.before }] }],
        ["date with a time part", { sessions: [{ ...siblingSession, after: "2026-12-01T00:00:00Z" }] }],
        ["sessions is not an array", { sessions: undefined }],
        ["signedSessions without sessions", { signedSessions: [signedSiblingSession] }],
        ["invalid signature timestamp", { sessions: [siblingSession], signedSessions: [{ ...signedSiblingSession, signedAt: "invalid" }] }],
        ["duplicate signed session", { sessions: [siblingSession], signedSessions: [signedSiblingSession, signedSiblingSession] }],
        ["signedSessions is not an array", { sessions: [siblingSession], signedSessions: null }],
    ])("blocks the preview when sibling session metadata is malformed (%s)", (_label, fields) => {
        const result = normalizeAdminServiceRecordEditPreview(previewWithSiblingFields(fields));
        expect(result.household).toBeUndefined();
        expect(result.blockingReasons.map(({ code }) => code)).toEqual(["INVALID_PREVIEW_RESPONSE"]);
    });

    it("omits empty sibling sessions and signed sessions", () => {
        const result = normalizeAdminServiceRecordEditPreview(previewWithSiblingFields({ sessions: [], signedSessions: [] }));
        expect(result.household).toEqual(household);
        expect(result.household?.records[1]).not.toHaveProperty("sessions");
        expect(result.household?.records[1]).not.toHaveProperty("signedSessions");
        expect(result.blockingReasons).toEqual([]);
    });

    it("keeps the record of a blocking reason and drops a malformed one", () => {
        const reason = { code: "HOUSEHOLD_SIBLING_BLOCKED", message: "Sibling blocked", sessionIndex: 3 };
        const result = normalizeAdminServiceRecordEditPreview(strictPreview({ blockingReasons: [
            { ...reason, record: { caseId: "case-2", babyName: null, extra: "discard" } },
            { ...reason, record: { caseId: "case-3", babyName: 3 } },
            { ...reason, record: { caseId: "", babyName: "하늘" } },
        ] }));
        expect(result.blockingReasons).toEqual([
            { ...reason, record: { caseId: "case-2", babyName: null } },
            reason,
            reason,
        ]);
    });

    it("a preview without a household block has no household key", () => {
        expect(normalizeAdminServiceRecordEditPreview(strictPreview())).not.toHaveProperty("household");
    });

    it("keeps well-formed preview periods and discards malformed assignment entries", () => {
        const period = {
            before: { startDate: null, endDate: "2026-11-30" },
            after: { startDate: "2026-11-10", endDate: "2026-12-01" },
        };
        const assignmentPeriod = {
            assignmentId: "assignment-1",
            employeeName: null,
            before: { startDate: "2026-11-17", endDate: "2026-11-30" },
            after: { startDate: "2026-11-17", endDate: "2026-12-01" },
        };
        const result = normalizeAdminServiceRecordEditPreview(strictPreview({
            period,
            assignmentPeriods: [
                { ...assignmentPeriod, extra: "discard" },
                { ...assignmentPeriod, assignmentId: "bad-before", before: { ...assignmentPeriod.before, startDate: null } },
                { ...assignmentPeriod, assignmentId: "bad-after", after: { ...assignmentPeriod.after, endDate: "2026-11-31" } },
                { ...assignmentPeriod, assignmentId: "bad-name", employeeName: 2 },
            ],
        }));
        expect(result.period).toEqual(period);
        expect(result.assignmentPeriods).toEqual([assignmentPeriod]);
    });

    it.each([
        {},
        {
            period: {
                before: { startDate: "2026-11-10T00:00:00Z", endDate: "2026-11-30" },
                after: { startDate: "2026-11-10", endDate: "2026-12-01" },
            },
            assignmentPeriods: {},
        },
        {
            period: {
                before: { startDate: null, endDate: "2026-11-30" },
                after: { startDate: null, endDate: "2026-12-01" },
            },
            assignmentPeriods: null,
        },
    ])("omits missing or malformed optional period fields (%j)", (fields) => {
        const result = normalizeAdminServiceRecordEditPreview(strictPreview(fields));
        expect(result).not.toHaveProperty("period");
        expect(result).not.toHaveProperty("assignmentPeriods");
    });

    it("sends the household display header on preview and confirm", async () => {
        const fetchMock = jest.fn()
            .mockResolvedValueOnce(response(strictPreview(), 200))
            .mockResolvedValueOnce(response(confirmResponse, 200))
            .mockResolvedValueOnce(response(strictPreview(), 200))
            .mockResolvedValueOnce(response(confirmResponse, 200))
            .mockResolvedValueOnce(response({ draft: null }, 200));
        global.fetch = fetchMock;

        await adminServiceRecordEditApi.previewDraft("draft-1", 3, { householdDisplay: true });
        await adminServiceRecordEditApi.confirmDraft("draft-1", 3, "preview-1", "key-1", { householdDisplay: true });
        await adminServiceRecordEditApi.previewDraft("draft-1", 3);
        await adminServiceRecordEditApi.confirmDraft("draft-1", 3, "preview-1", "key-1");
        await adminServiceRecordEditApi.getDraft("42");

        expect(SERVICE_RECORD_HOUSEHOLD_HEADER).toBe("X-Service-Record-Household");
        expect(SERVICE_RECORD_HOUSEHOLD_HEADER_VALUE).toBe("supported");
        const requestHeaders = fetchMock.mock.calls.map(([, init]) => new Headers(init.headers));
        expect(requestHeaders.map((headers) => headers.get(SERVICE_RECORD_HOUSEHOLD_HEADER))).toEqual([
            SERVICE_RECORD_HOUSEHOLD_HEADER_VALUE,
            SERVICE_RECORD_HOUSEHOLD_HEADER_VALUE,
            null,
            null,
            null,
        ]);
    });

    it("uses explicit start, no-write GET, CAS patch, and CAS discard routes", async () => {
        global.fetch = jest.fn()
            .mockResolvedValueOnce(response({ draft: null }, 200))
            .mockResolvedValueOnce(response({ draft: { id: "d-1", status: "ACTIVE", changes: {} } }, 201))
            .mockResolvedValueOnce(response({ draft: { id: "d-1", status: "ACTIVE", changes: {}, draftVersion: 2 } }, 200))
            .mockResolvedValueOnce(response({ draft: { id: "d-1", status: "DISCARDED", changes: {}, draftVersion: 3 } }, 200));

        await adminServiceRecordEditApi.getDraft("client/1");
        await adminServiceRecordEditApi.startDraft("client/1", undefined, undefined, 7);
        await adminServiceRecordEditApi.updateDraft("draft/1", 1, { sessions: [{ sessionIndex: 1, serviceDate: "2026-07-10", notes: "memo" }] });
        await adminServiceRecordEditApi.discardDraft("draft/1", 2);

        expect(global.fetch).toHaveBeenNthCalledWith(
            1,
            "/api/admin/service-records/client/client%2F1/draft",
            expect.objectContaining({ method: "GET", cache: "no-store" }),
        );
        expect(global.fetch).toHaveBeenNthCalledWith(
            2,
            "/api/admin/service-records/client/client%2F1/draft",
            expect.objectContaining({ method: "POST", body: JSON.stringify({ expectedSourceCaseVersion: 7 }) }),
        );
        expect(global.fetch).toHaveBeenNthCalledWith(
            3,
            "/api/admin/service-records/drafts/draft%2F1",
            expect.objectContaining({ method: "PATCH", body: JSON.stringify({ expectedDraftVersion: 1, changes: { sessions: [{ sessionIndex: 1, notes: "memo" }] } }) }),
        );
        expect(global.fetch).toHaveBeenNthCalledWith(
            4,
            "/api/admin/service-records/drafts/draft%2F1/discard",
            expect.objectContaining({ method: "POST", body: JSON.stringify({ expectedDraftVersion: 2 }) }),
        );
    });

    it("preserves a 409 response body for explicit conflict handling", async () => {
        global.fetch = jest.fn().mockResolvedValue(response({
            code: "SERVICE_RECORD_EDIT_DRAFT_CONFLICT",
            latestDraft: { id: "d-1", status: "ACTIVE", changes: {}, draftVersion: 4 },
            sourceChanged: true,
            sourceCaseVersion: 9,
            sourceFingerprint: "source-9",
        }, 409));

        await expect(adminServiceRecordEditApi.updateDraft("d-1", 3, {})).rejects.toEqual(
            expect.objectContaining({
                status: 409,
                body: expect.objectContaining({ code: "SERVICE_RECORD_EDIT_DRAFT_CONFLICT" }),
            }),
        );
        await expect(adminServiceRecordEditApi.updateDraft("d-1", 3, {})).rejects.toBeInstanceOf(AdminServiceRecordEditApiError);
    });

    it("sends a whole-set schedule replacement in the PATCH body", async () => {
        global.fetch = jest.fn().mockResolvedValueOnce(
            response({ draft: { id: "d-1", status: "ACTIVE", changes: {}, draftVersion: 2 } }, 200),
        );
        const schedule = {
            serviceDays: { saturday: true, sunday: false, holiday: false },
            dates: ["2026-12-14", "2026-12-15", "2026-12-19"],
        };

        await adminServiceRecordEditApi.updateDraft("d-1", 1, {}, undefined, schedule);

        expect(global.fetch).toHaveBeenCalledWith(
            "/api/admin/service-records/drafts/d-1",
            expect.objectContaining({
                method: "PATCH",
                body: JSON.stringify({ expectedDraftVersion: 1, changes: {}, schedule }),
            }),
        );
    });

    it("refuses to send a schedule together with a dateMove", async () => {
        global.fetch = jest.fn();

        await expect(adminServiceRecordEditApi.updateDraft(
            "d-1",
            1,
            {},
            { sessionIndex: 2, toDate: "2026-07-13" },
            { serviceDays: { saturday: false, sunday: false, holiday: false }, dates: ["2026-07-13"] },
        )).rejects.toThrow("cannot be sent together");
        expect(global.fetch).not.toHaveBeenCalled();
    });

    it("serializes ordered dateMoves in one PATCH", async () => {
        global.fetch = jest.fn().mockResolvedValue(response({ draft: { id: "d-1", status: "ACTIVE", changes: {}, draftVersion: 2 } }, 200));
        const dateMoves = [
            { sessionIndex: 3, toDate: "2026-07-13", shiftFollowing: false },
            { sessionIndex: 1, toDate: "2026-07-10", shiftFollowing: true },
        ];
        await adminServiceRecordEditApi.updateDraft("d-1", 1, {}, undefined, undefined, dateMoves);
        expect(global.fetch).toHaveBeenCalledTimes(1);
        expect(global.fetch).toHaveBeenCalledWith("/api/admin/service-records/drafts/d-1", expect.objectContaining({
            method: "PATCH", body: JSON.stringify({ expectedDraftVersion: 1, changes: {}, dateMoves }),
        }));
    });

    it.each(["dateMove", "schedule"])("rejects dateMoves with %s before fetch", async (field) => {
        global.fetch = jest.fn();
        const move = { sessionIndex: 2, toDate: "2026-07-13" };
        const schedule = { serviceDays: { saturday: false, sunday: false, holiday: false }, dates: [move.toDate] };
        await expect(adminServiceRecordEditApi.updateDraft(
            "d-1", 1, {}, field === "dateMove" ? move : undefined, field === "schedule" ? schedule : undefined, [move],
        )).rejects.toThrow("cannot be sent together");
        expect(global.fetch).not.toHaveBeenCalled();
    });

    it("exposes the schedule code and blocking reasons of a rejected request", async () => {
        global.fetch = jest.fn()
            .mockResolvedValueOnce(response({ code: "VALIDATION_FAILED", scheduleCode: "SCHEDULE_COUNT_MISMATCH" }, 400))
            .mockResolvedValueOnce(response({
                code: "REQUEST_CONFLICT",
                blockingReasons: [{ code: "LOCKED_SESSION_DATE_CHANGED", sessionIndex: 3 }, { code: "bad code" }],
            }, 409));

        const rejected = await adminServiceRecordEditApi.updateDraft("d-1", 1, {}).catch((error: unknown) => error);
        expect(rejected).toBeInstanceOf(AdminServiceRecordEditApiError);
        expect((rejected as AdminServiceRecordEditApiError).scheduleCode).toBe("SCHEDULE_COUNT_MISMATCH");
        expect((rejected as AdminServiceRecordEditApiError).blockingReasons).toEqual([]);

        const conflicted = await adminServiceRecordEditApi.confirmDraft("d-1", 1, "p-1", "key-1").catch((error: unknown) => error);
        expect((conflicted as AdminServiceRecordEditApiError).scheduleCode).toBeNull();
        expect((conflicted as AdminServiceRecordEditApiError).blockingReasons).toEqual([
            { code: "LOCKED_SESSION_DATE_CHANGED", sessionIndex: 3 },
        ]);
    });

    it("sends an explicit dateMove and reads a typed preview without inferring dates", async () => {
        global.fetch = jest.fn()
            .mockResolvedValueOnce(response({ draft: { id: "d-1", status: "ACTIVE", changes: {}, draftVersion: 2 } }, 200))
            .mockResolvedValueOnce(response({
                previewId: "preview-1",
                draftId: "d-1",
                draftVersion: 2,
                sourceCaseVersion: 3,
                sourceFingerprint: "source-3",
                requiredSessionCount: 3,
                calendarVersion: "kr-2026",
                before: {
                    startDate: "2026-07-10",
                    endDate: "2026-07-14",
                    sessions: [],
                },
                after: {
                    startDate: "2026-07-13",
                    endDate: "2026-07-17",
                    sessions: [],
                },
                provenance: [],
                contentChanges: { headerChanged: false, changedSessionIndexes: [2] },
                impactedAssignments: ["assignment-1"],
                impactedAssignmentDetails: [
                    { assignmentId: "assignment-1", employeeName: "임선녀", startDate: "2026-07-01", endDate: "2026-07-31" },
                    { assignmentId: "assignment-2", employeeName: "", startDate: 5, endDate: null },
                    { employeeName: "무효" },
                ],
                blockingReasons: [],
            }, 200));

        await adminServiceRecordEditApi.updateDraft(
            "d-1",
            1,
            { sessions: [{ sessionIndex: 1, answers: { notes: "keep" } }] },
            { sessionIndex: 2, toDate: "2026-07-13" },
        );
        const preview = await adminServiceRecordEditApi.previewDraft("d-1", 2);

        expect(global.fetch).toHaveBeenNthCalledWith(
            1,
            "/api/admin/service-records/drafts/d-1",
            expect.objectContaining({
                method: "PATCH",
                body: JSON.stringify({
                    expectedDraftVersion: 1,
                    changes: { sessions: [{ sessionIndex: 1, answers: { notes: "keep" } }] },
                    dateMove: { sessionIndex: 2, toDate: "2026-07-13" },
                }),
            }),
        );
        expect(global.fetch).toHaveBeenNthCalledWith(
            2,
            "/api/admin/service-records/drafts/d-1/preview",
            expect.objectContaining({ method: "POST", body: JSON.stringify({ expectedDraftVersion: 2 }) }),
        );
        expect(preview).toEqual(expect.objectContaining({
            previewId: "preview-1",
            draftVersion: 2,
            requiredSessionCount: 3,
            impactedAssignments: ["assignment-1"],
            impactedAssignmentDetails: [
                { assignmentId: "assignment-1", employeeName: "임선녀", startDate: "2026-07-01", endDate: "2026-07-31" },
                { assignmentId: "assignment-2", employeeName: null, startDate: null, endDate: null },
            ],
            contentChanges: { headerChanged: false, changedSessionIndexes: [2] },
        }));
    });

    it("sends the exact preview-bound confirm body and rejects a malformed success", async () => {
        const result = {
            status: "confirmed",
            caseId: "case-1",
            clientId: 42,
            draftId: "draft-1",
            draftVersion: 3,
            caseVersion: 8,
            revisionId: "revision-1",
            revisionNumber: 2,
            documentStatus: "waiting_for_completion",
            confirmedAt: "2026-09-08T01:02:03.000Z",
        };
        global.fetch = jest.fn()
            .mockResolvedValueOnce(response(result, 200))
            .mockResolvedValueOnce(response({ status: "confirmed" }, 200));

        await expect(adminServiceRecordEditApi.confirmDraft(
            "draft/1",
            3,
            "preview-1",
            "11111111-1111-4111-8111-111111111111",
        )).resolves.toEqual(result);
        expect(global.fetch).toHaveBeenNthCalledWith(
            1,
            "/api/admin/service-records/drafts/draft%2F1/confirm",
            expect.objectContaining({
                method: "POST",
                body: JSON.stringify({
                    expectedDraftVersion: 3,
                    previewId: "preview-1",
                    idempotencyKey: "11111111-1111-4111-8111-111111111111",
                }),
            }),
        );
        await expect(adminServiceRecordEditApi.confirmDraft(
            "draft-1",
            3,
            "preview-1",
            "11111111-1111-4111-8111-111111111111",
        )).rejects.toThrow("Invalid service record confirm response");
    });

    it("keeps valid siblings", () => {
        const secondSibling = {
            ...confirmSibling, caseId: "case-3", caseVersion: 9, revisionId: "revision-3", revisionNumber: 1, documentStatus: "pending",
        };
        expect(normalizeAdminServiceRecordEditConfirm({
            ...confirmResponse, siblings: [confirmSibling, { ...secondSibling, ignored: true }],
        })).toEqual({ ...confirmResponse, siblings: [confirmSibling, secondSibling] });
    });

    it("drops malformed siblings and still returns the confirm", () => {
        expect(normalizeAdminServiceRecordEditConfirm({
            ...confirmResponse, siblings: [confirmSibling, { ...confirmSibling, caseId: "case-3", documentStatus: "invalid" }],
        })).toStrictEqual(confirmResponse);
    });

    it.each([
        ["edited case ID", [{ ...confirmSibling, caseId: confirmResponse.caseId }]],
        ["duplicate case ID", [confirmSibling, { ...confirmSibling, caseVersion: 4 }]],
        ["empty array", []],
        ["non-array", confirmSibling],
        ["empty case ID", [{ ...confirmSibling, caseId: "" }]],
        ["invalid case version", [{ ...confirmSibling, caseVersion: -1 }]],
        ["empty revision ID", [{ ...confirmSibling, revisionId: "" }]],
        ["invalid revision number", [{ ...confirmSibling, revisionNumber: 0 }]],
    ])("drops siblings and still returns the confirm (%s)", (_label, siblings) => {
        expect(normalizeAdminServiceRecordEditConfirm({ ...confirmResponse, siblings })).toStrictEqual(confirmResponse);
    });

    it("turns a malformed preview envelope into a blocked preview instead of throwing", () => {
        expect(normalizeAdminServiceRecordEditPreview(null).blockingReasons).toEqual([
            { code: "INVALID_PREVIEW_RESPONSE", message: "미리보기 응답을 확인할 수 없습니다." },
        ]);
    });

    it("fails closed when a required N=13 preview is missing, duplicated, or has bad provenance", () => {
        const missing = normalizeAdminServiceRecordEditPreview(strictPreview({
            before: { ...strictPreview().before, sessions: strictPreview().before.sessions.slice(0, 12) },
        }));
        expect((missing.blockingReasons as Array<{ code: string }>).map((reason) => reason.code)).toContain("INVALID_PREVIEW_RESPONSE");

        const duplicateSessions = [...strictPreview().before.sessions];
        duplicateSessions[12] = { ...duplicateSessions[11] };
        const duplicate = normalizeAdminServiceRecordEditPreview(strictPreview({
            before: { ...strictPreview().before, sessions: duplicateSessions },
        }));
        expect((duplicate.blockingReasons as Array<{ code: string }>).map((reason) => reason.code)).toContain("INVALID_PREVIEW_RESPONSE");

        const badProvenance = normalizeAdminServiceRecordEditPreview(strictPreview({
            provenance: [{
                ...strictPreview().provenance[0],
                employeeId: 0,
            }],
        }));
        expect((badProvenance.blockingReasons as Array<{ code: string }>).map((reason) => reason.code)).toContain("INVALID_PREVIEW_RESPONSE");
    });

    it("rejects omitted metadata while preserving an explicit unverified response", () => {
        const { signatureMetadata: omittedSignatureMetadata, ...withoutSignatureMetadata } = strictPreview();
        expect(omittedSignatureMetadata).toBeDefined();
        const missing = normalizeAdminServiceRecordEditPreview(withoutSignatureMetadata);
        expect(missing.blockingReasons.map((reason) => reason.code)).toContain("INVALID_PREVIEW_RESPONSE");

        const explicitUnverified = normalizeAdminServiceRecordEditPreview(strictPreview({
            signatureMetadata: {
                treatment: "manual_review",
                evidence: "unverified",
                sessions: [],
            },
            documentScope: {
                evidence: "unverified",
                serviceRecordSnapshot: { documentIds: [], snapshotVersion: null, chunks: [] },
                currentRevision: { id: null, revisionNumber: null, formVersion: null },
                form: { version: null },
                contract: { currentDocumentId: null, stage: null },
            },
        }));
        expect(explicitUnverified.blockingReasons).toEqual([]);
        expect(explicitUnverified.signatureMetadata.evidence).toBe("unverified");
        expect(explicitUnverified.documentScope.contract.stage).toBeNull();
    });

    it("keeps a legitimate blocked projection without replacing its server reasons", () => {
        const preview = normalizeAdminServiceRecordEditPreview({
            ...strictPreview(),
            before: { startDate: null, endDate: null, sessions: [] },
            after: { startDate: null, endDate: null, sessions: [] },
            provenance: [],
            blockingReasons: [{ code: "UNSUPPORTED_SESSION_COUNT", message: "회차 수를 확인할 수 없습니다." }],
        });

        expect(preview.blockingReasons).toEqual([
            { code: "UNSUPPORTED_SESSION_COUNT", message: "회차 수를 확인할 수 없습니다." },
        ]);
        expect(preview.before.sessions).toEqual([]);
        expect(preview.after.sessions).toEqual([]);
    });

    it.each([undefined, "13", 0, -1, 1.5, Number.NaN])("rejects malformed blocked-preview count %s while preserving explicit null", (count) => {
        const blocked = strictPreview({
            requiredSessionCount: null,
            before: { startDate: null, endDate: null, sessions: [] },
            after: { startDate: null, endDate: null, sessions: [] },
            provenance: [],
            blockingReasons: [{ code: "UNSUPPORTED_SESSION_COUNT", message: "회차 수를 확인할 수 없습니다." }],
        });
        expect(normalizeAdminServiceRecordEditPreview(blocked).blockingReasons.map((reason) => reason.code))
            .toEqual(["UNSUPPORTED_SESSION_COUNT"]);
        const malformed = { ...blocked, requiredSessionCount: count };
        if (count === undefined) Reflect.deleteProperty(malformed, "requiredSessionCount");
        expect(normalizeAdminServiceRecordEditPreview(malformed).blockingReasons.map((reason) => reason.code))
            .toEqual(["UNSUPPORTED_SESSION_COUNT", "INVALID_PREVIEW_RESPONSE"]);
    });

    it("does not waive malformed metadata, rejects duplicate current dates, and accepts shifted originals and chunk index zero", () => {
        const { signatureMetadata, documentScope, ...withoutMetadata } = strictPreview();
        expect(signatureMetadata).toBeDefined();
        expect(documentScope).toBeDefined();
        const blockedMissingMetadata = normalizeAdminServiceRecordEditPreview({
            ...withoutMetadata,
            before: { startDate: null, endDate: null, sessions: [] },
            after: { startDate: null, endDate: null, sessions: [] },
            provenance: [],
            blockingReasons: [{ code: "UNSUPPORTED_SESSION_COUNT", message: "회차 수를 확인할 수 없습니다." }],
        });
        expect(blockedMissingMetadata.blockingReasons.map((reason) => reason.code)).toEqual([
            "UNSUPPORTED_SESSION_COUNT",
            "INVALID_PREVIEW_RESPONSE",
        ]);

        const { sourceFingerprint: _sourceFingerprint, ...withoutSourceFingerprint } = strictPreview();
        const blockedMissingEnvelope = normalizeAdminServiceRecordEditPreview({
            ...withoutSourceFingerprint,
            before: { startDate: null, endDate: null, sessions: [] },
            after: { startDate: null, endDate: null, sessions: [] },
            provenance: [],
            blockingReasons: [{ code: "UNSUPPORTED_SESSION_COUNT", message: "회차 수를 확인할 수 없습니다." }],
        });
        expect(blockedMissingEnvelope.blockingReasons.map((reason) => reason.code)).toEqual([
            "UNSUPPORTED_SESSION_COUNT",
            "INVALID_PREVIEW_RESPONSE",
        ]);

        const duplicateSessions = [...strictPreview().before.sessions];
        duplicateSessions[12] = {
            ...duplicateSessions[12],
            serviceDate: duplicateSessions[11].serviceDate,
        };
        const duplicateDates = normalizeAdminServiceRecordEditPreview(strictPreview({
            before: { ...strictPreview().before, sessions: duplicateSessions },
        }));
        expect(duplicateDates.blockingReasons.map((reason) => reason.code)).toContain("INVALID_PREVIEW_RESPONSE");

        const shiftedAfterSessions = strictPreview().after.sessions.map((session) => ({
            ...session,
            serviceDate: `2026-07-${String(session.sessionIndex + 1).padStart(2, "0")}`,
        }));
        const shifted = normalizeAdminServiceRecordEditPreview(strictPreview({
            after: { startDate: "2026-07-02", endDate: "2026-07-21", sessions: shiftedAfterSessions },
            provenance: [{
                ...strictPreview().provenance[0],
                startDate: "2026-07-02",
                endDate: "2026-07-21",
            }],
            documentScope: {
                ...strictMetadata.documentScope,
                serviceRecordSnapshot: {
                    ...strictMetadata.documentScope.serviceRecordSnapshot,
                    chunks: [{ documentId: "doc-1", snapshotVersion: 2, snapshotChunkIndex: 0 }],
                },
            },
        }));
        expect(shifted.blockingReasons).toEqual([]);
        expect(shifted.after.sessions[0]).toEqual(expect.objectContaining({
            serviceDate: "2026-07-02",
            originalDate: "2026-07-01",
        }));

        const invalidStage = normalizeAdminServiceRecordEditPreview(strictPreview({
            documentScope: {
                ...strictMetadata.documentScope,
                contract: { currentDocumentId: "contract-1", stage: "sent" },
            },
        }));
        expect(invalidStage.blockingReasons.map((reason) => reason.code)).toContain("INVALID_PREVIEW_RESPONSE");
    });

    it("normalizes a discarded draft without applying provenance fields", () => {
        const state = normalizeAdminServiceRecordEditState({
            draft: {
                id: "d-1",
                status: "DISCARDED",
                changes: { sessions: [{ sessionIndex: 1, serviceDate: "2026-07-10" }] },
                sourceSnapshot: { answers: { secret: true } },
                discardedAt: "2026-07-11T00:00:00.000Z",
            },
            sourceChanged: false,
            sourceCaseVersion: 2,
            sourceFingerprint: "f-2",
        });

        expect(state.draft?.status).toBe("DISCARDED");
        expect(state.draft?.changes).toEqual({ sessions: [{ sessionIndex: 1, serviceDate: "2026-07-10" }] });
        expect(state.draft?.sourceSnapshot).toEqual({ answers: { secret: true } });
    });

    it("preserves a confirmed draft as closed when normalizing a latest conflict state", () => {
        const state = normalizeAdminServiceRecordEditState({
            draft: {
                id: "d-1",
                status: "CONFIRMED",
                changes: { sessions: [{ sessionIndex: 1, notes: "확정 메모" }] },
            },
            sourceChanged: true,
            sourceCaseVersion: 3,
            sourceFingerprint: "f-3",
        });

        expect(state.draft?.status).toBe("CONFIRMED");
    });
});
