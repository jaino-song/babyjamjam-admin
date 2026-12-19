import { PROBLEM_CATALOG } from "@babyjamjam/shared/errors/problem-details";
import { isValidBirthdayIsoDate } from "@babyjamjam/shared/utils/birthday";
import { BadRequestException, ConflictException, Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma } from "@prisma/client";
import { z } from "zod";

import { AgentCapabilityProvider } from "application/agent/capability.decorator";
import type { AgentCapabilityProviderContract, CapabilityDefinition } from "application/agent/capability.types";
import { CreateClientUsecase, isTerminatedClientCreateRefusal } from "./create-client.usecase";
import { FindClientByIdUsecase } from "./find-client-by-id.usecase";
import { ClientTargetVersionMismatchError, UpdateClientUsecase } from "./update-client.usecase";
import type { AgentFormField } from "@babyjamjam/shared";
import { clientAgentTargetSnapshot, clientAgentTargetVersion } from "./client-agent-target";
import { AgentActionCertainFailureError } from "application/agent/action-coordinator.service";
import { readAgentActionEffect, recordAgentActionEffect } from "application/agent/agent-action-effect-receipt";
import type { AgentContext } from "application/agent/agent-context";
import { AgentAutomationRecordRefusedError, AgentAutomationRecordStoreService, agentAutomationTaskCommitReference, type AgentAutomationCommittedBatch, type AgentAutomationTaskMutation } from "application/agent/agent-automation-record-store.service";
import type { AgentTaskAutomationArtifact } from "application/agent/agent-task-automation-artifact";
import { canonicalTaskAutomationImpact } from "application/agent/agent-task-automation-artifact";
import { agentAutomationGrandfatheredFingerprint } from "application/agent/agent-automation-coverage";
import { agentAutomationScheduleIdentity } from "application/agent/agent-automation-consent";
import { agentBindingHash } from "domain/repositories/agent-linked-action.types";
import type { AgentAutomationCoverageScope, AgentAutomationEffect, AgentAutomationGrandfatheredScope } from "domain/entities/agent-automation-consent";
import { normalizeClientPricing } from "domain/services/client-pricing";
import {
    normalizeClientCreateInput,
    normalizeClientUpdateInput,
    normalizeMergedClientPricing,
    requestedClientDurationChange,
} from "./client-write-normalization";
import {
    assertAllowedClientArea,
    assertAllowedServiceStatus,
    assertPhoneAvailable,
    assertClientPhoneInput,
    mergeAndValidateClientServicePeriod,
    parseClientDate,
    resolveSavedServiceStatus,
} from "./client-write-validation";
import { CLIENT_REPOSITORY, IClientRepository } from "domain/repositories/client.repository.interface";
import { KOREAN_WON_INPUT_PATTERN } from "domain/value-objects/money.vo";
import { SERVICE_STATUS, SERVICE_STATUS_VALUES, ServiceStatusType } from "domain/value-objects/service-status.vo";
import { PrismaService } from "infrastructure/database/prisma.service";
import { ServiceRecordLifecycleService } from "application/services/service-record-lifecycle.service";
import {
    readContractInfoInTransaction,
    recordContractInfoChangeInTransaction,
    type ContractInfoSnapshot,
} from "application/services/client-contract-info-change";
import { ClientNoteService } from "application/services/client-note.service";
import { MessageAutomationBranchLockService } from "application/services/message-automation-branch-lock.service";
import { permitsRecordLinkRecovery, recordLinkClientStatus } from "infrastructure/database/repositories/record-link-recovery.repository";
import { ServiceRecordLinkService } from "application/services/service-record-link.service";
import {
    isVoucherServiceLabel,
    ResolveVoucherServiceSelectionUsecase,
} from "application/usecases/voucher-price-info/resolve-voucher-service-selection.usecase";
import { MessageTriggerService } from "application/services/message-trigger.service";
import { MessageAutomationIntentService } from "application/services/message-automation-intent.service";
import { CLIENT_AUTOMATION_IMPACT, type ClientAutomationImpactPort, type ClientAutomationWriteValues } from "domain/ports/client-automation-impact.port";
import { HolidayCalendarService } from "application/services/holiday-calendar.service";
import type { KrBusinessDayCalendar } from "domain/utils/business-days";
import { ClientService } from "application/services/client.service";
import { ClientEndDateChangeService } from "application/services/client-end-date-change.service";
import { buildClientTerminationConfirmation } from "application/services/client-termination-confirmation";
import { lockServiceRecordWriteSet } from "application/policies/service-record-write-lock.policy";
import { CAPABILITY_CATALOG_BY_NAME } from "application/agent/capability-catalog";

const DateOnlyInput = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
    const parsed = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}, "Invalid calendar date");
const DateInputValue = z.union([
    DateOnlyInput,
    z.string().datetime({ offset: true }),
]);
const DateInput = DateInputValue.nullable().optional();
const KoreanWonInput = z.string().trim().regex(
    KOREAN_WON_INPUT_PATTERN,
    "Amount must be a whole Korean-won value with no trailing text or decimals",
);

const ClientBirthdaySchema = z.string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Birthday must use YYYY-MM-DD")
    .refine(isValidBirthdayIsoDate, "Birthday must be a valid YYYY-MM-DD date")
    .nullable()
    .optional();

const ClientWriteFields = z.object({
    name: z.string().trim().min(1).max(120),
    address: z.string().trim().max(300).nullable().optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    type: z.string().trim().max(40).nullable().optional(),
    duration: z.number().int().nonnegative().nullable().optional(),
    fullPrice: KoreanWonInput.max(40).nullable().optional(),
    grant: KoreanWonInput.max(80).nullable().optional(),
    actualPrice: KoreanWonInput.max(40).nullable().optional(),
    startDate: DateInput,
    endDate: DateInput,
    careCenter: z.boolean().nullable().optional(),
    voucherClient: z.boolean().optional(),
    birthday: ClientBirthdaySchema,
    dueDate: DateInput,
    birthDate: DateInput,
    serviceStatus: z.enum([...SERVICE_STATUS_VALUES] as [ServiceStatusType, ...ServiceStatusType[]]).nullable().optional(),
    breastPump: z.boolean().optional(),
    areaId: z.string().max(100).nullable().optional(),
});

