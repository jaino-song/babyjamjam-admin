import { ok } from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { Prisma, PrismaClient } from "@prisma/client";

import { assertThrowawayTarget, describeReal } from "../integrity/helpers/real-db";

const SCRIPT = resolve(__dirname, "../../prisma/scripts/backfill-client-copayment-received-date.sql");
const CONTRACT_DATE = new Date("2026-01-02T00:00:00Z");
const EARLIER = new Date("2026-01-01T00:00:00Z");
const LATER = new Date("2026-01-03T00:00:00Z");
const FIELD_IDS = ["본인부담금 수령 년도", "본인부담금 수령 월", "본인부담금 수령 일"] as const;

function fields(...values: string[]) {
    return FIELD_IDS.flatMap((id, i) => {
        const value = values[i];
        return value === undefined ? [] : [{ id, value }];
    });
}

type DocumentPatch = Partial<Pick<Prisma.eformsign_docUncheckedCreateInput,
    "detailPayload" | "documentKind" | "templateId" | "createdDate" |
    "permanentPurgeRequestedAt" | "voidedAt">>;

interface Scenario {
    label: string;
    expected: string | null;
    initial?: string;
    deleted?: boolean;
    noBranch?: boolean;
    noPointer?: boolean;
    differentBranch?: boolean;
    owner?: "different" | "missing";
    recordCase?: boolean;
    pointed?: DocumentPatch;
    other?: DocumentPatch & { recordCase?: boolean };
}

const SCENARIOS: readonly Scenario[] = [
    { label: "two-digit year", expected: "2026-03-05" },
    { label: "four-digit year", pointed: { detailPayload: { fields: fields("2025", "12", "31") } }, expected: "2025-12-31" },
    { label: "trim spaces", pointed: { detailPayload: { fields: fields(" 26 ", " 03 ", " 05 ") } }, expected: "2026-03-05" },
    { label: "trim tabs and newlines", pointed: { detailPayload: { fields: fields("\t26\n", " 3 ", "5\r") } }, expected: "2026-03-05" },
    { label: "staff date", initial: "2026-01-01", expected: "2026-01-01" },
    { label: "deleted client", deleted: true, expected: null },
    { label: "client without branch", noBranch: true, expected: null },
    { label: "unpointed contract", noPointer: true, expected: null },
    { label: "wrong kind", pointed: { documentKind: "service_record_snapshot" }, expected: null },
    { label: "pointed legacy null kind", pointed: { documentKind: null }, expected: null },
    { label: "wrong branch", differentBranch: true, expected: null },
    { label: "voided", pointed: { voidedAt: LATER }, expected: null },
    { label: "purge requested", pointed: { permanentPurgeRequestedAt: LATER }, expected: null },
    { label: "February 30", pointed: { detailPayload: { fields: fields("26", "2", "30") } }, expected: null },
    { label: "month 13", pointed: { detailPayload: { fields: fields("26", "13", "1") } }, expected: null },
    { label: "leap day", pointed: { detailPayload: { fields: fields("24", "2", "29") } }, expected: "2024-02-29" },
    { label: "non-leap February 29", pointed: { detailPayload: { fields: fields("25", "2", "29") } }, expected: null },
    { label: "year below range", pointed: { detailPayload: { fields: fields("19", "5", "5") } }, expected: null },
    { label: "year above range", pointed: { detailPayload: { fields: fields("2100", "5", "5") } }, expected: null },
    { label: "missing field", pointed: { detailPayload: { fields: fields("26", "3") } }, expected: null },
    { label: "missing fields array", pointed: { detailPayload: {} }, expected: null },
    { label: "fields object", pointed: { detailPayload: { fields: { [FIELD_IDS[0]]: "26" } } }, expected: null },
    { label: "null payload", pointed: { detailPayload: Prisma.DbNull }, expected: null },
    { label: "nonnumeric", pointed: { detailPayload: { fields: fields("이십육", "3", "5") } }, expected: null },
    { label: "duplicate field", pointed: { detailPayload: { fields: [...fields("26", "3", "5"), { id: FIELD_IDS[0], value: "26" }] } }, expected: null },
    { label: "other client owns document", owner: "different", expected: null },
    { label: "document has no client", owner: "missing", expected: null },
    { label: "pointed document has a service case", recordCase: true, expected: null },
    { label: "later contract blocks", other: { createdDate: LATER }, expected: null },
    { label: "later legacy kind with template blocks", other: { createdDate: LATER, documentKind: null, templateId: "qa-service-record" }, expected: null },
    { label: "later legacy kind without template blocks", other: { createdDate: LATER, documentKind: null, templateId: null }, expected: null },
    { label: "same timestamp larger id blocks", other: { createdDate: CONTRACT_DATE }, expected: null },
    { label: "later service case does not block", other: { createdDate: LATER, recordCase: true }, expected: "2026-03-05" },
    { label: "later snapshot kind does not block", other: { createdDate: LATER, documentKind: "service_record_snapshot" }, expected: "2026-03-05" },
    { label: "older contract does not block", other: { createdDate: EARLIER }, expected: "2026-03-05" },
    { label: "full-width digits", pointed: { detailPayload: { fields: fields("２６", "３", "５") } }, expected: null },
];

