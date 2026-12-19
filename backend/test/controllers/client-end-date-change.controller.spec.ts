import { ConflictException } from "@nestjs/common";
import { GUARDS_METADATA, HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { RequestMethod } from "@nestjs/common/enums";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import type { ClientEndDateChangeService } from "application/services/client-end-date-change.service";
import type { ClientService } from "application/services/client.service";
import { JwtGuard } from "infrastructure/auth/jwt.guard";
import { GlobalValidationPipe } from "infrastructure/pipes/global-validation.pipe";
import { TenantGuard } from "infrastructure/tenant";
import { ClientController } from "interface/controllers/client.controller";
import { ClientEndDateChangePreviewDto, TerminateServiceDto, UpdateClientDto } from "interface/dto/client.dto";

const branchId = "branch";
const dto = { endDate: "2026-04-28", expectedEndDate: null };
const clientService = {} as ClientService;

describe("ClientController end-date preview", () => {
    it("passes the tenant branch, client id and body directly to the service", async () => {
        const answer = { kind: "SLIDE", decisionKey: "key" };
        const preview = jest.fn().mockResolvedValue(answer);
        const controller = new ClientController(clientService, { preview } as unknown as ClientEndDateChangeService);
        await expect(controller.previewEndDateChange({ branchId }, 19, dto)).resolves.toBe(answer);
        await expect(controller.previewEndDateChange({}, 19, dto)).resolves.toBe(answer);
        expect(preview.mock.calls).toEqual([[branchId, 19, dto], ["", 19, dto]]);
    });

    it("returns a conflict if the optional controller dependency is absent", () => {
        const controller = new ClientController(clientService);
        expect(() => controller.previewEndDateChange({ branchId }, 19, dto)).toThrow(ConflictException);
    });
});

describe("ClientController termination preview", () => {
    it("registers a guarded POST that returns 200", () => {
        const route = ClientController.prototype.previewTermination;
        expect(Reflect.getMetadata(PATH_METADATA, route)).toBe(":id/terminate/preview");
        expect(Reflect.getMetadata(METHOD_METADATA, route)).toBe(RequestMethod.POST);
        expect(Reflect.getMetadata(HTTP_CODE_METADATA, route)).toBe(200);
        expect(Reflect.getMetadata(GUARDS_METADATA, ClientController)).toEqual([JwtGuard, TenantGuard]);
    });

    it("passes the tenant branch and actor, client id and current time directly to the service", async () => {
        const answer = { state: "legacy" };
        const previewTermination = jest.fn().mockResolvedValue(answer);
        const controller = new ClientController(clientService, { previewTermination } as unknown as ClientEndDateChangeService);
        const now = new Date("2026-12-10T06:00:00.000Z");
        jest.useFakeTimers().setSystemTime(now);
        try {
            await expect(controller.previewTermination({ branchId, userId: "user" }, 19)).resolves.toBe(answer);
            await expect(controller.previewTermination({}, 19)).resolves.toBe(answer);
            expect(previewTermination.mock.calls).toEqual([
                [branchId, 19, { actorUserId: "user", now }],
                ["", 19, { actorUserId: undefined, now }],
            ]);
        } finally {
            jest.useRealTimers();
        }
    });

    it("returns the 409 request conflict problem if the optional dependency is absent", () => {
        const controller = new ClientController(clientService);
        expect(() => controller.previewTermination({ branchId }, 19)).toThrow(ConflictException);
        expect(() => controller.previewTermination({ branchId }, 19)).toThrow(expect.objectContaining({
            status: 409,
            response: expect.objectContaining({ code: "REQUEST_CONFLICT" }),
        }));
    });
});

describe("ClientController termination confirmation", () => {
    const tenant = { branchId, userId: "user" };
    const pipe = new GlobalValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });

    it.each([{}, { confirmTermination: false }])("refuses PATCH /terminate with %j before calling the service", (body) => {
        const terminateService = jest.fn();
        const controller = new ClientController({ terminateService } as unknown as ClientService);

        expect(() => controller.terminate(tenant, 19, body)).toThrow(expect.objectContaining({
            status: 409,
            response: expect.objectContaining({ code: "REQUEST_CONFLICT", reason: "termination_requires_confirmation" }),
        }));
        expect(terminateService).not.toHaveBeenCalled();
    });

    it("validates a confirmed PATCH /terminate and forwards the tenant actor", async () => {
        const terminateService = jest.fn();
        const controller = new ClientController({ terminateService } as unknown as ClientService);
        const body = await pipe.transform({ confirmTermination: true, reason: "Client requested" }, {
            type: "body", metatype: TerminateServiceDto,
        });

        expect(body).toBeInstanceOf(TerminateServiceDto);
        controller.terminate(tenant, 19, body as TerminateServiceDto);
        expect(terminateService).toHaveBeenCalledWith(branchId, 19, "Client requested", tenant.userId);
    });

    it("validates and forwards confirmTermination on PATCH /clients/:id", async () => {
        const update = jest.fn();
        const controller = new ClientController({ update } as unknown as ClientService);
        const body = await pipe.transform({ confirmTermination: true, serviceStatus: "terminated" }, {
            type: "body", metatype: UpdateClientDto,
        });

        expect(body).toBeInstanceOf(UpdateClientDto);
        controller.update(tenant, 19, body as UpdateClientDto);
        expect(update).toHaveBeenCalledWith(branchId, 19, expect.objectContaining({
            confirmTermination: true, serviceStatus: "terminated", actorUserId: tenant.userId,
        }));
    });

    it.each([TerminateServiceDto, UpdateClientDto])("rejects a string confirmation in %p", async (metatype) => {
        await expect(pipe.transform({ confirmTermination: "true" }, { type: "body", metatype }))
            .rejects.toMatchObject({ status: 400 });
    });
});

