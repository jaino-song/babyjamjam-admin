import { Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { ServiceRecordLifecycleService } from "application/services/service-record-lifecycle.service";
import { SERVICE_STATUS } from "domain/value-objects/service-status.vo";
import { watchedKindsInSql } from "infrastructure/database/entity-change.extension";
import { ClientMapper } from "infrastructure/database/mapper/client.mapper";
import { SbClientRepository } from "infrastructure/database/repositories/sb.client.repository";

import { matchesWhere } from "./prisma-where-evaluator";

type Row = Record<string, unknown>;
type ReadArgs = { where?: Row };
type UpdateArgs = ReadArgs & { data: Row };
type ClientWrite = { via: string; args: unknown };
type ClientRow = Parameters<typeof ClientMapper.toDomain>[0];

export async function expectNoLoggerWarningsOrErrors<T>(run: () => Promise<T>): Promise<T> {
    const logs: { level: "warn" | "error"; args: unknown[] }[] = [];
    const spies = [Logger.prototype, Logger].flatMap((logger) =>
        (["warn", "error"] as const).map((level) =>
            jest.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
                logs.push({ level, args });
            }),
        ),
    );

    try {
        const result = await run();
        // Let unawaited writes reach the recorder before checking the run.
        await new Promise<void>((resolve) => setImmediate(resolve));

        // A swallowed error can make a failed write attempt look like no write.
        expect(logs).toEqual([]);
        return result;
    } finally {
        for (const spy of spies) spy.mockRestore();
    }
}

function prototypeMethods(prototype: object): string[] {
    return Object.getOwnPropertyNames(prototype).filter((name) =>
        name !== "constructor" && typeof Object.getOwnPropertyDescriptor(prototype, name)?.value === "function",
    );
}