const CreateClientSchema = ClientWriteFields.extend({
    phone: z.string().trim().min(1).max(40),
});
type CreateClientInput = z.infer<typeof CreateClientSchema>;
const CLIENT_MUTABLE_FIELD_KEYS = Object.keys(ClientWriteFields.shape);
const UpdateClientSchema = ClientWriteFields.partial().extend({
    id: z.number().int().positive(),
    targetVersion: z.string().min(1).optional(),
}).superRefine((value, context) => {
    if (!CLIENT_MUTABLE_FIELD_KEYS.some((key) => value[key as keyof typeof value] !== undefined)) {
        context.addIssue({ code: "custom", message: "At least one client field must be updated" });
    }
});
type UpdateClientInput = z.infer<typeof UpdateClientSchema>;
const ClientWriteOutputSchema = z.object({ id: z.number().int().positive(), name: z.string(), status: z.string() });
const CLIENT_FORM_FIELDS: AgentFormField[] = [
    { name: "name", label: "산모 이름", type: "text", required: true },
    { name: "phone", label: "전화번호", type: "text", required: true },
    { name: "type", label: "서비스 유형", type: "text" },
    { name: "duration", label: "이용 기간", type: "number" },
    { name: "dueDate", label: "출산 예정일", type: "date" },
    { name: "startDate", label: "서비스 시작일", type: "date" },
    { name: "endDate", label: "서비스 종료일", type: "date" },
];
const CLIENT_UPDATE_FORM_FIELDS: AgentFormField[] = [
    { name: "id", label: "고객 ID", type: "number", required: true },
    ...CLIENT_FORM_FIELDS.map((field) => ({ ...field, required: false })),
];
const CLIENT_BRANCH_PHONE_UNIQUE_CONSTRAINT = "client_branch_phone_normalized_key";

function isClientBranchPhoneUniqueViolation(error: unknown): boolean {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002") return false;

    const target = error.meta?.["target"];
    if (target === CLIENT_BRANCH_PHONE_UNIQUE_CONSTRAINT) return true;
    if (!Array.isArray(target) || target.length !== 2) return false;

    const fields = target.map(String);
    const phoneField = fields.includes("phoneNormalized")
        || fields.includes("phone_normalized")
        || fields.includes("phone");
    return phoneField && (fields.includes("branchId") || fields.includes("branch_id"));
}

function clientPhoneConflictError(): AgentActionCertainFailureError {
    return new AgentActionCertainFailureError("A client with this phone already exists in this branch");
}

function assertAgentClientPhone(phone: string | null | undefined): void {
    try {
        assertClientPhoneInput(phone);
    } catch (error) {
        if (error instanceof BadRequestException) {
            throw new AgentActionCertainFailureError(validationErrorMessage(error));
        }
        throw error;
    }
}

function sameClientValue(actual: unknown, expected: unknown): boolean {
    if (actual instanceof Date && typeof expected === "string") {
        // 이 비교 경로에서 포인터는 사용자에게 노출되지 않는다: 파싱만 재사용한다.
        return actual.toISOString() === parseClientDate(expected, "startDate")?.toISOString();
    }
    return JSON.stringify(actual) === JSON.stringify(expected);
}

function rethrowClientUpdateFailure(error: unknown): never {
    if (error instanceof ConflictException) {
        const response = error.getResponse();
        if (typeof response === "object" && "code" in response && response.code === "CLIENT_SESSION_CUT_FIELDS_LOCKED") {
            throw new AgentActionCertainFailureError(PROBLEM_CATALOG.CLIENT_SESSION_CUT_FIELDS_LOCKED.detail["ko-KR"]);
        }
    }
    throw error;
}

function validationErrorMessage(error: BadRequestException | ConflictException): string {
    const response = error.getResponse();
    if (typeof response === "string") return response;
    if (response && typeof response === "object") {
        const responseObject = response as { message?: unknown; code?: unknown; errors?: unknown };
        // 공개 문제 계약(BadRequest + errors[])에서는 첫 파트너 오류의 정본 문구를 읽는다.
        const firstError = Array.isArray(responseObject.errors) ? responseObject.errors[0] : undefined;
        if (firstError && typeof firstError === "object" && typeof (firstError as { detail?: unknown }).detail === "string") {
            return (firstError as { detail: string }).detail;
        }
        const message = responseObject.message;
        if (Array.isArray(message)) return message.join(", ");
        if (typeof message === "string") return message;
        const code = responseObject.code;
        if (typeof code === "string") return code;
    }
    return error.message;
}

function normalizeAgentClientWrite<T>(normalize: () => T): T {
    try {
        return normalize();
    } catch (error) {
        if (error instanceof BadRequestException || error instanceof ConflictException) {
            throw new AgentActionCertainFailureError(validationErrorMessage(error));
        }
        throw error;
    }
}

async function validateClientServicePeriod(
    lifecycle: Pick<ServiceRecordLifecycleService, "validatePeriodChange">,
    params: {
        branchId: string;
        clientId: number;
        startDate?: Date | null;
        endDate?: Date | null;
        duration?: number | null;
    },
    transaction?: Prisma.TransactionClient,
): Promise<void> {
    try {
        await lifecycle.validatePeriodChange(params, transaction);
    } catch (error) {
        if (error instanceof BadRequestException || error instanceof ConflictException) {
            throw new AgentActionCertainFailureError(validationErrorMessage(error));
        }
        throw error;
    }
}

/**
 * The status a reconcile should expect the stored client to carry for an
 * approved `serviceStatus`: what the save rule would have stored, or
 * `undefined` where it stores nothing (the stored status already is the
 * approved effective one). A refusal means the write never applied, so the
 * raw approved value is compared and a mismatch stays "uncertain".
 */
function approvedServiceStatusAfterSave(
    existing: ClientStatusInputs,
    approved: string | null,
): string | null | undefined {
    try {
        return resolveSavedServiceStatus({
            currentServiceStatus: existing.serviceStatus ?? null,
            bookingConfirmedAt: existing.bookingConfirmedAt,
            startDate: existing.startDate ?? null,
            endDate: existing.endDate ?? null,
            suppliedServiceStatus: approved,
        });
    } catch (error) {
        if (error instanceof BadRequestException) return approved;
        throw error;
    }
}

/**
 * Validates an agent client write. For an UPDATE it also applies the save rule
 * for `serviceStatus` (rule 고객-04): it either refuses, or rewrites `updates`
 * in place — deleting `serviceStatus` where nothing is to be stored, replacing
 * it where the rule decides the value — so every caller (`inspect`, `execute`,
 * `executeApprovedTarget`) hands the usecase the same status. The check runs on
 * the unlocked `existing` snapshot, which is this path's design; only the
 * service's own `update` re-checks under the row lock.
 */