function runPsql(args: string[], input?: string) {
    assertThrowawayTarget();
    const url = process.env["DATABASE_URL"] as string;
    const result = spawnSync("psql", [url, ...args], { input, encoding: "utf8", timeout: 25_000 });
    expect(result.error).toBeUndefined();
    expect({ exit: result.status, errors: result.status ? result.stderr : "" }).toEqual({ exit: 0, errors: "" });
    return result.stdout.trim();
}

function parseSummaries(output: string) {
    return [...output.matchAll(/^\s*(\d+)\s*\|\s*(\d+)\s*\|\s*\{([\d,]*)\}\s*$/gm)].map(([, candidates, updated, ids]) => ({
        candidates: Number(candidates),
        updated: Number(updated),
        ids: ids ? ids.split(",").map(Number) : [],
    }));
}

interface Snapshot {
    clients: Array<{ id: number; received_date: string | null; remaining_columns: Record<string, unknown> }>;
    documents: Array<{ id: number }>;
}

function executeSql(sql: string) {
    return runPsql(["-X", "-qAt", "-v", "ON_ERROR_STOP=1"], sql);
}

describeReal("client copayment received date backfill (executed on PostgreSQL)", () => {
    let db: PrismaClient;

    beforeAll(() => {
        assertThrowawayTarget();
        db = new PrismaClient({ datasourceUrl: process.env["DATABASE_URL"] });
    });

    afterAll(async () => db?.$disconnect());

    async function seedFixtures(tx: Prisma.TransactionClient) {
        const createBranch = (label: string) => tx.branch.create({
            data: { name: `QA-백필-${label}`, slug: `qa-copayment-${randomUUID()}` },
        });
        const [branch, otherBranch] = await Promise.all([createBranch("primary"), createBranch("foreign")]);
        const owner = await tx.client.create({
            data: { name: "QA-백필-문서소유자", branchId: branch.id, voucherClient: false },
        });
        const clients = [];
        const documentIds: number[] = [];
        const recordIds: string[] = [];
        for (const [index, scenario] of SCENARIOS.entries()) {
            const client = await tx.client.create({
                data: {
                    name: `QA-백필-${index + 1}`, phone: `000555${String(index + 1).padStart(5, "0")}`,
                    branchId: scenario.noBranch ? null : branch.id, voucherClient: false,
                    deletedAt: scenario.deleted ? LATER : null,
                    copaymentReceivedDate: scenario.initial ? new Date(`${scenario.initial}T00:00:00Z`) : null,
                },
            });
            clients.push({ client, scenario });
            const createDocument = async (
                clientId: number | null, branchId: string, hasCase: boolean | undefined, patch: DocumentPatch,
            ) => {
                let serviceRecordCaseId: string | undefined;
                if (hasCase) {
                    const record = await tx.service_record_case.create({ data: { branchId, clientId } });
                    serviceRecordCaseId = record.id;
                    recordIds.push(record.id);
                }
                const document = await tx.eformsign_doc.create({
                    data: {
                        documentId: randomUUID(), documentKind: "contract", clientId, branchId, serviceRecordCaseId,
                        createdDate: CONTRACT_DATE, updatedDate: CONTRACT_DATE, expiredDate: LATER, statusType: "070",
                        statusDetail: "", stepType: "", stepIndex: "", stepName: "", stepRecipientType: "",
                        stepRecipientName: "", stepRecipientSms: "", detailPayload: { fields: fields("26", "3", "5") },
                        ...patch,
                    },
                });
                documentIds.push(document.id);
                return document;
            };
            const pointed = await createDocument(
                scenario.owner === "different" ? owner.id : scenario.owner === "missing" ? null : client.id,
                scenario.differentBranch ? otherBranch.id : branch.id, scenario.recordCase, scenario.pointed ?? {},
            );
            if (!scenario.noPointer) {
                await tx.client.update({ where: { id: client.id }, data: { eDocId: pointed.documentId } });
            }
            if (scenario.other) {
                const { recordCase, ...patch } = scenario.other;
                await createDocument(client.id, branch.id, recordCase, {
                    // A different date proves that non-blockers do not replace the pointed-at document.
                    detailPayload: { fields: fields("26", "7", "9") }, ...patch,
                });
            }
        }
        return { clients, owner, documentIds, recordIds, branchIds: [branch.id, otherBranch.id] };
    }

    it(`checks ${SCENARIOS.length} client scenarios, write isolation, idempotence and the exact dry run`, async () => {
        const script = readFileSync(SCRIPT, "utf8");
        // CI may contain committed rows from other suites. Measure their contribution without writing it.
        const baselines = parseSummaries(executeSql(`BEGIN;\n${script}\n${script}\nROLLBACK;`));
        expect(baselines).toHaveLength(2);
        const [baseline, repeatBaseline] = baselines;
        ok(baseline && repeatBaseline);
        const { clients: fixtures, owner, documentIds, recordIds, branchIds } = await db.$transaction(seedFixtures);
        const clients = fixtures.map(({ client }) => client);
        const clientIds = [...clients.map(({ id }) => id), owner.id];
        try {
            // The interpolated ids are integers returned by PostgreSQL, not fixture payloads or user input.
            const snapshot = `
                SELECT jsonb_build_object(
                    'clients', (SELECT jsonb_agg(jsonb_build_object(
                        'id', c.id, 'received_date', c.copayment_received_date,
                        'remaining_columns', to_jsonb(c) - 'copayment_received_date'
                    ) ORDER BY c.id) FROM client c
                        WHERE c.id IN (${clientIds.join(",")})),
                    'documents', (SELECT jsonb_agg(to_jsonb(d) ORDER BY d.id) FROM eformsign_doc d
                        WHERE d.id IN (${documentIds.join(",")}))
                );
            `;
            const output = executeSql(`BEGIN;\n${snapshot}\n${script}\n${snapshot}\n${script}\n${snapshot}\nROLLBACK;`);
            const snapshots: Snapshot[] = output.split("\n").filter((line) => line.startsWith("{"))
                .map((line) => JSON.parse(line));
            expect(snapshots).toHaveLength(3);
            const [before, after, repeated] = snapshots;
            ok(before && after && repeated);
            const beforeById = new Map(before.clients.map((row) => [row.id, row.received_date]));
            const afterById = new Map(after.clients.map((row) => [row.id, row.received_date]));
            const datesByScenario = (rows: Map<number, string | null>) =>
                Object.fromEntries(fixtures.map(({ client, scenario }) => [scenario.label, rows.get(client.id)]));
            expect(datesByScenario(beforeById)).toEqual(
                Object.fromEntries(SCENARIOS.map(({ label, initial }) => [label, initial ?? null])),
            );
            expect(datesByScenario(afterById)).toEqual(
                Object.fromEntries(SCENARIOS.map(({ label, expected }) => [label, expected])),
            );
            expect(afterById.get(owner.id)).toBeNull();
            const withoutDate = (state: Snapshot) => state.clients.map(({ remaining_columns }) => remaining_columns);
            expect(withoutDate(after)).toEqual(withoutDate(before));
            expect(after.documents).toEqual(before.documents);
            expect(repeated).toEqual(after);

            const expectedIds = fixtures.filter(({ scenario }) =>
                scenario.expected !== null && scenario.initial === undefined,
            ).map(({ client }) => client.id).sort((a, b) => a - b);
            const fixtureIdSet = new Set(clientIds);
            const fixtureSummary = (summary: ReturnType<typeof parseSummaries>[number], base: typeof baseline) => ({
                candidates: summary.candidates - base.candidates,
                updated: summary.updated - base.updated,
                ids: summary.ids.filter((id) => fixtureIdSet.has(id)),
            });
            const expectedSummary = { candidates: 32, updated: 8, ids: expectedIds };
            const report = parseSummaries(output);
            expect(report).toHaveLength(2);
            const [firstRun, secondRun] = report;
            ok(firstRun && secondRun);
            expect(fixtureSummary(firstRun, baseline)).toEqual(expectedSummary);
            expect(fixtureSummary(secondRun, repeatBaseline)).toEqual({ candidates: 24, updated: 0, ids: [] });

            // Match the operator command exactly, including a separate -c for BEGIN and ROLLBACK.
            const dryRun = runPsql(["-X", "-v", "ON_ERROR_STOP=1", "-c", "BEGIN", "-f", SCRIPT, "-c", "ROLLBACK"]);
            const dryReport = parseSummaries(dryRun);
            expect(dryReport).toHaveLength(1);
            const [drySummary] = dryReport;
            ok(drySummary);
            expect(fixtureSummary(drySummary, baseline)).toEqual(expectedSummary);
            // The snapshots contain fixture data by design, so check only the actual operator stdout.
            for (const { name, phone } of [...clients, owner]) {
                expect(dryRun).not.toContain(name);
                if (phone) expect(dryRun).not.toContain(phone);
            }
            expect(JSON.parse(executeSql(snapshot))).toEqual(before);
        } finally {
            await db.$transaction([
                db.eformsign_doc.deleteMany({ where: { id: { in: documentIds } } }),
                db.service_record_case.deleteMany({ where: { id: { in: recordIds } } }),
                db.client.deleteMany({ where: { id: { in: clientIds } } }),
                db.branch.deleteMany({ where: { id: { in: branchIds } } }),
            ]);
        }
    });
});
