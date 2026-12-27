import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { Prisma, PrismaClient } from "@prisma/client";

import { assertThrowawayTarget, describeReal } from "../integrity/helpers/real-db";

const MIGRATION = resolve(__dirname, "../../prisma/migrations/20261227000000_service_record_link_bundle/migration.sql");
const ROLLBACK_FIXTURES = new Error("Roll back the synthetic link bundle fixtures");
const START = new Date("2026-12-27T00:00:00Z");
const FIRST_EXPIRY = new Date("2026-12-28T15:00:00Z");
const SECOND_EXPIRY = new Date("2026-12-29T15:00:00Z");
const CI_BUNDLE_STORAGE_TARGET = /^postgresql:\/\/postgres@(localhost|127\.0\.0\.1):5432\/throwaway_ci$/;

const linkToken = () => `efl_bundle__${randomBytes(26).toString("base64url")}`;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

async function household(tx: Prisma.TransactionClient, childCount: number) {
    const branch = await tx.branch.create({ data: { name: "QA Bundle Branch", slug: randomUUID() } });
    const client = await tx.client.create({
        data: { branchId: branch.id, name: "QA Bundle Client", voucherClient: false },
    });
    const employee = await tx.employee.create({
        data: { branchId: branch.id, name: "QA Bundle Provider", phone: "synthetic-bundle-phone", grade: "QA", workArea: [] },
    });
    const owner = { branchId: branch.id, clientId: client.id };
    const scheduleData = {
        ...owner, primaryEmployeeId: employee.id, workAddress: "QA", startDate: START, endDate: START,
    };
    const schedule = await tx.employee_schedule.create({ data: scheduleData });
    const scope = { ...owner, scheduleId: schedule.id, employeeId: employee.id };
    const slot = await tx.service_record_team_slot.create({ data: { ...scope, slot: 0 } });
    const targets: { caseId: string; babyId: string; assignmentVersion: number }[] = [];
    for (let ordinal = 1; ordinal <= childCount; ordinal++) {
        const baby = await tx.client_baby.create({ data: { ...owner, ordinal } });
        const recordCase = await tx.service_record_case.create({ data: { ...owner, babyId: baby.id } });
        const assignment = await tx.service_record_baby_assignment.create({
            data: { ...scope, teamSlotId: slot.id, babyId: baby.id },
        });
        targets.push({ caseId: recordCase.id, babyId: baby.id, assignmentVersion: assignment.version });
    }
    const bundle = {
        ...scope, scheduleIncarnationId: schedule.incarnationId, active: false, linkToken: linkToken(),
        expectedPhoneHash: hash(employee.phone),
        scopeHash: hash(JSON.stringify(targets.map(t => [t.caseId, t.assignmentVersion]).sort())),
    };
    return { scope, scheduleData, bundle, targets };
}

async function installConstraintDiagnostics(tx: Prisma.TransactionClient) {
    // The fixture transaction rolls back this function along with the test rows.
    await tx.$executeRaw`
        CREATE FUNCTION pg_temp.bundle_constraint_diagnostics(statement_format text, args text[])
        RETURNS TABLE (state_code text, constraint_name text)
        LANGUAGE plpgsql AS $diagnostics$
        BEGIN
            EXECUTE format(statement_format, VARIADIC args);
        EXCEPTION WHEN integrity_constraint_violation THEN
            GET STACKED DIAGNOSTICS state_code = RETURNED_SQLSTATE, constraint_name = CONSTRAINT_NAME;
            RETURN NEXT;
        END;
        $diagnostics$
    `;
}

async function rejectSql(tx: Prisma.TransactionClient, sql: Prisma.Sql, code: string, constraint: string) {
    // PostgreSQL quotes each bound fixture value as a literal before running the test statement.
    const statement = sql.strings.map(part => part.replaceAll("%", "%%")).join("%L");
    const args = Prisma.join(sql.values.map(value => Prisma.sql`${value}::text`));
    const diagnostics = await tx.$queryRaw<Array<{ state_code: string; constraint_name: string }>>`
        SELECT state_code, constraint_name
        FROM pg_temp.bundle_constraint_diagnostics(${statement}, ARRAY[${args}])
    `;
    expect(diagnostics).toEqual([{ state_code: code, constraint_name: constraint }]);
}

