import { ConflictException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import type { ClientEndDateChangeService } from "application/services/client-end-date-change.service";
import { ServiceRecordEndDateChangeService } from "application/services/service-record-end-date-change.service";
import type { IServiceRecordEditRepository, ServiceRecordEditSource } from "domain/repositories/service-record-edit.repository.interface";
import { KR_BUILTIN_CALENDAR } from "domain/utils/business-days";

type ResolveInput = Parameters<ServiceRecordEndDateChangeService["resolveInTransaction"]>[1];
type ClassificationResult = Awaited<ReturnType<ClientEndDateChangeService["classify"]>>;
type Classification = ClassificationResult["classification"];

const branchId = "branch";
const clientId = 10;
const decisionKey = "a".repeat(64);
const storedStart = new Date("2026-04-03");
const storedEnd = new Date("2026-04-30");
const shortEnd = new Date("2026-04-28");
const longEnd = new Date("2026-05-06");
const slideStart = "2026-04-01";

function sourceFor(caseId: string, startDate: string | null = "2026-04-03", hasDay = false) {
    return {
        caseId,
        startDate,
        requiredSessionCount: 20,
        sessions: hasDay ? [{ sessionIndex: 1, serviceDate: startDate, locked: false }] : [],
    } as ServiceRecordEditSource;
}

describe("ServiceRecordEndDateChangeService", () => {
    const tx = {} as Prisma.TransactionClient;
    const classify = jest.fn<ReturnType<ClientEndDateChangeService["classify"]>, Parameters<ClientEndDateChangeService["classify"]>>();
    const loadSourceInTransaction = jest.fn();
    const service = new ServiceRecordEndDateChangeService(
        { classify } as unknown as ClientEndDateChangeService,
        { loadSourceInTransaction } as unknown as IServiceRecordEditRepository,
    );
    const input: ResolveInput = {
        branchId, clientId, calendar: KR_BUILTIN_CALENDAR,
        currentClient: { startDate: storedStart, endDate: storedEnd, duration: 20, allowSaturdayService: false, allowSundayService: null },
        requested: { endDate: shortEnd, hasAllocationInput: false },
        decision: { kind: "SLIDE", decisionKey },
    };

    function classifyAs(kind: Classification["kind"], sources = [sourceFor("a")], key: string | null = decisionKey) {
        const before = { startDate: "2026-04-03", endDate: "2026-04-30" };
        const decided = kind !== "NONE" && kind !== "REFUSED";
        const classification: Classification = {
            kind, decisionKey: decided ? key : null, sessionCount: decided ? 20 : null,
            refusalCode: kind === "REFUSED" ? "SERVICE_RECORD_FINALIZED" : null,
            period: { before, after: decided ? {
                startDate: kind === "SLIDE" ? slideStart : before.startDate,
                endDate: kind === "EXTEND" ? "2026-05-06" : "2026-04-28",
            } : before },
            trim: kind === "TRIM" ? [{ caseId: "a", before: 20, after: 18, removedSessionIndexes: [19, 20] }] : null,
            slide: kind === "SLIDE" ? {
                startDate: slideStart,
                cases: sources.map(({ caseId, sessions }) => ({ caseId, mode: sessions.length ? "MOVE" : "CONFIRM_STARTED" })),
            } : null,
        };
        classify.mockResolvedValue({
            classification,
            facts: {
                client: {
                    ...before, duration: 20, allowSaturdayService: false, allowSundayService: false,
                    allowHolidayService: false, fetalConfirmation: null,
                },
                babies: [],
                cases: sources.map(({ caseId }) => ({ caseId, status: "IN_PROGRESS", babyId: null, submittedDates: [] })),
            },
            cases: sources.map((source) => ({ source, projection: { entries: [], blockingReasons: [], source: "legacy" } })),
        });
        return classification;
    }

    async function expectConflict(attempt: Promise<unknown>, code: string) {
        await expect(attempt).rejects.toBeInstanceOf(ConflictException);
        await expect(attempt).rejects.toMatchObject({ response: { code }, status: 409 });
    }

    beforeEach(() => {
        classify.mockReset();
        classifyAs("SLIDE");
        loadSourceInTransaction.mockReset();
    });

    it("confirms a started case without day rows and preserves its count", async () => {
        const result = await service.resolveInTransaction(tx, input);
        expect(result).toMatchObject({
            kind: "SLIDE", startDate: new Date(slideStart), sessionCounts: new Map([["a", 20]]),
            startDateChangeDecision: {
                mode: "CONFIRM_STARTED", previousStartDate: storedStart, recordedSessionCount: 0,
                cases: [{ caseId: "a", previousStartDate: storedStart, recordedSessionCount: 0 }],
            },
        });
    });

    it("moves a case with an unsubmitted day", async () => {
        const classification = classifyAs("SLIDE", [sourceFor("a", "2026-04-06", true)]);
        const result = await service.resolveInTransaction(tx, input);
        expect(result.classification).toBe(classification);
        expect(result.startDateChangeDecision).toEqual({
            mode: "MOVE", previousStartDate: storedStart, recordedSessionCount: 1,
            cases: [{ caseId: "a", previousStartDate: new Date("2026-04-06"), recordedSessionCount: 1 }],
        });
    });

    it("uses one MOVE decision for both cases when only one has a row", async () => {
        classifyAs("SLIDE", [sourceFor("a", null), sourceFor("b", "2026-04-06", true)]);
        const result = await service.resolveInTransaction(tx, input);
        expect(result.startDateChangeDecision).toEqual({
            mode: "MOVE", previousStartDate: storedStart, recordedSessionCount: 1,
            cases: [
                { caseId: "a", previousStartDate: storedStart, recordedSessionCount: 0 },
                { caseId: "b", previousStartDate: new Date("2026-04-06"), recordedSessionCount: 1 },
            ],
        });
        expect(result.sessionCounts).toEqual(new Map([["a", 20], ["b", 20]]));
    });

    it("resolves the slid start without a start-date decision when there are no cases", async () => {
        classifyAs("SLIDE", []);
        expect(await service.resolveInTransaction(tx, input)).toMatchObject({
            kind: "SLIDE", startDate: new Date(slideStart), startDateChangeDecision: null, sessionCounts: new Map(),
        });
    });

    it("extends without moving the start and preserves the case count", async () => {
        classifyAs("EXTEND");
        expect(await service.resolveInTransaction(tx, {
            ...input, requested: { ...input.requested, endDate: longEnd }, decision: { kind: "EXTEND", decisionKey },
        })).toMatchObject({
            kind: "EXTEND", startDate: null, startDateChangeDecision: null, sessionCounts: new Map([["a", 20]]),
        });
    });

    it("refuses a matching trim", async () => {
        classifyAs("TRIM");
        await expectConflict(service.resolveInTransaction(tx, {
            ...input, decision: { kind: "TRIM", decisionKey },
        }), "REQUEST_CONFLICT");
    });

    it.each([
        ["SLIDE", "b".repeat(64)], ["NONE", null], ["REFUSED", null], ["EXTEND", decisionKey],
    ] as const)("refuses a stale SLIDE classified as %s with key %s", async (kind, key) => {
        classifyAs(kind, undefined, key);
        await expectConflict(service.resolveInTransaction(tx, input), "CLIENT_END_DATE_CHANGE_STALE");
    });

    it.each<Partial<ResolveInput["requested"]>>([
        { startDate: new Date("2026-04-06") },
        { duration: 19 },
        { allowSaturdayService: true },
        { allowSundayService: true },
        { allowHolidayService: true },
        { startDateChangeMode: "MOVE" },
        { hasAllocationInput: true },
        { endDate: storedEnd },
        { endDate: undefined },
        { endDate: null },
    ])("rejects a non-end-date-only request before classifying %j", async (requested) => {
        await expectConflict(service.resolveInTransaction(tx, {
            ...input, requested: { ...input.requested, ...requested },
        }), "CLIENT_END_DATE_CHANGE_STALE");
        expect(classify).not.toHaveBeenCalled();
    });

    it("accepts unchanged start, duration and service-day flags", async () => {
        await expect(service.resolveInTransaction(tx, {
            ...input, requested: {
                ...input.requested, startDate: new Date("2026-04-03"), duration: 20,
                allowSaturdayService: false, allowSundayService: false, allowHolidayService: false,
            },
        })).resolves.toMatchObject({ kind: "SLIDE" });
        expect(classify).toHaveBeenCalledTimes(1);
    });

    it("classifies on the given transaction and loads branch- and client-scoped cases on it", async () => {
        const source = sourceFor("a");
        loadSourceInTransaction.mockResolvedValue(source);
        await service.resolveInTransaction(tx, input);
        expect(classify).toHaveBeenCalledTimes(1);
        const [classifyTx, loadCase, params] = classify.mock.calls[0]!;
        expect(classifyTx).toBe(tx);
        expect(params).toEqual({ branchId, clientId, endDate: "2026-04-28", calendar: input.calendar });
        await expect(loadCase("a")).resolves.toBe(source);
        expect(loadSourceInTransaction).toHaveBeenCalledWith(tx, branchId, { clientId, caseId: "a" });
    });
});
