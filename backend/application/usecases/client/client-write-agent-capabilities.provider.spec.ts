import { Prisma } from "@prisma/client";
import { ConflictException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PROBLEM_CATALOG } from "@babyjamjam/shared/errors/problem-details";

import { ActionCoordinatorService, AgentActionCertainFailureError } from "application/agent/action-coordinator.service";
import { createAgentAutomationQuestion } from "application/agent/agent-automation-question";
import type { AgentAutomationRecordStoreService, AgentAutomationTaskMutation } from "application/agent/agent-automation-record-store.service";
import type { AgentContext } from "application/agent/agent-context";
import { ClientNoteService } from "application/services/client-note.service";
import { clientAgentTargetVersion } from "./client-agent-target";
import { CreateClientUsecase } from "./create-client.usecase";
import { ClientTargetVersionMismatchError, UpdateClientUsecase } from "./update-client.usecase";
import { ClientWriteAgentCapabilitiesProvider } from "./client-write-agent-capabilities.provider";
import { createKrBusinessDayCalendar, KOREAN_HOLIDAY_CALENDAR, KR_BUILTIN_CALENDAR } from "domain/utils/business-days";
import { createHolidayCalendarStub } from "../../../test/utils/holiday-calendar.stub";
import { MockClientRepository } from "../../../test/utils";
import { cutClientEntity } from "../../../test/utils/session-cut-fixture";
import { lockServiceRecordWriteSet } from "application/policies/service-record-write-lock.policy";

jest.mock("application/policies/service-record-write-lock.policy", () => ({
    ...jest.requireActual("application/policies/service-record-write-lock.policy"),
    lockServiceRecordWriteSet: jest.fn().mockResolvedValue({ scheduleIds: [], employeeIds: [] }),
}));