function insertMember(data: Prisma.service_record_link_bundle_memberUncheckedCreateInput) {
    return Prisma.sql`
        INSERT INTO service_record_link_bundle_member (
            bundle_id, case_id, branch_id, client_id, schedule_id, baby_id, employee_id, assignment_version, expires_at
        ) VALUES (
            ${data.bundleId}::uuid, ${data.caseId}::uuid, ${data.branchId}::uuid, ${data.clientId}, ${data.scheduleId},
            ${data.babyId}::uuid, ${data.employeeId}::smallint, ${data.assignmentVersion}, ${data.expiresAt}::timestamptz
        )
    `;
}

describeReal("service-record link bundle storage (real PostgreSQL)", () => {
    let db: PrismaClient | undefined;
    let databaseUrl: string;

    beforeAll(() => {
        assertThrowawayTarget();
        const url = process.env["DATABASE_URL"];
        if (!url || process.env["CI"] !== "true" || process.env["NODE_ENV"] !== "test") {
            throw new Error("Bundle storage tests require a disposable CI or isolated test database");
        }
        // The real-database CI job provisions this exact target as a service container.
        // The standalone harness keeps its original namespace and stub requirements.
        if (!CI_BUNDLE_STORAGE_TARGET.test(url)) {
            if (!url.endsWith("/throwaway_baby_access_verify") || process.env["E2E_VENDOR_STUBS"] !== "1") {
                throw new Error("Bundle storage tests require throwaway_ci or the isolated throwaway_baby_access_verify harness");
            }
            const interfaces = readFileSync("/proc/net/dev", "utf8").trim().split("\n").slice(2)
                .map(line => line.split(":")[0]?.trim());
            if (interfaces.length !== 1 || interfaces[0] !== "lo") {
                throw new Error("Bundle storage tests require a loopback-only network namespace");
            }
        }
        databaseUrl = url;
        db = new PrismaClient({ datasourceUrl: databaseUrl });
    });

    afterAll(async () => db?.$disconnect());

    async function withFixtures(test: (tx: Prisma.TransactionClient) => Promise<void>) {
        if (!db) throw new Error("Bundle test database was not initialized");
        await expect(db.$transaction(async tx => {
            await test(tx);
            throw ROLLBACK_FIXTURES;
        }, { timeout: 12_000 })).rejects.toBe(ROLLBACK_FIXTURES);
    }

    it("reruns the migration twice and keeps both credential tables behind the backend boundary", async () => {
        const migration = readFileSync(MIGRATION, "utf8");
        const result = spawnSync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "--dbname", databaseUrl], {
            input: `${migration}\n${migration}`, encoding: "utf8", timeout: 10_000,
        });
        expect(result.error).toBeUndefined();
        expect({ status: result.status, error: result.status === 0 ? "" : result.stderr })
            .toEqual({ status: 0, error: "" });

        await withFixtures(async tx => {
            const acl = await tx.$queryRaw<Array<{ name: string; rls: boolean; exposed: boolean }>>`
                SELECT c.relname::text AS name, c.relrowsecurity AS rls,
                    EXISTS (
                        SELECT 1 FROM aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
                        WHERE a.grantee = 0
                    ) OR EXISTS (
                        SELECT 1 FROM pg_roles r WHERE r.rolname IN ('anon', 'authenticated')
                          AND has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                    ) AS exposed
                FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace
                  AND c.relname IN ('service_record_link_bundle', 'service_record_link_bundle_member')
                ORDER BY c.relname
            `;
            expect(acl).toEqual([
                { name: "service_record_link_bundle", rls: true, exposed: false },
                { name: "service_record_link_bundle_member", rls: true, exposed: false },
            ]);
        });
    });

    it("persists two members, independent expiry and revocation, and a separate legacy token", async () => {
        await withFixtures(async tx => {
            const { scope, bundle, targets: [first, second] } = await household(tx, 2);
            if (!first || !second) throw new Error("Expected two synthetic cases");
            const legacy = await tx.service_record_token.create({ data: {
                branchId: scope.branchId, scheduleId: scope.scheduleId, employeeId: scope.employeeId,
                linkTokenHash: hash(randomUUID()), expectedPhoneHash: bundle.expectedPhoneHash, expiresAt: FIRST_EXPIRY,
            } });
            const prepared = await tx.service_record_link_bundle.create({ data: bundle });
            const member = { ...scope, bundleId: prepared.id };
            await tx.service_record_link_bundle_member.createMany({ data: [
                { ...member, ...first, expiresAt: FIRST_EXPIRY },
                { ...member, ...second, expiresAt: SECOND_EXPIRY },
            ] });
            expect(prepared).toMatchObject({
                active: false, accessTokenHash: null, failedAttempts: 0, lockedAt: null,
                scheduleIncarnationId: bundle.scheduleIncarnationId,
            });

            const accessTokenHash = hash(`efa_bundle__${randomBytes(26).toString("base64url")}`);
            const active = await tx.service_record_link_bundle.update({
                where: { id: prepared.id }, data: { active: true },
            });
            expect(active).toMatchObject({ active: true, verifiedAt: null, accessTokenHash: null });
            const locked = await tx.service_record_link_bundle.update({
                where: { id: prepared.id },
                data: { failedAttempts: 5, challengeWindowStartedAt: START, lockedAt: START },
            });
            expect(locked).toMatchObject({ failedAttempts: 5, challengeWindowStartedAt: START, lockedAt: START });
            await tx.service_record_link_bundle.update({
                where: { id: prepared.id },
                data: { failedAttempts: 0, challengeWindowStartedAt: null, lockedAt: null, verifiedAt: START, accessTokenHash },
            });
            await tx.service_record_link_bundle_member.update({
                where: { bundleId_caseId: { bundleId: prepared.id, caseId: first.caseId } },
                data: { revokedAt: START },
            });
            const issued = await tx.service_record_link_bundle.findUniqueOrThrow({
                where: { linkToken: bundle.linkToken }, include: { members: true },
            });
            expect(issued).toMatchObject({ active: true, revokedAt: null, verifiedAt: START, accessTokenHash });
            expect(issued.members).toHaveLength(2);
            expect(issued.members).toEqual(expect.arrayContaining([
                expect.objectContaining({ ...first, revokedAt: START, expiresAt: FIRST_EXPIRY }),
                expect.objectContaining({ ...second, revokedAt: null, expiresAt: SECOND_EXPIRY }),
            ]));
            const revoked = await tx.service_record_link_bundle.update({
                where: { id: prepared.id }, data: { active: false, revokedAt: START, accessTokenHash: null, verifiedAt: null },
            });
            expect(revoked).toMatchObject({ active: false, revokedAt: START, accessTokenHash: null, verifiedAt: null });
            expect(await tx.service_record_token.findUnique({ where: { id: legacy.id } })).toEqual(legacy);
        });
    });

    it("rejects a foreign parent scope, the wrong baby's case and a missing assignment version", async () => {
        await withFixtures(async tx => {
            await installConstraintDiagnostics(tx);
            const own = await household(tx, 2);
            const foreign = await household(tx, 1);
            const [first, second] = own.targets;
            const [foreignCase] = foreign.targets;
            if (!first || !second || !foreignCase) throw new Error("Expected synthetic ownership fixtures");
            const parent = await tx.service_record_link_bundle.create({ data: own.bundle });
            const member = { ...own.scope, bundleId: parent.id, ...first, expiresAt: FIRST_EXPIRY };

            await rejectSql(tx, insertMember({ ...member, ...foreign.scope, ...foreignCase }),
                "23503", "fk_record_bundle_member_bundle");
            await rejectSql(tx, insertMember({ ...member, caseId: second.caseId }),
                "23503", "fk_record_bundle_member_case");
            await rejectSql(tx, insertMember({ ...member, assignmentVersion: first.assignmentVersion + 1 }),
                "23503", "fk_record_bundle_member_assignment");

            const parallel = await tx.employee_schedule.create({ data: own.scheduleData });
            const otherParent = await tx.service_record_link_bundle.create({
                data: { ...own.bundle, scheduleId: parallel.id, scheduleIncarnationId: parallel.incarnationId, linkToken: linkToken() },
            });
            await rejectSql(tx, insertMember({ ...member, bundleId: otherParent.id }),
                "23503", "fk_record_bundle_member_bundle");
            await rejectSql(tx, insertMember({ ...member, bundleId: otherParent.id, scheduleId: parallel.id }),
                "23503", "fk_record_bundle_member_assignment");

            const alternate = await tx.employee.create({
                data: { branchId: own.scope.branchId, name: "QA Alternate Provider", phone: "synthetic-bundle-phone", grade: "QA", workArea: [] },
            });
            const alternateParent = await tx.service_record_link_bundle.create({
                data: { ...own.bundle, employeeId: alternate.id, linkToken: linkToken() },
            });
            await rejectSql(tx, insertMember({ ...member, bundleId: alternateParent.id }),
                "23503", "fk_record_bundle_member_bundle");
            await rejectSql(tx, insertMember({ ...member, bundleId: alternateParent.id, employeeId: alternate.id }),
                "23503", "fk_record_bundle_member_assignment");

            await tx.service_record_link_bundle_member.create({ data: member });
            await rejectSql(tx, insertMember(member), "23505", "service_record_link_bundle_member_pkey");
        });
    });

    it("enforces distinct link and access storage and keeps a reset request unique after revocation", async () => {
        await withFixtures(async tx => {
            await installConstraintDiagnostics(tx);
            const { bundle } = await household(tx, 2);
            const resetRequestId = randomUUID();
            const accessTokenHash = hash(`efa_bundle__${randomBytes(26).toString("base64url")}`);
            const original = await tx.service_record_link_bundle.create({
                data: { ...bundle, resetRequestId, accessTokenHash, active: true, verifiedAt: START },
            });
            const candidate = await tx.service_record_link_bundle.create({
                data: { ...bundle, linkToken: linkToken(), resetRequestId: randomUUID() },
            });
            await rejectSql(tx, Prisma.sql`UPDATE service_record_link_bundle SET link_token = ${bundle.linkToken}
                WHERE id = ${candidate.id}::uuid`, "23505", "uq_record_bundle_link_token");
            await rejectSql(tx, Prisma.sql`UPDATE service_record_link_bundle SET access_token_hash = ${accessTokenHash}
                WHERE id = ${candidate.id}::uuid`, "23505", "uq_record_bundle_access_hash");
            await rejectSql(tx, Prisma.sql`UPDATE service_record_link_bundle SET link_token = ${"efl_group___" + bundle.linkToken.slice(12)}
                WHERE id = ${candidate.id}::uuid`, "23514", "ck_record_bundle_link_token");
            await rejectSql(tx, Prisma.sql`UPDATE service_record_link_bundle SET access_token_hash = ${"efa_bundle__fixture"}
                WHERE id = ${candidate.id}::uuid`, "23514", "ck_record_bundle_access_hash");
            await tx.service_record_link_bundle.update({
                where: { id: original.id }, data: { active: false, revokedAt: START, verifiedAt: null, accessTokenHash: null },
            });
            await rejectSql(tx, Prisma.sql`UPDATE service_record_link_bundle SET reset_request_id = ${resetRequestId}::uuid
                WHERE id = ${candidate.id}::uuid`, "23505", "uq_record_bundle_reset_request");
        });
    });
});
