import { createHash } from "node:crypto";

/**
 * A small in-memory stand-in for the Prisma boundary of the caregiver reminders: it answers the
 * reads of ServiceRecordReminderUnitReader and the reminder enricher from plain row arrays.
 * It understands only the where-operators those reads use; anything else throws, so a new query
 * cannot silently match everything.
 */
export type Row = Record<string, unknown>;

// The same branch as the in-memory message queue fixture, so the two can be combined.
export const REMINDER_BRANCH_ID = "88000000-0000-4000-8000-000000000001";

/** model -> relation name -> [target model, local key, target key] */
const RELATIONS: Record<string, Record<string, [string, string, string]>> = {
    service_record_assignment: { serviceRecordCase: ["service_record_case", "serviceRecordCaseId", "id"] },
    service_record_case: { baby: ["client_baby", "babyId", "id"], client: ["client", "clientId", "id"] },
    service_record_link_bundle_member: {
        recordCase: ["service_record_case", "caseId", "id"],
        assignment: ["service_record_baby_assignment", "assignmentId", "id"],
        bundle: ["service_record_link_bundle", "bundleId", "id"],
    },
    service_record_baby_assignment: { teamSlot: ["service_record_team_slot", "teamSlotId", "id"] },
    employee_schedule: {
        client: ["client", "clientId", "id"],
        primaryEmployee: ["employee", "primaryEmployeeId", "id"],
        secondaryEmployee: ["employee", "secondaryEmployeeId", "id"],
    },
};

const isDate = (value: unknown): value is Date => Object.prototype.toString.call(value) === "[object Date]";

export type ReminderTables = Record<string, Row[]>;

export function emptyReminderTables(): ReminderTables {
    return {
        branch: [], client: [], client_baby: [], employee: [], employee_schedule: [], service_record_assignment: [],
        service_record_baby_assignment: [], service_record_case: [], service_record_day: [], service_record_token: [],
        service_record_link_bundle: [], service_record_link_bundle_member: [], service_record_team_slot: [],
        message_trigger_rule: [], message_trigger_rule_branch_override: [],
    };
}

