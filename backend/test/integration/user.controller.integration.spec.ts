import { Test, TestingModule } from "@nestjs/testing";
import { INestApplication, ValidationPipe } from "@nestjs/common";
import request from "supertest";
import { UserController } from "interface/controllers/user.controller";
import { UserService } from "application/services/user.service";
import { UserEntity } from "domain/entities/user.entity";
import { JwtGuard } from "infrastructure/auth/jwt.guard";
import { OwnerOrAdminGuard } from "infrastructure/auth/owner-or-admin.guard";
import { OwnerOnlyGuard } from "infrastructure/auth/owner-only.guard";

describe("UserController (Integration)", () => {
    // ============================================
    // Test Fixtures & Setup
    // ============================================

    let app: INestApplication;
    let userService: jest.Mocked<UserService>;

    const mockJwtGuard = {
        canActivate: jest.fn((context) => {
            const req = context.switchToHttp().getRequest();
            req.user = { userId: "owner-user-id", role: "owner" };
            return true;
        }),
    };

    const mockOwnerOrAdminGuard = {
        canActivate: jest.fn(() => true),
    };

    const mockOwnerOnlyGuard = {
        canActivate: jest.fn(() => true),
    };

    type UserOverrides = Partial<{
        id: string;
        kakaoId: string;
        email: string | null;
        name: string | null;
        profileImage: string | null;
        role: string | null;
        createdAt: Date;
    }>;

    const createMockUser = (overrides: UserOverrides = {}): UserEntity => {
        return UserEntity.reconstitute(
            overrides.id ?? "user-uuid-1",
            overrides.kakaoId ?? "kakao-123456",
            overrides.email ?? "test@example.com",
            overrides.name ?? "Test User",
            overrides.profileImage ?? "https://example.com/profile.jpg",
            overrides.role ?? "user",
            overrides.createdAt ?? new Date("2025-01-01"),
            null,
            false,
            null,
            overrides.kakaoId ? "kakao" : "email",
        );
    };

    beforeEach(async () => {
        const mockUserService = {
            create: jest.fn(),
            findDirectory: jest.fn(),
            findById: jest.fn(),
            findByKakaoId: jest.fn(),
            update: jest.fn(),
            updateAccountAssignment: jest.fn(),
            delete: jest.fn(),
            approve: jest.fn(),
            reject: jest.fn(),
            setSmsAutomationEnabled: jest.fn(),
        };

        const moduleFixture: TestingModule = await Test.createTestingModule({
            controllers: [UserController],
            providers: [
                {
                    provide: UserService,
                    useValue: mockUserService,
                },
            ],
        })
            .overrideGuard(JwtGuard)
            .useValue(mockJwtGuard)
            .overrideGuard(OwnerOrAdminGuard)
            .useValue(mockOwnerOrAdminGuard)
            .overrideGuard(OwnerOnlyGuard)
            .useValue(mockOwnerOnlyGuard)
            .compile();

        app = moduleFixture.createNestApplication();
        app.useGlobalPipes(new ValidationPipe({ transform: true }));
        await app.listen(0, "127.0.0.1");

        userService = moduleFixture.get(UserService);
    });

    afterEach(async () => {
        await app.close();
    });

    it("binds the test server to Supertest's IPv4 loopback destination", () => {
        // Supertest otherwise binds :: but connects to 127.0.0.1. On macOS a
        // separate IPv4 listener can share that port and receive the request.
        expect(app.getHttpServer().address()).toEqual({
            address: "127.0.0.1",
            family: "IPv4",
            port: expect.any(Number),
        });
    });

    // ============================================
    // GET /users - Directory
    // ============================================
    describe("GET /users", () => {
        it("should return the full directory for owner users", async () => {
            const users = [
                {
                    id: "directory-user-1",
                    email: "owner@example.com",
                    name: "Owner User",
                    phone: "010-1111-2222",
                    birthDate: "19900101",
                    profileImage: null,
                    role: "owner",
                    createdAt: new Date("2025-01-01"),
                    emailVerified: true,
                    authProvider: "both",
                    approvalStatus: "approved",
                    requestedRole: null,
                    smsAutomationEnabled: true,
                    branches: [{ id: "org-1", name: "본사", role: "owner" }],
                },
            ];
            userService.findDirectory.mockResolvedValue(users);

            const response = await request(app.getHttpServer()).get("/users");

            expect(response.status).toBe(200);
            expect(userService.findDirectory).toHaveBeenCalledWith({
                branchId: undefined,
                includeUnassigned: true,
                callerRole: "owner",
            });
            expect(response.body).toHaveLength(1);
            expect(response.body[0]).not.toHaveProperty("kakaoId");
            expect(response.body[0]).not.toHaveProperty("passwordHash");
        });

        it("should return every branch's accounts for owner users with a branch selected", async () => {
            mockJwtGuard.canActivate.mockImplementationOnce((context) => {
                const req = context.switchToHttp().getRequest();
                req.user = { userId: "owner-user-id", role: "owner", branchId: "org-owner-1" };
                return true;
            });
            userService.findDirectory.mockResolvedValue([]);

            const response = await request(app.getHttpServer()).get("/users");

            expect(response.status).toBe(200);
            expect(userService.findDirectory).toHaveBeenCalledWith({
                branchId: undefined,
                includeUnassigned: true,
                callerRole: "owner",
            });
        });

        it("should scope directory by branch for admin users", async () => {
            mockJwtGuard.canActivate.mockImplementationOnce((context) => {
                const req = context.switchToHttp().getRequest();
                req.user = { userId: "admin-user-id", role: "admin", branchId: "org-admin-1" };
                return true;
            });
            userService.findDirectory.mockResolvedValue([]);

            const response = await request(app.getHttpServer()).get("/users");

            expect(response.status).toBe(200);
            expect(userService.findDirectory).toHaveBeenCalledWith({
                branchId: "org-admin-1",
                includeUnassigned: false,
                callerRole: "admin",
            });
        });

        it("should reject admin directory requests without branch context", async () => {
            mockJwtGuard.canActivate.mockImplementationOnce((context) => {
                const req = context.switchToHttp().getRequest();
                req.user = { userId: "admin-user-id", role: "admin" };
                return true;
            });

            const response = await request(app.getHttpServer()).get("/users");

            expect(response.status).toBe(403);
            expect(userService.findDirectory).not.toHaveBeenCalled();
        });

        it("should forward the status query filter to the service", async () => {
            userService.findDirectory.mockResolvedValue([]);

            const response = await request(app.getHttpServer())
                .get("/users")
                .query({ status: "pending" });

            expect(response.status).toBe(200);
            expect(userService.findDirectory).toHaveBeenCalledWith({
                branchId: undefined,
                includeUnassigned: true,
                callerRole: "owner",
                status: "pending",
            });
        });
    });

    // ============================================
    // POST /users - Create
    // ============================================
    describe("POST /users", () => {
        describe("given valid user data with all fields", () => {
            it("should create a new user and return 201", async () => {
                // Arrange
                const createDto = {
                    kakaoId: "kakao-999888",
                    name: "New User",
                    email: "newuser@example.com",
                    profileImage: "https://example.com/new-profile.jpg",
                };
                const createdUser = createMockUser({
                    id: "new-user-uuid",
                    ...createDto,
                });
                userService.create.mockResolvedValue(createdUser);

                // Act
                const response = await request(app.getHttpServer())
                    .post("/users")
                    .send(createDto);

                // Assert
                expect(response.status).toBe(201);
                expect(userService.create).toHaveBeenCalledWith(
                    expect.objectContaining({
                        kakaoId: "kakao-999888",
                        name: "New User",
                        email: "newuser@example.com",
                    }),
                );
            });
        });

        describe("given minimal user data (only kakaoId)", () => {
            it("should create user with optional fields as undefined", async () => {
                // Arrange
                const createDto = {
                    kakaoId: "kakao-minimal",
                };
                const createdUser = createMockUser({
                    id: "minimal-user-uuid",
                    kakaoId: "kakao-minimal",
                    name: null,
                    email: null,
                    profileImage: null,
                });
                userService.create.mockResolvedValue(createdUser);

                // Act
                const response = await request(app.getHttpServer())
                    .post("/users")
                    .send(createDto);

                // Assert
                expect(response.status).toBe(201);
                expect(userService.create).toHaveBeenCalledWith(
                    expect.objectContaining({
                        kakaoId: "kakao-minimal",
                    }),
                );
            });
        });
    });

    describe("email input on the admin write routes", () => {
        const routes = [
            { name: "POST /users", method: "post", path: "/users", body: { kakaoId: "kakao-1" }, handler: "create" },
            { name: "PATCH /users", method: "patch", path: "/users?id=user-1", body: {}, handler: "update" },
            { name: "PATCH /users/:id", method: "patch", path: "/users/user-1", body: {}, handler: "update" },
        ] as const;

        it.each(routes)("$name passes the email on trimmed and lower-cased", async ({ method, path, body, handler }) => {
            userService[handler].mockResolvedValue(createMockUser());

            const response = await request(app.getHttpServer())[method](path)
                .send({ ...body, email: "  Mixed.Case@Example.COM " });

            expect(response.status).toBe(method === "post" ? 201 : 200);
            expect(userService[handler].mock.calls[0]?.at(-1)).toMatchObject({ email: "mixed.case@example.com" });
        });

        it.each(routes)("$name rejects a value that is not an email", async ({ method, path, body, handler }) => {
            const response = await request(app.getHttpServer())[method](path)
                .send({ ...body, email: "not-an-email" });

            expect(response.status).toBe(400);
            expect(userService[handler]).not.toHaveBeenCalled();
        });

        it.each(routes)("$name still accepts a null email", async ({ method, path, body, handler }) => {
            userService[handler].mockResolvedValue(createMockUser());

            const response = await request(app.getHttpServer())[method](path).send({ ...body, email: null });

            expect(response.status).toBe(method === "post" ? 201 : 200);
            expect(userService[handler]).toHaveBeenCalledTimes(1);
        });
    });

    // ============================================
    // GET /users/id - Find By ID
    // ============================================
    describe("GET /users/id", () => {
        describe("given user exists", () => {
            it("should return the user", async () => {
                // Arrange
                const user = createMockUser({
                    id: "specific-user-uuid",
                    name: "Specific User",
                });
                userService.findById.mockResolvedValue(user);

                // Act
                const response = await request(app.getHttpServer())
                    .get("/users/id")
                    .query({ id: "specific-user-uuid" });

                // Assert
                expect(response.status).toBe(200);
                expect(userService.findById).toHaveBeenCalledWith("specific-user-uuid");
            });
        });

        describe("given user does not exist", () => {
            it("should return null from service", async () => {
                // Arrange
                userService.findById.mockResolvedValue(null);

                // Act
                const response = await request(app.getHttpServer())
                    .get("/users/id")
                    .query({ id: "non-existent-uuid" });

                // Assert
                expect(response.status).toBe(200);
                expect(userService.findById).toHaveBeenCalledWith("non-existent-uuid");
            });
        });
    });

    // ============================================
    // GET /users/kakao - Find By Kakao ID
    // ============================================
    describe("GET /users/kakao", () => {
        describe("given user with kakaoId exists", () => {
            it("should return the user", async () => {
                // Arrange
                const user = createMockUser({
                    id: "kakao-linked-user",
                    kakaoId: "kakao-777666",
                });
                userService.findByKakaoId.mockResolvedValue(user);

                // Act
                const response = await request(app.getHttpServer())
                    .get("/users/kakao")
                    .query({ kakaoId: "kakao-777666" });

                // Assert
                expect(response.status).toBe(200);
                expect(userService.findByKakaoId).toHaveBeenCalledWith("kakao-777666");
            });
        });

        describe("given no user with kakaoId exists", () => {
            it("should return null from service", async () => {
                // Arrange
                userService.findByKakaoId.mockResolvedValue(null);

                // Act
                const response = await request(app.getHttpServer())
                    .get("/users/kakao")
                    .query({ kakaoId: "kakao-nonexistent" });

                // Assert
                expect(response.status).toBe(200);
                expect(userService.findByKakaoId).toHaveBeenCalledWith("kakao-nonexistent");
            });
        });

        describe("given different kakaoId formats", () => {
            it.each([
                "12345678",
                "kakao_user_123",
                "long-kakao-id-with-many-characters",
            ])("should find user with kakaoId %s", async (kakaoId) => {
                // Arrange
                const user = createMockUser({ kakaoId });
                userService.findByKakaoId.mockResolvedValue(user);

                // Act
                const response = await request(app.getHttpServer())
                    .get("/users/kakao")
                    .query({ kakaoId });

                // Assert
                expect(response.status).toBe(200);
                expect(userService.findByKakaoId).toHaveBeenCalledWith(kakaoId);
            });
        });
    });

    // ============================================
    // PATCH /users - Update
    // ============================================
    describe("PATCH /users", () => {
        describe("given valid update data", () => {
            it("should update the user", async () => {
                // Arrange
                const updateDto = {
                    name: "Updated Name",
                    email: "updated@example.com",
                };
                const updatedUser = createMockUser({
                    id: "user-to-update",
                    ...updateDto,
                });
                userService.update.mockResolvedValue(updatedUser);

                // Act
                const response = await request(app.getHttpServer())
                    .patch("/users")
                    .query({ id: "user-to-update" })
                    .send(updateDto);

                // Assert
                expect(response.status).toBe(200);
                expect(userService.update).toHaveBeenCalledWith(
                    "user-to-update",
                    expect.objectContaining({
                        name: "Updated Name",
                        email: "updated@example.com",
                    }),
                );
            });
        });

        describe("given profile image update", () => {
            it("should update profileImage", async () => {
                // Arrange
                const updateDto = {
                    profileImage: "https://new-image.com/profile.png",
                };
                const updatedUser = createMockUser({
                    id: "user-with-new-image",
                    profileImage: updateDto.profileImage,
                });
                userService.update.mockResolvedValue(updatedUser);

                // Act
                const response = await request(app.getHttpServer())
                    .patch("/users")
                    .query({ id: "user-with-new-image" })
                    .send(updateDto);

                // Assert
                expect(response.status).toBe(200);
                expect(userService.update).toHaveBeenCalledWith(
                    "user-with-new-image",
                    expect.objectContaining({
                        profileImage: "https://new-image.com/profile.png",
                    }),
                );
            });
        });

        describe("given role update", () => {
            it("should reject role 'admin' at the validation layer (지점장 is appointment-only)", async () => {
                // Arrange
                const updateDto = { role: "admin" };

                // Act
                const response = await request(app.getHttpServer())
                    .patch("/users")
                    .query({ id: "promoted-user" })
                    .send(updateDto);

                // Assert
                expect(response.status).toBe(400);
                expect(userService.update).not.toHaveBeenCalled();
            });

            it("should update user role to manager", async () => {
                // Arrange
                const updateDto = { role: "manager" };
                const updatedUser = createMockUser({
                    id: "manager-user",
                    role: "manager",
                });
                userService.update.mockResolvedValue(updatedUser);

                // Act
                const response = await request(app.getHttpServer())
                    .patch("/users")
                    .query({ id: "manager-user" })
                    .send(updateDto);

                // Assert
                expect(response.status).toBe(200);
                expect(userService.update).toHaveBeenCalledWith(
                    "manager-user",
                    expect.objectContaining({
                        role: "manager",
                    }),
                );
            });

            it("should allow setting role to null", async () => {
                // Arrange
                const updateDto = { role: null };
                const updatedUser = createMockUser({
                    id: "demoted-user",
                    role: null,
                });
                userService.update.mockResolvedValue(updatedUser);

                // Act
                const response = await request(app.getHttpServer())
                    .patch("/users")
                    .query({ id: "demoted-user" })
                    .send(updateDto);

                // Assert
                expect(response.status).toBe(200);
                expect(userService.update).toHaveBeenCalledWith(
                    "demoted-user",
                    expect.objectContaining({
                        role: null,
                    }),
                );
            });

            it("should reject role 'owner' at the validation layer", async () => {
                // Arrange
                const updateDto = { role: "owner" };

                // Act
                const response = await request(app.getHttpServer())
                    .patch("/users")
                    .query({ id: "escalating-user" })
                    .send(updateDto);

                // Assert
                expect(response.status).toBe(400);
                expect(userService.update).not.toHaveBeenCalled();
            });

            it("should thread the caller's role from the JWT into the update params", async () => {
                // Arrange (default mock caller is owner)
                const updateDto = { role: "manager" };
                const updatedUser = createMockUser({ id: "promoted-by-owner", role: "manager" });
                userService.update.mockResolvedValue(updatedUser);

                // Act
                const response = await request(app.getHttpServer())
                    .patch("/users")
                    .query({ id: "promoted-by-owner" })
                    .send(updateDto);

                // Assert
                expect(response.status).toBe(200);
                expect(userService.update).toHaveBeenCalledWith(
                    "promoted-by-owner",
                    expect.objectContaining({
                        role: "manager",
                        callerRole: "owner",
                    }),
                );
            });

            it("should keep the legacy query update wrapper owner-only", async () => {
                const updateDto = { role: "manager" };
                userService.update.mockResolvedValue(createMockUser({ id: "target-user", role: "manager" }));

                // Act
                const response = await request(app.getHttpServer())
                    .patch("/users")
                    .query({ id: "target-user" })
                    .send(updateDto);

                // Assert
                expect(response.status).toBe(200);
                expect(userService.update).toHaveBeenCalledWith(
                    "target-user",
                    expect.objectContaining({
                        role: "manager",
                        callerRole: "owner",
                    }),
                );
            });
        });

        describe("given partial update", () => {
            it("should only update provided fields", async () => {
                // Arrange
                const partialDto = { name: "Only Name Updated" };
                const updatedUser = createMockUser({
                    id: "partial-update-user",
                    name: "Only Name Updated",
                });
                userService.update.mockResolvedValue(updatedUser);

                // Act
                const response = await request(app.getHttpServer())
                    .patch("/users")
                    .query({ id: "partial-update-user" })
                    .send(partialDto);

                // Assert
                expect(response.status).toBe(200);
                expect(userService.update).toHaveBeenCalledWith(
                    "partial-update-user",
                    expect.objectContaining({
                        name: "Only Name Updated",
                    }),
                );
            });
        });
    });

    // ============================================
    // PATCH /users/:id - Backward-compatible global update
    // ============================================
    describe("PATCH /users/:id", () => {
        it("keeps supporting the existing role-only update contract", async () => {
            userService.update.mockResolvedValue(createMockUser({
                id: "account-user",
                role: "manager",
            }));

            const response = await request(app.getHttpServer())
                .patch("/users/account-user")
                .send({ role: "manager" });

            expect(response.status).toBe(200);
            expect(userService.update).toHaveBeenCalledWith("account-user", {
                name: undefined,
                email: undefined,
                profileImage: undefined,
                role: "manager",
                callerRole: "owner",
            });
            expect(userService.updateAccountAssignment).not.toHaveBeenCalled();
        });

        it("keeps supporting existing profile updates", async () => {
            const profileImage = "https://example.com/updated-profile.png";
            userService.update.mockResolvedValue(createMockUser({
                id: "account-user",
                profileImage,
            }));

            const response = await request(app.getHttpServer())
                .patch("/users/account-user")
                .send({ profileImage });

            expect(response.status).toBe(200);
            expect(userService.update).toHaveBeenCalledWith("account-user", {
                name: undefined,
                email: undefined,
                profileImage,
                role: undefined,
                callerRole: "owner",
            });
            expect(userService.updateAccountAssignment).not.toHaveBeenCalled();
        });
    });

    // ============================================
    // PATCH /users/:id/account-assignment
    // ============================================
    describe("PATCH /users/:id/account-assignment", () => {
        const accountUserId = "33333333-3333-4333-8333-333333333333";
        const existingAdminId = "44444444-4444-4444-8444-444444444444";
        const branchIds = [
            "11111111-1111-4111-8111-111111111111",
            "22222222-2222-4222-8222-222222222222",
        ];

        it("passes the exact branch set and role to the owner-only account update service", async () => {
            userService.updateAccountAssignment.mockResolvedValue({
                id: "account-user",
                name: "Account User",
                email: "account@example.com",
                role: "manager",
                approvalStatus: "approved",
                approvedAt: new Date("2026-07-13"),
                approvedBy: "owner-user-id",
                requestedRole: "manager",
                tokenVersion: 2,
            });

            const response = await request(app.getHttpServer())
                .patch(`/users/${accountUserId}/account-assignment`)
                .send({
                    role: "manager",
                    branchIds,
                    expectedRole: "admin",
                    expectedBranchIds: branchIds,
                });

            expect(response.status).toBe(200);
            expect(userService.updateAccountAssignment).toHaveBeenCalledWith(
                accountUserId,
                {
                    role: "manager",
                    branchIds,
                    expectedRole: "admin",
                    expectedBranchIds: branchIds,
                    callerRole: "owner",
                },
            );
            expect(userService.update).not.toHaveBeenCalled();
        });

        it("accepts admin at the DTO boundary so the service can enforce preserve-only semantics", async () => {
            userService.updateAccountAssignment.mockResolvedValue({
                id: "existing-admin",
                name: "Existing Admin",
                email: "admin@example.com",
                role: "admin",
                approvalStatus: "approved",
                approvedAt: new Date("2026-07-13"),
                approvedBy: "owner-user-id",
                requestedRole: "admin",
                tokenVersion: 2,
            });

            const response = await request(app.getHttpServer())
                .patch(`/users/${existingAdminId}/account-assignment`)
                .send({
                    role: "admin",
                    branchIds,
                    expectedRole: "admin",
                    expectedBranchIds: branchIds,
                });

            expect(response.status).toBe(200);
            expect(userService.updateAccountAssignment).toHaveBeenCalledWith(
                existingAdminId,
                {
                    role: "admin",
                    branchIds,
                    expectedRole: "admin",
                    expectedBranchIds: branchIds,
                    callerRole: "owner",
                },
            );
        });

        it("allows an empty expected branch snapshot", async () => {
            userService.updateAccountAssignment.mockResolvedValue({
                id: "account-user",
                name: "Account User",
                email: "account@example.com",
                role: "manager",
                approvalStatus: "approved",
                approvedAt: new Date("2026-07-13"),
                approvedBy: "owner-user-id",
                requestedRole: "manager",
                tokenVersion: 2,
            });

            const response = await request(app.getHttpServer())
                .patch(`/users/${accountUserId}/account-assignment`)
                .send({
                    role: "manager",
                    branchIds: [branchIds[0]],
                    expectedRole: "user",
                    expectedBranchIds: [],
                });

            expect(response.status).toBe(200);
            expect(userService.updateAccountAssignment).toHaveBeenCalledWith(
                accountUserId,
                {
                    role: "manager",
                    branchIds: [branchIds[0]],
                    expectedRole: "user",
                    expectedBranchIds: [],
                    callerRole: "owner",
                },
            );
        });

        it.each([
            ["empty branch set", {
                role: "manager",
                branchIds: [],
                expectedRole: "manager",
                expectedBranchIds: branchIds,
            }],
            ["duplicate branch", {
                role: "manager",
                branchIds: [branchIds[0], branchIds[0]],
                expectedRole: "manager",
                expectedBranchIds: branchIds,
            }],
            ["non-UUID branch", {
                role: "manager",
                branchIds: ["not-a-uuid"],
                expectedRole: "manager",
                expectedBranchIds: branchIds,
            }],
            ["forbidden role", {
                role: "owner",
                branchIds: [branchIds[0]],
                expectedRole: "manager",
                expectedBranchIds: branchIds,
            }],
            ["missing expected role", {
                role: "manager",
                branchIds: [branchIds[0]],
                expectedBranchIds: branchIds,
            }],
            ["missing expected branch snapshot", {
                role: "manager",
                branchIds: [branchIds[0]],
                expectedRole: "manager",
            }],
            ["duplicate expected branch", {
                role: "manager",
                branchIds: [branchIds[0]],
                expectedRole: "manager",
                expectedBranchIds: [branchIds[0], branchIds[0]],
            }],
            ["non-UUID expected branch", {
                role: "manager",
                branchIds: [branchIds[0]],
                expectedRole: "manager",
                expectedBranchIds: ["not-a-uuid"],
            }],
            ["forbidden expected role", {
                role: "manager",
                branchIds: [branchIds[0]],
                expectedRole: "owner",
                expectedBranchIds: branchIds,
            }],
        ])("rejects %s at the validation boundary", async (_label, body) => {
            const response = await request(app.getHttpServer())
                .patch(`/users/${accountUserId}/account-assignment`)
                .send(body);

            expect(response.status).toBe(400);
            expect(userService.updateAccountAssignment).not.toHaveBeenCalled();
        });

        it("rejects a non-UUID account id before invoking the assignment service", async () => {
            const response = await request(app.getHttpServer())
                .patch("/users/not-a-uuid/account-assignment")
                .send({
                    role: "manager",
                    branchIds: [branchIds[0]],
                    expectedRole: "manager",
                    expectedBranchIds: [branchIds[0]],
                });

            expect(response.status).toBe(400);
            expect(userService.updateAccountAssignment).not.toHaveBeenCalled();
        });

        it("keeps the account assignment route owner-only", async () => {
            mockOwnerOnlyGuard.canActivate.mockImplementationOnce(() => false);

            const response = await request(app.getHttpServer())
                .patch(`/users/${accountUserId}/account-assignment`)
                .send({
                    role: "user",
                    branchIds: [branchIds[0]],
                    expectedRole: "manager",
                    expectedBranchIds: branchIds,
                });

            expect(response.status).toBe(403);
            expect(userService.updateAccountAssignment).not.toHaveBeenCalled();
        });
    });

    // ============================================
    // DELETE /users - Delete
    // ============================================
    describe("DELETE /users", () => {
        describe("given valid user id", () => {
            it("should delete the user", async () => {
                // Arrange
                userService.delete.mockResolvedValue(undefined);

                // Act
                const response = await request(app.getHttpServer())
                    .delete("/users")
                    .query({ id: "user-to-delete" });

                // Assert
                expect(response.status).toBe(200);
                expect(userService.delete).toHaveBeenCalledWith("user-to-delete");
            });
        });

        describe("given different user ids", () => {
            it.each([
                "uuid-1234-5678",
                "short-id",
                "very-long-uuid-string-for-testing-purposes",
            ])("should delete user with id %s", async (id) => {
                // Arrange
                userService.delete.mockResolvedValue(undefined);

                // Act
                const response = await request(app.getHttpServer())
                    .delete("/users")
                    .query({ id });

                // Assert
                expect(response.status).toBe(200);
                expect(userService.delete).toHaveBeenCalledWith(id);
            });
        });
    });

    // ============================================
    // PATCH /users/:id/sms-automation
    // ============================================
    describe("PATCH /users/:id/sms-automation", () => {
        const userId = "11111111-1111-4111-8111-111111111111";

        it("uses the same guards as approve", () => {
            const patchGuards = Reflect.getMetadata("__guards__", UserController.prototype.updateSmsAutomation) ?? [];
            const approveGuards = Reflect.getMetadata("__guards__", UserController.prototype.approve) ?? [];

            expect(patchGuards).toEqual(approveGuards);
            expect(patchGuards).toContain(OwnerOnlyGuard);
        });

        it.each([false, true])("sets the flag to %s and returns the updated user", async (enabled) => {
            userService.setSmsAutomationEnabled.mockResolvedValue(
                Object.assign(createMockUser({ id: userId }), { smsAutomationEnabled: enabled }),
            );

            const response = await request(app.getHttpServer())
                .patch(`/users/${userId}/sms-automation`)
                .send({ enabled });

            expect(response.status).toBe(200);
            expect(userService.setSmsAutomationEnabled).toHaveBeenCalledWith(userId, enabled, "owner-user-id");
            expect(response.body).toMatchObject({ id: userId, smsAutomationEnabled: enabled });
            expect(response.body).not.toHaveProperty("passwordHash");
        });

        it.each([{}, { enabled: "true" }, { enabled: 0 }, { enabled: null }])("rejects body %j", async (body) => {
            const response = await request(app.getHttpServer())
                .patch(`/users/${userId}/sms-automation`)
                .send(body);

            expect(response.status).toBe(400);
            expect(userService.setSmsAutomationEnabled).not.toHaveBeenCalled();
        });

        it("rejects a non-UUID id", async () => {
            await request(app.getHttpServer())
                .patch("/users/not-a-uuid/sms-automation")
                .send({ enabled: false })
                .expect(400);

            expect(userService.setSmsAutomationEnabled).not.toHaveBeenCalled();
        });

        it("is refused for a caller the approve guard refuses", async () => {
            mockOwnerOnlyGuard.canActivate.mockReturnValueOnce(false);

            const response = await request(app.getHttpServer())
                .patch(`/users/${userId}/sms-automation`)
                .send({ enabled: false });

            expect(response.status).toBe(403);
            expect(userService.setSmsAutomationEnabled).not.toHaveBeenCalled();
        });
    });

    // ============================================
    // POST /users/:id/approve
    // ============================================
    describe("POST /users/:id/approve", () => {
        describe("given a valid approval by the owner", () => {
            it("should approve the user with the owner-selected branch and role", async () => {
                // Arrange
                const summary = {
                    id: "pending-user-1",
                    name: "Pending User",
                    email: "pending@example.com",
                    role: "admin",
                    approvalStatus: "approved",
                    approvedAt: new Date("2026-07-13"),
                    approvedBy: "owner-user-id",
                    requestedRole: "admin",
                    tokenVersion: 1,
                };
                userService.approve.mockResolvedValue(summary);

                // Act
                const response = await request(app.getHttpServer())
                    .post("/users/pending-user-1/approve")
                    .send({
                        role: "admin",
                        branchId: "22222222-2222-4222-8222-222222222222",
                        adminBranchId: "33333333-3333-4333-8333-333333333333",
                    });

                // Assert
                expect(response.status).toBe(201);
                expect(userService.approve).toHaveBeenCalledWith("pending-user-1", {
                    role: "admin",
                    branchId: "22222222-2222-4222-8222-222222222222",
                    adminBranchId: "33333333-3333-4333-8333-333333333333",
                    approvedBy: "owner-user-id",
                });
            });

            describe("Release-1 ownerBranchId alias (deprecated)", () => {
                const BRANCH_ID = "22222222-2222-4222-8222-222222222222";
                const ADMIN_BRANCH_ID = "33333333-3333-4333-8333-333333333333";
                const OTHER_BRANCH_ID = "44444444-4444-4444-8444-444444444444";
                const summary = {
                    id: "pending-user-1",
                    name: "Pending User",
                    email: "pending@example.com",
                    role: "admin",
                    approvalStatus: "approved",
                    approvedAt: new Date("2026-07-13"),
                    approvedBy: "owner-user-id",
                    requestedRole: "admin",
                    tokenVersion: 1,
                };

                it("accepts the old ownerBranchId name and hands the service only adminBranchId", async () => {
                    userService.approve.mockResolvedValue(summary);

                    const response = await request(app.getHttpServer())
                        .post("/users/pending-user-1/approve")
                        .send({ role: "admin", branchId: BRANCH_ID, ownerBranchId: ADMIN_BRANCH_ID });

                    expect(response.status).toBe(201);
                    expect(userService.approve).toHaveBeenCalledWith("pending-user-1", {
                        role: "admin",
                        branchId: BRANCH_ID,
                        adminBranchId: ADMIN_BRANCH_ID,
                        approvedBy: "owner-user-id",
                    });
                });

                it("accepts both names when they carry the same branch", async () => {
                    userService.approve.mockResolvedValue(summary);

                    const response = await request(app.getHttpServer())
                        .post("/users/pending-user-1/approve")
                        .send({
                            role: "admin",
                            branchId: BRANCH_ID,
                            adminBranchId: ADMIN_BRANCH_ID,
                            ownerBranchId: ADMIN_BRANCH_ID,
                        });

                    expect(response.status).toBe(201);
                    expect(userService.approve).toHaveBeenCalledWith("pending-user-1", {
                        role: "admin",
                        branchId: BRANCH_ID,
                        adminBranchId: ADMIN_BRANCH_ID,
                        approvedBy: "owner-user-id",
                    });
                });

                it("answers 400 pointing at /adminBranchId when both names carry different branches", async () => {
                    const response = await request(app.getHttpServer())
                        .post("/users/pending-user-1/approve")
                        .send({
                            role: "admin",
                            branchId: BRANCH_ID,
                            adminBranchId: ADMIN_BRANCH_ID,
                            ownerBranchId: OTHER_BRANCH_ID,
                        });

                    expect(response.status).toBe(400);
                    expect(response.body.errors).toEqual([
                        expect.objectContaining({ pointer: "/adminBranchId" }),
                    ]);
                    expect(userService.approve).not.toHaveBeenCalled();
                });

                it("still validates a malformed ownerBranchId sent next to a valid adminBranchId", async () => {
                    const response = await request(app.getHttpServer())
                        .post("/users/pending-user-1/approve")
                        .send({
                            role: "admin",
                            branchId: BRANCH_ID,
                            adminBranchId: ADMIN_BRANCH_ID,
                            ownerBranchId: "not-a-uuid",
                        });

                    expect(response.status).toBe(400);
                    expect(userService.approve).not.toHaveBeenCalled();
                });
            });

            it("should pass branchId through when provided", async () => {
                // Arrange
                userService.approve.mockResolvedValue({
                    id: "pending-user-1",
                    name: "Pending User",
                    email: "pending@example.com",
                    role: "manager",
                    approvalStatus: "approved",
                    approvedAt: new Date("2026-07-13"),
                    approvedBy: "owner-user-id",
                    requestedRole: "manager",
                    tokenVersion: 1,
                });
                const branchId = "22222222-2222-4222-8222-222222222222";

                // Act
                await request(app.getHttpServer())
                    .post("/users/pending-user-1/approve")
                    .send({ role: "manager", branchId });

                // Assert
                expect(userService.approve).toHaveBeenCalledWith("pending-user-1", {
                    role: "manager",
                    branchId,
                    approvedBy: "owner-user-id",
                });
            });
        });

        describe("smsAutomationEnabled", () => {
            const branchId = "22222222-2222-4222-8222-222222222222";

            it.each([false, true])("forwards an explicit %s to the service", async (enabled) => {
                userService.approve.mockResolvedValue({
                    id: "pending-user-1",
                    name: "Pending User",
                    email: "pending@example.com",
                    role: "user",
                    approvalStatus: "approved",
                    approvedAt: new Date("2026-07-13"),
                    approvedBy: "owner-user-id",
                    requestedRole: "user",
                    tokenVersion: 1,
                });

                await request(app.getHttpServer())
                    .post("/users/pending-user-1/approve")
                    .send({ role: "user", branchId, smsAutomationEnabled: enabled })
                    .expect(201);

                expect(userService.approve).toHaveBeenCalledWith("pending-user-1", {
                    role: "user",
                    branchId,
                    approvedBy: "owner-user-id",
                    smsAutomationEnabled: enabled,
                });
            });

            it.each(["true", "false", 1, null])("rejects non-boolean %p", async (value) => {
                await request(app.getHttpServer())
                    .post("/users/pending-user-1/approve")
                    .send({ role: "user", branchId, smsAutomationEnabled: value })
                    .expect(400);

                expect(userService.approve).not.toHaveBeenCalled();
            });
        });

        describe("given an invalid role", () => {
            it("should reject role 'owner' at the validation layer", async () => {
                // Act
                const response = await request(app.getHttpServer())
                    .post("/users/pending-user-1/approve")
                    .send({ role: "owner" });

                // Assert
                expect(response.status).toBe(400);
                expect(userService.approve).not.toHaveBeenCalled();
            });

            it("should require a role to be provided", async () => {
                // Act
                const response = await request(app.getHttpServer())
                    .post("/users/pending-user-1/approve")
                    .send({});

                // Assert
                expect(response.status).toBe(400);
                expect(userService.approve).not.toHaveBeenCalled();
            });

            it("should require a branch to be provided", async () => {
                const response = await request(app.getHttpServer())
                    .post("/users/pending-user-1/approve")
                    .send({ role: "user" });

                expect(response.status).toBe(400);
                expect(userService.approve).not.toHaveBeenCalled();
            });

            it("should reject a non-UUID branchId", async () => {
                // Act
                const response = await request(app.getHttpServer())
                    .post("/users/pending-user-1/approve")
                    .send({ role: "admin", branchId: "not-a-uuid" });

                // Assert
                expect(response.status).toBe(400);
                expect(userService.approve).not.toHaveBeenCalled();
            });

            it("should require adminBranchId when approving role 'admin' (지점장 임명 지점 필수)", async () => {
                // Act
                const response = await request(app.getHttpServer())
                    .post("/users/pending-user-1/approve")
                    .send({ role: "admin", branchId: "22222222-2222-4222-8222-222222222222" });

                // Assert
                expect(response.status).toBe(400);
                expect(userService.approve).not.toHaveBeenCalled();
            });
        });

        describe("given a non-owner caller", () => {
            it("should deny access", async () => {
                // Arrange
                mockOwnerOnlyGuard.canActivate.mockImplementationOnce(() => false);

                // Act
                const response = await request(app.getHttpServer())
                    .post("/users/pending-user-1/approve")
                    .send({ role: "admin" });

                // Assert
                expect(response.status).toBe(403);
                expect(userService.approve).not.toHaveBeenCalled();
            });
        });
    });

    // ============================================
    // POST /users/:id/reject
    // ============================================
    describe("POST /users/:id/reject", () => {
        it("should reject the pending user", async () => {
            // Arrange
            const summary = {
                id: "pending-user-1",
                name: "Pending User",
                email: "pending@example.com",
                role: null,
                approvalStatus: "rejected",
                approvedAt: null,
                approvedBy: null,
                requestedRole: "admin",
                tokenVersion: 1,
            };
            userService.reject.mockResolvedValue(summary);

            // Act
            const response = await request(app.getHttpServer()).post("/users/pending-user-1/reject");

            // Assert
            expect(response.status).toBe(201);
            expect(userService.reject).toHaveBeenCalledWith("pending-user-1");
        });

        describe("given a non-owner caller", () => {
            it("should deny access", async () => {
                // Arrange
                mockOwnerOnlyGuard.canActivate.mockImplementationOnce(() => false);

                // Act
                const response = await request(app.getHttpServer()).post("/users/pending-user-1/reject");

                // Assert
                expect(response.status).toBe(403);
                expect(userService.reject).not.toHaveBeenCalled();
            });
        });
    });
});
