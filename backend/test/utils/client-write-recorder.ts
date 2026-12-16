import { Prisma } from "@prisma/client";

import { ServiceRecordLifecycleService } from "application/services/service-record-lifecycle.service";
import { watchedKindsInSql } from "infrastructure/database/entity-change.extension";
import { SbClientRepository } from "infrastructure/database/repositories/sb.client.repository";

import { matchesWhere } from "./prisma-where-evaluator";

type Row = Record<string, unknown>;
type ReadArgs = { where?: Row };
type UpdateArgs = ReadArgs & { data: Row };
type ClientWrite = { via: string; args: unknown };

function prototypeMethods(prototype: object): string[] {
    return Object.getOwnPropertyNames(prototype).filter((name) =>
        name !== "constructor" && typeof Object.getOwnPropertyDescriptor(prototype, name)?.value === "function",
    );
}

export function createClientWriteRecorder(
    storedClient: Row & { id: number; branchId: string },
    storedContract: Row & { id: number },
) {
    const clientRow = { ...storedClient };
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
        employee_schedule: {},
        service_record_case: {},
        $queryRaw: rawStatement("$queryRaw", []),
        $executeRaw: rawStatement("$executeRaw", 1),
        $queryRawUnsafe: rawStatement("$queryRawUnsafe", []),
        $executeRawUnsafe: rawStatement("$executeRawUnsafe", 1),
    };
    const prisma = {
        ...transaction,
        $transaction: jest.fn((work: (tx: typeof transaction) => Promise<unknown>) => work(transaction)),
    };

    const clientRepository = {
        ...Object.fromEntries(prototypeMethods(SbClientRepository.prototype).map((name) => [
            name,
            /^(find|get)/.test(name) ? jest.fn().mockResolvedValue([]) : recordWrite(`clientRepository.${name}`, undefined),
        ])),
        findById: jest.fn((branchId: string, id: number) => findClient({ where: { branchId, id } })),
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

    return { clientRow, writes, prisma, clientRepository, lifecycle };
}
