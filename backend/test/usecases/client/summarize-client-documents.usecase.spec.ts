import { SummarizeClientDocumentsUsecase } from "application/usecases/client/summarize-client-documents.usecase";
import type { ClientDocumentStateRow } from "domain/repositories/eformsign-doc.repository.interface";
import { createHolidayCalendarStub } from "../../utils/holiday-calendar.stub";

// Wed 2026-08-05 (KST)
const NOW = new Date("2026-08-05T03:00:00.000Z");

const PENDING = { statusType: "060", stepType: "05", stepName: "이용자 서명" };
const REVIEW_STEP = { statusType: "070", stepType: "06", stepName: "제공기관 확인" };
const EXPIRED = { statusType: "080", stepType: "05", stepName: "이용자 서명" };
const COMPLETED = { statusType: "003", stepType: "06", stepName: "완료" };

function row(
    documentId: string,
    clientId: number,
    overrides: Partial<ClientDocumentStateRow>,
): ClientDocumentStateRow {
    return {
        documentId,
        clientId,
        ...PENDING,
        documentKind: "contract",
        serviceRecordCaseId: null,
        templateId: null,
        permanentPurgeRequestedAt: null,
        voidedAt: null,
        ...overrides,
    };
}

function createUsecase(rows: ClientDocumentStateRow[], endDates: Record<string, string> = {}) {
    const repository = {
        findClientDocumentStateRows: jest.fn().mockResolvedValue(rows),
        findContractEndDatesByDocumentIds: jest.fn().mockResolvedValue(new Map(Object.entries(endDates))),
    };
    const usecase = new SummarizeClientDocumentsUsecase(repository as never, createHolidayCalendarStub());
    return { repository, usecase };
}

describe("SummarizeClientDocumentsUsecase", () => {
    it("counts clients rather than documents and names which kind needs review", async () => {
        const { usecase, repository } = createUsecase([
            row("c-1", 1, REVIEW_STEP),
            row("r-1", 1, { ...REVIEW_STEP, documentKind: "service_record_snapshot" }),
            row("r-2", 2, { ...REVIEW_STEP, documentKind: "service_record_snapshot" }),
            row("c-3", 3, PENDING),
            row("c-4", 4, COMPLETED),
        ]);

        await expect(usecase.execute("branch-1", NOW)).resolves.toEqual({
            counts: { review: 2, pending: 1, expired: 0 },
            clients: [
                { clientId: 1, contractReview: true, serviceRecordReview: true, pending: false, expired: false },
                { clientId: 2, contractReview: false, serviceRecordReview: true, pending: false, expired: false },
                { clientId: 3, contractReview: false, serviceRecordReview: false, pending: true, expired: false },
            ],
        });
        expect(repository.findClientDocumentStateRows).toHaveBeenCalledWith("branch-1");
        // Only the review-step documents need their end date read.
        expect(repository.findContractEndDatesByDocumentIds).toHaveBeenCalledWith(["c-1", "r-1", "r-2"]);
    });

    it("leaves a signed contract out of review until its review window opens", async () => {
        const rows = [row("c-1", 1, REVIEW_STEP), row("c-2", 2, REVIEW_STEP)];
        const { usecase } = createUsecase(rows, { "c-1": "2026-08-31", "c-2": "2026-08-05" });

        const summary = await usecase.execute("branch-1", NOW);

        expect(summary.clients.map(({ clientId }) => clientId)).toEqual([2]);
    });

    it("reports expiry only for the current contract", async () => {
        const { usecase } = createUsecase([
            row("new-1", 1, COMPLETED),
            row("old-1", 1, EXPIRED),
            row("new-2", 2, EXPIRED),
            row("old-2", 2, COMPLETED),
        ]);

        const summary = await usecase.execute("branch-1", NOW);

        expect(summary.counts.expired).toBe(1);
        expect(summary.clients).toEqual([expect.objectContaining({ clientId: 2, expired: true })]);
    });

    it("ignores voided and purge-requested documents, without falling back to an older expired contract", async () => {
        const { usecase } = createUsecase([
            row("voided", 1, { ...REVIEW_STEP, voidedAt: NOW }),
            row("old-1", 1, EXPIRED),
            row("purged", 2, { ...REVIEW_STEP, permanentPurgeRequestedAt: NOW }),
            row("old-2", 2, EXPIRED),
        ]);

        await expect(usecase.execute("branch-1", NOW)).resolves.toEqual({
            counts: { review: 0, pending: 0, expired: 0 },
            clients: [],
        });
    });

    it("returns the client ids behind one filter", async () => {
        const { usecase } = createUsecase([row("c-1", 1, REVIEW_STEP), row("c-2", 2, PENDING)]);

        await expect(usecase.findClientIds("branch-1", "pending")).resolves.toEqual([2]);
        await expect(usecase.findClientIds("branch-1", "review")).resolves.toEqual([1]);
        await expect(usecase.findClientIds("branch-1", "expired")).resolves.toEqual([]);
    });
});
