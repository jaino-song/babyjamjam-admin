import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { INestApplication, UnauthorizedException, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { ServiceRecordFormService } from "application/services/service-record-form.service";
import {
    SERVICE_RECORD_FORM_SOURCE_REPOSITORY,
    type ServiceRecordFormSource,
} from "domain/repositories/service-record-form-source.repository.interface";
import { BranchManagerGuard } from "infrastructure/auth/branch-manager.guard";
import { JwtGuard } from "infrastructure/auth/jwt.guard";
import { PrismaService } from "infrastructure/database/prisma.service";
import { ServiceRecordFormSourceRepository } from "infrastructure/database/repositories/service-record-form-source.repository";
import { ServiceRecordFormRenderer } from "infrastructure/pdf/service-record-form-renderer";
import { GlobalValidationPipe } from "infrastructure/pipes/global-validation.pipe";
import { TenantContext, TenantGuard } from "infrastructure/tenant";
import { AdminServiceRecordFormController } from "interface/controllers/admin-service-record-form.controller";

const BRANCH_A = "b0000000-0000-4000-8000-000000000001";
const BRANCH_B = "b0000000-0000-4000-8000-000000000002";
const CASE_A = "c0000000-0000-4000-8000-000000000001";
const CASE_B = "c0000000-0000-4000-8000-000000000002";
const CASE_A_SECOND = "c0000000-0000-4000-8000-000000000003";
const TEMPLATE = join(__dirname, "../../infrastructure/pdf/templates/service-record-form.png");
const WIDTH = 1654;
const HEIGHT = 2341;

type BranchRole = "owner" | "manager" | "admin" | "user";
type Principal = { userId: string; role: "owner" | "user"; branchId: string };
type CaseWhere = {
    id?: string;
    branchId?: string;
    clientId?: number;
    client?: { branchId?: string; deletedAt?: Date | null };
};

function caseFixture(id: string, branchId: string, clientId: number, sessionCount = 1) {
    const header: ServiceRecordFormSource["header"] = {
        momName: "김산모",
        momBirth: null,
        babyName: "이새봄",
        babyBirth: "2026-07-01",
        deliveryType: null,
        babyWeight: null,
    };
    return {
        id,
        branchId,
        clientId,
        client: { branchId, deletedAt: null as Date | null },
        row: {
            ...header,
            branch: { name: branchId === BRANCH_A ? "새봄점" : "여름점" },
            assignments: [],
            days: Array.from({ length: sessionCount }, (_, index) => ({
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
        },
    };
}

async function readFormPixels(trustedPng: Buffer) {
    const image = await loadImage(trustedPng);
    expect([image.width, image.height]).toEqual([WIDTH, HEIGHT]);
    const context = createCanvas(WIDTH, HEIGHT).getContext("2d", { alpha: false });
    context.drawImage(image, 0, 0);
    return (x: number, y: number, width: number, height: number) =>
        Buffer.from(context.getImageData(x, y, width, height).data);
}

describe("GET /admin/service-records/client/:clientId/form-pages/:page", () => {
    let app: INestApplication;
    let principal: Principal | undefined;
    let branchActive: Map<string, boolean>;
    let memberships: Map<string, Exclude<BranchRole, "owner">>;
    let cases: ReturnType<typeof caseFixture>[];

    const jwtGuard: CanActivate = {
        canActivate(context: ExecutionContext) {
            if (!principal) throw new UnauthorizedException();
            context.switchToHttp().getRequest().user = principal;
            return true;
        },
    };

    function asRole(role: BranchRole, branchId = BRANCH_A) {
        const userId = `${role}-${branchId}`;
        principal = { userId, role: role === "owner" ? "owner" : "user", branchId };
        if (role !== "owner") memberships.set(`${userId}:${branchId}`, role);
    }

    const branchFindUnique = jest.fn(async ({ where: { id } }: { where: { id: string } }) => {
        const isActive = branchActive.get(id);
        return isActive === undefined ? null : { id, isActive };
    });
    const membershipFindFirst = jest.fn(async ({ where }: { where: { userId: string; branchId: string } }) => {
        const role = memberships.get(`${where.userId}:${where.branchId}`);
        return role ? { role, branch: { isActive: branchActive.get(where.branchId) } } : null;
    });
    const caseFindFirst = jest.fn(async ({ where }: { where: CaseWhere }) => {
        const match = cases.find((record) =>
            (where.id === undefined || where.id === record.id)
            && (where.branchId === undefined || where.branchId === record.branchId)
            && (where.clientId === undefined || where.clientId === record.clientId)
            && (where.client?.branchId === undefined || where.client.branchId === record.client.branchId)
            && (where.client?.deletedAt === undefined || where.client.deletedAt === record.client.deletedAt),
        );
        return match?.row ?? null;
    });

    async function makeApp(renderer?: ServiceRecordFormRenderer) {
        const builder = Test.createTestingModule({
            controllers: [AdminServiceRecordFormController],
            providers: [
                TenantGuard,
                TenantContext,
                BranchManagerGuard,
                ServiceRecordFormService,
                ServiceRecordFormRenderer,
                { provide: SERVICE_RECORD_FORM_SOURCE_REPOSITORY, useClass: ServiceRecordFormSourceRepository },
                {
                    provide: PrismaService,
                    useValue: {
                        branch: { findUnique: branchFindUnique },
                        user_branch: { findFirst: membershipFindFirst },
                        service_record_case: { findFirst: caseFindFirst },
                    },
                },
            ],
        }).overrideGuard(JwtGuard).useValue(jwtGuard);
        if (renderer) builder.overrideProvider(ServiceRecordFormRenderer).useValue(renderer);
        const module = await builder.compile();
        const testApp = module.createNestApplication();
        testApp.useGlobalPipes(new GlobalValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
        await testApp.listen(0, "127.0.0.1");
        return testApp;
    }

    function pageRequest(page: number | string = 1, clientId = 1, target = app) {
        return request(target.getHttpServer()).get(`/admin/service-records/client/${clientId}/form-pages/${page}`);
    }

    beforeAll(async () => {
        app = await makeApp();
    });

    beforeEach(() => {
        principal = undefined;
        branchActive = new Map([[BRANCH_A, true], [BRANCH_B, true]]);
        memberships = new Map();
        cases = [caseFixture(CASE_A, BRANCH_A, 1), caseFixture(CASE_B, BRANCH_B, 2)];
        branchFindUnique.mockClear();
        membershipFindFirst.mockClear();
        caseFindFirst.mockClear();
    });

    afterAll(async () => {
        await app?.close();
    });

    it("gives the manager a private PNG with session one filled and the first unused column untouched", async () => {
        asRole("manager");
        const response = await pageRequest().query({ caseId: CASE_A, branchId: BRANCH_B })
            .expect(200)
            .expect("Content-Type", "image/png")
            .expect("Cache-Control", "private, no-store")
            .expect("X-Form-Page-Count", "1")
            .expect("X-Form-Stamp", /^[0-9a-f]{32}$/);
        expect(caseFindFirst).toHaveBeenCalledTimes(1);
        expect(caseFindFirst).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: CASE_A, branchId: BRANCH_A, clientId: 1, client: { branchId: BRANCH_A, deletedAt: null } },
        }));
        expect(Buffer.isBuffer(response.body)).toBe(true);
        expect(response.body.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

        const template = await readFile(TEMPLATE);
        expect(createHash("sha256").update(template).digest("hex"))
            .toBe("0ce35a0416ba2c70dcc84f1b821c9fb04ed47162528a32d3279bcea42b8a2ac2");
        // Decode only the pinned template and the PNG produced by the real renderer.
        const blank = await readFormPixels(template);
        const filled = await readFormPixels(response.body);
        // Independent pixel coordinates for 월 1 and the interior of session column 2.
        expect(filled(472, 467, 37, 29).equals(blank(472, 467, 37, 29))).toBe(false);
        expect(filled(644, 451, 231, 1810).equals(blank(644, 451, 231, 1810))).toBe(true);
    });

    it("accepts a branch admin and rejects a branch user before the case lookup", async () => {
        asRole("admin");
        await pageRequest().query({ caseId: CASE_A }).expect(200);

        caseFindFirst.mockClear();
        asRole("user");
        await pageRequest().query({ caseId: CASE_A }).expect(403);
        expect(caseFindFirst).not.toHaveBeenCalled();
    });

    it("accepts the global owner for an active branch but rejects an inactive branch before the case lookup", async () => {
        asRole("owner");
        await pageRequest().query({ caseId: CASE_A }).expect(200);
        expect(branchFindUnique).toHaveBeenCalledWith({ where: { id: BRANCH_A }, select: { id: true, isActive: true } });
        expect(membershipFindFirst).not.toHaveBeenCalled();

        caseFindFirst.mockClear();
        branchActive.set(BRANCH_A, false);
        await pageRequest().query({ caseId: CASE_A }).expect(403);
        expect(caseFindFirst).not.toHaveBeenCalled();
    });

    it("requires a session for an otherwise accessible case", async () => {
        await pageRequest().query({ caseId: CASE_A }).expect(401);
        expect(caseFindFirst).not.toHaveBeenCalled();

        asRole("manager");
        await pageRequest().query({ caseId: CASE_A }).expect(200);
    });

    it("lets the branch B manager read branch B but not a branch A case, even with a query override", async () => {
        asRole("manager", BRANCH_B);
        await pageRequest(1, 2).query({ caseId: CASE_B }).expect(200);
        const response = await pageRequest().query({ caseId: CASE_A, branchId: BRANCH_A }).expect(404);
        expect(response.body.code).toBe("RESOURCE_NOT_FOUND");
        expect(caseFindFirst).toHaveBeenLastCalledWith(expect.objectContaining({
            where: { id: CASE_A, branchId: BRANCH_B, clientId: 1, client: { branchId: BRANCH_B, deletedAt: null } },
        }));
    });

    it("requires the correct client ID and a non-deleted client for the same case", async () => {
        asRole("manager");
        await pageRequest().query({ caseId: CASE_A }).expect(200);

        for (const clientId of [2, 999]) {
            const response = await pageRequest(1, clientId).query({ caseId: CASE_A }).expect(404);
            expect(response.body.code).toBe("RESOURCE_NOT_FOUND");
        }
        cases[0]!.client.deletedAt = new Date("2026-07-01T00:00:00Z");
        const deleted = await pageRequest().query({ caseId: CASE_A }).expect(404);
        expect(deleted.body.code).toBe("RESOURCE_NOT_FOUND");
    });

    it("accepts page 1 and returns not found for page 99 of the same case", async () => {
        asRole("manager");
        await pageRequest().query({ caseId: CASE_A }).expect(200);
        const response = await pageRequest(99).query({ caseId: CASE_A }).expect(404);
        expect(response.body.code).toBe("RESOURCE_NOT_FOUND");
    });

    it("accepts a UUID and a positive page but rejects invalid selectors before the case lookup", async () => {
        asRole("manager");
        await pageRequest().query({ caseId: CASE_A }).expect(200);

        caseFindFirst.mockClear();
        for (const invalid of [
            () => pageRequest(),
            () => pageRequest().query({ caseId: "not-a-uuid" }),
            () => pageRequest(0).query({ caseId: CASE_A }),
            () => pageRequest("x").query({ caseId: CASE_A }),
            () => pageRequest("1e0").query({ caseId: CASE_A }),
        ]) {
            const response = await invalid().expect(400);
            expect(response.body.code).toBe("VALIDATION_FAILED");
            expect(caseFindFirst).not.toHaveBeenCalled();
        }
    });

    it("returns a dependency problem only when the renderer cannot load its template", async () => {
        asRole("manager");
        await pageRequest().query({ caseId: CASE_A }).expect(200);

        const unavailableApp = await makeApp(new ServiceRecordFormRenderer({
            templatePath: join(__dirname, "missing-service-record-form.png"),
        }));
        try {
            const response = await pageRequest(1, 1, unavailableApp).query({ caseId: CASE_A }).expect(503);
            expect(response.body.code).toBe("DEPENDENCY_UNAVAILABLE");
        } finally {
            await unavailableApp.close();
        }
    });

    it("one case, two pages, one X-Form-Stamp over HTTP; another case, another stamp", async () => {
        asRole("manager");
        cases[0] = caseFixture(CASE_A, BRANCH_A, 1, 6);
        cases.push(caseFixture(CASE_A_SECOND, BRANCH_A, 1));
        const first = await pageRequest(1).query({ caseId: CASE_A }).expect(200).expect("X-Form-Page-Count", "2");
        const second = await pageRequest(2).query({ caseId: CASE_A }).expect(200).expect("X-Form-Page-Count", "2");
        const other = await pageRequest(1).query({ caseId: CASE_A_SECOND }).expect(200).expect("X-Form-Page-Count", "1");
        const { stamp } = await app.get(ServiceRecordFormService).renderPage(BRANCH_A, 1, CASE_A, 1);

        expect(first.headers["x-form-stamp"]).toBe(second.headers["x-form-stamp"]);
        expect(first.headers["x-form-stamp"]).toBe(stamp);
        expect(second.headers["x-form-stamp"]).toBe(stamp);
        expect(other.headers["x-form-stamp"]).toMatch(/^[a-f0-9]{32}$/);
        expect(other.headers["x-form-stamp"]).not.toBe(stamp);
    });
});
