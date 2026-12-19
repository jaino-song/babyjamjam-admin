import { ConfigService } from "@nestjs/config";

import type { AgentAutomationRecordStoreService } from "application/agent/agent-automation-record-store.service";
import { AdminAuditEventWriter } from "application/services/admin-audit-event.service";
import { ClientEndDateChangeService } from "application/services/client-end-date-change.service";
import { ClientService } from "application/services/client.service";
import { ClientTerminationSettleService } from "application/services/client-termination-settle.service";
import { MessageAutomationActivationService } from "application/services/message-automation-activation.service";
import { MessageAutomationBranchLockService } from "application/services/message-automation-branch-lock.service";
import { MessageAutomationIntentService } from "application/services/message-automation-intent.service";
import { MessageTemplateAutomationLockService } from "application/services/message-template-automation-lock.service";
import { ServiceRecordEndDateChangeService } from "application/services/service-record-end-date-change.service";
import { ServiceRecordEntryService } from "application/services/service-record-entry.service";
import { ServiceRecordLifecycleService } from "application/services/service-record-lifecycle.service";
import { ServiceRecordLinkService } from "application/services/service-record-link.service";
import { ServiceRecordStartDateChangeService } from "application/services/service-record-start-date-change.service";
import { ServiceRecordTokenService, type ServiceRecordTokenContext } from "application/services/service-record-token.service";
import { SystemSettingService } from "application/services/system-setting.service";
import { ClientWriteAgentCapabilitiesProvider } from "application/usecases/client/client-write-agent-capabilities.provider";
import { CreateClientUsecase } from "application/usecases/client/create-client.usecase";
import { FindClientByIdUsecase } from "application/usecases/client/find-client-by-id.usecase";
import { UpdateClientUsecase } from "application/usecases/client/update-client.usecase";
import { GetSettingUsecase, UpdateSettingUsecase } from "application/usecases/system-setting";
import {
    MessageTriggerEventType,
    MessageTriggerRecipientType,
    MessageTriggerTemplateKey,
} from "domain/constants/message-trigger-catalog";
import type { ClientAutomationImpactPort } from "domain/ports/client-automation-impact.port";
import { SbClientRepository } from "infrastructure/database/repositories/sb.client.repository";
import { SbMessageLogRepository } from "infrastructure/database/repositories/sb.message-log.repository";
import { SbMessageTriggerJobRepository } from "infrastructure/database/repositories/sb.message-trigger-job.repository";
import { SbMessageTriggerRuleBranchOverrideRepository } from "infrastructure/database/repositories/sb.message-trigger-rule-branch-override.repository";
import { SbSystemSettingRepository } from "infrastructure/database/repositories/sb.system-setting.repository";
import { ServiceRecordEditRepository } from "infrastructure/database/repositories/service-record-edit.repository";
import {
    CLIENT_TERMINATION_REQUESTED_ACTION as REQUESTED,
    CLIENT_TERMINATION_SETTLED_ACTION as SETTLED,
    CLIENT_TERMINATION_SETTLE_FAILED_ACTION as SETTLE_FAILED,
    CLIENT_TERMINATION_SKIPPED_ACTION as SKIPPED,
} from "infrastructure/database/utils/client-termination-latch";
import { ClientTerminationSettleStore } from "infrastructure/database/utils/client-termination-settle.store";
import { tenantContextStore } from "infrastructure/tenant/tenant-context.store";

import {
    createBranch, createClient, createEmployee, createEmployeeSchedule,
    createMessageTriggerJob, createMessageTriggerRule, createUser,
} from "../helpers/factories";
import type { IntegrityPrisma } from "../helpers/real-db";
import { RowTracker } from "../helpers/tracker";
import { builtinCalendar, calendarStub, dbDate } from "./test-helpers";

export const WINDOW_TIME = {
    press: "2026-12-10T06:00:00.000Z",
    staffEdit: "2026-12-10T08:00:00.000Z",
    submit: "2026-12-10T14:59:00.000Z",
    lastMillisecond: "2026-12-10T14:59:59.999Z",
    midnight: "2026-12-10T15:00:00.000Z",
    settle: "2026-12-10T15:00:30.000Z",
    nextPress: "2026-12-11T06:00:00.000Z",
    nextWaiting: "2026-12-11T07:00:00.000Z",
    nextMidnight: "2026-12-11T15:00:00.000Z",
    nextSettle: "2026-12-11T15:00:30.000Z",
} as const;

const FIXTURE_TIME = "2026-12-01T01:00:00.000Z";
const TOKEN_EXPIRES_AT = "2026-12-14T15:00:00.000Z";
const SINGLETON_CODE = "A통합1형";

