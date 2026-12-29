import { randomUUID } from "node:crypto";
import { Logger } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import { lockServiceRecordWriteSet } from "application/policies/service-record-write-lock.policy";
import { AdminServiceRecordEditService } from "application/services/admin-service-record-edit.service";
import { persistClientAllocation } from "application/services/client-allocation.service";
import { applyClientServiceRecordCompletion } from "application/services/service-record-client-completion.service";
import { ServiceRecordEntryService } from "application/services/service-record-entry.service";
import { ServiceRecordFinalizationService } from "application/services/service-record-finalization.service";
import { ServiceRecordLifecycleService } from "application/services/service-record-lifecycle.service";
import type { ServiceRecordBundleSelection } from "application/services/service-record-link-bundle.service";
import { refreshTokenExpiry } from "application/services/service-record-schedule-realignment.service";
import { ServiceRecordSecurityEventService } from "application/services/service-record-security-event.service";
import {
    createServiceRecordLinkBundleService, ServiceRecordTokenService, type ServiceRecordTokenContext,
} from "application/services/service-record-token.service";
import { getCompletedClientServiceRecordDueAt, getServiceRecordTokenExpiresAt } from "domain/constants/service-record-link-message";
import { createExtendedPrismaService } from "infrastructure/database/database.module";
import { ServiceRecordEditRepository } from "infrastructure/database/repositories/service-record-edit.repository";
import { tenantContextStore } from "infrastructure/tenant/tenant-context.store";

import { createHolidayCalendarStub } from "../../utils/holiday-calendar.stub";
import { createBranch, createClient, createEmployee, createEmployeeSchedule, createUser } from "../helpers/factories";
import { assertThrowawayTarget, closeIntegrityPrisma, createIntegrityPrisma, describeReal, type IntegrityPrisma } from "../helpers/real-db";
import { RowTracker } from "../helpers/tracker";

const phone = "010-0000-2011";
const failure = { ok: false, reason: "verification_failed" };
const cutoffKey = "service_record_in_house_cutoff_at";

