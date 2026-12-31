import { Test, TestingModule } from "@nestjs/testing";
import { ExecutionContext, INestApplication } from "@nestjs/common";
import request from "supertest";
import { ClientController } from "interface/controllers/client.controller";
import { ClientService } from "application/services/client.service";
import { JwtGuard } from "infrastructure/auth/jwt.guard";
import { GlobalValidationPipe } from "infrastructure/pipes/global-validation.pipe";
import { TenantGuard } from "infrastructure/tenant/tenant.guard";
import { ClientEntity } from "domain/entities/client.entity";
import { GUARDS_METADATA } from "@nestjs/common/constants";

describe("ClientController (Integration)", () => {
    // ============================================
    // Test Fixtures & Setup
    // ============================================

    let app: INestApplication;
    let clientService: jest.Mocked<ClientService>;

    type ClientOverrides = Partial<{
        id: number;
        name: string;
        address: string | null;
        phone: string | null;
        type: string | null;
        duration: number | null;
        fullPrice: string | null;
        grant: string | null;
        actualPrice: string | null;
        startDate: Date | null;
        endDate: Date | null;
        careCenter: boolean;
        voucherClient: boolean;
        birthday: string | null;
        contractStatus: string | null;
        breastPump: boolean;
        eDocId: string | null;
    }>;

    const createMockClient = (overrides: ClientOverrides = {}): ClientEntity => {
        return new ClientEntity(
            overrides.id ?? 1,
            overrides.name ?? "Test Client",
            overrides.address ?? "Seoul",
            overrides.phone ?? "010-1234-5678",
            overrides.type ?? "standard",
            overrides.duration ?? 30,
            overrides.fullPrice ?? "100000",
            overrides.grant ?? "50000",
            overrides.actualPrice ?? "50000",
            overrides.startDate ?? new Date("2025-01-01"),
            overrides.endDate ?? new Date("2025-01-31"),
            overrides.careCenter ?? true,
            overrides.voucherClient ?? false,
            overrides.birthday ?? "1990-01-15",
            overrides.contractStatus ?? "active",
            overrides.breastPump ?? false,
            overrides.eDocId ?? null,
        );
    };

    const createMockUpdatedClient = (overrides: ClientOverrides = {}, documentsCreated = false) =>
        Object.assign(createMockClient(overrides), {
            serviceRecordFinalized: documentsCreated,
            serviceRecordCompleted: documentsCreated,
        });

    const createClientWithEmployeeInfo = (client: ClientEntity) => ({
        ...client,
        bookingConfirmedAt: client.bookingConfirmedAt?.toISOString() ?? null,
        primaryEmployee: null,
        secondaryEmployee: null,
        hasSigned: false,
        documentStatus: null,
        badges: [],
        actionRequired: null,
        servicePeriodMismatch: false,
        serviceRecordOverdue: false,
    });

    beforeEach(async () => {
        const mockClientService = {
            create: jest.fn(),
            findAll: jest.fn(),
            findAllPaginated: jest.fn(),
            getListSummary: jest.fn(),
            findById: jest.fn(),
            getActionRequiredAlerts: jest.fn(),
            getDashboardOverview: jest.fn(),
            getDashboardDue: jest.fn(),
            getStats: jest.fn(),
            checkPhoneExists: jest.fn(),
            update: jest.fn(),
            confirmBooking: jest.fn(),
            delete: jest.fn(),
        };

        const mockAuthGuard = {
            canActivate: (context: ExecutionContext) => {
                const requestContext = context.switchToHttp().getRequest();
                requestContext.user = {
                    userId: "user-1",
                    branchId: "org-1",
                    role: "admin",
                    branchRole: "admin",
                };
                requestContext.tenant = {
                    userId: "user-1",
                    branchId: "org-1",
                    globalRole: "admin",
                    branchRole: "admin",
                };
                return true;
            },
        };
        const moduleFixture: TestingModule = await Test.createTestingModule({
            controllers: [ClientController],
            providers: [
                {
                    provide: ClientService,
                    useValue: mockClientService,
                },
            ],
        })
            .overrideGuard(JwtGuard)
            .useValue(mockAuthGuard)
            .overrideGuard(TenantGuard)
            .useValue(mockAuthGuard)
            .compile();

        app = moduleFixture.createNestApplication();
        app.useGlobalPipes(new GlobalValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
        await app.listen(0, "127.0.0.1");

        clientService = moduleFixture.get(ClientService);
    });

    afterEach(async () => {
        await app.close();
    });

    describe("unavailable employee activation confirmation", () => {
        it("inherits the controller JWT and tenant guards", () => {
            const guards = Reflect.getMetadata(
                GUARDS_METADATA,
                ClientController.prototype.createWithEmployeeActivation,
            ) ?? [];

            expect(guards).toEqual([]);
        });

        it("enables employee activation only through the protected create route", async () => {
            clientService.create.mockResolvedValue(createMockClient());
            const body = {
                name: "Unavailable employee client",
                primaryEmployeeId: 10,
                careCenter: false,
                voucherClient: false,
                breastPump: false,
            };

            await request(app.getHttpServer())
                .post("/clients")
                .send(body)
                .expect(201);
            expect(clientService.create).toHaveBeenLastCalledWith(
                "org-1",
                expect.objectContaining({ confirmedUnavailableEmployeeIds: undefined }),
            );

            await request(app.getHttpServer())
                .post("/clients/with-employee-activation")
                .send({ ...body, confirmedUnavailableEmployeeIds: [10] })
                .expect(201);
            expect(clientService.create).toHaveBeenLastCalledWith(
                "org-1",
                expect.objectContaining({ confirmedUnavailableEmployeeIds: [10] }),
            );
        });

        it("allows normal creation and activation for a tenant member", async () => {
            clientService.create.mockResolvedValue(createMockClient());
            const body = {
                name: "Role boundary client",
                primaryEmployeeId: 10,
                careCenter: false,
                voucherClient: false,
                breastPump: false,
            };

            await request(app.getHttpServer()).post("/clients").send(body).expect(201);
            await request(app.getHttpServer())
                .post("/clients/with-employee-activation")
                .send({ ...body, confirmedUnavailableEmployeeIds: [10] })
                .expect(201);

            expect(clientService.create).toHaveBeenCalledTimes(2);
            expect(clientService.create).toHaveBeenCalledWith(
                "org-1",
                expect.objectContaining({ confirmedUnavailableEmployeeIds: undefined }),
            );
            expect(clientService.create).toHaveBeenCalledWith(
                "org-1",
                expect.objectContaining({ confirmedUnavailableEmployeeIds: [10] }),
            );
        });
    });

    describe("business-day mismatch confirmation", () => {
        it.each([true, false])("passes explicit boolean confirmation %s through both write routes", async (confirmed) => {
            clientService.create.mockResolvedValue(createMockClient());
            clientService.update.mockResolvedValue(createMockUpdatedClient());
            const period = {
                duration: 20, startDate: "2026-08-26", endDate: "2026-09-14",
                allowBusinessDayMismatch: confirmed,
            };
            await request(app.getHttpServer()).post("/clients").send({
                name: "Weekend service", careCenter: false, voucherClient: false, breastPump: false,
                ...period,
            }).expect(201);
            expect(clientService.create).toHaveBeenCalledWith("org-1", expect.objectContaining(period));
            await request(app.getHttpServer()).patch("/clients/1").send(period).expect(200);
            expect(clientService.update).toHaveBeenCalledWith("org-1", 1, expect.objectContaining(period));
        });
        it.each(["true", "false", 1])("rejects non-boolean confirmation %s before writing", async (confirmed) => {
            await request(app.getHttpServer()).post("/clients").send({
                name: "Weekend service", careCenter: false, voucherClient: false, breastPump: false,
                allowBusinessDayMismatch: confirmed,
            }).expect(400);
            await request(app.getHttpServer()).patch("/clients/1")
                .send({ allowBusinessDayMismatch: confirmed }).expect(400);
            expect(clientService.create).not.toHaveBeenCalled();
            expect(clientService.update).not.toHaveBeenCalled();
        });
    });

    describe("copaymentReceivedDate", () => {
        const createBody = { name: "Copayment client", careCenter: false, voucherClient: false, breastPump: false };

        describe.each(["POST /clients", "PATCH /clients/:id"])("%s", (route) => {
            const isCreate = route === "POST /clients";
            const send = (body: { copaymentReceivedDate?: unknown }) => isCreate
                ? request(app.getHttpServer()).post("/clients").send({ ...createBody, ...body })
                : request(app.getHttpServer()).patch("/clients/1").send(body);

            it.each([
                "2026-12-08", "2028-02-29", null, undefined,
                "1000-01-01", "2000-02-29", "2024-02-29", "2026-12-31", "2027-01-01", "9999-12-31",
            ])("accepts and forwards %p", async (date) => {
                clientService.create.mockResolvedValue(createMockClient());
                clientService.update.mockResolvedValue(createMockUpdatedClient());

                await send(date === undefined ? {} : { copaymentReceivedDate: date }).expect(isCreate ? 201 : 200);

                const expected = expect.objectContaining({ copaymentReceivedDate: date });
                if (isCreate) expect(clientService.create).toHaveBeenCalledWith("org-1", expected);
                else expect(clientService.update).toHaveBeenCalledWith("org-1", 1, expected);
            });

            it.each([
                "2026-13-01", "2026-02-30", "2026-12-23T00:00:00Z", "20261223", "", 20261223, {},
                "0100-01-01", "0999-12-31", "0000-01-01", "2026-02-29", ["2026-12-23"],
                "abc", "1900-02-29", "2100-02-29", "2026-04-31", "2026-00-10", "2026-01-00",
                "2026-12-23\n", true, false,
            ])(
                "rejects %p with a structured 400 for copaymentReceivedDate",
                async (value) => {
                    const response = await send({ copaymentReceivedDate: value }).expect(400);

                    expect(response.body).toMatchObject({
                        code: "VALIDATION_FAILED",
                        outcome: "NOT_APPLIED",
                        message: expect.arrayContaining([expect.any(String)]),
                        errors: [{
                            pointer: "/copaymentReceivedDate",
                            code: "INVALID_FORMAT",
                            detail: "입력 형식이 올바르지 않아요.",
                            location: "body",
                        }],
                    });
                    expect(clientService.create).not.toHaveBeenCalled();
                    expect(clientService.update).not.toHaveBeenCalled();
                },
            );
        });
    });

    describe("smsAutomationEnabled", () => {
        const createBody = {
            name: "Automation client", careCenter: false, voucherClient: false, breastPump: false,
        };

        it.each([false, true])("forwards an explicit %s from both create routes", async (enabled) => {
            clientService.create.mockResolvedValue(createMockClient());
            await request(app.getHttpServer()).post("/clients")
                .send({ ...createBody, smsAutomationEnabled: enabled }).expect(201);
            expect(clientService.create).toHaveBeenLastCalledWith(
                "org-1",
                expect.objectContaining({ smsAutomationEnabled: enabled }),
            );
            await request(app.getHttpServer()).post("/clients/with-employee-activation")
                .send({ ...createBody, primaryEmployeeId: 10, confirmedUnavailableEmployeeIds: [10], smsAutomationEnabled: enabled })
                .expect(201);
            expect(clientService.create).toHaveBeenLastCalledWith(
                "org-1",
                expect.objectContaining({ smsAutomationEnabled: enabled }),
            );
        });

        it("keeps forwarding applyMessageAutomation alongside the new field", async () => {
            clientService.create.mockResolvedValue(createMockClient());
            await request(app.getHttpServer()).post("/clients")
                .send({ ...createBody, applyMessageAutomation: false }).expect(201);
            expect(clientService.create).toHaveBeenLastCalledWith(
                "org-1",
                expect.objectContaining({ applyMessageAutomation: false, smsAutomationEnabled: undefined }),
            );
        });

        it("forwards the flag on update", async () => {
            clientService.update.mockResolvedValue(createMockUpdatedClient());
            await request(app.getHttpServer()).patch("/clients/1").send({ smsAutomationEnabled: false }).expect(200);
            expect(clientService.update).toHaveBeenCalledWith(
                "org-1",
                1,
                expect.objectContaining({ smsAutomationEnabled: false }),
            );
        });

        it.each(["true", "false", 1, null])("rejects non-boolean %p on create and update", async (value) => {
            await request(app.getHttpServer()).post("/clients")
                .send({ ...createBody, smsAutomationEnabled: value }).expect(400);
            await request(app.getHttpServer()).post("/clients/with-employee-activation")
                .send({ ...createBody, primaryEmployeeId: 10, confirmedUnavailableEmployeeIds: [10], smsAutomationEnabled: value })
                .expect(400);
            await request(app.getHttpServer()).patch("/clients/1").send({ smsAutomationEnabled: value }).expect(400);
            expect(clientService.create).not.toHaveBeenCalled();
            expect(clientService.update).not.toHaveBeenCalled();
        });
    });

    // ============================================
    // POST /clients - Create
    // ============================================
    describe("POST /clients", () => {
        it.each(["1958-03-03", "1905-01-01", "2005-01-01"])("preserves birthday %s through HTTP create and update", async (birthday) => {
            const client = createMockClient({ birthday });
            clientService.create.mockResolvedValue(client);
            clientService.update.mockResolvedValue(createMockUpdatedClient({ birthday }));
            await request(app.getHttpServer()).post("/clients")
                .send({ name: "Birthday client", voucherClient: false, breastPump: false, birthday }).expect(201);
            expect(clientService.create).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ birthday }));
            await request(app.getHttpServer()).patch("/clients/1").send({ birthday }).expect(200);
            expect(clientService.update).toHaveBeenCalledWith(expect.any(String), 1, expect.objectContaining({ birthday }));
        });

        describe("given valid client data", () => {
            it("should create a new client and return 201", async () => {
                // Arrange
                const createDto = {
                    name: "New Client",
                    primaryEmployeeId: 10,
                    address: "Incheon",
                    phone: "010-9999-8888",
                    careCenter: true,
                    voucherClient: false,
                    breastPump: false,
                };
                const createdClient = createMockClient({ id: 5, ...createDto });
                clientService.create.mockResolvedValue(createdClient);

                // Act
                const response = await request(app.getHttpServer())
                    .post("/clients")
                    .send(createDto);

                // Assert
                expect(response.status).toBe(201);
                expect(clientService.create).toHaveBeenCalledWith(
                    expect.any(String),
                    expect.objectContaining({
                        name: "New Client",
                        primaryEmployeeId: 10,
                    }),
                );
            });

            it("should pass message automation preferences to the service when provided", async () => {
                // Arrange
                const createDto = {
                    name: "Contract Client",
                    address: "Incheon",
                    phone: "010-1111-2222",
                    careCenter: false,
                    voucherClient: true,
                    breastPump: false,
                    suppressGreetingSms: true,
                    applyMessageAutomation: false,
                };
                clientService.create.mockResolvedValue(createMockClient({ id: 6, ...createDto }));

                // Act
                const response = await request(app.getHttpServer())
                    .post("/clients")
                    .send(createDto);

                // Assert
                expect(response.status).toBe(201);
                expect(clientService.create).toHaveBeenCalledWith(
                    expect.any(String),
                    expect.objectContaining({
                        name: "Contract Client",
                        suppressGreetingSms: true,
                        applyMessageAutomation: false,
                    }),
                );
            });
        });

        describe("given missing required fields", () => {
            it("should return 400 for missing name", async () => {
                // Arrange
                const invalidDto = {
                    primaryEmployeeId: 10,
                    careCenter: true,
                    voucherClient: false,
                    breastPump: false,
                };

                // Act
                const response = await request(app.getHttpServer())
                    .post("/clients")
                    .send(invalidDto);

                // Assert
                expect(response.status).toBe(400);
            });
        });
    });

    // ============================================
    // GET /clients - List All
    // ============================================
    describe("GET /clients", () => {
        describe("given clients exist", () => {
            it("should return all clients", async () => {
                // Arrange
                const clients = [
                    createClientWithEmployeeInfo(createMockClient({ id: 1, name: "Client A" })),
                    createClientWithEmployeeInfo(createMockClient({ id: 2, name: "Client B" })),
                ];
                clientService.findAll.mockResolvedValue(clients);

                // Act
                const response = await request(app.getHttpServer()).get("/clients");

                // Assert
                expect(response.status).toBe(200);
                expect(response.body).toHaveLength(2);
                expect(clientService.findAll).toHaveBeenCalledWith(expect.any(String));
            });
        });

        describe("given pagination parameters", () => {
            it("should return paginated results", async () => {
                // Arrange
                const paginatedResult = {
                    data: [createClientWithEmployeeInfo(createMockClient({ id: 1 }))],
                    total: 10,
                    page: 1,
                    limit: 5,
                    totalPages: 2,
                };
                clientService.findAllPaginated.mockResolvedValue(paginatedResult);

                // Act
                const response = await request(app.getHttpServer())
                    .get("/clients")
                    .query({ page: "1", limit: "5" });

                // Assert
                expect(response.status).toBe(200);
                expect(clientService.findAllPaginated).toHaveBeenCalledWith(
                    expect.any(String),
                    1,
                    5,
                    undefined,
                );
            });

            it("should pass search query to paginated method", async () => {
                // Arrange
                const paginatedResult = {
                    data: [],
                    total: 0,
                    page: 1,
                    limit: 10,
                    totalPages: 0,
                };
                clientService.findAllPaginated.mockResolvedValue(paginatedResult);

                // Act
                const response = await request(app.getHttpServer())
                    .get("/clients")
                    .query({ page: "1", limit: "10", search: "Kim" });

                // Assert
                expect(response.status).toBe(200);
                expect(clientService.findAllPaginated).toHaveBeenCalledWith(
                    expect.any(String),
                    1,
                    10,
                    "Kim",
                );
            });

            it("should pass the selected status tab to the paginated method", async () => {
                clientService.findAllPaginated.mockResolvedValue({
                    data: [],
                    total: 0,
                    page: 1,
                    limit: 10,
                    totalPages: 0,
                });

                const response = await request(app.getHttpServer())
                    .get("/clients")
                    .query({ page: "1", limit: "10", tab: "completed" });

                expect(response.status).toBe(200);
                expect(clientService.findAllPaginated).toHaveBeenCalledWith(
                    expect.any(String),
                    1,
                    10,
                    undefined,
                    "completed",
                );
            });

            it("should accept the record_incomplete tab and pass it to the paginated method", async () => {
                clientService.findAllPaginated.mockResolvedValue({
                    data: [],
                    total: 0,
                    page: 1,
                    limit: 10,
                    totalPages: 0,
                });

                const response = await request(app.getHttpServer())
                    .get("/clients")
                    .query({ page: "1", limit: "10", tab: "record_incomplete" });

                expect(response.status).toBe(200);
                expect(clientService.findAllPaginated).toHaveBeenCalledWith(
                    expect.any(String),
                    1,
                    10,
                    undefined,
                    "record_incomplete",
                );
            });

            it("should reject an unknown status tab before calling service", async () => {
                const response = await request(app.getHttpServer())
                    .get("/clients")
                    .query({ page: "1", limit: "10", tab: "unknown" });

                expect(response.status).toBe(400);
                expect(clientService.findAllPaginated).not.toHaveBeenCalled();
            });

            it("should reject invalid pagination before calling service", async () => {
                const response = await request(app.getHttpServer())
                    .get("/clients")
                    .query({ page: "abc", limit: "20" });

                expect(response.status).toBe(400);
                expect(clientService.findAllPaginated).not.toHaveBeenCalled();
            });
        });

        it("should return the branch-scoped list summary for the current search", async () => {
            const summary = {
                total: 2,
                byTab: {
                    all: 2,
                    pre_booking: 0,
                    waiting: 0,
                    replacement_requested: 0,
                    active: 1,
                    completed: 1,
                    record_incomplete: 0,
                    terminated: 0,
                },
                dueDate: { thisMonth: 1, nextMonth: 0 },
                serviceEnd: { count: 1, from: "2026-09-28", to: "2026-10-01" },
            };
            clientService.getListSummary.mockResolvedValue(summary);

            const response = await request(app.getHttpServer())
                .get("/clients/list-summary")
                .query({ search: "Kim" });

            expect(response.status).toBe(200);
            expect(response.body).toEqual(summary);
            expect(clientService.getListSummary).toHaveBeenCalledWith("org-1", "Kim");
        });

        it("should return dashboard overview", async () => {
            // Arrange
            const overview = {
                stats: {
                    activeClients: 1,
                    contractsNotSent: 2,
                    contractsPendingSignature: 3,
                    upcomingThisMonth: 4,
                    upcomingNextMonth: 5,
                },
                clients: {
                    data: [createClientWithEmployeeInfo(createMockClient({ id: 1 }))],
                    total: 1,
                    page: 1,
                    limit: 50,
                    totalPages: 1,
                },
            };
            clientService.getDashboardOverview.mockResolvedValue(overview);

            // Act
            const response = await request(app.getHttpServer())
                .get("/clients/dashboard-overview")
                .query({ limit: "25" });

            // Assert
            expect(response.status).toBe(200);
            expect(response.body.stats.activeClients).toBe(1);
            expect(clientService.getDashboardOverview).toHaveBeenCalledWith(expect.any(String), 25);
        });

        it("should reject invalid dashboard overview limits before calling service", async () => {
            const response = await request(app.getHttpServer())
                .get("/clients/dashboard-overview")
                .query({ limit: "-1" });

            expect(response.status).toBe(400);
            expect(clientService.getDashboardOverview).not.toHaveBeenCalled();
        });

        it.each([
            ["", 1, 50],
            ["?page=2&limit=25", 2, 25],
        ])("should return dashboard due results for query %j", async (query, page, limit) => {
            const due = {
                asOf: "2026-12-02",
                windowBusinessDays: 3,
                stats: {
                    activeClients: 1,
                    contractsNotSent: 2,
                    contractsPendingSignature: 3,
                    upcomingThisMonth: 4,
                    upcomingNextMonth: 5,
                },
                counts: { starting: 0, ending: 0, total: 0 },
                data: [],
                total: 0,
                page,
                limit,
                totalPages: 0,
            };
            clientService.getDashboardDue.mockResolvedValue(due);

            const response = await request(app.getHttpServer()).get(`/clients/dashboard-due${query}`);

            expect(response.status).toBe(200);
            expect(response.body).toEqual(due);
            expect(clientService.getDashboardDue).toHaveBeenCalledWith("org-1", { page, limit });
        });

        it.each([
            ["limit", "0", "OUT_OF_RANGE"],
            ["limit", "101", "OUT_OF_RANGE"],
            ["page", "0", "OUT_OF_RANGE"],
            ["page", "abc", "INVALID_FORMAT"],
        ])("should reject dashboard due query %s=%s before calling service", async (field, value, code) => {
            const response = await request(app.getHttpServer())
                .get("/clients/dashboard-due")
                .query({ [field]: value });

            expect(response.status).toBe(400);
            expect(response.body).toMatchObject({
                code: "VALIDATION_FAILED",
                errors: [{ pointer: `/${field}`, code }],
            });
            expect(clientService.getDashboardDue).not.toHaveBeenCalled();
        });

        it("should return action-required alerts", async () => {
            // Arrange
            const alerts = [
                {
                    id: 1,
                    name: "Client A",
                    createdAt: new Date("2026-01-01T00:00:00.000Z"),
                    reason: "서명 필요" as const,
                    priority: 2 as const,
                },
            ];
            clientService.getActionRequiredAlerts.mockResolvedValue(alerts);

            // Act
            const response = await request(app.getHttpServer())
                .get("/clients/alerts")
                .query({ limit: "3" });

            // Assert
            expect(response.status).toBe(200);
            expect(response.body).toHaveLength(1);
            expect(response.body[0].reason).toBe("서명 필요");
            expect(clientService.getActionRequiredAlerts).toHaveBeenCalledWith(expect.any(String), 3);
        });

        describe("given no clients exist", () => {
            it("should return empty array", async () => {
                // Arrange
                clientService.findAll.mockResolvedValue([]);

                // Act
                const response = await request(app.getHttpServer()).get("/clients");

                // Assert
                expect(response.status).toBe(200);
                expect(response.body).toEqual([]);
            });
        });
    });

    // ============================================
    // GET /clients/check-phone - Check Phone
    // ============================================
    describe("GET /clients/check-phone", () => {
        it("should check phone duplication against clients only", async () => {
            clientService.checkPhoneExists.mockResolvedValue(false);

            const response = await request(app.getHttpServer())
                .get("/clients/check-phone")
                .query({ phone: "010-1234-5678" });

            expect(response.status).toBe(200);
            expect(response.body).toEqual({ exists: false });
            expect(clientService.checkPhoneExists).toHaveBeenCalledWith(expect.any(String), "010-1234-5678");
        });
    });

    // ============================================
    // GET /clients/:id - Find By ID
    // ============================================
    describe("GET /clients/:id", () => {
        describe("given client exists", () => {
            it("should return the client", async () => {
                // Arrange
                const client = createClientWithEmployeeInfo(createMockClient({ id: 7, name: "Specific Client" }));
                clientService.findById.mockResolvedValue(client);

                // Act
                const response = await request(app.getHttpServer()).get("/clients/7");

                // Assert
                expect(response.status).toBe(200);
                expect(clientService.findById).toHaveBeenCalledWith(expect.any(String), 7);
            });
        });

        describe("given client does not exist", () => {
            it("should return null from service", async () => {
                // Arrange
                clientService.findById.mockResolvedValue(null);

                // Act
                const response = await request(app.getHttpServer()).get("/clients/999");

                // Assert
                expect(response.status).toBe(200);
                expect(response.body).toEqual({});
                expect(clientService.findById).toHaveBeenCalledWith(expect.any(String), 999);
            });
        });

        describe("given id param is not numeric", () => {
            it("should return 400 without calling the service", async () => {
                // Act
                const response = await request(app.getHttpServer()).get("/clients/undefined");

                // Assert
                expect(response.status).toBe(400);
                expect(clientService.findById).not.toHaveBeenCalled();
            });
        });
    });

    // ============================================
    // PATCH /clients/:id/confirm-booking
    // ============================================
    describe("PATCH /clients/:id/confirm-booking", () => {
        it("confirms the booking for the tenant's client and returns 200", async () => {
            const confirmed = createMockClient({ id: 7 });
            clientService.confirmBooking.mockResolvedValue(confirmed);

            const response = await request(app.getHttpServer()).patch("/clients/7/confirm-booking");

            expect(response.status).toBe(200);
            expect(clientService.confirmBooking).toHaveBeenCalledTimes(1);
            expect(clientService.confirmBooking).toHaveBeenCalledWith("org-1", 7);
            expect(response.body).toMatchObject({ id: 7 });
        });

        it("rejects a non-numeric id with 400 without calling the service", async () => {
            const response = await request(app.getHttpServer()).patch("/clients/not-a-number/confirm-booking");

            expect(response.status).toBe(400);
            expect(clientService.confirmBooking).not.toHaveBeenCalled();
        });
    });

    // ============================================
    // PATCH /clients/:id - Update
    // ============================================
    describe("PATCH /clients/:id", () => {
        describe("given valid update data", () => {
            it("should update the client", async () => {
                // Arrange
                const updateDto = {
                    name: "Updated Name",
                    address: "Busan",
                };
                const updatedClient = createMockUpdatedClient({ id: 3, ...updateDto }, true);
                clientService.update.mockResolvedValue(updatedClient);

                // Act
                const response = await request(app.getHttpServer())
                    .patch("/clients/3")
                    .send(updateDto);

                // Assert
                expect(response.status).toBe(200);
                expect(response.body).toMatchObject({
                    serviceRecordFinalized: true,
                    serviceRecordCompleted: true,
                });
                expect(clientService.update).toHaveBeenCalledWith(
                    expect.any(String),
                    3,
                    expect.objectContaining({
                        name: "Updated Name",
                        address: "Busan",
                    }),
                );
            });
        });

        describe("given partial update", () => {
            it("should only update provided fields", async () => {
                // Arrange
                const partialDto = { phone: "010-0000-0000" };
                const updatedClient = createMockUpdatedClient({ id: 4, phone: "010-0000-0000" });
                clientService.update.mockResolvedValue(updatedClient);

                // Act
                const response = await request(app.getHttpServer())
                    .patch("/clients/4")
                    .send(partialDto);

                // Assert
                expect(response.status).toBe(200);
                expect(clientService.update).toHaveBeenCalledWith(
                    expect.any(String),
                    4,
                    expect.objectContaining({
                        phone: "010-0000-0000",
                    }),
                );
            });
        });

        it.each(["name", "voucherClient", "breastPump"])(
            "should reject explicit null for non-nullable %s before invoking the service",
            async (field) => {
                const response = await request(app.getHttpServer())
                    .patch("/clients/4")
                    .send({ [field]: null });

                expect(response.status).toBe(400);
                expect(clientService.update).not.toHaveBeenCalled();
            },
        );

        describe("given an empty update", () => {
            it("should preserve the relink-only wire contract", async () => {
                const existingClient = createMockUpdatedClient({ id: 5 });
                clientService.update.mockResolvedValue(existingClient);

                const response = await request(app.getHttpServer())
                    .patch("/clients/5")
                    .send({});

                expect(response.status).toBe(200);
                expect(clientService.update).toHaveBeenCalledWith(
                    expect.any(String),
                    5,
                    {
                        name: undefined,
                        primaryEmployeeId: undefined,
                        secondaryEmployeeId: undefined,
                        address: undefined,
                        phone: undefined,
                        type: undefined,
                        duration: undefined,
                        startDateChangeMode: undefined,
                        actorUserId: "user-1",
                        requireEndDateDecision: true,
                        fullPrice: undefined,
                        grant: undefined,
                        actualPrice: undefined,
                        startDate: undefined,
                        endDate: undefined,
                        careCenter: undefined,
                        voucherClient: undefined,
                        birthday: undefined,
                        dueDate: undefined,
                        birthDate: undefined,
                        serviceStatus: undefined,
                        breastPump: undefined,
                        eDocId: undefined,
                        areaId: undefined,
                    },
                );
            });
        });
    });

    // ============================================
    // DELETE /clients/:id - Delete
    // ============================================
    describe("DELETE /clients/:id", () => {
        describe("given valid client id", () => {
            it("should delete the client", async () => {
                // Arrange
                clientService.delete.mockResolvedValue(undefined);

                // Act
                const response = await request(app.getHttpServer()).delete("/clients/8");

                // Assert
                expect(response.status).toBe(200);
                expect(clientService.delete).toHaveBeenCalledWith(expect.any(String), 8);
            });
        });

        describe("given different client ids", () => {
            it.each([1, 10, 100, 999])("should delete client with id %i", async (id) => {
                // Arrange
                clientService.delete.mockResolvedValue(undefined);

                // Act
                const response = await request(app.getHttpServer()).delete(`/clients/${id}`);

                // Assert
                expect(response.status).toBe(200);
                expect(clientService.delete).toHaveBeenCalledWith(expect.any(String), id);
            });
        });
    });
});