export const STORED_PERIOD = {
    startDate: dbDate("2026-12-01"),
    endDate: dbDate("2026-12-14"),
};
export const UNCUT_PRICING = {
    duration: 10,
    fullPrice: "2848000",
    grant: "2614000",
    actualPrice: "234000",
};
export const EMPTY_ORIGINALS = {
    originalDuration: null,
    originalFullPrice: null,
    originalGrant: null,
    originalActualPrice: null,
};
export const EDITED_END = "2026-12-09";
export const ORIGINALS = {
    originalDuration: 10,
    originalFullPrice: "2848000",
    originalGrant: "2614000",
    originalActualPrice: "234000",
};
export const CUT_TO_SIX = {
    ...ORIGINALS, duration: 6, fullPrice: "1708800", grant: "1568400", actualPrice: "140400",
};
export const CUT_TO_SEVEN = {
    ...ORIGINALS, duration: 7, fullPrice: "1993600", grant: "1829800", actualPrice: "163800",
};
export const S1_CLIENT = { ...STORED_PERIOD, ...CUT_TO_SIX, endDate: dbDate(EDITED_END), serviceStatus: "terminated" };
const SERVICE_DATES = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07", "2026-12-09"];

export function setWindowClock(instant: string): Date {
    const now = new Date(instant);
    jest.setSystemTime(now);
    return now;
}

export function useTerminationWindowClock(): void {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setTimeout", "clearTimeout", "setImmediate", "clearImmediate", "hrtime", "performance"] });
    setWindowClock(FIXTURE_TIME);
}

type ClientArgs = ConstructorParameters<typeof ClientService>;

interface TerminationWindowServiceOptions {
    automationRecords?: AgentAutomationRecordStoreService;
}

function makeTerminationWindowClientService(
    db: IntegrityPrisma,
    link: ServiceRecordLinkService,
    lifecycle: ServiceRecordLifecycleService,
    branchLock: MessageAutomationBranchLockService,
    trim: ServiceRecordEndDateChangeService,
    endDateChange: ClientEndDateChangeService,
    options: TerminationWindowServiceOptions,
) {
    const repository = new SbClientRepository(db.service);
    const createClient = new CreateClientUsecase(repository, calendarStub);
    const updateClient = new UpdateClientUsecase(repository, calendarStub);
    const findClient = new FindClientByIdUsecase(repository);
    const systemRepo = new SbSystemSettingRepository(db.service);
    const intent = new MessageAutomationIntentService(
        db.service, {} as ConstructorParameters<typeof MessageAutomationIntentService>[1], link,
        {} as ConstructorParameters<typeof MessageAutomationIntentService>[3],
    );
    const clients = new ClientService(
        /* 0 create */ createClient,
        /* 1 find by ID */ findClient,
        /* 2 list */ {} as ClientArgs[2],
        /* 3 paginated list */ {} as ClientArgs[3],
        /* 4 update */ updateClient,
        /* 5 delete */ {} as ClientArgs[5],
        /* 6 Prisma */ db.service,
        /* 7 repository */ repository,
        /* 8 system settings */ new SystemSettingService(new GetSettingUsecase(systemRepo), new UpdateSettingUsecase(systemRepo)),
        /* 9 document snapshot */ {} as ClientArgs[9],
        /* 10 message automation intent */ intent,
        /* 11 holiday calendar */ calendarStub,
        /* 12 trigger dispatch */ undefined,
        /* 13 record links */ link,
        /* 14 record lifecycle */ lifecycle,
        /* 15 config */ undefined,
        /* 16 mirrored documents */ undefined,
        /* 17 automation impact */ undefined,
        /* 18 agent automation record store */ options.automationRecords,
        /* 19 branch lock */ branchLock,
        /* 20 record start-date change */ new ServiceRecordStartDateChangeService(),
        /* 21 client notes */ undefined,
        /* 22 admin audit */ undefined,
        /* 23 record end-date change */ trim,
        /* 24 client end-date change */ endDateChange,
    );
    return { clients, repository, createClient, updateClient, findClient, intent };
}