export function createClientWriteRecorder(
    storedClient: Pick<ClientRow, "id" | "eDocId" | "endDate"> & { branchId: string },
    storedContract: Row & { id: number },
) {
    const clientRow = {
        ...Object.fromEntries(Object.values(Prisma.ClientScalarFieldEnum).map((field) => [field, null])),
        name: "Test Customer",
        address: "Test Address",
        phone: "010-0000-0000",
        phoneNormalized: "01000000000",
        type: "A통합1형",
        duration: 5,
        fullPrice: "815000",
        grant: "650000",
        actualPrice: "165000",
        copaymentReceivedDate: null,
        startDate: new Date("2026-08-03T00:00:00.000Z"),
        careCenter: false,
        voucherClient: true,
        birthday: null,
        dueDate: null,
        birthDate: null,
        createdAt: new Date("2026-07-28T00:00:00.000Z"),
        serviceStatus: SERVICE_STATUS.WAITING,
        bookingConfirmedAt: new Date("2026-07-29T00:00:00.000Z"),
        breastPump: false,
        areaId: null,
        suppressGreetingSms: false,
        smsAutomationEnabled: true,
        allowSaturdayService: false,
        allowSundayService: false,
        allowHolidayService: false,
        ...storedClient,
    } satisfies ClientRow;
    const clientBefore = structuredClone(clientRow);
    const contractRow = { ...storedContract };
    const writes: ClientWrite[] = [];

    function recordWrite(via: string, result: unknown) {
        return jest.fn(async (...args: unknown[]) => {
            writes.push({ via, args: args.length === 1 ? args[0] : args });
            return structuredClone(result);
        });
    }

    function updateClient(via: string, args: UpdateArgs): boolean {
        writes.push({ via, args });
        const { where, data } = args;
        if (!matchesWhere(clientRow, where)) return false;
        Object.assign(clientRow, data);
        return true;
    }

    const findClient = async ({ where }: ReadArgs) =>
        matchesWhere(clientRow, where) ? structuredClone(clientRow) : null;
    const client = {
        findUnique: jest.fn(findClient),
        findFirst: jest.fn(findClient),
        findMany: jest.fn(async (args: ReadArgs = {}) => {
            const row = await findClient(args);
            return row ? [row] : [];
        }),
        create: recordWrite("client.create", clientRow),
        createMany: recordWrite("client.createMany", { count: 0 }),
        createManyAndReturn: recordWrite("client.createManyAndReturn", []),
        update: jest.fn(async (args: UpdateArgs) => {
            if (!updateClient("client.update", args)) throw new Error("No customer matched client.update");
            return structuredClone(clientRow);
        }),
        updateMany: jest.fn(async (args: UpdateArgs) => ({
            count: Number(updateClient("client.updateMany", args)),
        })),
        updateManyAndReturn: recordWrite("client.updateManyAndReturn", []),
        upsert: recordWrite("client.upsert", clientRow),
        delete: recordWrite("client.delete", clientRow),
        deleteMany: recordWrite("client.deleteMany", { count: 0 }),
    };

    function rawStatement(via: string, writeResult: number | []) {
        return jest.fn(async (input: string | Prisma.Sql | TemplateStringsArray, ...values: unknown[]) => {
            const query = typeof input === "string" || "text" in input ? input : Prisma.sql(input, ...values);
            const args = typeof query === "string"
                ? { sql: query, values }
                : { sql: query.text, values: query.values };
            if (watchedKindsInSql(args.sql).has("client")) {
                writes.push({ via, args });
                return writeResult;
            }

            const sql = args.sql.replace(/"/g, "");
            if (/\bFROM\s+client\s+AS\s+pointer_client\b/i.test(sql)) return [];
            if (/\bFROM\s+client\b[\s\S]*\bFOR\s+UPDATE\b/i.test(sql)) return [{ id: clientRow.id }];
            if (/\bFROM\s+eformsign_doc\b[\s\S]*\bFOR\s+UPDATE\b/i.test(sql)) return [{ id: contractRow.id }];
            throw new Error(`Unexpected SQL in client write recorder: ${args.sql}`);
        });
    }

    const transaction = {
        client,
        eformsign_doc: {
            findUnique: jest.fn(async ({ where }: ReadArgs) =>
                matchesWhere(contractRow, where) ? { ...contractRow } : null,
            ),
            findFirst: jest.fn().mockResolvedValue(null),
            updateMany: jest.fn(async ({ where, data }: UpdateArgs) => {
                if (!matchesWhere(contractRow, where)) return { count: 0 };
                Object.assign(contractRow, data);
                return { count: 1 };
            }),
        },
        employee_schedule: { findMany: jest.fn().mockResolvedValue([]) },
        service_record_case: {
            findUnique: jest.fn().mockResolvedValue(null),
            findMany: jest.fn().mockResolvedValue([]),
        },
        $queryRaw: rawStatement("$queryRaw", []),
        $executeRaw: rawStatement("$executeRaw", 1),
        $queryRawUnsafe: rawStatement("$queryRawUnsafe", []),
        $executeRawUnsafe: rawStatement("$executeRawUnsafe", 1),
    };
    const prisma = {
        ...transaction,
        $transaction: jest.fn((work: (tx: typeof transaction) => Promise<unknown>) => work(transaction)),
    };

    async function findClientEntity(where: Row) {
        const row = await findClient({ where });
        return row ? ClientMapper.toDomain(row) : null;
    }

    const findClientById = (branchId: string, id: number) => findClientEntity({ branchId, id });
    const clientRepository = {
        ...Object.fromEntries(prototypeMethods(SbClientRepository.prototype).map((name) => [
            name,
            /^(find|get)/.test(name) ? jest.fn().mockResolvedValue([]) : recordWrite(`clientRepository.${name}`, undefined),
        ])),
        findById: jest.fn(findClientById),
        findByIdForUpdate: jest.fn(findClientById),
        findByPhone: jest.fn((branchId: string, phoneNormalized: string) => findClientEntity({ branchId, phoneNormalized })),
    };

    const allowedLifecycleCalls = {
        ensureAllForClient: jest.fn().mockResolvedValue([]),
        completeServiceRecordSnapshotIfReady: jest.fn().mockResolvedValue(false),
        healInitialSnapshotTerminalOutcomes: jest.fn().mockResolvedValue(0),
    };
    const lifecycle = {
        ...Object.fromEntries(prototypeMethods(ServiceRecordLifecycleService.prototype)
            .filter((name) => !Object.prototype.hasOwnProperty.call(allowedLifecycleCalls, name))
            .map((name) => [name, recordWrite(`lifecycle.${name}`, undefined)])),
        ...allowedLifecycleCalls,
        prisma,
    };

    return { clientBefore, clientRow, writes, prisma, clientRepository, lifecycle };
}
