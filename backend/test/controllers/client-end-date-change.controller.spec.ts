import { ConflictException } from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import type { ClientEndDateChangeService } from "application/services/client-end-date-change.service";
import type { ClientService } from "application/services/client.service";
import { ClientController } from "interface/controllers/client.controller";
import { ClientEndDateChangePreviewDto, UpdateClientDto } from "interface/dto/client.dto";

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
