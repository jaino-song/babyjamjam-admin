import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { clientAgentTargetVersion } from "application/usecases/client/client-agent-target";
import { UpdateClientUsecase, type UpdateClientParams } from "application/usecases/client/update-client.usecase";
import { MockClientRepository, ClientFactory } from "../../utils";
import { createHolidayCalendarStub } from "../../utils/holiday-calendar.stub";
import { cutClientEntity } from "../../utils/session-cut-fixture";
import { createKrBusinessDayCalendar, KOREAN_HOLIDAY_CALENDAR } from "domain/utils/business-days";

/** A 2026 branch calendar: the built-in public holidays plus the given branch-added days off. */
const branchCalendar2026 = (extra: string[]) => createKrBusinessDayCalendar(
    [...(KOREAN_HOLIDAY_CALENDAR[2026] ?? []), ...extra],
    { supportedYears: [2026], version: "branch-test" },
);

describe("UpdateClientUsecase", () => {
    let usecase: UpdateClientUsecase;
    let mockRepository: MockClientRepository;
    const branchId = "org-1";

    beforeEach(() => {
        mockRepository = new MockClientRepository();
        usecase = new UpdateClientUsecase(mockRepository, createHolidayCalendarStub());
    });

    afterEach(() => {
        mockRepository.reset();
    });

    describe.each(["execute", "executeApprovedTarget"] as const)("%s on a cut client", (method) => {
        function arrange(grant: string | null = "0") {
            const client = cutClientEntity(grant);
            mockRepository.setData([client]);
            const persist = jest.spyOn(mockRepository, "update");
            const transaction = {} as never;
            const save = (updates: UpdateClientParams) => method === "execute"
                ? usecase.execute(branchId, client.id, updates, transaction)
                : usecase.executeApprovedTarget(branchId, client.id, updates, clientAgentTargetVersion(client), transaction);
            return { client, persist, save };
        }

        it.each([{ fullPrice: "950000" }, { duration: 17 }])("refuses %j before mutating the loaded entity", async (patch) => {
            const { client, persist, save } = arrange();
            const before = { ...client };
            const result = save({ ...patch, name: "Attempted name change" });
            await expect(result).rejects.toBeInstanceOf(ConflictException);
            await expect(result).rejects.toMatchObject({
                status: 409, response: { code: "CLIENT_SESSION_CUT_FIELDS_LOCKED" },
            });
            expect(mockRepository.getAllData()[0]).toBe(client);
            expect(client).toEqual(before);
            expect(client).toMatchObject({ duration: 18, fullPrice: "900000" });
            expect(persist).not.toHaveBeenCalled();
        });

        it.each(["0", null])("accepts the same normalized values for a stored grant of %s", async (grant) => {
            const { save } = arrange(grant);
            await expect(save({
                name: "Updated name", duration: 18, type: null, voucherClient: false,
                fullPrice: "900000", grant: "0", actualPrice: "900000",
            })).resolves.toMatchObject({ name: "Updated name", duration: 18, fullPrice: "900000", grant: "0" });
        });

        it("persists the normalized non-voucher values when called with a raw patch", async () => {
            const { save } = arrange();
            await expect(save({ type: "A통합1형", grant: "100000", actualPrice: "950000", fullPrice: "900,000" }))
                .resolves.toMatchObject({ type: null, fullPrice: "900000", grant: "0", actualPrice: "900000" });
        });
    });

    describe("execute", () => {
        it("should update client name", async () => {
            // Arrange
            const existingClient = ClientFactory.create({ id: 1, name: "기존 이름" });
            mockRepository.setData([existingClient]);

            // Act
            const result = await usecase.execute(branchId, 1, { name: "변경된 이름" });

            // Assert
            expect(result.name).toBe("변경된 이름");
        });

        it("should update multiple fields", async () => {
            // Arrange
            const existingClient = ClientFactory.create({
                id: 1,
                name: "고객",
                address: "기존 주소",
                phone: "010-0000-0000",
            });
            mockRepository.setData([existingClient]);

            // Act
            const result = await usecase.execute(branchId, 1, {
                address: "새 주소",
                phone: "010-1111-1111",
                serviceStatus: "completed",
            });

            // Assert
            expect(result.address).toBe("새 주소");
            expect(result.phone).toBe("010-1111-1111");
            expect(result.serviceStatus).toBe("completed");
            expect(result.name).toBe("고객"); // 변경 안 됨
        });

        it("should update dueDate", async () => {
            // Arrange
            const existingClient = ClientFactory.create({ id: 1, name: "고객", dueDate: null });
            mockRepository.setData([existingClient]);

            // Act
            const result = await usecase.execute(branchId, 1, {
                dueDate: new Date("2024-03-01"),
            });

            // Assert
            expect(result.dueDate).toEqual(new Date("2024-03-01"));
        });

        it("should set birthDate", async () => {
            // Arrange
            const existingClient = ClientFactory.create({ id: 1, name: "고객", birthDate: null });
            mockRepository.setData([existingClient]);

            // Act
            const result = await usecase.execute(branchId, 1, {
                birthDate: new Date("1995-03-15"),
            });

            // Assert
            expect(result.birthDate).toEqual(new Date("1995-03-15"));
        });

        it("should clear birthDate when explicitly set to null (tri-state, mirrors areaId)", async () => {
            // Arrange
            const existingClient = ClientFactory.create({
                id: 1,
                name: "고객",
                birthDate: new Date("1995-03-15"),
            });
            mockRepository.setData([existingClient]);

            // Act
            const result = await usecase.execute(branchId, 1, { birthDate: null });

            // Assert
            expect(result.birthDate).toBeNull();
        });

        it("should leave birthDate untouched when omitted from the update", async () => {
            // Arrange
            const existingClient = ClientFactory.create({
                id: 1,
                name: "고객",
                birthDate: new Date("1995-03-15"),
            });
            mockRepository.setData([existingClient]);

            // Act
            const result = await usecase.execute(branchId, 1, { name: "새 이름" });

            // Assert
            expect(result.birthDate).toEqual(new Date("1995-03-15"));
        });

        it.each([
            "address",
            "phone",
            "type",
            "fullPrice",
            "grant",
            "actualPrice",
            "startDate",
            "endDate",
            "careCenter",
            "birthday",
            "dueDate",
            "birthDate",
            "serviceStatus",
            "eDocId",
            "areaId",
        ])("should clear nullable %s only when null is explicitly supplied", async (field) => {
            const existingClient = ClientFactory.create({ id: 1, birthDate: new Date("1995-03-15") });
            mockRepository.setData([existingClient]);

            const result = await usecase.execute(branchId, 1, { [field]: null } as never);

            expect((result as unknown as Record<string, unknown>)[field]).toBeNull();
        });

        it("should reject clearing duration when the service period is complete", async () => {
            const existingClient = ClientFactory.create({ id: 1 });
            mockRepository.setData([existingClient]);

            await expect(usecase.execute(branchId, 1, { duration: null }))
                .rejects.toThrow("서비스 기간은 1일 이상 245일 이하여야 합니다.");

            expect(mockRepository.getAllData()[0]).toBe(existingClient);
            expect(mockRepository.getAllData()[0]?.duration).toBe(15);
        });

        it.each(["name", "voucherClient", "breastPump"])(
            "should reject null for non-nullable %s before repository mutation",
            async (field) => {
                const existingClient = ClientFactory.create({ id: 1 });
                mockRepository.setData([existingClient]);

                await expect(usecase.execute(branchId, 1, { [field]: null } as never))
                    .rejects.toBeInstanceOf(BadRequestException);

                expect(mockRepository.getAllData()[0]).toBe(existingClient);
            },
        );

        it("should throw NotFoundException when client not found", async () => {
            // Arrange - empty repository

            // Act & Assert
            await expect(
                usecase.execute(branchId, 999, { name: "새 이름" }),
            ).rejects.toThrow(NotFoundException);
        });

        it("should throw the registered RESOURCE_NOT_FOUND body without the client id", async () => {
            // Arrange - empty repository

            // Act
            const error: unknown = await usecase.execute(branchId, 123, { name: "새 이름" })
                .catch((caught: unknown) => caught);

            // Assert
            expect(error).toBeInstanceOf(NotFoundException);
            expect((error as NotFoundException).getResponse()).toEqual({
                code: "RESOURCE_NOT_FOUND",
                params: {},
                outcome: "NOT_APPLIED",
                recovery: { action: "NONE", retry: { mode: "NEVER" } },
                message: expect.not.stringContaining("123"),
            });
        });

        it("should reject null for non-nullable fields with a VALIDATION_FAILED pointer body", async () => {
            const existingClient = ClientFactory.create({ id: 1 });
            mockRepository.setData([existingClient]);

            const error: unknown = await usecase.execute(branchId, 1, { name: null } as never)
                .catch((caught: unknown) => caught);

            expect(error).toBeInstanceOf(BadRequestException);
            expect((error as BadRequestException).getResponse()).toMatchObject({
                code: "VALIDATION_FAILED",
                errors: expect.arrayContaining([
                    expect.objectContaining({
                        pointer: "/name",
                        code: "REQUIRED",
                        location: "body",
                    }),
                ]),
            });
            expect(mockRepository.getAllData()[0]).toBe(existingClient);
        });

        describe("branch calendar", () => {
            const extendedPeriod = { startDate: new Date("2026-05-04"), endDate: new Date("2026-05-06"), duration: 2 };

            it("should validate the patched period against the branch calendar, loaded fresh", async () => {
                // 2026-05-04..08 has 4 business days (5/5 is a holiday); the branch adds 5/7 off.
                const holidayCalendar = createHolidayCalendarStub();
                (holidayCalendar.forBranch as jest.Mock).mockResolvedValue(branchCalendar2026(["2026-05-07"]));
                const branchUsecase = new UpdateClientUsecase(mockRepository, holidayCalendar);
                mockRepository.setData([ClientFactory.create({ id: 1, ...extendedPeriod })]);

                await expect(branchUsecase.execute(branchId, 1, { endDate: new Date("2026-05-08"), duration: 4 }))
                    .rejects.toThrow("서비스 기간은 1일 이상 3일 이하여야 합니다.");
                expect(holidayCalendar.forBranch).toHaveBeenCalledWith(branchId, { fresh: true });

                const updated = await branchUsecase.execute(branchId, 1, { endDate: new Date("2026-05-08"), duration: 3 });
                expect(updated.duration).toBe(3);

                // The built-in calendar still accepts all four sessions.
                mockRepository.setData([ClientFactory.create({ id: 1, ...extendedPeriod })]);
                const builtin = await usecase.execute(branchId, 1, { endDate: new Date("2026-05-08"), duration: 4 });
                expect(builtin.duration).toBe(4);
            });

            it("should use a calendar passed by the caller instead of reading one", async () => {
                const holidayCalendar = createHolidayCalendarStub();
                const branchUsecase = new UpdateClientUsecase(mockRepository, holidayCalendar);
                const calendar = branchCalendar2026(["2026-05-07"]);
                mockRepository.setData([ClientFactory.create({ id: 1, ...extendedPeriod })]);

                // Four sessions fit the built-in calendar but not the passed branch calendar.
                await expect(branchUsecase.execute(
                    branchId, 1, { endDate: new Date("2026-05-08"), duration: 4 }, undefined, calendar,
                )).rejects.toThrow("서비스 기간은 1일 이상 3일 이하여야 합니다.");

                const updateIfTargetVersion = jest.spyOn(mockRepository, "updateIfTargetVersion")
                    .mockResolvedValue(ClientFactory.create({ id: 1 }));
                await branchUsecase.executeApprovedTarget(
                    branchId, 1, { endDate: new Date("2026-05-08") }, "version-1", undefined, calendar,
                );

                expect(holidayCalendar.forBranch).not.toHaveBeenCalled();
                expect(updateIfTargetVersion).toHaveBeenCalledWith(
                    branchId, 1, "version-1", { endDate: new Date("2026-05-08") }, calendar, undefined,
                );
            });

            it("should hand the fresh branch calendar to the locked approved-target write", async () => {
                const calendar = branchCalendar2026(["2026-05-07"]);
                const holidayCalendar = createHolidayCalendarStub();
                (holidayCalendar.forBranch as jest.Mock).mockResolvedValue(calendar);
                const branchUsecase = new UpdateClientUsecase(mockRepository, holidayCalendar);
                const updateIfTargetVersion = jest.spyOn(mockRepository, "updateIfTargetVersion")
                    .mockResolvedValue(ClientFactory.create({ id: 1 }));

                await branchUsecase.executeApprovedTarget(branchId, 1, { endDate: new Date("2026-05-08") }, "version-1");

                expect(holidayCalendar.forBranch).toHaveBeenCalledWith(branchId, { fresh: true });
                expect(updateIfTargetVersion).toHaveBeenCalledWith(
                    branchId,
                    1,
                    "version-1",
                    { endDate: new Date("2026-05-08") },
                    calendar,
                    undefined,
                );
            });
        });

        it("should persist changes to repository", async () => {
            // Arrange
            const existingClient = ClientFactory.create({ id: 1, name: "원본" });
            mockRepository.setData([existingClient]);

            // Act
            await usecase.execute(branchId, 1, { name: "수정됨" });

            // Assert - verify persistence
            const persisted = await mockRepository.findById(branchId, 1);
            expect(persisted?.name).toBe("수정됨");
        });
    });
});
