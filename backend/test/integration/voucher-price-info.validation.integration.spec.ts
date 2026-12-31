import { INestApplication } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import request from "supertest";

import { VoucherPriceInfoService } from "application/services/voucher-price-info.service";
import { BulkUpdateVoucherPriceInfoUsecase } from "application/usecases/voucher-price-info/bulk-update-voucher-price-info.usecase";
import { JwtGuard } from "infrastructure/auth/jwt.guard";
import { OwnerOrAdminGuard } from "infrastructure/auth/owner-or-admin.guard";
import { PrismaService } from "infrastructure/database/prisma.service";
import { GlobalValidationPipe } from "infrastructure/pipes/global-validation.pipe";
import { TenantGuard } from "infrastructure/tenant";
import { VoucherPriceInfoController } from "interface/controllers/voucher-price-info.controller";

const AMOUNT_FIELDS = ["fullPrice", "grant", "actualPrice"] as const;
const MALFORMED_AMOUNTS = ["", "-", "1,00", "1234.5", " 5", "5원"];
const AMOUNT_CASES = AMOUNT_FIELDS.flatMap((field) => MALFORMED_AMOUNTS.map((value) => [field, value] as const));

// The write side must refuse whatever the apps' price readers refuse, so these
// cases run through the same global pipe options as main.ts.
describe("VoucherPriceInfo write validation (GlobalValidationPipe)", () => {
    let app: INestApplication;
    const service = { create: jest.fn(), update: jest.fn(), bulkUpdate: jest.fn() };
    const tx = {
        voucher_price_info: { findFirst: jest.fn(), update: jest.fn(), create: jest.fn() },
    };
    const prisma = { $transaction: jest.fn() };

    const validRow = {
        type: "A통합1형",
        duration: "10",
        fullPrice: "2136000",
        grant: "2,136,000",
        actualPrice: "0",
        year: 2026,
    };
    const validItem = {
        type: "A통합1형",
        duration: 10,
        fullPrice: "2,136,000",
        grant: "1303000",
        actualPrice: "833000",
    };

    const create = (body: object) => request(app.getHttpServer()).post("/voucher-price-infos").send(body);
    const update = (body: object) => request(app.getHttpServer())
        .patch("/voucher-price-infos")
        .query({ id: "3" })
        .send(body);
    const bulkUpdate = (items: unknown[]) => request(app.getHttpServer())
        .post("/voucher-price-infos/bulk-update")
        .send({ items, year: 2026 });

    const expectRefused = (response: request.Response, pointer: string, code?: string) => {
        expect(response.status).toBe(400);
        expect(response.body.code).toBe("VALIDATION_FAILED");
        expect(response.body.errors).toContainEqual(
            expect.objectContaining({ pointer, location: "body", ...(code ? { code } : {}) }),
        );
    };

    const expectNothingWritten = () => {
        expect(service.create).not.toHaveBeenCalled();
        expect(service.update).not.toHaveBeenCalled();
        expect(service.bulkUpdate).not.toHaveBeenCalled();
        expect(prisma.$transaction).not.toHaveBeenCalled();
    };

    beforeAll(async () => {
        const moduleFixture: TestingModule = await Test.createTestingModule({
            controllers: [VoucherPriceInfoController],
            providers: [{ provide: VoucherPriceInfoService, useValue: service }],
        })
            .overrideGuard(JwtGuard)
            .useValue({ canActivate: () => true })
            .overrideGuard(OwnerOrAdminGuard)
            .useValue({ canActivate: () => true })
            .overrideGuard(TenantGuard)
            .useValue({ canActivate: () => true })
            .compile();

        app = moduleFixture.createNestApplication();
        app.useGlobalPipes(new GlobalValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
        await app.listen(0, "127.0.0.1");
    });

    beforeEach(() => {
        jest.resetAllMocks();
        service.create.mockResolvedValue({ id: 1 });
        service.update.mockResolvedValue({ id: 3 });
        const usecase = new BulkUpdateVoucherPriceInfoUsecase(prisma as unknown as PrismaService);
        service.bulkUpdate.mockImplementation((items, year) => usecase.execute(items, year));
        prisma.$transaction.mockImplementation((callback: (client: typeof tx) => unknown) => callback(tx));
        tx.voucher_price_info.findFirst.mockResolvedValue(null);
        tx.voucher_price_info.create.mockResolvedValue({ id: 42 });
    });

    afterAll(async () => {
        await app.close();
    });

    describe("1. create amounts", () => {
        it.each(AMOUNT_CASES)("refuses create %s %j and creates nothing", async (field, value) => {
            const response = await create({ ...validRow, [field]: value });

            expectRefused(response, `/${field}`, "INVALID_FORMAT");
            expectNothingWritten();
        });

        it("accepts plain and comma-grouped create amounts and stores them unchanged", async () => {
            await create(validRow).expect(201);

            expect(service.create).toHaveBeenCalledWith({ ...validRow, duration: BigInt(10) });
        });
    });

    describe("2. durations and type", () => {
        it.each(["1.5", "-5", "+5", "0", ""])("refuses create duration %j", async (duration) => {
            const response = await create({ ...validRow, duration });

            expectRefused(response, "/duration", "INVALID_FORMAT");
            expectNothingWritten();
        });

        it.each(["1.5", "-5", "+5", "0", ""])("refuses update duration %j", async (duration) => {
            const response = await update({ duration });

            expectRefused(response, "/duration", "INVALID_FORMAT");
            expectNothingWritten();
        });

        it("accepts create duration \"10\"", async () => {
            await create({ ...validRow, duration: "10" }).expect(201);

            expect(service.create).toHaveBeenCalledWith(expect.objectContaining({ duration: BigInt(10) }));
        });

        it.each(["", "   "])("refuses create type %j", async (type) => {
            const response = await create({ ...validRow, type });

            expectRefused(response, "/type", "INVALID_FORMAT");
            expectNothingWritten();
        });

        it.each(["", "   ", 5])("refuses update type %j", async (type) => {
            const response = await update({ type });

            expectRefused(response, "/type", "INVALID_FORMAT");
            expect(response.body.errors).toHaveLength(1);
            expectNothingWritten();
        });

        it("accepts a non-blank update type and passes it on unchanged", async () => {
            await update({ type: "A통합1형" }).expect(200);

            expect(service.update).toHaveBeenCalledWith(3, expect.objectContaining({ type: "A통합1형" }));
        });

        it.each([
            ["left out", {}],
            ["null", { type: null }],
        ])("keeps the stored type when an update has it %s", async (_label, type) => {
            await update({ duration: "10", ...type }).expect(200);

            expect(service.update).toHaveBeenCalledWith(3, expect.objectContaining({ type: undefined }));
        });
    });

    describe("3. update amounts", () => {
        it.each(AMOUNT_CASES)("refuses update %s %j and changes nothing", async (field, value) => {
            const response = await update({ [field]: value });

            expectRefused(response, `/${field}`, "INVALID_FORMAT");
            expectNothingWritten();
        });

        it.each([
            ["left out", {}],
            ["null", { fullPrice: null, grant: null, actualPrice: null }],
        ])("keeps the stored amounts when an update has them %s", async (_label, amounts) => {
            await update({ type: "A통합1형", ...amounts }).expect(200);

            expect(service.update).toHaveBeenCalledWith(3, expect.objectContaining({
                fullPrice: undefined,
                grant: undefined,
                actualPrice: undefined,
            }));
        });
    });

    describe("4. bulk update", () => {
        it.each([
            ...AMOUNT_FIELDS.map((field) => [field, "", "INVALID_FORMAT"] as const),
            ...AMOUNT_FIELDS.map((field) => [field, "1,00", "INVALID_FORMAT"] as const),
            ["duration", 1.5, "INVALID_FORMAT"] as const,
            ["duration", 0, "OUT_OF_RANGE"] as const,
            ["duration", -5, "OUT_OF_RANGE"] as const,
            ["type", "", "INVALID_FORMAT"] as const,
            ["type", "   ", "INVALID_FORMAT"] as const,
        ])("refuses the whole list when one item has %s %j", async (field, value, code) => {
            const response = await bulkUpdate([validItem, { ...validItem, duration: 15, [field]: value }]);

            expectRefused(response, `/items/1/${field}`, code);
            expectNothingWritten();
        });

        it.each([
            ["null", null],
            ["an empty array", []],
            ["a nested array", [validItem]],
        ])("refuses the whole list when one item is %s", async (_label, item) => {
            const response = await bulkUpdate([validItem, item]);

            expect(response.status).toBe(400);
            expect(response.body.code).toBe("VALIDATION_FAILED");
            expectNothingWritten();
        });

        it("writes a valid list with the values exactly as sent", async () => {
            const response = await bulkUpdate([validItem]).expect(201);

            expect(response.body).toEqual({ updated: [], created: [42], errors: [] });
            expect(tx.voucher_price_info.create).toHaveBeenCalledWith({
                data: {
                    year: 2026,
                    type: "A통합1형",
                    duration: BigInt(10),
                    fullPrice: "2,136,000",
                    grant: "1303000",
                    actualPrice: "833000",
                },
                select: { id: true },
            });
        });
    });
});
