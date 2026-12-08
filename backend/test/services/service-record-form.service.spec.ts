import { join } from "node:path";
import { ServiceRecordFormService } from "application/services/service-record-form.service";
import type { ServiceRecordFormSource } from "domain/repositories/service-record-form-source.repository.interface";
import { ServiceRecordFormRenderer } from "infrastructure/pdf/service-record-form-renderer";

describe("ServiceRecordFormService", () => {
    const branchId = "b0000000-0000-4000-8000-000000000001";
    const clientId = 1;
    const caseId = "c0000000-0000-4000-8000-000000000001";
    const source: ServiceRecordFormSource = {
        header: {
            momName: "김산모",
            momBirth: null,
            babyName: "이새봄",
            babyBirth: "2026-07-01",
            deliveryType: null,
            babyWeight: null,
        },
        providerName: "새봄점",
        assignments: [],
        days: Array.from({ length: 6 }, (_, index) => ({
            scheduleId: null,
            employeeId: 1,
            employeeNameSnapshot: "김제공",
            serviceDate: new Date(Date.UTC(2026, 6, index + 9)),
            caseSessionIndex: index + 1,
            answers: {},
            etcService: null,
            notes: null,
            paymentConfirmed: false,
            clientSignature: null,
        })),
    };
    const find = jest.fn<Promise<ServiceRecordFormSource | null>, [string, number, string]>();
    const renderer = new ServiceRecordFormRenderer();
    const service = new ServiceRecordFormService({ find }, renderer);

    beforeEach(() => {
        find.mockReset().mockResolvedValue(source);
    });

    it("renders six sessions as two distinct PNGs with one stamp", async () => {
        const first = await service.renderPage(branchId, clientId, caseId, 1);
        const second = await service.renderPage(branchId, clientId, caseId, 2);

        expect(first.pageCount).toBe(2);
        expect(second.pageCount).toBe(2);
        expect(first.stamp).toMatch(/^[a-f0-9]{32}$/);
        expect(second.stamp).toBe(first.stamp);
        expect(first.png.equals(second.png)).toBe(false);
        expect(find.mock.calls).toEqual([[branchId, clientId, caseId], [branchId, clientId, caseId]]);
    });

    it("returns the not-found problem when the source is null", async () => {
        find.mockResolvedValue(null);

        await expect(service.renderPage(branchId, clientId, caseId, 1)).rejects.toMatchObject({
            status: 404,
            response: { code: "RESOURCE_NOT_FOUND" },
        });
    });

    it("returns the not-found problem for page 3 when only pages 1 and 2 exist", async () => {
        await expect(service.renderPage(branchId, clientId, caseId, 3)).rejects.toMatchObject({
            status: 404,
            response: { code: "RESOURCE_NOT_FOUND" },
        });
    });

    it("returns the dependency problem when the template is missing", async () => {
        const unavailable = new ServiceRecordFormService({ find }, new ServiceRecordFormRenderer({
            templatePath: join(__dirname, "missing-service-record-form.png"),
        }));

        await expect(unavailable.renderPage(branchId, clientId, caseId, 1)).rejects.toMatchObject({
            status: 503,
            response: { code: "DEPENDENCY_UNAVAILABLE" },
        });
    });
});
