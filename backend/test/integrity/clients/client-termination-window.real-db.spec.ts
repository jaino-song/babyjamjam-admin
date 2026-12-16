import { HttpException } from "@nestjs/common";

import { ClientService } from "application/services/client.service";
import {
    CLIENT_TERMINATION_REQUESTED_ACTION as REQUESTED,
    CLIENT_TERMINATION_SETTLED_ACTION as SETTLED,
    CLIENT_TERMINATION_SETTLE_FAILED_ACTION as SETTLE_FAILED,
    CLIENT_TERMINATION_SKIPPED_ACTION as SKIPPED,
} from "infrastructure/database/utils/client-termination-latch";

import {
    assertThrowawayTarget, closeIntegrityPrisma, createIntegrityPrisma, describeReal, type IntegrityPrisma,
} from "../helpers/real-db";
import { dbDate } from "./test-helpers";
import {
    EMPTY_ORIGINALS, makeTerminationWindowFixtures, setWindowClock, STORED_PERIOD, type TerminationWindowFixture,
    UNCUT_PRICING, useTerminationWindowClock, WINDOW_TIME,
} from "./termination-window.fixtures";

jest.setTimeout(120_000);

const EDITED_END = "2026-12-09";
const ORIGINALS = {
    originalDuration: 10,
    originalFullPrice: "2848000",
    originalGrant: "2614000",
    originalActualPrice: "234000",
};
const CUT_TO_SIX = {
    ...ORIGINALS, duration: 6, fullPrice: "1708800", grant: "1568400", actualPrice: "140400",
};
const CUT_TO_SEVEN = {
    ...ORIGINALS, duration: 7, fullPrice: "1993600", grant: "1829800", actualPrice: "163800",
};
const S1_CLIENT = { ...STORED_PERIOD, ...CUT_TO_SIX, endDate: dbDate(EDITED_END), serviceStatus: "terminated" };
const UNCUT_CLIENT = { ...STORED_PERIOD, ...UNCUT_PRICING, ...EMPTY_ORIGINALS };
const SLID_CLIENT = {
    ...UNCUT_CLIENT, startDate: dbDate("2026-11-26"), endDate: dbDate(EDITED_END), serviceStatus: "terminated",
};

async function expectHttpProblem(promise: Promise<unknown>, status: number, fields: Record<string, unknown>) {
    // A successful issueLink would contain a credential. Only compare the outcome.
    const outcome = await promise.then(
        () => ({ status: "resolved" }),
        (error: unknown) => {
            if (!(error instanceof HttpException)) throw error;
            return { status: error.getStatus(), response: error.getResponse() };
        },
    );
    expect(outcome).toMatchObject({ status, response: fields });
}

