import type { Provider } from "@nestjs/common";
import { MODULE_METADATA } from "@nestjs/common/constants";
import { ScheduleModule, SchedulerRegistry } from "@nestjs/schedule";
import { SCHEDULE_CRON_OPTIONS } from "@nestjs/schedule/dist/schedule.constants";
import { Test } from "@nestjs/testing";

import { ActionCoordinatorService } from "application/agent/action-coordinator.service";
import { AgentFlagsService } from "application/agent/agent-flags.service";
import { AgentTaskPolicyService } from "application/agent/agent-task-policy.service";
import { AGENT_TASK_REVIEW, type AgentTaskReviewPort } from "application/agent/agent-task-review.port";
import { AgentTaskService } from "application/agent/agent-task.service";
import { CapabilityRegistryService } from "application/agent/capability-registry.service";
import { HolidayCalendarService } from "application/services/holiday-calendar.service";
import type { AgentTaskEntity } from "domain/entities/agent-task.entity";
import type { PreparedAgentTaskReview } from "domain/repositories/agent-linked-action.types";
import { AgentTaskController } from "interface/controllers/agent-task.controller";
import { AgentModule } from "./agent.module";
import { ClientModule } from "./client.module";
import { AGENT_TASK_REPOSITORY } from "domain/repositories/agent-task.repository.interface";
import { CLIENT_REPOSITORY } from "domain/repositories/client.repository.interface";
import { PrismaAgentTaskRepository } from "infrastructure/database/repositories/prisma-agent-task.repository";
import { SbClientRepository } from "infrastructure/database/repositories/sb.client.repository";
import { createHolidayCalendarStub } from "../test/utils/holiday-calendar.stub";

function getTaskReviewProvider(): Provider {
    const providers = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AgentModule) as Provider[];
    const provider = providers.find((entry) => typeof entry === "object" && entry.provide === AGENT_TASK_REVIEW);
    if (!provider) throw new Error("AgentModule does not provide AGENT_TASK_REVIEW");
    return provider;
}

describe("AgentModule task wiring", () => {
    it("imports the module that supplies the client termination preview", () => {
        expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, AgentModule)).toContain(ClientModule);
    });

    it("registers task service, controller, and scoped repository adapters", () => {
        const providers = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AgentModule) as unknown[];
        const controllers = Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AgentModule) as unknown[];

        expect(providers).toContain(AgentTaskService);
        expect(providers).toContain(AgentTaskPolicyService);
        expect(controllers).toContain(AgentTaskController);
        expect(providers).toContainEqual({ provide: AGENT_TASK_REPOSITORY, useClass: PrismaAgentTaskRepository });
        expect(providers).toContainEqual({ provide: CLIENT_REPOSITORY, useClass: SbClientRepository });
    });

    it("emits a resolvable constructor type for every non-injected parameter of every class provider", () => {
        // Regression guard for the Nest DI metadata defect: an `import type`
        // of a constructor-injected dependency erases its design:paramtypes
        // entry (emitted as bare Function/Object/undefined), which compiles
        // and passes manual instantiation but fails every module boot. This
        // scans the module metadata offline — no Nest module is compiled.
        const providers = Reflect.getMetadata(MODULE_METADATA.PROVIDERS, AgentModule) as unknown[];
        expect(Array.isArray(providers)).toBe(true);

        const offenders: string[] = [];
        for (const provider of providers) {
            // Object-style providers ({ provide, useClass|useExisting|useValue|useFactory })
            // resolve through their own token, not from emitted paramtypes.
            if (typeof provider !== "function") {
                continue;
            }

            const paramTypes = (Reflect.getMetadata("design:paramtypes", provider) ?? []) as unknown[];
            const selfDeclared = (Reflect.getMetadata("self:paramtypes", provider) ?? []) as Array<{
                index: number;
                param: unknown;
            }>;
            const injectedIndexes = new Set(selfDeclared.map((entry) => entry.index));

            paramTypes.forEach((emitted, index) => {
                // Explicit @Inject(...) tokens resolve by token, not by type.
                if (injectedIndexes.has(index)) {
                    return;
                }
                const resolvable = typeof emitted === "function" && emitted !== Function && emitted !== Object;
                if (!resolvable) {
                    const emittedLabel = typeof emitted === "function" ? emitted.name : String(emitted);
                    offenders.push(
                        `${provider.name || "<anonymous>"} constructor parameter [${index}] emitted ${emittedLabel}`,
                    );
                }
            });
        }

        expect(offenders).toEqual([]);
    });

    it("resolves the task service and both repository tokens with mocked adapters", async () => {
        const module = await Test.createTestingModule({
            providers: [
                AgentTaskService,
                AgentTaskPolicyService,
                { provide: AGENT_TASK_REPOSITORY, useValue: {} },
                { provide: CLIENT_REPOSITORY, useValue: {} },
                { provide: HolidayCalendarService, useValue: createHolidayCalendarStub() },
                { provide: AgentFlagsService, useValue: {} },
                { provide: CapabilityRegistryService, useValue: {} },
            ],
        }).compile();

        expect(module.get(AgentTaskService)).toBeInstanceOf(AgentTaskService);
        expect(module.get(AGENT_TASK_REPOSITORY)).toEqual({});
        expect(module.get(CLIENT_REPOSITORY)).toEqual({});
    });

    it("registers each action coordinator cron job exactly once", async () => {
        const prototype = ActionCoordinatorService.prototype;
        const cronMethods = Object.values(Object.getOwnPropertyDescriptors(prototype)).filter(
            ({ value }) => typeof value === "function" && Reflect.hasOwnMetadata(SCHEDULE_CRON_OPTIONS, value),
        );
        const module = await Test.createTestingModule({
            imports: [ScheduleModule.forRoot()],
            providers: [
                { provide: ActionCoordinatorService, useValue: Object.create(prototype) },
                getTaskReviewProvider(),
            ],
        }).compile();

        jest.useFakeTimers();
        try {
            await module.init();
            expect(module.get(SchedulerRegistry).getCronJobs().size).toBe(cronMethods.length);
        } finally {
            // ScheduleModule stops all registered jobs during context shutdown.
            await module.close().finally(() => jest.useRealTimers());
        }
    });

    it("delegates task review through a plain object distinct from the coordinator", async () => {
        const task = { taskId: "task-a" } as AgentTaskEntity;
        const principal = { userId: "user-a", branchId: "branch-a", globalRole: "admin", branchRole: "admin" };
        const prepared = { taskId: task.taskId } as PreparedAgentTaskReview;
        const prepareTaskReview = jest.fn<Promise<PreparedAgentTaskReview>, Parameters<AgentTaskReviewPort["prepareTaskReview"]>>()
            .mockResolvedValue(prepared);
        const coordinator = Object.assign(Object.create(ActionCoordinatorService.prototype), { prepareTaskReview });
        const module = await Test.createTestingModule({
            providers: [{ provide: ActionCoordinatorService, useValue: coordinator }, getTaskReviewProvider()],
        }).compile();

        try {
            const reviewPort = module.get<AgentTaskReviewPort>(AGENT_TASK_REVIEW);
            expect(reviewPort).not.toBe(coordinator);
            expect(Object.getPrototypeOf(reviewPort)).toBe(Object.prototype);
            await expect(reviewPort.prepareTaskReview(task, principal)).resolves.toBe(prepared);
            expect(prepareTaskReview).toHaveBeenCalledTimes(1);
            expect(prepareTaskReview.mock.calls[0]?.[0]).toBe(task);
            expect(prepareTaskReview.mock.calls[0]?.[1]).toBe(principal);
        } finally {
            await module.close();
        }
    });
});