async function validateClientWrite(
    prisma: PrismaService,
    repository: Pick<IClientRepository, "findByPhone">,
    branchId: string,
    existing: {
        id: number;
        startDate: Date | null;
        endDate: Date | null;
        serviceStatus?: string | null;
        bookingConfirmedAt?: Date | null;
    } | null,
    updates: {
        areaId?: string | null;
        phone?: string | null;
        serviceStatus?: string | null;
        startDate?: Date | null;
        endDate?: Date | null;
        duration?: number | null;
    },
): Promise<void> {
    try {
        assertAllowedServiceStatus(updates.serviceStatus);
        await assertAllowedClientArea(prisma, branchId, updates.areaId);
        await assertPhoneAvailable(repository, branchId, updates.phone, existing?.id);
        if (existing && updates.serviceStatus !== undefined) {
            const mergedPeriod = mergeAndValidateClientServicePeriod(existing, updates);
            const savedServiceStatus = resolveSavedServiceStatus({
                currentServiceStatus: existing.serviceStatus ?? null,
                bookingConfirmedAt: existing.bookingConfirmedAt ?? null,
                startDate: mergedPeriod.startDate,
                endDate: mergedPeriod.endDate,
                suppliedServiceStatus: updates.serviceStatus,
            });
            if (savedServiceStatus === undefined) {
                delete updates.serviceStatus;
            } else {
                updates.serviceStatus = savedServiceStatus;
            }
        }
    } catch (error) {
        if (error instanceof BadRequestException || error instanceof ConflictException) {
            throw new AgentActionCertainFailureError(validationErrorMessage(error));
        }
        throw error;
    }
}

type ClientStatusInputs = {
    bookingConfirmedAt: Date | null;
    id: number;
    serviceStatus?: string | null;
    startDate?: Date | null;
    endDate?: Date | null;
};

function isNewTermination(existing: ClientStatusInputs, updates: Pick<ClientAutomationWriteValues, "serviceStatus">): boolean {
    // Normalization preserves an explicit terminated status, so we can reject
    // mixed requests before normalizing their other fields.
    return existing.serviceStatus !== SERVICE_STATUS.TERMINATED && updates.serviceStatus === SERVICE_STATUS.TERMINATED;
}

function assertStatusOnlyTermination(rawInput: unknown): void {
    const requestedKeys = Object.keys(rawInput as UpdateClientInput);
    if (requestedKeys.some((key) => key !== "id" && key !== "targetVersion" && key !== "serviceStatus")) {
        throw new AgentActionCertainFailureError("중단은 다른 수정과 함께 저장할 수 없어요. 다른 수정을 먼저 저장한 뒤 중단해 주세요.");
    }
}

@Injectable()
@AgentCapabilityProvider()
export class ClientWriteAgentCapabilitiesProvider implements AgentCapabilityProviderContract {
    private readonly logger = new Logger(ClientWriteAgentCapabilitiesProvider.name);

    constructor(
        private readonly createClient: CreateClientUsecase,
        private readonly updateClient: UpdateClientUsecase,
        private readonly findClient: FindClientByIdUsecase,
        @Inject(CLIENT_REPOSITORY)
        private readonly clientRepository: IClientRepository,
        private readonly prisma: PrismaService,
        private readonly serviceRecordLifecycleService: ServiceRecordLifecycleService,
        private readonly holidayCalendar: HolidayCalendarService,
        @Optional() private readonly voucherServiceSelection?: ResolveVoucherServiceSelectionUsecase,
        @Optional() private readonly triggerService?: MessageTriggerService,
        @Optional() private readonly messageAutomationIntentService?: MessageAutomationIntentService,
        @Optional() @Inject(CLIENT_AUTOMATION_IMPACT) private readonly automationImpact?: ClientAutomationImpactPort,
        @Optional() private readonly automationRecords?: AgentAutomationRecordStoreService,
        @Optional() private readonly serviceRecordLinkService?: ServiceRecordLinkService,
        @Optional() private readonly messageAutomationBranchLock?: MessageAutomationBranchLockService,
        @Optional() private readonly clientNoteService?: ClientNoteService,
        @Optional() private readonly configService?: ConfigService,
        @Optional() private readonly clientService?: ClientService,
        @Optional() private readonly clientEndDateChangeService?: ClientEndDateChangeService,
    ) {}