export function makeTerminationWindowServices(db: IntegrityPrisma, options: TerminationWindowServiceOptions = {}) {
    const { service } = db;
    const tokens = new ServiceRecordTokenService(service);
    const lifecycle = new ServiceRecordLifecycleService(service, calendarStub);
    const branchLock = new MessageAutomationBranchLockService(service);
    const activation = new MessageAutomationActivationService(service, branchLock, new AdminAuditEventWriter(service));
    const link = new ServiceRecordLinkService(
        service, tokens, new ConfigService(),
        new SbMessageTriggerJobRepository(service), new SbMessageLogRepository(service),
        new SbMessageTriggerRuleBranchOverrideRepository(service), new MessageTemplateAutomationLockService(service),
        lifecycle, branchLock, activation,
    );
    const editRepository = new ServiceRecordEditRepository(service);
    const endDateChange = new ClientEndDateChangeService(calendarStub, editRepository);
    const trim = new ServiceRecordEndDateChangeService(endDateChange, editRepository);
    const clientServices = makeTerminationWindowClientService(db, link, lifecycle, branchLock, trim, endDateChange, options);
    const entry = new ServiceRecordEntryService(service, tokens, lifecycle, calendarStub);
    const store = new ClientTerminationSettleStore(service);
    const settle = new ClientTerminationSettleService(store, endDateChange, calendarStub, trim, lifecycle, branchLock, link);
    return { ...clientServices, entry, tokens, lifecycle, branchLock, link, editRepository, endDateChange, trim, store, settle };
}

type TerminationWindowServices = ReturnType<typeof makeTerminationWindowServices>;

export function makeTerminationWindowAgentProvider(
    db: IntegrityPrisma,
    services: TerminationWindowServices,
    options: TerminationWindowServiceOptions & { automationImpact?: ClientAutomationImpactPort } = {},
): ClientWriteAgentCapabilitiesProvider {
    return new ClientWriteAgentCapabilitiesProvider(
        /* 0 create */ services.createClient,
        /* 1 update */ services.updateClient,
        /* 2 find by ID */ services.findClient,
        /* 3 repository */ services.repository,
        /* 4 Prisma */ db.service,
        /* 5 record lifecycle */ services.lifecycle,
        /* 6 holiday calendar */ calendarStub,
        /* 7 voucher selection */ undefined,
        /* 8 trigger dispatch */ undefined,
        /* 9 message automation intent */ services.intent,
        /* 10 automation impact */ options.automationImpact,
        /* 11 agent automation record store */ options.automationRecords,
        /* 12 record links */ services.link,
        /* 13 branch lock */ services.branchLock,
        /* 14 client notes */ undefined,
        /* 15 config */ undefined,
        /* 16 client service */ services.clients,
        /* 17 client end-date change */ services.endDateChange,
    );
}

type FixtureOptions = {
    submittedSessions?: 0 | 1 | 6;
    household?: "SINGLETON" | "TWINS";
};

