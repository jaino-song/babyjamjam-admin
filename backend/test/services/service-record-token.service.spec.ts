import type { ServiceRecordLinkBundleService } from "application/services/service-record-link-bundle.service";
import { getServiceRecordTokenExpiresAt } from "domain/constants/service-record-link-message";
import {
    CLIENT_TERMINATION_REQUESTED_ACTION,
    CLIENT_TERMINATION_SETTLED_ACTION,
    CLIENT_TERMINATION_SKIPPED_ACTION,
} from "infrastructure/database/utils/client-termination-latch";
import { checkWriteArgs } from "infrastructure/database/tenant-isolation.extension";
import { tenantContextStore } from "infrastructure/tenant/tenant-context.store";
import {
    SERVICE_RECORD_PHONE_CHALLENGE_WINDOW_MS,
    ServiceRecordTokenService,
    isServiceRecordAccessTokenUsable,
    isServiceRecordTokenPastLife,
    keepsServiceRecordTokenAlive,
    loadServiceRecordTokenLifeFacts,
    type ServiceRecordTokenLifeFacts,
} from "../../application/services/service-record-token.service";

const BRANCH = "11111111-1111-1111-1111-111111111111";
const OTHER_BRANCH = "22222222-2222-2222-2222-222222222222";
const CASE = "33333333-3333-3333-3333-333333333333";

/** Minimal in-memory fixture of the token's branch, schedule, case and employee. */
function makePrismaMock() {
    const rows: any[] = [];
    let seq = 0;
    const schedules = [{ id: 10, clientId: 1, branchId: BRANCH, replaced: false, primaryEmployeeId: 7,
        terminatedAt: null as Date | null,
        primaryEmployee: { id: 7, name: "QA-Caregiver", phone: "010-1111-2222", deletedAt: null },
        client: { serviceStatus: "in_progress", deletedAt: null as Date | null, fetalConfirmation: "UNCONFIRMED" } }];
    const matches = (row: any, where: any): boolean => Object.entries(where).every(([key, value]) => {
        if (key === "OR") return (value as object[]).some((clause) => matches(row, clause));
        if (key === "lockedAt" && value && typeof value === "object" && "not" in value) return row.lockedAt !== value.not;
        return value === undefined || row[key] === value;
    });
    const prisma = {
        __schedules: schedules,
        $executeRaw: jest.fn(),
        employee_schedule: {
            findUnique: jest.fn(async ({ where }: any) => schedules.find(s => s.id === where.id) ?? null),
            findFirst: jest.fn(async ({ where }: any) => [...schedules].reverse().find(s =>
                s.branchId === where.branchId
                && (where.id === undefined || s.id === where.id)
                && (where.clientId === undefined || s.clientId === where.clientId)
                && (where.replaced === undefined || s.replaced === where.replaced)
                && (where.terminatedAt === undefined || s.terminatedAt === where.terminatedAt)
                && (!where.client || (!s.client.deletedAt
                    && (where.client.serviceStatus === undefined || s.client.serviceStatus === where.client.serviceStatus)))) ?? null),
        },
        admin_audit_event: { findFirst: jest.fn().mockResolvedValue(null) },
        client: {
            findFirst: jest.fn(async ({ where }: any) => schedules.find(s =>
                s.branchId === where.branchId && s.clientId === where.id && !s.client.deletedAt)?.client ?? null),
        },
        client_baby: { findMany: jest.fn().mockResolvedValue([]) },
        __rows: rows,
        service_record_case: {
            findMany: jest.fn(async ({ where }: any) => (!where.id || where.id === CASE) ? [{ id: CASE, babyId: null }] : []),
            findFirst: jest.fn().mockResolvedValue({ finalizedAt: null }),
        },
        service_record_token: {
            create: jest.fn(async ({ data }: any) => {
                const row = {
                    id: `id${++seq}`,
                    active: true,
                    revokedAt: null,
                    verifiedAt: null,
                    failedAttempts: 0,
                    challengeWindowStartedAt: null,
                    lockedAt: null,
                    accessTokenHash: null,
                    ...data,
                };
                rows.push(row);
                return row;
            }),
            findMany: jest.fn(async ({ where }: any) => rows.filter(r => matches(r, where))),
            findUnique: jest.fn(async ({ where }: any) => rows.find((r) => matches(r, where)) ?? null),
            findFirst: jest.fn(async ({ where, orderBy }: any) => {
                const matching = [...rows].reverse().filter(r => matches(r, where));
                return (orderBy?.[0]?.active ? matching.find(r => r.active) : null) ?? matching[0] ?? null;
            }),
            update: jest.fn(async ({ where, data }: any) => {
                const row = rows.find((r) => matches(r, where));
                return Object.assign(row, data);
            }),
            updateMany: jest.fn(async ({ where, data }: any) => {
                const matching = rows.filter(r => matches(r, where));
                matching.forEach(r => Object.assign(r, data));
                return { count: matching.length };
            }),
        },
        employee: {
            findFirst: jest.fn(async ({ where }: any) => {
                const schedule = schedules.find(s => s.branchId === where.branchId && s.primaryEmployee.id === where.id);
                return schedule?.primaryEmployee.deletedAt === null ? schedule.primaryEmployee : null;
            }),
        },
    };
    return Object.assign(prisma, {
        $transaction: jest.fn(async (callback: (tx: typeof prisma) => Promise<unknown>) => callback(prisma)),
    });
}

const future = () => new Date(Date.now() + 15 * 24 * 60 * 60 * 1000);