    getCapabilities(): CapabilityDefinition[] {
        const common = {
            domain: "clients",
            version: "1.0.0",
            requiredRoles: ["owner", "admin", "manager"],
            sideEffect: true,
            risk: "reversible-write" as const,
            renderer: "action-proposal" as const,
            approvalPolicy: "structured" as const,
            idempotencyPolicy: "action-id" as const,
        };
        return [
            {
                meta: {
                    ...common,
                    name: "clients.create",
                    description: "Create a client: ask only for missing facts, complete read-only lookups first, then invoke the write tool immediately once required facts are resolved. Never ask the user for conversational confirmation; the structured proposal card is the sole mandatory approval.",
                    flagKey: "agent.capability.clients.create",
                },
                inputSchema: CreateClientSchema,
                outputSchema: ClientWriteOutputSchema,
                formFields: CLIENT_FORM_FIELDS,
                planAutomationImpact: async (context, rawInput, taskId) => {
                    if (!this.automationImpact) throw new Error("Automation planning unavailable");
                    const input = CreateClientSchema.parse(rawInput);
                    const calendar = await this.holidayCalendar.forBranch(context.principal.branchId, { fresh: true });
                    const values = normalizeClientCreateInput(input, calendar);
                    return this.automationImpact.planClientWrite(context.principal.branchId,
                        { kind: "create", taskId, values: this.automationValues(values) });
                },
                canonicalizeInput: (_context, input: CreateClientInput) => {
                    assertAgentClientPhone(input.phone);
                    if (isVoucherServiceLabel(input.type)) {
                        if (input.voucherClient === false) {
                            return Promise.reject(new AgentActionCertainFailureError("voucherClient=false conflicts with a voucher type; remove the contradiction or provide a non-voucher type"));
                        }
                        if (!this.voucherServiceSelection) {
                            return Promise.reject(new AgentActionCertainFailureError("Voucher price lookup is unavailable; provide an exact non-voucher type or try again"));
                        }
                        return this.voucherServiceSelection.execute({
                            type: input.type,
                            startDate: input.startDate,
                            duration: input.duration,
                        }).then((selection) => ({
                            ...input,
                            voucherClient: true,
                            type: selection.type,
                            duration: selection.duration,
                            fullPrice: selection.fullPrice,
                            grant: selection.grant,
                            actualPrice: selection.actualPrice,
                        }));
                    }

                    const voucherClient = input.voucherClient ?? false;
                    return {
                        ...input,
                        voucherClient,
                        ...normalizeClientPricing({
                            voucherClient,
                            type: input.type ?? null,
                            fullPrice: input.fullPrice ?? null,
                            grant: input.grant ?? null,
                            actualPrice: input.actualPrice ?? null,
                        }),
                    };
                },
                execute: async (context, rawInput) => {
                    const input = CreateClientSchema.parse(rawInput);
                    assertAgentClientPhone(input.phone);
                    // SAVED computation: decides whether the write is accepted and what is persisted.
                    const calendar = await this.holidayCalendar.forBranch(context.principal.branchId, { fresh: true });
                    const write = normalizeAgentClientWrite(() => normalizeClientCreateInput(input, calendar));
                    await validateClientWrite(this.prisma, this.clientRepository, context.principal.branchId, null, write);
                    try {
                        if (context.taskAutomation) {
                            return await this.executeTaskClientMutation(context, "clients.create", write, undefined, calendar);
                        }
                        return await this.prisma.$transaction(async (transaction) => {
                            const client = await this.createClient.execute(context.principal.branchId, write, transaction, calendar);
                            await this.serviceRecordLifecycleService.ensureAllForClient(client.id, transaction, calendar);
                            const result = { id: client.id, name: client.name, status: "created" };
                            await recordAgentActionEffect(transaction, context, "clients.create", "client", client.id, result);
                            return result;
                        });
                    } catch (error) {
                        if (isTerminatedClientCreateRefusal(error)) {
                            throw new AgentActionCertainFailureError(PROBLEM_CATALOG.CLIENT_SERVICE_STATUS_INVALID.detail["ko-KR"]);
                        }
                        if (isClientBranchPhoneUniqueViolation(error)) throw clientPhoneConflictError();
                        throw error;
                    }
                },
                reconcile: async (context) => {
                    const receipt = await readAgentActionEffect(this.prisma, context, "clients.create");
                    const result = receipt?.resourceType === "client" ? ClientWriteOutputSchema.safeParse(receipt.result) : null;
                    return result?.success
                        ? { status: "succeeded", result: result.data }
                        : { status: "uncertain", reason: "No action-bound client creation receipt was found" };
                },
            },
            {
                meta: { ...common, name: "clients.update", version: CAPABILITY_CATALOG_BY_NAME.get("clients.update")!.version, description: "Update an existing client after explicit approval", flagKey: "agent.capability.clients.update" },
                inputSchema: UpdateClientSchema,
                outputSchema: ClientWriteOutputSchema,
                formFields: CLIENT_UPDATE_FORM_FIELDS,
                planAutomationImpact: async (context, rawInput) => {
                    if (!this.automationImpact) throw new Error("Automation planning unavailable");
                    const input = UpdateClientSchema.parse(rawInput);
                    const existing = await this.findClient.execute(context.principal.branchId, input.id);
                    if (!existing || !input.targetVersion || clientAgentTargetVersion(existing) !== input.targetVersion) {
                        throw new Error("Automation target unavailable");
                    }
                    if (isNewTermination(existing, input)) {
                        assertStatusOnlyTermination(rawInput);
                        return this.automationImpact.planClientWrite(context.principal.branchId, {
                            kind: "update", clientId: input.id,
                            values: this.automationValues({ serviceStatus: SERVICE_STATUS.TERMINATED }),
                        });
                    }
                    const calendar = await this.holidayCalendar.forBranch(context.principal.branchId, { fresh: true });
                    const values = normalizeClientUpdateInput(existing, input, calendar);
                    return this.automationImpact.planClientWrite(context.principal.branchId,
                        { kind: "update", clientId: input.id, values: this.automationValues(values) });
                },
                canonicalizeInput: async (context, input: UpdateClientInput) => {
                    assertAgentClientPhone(input.phone);
                    const existing = await this.findClient.execute(context.principal.branchId, input.id);
                    if (!existing) throw new AgentActionCertainFailureError("Client no longer exists");
                    const normalizedPricing = normalizeMergedClientPricing(existing, input);
                    return normalizedPricing
                        ? {
                            ...input,
                            voucherClient: input.voucherClient ?? existing.voucherClient,
                            ...normalizedPricing,
                        }
                        : input;
                },
                inspect: async (context, rawInput) => {
                    const input = UpdateClientSchema.parse(rawInput);
                    const { existing, terminating } = await this.readUpdateTarget(context, input, rawInput);
                    const target = {
                        targetVersion: clientAgentTargetVersion(existing),
                        targetSnapshot: clientAgentTargetSnapshot(existing),
                    };
                    if (terminating) {
                        const preview = await this.clientEndDateChangeService?.previewTermination(context.principal.branchId, existing.id, {
                            actorUserId: context.principal.userId,
                            now: new Date(),
                        }).catch(() => {
                            this.logger.warn("Could not preview the termination for the client update");
                            return undefined;
                        });
                        const { title, lines } = buildClientTerminationConfirmation({ clientId: existing.id, clientName: existing.name, preview });
                        return { ...target, title, summary: lines.join("\n") };
                    }
                    const calendar = await this.holidayCalendar.forBranch(context.principal.branchId, { fresh: true });
                    const parsedUpdates = normalizeAgentClientWrite(() => normalizeClientUpdateInput(existing, input, calendar));
                    await validateClientWrite(this.prisma, this.clientRepository, context.principal.branchId, existing, parsedUpdates);
                    await validateClientServicePeriod(this.serviceRecordLifecycleService, {
                        branchId: context.principal.branchId,
                        clientId: existing.id,
                        startDate: parsedUpdates.startDate,
                        endDate: parsedUpdates.endDate,
                        duration: requestedClientDurationChange(existing.duration, input.duration),
                    });
                    return {
                        ...target,
                        summary: `${existing.name} 고객의 ${Object.keys(input).filter((key) => !["id", "targetVersion"].includes(key)).join(", ")} 항목을 변경합니다.`,
                    };
                },
                revalidate: async (context, rawInput, expectedTargetVersion) => {
                    const input = UpdateClientSchema.parse(rawInput);
                    assertAgentClientPhone(input.phone);
                    const existing = await this.findClient.execute(context.principal.branchId, input.id);
                    const currentVersion = clientAgentTargetVersion(existing);
                    return {
                        valid: Boolean(existing) && currentVersion === expectedTargetVersion,
                        currentVersion,
                        reason: existing ? "Client changed since approval was requested" : "Client no longer exists",
                    };
                },
                execute: async (context, rawInput) => {
                    const input = UpdateClientSchema.parse(rawInput);
                    const { existing, terminating } = await this.readUpdateTarget(context, input, rawInput);
                    if (terminating) throw new AgentActionCertainFailureError("승인된 고객 정보로만 중단할 수 있어요.");
                    const { id, targetVersion, ...updates } = input;
                    void targetVersion;
                    const calendar = await this.holidayCalendar.forBranch(context.principal.branchId, { fresh: true });
                    const parsedUpdates = normalizeAgentClientWrite(() => normalizeClientUpdateInput(existing, updates, calendar));
                    await validateClientWrite(this.prisma, this.clientRepository, context.principal.branchId, existing, parsedUpdates);
                    await validateClientServicePeriod(this.serviceRecordLifecycleService, {
                        branchId: context.principal.branchId,
                        clientId: existing.id,
                        startDate: parsedUpdates.startDate,
                        endDate: parsedUpdates.endDate,
                        duration: requestedClientDurationChange(existing.duration, input.duration),
                    });
                    try {
                        const branchId = context.principal.branchId;
                        const { client, before } = await this.withRecordLinkWrite(branchId, async (transaction) => {
                            const before = input.serviceStatus === undefined
                                ? await this.readRecordLinkStatusBeforeWrite(transaction, branchId, id, existing)
                                : await this.clientRepository.findByIdForUpdate(branchId, id, transaction);
                            if (!before) throw new AgentActionCertainFailureError("Client no longer exists");
                            if (isNewTermination(before, input)) {
                                assertStatusOnlyTermination(rawInput);
                                throw new AgentActionCertainFailureError("승인된 고객 정보로만 중단할 수 있어요.");
                            }
                            if (input.serviceStatus !== undefined && before.serviceStatus !== existing.serviceStatus) {
                                throw new AgentActionCertainFailureError("Client changed since the update was prepared");
                            }
                            await this.revertTermination(transaction, context, before, parsedUpdates);
                            const contractInfoBefore = await readContractInfoInTransaction(transaction, id);
                            const client = await this.updateClient.execute(branchId, id, parsedUpdates, transaction, calendar)
                                .catch(rethrowClientUpdateFailure);
                            await this.serviceRecordLinkService?.recordClientTransitionInTransaction?.(transaction, branchId, id, before);
                            await this.serviceRecordLifecycleService.ensureAllForClient(client.id, transaction, calendar);
                            if (contractInfoBefore) {
                                await recordContractInfoChangeInTransaction(
                                    transaction, this.clientNoteService, this.configService, branchId, client.id,
                                    contractInfoBefore, context.principal.userId,
                                );
                            }
                            return { client, before };
                        });
                        await this.refreshEmployeeAssignmentJobsAfterProfileChange(
                            context.principal.branchId,
                            client.id,
                            input.name !== undefined,
                        );
                        await this.recheckRecordLinkTransition(
                            context.principal.branchId,
                            before,
                            client,
                        );
                        return { id: client.id, name: client.name, status: "updated" };
                    } catch (error) {
                        if (isClientBranchPhoneUniqueViolation(error)) throw clientPhoneConflictError();
                        throw error;
                    }
                },
                executeApprovedTarget: async (context, rawInput, expectedTargetVersion) => {
                    const input = UpdateClientSchema.parse(rawInput);
                    const { existing, terminating } = await this.readUpdateTarget(context, input, rawInput);
                    const { id, targetVersion, ...updates } = input;
                    void targetVersion;
                    const calendar = terminating ? undefined : await this.holidayCalendar.forBranch(context.principal.branchId, { fresh: true });
                    const parsedUpdates: Parameters<UpdateClientUsecase["executeApprovedTarget"]>[2] = calendar
                        ? normalizeAgentClientWrite(() => normalizeClientUpdateInput(existing, updates, calendar))
                        : { serviceStatus: SERVICE_STATUS.TERMINATED };
                    const plannedServiceStatus = parsedUpdates.serviceStatus;
                    if (!terminating) {
                        await validateClientWrite(this.prisma, this.clientRepository, context.principal.branchId, existing, parsedUpdates);
                    }
                    try {
                        const branchId = context.principal.branchId;
                        let before: ClientStatusInputs = existing;
                        let updatedClient = null as ClientStatusInputs | null;
                        const result = context.taskAutomation
                            ? await this.executeTaskClientMutation(context, "clients.update", parsedUpdates, expectedTargetVersion, calendar, {
                                existing, terminating, plannedServiceStatus,
                            })
                            : await this.withRecordLinkWrite(branchId, async (transaction) => {
                                if (terminating) {
                                    await this.terminateClient(transaction, context, id, { expectedClientVersion: expectedTargetVersion });
                                    const result = { id, name: existing.name, status: "updated" };
                                    await recordAgentActionEffect(transaction, context, "clients.update", "client", id, result);
                                    return result;
                                }
                                before = await this.readRecordLinkStatusBeforeWrite(transaction, branchId, id, existing);
                                await validateClientServicePeriod(this.serviceRecordLifecycleService, {
                                    branchId,
                                    clientId: existing.id,
                                    startDate: parsedUpdates.startDate,
                                    endDate: parsedUpdates.endDate,
                                    duration: requestedClientDurationChange(existing.duration, input.duration),
                                }, transaction);
                                await this.revertTermination(transaction, context, before, parsedUpdates);
                                const contractInfoBefore = await readContractInfoInTransaction(transaction, id);
                                const client = await this.updateClient.executeApprovedTarget(
                                    context.principal.branchId,
                                    id,
                                    parsedUpdates,
                                    expectedTargetVersion,
                                    transaction,
                                    calendar,
                                ).catch(rethrowClientUpdateFailure);
                                await this.serviceRecordLinkService?.recordClientTransitionInTransaction?.(transaction, branchId, id, before);
                                await this.serviceRecordLifecycleService.ensureAllForClient(client.id, transaction, calendar);
                                if (contractInfoBefore) {
                                    await recordContractInfoChangeInTransaction(
                                        transaction, this.clientNoteService, this.configService, branchId, client.id,
                                        contractInfoBefore, context.principal.userId,
                                    );
                                }
                                updatedClient = client;
                                const result = { id: client.id, name: client.name, status: "updated" };
                                await recordAgentActionEffect(transaction, context, "clients.update", "client", client.id, result);
                                return result;
                            });
                        // Task-origin automation is staged through the reviewed
                        // artifact. The legacy refresh path is intentionally
                        // skipped so a declined task cannot rebuild assignment
                        // jobs outside the authority transaction.
                        if (!context.taskAutomation && terminating) {
                            await this.triggerService?.syncClientRulesForClient(branchId, id, false).catch((error) => {
                                this.logger.error(`Failed to sync client trigger rules: ${error}`);
                            });
                        } else if (!context.taskAutomation) {
                            await this.refreshEmployeeAssignmentJobsAfterProfileChange(
                                context.principal.branchId,
                                existing.id,
                                input.name !== undefined,
                            );
                            // The task-automation path stages its link intents
                            // through the reviewed artifact and never schedules here.
                            if (updatedClient) {
                                await this.recheckRecordLinkTransition(
                                    context.principal.branchId,
                                    before,
                                    updatedClient,
                                );
                            }
                        }
                        return result;
                    } catch (error) {
                        if (error instanceof ClientTargetVersionMismatchError) {
                            throw new AgentActionCertainFailureError(error.message);
                        }
                        if (isClientBranchPhoneUniqueViolation(error)) throw clientPhoneConflictError();
                        throw error;
                    }
                },
                reconcile: async (context, rawInput) => {
                    const input = UpdateClientSchema.parse(rawInput);
                    assertAgentClientPhone(input.phone);
                    const existing = await this.findClient.execute(context.principal.branchId, input.id);
                    if (!existing) return { status: "failed", reason: "Client no longer exists" };
                    const { id, targetVersion, ...updates } = input;
                    void id;
                    void targetVersion;
                    const desired = Object.entries({
                        ...updates,
                        ...normalizeMergedClientPricing(existing, updates),
                    }).filter(([, value]) => value !== undefined);
                    if (desired.every(([key, value]) => {
                        if (key !== "serviceStatus") return sameClientValue(existing[key as keyof typeof existing], value);
                        // The save rule may store a different status than the approved
                        // one (or none); compare against what it would have stored.
                        const expected = approvedServiceStatusAfterSave(existing, value as string | null);
                        return expected === undefined || sameClientValue(existing.serviceStatus, expected);
                    })) {
                        return { status: "succeeded", result: { id: existing.id, name: existing.name, status: "updated" } };
                    }
                    return { status: "uncertain", reason: "Client does not match the approved update" };
                },
            },
        ];
    }

