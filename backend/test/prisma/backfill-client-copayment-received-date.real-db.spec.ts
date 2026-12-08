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
    { label: "April 31", pointed: { detailPayload: { fields: fields("26", "4", "31") } }, expected: null },
    { label: "June 31", pointed: { detailPayload: { fields: fields("26", "6", "31") } }, expected: null },
    { label: "September 31", pointed: { detailPayload: { fields: fields("26", "9", "31") } }, expected: null },
    { label: "November 31", pointed: { detailPayload: { fields: fields("26", "11", "31") } }, expected: null },
    { label: "April 30", pointed: { detailPayload: { fields: fields("26", "4", "30") } }, expected: "2026-04-30" },
    { label: "December 31", pointed: { detailPayload: { fields: fields("26", "12", "31") } }, expected: "2026-12-31" },
    { label: "month zero", pointed: { detailPayload: { fields: fields("26", "0", "5") } }, expected: null },
    { label: "month 13", pointed: { detailPayload: { fields: fields("26", "13", "1") } }, expected: null },
    { label: "day zero", pointed: { detailPayload: { fields: fields("26", "3", "0") } }, expected: null },
    { label: "leap day", pointed: { detailPayload: { fields: fields("24", "2", "29") } }, expected: "2024-02-29" },
    { label: "non-leap February 29", pointed: { detailPayload: { fields: fields("25", "2", "29") } }, expected: null },
    { label: "year below range", pointed: { detailPayload: { fields: fields("19", "5", "5") } }, expected: null },
    { label: "year above range", pointed: { detailPayload: { fields: fields("2100", "5", "5") } }, expected: null },
    { label: "year 2020 is inclusive", pointed: { detailPayload: { fields: fields("20", "1", "1") } }, expected: "2020-01-01" },
    { label: "year 2099 is inclusive", pointed: { detailPayload: { fields: fields("2099", "12", "31") } }, expected: "2099-12-31" },
    { label: "missing field", pointed: { detailPayload: { fields: fields("26", "3") } }, expected: null },
    { label: "missing fields array", pointed: { detailPayload: {} }, expected: null },
    { label: "fields object", pointed: { detailPayload: { fields: { [FIELD_IDS[0]]: "26" } } }, expected: null },
    { label: "null payload", pointed: { detailPayload: Prisma.DbNull }, expected: null },
    { label: "nonnumeric", pointed: { detailPayload: { fields: fields("이십육", "3", "5") } }, expected: null },
    { label: "month with trailing non-digit", pointed: { detailPayload: { fields: fields("26", "3월", "5") } }, expected: null },
    { label: "day with trailing non-digit", pointed: { detailPayload: { fields: fields("26", "3", "5일") } }, expected: null },
    { label: "year with trailing non-digit", pointed: { detailPayload: { fields: fields("26년", "3", "5") } }, expected: null },
    { label: "month with leading non-digit", pointed: { detailPayload: { fields: fields("26", "x3", "5") } }, expected: null },
    { label: "day with leading non-digit", pointed: { detailPayload: { fields: fields("26", "3", "x5") } }, expected: null },
    { label: "year with leading non-digit", pointed: { detailPayload: { fields: fields("x26", "3", "5") } }, expected: null },
    { label: "four-digit year with trailing non-digit", pointed: { detailPayload: { fields: fields("2026년", "3", "5") } }, expected: null },
    { label: "four-digit year with leading non-digit", pointed: { detailPayload: { fields: fields("x2026", "3", "5") } }, expected: null },
    { label: "year exceeds integer range", pointed: { detailPayload: { fields: fields("99999999999", "3", "5") } }, expected: null },
    { label: "month exceeds integer range", pointed: { detailPayload: { fields: fields("26", "99999999999", "5") } }, expected: null },
    { label: "day exceeds integer range", pointed: { detailPayload: { fields: fields("26", "3", "99999999999") } }, expected: null },
    { label: "duplicate field", pointed: { detailPayload: { fields: [...fields("26", "3", "5"), { id: FIELD_IDS[0], value: "26" }] } }, expected: null },
    { label: "other client owns document", owner: "different", expected: null },
    { label: "document has no client", owner: "missing", expected: null },
    { label: "pointed document has a service case", recordCase: true, expected: null },
    { label: "later contract blocks", other: { createdDate: LATER }, expected: null },
    { label: "later legacy kind with template blocks", other: { createdDate: LATER, documentKind: null, templateId: "qa-service-record" }, expected: null },
    { label: "later legacy kind without template blocks", other: { createdDate: LATER, documentKind: null, templateId: null }, expected: null },
    { label: "later voided contract blocks", other: { createdDate: LATER, voidedAt: LATER }, expected: null },
    { label: "later purge-requested contract blocks", other: { createdDate: LATER, permanentPurgeRequestedAt: LATER }, expected: null },
    { label: "same timestamp larger id blocks", other: { createdDate: CONTRACT_DATE }, expected: null },
    { label: "later service case does not block", other: { createdDate: LATER, recordCase: true }, expected: "2026-03-05" },
    { label: "later snapshot kind does not block", other: { createdDate: LATER, documentKind: "service_record_snapshot" }, expected: "2026-03-05" },
    { label: "older contract does not block", other: { createdDate: EARLIER }, expected: "2026-03-05" },
    { label: "pointed service-record template with receipt fields qualifies", pointed: { templateId: "qa-service-record" }, expected: "2026-03-05" },
    { label: "pointed service-record template without receipt fields does not fall back to an older contract",
        pointed: { templateId: "qa-service-record", detailPayload: { fields: [] } }, other: { createdDate: EARLIER }, expected: null },
    { label: "full-width digits", pointed: { detailPayload: { fields: fields("２６", "３", "５") } }, expected: null },
];

