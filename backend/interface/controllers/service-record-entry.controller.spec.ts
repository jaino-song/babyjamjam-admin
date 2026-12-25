import { ServiceRecordEntryController } from "./service-record-entry.controller";

describe("ServiceRecordEntryController session mutations", () => {
    it("passes the insertion marker to the draft-save, submit, and delete service calls", () => {
        const service = { upsertSession: jest.fn(), deleteSession: jest.fn() };
        const controller = new ServiceRecordEntryController(service as never, {} as never);
        const context = { tokenId: "synthetic-token", branchId: "branch", scheduleId: 1, employeeId: 2 };
        const request = { serviceRecordContext: context } as Parameters<ServiceRecordEntryController["saveSession"]>[0];
        const dto = { serviceDate: "2026-12-15" };

        controller.saveSession(request, 7, dto, "2");
        controller.submitSession(request, 7, dto, "2");
        controller.deleteSession(request, 7, "2");

        expect(service.upsertSession.mock.calls).toEqual([[context, 7, dto, false, "2"], [context, 7, dto, true, "2"]]);
        expect(service.deleteSession).toHaveBeenCalledWith(context, 7, "2");
    });
});

describe("ServiceRecordEntryController.getHolidays", () => {
    it("reads the token branch's effective year, bypassing the revision cache", async () => {
        const branchId = "11111111-1111-4111-8111-111111111111";
        const holidayCalendar = {
            getEffectiveYear: jest.fn(async () => ({
                year: 2027,
                revision: 2,
                supported: true,
                holidays: [],
            })),
        };
        const controller = new ServiceRecordEntryController(
            {} as never,
            holidayCalendar as never,
        );
        const req = {
            serviceRecordContext: { tokenId: "test-token", branchId, scheduleId: 1, employeeId: 2 },
        } as Parameters<ServiceRecordEntryController["getHolidays"]>[0];

        await controller.getHolidays(req, { year: 2027 });

        expect(holidayCalendar.getEffectiveYear).toHaveBeenCalledWith(branchId, 2027, { fresh: true });
    });
});