describe("ServiceRecordTokenService", () => {
    function setup() {
        const prisma = makePrismaMock();
        const svc = new ServiceRecordTokenService(prisma as any);
        return { prisma, svc };
    }

    it("requires the bundle link plus explicit case for a single-case v2 session and keeps v1 lookup isolated", async () => {
        const prisma = makePrismaMock();
        const context = {
            tokenId: CASE, branchId: BRANCH, scheduleId: 10, employeeId: 7, serviceRecordCaseId: CASE,
            bundle: { linkTokenHash: "synthetic-test-proof", assignmentVersion: 3 },
        };
        const bundle = {
            resolveAccessContexts: jest.fn().mockResolvedValue([context]),
            currentEmployeeForWrite: jest.fn().mockResolvedValue({ name: "QA-Caregiver" }),
        };
        const svc = new ServiceRecordTokenService(prisma as any, undefined, bundle as unknown as ServiceRecordLinkBundleService);
        const link = "efl_bundle__" + Buffer.alloc(26).toString("base64url");
        const access = "efa_bundle__" + Buffer.alloc(32).toString("base64url");
        await expect(svc.resolveAccess(access)).resolves.toBeNull();
        await expect(svc.resolveAccess(access, "efl_legacy", CASE)).resolves.toBeNull();
        await expect(svc.resolveAccess(access, link)).resolves.toBeNull();
        expect(bundle.resolveAccessContexts).not.toHaveBeenCalled();

        await expect(svc.resolveAccessContexts(access, link)).resolves.toEqual([context]);
        expect(bundle.resolveAccessContexts).toHaveBeenLastCalledWith(access, link);
        await expect(svc.resolveAccess(access, link, CASE)).resolves.toEqual(context);
        expect(bundle.resolveAccessContexts).toHaveBeenLastCalledWith(access, link, CASE);
        await expect(svc.currentEmployeeForWrite(prisma as any, context, CASE)).resolves.toEqual({ name: "QA-Caregiver" });
        expect(bundle.currentEmployeeForWrite).toHaveBeenCalledWith(prisma, context, CASE);
        expect(prisma.service_record_token.findUnique).not.toHaveBeenCalled();
    });

    it.each([
        ["2026-11-14T14:59:59.999Z", true],
        ["2026-11-14T15:00:00.000Z", false],
        ["2026-11-14T15:00:00.001Z", false],
    ])("enforces the midnight expiry boundary at %s on all token entry points", async (now, valid) => {
        jest.useFakeTimers().setSystemTime(new Date("2026-11-14T00:00:00.000Z"));
        try {
            const { svc } = setup();
            const params = { branchId: BRANCH, scheduleId: 10, employeeId: 7,
                expectedPhone: "01011112222", expiresAt: new Date("2026-11-14T15:00:00.000Z") };
            const { linkToken } = await svc.issueLink(params);
            const auth = await svc.verifyPhoneAndMintAccess(linkToken, params.expectedPhone);
            if (!auth.ok) throw new Error("fixture verification failed");
            jest.setSystemTime(new Date(now));

            expect(Boolean(await svc.resolveLink(linkToken))).toBe(valid);
            expect(Boolean(await svc.resolveAccess(auth.accessToken))).toBe(valid);
            expect((await svc.verifyPhoneAndMintAccess(linkToken, params.expectedPhone)).ok).toBe(valid);
            expect(await svc.activatePreparedLink({ ...params, linkToken })).toBe(valid);
        } finally {
            jest.useRealTimers();
        }
    });

    describe("termination window", () => {
        const terminatedAt = "2026-12-10T06:00:00.000Z";
        const closesAt = "2026-12-10T15:00:00.000Z";
        type PressOptions = {
            window?: { scheduleId: number; employeeIds: number[] } | null;
            resolution?: typeof CLIENT_TERMINATION_SETTLED_ACTION | typeof CLIENT_TERMINATION_SKIPPED_ACTION | null;
            malformed?: boolean;
            stamp?: boolean;
            marker?: boolean;
        };

        beforeEach(() => jest.useFakeTimers().setSystemTime(new Date(terminatedAt)));
        afterEach(() => jest.useRealTimers());

        async function credential() {
            const { svc, prisma } = setup();
            const params = { branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "01011112222",
                expiresAt: new Date("2026-12-11T15:00:00.000Z") };
            const { linkToken } = await svc.issueLink(params);
            const auth = await svc.verifyPhoneAndMintAccess(linkToken, params.expectedPhone);
            if (!auth.ok) throw new Error("fixture verification failed");
            const ctx = await svc.resolveAccess(auth.accessToken);
            if (!ctx) throw new Error("fixture access resolution failed");
            prisma.admin_audit_event.findFirst.mockClear();
            prisma.service_record_token.update.mockClear();
            const schedule = prisma.__schedules[0]!;
            function press({
                window = { scheduleId: schedule.id, employeeIds: [params.employeeId] },
                resolution = null,
                malformed = false,
                stamp = true,
                marker = true,
            }: PressOptions = {}) {
                schedule.client.serviceStatus = "terminated";
                if (stamp) schedule.terminatedAt = new Date(terminatedAt);
                const request = {
                    id: "press-1", createdAt: new Date(terminatedAt), actorUserId: null,
                    beforePayload: { snapshot: { client: {
                        startDate: null, endDate: null, duration: null, fullPrice: null, grant: null, actualPrice: null,
                        originalDuration: null, originalFullPrice: null, originalGrant: null, originalActualPrice: null,
                    }, schedules: [] }, cases: [] },
                    afterPayload: { terminatedAt, closesAt: malformed ? "invalid" : closesAt, window, stampedScheduleIds: [schedule.id] },
                };
                prisma.admin_audit_event.findFirst.mockImplementation(async ({ where }) => {
                    if (where.action === CLIENT_TERMINATION_REQUESTED_ACTION && marker) return request;
                    return resolution && where.correlationId === request.id ? { action: resolution } : null;
                });
            }
            const expectAccess = async (allowed: boolean) => {
                expect(Boolean(await svc.resolveLink(linkToken))).toBe(allowed);
                expect(Boolean(await svc.resolveAccess(auth.accessToken))).toBe(allowed);
                expect(Boolean(await svc.currentEmployeeForWrite(prisma as never, ctx, CASE))).toBe(allowed);
                expect((await svc.verifyPhoneAndMintAccess(linkToken, params.expectedPhone)).ok).toBe(allowed);
            };
            return { svc, prisma, params, linkToken, schedule, press, expectAccess };
        }

        it.each<[string, boolean]>([
            ["2026-12-10T14:59:59.999Z", true],
            [closesAt, false],
        ])("checks the bound token on all four paths at %s", async (instant, allowed) => {
            const fixture = await credential();
            fixture.press();
            jest.setSystemTime(new Date(instant));
            await fixture.expectAccess(allowed);
        });

        it("checks phone verification after waiting for the owner lock", async () => {
            const { svc, prisma, params, linkToken, press } = await credential();
            press();
            jest.setSystemTime(new Date("2026-12-10T14:59:59.999Z"));
            prisma.$executeRaw.mockImplementationOnce(async () => { jest.setSystemTime(new Date(closesAt)); });

            await expect(svc.verifyPhoneAndMintAccess(linkToken, params.expectedPhone)).resolves.toEqual({
                ok: false, reason: "verification_failed",
            });
            expect(prisma.service_record_token.update).not.toHaveBeenCalled();
        });

        it.each<[string, PressOptions]>([
            ["older live schedule", { window: { scheduleId: 11, employeeIds: [7] }, stamp: false }],
            ["current owner outside the captured binding", { window: { scheduleId: 10, employeeIds: [8] } }],
            ["settled marker", { resolution: CLIENT_TERMINATION_SETTLED_ACTION }],
            ["skipped marker", { resolution: CLIENT_TERMINATION_SKIPPED_ACTION }],
            ["null window", { window: null }],
            ["no marker", { marker: false }],
            ["malformed marker", { malformed: true }],
        ])("refuses all four paths with %s", async (_label, termination) => {
            const fixture = await credential();
            if (termination.stamp === false) {
                fixture.prisma.__schedules.push({ ...fixture.schedule, id: 11, terminatedAt: new Date(terminatedAt) });
            }
            fixture.press(termination);
            await fixture.expectAccess(false);
            expect(fixture.prisma.service_record_token.update).not.toHaveBeenCalled();
        });

        it("leaves the active client's token paths free of termination audit reads", async () => {
            const fixture = await credential();
            await fixture.expectAccess(true);
            expect(fixture.prisma.admin_audit_event.findFirst).not.toHaveBeenCalled();
        });

        it("refuses a finalized case and an independently expired token during the window", async () => {
            const fixture = await credential();
            fixture.press();
            fixture.prisma.service_record_case.findFirst.mockResolvedValue({ finalizedAt: new Date() });
            await fixture.expectAccess(false);
            fixture.prisma.service_record_case.findFirst.mockResolvedValue({ finalizedAt: null });
            fixture.prisma.__rows[0].expiresAt = new Date();
            await fixture.expectAccess(false);
        });

        it("still checks assignment ownership during the window", async () => {
            const fixture = await credential();
            fixture.press();
            fixture.schedule.primaryEmployeeId = 8;
            await fixture.expectAccess(false);
        });

        it("refuses link issuance, preparation, reuse and activation during the window", async () => {
            const { svc, params, linkToken, press, prisma } = await credential();
            press();
            prisma.service_record_token.updateMany.mockClear();
            prisma.service_record_token.create.mockClear();
            await expect(svc.issueLink(params)).rejects.toMatchObject({ response: { code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" } });
            await expect(svc.prepareLink(params)).rejects.toMatchObject({ response: { code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" } });
            await expect(svc.reuseActiveLink(params)).resolves.toBeNull();
            await expect(svc.activatePreparedLink({ ...params, linkToken })).resolves.toBe(false);
            expect(prisma.admin_audit_event.findFirst).not.toHaveBeenCalled();
            expect(prisma.service_record_token.create).not.toHaveBeenCalled();
            expect(prisma.service_record_token.updateMany).not.toHaveBeenCalled();
        });
    });

    it("issues a link, then a correct phone number mints an access token that resolves to the assignment context", async () => {
        const { prisma, svc } = setup();
        const { linkToken } = await svc.issueLink({
            branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "010-1111-2222", expiresAt: future(),
        });

        expect(prisma.__rows[0].linkTokenHash).toBe(linkToken);

        // normalized phone compare: "01011112222" must match "010-1111-2222"
        const result = await svc.verifyPhoneAndMintAccess(linkToken, "01011112222");
        expect(result.ok).toBe(true);

        const accessToken = (result as { ok: true; accessToken: string }).accessToken;
        const ctx = await svc.resolveAccess(accessToken);
        expect(ctx).toMatchObject({ tokenId: expect.any(String), branchId: BRANCH, scheduleId: 10, employeeId: 7,
            serviceRecordCaseId: CASE, babyId: null, babyRank: null, babyCount: null });
    });

    it("refuses every reissue after completion and preserves the live credential through KST midnight", async () => {
        jest.useFakeTimers().setSystemTime(new Date("2026-12-14T04:00:00Z"));
        try {
            const { prisma, svc } = setup();
            const params = { branchId: BRANCH, scheduleId: 10, employeeId: 7,
                expectedPhone: "01011112222", expiresAt: new Date("2026-12-14T15:00:00Z") };
            const { linkToken } = await svc.issueLink(params);
            const auth = await svc.verifyPhoneAndMintAccess(linkToken, params.expectedPhone);
            if (!auth.ok) throw new Error("fixture verification failed");

            Object.assign(prisma, { admin_audit_event: { findFirst: jest.fn().mockResolvedValue({ createdAt: new Date() }) } });
            const reissue = { ...params, expiresAt: new Date("2026-12-20T15:00:00Z") };
            await expect(svc.issueLink(reissue)).rejects.toThrow();
            await expect(svc.prepareLink(reissue)).rejects.toThrow();
            await expect(svc.reuseActiveLink(reissue)).resolves.toBeNull();
            await expect(svc.activatePreparedLink({ ...reissue, linkToken })).resolves.toBe(false);
            expect(prisma.__rows[0].expiresAt).toEqual(params.expiresAt);

            jest.setSystemTime(new Date("2026-12-14T14:59:59.999Z"));
            expect(await svc.resolveLink(linkToken)).not.toBeNull();
            expect(await svc.resolveAccess(auth.accessToken)).not.toBeNull();
            jest.setSystemTime(params.expiresAt);
            expect(await svc.resolveLink(linkToken)).toBeNull();
            expect(await svc.resolveAccess(auth.accessToken)).toBeNull();
        } finally {
            jest.useRealTimers();
        }
    });

    describe("client tombstone (deletedAt)", () => {
        const params = () => ({ branchId: BRANCH, scheduleId: 10, employeeId: 7,
            expectedPhone: "01011112222", expiresAt: future() });

        it("stops every token entry point from resolving once the client is tombstoned, without any revocation", async () => {
            const { prisma, svc } = setup();
            const p = params();
            const { linkToken } = await svc.issueLink(p);
            const auth = await svc.verifyPhoneAndMintAccess(linkToken, p.expectedPhone);
            if (!auth.ok) throw new Error("fixture verification failed");
            expect(await svc.resolveAccess(auth.accessToken)).not.toBeNull();

            // Tombstone only; the token row stays active (revocation "failed").
            (prisma.__schedules[0]!.client as any).deletedAt = new Date();
            expect(prisma.__rows[0].active).toBe(true);

            expect(await svc.resolveAccess(auth.accessToken)).toBeNull();
            expect(await svc.resolveLink(linkToken)).toBeNull();
            expect(await svc.verifyPhoneAndMintAccess(linkToken, p.expectedPhone)).toMatchObject({ ok: false });
            expect(await svc.activatePreparedLink({ ...p, linkToken })).toBe(false);
            expect(await svc.reuseActiveLink(p)).toBeNull();
        });

        it("refuses to issue or prepare a link for a tombstoned client", async () => {
            const { prisma, svc } = setup();
            (prisma.__schedules[0]!.client as any).deletedAt = new Date();
            await expect(svc.issueLink(params())).rejects.toThrow();
            await expect(svc.prepareLink(params())).rejects.toThrow();
            expect(prisma.__rows).toHaveLength(0);
        });

        it("leaves a live client unaffected", async () => {
            const { prisma, svc } = setup();
            (prisma.__schedules[0]!.client as any).deletedAt = null;
            const p = params();
            const { linkToken } = await svc.issueLink(p);
            const auth = await svc.verifyPhoneAndMintAccess(linkToken, p.expectedPhone);
            if (!auth.ok) throw new Error("fixture verification failed");
            expect(await svc.resolveLink(linkToken)).not.toBeNull();
            expect(await svc.resolveAccess(auth.accessToken)).not.toBeNull();
        });
    });

    it("reports whether a token row exists for the exact link token, whatever its state", async () => {
        const { prisma, svc } = setup();
        const { linkToken } = await svc.issueLink({
            branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "010-1111-2222", expiresAt: future(),
        });
        expect(await svc.linkTokenExists(linkToken)).toBe(true);
        expect(await svc.linkTokenExists(`${linkToken}junk`)).toBe(false);

        prisma.__rows[0].active = false;
        prisma.__rows[0].expiresAt = new Date(Date.now() - 1000);
        expect(await svc.resolveLink(linkToken)).toBeNull();
        expect(await svc.linkTokenExists(linkToken)).toBe(true);
    });

    it("does not reactivate finalized tokens when preparing the composer", async () => {
        const { prisma, svc } = setup();
        const params = { branchId: BRANCH, scheduleId: 10, employeeId: 7,
            expectedPhone: "01011112222", expiresAt: future() };
        await svc.issueLink(params);
        Object.assign(prisma.__rows[0], { active: false, revokedAt: new Date(), accessTokenHash: null });
        prisma.service_record_case.findFirst.mockResolvedValue({ finalizedAt: new Date() });
        const before = { ...prisma.__rows[0] };
        await expect(svc.prepareLink(params)).rejects.toThrow("최종 확정된 제공기록지");
        expect(prisma.__rows[0]).toEqual(before);
    });

    it.each([["case1", CASE], ["undefined", undefined]] as const)("blocks a finalized replacement without reactivating its old token (case %s)", async (_label, serviceRecordCaseId) => {
        const { prisma, svc } = setup();
        const params = { branchId: BRANCH, scheduleId: 10, employeeId: 7, serviceRecordCaseId,
            expectedPhone: "01011112222", expiresAt: future() };
        const { linkToken } = await svc.issueLink(params);
        await svc.revokeForSchedule(10);
        prisma.__schedules[0]!.replaced = true;
        prisma.__schedules.push({ ...prisma.__schedules[0]!, id: 11, replaced: false, primaryEmployeeId: 8,
            primaryEmployee: { id: 8, name: "QA-Next caregiver", phone: "01033334444", deletedAt: null } });
        prisma.service_record_case.findFirst.mockResolvedValue({ finalizedAt: new Date() });
        const before = { ...prisma.__rows[0] };
        prisma.service_record_token.update.mockClear();
        expect(await svc.resolveLink(linkToken)).toBeNull();
        expect(await svc.verifyPhoneAndMintAccess(linkToken, "01033334444")).toMatchObject({ ok: false });
        expect(prisma.service_record_case.findFirst).toHaveBeenLastCalledWith({
            where: { id: CASE, branchId: BRANCH, clientId: 1 }, select: { finalizedAt: true },
        });
        expect(prisma.service_record_token.update).not.toHaveBeenCalled();
        expect(prisma.__rows[0]).toEqual(before);
    });

    it("rejects an existing session and prepared activation after finalization even if a legacy row remains active", async () => {
        const { prisma, svc } = setup();
        const params = { branchId: BRANCH, scheduleId: 10, employeeId: 7,
            expectedPhone: "01011112222", expiresAt: future() };
        const { linkToken } = await svc.issueLink(params);
        const auth = await svc.verifyPhoneAndMintAccess(linkToken, params.expectedPhone);
        expect(auth.ok).toBe(true);
        prisma.service_record_case.findFirst.mockResolvedValue({ finalizedAt: new Date() });
        prisma.service_record_token.update.mockClear();
        if (auth.ok) expect(await svc.resolveAccess(auth.accessToken)).toBeNull();
        expect(await svc.activatePreparedLink({ ...params, linkToken })).toBe(false);
        expect(await svc.reuseActiveLink(params)).toBeNull();
        expect(prisma.service_record_token.update).not.toHaveBeenCalled();
    });

    it("waits for the case lock and rechecks finalization before locking or changing a token", async () => {
        const { prisma, svc } = setup();
        const { linkToken } = await svc.issueLink({ branchId: BRANCH, scheduleId: 10, employeeId: 7,
            expectedPhone: "01011112222", expiresAt: future() });
        prisma.$executeRaw.mockImplementationOnce(async () => {
            // A finalizer commits while verification waits for its case lock.
            prisma.service_record_case.findFirst.mockResolvedValue({ finalizedAt: new Date() });
            return 1;
        });
        const tokenLock = jest.fn();
        (prisma as any).$queryRaw = tokenLock;
        prisma.service_record_token.update.mockClear();
        expect(await svc.verifyPhoneAndMintAccess(linkToken, "01011112222")).toMatchObject({ ok: false });
        expect(tokenLock).not.toHaveBeenCalled();
        expect(prisma.service_record_token.update).not.toHaveBeenCalled();
        const query = (prisma.$executeRaw.mock.calls.at(-1) as unknown as [{ sql: string }])[0];
        expect(query.sql).toContain("FOR SHARE");
    });

    it("uses the resolved tenant for public verification and branch-pins every challenge write", async () => {
        const { prisma, svc } = setup();
        const { linkToken } = await svc.issueLink({ branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "01011112222", expiresAt: future() });
        const findUnique = prisma.service_record_token.findUnique;
        prisma.service_record_token.findUnique = jest.fn(async (args: any) => {
            expect(tenantContextStore.get()?.systemScope).toBe(true);
            return findUnique(args);
        });
        const update = prisma.service_record_token.update;
        prisma.service_record_token.update = jest.fn(async (args: any) => {
            expect(tenantContextStore.get()).toEqual({ origin: "http", branchId: BRANCH });
            expect(checkWriteArgs("update", args, BRANCH)).toBeNull();
            return update(args);
        });
        await tenantContextStore.run({ origin: "http" }, async () => {
            expect(await svc.verifyPhoneAndMintAccess(linkToken, "01011112222")).toMatchObject({ ok: true });
            expect(tenantContextStore.get()).toEqual({ origin: "http" });
        });
    });

    it("allows the correct phone on the final allowed attempt and clears transient failures", async () => {
        const { prisma, svc } = setup();
        const { linkToken } = await svc.issueLink({
            branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "010-1111-2222", expiresAt: future(),
        });

        for (let i = 0; i < 4; i++) {
            await svc.verifyPhoneAndMintAccess(linkToken, "01000000000");
        }

        const result = await svc.verifyPhoneAndMintAccess(linkToken, "01011112222");

        expect(result).toMatchObject({ ok: true, accessToken: expect.any(String) });
        expect(prisma.__rows[0]).toMatchObject({
            failedAttempts: 0,
            challengeWindowStartedAt: null,
            lockedAt: null,
        });
    });

    it("locks after five failed guesses and does not mint access after lockout", async () => {
        const { prisma, svc } = setup();
        const { linkToken } = await svc.issueLink({
            branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "010-1111-2222", expiresAt: future(),
        });

        for (let i = 0; i < 4; i++) {
            expect(await svc.verifyPhoneAndMintAccess(linkToken, "01000000000")).toEqual({
                ok: false,
                reason: "verification_failed",
            });
        }
        expect(prisma.__rows[0].failedAttempts).toBe(4);
        expect(prisma.__rows[0].lockedAt).toBeNull();

        // The fifth failed guess is the final allowed attempt and locks the link.
        expect(await svc.verifyPhoneAndMintAccess(linkToken, "01000000000")).toEqual({
            ok: false,
            reason: "verification_failed",
        });
        expect(prisma.__rows[0].failedAttempts).toBe(5);
        expect(prisma.__rows[0].lockedAt).toEqual(expect.any(Date));

        // Wrong and correct guesses remain generic and cannot mint after lockout.
        expect(await svc.verifyPhoneAndMintAccess(linkToken, "01000000000")).toEqual({
            ok: false,
            reason: "verification_failed",
        });
        expect(await svc.verifyPhoneAndMintAccess(linkToken, "010-1111-2222")).toEqual({
            ok: false,
            reason: "verification_failed",
        });
    });

    it("fails closed for legacy rows that already exhausted the budget before the lock marker existed", async () => {
        const { prisma, svc } = setup();
        const { linkToken } = await svc.issueLink({
            branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "010-1111-2222", expiresAt: future(),
        });
        prisma.__rows[0].failedAttempts = 5;
        prisma.__rows[0].challengeWindowStartedAt = new Date(Date.now() - SERVICE_RECORD_PHONE_CHALLENGE_WINDOW_MS - 1);

        expect(await svc.resolveLink(linkToken)).toBeNull();
        await expect(svc.verifyPhoneAndMintAccess(linkToken, "010-1111-2222")).resolves.toEqual({
            ok: false,
            reason: "verification_failed",
        });
        expect(prisma.__rows[0].lockedAt).toEqual(expect.any(Date));
    });

    it("accepts the employee's corrected live phone when the issuance snapshot is stale, and heals the snapshot", async () => {
        const { prisma, svc } = setup();
        // Link issued while the employee record still held a wrong number.
        const { linkToken } = await svc.issueLink({
            branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "010-1111-2222", expiresAt: future(),
        });
        const staleHash = prisma.__rows[0].expectedPhoneHash;
        // Admin has since corrected the employee's phone.
        prisma.__schedules[0]!.primaryEmployee.phone = "010-9999-8888";

        const result = await svc.verifyPhoneAndMintAccess(linkToken, "010-9999-8888");
        expect(result).toMatchObject({ ok: true });

        // The snapshot is healed to the corrected phone…
        expect(prisma.__rows[0].expectedPhoneHash).not.toBe(staleHash);
        // …so the old (wrong) number no longer verifies.
        expect(await svc.verifyPhoneAndMintAccess(linkToken, "010-1111-2222")).toEqual({
            ok: false,
            reason: "verification_failed",
        });
        // And the corrected number keeps matching via the snapshot alone.
        expect(await svc.verifyPhoneAndMintAccess(linkToken, "01099998888")).toMatchObject({ ok: true });

        const accessToken = (result as { ok: true; accessToken: string }).accessToken;
        expect(await svc.resolveAccess(accessToken)).toBeNull(); // superseded by the later mint
    });

    it("rejects a phone matching neither the snapshot nor the live employee record", async () => {
        const { prisma, svc } = setup();
        const { linkToken } = await svc.issueLink({
            branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "010-1111-2222", expiresAt: future(),
        });
        prisma.__schedules[0]!.primaryEmployee.phone = "010-9999-8888";

        expect(await svc.verifyPhoneAndMintAccess(linkToken, "010-0000-0000")).toEqual({
            ok: false,
            reason: "verification_failed",
        });
        expect(prisma.__rows[0].failedAttempts).toBe(1);
        expect(prisma.__rows[0].expectedPhoneHash).toBeDefined();
    });

    it("starts a fresh challenge window after the prior transient window expires", async () => {
        const { prisma, svc } = setup();
        const { linkToken } = await svc.issueLink({
            branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "010-1111-2222", expiresAt: future(),
        });
        prisma.__rows[0].failedAttempts = 4;
        prisma.__rows[0].challengeWindowStartedAt = new Date(
            Date.now() - SERVICE_RECORD_PHONE_CHALLENGE_WINDOW_MS - 1,
        );

        await expect(svc.verifyPhoneAndMintAccess(linkToken, "01000000000")).resolves.toEqual({
            ok: false,
            reason: "verification_failed",
        });

        expect(prisma.__rows[0]).toMatchObject({
            failedAttempts: 1,
            lockedAt: null,
            challengeWindowStartedAt: expect.any(Date),
        });
    });

    it("serializes concurrent wrong guesses so the attempt budget cannot be bypassed", async () => {
        const { prisma, svc } = setup();
        const { linkToken } = await svc.issueLink({
            branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "010-1111-2222", expiresAt: future(),
        });
        let transactionTail = Promise.resolve();
        prisma.$transaction.mockImplementation((callback: (tx: typeof prisma) => Promise<unknown>) => {
            const run = transactionTail.then(() => callback(prisma));
            transactionTail = run.then(() => undefined, () => undefined);
            return run;
        });

        const results = await Promise.all(
            Array.from({ length: 20 }, () => svc.verifyPhoneAndMintAccess(linkToken, "01000000000")),
        );

        expect(results.every((result) => result.ok === false)).toBe(true);
        expect(prisma.__rows[0].failedAttempts).toBe(5);
        expect(prisma.__rows[0].lockedAt).toEqual(expect.any(Date));
    });

    it("does not mint through the fallback when the live employee phone is empty", async () => {
        const { prisma, svc } = setup();
        const { linkToken } = await svc.issueLink({
            branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "010-1111-2222", expiresAt: future(),
        });
        prisma.__schedules[0]!.primaryEmployee.phone = "";

        expect(await svc.verifyPhoneAndMintAccess(linkToken, "")).toEqual({
            ok: false,
            reason: "verification_failed",
        });
    });

    it("treats an expired token as unusable for both link resolution and access", async () => {
        const { prisma, svc } = setup();
        const { linkToken } = await svc.issueLink({
            branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "010-1111-2222", expiresAt: future(),
        });
        const verify = await svc.verifyPhoneAndMintAccess(linkToken, "01011112222");
        const accessToken = (verify as { ok: true; accessToken: string }).accessToken;

        // force expiry
        prisma.__rows[0].expiresAt = new Date(Date.now() - 1000);

        expect(await svc.resolveLink(linkToken)).toBeNull();
        expect(await svc.resolveAccess(accessToken)).toBeNull();
    });

    it("returns the same generic verification result for invalid, expired, and locked links", async () => {
        const { prisma, svc } = setup();
        const { linkToken } = await svc.issueLink({
            branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "010-1111-2222", expiresAt: future(),
        });
        const wrong = await svc.verifyPhoneAndMintAccess(linkToken, "01000000000");
        prisma.__rows[0].expiresAt = new Date(Date.now() - 1);
        const expired = await svc.verifyPhoneAndMintAccess(linkToken, "01000000000");
        prisma.__rows[0].expiresAt = future();
        prisma.__rows[0].lockedAt = new Date();
        const locked = await svc.verifyPhoneAndMintAccess(linkToken, "01011112222");

        expect(wrong).toEqual({ ok: false, reason: "verification_failed" });
        expect(expired).toEqual(wrong);
        expect(locked).toEqual(wrong);
    });

    it("revokes an access token when its challenge is locked", async () => {
        const { prisma, svc } = setup();
        const { linkToken } = await svc.issueLink({
            branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "010-1111-2222", expiresAt: future(),
        });
        const result = await svc.verifyPhoneAndMintAccess(linkToken, "01011112222");
        const accessToken = (result as { ok: true; accessToken: string }).accessToken;

        prisma.__rows[0].lockedAt = new Date();

        await expect(svc.resolveAccess(accessToken)).resolves.toBeNull();
    });

    it("revokes by schedule (replacement/termination) so the old access stops working", async () => {
        const { svc } = setup();
        const { linkToken } = await svc.issueLink({
            branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "010-1111-2222", expiresAt: future(),
        });
        const accessToken = (
            (await svc.verifyPhoneAndMintAccess(linkToken, "01011112222")) as { ok: true; accessToken: string }
        ).accessToken;

        await svc.revokeForSchedule(10);

        expect(await svc.resolveAccess(accessToken)).toBeNull();
        expect(await svc.resolveLink(linkToken)).toBeNull();
    });

    it("a primary reassignment replaces the old URL and session with a new assignee link", async () => {
        const { prisma, svc } = setup();
        const params = { branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "010-1111-2222", expiresAt: future() };
        const first = await svc.issueLink(params);
        const oldAuth = await svc.verifyPhoneAndMintAccess(first.linkToken, "01011112222");
        if (!oldAuth.ok) throw new Error("fixture verification failed");
        prisma.__schedules[0]!.primaryEmployeeId = 8;
        prisma.__schedules[0]!.primaryEmployee = { id: 8, name: "QA-Next caregiver", phone: "010-3333-4444", deletedAt: null };

        expect(await svc.resolveLink(first.linkToken)).toBeNull();
        expect(await svc.resolveAccess(oldAuth.accessToken)).toBeNull();
        for (const phone of [params.expectedPhone, "01033334444"]) {
            expect(await svc.verifyPhoneAndMintAccess(first.linkToken, phone)).toEqual({ ok: false, reason: "verification_failed" });
        }
        await expect(svc.issueLink(params)).rejects.toMatchObject({ response: { code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" } });
        const next = { ...params, employeeId: 8, expectedPhone: "01033334444" };
        const second = await svc.issueLink(next);
        expect(second.linkToken).not.toBe(first.linkToken);
        expect(await svc.issueLink(next)).toEqual(second);
        expect(await svc.resolveLink(first.linkToken)).toBeNull();
        expect(await svc.verifyPhoneAndMintAccess(second.linkToken, params.expectedPhone)).toMatchObject({ ok: false });
        expect(await svc.verifyPhoneAndMintAccess(second.linkToken, next.expectedPhone)).toMatchObject({ ok: true });
    });

    it("a replaced assignee cannot recover the old URL and a new employee receives a separate URL", async () => {
        const { prisma, svc } = setup();
        const params = { branchId: BRANCH, scheduleId: 10, employeeId: 7, serviceRecordCaseId: CASE, expectedPhone: "01011112222", expiresAt: future() };
        const first = await svc.issueLink(params);
        const auth = await svc.verifyPhoneAndMintAccess(first.linkToken, params.expectedPhone);
        if (!auth.ok) throw new Error("fixture verification failed");
        prisma.__schedules[0]!.replaced = true;
        prisma.__schedules.push({ ...prisma.__schedules[0]!, id: 11, replaced: false, primaryEmployeeId: 8,
            primaryEmployee: { id: 8, name: "QA-Next caregiver", phone: "01033334444", deletedAt: null } });
        expect(await svc.resolveAccess(auth.accessToken)).toBeNull();
        expect(await svc.resolveLink(first.linkToken)).toBeNull();
        for (const phone of [params.expectedPhone, "01033334444"]) {
            expect(await svc.verifyPhoneAndMintAccess(first.linkToken, phone)).toMatchObject({ ok: false });
        }
        await svc.revokeForSchedule(10);
        await expect(svc.issueLink(params)).rejects.toMatchObject({ response: { code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" } });
        const next = { ...params, scheduleId: 11, employeeId: 8, expectedPhone: "01033334444" };
        const resend = await svc.issueLink(next);
        expect(resend.linkToken).not.toBe(first.linkToken);
        expect(await svc.issueLink(next)).toEqual(resend);
        expect(prisma.__rows).toHaveLength(2);
        expect(await svc.resolveLink(first.linkToken)).toBeNull();
        expect(await svc.verifyPhoneAndMintAccess(resend.linkToken, params.expectedPhone)).toMatchObject({ ok: false });
        const nextAuth = await svc.verifyPhoneAndMintAccess(resend.linkToken, next.expectedPhone);
        if (!nextAuth.ok) throw new Error("fresh verification failed");
        expect(await svc.resolveAccess(nextAuth.accessToken)).toMatchObject({ scheduleId: 11, employeeId: 8 });
    });

    it("rejects an old session and old phone as soon as the registered phone changes", async () => {
        const { prisma, svc } = setup();
        const first = await svc.issueLink({ branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "01011112222", expiresAt: future() });
        const auth = await svc.verifyPhoneAndMintAccess(first.linkToken, "01011112222");
        prisma.__schedules[0]!.primaryEmployee.phone = "01033334444";
        if (auth.ok) expect(await svc.resolveAccess(auth.accessToken)).toBeNull();
        expect(await svc.verifyPhoneAndMintAccess(first.linkToken, "01011112222")).toMatchObject({ ok: false });
        expect(await svc.verifyPhoneAndMintAccess(first.linkToken, "01033334444")).toMatchObject({ ok: true });
    });

    it("does not reset a locked challenge on resend; explicit reset retains the URL", async () => {
        const { prisma, svc } = setup();
        const params = { branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "01011112222", expiresAt: future() };
        const first = await svc.issueLink(params);
        for (let i = 0; i < 5; i++) await svc.verifyPhoneAndMintAccess(first.linkToken, "wrong");
        expect(await svc.issueLink(params)).toEqual(first);
        expect(prisma.__rows[0].lockedAt).not.toBeNull();
        expect(await svc.issueLink({ ...params, resetChallenge: true })).toEqual(first);
        expect(prisma.__rows[0].lockedAt).toBeNull();
        expect(await svc.verifyPhoneAndMintAccess(first.linkToken, params.expectedPhone)).toMatchObject({ ok: true });
    });

    it("rejects a branch mismatch and refuses access when no current assignment remains", async () => {
        const { prisma, svc } = setup();
        const params = { branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "01011112222", expiresAt: future() };
        await expect(svc.issueLink({ ...params, branchId: OTHER_BRANCH })).rejects.toMatchObject({ response: { code: "SERVICE_RECORD_WRITE_TARGET_CHANGED" } });
        const first = await svc.issueLink(params);
        const auth = await svc.verifyPhoneAndMintAccess(first.linkToken, params.expectedPhone);
        prisma.__schedules[0]!.replaced = true;
        expect(await svc.resolveLink(first.linkToken)).toBeNull();
        expect(await svc.verifyPhoneAndMintAccess(first.linkToken, params.expectedPhone)).toMatchObject({ ok: false });
        if (auth.ok) expect(await svc.resolveAccess(auth.accessToken)).toBeNull();
    });

    it("reuses the active link for the same provider and extends its expiry without clearing verification", async () => {
        const { prisma, svc } = setup();
        const firstExpiry = future();
        const { linkToken } = await svc.issueLink({
            branchId: BRANCH,
            scheduleId: 10,
            employeeId: 7,
            expectedPhone: "010-1111-2222",
            expiresAt: firstExpiry,
        });
        await svc.verifyPhoneAndMintAccess(linkToken, "01011112222");
        const verifiedAt = prisma.__rows[0].verifiedAt;
        const accessTokenHash = prisma.__rows[0].accessTokenHash;
        prisma.__rows[0].expiresAt = new Date(Date.now() - 1000);
        const extendedExpiry = new Date(firstExpiry.getTime() + 24 * 60 * 60 * 1000);

        await expect(svc.reuseActiveLink({
            branchId: BRANCH,
            scheduleId: 10,
            employeeId: 7,
            expectedPhone: "01011112222",
            expiresAt: extendedExpiry,
        })).resolves.toEqual({ linkToken });

        expect(prisma.__rows).toHaveLength(1);
        expect(prisma.__rows[0]).toMatchObject({
            linkTokenHash: linkToken,
            active: true,
            revokedAt: null,
            verifiedAt,
            accessTokenHash,
            expiresAt: extendedExpiry,
        });
    });

    it("does not reuse a link after the provider identity changes or the token is revoked", async () => {
        const { svc } = setup();
        await svc.issueLink({
            branchId: BRANCH,
            scheduleId: 10,
            employeeId: 7,
            expectedPhone: "010-1111-2222",
            expiresAt: future(),
        });

        await expect(svc.reuseActiveLink({
            branchId: BRANCH,
            scheduleId: 10,
            employeeId: 8,
            expectedPhone: "010-1111-2222",
            expiresAt: future(),
        })).resolves.toBeNull();
        await expect(svc.reuseActiveLink({
            branchId: BRANCH,
            scheduleId: 10,
            employeeId: 7,
            expectedPhone: "010-9999-9999",
            expiresAt: future(),
        })).resolves.toBeNull();

        await svc.revokeForSchedule(10);

        await expect(svc.reuseActiveLink({
            branchId: BRANCH,
            scheduleId: 10,
            employeeId: 7,
            expectedPhone: "010-1111-2222",
            expiresAt: future(),
        })).resolves.toBeNull();
    });

    it("does not return a link when it is revoked between lookup and expiry extension", async () => {
        const { prisma, svc } = setup();
        await svc.issueLink({
            branchId: BRANCH,
            scheduleId: 10,
            employeeId: 7,
            expectedPhone: "010-1111-2222",
            expiresAt: future(),
        });
        prisma.service_record_token.updateMany.mockResolvedValueOnce({ count: 0 });

        await expect(svc.reuseActiveLink({
            branchId: BRANCH,
            scheduleId: 10,
            employeeId: 7,
            expectedPhone: "010-1111-2222",
            expiresAt: future(),
        })).resolves.toBeNull();
    });

    it("prepares an inactive link that cannot be used before an admin sends it", async () => {
        const { prisma, svc } = setup();
        const prepared = await svc.prepareLink({
            branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "010-1111-2222", expiresAt: future(),
        });

        expect(prisma.__rows[0]).toMatchObject({
            branchId: BRANCH,
            scheduleId: 10,
            employeeId: 7,
            active: false,
            revokedAt: null,
        });
        expect(await svc.resolveLink(prepared.linkToken)).toBeNull();
    });

    it("keeps the same URL through preview and activation", async () => {
        const { svc } = setup();
        const previous = await svc.issueLink({
            branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "010-1111-2222", expiresAt: future(),
        });
        const prepared = await svc.prepareLink({
            branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "010-1111-2222", expiresAt: future(),
        });
        const activatedExpiry = future();

        await expect(svc.activatePreparedLink({
            linkToken: prepared.linkToken,
            branchId: BRANCH,
            scheduleId: 10,
            employeeId: 7,
            expectedPhone: "01011112222",
            expiresAt: activatedExpiry,
        })).resolves.toBe(true);

        expect(prepared.linkToken).toBe(previous.linkToken);
        expect(await svc.resolveLink(previous.linkToken)).toMatchObject({ active: true });
        expect(await svc.resolveLink(prepared.linkToken)).toMatchObject({
            branchId: BRANCH,
            scheduleId: 10,
            employeeId: 7,
            active: true,
            expiresAt: activatedExpiry,
        });
    });

    it("does not activate a prepared link for a different assignment or phone", async () => {
        const { svc } = setup();
        const prepared = await svc.prepareLink({
            branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "010-1111-2222", expiresAt: future(),
        });

        await expect(svc.activatePreparedLink({
            linkToken: prepared.linkToken,
            branchId: BRANCH,
            scheduleId: 11,
            employeeId: 7,
            expectedPhone: "010-1111-2222",
            expiresAt: future(),
        })).resolves.toBe(false);
        await expect(svc.activatePreparedLink({
            linkToken: prepared.linkToken,
            branchId: BRANCH,
            scheduleId: 10,
            employeeId: 7,
            expectedPhone: "010-9999-9999",
            expiresAt: future(),
        })).resolves.toBe(false);
        expect(await svc.resolveLink(prepared.linkToken)).toBeNull();
    });

    it("does not activate a token prepared before lockout after the active challenge is locked", async () => {
        const { prisma, svc } = setup();
        const previous = await svc.issueLink({
            branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "010-1111-2222", expiresAt: future(),
        });
        const prepared = await svc.prepareLink({
            branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "010-1111-2222", expiresAt: future(),
        });

        for (let i = 0; i < 5; i++) {
            await svc.verifyPhoneAndMintAccess(previous.linkToken, "01000000000");
        }

        expect(prisma.__rows[0]).toMatchObject({ active: true, lockedAt: expect.any(Date) });
        await expect(svc.activatePreparedLink({
            linkToken: prepared.linkToken,
            branchId: BRANCH,
            scheduleId: 10,
            employeeId: 7,
            expectedPhone: "01011112222",
            expiresAt: future(),
        })).resolves.toBe(false);

        expect(prisma.__rows[0]).toMatchObject({ active: true, lockedAt: expect.any(Date) });
        expect(prisma.__rows).toHaveLength(1);
        expect(prepared.linkToken).toBe(previous.linkToken);
        expect(await svc.resolveLink(prepared.linkToken)).toBeNull();
    });

    it("locks active assignment rows before activating the persistent link", async () => {
        const { prisma, svc } = setup();
        const previous = await svc.issueLink({
            branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "010-1111-2222", expiresAt: future(),
        });
        const prepared = await svc.prepareLink({
            branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "010-1111-2222", expiresAt: future(),
        });
        const order: string[] = [];
        const queryRaw = jest.fn(async (query: { sql?: string }) => {
            order.push(query.sql ?? "");
            return [{ lockedAt: null }];
        });
        (prisma as any).$queryRaw = queryRaw;
        const revoke = prisma.service_record_token.updateMany;
        prisma.service_record_token.updateMany = jest.fn(async (args: any) => {
            if (args.data.revokedAt) order.push("revoke");
            return revoke(args);
        });

        await expect(svc.activatePreparedLink({
            linkToken: prepared.linkToken,
            branchId: BRANCH,
            scheduleId: 10,
            employeeId: 7,
            expectedPhone: "01011112222",
            expiresAt: future(),
        })).resolves.toBe(true);

        expect(queryRaw).toHaveBeenCalledTimes(1);
        expect(order[0]).toContain("FOR UPDATE");
        expect(order).toHaveLength(1);
        expect(prepared.linkToken).toBe(previous.linkToken);
        expect(await svc.resolveLink(previous.linkToken)).toMatchObject({ active: true });
        expect(await svc.resolveLink(prepared.linkToken)).toMatchObject({ active: true });
    });
});

describe("caregiver token expiry window", () => {
    it("expires at end + 8 midnight KST", () => {
        const expiresAt = getServiceRecordTokenExpiresAt(new Date("2026-11-17T00:00:00.000Z"));
        expect(expiresAt.toISOString()).toBe("2026-11-24T15:00:00.000Z");
    });

    it.each([
        ["2026-11-24T23:59:59+09:00", true],
        ["2026-11-25T00:00:00+09:00", false],
    ] as const)("is usable at %s: %s", (now, expected) => {
        const token = {
            active: true,
            revokedAt: null,
            verifiedAt: new Date("2026-11-17T00:00:00.000Z"),
            lockedAt: null,
            failedAttempts: 0,
            expiresAt: getServiceRecordTokenExpiresAt(new Date("2026-11-17T00:00:00.000Z")),
        };
        expect(isServiceRecordAccessTokenUsable(token, Date.parse(now))).toBe(expected);
    });
});

describe("token life while the record is open", () => {
    const issuedAt = "2026-12-01T00:00:00.000Z";
    const lapsedAt = "2026-12-20T00:00:00.000Z";
    const expiresAt = new Date("2026-12-05T00:00:00.000Z");
    const RULE_END = new Date("2026-12-10T00:00:00.000Z");

    const openFacts = (overrides: Partial<ServiceRecordTokenLifeFacts> = {}): ServiceRecordTokenLifeFacts => ({
        case: { status: "IN_PROGRESS", completedAt: null, finalizedAt: null, babyId: null, babyActive: false },
        clientEndDate: RULE_END,
        clientTerminated: false,
        ...overrides,
    });

    describe("the helper", () => {
        const now = Date.parse(lapsedAt);

        it("leaves a token whose clock is ahead alone, with or without facts", () => {
            const token = { expiresAt: new Date(now + 1) };
            expect(isServiceRecordTokenPastLife(token, null, now)).toBe(false);
            expect(isServiceRecordTokenPastLife(token, openFacts({ clientTerminated: true }), now)).toBe(false);
        });

        it("keeps a lapsed token alive for an open, countable case under the rule", () => {
            expect(isServiceRecordTokenPastLife({ expiresAt }, openFacts(), now)).toBe(false);
            expect(keepsServiceRecordTokenAlive(openFacts())).toBe(true);
            expect(keepsServiceRecordTokenAlive(openFacts({
                case: { status: "WAITING_FOR_DETAILS", completedAt: null, finalizedAt: null, babyId: "b1", babyActive: true },
            }))).toBe(true);
        });

        it.each<[string, ServiceRecordTokenLifeFacts | null]>([
            ["no facts", null],
            ["a completed case", openFacts({ case: { status: "IN_PROGRESS", completedAt: new Date(now), finalizedAt: null, babyId: null, babyActive: false } })],
            ...["FINALIZING", "FINALIZATION_FAILED", "DOCUMENTS_CREATED", "COMPLETED"].map((status): [string, ServiceRecordTokenLifeFacts] => [
                `a finalized case (${status})`,
                openFacts({ case: { status, completedAt: null, finalizedAt: null, babyId: null, babyActive: false } }),
            ]),
            ["a finalized timestamp", openFacts({ case: { status: "IN_PROGRESS", completedAt: null, finalizedAt: new Date(now), babyId: null, babyActive: false } })],
            ...["TERMINATED_REVIEW_REQUIRED", "MIGRATION_REVIEW_REQUIRED"].map((status): [string, ServiceRecordTokenLifeFacts] => [
                `a review-held case (${status})`,
                openFacts({ case: { status, completedAt: null, finalizedAt: null, babyId: null, babyActive: false } }),
            ]),
            ["a retired baby's case", openFacts({ case: { status: "IN_PROGRESS", completedAt: null, finalizedAt: null, babyId: "b1", babyActive: false } })],
            ["a terminated client", openFacts({ clientTerminated: true })],
            ["an end date before the rule start", openFacts({ clientEndDate: new Date("2026-11-30T00:00:00.000Z") })],
            ["no end date", openFacts({ clientEndDate: null })],
        ])("refuses a lapsed token for %s", (_label, facts) => {
            expect(isServiceRecordTokenPastLife({ expiresAt }, facts, now)).toBe(true);
            expect(keepsServiceRecordTokenAlive(facts)).toBe(false);
        });

        it("applies the rule start on its first day", () => {
            expect(keepsServiceRecordTokenAlive(openFacts({ clientEndDate: new Date("2026-12-01T00:00:00.000Z") }))).toBe(true);
        });

        it("lets a usable access row through only with the facts, and never past other checks", () => {
            const row = { active: true, revokedAt: null, verifiedAt: new Date(issuedAt), lockedAt: null, failedAttempts: 0, expiresAt };
            expect(isServiceRecordAccessTokenUsable(row, now)).toBe(false);
            expect(isServiceRecordAccessTokenUsable(row, now, openFacts())).toBe(true);
            expect(isServiceRecordAccessTokenUsable({ ...row, active: false }, now, openFacts())).toBe(false);
            expect(isServiceRecordAccessTokenUsable({ ...row, revokedAt: new Date(issuedAt) }, now, openFacts())).toBe(false);
            expect(isServiceRecordAccessTokenUsable({ ...row, lockedAt: new Date(issuedAt) }, now, openFacts())).toBe(false);
            expect(isServiceRecordAccessTokenUsable({ ...row, failedAttempts: 5 }, now, openFacts())).toBe(false);
            expect(isServiceRecordAccessTokenUsable({ ...row, verifiedAt: null }, now, openFacts())).toBe(false);
        });
    });

    describe("the four token paths", () => {
        beforeEach(() => jest.useFakeTimers().setSystemTime(new Date(issuedAt)));
        afterEach(() => jest.useRealTimers());

        /** An issued, verified link whose clock has run out. */
        async function lapsedCredential() {
            const prisma = makePrismaMock();
            const svc = new ServiceRecordTokenService(prisma as any);
            const params = { branchId: BRANCH, scheduleId: 10, employeeId: 7, expectedPhone: "01011112222", expiresAt };
            const { linkToken } = await svc.issueLink(params);
            const auth = await svc.verifyPhoneAndMintAccess(linkToken, params.expectedPhone);
            if (!auth.ok) throw new Error("fixture verification failed");
            const ctx = await svc.resolveAccess(auth.accessToken);
            if (!ctx) throw new Error("fixture access resolution failed");

            const caseRow = (overrides: Record<string, unknown> = {}, client: Record<string, unknown> = {}) =>
                prisma.service_record_case.findFirst.mockResolvedValue({
                    finalizedAt: null, status: "IN_PROGRESS", completedAt: null, babyId: null, baby: null,
                    client: { endDate: RULE_END, serviceStatus: "in_progress", ...client }, ...overrides,
                } as never);
            caseRow();
            jest.setSystemTime(new Date(lapsedAt));

            /** The four read paths, then activation last because it rewrites the expiry. */
            const reachable = async () => {
                const link = Boolean(await svc.resolveLink(linkToken));
                const access = Boolean(await svc.resolveAccess(auth.accessToken));
                const write = Boolean(await svc.currentEmployeeForWrite(prisma as never, ctx, CASE));
                const verify = (await svc.verifyPhoneAndMintAccess(linkToken, params.expectedPhone)).ok;
                const activate = await svc.activatePreparedLink({
                    ...params, linkToken, expiresAt: new Date("2026-12-21T00:00:00.000Z"),
                });
                return { link, access, write, verify, activate };
            };
            return { prisma, svc, caseRow, reachable, row: prisma.__rows[0], schedule: prisma.__schedules[0]! };
        }
        const everywhere = (allowed: boolean) => ({ link: allowed, access: allowed, write: allowed, verify: allowed, activate: allowed });

        it("accepts a lapsed token while its case is open", async () => {
            const { reachable } = await lapsedCredential();
            await expect(reachable()).resolves.toEqual(everywhere(true));
        });

        it("accepts an older token with no case id for a single-baby client", async () => {
            const { reachable, row, prisma } = await lapsedCredential();
            row.serviceRecordCaseId = null;
            await expect(reachable()).resolves.toEqual(everywhere(true));
            expect(prisma.service_record_case.findFirst).toHaveBeenCalledWith(expect.objectContaining({
                where: { id: CASE, branchId: BRANCH, clientId: 1 },
            }));
        });

        it("does not guess a case for an older token of a household with more than one case", async () => {
            const { reachable, row, prisma } = await lapsedCredential();
            row.serviceRecordCaseId = null;
            prisma.service_record_case.findMany.mockResolvedValue([
                { id: CASE, babyId: null }, { id: "44444444-4444-4444-4444-444444444444", babyId: null },
            ]);
            await expect(loadServiceRecordTokenLifeFacts(prisma as never, {
                branchId: BRANCH, scheduleId: 10, serviceRecordCaseId: null,
            })).resolves.toBeNull();
            const { link, access, verify } = await reachable();
            expect({ link, access, verify }).toEqual({ link: false, access: false, verify: false });
        });

        it("leaves a completed record's link on the clock alone until its completion expiry", async () => {
            const { reachable, row, caseRow } = await lapsedCredential();
            caseRow({ completedAt: new Date("2026-12-19T00:00:00.000Z"), status: "COMPLETED" });
            row.expiresAt = new Date("2026-12-20T15:00:00.000Z");
            await expect(reachable()).resolves.toMatchObject({ link: true, access: true, write: true });
        });

        it.each<[string, (fixture: Awaited<ReturnType<typeof lapsedCredential>>) => void]>([
            ["the case is complete and its completion expiry has passed", ({ caseRow }) => {
                caseRow({ completedAt: new Date("2026-12-18T00:00:00.000Z") });
            }],
            ["the case is finalized", ({ caseRow }) => { caseRow({ status: "DOCUMENTS_CREATED" }); }],
            ["the case is held for review", ({ caseRow }) => { caseRow({ status: "TERMINATED_REVIEW_REQUIRED" }); }],
            ["the token is revoked", ({ row }) => { row.revokedAt = new Date("2026-12-10T00:00:00.000Z"); }],
            ["the token is locked", ({ row }) => { row.lockedAt = new Date("2026-12-10T00:00:00.000Z"); }],
            ["the failed attempts are spent", ({ row }) => { row.failedAttempts = 5; }],
            ["the schedule is replaced", ({ schedule }) => { schedule.replaced = true; }],
            ["the client is terminated", ({ schedule, caseRow }) => {
                schedule.client.serviceStatus = "terminated";
                caseRow({}, { serviceStatus: "terminated" });
            }],
            ["the client's end date is before the rule start", ({ caseRow }) => {
                caseRow({}, { endDate: new Date("2026-11-30T00:00:00.000Z") });
            }],
        ])("refuses a lapsed token when %s", async (_label, change) => {
            const fixture = await lapsedCredential();
            change(fixture);
            await expect(fixture.reachable()).resolves.toEqual(everywhere(false));
        });

        it("does not read the case while the token's clock is ahead", async () => {
            const { svc, prisma, row } = await lapsedCredential();
            row.expiresAt = new Date("2026-12-30T00:00:00.000Z");
            prisma.service_record_case.findFirst.mockClear();
            await svc.resolveLink(row.linkTokenHash);
            const caseReads = prisma.service_record_case.findFirst.mock.calls
                .filter(([args]) => (args as { select?: { status?: boolean } }).select?.status);
            expect(caseReads).toHaveLength(0);
        });
    });
});