function runPsql(args: string[], input?: string) {
    assertThrowawayTarget();
    const url = process.env["DATABASE_URL"] as string;
    const result = spawnSync("psql", [url, ...args], { input, encoding: "utf8", timeout: 25_000 });
    expect(result.error).toBeUndefined();
    expect({ exit: result.status, errors: result.status ? result.stderr : "" }).toEqual({ exit: 0, errors: "" });
    return { stdout: result.stdout.trim(), stderr: result.stderr };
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
    return runPsql(["-X", "-qAt", "-v", "ON_ERROR_STOP=1"], sql).stdout;
}

describeReal("client copayment received date backfill (executed on PostgreSQL)", () => {
    let db: PrismaClient;
    let fixture: Awaited<ReturnType<typeof seedFixtures>> | undefined;
    let snapshot: string;
    let before: Snapshot;
    let after: Snapshot;
    let repeated: Snapshot;
    let baselines: ReturnType<typeof parseSummaries>;
    let reports: ReturnType<typeof parseSummaries>;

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

    function clientIds() {
        ok(fixture);
        return [...fixture.clients.map(({ client }) => client.id), fixture.owner.id];
    }

    beforeAll(async () => {
        assertThrowawayTarget();
        const script = readFileSync(SCRIPT, "utf8");
        db = new PrismaClient({ datasourceUrl: process.env["DATABASE_URL"] });
        // CI runs these suites serially but other suites may have committed rows.
        baselines = parseSummaries(executeSql(`BEGIN;\n${script}\n${script}\nROLLBACK;`));
        fixture = await db.$transaction(seedFixtures);

        // The interpolated ids are integers returned by PostgreSQL, not fixture payloads or user input.
        snapshot = `
            SELECT jsonb_build_object(
                'clients', (SELECT jsonb_agg(jsonb_build_object(
                    'id', c.id, 'received_date', c.copayment_received_date,
                    'remaining_columns', to_jsonb(c) - 'copayment_received_date'
                ) ORDER BY c.id) FROM client c WHERE c.id IN (${clientIds().join(",")})),
                'documents', (SELECT jsonb_agg(to_jsonb(d) ORDER BY d.id) FROM eformsign_doc d
                    WHERE d.id IN (${fixture.documentIds.join(",")}))
            );
        `;
        const output = executeSql(`BEGIN;\n${snapshot}\n${script}\n${snapshot}\n${script}\n${snapshot}\nROLLBACK;`);
        const snapshots: Snapshot[] = output.split("\n").filter((line) => line.startsWith("{"))
            .map((line) => JSON.parse(line));
        expect(snapshots).toHaveLength(3);
        const [startingState, first, second] = snapshots;
        ok(startingState && first && second);
        before = startingState;
        after = first;
        repeated = second;
        reports = parseSummaries(output);
    });

    afterAll(async () => {
        try {
            if (fixture) {
                await db.$transaction([
                    db.eformsign_doc.deleteMany({ where: { id: { in: fixture.documentIds } } }),
                    db.service_record_case.deleteMany({ where: { id: { in: fixture.recordIds } } }),
                    db.client.deleteMany({ where: { id: { in: clientIds() } } }),
                    db.branch.deleteMany({ where: { id: { in: fixture.branchIds } } }),
                ]);
            }
        } finally {
            await db?.$disconnect();
        }
    });

    function expectedIds() {
        ok(fixture);
        return fixture.clients.filter(({ scenario }) => scenario.expected !== null && scenario.initial === undefined)
            .map(({ client }) => client.id).sort((a, b) => a - b);
    }

    type Summary = ReturnType<typeof parseSummaries>[number];
    function fixtureSummary(summary: Summary | undefined, baseline: Summary | undefined) {
        ok(summary && baseline);
        const fixtureIdSet = new Set(clientIds());
        return {
            candidates: summary.candidates - baseline.candidates,
            updated: summary.updated - baseline.updated,
            ids: summary.ids.filter((id) => fixtureIdSet.has(id)),
        };
    }

    it.each(SCENARIOS)("$label", ({ label, initial, expected }) => {
        const client = fixture?.clients.find(({ scenario }) => scenario.label === label)?.client;
        ok(client);
        expect(before.clients.find(({ id }) => id === client.id)?.received_date).toBe(initial ?? null);
        expect(after.clients.find(({ id }) => id === client.id)?.received_date).toBe(expected);
    });

    it("leaves every other client column and all fixture documents unchanged", () => {
        ok(fixture);
        const withoutDate = (state: Snapshot) => state.clients.map(({ remaining_columns }) => remaining_columns);
        expect(withoutDate(after)).toEqual(withoutDate(before));
        expect(after.clients.find(({ id }) => id === fixture?.owner.id)?.received_date).toBeNull();
        expect(after.documents).toEqual(before.documents);
    });

    it("reports fixture candidate and write counts with exactly the updated fixture IDs in order", () => {
        expect(baselines).toHaveLength(2);
        expect(reports).toHaveLength(2);
        expect(fixtureSummary(reports[0], baselines[0])).toEqual({ candidates: 57, updated: 13, ids: expectedIds() });
    });

    it("reruns in the same transaction without updating a fixture", () => {
        expect(fixtureSummary(reports[1], baselines[1])).toEqual({ candidates: 44, updated: 0, ids: [] });
        expect(repeated).toEqual(after);
    });

    it("the exact operator dry run reports the same results without leaking fixture data, then rolls back", () => {
        ok(fixture);
        const beforeDryRun: Snapshot = JSON.parse(executeSql(snapshot));
        // Match the header exactly, including a separate -c for BEGIN and ROLLBACK.
        const { stdout, stderr } = runPsql(["-X", "-v", "ON_ERROR_STOP=1", "-c", "BEGIN", "-f", SCRIPT, "-c", "ROLLBACK"]);
        const dryReport = parseSummaries(stdout);
        expect(dryReport).toHaveLength(1);
        expect(fixtureSummary(dryReport[0], baselines[0])).toEqual({ candidates: 57, updated: 13, ids: expectedIds() });
        const dryRun = `${stdout}\n${stderr}`;
        for (const { name, phone } of [...fixture.clients.map(({ client }) => client), fixture.owner]) {
            expect(dryRun).not.toContain(name);
            if (phone) expect(dryRun).not.toContain(phone);
        }
        for (const value of ["3월", "5일", "26년", "x3", "x5", "x26", "2026년", "x2026", "99999999999"]) {
            expect(dryRun).not.toContain(value);
        }
        expect(beforeDryRun).toEqual(before);
        expect(JSON.parse(executeSql(snapshot))).toEqual(beforeDryRun);
    });
});