export function makeTerminationWindowFixtures(db: IntegrityPrisma, options: TerminationWindowServiceOptions = {}) {
    const services = makeTerminationWindowServices(db, options);
    const { raw } = db;
    const tracker = new RowTracker();
    const branches: { branchId: string; babyBound: boolean }[] = [];
    const voucherPriceIds: number[] = [];

    async function create({ submittedSessions = 0, household }: FixtureOptions = {}) {
        setWindowClock(FIXTURE_TIME);
        // The baby, slot and assignment history is guarded against DELETE.
        // Keep the entire branch out of the tracker that cleanup sweeps.
        const rows = household ? new RowTracker() : tracker;
        const { id: branchId } = await createBranch(raw, rows);
        branches.push({ branchId, babyBound: household !== undefined });
        const actor = await createUser(raw, rows, {}, { membership: { branchId } });
        const employee = await createEmployee(raw, rows, { branchId });
        if (household === "SINGLETON") {
            // Migrations create the price table. The scalar replacement planner
            // needs a catalog entry even when replacement leaves pricing alone.
            const price = await raw.voucher_price_info.create({
                data: {
                    year: 2026, type: SINGLETON_CODE, duration: BigInt(UNCUT_PRICING.duration),
                    fullPrice: UNCUT_PRICING.fullPrice, grant: UNCUT_PRICING.grant, actualPrice: UNCUT_PRICING.actualPrice,
                },
            });
            voucherPriceIds.push(price.id);
        }
        const client = await createClient(raw, rows, {
            branchId, ...STORED_PERIOD, ...UNCUT_PRICING, ...EMPTY_ORIGINALS,
            serviceStatus: "active", bookingConfirmedAt: dbDate("2026-11-30"),
            allowSaturdayService: false, allowSundayService: false, allowHolidayService: false,
            ...(household && {
                fetalType: household, fetalConfirmation: "CONFIRMED", voucherClient: true,
                type: household === "SINGLETON" ? SINGLETON_CODE : "B통합2형",
            }),
        });
        const scope = { branchId, clientId: client.id };
        const schedule = await createEmployeeSchedule(raw, rows, {
            clientId: client.id, primaryEmployeeId: employee.id,
        }, { branchId, ...STORED_PERIOD });
        const scheduleScope = { ...scope, scheduleId: schedule.id };

        const babies = [];
        if (household) {
            // The allocation writer defaults effectiveFrom to PostgreSQL's
            // clock. Seed the old owner at fixture time so a frozen close can
            // satisfy endedAt >= effectiveFrom on any CI date.
            const slot = await raw.service_record_team_slot.create({
                data: { ...scheduleScope, slot: 0, employeeId: employee.id },
            });
            for (let ordinal = 1; ordinal <= (household === "TWINS" ? 2 : 1); ordinal += 1) {
                const baby = await raw.client_baby.create({
                    data: { ...scope, ordinal, createdAt: new Date() },
                });
                await raw.service_record_baby_assignment.create({
                    data: {
                        ...scheduleScope, babyId: baby.id, teamSlotId: slot.id, employeeId: employee.id,
                        effectiveFrom: new Date(), activeOwner: true, endedAt: null,
                    },
                });
                babies.push(baby);
            }
        }

        if (household === "TWINS") {
            // The single-case lifecycle API deliberately refuses an ambiguous household.
            await services.lifecycle.ensureAllForClient(client.id, undefined, builtinCalendar);
        } else {
            await services.lifecycle.ensureForClient(client.id, undefined, builtinCalendar);
        }

        const linkParams = (caseId?: string) => ({
            branchId, scheduleId: schedule.id, employeeId: employee.id,
            expectedPhone: employee.phone, expiresAt: new Date(TOKEN_EXPIRES_AT), serviceRecordCaseId: caseId,
        });
        const records = [];
        for (const babyId of household ? babies.map(({ id }) => id) : [null]) {
            const record = await raw.service_record_case.findFirstOrThrow({ where: { ...scope, babyId } });
            // Pass the explicit case for each baby. The twins share one provider,
            // but the link, verified session and writes are scoped to each case.
            const { linkToken } = await services.tokens.issueLink(linkParams(babyId ? record.id : undefined));
            const verified = await services.tokens.verifyPhoneAndMintAccess(linkToken, employee.phone);
            if (!verified.ok) throw new Error(`Fixture phone verification failed for record case ${record.id}`);
            const resolveAccess = () => services.tokens.resolveAccess(verified.accessToken);
            const ctx = await resolveAccess();
            if (!ctx) throw new Error(`Fixture access did not resolve for record case ${record.id}`);
            records.push({ record, ctx, resolveAccess });
        }
        const [primary, sibling] = records;
        if (!primary) throw new Error("Fixture did not create a primary record case");

        await tenantContextStore.run({ origin: "http", branchId }, () => services.entry.saveHeader(primary.ctx, {
            momName: "QA 산모", momBirth: "1990-01-01", babyName: "QA 아기", babyBirth: "2026-11-28",
            deliveryType: "natural", babyWeight: "3.2",
        }));
        for (const [index, date] of SERVICE_DATES.slice(0, submittedSessions).entries()) {
            await submit(primary.ctx, index + 1, date, `${date}T11:00:00.000Z`);
        }
        return {
            ...scope, scope, actorUserId: actor.id, client, employee, schedule, primary, sibling, babies,
            tokenParams: linkParams(household ? primary.record.id : undefined),
            createReplacementEmployee: () => createEmployee(raw, rows, { branchId }),
            createServiceEndJob: async () => {
                const rule = await createMessageTriggerRule(raw, rows, {
                    branchId, eventType: MessageTriggerEventType.SERVICE_END,
                    recipientType: MessageTriggerRecipientType.CLIENT, templateKey: MessageTriggerTemplateKey.SERVICE_END_REMINDER,
                });
                return createMessageTriggerJob(raw, rows, { ruleId: rule.id }, {
                    ...scope, employeeScheduleId: null, status: "pending", templateKey: MessageTriggerTemplateKey.SERVICE_END_REMINDER,
                });
            },
        };
    }

    async function submit(ctx: ServiceRecordTokenContext, sessionIndex: number, serviceDate: string, instant: string) {
        setWindowClock(instant);
        return tenantContextStore.run({ origin: "http", branchId: ctx.branchId }, () =>
            services.entry.upsertSession(ctx, sessionIndex, {
                serviceDate: dbDate(serviceDate).toISOString(), answers: {}, paymentConfirmed: true,
                momApproval: "approved", clientSignature: "data:image/png;base64,aGVsbG8=",
            }, true));
    }

    async function cleanup(): Promise<void> {
        for (const { branchId, babyBound } of branches) {
            await raw.service_record_token.deleteMany({ where: { branchId } });
            await raw.message_trigger_job.deleteMany({ where: { branchId } });
            if (babyBound) continue;
            await raw.service_record_day.deleteMany({ where: { branchId } });
            await raw.service_record_case.deleteMany({ where: { branchId } });
        }
        if (voucherPriceIds.length) {
            await raw.voucher_price_info.deleteMany({ where: { id: { in: voucherPriceIds } } });
        }
        await tracker.cleanup(raw);
    }

    return { ...services, create, submit, cleanup };
}