    private async readUpdateTarget(context: AgentContext, input: UpdateClientInput, rawInput: unknown) {
        if (input.serviceStatus !== SERVICE_STATUS.TERMINATED) assertAgentClientPhone(input.phone);
        const existing = await this.findClient.execute(context.principal.branchId, input.id);
        if (!existing) throw new AgentActionCertainFailureError("Client no longer exists");
        const terminating = isNewTermination(existing, input);
        if (terminating) assertStatusOnlyTermination(rawInput);
        else if (input.serviceStatus === SERVICE_STATUS.TERMINATED) assertAgentClientPhone(input.phone);
        return { existing, terminating };
    }

    private withRecordLinkWrite<T>(branchId: string, work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
        return this.messageAutomationBranchLock
            ? this.messageAutomationBranchLock.runExclusive(branchId, work)
            : this.prisma.$transaction(work);
    }

    private async readRecordLinkStatusBeforeWrite(
        tx: Prisma.TransactionClient, branchId: string, clientId: number, fallback: ClientStatusInputs,
    ): Promise<ClientStatusInputs> {
        if (!this.serviceRecordLinkService?.recordClientTransitionInTransaction) return fallback;
        const current = await this.clientRepository.findByIdForUpdate(branchId, clientId, tx);
        if (!current) throw new AgentActionCertainFailureError("Client no longer exists");
        return current;
    }

