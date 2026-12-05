import { buildServiceRecordRevisionChanges } from "application/policies/service-record-revision-changes.policy";
import { trimServiceRecordRevision } from "application/policies/service-record-revision-trim.policy";
import { serviceRecordSignatureFingerprint } from "application/utils/service-record-signature-fingerprint";

function fixture() {
    const plannedSessions = Array.from({ length: 20 }, (_, index) => {
        const serviceDate = `2026-04-${String(index + 1).padStart(2, "0")}`;
        return { sessionIndex: index + 1, serviceDate, originalDate: serviceDate, assignmentId: "assignment" };
    });
    const sessions = [1, 2, 3, 19].map((sessionIndex) => ({
        ...plannedSessions[sessionIndex - 1]!,
        answers: { checked: true }, etcService: null, notes: null,
        paymentConfirmed: true, employeeId: 17, employeeNameSnapshot: "Caregiver",
        clientSignature: sessionIndex === 19 ? null : `data:image/png;base64,c2lnbmF0dXJl${sessionIndex}`,
        locked: sessionIndex !== 19,
    }));
    const payload = {
        caseId: "case", branchName: "Test Branch", clientId: 10,
        requiredSessionCount: 20, startDate: "2026-04-01", endDate: "2026-04-20", formVersion: 1,
        caseLifecycle: { status: "IN_PROGRESS" }, header: { momName: "Customer" },
        plannedSessions, sessions, newSessions: [sessions[3]!],
        signatureMetadata: { scope: "stored", sessions: sessions.map(({ sessionIndex, locked }) => ({ sessionIndex, locked })) },
        documentScope: { evidence: "unverified" }, completeness: "partial",
    };
    return {
        payload, plannedSessions: structuredClone(plannedSessions), requiredSessionCount: 18,
        endDate: "2026-04-18", previousEndDate: "2026-04-22",
    };
}