export type TerminationWindowFixture = Awaited<ReturnType<ReturnType<typeof makeTerminationWindowFixtures>["create"]>>;

export const readClient = (db: IntegrityPrisma, f: TerminationWindowFixture) => db.raw.client.findUniqueOrThrow({
    where: { id: f.clientId, branchId: f.branchId },
});

export const readCase = (db: IntegrityPrisma, f: TerminationWindowFixture, id = f.primary.record.id) => db.raw.service_record_case.findUniqueOrThrow({
    where: { ...f.scope, id },
    select: { requiredSessionCount: true, currentRevisionId: true, startDate: true, endDate: true },
});

export const readMarkers = (db: IntegrityPrisma, f: TerminationWindowFixture) => db.raw.admin_audit_event.findMany({
    where: {
        branchId: f.branchId, tenantId: f.branchId, targetType: "client", targetId: String(f.clientId),
        action: { in: [REQUESTED, SETTLED, SKIPPED, SETTLE_FAILED] },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
});

export async function press(
    db: IntegrityPrisma,
    fixtures: Pick<TerminationWindowServices, "clients">,
    f: TerminationWindowFixture,
    instant: string = WINDOW_TIME.press,
) {
    const now = setWindowClock(instant);
    await fixtures.clients.update(f.branchId, f.clientId, {
        serviceStatus: "terminated", confirmTermination: true, actorUserId: f.actorUserId,
    });
    const requested = (await readMarkers(db, f)).filter(row => row.action === REQUESTED && +row.createdAt === +now);
    expect(requested).toMatchObject([{
        action: REQUESTED, correlationId: null, createdAt: now, outcome: "requested", actorUserId: f.actorUserId,
    }]);
    return requested[0]!;
}

export function settleWindow(
    fixtures: Pick<TerminationWindowServices, "settle">,
    f: TerminationWindowFixture,
    instant: string = WINDOW_TIME.settle,
) {
    return fixtures.settle.settleClient(f.scope, setWindowClock(instant));
}

export async function expectTokenClosed(
    db: IntegrityPrisma,
    f: TerminationWindowFixture,
    closedAt: Date,
    tokenId = f.primary.ctx.tokenId,
): Promise<void> {
    const row = await db.raw.service_record_token.findUniqueOrThrow({
        where: { branchId: f.branchId, scheduleId: f.schedule.id, id: tokenId },
        select: { active: true, revokedAt: true, accessTokenHash: true, verifiedAt: true },
    });
    expect({
        active: row.active, revokedAt: row.revokedAt, hasAccessHash: row.accessTokenHash !== null, verifiedAt: row.verifiedAt,
    }).toEqual({
        active: false, revokedAt: closedAt, hasAccessHash: false, verifiedAt: null,
    });
}

export function readOwners(db: IntegrityPrisma, f: TerminationWindowFixture) {
    return db.raw.service_record_baby_assignment.findMany({
        where: { ...f.scope, scheduleId: f.schedule.id },
        orderBy: { babyId: "asc" },
        select: { id: true, babyId: true, teamSlotId: true, employeeId: true, activeOwner: true, endedAt: true },
    });
}

export async function expectOwnersClosed(
    db: IntegrityPrisma,
    f: TerminationWindowFixture,
    before: Awaited<ReturnType<typeof readOwners>>,
    closedAt: Date,
): Promise<void> {
    expect(await readOwners(db, f)).toEqual(before.map(owner => ({
        ...owner, activeOwner: null, endedAt: closedAt,
    })));
}

export async function expectS1(db: IntegrityPrisma, f: TerminationWindowFixture): Promise<void> {
    expect(await readClient(db, f)).toMatchObject(S1_CLIENT);
    expect(await readCase(db, f)).toMatchObject({ requiredSessionCount: 6, endDate: dbDate(EDITED_END), currentRevisionId: null });
}
