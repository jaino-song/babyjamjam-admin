import { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";

import { HolidayCalendarService } from "application/services/holiday-calendar.service";
import { ServiceRecordEntryService } from "application/services/service-record-entry.service";
import { ServiceRecordTokenService } from "application/services/service-record-token.service";
import { RateLimitGuard } from "infrastructure/auth/rate-limit.guard";
import { ServiceRecordEntryController } from "./service-record-entry.controller";

describe("ServiceRecordEntryController session mutations", () => {
    let app: INestApplication;
    const service = {
        upsertSession: jest.fn().mockResolvedValue({}),
        deleteSession: jest.fn().mockResolvedValue({}),
    };
    const context = { tokenId: "synthetic-token", branchId: "branch", scheduleId: 1, employeeId: 2 };
    const dto = { serviceDate: "2026-12-15" };
    const version = "a".repeat(64);

    beforeAll(async () => {
        const module = await Test.createTestingModule({
            controllers: [ServiceRecordEntryController],
            providers: [
                { provide: ServiceRecordEntryService, useValue: service },
                { provide: HolidayCalendarService, useValue: {} },
                {
                    provide: ServiceRecordTokenService,
                    useValue: { resolveAccess: jest.fn(async (token) => token === "verified" ? context : null) },
                },
            ],
        }).overrideGuard(RateLimitGuard).useValue({ canActivate: () => true }).compile();
        app = module.createNestApplication({ logger: false });
        await app.init();
    });

    afterAll(async () => {
        await app?.close();
    });

    beforeEach(() => jest.clearAllMocks());

    it("passes both preconditions on all three authenticated session mutations", async () => {
        const http = request(app.getHttpServer());
        const headers = {
            Authorization: "Bearer verified",
            "X-Service-Record-Insertion": "2",
            "X-Service-Record-Row-Version": version,
        };
        await http.put("/service-record/sessions/7").set(headers).send(dto).expect(200);
        await http.post("/service-record/sessions/7/submit").set(headers).send(dto).expect(201);
        await http.delete("/service-record/sessions/7").set(headers).expect(200);

        expect(service.upsertSession.mock.calls).toEqual([
            [context, 7, dto, false, "2", version],
            [context, 7, dto, true, "2", version],
        ]);
        expect(service.deleteSession).toHaveBeenCalledWith(context, 7, "2", version);
    });

    it("passes an omitted row version through for the legacy session client", async () => {
        await request(app.getHttpServer()).put("/service-record/sessions/7")
            .set("Authorization", "Bearer verified").set("x-service-record-insertion", "2").send(dto).expect(200);
        expect(service.upsertSession).toHaveBeenCalledWith(context, 7, dto, false, "2", undefined);
    });

    it("keeps the token guard in force when a row version is supplied", async () => {
        await request(app.getHttpServer()).post("/service-record/sessions/7/submit")
            .set("Authorization", "Bearer rejected").set("x-service-record-row-version", version).send(dto).expect(401);
        expect(service.upsertSession).not.toHaveBeenCalled();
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