    private async recheckRecordLinkTransition(branchId: string, before: ClientStatusInputs, after: ClientStatusInputs): Promise<void> {
        const now = new Date();
        if (recordLinkClientStatus(before, now) !== SERVICE_STATUS.PRE_BOOKING
            || !permitsRecordLinkRecovery(recordLinkClientStatus(after, now))) return;
        await this.serviceRecordLinkService?.recheckClientRecovery?.(branchId, after.id).catch((error) => {
            this.logger.error(`Failed to recheck service-record link recovery for client ${after.id}: ${error}`);
        });
    }

    private automationValues(values: ClientAutomationWriteValues): ClientAutomationWriteValues {
        const { name, phone, type, startDate, endDate, duration, fullPrice, grant, actualPrice, areaId, serviceStatus } = values;
        return { name, phone, type, startDate, endDate, duration, fullPrice, grant, actualPrice, areaId, serviceStatus };
    }

    private requireClientService(): ClientService {
        if (!this.clientService) throw new AgentActionCertainFailureError("고객 중단 처리를 사용할 수 없어요.");
        return this.clientService;
    }

    private async terminateClient(
        transaction: Prisma.TransactionClient,
        context: AgentContext,
        clientId: number,
        options: { expectedClientVersion: string; messages?: "caller" },
    ): Promise<void> {
        const clientService = this.requireClientService();
        const { branchId, userId } = context.principal;
        const scope = { branchId, clientId };
        const schedules = await transaction.employee_schedule.findMany({
            where: scope,
            select: { id: true, primaryEmployeeId: true, secondaryEmployeeId: true },
            orderBy: { id: "asc" },
        });
        const scheduleIds = schedules.map(({ id }) => id);
        await lockServiceRecordWriteSet(transaction, {
            ...scope,
            expectedScheduleIds: scheduleIds,
            scheduleIds,
            employeeIds: schedules.flatMap(({ primaryEmployeeId, secondaryEmployeeId }) => [primaryEmployeeId, secondaryEmployeeId]),
        });
        const result = await clientService.terminateInTransaction(transaction, scope, { userId }, new Date(), options);
        if (result.alreadyTerminated) throw new AgentActionCertainFailureError("이미 중단된 고객이에요.");
    }

    private async revertTermination(
        transaction: Prisma.TransactionClient,
        context: AgentContext,
        before: ClientStatusInputs,
        updates: ClientAutomationWriteValues,
    ): Promise<void> {
        if (before.serviceStatus !== SERVICE_STATUS.TERMINATED
            || updates.serviceStatus === undefined || updates.serviceStatus === SERVICE_STATUS.TERMINATED) return;
        const clientService = this.requireClientService();
        const { branchId, userId } = context.principal;
        const scope = { branchId, clientId: before.id };
        await lockServiceRecordWriteSet(transaction, scope);
        await clientService.resolvePendingTerminationInTransaction(transaction, scope, "reverted", { userId }, new Date());
    }

