import { api } from "@/lib/api/client";

import { readFirstAllocationRecord } from "../first-allocation-record";

jest.mock("@/lib/api/client", () => ({ api: { get: jest.fn() } }));

const get = jest.mocked(api.get);
const clientId = 523;
const overviewUrl = "/admin/service-records/client/523";
const caseId = "18c2f310-a2db-4b42-a681-3f6f26969880";
const anotherCaseId = "d3f9d426-bb7f-423b-a957-325d141cd727";
const primary = { scheduleId: 31, employeeId: 11 };
const signedDay = {
    locked: true, hasMomApproval: true, employeeId: primary.employeeId,
    clientSignedAt: "2026-08-04T00:00:00.000Z", clientSignature: "fixture-signature",
};

function fixture(status = "IN_PROGRESS", sessions: object[] = [signedDay]) {
    return {
        cases: [{ caseId, babyId: null, retired: false, status, submittedSessions: sessions.length, assignees: [{ id: primary.employeeId }] }],
        record: { id: caseId, status, finalizedAt: null, sessions },
        legacyLinkAssignment: status === "READY_TO_FINALIZE" ? null : primary,
        assignments: [{ scheduleId: primary.scheduleId, replaced: false, employee: { id: primary.employeeId } }],
    };
}

function respond(overview: unknown, editor: unknown = overview): void {
    get.mockResolvedValueOnce({ data: overview }).mockResolvedValueOnce({ data: editor });
}