describe("ClientEndDateChangePreviewDto", () => {
    const check = (body: object) => validate(plainToInstance(ClientEndDateChangePreviewDto, body), {
        whitelist: true, forbidNonWhitelisted: true,
    });

    it.each([
        [{ endDate: "2026-4-28" }, "endDate"],
        [{}, "endDate"],
        [{ endDate: dto.endDate, unknown: true }, "unknown"],
        [{ endDate: dto.endDate, expectedEndDate: "2026-4-30" }, "expectedEndDate"],
    ])("rejects %j", async (body, property) => {
        expect(await check(body)).toEqual([expect.objectContaining({ property })]);
    });

    it.each([{ endDate: dto.endDate }, dto])("accepts %j", async (body) => {
        expect(await check(body)).toEqual([]);
    });
});

describe("ClientController end-date decision on update", () => {
    const endDateChange = { kind: "SLIDE", decisionKey: "a".repeat(64) } as const;
    const check = (decision: object) => validate(plainToInstance(UpdateClientDto, { endDateChange: decision }), {
        whitelist: true, forbidNonWhitelisted: true,
    });

    it("accepts a SLIDE decision and passes it to update", async () => {
        expect(await check(endDateChange)).toEqual([]);
        const update = jest.fn();
        const controller = new ClientController({ update } as unknown as ClientService);
        controller.update({ branchId, userId: "user" }, 19, plainToInstance(UpdateClientDto, {
            endDate: dto.endDate, endDateChange,
        }));
        expect(update).toHaveBeenCalledWith(branchId, 19, expect.objectContaining({ endDate: dto.endDate, endDateChange }));
    });

    it.each([
        [{ ...endDateChange, kind: "NONE" }, "kind"],
        [{ ...endDateChange, decisionKey: "a".repeat(63) }, "decisionKey"],
        [{ ...endDateChange, decisionKey: "A".repeat(64) }, "decisionKey"],
        [{ ...endDateChange, extra: true }, "extra"],
    ])("rejects an invalid nested decision %j", async (decision, property) => {
        expect(await check(decision)).toEqual([expect.objectContaining({
            property: "endDateChange", children: [expect.objectContaining({ property })],
        })]);
    });
});

describe("ClientController end-date decision requirement on update", () => {
    const tenant = { branchId, userId: "user", globalRole: "owner", branchRole: "admin" } as const;
    const endDate = dto.endDate;

    it("requires a decision on the plain PATCH path", () => {
        const update = jest.fn();
        const controller = new ClientController({ update } as unknown as ClientService);

        controller.update(tenant, 19, { endDate });

        expect(update).toHaveBeenCalledWith(branchId, 19, expect.objectContaining({
            endDate, requireEndDateDecision: true,
        }));
    });

    it("requires a decision on the legacy-binding PATCH path", () => {
        const update = jest.fn();
        const controller = new ClientController({ update } as unknown as ClientService);
        const legacyRecordBinding = { caseId: "legacy-case", babyOrdinal: 1 };

        controller.update(tenant, 19, { endDate, legacyRecordBinding });

        expect(update).toHaveBeenCalledWith(branchId, 19, expect.objectContaining({
            endDate, requireEndDateDecision: true,
        }), undefined, {
            selection: legacyRecordBinding,
            actor: { userId: tenant.userId, globalRole: tenant.globalRole, branchRole: tenant.branchRole },
        });
    });
});