    /**
     * Execute a customer mutation through the reviewed task artifact. The
     * record store owns the branch lock, CAS receipt, append-only authority,
     * and terminal evidence. This callback performs only the customer write
     * and lifecycle repair; intent staging stays in the same transaction.
     * `calendar` is the branch calendar the caller read before this
     * transaction opens; it must not be read inside the transaction.
     */
    private async executeTaskClientMutation(
        context: AgentContext,
        capability: "clients.create" | "clients.update",
        updates: ClientAutomationWriteValues,
        expectedTargetVersion?: string,
        calendar?: KrBusinessDayCalendar,
        updateTarget?: {
            existing: ClientStatusInputs & { name: string };
            terminating: boolean;
            plannedServiceStatus: ClientAutomationWriteValues["serviceStatus"];
        },
    ): Promise<Record<string, unknown>> {
        const artifact = context.taskAutomation;
        const records = this.automationRecords;
        if (!artifact || artifact.capability !== capability || !records) {
            throw new AgentActionCertainFailureError("Automation execution is unavailable; review the task again");
        }

        try {
            const branchId = context.principal.branchId;
            const allowRecovery = artifact.consent.choice === "yes" && !artifact.noSend;
            let committedClientId: number | null = artifact.targetClientId;
            let recoveryTransition: { before: ClientStatusInputs; after: ClientStatusInputs } | undefined;
            const receipt = await records.runTaskMutation(
                context,
                artifact,
                async (transaction): Promise<AgentAutomationTaskMutation> => {
                    const planningValues = updateTarget ? { ...updates, serviceStatus: updateTarget.plannedServiceStatus } : updates;
                    const impact = await this.planTaskAutomationImpact(transaction, context, artifact, planningValues);
                    const reviewedImpact = canonicalTaskAutomationImpact(artifact.impact);
                    if (agentBindingHash(impact) !== agentBindingHash(reviewedImpact)) {
                        throw new AgentActionCertainFailureError("Automation changed; review the latest task question");
                    }

                    let client: { id: number; name: string };
                    let contractInfoBefore: ContractInfoSnapshot | null = null;
                    if (capability === "clients.create") {
                        client = await this.createClient.execute(
                            context.principal.branchId,
                            updates as unknown as Parameters<CreateClientUsecase["execute"]>[1],
                            transaction,
                            calendar,
                        );
                    } else {
                        if (!updateTarget || artifact.targetClientId !== updateTarget.existing.id || !expectedTargetVersion) {
                            throw new AgentActionCertainFailureError("The approved customer target is unavailable");
                        }
                        if (updateTarget.terminating) {
                            await this.terminateClient(transaction, context, artifact.targetClientId, {
                                expectedClientVersion: expectedTargetVersion,
                                messages: "caller",
                            });
                            client = updateTarget.existing;
                        } else {
                            await validateClientServicePeriod(this.serviceRecordLifecycleService, {
                                branchId,
                                clientId: artifact.targetClientId,
                                startDate: updates.startDate,
                                endDate: updates.endDate,
                                duration: updates.duration,
                            }, transaction);
                            const before = this.serviceRecordLinkService?.recordClientTransitionInTransaction
                                ? await this.clientRepository.findByIdForUpdate(branchId, artifact.targetClientId, transaction) : null;
                            await this.revertTermination(transaction, context, before ?? updateTarget.existing, updates);
                            contractInfoBefore = await readContractInfoInTransaction(transaction, artifact.targetClientId);
                            const updated = await this.updateClient.executeApprovedTarget(
                                context.principal.branchId,
                                artifact.targetClientId,
                                updates as unknown as Parameters<UpdateClientUsecase["executeApprovedTarget"]>[2],
                                expectedTargetVersion,
                                transaction,
                                calendar,
                            ).catch(rethrowClientUpdateFailure);
                            client = updated;
                            if (before) {
                                // Persist the exit even when the task declined SMS, so a later
                                // sweep cannot turn that decision into an automatic send.
                                await this.serviceRecordLinkService?.recordClientTransitionInTransaction(
                                    transaction, branchId, updated.id, before, allowRecovery,
                                );
                                if (allowRecovery) recoveryTransition = { before, after: updated };
                            }
                        }
                    }
                    if (!updateTarget?.terminating) {
                        await this.serviceRecordLifecycleService.ensureAllForClient(client.id, transaction, calendar);
                    }
                    if (contractInfoBefore) {
                        await recordContractInfoChangeInTransaction(
                            transaction, this.clientNoteService, this.configService, branchId, client.id,
                            contractInfoBefore, context.principal.userId,
                        );
                    }
                    committedClientId = client.id;
                    const committed = await transaction.client.findFirst({
                        where: { id: client.id, branchId: context.principal.branchId },
                        select: { id: true, createdAt: true },
                    });
                    if (!committed?.createdAt) {
                        throw new AgentActionCertainFailureError("The customer write could not be verified");
                    }
                    const result = { id: client.id, name: client.name, status: capability === "clients.create" ? "created" : "updated" };
                    return {
                        clientId: client.id,
                        result,
                        coverages: await this.taskCoverageCandidates(transaction, artifact, committed.id, committed.createdAt),
                        affectedJobs: impact.affectedJobs,
                    };
                },
                async (transaction, batch) => {
                    await this.stageTaskAutomation(transaction, artifact, batch, committedClientId);
                },
            );
            if (recoveryTransition) {
                await this.recheckRecordLinkTransition(branchId, recoveryTransition.before, recoveryTransition.after);
            }
            return receipt.result;
        } catch (error) {
            if (error instanceof AgentActionCertainFailureError) throw error;
            if (error instanceof AgentAutomationRecordRefusedError) {
                throw new AgentActionCertainFailureError("The approved automation task is no longer valid; review it again");
            }
            if (isClientBranchPhoneUniqueViolation(error)) throw clientPhoneConflictError();
            throw error;
        }
    }

    private async planTaskAutomationImpact(
        transaction: Prisma.TransactionClient,
        context: AgentContext,
        artifact: AgentTaskAutomationArtifact,
        values: ClientAutomationWriteValues,
    ) {
        const planner = this.automationImpact as (ClientAutomationImpactPort & {
            planClientWriteInTransaction?: ClientAutomationImpactPort["planClientWriteInTransaction"];
        }) | undefined;
        if (!planner?.planClientWriteInTransaction) {
            throw new AgentActionCertainFailureError("Automation source cannot be checked at the write boundary");
        }
        const write = artifact.capability === "clients.create"
            ? { kind: "create" as const, taskId: artifact.taskId, values: this.automationValues(values) }
            : { kind: "update" as const, clientId: artifact.targetClientId!, values: this.automationValues(values) };
        return canonicalTaskAutomationImpact(await planner.planClientWriteInTransaction(
            transaction,
            context.principal.branchId,
            write,
        ));
    }