describe("ClientWriteAgentCapabilitiesProvider", () => {
    function setup(holidayCalendar = createHolidayCalendarStub(), options: {
        withoutClientService?: boolean;
        automationImpact?: unknown;
        automationRecords?: unknown;
    } = {}) {
        const createClient = { execute: jest.fn().mockResolvedValue({ id: 1, name: "홍길동" }) };
        const updateClient = {
            execute: jest.fn().mockResolvedValue({ id: 1, name: "홍길동" }),
            executeApprovedTarget: jest.fn().mockResolvedValue({ id: 1, name: "홍길동" }),
        };
        const existingClient = {
            id: 1,
            name: "홍길동",
            startDate: new Date("2024-01-01T00:00:00.000Z"),
            endDate: new Date("2024-06-01T00:00:00.000Z"),
            duration: 10,
            voucherClient: true,
            type: "standard",
            fullPrice: "100000",
            grant: "50000",
            actualPrice: "50000",
            serviceStatus: "active",
            bookingConfirmedAt: new Date("2024-01-01"),
            areaId: "global",
        };
        const findClient = { execute: jest.fn().mockResolvedValue(existingClient) };
        const clientRepository = {
            findByPhone: jest.fn().mockResolvedValue(null),
            findByIdForUpdate: jest.fn().mockResolvedValue(existingClient),
        };
        const transaction = {
            client: { findFirst: jest.fn().mockResolvedValue({ id: 1, createdAt: new Date("2024-01-01") }) },
            employee_schedule: {
                findMany: jest.fn().mockResolvedValue([{ id: 18, primaryEmployeeId: 2, secondaryEmployeeId: null }]),
            },
            agent_action: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
        };
        const clientService = {
            terminateInTransaction: jest.fn().mockResolvedValue({ alreadyTerminated: false }),
            resolvePendingTerminationInTransaction: jest.fn().mockResolvedValue(true),
        };
        const endDateChangeService = { previewTermination: jest.fn() };
        const serviceRecordLifecycle = {
            validatePeriodChange: jest.fn().mockResolvedValue(undefined),
            ensureAllForClient: jest.fn().mockResolvedValue([]),
        };
        const triggerService = {
            syncEmployeeAssignmentRulesForClient: jest.fn().mockResolvedValue(undefined),
            syncClientRulesForClient: jest.fn().mockResolvedValue(undefined),
        };
        const messageAutomationIntentService = {
            persistScheduleIntent: jest.fn().mockResolvedValue(undefined),
        };
        const voucherServiceSelection = {
            execute: jest.fn().mockResolvedValue({
                type: "A통합1형",
                duration: 35,
                fullPrice: "3500000",
                grant: "2400000",
                actualPrice: "1100000",
            }),
        };
        const prisma = {
            $transaction: jest.fn(async (operation: (tx: typeof transaction) => Promise<unknown>) => operation(transaction)),
            agent_action: transaction.agent_action,
            area: { findFirst: jest.fn().mockResolvedValue({ id: "global" }) },
            employee_schedule: { findMany: jest.fn().mockResolvedValue([]) },
        };
        const serviceRecordLinkService = {
            scheduleForServiceStart: jest.fn().mockResolvedValue(true),
            recordClientTransitionInTransaction: jest.fn().mockResolvedValue(undefined),
            recheckClientRecovery: jest.fn().mockResolvedValue(undefined),
        };
        const provider = new ClientWriteAgentCapabilitiesProvider(
            createClient as never,
            updateClient as never,
            findClient as never,
            clientRepository as never,
            prisma as never,
            serviceRecordLifecycle as never,
            holidayCalendar, voucherServiceSelection as never,
            triggerService as never,
            messageAutomationIntentService as never,
            options.automationImpact as never,
            options.automationRecords as never,
            serviceRecordLinkService as never,
            undefined,
            undefined,
            undefined,
            options.withoutClientService ? undefined : clientService as never,
            endDateChangeService as never,
        );
        return {
            holidayCalendar,
            createClient,
            updateClient,
            findClient,
            clientRepository,
            clientService,
            endDateChangeService,
            existingClient,
            prisma,
            transaction,
            serviceRecordLifecycle,
            voucherServiceSelection,
            triggerService,
            messageAutomationIntentService,
            serviceRecordLinkService,
            capabilities: provider.getCapabilities(),
        };
    }

    describe("terminating an existing client", () => {
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;
        const scope = { branchId: "branch-a", clientId: 1 };
        const input = { id: 1, serviceStatus: "terminated" };
        const mixed = "중단은 다른 수정과 함께 저장할 수 없어요. 다른 수정을 먼저 저장한 뒤 중단해 주세요.";
        const result = { id: 1, name: "홍길동", status: "updated" };
        const estimate = {
            state: "estimate",
            recordWindowClosesAt: "2026-12-17T15:00:00.000Z",
            endDate: { estimate: "2026-12-16", basis: "SETTLE" },
            sessionCount: { estimate: 5 },
        };
        const lock = jest.mocked(lockServiceRecordWriteSet);
        const capability = (fixture: ReturnType<typeof setup>, name = "clients.update") =>
            fixture.capabilities.find((entry) => entry.meta.name === name)!;

        beforeEach(() => lock.mockClear());

        function arrangeTask(kind: "create" | "update" = "update") {
            const impact = {
                availability: "none", effects: [], complete: true,
                clientIdentity: kind === "create" ? null : "1".repeat(64), sourceGuard: "f".repeat(64),
                affectedJobs: kind === "create" ? [] : [{ id: "00000000-0000-4000-8000-000000000001", version: "a".repeat(64) }],
            };
            const automationImpact = {
                planClientWrite: jest.fn().mockResolvedValue(impact),
                planClientWriteInTransaction: jest.fn().mockResolvedValue(impact),
            };
            const prepared = jest.fn();
            const staged = jest.fn();
            const automationRecords = {
                runTaskMutation: jest.fn(async (
                    _context: unknown,
                    _artifact: unknown,
                    prepare: (tx: ReturnType<typeof setup>["transaction"]) => Promise<AgentAutomationTaskMutation>,
                    stage: (tx: ReturnType<typeof setup>["transaction"], batch: { authorities: []; coverages: [] }) => Promise<void>,
                ) => {
                    const transaction = fixture.transaction;
                    const mutation = await prepare(transaction);
                    prepared(mutation);
                    await stage(transaction, { authorities: [], coverages: [] });
                    staged();
                    return { result: mutation.result };
                }),
            };
            const fixture = setup(createHolidayCalendarStub(), { automationImpact, automationRecords });
            const version = clientAgentTargetVersion(fixture.existingClient as never);
            const taskContext = {
                ...context,
                taskAutomation: {
                    capability: `clients.${kind}`, taskId: "task-a", branchId: scope.branchId,
                    targetClientId: kind === "update" ? scope.clientId : null, targetVersion: version, impact,
                    consent: { choice: "no", binding: null }, noSend: false,
                },
            } as unknown as AgentContext;
            return { fixture, taskContext, version, impact, automationImpact, prepared, staged };
        }

        it("reviews the status-only proposal with the caller's estimate, and falls back when preview fails", async () => {
            const fixture = setup();
            const update = capability(fixture);
            fixture.endDateChangeService.previewTermination.mockResolvedValueOnce(estimate).mockRejectedValueOnce(new Error("preview unavailable"));

            const inspection = await update.inspect!(context, input);
            expect(inspection).toMatchObject({
                title: "산모 홍길동(#1)의 서비스를 중단할까요?",
                targetSnapshot: { id: 1, name: "홍길동", serviceStatus: "active" },
                targetVersion: clientAgentTargetVersion(fixture.existingClient as never),
                summary: expect.stringContaining("지금 기준 예상: 종료일 2026-12-16, 일수 5일"),
            });
            expect(inspection.summary).toContain("오늘 23:59까지: 담당 제공인력이 오늘까지의 제공기록지를 제출할 수 있어요.");
            expect(fixture.endDateChangeService.previewTermination).toHaveBeenCalledWith(
                scope.branchId, scope.clientId, { actorUserId: "user-a", now: expect.any(Date) },
            );

            const fallback = await update.inspect!(context, input);
            expect(fallback.title).toBe(inspection.title);
            expect(fallback.summary).toBe(inspection.summary!.split("\n")
                .filter((line) => !line.startsWith("오늘 23:59까지") && !line.startsWith("지금 기준 예상")).join("\n"));
        });

        it.each(["inspect", "execute", "executeApprovedTarget"] as const)("rejects mixed termination in %s before any other lookup or write", async (entry) => {
            const fixture = setup();
            const update = capability(fixture);
            const invalid = { ...input, name: "다른 이름" };
            const rejected = entry === "executeApprovedTarget"
                ? update.executeApprovedTarget!(context, invalid, "approved-target")
                : update[entry]!(context, invalid);

            await expect(rejected).rejects.toBeInstanceOf(AgentActionCertainFailureError);
            await expect(rejected).rejects.toThrow(mixed);
            expect(fixture.findClient.execute).toHaveBeenCalledTimes(1);
            expect(fixture.endDateChangeService.previewTermination).not.toHaveBeenCalled();
            expect(fixture.serviceRecordLifecycle.validatePeriodChange).not.toHaveBeenCalled();
            expect(fixture.prisma.$transaction).not.toHaveBeenCalled();
        });

        it("counts a raw requested key even if the schema strips it", async () => {
            const fixture = setup();
            await expect(capability(fixture).inspect!(context, { ...input, unexpectedField: null })).rejects.toThrow(mixed);
        });

        it("keeps the ordinary proposal and approved write for an already terminated client", async () => {
            const fixture = setup();
            fixture.existingClient.serviceStatus = "terminated";
            const update = capability(fixture);
            const changes = { ...input, name: "다른 이름" };
            const version = clientAgentTargetVersion(fixture.existingClient as never);

            await expect(update.inspect!(context, changes)).resolves.toEqual({
                targetVersion: version,
                targetSnapshot: { id: 1, name: "홍길동", serviceStatus: "terminated" },
                summary: "홍길동 고객의 name, serviceStatus 항목을 변경합니다.",
            });
            await update.executeApprovedTarget!(context, changes, version);
            expect(fixture.updateClient.executeApprovedTarget).toHaveBeenCalledTimes(1);
            expect(fixture.endDateChangeService.previewTermination).not.toHaveBeenCalled();
            expect(fixture.clientService.terminateInTransaction).not.toHaveBeenCalled();
        });

        it("keeps the canonical status-only input free of derived client edits", async () => {
            const fixture = setup();
            const proposed = { ...input, targetVersion: "approved-target" };
            await expect(capability(fixture).canonicalizeInput!(context, proposed)).resolves.toStrictEqual(proposed);
        });

        it("locks the write set, presses with the approved version, records the effect and syncs rules after commit", async () => {
            const fixture = setup();
            const { clientService, clientRepository, transaction, serviceRecordLifecycle, serviceRecordLinkService, triggerService } = fixture;
            const committed = jest.fn();
            fixture.prisma.$transaction.mockImplementationOnce(async (operation) => {
                const output = await operation(transaction);
                committed();
                return output;
            });

            await expect(capability(fixture).executeApprovedTarget!(context, input, "approved-target")).resolves.toEqual(result);

            expect(transaction.employee_schedule.findMany).toHaveBeenCalledWith({
                where: scope, select: { id: true, primaryEmployeeId: true, secondaryEmployeeId: true }, orderBy: { id: "asc" },
            });
            expect(lock).toHaveBeenCalledWith(transaction, { ...scope, expectedScheduleIds: [18], scheduleIds: [18], employeeIds: [2, null] });
            expect(clientService.terminateInTransaction).toHaveBeenCalledWith(
                transaction, scope, { userId: "user-a" }, expect.any(Date), { expectedClientVersion: "approved-target" },
            );
            expect(lock.mock.invocationCallOrder[0]).toBeLessThan(clientService.terminateInTransaction.mock.invocationCallOrder[0]!);
            expect(transaction.agent_action.updateMany).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({ effectReceipt: expect.objectContaining({ result }) }),
            }));
            expect(transaction.agent_action.updateMany.mock.invocationCallOrder[0]).toBeLessThan(committed.mock.invocationCallOrder[0]!);
            expect(triggerService.syncClientRulesForClient).toHaveBeenCalledWith(scope.branchId, scope.clientId, false);
            expect(committed.mock.invocationCallOrder[0]).toBeLessThan(triggerService.syncClientRulesForClient.mock.invocationCallOrder[0]!);
            expect(triggerService.syncEmployeeAssignmentRulesForClient).not.toHaveBeenCalled();
            expect(fixture.updateClient.executeApprovedTarget).not.toHaveBeenCalled();
            expect(clientRepository.findByIdForUpdate).not.toHaveBeenCalled();
            expect(serviceRecordLifecycle.validatePeriodChange).not.toHaveBeenCalled();
            expect(serviceRecordLifecycle.ensureAllForClient).not.toHaveBeenCalled();
            expect(serviceRecordLinkService.recordClientTransitionInTransaction).not.toHaveBeenCalled();
        });

        it.each([
            ["a stale client version", () => { throw new ClientTargetVersionMismatchError(); }, "Client changed after approval"],
            ["the defensive already terminated response", () => ({ alreadyTerminated: true }), "이미 중단된 고객이에요."],
        ] as const)("rejects %s without recording an effect or syncing rules", async (_label, press, message) => {
            const fixture = setup();
            fixture.clientService.terminateInTransaction.mockImplementationOnce(async () => press());
            const rejected = capability(fixture).executeApprovedTarget!(context, input, "approved-target");

            await expect(rejected).rejects.toBeInstanceOf(AgentActionCertainFailureError);
            await expect(rejected).rejects.toThrow(message);
            expect(fixture.transaction.agent_action.updateMany).not.toHaveBeenCalled();
            expect(fixture.triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
            expect(fixture.updateClient.executeApprovedTarget).not.toHaveBeenCalled();
        });

        it("checks the task hash, locks the write set and presses with caller-owned jobs before staging", async () => {
            const { fixture, taskContext, version, automationImpact, impact, prepared, staged } = arrangeTask();
            const press = fixture.clientService.terminateInTransaction;

            await expect(capability(fixture).executeApprovedTarget!(taskContext, input, version)).resolves.toEqual(result);

            expect(automationImpact.planClientWriteInTransaction).toHaveBeenCalledTimes(1);
            expect(lock).toHaveBeenCalledWith(fixture.transaction, { ...scope, expectedScheduleIds: [18], scheduleIds: [18], employeeIds: [2, null] });
            expect(press).toHaveBeenCalledWith(
                fixture.transaction, scope, { userId: "user-a" }, expect.any(Date),
                { expectedClientVersion: version, messages: "caller" },
            );
            expect(automationImpact.planClientWriteInTransaction.mock.invocationCallOrder[0]).toBeLessThan(lock.mock.invocationCallOrder[0]!);
            expect(lock.mock.invocationCallOrder[0]).toBeLessThan(press.mock.invocationCallOrder[0]!);
            expect(press.mock.invocationCallOrder[0]).toBeLessThan(staged.mock.invocationCallOrder[0]!);
            expect(prepared).toHaveBeenCalledWith(expect.objectContaining({
                clientId: 1, result, affectedJobs: impact.affectedJobs, coverages: expect.any(Array),
            }));
            expect(fixture.updateClient.executeApprovedTarget).not.toHaveBeenCalled();
            expect(fixture.serviceRecordLifecycle.validatePeriodChange).not.toHaveBeenCalled();
            expect(fixture.serviceRecordLifecycle.ensureAllForClient).not.toHaveBeenCalled();
            expect(fixture.clientRepository.findByIdForUpdate).not.toHaveBeenCalled();
            expect(fixture.triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
        });

        it("refuses task termination before the write-set lock when the reviewed impact has changed", async () => {
            const { fixture, taskContext, version, automationImpact, impact, staged } = arrangeTask();
            automationImpact.planClientWriteInTransaction.mockResolvedValueOnce({ ...impact, sourceGuard: "b".repeat(64) });

            await expect(capability(fixture).executeApprovedTarget!(taskContext, input, version)).rejects.toThrow("Automation changed");
            expect(lock).not.toHaveBeenCalled();
            expect(fixture.clientService.terminateInTransaction).not.toHaveBeenCalled();
            expect(staged).not.toHaveBeenCalled();
        });

        it("does not stage changes when the core detects a stale task approval", async () => {
            const { fixture, taskContext, version, staged } = arrangeTask();
            fixture.clientService.terminateInTransaction.mockRejectedValueOnce(new ClientTargetVersionMismatchError());
            const rejected = capability(fixture).executeApprovedTarget!(taskContext, input, version);

            await expect(rejected).rejects.toBeInstanceOf(AgentActionCertainFailureError);
            await expect(rejected).rejects.toThrow("Client changed after approval");
            expect(staged).not.toHaveBeenCalled();
            expect(fixture.triggerService.syncClientRulesForClient).not.toHaveBeenCalled();
        });

        it.each(["create", "update"] as const)("passes serviceStatus to the %s planner at review and execution", async (kind) => {
            const { fixture, taskContext, version, automationImpact } = arrangeTask(kind);
            const write = capability(fixture, `clients.${kind}`);
            const request = kind === "create"
                ? { name: "홍길동", phone: "01012345678", serviceStatus: "waiting" }
                : { ...input, targetVersion: version };
            const planned = expect.objectContaining({
                kind, values: expect.objectContaining({ serviceStatus: request.serviceStatus }),
            });

            await write.planAutomationImpact!(taskContext, request, "task-a");
            if (kind === "create") await write.execute(taskContext, request);
            else await write.executeApprovedTarget!(taskContext, request, version);

            expect(automationImpact.planClientWrite).toHaveBeenCalledWith(scope.branchId, planned);
            expect(automationImpact.planClientWriteInTransaction).toHaveBeenCalledWith(fixture.transaction, scope.branchId, planned);
        });

        it.each(["terminated", "waiting"])("fails before any write to %s if ClientService is absent", async (serviceStatus) => {
            const fixture = setup(createHolidayCalendarStub(), { withoutClientService: true });
            if (serviceStatus === "waiting") fixture.existingClient.serviceStatus = "terminated";
            const rejected = capability(fixture).executeApprovedTarget!(context, { ...input, serviceStatus }, "approved-target");

            await expect(rejected).rejects.toBeInstanceOf(AgentActionCertainFailureError);
            expect(lock).not.toHaveBeenCalled();
            expect(fixture.updateClient.executeApprovedTarget).not.toHaveBeenCalled();
            expect(fixture.transaction.agent_action.updateMany).not.toHaveBeenCalled();
        });
    });

    describe("creating a client as terminated", () => {
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;
        const input = { name: "테스트 고객", phone: "01012345678", serviceStatus: "terminated" };
        const detail = PROBLEM_CATALOG.CLIENT_SERVICE_STATUS_INVALID.detail["ko-KR"];

        function arrange() {
            const fixture = setup();
            const repository = new MockClientRepository();
            const usecase = new CreateClientUsecase(repository, fixture.holidayCalendar);
            fixture.createClient.execute.mockImplementation(usecase.execute.bind(usecase));
            return fixture;
        }

        it("reports a certain failure for ordinary creation without writing a receipt", async () => {
            const fixture = arrange();
            const create = fixture.capabilities.find(({ meta }) => meta.name === "clients.create")!;

            const result = create.execute(context, input);

            await expect(result).rejects.toBeInstanceOf(AgentActionCertainFailureError);
            await expect(result).rejects.toHaveProperty("message", detail);
            expect(fixture.createClient.execute).toHaveBeenCalledTimes(1);
            expect(fixture.serviceRecordLifecycle.ensureAllForClient).not.toHaveBeenCalled();
            expect(fixture.transaction.agent_action.updateMany).not.toHaveBeenCalled();
        });

        it("reports a certain failure for task-origin creation without staging side effects", async () => {
            const fixture = arrange();
            const impact = {
                availability: "none", effects: [], complete: true,
                clientIdentity: null, sourceGuard: "f".repeat(64), affectedJobs: [],
            };
            const stage = jest.fn();
            const records = {
                runTaskMutation: jest.fn(async (
                    _context: unknown,
                    _artifact: unknown,
                    prepare: (tx: typeof fixture.transaction) => Promise<unknown>,
                ) => {
                    await prepare(fixture.transaction);
                    stage();
                }),
            };
            const provider = new ClientWriteAgentCapabilitiesProvider(
                fixture.createClient as never, fixture.updateClient as never, fixture.findClient as never,
                fixture.clientRepository as never, fixture.prisma as never, fixture.serviceRecordLifecycle as never,
                fixture.holidayCalendar, undefined, undefined, fixture.messageAutomationIntentService as never,
                { planClientWriteInTransaction: jest.fn().mockResolvedValue(impact) } as never, records as never,
            );
            const create = provider.getCapabilities().find(({ meta }) => meta.name === "clients.create")!;

            const result = create.execute({
                ...context,
                taskAutomation: {
                    capability: "clients.create", taskId: "task-a", branchId: "branch-a", targetClientId: null,
                    impact, consent: { choice: "no", binding: null }, noSend: false,
                },
            } as never, input);

            await expect(result).rejects.toBeInstanceOf(AgentActionCertainFailureError);
            await expect(result).rejects.toHaveProperty("message", detail);
            expect(records.runTaskMutation).toHaveBeenCalledTimes(1);
            expect(fixture.createClient.execute).toHaveBeenCalledWith(
                "branch-a", expect.objectContaining({ serviceStatus: "terminated" }),
                fixture.transaction, expect.any(Object),
            );
            expect(fixture.serviceRecordLifecycle.ensureAllForClient).not.toHaveBeenCalled();
            expect(stage).not.toHaveBeenCalled();
            expect(fixture.transaction.agent_action.updateMany).not.toHaveBeenCalled();
        });
    });

    describe("contract info changes", () => {
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;
        const input = { id: 1, name: "새 이름" };
        const paths = ["execute", "executeApprovedTarget", "task mutation"] as const;

        function arrange(clientNoteService?: ClientNoteService) {
            const fixture = setup();
            const row = {
                ...fixture.existingClient,
                duration: 20, voucherClient: false, fullPrice: "1000000", grant: "0", actualPrice: "1000000",
            };
            const transaction = Object.assign(fixture.transaction, {
                client: {
                    findUnique: jest.fn(async () => ({ ...row })),
                    findFirst: jest.fn().mockResolvedValue({ id: 1, createdAt: new Date("2026-01-01") }),
                },
                eformsign_doc: { findMany: jest.fn().mockResolvedValue([{
                    clientId: 1, documentId: "doc-a", statusType: "003", documentKind: "contract",
                    voidedAt: null, permanentPurgeRequestedAt: null,
                }]) },
            });
            const commit = jest.fn();
            fixture.prisma.$transaction.mockImplementation(async (work) => {
                const result = await work(transaction);
                commit();
                return result;
            });
            fixture.findClient.execute.mockResolvedValue({ ...row });
            fixture.updateClient.execute.mockImplementation(async () => {
                row.name = input.name;
                return { ...row };
            });
            fixture.updateClient.executeApprovedTarget.mockImplementation(fixture.updateClient.execute);
            const finishSync = jest.fn();
            fixture.serviceRecordLifecycle.ensureAllForClient.mockImplementation(async () => {
                await Promise.resolve();
                finishSync();
                return [];
            });
            const impact = {
                availability: "none" as const, effects: [], grandfatheredEffects: [], complete: true, affectedJobs: [],
                clientIdentity: "1".repeat(64), sourceGuard: "2".repeat(64),
            };
            const automationRecords = {
                runTaskMutation: jest.fn(async (
                    _context: unknown,
                    _artifact: unknown,
                    prepare: Parameters<AgentAutomationRecordStoreService["runTaskMutation"]>[2],
                ) => {
                    const { result } = await prepare(transaction as never);
                    commit();
                    return { result };
                }),
            };
            const provider = new ClientWriteAgentCapabilitiesProvider(
                fixture.createClient as never, fixture.updateClient as never, fixture.findClient as never,
                fixture.clientRepository as never, fixture.prisma as never, fixture.serviceRecordLifecycle as never,
                fixture.holidayCalendar, undefined, undefined, undefined,
                { planClientWriteInTransaction: jest.fn().mockResolvedValue(impact) } as never,
                automationRecords as never, fixture.serviceRecordLinkService as never, undefined,
                clientNoteService, new ConfigService(),
            );
            const capabilities = provider.getCapabilities();
            const update = capabilities.find(({ meta }) => meta.name === "clients.update")!;
            const taskContext = (capability: "clients.create" | "clients.update"): AgentContext => ({
                ...context,
                taskAutomation: {
                    capability, taskId: "task-a", taskRevision: 1, version: 1,
                    actionId: context.actionId, sessionId: context.sessionId, userId: context.principal.userId,
                    branchId: context.principal.branchId, inputHash: "3".repeat(64),
                    targetClientId: capability === "clients.update" ? 1 : null,
                    targetVersion: capability === "clients.update" ? "approved-target" : null,
                    question: createAgentAutomationQuestion(impact),
                    impact, consent: { choice: "no", binding: null }, noSend: true,
                },
            });
            const runUpdate = (path: (typeof paths)[number]) => path === "execute"
                ? update.execute(context, input)
                : update.executeApprovedTarget!(path === "task mutation" ? taskContext("clients.update") : context, input, "approved-target");
            return { capabilities, commit, finishSync, row, runUpdate, serviceRecordLifecycle: fixture.serviceRecordLifecycle, taskContext, transaction };
        }

        function observeNotes() {
            const service = new ClientNoteService();
            const record = jest.spyOn(service, "recordContractInfoChangeInTransaction").mockResolvedValue(undefined);
            return { record, service };
        }

        it.each(paths)("%s records the old and new name after lifecycle sync in the write transaction", async (path) => {
            const { record, service } = observeNotes();
            const { commit, finishSync, runUpdate, transaction } = arrange(service);

            await runUpdate(path);

            expect(record).toHaveBeenCalledTimes(1);
            expect(record).toHaveBeenCalledWith(transaction, expect.objectContaining({
                branchId: "branch-a", clientId: 1, actorUserId: "user-a",
                before: expect.objectContaining({ name: "홍길동" }),
                after: expect.objectContaining({ name: "새 이름" }),
                latestContract: expect.objectContaining({ documentId: "doc-a", statusType: "003" }),
            }));
            expect(finishSync.mock.invocationCallOrder[0]).toBeLessThan(record.mock.invocationCallOrder[0]!);
            expect(record.mock.invocationCallOrder[0]).toBeLessThan(commit.mock.invocationCallOrder[0]!);
        });

        it("execute compares pre-update prices to the row after lifecycle cuts the days and prices", async () => {
            const { record, service } = observeNotes();
            const { row, runUpdate, serviceRecordLifecycle, transaction } = arrange(service);
            serviceRecordLifecycle.ensureAllForClient.mockImplementation(async () => {
                await Promise.resolve();
                Object.assign(row, { duration: 18, fullPrice: "900000", actualPrice: "900000" });
                return [];
            });

            await runUpdate("execute");

            expect(record).toHaveBeenCalledTimes(1);
            expect(record).toHaveBeenCalledWith(transaction, expect.objectContaining({
                before: expect.objectContaining({ duration: 20, fullPrice: "1000000", grant: "0", actualPrice: "1000000" }),
                after: expect.objectContaining({ duration: 18, fullPrice: "900000", grant: "0", actualPrice: "900000" }),
            }));
        });

        it("rejects the write transaction when recording the note fails", async () => {
            const { record, service } = observeNotes();
            const { commit, runUpdate } = arrange(service);
            const error = new Error("contract note write failed");
            record.mockRejectedValueOnce(error);

            await expect(runUpdate("executeApprovedTarget")).rejects.toBe(error);
            expect(commit).not.toHaveBeenCalled();
        });

        it("updates without the optional note service", async () => {
            const { runUpdate, transaction } = arrange();

            await expect(runUpdate("execute")).resolves.toEqual({ id: 1, name: "새 이름", status: "updated" });
            expect(transaction.eformsign_doc.findMany).not.toHaveBeenCalled();
        });

        it.each(["execute", "task mutation"] as const)("creates via %s without taking a contract snapshot or recording a note", async (path) => {
            const { record, service } = observeNotes();
            const { capabilities, taskContext, transaction } = arrange(service);
            const create = capabilities.find(({ meta }) => meta.name === "clients.create")!;

            await expect(create.execute(path === "execute" ? context : taskContext("clients.create"), {
                name: "새 고객", phone: "01012345678",
            })).resolves.toMatchObject({ status: "created" });

            expect(transaction.client.findUnique).not.toHaveBeenCalled();
            expect(record).not.toHaveBeenCalled();
        });
    });

    describe("session cut field lock", () => {
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko",
        } as const;
        const input = { id: 1, fullPrice: "950000" };

        function arrange() {
            const arranged = setup();
            const client = cutClientEntity();
            const repository = new MockClientRepository();
            repository.setData([client]);
            const write = jest.spyOn(repository, "update");
            const usecase = new UpdateClientUsecase(repository, arranged.holidayCalendar);
            arranged.findClient.execute.mockResolvedValue(client);
            arranged.clientRepository.findByIdForUpdate.mockResolvedValue(client);
            arranged.updateClient.execute.mockImplementation(usecase.execute.bind(usecase));
            arranged.updateClient.executeApprovedTarget.mockImplementation(usecase.executeApprovedTarget.bind(usecase));
            return { ...arranged, client, write, targetVersion: clientAgentTargetVersion(client) };
        }

        it.each(["execute", "executeApprovedTarget"] as const)("reports a certain failure through %s", async (entry) => {
            const { capabilities, client, write, targetVersion, transaction, serviceRecordLifecycle } = arrange();
            const update = capabilities.find(({ meta }) => meta.name === "clients.update")!;
            const result = entry === "execute"
                ? update.execute(context, input)
                : update.executeApprovedTarget!(context, input, targetVersion);
            await expect(result).rejects.toBeInstanceOf(AgentActionCertainFailureError);
            await expect(result).rejects.toThrow("회차 조정으로 바뀐 서비스 일수·금액은 바꿀 수 없어요.");
            expect(client).toMatchObject({ fullPrice: "900000", actualPrice: "900000", duration: 18 });
            expect(write).not.toHaveBeenCalled();
            expect(serviceRecordLifecycle.ensureAllForClient).not.toHaveBeenCalled();
            expect(transaction.agent_action.updateMany).not.toHaveBeenCalled();

            const action = {
                id: "action-a", ...context.principal, sessionId: context.sessionId, capability: update.meta.name,
                capabilityVersion: update.meta.version, risk: update.meta.risk, proposal: { input },
                proposalRevision: "revision-a", authorizationContext: {}, status: "proposed",
                expiresAt: new Date(Date.now() + 60_000),
                targetVersion: entry === "execute" ? null : targetVersion,
            };
            const actions = {
                findFirst: jest.fn(async () => ({ ...action })),
                updateMany: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
                    Object.assign(action, data);
                    return { count: 1 };
                }),
            };
            const sessions = { upsertActionResultMessage: jest.fn().mockResolvedValue(true) };
            const coordinator = new ActionCoordinatorService(
                { agent_action: actions } as never, { get: () => update } as never,
                { isCapabilityEnabled: async () => true } as never, undefined as never,
                sessions as never, undefined as never, undefined as never,
            );
            await expect(coordinator.approve(action.id, context.principal, action.proposalRevision)).rejects.toBeInstanceOf(ConflictException);
            expect(action).toMatchObject({ status: "failed", error: { code: "execution_failed" } });
            expect(sessions.upsertActionResultMessage).toHaveBeenCalledTimes(1);
        });

        it("reports a certain failure inside an approval-bound task without staging side effects", async () => {
            const arranged = arrange();
            const impact = {
                availability: "available", effects: [], complete: true,
                clientIdentity: "1".repeat(64), sourceGuard: "f".repeat(64), affectedJobs: [],
            };
            const stage = jest.fn();
            const records = {
                runTaskMutation: jest.fn(async (_context: unknown, _artifact: unknown, prepare: (tx: typeof arranged.transaction) => Promise<unknown>) => {
                    await prepare(arranged.transaction);
                    stage();
                }),
            };
            const provider = new ClientWriteAgentCapabilitiesProvider(
                arranged.createClient as never, arranged.updateClient as never, arranged.findClient as never,
                arranged.clientRepository as never, arranged.prisma as never, arranged.serviceRecordLifecycle as never,
                arranged.holidayCalendar, undefined, arranged.triggerService as never, arranged.messageAutomationIntentService as never,
                { planClientWriteInTransaction: jest.fn().mockResolvedValue(impact) } as never, records as never,
            );
            const update = provider.getCapabilities().find(({ meta }) => meta.name === "clients.update")!;
            const result = update.executeApprovedTarget!({
                ...context, actionId: "action-a",
                taskAutomation: {
                    capability: "clients.update", taskId: "task-a", branchId: "branch-a", targetClientId: 1,
                    targetVersion: arranged.targetVersion, impact, consent: { choice: "no", binding: null }, noSend: false,
                },
            } as never, input, arranged.targetVersion);
            await expect(result).rejects.toBeInstanceOf(AgentActionCertainFailureError);
            await expect(result).rejects.toThrow("회차 조정으로 바뀐 서비스 일수·금액은 바꿀 수 없어요.");
            expect(arranged.client).toMatchObject({ fullPrice: "900000", actualPrice: "900000", duration: 18 });
            expect(arranged.write).not.toHaveBeenCalled();
            expect(arranged.serviceRecordLifecycle.ensureAllForClient).not.toHaveBeenCalled();
            expect(stage).not.toHaveBeenCalled();
        });
    });

    it("infers a voucher client and replaces model pricing from the canonical service row before hashing", async () => {
        const { capabilities, voucherServiceSelection } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.create")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko",
        } as const;

        await expect(capability.canonicalizeInput!(context, {
            name: "synthetic client",
            phone: "01000000000",
            type: "A 통합 1형 연장형",
            startDate: "2026-04-01",
            fullPrice: "model-price",
            grant: "model-grant",
            actualPrice: "model-actual",
        })).resolves.toEqual(expect.objectContaining({
            voucherClient: true,
            type: "A통합1형",
            duration: 35,
            fullPrice: "3500000",
            grant: "2400000",
            actualPrice: "1100000",
        }));
        expect(voucherServiceSelection.execute).toHaveBeenCalledWith(expect.objectContaining({
            type: "A 통합 1형 연장형",
            startDate: "2026-04-01",
        }));
    });

    it("rejects explicit non-voucher intent that contradicts a voucher label", async () => {
        const { capabilities } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.create")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko",
        } as const;

        await expect(capability.canonicalizeInput!(context, {
            name: "synthetic client",
            phone: "01000000000",
            voucherClient: false,
            type: "A통합1형 연장형",
            startDate: "2026-04-01",
        })).rejects.toThrow("voucherClient=false");
    });

    it("executes the same canonical voucher pricing that canonicalization returns", async () => {
        const { capabilities, createClient, transaction } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.create")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;

        const canonical = await capability.canonicalizeInput!(context, {
            name: "synthetic client",
            phone: "01000000000",
            type: "A통합1형 연장형",
            startDate: "2026-04-01",
            fullPrice: "model-price",
            grant: "model-grant",
            actualPrice: "model-actual",
        });
        await capability.execute(context, canonical);

        expect(createClient.execute).toHaveBeenCalledWith("branch-a", expect.objectContaining({
            voucherClient: true,
            type: "A통합1형",
            duration: 35,
            fullPrice: "3500000",
            grant: "2400000",
            actualPrice: "1100000",
        }), transaction, KR_BUILTIN_CALENDAR);
    });

    describe("branch calendar read before the owning transaction", () => {
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;
        // A distinct branch calendar (not the built-in one) so identity proves the hand-off.
        const branchCalendar = () => createKrBusinessDayCalendar(
            [...(KOREAN_HOLIDAY_CALENDAR[2024] ?? []), "2024-03-05"],
            { supportedYears: [2024], version: "branch-test" },
        );

        it("create loads the calendar before the transaction and hands it to the usecase and the lifecycle repair", async () => {
            const calendar = branchCalendar();
            const holidayCalendar = createHolidayCalendarStub();
            (holidayCalendar.forBranch as jest.Mock).mockResolvedValue(calendar);
            const { capabilities, createClient, prisma, transaction, serviceRecordLifecycle } = setup(holidayCalendar);
            const capability = capabilities.find((entry) => entry.meta.name === "clients.create")!;

            await capability.execute(context, { name: "홍길동", phone: "01012345678" });

            expect(holidayCalendar.forBranch).toHaveBeenCalledTimes(1);
            expect((holidayCalendar.forBranch as jest.Mock).mock.invocationCallOrder[0]!)
                .toBeLessThan(prisma.$transaction.mock.invocationCallOrder[0]!);
            expect(createClient.execute).toHaveBeenCalledWith("branch-a", expect.any(Object), transaction, calendar);
            expect(serviceRecordLifecycle.ensureAllForClient).toHaveBeenCalledWith(1, transaction, calendar);
        });

        it("an approved update loads the calendar before the transaction and hands it to the usecase and the lifecycle repair", async () => {
            const calendar = branchCalendar();
            const holidayCalendar = createHolidayCalendarStub();
            (holidayCalendar.forBranch as jest.Mock).mockResolvedValue(calendar);
            const { capabilities, updateClient, prisma, transaction, serviceRecordLifecycle } = setup(holidayCalendar);
            const capability = capabilities.find((entry) => entry.meta.name === "clients.update")!;

            await capability.executeApprovedTarget!(context, { id: 1, name: "새 이름" }, "approved-target");

            expect((holidayCalendar.forBranch as jest.Mock).mock.invocationCallOrder[0]!)
                .toBeLessThan(prisma.$transaction.mock.invocationCallOrder[0]!);
            expect(updateClient.executeApprovedTarget).toHaveBeenCalledWith(
                "branch-a", 1, expect.objectContaining({ name: "새 이름" }), "approved-target", transaction, calendar,
            );
            expect(serviceRecordLifecycle.ensureAllForClient).toHaveBeenCalledWith(1, transaction, calendar);
        });

        it("a direct update hands the loaded calendar to the usecase and the lifecycle repair", async () => {
            const calendar = branchCalendar();
            const holidayCalendar = createHolidayCalendarStub();
            (holidayCalendar.forBranch as jest.Mock).mockResolvedValue(calendar);
            const { capabilities, updateClient, serviceRecordLifecycle } = setup(holidayCalendar);
            const capability = capabilities.find((entry) => entry.meta.name === "clients.update")!;

            await capability.execute(context, { id: 1, name: "새 이름" });

            expect(updateClient.execute).toHaveBeenCalledWith(
                "branch-a", 1, expect.objectContaining({ name: "새 이름" }), expect.anything(), calendar,
            );
            expect(serviceRecordLifecycle.ensureAllForClient).toHaveBeenCalledWith(1, expect.anything(), calendar);
        });
    });

    it("keeps the updated capability description focused on facts, lookups, and one approval proposal", () => {
        const { capabilities } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.create")!;

        expect(capability.meta.description).toContain("missing facts");
        expect(capability.meta.description).toContain("read-only lookups");
        expect(capability.meta.description).toContain("structured proposal");
        expect(capability.meta.description).toContain("Never ask the user for conversational confirmation");
    });

    it("accepts date-only values emitted by date form controls", async () => {
        const { createClient, capabilities } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.create")!;
        const input = { name: "홍길동", phone: "01012345678", dueDate: "2026-08-03" };

        expect(capability.inputSchema.safeParse(input).success).toBe(true);
        await capability.execute({
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        }, input);

        expect(createClient.execute).toHaveBeenCalledWith("branch-a", expect.objectContaining({
            dueDate: new Date("2026-08-03T00:00:00.000Z"),
        }), expect.objectContaining({ agent_action: expect.any(Object) }), KR_BUILTIN_CALENDAR);
        expect(capability.inputSchema.safeParse({ ...input, dueDate: "2026-02-31" }).success).toBe(false);
    });

    it.each(["not-a-phone", "123"])("rejects malformed client create phones before lookups or writes (%j)", async (phone) => {
        const { capabilities, createClient, clientRepository, voucherServiceSelection, prisma } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.create")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;

        await expect(capability.execute(context, { name: "홍길동", phone })).rejects.toThrow(
            "연락처가 올바른 국내 전화번호 형식이 아닙니다.",
        );
        expect(clientRepository.findByPhone).not.toHaveBeenCalled();
        expect(voucherServiceSelection.execute).not.toHaveBeenCalled();
        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(createClient.execute).not.toHaveBeenCalled();
    });

    it("rejects malformed client update phones before reading the target or starting a transaction", async () => {
        const { capabilities, updateClient, findClient, prisma } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;

        await expect(capability.execute(context, { id: 1, phone: "not-a-phone" })).rejects.toThrow(
            "연락처가 올바른 국내 전화번호 형식이 아닙니다.",
        );
        expect(findClient.execute).not.toHaveBeenCalled();
        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(updateClient.execute).not.toHaveBeenCalled();
    });

    it("rolls client creation and its action receipt through one transaction", async () => {
        const { capabilities, prisma, transaction } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.create")!;

        await capability.execute({
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        }, { name: "홍길동", phone: "01012345678" });

        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(transaction.agent_action.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: "action-a", capability: "clients.create" }),
        }));
    });

    it("validates client writes against the branch calendar, loaded fresh", async () => {
        // The built-in calendar gives 2024-01-01..2024-06-01 102 business days; the branch adds 2024-03-05 off.
        const holidayCalendar = createHolidayCalendarStub();
        (holidayCalendar.forBranch as jest.Mock).mockResolvedValue(createKrBusinessDayCalendar(
            [...(KOREAN_HOLIDAY_CALENDAR[2024] ?? []), "2024-03-05"],
            { supportedYears: [2024], version: "branch-test" },
        ));
        const { capabilities, updateClient } = setup(holidayCalendar);
        const capability = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;

        await expect(capability.execute(context, { id: 1, duration: 102 })).rejects.toThrow("1일 이상 101일 이하");
        expect(holidayCalendar.forBranch).toHaveBeenCalledWith("branch-a", { fresh: true });
        expect(updateClient.execute).not.toHaveBeenCalled();

        await capability.execute(context, { id: 1, duration: 101 });
        expect(updateClient.execute).toHaveBeenCalledTimes(1);
    });

    it("does not report a created client when the action receipt cannot be persisted", async () => {
        const { capabilities, transaction, createClient } = setup();
        transaction.agent_action.updateMany.mockResolvedValue({ count: 0 });
        const capability = capabilities.find((entry) => entry.meta.name === "clients.create")!;

        await expect(capability.execute({
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        }, { name: "홍길동", phone: "01012345678" })).rejects.toThrow("receipt could not be persisted");

        expect(createClient.execute).toHaveBeenCalledWith("branch-a", expect.any(Object), transaction, KR_BUILTIN_CALENDAR);
    });

    it("normalizes non-voucher create pricing and synchronizes its service record in the transaction", async () => {
        const { capabilities, createClient, serviceRecordLifecycle, transaction } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.create")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;

        await capability.execute(context, {
            name: "홍길동",
            phone: "01012345678",
            voucherClient: false,
            type: "private",
            fullPrice: "120000",
            grant: "90000",
            actualPrice: "30000",
        });

        expect(createClient.execute).toHaveBeenCalledWith("branch-a", expect.objectContaining({
            voucherClient: false,
            type: null,
            fullPrice: "120000",
            grant: "0",
            actualPrice: "120000",
        }), transaction, KR_BUILTIN_CALENDAR);
        expect(serviceRecordLifecycle.ensureAllForClient).toHaveBeenCalledWith(1, transaction, KR_BUILTIN_CALENDAR);
    });

    it("preserves voucher pricing when creating a voucher client", async () => {
        const { capabilities, createClient } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.create")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;

        await capability.execute(context, {
            name: "홍길동",
            phone: "01012345678",
            voucherClient: true,
            type: "voucher",
            fullPrice: "120000",
            grant: "90000",
            actualPrice: "30000",
        });

        expect(createClient.execute).toHaveBeenCalledWith("branch-a", expect.objectContaining({
            voucherClient: true,
            type: "voucher",
            fullPrice: "120000",
            grant: "90000",
            actualPrice: "30000",
        }), expect.anything(), KR_BUILTIN_CALENDAR);
    });

    it("canonicalizes create input before it reaches proposal hashing", async () => {
        const { capabilities } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.create")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko",
        } as const;

        expect(capability.canonicalizeInput!(context, {
            name: "홍길동",
            phone: "01012345678",
            voucherClient: false,
            type: "private",
            fullPrice: "120000",
            grant: "90000",
            actualPrice: "30000",
        })).toEqual(expect.objectContaining({
            voucherClient: false,
            type: null,
            fullPrice: "120000",
            grant: "0",
            actualPrice: "120000",
        }));
    });

    it("canonicalizes update input from the branch-owned current client", async () => {
        const { capabilities, findClient } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko",
        } as const;

        await expect(capability.canonicalizeInput!(context, {
            id: 1,
            fullPrice: "130000",
        })).resolves.toEqual(expect.objectContaining({
            id: 1,
            voucherClient: true,
            type: "standard",
            fullPrice: "130000",
            grant: "50000",
            actualPrice: "50000",
        }));
        expect(findClient.execute).toHaveBeenCalledWith("branch-a", 1);
    });

    it("offers every client update field without requiring unrelated values", () => {
        const { capabilities } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const fields = capability.formFields ?? [];

        expect(fields.find((field) => field.name === "id")?.required).toBe(true);
        expect(fields.find((field) => field.name === "phone")).toEqual(expect.objectContaining({ required: false }));
        expect(fields.find((field) => field.name === "name")).toEqual(expect.objectContaining({ required: false }));
        expect(capability.inputSchema.safeParse({ id: 1 }).success).toBe(false);
        expect(capability.inputSchema.safeParse({ id: 1, targetVersion: "v1" }).success).toBe(false);
        expect(capability.inputSchema.safeParse({ id: 1, phone: "01012345678" }).success).toBe(true);
    });

    it("uses the approval-bound client hook instead of the unlocked update path", async () => {
        const { capabilities, updateClient, transaction, serviceRecordLifecycle } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;

        const result = await capability.executeApprovedTarget!(context, {
            id: 1,
            startDate: "2024-02-29",
            endDate: "2024-03-01",
            dueDate: "2024-02-29",
            birthDate: "1990-02-28T23:30:00-09:00",
        }, "approved-target");

        expect(result).toEqual({ id: 1, name: "홍길동", status: "updated" });
        expect(updateClient.executeApprovedTarget).toHaveBeenCalledWith(
            "branch-a",
            1,
            expect.objectContaining({
                startDate: new Date("2024-02-29T00:00:00.000Z"),
                endDate: new Date("2024-03-01T00:00:00.000Z"),
                dueDate: new Date("2024-02-29T00:00:00.000Z"),
                birthDate: new Date("1990-02-28T00:00:00.000Z"),
            }),
            "approved-target",
            transaction,
            KR_BUILTIN_CALENDAR,
        );
        expect(serviceRecordLifecycle.validatePeriodChange).toHaveBeenCalledWith(expect.objectContaining({
            clientId: 1,
            startDate: new Date("2024-02-29T00:00:00.000Z"),
            endDate: new Date("2024-03-01T00:00:00.000Z"),
        }), transaction);
        expect(serviceRecordLifecycle.ensureAllForClient).toHaveBeenCalledWith(1, transaction, KR_BUILTIN_CALENDAR);
        expect(transaction.agent_action.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ capability: "clients.update" }),
        }));
        expect(updateClient.execute).not.toHaveBeenCalled();
    });

    it("refreshes assignment jobs after a direct client name update", async () => {
        const { capabilities, updateClient, triggerService, existingClient } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko",
        } as const;
        updateClient.execute.mockResolvedValue({ ...existingClient, name: "김길동" });

        await capability.execute!(context, { id: existingClient.id, name: "김길동" });

        expect(triggerService.syncEmployeeAssignmentRulesForClient).toHaveBeenCalledTimes(1);
        expect(triggerService.syncEmployeeAssignmentRulesForClient).toHaveBeenCalledWith("branch-a", existingClient.id);
    });

    it("does not refresh assignment jobs for an unrelated direct client update", async () => {
        const { capabilities, triggerService } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko",
        } as const;

        await capability.execute!(context, { id: 1, address: "새 주소" });

        expect(triggerService.syncEmployeeAssignmentRulesForClient).not.toHaveBeenCalled();
    });

    it("refreshes assignment jobs when a direct supplied name matches the stale snapshot", async () => {
        const { capabilities, updateClient, triggerService, existingClient } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko",
        } as const;
        updateClient.execute.mockResolvedValue({ ...existingClient, name: "최종 이름" });

        await capability.execute!(context, { id: existingClient.id, name: existingClient.name });

        expect(triggerService.syncEmployeeAssignmentRulesForClient).toHaveBeenCalledTimes(1);
        expect(triggerService.syncEmployeeAssignmentRulesForClient).toHaveBeenCalledWith("branch-a", existingClient.id);
    });

    it("does not refresh assignment jobs when a direct update omits name", async () => {
        const { capabilities, updateClient, triggerService, existingClient } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko",
        } as const;
        updateClient.execute.mockResolvedValue({ ...existingClient, name: "동시 변경 이름" });

        await capability.execute!(context, { id: existingClient.id, address: "새 주소" });

        expect(triggerService.syncEmployeeAssignmentRulesForClient).not.toHaveBeenCalled();
    });

    it("refreshes assignment jobs after an approval-bound client name update", async () => {
        const { capabilities, updateClient, triggerService, existingClient } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;
        updateClient.executeApprovedTarget.mockResolvedValue({ ...existingClient, name: "김길동" });

        await capability.executeApprovedTarget!(context, { id: existingClient.id, name: "김길동" }, "approved-target");

        expect(triggerService.syncEmployeeAssignmentRulesForClient).toHaveBeenCalledTimes(1);
        expect(triggerService.syncEmployeeAssignmentRulesForClient).toHaveBeenCalledWith("branch-a", existingClient.id);
    });

    it.each([
        ["false", false],
        ["throw", new Error("assignment refresh unavailable")],
    ])("persists deduped active schedule retry intents when the direct agent refresh is %s", async (_label, outcome) => {
        const {
            capabilities,
            updateClient,
            triggerService,
            existingClient,
            prisma,
            transaction,
            messageAutomationIntentService,
        } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko",
        } as const;
        updateClient.execute.mockResolvedValue({ ...existingClient, name: "최종 이름" });
        if (outcome === false) {
            triggerService.syncEmployeeAssignmentRulesForClient.mockResolvedValue(false);
        } else {
            triggerService.syncEmployeeAssignmentRulesForClient.mockRejectedValue(outcome);
        }
        prisma.employee_schedule.findMany.mockResolvedValue([{ id: 12 }, { id: 9 }, { id: 12 }]);

        await capability.execute!(context, { id: existingClient.id, name: existingClient.name });

        expect(prisma.employee_schedule.findMany).toHaveBeenCalledWith({
            where: { branchId: "branch-a", clientId: existingClient.id, replaced: false, terminatedAt: null },
            select: { id: true },
            orderBy: { id: "asc" },
        });
        expect(messageAutomationIntentService.persistScheduleIntent).toHaveBeenCalledTimes(2);
        expect(messageAutomationIntentService.persistScheduleIntent).toHaveBeenNthCalledWith(
            1,
            transaction,
            expect.objectContaining({
                branchId: "branch-a",
                clientId: existingClient.id,
                scheduleId: 9,
                includePast: true,
                intentAt: expect.any(Date),
                replaceExisting: true,
            }),
        );
        expect(messageAutomationIntentService.persistScheduleIntent).toHaveBeenNthCalledWith(
            2,
            transaction,
            expect.objectContaining({
                branchId: "branch-a",
                clientId: existingClient.id,
                scheduleId: 12,
                includePast: true,
                intentAt: expect.any(Date),
                replaceExisting: true,
            }),
        );
    });

    it("keeps a direct agent client name update successful when retry intent persistence fails", async () => {
        const { capabilities, updateClient, triggerService, existingClient, prisma, messageAutomationIntentService } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko",
        } as const;
        updateClient.execute.mockResolvedValue({ ...existingClient, name: "최종 이름" });
        triggerService.syncEmployeeAssignmentRulesForClient.mockResolvedValue(false);
        prisma.employee_schedule.findMany.mockResolvedValue([{ id: 12 }]);
        messageAutomationIntentService.persistScheduleIntent.mockRejectedValue(new Error("intent store unavailable"));

        await expect(capability.execute!(context, { id: existingClient.id, name: existingClient.name }))
            .resolves.toEqual({ id: existingClient.id, name: "최종 이름", status: "updated" });
    });

    it("refreshes assignment jobs after an approval-bound supplied name even when the snapshot is stale", async () => {
        const { capabilities, updateClient, triggerService, existingClient } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;
        updateClient.executeApprovedTarget.mockResolvedValue({ ...existingClient, name: "최종 이름" });

        await capability.executeApprovedTarget!(context, { id: existingClient.id, name: existingClient.name }, "approved-target");

        expect(triggerService.syncEmployeeAssignmentRulesForClient).toHaveBeenCalledTimes(1);
        expect(triggerService.syncEmployeeAssignmentRulesForClient).toHaveBeenCalledWith("branch-a", existingClient.id);
    });

    it("does not refresh assignment jobs after an approval-bound update omits name", async () => {
        const { capabilities, updateClient, triggerService, existingClient } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin", },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;
        updateClient.executeApprovedTarget.mockResolvedValue({ ...existingClient, name: "동시 변경 이름" });

        await capability.executeApprovedTarget!(context, { id: existingClient.id, address: "새 주소" }, "approved-target");

        expect(triggerService.syncEmployeeAssignmentRulesForClient).not.toHaveBeenCalled();
    });

    it("does not manufacture a birthDate clear when an update omits birthDate", async () => {
        const { capabilities, updateClient, transaction } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;

        await capability.execute!(context, { id: 1, name: "김길동" });
        await capability.executeApprovedTarget!(context, { id: 1, name: "김길동" }, "approved-target");

        const directUpdates = updateClient.execute.mock.calls[0]?.[2] as Record<string, unknown>;
        const approvedUpdates = updateClient.executeApprovedTarget.mock.calls[0]?.[2] as Record<string, unknown>;
        expect(directUpdates["birthDate"]).toBeUndefined();
        expect(approvedUpdates["birthDate"]).toBeUndefined();
        expect(updateClient.executeApprovedTarget).toHaveBeenCalledWith(
            "branch-a", 1, expect.objectContaining({ birthDate: undefined }), "approved-target", transaction, KR_BUILTIN_CALENDAR,
        );
    });

    it("normalizes partial pricing updates and synchronizes direct writes", async () => {
        const { capabilities, updateClient, serviceRecordLifecycle } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;

        await capability.execute(context, { id: 1, fullPrice: "130000" });

        expect(updateClient.execute).toHaveBeenCalledWith("branch-a", 1, expect.objectContaining({
            fullPrice: "130000",
            type: "standard",
            grant: "50000",
            actualPrice: "50000",
        }), expect.anything(), KR_BUILTIN_CALENDAR);
        expect(serviceRecordLifecycle.validatePeriodChange).toHaveBeenCalledWith(expect.objectContaining({ clientId: 1 }), undefined);
        expect(serviceRecordLifecycle.ensureAllForClient).toHaveBeenCalledWith(1, expect.anything(), KR_BUILTIN_CALENDAR);
    });

    it("normalizes a voucher toggle to canonical non-voucher pricing", async () => {
        const { capabilities, updateClient } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;

        await capability.execute(context, {
            id: 1,
            voucherClient: false,
            type: "ignored-type",
            fullPrice: "140000",
            grant: "100000",
            actualPrice: "40000",
        });

        expect(updateClient.execute).toHaveBeenCalledWith("branch-a", 1, expect.objectContaining({
            voucherClient: false,
            type: null,
            fullPrice: "140000",
            grant: "0",
            actualPrice: "140000",
        }), expect.anything(), KR_BUILTIN_CALENDAR);
    });

    it("rejects invalid dates and preserves leap-day calendar dates", async () => {
        const { capabilities, createClient } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.create")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;

        expect(capability.inputSchema.safeParse({
            name: "홍길동", phone: "01012345678", dueDate: "2024-02-30",
        }).success).toBe(false);

        await capability.execute(context, {
            name: "홍길동",
            phone: "01012345678",
            startDate: "2024-02-29",
            endDate: "2024-03-01",
            dueDate: "2024-02-29",
            birthDate: "1990-02-28T23:30:00-09:00",
        });

        expect(createClient.execute).toHaveBeenCalledWith("branch-a", expect.objectContaining({
            startDate: new Date("2024-02-29T00:00:00.000Z"),
            endDate: new Date("2024-03-01T00:00:00.000Z"),
            dueDate: new Date("2024-02-29T00:00:00.000Z"),
            birthDate: new Date("1990-02-28T00:00:00.000Z"),
        }), expect.anything(), KR_BUILTIN_CALENDAR);
    });

    it.each([
        ["leap day", "2024-02-29"],
        ["century leap day", "2000-02-29"],
        ["nineteen hundreds", "1905-01-01"],
        ["two thousands", "2005-01-01"],
        ["original reported year", "1958-03-03"],
    ])("accepts a calendar-valid YYYY-MM-DD birthday for create and update (%s)", async (_label, birthday) => {
        const { capabilities, createClient, updateClient, transaction } = setup();
        const create = capabilities.find((entry) => entry.meta.name === "clients.create")!;
        const update = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;

        expect(create.inputSchema.safeParse({ name: "홍길동", phone: "01012345678", birthday }).success).toBe(true);
        expect(update.inputSchema.safeParse({ id: 1, birthday }).success).toBe(true);

        await create.execute(context, { name: "홍길동", phone: "01012345678", birthday });
        await update.execute(context, { id: 1, birthday });
        await update.executeApprovedTarget!(context, { id: 1, birthday }, "approved-target");

        expect(createClient.execute).toHaveBeenCalledWith("branch-a", expect.objectContaining({ birthday }), expect.anything(), KR_BUILTIN_CALENDAR);
        expect(updateClient.execute).toHaveBeenCalledWith("branch-a", 1, expect.objectContaining({ birthday }), expect.anything(), KR_BUILTIN_CALENDAR);
        expect(updateClient.executeApprovedTarget).toHaveBeenCalledWith(
            "branch-a", 1, expect.objectContaining({ birthday }), "approved-target", transaction, KR_BUILTIN_CALENDAR,
        );
    });

    it.each([
        ["non-leap February 29", "230229"],
        ["invalid day", "900231"],
        ["invalid month", "901300"],
        ["nonnumeric", "90A101"],
        ["too short", "90010"],
        ["too long", "9001011"],
    ])("rejects %s YYMMDD birthday before create or update mutation", async (_label, birthday) => {
        const { capabilities, createClient, updateClient, findClient, prisma } = setup();
        const create = capabilities.find((entry) => entry.meta.name === "clients.create")!;
        const update = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;
        const createInput = { name: "홍길동", phone: "01012345678", birthday };
        const updateInput = { id: 1, birthday };

        expect(create.inputSchema.safeParse(createInput).success).toBe(false);
        expect(update.inputSchema.safeParse(updateInput).success).toBe(false);
        await expect(create.execute(context, createInput)).rejects.toThrow();
        await expect(update.execute(context, updateInput)).rejects.toThrow();
        await expect(update.executeApprovedTarget!(context, updateInput, "approved-target")).rejects.toThrow();

        expect(createClient.execute).not.toHaveBeenCalled();
        expect(updateClient.execute).not.toHaveBeenCalled();
        expect(updateClient.executeApprovedTarget).not.toHaveBeenCalled();
        expect(findClient.execute).not.toHaveBeenCalled();
        expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it.each([
        ["null", null],
        ["omitted", undefined],
    ])("accepts a %s nullable/optional birthday value", async (_label, birthday) => {
        const { capabilities, createClient, updateClient } = setup();
        const create = capabilities.find((entry) => entry.meta.name === "clients.create")!;
        const update = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;
        const createInput = {
            name: "홍길동",
            phone: "01012345678",
            ...(birthday === undefined ? {} : { birthday }),
        };
        const updateInput = birthday === undefined
            ? { id: 1, name: "김길동" }
            : { id: 1, birthday };

        expect(create.inputSchema.safeParse(createInput).success).toBe(true);
        expect(update.inputSchema.safeParse(updateInput).success).toBe(true);
        await create.execute(context, createInput);
        await update.execute(context, updateInput);
        await update.executeApprovedTarget!(context, updateInput, "approved-target");

        expect(createClient.execute).toHaveBeenCalled();
        expect(updateClient.execute).toHaveBeenCalled();
        expect(updateClient.executeApprovedTarget).toHaveBeenCalled();
    });

    it("restricts serviceStatus to canonical values and does not invoke create on invalid input", async () => {
        const { capabilities, createClient } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.create")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;

        expect(capability.inputSchema.safeParse({
            name: "홍길동", phone: "01012345678", serviceStatus: "not-a-status",
        }).success).toBe(false);
        await expect(capability.execute(context, {
            name: "홍길동", phone: "01012345678", serviceStatus: "not-a-status",
        })).rejects.toThrow();
        expect(createClient.execute).not.toHaveBeenCalled();
    });

    it("accepts branch-local and global areas while rejecting foreign areas without enumeration", async () => {
        const { capabilities, createClient, prisma } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.create")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;

        prisma.area.findFirst
            .mockResolvedValueOnce({ id: "local" })
            .mockResolvedValueOnce({ id: "global" })
            .mockResolvedValueOnce(null);
        await capability.execute(context, { name: "홍길동", phone: "01011112222", areaId: "local" });
        await capability.execute(context, { name: "김영희", phone: "01033334444", areaId: "global" });
        await expect(capability.execute(context, {
            name: "박철수", phone: "01055556666", areaId: "foreign",
        })).rejects.toThrow("선택한 관할 지역을 사용할 수 없습니다.");

        expect(prisma.area.findFirst).toHaveBeenNthCalledWith(1, expect.objectContaining({
            where: { id: "local", OR: [{ branchId: "branch-a" }, { branchId: null }] },
        }));
        expect(createClient.execute).toHaveBeenCalledTimes(2);
    });

    it("normalizes formatted phones and allows the current target to retain its own phone", async () => {
        const { capabilities, clientRepository, existingClient, updateClient, createClient } = setup();
        const createCapability = capabilities.find((entry) => entry.meta.name === "clients.create")!;
        const updateCapability = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;

        clientRepository.findByPhone.mockResolvedValueOnce(existingClient);
        await expect(createCapability.execute(context, {
            name: "신규", phone: "010-1234-5678",
        })).rejects.toThrow("같은 전화번호의 고객이 이미 등록되어 있습니다.");
        expect(clientRepository.findByPhone).toHaveBeenLastCalledWith("branch-a", "01012345678");
        expect(createClient.execute).not.toHaveBeenCalled();

        clientRepository.findByPhone.mockResolvedValueOnce(existingClient);
        await updateCapability.execute(context, { id: 1, phone: "010-1234-5678" });
        expect(updateClient.execute).toHaveBeenCalledWith("branch-a", 1, expect.objectContaining({ phone: "010-1234-5678" }), expect.anything(), KR_BUILTIN_CALENDAR);

        clientRepository.findByPhone.mockResolvedValueOnce({ ...existingClient, id: 2 });
        await expect(updateCapability.execute(context, { id: 1, phone: "010 1234 5678" })).rejects.toThrow("같은 전화번호의 고객이 이미 등록되어 있습니다.");
        expect(updateClient.execute).toHaveBeenCalledTimes(1);
    });

    it("merges partial dates before direct and approved updates, allowing equal or null dates", async () => {
        const { capabilities, updateClient, transaction } = setup();
        const capability = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;

        await expect(capability.execute(context, { id: 1, endDate: "2023-12-31" })).rejects.toThrow("서비스 시작일은 종료일보다 늦을 수 없습니다.");
        expect(updateClient.execute).not.toHaveBeenCalled();

        await capability.execute(context, { id: 1, endDate: "2024-01-01" });
        await capability.execute(context, { id: 1, startDate: null });
        expect(updateClient.execute).toHaveBeenCalledTimes(2);
        expect(updateClient.execute).toHaveBeenLastCalledWith("branch-a", 1, expect.objectContaining({ startDate: null }), expect.anything(), KR_BUILTIN_CALENDAR);

        await expect(capability.execute(context, { id: 1, endDate: null, duration: 5 }))
            .rejects.toThrow("서비스 기간을 지정하려면 시작일과 종료일이 모두 있어야 합니다.");
        expect(updateClient.execute).toHaveBeenCalledTimes(2);

        await expect(capability.executeApprovedTarget!(context, { id: 1, startDate: "2025-01-01", endDate: "2024-01-01" }, "approved-target"))
            .rejects.toThrow("서비스 시작일은 종료일보다 늦을 수 없습니다.");
        expect(updateClient.executeApprovedTarget).not.toHaveBeenCalled();

        await capability.executeApprovedTarget!(context, { id: 1, startDate: null }, "approved-target");
        expect(updateClient.executeApprovedTarget).toHaveBeenCalledWith(
            "branch-a", 1, expect.objectContaining({ startDate: null }), "approved-target", transaction, KR_BUILTIN_CALENDAR,
        );
    });

    it.each([
        ["constraint name", "client_branch_phone_normalized_key"],
        ["branchId target fields", ["branchId", "phone"]],
        ["branch_id target fields", ["branch_id", "phone"]],
    ])("converts client phone conflicts from %s into a certain failure without recording an effect", async (_label, target) => {
        const { createClient, transaction, capabilities } = setup();
        const conflict = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
            code: "P2002",
            clientVersion: "test",
            meta: { target },
        });
        createClient.execute.mockRejectedValue(conflict);
        const create = capabilities.find((entry) => entry.meta.name === "clients.create")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;

        const error = await create.execute(context, {
            name: "홍길동", phone: "01012345678",
        }).catch((caught) => caught);

        expect(error).toBeInstanceOf(AgentActionCertainFailureError);
        expect(transaction.agent_action.updateMany).not.toHaveBeenCalled();
    });

    it.each([
        ["unrelated unique constraint", new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
            code: "P2002",
            clientVersion: "test",
            meta: { target: ["email"] },
        })],
        ["different composite unique constraint", new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
            code: "P2002",
            clientVersion: "test",
            meta: { target: ["branchId", "phone", "name"] },
        })],
        ["unrelated database error", new Error("database unavailable")],
    ])("passes through %s unchanged", async (_label, error) => {
        const { createClient, capabilities } = setup();
        createClient.execute.mockRejectedValue(error);
        const create = capabilities.find((entry) => entry.meta.name === "clients.create")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;

        await expect(create.execute(context, {
            name: "홍길동", phone: "01012345678",
        })).rejects.toBe(error);
    });

    it.each([
        ["direct update", "execute", "client_branch_phone_normalized_key"],
        ["direct update", "execute", ["branchId", "phone"]],
        ["direct update", "execute", ["branch_id", "phone"]],
        ["approval-bound update", "executeApprovedTarget", "client_branch_phone_normalized_key"],
        ["approval-bound update", "executeApprovedTarget", ["branchId", "phone"]],
        ["approval-bound update", "executeApprovedTarget", ["branch_id", "phone"]],
    ])("converts %s client phone conflicts from %s into a certain failure without recording an effect", async (_label, updateMethod, target) => {
        const { updateClient, transaction, capabilities } = setup();
        const conflict = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
            code: "P2002",
            clientVersion: "test",
            meta: { target },
        });
        updateClient[updateMethod as "execute" | "executeApprovedTarget"].mockRejectedValue(conflict);
        const update = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;

        const result = updateMethod === "execute"
            ? update.execute(context, { id: 1, phone: "01098765432" })
            : update.executeApprovedTarget!(context, { id: 1, phone: "01098765432" }, "approved-target");

        await expect(result).rejects.toBeInstanceOf(AgentActionCertainFailureError);
        expect(transaction.agent_action.updateMany).not.toHaveBeenCalled();
    });

    it.each([
        ["direct update", "execute", new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
            code: "P2002",
            clientVersion: "test",
            meta: { target: ["email"] },
        })],
        ["direct update", "execute", new Error("database unavailable")],
        ["approval-bound update", "executeApprovedTarget", new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
            code: "P2002",
            clientVersion: "test",
            meta: { target: ["branchId", "phone", "name"] },
        })],
        ["approval-bound update", "executeApprovedTarget", new Error("database unavailable")],
    ])("passes through %s unrelated write errors unchanged", async (_label, updateMethod, error) => {
        const { updateClient, capabilities } = setup();
        updateClient[updateMethod as "execute" | "executeApprovedTarget"].mockRejectedValue(error);
        const update = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;

        const result = updateMethod === "execute"
            ? update.execute(context, { id: 1, phone: "01098765432" })
            : update.executeApprovedTarget!(context, { id: 1, phone: "01098765432" }, "approved-target");

        await expect(result).rejects.toBe(error);
    });

    it("normalizes approval-bound pricing inside the CAS transaction", async () => {
        const { capabilities, updateClient, transaction } = setup();
        const update = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;

        await update.executeApprovedTarget!(context, {
            id: 1,
            voucherClient: false,
            type: "ignored-type",
            fullPrice: "150000",
            grant: "120000",
            actualPrice: "30000",
        }, "approved-target");

        expect(updateClient.executeApprovedTarget).toHaveBeenCalledWith(
            "branch-a",
            1,
            expect.objectContaining({
                voucherClient: false,
                type: null,
                fullPrice: "150000",
                grant: "0",
                actualPrice: "150000",
            }),
            "approved-target",
            transaction,
            KR_BUILTIN_CALENDAR,
        );
    });

    it.each([
        { scenario: "an unchanged re-sent duration", stored: 10, supplied: 10, validated: undefined },
        { scenario: "a changed duration", stored: 10, supplied: 12, validated: 12 },
        { scenario: "an omitted duration derived for an unset count", stored: null, supplied: undefined, validated: undefined },
    ])("inspects an agent end-date edit with $scenario", async ({ stored, supplied, validated }) => {
        const { capabilities, existingClient, serviceRecordLifecycle } = setup();
        Object.assign(existingClient, { duration: stored });
        const update = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko",
        } as const;

        await update.inspect!(context, { id: 1, endDate: "2024-05-31", duration: supplied });

        expect(serviceRecordLifecycle.validatePeriodChange).toHaveBeenCalledWith(expect.objectContaining({
            clientId: 1, endDate: new Date("2024-05-31"), duration: validated,
        }), undefined);
    });

    it.each(["SERVICE_RECORD_START_DATE_LOCKED", "SERVICE_RECORD_FINALIZED"])(
        "denies lifecycle-protected %s updates before mutation",
        async (code) => {
            const { capabilities, updateClient, transaction, serviceRecordLifecycle } = setup();
            serviceRecordLifecycle.validatePeriodChange.mockRejectedValue(new ConflictException({ code }));
            const update = capabilities.find((entry) => entry.meta.name === "clients.update")!;
            const context = {
                principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
                sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
            } as const;

            await expect(update.inspect!(context, { id: 1, startDate: "2024-02-01" })).rejects.toThrow(code);
            await expect(update.execute(context, { id: 1, startDate: "2024-02-01" })).rejects.toThrow(code);
            await expect(update.executeApprovedTarget!(context, { id: 1, startDate: "2024-02-01" }, "approved-target"))
                .rejects.toThrow(code);

            expect(updateClient.execute).not.toHaveBeenCalled();
            expect(updateClient.executeApprovedTarget).not.toHaveBeenCalled();
            expect(transaction.agent_action.updateMany).not.toHaveBeenCalled();
        },
    );

    it("rolls approval-bound lifecycle synchronization back before recording an effect", async () => {
        const { capabilities, updateClient, transaction, serviceRecordLifecycle } = setup();
        serviceRecordLifecycle.ensureAllForClient.mockRejectedValue(new Error("service record sync failed"));
        const update = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;

        await expect(update.executeApprovedTarget!(context, { id: 1, name: "새 이름" }, "approved-target"))
            .rejects.toThrow("service record sync failed");

        expect(updateClient.executeApprovedTarget).toHaveBeenCalledWith(
            "branch-a", 1, expect.objectContaining({ name: "새 이름" }), "approved-target", transaction, KR_BUILTIN_CALENDAR,
        );
        expect(transaction.agent_action.updateMany).not.toHaveBeenCalled();
    });

    it("reconciles voucher pricing from the merged canonical fields", async () => {
        const { capabilities, existingClient } = setup();
        const reconcile = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;

        const result = await reconcile.reconcile!(context, { id: 1, voucherClient: true }, null);

        expect(result).toEqual({
            status: "succeeded",
            result: { id: 1, name: "홍길동", status: "updated" },
        });
        expect(existingClient.voucherClient).toBe(true);
    });

    it("reconciles non-voucher pricing against canonical grant and actual price", async () => {
        const { capabilities, existingClient } = setup();
        Object.assign(existingClient, {
            voucherClient: false,
            type: null,
            fullPrice: "160000",
            grant: "0",
            actualPrice: "160000",
        });
        const reconcile = capabilities.find((entry) => entry.meta.name === "clients.update")!;
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;

        const result = await reconcile.reconcile!(context, {
            id: 1,
            voucherClient: false,
            type: "stale-input",
            fullPrice: "160000",
            grant: "99999",
            actualPrice: "1",
        }, null);

        expect(result).toEqual({
            status: "succeeded",
            result: { id: 1, name: "홍길동", status: "updated" },
        });
    });

    it("routes an approved task through the automation record store and stages a task-origin intent", async () => {
        const createClient = { execute: jest.fn().mockResolvedValue({ id: 7, name: "합성고객" }) };
        const updateClient = { execute: jest.fn(), executeApprovedTarget: jest.fn() };
        const findClient = { execute: jest.fn().mockResolvedValue(null) };
        const clientRepository = { findByPhone: jest.fn().mockResolvedValue(null) };
        const transaction = {
            client: { findFirst: jest.fn().mockResolvedValue({ id: 7, createdAt: new Date("2026-09-18T00:00:00.000Z") }) },
            employee_schedule: { findFirst: jest.fn().mockResolvedValue({ incarnationId: "70000000-0000-4000-8000-000000000031" }) },
            agent_action: { updateMany: jest.fn() },
        };
        const prisma = {
            $transaction: jest.fn(),
            area: { findFirst: jest.fn().mockResolvedValue({ id: "global" }) },
        };
        const serviceRecordLifecycle = {
            validatePeriodChange: jest.fn().mockResolvedValue(undefined),
            ensureAllForClient: jest.fn().mockResolvedValue([]),
        };
        const intent = { persistClientIntent: jest.fn().mockResolvedValue(undefined), persistScheduleIntent: jest.fn() };
        const effect = {
            kind: "client-rule",
            ruleId: "rule-client",
            scheduleId: null,
            recipientType: "client",
            templateKey: "CLIENT_GREETING",
            change: "create",
            recipientDigest: "a".repeat(64),
            sourceDigest: "b".repeat(64),
            templateDigest: "c".repeat(64),
            policyDigest: "d".repeat(64),
            recipeDigest: "e".repeat(64),
        };
        const serviceRecordLinkEffect = {
            kind: "service-record-link",
            ruleId: "system:service_record_link",
            scheduleId: 18,
            recipientType: "primary-employee",
            templateKey: "SERVICE_RECORD_LINK",
            change: "create",
            recipientDigest: "1".repeat(64),
            sourceDigest: "2".repeat(64),
            templateDigest: "3".repeat(64),
            policyDigest: "4".repeat(64),
            recipeDigest: "5".repeat(64),
        };
        const impact = {
            availability: "available",
            effects: [effect, serviceRecordLinkEffect],
            complete: true,
            clientIdentity: null,
            sourceGuard: "f".repeat(64),
            affectedJobs: [],
        };
        let preparedMutation: { clientId: number; result: Record<string, unknown> } | undefined;
        const automationRecords = {
            runTaskMutation: jest.fn(async (
                _context: unknown,
                _artifact: unknown,
                prepare: (tx: typeof transaction) => Promise<{ clientId: number; result: Record<string, unknown>; coverages: unknown[] }>,
                stage: (tx: typeof transaction, batch: { authorities: unknown[]; coverages: unknown[] }) => Promise<void>,
            ) => {
                preparedMutation = await prepare(transaction);
                await stage(transaction, {
                    authorities: [{
                        id: "70000000-0000-4000-8000-000000000021",
                        recordDigest: "a".repeat(64),
                        scope: {
                            branchId: "branch-a",
                            clientId: 7,
                            clientIdentity: "b".repeat(64),
                            kind: "client-rule",
                            ruleId: "rule-client",
                            scheduleId: null,
                            scheduleIdentity: null,
                            recipientType: "client",
                        },
                    }],
                    coverages: [],
                });
                return {
                    actionId: "action-a",
                    capability: "clients.create",
                    resourceType: "client",
                    resourceId: preparedMutation.clientId,
                    result: preparedMutation.result,
                    recordedAt: new Date().toISOString(),
                };
            }),
        };
        const taskCalendar = createKrBusinessDayCalendar(
            [...(KOREAN_HOLIDAY_CALENDAR[2024] ?? []), "2024-03-05"],
            { supportedYears: [2024], version: "branch-test" },
        );
        const taskHolidayCalendar = createHolidayCalendarStub();
        (taskHolidayCalendar.forBranch as jest.Mock).mockResolvedValue(taskCalendar);
        const provider = new ClientWriteAgentCapabilitiesProvider(
            createClient as never,
            updateClient as never,
            findClient as never,
            clientRepository as never,
            prisma as never,
            serviceRecordLifecycle as never,
            taskHolidayCalendar, undefined,
            undefined,
            intent as never,
            { planClientWriteInTransaction: jest.fn().mockResolvedValue(impact) } as never,
            automationRecords as never,
        );
        const capability = provider.getCapabilities().find((entry) => entry.meta.name === "clients.create")!;
        const result = await capability.execute({
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
            taskAutomation: {
                actionId: "70000000-0000-4000-8000-000000000022",
                taskId: "70000000-0000-4000-8000-000000000023",
                taskRevision: 1,
                capability: "clients.create", branchId: "branch-a", targetClientId: null, impact,
                consent: { choice: "yes", binding: { recipientRef: "recipient-a", templateRef: "template-a", effectDigest: "1".repeat(64), policyDigest: "2".repeat(64), consentEventId: "event-a" } }, noSend: false },
        } as never, { name: "합성고객", phone: "01012345678" });

        expect(result).toEqual({ id: 7, name: "합성고객", status: "created" });
        expect(automationRecords.runTaskMutation).toHaveBeenCalledTimes(1);
        // The calendar is read before the task transaction opens and handed through.
        expect((taskHolidayCalendar.forBranch as jest.Mock).mock.invocationCallOrder[0]!)
            .toBeLessThan(automationRecords.runTaskMutation.mock.invocationCallOrder[0]!);
        expect(createClient.execute).toHaveBeenCalledWith("branch-a", expect.any(Object), transaction, taskCalendar);
        expect(serviceRecordLifecycle.ensureAllForClient).toHaveBeenCalledWith(7, transaction, taskCalendar);
        expect(intent.persistClientIntent).toHaveBeenCalledWith(
            transaction,
            expect.objectContaining({ branchId: "branch-a", clientId: 7, taskOrigin: true }),
        );
        expect(intent.persistScheduleIntent).toHaveBeenCalledWith(
            transaction,
            expect.objectContaining({ branchId: "branch-a", clientId: 7, scheduleId: 18, taskOrigin: true }),
        );
        // The reviewed artifact contained only the link effect for schedule 18:
        // the schedule intent must not replace (cancel/rewrite) employee rows.
        expect(intent.persistScheduleIntent).toHaveBeenCalledWith(
            transaction,
            expect.objectContaining({ branchId: "branch-a", clientId: 7, scheduleId: 18, replaceExisting: false }),
        );
        expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    describe("service-record-link recovery on an AI customer write", () => {
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;
        const entryPoints = ["execute", "executeApprovedTarget"] as const;

        beforeEach(() => jest.useFakeTimers({ now: new Date("2026-11-23T04:00:00Z") }));
        afterEach(() => jest.useRealTimers());

        function arrange(after: "pre_booking" | "waiting" | "active" | "completed") {
            const fixture = setup();
            const startDate = new Date(after === "waiting" ? "2026-11-27" : "2026-11-20");
            const endDate = after === "pre_booking" ? null : new Date(after === "completed" ? "2026-11-22" : "2026-12-15");
            const before = { ...fixture.existingClient, serviceStatus: "pre_booking", startDate, endDate: null };
            fixture.findClient.execute.mockResolvedValue(before);
            fixture.clientRepository.findByIdForUpdate.mockResolvedValue(before);
            const updated = { ...before, serviceStatus: after, endDate };
            fixture.updateClient.execute.mockResolvedValue(updated);
            fixture.updateClient.executeApprovedTarget.mockResolvedValue(updated);
            const capability = fixture.capabilities.find((entry) => entry.meta.name === "clients.update")!;
            const updates = { id: 1, endDate: endDate?.toISOString().slice(0, 10) ?? null };
            const run = (entry: (typeof entryPoints)[number]) => entry === "execute"
                ? capability.execute!(context, updates)
                : capability.executeApprovedTarget!(context, updates, "approved-target");
            return { ...fixture, before, run };
        }

        it.each(entryPoints)("%s records the transition before commit and only rechecks after commit", async entry => {
            const { run, prisma, transaction, before, serviceRecordLinkService } = arrange("waiting");
            const events: string[] = [];
            const callback = prisma.$transaction.getMockImplementation()!;
            prisma.$transaction.mockImplementation(async operation => {
                const result = await callback(operation);
                events.push("commit");
                return result;
            });
            serviceRecordLinkService.recordClientTransitionInTransaction.mockImplementation(async () => { events.push("record"); });
            serviceRecordLinkService.recheckClientRecovery.mockImplementation(async () => { events.push("recheck"); });

            await expect(run(entry)).resolves.toEqual({ id: 1, name: "홍길동", status: "updated" });

            expect(serviceRecordLinkService.recordClientTransitionInTransaction)
                .toHaveBeenCalledWith(transaction, "branch-a", 1, before);
            expect(serviceRecordLinkService.recheckClientRecovery).toHaveBeenCalledWith("branch-a", 1);
            expect(serviceRecordLinkService.scheduleForServiceStart).not.toHaveBeenCalled();
            expect(events).toEqual(["record", "commit", "recheck"]);
        });

        it.each(entryPoints)("%s rechecks an active exit and keeps the write successful on recheck failure", async entry => {
            const { run, serviceRecordLinkService } = arrange("active");
            serviceRecordLinkService.recheckClientRecovery.mockRejectedValueOnce(new Error("recheck unavailable"));

            await expect(run(entry)).resolves.toEqual({ id: 1, name: "홍길동", status: "updated" });
            expect(serviceRecordLinkService.recheckClientRecovery).toHaveBeenCalledWith("branch-a", 1);
        });

        it.each(entryPoints)("%s does not recheck an unchanged or completed pre-booking exit", async entry => {
            for (const after of ["pre_booking", "completed"] as const) {
                const { run, serviceRecordLinkService } = arrange(after);

                await run(entry);

                expect(serviceRecordLinkService.recheckClientRecovery).not.toHaveBeenCalled();
            }
        });

        it("records the task's no-send decision in the same transaction as the eligible exit", async () => {
            const fixture = arrange("waiting");
            const impact = {
                availability: "available", effects: [], complete: true, affectedJobs: [],
                clientIdentity: "1".repeat(64), sourceGuard: "2".repeat(64),
            };
            const transaction = {
                ...fixture.transaction,
                client: { findFirst: jest.fn().mockResolvedValue({ id: 1, createdAt: new Date("2026-01-01") }) },
            };
            const automationRecords = {
                runTaskMutation: jest.fn(async (_context, _artifact, apply) => ({ result: (await apply(transaction)).result })),
            };
            const provider = new ClientWriteAgentCapabilitiesProvider(
                fixture.createClient as never,
                fixture.updateClient as never,
                fixture.findClient as never,
                fixture.clientRepository as never,
                fixture.prisma as never,
                fixture.serviceRecordLifecycle as never,
                fixture.holidayCalendar,
                undefined,
                fixture.triggerService as never,
                fixture.messageAutomationIntentService as never,
                { planClientWriteInTransaction: jest.fn().mockResolvedValue(impact) } as never,
                automationRecords as never,
                fixture.serviceRecordLinkService as never,
            );
            const capability = provider.getCapabilities().find((entry) => entry.meta.name === "clients.update")!;

            await expect(capability.executeApprovedTarget!({
                ...context,
                taskAutomation: {
                    actionId: "70000000-0000-4000-8000-000000000022",
                    taskId: "70000000-0000-4000-8000-000000000023",
                    taskRevision: 1,
                    capability: "clients.update",
                    branchId: "branch-a",
                    targetClientId: 1,
                    impact,
                    consent: { choice: "no" },
                    noSend: true,
                },
            } as never, { id: 1, endDate: "2026-12-15" }, "approved-target")).resolves.toEqual({ id: 1, name: "홍길동", status: "updated" });

            expect(automationRecords.runTaskMutation).toHaveBeenCalledTimes(1);
            expect(fixture.serviceRecordLinkService.scheduleForServiceStart).not.toHaveBeenCalled();
            expect(fixture.serviceRecordLinkService.recordClientTransitionInTransaction).toHaveBeenCalledWith(
                transaction, "branch-a", 1, fixture.before, false,
            );
            expect(fixture.serviceRecordLinkService.recheckClientRecovery).not.toHaveBeenCalled();
        });
    });

    it("replaces existing employee intents only for schedules the reviewed artifact actually re-staffed", async () => {
        const createClient = { execute: jest.fn().mockResolvedValue({ id: 7, name: "합성고객" }) };
        const updateClient = { execute: jest.fn(), executeApprovedTarget: jest.fn() };
        const findClient = { execute: jest.fn().mockResolvedValue(null) };
        const clientRepository = { findByPhone: jest.fn().mockResolvedValue(null) };
        const transaction = {
            client: { findFirst: jest.fn().mockResolvedValue({ id: 7, createdAt: new Date("2026-09-18T00:00:00.000Z") }) },
            employee_schedule: { findFirst: jest.fn().mockResolvedValue({ incarnationId: "70000000-0000-4000-8000-000000000031" }) },
            agent_action: { updateMany: jest.fn() },
        };
        const prisma = {
            $transaction: jest.fn(),
            area: { findFirst: jest.fn().mockResolvedValue({ id: "global" }) },
        };
        const serviceRecordLifecycle = {
            validatePeriodChange: jest.fn().mockResolvedValue(undefined),
            ensureAllForClient: jest.fn().mockResolvedValue([]),
        };
        const intent = { persistClientIntent: jest.fn().mockResolvedValue(undefined), persistScheduleIntent: jest.fn().mockResolvedValue(undefined) };
        function digest(character: string): string { return character.repeat(64); }
        function effect(kind: "employee-assignment" | "service-record-link", scheduleId: number) {
            return {
                kind, ruleId: kind === "service-record-link" ? "system:service_record_link" : "rule-assignment",
                scheduleId,
                recipientType: "primary-employee",
                templateKey: kind === "service-record-link" ? "SERVICE_RECORD_LINK" : "EMPLOYEE_ASSIGNED",
                change: kind === "service-record-link" ? "refresh" : "create",
                recipientDigest: digest("1"), sourceDigest: digest("2"), templateDigest: digest("3"),
                policyDigest: digest("4"), recipeDigest: digest("5"),
            };
        }
        // Mixed artifact: schedule 18 got a link-only change (no employee
        // mutation reviewed), schedule 20 got a reviewed employee-assignment
        // effect, and schedule 19 has a canceled link effect that stages nothing.
        const impact = {
            availability: "available",
            effects: [
                effect("service-record-link", 18),
                { ...effect("service-record-link", 19), change: "cancel" },
                effect("employee-assignment", 20),
            ],
            complete: true,
            clientIdentity: null,
            sourceGuard: digest("f"),
            affectedJobs: [],
        };
        const records = {
            runTaskMutation: jest.fn(async (
                _context: unknown,
                _artifact: unknown,
                prepare: (tx: typeof transaction) => Promise<{ clientId: number; result: Record<string, unknown> }>,
                stage: (tx: typeof transaction, batch: unknown) => Promise<void>,
            ) => {
                await prepare(transaction);
                await stage(transaction, {
                    authorities: [{
                        id: "70000000-0000-4000-8000-000000000024",
                        recordDigest: "6".repeat(64),
                        scopeDigest: "7".repeat(64),
                    }],
                    coverages: [],
                });
                return { actionId: "action-a", capability: "clients.create", resourceType: "client", resourceId: 7, result: { id: 7, name: "합성고객", status: "created" }, recordedAt: new Date().toISOString() };
            }),
        };
        const provider = new ClientWriteAgentCapabilitiesProvider(
            createClient as never,
            updateClient as never,
            findClient as never,
            clientRepository as never,
            prisma as never,
            serviceRecordLifecycle as never,
            createHolidayCalendarStub(), undefined,
            undefined,
            intent as never,
            { planClientWriteInTransaction: jest.fn().mockResolvedValue(impact) } as never,
            records as never,
        );
        const capability = provider.getCapabilities().find((entry) => entry.meta.name === "clients.create")!;
        await capability.execute({
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
            taskAutomation: {
                actionId: "70000000-0000-4000-8000-000000000022",
                taskId: "70000000-0000-4000-8000-000000000023",
                taskRevision: 1,
                capability: "clients.create", branchId: "branch-a", targetClientId: null, impact,
                consent: { choice: "yes", binding: { recipientRef: "recipient-a", templateRef: "template-a", effectDigest: digest("1"), policyDigest: digest("2"), consentEventId: "event-a" } }, noSend: false },
        } as never, { name: "합성고객", phone: "01012345678" });

        // The canceled link effect for schedule 19 stages nothing; only
        // schedules 18 and 20 persist intents.
        expect(intent.persistScheduleIntent).toHaveBeenCalledTimes(2);
        // Link-only consent: no employee replacement for schedule 18.
        expect(intent.persistScheduleIntent).toHaveBeenNthCalledWith(
            1,
            transaction,
            expect.objectContaining({ scheduleId: 18, replaceExisting: false, taskOrigin: true }),
        );
        // A reviewed employee-assignment effect may replace existing employee jobs.
        expect(intent.persistScheduleIntent).toHaveBeenNthCalledWith(
            2,
            transaction,
            expect.objectContaining({ scheduleId: 20, replaceExisting: true, taskOrigin: true }),
        );
    });

    it("does not stage an intent or refresh assignment jobs for a declined task", async () => {
        const setupResult = setup();
        const transaction = {
            client: { findFirst: jest.fn().mockResolvedValue({ id: 1, createdAt: new Date("2026-09-18T00:00:00.000Z") }) },
            employee_schedule: { findFirst: jest.fn() },
            agent_action: { updateMany: jest.fn() },
        };
        const effect = {
            kind: "client-rule", ruleId: "rule-client", scheduleId: null, recipientType: "client", templateKey: "CLIENT_GREETING", change: "refresh",
            recipientDigest: "a".repeat(64), sourceDigest: "b".repeat(64), templateDigest: "c".repeat(64), policyDigest: "d".repeat(64), recipeDigest: "e".repeat(64),
        };
        const impact = { availability: "available", effects: [effect], complete: true, clientIdentity: "1".repeat(64), sourceGuard: "f".repeat(64), affectedJobs: [] };
        const records = {
            runTaskMutation: jest.fn(async (_context: unknown, _artifact: unknown, prepare: (tx: typeof transaction) => Promise<unknown>, stage: (tx: typeof transaction, batch: unknown) => Promise<void>) => {
                await prepare(transaction);
                await stage(transaction, { authorities: [], coverages: [] });
                return { actionId: "action-a", capability: "clients.update", resourceType: "client", resourceId: 1, result: { id: 1, name: "홍길동", status: "updated" }, recordedAt: new Date().toISOString() };
            }),
        };
        const provider = new ClientWriteAgentCapabilitiesProvider(
            setupResult.createClient as never, setupResult.updateClient as never, setupResult.findClient as never,
            setupResult.clientRepository as never, { ...setupResult.prisma, area: { findFirst: jest.fn().mockResolvedValue({ id: "global" }) } } as never,
            setupResult.serviceRecordLifecycle as never, createHolidayCalendarStub(), undefined, setupResult.triggerService as never,
            setupResult.messageAutomationIntentService as never,
            { planClientWriteInTransaction: jest.fn().mockResolvedValue(impact) } as never,
            records as never,
        );
        const update = provider.getCapabilities().find((entry) => entry.meta.name === "clients.update")!;
        await update.executeApprovedTarget!({
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
            taskAutomation: { capability: "clients.update", taskId: "task-a", branchId: "branch-a", targetClientId: 1, targetVersion: "approved-target", impact,
                consent: { choice: "no", binding: null }, noSend: false },
        } as never, { id: 1, name: "새 이름" }, "approved-target");

        expect(setupResult.messageAutomationIntentService.persistScheduleIntent).not.toHaveBeenCalled();
        expect(setupResult.triggerService.syncEmployeeAssignmentRulesForClient).not.toHaveBeenCalled();
    });

    describe("a save may not change 예약 전 (rule 고객-04)", () => {
        const BODY_REFUSAL = "예약 상태는 [예약 확정]으로만 바꿀 수 있습니다.";
        const PRE_BOOKING_REPLACEMENT = "예약 전 고객은 제공인력 교체를 요청할 수 없습니다";
        const context = {
            principal: { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" },
            sessionId: "session-a", traceId: "trace-a", locale: "ko", actionId: "action-a",
        } as const;
        // The default existing client is confirmed, with a 2024 period: its date-derived status is "completed".
        const unconfirmed = { bookingConfirmedAt: null, serviceStatus: "pre_booking" };
        const lock = jest.mocked(lockServiceRecordWriteSet);
        const revertScope = { branchId: "branch-a", clientId: 1 };
        const revertLockCallOrder = (transaction: object) => {
            const callIndex = lock.mock.calls.findIndex(([tx, scope]) =>
                tx === transaction && scope.branchId === revertScope.branchId && scope.clientId === revertScope.clientId,
            );
            return lock.mock.invocationCallOrder[callIndex];
        };

        type Setup = ReturnType<typeof setup>;
        type Entry = "inspect" | "execute" | "executeApprovedTarget";
        const entries: Entry[] = ["inspect", "execute", "executeApprovedTarget"];
        const run = (arranged: Setup, entry: Entry, input: Record<string, unknown>) => {
            const capability = arranged.capabilities.find((candidate) => candidate.meta.name === "clients.update")!;
            return entry === "executeApprovedTarget"
                ? capability.executeApprovedTarget!(context, input, "approved-target")
                : capability[entry]!(context, input);
        };
        const writtenUpdates = (arranged: Setup, entry: Entry): Record<string, unknown> =>
            (entry === "execute" ? arranged.updateClient.execute : arranged.updateClient.executeApprovedTarget)
                .mock.calls[0]![2] as Record<string, unknown>;

        it.each(entries)("%s refuses an unconfirmed client's move to a date-derived state with the authored sentence", async (entry) => {
            const arranged = setup();
            Object.assign(arranged.existingClient, unconfirmed);

            const error = await run(arranged, entry, { id: 1, serviceStatus: "waiting" }).catch((cause: unknown) => cause);

            expect(error).toBeInstanceOf(AgentActionCertainFailureError);
            expect((error as Error).message).toBe(BODY_REFUSAL);
            expect(arranged.updateClient.execute).not.toHaveBeenCalled();
            expect(arranged.updateClient.executeApprovedTarget).not.toHaveBeenCalled();
        });

        it.each(entries)("%s refuses replacement_requested for an unconfirmed client with the request-replacement sentence", async (entry) => {
            const arranged = setup();
            Object.assign(arranged.existingClient, unconfirmed);

            await expect(run(arranged, entry, { id: 1, serviceStatus: "replacement_requested" }))
                .rejects.toThrow(PRE_BOOKING_REPLACEMENT);

            expect(arranged.updateClient.execute).not.toHaveBeenCalled();
            expect(arranged.updateClient.executeApprovedTarget).not.toHaveBeenCalled();
        });

        it.each(entries)("%s refuses moving a confirmed client back to pre_booking while it keeps its dates", async (entry) => {
            const arranged = setup();

            await expect(run(arranged, entry, { id: 1, serviceStatus: "pre_booking" }))
                .rejects.toThrow(BODY_REFUSAL);

            expect(arranged.updateClient.execute).not.toHaveBeenCalled();
            expect(arranged.updateClient.executeApprovedTarget).not.toHaveBeenCalled();
        });

        it.each(entries)("%s accepts pre_booking for a confirmed client whose same save clears its dates", async (entry) => {
            const arranged = setup();

            await expect(run(arranged, entry, { id: 1, startDate: null, endDate: null, serviceStatus: "pre_booking" }))
                .resolves.toBeDefined();
        });

        it.each(["execute", "executeApprovedTarget"] as const)("%s replaces a confirmed client's supplied date-derived status with the derived one (row 9)", async (entry) => {
            const arranged = setup();
            Object.assign(arranged.existingClient, { serviceStatus: "terminated" });

            await run(arranged, entry, { id: 1, serviceStatus: "waiting" });

            expect(writtenUpdates(arranged, entry)).toMatchObject({ serviceStatus: "completed" });
            const write = entry === "execute" ? arranged.updateClient.execute : arranged.updateClient.executeApprovedTarget;
            const revert = arranged.clientService.resolvePendingTerminationInTransaction;
            expect(lock).toHaveBeenCalledWith(arranged.transaction, revertScope);
            expect(revert).toHaveBeenCalledWith(
                arranged.transaction, revertScope, "reverted", { userId: "user-a" }, expect.any(Date),
            );
            expect(revertLockCallOrder(arranged.transaction)).toBeLessThan(revert.mock.invocationCallOrder[0]!);
            expect(revert.mock.invocationCallOrder[0]).toBeLessThan(write.mock.invocationCallOrder[0]!);
        });

        it.each(["execute", "executeApprovedTarget"] as const)("%s drops a serviceStatus equal to the effective one and treats null as the derived one (rows 2 and 3)", async (entry) => {
            const equal = setup();
            await run(equal, entry, { id: 1, address: "변경 주소", serviceStatus: "completed" });
            expect(writtenUpdates(equal, entry)).not.toHaveProperty("serviceStatus");

            const cleared = setup();
            await run(cleared, entry, { id: 1, address: "변경 주소", serviceStatus: null });
            expect(writtenUpdates(cleared, entry)).not.toHaveProperty("serviceStatus");

            const terminated = setup();
            Object.assign(terminated.existingClient, { serviceStatus: "terminated" });
            await run(terminated, entry, { id: 1, serviceStatus: null });
            expect(writtenUpdates(terminated, entry)).toMatchObject({ serviceStatus: "completed" });
            expect(terminated.clientService.resolvePendingTerminationInTransaction).toHaveBeenCalledTimes(1);
        });

        it("sends an approved terminated write to the core and refuses an unapproved write (row 10)", async () => {
            const arranged = setup();
            const input = { id: 1, serviceStatus: "terminated" };

            const unapproved = run(arranged, "execute", input);
            await expect(unapproved).rejects.toBeInstanceOf(AgentActionCertainFailureError);
            await expect(unapproved).rejects.toThrow("승인된 고객 정보로만 중단할 수 있어요.");
            expect(arranged.prisma.$transaction).not.toHaveBeenCalled();

            await expect(run(arranged, "executeApprovedTarget", input)).resolves.toMatchObject({ status: "updated" });
            expect(arranged.clientService.terminateInTransaction).toHaveBeenCalledTimes(1);
            expect(arranged.updateClient.execute).not.toHaveBeenCalled();
            expect(arranged.updateClient.executeApprovedTarget).not.toHaveBeenCalled();
        });

        it("execute refuses an unapproved termination that becomes new on the locked read", async () => {
            const arranged = setup();
            Object.assign(arranged.existingClient, { serviceStatus: "terminated" });
            arranged.clientRepository.findByIdForUpdate.mockResolvedValueOnce({
                ...arranged.existingClient, serviceStatus: "active",
            });

            const execution = run(arranged, "execute", { id: 1, serviceStatus: "terminated" });

            await expect(execution).rejects.toBeInstanceOf(AgentActionCertainFailureError);
            await expect(execution).rejects.toThrow("승인된 고객 정보로만 중단할 수 있어요.");
            expect(arranged.clientRepository.findByIdForUpdate).toHaveBeenCalledWith("branch-a", 1, arranged.transaction);
            expect(arranged.clientService.terminateInTransaction).not.toHaveBeenCalled();
            expect(arranged.updateClient.execute).not.toHaveBeenCalled();
        });

        it("execute refuses a status update when the locked status differs from the earlier read", async () => {
            const arranged = setup();
            arranged.clientRepository.findByIdForUpdate.mockResolvedValueOnce({
                ...arranged.existingClient, serviceStatus: "terminated",
            });

            const execution = run(arranged, "execute", { id: 1, serviceStatus: "waiting" });

            await expect(execution).rejects.toBeInstanceOf(AgentActionCertainFailureError);
            await expect(execution).rejects.toThrow("Client changed since the update was prepared");
            expect(arranged.clientRepository.findByIdForUpdate).toHaveBeenCalledWith("branch-a", 1, arranged.transaction);
            expect(arranged.clientService.resolvePendingTerminationInTransaction).not.toHaveBeenCalled();
            expect(arranged.updateClient.execute).not.toHaveBeenCalled();
        });

        it("applies the same rule on the task-automation branch of executeApprovedTarget", async () => {
            const setupResult = setup();
            const transaction = {
                client: { findFirst: jest.fn().mockResolvedValue({ id: 1, createdAt: new Date("2026-09-18T00:00:00.000Z") }) },
                employee_schedule: { findFirst: jest.fn() },
                agent_action: { updateMany: jest.fn() },
            };
            const impact = { availability: "available", effects: [], complete: true, clientIdentity: "1".repeat(64), sourceGuard: "f".repeat(64), affectedJobs: [] };
            const records = {
                runTaskMutation: jest.fn(async (_context: unknown, _artifact: unknown, prepare: (tx: typeof transaction) => Promise<unknown>) => {
                    await prepare(transaction);
                    return { actionId: "action-a", capability: "clients.update", resourceType: "client", resourceId: 1, result: { id: 1, name: "홍길동", status: "updated" }, recordedAt: new Date().toISOString() };
                }),
            };
            const provider = new ClientWriteAgentCapabilitiesProvider(
                setupResult.createClient as never, setupResult.updateClient as never, setupResult.findClient as never,
                setupResult.clientRepository as never, setupResult.prisma as never,
                setupResult.serviceRecordLifecycle as never, createHolidayCalendarStub(), undefined, setupResult.triggerService as never,
                setupResult.messageAutomationIntentService as never,
                { planClientWriteInTransaction: jest.fn().mockResolvedValue(impact) } as never,
                records as never,
                undefined, undefined, undefined, undefined, setupResult.clientService as never,
            );
            const update = provider.getCapabilities().find((entry) => entry.meta.name === "clients.update")!;
            const taskContext = {
                ...context,
                taskAutomation: { capability: "clients.update", taskId: "task-a", branchId: "branch-a", targetClientId: 1, targetVersion: "approved-target", impact,
                    consent: { choice: "no", binding: null }, noSend: false },
            } as never;

            Object.assign(setupResult.existingClient, unconfirmed);
            await expect(update.executeApprovedTarget!(taskContext, { id: 1, serviceStatus: "active" }, "approved-target"))
                .rejects.toThrow(BODY_REFUSAL);
            expect(records.runTaskMutation).not.toHaveBeenCalled();
            expect(setupResult.updateClient.executeApprovedTarget).not.toHaveBeenCalled();

            Object.assign(setupResult.existingClient, { bookingConfirmedAt: new Date("2024-01-01"), serviceStatus: "terminated" });
            await update.executeApprovedTarget!(taskContext, { id: 1, serviceStatus: "waiting" }, "approved-target");
            expect(setupResult.updateClient.executeApprovedTarget).toHaveBeenCalledWith(
                "branch-a", 1, expect.objectContaining({ serviceStatus: "completed" }), "approved-target", transaction, expect.anything(),
            );
            const revert = setupResult.clientService.resolvePendingTerminationInTransaction;
            expect(lock).toHaveBeenCalledWith(transaction, revertScope);
            expect(revert).toHaveBeenCalledWith(
                transaction, revertScope, "reverted", { userId: "user-a" }, expect.any(Date),
            );
            expect(revertLockCallOrder(transaction)).toBeLessThan(revert.mock.invocationCallOrder[0]!);
            expect(revert.mock.invocationCallOrder[0]).toBeLessThan(setupResult.updateClient.executeApprovedTarget.mock.invocationCallOrder[0]!);
        });

        describe("reconcile", () => {
            const reconcile = (arranged: Setup, input: Record<string, unknown>) =>
                arranged.capabilities.find((candidate) => candidate.meta.name === "clients.update")!
                    .reconcile!(context, input, null);
            const succeeded = { status: "succeeded", result: { id: 1, name: "홍길동", status: "updated" } };

            it("does not report uncertain when the stored status is what the rule stored instead of the approved one", async () => {
                // Row 9: approved "waiting", the rule stored the derived "completed".
                const derived = setup();
                Object.assign(derived.existingClient, { serviceStatus: "completed" });
                await expect(reconcile(derived, { id: 1, serviceStatus: "waiting" })).resolves.toEqual(succeeded);

                // Row 2: approved null is the derived status.
                const cleared = setup();
                Object.assign(cleared.existingClient, { serviceStatus: "completed" });
                await expect(reconcile(cleared, { id: 1, serviceStatus: null })).resolves.toEqual(succeeded);

                // Row 3: approved equals the effective status, so nothing was stored for it.
                const equal = setup();
                Object.assign(equal.existingClient, { serviceStatus: "active" });
                await expect(reconcile(equal, { id: 1, serviceStatus: "completed" })).resolves.toEqual(succeeded);
            });

            it("still reports uncertain for a genuinely different stored status", async () => {
                const manual = setup();
                Object.assign(manual.existingClient, { serviceStatus: "completed" });
                await expect(reconcile(manual, { id: 1, serviceStatus: "terminated" }))
                    .resolves.toMatchObject({ status: "uncertain" });

                // A refused request never applied, so the raw comparison stays.
                const refused = setup();
                Object.assign(refused.existingClient, unconfirmed);
                await expect(reconcile(refused, { id: 1, serviceStatus: "waiting" }))
                    .resolves.toMatchObject({ status: "uncertain" });
            });

            it("keeps every other field of the comparison", async () => {
                const arranged = setup();
                Object.assign(arranged.existingClient, { serviceStatus: "completed" });
                await expect(reconcile(arranged, { id: 1, serviceStatus: "waiting", name: "다른 이름" }))
                    .resolves.toMatchObject({ status: "uncertain" });
            });
        });
    });
});

describe("RULE-2 r4.19 existing client-intent staging owner", () => {
    it.each([
        ["caregiver-only", "yes", false, ["caregiver-service"], "refresh", 1],
        ["mixed", "yes", false, ["client-rule", "caregiver-service"], "refresh", 1],
        ["denied", "no", false, ["caregiver-service"], "refresh", 0],
        ["no-send", "yes", true, ["caregiver-service"], "refresh", 0],
        ["cancel-only", "yes", false, ["caregiver-service"], "cancel", 0],
    ] as const)("%s stages only its authorized existing client intent", async (_label, choice, noSend, kinds, change, expected) => {
        const transaction = { marker: "caller transaction" };
        const intent = { persistClientIntent: jest.fn(async () => undefined), persistScheduleIntent: jest.fn(async () => undefined) };
        const provider = new ClientWriteAgentCapabilitiesProvider(undefined as never, undefined as never, undefined as never, undefined as never,
            undefined as never, undefined as never, undefined as never, undefined, undefined, intent as never);
        const branchId = "77000000-0000-4000-8000-000000000001";
        const artifact = { actionId: "77000000-0000-4000-8000-000000000002", taskId: "77000000-0000-4000-8000-000000000003", taskRevision: 2,
            branchId, consent: { choice }, noSend, impact: { effects: kinds.map((kind) => ({ kind, change, scheduleId: kind === "client-rule" ? null : 91 })) } };
        const batch = { authorities: [{ id: "77000000-0000-4000-8000-000000000004", recordDigest: "a".repeat(64), scope: {
            branchId, clientId: 7, clientIdentity: "b".repeat(64), kind: "caregiver-service", ruleId: "caregiver-child", scheduleId: 91, scheduleIdentity: "c".repeat(64), recipientType: "primary-employee",
        } }], coverages: [] };
        await (provider as unknown as { stageTaskAutomation(tx: unknown, artifact: unknown, batch: unknown, clientId: number | null): Promise<void> })
            .stageTaskAutomation(transaction, artifact, batch, 7);
        expect(intent.persistClientIntent).toHaveBeenCalledTimes(expected);
        expect(intent.persistScheduleIntent).not.toHaveBeenCalled();
        if (expected) expect(intent.persistClientIntent).toHaveBeenCalledWith(transaction, expect.objectContaining({ branchId, clientId: 7,
            includePast: true, suppressGreeting: false, taskOrigin: true, intentAt: expect.any(Date), taskAutomationReference: expect.objectContaining({ version: 1, actionId: artifact.actionId, taskId: artifact.taskId, taskRevision: 2 }) }));
    });
});