export function createReminderDb(tables: ReminderTables) {
    const compare = (actual: unknown, expected: unknown): boolean => {
        if (isDate(actual) && isDate(expected)) return actual.getTime() === expected.getTime();
        return actual === expected;
    };

    const matchesField = (model: string, row: Row, key: string, condition: unknown): boolean => {
        const relation = RELATIONS[model]?.[key];
        if (relation) {
            const [target, localKey, targetKey] = relation;
            const related = tables[target]!.find((candidate) => candidate[targetKey] === row[localKey]) ?? null;
            const predicate = condition as { is?: Row } | null;
            if (predicate && "is" in predicate) return related !== null && matches(target, related, predicate.is as Row);
            // A to-one relation may also be filtered by its fields directly.
            if (predicate && !("some" in predicate) && !("every" in predicate) && !("none" in predicate)) {
                return related !== null && matches(target, related, predicate as Row);
            }
            throw new Error(`Unsupported relation filter on ${model}.${key}`);
        }
        const actual = row[key];
        if (condition === null) return actual === null || actual === undefined;
        if (condition === undefined) return true;
        if (isDate(condition) || typeof condition !== "object") return compare(actual, condition);
        const predicate = condition as Row;
        return Object.entries(predicate).every(([operator, expected]) => {
            switch (operator) {
                case "equals": return compare(actual, expected);
                case "in": return (expected as unknown[]).some((value) => compare(actual, value));
                case "notIn": return !(expected as unknown[]).some((value) => compare(actual, value));
                case "not": return expected === null ? actual !== null && actual !== undefined : !compare(actual, expected);
                case "startsWith": return typeof actual === "string" && actual.startsWith(String(expected));
                case "lt": return actual != null && Number(actual) < Number(expected);
                case "lte": return actual != null && Number(actual) <= Number(expected);
                case "gt": return actual != null && Number(actual) > Number(expected);
                case "gte": return actual != null && Number(actual) >= Number(expected);
                default: throw new Error(`Unsupported operator ${operator} on ${model}.${key}`);
            }
        });
    };

    function matches(model: string, row: Row, where: Row): boolean {
        return Object.entries(where).every(([key, condition]) => {
            if (key === "AND") return (Array.isArray(condition) ? condition : [condition]).every((part) => matches(model, row, part as Row));
            if (key === "OR") return (condition as Row[]).some((part) => matches(model, row, part));
            if (key === "NOT") return !(Array.isArray(condition) ? condition : [condition]).some((part) => matches(model, row, part as Row));
            return matchesField(model, row, key, condition);
        });
    }

    const hydrate = (model: string, row: Row, select?: Row): Row => {
        const result: Row = { ...row };
        for (const [name, [target, localKey, targetKey]] of Object.entries(RELATIONS[model] ?? {})) {
            if (select && !select[name]) continue;
            const related = tables[target]!.find((candidate) => candidate[targetKey] === row[localKey]) ?? null;
            const nestedSelect = select && typeof select[name] === "object" ? (select[name] as { select?: Row }).select : undefined;
            result[name] = related ? hydrate(target, related, nestedSelect) : null;
        }
        return result;
    };

    const order = (rows: Row[], orderBy: unknown): Row[] => {
        const clauses = (Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : []) as Array<Record<string, "asc" | "desc">>;
        return [...rows].sort((left, right) => {
            for (const clause of clauses) {
                const [[field, direction]] = Object.entries(clause) as [[string, "asc" | "desc"]];
                const a = left[field] as number | Date | string; const b = right[field] as number | Date | string;
                const av = isDate(a) ? a.getTime() : a; const bv = isDate(b) ? b.getTime() : b;
                if (av === bv) continue;
                return (av! < bv! ? -1 : 1) * (direction === "desc" ? -1 : 1);
            }
            return 0;
        });
    };

    const model = (name: string) => {
        const find = (args: { where?: Row; orderBy?: unknown; take?: number; select?: Row } = {}) => {
            const rows = order(tables[name]!.filter((row) => matches(name, row, args.where ?? {})), args.orderBy)
                .slice(0, args.take ?? Infinity);
            return rows.map((row) => structuredCloneWithDates(hydrate(name, row, args.select)));
        };
        return {
            findMany: jest.fn(async (args?: { where?: Row; orderBy?: unknown; take?: number; select?: Row }) => find(args)),
            findFirst: jest.fn(async (args?: { where?: Row; orderBy?: unknown; select?: Row }) => find({ ...args, take: 1 })[0] ?? null),
            findUnique: jest.fn(async (args: { where: Row; select?: Row }) => find({ ...args, take: 1 })[0] ?? null),
        };
    };

    const db = Object.fromEntries(Object.keys(tables).map((name) => [name, model(name)])) as Record<string, ReturnType<typeof model>>;
    return db;
}

function structuredCloneWithDates<T>(value: T): T {
    return structuredClone(value);
}