describeReal("client termination record window and midnight settle (PostgreSQL)", () => {
    let db: IntegrityPrisma;
    let fixtures: ReturnType<typeof makeTerminationWindowFixtures>;

    beforeAll(async () => {
        assertThrowawayTarget();
        db = await createIntegrityPrisma();
    });

    beforeEach(() => {
        useTerminationWindowClock();
        fixtures = makeTerminationWindowFixtures(db);
    });

    afterEach(async () => {
        jest.useRealTimers();
        await fixtures?.cleanup();
    });

    afterAll(async () => {
        if (db) await closeIntegrityPrisma(db);
    });

    const readClient = (f: TerminationWindowFixture) => db.raw.client.findUniqueOrThrow({
        where: { id: f.clientId, branchId: f.branchId },
    });

    const readCase = (f: TerminationWindowFixture, id = f.primary.record.id) => db.raw.service_record_case.findUniqueOrThrow({
        where: { ...f.scope, id },
        select: { requiredSessionCount: true, currentRevisionId: true, startDate: true, endDate: true },
    });

    const readMarkers = (f: TerminationWindowFixture) => db.raw.admin_audit_event.findMany({
        where: {
            branchId: f.branchId, tenantId: f.branchId, targetType: "client", targetId: String(f.clientId),
            action: { in: [REQUESTED, SETTLED, SKIPPED, SETTLE_FAILED] },
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });

    async function press(f: TerminationWindowFixture, instant: string = WINDOW_TIME.press) {
        const now = setWindowClock(instant);
        await fixtures.clients.update(f.branchId, f.clientId, {
            serviceStatus: "terminated", confirmTermination: true, actorUserId: f.actorUserId,
        });
        const requested = (await readMarkers(f)).filter(row => row.action === REQUESTED && +row.createdAt === +now);
        expect(requested).toMatchObject([{
            action: REQUESTED, correlationId: null, createdAt: now, outcome: "requested", actorUserId: f.actorUserId,
        }]);
        return requested[0]!;
    }

    function settle(f: TerminationWindowFixture, instant: string = WINDOW_TIME.settle) {
        return fixtures.settle.settleClient(f.scope, setWindowClock(instant));
    }

    async function expectTokenClosed(f: TerminationWindowFixture, tokenId = f.primary.ctx.tokenId) {
        const row = await db.raw.service_record_token.findUniqueOrThrow({
            where: { branchId: f.branchId, scheduleId: f.schedule.id, id: tokenId },
            select: { active: true, revokedAt: true, accessTokenHash: true, verifiedAt: true },
        });
        expect({
            active: row.active, revokedAt: row.revokedAt, hasAccessHash: row.accessTokenHash !== null, verifiedAt: row.verifiedAt,
        }).toEqual({
            active: false, revokedAt: expect.any(Date), hasAccessHash: false, verifiedAt: null,
        });
    }

    function readOwners(f: TerminationWindowFixture) {
        return db.raw.service_record_baby_assignment.findMany({
            where: { ...f.scope, scheduleId: f.schedule.id },
            orderBy: { babyId: "asc" },
            select: { id: true, babyId: true, teamSlotId: true, employeeId: true, activeOwner: true, endedAt: true },
        });
    }

    async function expectOwnersClosed(f: TerminationWindowFixture, before: Awaited<ReturnType<typeof readOwners>>) {
        expect(await readOwners(f)).toEqual(before.map(owner => ({
            ...owner, activeOwner: null, endedAt: expect.any(Date),
        })));
    }

    async function expectS1(f: TerminationWindowFixture) {
        expect(await readClient(f)).toMatchObject(S1_CLIENT);
        expect(await readCase(f)).toMatchObject({ requiredSessionCount: 6, endDate: dbDate(EDITED_END), currentRevisionId: null });
    }

    async function editEndThroughForm(f: TerminationWindowFixture, instant: string, kind: "TRIM" | "SLIDE") {
        setWindowClock(instant);
        const preview = await fixtures.endDateChange.preview(f.branchId, f.clientId, {
            endDate: EDITED_END, expectedEndDate: "2026-12-14",
        });
        expect(preview).toMatchObject({
            kind, decisionKey: expect.any(String), refusal: null, sessionCount: 10,
            period: {
                before: { startDate: "2026-12-01", endDate: "2026-12-14" },
                after: { startDate: kind === "SLIDE" ? "2026-11-26" : "2026-12-01", endDate: EDITED_END },
            },
        });
        if (kind === "TRIM") {
            expect(preview.preview?.sessionCount).toEqual({ before: 10, after: 7 });
            expect(preview.sessionCut).toEqual({
                duration: { before: 10, after: 7 },
                fullPrice: { before: "2848000", after: "1993600" },
                grant: { before: "2614000", after: "1829800" },
                actualPrice: { before: "234000", after: "163800" },
            });
        } else {
            expect(preview.sessionCut).toBeNull();
        }

        await fixtures.clients.update(f.branchId, f.clientId, {
            endDate: EDITED_END, expectedEndDate: "2026-12-14", requireEndDateDecision: true,
            actorUserId: f.actorUserId, endDateChange: { kind, decisionKey: preview.decisionKey! },
        });
        expect(await readClient(f)).toMatchObject(kind === "SLIDE" ? SLID_CLIENT : {
            ...STORED_PERIOD, ...CUT_TO_SEVEN, endDate: dbDate(EDITED_END), serviceStatus: "terminated",
        });
        expect(await readCase(f)).toMatchObject({
            startDate: dbDate(kind === "SLIDE" ? "2026-11-26" : "2026-12-01"),
            endDate: dbDate(EDITED_END), requiredSessionCount: kind === "SLIDE" ? 10 : 7,
        });
    }

    async function expectStaffEditPreserved(f: TerminationWindowFixture, requestedId: string) {
        const edited = await readClient(f);
        const editedCase = await readCase(f);
        expect(await settle(f)).toEqual({ kind: "skipped", reason: "edited_after_press" });
        expect(await readClient(f)).toEqual(edited);
        expect(await readCase(f)).toEqual(editedCase);
        expect(await readMarkers(f)).toMatchObject([
            { id: requestedId, action: REQUESTED },
            {
                action: SKIPPED, correlationId: requestedId, reason: "edited_after_press",
                afterPayload: { differences: expect.arrayContaining(["client.endDate"]) },
            },
        ]);
        await expectTokenClosed(f);
    }

    async function revertThroughForm(f: TerminationWindowFixture, requestedId: string) {
        setWindowClock(WINDOW_TIME.staffEdit);
        await fixtures.clients.update(f.branchId, f.clientId, { serviceStatus: "active", actorUserId: f.actorUserId });
        expect(await readClient(f)).toMatchObject({ ...UNCUT_CLIENT, serviceStatus: "active" });
        expect(await readMarkers(f)).toMatchObject([
            { id: requestedId, action: REQUESTED },
            { action: SKIPPED, correlationId: requestedId, reason: "reverted" },
        ]);
        await expectTokenClosed(f);
    }

    async function reopenWithoutResolving(f: TerminationWindowFixture) {
        // Simulate a writer that changes status without resolving the audit marker.
        setWindowClock(WINDOW_TIME.staffEdit);
        await db.raw.client.update({ where: { id: f.clientId, branchId: f.branchId }, data: { serviceStatus: "active" } });
    }

    it("guards the positional ClientService constructor used by this fixture", () => {
        expect(ClientService.length).toBe(25);
    });

    it("PG / S5 accepts session 7 at 23:59 KST and bills seven sessions at 00:00:30", async () => {
        const f = await fixtures.create({ submittedSessions: 6 });
        const job = await f.createServiceEndJob();
        expect(job.status).toBe("pending");
        const requested = await press(f);
        expect(requested.afterPayload).toEqual({
            terminatedAt: WINDOW_TIME.press, closesAt: WINDOW_TIME.midnight,
            window: { scheduleId: f.schedule.id, employeeIds: [f.employee.id] }, stampedScheduleIds: [f.schedule.id],
        });
        expect(await readClient(f)).toMatchObject({ ...UNCUT_CLIENT, serviceStatus: "terminated" });
        expect(await db.raw.employee_schedule.findUniqueOrThrow({ where: { id: f.schedule.id, ...f.scope } }))
            .toMatchObject({ terminatedAt: new Date(WINDOW_TIME.press), replaced: false });
        const readJob = () => db.raw.message_trigger_job.findUniqueOrThrow({ where: { id: job.id, ...f.scope } });
        expect(await readJob()).toMatchObject({
            status: "canceled", cancelReason: "서비스 중단으로 취소", canceledAt: new Date(WINDOW_TIME.press),
        });

        setWindowClock(WINDOW_TIME.submit);
        const ctx = await f.primary.resolveAccess();
        if (!ctx) throw new Error("PG / S5 verified access did not resolve inside the record window");
        expect(await fixtures.submit(ctx, 7, "2026-12-10", WINDOW_TIME.submit)).toMatchObject({
            locked: true, sessionIndex: 7, serviceDate: dbDate("2026-12-10"), submittedAt: new Date(WINDOW_TIME.submit),
        });
        expect(await settle(f)).toEqual({ kind: "settled", basis: "SETTLE" });
        expect(await readClient(f)).toMatchObject({
            ...STORED_PERIOD, ...CUT_TO_SEVEN, endDate: dbDate("2026-12-10"), serviceStatus: "terminated",
        });
        expect(await readCase(f)).toMatchObject({ requiredSessionCount: 7, endDate: dbDate("2026-12-10") });
        expect(await readJob()).toMatchObject({ status: "canceled", cancelReason: "서비스 중단으로 취소" });
        await expectTokenClosed(f);
        expect(await readMarkers(f)).toMatchObject([
            { id: requested.id, action: REQUESTED },
            {
                action: SETTLED, correlationId: requested.id, createdAt: new Date(WINDOW_TIME.settle),
                afterPayload: { basis: "SETTLE", endDate: "2026-12-10", clientCount: 7 },
            },
        ]);
        await expectHttpProblem(fixtures.submit(ctx, 7, "2026-12-10", WINDOW_TIME.settle), 401, { code: "AUTH_REQUIRED" });
    });

    it("S1 settles from sessions 1–6 when the provider makes no window submission", async () => {
        const f = await fixtures.create({ submittedSessions: 6 });
        const requested = await press(f);
        expect(await settle(f)).toEqual({ kind: "settled", basis: "SETTLE" });
        await expectS1(f);
        expect(await readMarkers(f)).toMatchObject([{ id: requested.id, action: REQUESTED }, {
            action: SETTLED, correlationId: requested.id, afterPayload: { endDate: EDITED_END, clientCount: 6 },
        }]);
    });

    it("S4 accepts 23:59:59.999 KST, rejects tomorrow's service date, and refuses a cached context at midnight", async () => {
        const f = await fixtures.create({ submittedSessions: 6 });
        await press(f);
        setWindowClock(WINDOW_TIME.lastMillisecond);
        const ctx = await f.primary.resolveAccess();
        if (!ctx) throw new Error("S4 verified access did not resolve at 23:59:59.999 KST");
        expect(await fixtures.submit(ctx, 7, "2026-12-10", WINDOW_TIME.lastMillisecond)).toMatchObject({
            locked: true, sessionIndex: 7, serviceDate: dbDate("2026-12-10"),
            submittedAt: new Date(WINDOW_TIME.lastMillisecond),
        });
        await expectHttpProblem(fixtures.submit(ctx, 8, "2026-12-11", WINDOW_TIME.lastMillisecond), 400, {
            code: "VALIDATION_FAILED", serviceDateReason: "OUT_OF_RANGE",
        });

        await expectHttpProblem(fixtures.submit(ctx, 7, "2026-12-10", WINDOW_TIME.midnight), 401, { code: "AUTH_REQUIRED" });
        const token = await db.raw.service_record_token.findUniqueOrThrow({
            where: { branchId: f.branchId, id: ctx.tokenId },
            select: { active: true, revokedAt: true, expiresAt: true },
        });
        expect(token).toMatchObject({ active: true, revokedAt: null });
        expect(token.expiresAt.getTime()).toBeGreaterThan(Date.parse(WINDOW_TIME.midnight));
        expect((await f.primary.resolveAccess()) === null).toBe(true);
    });

    it("S7 leaves old-code termination alone and trims 10 to 7 only through the form edit", async () => {
        const f = await fixtures.create({ submittedSessions: 1 });
        const terminatedAt = setWindowClock("2026-12-08T06:00:00.000Z");
        await db.raw.client.update({
            where: { id: f.clientId, branchId: f.branchId }, data: { serviceStatus: "terminated" },
        });
        await db.raw.employee_schedule.update({
            where: { id: f.schedule.id, ...f.scope }, data: { terminatedAt },
        });
        await db.raw.service_record_token.update({
            where: { id: f.primary.ctx.tokenId, branchId: f.branchId },
            data: { active: false, revokedAt: terminatedAt, accessTokenHash: null, verifiedAt: null },
        });
        const before = await readClient(f);
        const beforeCase = await readCase(f);
        expect(before).toMatchObject({ ...UNCUT_CLIENT, serviceStatus: "terminated" });
        expect(beforeCase.requiredSessionCount).toBe(10);

        expect(await settle(f)).toEqual({ kind: "none" });
        expect(await readMarkers(f)).toEqual([]);
        expect(await readClient(f)).toEqual(before);
        expect(await readCase(f)).toEqual(beforeCase);
        await expectHttpProblem(fixtures.tokens.issueLink(f.tokenParams), 409, { code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" });
        await fixtures.lifecycle.ensureAllForClient(f.clientId);
        expect(await readClient(f)).toEqual(before);
        expect((await readCase(f)).requiredSessionCount).toBe(10);

        await editEndThroughForm(f, WINDOW_TIME.settle, "TRIM");
        expect(await readMarkers(f)).toEqual([]);
    });

    it("S8 revokes the stamped schedule's token at the form revert and leaves nothing to settle", async () => {
        const f = await fixtures.create();
        const requested = await press(f);
        await revertThroughForm(f, requested.id);
        const beforeClient = await readClient(f);
        const beforeMarkers = await readMarkers(f);

        expect(await settle(f)).toEqual({ kind: "none" });
        expect(await readClient(f)).toEqual(beforeClient);
        expect(await readMarkers(f)).toEqual(beforeMarkers);
    });

    it("S13 bills twin A's six sessions and keeps twin B's count of ten with the shorter period", async () => {
        const f = await fixtures.create({ household: "TWINS", submittedSessions: 6 });
        const sibling = f.sibling;
        if (!sibling) throw new Error("S13 requires two baby-bound cases");
        expect(f.primary.record.babyId).toBe(f.babies[0]?.id);
        expect(sibling.record.babyId).toBe(f.babies[1]?.id);
        const owners = await readOwners(f);
        expect(owners).toMatchObject([
            { activeOwner: true, endedAt: null, employeeId: f.employee.id },
            { activeOwner: true, endedAt: null, employeeId: f.employee.id },
        ]);
        expect(await readCase(f, sibling.record.id)).toMatchObject({
            requiredSessionCount: 10, endDate: STORED_PERIOD.endDate, currentRevisionId: null,
        });

        const requested = await press(f);
        expect(await settle(f)).toEqual({ kind: "settled", basis: "SETTLE" });
        await expectS1(f);
        expect(await readCase(f, sibling.record.id)).toMatchObject({
            requiredSessionCount: 10, endDate: dbDate(EDITED_END), currentRevisionId: null,
        });
        await expectOwnersClosed(f, owners);
        await expectTokenClosed(f);
        await expectTokenClosed(f, sibling.ctx.tokenId);
        expect(await readMarkers(f)).toMatchObject([{ id: requested.id, action: REQUESTED }, {
            action: SETTLED, correlationId: requested.id,
            afterPayload: { cases: expect.arrayContaining([
                expect.objectContaining({ caseId: f.primary.record.id, result: "TRIMMED", before: 10, after: 6 }),
                { caseId: sibling.record.id, result: "NOT_COUNTED", before: 10 },
            ]) },
        }]);
    });

    it("W6b applies the form's 10→7 trim at 17:00 and keeps those values at settle", async () => {
        const f = await fixtures.create({ submittedSessions: 1 });
        const requested = await press(f);
        await editEndThroughForm(f, WINDOW_TIME.staffEdit, "TRIM");
        await expectStaffEditPreserved(f, requested.id);
    });

    it("W6d (form) slides a recordless case to 11-26 without changing pricing and skips it at settle", async () => {
        const f = await fixtures.create();
        const requested = await press(f);
        await editEndThroughForm(f, WINDOW_TIME.staffEdit, "SLIDE");
        await expectStaffEditPreserved(f, requested.id);
    });

    it("S7b (form) settles NO_RECORD with the existing period, then slides it without changing pricing", async () => {
        const f = await fixtures.create();
        const requested = await press(f);
        expect(await settle(f)).toEqual({ kind: "settled", basis: "NO_RECORD" });
        expect(await readClient(f)).toMatchObject({ ...UNCUT_CLIENT, serviceStatus: "terminated" });
        expect(await readCase(f)).toMatchObject({ ...STORED_PERIOD, requiredSessionCount: 10 });
        expect(await readMarkers(f)).toMatchObject([{ id: requested.id, action: REQUESTED }, {
            action: SETTLED, correlationId: requested.id, afterPayload: { basis: "NO_RECORD" },
        }]);
        await expectTokenClosed(f);

        await editEndThroughForm(f, "2026-12-11T01:00:00.000Z", "SLIDE");
    });

    it("W8 part 1 settles the second press with a null binding after the first press was reverted", async () => {
        const f = await fixtures.create({ submittedSessions: 6 });
        const first = await press(f);
        expect(first.afterPayload).toMatchObject({ stampedScheduleIds: [f.schedule.id] });
        await revertThroughForm(f, first.id);
        expect(await db.raw.employee_schedule.findUniqueOrThrow({ where: { id: f.schedule.id, ...f.scope } }))
            .toMatchObject({ terminatedAt: new Date(WINDOW_TIME.press), replaced: false });

        const second = await press(f, WINDOW_TIME.nextPress);
        expect(second.afterPayload).toEqual({
            terminatedAt: WINDOW_TIME.nextPress, closesAt: WINDOW_TIME.nextMidnight, window: null, stampedScheduleIds: [],
        });
        expect(await settle(f, WINDOW_TIME.nextSettle)).toEqual({ kind: "settled", basis: "SETTLE" });
        await expectS1(f);
        expect(await readMarkers(f)).toMatchObject([
            { id: first.id, action: REQUESTED }, { action: SKIPPED, correlationId: first.id, reason: "reverted" },
            { id: second.id, action: REQUESTED }, { action: SETTLED, correlationId: second.id },
        ]);
    });

    it("W8 part 2 closes the superseded marker's stamped schedule and settles the newest open press", async () => {
        const f = await fixtures.create({ submittedSessions: 6 });
        const first = await press(f);
        await reopenWithoutResolving(f);
        const second = await press(f, WINDOW_TIME.nextPress);
        expect(second.afterPayload).toMatchObject({ window: null, stampedScheduleIds: [] });
        expect(await readMarkers(f)).toMatchObject([{ id: first.id, action: REQUESTED }, { id: second.id, action: REQUESTED }]);
        expect(await settle(f, WINDOW_TIME.nextSettle)).toEqual({ kind: "settled", basis: "SETTLE" });
        await expectS1(f);
        await expectTokenClosed(f);
        // Both resolutions may share a timestamp, so match by correlation ID.
        const markers = await readMarkers(f);
        expect(markers).toHaveLength(4);
        expect(markers).toEqual(expect.arrayContaining([
            expect.objectContaining({ action: SKIPPED, correlationId: first.id, reason: "superseded" }),
            expect.objectContaining({ action: SETTLED, correlationId: second.id }),
        ]));
    });

    async function findDue(f: TerminationWindowFixture, now: Date) {
        return (await fixtures.store.findDueTerminationClients(now, 1000)).filter(({ branchId }) => branchId === f.branchId);
    }

    it("Store selection (a) still selects a due marker with one settle_failed row", async () => {
        const f = await fixtures.create();
        const requested = await press(f);
        const now = setWindowClock(WINDOW_TIME.settle);
        expect(await fixtures.store.appendSettleFailedOnce(f.scope, requested.id, "test_failure", now)).toBe(true);
        expect(await findDue(f, now)).toEqual([{
            ...f.scope, requestedId: requested.id, closesAt: new Date(WINDOW_TIME.midnight),
        }]);
    });

    it("Store selection (b) selects the older due marker, then settleClient waits for the newer press", async () => {
        const f = await fixtures.create();
        const first = await press(f);
        await reopenWithoutResolving(f);
        const second = await press(f, WINDOW_TIME.nextPress);
        const now = setWindowClock(WINDOW_TIME.nextWaiting);
        expect(await findDue(f, now)).toEqual([{
            ...f.scope, requestedId: first.id, closesAt: new Date(WINDOW_TIME.midnight),
        }]);
        const before = await readClient(f);
        expect(await settle(f, WINDOW_TIME.nextWaiting)).toEqual({ kind: "waiting" });
        expect(await readClient(f)).toEqual(before);
        expect(await readMarkers(f)).toMatchObject([
            { id: first.id, action: REQUESTED }, { id: second.id, action: REQUESTED },
        ]);
    });

    it("Store selection (c) appends settle_failed only once for a requested marker", async () => {
        const f = await fixtures.create();
        const requested = await press(f);
        const now = setWindowClock(WINDOW_TIME.settle);
        expect(await fixtures.store.appendSettleFailedOnce(f.scope, requested.id, "first_failure", now)).toBe(true);
        expect(await fixtures.store.appendSettleFailedOnce(f.scope, requested.id, "second_failure", now)).toBe(false);
        expect(await readMarkers(f)).toMatchObject([{ id: requested.id, action: REQUESTED }, {
            action: SETTLE_FAILED, correlationId: requested.id, reason: "first_failure",
        }]);
    });

    it("Hard-deleted client cascades its schedule and token and retains both audit markers", async () => {
        const f = await fixtures.create();
        const requested = await press(f);
        setWindowClock(WINDOW_TIME.staffEdit);
        await db.raw.client.delete({ where: { id: f.clientId, branchId: f.branchId } });
        expect(await db.raw.employee_schedule.count({ where: f.scope })).toBe(0);
        expect(await db.raw.service_record_token.count({ where: { branchId: f.branchId, scheduleId: f.schedule.id } })).toBe(0);

        expect(await settle(f)).toEqual({ kind: "skipped", reason: "client_deleted" });
        expect(await readMarkers(f)).toMatchObject([
            { id: requested.id, action: REQUESTED },
            { action: SKIPPED, correlationId: requested.id, reason: "client_deleted" },
        ]);
    });

    it.each(["form update", "requestReplacement"] as const)(
        "Revert + provider change (%s) ends the old owner and gives E2 the primary and active baby ownership",
        async path => {
            const f = await fixtures.create({ household: "SINGLETON" });
            const replacement = await f.createReplacementEmployee();
            const owners = await readOwners(f);
            expect(owners).toMatchObject([{ activeOwner: true, endedAt: null, employeeId: f.employee.id }]);
            const requested = await press(f);
            expect(await readOwners(f)).toEqual(owners);
            setWindowClock(WINDOW_TIME.staffEdit);
            if (path === "form update") {
                await fixtures.clients.update(f.branchId, f.clientId, {
                    serviceStatus: "active", primaryEmployeeId: replacement.id, actorUserId: f.actorUserId,
                });
            } else {
                await fixtures.clients.requestReplacement(f.branchId, f.clientId, replacement.id);
            }

            expect(await readClient(f)).toMatchObject({
                serviceStatus: path === "form update" ? "active" : "replacement_requested",
            });
            expect(await readMarkers(f)).toMatchObject([
                { id: requested.id, action: REQUESTED },
                { action: SKIPPED, correlationId: requested.id, reason: "reverted" },
            ]);
            await expectOwnersClosed(f, owners);
            await expectTokenClosed(f);
            const schedules = await db.raw.employee_schedule.findMany({
                where: f.scope, orderBy: { id: "asc" },
                select: { id: true, primaryEmployeeId: true, secondaryEmployeeId: true, replaced: true, terminatedAt: true },
            });
            expect(schedules).toEqual([
                {
                    id: f.schedule.id, primaryEmployeeId: f.employee.id, secondaryEmployeeId: null,
                    replaced: path === "requestReplacement", terminatedAt: new Date(WINDOW_TIME.press),
                },
                {
                    id: expect.any(Number), primaryEmployeeId: replacement.id, secondaryEmployeeId: null,
                    replaced: false, terminatedAt: null,
                },
            ]);
            expect(await db.raw.service_record_baby_assignment.findMany({
                where: { ...f.scope, activeOwner: true },
                select: {
                    babyId: true, employeeId: true, scheduleId: true, version: true, endedAt: true,
                    teamSlot: { select: { slot: true, employeeId: true, active: true } },
                },
            })).toEqual([{
                babyId: owners[0]?.babyId, employeeId: replacement.id, scheduleId: schedules[1]?.id, version: 1, endedAt: null,
                teamSlot: { slot: 0, employeeId: replacement.id, active: true },
            }]);
        },
    );
});