    private async taskCoverageCandidates(
        transaction: Prisma.TransactionClient,
        artifact: AgentTaskAutomationArtifact,
        clientId: number,
        createdAt: Date,
    ): Promise<Array<{ scope: AgentAutomationCoverageScope; grandfatheredScopes: AgentAutomationGrandfatheredScope[] }>> {
        const clientIdentity = agentBindingHash({ version: 1, resource: "client", id: clientId, createdAt: createdAt.toISOString() });
        const effects = artifact.impact.effects.length > 0
            ? artifact.impact.effects
            : [{ kind: "client-rule", ruleId: "coverage-only", scheduleId: null, recipientType: "client" } as AgentAutomationEffect];
        const grandfatheredEffects = artifact.impact.grandfatheredEffects ?? [];
        const candidates: Array<{ scope: AgentAutomationCoverageScope; grandfatheredScopes: AgentAutomationGrandfatheredScope[] }> = [];
        const seen = new Set<string>();
        for (const effect of [...effects, ...grandfatheredEffects]) {
            let scheduleIdentity: string | null = null;
            if (effect.scheduleId !== null) {
                const schedule = await transaction.employee_schedule.findFirst({
                    where: { id: effect.scheduleId, branchId: artifact.branchId, clientId },
                    select: { incarnationId: true },
                });
                if (!schedule) throw new AgentActionCertainFailureError("The automation schedule changed; review the task again");
                scheduleIdentity = agentAutomationScheduleIdentity(schedule.incarnationId);
            }
            const scope: AgentAutomationCoverageScope = {
                branchId: artifact.branchId,
                clientId,
                clientIdentity,
                kind: effect.kind,
                scheduleId: effect.scheduleId,
                scheduleIdentity,
                recipientType: effect.recipientType,
            };
            const key = agentBindingHash(scope);
            if (seen.has(key)) continue;
            seen.add(key);
            const grandfatheredScopes = grandfatheredEffects
                .filter((member) => member.kind === effect.kind && member.scheduleId === effect.scheduleId
                    && member.recipientType === effect.recipientType)
                .map((member) => ({
                    scope: { ...scope, ruleId: member.ruleId },
                    fingerprint: agentAutomationGrandfatheredFingerprint(member),
                }));
            candidates.push({ scope, grandfatheredScopes });
        }
        if (artifact.capability === "clients.create" && !candidates.some(({ scope }) => scope.kind === "client-rule")) {
            candidates.push({ scope: { branchId: artifact.branchId, clientId, clientIdentity, kind: "client-rule", scheduleId: null, scheduleIdentity: null, recipientType: "client" }, grandfatheredScopes: [] });
        }
        return candidates;
    }

    private async stageTaskAutomation(
        transaction: Prisma.TransactionClient,
        artifact: AgentTaskAutomationArtifact,
        batch: AgentAutomationCommittedBatch,
        clientId: number | null,
    ): Promise<void> {
        if (artifact.consent.choice !== "yes" || artifact.noSend) return;
        if (!this.messageAutomationIntentService || clientId === null) {
            throw new AgentActionCertainFailureError("Automation intent storage is unavailable; review the task again");
        }
        const intentAt = new Date();
        const taskAutomationReference = agentAutomationTaskCommitReference({
            actionId: artifact.actionId,
            taskId: artifact.taskId,
            taskRevision: artifact.taskRevision,
            batch,
        });
        const clientEffects = artifact.impact.effects.some((effect) => (effect.kind === "client-rule" || effect.kind === "caregiver-service") && effect.change !== "cancel");
        if (clientEffects) {
            await this.messageAutomationIntentService.persistClientIntent(transaction, {
                branchId: artifact.branchId,
                clientId,
                includePast: true,
                suppressGreeting: false,
                intentAt,
                taskOrigin: true,
                taskAutomationReference,
            });
        }
        const scheduleEffects = artifact.impact.effects
            .filter((effect) => (effect.kind === "employee-assignment" || effect.kind === "service-record-link")
                && effect.scheduleId !== null && effect.change !== "cancel");
        // Replacing existing employee-assignment jobs cancels pending
        // EMPLOYEE_ASSIGNED rows and rewrites the schedule recovery row. That
        // replacement is legitimate only when the reviewed artifact actually
        // contained an employee-assignment effect for the schedule; a
        // link-only consent must not cancel or replace employee mutations it
        // never reviewed.
        const employeeAffectedScheduleIds = new Set(scheduleEffects
            .filter((effect) => effect.kind === "employee-assignment")
            .map((effect) => effect.scheduleId!));
        const scheduleIds = [...new Set(scheduleEffects.map((effect) => effect.scheduleId!))].sort((left, right) => left - right);
        for (const scheduleId of scheduleIds) {
            await this.messageAutomationIntentService.persistScheduleIntent(transaction, {
                branchId: artifact.branchId,
                clientId,
                scheduleId,
                includePast: true,
                intentAt,
                replaceExisting: employeeAffectedScheduleIds.has(scheduleId),
                taskOrigin: true,
                taskAutomationReference,
            });
        }
    }

    private async refreshEmployeeAssignmentJobsAfterProfileChange(
        branchId: string,
        clientId: number,
        nameSupplied: boolean,
    ): Promise<void> {
        if (!this.triggerService || !nameSupplied) return;

        try {
            const refreshed = await this.triggerService.syncEmployeeAssignmentRulesForClient(branchId, clientId);
            if (refreshed === false) {
                await this.persistEmployeeAssignmentRefreshIntents(branchId, clientId);
            }
        } catch (error) {
            this.logger.error(
                `Failed to sync employee assignment triggers for client ${clientId}: ${error}`,
            );
            await this.persistEmployeeAssignmentRefreshIntents(branchId, clientId);
        }
    }

    /**
     * Keep client-name assignment refreshes durable when the immediate rebuild
     * cannot complete. The intent writer owns branch/schedule deduplication;
     * this helper only selects active schedules in the caller's branch and
     * persists their existing schedule intents in one transaction.
     */
    private async persistEmployeeAssignmentRefreshIntents(
        branchId: string,
        clientId: number,
    ): Promise<void> {
        if (!this.messageAutomationIntentService) {
            this.logger.error(`Client assignment refresh retry service is unavailable for client ${clientId}`);
            return;
        }

        try {
            const activeSchedules = await this.prisma.employee_schedule.findMany({
                // Mirrors the guard in MessageTriggerService's per-client sync: a
                // terminated assignment must not queue a refresh intent that would
                // re-arm the 배정 안내 for a service that is over.
                where: { branchId, clientId, replaced: false, terminatedAt: null },
                select: { id: true },
                orderBy: { id: "asc" },
            });
            const scheduleIds = [...new Set(activeSchedules.map(({ id }) => id))]
                .sort((left, right) => left - right);
            if (scheduleIds.length === 0) return;

            const intentAt = new Date();
            await this.prisma.$transaction(async (transaction) => {
                for (const scheduleId of scheduleIds) {
                    await this.messageAutomationIntentService?.persistScheduleIntent(transaction, {
                        branchId,
                        clientId,
                        scheduleId,
                        includePast: true,
                        intentAt,
                        replaceExisting: true,
                    });
                }
            });
        } catch (error) {
            this.logger.error(
                `Failed to persist employee assignment refresh retries for client ${clientId}: ` +
                `${error instanceof Error ? error.message : String(error)}`,
            );
        }
    }
}