describe("trimServiceRecordRevision", () => {
    it("updates the end date, session arrays and count, preserving kept entries and inputs", () => {
        const input = fixture();
        const original = structuredClone(input);
        const { payload, plannedSessions } = input;
        const result = trimServiceRecordRevision(input);

        expect(result?.payload).toEqual({
            ...payload, requiredSessionCount: 18, endDate: input.endDate, plannedSessions: payload.plannedSessions.slice(0, 18),
            sessions: payload.sessions.slice(0, 3), newSessions: [],
            signatureMetadata: { ...payload.signatureMetadata, sessions: payload.signatureMetadata.sessions.slice(0, 3) },
        });
        expect(result?.plannedSessions).toEqual(plannedSessions.slice(0, 18));
        expect(input).toEqual(original);

        const trimmedPayload = result?.payload;
        if (trimmedPayload == null || typeof trimmedPayload !== "object" || Array.isArray(trimmedPayload)) {
            throw new Error("Expected trimmed payload");
        }
        const vector = trimmedPayload["plannedSessions"];
        if (!Array.isArray(vector)) throw new Error("Expected trimmed session vector");
        expect(vector).toHaveLength(18);
        for (const [index, entry] of vector.entries()) {
            expect(entry).toBe(payload.plannedSessions[index]);
            expect(entry).toMatchObject({ sessionIndex: index + 1, originalDate: expect.any(String) });
        }
        const trimmedRows = trimmedPayload["sessions"];
        const trimmedMetadata = trimmedPayload["signatureMetadata"];
        const trimmedSignatures = trimmedMetadata && typeof trimmedMetadata === "object" && !Array.isArray(trimmedMetadata)
            ? trimmedMetadata["sessions"] : null;
        for (let index = 0; index < 3; index++) {
            expect(Array.isArray(trimmedRows) && trimmedRows[index]).toBe(payload.sessions[index]);
            expect(Array.isArray(trimmedSignatures) && trimmedSignatures[index]).toBe(payload.signatureMetadata.sessions[index]);
        }
    });

    it("writes the new end date into the successor and keeps the start date", () => {
        const input = fixture();
        expect(trimServiceRecordRevision(input)?.payload).toMatchObject({
            endDate: input.endDate, startDate: input.payload.startDate,
        });
    });

    it("uses the client's previous end date in the before-snapshot, not the old payload's", () => {
        const plannedSessions = ["2026-04-03", "2026-04-06", "2026-04-07", "2026-04-08"]
            .map((serviceDate, index) => ({ sessionIndex: index + 1, serviceDate }));
        const result = trimServiceRecordRevision({
            payload: { plannedSessions, startDate: "2026-04-03", endDate: "2026-04-08" }, plannedSessions,
            requiredSessionCount: 3, previousEndDate: "2026-04-10", endDate: "2026-04-07",
        });

        expect(result?.beforeSnapshot).toHaveProperty("endDate", "2026-04-10");
        expect(result?.payload).toHaveProperty("endDate", "2026-04-07");
    });

    it("falls back to the payload's end date when the previous one is null", () => {
        const input = fixture();
        expect(trimServiceRecordRevision({ ...input, previousEndDate: null })?.beforeSnapshot)
            .toHaveProperty("endDate", input.payload.endDate);
    });

    it("projects only the history fields and fingerprints from the previous revision", () => {
        const input = fixture();
        const { payload, plannedSessions } = input;
        const result = trimServiceRecordRevision(input);
        expect(result?.beforeSnapshot).toEqual({
            snapshotVersion: 1, startDate: payload.startDate, endDate: input.previousEndDate, header: payload.header, plannedSessions,
            sessions: payload.sessions.map(({ sessionIndex, serviceDate, answers, etcService, notes, paymentConfirmed,
                employeeId, employeeNameSnapshot, clientSignature }) => ({
                sessionIndex, serviceDate, answers, etcService, notes, paymentConfirmed, employeeId, employeeNameSnapshot,
                clientSignatureFingerprint: serviceRecordSignatureFingerprint(clientSignature),
            })),
        });
        expect(JSON.stringify(result?.beforeSnapshot)).not.toContain('"clientSignature"');
    });

    it("takes the stored plan from the column, not from the payload vector", () => {
        const input = fixture();
        const { payload, requiredSessionCount } = input;
        const plannedSessions = input.plannedSessions.map((row) => {
            if (row.sessionIndex === 2) return { ...row, serviceDate: "2026-04-03" };
            if (row.sessionIndex === 19) return { ...row, serviceDate: "2026-04-21" };
            return row;
        });

        const result = trimServiceRecordRevision({ ...input, plannedSessions });
        expect(result?.plannedSessions).toEqual(plannedSessions.filter(({ sessionIndex }) => sessionIndex <= requiredSessionCount));
        expect(result?.beforeSnapshot).toHaveProperty("plannedSessions", plannedSessions);
        expect(result?.payload).toHaveProperty("plannedSessions", payload.plannedSessions.slice(0, requiredSessionCount));
    });

    it("falls back to the sessions vector only when plannedSessions is absent", () => {
        const input = fixture();
        const sessions = input.payload.plannedSessions;
        expect(trimServiceRecordRevision({ ...input, payload: { sessions } })?.payload).toEqual({
            requiredSessionCount: 18, endDate: input.endDate, sessions: sessions.slice(0, 18),
        });
        expect(trimServiceRecordRevision({ ...input, payload: { sessions, plannedSessions: null } })).toBeNull();
    });

    it("does not invent absent arrays or replace non-array metadata", () => {
        const input = fixture();
        const payload = { plannedSessions: input.plannedSessions, newSessions: null, signatureMetadata: { sessions: {} } };
        const result = trimServiceRecordRevision({ ...input, payload });
        expect(result?.payload).toEqual({
            ...payload, requiredSessionCount: 18, endDate: input.endDate, plannedSessions: input.plannedSessions.slice(0, 18),
        });
        expect(result?.beforeSnapshot).toHaveProperty("sessions", []);
    });

    it("rejects non-object payloads, non-array vectors and non-array columns", () => {
        const input = fixture();
        expect(trimServiceRecordRevision({ ...input, payload: [] })).toBeNull();
        expect(trimServiceRecordRevision({ ...input, payload: { sessions: {} } })).toBeNull();
        expect(trimServiceRecordRevision({ ...input, plannedSessions: {} })).toBeNull();
    });

    it("accepts a plain payload cloned across realms", () => {
        expect(trimServiceRecordRevision(structuredClone(fixture()))?.payload).toHaveProperty("requiredSessionCount", 18);
    });

    it("rejects missing or repeated retained indexes and invalid rows anywhere in the vector", () => {
        const input = fixture();
        const plan = input.payload.plannedSessions;
        for (const plannedSessions of [
            plan.filter(({ sessionIndex }) => sessionIndex !== 7),
            [...plan, plan[6]!],
            [...plan, { sessionIndex: 20.5 }],
            [...plan, { sessionIndex: 0 }],
            [...plan, { sessionIndex: "21" }],
            [...plan, 21],
        ]) {
            expect(trimServiceRecordRevision({ ...input, payload: { ...input.payload, plannedSessions } })).toBeNull();
        }
    });

    it("shows only sessions 19 and 20 in history with no signature change", () => {
        const input = fixture();
        const result = trimServiceRecordRevision(input);
        if (!result) throw new Error("Expected trimmed revision");
        const changes = buildServiceRecordRevisionChanges({
            ...result, id: "new-revision", revisionNumber: 2, confirmedAt: new Date("2026-04-06T00:00:00Z"), formVersionAtConfirm: 1,
        });
        expect(changes.basicInfo).toEqual([{ path: "period.endDate", before: input.previousEndDate, after: input.endDate }]);
        expect(changes.sessions.map(({ sessionIndex }) => sessionIndex)).toEqual([19, 20]);
        expect(changes.sessions).toMatchObject([{ kind: "removed" }, { kind: "removed", serviceDateAfter: null }]);
        expect(changes.sessions.flatMap(({ changes }) => changes.map(({ path }) => path))).not.toContain("session.clientSignature");
    });
});