// ---------------------------------------------------------------------------------------------
// Row builders. Defaults describe one active single-baby client with one primary caregiver, one
// open record case for December 2026 (20 required days) and one live link of that caregiver.
// ---------------------------------------------------------------------------------------------
export const caseUuid = (n: number) => `c0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const utc = (date: string) => new Date(`${date}T00:00:00.000Z`);
export const hashOf = (value: string) => createHash("sha256").update(value).digest("hex");

export const CAREGIVER_PHONE = "01012345678";

export function addEmployee(tables: ReminderTables, overrides: Row = {}): Row {
    const row: Row = {
        id: 9, branchId: REMINDER_BRANCH_ID, name: "이관리", phone: CAREGIVER_PHONE, smsAutomationEnabled: true, deletedAt: null,
        ...overrides,
    };
    tables["employee"]!.push(row);
    return row;
}

/** The real authority services refuse a client without a creation time and a schedule without a UUID incarnation. */
export const REMINDER_CLIENT_CREATED_AT = new Date("2026-11-01T00:00:00.000Z");
export const REMINDER_SCHEDULE_INCARNATION_ID = "50000000-0000-4000-8000-000000000055";

export function addClient(tables: ReminderTables, overrides: Row = {}): Row {
    const row: Row = {
        id: 10, branchId: REMINDER_BRANCH_ID, name: "김산모", serviceStatus: "active", startDate: utc("2026-12-01"),
        endDate: utc("2026-12-31"), bookingConfirmedAt: new Date("2026-11-20T00:00:00.000Z"), deletedAt: null,
        allowSaturdayService: false, allowSundayService: false, allowHolidayService: false,
        createdAt: REMINDER_CLIENT_CREATED_AT, ...overrides,
    };
    tables["client"]!.push(row);
    return row;
}

export function addBaby(tables: ReminderTables, id: string, ordinal: number, overrides: Row = {}): Row {
    const row: Row = { id, branchId: REMINDER_BRANCH_ID, clientId: 10, ordinal, active: true, ...overrides };
    tables["client_baby"]!.push(row);
    return row;
}

export function addSchedule(tables: ReminderTables, overrides: Row = {}): Row {
    const row: Row = {
        id: 55, branchId: REMINDER_BRANCH_ID, clientId: 10, startDate: utc("2026-12-01"), endDate: utc("2026-12-31"),
        replaced: false, terminatedAt: null, primaryEmployeeId: 9, secondaryEmployeeId: null,
        incarnationId: REMINDER_SCHEDULE_INCARNATION_ID, ...overrides,
    };
    tables["employee_schedule"]!.push(row);
    return row;
}

/** An open record case and its assignment to a schedule. */
export function addCase(tables: ReminderTables, caseId: string, overrides: Row = {}, scheduleId: number | null = 55): Row {
    const row: Row = {
        id: caseId, branchId: REMINDER_BRANCH_ID, clientId: 10, babyId: null, status: "ACTIVE",
        startDate: utc("2026-12-01"), endDate: utc("2026-12-31"), requiredSessionCount: 20, completedAt: null,
        finalizedAt: null, ...overrides,
    };
    tables["service_record_case"]!.push(row);
    if (scheduleId !== null) {
        tables["service_record_assignment"]!.push({
            id: `a-${caseId}-${scheduleId}`, branchId: REMINDER_BRANCH_ID, scheduleId, serviceRecordCaseId: caseId,
            startDate: row["startDate"], endDate: row["endDate"],
        });
    }
    return row;
}

export function addOwner(tables: ReminderTables, babyId: string, employeeId: number, scheduleId = 55): Row {
    const row: Row = {
        id: `o-${babyId}-${employeeId}`, branchId: REMINDER_BRANCH_ID, scheduleId, babyId, employeeId, activeOwner: true, endedAt: null,
    };
    tables["service_record_baby_assignment"]!.push(row);
    return row;
}

/** A submitted record of one day. */
export function addSubmittedDay(tables: ReminderTables, caseId: string, date: string, overrides: Row = {}): Row {
    const row: Row = {
        id: `d-${caseId}-${date}`, branchId: REMINDER_BRANCH_ID, serviceRecordCaseId: caseId, scheduleId: 55,
        caseSessionIndex: 1, serviceDate: utc(date), submittedAt: new Date(`${date}T10:00:00.000Z`), ...overrides,
    };
    tables["service_record_day"]!.push(row);
    return row;
}

/** A live link row. `serviceRecordCaseId: null` is an older single-baby link. */
export function addToken(tables: ReminderTables, token: string, overrides: Row = {}): Row {
    const row: Row = {
        id: `t-${token}`, branchId: REMINDER_BRANCH_ID, scheduleId: 55, employeeId: 9, serviceRecordCaseId: null,
        linkTokenHash: token, expectedPhoneHash: hashOf(CAREGIVER_PHONE), failedAttempts: 0, lockedAt: null,
        expiresAt: new Date("2027-12-31T00:00:00.000Z"), active: true, revokedAt: null,
        createdAt: new Date("2026-12-01T00:00:00.000Z"), ...overrides,
    };
    tables["service_record_token"]!.push(row);
    return row;
}
