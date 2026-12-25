import type { Prisma } from "@prisma/client";

import {
    readRecordLinkGroupSource,
    recordLinkGroupSourceHash,
    resolveRecordLinkGroup,
} from "application/services/service-record-link-group-source";
import { MessageTriggerTemplateKey } from "domain/constants/message-trigger-catalog";
import { SERVICE_RECORD_LINK_RULE_ID } from "domain/constants/service-record-link-message";

jest.mock("infrastructure/database/utils/client-record-completion.loader", () => ({
    loadClientRecordCompletion: jest.fn(async () => new Map([[1, "incomplete"]])),
}));

jest.mock("application/services/service-record-legacy-link-occurrence", () => ({
    ...jest.requireActual("application/services/service-record-legacy-link-occurrence"),
    readLegacyLinkOccurrence: jest.fn(async () => ({ settled: true, blocked: false, rejected: [], acceptedCredential: null })),
}));

describe("resolveRecordLinkGroup token life", () => {
    const branchId = "11111111-1111-4111-8111-111111111111";
    const caseId = "22222222-2222-4222-8222-222222222222";
    const tokenId = "33333333-3333-4333-8333-333333333333";
    const phone = "01011112222";
    const lapsed = new Date("2026-12-18T15:00:00.000Z");

    beforeAll(() => { jest.useFakeTimers().setSystemTime(new Date("2026-12-20T00:00:00.000Z")); });
    afterAll(() => { jest.useRealTimers(); });

    async function resolve(overrides: {
        token?: Record<string, unknown>;
        caseRow?: Record<string, unknown>;
        client?: Record<string, unknown>;
    } = {}) {
        const client = {
            id: 1, name: "김산모", serviceStatus: "in_progress", fetalConfirmation: "CONFIRMED",
            startDate: new Date("2026-12-01T00:00:00.000Z"), endDate: new Date("2026-12-10T00:00:00.000Z"),
            bookingConfirmedAt: new Date("2026-11-30T00:00:00.000Z"), ...overrides.client,
        };
        const schedule = {
            id: 10, clientId: 1, incarnationId: "inc-1", client,
            startDate: new Date("2026-12-01T00:00:00.000Z"), endDate: new Date("2026-12-10T00:00:00.000Z"),
        };
        const caseRow = {
            id: caseId, status: "IN_PROGRESS", completedAt: null, finalizedAt: null, babyId: "baby-1",
            baby: { active: true }, ...overrides.caseRow,
        };
        const tokenRow = { id: tokenId, serviceRecordCaseId: caseId, linkTokenHash: "efl_lapsed", expiresAt: lapsed, ...overrides.token };
        const tokenFindMany = jest.fn(async () => [tokenRow]);
        const caseFindMany = jest.fn(async ({ where }: { where: { id?: unknown } }) => where.id
            ? [caseRow] : [{ id: caseId, babyId: "baby-1", endDate: schedule.endDate }]);
        const base = {
            employee_schedule: {
                findFirst: jest.fn(async (args: { include?: unknown; select?: { clientId?: boolean } }) =>
                    args.include ? schedule : args.select?.clientId ? { clientId: 1 } : { id: 10 }),
            },
            client_baby: { findMany: jest.fn(async () => [{ id: "baby-1" }]) },
            service_record_case: { findMany: caseFindMany },
            service_record_baby_assignment: {
                findMany: jest.fn(async () => [{
                    babyId: "baby-1", employeeId: 7, version: 1,
                    employee: { name: "QA-Caregiver", phone, smsAutomationEnabled: true },
                }]),
            },
            message_trigger_job: {
                findFirst: jest.fn(async () => ({
                    recipientEmployeeId: 7, recipientPhone: phone, payload: { employeeId: 7, recipientPhone: phone },
                    recordMembers: [{ serviceRecordCaseId: caseId, babyId: "baby-1", assignmentVersion: 1 }],
                })),
            },
            service_record_token: { findMany: tokenFindMany },
        };
        const tx = base as unknown as Prisma.TransactionClient;
        const source = await readRecordLinkGroupSource(tx, branchId, 10);
        const sourceHash = recordLinkGroupSourceHash(source!, source!.members);
        const job = {
            id: "job-1", ruleId: SERVICE_RECORD_LINK_RULE_ID, templateKey: MessageTriggerTemplateKey.SERVICE_RECORD_LINK,
            branchId, employeeScheduleId: 10, clientId: 1, recipientPhone: phone,
            dedupeKey: `${SERVICE_RECORD_LINK_RULE_ID}:group:10:employee:7:manual:44444444-4444-4444-8444-444444444444`,
            payload: {
                sentByUserId: "user-1", employeeId: 7, recipientPhone: phone, templateVariables: {},
                recordLinkGroup: { version: 1, previewHash: "preview", sourceHash, members: [{ caseId, tokenId }] },
            },
        };
        const result = await resolveRecordLinkGroup(tx, job as never);
        return { result, tokenFindMany, caseFindMany };
    }

    it("lists a lapsed link while its record case is open", async () => {
        const { result, caseFindMany } = await resolve();
        expect(result?.links).toEqual([{ activeRank: 1, linkToken: "efl_lapsed" }]);
        expect(caseFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: { in: [caseId] } }) }));
    });

    it("lists a lapsed older link with no case id for a single-baby household", async () => {
        const { result } = await resolve({ token: { serviceRecordCaseId: null } });
        expect(result?.links).toHaveLength(1);
    });

    it("still reads only active, unrevoked, unlocked tokens and leaves the clock to the helper", async () => {
        const { tokenFindMany } = await resolve();
        const calls = tokenFindMany.mock.calls as unknown as Array<[{ where: Record<string, unknown> }]>;
        const args = calls[0]![0];
        expect(args.where).toMatchObject({ active: true, revokedAt: null, lockedAt: null });
        expect(args.where).not.toHaveProperty("expiresAt");
    });

    it("lists a link whose clock is ahead without reading the case state", async () => {
        const { result, caseFindMany } = await resolve({ token: { expiresAt: new Date("2026-12-30T00:00:00.000Z") } });
        expect(result?.links).toHaveLength(1);
        expect(caseFindMany.mock.calls.filter(([args]) => (args as { where: { id?: unknown } }).where.id)).toHaveLength(0);
    });

    it.each<[string, Parameters<typeof resolve>[0]]>([
        ["the case is complete", { caseRow: { completedAt: new Date("2026-12-19T00:00:00.000Z") } }],
        ["the case is finalized", { caseRow: { status: "DOCUMENTS_CREATED" } }],
        ["the case is held for review", { caseRow: { status: "MIGRATION_REVIEW_REQUIRED" } }],
        ["the client's end date is before the rule start", { client: { endDate: new Date("2026-11-30T00:00:00.000Z") } }],
        ["the client is terminated", { client: { serviceStatus: "terminated" } }],
    ])("refuses a lapsed link when %s", async (_label, overrides) => {
        const { result } = await resolve(overrides);
        expect(result).toBeNull();
    });
});
