import { ConflictException } from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import type { ClientEndDateChangeService } from "application/services/client-end-date-change.service";
import type { ClientService } from "application/services/client.service";
import { ClientController } from "interface/controllers/client.controller";
import { ClientEndDateChangePreviewDto } from "interface/dto/client.dto";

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