describe("readFirstAllocationRecord", () => {
    const signal = new AbortController().signal;
    const read = () => readFirstAllocationRecord(clientId, jest.fn(), signal);
    const inProgress = fixture();
    const [summary] = inProgress.cases;
    const finalizedAt = "2026-08-15T00:00:00.000Z";

    beforeEach(() => get.mockReset());

    it.each([
        ["no cases or record", { cases: [], assignments: [], record: null }],
        ["multiple cases even though only one could bind", {
            ...inProgress, cases: [summary, { ...summary, caseId: anotherCaseId, retired: true }],
        }],
        ["already assigned to a baby", { ...inProgress, cases: [{ ...summary, babyId: "baby-1" }] }],
        ["retired case", { ...inProgress, cases: [{ ...summary, retired: true }] }],
        ["finalized status", fixture("FINALIZED")],
        ["no submitted sessions", { ...inProgress, cases: [{ ...summary, submittedSessions: 0 }] }],
        ["finalized timestamp on an otherwise bindable record", {
            ...inProgress, record: { ...inProgress.record, finalizedAt },
        }],
        ["finalization started on an otherwise bindable record", {
            ...inProgress, record: { ...inProgress.record, finalizationStartedAt: finalizedAt },
        }],
    ])("returns null without an editor read for %s", async (_label, overview) => {
        respond(overview, inProgress);

        await expect(read()).resolves.toBeNull();
        expect(get).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["current primary signed", fixture(), primary],
        ["only a former caregiver signed", fixture("IN_PROGRESS", [{ ...signedDay, employeeId: 12 }]), null],
        ["both current and former caregivers signed", fixture("IN_PROGRESS", [signedDay, { ...signedDay, employeeId: 12 }]), null],
        ["READY_TO_FINALIZE derives the primary from the summary", fixture("READY_TO_FINALIZE"), primary],
        ["READY_TO_FINALIZE chooses the active schedule with the locked day", {
            ...fixture("READY_TO_FINALIZE"),
            assignments: [
                { scheduleId: 32, replaced: false, sessions: [{ locked: false }] },
                { scheduleId: primary.scheduleId, replaced: false, sessions: [{ locked: true }] },
                { scheduleId: 33, replaced: true, sessions: [{ locked: true }] },
            ],
        }, primary],
    ])("returns the case and eligible owner when %s", async (_label, editor, currentPrimary) => {
        respond({ ...editor, record: { ...editor.record, sessions: [] } }, editor);

        await expect(read()).resolves.toEqual({ caseId, currentPrimary });
    });

    it.each([
        ["mother approval is false", { ...signedDay, hasMomApproval: false }],
        ["mother approval is false and both signature fields are null", {
            ...signedDay, hasMomApproval: false, clientSignedAt: null, clientSignature: null,
        }],
        ["signature is empty", { ...signedDay, clientSignature: "" }],
        ["signed timestamp is empty", { ...signedDay, clientSignedAt: "" }],
    ])("returns null for a single locked but unsigned day when %s", async (_label, session) => {
        respond(inProgress, fixture("IN_PROGRESS", [session]));

        await expect(read()).resolves.toBeNull();
    });

    it.each(["hasMomApproval", "clientSignedAt", "clientSignature"] as const)(
        "rejects a locked day missing %s",
        async (key) => {
            const session: Partial<typeof signedDay> = { ...signedDay };
            delete session[key];
            respond(inProgress, fixture("IN_PROGRESS", [session]));

            await expect(read()).rejects.toThrow("Missing service record signature status");
        },
    );

    it.each([
        ["an object signature", { ...signedDay, clientSignature: {} }],
        ["a numeric signed timestamp", { ...signedDay, clientSignedAt: 123 }],
    ])("rejects a locked day with %s", async (_label, session) => {
        respond(inProgress, fixture("IN_PROGRESS", [session]));

        await expect(read()).rejects.toThrow("Missing service record signature status");
    });

    it("ignores an unlocked signed day alongside a locked unsigned day", async () => {
        const editor = fixture("IN_PROGRESS", [
            { ...signedDay, hasMomApproval: false, clientSignedAt: null, clientSignature: null },
            { ...signedDay, locked: false },
        ]);
        respond(inProgress, { ...editor, cases: [{ ...summary, submittedSessions: 1 }] });

        await expect(read()).resolves.toBeNull();
    });

    it.each([
        ["more locked days than submitted sessions", fixture("IN_PROGRESS", [signedDay, signedDay]), 1],
        ["fewer locked days than submitted sessions", inProgress, 2],
    ])("rejects %s in the editor", async (_label, editor, submittedSessions) => {
        respond(inProgress, { ...editor, cases: [{ ...summary, submittedSessions }] });

        await expect(read()).rejects.toThrow("Incomplete service record sessions");
    });

    it.each([
        ["a retired case", { retired: true }],
        ["a case already assigned to a baby", { babyId: "b1" }],
        ["a different case ID", { caseId: anotherCaseId }],
    ])("rejects an editor summary with %s", async (_label, change) => {
        respond(inProgress, { ...inProgress, cases: [{ ...summary, ...change }] });

        await expect(read()).rejects.toThrow(/^Service record changed$/);
    });

    it.each([
        ["a binding status different from its summary", { status: "READY_TO_FINALIZE" }],
        ["a different record ID", { id: anotherCaseId }],
        ["finalizedAt set", { finalizedAt }],
        ["finalizationStartedAt set", { finalizationStartedAt: finalizedAt }],
    ])("rejects an editor record with %s", async (_label, change) => {
        respond(inProgress, { ...inProgress, record: { ...inProgress.record, ...change } });

        await expect(read()).rejects.toThrow(/^Service record changed$/);
    });

    it("rejects a non-binding editor record status even when its summary agrees", async () => {
        respond(inProgress, fixture("FINALIZED"));

        await expect(read()).rejects.toThrow(/^Service record changed$/);
    });

    it.each([
        ["a different record ID", { id: anotherCaseId }],
        ["a non-binding status", { status: "FINALIZED" }],
    ])("rejects an overview record with %s", async (_label, change) => {
        respond({ ...inProgress, record: { ...inProgress.record, ...change } }, inProgress);

        await expect(read()).rejects.toThrow(/^Unresolved service record$/);
    });

    it("rejects a matching non-UUID case ID in the overview", async () => {
        const invalidCaseId = "not-a-uuid";
        respond({
            ...inProgress,
            cases: [{ ...summary, caseId: invalidCaseId }],
            record: { ...inProgress.record, id: invalidCaseId },
        });

        await expect(read()).rejects.toThrow(/^Unresolved service record$/);
        expect(get).toHaveBeenCalledTimes(1);
    });

    it("returns a null primary for READY_TO_FINALIZE with two assignees", async () => {
        const ready = fixture("READY_TO_FINALIZE");
        const [readySummary] = ready.cases;
        respond({ ...ready, cases: [{ ...readySummary, assignees: [...readySummary.assignees, { id: 12 }] }] });

        await expect(read()).resolves.toEqual({ caseId, currentPrimary: null });
    });

    it("rejects a signed session with a string employeeId", async () => {
        respond(inProgress, {
            ...inProgress,
            record: { ...inProgress.record, sessions: [{ ...signedDay, employeeId: "187" }] },
        });

        await expect(read()).rejects.toThrow(/^Missing signed session owner$/);
    });

    it.each([
        ["schedule", { ...primary, scheduleId: 32 }],
        ["employee", { ...primary, employeeId: 12 }],
    ])("rejects an overview/editor primary %s mismatch", async (_label, legacyLinkAssignment) => {
        respond(inProgress, { ...inProgress, legacyLinkAssignment });

        await expect(read()).rejects.toThrow("Service record owner changed");
    });

    it.each([
        ["non-object overview", null, inProgress],
        ["missing overview cases", { assignments: [] }, inProgress],
        ["invalid overview case", { ...inProgress, cases: [null] }, inProgress],
        ["record with no summary", { ...inProgress, cases: [] }, inProgress],
        ["invalid case id", { ...inProgress, cases: [{ ...summary, caseId: "invalid" }] }, inProgress],
        ["non-object editor", inProgress, []],
        ["missing editor sessions", inProgress, { ...inProgress, record: { ...inProgress.record, sessions: null } }],
        ["invalid editor submitted count", inProgress, { ...inProgress, cases: [{ ...summary, submittedSessions: "1" }] }],
    ])("throws for a malformed body with %s", async (_label, overview, editor) => {
        respond(overview, editor);

        await expect(read()).rejects.toThrow();
    });

    it("passes the same signal to both reads and selects the editor case in the URL", async () => {
        respond(inProgress);

        await expect(read()).resolves.toEqual({ caseId, currentPrimary: primary });
        expect(get).toHaveBeenNthCalledWith(1, overviewUrl, { signal });
        expect(get).toHaveBeenNthCalledWith(2, `${overviewUrl}/editor?caseId=${caseId}`, { signal });
    });

    it("reasserts scope after the overview before starting the editor read", async () => {
        respond(inProgress);
        const assertScope = jest.fn().mockImplementationOnce(() => {}).mockImplementationOnce(() => {
            throw new Error("Scope changed");
        });

        await expect(readFirstAllocationRecord(clientId, assertScope, signal)).rejects.toThrow("Scope changed");
        expect(get).toHaveBeenCalledTimes(1);
        expect(assertScope).toHaveBeenCalledTimes(2);
    });

    it("does not start either read if the caller no longer has scope", async () => {
        const assertScope = jest.fn(() => { throw new Error("Scope changed"); });

        await expect(readFirstAllocationRecord(clientId, assertScope, signal)).rejects.toThrow("Scope changed");
        expect(get).not.toHaveBeenCalled();
    });

    it("reasserts scope before returning the editor result", async () => {
        respond(inProgress);
        const assertScope = jest.fn().mockImplementation(() => {
            if (get.mock.calls.length === 2) throw new Error("Scope changed");
        });

        await expect(readFirstAllocationRecord(clientId, assertScope, signal)).rejects.toThrow("Scope changed");
        expect(assertScope).toHaveBeenCalledTimes(3);
    });
});
