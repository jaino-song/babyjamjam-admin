import { BadRequestException } from "@nestjs/common";
import type { ClientService } from "application/services/client.service";
import type { SummarizeClientDocumentsUsecase } from "application/usecases/client/summarize-client-documents.usecase";
import { ClientController } from "interface/controllers/client.controller";

const tenant = { branchId: "branch-1" };

describe("ClientController document filter", () => {
    const findAllPaginated = jest.fn();
    const findClientIds = jest.fn();
    const execute = jest.fn();
    const controller = new ClientController(
        { findAllPaginated } as unknown as ClientService,
        undefined,
        { findClientIds, execute } as unknown as SummarizeClientDocumentsUsecase,
    );

    beforeEach(() => jest.resetAllMocks());

    it("restricts the page to the clients behind the filter, keeping search and tab", async () => {
        findClientIds.mockResolvedValue([3, 5]);
        findAllPaginated.mockResolvedValue({ data: [], total: 2 });

        await expect(controller.findAll(tenant, "2", "20", "김", undefined, "active", "review"))
            .resolves.toEqual({ data: [], total: 2 });

        expect(findClientIds).toHaveBeenCalledWith("branch-1", "review");
        expect(findAllPaginated).toHaveBeenCalledWith("branch-1", 2, 20, "김", "active", [3, 5]);
    });

    it("keeps an empty match empty instead of listing everyone", async () => {
        findClientIds.mockResolvedValue([]);

        await controller.findAll(tenant, "1", "20", undefined, undefined, undefined, "expired");

        expect(findAllPaginated).toHaveBeenCalledWith("branch-1", 1, 20, undefined, "all", []);
    });

    it("rejects an unknown filter", async () => {
        await expect(controller.findAll(tenant, "1", "20", undefined, undefined, undefined, "signed"))
            .rejects.toBeInstanceOf(BadRequestException);
        expect(findAllPaginated).not.toHaveBeenCalled();
    });

    it("serves the branch's document summary", async () => {
        const summary = { counts: { review: 1, pending: 0, expired: 0 }, clients: [] };
        execute.mockResolvedValue(summary);

        await expect(controller.getDocumentSummary(tenant)).resolves.toBe(summary);
        expect(execute).toHaveBeenCalledWith("branch-1");
    });
});