describeReal("service-record bundle access (PostgreSQL)", () => {
    let db: IntegrityPrisma;
    let tracker: RowTracker;
    let now: Date;
    let startDate: Date;
    let endDate: Date;
    let bundles: ReturnType<typeof createServiceRecordLinkBundleService>;
    let tokens: ServiceRecordTokenService;
    let lifecycle: ServiceRecordLifecycleService;
    let entry: ServiceRecordEntryService;
    const calendar = createHolidayCalendarStub();

    function scenarioDate(dayOffset: number, hour = 0): Date {
        const date = new Date(startDate);
        date.setUTCDate(date.getUTCDate() + dayOffset);
        date.setUTCHours(hour);
        return date;
    }

    beforeAll(async () => {
        assertThrowawayTarget();
        db = await createIntegrityPrisma();
        await db.service.$disconnect();
        db.service = createExtendedPrismaService();
        await db.service.$connect();
        // PostgreSQL sets assignment effective_from. Keep the simulated Thursday
        // after the database clock while preserving the weekday and KST cutoff cases.
        const [{ databaseNow }] = await db.raw.$queryRaw<[{ databaseNow: Date }]>`
            SELECT clock_timestamp() AS "databaseNow"
        `;
        startDate = new Date(databaseNow);
        startDate.setUTCHours(0, 0, 0, 0);
        const daysUntilMonday = (8 - startDate.getUTCDay()) % 7 || 7;
        startDate = scenarioDate(daysUntilMonday);
        now = scenarioDate(3, 4);
        endDate = scenarioDate(4);
    });
    beforeEach(() => {
        tracker = new RowTracker();
        jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "setTimeout", "clearTimeout", "hrtime", "performance"] });
        jest.setSystemTime(now);
        const events = new ServiceRecordSecurityEventService();
        bundles = createServiceRecordLinkBundleService(db.service, events);
        tokens = new ServiceRecordTokenService(db.service, events, bundles);
        lifecycle = new ServiceRecordLifecycleService(db.service, calendar);
        entry = new ServiceRecordEntryService(db.service, tokens, lifecycle, calendar);
    });
    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
    });
    afterAll(async () => { if (db) await closeIntegrityPrisma(db); });

    async function fixture(count = 2) {
        // Each fixture gets a unique branch. The runner disposes of the throwaway
        // database with its append-only assignment and revision history intact.
        const { id: branchId } = await createBranch(db.raw, tracker);
        const primary = await createEmployee(db.raw, tracker, {
            branchId, name: "QA-Primary sentinel", phone, phoneNormalized: phone.replace(/\D/g, ""),
        });
        const assistant = await createEmployee(db.raw, tracker, { branchId });
        const client = await createClient(db.raw, tracker, {
            branchId, name: "QA-Client sentinel", bookingConfirmedAt: startDate, serviceStatus: "active",
            startDate, endDate, duration: 5, voucherClient: true,
        });
        const scope = { branchId, clientId: client.id };
        const schedule = await createEmployeeSchedule(db.raw, tracker, { clientId: client.id, primaryEmployeeId: primary.id }, {
            branchId, secondaryEmployeeId: assistant.id, startDate, endDate,
        });
        const providers = [{ slot: 0 as const, employeeId: primary.id }, { slot: 1 as const, employeeId: assistant.id }];
        const allocate = (assignments: Parameters<typeof persistClientAllocation>[2]["assignments"], previous: number | null) =>
            db.service.$transaction(async tx => {
                await lockServiceRecordWriteSet(tx, { ...scope, scheduleIds: [schedule.id] });
                await persistClientAllocation(tx, scope, {
                    fetalType: count === 3 ? "TRIPLETS" : "TWINS", providers, retired: [], unchanged: false, assignments,
                }, schedule.id, previous);
            });
        await allocate(Array.from({ length: count }, (_, index) => ({ babyId: null, ordinal: index + 1, providerSlot: 0 })), null);
        const babies = await db.raw.client_baby.findMany({ where: scope, orderBy: { ordinal: "asc" } });
        const cases = [];
        for (const baby of babies) {
            const record = await db.raw.service_record_case.create({
                data: {
                    ...scope, babyId: baby.id, startDate, endDate, requiredSessionCount: 5, status: "IN_PROGRESS",
                    momName: client.name, momBirth: "900101", babyName: `QA-Baby sentinel ${baby.ordinal}`,
                    babyBirth: scenarioDate(-6).toISOString().slice(2, 10).replace(/-/g, ""),
                    babyWeight: "3.2", deliveryType: "자연분만", createdAt: now,
                },
            });
            await db.raw.service_record_assignment.create({
                data: { branchId, scheduleId: schedule.id, serviceRecordCaseId: record.id, employeeId: primary.id,
                    employeeNameSnapshot: primary.name, startDate, endDate },
            });
            cases.push(record);
        }
        const [first, second] = cases;
        const input: ServiceRecordBundleSelection = {
            ...scope, scheduleId: schedule.id, scheduleIncarnationId: schedule.incarnationId, employeeId: primary.id,
            expectedPhone: phone, mode: "manual", members: cases.map(({ id }) => ({ caseId: id, assignmentVersion: 1 })),
        };
        const assignFirst = (slot: 0 | 1) => allocate(babies.map(({ id, ordinal }) => ({
            babyId: id, ordinal, providerSlot: ordinal === 1 ? slot : 0,
        })), schedule.id);
        const inWrite = <T>(work: (tx: Prisma.TransactionClient) => Promise<T>) => db.service.$transaction(async tx => {
            await lockServiceRecordWriteSet(tx, { ...scope, scheduleIds: [schedule.id] });
            return work(tx);
        });
        const submitFirstDay = (caseId: string, serviceDate = startDate) => db.raw.service_record_day.create({
            data: {
                branchId, scheduleId: schedule.id, serviceRecordCaseId: caseId, employeeId: primary.id,
                employeeNameSnapshot: primary.name, caseSessionIndex: 1, sessionIndex: 1, serviceDate,
                locked: true, momApproval: "approved", submittedAt: serviceDate, updatedAt: serviceDate,
            },
        });
        return { scope, schedule, client, first: first!, second: second!, cases, primary, assistant, input, assignFirst, inWrite, submitFirstDay };
    }

    type Fixture = Awaited<ReturnType<typeof fixture>>;

    async function verify(linkToken: string) {
        const result = await tokens.verifyPhoneAndMintAccess(linkToken, phone);
        if (!result.ok) throw new Error("Synthetic caregiver verification failed");
        return result.accessToken;
    }

    async function open(f: Fixture) {
        const { bundleId, linkToken } = await bundles.resend(f.input);
        const access = await verify(linkToken);
        return { bundleId, linkToken, access };
    }

    const storedMember = (bundleId: string, caseId: string) =>
        db.raw.service_record_link_bundle_member.findUniqueOrThrow({ where: { bundleId_caseId: { bundleId, caseId } } });

    async function writeAuthority(f: Fixture, ctx: ServiceRecordTokenContext, caseId: string) {
        return f.inWrite(tx => tokens.currentEmployeeForWrite(tx, ctx, caseId));
    }

    async function assertLive(f: Fixture, linkToken: string, access: string, record = f.second) {
        const contexts = await tokens.resolveAccessContexts(access, linkToken);
        expect(contexts.map(ctx => ctx.serviceRecordCaseId)).toContain(record.id);
        const ctx = await tokens.resolveAccess(access, linkToken, record.id);
        expect(ctx).toMatchObject({ serviceRecordCaseId: record.id, employeeId: f.primary.id });
        expect(await entry.getContext(ctx!)).toMatchObject({ babyId: record.babyId, employee: { id: f.primary.id } });
        await expect(writeAuthority(f, ctx!, record.id)).resolves.toEqual({ name: f.primary.name });
        return ctx!;
    }

    it("prepares and activates an exact immutable selection, reuses the receipt, and binds authorization to link and explicit case", async () => {
        const f = await fixture(3);
        const other = await fixture(); // Same phone, independently identified employee and tenant.
        const warnings = jest.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
        const input = { ...f.input, members: f.input.members.slice(0, 2) };
        const prepared = await bundles.prepare(input);
        await expect(bundles.prepare({ ...input, members: [...input.members].reverse() })).resolves.toEqual(prepared);
        await expect(tokens.resolveLink(prepared.linkToken)).resolves.toBeNull();
        await expect(tokens.linkTokenExists(prepared.linkToken)).resolves.toBe(true);
        await expect(tokens.linkTokenExists(prepared.linkToken + "x")).resolves.toBe(false);
        await expect(tokens.verifyPhoneAndMintAccess(prepared.linkToken, phone)).resolves.toEqual(failure);
        await expect(bundles.activatePrepared({ ...f.input, linkToken: prepared.linkToken })).resolves.toBe(false);
        await expect(bundles.prepare({ ...input, employeeId: f.assistant.id })).rejects.toMatchObject({ status: 409 });
        await expect(bundles.prepare({ ...input, clientId: other.client.id })).rejects.toMatchObject({ status: 409 });
        await expect(bundles.prepare({ ...input, members: other.input.members })).rejects.toMatchObject({ status: 409 });
        await expect(bundles.prepare({ ...input, scheduleIncarnationId: randomUUID() })).rejects.toMatchObject({ status: 409 });

        await expect(f.inWrite(tx => bundles.activatePrepared({ ...input, linkToken: prepared.linkToken }, tx))).resolves.toBe(true);
        await expect(tokens.resolveLink(prepared.linkToken)).resolves.toEqual({ kind: "bundle" });
        await expect(tokens.verifyPhoneAndMintAccess(prepared.linkToken, "010-0000-9000")).resolves.toEqual(failure);
        const access = await verify(prepared.linkToken);
        const foreign = await open(other);
        expect(other.primary.id).not.toBe(f.primary.id);
        await expect(tokens.resolveAccess(access)).resolves.toBeNull();
        await expect(tokens.resolveAccess(access, prepared.linkToken)).resolves.toBeNull();
        await expect(tokens.resolveAccess(access, prepared.linkToken, f.cases[2]!.id)).resolves.toBeNull();
        await expect(tokens.resolveAccess(access, prepared.linkToken, other.first.id)).resolves.toBeNull();
        await expect(tokens.resolveAccess(access, foreign.linkToken, other.first.id)).resolves.toBeNull();
        await expect(tokens.resolveAccessContexts(foreign.access, prepared.linkToken)).resolves.toEqual([]);
        await expect(bundles.resend(input)).resolves.toEqual(prepared);
        await assertLive(f, prepared.linkToken, access);

        const diagnostics = JSON.stringify(warnings.mock.calls);
        for (const value of [phone, phone.replace(/\D/g, ""), f.primary.name, f.first.babyName!, f.client.name,
            prepared.linkToken, foreign.linkToken, access, foreign.access]) expect(diagnostics).not.toContain(value);
    });

    it("rejects stale write sessions after rotation and preserves only the live sibling after assignment ABA", async () => {
        const f = await fixture();
        const { bundleId, linkToken, access } = await open(f);
        const stale = (await tokens.resolveAccess(access, linkToken, f.first.id))!;
        const rotated = await verify(linkToken);
        await expect(writeAuthority(f, stale, f.first.id)).resolves.toBeNull();
        await expect(tokens.resolveAccess(access, linkToken, f.first.id)).resolves.toBeNull();
        const first = (await tokens.resolveAccess(rotated, linkToken, f.first.id))!;
        await expect(writeAuthority(f, first, f.second.id)).resolves.toBeNull();

        // A historical employee row can lack a normalized key. Matching display phones
        // must never carry the old caregiver's bundle across an employee ID change.
        await db.raw.employee.update({ where: { id: f.assistant.id }, data: { phone, phoneNormalized: null } });
        await f.assignFirst(1);
        await expect(tokens.resolveAccess(rotated, linkToken, f.first.id)).resolves.toBeNull();
        await expect(writeAuthority(f, first, f.first.id)).resolves.toBeNull();
        await expect(entry.saveHeader(first, { babyName: "QA-Forbidden change" })).rejects.toMatchObject({ status: 401 });
        expect((await storedMember(bundleId, f.first.id)).revokedAt).not.toBeNull();
        await f.assignFirst(0);
        await expect(bundles.resend(f.input)).rejects.toMatchObject({ status: 409 });
        await expect(tokens.resolveAccess(rotated, linkToken, f.first.id)).resolves.toBeNull();
        await expect(tokens.resolveAccessContexts(rotated, linkToken)).resolves.toMatchObject([{ serviceRecordCaseId: f.second.id }]);
        const sibling = await assertLive(f, linkToken, rotated);
        await expect(entry.saveHeader(sibling, { babyName: "QA-Sibling change" })).resolves.toMatchObject({ babyName: "QA-Sibling change" });
    });

    it("fails closed when the schedule incarnation or employee phone changes", async () => {
        const f = await fixture();
        const { linkToken, access } = await open(f);
        const context = await assertLive(f, linkToken, access);
        await db.raw.employee.update({ where: { id: f.primary.id }, data: { phone: "010-0000-2012" } });
        await expect(tokens.resolveAccessContexts(access, linkToken)).resolves.toEqual([]);
        await expect(writeAuthority(f, context, f.second.id)).resolves.toBeNull();
        await db.raw.employee.update({ where: { id: f.primary.id }, data: { phone } });
        // Schedules have an immutable incarnation. Simulate a stored receipt for a stale incarnation.
        await db.raw.service_record_link_bundle.update({ where: { linkToken }, data: { scheduleIncarnationId: randomUUID() } });
        await expect(tokens.resolveLink(linkToken)).resolves.toBeNull();
        await expect(tokens.resolveAccessContexts(access, linkToken)).resolves.toEqual([]);
        await expect(writeAuthority(f, context, f.second.id)).resolves.toBeNull();
        await expect(tokens.verifyPhoneAndMintAccess(linkToken, phone)).resolves.toEqual(failure);
    });

    it("keeps the challenge locked on ordinary resend, and resets a subset with one idempotent receipt", async () => {
        const f = await fixture(3);
        const { bundleId, linkToken, access } = await open(f);
        const stale = await assertLive(f, linkToken, access, f.first);
        for (let attempt = 0; attempt < 5; attempt++) {
            await expect(tokens.verifyPhoneAndMintAccess(linkToken, "010-0000-9000")).resolves.toEqual(failure);
        }
        await expect(tokens.resolveLink(linkToken)).resolves.toBeNull();
        await expect(tokens.linkTokenExists(linkToken)).resolves.toBe(true);
        await expect(tokens.verifyPhoneAndMintAccess(linkToken, phone)).resolves.toEqual(failure);
        await expect(tokens.resolveAccessContexts(access, linkToken)).resolves.toEqual([]);
        await expect(writeAuthority(f, stale, f.first.id)).resolves.toBeNull();
        const subset = { ...f.input, members: f.input.members.slice(0, 2) };
        await expect(bundles.resend(f.input)).rejects.toMatchObject({ status: 409 });
        await expect(bundles.prepare(subset)).rejects.toMatchObject({ status: 409 });
        await expect(tokens.issueLink({
            branchId: f.scope.branchId, scheduleId: f.schedule.id, employeeId: f.primary.id,
            serviceRecordCaseId: f.first.id, expectedPhone: phone, expiresAt: getServiceRecordTokenExpiresAt(endDate),
        })).rejects.toMatchObject({ status: 409 });
        const request = { ...subset, resetRequestId: randomUUID() };
        const [reset, replay] = await Promise.all([bundles.reset(request), bundles.reset(request)]);
        expect(reset).toEqual(replay);
        expect(reset.linkToken).not.toEqual(linkToken);
        await expect(bundles.reset({ ...f.input, resetRequestId: request.resetRequestId })).rejects.toMatchObject({ status: 409 });
        const newAccess = await verify(reset.linkToken);
        await expect(tokens.resolveAccessContexts(newAccess, reset.linkToken)).resolves.toHaveLength(2);
        expect((await storedMember(bundleId, f.first.id)).revokedAt).not.toBeNull();
        expect((await storedMember(bundleId, f.cases[2]!.id)).revokedAt).toBeNull();
        await expect(tokens.resolveAccessContexts(newAccess, linkToken)).resolves.toEqual([]);
    });

    it("rolls back prepared credentials and shares the verification budget across overlapping scopes", async () => {
        const f = await fixture(3);
        const abort = new Error("Rollback the synthetic compose transaction");
        await expect(f.inWrite(async tx => {
            await bundles.prepare(f.input, tx);
            throw abort;
        })).rejects.toBe(abort);
        await expect(db.raw.service_record_link_bundle.count({ where: f.scope })).resolves.toBe(0);
        const { linkToken } = await open(f);
        const overlapping = { ...f.input, members: f.input.members.slice(1) };
        const alternate = await bundles.resend(overlapping);
        for (let attempt = 0; attempt < 4; attempt++) {
            await expect(tokens.verifyPhoneAndMintAccess(linkToken, "010-0000-9000")).resolves.toEqual(failure);
        }
        await expect(tokens.verifyPhoneAndMintAccess(alternate.linkToken, "010-0000-9000")).resolves.toEqual(failure);
        await expect(tokens.verifyPhoneAndMintAccess(linkToken, phone)).resolves.toEqual(failure);
        await expect(bundles.resend(overlapping)).rejects.toMatchObject({ status: 409 });
    });

    it("retires one explicitly selected member without rotating the live sibling's session", async () => {
        const f = await fixture();
        const { bundleId, linkToken, access } = await open(f);
        const first = (await tokens.resolveAccess(access, linkToken, f.first.id))!;
        const subset = { ...f.input, members: f.input.members.slice(0, 1) };
        await expect(bundles.revokeSubset(subset)).resolves.toBe(1);
        await expect(bundles.revokeSubset(subset)).resolves.toBe(0);
        await expect(tokens.resolveAccess(access, linkToken, f.first.id)).resolves.toBeNull();
        await expect(writeAuthority(f, first, f.first.id)).resolves.toBeNull();
        expect((await storedMember(bundleId, f.first.id)).revokedAt).not.toBeNull();
        await assertLive(f, linkToken, access);
    });

    it("retires a finalized case using the real in-house finalizer and leaves its sibling usable", async () => {
        const f = await fixture();
        const { bundleId, linkToken, access } = await open(f);
        const first = (await tokens.resolveAccess(access, linkToken, f.first.id))!;
        const cutoff = await db.raw.system_setting.findUnique({ where: { key: cutoffKey } });
        const value = scenarioDate(-6).toISOString();
        await db.raw.system_setting.upsert({
            where: { key: cutoffKey }, create: { key: cutoffKey, value }, update: { value },
        });
        try {
            await db.raw.service_record_case.update({
                where: { id: f.first.id }, data: {
                    requiredSessionCount: 1, endDate: scenarioDate(2),
                    completedAt: scenarioDate(2), status: "READY_TO_FINALIZE",
                },
            });
            await f.submitFirstDay(f.first.id);
            const externalSnapshot = { execute: jest.fn().mockRejectedValue(new Error("External snapshot blocked in fixture")) };
            const finalizer = new ServiceRecordFinalizationService(db.service, lifecycle,
                externalSnapshot as unknown as ConstructorParameters<typeof ServiceRecordFinalizationService>[2], calendar);
            await finalizer.processDueCases(now);
            expect(externalSnapshot.execute).not.toHaveBeenCalled();
            expect(await db.raw.service_record_case.findUniqueOrThrow({ where: { id: f.first.id } }))
                .toMatchObject({ finalizedAt: now, status: "COMPLETED" });
            expect((await storedMember(bundleId, f.first.id)).revokedAt).not.toBeNull();
            await expect(tokens.resolveAccess(access, linkToken, f.first.id)).resolves.toBeNull();
            await expect(writeAuthority(f, first, f.first.id)).resolves.toBeNull();
            await assertLive(f, linkToken, access);
        } finally {
            if (cutoff) await db.raw.system_setting.update({ where: { key: cutoffKey }, data: { value: cutoff.value } });
            else await db.raw.system_setting.delete({ where: { key: cutoffKey } });
        }
    });

    it("caps both expiries on client completion, with the sibling usable until the KST cutoff", async () => {
        const f = await fixture();
        const { bundleId, linkToken, access } = await open(f);
        const completedAt = scenarioDate(3, 3);
        for (const record of f.cases) {
            await db.raw.service_record_case.update({
                where: { id: record.id }, data: { completedAt, requiredSessionCount: 1, status: "READY_TO_FINALIZE" },
            });
            await f.submitFirstDay(record.id, scenarioDate(3));
        }

        await expect(f.inWrite(tx => applyClientServiceRecordCompletion(tx, f.scope, now))).resolves.toBe(true);
        const cap = getCompletedClientServiceRecordDueAt(completedAt);
        for (const record of f.cases) expect((await storedMember(bundleId, record.id)).expiresAt).toEqual(cap);
        const sibling = await assertLive(f, linkToken, access);
        jest.setSystemTime(cap);
        await expect(tokens.resolveAccessContexts(access, linkToken)).resolves.toEqual([]);
        await expect(tokens.resolveAccess(access, linkToken, f.second.id)).resolves.toBeNull();
        await expect(writeAuthority(f, sibling, f.second.id)).resolves.toBeNull();
    });

    it("raises an eligible member expiry on realignment without reviving a retired member", async () => {
        const f = await fixture(3);
        const { bundleId, linkToken, access } = await open(f);
        const first = (await tokens.resolveAccess(access, linkToken, f.first.id))!;
        await bundles.revokeSubset({ ...f.input, members: f.input.members.slice(0, 1) });
        const retired = await storedMember(bundleId, f.first.id);
        const raisedEnd = scenarioDate(11);
        await f.inWrite(async tx => {
            await refreshTokenExpiry(tx, f.scope.branchId, f.first.id, raisedEnd, { raiseOnly: true });
            await refreshTokenExpiry(tx, f.scope.branchId, f.second.id, raisedEnd, { raiseOnly: true });
        });
        expect(await storedMember(bundleId, f.first.id)).toEqual(retired);
        expect((await storedMember(bundleId, f.second.id)).expiresAt).toEqual(getServiceRecordTokenExpiresAt(raisedEnd));
        expect((await storedMember(bundleId, f.cases[2]!.id)).expiresAt).toEqual(getServiceRecordTokenExpiresAt(endDate));
        jest.setSystemTime(getServiceRecordTokenExpiresAt(endDate));
        await expect(tokens.resolveAccess(access, linkToken, f.first.id)).resolves.toBeNull();
        await expect(writeAuthority(f, first, f.first.id)).resolves.toBeNull();
        await assertLive(f, linkToken, access);
    });

    it("requires fresh verification if an extension reopens an exhausted bundle", async () => {
        const f = await fixture();
        const { linkToken, access } = await open(f);
        const prior = await assertLive(f, linkToken, access);
        // Completed cases are no longer eligible for the open-record lifetime.
        await db.raw.service_record_case.updateMany({
            where: { ...f.scope, id: { in: f.cases.map(record => record.id) } },
            data: { status: "READY_TO_FINALIZE", completedAt: now },
        });
        await assertLive(f, linkToken, access);
        jest.setSystemTime(getServiceRecordTokenExpiresAt(endDate));
        await expect(tokens.resolveAccessContexts(access, linkToken)).resolves.toEqual([]);
        await f.inWrite(tx => refreshTokenExpiry(tx, f.scope.branchId, f.second.id, scenarioDate(18), { raiseOnly: true }));
        await expect(tokens.resolveAccessContexts(access, linkToken)).resolves.toEqual([]);
        await expect(writeAuthority(f, prior, f.second.id)).resolves.toBeNull();
        const renewed = await verify(linkToken);
        await assertLive(f, linkToken, renewed);
        await expect(tokens.resolveAccess(renewed, linkToken, f.first.id)).resolves.toBeNull();
    });

    it("mirrors the confirmed edit's end date into bundle members and keeps an authorized sibling usable", async () => {
        const f = await fixture();
        const { bundleId, linkToken, access } = await open(f);
        const { branchId, clientId } = f.scope;
        const actor = await createUser(db.raw, tracker, { role: "admin" }, { membership: { branchId, role: "admin" } });
        await f.submitFirstDay(f.first.id);
        await f.submitFirstDay(f.second.id);
        await db.raw.service_record_day.create({
            data: {
                branchId, scheduleId: f.schedule.id, serviceRecordCaseId: f.first.id, employeeId: f.primary.id,
                employeeNameSnapshot: f.primary.name, caseSessionIndex: 5, sessionIndex: 5,
                serviceDate: endDate, locked: true, submittedAt: endDate,
            },
        });
        const editor = new AdminServiceRecordEditService(new ServiceRecordEditRepository(db.service), calendar);
        const movedEnd = scenarioDate(7);

        const confirmed = await tenantContextStore.run({ origin: "http", branchId }, async () => {
            const started = await editor.startDraft(branchId, clientId, actor.id, {}, f.first.id);
            const draft = started.draft!;
            const saved = await editor.updateDraft(branchId, draft.id, actor.id, {
                expectedDraftVersion: draft.draftVersion, changes: {},
                dateMove: { sessionIndex: 5, toDate: movedEnd.toISOString().slice(0, 10), shiftFollowing: false },
            });
            const version = { expectedDraftVersion: saved.draft!.draftVersion };
            const options = { householdDisplay: true };
            const preview = await editor.previewDraft(branchId, draft.id, actor.id, version, options);
            expect(preview.blockingReasons).toEqual([]);
            return editor.confirmDraft(branchId, draft.id, actor.id, {
                ...version, previewId: preview.previewId, idempotencyKey: randomUUID(),
            }, options);
        });
        expect(confirmed).toMatchObject({ status: "confirmed", caseId: f.first.id });
        for (const record of f.cases) {
            expect((await storedMember(bundleId, record.id)).expiresAt).toEqual(getServiceRecordTokenExpiresAt(movedEnd));
        }
        jest.setSystemTime(getServiceRecordTokenExpiresAt(endDate));
        await assertLive(f, linkToken, access);
    });
});
